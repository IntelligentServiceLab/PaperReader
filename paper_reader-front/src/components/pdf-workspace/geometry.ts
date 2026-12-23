import type { CSSProperties } from 'react';
import type { BBox } from '../../types/workbench';

export function bboxToStyle(bbox: BBox): CSSProperties {
  const [x0, y0, x1, y1] = bbox;
  return {
    left: `${(x0 / 10).toFixed(2)}%`,
    top: `${(y0 / 10).toFixed(2)}%`,
    width: `${(Math.max(1, x1 - x0) / 10).toFixed(2)}%`,
    height: `${(Math.max(1, y1 - y0) / 10).toFixed(2)}%`,
  };
}

const HIGHLIGHT_LINE_GAP = 0.6;
const HIGHLIGHT_MIN_HEIGHT = 1.5;
/** 仅在相邻行存在“浅度垂直重叠”（典型行高余量）时切平，避免误切公式分式/上下标。 */
const MAX_SHALLOW_OVERLAP_RATIO = 0.35;
/** 单个矩形因行间切平允许被裁剪的最大高度比例，防止任何异常跨度将其腰斩或变删除线。 */
const MAX_TRIM_HEIGHT_RATIO = 0.25;
/** 判定两个矩形属于“真正上下错行”的最小纵向偏移阈值（归一化单位）。 */
const MIN_ROW_STAGGER = 2;
/** 忽略极窄水平擦边（如斜体字距溢出），避免无关相邻公式块互相裁剪。 */
const MIN_HORIZ_OVERLAP = 1.5;
/** 同行水平合并最大允许间隙（覆盖词间距与 LaTeX 行内公式关系符留白，同时避免桥接双栏中缝）。 */
const INTRA_LINE_MAX_GAP = 18;
/** 判定两个宽主文本片段属于同一视觉行的最小垂直重合比例。 */
const ROW_ANCHOR_OVERLAP_RATIO = 0.45;
/** 窄离群片段（如上标 N、I、G 或下标）被主行吸收时的水平贴合容差。 */
const OUTLIER_HORIZ_PAD = 12;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 按宽度加权计算中位数，用于提取整行的“稳态基线/行高”，天然免疫窄上标/下标尖刺。 */
function weightedMedian(pairs: Array<{ value: number; weight: number }>): number {
  if (pairs.length === 0) return 0;
  if (pairs.length === 1) return pairs[0].value;
  const sorted = [...pairs].sort((a, b) => a.value - b.value);
  const totalWeight = sorted.reduce((sum, item) => sum + item.weight, 0);
  const half = totalWeight / 2;
  let acc = 0;
  for (const item of sorted) {
    acc += item.weight;
    if (acc >= half) return item.value;
  }
  return sorted[sorted.length - 1].value;
}

interface LineCluster {
  /** 由主文本片段维护的稳态纵向锚点（不被窄上标/下标拉高拉低）。 */
  anchorY0: number;
  anchorY1: number;
  /** 当前行簇已覆盖的水平包络（用于判断窄上标是否落在该行内部）。 */
  minX: number;
  maxX: number;
  rects: BBox[];
}

/**
 * 参考 Zotero / 小绿鲸的整行归一化：
 * 1. 主锚点优先聚类：按宽度降序先用正文主片段建立视觉行基线，再吸收窄上标/下标离群尖刺；
 * 2. 同栏同行水平合并：将碎成多块的 `[F^N, F^I, F^G]` 或行内公式连成平滑连续矩形，
 *    并用“按宽度加权中位数”确定稳态 `[y0, y1]`，彻底消除上标捅进上一行与内部竖线；
 * 3. 非破坏性浅度重叠微切：仅对真正水平相交、纵向错行且重叠 ≤ 35% 的行对做双遍微切，保护分式。
 */
