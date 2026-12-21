import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { LeftTabKey } from '../../../components/sidebar/types';
import {
  DEFAULT_LEFT_WIDTH,
  DEFAULT_RIGHT_WIDTH,
  EDGE_HOVER_PX,
  LEFT_COLLAPSED_KEY,
  LEFT_TAB_KEY,
  LEFT_WIDTH_KEY,
  RIGHT_COLLAPSED_KEY,
  RIGHT_WIDTH_KEY,
} from '../constants';
import {
  readStoredLeftCollapsed,
  readStoredLeftTab,
  readStoredRightCollapsed,
  readStoredWidth,
} from '../storage';

/** 三栏工作台布局：侧栏折叠/宽窄拖拽、边缘浮现把手、响应式自动收起与子栏分栏拖拽。 */
export function useWorkbenchLayout() {
  const centerSplitAreaRef = useRef<HTMLDivElement | null>(null);

  const [leftCollapsed, setLeftCollapsed] = useState<boolean>(() => readStoredLeftCollapsed());
  const [rightCollapsed, setRightCollapsed] = useState<boolean>(() => readStoredRightCollapsed());
  const [leftWidth, setLeftWidth] = useState(() =>
    readStoredWidth(LEFT_WIDTH_KEY, DEFAULT_LEFT_WIDTH, 220, 380)
  );
  const [rightWidth, setRightWidth] = useState(() =>
    readStoredWidth(RIGHT_WIDTH_KEY, DEFAULT_RIGHT_WIDTH, 340, 560)
  );
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );
  const [isResizingLayout, setIsResizingLayout] = useState(false);
  const [activeEdge, setActiveEdge] = useState<'left' | 'right' | null>(null);
  const activeEdgeRef = useRef<'left' | 'right' | null>(null);
  const [leftPeek, setLeftPeek] = useState<boolean>(() => readStoredLeftCollapsed());
  const [rightPeek, setRightPeek] = useState<boolean>(() => readStoredRightCollapsed());
  const [hoveredHandle, setHoveredHandle] = useState<'left' | 'right' | null>(null);
  const leftPeekTimerRef = useRef<number | null>(null);
  const rightPeekTimerRef = useRef<number | null>(null);
  const leftCollapsedRef = useRef<boolean>(leftCollapsed);
  const rightCollapsedRef = useRef<boolean>(rightCollapsed);
  const prevViewportWidthRef = useRef(viewportWidth);

  const [leftTab, setLeftTab] = useState<LeftTabKey>(() => readStoredLeftTab());

  const clearEdgePeekTimer = useCallback((side: 'left' | 'right') => {
    const timerRef = side === 'left' ? leftPeekTimerRef : rightPeekTimerRef;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearEdgePeek = useCallback(
    (side: 'left' | 'right') => {
      clearEdgePeekTimer(side);
      if (side === 'left') {
        setLeftPeek(false);
      } else {
        setRightPeek(false);
      }
    },
    [clearEdgePeekTimer]
  );

  const triggerEdgePeek = useCallback(
    (side: 'left' | 'right', delayMs = 3000) => {
      clearEdgePeekTimer(side);
      if (side === 'left') {
        setLeftPeek(true);
        leftPeekTimerRef.current = window.setTimeout(() => {
          leftPeekTimerRef.current = null;
          setLeftPeek(false);
        }, delayMs);
      } else {
        setRightPeek(true);
        rightPeekTimerRef.current = window.setTimeout(() => {
          rightPeekTimerRef.current = null;
          setRightPeek(false);
        }, delayMs);
      }
    },
    [clearEdgePeekTimer]
  );

  useEffect(() => {
    leftCollapsedRef.current = leftCollapsed;
    rightCollapsedRef.current = rightCollapsed;
  }, [leftCollapsed, rightCollapsed]);

  // 初始进入页面时若侧栏处于折叠态，先停留 3 秒提示位置再平滑淡出
  useEffect(() => {
    if (leftCollapsedRef.current) {
      leftPeekTimerRef.current = window.setTimeout(() => {
        leftPeekTimerRef.current = null;
        setLeftPeek(false);
      }, 3000);
    }
    if (rightCollapsedRef.current) {
      rightPeekTimerRef.current = window.setTimeout(() => {
        rightPeekTimerRef.current = null;
        setRightPeek(false);
      }, 3000);
    }
    return () => {
      clearEdgePeekTimer('left');
      clearEdgePeekTimer('right');
    };
  }, [clearEdgePeekTimer]);

  const updateRightCollapsed = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setRightCollapsed((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        try {
          localStorage.setItem(RIGHT_COLLAPSED_KEY, String(resolved));
        } catch {
          // ignore storage errors
        }
        if (resolved) {
          triggerEdgePeek('right', 3000);
        } else {
          clearEdgePeek('right');
        }
        return resolved;
      });
    },
    [triggerEdgePeek, clearEdgePeek]
  );

  // 仅持久化用户手动切换，视口变窄触发的自动折叠不覆盖用户偏好
  const updateLeftCollapsed = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setLeftCollapsed((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        try {
          localStorage.setItem(LEFT_COLLAPSED_KEY, String(resolved));
        } catch {
          // ignore storage errors
        }
        if (resolved) {
          triggerEdgePeek('left', 3000);
        } else {
          clearEdgePeek('left');
        }
        return resolved;
      });
    },
    [triggerEdgePeek, clearEdgePeek]
  );

  const handleLeftTabChange = useCallback((tab: LeftTabKey) => {
    setLeftTab(tab);
    try {
      localStorage.setItem(LEFT_TAB_KEY, tab);
    } catch {
      // ignore storage errors
    }
  }, []);

  // Responsive viewport width tracking (debounced 80ms to avoid per-pixel re-layout during window drag)
  useEffect(() => {
    let timer: number | null = null;
    const onResize = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const nextW = window.innerWidth;
        const prevW = prevViewportWidthRef.current;
        prevViewportWidthRef.current = nextW;
        setViewportWidth(nextW);
        // Auto-collapse sidebars only when crossing into narrow/high-zoom viewport
        if (prevW >= 960 && nextW < 960) {
          setLeftCollapsed(true);
          triggerEdgePeek('left', 3000);
        }
        if (prevW >= 1120 && nextW < 1120) {
          setRightCollapsed(true);
          triggerEdgePeek('right', 3000);
        }
      }, 80);
    };
    window.addEventListener('resize', onResize);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  }, [triggerEdgePeek]);

  const startResizeLeft = (startClientX: number) => {
    const startW = leftWidth;
    let rafId = 0;
    let latestClientX = startClientX;
    setIsResizingLayout(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: MouseEvent) => {
      latestClientX = ev.clientX;
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const next = Math.min(380, Math.max(220, startW + (latestClientX - startClientX)));
        setLeftWidth(next);
      });
    };
    const onUp = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (rafId) window.cancelAnimationFrame(rafId);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      const finalW = Math.min(380, Math.max(220, startW + (ev.clientX - startClientX)));
      setLeftWidth(finalW);
      setIsResizingLayout(false);
      try {
        localStorage.setItem(LEFT_WIDTH_KEY, String(finalW));
      } catch {
        // ignore
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startResizeRight = (startClientX: number) => {
    const startW = rightWidth;
    let rafId = 0;
    let latestClientX = startClientX;
    setIsResizingLayout(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: MouseEvent) => {
      latestClientX = ev.clientX;
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const next = Math.min(560, Math.max(340, startW - (latestClientX - startClientX)));
        setRightWidth(next);
      });
    };
    const onUp = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (rafId) window.cancelAnimationFrame(rafId);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      const finalW = Math.min(560, Math.max(340, startW - (ev.clientX - startClientX)));
      setRightWidth(finalW);
      setIsResizingLayout(false);
      try {
        localStorage.setItem(RIGHT_WIDTH_KEY, String(finalW));
      } catch {
        // ignore
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const resetLeftWidth = () => {
    setLeftWidth(DEFAULT_LEFT_WIDTH);
    try {
      localStorage.setItem(LEFT_WIDTH_KEY, String(DEFAULT_LEFT_WIDTH));
    } catch {
      // ignore
    }
  };

  const resetRightWidth = () => {
    setRightWidth(DEFAULT_RIGHT_WIDTH);
    try {
      localStorage.setItem(RIGHT_WIDTH_KEY, String(DEFAULT_RIGHT_WIDTH));
    } catch {
      // ignore
    }
  };

  const handleCenterMouseMove = useCallback(
    (ev: ReactMouseEvent<HTMLDivElement>) => {
      const container = centerSplitAreaRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const x = ev.clientX;
      let next: 'left' | 'right' | null = null;
      if (x - rect.left <= EDGE_HOVER_PX) {
        next = 'left';
      } else if (rect.right - x <= EDGE_HOVER_PX) {
        next = 'right';
      }
      const prev = activeEdgeRef.current;
      if (prev !== next) {
        activeEdgeRef.current = next;
        setActiveEdge(next);
        if (prev === 'left' && leftCollapsedRef.current) {
          triggerEdgePeek('left', 600);
        } else if (prev === 'right' && rightCollapsedRef.current) {
          triggerEdgePeek('right', 600);
        }
      }
    },
    [triggerEdgePeek]
  );

  const handleCenterMouseLeave = useCallback(() => {
    const prev = activeEdgeRef.current;
    if (prev !== null) {
      activeEdgeRef.current = null;
      setActiveEdge(null);
      if (prev === 'left' && leftCollapsedRef.current) {
        triggerEdgePeek('left', 600);
      } else if (prev === 'right' && rightCollapsedRef.current) {
        triggerEdgePeek('right', 600);
      }
    }
  }, [triggerEdgePeek]);

  const handleLeftHandleMouseEnter = () => {
    setHoveredHandle('left');
    clearEdgePeekTimer('left');
  };

  const handleLeftHandleMouseLeave = () => {
    setHoveredHandle((prev) => (prev === 'left' ? null : prev));
    if (leftCollapsedRef.current) {
      triggerEdgePeek('left', 600);
    }
  };

  const handleRightHandleMouseEnter = () => {
    setHoveredHandle('right');
    clearEdgePeekTimer('right');
  };

  const handleRightHandleMouseLeave = () => {
    setHoveredHandle((prev) => (prev === 'right' ? null : prev));
    if (rightCollapsedRef.current) {
      triggerEdgePeek('right', 600);
    }
  };

  const leftHandleVisible =
    !leftCollapsed ||
    leftPeek ||
    activeEdge === 'left' ||
    hoveredHandle === 'left';
  const rightHandleVisible =
    !rightCollapsed ||
    rightPeek ||
    activeEdge === 'right' ||
    hoveredHandle === 'right';

  return {
    centerSplitAreaRef,
    leftCollapsed,
    rightCollapsed,
    leftWidth,
    rightWidth,
    viewportWidth,
    isResizingLayout,
    setIsResizingLayout,
    activeEdge,
    leftPeek,
    rightPeek,
    hoveredHandle,
    leftTab,
    updateLeftCollapsed,
    updateRightCollapsed,
    handleLeftTabChange,
    triggerEdgePeek,
    clearEdgePeekTimer,
    startResizeLeft,
    startResizeRight,
    resetLeftWidth,
    resetRightWidth,
    handleCenterMouseMove,
    handleCenterMouseLeave,
    handleLeftHandleMouseEnter,
    handleLeftHandleMouseLeave,
    handleRightHandleMouseEnter,
    handleRightHandleMouseLeave,
    leftHandleVisible,
    rightHandleVisible,
  };
}
