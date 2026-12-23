import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';

import { MAX_ZOOM_SCALE, MIN_ZOOM_SCALE } from '../../pages/workbench/constants';

const MIN_SCALE = MIN_ZOOM_SCALE;
const MAX_SCALE = MAX_ZOOM_SCALE;
const MAX_AUTO_FIT_SCALE = 4.0;
// 指数缩放灵敏度：鼠标滚轮单格 deltaY≈100 约缩放 e^0.18≈1.20x，触控板微增量平滑连续
const ZOOM_SENSITIVITY = 0.0018;
// 单次滚轮事件像素限幅，避免高惯性甩动产生极端跳变
const MAX_WHEEL_DELTA_PX = 160;
const RENDER_SCALE_DEBOUNCE_MS = 200;

interface ZoomAnchor {
  pageNum: number;
  /** 锚点在该页内的水平/垂直归一化比例（允许超出 [0, 1]，兼容页间隙与页边留白） */
  relX: number;
  relY: number;
  /** 锚点相对于滚动容器视口左上角的偏移（px） */
  pointerX: number;
  pointerY: number;
  /** 是否为视口中心兜底锚点（侧栏/窗口尺寸变化后按最新中心重算偏移） */
  fromCenter: boolean;
}

interface UsePdfScaleOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  pageNodesRef: RefObject<Map<number, HTMLDivElement>>;
  pdfDoc: PDFDocumentProxy | null;
  scale: number;
  fitWidthMode: boolean;
  isResizingLayout: boolean;
  onAutoFitScale?: (nextScale: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onSetScale?: (nextScale: number) => void;
}

function normalizeWheelDeltaY(ev: WheelEvent): number {
  let delta = ev.deltaY;
  if (ev.deltaMode === 1) {
    // DOM_DELTA_LINE
    delta *= 16;
  } else if (ev.deltaMode === 2) {
    // DOM_DELTA_PAGE
    delta *= 400;
  }
  return Math.max(-MAX_WHEEL_DELTA_PX, Math.min(MAX_WHEEL_DELTA_PX, delta));
}

