import type { TextContent } from 'pdfjs-dist/types/src/display/api';

/** 统一抽象的 PDF 搜索文本段，屏蔽 TextContent 与 DOM TextLayer 的来源差异。 */
export interface SearchTextSegment {
  text: string;
  hasEOL: boolean;
}

/** 规范化字符到原始文本段的反向引用（支持连字一对多展开回映）。 */
export interface OrigCharRef {
  segIdx: number;
  /** 原 segment 内起始字符下标（含） */
  startOffset: number;
  /** 原 segment 内结束字符下标（不含） */
  endOffset: number;
}

/** 规范化搜索文本与反向偏移映射索引（单一真相源）。 */
export interface NormalizedSearchIndex {
  normalized: string;
  /** 与 normalized 等长，每个规范化字符对应的原段区间；虚拟补空格为 null */
  charMap: Array<OrigCharRef | null>;
  /** 被合并移除的跨行连字符在 normalized 中的边界位置 -> 原连字符引用（用于复合词双态匹配与跨行高亮） */
  dehyphenatedBoundaries: Map<number, OrigCharRef>;
}

/** 规范化搜索命中项，区间 [start, end) 位于 NormalizedSearchIndex.normalized 坐标空间。 */
export interface NormalizedMatch {
  start: number;
  end: number;
  matchIdx: number;
}

const SOFT_HYPHEN = '\u00AD';
const LIGATURE_MAP: Record<string, string> = {
  '\uFB00': 'ff', // ﬀ
  '\uFB01': 'fi', // ﬁ
  '\uFB02': 'fl', // ﬂ
  '\uFB03': 'ffi', // ﬃ
  '\uFB04': 'ffl', // ﬄ
  '\uFB05': 'ft', // ﬅ
  '\uFB06': 'st', // ﬆ
};

const ASCII_LETTER_RE = /[A-Za-z]/;
const ASCII_LOWER_RE = /[a-z]/;
const CJK_OR_FULLWIDTH_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF\u3040-\u30FF\uAC00-\uD7AF]/;
const CSS_TOP_RE = /^(-?\d+(?:\.\d+)?)(%|px)$/;

function isUnicodeHyphen(ch: string): boolean {
  return ch === '-' || ch === '\u2010' || ch === '\u2011';
}

function expandChar(ch: string): string {
  if (ch === '\u2010' || ch === '\u2011') return '-';
  return LIGATURE_MAP[ch] ?? ch;
}

function isWhitespaceChar(ch: string): boolean {
  return /\s/.test(ch);
}

/** 转义 HTML 文本特殊字符，防止高亮拼接时引入 XSS 或破坏 DOM 结构。 */
export function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 提取纯文本（保留用于向后兼容）；搜索请优先使用 findMatchesInTextContent。 */
export function extractPlainTextFromContent(tc: TextContent): string {
  let out = '';
  for (const item of tc.items) {
    if ('str' in item) {
      out += item.str;
    }
  }
  return out;
}

/**
 * 从 pdf.js TextContent 提取统一搜索段数组。
 *
 * 重点处理 pdf.js 真实行为：行尾常以独立空项 `{ str: "", hasEOL: true }` 存在，
 * 必须将其 `hasEOL` 传播到前一个非空段，避免跨行断词合并与换行补空格漏判。
 */
export function extractSegmentsFromTextContent(tc: TextContent): SearchTextSegment[] {
  const segments: SearchTextSegment[] = [];
  for (const item of tc.items) {
    if (!('str' in item)) continue;
    const text = item.str;
    const hasEOL = Boolean(item.hasEOL);
    // 空串或纯空白项若携带换行标志，向最近的前一个非空白段传播 hasEOL，
    // 避免 `{ str: "fore-" }, { str: " " }, { str: "", hasEOL: true }, { str: "casting" }` 漏判断词
    if (!text || text.trim().length === 0) {
      if (hasEOL) {
        for (let k = segments.length - 1; k >= 0; k -= 1) {
          if (segments[k].text.trim().length > 0) {
            segments[k].hasEOL = true;
            break;
          }
        }
      }
      if (!text) continue;
    }
    segments.push({ text, hasEOL });
  }
  return segments;
}

