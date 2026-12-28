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
// 与 CSS .sidebar-shell / .split-pane-shell 完全一致的时长与曲线，全程走 GPU transform 零 React 重渲染
const SIDEBAR_ANIM_DURATION_MS = 260;
const SIDEBAR_EASING_CSS = 'cubic-bezier(0.32, 0.72, 0, 1)';

function calcFitScaleForWidth(
  clientWidth: number,
  basePageWidth: number,
  maxAutoScale = MAX_AUTO_FIT_SCALE
): number {
  const horizontalPad = clientWidth < 640 ? 20 : 28;
  const avail = Math.max(240, clientWidth - horizontalPad);
  return Math.max(
    MIN_SCALE,
    Math.min(maxAutoScale, Number((avail / basePageWidth).toFixed(3)))
  );
}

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
  pagesLayerRef?: RefObject<HTMLDivElement | null>;
  pageNodesRef: RefObject<Map<number, HTMLDivElement>>;
  pdfDoc: PDFDocumentProxy | null;
  scale: number;
  fitWidthMode: boolean;
  isResizingLayout: boolean;
  layoutTransitionKey?: string;
  expectedPdfWidth?: number;
  onAutoFitScale?: (nextScale: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onSetScale?: (nextScale: number) => void;
  hasPendingScroll?: () => boolean;
  onFlushPendingScroll?: () => boolean;
}

function clearGpuZoomStyles(pagesLayer: HTMLDivElement | null | undefined, container: HTMLDivElement | null | undefined) {
  if (pagesLayer) {
    pagesLayer.style.transition = '';
    pagesLayer.style.transform = '';
    pagesLayer.style.transformOrigin = '';
    pagesLayer.style.willChange = '';
  }
  if (container) {
    container.style.overflowX = '';
    const host = container.parentElement;
    if (host) {
      host.style.width = '';
      host.style.minWidth = '';
    }
  }
}

