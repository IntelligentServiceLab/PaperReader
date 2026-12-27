import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

/** 单页底层全页 Canvas 与高清局部层共享的像素预算（16M px ≈ 64MB RGBA，兼容 Safari/低配机防白屏）。 */
export const MAX_CANVAS_PIXELS = 16_000_000;
/** 单边纹理尺寸硬上限，避免高分屏超宽/超高视口触及 GPU 纹理限制。 */
const MAX_CANVAS_DIM = 8192;
/** 视口局部高清层四周安全预留边距（CSS px），小幅滚动不暴露接缝、不反复重绘。 */
const DETAIL_OVERSCAN_CSS_PX = 220;
/** 判定当前已渲染局部块是否仍足够覆盖可见区域的容差（CSS px）。 */
const COVER_MARGIN_CSS_PX = 36;

export function getTargetRasterDpr(devicePixelRatio: number): number {
  return Math.min(Math.max(devicePixelRatio || 1, 2), 3);
}

interface DetailPatchMeta {
  key: string;
  relX0: number;
  relY0: number;
  relX1: number;
  relY1: number;
}

interface UseHighZoomDetailLayerOptions {
  pdfDoc: PDFDocumentProxy | null;
  pageNum: number;
  scale: number;
  renderScale: number;
  devicePixelRatio: number;
  isVisible: boolean;
  viewportVersion: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  detailSlotRef: RefObject<HTMLDivElement | null>;
}

/** 立即移除局部高清层节点并归零 backing store，第一时间释放 GPU/RAM 显存。 */
function releaseDetailSlot(
  slot: HTMLDivElement | null,
  patchMetaRef: RefObject<DetailPatchMeta | null>
) {
  patchMetaRef.current = null;
  if (!slot) return;
  const prev = slot.firstElementChild as HTMLCanvasElement | null;
  slot.replaceChildren();
  if (prev) {
    prev.width = 0;
    prev.height = 0;
  }
}

/**
 * 方案 B：高倍缩放视口局部高清层（Viewport-Clipped High-Zoom Detail Layer）。
 *
 * 关键防抖/防闪设计：
 * - 不走 React state 存储 CSS 坐标，而是将新画布在离屏渲染完成后连同精确百分比定位样式一起
 *   通过 `slot.replaceChildren(offscreen)` 原子挂载，彻底消除“位图已换、位置下一帧才变”的 1 帧跳闪；
 * - 缩放回常规倍率（无需局部层）时交由底层整页 Canvas 绘制完成后的 `clearDetail` 回调同步回收，
 *   消除“高清层先消失 → 糊底露出 → 整页新图再出现”的闪烁；
 * - 定位坐标系直接取 `canvasRef`（内层内容盒），避免 1px 页面边框引发的亚像素偏移；
 * - 仅替换节点、零 `drawImage` 二次拷贝，峰值显存减半；被取消的离屏画布在 `catch/finally` 立即归零。
 */
