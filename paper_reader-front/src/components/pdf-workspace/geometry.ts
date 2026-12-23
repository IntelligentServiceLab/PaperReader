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

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * 渲染层非破坏性高亮规范化：
 * 仅对“真正水平相交 + 纵向错行 + 浅度重叠”的矩形对做中点微切并限制最大裁剪比例，
 * 既去除普通正文行间的多余贴合，又彻底保护多级公式、分式、上下标不被腰斩。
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

  valid.sort((a, b) => (Math.abs(a[1] - b[1]) < 4 ? a[0] - b[0] : a[1] - b[1]));

  // 双遍计算：先基于原始坐标逐对记录目标边界，再统一应用，避免同行多片段因顺序修改导致高度不齐
  const trimTop = valid.map((r) => r[1]);
  const trimBottom = valid.map((r) => r[3]);
  const halfGap = HIGHLIGHT_LINE_GAP / 2;

  for (let i = 0; i < valid.length; i += 1) {
    const p = valid[i];
    const pH = p[3] - p[1];
    for (let j = i + 1; j < valid.length; j += 1) {
      const c = valid[j];
      // 按 y0 升序排列后，一旦 c 顶部已低于 p 底部，后续矩形不可能再与 p 垂直重叠
      if (c[1] >= p[3]) break;

      const horizOverlap = Math.min(p[2], c[2]) - Math.max(p[0], c[0]);
      if (horizOverlap < MIN_HORIZ_OVERLAP) continue;

      // 必须是真正上下错开的两行（排除同行碎片段、行内上标/下标等嵌套情况）
      const isStaggeredRows =
        c[1] > p[1] + MIN_ROW_STAGGER && c[3] > p[3] + MIN_ROW_STAGGER;
      if (!isStaggeredRows) continue;

      const cH = c[3] - c[1];
      const overlapY = p[3] - c[1];
      const minH = Math.min(pH, cH);
      // 深度重叠通常是公式分子/分母或 pdf.js 异常行盒，交给合成组隔离防叠色，不做破坏性裁剪
      if (minH <= 0 || overlapY / minH > MAX_SHALLOW_OVERLAP_RATIO) continue;

      const mid = (p[3] + c[1]) / 2;
      const pMinBottom = Math.max(p[1] + HIGHLIGHT_MIN_HEIGHT, p[3] - pH * MAX_TRIM_HEIGHT_RATIO);
      const cMaxTop = Math.min(c[3] - HIGHLIGHT_MIN_HEIGHT, c[1] + cH * MAX_TRIM_HEIGHT_RATIO);

      const candidatePrevBottom = Math.max(pMinBottom, mid - halfGap);
      const candidateCurTop = Math.min(cMaxTop, mid + halfGap);

      trimBottom[i] = Math.min(trimBottom[i], candidatePrevBottom);
      trimTop[j] = Math.max(trimTop[j], candidateCurTop);
    }
  }

  // 轻微上下内收（约 3%，上限 0.8），剥离多余 line-height 空白
  const result: BBox[] = [];
  for (let i = 0; i < valid.length; i += 1) {
    const x0 = valid[i][0];
    const x1 = valid[i][2];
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