function parseTopStyle(rawTop: string): { value: number; unit: '%' | 'px' } | null {
  const m = rawTop.trim().match(CSS_TOP_RE);
  if (!m) return null;
  const value = Number.parseFloat(m[1]);
  if (!Number.isFinite(value)) return null;
  return { value, unit: m[2] as '%' | 'px' };
}

/**
 * 从已渲染的 pdf.js TextLayer DOM 容器提取带行尾标志的叶级 span 段数组，
 * 并在提取前统一恢复 `dataset.rawText` 以确保重复搜索幂等。
 */
export function extractSegmentsFromTextLayer(
  container: HTMLElement
): Array<{ span: HTMLSpanElement; segment: SearchTextSegment }> {
  const entries: Array<{ span: HTMLSpanElement; segment: SearchTextSegment }> = [];
  let prevTop: { value: number; unit: '%' | 'px' } | null = null;

  const markPrevEOL = () => {
    if (entries.length > 0) {
      entries[entries.length - 1].segment.hasEOL = true;
    }
  };

  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== 1) continue;
      const el = child as HTMLElement;
      const tag = el.tagName.toUpperCase();
      if (tag === 'BR') {
        markPrevEOL();
        continue;
      }
      if (tag === 'SPAN') {
        // 兼容 markedContent 包裹层：若 span 内仍嵌套子 span/br，则继续递归
        const hasChildSpanOrBr = el.querySelector('span, br') !== null;
        if (hasChildSpanOrBr) {
          walk(el);
          continue;
        }
        const span = el as HTMLSpanElement;
        if (span.dataset.rawText !== undefined) {
          span.textContent = span.dataset.rawText;
        } else {
          span.dataset.rawText = span.textContent ?? '';
        }
        const raw = span.dataset.rawText ?? '';
        const curTop = parseTopStyle(span.style.top || '');
        if (raw.length > 0) {
          // 若无 <br> 但纵向位置明显换行（> 0.5% 或 > 4px），补记上一非空段 hasEOL
          if (curTop && prevTop && curTop.unit === prevTop.unit) {
            const threshold = curTop.unit === '%' ? 0.5 : 4;
            if (Math.abs(curTop.value - prevTop.value) > threshold) {
              markPrevEOL();
            }
          }
          entries.push({ span, segment: { text: raw, hasEOL: false } });
          if (curTop) prevTop = curTop;
        }
        continue;
      }
      walk(el);
    }
  };

  walk(container);
  return entries;
}

/** 对用户查询词执行与文档正文同源的规范化（软连字符剔除、连字展开、连字符统一、空白折叠与小写化）。 */
export function normalizeSearchQuery(rawQuery: string): string {
  let out = '';
  let lastWasSpace = false;
  for (let i = 0; i < rawQuery.length; i += 1) {
    const ch = rawQuery[i];
    if (ch === SOFT_HYPHEN) continue;
    if (isWhitespaceChar(ch)) {
      if (out.length > 0 && !lastWasSpace) {
        out += ' ';
        lastWasSpace = true;
      }
      continue;
    }
    const expanded = expandChar(ch).toLowerCase();
    out += expanded;
    lastWasSpace = false;
  }
  return out.trim();
}

/** 从指定段起向后探测第一个非空、非软连字符的规范化首字符（用于判断是否触发断词合并）。 */
function peekNextMeaningfulChar(segments: SearchTextSegment[], fromSegIdx: number): string | null {
  for (let s = fromSegIdx; s < segments.length; s += 1) {
    const text = segments[s].text;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === SOFT_HYPHEN || isWhitespaceChar(ch)) continue;
      const expanded = expandChar(ch);
      if (expanded.length > 0) return expanded[0];
    }
  }
  return null;
}

/** 查找段内最后一个非空、非软连字符的下标。 */
function findLastMeaningfulIndex(text: string): number {
  for (let i = text.length - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch === SOFT_HYPHEN || isWhitespaceChar(ch)) continue;
    return i;
  }
  return -1;
}

