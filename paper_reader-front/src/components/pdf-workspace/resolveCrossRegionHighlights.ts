import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextContent, TextItem } from 'pdfjs-dist/types/src/display/api';
import type { BBox, CitationHighlight, TranslationBlock } from '../../types/workbench';

interface NormalizedTextItem {
  str: string;
  norm: string;
  bbox: BBox;
}

const MATH_STRIP_RE = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$(?:\\.|[^$\n])+?\$/g;
const HTML_TAG_RE = /<[^>]+>/g;
const NON_WORD_RE = /[^\p{L}\p{N}\s]+/gu;
const MULTI_SPACE_RE = /\s+/g;

const BBOX_PAD = 12;
const MIN_SOURCE_LENGTH = 120;
const COVERAGE_SHORT_CIRCUIT = 0.75;
const MIN_REMAINING_LENGTH = 25;
const MIN_OVERLAP_CONFIDENCE = 0.6;

/** 将原始文本规整为用于几何覆盖率与头尾锚点匹配的小写紧凑串（兼容中英文）。 */
function normalizeText(raw: string): string {
  return raw
    .replace(MATH_STRIP_RE, ' ')
    .replace(HTML_TAG_RE, ' ')
    .toLowerCase()
    .replace(NON_WORD_RE, ' ')
    .replace(MULTI_SPACE_RE, ' ')
    .trim();
}

function isTextItem(item: unknown): item is TextItem {
  return Boolean(
    item &&
      typeof item === 'object' &&
      'str' in item &&
      typeof (item as TextItem).str === 'string' &&
      'transform' in item &&
      Array.isArray((item as TextItem).transform)
  );
}

function isValidBBox(bbox?: BBox | null): bbox is BBox {
  return (
    Array.isArray(bbox) &&
    bbox.length === 4 &&
    bbox.every((n) => Number.isFinite(n)) &&
    bbox[2] > bbox[0] &&
    bbox[3] > bbox[1]
  );
}

function buildPrimaryHighlight(block: TranslationBlock): CitationHighlight[] {
  if (!block.pdf_page || !isValidBBox(block.bbox)) return [];
  return [
    {
      pdf_page: block.pdf_page,
      bbox: block.bbox,
      kind: block.block_type,
      source_block_id: block.block_id,
    },
  ];
}

function sortReadingOrder(items: NormalizedTextItem[]): NormalizedTextItem[] {
  return [...items].sort((a, b) => {
    if (Math.abs(a.bbox[1] - b.bbox[1]) < 6) {
      return a.bbox[0] - b.bbox[0];
    }
    return a.bbox[1] - b.bbox[1];
  });
}

function unionBBoxes(items: NormalizedTextItem[]): BBox | null {
  if (items.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const item of items) {
    if (item.bbox[0] < x0) x0 = item.bbox[0];
    if (item.bbox[1] < y0) y0 = item.bbox[1];
    if (item.bbox[2] > x1) x1 = item.bbox[2];
    if (item.bbox[3] > y1) y1 = item.bbox[3];
  }
  if (!Number.isFinite(x0) || x1 <= x0 || y1 <= y0) return null;
  return [Math.round(x0), Math.round(y0), Math.round(x1), Math.round(y1)];
}

/** 将 pdf.js 页面文本项换算为 0–1000 左上原点归一化坐标 `[x0, y0, x1, y1]`。 */
async function extractNormalizedItems(
  pdfDoc: PDFDocumentProxy,
  pageNum: number,
  getCachedTextContent: (pageNum: number) => Promise<TextContent>
): Promise<NormalizedTextItem[]> {
  const [page, tc] = await Promise.all([pdfDoc.getPage(pageNum), getCachedTextContent(pageNum)]);
  const vp = page.getViewport({ scale: 1.0 });
  if (vp.width <= 0 || vp.height <= 0) return [];

  const result: NormalizedTextItem[] = [];
  for (const rawItem of tc.items) {
    if (!isTextItem(rawItem)) continue;
    const str = rawItem.str.trim();
    if (!str) continue;
    const norm = normalizeText(str);
    if (!norm) continue;

    const tx = rawItem.transform;
    const pdfX = tx[4];
    const pdfY = tx[5];
    const pdfH = rawItem.height > 0 ? rawItem.height : Math.hypot(tx[2], tx[3]) || 10;
    const pdfW = rawItem.width > 0 ? rawItem.width : Math.max(4, str.length * pdfH * 0.45);
    const p1 = vp.convertToViewportPoint(pdfX, pdfY);
    const p2 = vp.convertToViewportPoint(pdfX + pdfW, pdfY + pdfH);
    const nx0 = Math.max(0, Math.min(1000, (Math.min(p1[0], p2[0]) / vp.width) * 1000));
    const ny0 = Math.max(0, Math.min(1000, (Math.min(p1[1], p2[1]) / vp.height) * 1000));
    const nx1 = Math.max(0, Math.min(1000, (Math.max(p1[0], p2[0]) / vp.width) * 1000));
    const ny1 = Math.max(0, Math.min(1000, (Math.max(p1[1], p2[1]) / vp.height) * 1000));
    if (nx1 <= nx0 || ny1 <= ny0) continue;
    result.push({ str, norm, bbox: [nx0, ny0, nx1, ny1] });
  }
  return result;
}

