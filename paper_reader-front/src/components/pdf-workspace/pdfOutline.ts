import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { BBox, TocItem } from '../../types/workbench';

/** 从 pdf.js 原生书签树解析出的扁平大纲条目（未与 MinerU 对齐前）。 */
export interface RawOutlineEntry {
  title: string;
  level: number;
  pdf_page: number;
  /** 0–1000 归一化页面纵向坐标（左上为 0，页底为 1000） */
  yNorm: number;
  /** 是否成功从 PDF destination 中解析出了精确纵向坐标 */
  hasPreciseY: boolean;
}

/** pdf.js getOutline() 返回的树节点最小结构约束（兼容单元测试替身）。 */
export interface PdfOutlineNode {
  title?: string | null;
  dest?: string | unknown[] | null;
  items?: PdfOutlineNode[];
}

const SOFT_HYPHEN = '\u00AD';
const LIGATURE_MAP: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'ft',
  '\uFB06': 'st',
};

const LEADING_NUM_RE = /^(?:appendix\s+)?(?:\d+(?:\.\d+)*|[a-z](?:\.\d+)*|[ivxlcdm]+)\.?\s+/i;

/** 规范化标题文本用于书签与 MinerU 目录之间的模糊匹配。 */
export function normalizeTocTitleForMatch(rawTitle: string): string {
  let expanded = '';
  for (let i = 0; i < rawTitle.length; i += 1) {
    const ch = rawTitle[i];
    if (ch === SOFT_HYPHEN) continue;
    expanded += LIGATURE_MAP[ch] ?? ch;
  }
  return expanded
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingNumber(normTitle: string): string {
  return normTitle.replace(LEADING_NUM_RE, '').trim();
}

function computeTitleSimilarity(outlineTitle: string, mineruTitle: string): number {
  const normA = normalizeTocTitleForMatch(outlineTitle);
  const normB = normalizeTocTitleForMatch(mineruTitle);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1.0;

  const stripA = stripLeadingNumber(normA);
  const stripB = stripLeadingNumber(normB);
  if (stripA && stripB && stripA === stripB) return 0.95;

  const shorter = normA.length <= normB.length ? normA : normB;
  const longer = normA.length <= normB.length ? normB : normA;
  if (shorter.length >= 4 && longer.includes(shorter)) return 0.8;

  if (stripA && stripB) {
    const sShort = stripA.length <= stripB.length ? stripA : stripB;
    const sLong = stripA.length <= stripB.length ? stripB : stripA;
    if (sShort.length >= 4 && sLong.includes(sShort)) return 0.78;
  }

  // CJK 无空格标题采用 2-gram 交并比，英文按词集合计算 Jaccard 相似度
  const hasCjk = /[\u4e00-\u9fff]/.test(normA + normB);
  if (hasCjk) {
    const cjkA = (stripA || normA).replace(/\s+/g, '');
    const cjkB = (stripB || normB).replace(/\s+/g, '');
    if (cjkA.length >= 2 && cjkB.length >= 2) {
      const gramsA = new Set<string>();
      const gramsB = new Set<string>();
      for (let i = 0; i < cjkA.length - 1; i += 1) gramsA.add(cjkA.slice(i, i + 2));
      for (let i = 0; i < cjkB.length - 1; i += 1) gramsB.add(cjkB.slice(i, i + 2));
      let hit = 0;
      for (const g of gramsA) if (gramsB.has(g)) hit += 1;
      return hit / Math.max(1, gramsA.size + gramsB.size - hit);
    }
    return 0;
  }

  const tokensA = new Set((stripA || normA).split(' ').filter((t) => t.length > 0));
  const tokensB = new Set((stripB || normB).split(' ').filter((t) => t.length > 0));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let inter = 0;
  for (const t of tokensA) if (tokensB.has(t)) inter += 1;
  return inter / (tokensA.size + tokensB.size - inter);
}

/** 从 PDF explicit destination 数组中提取目标纵向 PDF 用户空间坐标 top。 */
function extractDestTop(destArray: unknown[]): number | null {
  const modeObj = destArray[1];
  const modeName =
    modeObj && typeof modeObj === 'object' && 'name' in modeObj
      ? String((modeObj as { name?: unknown }).name ?? '')
      : '';
  let rawTop: unknown = null;
  if (modeName === 'XYZ') {
    rawTop = destArray[3];
  } else if (modeName === 'FitH' || modeName === 'FitBH') {
    rawTop = destArray[2];
  } else if (modeName === 'FitR') {
    rawTop = destArray[5];
  }
  return typeof rawTop === 'number' && Number.isFinite(rawTop) ? rawTop : null;
}

/**
 * 读取 PDF 文档原生嵌入书签（/Outlines）并解析为带归一化坐标的扁平大纲列表。
 *
 * 参数：
 *   pdfDoc：已加载的 pdf.js `PDFDocumentProxy` 实例。
 * 返回：
 *   按阅读顺序展平的原生书签列表；若文档无原生书签或解析异常则返回空数组（供上层无感回退 MinerU 目录）。
 */
export async function extractPdfOutlineEntries(
  pdfDoc: PDFDocumentProxy
): Promise<RawOutlineEntry[]> {
  let outline: PdfOutlineNode[] | null = null;
  try {
    outline = (await pdfDoc.getOutline()) as PdfOutlineNode[] | null;
  } catch {
    return [];
  }
  if (!outline || outline.length === 0) return [];

  const viewportCache = new Map<
    number,
    { height: number; convertToViewportPoint: (x: number, y: number) => [number, number] }
  >();

  const getPageViewport = async (pdfPage: number) => {
    const cached = viewportCache.get(pdfPage);
    if (cached) return cached;
    const page = await pdfDoc.getPage(pdfPage);
    const vp = page.getViewport({ scale: 1.0 });
    const entry = {
      height: vp.height,
      convertToViewportPoint: (x: number, y: number): [number, number] => {
        const pt = vp.convertToViewportPoint(x, y);
        return [pt[0], pt[1]];
      },
    };
    viewportCache.set(pdfPage, entry);
    return entry;
  };

  const resolveDestination = async (
    dest: PdfOutlineNode['dest']
  ): Promise<{ pdf_page: number; yNorm: number; hasPreciseY: boolean } | null> => {
    if (!dest) return null;
    let destArray: unknown[] | null = null;
    try {
      if (typeof dest === 'string') {
        destArray = (await pdfDoc.getDestination(dest)) as unknown[] | null;
      } else if (Array.isArray(dest)) {
        destArray = dest;
      }
    } catch {
      return null;
    }
    if (!destArray || destArray.length === 0) return null;

    const pageRef = destArray[0];
    let pageIndex = -1;
    try {
      if (typeof pageRef === 'number' && Number.isInteger(pageRef)) {
        pageIndex = pageRef;
      } else if (pageRef && typeof pageRef === 'object') {
        pageIndex = await pdfDoc.getPageIndex(
          pageRef as Parameters<PDFDocumentProxy['getPageIndex']>[0]
        );
      }
    } catch {
      return null;
    }

    const pdfPage = pageIndex + 1;
    if (pdfPage < 1 || pdfPage > pdfDoc.numPages) return null;

    const rawTop = extractDestTop(destArray);
    if (rawTop === null) {
      return { pdf_page: pdfPage, yNorm: 0, hasPreciseY: false };
    }

    try {
      const vp = await getPageViewport(pdfPage);
      if (vp.height <= 0) {
        return { pdf_page: pdfPage, yNorm: 0, hasPreciseY: false };
      }
      const [, vy] = vp.convertToViewportPoint(0, rawTop);
      const yNorm = Math.max(0, Math.min(1000, Math.round((vy / vp.height) * 1000)));
      return { pdf_page: pdfPage, yNorm, hasPreciseY: true };
    } catch {
      return { pdf_page: pdfPage, yNorm: 0, hasPreciseY: false };
    }
  };

  const results: RawOutlineEntry[] = [];

  const traverse = async (nodes: PdfOutlineNode[], depth: number): Promise<number | null> => {
    let firstValidPage: number | null = null;
    const clampedLevel = Math.max(1, Math.min(depth, 4));

    for (const node of nodes) {
      const title = (node.title ?? '').replace(/\s+/g, ' ').trim();
      const resolved = await resolveDestination(node.dest);
      const insertIdx = results.length;

      if (title) {
        if (resolved) {
          results.push({
            title,
            level: clampedLevel,
            pdf_page: resolved.pdf_page,
            yNorm: resolved.yNorm,
            hasPreciseY: resolved.hasPreciseY,
          });
          if (firstValidPage === null) firstValidPage = resolved.pdf_page;
        } else {
          // 占位：若容器节点无 dest 但子节点有效，稍后用首个子节点页码补齐
          results.push({
            title,
            level: clampedLevel,
            pdf_page: -1,
            yNorm: 0,
            hasPreciseY: false,
          });
        }
      }

      let childFirstPage: number | null = null;
      if (Array.isArray(node.items) && node.items.length > 0) {
        childFirstPage = await traverse(node.items, depth + 1);
      }

      if (title && !resolved) {
        if (childFirstPage !== null) {
          results[insertIdx].pdf_page = childFirstPage;
          if (firstValidPage === null) firstValidPage = childFirstPage;
        } else {
          // 既无自身页码又无有效子节点，移除占位项防止出现非法页码
          results.splice(insertIdx, 1);
        }
      } else if (!resolved && firstValidPage === null && childFirstPage !== null) {
        firstValidPage = childFirstPage;
      }
    }

    return firstValidPage;
  };

  await traverse(outline, 1);
  return results;
}

/**
 * 将 PDF 原生书签与后端 MinerU 目录对齐，输出可直接驱动目录高亮追踪与译文联动的 `TocItem[]`。
 *
 * - 始终保留原生书签的干净 `title` 与 `level`（免受附录 Prompt 框等伪标题污染）；
 * - 同页匹配成功时回填 MinerU 的 `source_block_id` 与精准标题 `bbox`（保障 A2 译文联动与脉冲框）；
 * - 未匹配时若含精确纵坐标 `yNorm`，生成合成定位 `bbox` 并标记 `isSyntheticBBox: true`
 *   （仍支持精准滚到标题高度与目录滚动跟随，但不绘制全宽假脉冲框）。
 */
export function alignOutlineWithMineruToc(
  outlineEntries: RawOutlineEntry[],
  mineruToc: TocItem[]
): TocItem[] {
  if (outlineEntries.length === 0) return mineruToc;

  const usedMineruIndices = new Set<number>();

  return outlineEntries.map((entry) => {
    let bestIdx = -1;
    let bestScore = -1;

    for (let i = 0; i < mineruToc.length; i += 1) {
      if (usedMineruIndices.has(i)) continue;
      const cand = mineruToc[i];
      if (cand.pdf_page !== entry.pdf_page) continue;

      const titleScore = computeTitleSimilarity(entry.title, cand.title);
      const hasCandY = Array.isArray(cand.bbox) && cand.bbox.length === 4;
      const yDist =
        entry.hasPreciseY && hasCandY ? Math.abs(cand.bbox![1] - entry.yNorm) : null;

      const strongTitleMatch = titleScore >= 0.75 && (yDist === null || yDist <= 180);
      const nearLineMatch = titleScore >= 0.5 && yDist !== null && yDist <= 40;
      if (!strongTitleMatch && !nearLineMatch) continue;

      const combinedScore = titleScore - (yDist ?? 0) / 2000;
      if (combinedScore > bestScore) {
        bestScore = combinedScore;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      usedMineruIndices.add(bestIdx);
      const matched = mineruToc[bestIdx];
      return {
        title: entry.title,
        level: entry.level,
        pdf_page: entry.pdf_page,
        source_block_id: matched.source_block_id,
        bbox: matched.bbox ?? null,
        source: 'pdf_outline',
        isSyntheticBBox: false,
      };
    }

    const syntheticBBox: BBox | null = entry.hasPreciseY
      ? [0, entry.yNorm, 1000, Math.min(1000, entry.yNorm + 24)]
      : null;

    return {
      title: entry.title,
      level: entry.level,
      pdf_page: entry.pdf_page,
      bbox: syntheticBBox,
      source: 'pdf_outline',
      isSyntheticBBox: true,
    };
  });
}