/** 查找段内位于 `beforeIdx` 之前的最近非空、非软连字符。 */
function findPrevMeaningfulCharInText(text: string, beforeIdx: number): string | null {
  for (let i = beforeIdx - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch === SOFT_HYPHEN || isWhitespaceChar(ch)) continue;
    const expanded = expandChar(ch);
    if (expanded.length > 0) return expanded[expanded.length - 1];
  }
  return null;
}

/**
 * 构建单遍 O(N) 的规范化搜索索引与字符级反向偏移映射。
 *
 * 处理规则：
 * 1. 剔除软连字符 `\u00AD`；
 * 2. 将 `\u2010` / `\u2011` 统一规整为 ASCII `'-'`；
 * 3. 展开 LaTeX 连字（`ﬁ/ﬂ/ﬀ/ﬃ/ﬄ` 等）并一对多回映至原字符区间；
 * 4. 英文小写化并折叠连续空白为单个 `' '`；
 * 5. 行尾 `[A-Za-z]-` 且下行首字符为小写拉丁字母 `[a-z]` 时合并断词并登记 `dehyphenatedBoundaries`；
 * 6. 非连字符断行：两侧均为 CJK/日文假名/全角标点时不插空格，否则补虚拟空格 `' '`（映射为 null）。
 */
export function buildNormalizedSearchIndex(segments: SearchTextSegment[]): NormalizedSearchIndex {
  const chars: string[] = [];
  const charMap: Array<OrigCharRef | null> = [];
  const dehyphenatedBoundaries = new Map<number, OrigCharRef>();

  let pendingEOL = false;
  let pendingDehyphenRef: OrigCharRef | null = null;
  let lastNonSpaceChar: string | null = null;

  for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
    const seg = segments[segIdx];
    const text = seg.text;
    const lastIdx = findLastMeaningfulIndex(text);

    // 预判当前段末尾是否触发跨行连字符断词合并
    let trimHyphenIdx = -1;
    if (seg.hasEOL && lastIdx >= 0 && isUnicodeHyphen(text[lastIdx])) {
      const charBeforeHyphen =
        findPrevMeaningfulCharInText(text, lastIdx) ?? lastNonSpaceChar;
      const nextChar = peekNextMeaningfulChar(segments, segIdx + 1);
      if (
        charBeforeHyphen !== null &&
        ASCII_LETTER_RE.test(charBeforeHyphen) &&
        nextChar !== null &&
        ASCII_LOWER_RE.test(nextChar)
      ) {
        trimHyphenIdx = lastIdx;
      }
    }

    const effectiveEnd = trimHyphenIdx >= 0 ? trimHyphenIdx : text.length;

    for (let i = 0; i < effectiveEnd; i += 1) {
      const rawCh = text[i];
      if (rawCh === SOFT_HYPHEN) continue;

      if (isWhitespaceChar(rawCh)) {
        if (chars.length > 0 && chars[chars.length - 1] !== ' ') {
          chars.push(' ');
          charMap.push({ segIdx, startOffset: i, endOffset: i + 1 });
        }
        continue;
      }

      const expanded = expandChar(rawCh).toLowerCase();
      if (!expanded) continue;

      // 段首首个非空字符：先处理跨行连字符合并边界或跨行补空格
      if (pendingDehyphenRef !== null) {
        // 移除行尾连字符与后续紧邻空白，若末尾误写入空格则回退
        if (chars.length > 0 && chars[chars.length - 1] === ' ') {
          chars.pop();
          charMap.pop();
        }
        dehyphenatedBoundaries.set(chars.length, pendingDehyphenRef);
        pendingDehyphenRef = null;
        pendingEOL = false;
      } else if (pendingEOL) {
        if (chars.length > 0 && chars[chars.length - 1] !== ' ') {
          const prevChar = chars[chars.length - 1];
          const firstNext = expanded[0];
          if (!(CJK_OR_FULLWIDTH_RE.test(prevChar) && CJK_OR_FULLWIDTH_RE.test(firstNext))) {
            chars.push(' ');
            charMap.push(null);
          }
        }
        pendingEOL = false;
      }

      const ref: OrigCharRef = { segIdx, startOffset: i, endOffset: i + 1 };
      for (let k = 0; k < expanded.length; k += 1) {
        chars.push(expanded[k]);
        charMap.push(ref);
      }
      lastNonSpaceChar = expanded[expanded.length - 1];
    }

    if (trimHyphenIdx >= 0) {
      // 行尾连字符不写入 normalized，延迟到下一段首字符写入前登记精确边界下标
      pendingDehyphenRef = { segIdx, startOffset: trimHyphenIdx, endOffset: trimHyphenIdx + 1 };
      pendingEOL = false;
    } else if (seg.hasEOL) {
      pendingEOL = true;
    }
  }

  return {
    normalized: chars.join(''),
    charMap,
    dehyphenatedBoundaries,
  };
}

