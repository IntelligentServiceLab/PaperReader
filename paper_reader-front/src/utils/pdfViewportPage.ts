/**
 * 单一事实源 PDF 视口阅读基线计算工具（零 DOM 依赖）。
 * 工具栏当前页码 currentPage 与目录 Scroll Spy 锚点 anchor.page 统一基于同一条阅读线
 * `probeY = viewTop + clientHeight * probeRatio`（默认 0.18），
 * 从数学上保证 `currentPage === anchor.page` 恒成立，避免宽屏同屏多页时两者分裂。
 */

export const DEFAULT_VIEWPORT_PROBE_RATIO = 0.18;
const BOTTOM_SNAP_TOLERANCE_PX = 4;

export interface PageLayoutBox {
  page: number;
  top: number;
  height: number;
}

export interface ViewportReadingPosition {
  currentPage: number;
  anchor: { page: number; yNorm: number };
}

export interface ComputeViewportReadingPositionParams {
  viewTop: number;
  clientHeight: number;
  scrollHeight: number;
  pages: PageLayoutBox[];
  probeRatio?: number;
}

function clampYNorm(value: number): number {
  return Math.round(Math.min(1000, Math.max(0, value)));
}

export function computeViewportReadingPosition({
  viewTop,
  clientHeight,
  scrollHeight,
  pages,
  probeRatio = DEFAULT_VIEWPORT_PROBE_RATIO,
}: ComputeViewportReadingPositionParams): ViewportReadingPosition | null {
  if (!pages.length) return null;

  const sorted = [...pages].sort((a, b) => a.page - b.page);
  const safeClientHeight = Math.max(0, clientHeight);
  const safeProbeRatio = Math.min(1, Math.max(0, probeRatio));
  const probeY = viewTop + safeClientHeight * safeProbeRatio;

  let target = sorted[0];
  for (const box of sorted) {
    if (box.top <= probeY) {
      target = box;
    } else {
      break;
    }
  }

  let yNorm = clampYNorm(((probeY - target.top) / Math.max(1, target.height)) * 1000);

  // 末页触底平滑兜底：极短末页无法越过顶部 18% 阅读线时，触底后同步切到末页
  const last = sorted[sorted.length - 1];
  const viewBottom = viewTop + safeClientHeight;
  const reachedBottom =
    scrollHeight > safeClientHeight && viewBottom >= scrollHeight - BOTTOM_SNAP_TOLERANCE_PX;

  if (reachedBottom && target.page !== last.page && last.top < viewBottom) {
    target = last;
    yNorm = clampYNorm(((viewBottom - last.top) / Math.max(1, last.height)) * 1000);
  }

  return {
    currentPage: target.page,
    anchor: {
      page: target.page,
      yNorm,
    },
  };
}
