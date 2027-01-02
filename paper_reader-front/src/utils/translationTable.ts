/**
 * 译文表格纯逻辑工具（无 DOM / React / 第三方依赖，支持 Node 22 `--experimental-strip-types` 直接单测）。
 *
 * 负责：
 * 1. 公式感知的 `|` 竖线切分（绝不切分 `$...$`、`$$...$$`、`\(...\)`、`\[...\]` 内部竖线）；
 * 2. 白名单安全的单元格行内标记解析（仅支持 `<br>`、`<sup>...</sup>`、`<sub>...</sub>`，其余一律按纯文本处理）；
 * 3. 表格结构安全重建闸门（存在 `colspan > 1`、`rowspan > 1` 或空单元格时禁止毁表重建）。
 */

export type CellInlineToken =
  | { type: 'text'; value: string }
  | { type: 'br' }
  | { type: 'sup'; value: string }
  | { type: 'sub'; value: string };

export interface TableRebuildStructureMeta {
  hasColspan: boolean;
  hasRowspan: boolean;
  hasEmptyCell: boolean;
}

const CELL_INLINE_TOKEN_RE = /<br\s*\/?>|\r?\n|<(sup|sub)>([\s\S]*?)<\/\1>/gi;

function escapeHtmlText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * 公式感知的表格管道符切分：忽略数学公式定界符内部的 `|`（如 `$P(y|x)$`）。
 */
export function splitPipeSegments(line: string): string[] {
  let s = line.trim();
  if (!s) return [];
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);

  const segments: string[] = [];
  let start = 0;
  let inMath: '$' | '$$' | '\\)' | '\\]' | null = null;

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      const next = s[i + 1];
      if (inMath === null) {
        if (next === '(') {
          inMath = '\\)';
          i += 1;
          continue;
        }
        if (next === '[') {
          inMath = '\\]';
          i += 1;
          continue;
        }
      } else if (inMath === '\\)' && next === ')') {
        inMath = null;
        i += 1;
        continue;
      } else if (inMath === '\\]' && next === ']') {
        inMath = null;
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === '$') {
      if (i + 1 < s.length && s[i + 1] === '$') {
        if (inMath === '$$') {
          inMath = null;
        } else if (inMath === null) {
          inMath = '$$';
        }
        i += 1;
        continue;
      }
      if (inMath === '$') {
        inMath = null;
      } else if (inMath === null) {
        inMath = '$';
      }
      continue;
    }

    if (ch === '|' && inMath === null) {
      const part = s.slice(start, i).trim();
      if (part.length > 0) {
        segments.push(part);
      }
      start = i + 1;
    }
  }

  const tail = s.slice(start).trim();
  if (tail.length > 0) {
    segments.push(tail);
  }
  return segments;
}

/**
 * 将表格单元格字符串解析为白名单安全的行内 Token 序列。
 *
 * 仅识别 `<br>` / `<br/>` / `\n` 与无属性的 `<sup>...</sup>`、`<sub>...</sub>`；
 * 任何 `<script>`、`<img onerror=...>` 或带事件属性的标签均原样保留为纯文本 Token，零 XSS 风险。
 */
export function parseCellInlineTokens(text: string): CellInlineToken[] {
  if (!text) return [];
  const tokens: CellInlineToken[] = [];
  let lastIdx = 0;

  CELL_INLINE_TOKEN_RE.lastIndex = 0;
  let match = CELL_INLINE_TOKEN_RE.exec(text);
  while (match !== null) {
    if (match.index > lastIdx) {
      tokens.push({ type: 'text', value: text.slice(lastIdx, match.index) });
    }
    const rawTag = match[1]?.toLowerCase();
    if (rawTag === 'sup' || rawTag === 'sub') {
      const inner = match[2] ?? '';
      if (inner.length > 0) {
        tokens.push({ type: rawTag, value: inner });
      }
    } else {
      tokens.push({ type: 'br' });
    }
    lastIdx = CELL_INLINE_TOKEN_RE.lastIndex;
    match = CELL_INLINE_TOKEN_RE.exec(text);
  }

  if (lastIdx < text.length) {
    tokens.push({ type: 'text', value: text.slice(lastIdx) });
  }
  return tokens;
}

/**
 * 将单元格文本序列化为仅含 `<br />`、`<sup>`、`<sub>` 白名单标签的安全 HTML。
 */
export function escapeCellWithBreaks(cell: string): string {
  return parseCellInlineTokens(cell)
    .map((tok) => {
      if (tok.type === 'br') return '<br />';
      if (tok.type === 'sup') return `<sup>${escapeHtmlText(tok.value)}</sup>`;
      if (tok.type === 'sub') return `<sub>${escapeHtmlText(tok.value)}</sub>`;
      return escapeHtmlText(tok.value);
    })
    .join('');
}

/**
 * 判断是否允许在单元格数失配时按 `maxCols` 重建 HTML 表格。
 *
 * 凡原表存在合并表头（`colspan > 1` / `rowspan > 1`）或空 `<td>`/`<th>` 单元格，
 * 一律禁止重建，避免丢弃布局结构导致整表串列或训练成本被拆到错误列。
 */
export function canRebuildTableFromSegments(meta: TableRebuildStructureMeta): boolean {
  return !meta.hasColspan && !meta.hasRowspan && !meta.hasEmptyCell;
}

/**
 * 无 DOM 环境下扫描表格 HTML 结构特征（供纯逻辑单测或服务端校验复用）。
 */
export function analyzeTableHtmlStructure(rawHtml: string): TableRebuildStructureMeta {
  const html = rawHtml || '';
  const hasColspan = /\bcolspan\s*=\s*["']?\s*(?:[2-9]|\d{2,})\b/i.test(html);
  const hasRowspan = /\browspan\s*=\s*["']?\s*(?:[2-9]|\d{2,})\b/i.test(html);
  let hasEmptyCell = false;
  const cellRe = /<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match = cellRe.exec(html);
  while (match !== null) {
    const innerText = (match[2] ?? '').replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').trim();
    if (!innerText) {
      hasEmptyCell = true;
      break;
    }
    match = cellRe.exec(html);
  }
  return { hasColspan, hasRowspan, hasEmptyCell };
}