/**
 * 在规范化索引中查找所有非重叠命中项，支持跨行连字符复合词双态兼容：
 * - 查询词不含 `'-'`：直接执行 `indexOf` 匹配（`crossmodal` / `forecasting` 命中 `cross-\nmodal` / `fore-\ncasting`）；
 * - 查询词包含 `'-'`：逐段校验每个被省略的 `'-'` 必须精准落在 `dehyphenatedBoundaries` 中
 *   （`cross-modal` 可命中 `cross-\nmodal` 或 `cross-modal`，但对纯无连字符单词 `crossmodal` 零误报）。
 */
export function findNormalizedMatches(
  index: NormalizedSearchIndex,
  rawQuery: string
): NormalizedMatch[] {
  const normQuery = normalizeSearchQuery(rawQuery);
  if (!normQuery) return [];

  const { normalized, dehyphenatedBoundaries } = index;
  const matches: NormalizedMatch[] = [];

  if (!normQuery.includes('-')) {
    let searchFrom = 0;
    let matchIdx = 0;
    while (searchFrom <= normalized.length - normQuery.length) {
      const found = normalized.indexOf(normQuery, searchFrom);
      if (found === -1) break;
      matches.push({ start: found, end: found + normQuery.length, matchIdx });
      matchIdx += 1;
      searchFrom = found + Math.max(1, normQuery.length);
    }
    return matches;
  }

  const parts = normQuery.split('-');
  const firstPart = parts[0];
  let searchFrom = 0;
  let matchIdx = 0;

  while (searchFrom <= normalized.length) {
    const start = firstPart ? normalized.indexOf(firstPart, searchFrom) : searchFrom;
    if (start === -1 || start > normalized.length) break;

    let cursor = start + firstPart.length;
    let ok = true;

    for (let p = 1; p < parts.length; p += 1) {
      if (cursor < normalized.length && normalized[cursor] === '-') {
        cursor += 1;
      } else if (dehyphenatedBoundaries.has(cursor)) {
        // 省略的连字符恰位于跨行断词合并边界，允许双态匹配
      } else {
        ok = false;
        break;
      }
      const part = parts[p];
      if (!normalized.startsWith(part, cursor)) {
        ok = false;
        break;
      }
      cursor += part.length;
    }

    if (ok && cursor > start) {
      matches.push({ start, end: cursor, matchIdx });
      matchIdx += 1;
      searchFrom = cursor;
    } else {
      searchFrom = start + 1;
    }
  }

  return matches;
}

/** 复用单一真相源直接在 pdf.js TextContent 上执行跨行/断词兼容搜索。 */
export function findMatchesInTextContent(
  tc: TextContent,
  rawQuery: string
): NormalizedMatch[] {
  const segments = extractSegmentsFromTextContent(tc);
  if (segments.length === 0) return [];
  const index = buildNormalizedSearchIndex(segments);
  return findNormalizedMatches(index, rawQuery);
}

