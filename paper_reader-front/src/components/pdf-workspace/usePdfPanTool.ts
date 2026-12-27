import { useEffect, useRef, useState, type RefObject } from 'react';
import { isEditableElement } from '../../pages/workbench/helpers';

interface UsePdfPanToolOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  panMode: boolean;
  hasOpenModal?: boolean;
  onPanStart?: () => void;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  startScrollLeft: number;
  startScrollTop: number;
}

/** 判定指针是否落在滚动容器的原生滚动条轨道上，避免劫持滚动条拖动。 */
function isPointOnScrollbar(el: HTMLElement, clientX: number, clientY: number): boolean {
  const rect = el.getBoundingClientRect();
  return clientX >= rect.left + el.clientWidth || clientY >= rect.top + el.clientHeight;
}

/**
 * PDF 抓手平移工具（Hand / Pan Tool）。
 *
 * - 支持三种触发方式：常驻抓手模式（`panMode`）、按住 `Space` 临时抓手、随时按住鼠标中键平移；
 * - 统一直接改写原生 `scrollLeft / scrollTop`，天然兼容 `IntersectionObserver` 可见页、
 *   中英同步滚动与 A22 高倍视口局部高清层（松手停稳后自动补清）；
 * - 使用捕获阶段 `pointerdown` + `setPointerCapture` + `rAF` 帧合并，防止子层误触并消除高频重排；
 * - 监听 `pointerup / pointercancel / lostpointercapture / blur / visibilitychange` 彻底避免状态卡死。
 */
export function usePdfPanTool({
  scrollRef,
  enabled,
  panMode,
  hasOpenModal = false,
  onPanStart,
}: UsePdfPanToolOptions): { isPanActive: boolean; isDragging: boolean } {
  const [spacePressed, setSpacePressed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const panModeRef = useRef(panMode);
  const spacePressedRef = useRef(false);
  const hasOpenModalRef = useRef(hasOpenModal);
  const dragRef = useRef<DragState | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingCoordsRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const onPanStartRef = useRef(onPanStart);

  useEffect(() => {
    panModeRef.current = panMode;
  }, [panMode]);

  useEffect(() => {
    hasOpenModalRef.current = hasOpenModal;
  }, [hasOpenModal]);

  useEffect(() => {
    onPanStartRef.current = onPanStart;
  }, [onPanStart]);

  // 临时抓手：按住 Space（忽略输入框、弹窗及组合键），失焦/切标签页/弹窗打开期间松开也能安全复位
  useEffect(() => {
    if (!enabled) {
      spacePressedRef.current = false;
      return;
    }

    const releaseSpace = () => {
      if (!spacePressedRef.current) return;
      spacePressedRef.current = false;
      setSpacePressed(false);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.code !== 'Space' || hasOpenModalRef.current) return;
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (isEditableElement(ev.target)) return;
      // 阻止空格触发页面默认大幅翻页，即使长按重复事件也需持续拦截
      ev.preventDefault();
      if (ev.repeat || spacePressedRef.current) return;
      spacePressedRef.current = true;
      setSpacePressed(true);
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.code === 'Space') {
        releaseSpace();
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) releaseSpace();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseSpace);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      spacePressedRef.current = false;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseSpace);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled]);

  // 捕获阶段拦截 Pointer Events 并通过 rAF 帧合并驱动 scrollLeft / scrollTop 平移
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !enabled) return;

    const flushScroll = () => {
      rafRef.current = null;
      const drag = dragRef.current;
      const coords = pendingCoordsRef.current;
      if (!drag || !coords) return;
      const dx = coords.clientX - drag.startX;
      const dy = coords.clientY - drag.startY;
      el.scrollLeft = drag.startScrollLeft - dx;
      el.scrollTop = drag.startScrollTop - dy;
    };

    const stopDrag = (pointerId?: number) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (pointerId !== undefined && drag.pointerId !== pointerId) return;
      dragRef.current = null;
      pendingCoordsRef.current = null;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      try {
        if (el.hasPointerCapture(drag.pointerId)) {
          el.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // 指针已被浏览器回收时忽略异常
      }
      setIsDragging(false);
    };

    const onPointerDown = (ev: PointerEvent) => {
      // 保留触屏原生滑动与双指缩放体验，不强行劫持 touch
      if (ev.pointerType === 'touch') return;
      const isMiddleButton = ev.button === 1;
      const isLeftPan = ev.button === 0 && (panModeRef.current || spacePressedRef.current);
      if (!isMiddleButton && !isLeftPan) return;
      if (isPointOnScrollbar(el, ev.clientX, ev.clientY)) return;

      ev.preventDefault();
      ev.stopPropagation();

      dragRef.current = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        startScrollLeft: el.scrollLeft,
        startScrollTop: el.scrollTop,
      };
      pendingCoordsRef.current = null;

      try {
        el.setPointerCapture(ev.pointerId);
      } catch {
        // 少数浏览器合成事件不支持 capture，仍可继续退化响应
      }

      onPanStartRef.current?.();
      setIsDragging(true);
    };

    const onMouseDownCapture = (ev: MouseEvent) => {
      // 阻止 Windows Chromium 浏览器中键按下触发默认自动滚屏罗盘图标
      if (ev.button === 1 && !isPointOnScrollbar(el, ev.clientX, ev.clientY)) {
        ev.preventDefault();
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== ev.pointerId) return;
      pendingCoordsRef.current = { clientX: ev.clientX, clientY: ev.clientY };
      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(flushScroll);
      }
    };

    const onPointerUp = (ev: PointerEvent) => stopDrag(ev.pointerId);
    const onPointerCancel = (ev: PointerEvent) => stopDrag(ev.pointerId);
    const onLostCapture = (ev: PointerEvent) => stopDrag(ev.pointerId);
    const onWindowBlur = () => stopDrag();

    el.addEventListener('pointerdown', onPointerDown, true);
    el.addEventListener('mousedown', onMouseDownCapture, true);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerCancel);
    el.addEventListener('lostpointercapture', onLostCapture);
    window.addEventListener('blur', onWindowBlur);

    return () => {
      el.removeEventListener('pointerdown', onPointerDown, true);
      el.removeEventListener('mousedown', onMouseDownCapture, true);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerCancel);
      el.removeEventListener('lostpointercapture', onLostCapture);
      window.removeEventListener('blur', onWindowBlur);
      stopDrag();
    };
  }, [scrollRef, enabled]);

  return {
    isPanActive: enabled && !hasOpenModal && (panMode || spacePressed || isDragging),
    isDragging,
  };
}
