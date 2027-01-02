import katex from 'katex';

export const MATH_BLOCK_REGEX =
  /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?:\\.|[^$\n])+?\$)/g;

const MATH_CELL_REGEX =
  /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?:\\.|[^$])+?\$)/g;

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function balanceLatexEnvironments(expr: string): string {
  const envRegex = /\\(begin|end)\{([a-zA-Z*]+)\}/g;
  const stack: string[] = [];
  let match: RegExpExecArray | null = envRegex.exec(expr);

  while (match) {
    let backslashes = 0;
    for (let i = match.index - 1; i >= 0 && expr[i] === '\\'; i -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) {
      const kind = match[1];
      const envName = match[2];
      if (kind === 'begin') {
        stack.push(envName);
      } else {
        const topIdx = stack.lastIndexOf(envName);
        if (topIdx >= 0) {
          stack.length = topIdx;
        }
      }
    }
    match = envRegex.exec(expr);
  }

  if (stack.length === 0) {
    return expr;
  }

  let fixed = expr;
  while (stack.length > 0) {
    const unclosed = stack.pop();
    if (unclosed) {
      fixed += ` \\end{${unclosed}}`;
    }
  }
  return fixed;
}

export function sanitizeLatexExpr(expr: string): string {
  // 1. 数学模式内部出现未配对/冗余的 \( 或 \)（常见于 MinerU OCR 把括号识别成定界符）
  let fixed = expr.replace(/(^|[^\\])\\\(/g, '$1(').replace(/(^|[^\\])\\\)/g, '$1)');
  // 2. 去掉末尾或右括号前悬空的下/上标符 _ / ^（如 ")_"），保留转义的 \_ / \^
  fixed = fixed.replace(/(^|[^\\])[_^]+(?=\s*(?:$|[)}\]]))/g, '$1');
  return fixed.trim();
}

/**
 * 将 KaTeX 块级公式中的公式主体与顶层 .katex-tag 编号拆为同级容器，
 * 配合 CSS Grid 三列布局实现短公式居中、长公式独立横滚且编号始终贴右不重叠。
 * 兼容 \tag{...} 与 {equation}/{align}/{gather} 等自动编号环境。
 */
function splitDisplayEquationTag(html: string): string {
  if (!html.includes('katex-tag') || typeof DOMParser === 'undefined') {
    return html;
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const displayEls = doc.querySelectorAll<HTMLElement>('.katex-display');
  let mutated = false;

  for (const displayEl of Array.from(displayEls)) {
    const katexHtml = displayEl.querySelector<HTMLElement>(':scope > .katex > .katex-html');
    if (!katexHtml) continue;

    const tagEl = katexHtml.querySelector<HTMLElement>(':scope > .katex-tag');
    if (!tagEl) continue;

    const bodyScroll = doc.createElement('span');
    bodyScroll.className = 'katex-body-scroll';
    // 搬移公式主体节点（含多个 .katex-base 与 .katex-newline），保留多行公式排版
    for (const node of Array.from(katexHtml.childNodes)) {
      if (node === tagEl) continue;
      bodyScroll.appendChild(node);
    }

    katexHtml.insertBefore(bodyScroll, tagEl);
    displayEl.classList.add('katex-has-tag');
    mutated = true;
  }

  return mutated ? doc.body.innerHTML : html;
}

export function renderLatexMatch(rawMatch: string): string {
  let displayMode = false;
  let expr = rawMatch;

  if (rawMatch.startsWith('$$') && rawMatch.endsWith('$$')) {
    displayMode = true;
    expr = rawMatch.slice(2, -2);
  } else if (rawMatch.startsWith('\\[') && rawMatch.endsWith('\\]')) {
    displayMode = true;
    expr = rawMatch.slice(2, -2);
  } else if (rawMatch.startsWith('\\(') && rawMatch.endsWith('\\)')) {
    displayMode = false;
    expr = rawMatch.slice(2, -2);
  } else if (rawMatch.startsWith('$') && rawMatch.endsWith('$')) {
    displayMode = false;
    expr = rawMatch.slice(1, -1);
  }

  const repairedExpr = sanitizeLatexExpr(balanceLatexEnvironments(expr.trim()));

  try {
    const rendered = katex.renderToString(repairedExpr, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
    return displayMode ? splitDisplayEquationTag(rendered) : rendered;
  } catch {
    return `<code>${escapeHtml(rawMatch)}</code>`;
  }
}

export function renderLatexInHtmlElement(root: HTMLElement): void {
  const doc = root.ownerDocument;
  if (!doc) return;

  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    const parentEl = current.parentElement;
    if (
      parentEl &&
      !parentEl.closest('.katex, code, pre, script, style') &&
      (current.nodeValue ?? '').trim().length > 0
    ) {
      textNodes.push(current as Text);
    }
    current = walker.nextNode();
  }

  for (const node of textNodes) {
    const raw = node.nodeValue ?? '';
    MATH_CELL_REGEX.lastIndex = 0;
    if (!MATH_CELL_REGEX.test(raw)) continue;

    MATH_CELL_REGEX.lastIndex = 0;
    const frag = doc.createDocumentFragment();
    let lastIndex = 0;
    let match: RegExpExecArray | null = MATH_CELL_REGEX.exec(raw);

    while (match) {
      if (match.index > lastIndex) {
        frag.appendChild(doc.createTextNode(raw.slice(lastIndex, match.index)));
      }
      const wrapper = doc.createElement('span');
      wrapper.innerHTML = renderLatexMatch(match[0]);
      while (wrapper.firstChild) {
        frag.appendChild(wrapper.firstChild);
      }
      lastIndex = match.index + match[0].length;
      match = MATH_CELL_REGEX.exec(raw);
    }

    if (lastIndex < raw.length) {
      frag.appendChild(doc.createTextNode(raw.slice(lastIndex)));
    }
    node.replaceWith(frag);
  }
}