/** 将某条规范化命中回映为按 segment 分组并合并连续区间的原始高亮范围（含行尾断词连字符）。 */
function collectMatchRanges(
  index: NormalizedSearchIndex,
  match: NormalizedMatch
): Map<number, Array<{ startOffset: number; endOffset: number; matchIdx: number }>> {
  const rawBySeg = new Map<number, Array<{ startOffset: number; endOffset: number }>>();

  const pushRef = (ref: OrigCharRef) => {
    let list = rawBySeg.get(ref.segIdx);
    if (!list) {
      list = [];
      rawBySeg.set(ref.segIdx, list);
    }
    list.push({ startOffset: ref.startOffset, endOffset: ref.endOffset });
  };

  for (let pos = match.start; pos < match.end; pos += 1) {
    const ref = index.charMap[pos];
    if (ref) pushRef(ref);
  }

  // 一并高亮位于命中区间内部、被合并移除的行尾连字符
  for (const [boundaryPos, hyphenRef] of index.dehyphenatedBoundaries.entries()) {
    if (boundaryPos > match.start && boundaryPos < match.end) {
      pushRef(hyphenRef);
    }
  }

  const mergedBySeg = new Map<
    number,
    Array<{ startOffset: number; endOffset: number; matchIdx: number }>
  >();

  for (const [segIdx, refs] of rawBySeg.entries()) {
    refs.sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);
    const merged: Array<{ startOffset: number; endOffset: number; matchIdx: number }> = [];
    for (const r of refs) {
      const prev = merged[merged.length - 1];
      if (prev && r.startOffset <= prev.endOffset) {
        if (r.endOffset > prev.endOffset) prev.endOffset = r.endOffset;
      } else {
        merged.push({ startOffset: r.startOffset, endOffset: r.endOffset, matchIdx: match.matchIdx });
      }
    }
    mergedBySeg.set(segIdx, merged);
  }

  return mergedBySeg;
}

/**
 * 在 pdf.js TextLayer DOM 上应用跨行断词与复合词双态兼容搜索高亮。
 *
 * 参数：
 *   container：pdf.js TextLayer 根容器。
 *   query：用户原始搜索词。
 *   activeMatchInPage：当前页高亮激活项序号（从 0 开始），无激活项传 null。
 */
export function applySearchHighlightsToTextLayer(
  container: HTMLElement,
  query: string,
  activeMatchInPage: number | null
): void {
  const entries = extractSegmentsFromTextLayer(container);
  if (!query.trim() || entries.length === 0) return;

  const segments = entries.map((e) => e.segment);
  const index = buildNormalizedSearchIndex(segments);
  const matches = findNormalizedMatches(index, query);
  if (!matches.length) return;

  const highlightsBySeg = new Map<
    number,
    Array<{ startOffset: number; endOffset: number; matchIdx: number }>
  >();

  for (const match of matches) {
    const segRanges = collectMatchRanges(index, match);
    for (const [segIdx, ranges] of segRanges.entries()) {
      let bucket = highlightsBySeg.get(segIdx);
      if (!bucket) {
        bucket = [];
        highlightsBySeg.set(segIdx, bucket);
      }
      bucket.push(...ranges);
    }
  }

  for (const [segIdx, ranges] of highlightsBySeg.entries()) {
    const { span, segment } = entries[segIdx];
    const raw = segment.text;
    ranges.sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);

    let html = '';
    let localPos = 0;
    for (const r of ranges) {
      const relStart = Math.max(localPos, Math.max(0, r.startOffset));
      const relEnd = Math.min(raw.length, r.endOffset);
      if (relEnd <= relStart) continue;
      if (relStart > localPos) {
        html += escapeHtmlText(raw.slice(localPos, relStart));
      }
      const isActive = activeMatchInPage !== null && r.matchIdx === activeMatchInPage;
      html += `<mark class="pdf-search-match${isActive ? ' active' : ''}">${escapeHtmlText(
        raw.slice(relStart, relEnd)
      )}</mark>`;
      localPos = relEnd;
    }
    if (localPos < raw.length) {
      html += escapeHtmlText(raw.slice(localPos));
    }
    span.innerHTML = html;
  }
}
