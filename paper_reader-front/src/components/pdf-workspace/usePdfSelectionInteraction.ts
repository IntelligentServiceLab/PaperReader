import {
  useCallback,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import type {
  AnnotationLayerVisibility,
  BBox,
  CitationHighlight,
  PdfHighlightItem,
} from '../../types/workbench';
import { mergeBBoxes } from '../../utils/highlights';
import type { DraftTextBoxState } from '../PageTextBoxLayer';
import { extractNormalizedLineRects, filterOutEquationRects } from './geometry';
import type { HighlightEditState, TextSelectionState } from './types';

interface UsePdfSelectionInteractionOptions {
  containerRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  highlights: PdfHighlightItem[];
  equationBBoxesByPage?: Record<number, BBox[]>;
  textBBoxesByPage?: Record<number, BBox[]>;
  selectMode: boolean;
  textBoxMode: boolean;
  panActive?: boolean;
  annotationVisibility: AnnotationLayerVisibility;
  activeHighlightId: number | null;
  activeAnnotationId: string | null;
  activeCitationId: string | null;
  activeHighlights: CitationHighlight[];
  onClearActiveHighlight?: () => void;
  onClearActiveAnnotation?: () => void;
  onClearCitation?: () => void;
}

/** 管理文字选区浮层、高亮编辑浮层与自由文字框的选中/草稿状态及鼠标命中逻辑。 */
export function usePdfSelectionInteraction({
  containerRef,
  scrollRef,
  highlights,
  equationBBoxesByPage,
  textBBoxesByPage,
  selectMode,
  textBoxMode,
  panActive = false,
  annotationVisibility,
  activeHighlightId,
  activeAnnotationId,
  activeCitationId,
  activeHighlights,
  onClearActiveHighlight,
  onClearActiveAnnotation,
  onClearCitation,
}: UsePdfSelectionInteractionOptions) {
  const [textSelection, setTextSelection] = useState<TextSelectionState | null>(null);
  const [editingHighlight, setEditingHighlight] = useState<HighlightEditState | null>(null);
  const [selectedTextBoxId, setSelectedTextBoxId] = useState<number | null>(null);
  const [editingTextBoxId, setEditingTextBoxId] = useState<number | null>(null);
  const [draftTextBox, setDraftTextBox] = useState<DraftTextBoxState | null>(null);

  const clearHighlightInteraction = useCallback(() => {
    setEditingHighlight(null);
  }, []);

  const clearTextBoxInteraction = useCallback(() => {
    setSelectedTextBoxId(null);
    setEditingTextBoxId(null);
    setDraftTextBox(null);
  }, []);

  /** 切入纯净阅读时收起高亮编辑浮层与自由文字框选中/编辑/草稿态（保留 textSelection 以便继续翻译/复制）。 */
  const clearAnnotationInteraction = useCallback(() => {
    clearHighlightInteraction();
    clearTextBoxInteraction();
  }, [clearHighlightInteraction, clearTextBoxInteraction]);

  const clearNativeSelection = useCallback(() => {
    setTextSelection(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  /** 切入抓手平移等互斥模式时清空全部页面内选中/编辑/草稿状态，防止误触。 */
  const clearAllInteraction = useCallback(() => {
    clearNativeSelection();
    clearAnnotationInteraction();
  }, [clearNativeSelection, clearAnnotationInteraction]);

  const resetInteraction = useCallback(() => {
    setTextSelection(null);
    clearAnnotationInteraction();
  }, [clearAnnotationInteraction]);

  const tryOpenClickedHighlight = (ev: ReactMouseEvent<HTMLDivElement>): boolean => {
    if (!annotationVisibility.highlights) {
      setEditingHighlight(null);
      return false;
    }

    const target = ev.target;
    const pageEl =
      target instanceof Element ? target.closest<HTMLElement>('[data-page]') : null;
    const rootEl = containerRef.current;
    if (!pageEl || !rootEl) {
      setEditingHighlight(null);
      return false;
    }

    const pageNum = Number(pageEl.getAttribute('data-page'));
    if (!Number.isFinite(pageNum)) {
      setEditingHighlight(null);
      return false;
    }

    const pageRect = pageEl.getBoundingClientRect();
    if (pageRect.width <= 0 || pageRect.height <= 0) return false;

    const nx = ((ev.clientX - pageRect.left) / pageRect.width) * 1000;
    const ny = ((ev.clientY - pageRect.top) / pageRect.height) * 1000;

    const hit = highlights.find(
      (h) =>
        Number(h.pdf_page) === pageNum &&
        (h.kind ?? 'highlight') === 'highlight' &&
        Array.isArray(h.rects) &&
        h.rects.some(([x0, y0, x1, y1]) => nx >= x0 - 3 && nx <= x1 + 3 && ny >= y0 - 3 && ny <= y1 + 3)
    );

    if (!hit || !hit.rects.length) {
      setEditingHighlight(null);
      return false;
    }

    const merged = mergeBBoxes(hit.rects);
    const rootRect = rootEl.getBoundingClientRect();
    const minL = pageRect.left + (merged[0] / 1000) * pageRect.width;
    const maxR = pageRect.left + (merged[2] / 1000) * pageRect.width;
    const minT = pageRect.top + (merged[1] / 1000) * pageRect.height;
    const maxB = pageRect.top + (merged[3] / 1000) * pageRect.height;

    const rawCenterX = (minL + maxR) / 2 - rootRect.left;
    const clampedLeft = Math.min(
      Math.max(160, rawCenterX),
      Math.max(160, rootRect.width - 160)
    );
    const topRel = minT - rootRect.top;
    const bottomRel = maxB - rootRect.top;
    const placeBelow = topRel < 165;

    setEditingHighlight({
      highlightId: hit.id,
      left: clampedLeft,
      top: placeBelow ? bottomRel : topRel,
      placeBelow,
    });
    onClearActiveHighlight?.();
    return true;
  };

  const handleTextMouseUp = (ev: ReactMouseEvent<HTMLDivElement>) => {
    if (selectMode || panActive || ev.button === 1) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setTextSelection(null);
      const openedHighlight = tryOpenClickedHighlight(ev);
      if (
        !openedHighlight &&
        !textBoxMode &&
        !(
          ev.target instanceof Element &&
          ev.target.closest('[data-annotation-trigger], [data-annotation-box], [data-citation-badge], textarea, input, button')
        )
      ) {
        const scroller = scrollRef.current;
        const clickedScrollbar =
          scroller &&
          ev.target === scroller &&
          (ev.clientX >= scroller.getBoundingClientRect().left + scroller.clientWidth ||
            ev.clientY >= scroller.getBoundingClientRect().top + scroller.clientHeight);
        if (!clickedScrollbar) {
          if (activeHighlightId !== null && onClearActiveHighlight) {
            onClearActiveHighlight();
          }
          if (activeAnnotationId !== null && onClearActiveAnnotation) {
            onClearActiveAnnotation();
          }
          if ((activeCitationId || activeHighlights.length > 0) && onClearCitation) {
            onClearCitation();
          }
        }
      }
      return;
    }

    const selectedText = sel.toString().trim();
    if (!selectedText) {
      setTextSelection(null);
      const openedHighlight = tryOpenClickedHighlight(ev);
      if (!openedHighlight && activeHighlightId !== null && onClearActiveHighlight) {
        onClearActiveHighlight();
      }
      return;
    }

    setEditingHighlight(null);
    onClearActiveHighlight?.();

    const range = sel.getRangeAt(0);
    const ancestorNode = range.commonAncestorContainer;
    const ancestorEl =
      ancestorNode instanceof HTMLElement ? ancestorNode : ancestorNode.parentElement;
    const pageEl = ancestorEl?.closest<HTMLElement>('[data-page]');
    const inTextLayer = Boolean(ancestorEl?.closest('.textLayer'));

    if (!pageEl || !inTextLayer) {
      setTextSelection(null);
      return;
    }

    const pageNum = Number(pageEl.getAttribute('data-page'));
    if (!Number.isFinite(pageNum)) return;

    const pageRect = pageEl.getBoundingClientRect();
    const rootEl = containerRef.current;
    if (!rootEl || pageRect.width <= 0 || pageRect.height <= 0) return;

    const rects = extractNormalizedLineRects(range, pageRect);
    if (!rects.length) {
      setTextSelection(null);
      return;
    }

    const highlightRects = filterOutEquationRects(
      rects,
      equationBBoxesByPage?.[pageNum],
      textBBoxesByPage?.[pageNum]
    );
    const mergedBBox = mergeBBoxes(rects);
    const [x0, y0, x1, y1] = mergedBBox;

    const rootRect = rootEl.getBoundingClientRect();
    const minL = pageRect.left + (x0 / 1000) * pageRect.width;
    const maxR = pageRect.left + (x1 / 1000) * pageRect.width;
    const minT = pageRect.top + (y0 / 1000) * pageRect.height;
    const maxB = pageRect.top + (y1 / 1000) * pageRect.height;

    const rawCenterX = (minL + maxR) / 2 - rootRect.left;
    const clampedLeft = Math.min(
      Math.max(170, rawCenterX),
      Math.max(170, rootRect.width - 170)
    );
    const topRel = minT - rootRect.top;
    const bottomRel = maxB - rootRect.top;
    const placeBelow = topRel < 64;

    setTextSelection({
      region: {
        pdf_page: pageNum,
        bbox: mergedBBox,
        rects,
        selected_text: selectedText,
      },
      rects,
      highlightRects,
      left: clampedLeft,
      top: placeBelow ? bottomRel : topRel,
      placeBelow,
    });
  };

  const activeEditingHighlight = editingHighlight
    ? highlights.find((h) => h.id === editingHighlight.highlightId) ?? null
    : null;
  const focusedHighlightId = editingHighlight?.highlightId ?? activeHighlightId ?? null;

  return {
    textSelection,
    setTextSelection,
    editingHighlight,
    setEditingHighlight,
    selectedTextBoxId,
    setSelectedTextBoxId,
    editingTextBoxId,
    setEditingTextBoxId,
    draftTextBox,
    setDraftTextBox,
    focusedHighlightId,
    activeEditingHighlight,
    handleTextMouseUp,
    clearNativeSelection,
    clearHighlightInteraction,
    clearTextBoxInteraction,
    clearAnnotationInteraction,
    clearAllInteraction,
    resetInteraction,
  };
}