export function normalizeHighlightRectsForRender(rects: BBox[]): BBox[] {
  const valid: BBox[] = [];
  for (const r of rects) {
    if (!Array.isArray(r) || r.length < 4) continue;
    const x0 = Math.min(r[0], r[2]);
    const y0 = Math.min(r[1], r[3]);
    const x1 = Math.max(r[0], r[2]);
    const y1 = Math.max(r[1], r[3]);
    if (x1 - x0 <= 0 || y1 - y0 <= 0) continue;
    valid.push([x0, y0, x1, y1]);
  }

  if (valid.length === 0) return [];
  if (valid.length === 1) {
    const [x0, y0, x1, y1] = valid[0];
    const h = y1 - y0;
    const inset = h > 8 ? Math.min(h * 0.03, 0.8) : 0;
    return [[round1(x0), round1(y0 + inset), round1(x1), round1(y1 - inset)]];
  }

  // 第一阶段：按宽度降序聚类，让宽主文本片段先定下每一行的稳态基线
  const byWidthDesc = [...valid].sort((a, b) => b[2] - b[0] - (a[2] - a[0]));
  const clusters: LineCluster[] = [];

  for (const rect of byWidthDesc) {
    const [rx0, ry0, rx1, ry1] = rect;
    const rw = rx1 - rx0;
    const rh = ry1 - ry0;

    let bestCluster: LineCluster | null = null;
    let bestScore = -1;

    for (const cluster of clusters) {
      const overlapY = Math.min(cluster.anchorY1, ry1) - Math.max(cluster.anchorY0, ry0);
      if (overlapY <= 0) continue;

      const anchorH = cluster.anchorY1 - cluster.anchorY0;
      const minH = Math.min(anchorH, rh);
      const overlapRatio = minH > 0 ? overlapY / minH : 0;

      if (overlapRatio >= ROW_ANCHOR_OVERLAP_RATIO) {
        if (overlapRatio > bestScore) {
          bestScore = overlapRatio;
          bestCluster = cluster;
        }
        continue;
      }

      // 针对窄且被拉高的上标/下标尖刺（如 N、I、G）：只要水平落在当前行包络内且纵向上有交集即吸收
      const isNarrowSpike = rw < 28 && rx0 >= cluster.minX - OUTLIER_HORIZ_PAD && rx1 <= cluster.maxX + OUTLIER_HORIZ_PAD;
      if (isNarrowSpike) {
        const horizContained = rx0 >= cluster.minX && rx1 <= cluster.maxX;
        const spikeScore = (horizContained ? 0.35 : 0.2) + overlapY / Math.max(anchorH, 1) * 0.1;
        if (spikeScore > bestScore) {
          bestScore = spikeScore;
          bestCluster = cluster;
        }
      }
    }

    if (bestCluster) {
      bestCluster.rects.push(rect);
      bestCluster.minX = Math.min(bestCluster.minX, rx0);
      bestCluster.maxX = Math.max(bestCluster.maxX, rx1);
      // 仅在常规宽度与常规高度的片段加入时更新锚点，防止尖刺污染基线
      const anchorH = bestCluster.anchorY1 - bestCluster.anchorY0;
      if (rw >= 20 && rh >= anchorH * 0.7 && rh <= anchorH * 1.35) {
        bestCluster.anchorY0 = weightedMedian(
          bestCluster.rects.map((item) => ({ value: item[1], weight: Math.max(1, item[2] - item[0]) }))
        );
        bestCluster.anchorY1 = weightedMedian(
          bestCluster.rects.map((item) => ({ value: item[3], weight: Math.max(1, item[2] - item[0]) }))
        );
      }
    } else {
      clusters.push({
        anchorY0: ry0,
        anchorY1: ry1,
        minX: rx0,
        maxX: rx1,
        rects: [rect],
      });
    }
  }

  // 第二阶段：行簇内按水平间距切分连续段（防跨栏桥接），并用按宽加权中位数统一行高
  const mergedLines: BBox[] = [];
  for (const cluster of clusters) {
    cluster.rects.sort((a, b) => a[0] - b[0]);

    const segments: BBox[][] = [];
    for (const rect of cluster.rects) {
      const lastSeg = segments[segments.length - 1];
      if (!lastSeg) {
        segments.push([rect]);
        continue;
      }
      const prevMaxX = lastSeg[lastSeg.length - 1][2];
      if (rect[0] <= prevMaxX + INTRA_LINE_MAX_GAP) {
        lastSeg.push(rect);
      } else {
        segments.push([rect]);
      }
    }

    for (const seg of segments) {
      const segX0 = Math.min(...seg.map((item) => item[0]));
      const segX1 = Math.max(...seg.map((item) => item[2]));
      const segY0 = weightedMedian(
        seg.map((item) => ({ value: item[1], weight: Math.max(1, item[2] - item[0]) }))
      );
      const segY1 = weightedMedian(
        seg.map((item) => ({ value: item[3], weight: Math.max(1, item[2] - item[0]) }))
      );
      if (segX1 > segX0 && segY1 > segY0) {
        mergedLines.push([segX0, segY0, segX1, segY1]);
      }
    }
  }

  if (mergedLines.length === 0) return [];
  mergedLines.sort((a, b) => (Math.abs(a[1] - b[1]) < 4 ? a[0] - b[0] : a[1] - b[1]));

  // 第三阶段：双遍非破坏性浅度重叠微切（保留普通正文行间呼吸缝，不误切公式）
  const trimTop = mergedLines.map((r) => r[1]);
  const trimBottom = mergedLines.map((r) => r[3]);
  const halfGap = HIGHLIGHT_LINE_GAP / 2;

  for (let i = 0; i < mergedLines.length; i += 1) {
    const p = mergedLines[i];
    const pH = p[3] - p[1];
    for (let j = i + 1; j < mergedLines.length; j += 1) {
      const c = mergedLines[j];
      if (c[1] >= p[3]) break;

      const horizOverlap = Math.min(p[2], c[2]) - Math.max(p[0], c[0]);
      if (horizOverlap < MIN_HORIZ_OVERLAP) continue;

      const isStaggeredRows =
        c[1] > p[1] + MIN_ROW_STAGGER && c[3] > p[3] + MIN_ROW_STAGGER;
      if (!isStaggeredRows) continue;

      const cH = c[3] - c[1];
      const overlapY = p[3] - c[1];
      const minH = Math.min(pH, cH);
      if (minH <= 0 || overlapY / minH > MAX_SHALLOW_OVERLAP_RATIO) continue;

      const mid = (p[3] + c[1]) / 2;
      const pMinBottom = Math.max(p[1] + HIGHLIGHT_MIN_HEIGHT, p[3] - pH * MAX_TRIM_HEIGHT_RATIO);
      const cMaxTop = Math.min(c[3] - HIGHLIGHT_MIN_HEIGHT, c[1] + cH * MAX_TRIM_HEIGHT_RATIO);

      trimBottom[i] = Math.min(trimBottom[i], Math.max(pMinBottom, mid - halfGap));
      trimTop[j] = Math.max(trimTop[j], Math.min(cMaxTop, mid + halfGap));
    }
  }

  // 第四阶段：轻微上下内收（约 3%，上限 0.8），剥离多余 line-height 空白
  const result: BBox[] = [];
  for (let i = 0; i < mergedLines.length; i += 1) {
    const x0 = mergedLines[i][0];
    const x1 = mergedLines[i][2];
    const y0 = trimTop[i];
    const y1 = trimBottom[i];
    const h = y1 - y0;
    const inset = h > 8 ? Math.min(h * 0.03, 0.8) : 0;
    const finalY0 = y0 + inset;
    const finalY1 = y1 - inset;
    if (finalY1 - finalY0 >= HIGHLIGHT_MIN_HEIGHT) {
      result.push([round1(x0), round1(finalY0), round1(x1), round1(finalY1)]);
    } else {
      result.push([round1(x0), round1(y0), round1(x1), round1(y1)]);
    }
  }
  return result;
}