function applyGpuZoomStyles(
  pagesLayer: HTMLDivElement,
  container: HTMLDivElement,
  originY: number,
  startDx: number,
  endDx: number,
  ratio: number,
  onStartRaf: (id: number | null) => void
) {
  // 动画期间暂隐水平滚动条，防止缩小时闪烁滚动条
  container.style.overflowX = 'hidden';
  pagesLayer.style.transformOrigin = `50% ${originY.toFixed(1)}px`;
  pagesLayer.style.willChange = 'transform';
  // 先锁定起始帧，下一帧 rAF 再挂目标 transform，彻底消除 void offsetWidth 强制同步回流
  pagesLayer.style.transition = 'none';
  pagesLayer.style.transform = `translateX(${startDx.toFixed(2)}px) scale(1)`;
  const rafId = window.requestAnimationFrame(() => {
    onStartRaf(null);
    pagesLayer.style.transition = `transform ${SIDEBAR_ANIM_DURATION_MS}ms ${SIDEBAR_EASING_CSS}`;
    pagesLayer.style.transform = `translateX(${endDx.toFixed(2)}px) scale(${ratio.toFixed(5)})`;
  });
  onStartRaf(rafId);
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
  pagesLayerRef,
  pageNodesRef,
  pdfDoc,
  scale,
  fitWidthMode,
  isResizingLayout,
  layoutTransitionKey,
  expectedPdfWidth,
  onAutoFitScale,
  onZoomIn,
  onZoomOut,
  onSetScale,
  hasPendingScroll,
  onFlushPendingScroll,
}: UsePdfScaleOptions) {
  const onZoomInRef = useRef(onZoomIn);
  const onZoomOutRef = useRef(onZoomOut);
  const onSetScaleRef = useRef(onSetScale);
  const onAutoFitScaleRef = useRef(onAutoFitScale);
  const hasPendingScrollRef = useRef(hasPendingScroll);
  const onFlushPendingScrollRef = useRef(onFlushPendingScroll);
  const scaleRef = useRef(scale);
  const prevScaleRef = useRef(scale);
  const pendingAnchorRef = useRef<ZoomAnchor | null>(null);
  const skipAnchorRestoreRef = useRef(false);
  const lastCenterAnchorRef = useRef<ZoomAnchor | null>(null);
  const pendingDeltaYRef = useRef(0);
  const lastPointerRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const wheelRafRef = useRef<number | null>(null);
  const lastContainerWidthRef = useRef(0);
  const basePageWidthRef = useRef<number | null>(null);
  const expectedPdfWidthRef = useRef(expectedPdfWidth);
  const fitAnimTimerRef = useRef<number | null>(null);
  const startZoomRafRef = useRef<number | null>(null);
  const isSidebarAnimatingRef = useRef(false);
  const layoutTransitionUntilRef = useRef(0);
  const pendingGpuCleanupRef = useRef(false);
  const prevLayoutTransitionKeyRef = useRef(layoutTransitionKey);
  const lastSettledOverheadRef = useRef(0);

  // 在 layout 阶段同步最新回调与缩放倍率，避免 render 期写 ref 触发 React Compiler 警告
  useLayoutEffect(() => {
    onZoomInRef.current = onZoomIn;
    onZoomOutRef.current = onZoomOut;
    onSetScaleRef.current = onSetScale;
    onAutoFitScaleRef.current = onAutoFitScale;
    hasPendingScrollRef.current = hasPendingScroll;
    onFlushPendingScrollRef.current = onFlushPendingScroll;
    scaleRef.current = scale;
    expectedPdfWidthRef.current = expectedPdfWidth;
  }, [
    onZoomIn,
    onZoomOut,
    onSetScale,
    onAutoFitScale,
    hasPendingScroll,
    onFlushPendingScroll,
    scale,
    expectedPdfWidth,
  ]);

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

  // 切换文档时清理旧论文残留的缩放锚点、滚轮脉冲与动画
  useEffect(() => {
    pendingAnchorRef.current = null;
    lastCenterAnchorRef.current = null;
    pendingDeltaYRef.current = 0;
    basePageWidthRef.current = null;
    if (fitAnimTimerRef.current !== null) {
      window.clearTimeout(fitAnimTimerRef.current);
      fitAnimTimerRef.current = null;
    }
    clearGpuZoomStyles(pagesLayerRef?.current, scrollRef.current);
    pendingGpuCleanupRef.current = false;
    isSidebarAnimatingRef.current = false;

    if (!pdfDoc) return;
    let cancelled = false;
    void pdfDoc
      .getPage(1)
      .then((page) => {
        if (cancelled) return;
        const baseVp = page.getViewport({ scale: 1.0 });
        if (baseVp.width > 0) {
          basePageWidthRef.current = baseVp.width;
        }
      })
      .catch(() => {
        // ignore page fetch errors
      });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pagesLayerRef, scrollRef]);

  // 侧栏折叠/展开时，用纯 GPU CSS transform 同步缩放 PDF（动画期间 0 React 重渲染、0 Layout 抖动、锁满 60/120fps）
  useLayoutEffect(() => {
    const prevKey = prevLayoutTransitionKeyRef.current;
    prevLayoutTransitionKeyRef.current = layoutTransitionKey;

    if (prevKey === undefined || layoutTransitionKey === undefined || prevKey === layoutTransitionKey) {
      return;
    }
    if (!pdfDoc || !fitWidthMode || isResizingLayout || !expectedPdfWidth) {
      return;
    }

    const baseWidth = basePageWidthRef.current;
    const container = scrollRef.current;
    const pagesLayer = pagesLayerRef?.current;
    if (!baseWidth || baseWidth <= 0 || !container || !pagesLayer) return;

    // 无论是否走 GPU transform，都在动画窗口期内抑制 ResizeObserver 的 scheduleFit，杜绝半途测错宽度二次跳缩放
    layoutTransitionUntilRef.current = Date.now() + SIDEBAR_ANIM_DURATION_MS + 80;

    if (fitAnimTimerRef.current !== null) {
      window.clearTimeout(fitAnimTimerRef.current);
      fitAnimTimerRef.current = null;
    }
    if (startZoomRafRef.current !== null) {
      window.cancelAnimationFrame(startZoomRafRef.current);
      startZoomRafRef.current = null;
    }
    clearGpuZoomStyles(pagesLayer, container);

    const predictedClientW = Math.max(240, expectedPdfWidth - lastSettledOverheadRef.current);
    const targetScale = calcFitScaleForWidth(predictedClientW, baseWidth, MAX_AUTO_FIT_SCALE);
    const startScale = scaleRef.current;

    if (Math.abs(targetScale - startScale) < 0.005) {
      return;
    }

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    // 从纯译文（PDF 宽度 0px）切回时跳过 GPU transform，直接应用目标缩放倍率以免出现空盒放大抖动
    if (prefersReduced || container.clientWidth < 10) {
      onAutoFitScaleRef.current?.(targetScale);
      return;
    }

    const ratio = targetScale / Math.max(0.1, startScale);
    const capturedAnchor = captureAnchor();
    const host = container.parentElement;
    const startContainerRect = container.getBoundingClientRect();
    const startLayerRect = pagesLayer.getBoundingClientRect();
    const startCenterX =
      startLayerRect.width > 0
        ? startLayerRect.left - startContainerRect.left + startLayerRect.width * 0.5
        : container.clientWidth * 0.5;
    const centerClientY = startContainerRect.top + container.clientHeight * 0.5;
    const originY = Math.max(0, centerClientY - startLayerRect.top);

    // 动画期间锁定 host 宽度为 max(当前宽, 目标宽)：缩小避免 min-w-full 逐帧挤压与 transform 互搏，放大避免右侧被裁剪
    const isExpanding = expectedPdfWidth > startContainerRect.width + 1;
    if (host) {
      const lockPx = Math.round(isExpanding ? expectedPdfWidth : startContainerRect.width);
      host.style.width = `${lockPx}px`;
      host.style.minWidth = `${lockPx}px`;
    }

    const postContainerRect = container.getBoundingClientRect();
    const postLayerRect = pagesLayer.getBoundingClientRect();
    const naturalCenterX =
      postLayerRect.width > 0
        ? postLayerRect.left - postContainerRect.left + postLayerRect.width * 0.5
        : predictedClientW * 0.5;
    const targetCenterX = predictedClientW * 0.5;
    const startDx = isExpanding ? startCenterX - naturalCenterX : 0;
    const endDx = isExpanding ? targetCenterX - naturalCenterX : targetCenterX - startCenterX;

    isSidebarAnimatingRef.current = true;
    applyGpuZoomStyles(
      pagesLayer,
      container,
      originY,
      startDx,
      endDx,
      ratio,
      (id) => {
        startZoomRafRef.current = id;
      }
    );

    let settled = false;
    const finishAnim = () => {
      if (settled) return;
      settled = true;
      pagesLayer.removeEventListener('transitionend', onTransitionEnd);
      if (fitAnimTimerRef.current !== null) {
        window.clearTimeout(fitAnimTimerRef.current);
        fitAnimTimerRef.current = null;
      }
      isSidebarAnimatingRef.current = false;

      if (Math.abs(targetScale - scaleRef.current) < 0.0005) {
        pendingGpuCleanupRef.current = false;
        skipAnchorRestoreRef.current = false;
        clearGpuZoomStyles(pagesLayer, container);
        onFlushPendingScrollRef.current?.();
        return;
      }

      // 若动画期间触发了编程式跳转（如展开右侧栏打开 AI 标签），放弃恢复旧锚点以免把滚动位置拉回原页
      if (hasPendingScrollRef.current?.()) {
        pendingAnchorRef.current = null;
        skipAnchorRestoreRef.current = true;
      } else {
        // 延迟到 useLayoutEffect([scale]) 与真实页面尺寸变更同一帧原子清除 transform，消除 1 帧缩回抖动
        pendingAnchorRef.current = capturedAnchor;
        skipAnchorRestoreRef.current = false;
      }
      pendingGpuCleanupRef.current = true;
      onAutoFitScaleRef.current?.(targetScale);
    };

    const onTransitionEnd = (ev: TransitionEvent) => {
      if (ev.target === pagesLayer && ev.propertyName === 'transform') {
        finishAnim();
      }
    };
    pagesLayer.addEventListener('transitionend', onTransitionEnd);
    // 兜底定时器仅在浏览器未派发 transitionend（如 tab 切后台）时接管，避免与真实完成帧错位
    fitAnimTimerRef.current = window.setTimeout(finishAnim, SIDEBAR_ANIM_DURATION_MS + 90);

    return () => {
      settled = true;
      pagesLayer.removeEventListener('transitionend', onTransitionEnd);
      if (startZoomRafRef.current !== null) {
        window.cancelAnimationFrame(startZoomRafRef.current);
        startZoomRafRef.current = null;
      }
      if (fitAnimTimerRef.current !== null) {
        window.clearTimeout(fitAnimTimerRef.current);
        fitAnimTimerRef.current = null;
      }
      if (!pendingGpuCleanupRef.current) {
        clearGpuZoomStyles(pagesLayer, container);
      }
      isSidebarAnimatingRef.current = false;
    };
  }, [
    layoutTransitionKey,
    pdfDoc,
    fitWidthMode,
    isResizingLayout,
    expectedPdfWidth,
    scrollRef,
    pagesLayerRef,
    captureAnchor,
  ]);

  // 两阶段缩放：连续缩放与拖拽/布局过渡期间暂停 Canvas 光栅化，动画落稳后再无感替换为高清栅格
  useEffect(() => {
    if (isResizingLayout) return;
    if (Math.abs(scale - renderScale) < 0.005) return;
    const remainingMs = Math.max(0, layoutTransitionUntilRef.current - Date.now());
    const delayMs = remainingMs > 0 ? remainingMs + 40 : RENDER_SCALE_DEBOUNCE_MS;
    const timer = window.setTimeout(() => {
      setRenderScale(scale);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [scale, renderScale, isResizingLayout]);

  const computeFitWidthScale = useCallback(
    async (maxAutoScale = MAX_AUTO_FIT_SCALE): Promise<number | null> => {
      if (!pdfDoc || !scrollRef.current) return null;
      const clientW = scrollRef.current.clientWidth;
      if (clientW <= 0) return null;
      const page = await pdfDoc.getPage(1);
      const baseVp = page.getViewport({ scale: 1.0 });
      if (baseVp.width > 0) {
        basePageWidthRef.current = baseVp.width;
      }
      return calcFitScaleForWidth(clientW, baseVp.width, maxAutoScale);
    },
    [pdfDoc, scrollRef]
  );

  // 自适应宽度模式：容器宽度变化稳定后重新计算倍率（侧栏同步动画期间跳过防打架）
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pdfDoc || !fitWidthMode || isResizingLayout) return;

    let timer: number | null = null;
    let cancelled = false;

    const recordOverhead = () => {
      const expected = expectedPdfWidthRef.current;
      if (!expected || isSidebarAnimatingRef.current || Date.now() < layoutTransitionUntilRef.current) return;
      const overhead = expected - el.clientWidth;
      if (overhead >= 0 && overhead <= 32) {
        lastSettledOverheadRef.current = overhead;
      }
    };

    const scheduleFit = () => {
      if (isSidebarAnimatingRef.current) return;
      if (timer !== null) window.clearTimeout(timer);
      const remainingTransitionMs = Math.max(0, layoutTransitionUntilRef.current - Date.now());
      const delayMs = remainingTransitionMs > 0 ? remainingTransitionMs + 40 : 180;
      timer = window.setTimeout(() => {
        if (cancelled || isSidebarAnimatingRef.current) return;
        if (Date.now() < layoutTransitionUntilRef.current) {
          scheduleFit();
          return;
        }
        recordOverhead();
        void computeFitWidthScale(MAX_AUTO_FIT_SCALE).then((nextScale) => {
          if (cancelled || nextScale === null || isSidebarAnimatingRef.current) return;
          if (Date.now() < layoutTransitionUntilRef.current) return;
          if (Math.abs(nextScale - scaleRef.current) >= 0.02) {
            onAutoFitScaleRef.current?.(nextScale);
          }
        });
      }, delayMs);
    };

    lastContainerWidthRef.current = el.clientWidth;
    recordOverhead();
    scheduleFit();

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        cancelled = true;
        if (timer !== null) window.clearTimeout(timer);
      };
    }

    const ro = new ResizeObserver((entries) => {
      if (isSidebarAnimatingRef.current) return;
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

  // 被动监听滚动（rAF 合并）：为非滚轮缩放维护零 gap 误差的最新视口中心锚点，避免每次 scroll 同步重排
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let rafId: number | null = null;
    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const anchor = captureAnchor();
        if (anchor) {
          lastCenterAnchorRef.current = anchor;
        }
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [scrollRef, captureAnchor]);

  // 在浏览器绘制新尺寸前原子清除过渡 transform 并同步修正 scrollLeft / scrollTop，彻底消除缩放跳帧与收起抖动
  useLayoutEffect(() => {
    const prev = prevScaleRef.current;
    prevScaleRef.current = scale;
    const pendingAnchor = pendingAnchorRef.current;
    pendingAnchorRef.current = null;
    const skipRestore = skipAnchorRestoreRef.current;
    skipAnchorRestoreRef.current = false;
    const hadGpuCleanup = pendingGpuCleanupRef.current;
    pendingGpuCleanupRef.current = false;

    const container = scrollRef.current;
    if (hadGpuCleanup) {
      clearGpuZoomStyles(pagesLayerRef?.current, container);
      if (container) {
        const expected = expectedPdfWidthRef.current;
        if (expected) {
          const overhead = expected - container.clientWidth;
          if (overhead >= 0 && overhead <= 32) {
            lastSettledOverheadRef.current = overhead;
          }
        }
        lastContainerWidthRef.current = container.clientWidth;
      }
    }

    if (skipRestore || (hadGpuCleanup && hasPendingScrollRef.current?.())) {
      onFlushPendingScrollRef.current?.();
      return;
    }

    if (Math.abs(prev - scale) < 0.0005) return;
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
  }, [scale, scrollRef, pagesLayerRef, pageNodesRef, captureAnchor]);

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

  return { renderScale, computeFitWidthScale, isSidebarAnimatingRef, pendingGpuCleanupRef };
}