/** 管理缩放渲染防抖、适应宽度计算、双轴页内锚定与 rAF 帧合并指数连续缩放。 */
export function usePdfScale({
  scrollRef,
  pageNodesRef,
  pdfDoc,
  scale,
  fitWidthMode,
  isResizingLayout,
  onAutoFitScale,
  onZoomIn,
  onZoomOut,
  onSetScale,
}: UsePdfScaleOptions) {
  const onZoomInRef = useRef(onZoomIn);
  const onZoomOutRef = useRef(onZoomOut);
  const onSetScaleRef = useRef(onSetScale);
  const onAutoFitScaleRef = useRef(onAutoFitScale);
  const scaleRef = useRef(scale);
  const prevScaleRef = useRef(scale);
  const pendingAnchorRef = useRef<ZoomAnchor | null>(null);
  const lastCenterAnchorRef = useRef<ZoomAnchor | null>(null);
  const pendingDeltaYRef = useRef(0);
  const lastPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const wheelRafRef = useRef<number | null>(null);
  const lastContainerWidthRef = useRef(0);

  // 在 layout 阶段同步最新回调与缩放倍率，避免 render 期写 ref 触发 React Compiler 警告
  useLayoutEffect(() => {
    onZoomInRef.current = onZoomIn;
    onZoomOutRef.current = onZoomOut;
    onSetScaleRef.current = onSetScale;
    onAutoFitScaleRef.current = onAutoFitScale;
    scaleRef.current = scale;
  }, [onZoomIn, onZoomOut, onSetScale, onAutoFitScale, scale]);

  const [renderScale, setRenderScale] = useState(scale);

  /** 采样光标（或视口中心）对应的页内归一化比例锚点，避免把固定 gap 乘入缩放倍率。 */
  const captureAnchor = useCallback(
    (clientX?: number, clientY?: number): ZoomAnchor | null => {
      const container = scrollRef.current;
      const pageNodes = pageNodesRef.current;
      if (!container || pageNodes.size === 0) return null;

      const containerRect = container.getBoundingClientRect();
      if (container.clientWidth <= 0 || container.clientHeight <= 0) return null;

      const fromCenter = clientX === undefined || clientY === undefined;
      const pointerX = fromCenter ? container.clientWidth * 0.5 : clientX - containerRect.left;
      const pointerY = fromCenter ? container.clientHeight * 0.5 : clientY - containerRect.top;
      const anchorClientX = containerRect.left + pointerX;
      const anchorClientY = containerRect.top + pointerY;

      let matchedPageNum: number | null = null;
      let matchedRect: DOMRect | null = null;
      let bestDist = Number.POSITIVE_INFINITY;

      const sortedEntries = Array.from(pageNodes.entries()).sort((a, b) => a[0] - b[0]);
      for (const [pageNum, el] of sortedEntries) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;

        if (anchorClientY >= rect.top && anchorClientY <= rect.bottom) {
          matchedPageNum = pageNum;
          matchedRect = rect;
          break;
        }

        const dist =
          anchorClientY < rect.top ? rect.top - anchorClientY : anchorClientY - rect.bottom;
        if (dist < bestDist) {
          bestDist = dist;
          matchedPageNum = pageNum;
          matchedRect = rect;
        }
      }

      if (matchedPageNum === null || !matchedRect) return null;

      return {
        pageNum: matchedPageNum,
        relX: (anchorClientX - matchedRect.left) / matchedRect.width,
        relY: (anchorClientY - matchedRect.top) / matchedRect.height,
        pointerX,
        pointerY,
        fromCenter,
      };
    },
    [scrollRef, pageNodesRef]
  );

  // 切换文档时清理旧论文残留的缩放锚点与滚轮脉冲
  useEffect(() => {
    pendingAnchorRef.current = null;
    lastCenterAnchorRef.current = null;
    pendingDeltaYRef.current = 0;
  }, [pdfDoc]);

  // 两阶段缩放：连续缩放与拖拽期间暂停 Canvas 光栅化，停手 200ms 后由双缓冲无感替换为高清栅格
  useEffect(() => {
    if (isResizingLayout) return;
    if (Math.abs(scale - renderScale) < 0.005) return;
    const timer = window.setTimeout(() => {
      setRenderScale(scale);
    }, RENDER_SCALE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [scale, renderScale, isResizingLayout]);

  const computeFitWidthScale = useCallback(
    async (maxAutoScale = MAX_AUTO_FIT_SCALE): Promise<number | null> => {
      if (!pdfDoc || !scrollRef.current) return null;
      const clientW = scrollRef.current.clientWidth;
      if (clientW <= 0) return null;
      const page = await pdfDoc.getPage(1);
      const baseVp = page.getViewport({ scale: 1.0 });
      const horizontalPad = clientW < 640 ? 20 : 28;
      const avail = Math.max(240, clientW - horizontalPad);
      return Math.max(
        MIN_SCALE,
        Math.min(maxAutoScale, Number((avail / baseVp.width).toFixed(2)))
      );
    },
    [pdfDoc, scrollRef]
  );

  // 自适应宽度模式：容器宽度变化稳定后重新计算倍率
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pdfDoc || !fitWidthMode || isResizingLayout) return;

    let timer: number | null = null;
    let cancelled = false;

    const scheduleFit = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (cancelled) return;
        void computeFitWidthScale(MAX_AUTO_FIT_SCALE).then((nextScale) => {
          if (cancelled || nextScale === null) return;
          if (Math.abs(nextScale - scaleRef.current) >= 0.02) {
            onAutoFitScaleRef.current?.(nextScale);
          }
        });
      }, 180);
    };

    lastContainerWidthRef.current = el.clientWidth;
    scheduleFit();

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        cancelled = true;
        if (timer !== null) window.clearTimeout(timer);
      };
    }

    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      if (width <= 0) return;
      if (Math.abs(width - lastContainerWidthRef.current) < 2) return;
      lastContainerWidthRef.current = width;
      scheduleFit();
    });
    ro.observe(el);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      ro.disconnect();
    };
  }, [pdfDoc, fitWidthMode, isResizingLayout, computeFitWidthScale, scrollRef]);

  // 被动监听滚动：为工具栏按钮/快捷键等非滚轮缩放维护零 gap 误差的最新视口中心锚点
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      const anchor = captureAnchor();
      if (anchor) {
        lastCenterAnchorRef.current = anchor;
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollRef, captureAnchor]);

  // 在浏览器绘制新尺寸前同步修正 scrollLeft / scrollTop，彻底消除缩放跳帧与闪烁
  useLayoutEffect(() => {
    const prev = prevScaleRef.current;
    prevScaleRef.current = scale;
    const pendingAnchor = pendingAnchorRef.current;
    pendingAnchorRef.current = null;

    if (Math.abs(prev - scale) < 0.0005) return;
    const container = scrollRef.current;
    if (!container || container.scrollHeight <= 0) return;

    const anchor = pendingAnchor ?? lastCenterAnchorRef.current;
    const pageEl = anchor ? pageNodesRef.current.get(anchor.pageNum) : undefined;

    if (anchor && pageEl) {
      const containerRect = container.getBoundingClientRect();
      const pageRect = pageEl.getBoundingClientRect();
      if (pageRect.width > 0 && pageRect.height > 0) {
        // 使用 getBoundingClientRect 差值 + scroll 偏移，在任意 padding / mx-auto 布局下数学恒等精确
        const pageContentLeft = container.scrollLeft + (pageRect.left - containerRect.left);
        const pageContentTop = container.scrollTop + (pageRect.top - containerRect.top);
        const targetPointerX = anchor.fromCenter ? container.clientWidth * 0.5 : anchor.pointerX;
        const targetPointerY = anchor.fromCenter ? container.clientHeight * 0.5 : anchor.pointerY;

        const nextScrollLeft = pageContentLeft + anchor.relX * pageRect.width - targetPointerX;
        const nextScrollTop = pageContentTop + anchor.relY * pageRect.height - targetPointerY;
        const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
        const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);

        container.scrollLeft = Math.max(0, Math.min(maxLeft, nextScrollLeft));
        container.scrollTop = Math.max(0, Math.min(maxTop, nextScrollTop));
      }
    } else {
      // 尚未采样到任何页面节点时的同步比例兜底（仍保证零跳帧）
      const ratio = scale / Math.max(0.1, prev);
      const centerX = container.scrollLeft + container.clientWidth * 0.5;
      const centerY = container.scrollTop + container.clientHeight * 0.5;
      const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      container.scrollLeft = Math.max(
        0,
        Math.min(maxLeft, centerX * ratio - container.clientWidth * 0.5)
      );
      container.scrollTop = Math.max(
        0,
        Math.min(maxTop, centerY * ratio - container.clientHeight * 0.5)
      );
    }

    // 同步刷新最新中心锚点，保证连续点击工具栏 +/- 时基于实际视口定位
    const refreshed = captureAnchor();
    if (refreshed) {
      lastCenterAnchorRef.current = refreshed;
    }
  }, [scale, scrollRef, pageNodesRef, captureAnchor]);

  // Ctrl/Cmd + 滚轮 / 触控板捏合：rAF 帧合并 + 指数连续 60fps 缩放
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const flushWheelZoom = () => {
      wheelRafRef.current = null;
      const delta = pendingDeltaYRef.current;
      pendingDeltaYRef.current = 0;
      if (Math.abs(delta) < 0.01) return;

      const currentScale = scaleRef.current;
      const rawNext = currentScale * Math.exp(-delta * ZOOM_SENSITIVITY);
      const nextScale = Math.max(
        MIN_SCALE,
        Math.min(MAX_SCALE, Math.round(rawNext * 1000) / 1000)
      );

      if (Math.abs(nextScale - currentScale) < 0.001) return;

      const pointer = lastPointerRef.current;
      pendingAnchorRef.current = pointer
        ? captureAnchor(pointer.clientX, pointer.clientY)
        : captureAnchor();

      if (onSetScaleRef.current) {
        onSetScaleRef.current(nextScale);
      } else if (delta < 0) {
        onZoomInRef.current();
      } else {
        onZoomOutRef.current();
      }
    };

    const onWheel = (ev: WheelEvent) => {
      if (!(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();

      pendingDeltaYRef.current += normalizeWheelDeltaY(ev);
      lastPointerRef.current = { clientX: ev.clientX, clientY: ev.clientY };

      if (wheelRafRef.current === null) {
        wheelRafRef.current = window.requestAnimationFrame(flushWheelZoom);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (wheelRafRef.current !== null) {
        window.cancelAnimationFrame(wheelRafRef.current);
        wheelRafRef.current = null;
      }
      pendingDeltaYRef.current = 0;
    };
  }, [scrollRef, captureAnchor]);

  return { renderScale, computeFitWidthScale };
}