const EQUATION_HIT_PADDING = 1.5;
const EQUATION_MIN_OVERLAP_RATIO = 0.5;
/** 右对齐公式编号 (n) 相对公式主体的纵向对齐容差（归一化单位）。 */
const EQUATION_NUM_Y_PAD = 4;
/** 公式编号矩形宽度上限（如 (8)、(3.14)、（12a）远窄于正文行）。 */
const EQUATION_NUM_MAX_WIDTH = 110;
/** 公式编号矩形高度上限兜底（应对公式主体较矮时的单行编号）。 */
const EQUATION_NUM_MIN_BAND_HEIGHT = 28;

function isRectInsideBBox(rect: BBox, box: BBox): boolean {
  const [rx0, ry0, rx1, ry1] = rect;
  const [bx0, by0, bx1, by1] = box;
  const rw = Math.max(0, rx1 - rx0);
  const rh = Math.max(0, ry1 - ry0);
  const rectArea = rw * rh;
  if (rectArea <= 0) return false;

  const cx = (rx0 + rx1) / 2;
  const cy = (ry0 + ry1) / 2;
  if (
    cx >= bx0 - EQUATION_HIT_PADDING &&
    cx <= bx1 + EQUATION_HIT_PADDING &&
    cy >= by0 - EQUATION_HIT_PADDING &&
    cy <= by1 + EQUATION_HIT_PADDING
  ) {
    return true;
  }

  const ix = Math.max(0, Math.min(rx1, bx1) - Math.max(rx0, bx0));
  const iy = Math.max(0, Math.min(ry1, by1) - Math.max(ry0, by0));
  return (ix * iy) / rectArea >= EQUATION_MIN_OVERLAP_RATIO;
}

/**
 * 判断候选矩形是否为独立公式右侧对齐的编号（如 (8)、（3.2）、[10a]）：
 * 1. 与公式块处于同一纵向高度带且位于其右侧；
 * 2. 尺寸紧凑（远窄于正文行）；
 * 3. 不落在任何正文/标题块内，且公式与编号之间没有正文块隔开（防止双栏跨栏误杀）。
 */