function isTwoColumnPage(items: NormalizedTextItem[]): boolean {
  let leftChars = 0;
  let rightChars = 0;
  for (const item of items) {
    if (item.bbox[2] < 510) leftChars += item.norm.length;
    else if (item.bbox[0] > 490) rightChars += item.norm.length;
  }
  return leftChars >= 200 && rightChars >= 200;
}

/** 根据英文词或中文无空格字符片段提取用于匹配与重叠率校验的 Token 集合。 */
function tokenizeForOverlap(norm: string): Set<string> {
  const words = norm.split(' ').filter((w) => w.length >= 2);
  const cjk = norm.replace(/\s+/g, '');
  const cjkCount = (cjk.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (cjkCount > cjk.length * 0.35) {
    const bigrams = new Set<string>();
    const compact = cjk.replace(/[^\u4e00-\u9fff\p{L}\p{N}]/gu, '');
    for (let i = 0; i < compact.length - 1; i += 1) {
      bigrams.add(compact.slice(i, i + 2));
    }
    return bigrams;
  }
  return new Set(words);
}

function extractRemainingText(sourceNorm: string, coveredNorm: string): string {
  if (!coveredNorm) return '';
  const directIdx = sourceNorm.indexOf(coveredNorm);
  if (directIdx >= 0) {
    return sourceNorm.slice(directIdx + coveredNorm.length).trim();
  }

  // 容忍连字/公式差异：取已覆盖文本末尾若干词作为切分锚点
  const coveredWords = coveredNorm.split(' ').filter(Boolean);
  for (const take of [8, 6, 4, 3]) {
    if (coveredWords.length < take) continue;
    const tailPhrase = coveredWords.slice(-take).join(' ');
    const idx = sourceNorm.indexOf(tailPhrase);
    if (idx >= 0) {
      return sourceNorm.slice(idx + tailPhrase.length).trim();
    }
  }

  // 按已覆盖字符比例粗定位后向后切分
  const estCut = Math.min(sourceNorm.length, Math.max(0, coveredNorm.length));
  return sourceNorm.slice(estCut).trim();
}

function buildAnchors(remainingNorm: string): { headAnchors: string[]; tailAnchors: string[] } {
  const words = remainingNorm.split(' ').filter(Boolean);
  const compact = remainingNorm.replace(/\s+/g, '');
  const cjkCount = (compact.match(/[\u4e00-\u9fff]/g) ?? []).length;

  if (cjkCount > compact.length * 0.35) {
    return {
      headAnchors: [compact.slice(0, 12), compact.slice(0, 8), compact.slice(0, 5)].filter(
        (s) => s.length >= 4
      ),
      tailAnchors: [compact.slice(-12), compact.slice(-8), compact.slice(-5)].filter(
        (s) => s.length >= 4
      ),
    };
  }

  const headAnchors: string[] = [];
  const tailAnchors: string[] = [];
  for (const count of [8, 6, 5, 4]) {
    if (words.length >= count) {
      headAnchors.push(words.slice(0, count).join(' '));
      tailAnchors.push(words.slice(-count).join(' '));
    }
  }
  if (headAnchors.length === 0 && remainingNorm.length >= 8) {
    headAnchors.push(remainingNorm.slice(0, Math.min(20, remainingNorm.length)));
    tailAnchors.push(remainingNorm.slice(-Math.min(20, remainingNorm.length)));
  }
  return { headAnchors, tailAnchors };
}

function findCompactIndex(haystack: string, needle: string, fromIdx = 0): number {
  const compactNeedle = needle.replace(/\s+/g, '');
  if (!compactNeedle) return -1;
  return haystack.indexOf(compactNeedle, fromIdx);
}

/** 在定向候选文本项序列中查找 `headAnchor -> tailAnchor` 区间并计算置信度。 */
function matchCandidateZone(
  candidates: NormalizedTextItem[],
  remainingNorm: string,
  twoColumn: boolean
): BBox | null {
  if (candidates.length === 0) return null;
  const ordered = sortReadingOrder(candidates);

  // 将候选序列拼为无空格紧凑流，记录每个 item 对应的起止下标
  let stream = '';
  const ranges: Array<{ start: number; end: number }> = [];
  for (const item of ordered) {
    const compact = item.norm.replace(/\s+/g, '');
    const start = stream.length;
    stream += compact;
    ranges.push({ start, end: stream.length });
  }

  const { headAnchors, tailAnchors } = buildAnchors(remainingNorm);
  let startChar = -1;
  let matchedHeadLen = 0;
  for (const anchor of headAnchors) {
    const idx = findCompactIndex(stream, anchor, 0);
    if (idx >= 0) {
      startChar = idx;
      matchedHeadLen = anchor.replace(/\s+/g, '').length;
      break;
    }
  }
  if (startChar < 0) return null;

  const remainingCompactLen = remainingNorm.replace(/\s+/g, '').length;
  const searchEndFrom = Math.min(
    stream.length,
    startChar + Math.max(matchedHeadLen, Math.floor(remainingCompactLen * 0.3))
  );
  let endChar = -1;
  for (const anchor of tailAnchors) {
    const compactLen = anchor.replace(/\s+/g, '').length;
    let idx = findCompactIndex(stream, anchor, searchEndFrom);
    if (idx < 0) {
      idx = findCompactIndex(stream, anchor, startChar + matchedHeadLen);
    }
    if (idx >= 0) {
      endChar = idx + compactLen;
      break;
    }
  }

  if (endChar <= startChar) {
    // 若尾锚点因公式或跨标点略偏，则仅在剩余长度接近时保守截取到预期长度附近
    const fallbackEnd = startChar + remainingCompactLen;
    if (fallbackEnd > stream.length + 12) return null;
    endChar = Math.min(stream.length, fallbackEnd);
  }

  const matchedItems: NormalizedTextItem[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const r = ranges[i];
    if (r.end > startChar && r.start < endChar) {
      matchedItems.push(ordered[i]);
    }
  }
  if (matchedItems.length === 0) return null;

  const secondBBox = unionBBoxes(matchedItems);
  if (!secondBBox) return null;
  // 双栏论文严禁跨越中缝合并成整页宽框
  if (twoColumn && secondBBox[0] < 450 && secondBBox[2] > 550) {
    return null;
  }

  // 校验词重叠率 >= 60%，确保绝不误框无关段落
  const remTokens = tokenizeForOverlap(remainingNorm);
  if (remTokens.size === 0) return null;
  const matchedTokens = tokenizeForOverlap(matchedItems.map((m) => m.norm).join(' '));
  let hitCount = 0;
  for (const token of remTokens) {
    if (matchedTokens.has(token)) hitCount += 1;
  }
  const overlapRatio = hitCount / remTokens.size;
  if (overlapRatio < MIN_OVERLAP_CONFIDENCE) return null;

  return secondBBox;
}

export interface ResolveCrossRegionOptions {
  pdfDoc: PDFDocumentProxy | null;
  getCachedTextContent: (pageNum: number) => Promise<TextContent>;
  block: TranslationBlock;
  cache: Map<string, CitationHighlight[]>;
  paperId?: string | null;
}

/**
 * 解析译文块在 PDF 上对应的全部高亮矩形（Layer 1 后端真源优先，Layer 2 pdf.js 定向几何补齐兜底）：
 * - 若后端已提供 `source_regions.length > 1` 直接零计算返回；
 * - 否则对长正文块检测当前 `bbox` 覆盖率，不足 75% 时仅搜索「同页右栏顶部」与「下一页上半区」补齐第二框。
 */
export async function resolveCrossRegionHighlights({
  pdfDoc,
  getCachedTextContent,
  block,
  cache,
  paperId,
}: ResolveCrossRegionOptions): Promise<CitationHighlight[]> {
  // Layer 1：后端真源已返回多区域时直接短路
  if (block.source_regions && block.source_regions.length > 1) {
    const valid = block.source_regions.filter((r) => r.pdf_page >= 1 && isValidBBox(r.bbox));
    if (valid.length > 1) {
      return valid.map((r) => ({
        pdf_page: r.pdf_page,
        bbox: r.bbox,
        kind: block.block_type,
        source_block_id: block.block_id,
      }));
    }
  }

  const primary = buildPrimaryHighlight(block);
  if (primary.length === 0 || !pdfDoc) return primary;

  const cacheKey = `${paperId ?? ''}:${block.block_id}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const sourceText = (block.source_text ?? '').trim();
  if (
    block.block_type !== 'text' ||
    !isValidBBox(block.bbox) ||
    sourceText.length < MIN_SOURCE_LENGTH
  ) {
    return primary;
  }

  try {
    const pageNum = block.pdf_page;
    const bbox = block.bbox;
    const sourceNorm = normalizeText(sourceText);
    if (sourceNorm.length < MIN_SOURCE_LENGTH * 0.7) {
      cache.set(cacheKey, primary);
      return primary;
    }

    // Step 1：计算原单框覆盖率
    const pageItems = await extractNormalizedItems(pdfDoc, pageNum, getCachedTextContent);
    const coveredItems = sortReadingOrder(
      pageItems.filter((item) => {
        const cx = (item.bbox[0] + item.bbox[2]) / 2;
        const cy = (item.bbox[1] + item.bbox[3]) / 2;
        return (
          cx >= bbox[0] - BBOX_PAD &&
          cx <= bbox[2] + BBOX_PAD &&
          cy >= bbox[1] - BBOX_PAD &&
          cy <= bbox[3] + BBOX_PAD
        );
      })
    );
    const coveredNorm = normalizeText(coveredItems.map((i) => i.str).join(' '));
    if (coveredNorm.length / sourceNorm.length >= COVERAGE_SHORT_CIRCUIT) {
      cache.set(cacheKey, primary);
      return primary;
    }

    // Step 2：提取未覆盖文本剩余部分
    const remainingNorm = extractRemainingText(sourceNorm, coveredNorm);
    if (remainingNorm.length < MIN_REMAINING_LENGTH) {
      cache.set(cacheKey, primary);
      return primary;
    }

    const curTwoCol = isTwoColumnPage(pageItems);

    // Step 3A：同页右栏顶部候选区
    if (bbox[2] < 540 && bbox[3] > 620) {
      const zoneA = pageItems.filter((item) => item.bbox[0] > 460 && item.bbox[1] < 620);
      const secondA = matchCandidateZone(zoneA, remainingNorm, curTwoCol);
      if (secondA) {
        const resolved: CitationHighlight[] = [
          ...primary,
          {
            pdf_page: pageNum,
            bbox: secondA,
            kind: block.block_type,
            source_block_id: block.block_id,
          },
        ];
        cache.set(cacheKey, resolved);
        return resolved;
      }
    }

    // Step 3B：下一页上半区候选区（双栏优先左半栏）
    if (bbox[3] > 650 && pageNum < pdfDoc.numPages) {
      const nextItems = await extractNormalizedItems(pdfDoc, pageNum + 1, getCachedTextContent);
      const nextTwoCol = isTwoColumnPage(nextItems);
      const zoneB = nextTwoCol
        ? nextItems.filter((item) => item.bbox[1] < 580 && item.bbox[2] < 540)
        : nextItems.filter((item) => item.bbox[1] < 580);
      const secondB = matchCandidateZone(zoneB, remainingNorm, nextTwoCol);
      if (secondB) {
        const resolved: CitationHighlight[] = [
          ...primary,
          {
            pdf_page: pageNum + 1,
            bbox: secondB,
            kind: block.block_type,
            source_block_id: block.block_id,
          },
        ];
        cache.set(cacheKey, resolved);
        return resolved;
      }
    }

    cache.set(cacheKey, primary);
    return primary;
  } catch {
    return primary;
  }
}
