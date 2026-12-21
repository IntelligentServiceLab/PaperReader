import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';

interface UsePdfScaleOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  pdfDoc: PDFDocumentProxy | null;
  scale: number;
  fitWidthMode: boolean;
  isResizingLayout: boolean;
  onAutoFitScale?: (nextScale: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

/** 管理缩放渲染节流、适应宽度计算、缩放锚点保持与 Ctrl/Cmd+滚轮缩放。 */
export function usePdfScale({
  scrollRef,
  pdfDoc,
  scale,
  fitWidthMode,
  isResizingLayout,
  onAutoFitScale,
  onZoomIn,
  onZoomOut,
}: UsePdfScaleOptions) {
  const onZoomInRef = useRef(onZoomIn);
  const onZoomOutRef = useRef(onZoomOut);
  const onAutoFitScaleRef = useRef(onAutoFitScale);
  const scaleRef = useRef(scale);
  const prevScaleRef = useRef(scale);
  const lastWheelZoomAtRef = useRef(0);
  const lastContainerWidthRef = useRef(0);
  onZoomInRef.current = onZoomIn;
  onZoomOutRef.current = onZoomOut;
  onAutoFitScaleRef.current = onAutoFitScale;
  scaleRef.current = scale;

  const [renderScale, setRenderScale] = useState(scale);

  // Two-phase zoom: pause rasterization during layout drag, debounce commit after scale settles
  useEffect(() => {
    if (isResizingLayout) return;
    if (Math.abs(scale - renderScale) < 0.005) return;
    const timer = window.setTimeout(() => {
      setRenderScale(scale);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [scale, renderScale, isResizingLayout]);

  const computeFitWidthScale = useCallback(
    async (maxAutoScale = 4.0): Promise<number | null> => {
      if (!pdfDoc || !scrollRef.current) return null;
      const clientW = scrollRef.current.clientWidth;
      if (clientW <= 0) return null;
      const page = await pdfDoc.getPage(1);
      const baseVp = page.getViewport({ scale: 1.0 });
      const horizontalPad = clientW < 640 ? 20 : 28;
      const avail = Math.max(240, clientW - horizontalPad);
      return Math.max(
        0.5,
        Math.min(maxAutoScale, Number((avail / baseVp.width).toFixed(2)))
      );
    },
    [pdfDoc, scrollRef]
  );

  // Auto-fit PDF width when container resizes (paused during active drag, committed once settled)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pdfDoc || !fitWidthMode || isResizingLayout) return;

    let timer: number | null = null;
    let cancelled = false;

    const scheduleFit = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (cancelled) return;
        void computeFitWidthScale(4.0).then((nextScale) => {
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

  // Preserve vertical reading anchor when PDF scale changes
  useEffect(() => {
    const prev = prevScaleRef.current;
    prevScaleRef.current = scale;
    if (Math.abs(prev - scale) < 0.005) return;
    const container = scrollRef.current;
    if (!container || container.scrollHeight <= 0) return;
    const ratio = scale / Math.max(0.1, prev);
    const centerY = container.scrollTop + container.clientHeight * 0.5;
    const nextTop = Math.max(0, centerY * ratio - container.clientHeight * 0.5);
    const raf = window.requestAnimationFrame(() => {
      container.scrollTop = nextTop;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [scale, scrollRef]);

  // Ctrl/Cmd + Wheel smooth zoom inside PDF canvas (throttled for trackpad pinch)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      if (!(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      const now = Date.now();
      if (now - lastWheelZoomAtRef.current < 100) return;
      lastWheelZoomAtRef.current = now;
      if (ev.deltaY < 0) {
        onZoomInRef.current();
      } else if (ev.deltaY > 0) {
        onZoomOutRef.current();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [scrollRef]);

  return { renderScale, computeFitWidthScale };
}