function isEquationNumberRect(rect: BBox, eqBox: BBox, textBBoxes?: BBox[]): boolean {
  const [rx0, ry0, rx1, ry1] = rect;
  const [, ey0, ex1, ey1] = eqBox;
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;
  const eqH = ey1 - ey0;
  if (rw <= 0 || rh <= 0) return false;

  const cy = (ry0 + ry1) / 2;
  const inSameYBand = cy >= ey0 - EQUATION_NUM_Y_PAD && cy <= ey1 + EQUATION_NUM_Y_PAD;
  const onRightOfEq = rx0 >= ex1 - 4;
  const compactSize =
    rw <= EQUATION_NUM_MAX_WIDTH && rh <= Math.max(eqH, EQUATION_NUM_MIN_BAND_HEIGHT) + 8;

  if (!inSameYBand || !onRightOfEq || !compactSize) return false;

  if (textBBoxes && textBBoxes.length > 0) {
    if (textBBoxes.some((tb) => isRectInsideBBox(rect, tb))) {
      return false;
    }
    // 防止双栏排版下，左栏公式误吞右栏同高度带的孤立短词
    const separatedByText = textBBoxes.some((tb) => {
      const tbOverlapsY = tb[3] > ey0 - EQUATION_NUM_Y_PAD && tb[1] < ey1 + EQUATION_NUM_Y_PAD;
      const tbBetweenX = tb[2] > ex1 && tb[0] < rx0;
      return tbOverlapsY && tbBetweenX;
    });
    if (separatedByText) return false;
  }

  return true;
}

/**
 * 逻辑层过滤：剔除落在独立公式块 bbox 内的划词矩形，以及同高度带右侧的公式编号 (n)。
 * 跨段连选经过公式时仅高亮正文；纯选中公式（含编号）时返回空数组，交由浮层引导「框选提问」。
 */
export function filterOutEquationRects(
  rects: BBox[],
  equationBBoxes?: BBox[],
  textBBoxes?: BBox[]
): BBox[] {
  if (!equationBBoxes || equationBBoxes.length === 0 || rects.length === 0) {
    return rects;
  }
  return rects.filter(
    (rect) =>
      !equationBBoxes.some(
        (eqBox) => isRectInsideBBox(rect, eqBox) || isEquationNumberRect(rect, eqBox, textBBoxes)
      )
  );
}

export function extractNormalizedLineRects(range: Range, pageRect: DOMRect): BBox[] {
  const raw: BBox[] = [];
  for (const r of Array.from(range.getClientRects())) {
    if (r.width <= 1.5 || r.height <= 1.5) continue;
    if (
      r.right <= pageRect.left ||
      r.left >= pageRect.right ||
      r.bottom <= pageRect.top ||
      r.top >= pageRect.bottom
    ) {
      continue;
    }
    const left = Math.max(pageRect.left, r.left);
    const top = Math.max(pageRect.top, r.top);
    const right = Math.min(pageRect.right, r.right);
    const bottom = Math.min(pageRect.bottom, r.bottom);
    const x0 = Math.round(((left - pageRect.left) / pageRect.width) * 10000) / 10;
    const y0 = Math.round(((top - pageRect.top) / pageRect.height) * 10000) / 10;
    const x1 = Math.round(((right - pageRect.left) / pageRect.width) * 10000) / 10;
    const y1 = Math.round(((bottom - pageRect.top) / pageRect.height) * 10000) / 10;
    if (x1 - x0 >= 1.5 && y1 - y0 >= 1.5) {
      raw.push([x0, y0, x1, y1]);
    }
  }

  // 提取阶段仅做同行水平合并，保留原始行框作为无损真源；跨行微切统一留给渲染层非破坏性派生
  if (raw.length <= 1) return raw;
  raw.sort((a, b) => (Math.abs(a[1] - b[1]) < 4 ? a[0] - b[0] : a[1] - b[1]));

  const merged: BBox[] = [raw[0]];
  for (let i = 1; i < raw.length; i += 1) {
    const cur = raw[i];
    const prev = merged[merged.length - 1];
    if (
      Math.abs(prev[1] - cur[1]) < 6 &&
      Math.abs(prev[3] - cur[3]) < 6 &&
      cur[0] <= prev[2] + 8
    ) {
      merged[merged.length - 1] = [
        Math.min(prev[0], cur[0]),
        Math.min(prev[1], cur[1]),
        Math.max(prev[2], cur[2]),
        Math.max(prev[3], cur[3]),
      ];
    } else {
      merged.push(cur);
    }
  }
  return merged;
}