export function useHighZoomDetailLayer({
  pdfDoc,
  pageNum,
  scale,
  renderScale,
  devicePixelRatio,
  isVisible,
  viewportVersion,
  scrollRef,
  canvasRef,
  detailSlotRef,
}: UseHighZoomDetailLayerOptions): () => void {
  const patchMetaRef = useRef<DetailPatchMeta | null>(null);

  const clearDetail = useCallback(() => {
    releaseDetailSlot(detailSlotRef.current, patchMetaRef);
  }, [detailSlotRef]);

  useEffect(() => {
    if (!pdfDoc || !isVisible) {
      releaseDetailSlot(detailSlotRef.current, patchMetaRef);
      return;
    }

    // 连续缩放过程中等待 renderScale 追平，避免动画中间态反复光栅化
    if (Math.abs(scale - renderScale) > 0.01) {
      return;
    }

    const contentEl = canvasRef.current;
    const scroller =
      scrollRef.current ?? (contentEl?.closest('.overflow-y-auto') as HTMLElement | null);
    if (!contentEl || !scroller || scroller.clientWidth <= 0 || scroller.clientHeight <= 0) {
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;
    const renderKey = `${pageNum}@${renderScale.toFixed(3)}@${devicePixelRatio.toFixed(3)}`;

    pdfDoc
      .getPage(pageNum)
      .then(async (page) => {
        if (cancelled) return;
        const viewport = page.getViewport({ scale: renderScale });
        const pageW = viewport.width;
        const pageH = viewport.height;
        if (pageW <= 0 || pageH <= 0) return;

        const rawDpr = getTargetRasterDpr(devicePixelRatio);
        const fullPagePixelCap = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, pageW * pageH));
        // 若整页 Canvas 已能跑满目标超采样倍率，保留当前局部层直到新底层整页绘制完毕再同步清除，防止退缩放闪烁
        if (fullPagePixelCap >= rawDpr - 0.02) {
          return;
        }

        const contentRect = contentEl.getBoundingClientRect();
        const scrollerRect = scroller.getBoundingClientRect();
        if (contentRect.width <= 0 || contentRect.height <= 0) return;

        // 计算该页内容盒落入滚动视口内的可见矩形（CSS px）
        const interLeft = Math.max(contentRect.left, scrollerRect.left);
        const interTop = Math.max(contentRect.top, scrollerRect.top);
        const interRight = Math.min(contentRect.right, scrollerRect.right);
        const interBottom = Math.min(contentRect.bottom, scrollerRect.bottom);
        if (interRight <= interLeft || interBottom <= interTop) {
          releaseDetailSlot(detailSlotRef.current, patchMetaRef);
          return;
        }

        // 转回页面归一化比例，再映射到 renderScale 坐标系，避免缩放尾帧微小偏差
        const visRelX0 = (interLeft - contentRect.left) / contentRect.width;
        const visRelY0 = (interTop - contentRect.top) / contentRect.height;
        const visRelX1 = (interRight - contentRect.left) / contentRect.width;
        const visRelY1 = (interBottom - contentRect.top) / contentRect.height;

        const marginRelX = COVER_MARGIN_CSS_PX / pageW;
        const marginRelY = COVER_MARGIN_CSS_PX / pageH;
        const existing = patchMetaRef.current;
        if (existing && existing.key === renderKey) {
          const coversLeft = existing.relX0 <= 0.0001 || existing.relX0 <= visRelX0 - marginRelX;
          const coversTop = existing.relY0 <= 0.0001 || existing.relY0 <= visRelY0 - marginRelY;
          const coversRight = existing.relX1 >= 0.9999 || existing.relX1 >= visRelX1 + marginRelX;
          const coversBottom = existing.relY1 >= 0.9999 || existing.relY1 >= visRelY1 + marginRelY;
          if (coversLeft && coversTop && coversRight && coversBottom) {
            return;
          }
        }

        const overscanRelX = DETAIL_OVERSCAN_CSS_PX / pageW;
        const overscanRelY = DETAIL_OVERSCAN_CSS_PX / pageH;
        const cssX0 = Math.max(0, Math.floor((visRelX0 - overscanRelX) * pageW));
        const cssY0 = Math.max(0, Math.floor((visRelY0 - overscanRelY) * pageH));
        const cssX1 = Math.min(Math.ceil(pageW), Math.ceil((visRelX1 + overscanRelX) * pageW));
        const cssY1 = Math.min(Math.ceil(pageH), Math.ceil((visRelY1 + overscanRelY) * pageH));
        const cssW = Math.max(1, cssX1 - cssX0);
        const cssH = Math.max(1, cssY1 - cssY0);

        const detailPixelCap = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssW * cssH));
        const dimCap = MAX_CANVAS_DIM / Math.max(cssW, cssH);
        const outputScale = Math.min(rawDpr, detailPixelCap, dimCap);
        const backingW = Math.max(1, Math.round(cssW * outputScale));
        const backingH = Math.max(1, Math.round(cssH * outputScale));
        const scaleX = backingW / cssW;
        const scaleY = backingH / cssH;

        const patchVp = page.getViewport({
          scale: renderScale,
          offsetX: -cssX0,
          offsetY: -cssY0,
        });

        const offscreen = document.createElement('canvas');
        offscreen.width = backingW;
        offscreen.height = backingH;
        const offCtx = offscreen.getContext('2d');
        if (!offCtx) {
          offscreen.width = 0;
          offscreen.height = 0;
          return;
        }

        let mounted = false;
        try {
          offCtx.setTransform(1, 0, 0, 1, 0, 0);
          renderTask = page.render({
            canvas: offscreen,
            viewport: patchVp,
            transform: [scaleX, 0, 0, scaleY, 0, 0],
          });
          await renderTask.promise;

          if (cancelled) return;
          const slot = detailSlotRef.current;
          if (!slot) return;

          const relX0 = cssX0 / pageW;
          const relY0 = cssY0 / pageH;
          const relX1 = Math.min(1, cssX1 / pageW);
          const relY1 = Math.min(1, cssY1 / pageH);

          // 在挂载前一次性写好定位与类名，replaceChildren 单帧原子切换（无 React 延迟帧）
          offscreen.className = 'absolute pointer-events-none block';
          offscreen.setAttribute('aria-hidden', 'true');
          offscreen.style.left = `${(relX0 * 100).toFixed(4)}%`;
          offscreen.style.top = `${(relY0 * 100).toFixed(4)}%`;
          offscreen.style.width = `${((cssW / pageW) * 100).toFixed(4)}%`;
          offscreen.style.height = `${((cssH / pageH) * 100).toFixed(4)}%`;

          const prev = slot.firstElementChild as HTMLCanvasElement | null;
          slot.replaceChildren(offscreen);
          mounted = true;
          patchMetaRef.current = { key: renderKey, relX0, relY0, relX1, relY1 };
          if (prev) {
            prev.width = 0;
            prev.height = 0;
          }
        } finally {
          if (!mounted) {
            offscreen.width = 0;
            offscreen.height = 0;
          }
        }
      })
      .catch(() => {
        // 缩放或滚动取消渲染属于预期行为
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [
    pdfDoc,
    pageNum,
    scale,
    renderScale,
    devicePixelRatio,
    isVisible,
    viewportVersion,
    scrollRef,
    canvasRef,
    detailSlotRef,
  ]);

  return clearDetail;
}
