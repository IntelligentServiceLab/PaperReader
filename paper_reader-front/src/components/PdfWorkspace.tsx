/**
 * PDF 阅读区入口组件：组合 ./pdf-workspace 下的页面渲染、文档加载、缩放、搜索、滚动追踪与选区交互模块，
 * 对外保持 PdfWorkspaceHandle 命令式句柄与原有 Props 契约。
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { BookOpen, FileUp, NotebookPen, Pin, Sparkles, X } from 'lucide-react';
import { useDevicePixelRatio } from '../hooks/useDevicePixelRatio';
import {
  DEFAULT_NEW_TEXTBOX_STYLE,
  readStoredHighlightStyle,
  saveStoredHighlightStyle,
  type HighlightDisplayStyle,
} from '../utils/highlights';
import {
  readQuickTranslatePrefs,
  saveQuickTranslatePrefs,
} from '../utils/quickTranslate';
import { HighlightEditPopover } from './HighlightEditPopover';
import { PdfSearchBar } from './PdfSearchBar';
import {
  QuickTranslatePopover,
  type QuickTranslateAnchor,
  type QuickTranslateIncomingSelection,
} from './QuickTranslatePopover';
import { TextSelectionPopover } from './TextSelectionPopover';
import { PdfLoadingSkeleton } from './pdf-workspace/PdfLoadingSkeleton';
import { PdfPageView } from './pdf-workspace/PdfPageView';
import { resolveCrossRegionHighlights } from './pdf-workspace/resolveCrossRegionHighlights';
import { usePdfDocument } from './pdf-workspace/usePdfDocument';
import { usePdfEscapeKey } from './pdf-workspace/usePdfEscapeKey';
import { usePdfPages } from './pdf-workspace/usePdfPages';
import { usePdfPanTool } from './pdf-workspace/usePdfPanTool';
import { usePdfScale } from './pdf-workspace/usePdfScale';
import { usePdfScrollTracking } from './pdf-workspace/usePdfScrollTracking';
import { usePdfSearch } from './pdf-workspace/usePdfSearch';
import { usePdfSelectionInteraction } from './pdf-workspace/usePdfSelectionInteraction';
import type {
  PdfWorkspaceHandle,
  PdfWorkspaceProps,
  TextSelectionState,
} from './pdf-workspace/types';
import type { BBox, CitationHighlight, PendingRegion, TranslationBlock } from '../types/workbench';

type PendingScrollTarget =
  | { kind: 'page'; pdfPage: number; smooth: boolean }
  | { kind: 'highlight'; pdfPage: number; bbox?: BBox; align: 'center' | 'top' };

export type { PdfWorkspaceHandle, PdfWorkspaceProps } from './pdf-workspace/types';

export const PdfWorkspace = forwardRef<PdfWorkspaceHandle, PdfWorkspaceProps>(function PdfWorkspace(
  {
    paperId,
    hasPapers,
    onOpenUpload,
    initialPage = 1,
    currentPage = 1,
    isHidden = false,
    scale,
    fitWidthMode = false,
    isResizingLayout = false,
    layoutTransitionKey,
    expectedPdfWidth,
    onAutoFitScale,
    panMode,
    selectMode,
    textBoxMode,
    annotationVisibility,
    annotations = [],
    noteTags = [],
    threads = [],
    highlights,
    equationBBoxesByPage,
    textBBoxesByPage,
    visualBBoxesByPage,
    activeHighlightId = null,
    activeAnnotationId = null,
    activeNoteTagId = null,
    activeThreadId = null,
    pinPlacementTarget = null,
    pendingRegions,
    tocHighlight = null,
    activeHighlights,
    activeCitationId,
    highlightVersion,
    searchOpen,
    hasOpenModal = false,
    searchFocusTrigger,
    onCloseSearch,
    onClearCitation,
    onClearActiveHighlight,
    onClearActiveAnnotation,
    onFocusCitation,
    onTotalPagesChange,
    onPdfDocChange,
    onCurrentPageChange,
    onViewportAnchorChange,
    onUserScrollIntent,
    onSaveProgress,
    onRegionSelected,
    onCreateNoteFromRegion,
    onClickNoteTag,
    onMoveNotePin,
    onUnpinNoteTag,
    onClickThreadPin,
    onMoveThreadPin,
    onUnpinThreadPin,
    onCompletePlacePin,
    onCancelPlacePin,
    onAskTextSelection,
    onBeforeQuickTranslate,
    onPromoteQuickTranslate,
    paperTitle,
    onCreateHighlight,
    onCreateTextBox,
    onUpdateHighlight,
    onDeleteHighlight,
    onAskHighlight,
    onExitPanMode,
    onExitSelectMode,
    onExitTextBoxMode,
    onZoomIn,
    onZoomOut,
    onSetScale,
  },
  ref
) {
  const containerRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pagesLayerRef = useRef<HTMLDivElement | null>(null);
  const crossRegionCacheRef = useRef<Map<string, CitationHighlight[]>>(new Map());
  const devicePixelRatio = useDevicePixelRatio(260);
  const [appendTranslate, setAppendTranslate] = useState<boolean>(
    () => readQuickTranslatePrefs().appendMode
  );
  const [quickTranslate, setQuickTranslate] = useState<{
    anchor: QuickTranslateAnchor;
    incomingSelection: QuickTranslateIncomingSelection | null;
  } | null>(null);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({
    width: 720,
    height: 640,
  });
  const incomingTranslateSeqRef = useRef(0);
  const lastAutoFedSelectionRef = useRef<TextSelectionState | null>(null);
  const handleAppendTranslateChange = useCallback((next: boolean) => {
    setAppendTranslate(next);
    saveQuickTranslatePrefs({ appendMode: next });
  }, []);
  const [regionChoice, setRegionChoice] = useState<{
    region: PendingRegion;
    left: number;
    top: number;
    placeBelow: boolean;
  } | null>(null);
  const [highlightStyle, setHighlightStyle] = useState<HighlightDisplayStyle>(() =>
    readStoredHighlightStyle()
  );
  const handleToggleHighlightStyle = useCallback(() => {
    setHighlightStyle((prev) => {
      const next: HighlightDisplayStyle = prev === 'fill' ? 'underline' : 'fill';
      saveStoredHighlightStyle(next);
      return next;
    });
  }, []);

  const { pdfDoc, loading, error, defaultBaseSize, getCachedTextContent } = usePdfDocument({
    paperId,
    initialPage,
    onPdfDocChange,
    onTotalPagesChange,
    onCurrentPageChange,
  });

  const { visiblePages, pageNodesRef, registerPageNode, scrollToPage, scrollToHighlight } =
    usePdfPages({
      scrollRef,
      pdfDoc,
      paperId,
      initialPage,
      paused: isHidden,
    });

  const pendingScrollRef = useRef<PendingScrollTarget | null>(null);
  const scrollToPageRef = useRef(scrollToPage);
  const scrollToHighlightRef = useRef(scrollToHighlight);
  useLayoutEffect(() => {
    scrollToPageRef.current = scrollToPage;
    scrollToHighlightRef.current = scrollToHighlight;
  }, [scrollToPage, scrollToHighlight]);

  const hasPendingScroll = useCallback(() => pendingScrollRef.current !== null, []);
  const flushPendingScroll = useCallback((): boolean => {
    const target = pendingScrollRef.current;
    if (!target) return false;
    pendingScrollRef.current = null;
    // 侧栏动画落稳后直落目标位置，不再叠一次 smooth 长滑行
    if (target.kind === 'page') {
      scrollToPageRef.current(target.pdfPage, false);
    } else {
      scrollToHighlightRef.current(target.pdfPage, target.bbox, target.align, false);
    }
    return true;
  }, []);

  const { renderScale, computeFitWidthScale, isSidebarAnimatingRef, pendingGpuCleanupRef } =
    usePdfScale({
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
      onFlushPendingScroll: flushPendingScroll,
    });

  // 高倍缩放局部高清层共享的视口变更节流计数（仅在 renderScale > 1.8 且非连续缩放中间态时更新）
  const [detailViewportVersion, setDetailViewportVersion] = useState(0);
  const liveScaleRef = useRef(scale);
  const liveRenderScaleRef = useRef(renderScale);
  useLayoutEffect(() => {
    liveScaleRef.current = scale;
    liveRenderScaleRef.current = renderScale;
  }, [scale, renderScale]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || isHidden || renderScale <= 1.8) return;
    let timer: number | null = null;
    const scheduleTick = () => {
      if (Math.abs(liveScaleRef.current - liveRenderScaleRef.current) > 0.01) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (Math.abs(liveScaleRef.current - liveRenderScaleRef.current) > 0.01) return;
        setDetailViewportVersion((v) => v + 1);
      }, 120);
    };
    el.addEventListener('scroll', scheduleTick, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(scheduleTick);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', scheduleTick);
      ro?.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [isHidden, renderScale]);

  const {
    searchQuery,
    setSearchQuery,
    searchMatches,
    setSearchMatches,
    currentMatchIdx,
    searching,
    activeMatch,
    jumpToSearchMatch,
    resetSearch,
  } = usePdfSearch({
    pdfDoc,
    searchOpen,
    scrollRef,
    getCachedTextContent,
    scrollToPage,
  });

  const { scheduleScrollTracking } = usePdfScrollTracking({
    scrollRef,
    pdfDoc,
    paperId,
    initialPage,
    pageNodesRef,
    onCurrentPageChange,
    onViewportAnchorChange,
    onSaveProgress,
  });

  const effectiveSelectMode = selectMode && !pinPlacementTarget;

  const {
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
  } = usePdfSelectionInteraction({
    containerRef,
    scrollRef,
    highlights,
    equationBBoxesByPage,
    textBBoxesByPage,
    selectMode: effectiveSelectMode,
    textBoxMode,
    panActive: panMode,
    annotationVisibility,
    activeHighlightId,
    activeAnnotationId,
    activeCitationId,
    activeHighlights,
    onClearActiveHighlight,
    onClearActiveAnnotation,
    onClearCitation,
  });

  const handlePanStart = useCallback(() => {
    onUserScrollIntent?.();
    clearAllInteraction();
    onClearActiveHighlight?.();
    onClearActiveAnnotation?.();
    onClearCitation?.();
  }, [
    onUserScrollIntent,
    clearAllInteraction,
    onClearActiveHighlight,
    onClearActiveAnnotation,
    onClearCitation,
  ]);

  const { isPanActive, isDragging } = usePdfPanTool({
    scrollRef,
    enabled: Boolean(pdfDoc) && !loading && !error && !isHidden,
    panMode,
    hasOpenModal,
    onPanStart: handlePanStart,
  });

  // 切入常驻抓手模式时立即清空页面内全部临时选中/编辑/草稿态，防止误触
  useEffect(() => {
    if (!panMode) return;
    clearAllInteraction();
  }, [panMode, clearAllInteraction]);

  usePdfEscapeKey({
    hasOpenModal,
    searchOpen,
    draftTextBox,
    setDraftTextBox,
    editingTextBoxId,
    setEditingTextBoxId,
    selectedTextBoxId,
    setSelectedTextBoxId,
    editingHighlight,
    setEditingHighlight,
    activeHighlightId,
    onClearActiveHighlight,
    activeAnnotationId,
    onClearActiveAnnotation,
    textSelection,
    setTextSelection,
    panMode,
    selectMode,
    textBoxMode,
    activeCitationId,
    activeHighlightsLength: activeHighlights.length,
    onClearCitation,
    onExitPanMode,
    onExitSelectMode,
    onExitTextBoxMode,
  });

  useEffect(() => {
    pendingScrollRef.current = null;
    crossRegionCacheRef.current.clear();
    resetInteraction();
    setQuickTranslate(null);
    lastAutoFedSelectionRef.current = null;
    setRegionChoice(null);
    setSearchMatches([]);
  }, [paperId, resetInteraction, setSearchMatches]);

  const isQuickTranslateOpen = quickTranslate !== null;

  // 临时翻译悬浮窗打开时通过 ResizeObserver 实时追踪容器尺寸，关闭即断开零闲置开销
  useEffect(() => {
    if (!isQuickTranslateOpen) return;
    const el = containerRef.current;
    if (!el) return;

    const syncSize = () => {
      const nextW = el.clientWidth || 720;
      const nextH = el.clientHeight || 640;
      setContainerSize((prev) =>
        prev.width === nextW && prev.height === nextH
          ? prev
          : { width: nextW, height: nextH }
      );
    };

    syncSize();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncSize);
      return () => window.removeEventListener('resize', syncSize);
    }
    const observer = new ResizeObserver(syncSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isQuickTranslateOpen]);

  // 拼接模式开启且临时翻译窗已打开时，新划词自动追加到原文末尾（保留已有译文、窗口坐标与黑色划词工具条）
  useEffect(() => {
    if (!isQuickTranslateOpen || !appendTranslate || !textSelection) return;
    if (textSelection === lastAutoFedSelectionRef.current) return;
    if (!(textSelection.region.selected_text ?? '').trim()) return;

    lastAutoFedSelectionRef.current = textSelection;
    if (onBeforeQuickTranslate && !onBeforeQuickTranslate()) {
      return;
    }
    const nextRegion = textSelection.region;
    incomingTranslateSeqRef.current += 1;
    const nextSeq = incomingTranslateSeqRef.current;
    setQuickTranslate((prev) =>
      prev
        ? {
            anchor: prev.anchor,
            incomingSelection: {
              seq: nextSeq,
              region: nextRegion,
              mode: 'append',
            },
          }
        : prev
    );
  }, [isQuickTranslateOpen, appendTranslate, textSelection, onBeforeQuickTranslate]);

  useEffect(() => {
    if (!regionChoice && !pinPlacementTarget) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !hasOpenModal) {
        if (regionChoice) {
          setRegionChoice(null);
        } else if (pinPlacementTarget) {
          onCancelPlacePin?.();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [regionChoice, pinPlacementTarget, hasOpenModal, onCancelPlacePin]);

  const handlePlacePinAt = useCallback(
    (pdfPage: number, pinBBox: BBox) => {
      if (!pinPlacementTarget) return;
      onCompletePlacePin?.(pinPlacementTarget, pdfPage, pinBBox);
    },
    [pinPlacementTarget, onCompletePlacePin]
  );

  const handleRegionBoxCompleted = useCallback(
    (region: PendingRegion) => {
      if (!onCreateNoteFromRegion) {
        onRegionSelected(region);
        return;
      }
      const rootEl = containerRef.current;
      const pageEl = pageNodesRef.current.get(region.pdf_page);
      if (!rootEl || !pageEl) {
        setRegionChoice({
          region,
          left: (rootEl?.clientWidth ?? 640) / 2,
          top: 120,
          placeBelow: true,
        });
        return;
      }
      const rootRect = rootEl.getBoundingClientRect();
      const pageRect = pageEl.getBoundingClientRect();
      const centerX =
        pageRect.left + ((region.bbox[0] + region.bbox[2]) / 2000) * pageRect.width - rootRect.left;
      const boxTop = pageRect.top + (region.bbox[1] / 1000) * pageRect.height - rootRect.top;
      const boxBottom = pageRect.top + (region.bbox[3] / 1000) * pageRect.height - rootRect.top;
      const clampedLeft = Math.min(Math.max(130, centerX), Math.max(130, rootRect.width - 130));
      const placeBelow = boxBottom < rootRect.height - 64 || boxTop < 56;
      const top = placeBelow
        ? Math.min(Math.max(56, rootRect.height - 56), Math.max(56, boxBottom))
        : Math.min(Math.max(56, rootRect.height - 56), Math.max(56, boxTop));
      setRegionChoice({ region, left: clampedLeft, top, placeBelow });
    },
    [onCreateNoteFromRegion, onRegionSelected, pageNodesRef]
  );

  useImperativeHandle(
    ref,
    () => ({
      scrollToPage: (pdfPage, smooth = true) => {
        if (isSidebarAnimatingRef.current || pendingGpuCleanupRef.current) {
          pendingScrollRef.current = { kind: 'page', pdfPage, smooth };
          return;
        }
        scrollToPage(pdfPage, smooth);
      },
      scrollToHighlight: (pdfPage, bbox, align = 'center') => {
        if (isSidebarAnimatingRef.current || pendingGpuCleanupRef.current) {
          pendingScrollRef.current = { kind: 'highlight', pdfPage, bbox, align };
          return;
        }
        scrollToHighlight(pdfPage, bbox, align);
      },
      computeFitWidthScale: () => computeFitWidthScale(4.0),
      resolveBlockHighlights: (block: TranslationBlock) =>
        resolveCrossRegionHighlights({
          pdfDoc,
          getCachedTextContent,
          block,
          cache: crossRegionCacheRef.current,
          paperId,
        }),
      clearHighlightInteraction,
      clearTextBoxInteraction,
      clearAnnotationInteraction,
      clearAllInteraction,
    }),
    [
      clearAllInteraction,
      clearAnnotationInteraction,
      clearHighlightInteraction,
      clearTextBoxInteraction,
      computeFitWidthScale,
      getCachedTextContent,
      isSidebarAnimatingRef,
      paperId,
      pdfDoc,
      pendingGpuCleanupRef,
      scrollToPage,
      scrollToHighlight,
    ]
  );

  const handleScroll = () => {
    if (textSelection) {
      setTextSelection(null);
    }
    if (regionChoice) {
      setRegionChoice(null);
    }
    scheduleScrollTracking();
  };

  const effectiveSearchQuery = searchOpen ? searchQuery : '';
  const pageNumbers = pdfDoc
    ? Array.from({ length: pdfDoc.numPages }, (_, idx) => idx + 1)
    : [];

  return (
    <main
      ref={containerRef}
      className="relative flex-1 min-w-0 bg-[#F3F1EC] flex flex-col overflow-hidden"
    >
      {/* One-shot Zotero-style Pin Placement Banner (note_tag or thread) */}
      {pinPlacementTarget && !loading && !error && (
        <div
          className={`ios-pill-enter absolute top-3 left-1/2 -translate-x-1/2 z-30 pl-3 pr-1.5 py-1.5 rounded-full text-white text-[12px] shadow-md flex items-center gap-2 backdrop-blur-xs max-w-[92%] ${
            pinPlacementTarget.kind === 'thread'
              ? 'bg-[#0F766E]/95'
              : 'bg-[#B45309]/95'
          }`}
        >
          <Pin className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            正在为{pinPlacementTarget.kind === 'thread' ? '对话' : '笔记'}「
            {pinPlacementTarget.title}」放置图钉 · 单击 PDF 任意位置钉放 · Esc 取消
          </span>
          <button
            type="button"
            onClick={() => onCancelPlacePin?.()}
            aria-label="取消放置图钉"
            className="p-0.5 rounded-full hover:bg-white/20 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Dual-action Floating Bar after Box Selection */}
      {regionChoice && !pinPlacementTarget && (
        <div
          data-region-choice-popover
          style={{
            left: regionChoice.left,
            top: regionChoice.top,
            transform: regionChoice.placeBelow
              ? 'translate(-50%, 8px)'
              : 'translate(-50%, calc(-100% - 8px))',
          }}
          className="absolute z-30 select-none"
        >
          <div className="ios-popover-enter inline-flex items-center gap-1 px-2 py-1.5 rounded-2xl bg-[#1C1917]/95 backdrop-blur-md text-white shadow-[0_10px_28px_rgba(0,0,0,0.28)] border border-white/15">
            <button
              type="button"
              onClick={() => {
                const region = regionChoice.region;
                setRegionChoice(null);
                onRegionSelected(region);
              }}
              className="ios-press h-7 px-2.5 rounded-xl hover:bg-white/15 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#FBBF24]" />
              <span>问 AI</span>
            </button>
            <div className="w-px h-4 bg-white/15" />
            <button
              type="button"
              onClick={() => {
                const region = regionChoice.region;
                setRegionChoice(null);
                onCreateNoteFromRegion?.(region);
              }}
              className="ios-press h-7 px-2.5 rounded-xl hover:bg-white/15 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <NotebookPen className="w-3.5 h-3.5 text-[#34D399]" />
              <span>建精读笔记</span>
            </button>
            <div className="w-px h-4 bg-white/15" />
            <button
              type="button"
              onClick={() => setRegionChoice(null)}
              aria-label="取消选区"
              className="p-1 rounded-lg hover:bg-white/15 text-[#D6D3CD] hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Floating Citation Locator Pill */}
      {!panMode &&
        !selectMode &&
        !textBoxMode &&
        activeCitationId &&
        activeHighlights.length > 0 &&
        paperId &&
        !loading &&
        !error && (
          <div className="ios-pill-enter absolute top-3 left-1/2 -translate-x-1/2 z-20 pl-3 pr-1.5 py-1.5 rounded-full bg-[#1F2328]/88 text-white text-[12px] shadow-md flex items-center gap-2 backdrop-blur-xs">
            <button
              type="button"
              onClick={() => onFocusCitation?.()}
              title="点击重新定位到该引用区域"
              className="inline-flex items-center gap-1.5 hover:text-[#93C5FD] transition-colors cursor-pointer"
            >
              <span className="w-2 h-2 rounded-full bg-[#60A5FA] animate-pulse" />
              <span className="font-mono font-semibold">[{activeCitationId}]</span>
              <span className="text-white/85">引用定位中 · 点击空白处或 Esc 关闭</span>
            </button>
            <button
              type="button"
              onClick={() => onClearCitation?.()}
              title="关闭引用定位框 (Esc)"
              aria-label="关闭引用定位框"
              className="p-0.5 rounded-full hover:bg-white/15 text-white/80 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

      {/* In-PDF Full-Text Search Bar */}
      <PdfSearchBar
        open={searchOpen && Boolean(pdfDoc)}
        focusTrigger={searchFocusTrigger}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        currentIndex={currentMatchIdx}
        totalMatches={searchMatches.length}
        searching={searching}
        onPrev={() => jumpToSearchMatch(currentMatchIdx - 1)}
        onNext={() => jumpToSearchMatch(currentMatchIdx + 1)}
        onClose={() => {
          resetSearch();
          onCloseSearch();
        }}
      />

      {/* Native Text Selection Floating Action Bar */}
      {textSelection && !selectMode && !isPanActive && (
        <TextSelectionPopover
          left={textSelection.left}
          top={textSelection.top}
          placeBelow={textSelection.placeBelow}
          selectedText={textSelection.region.selected_text ?? ''}
          canHighlight={textSelection.highlightRects.length > 0}
          highlightStyle={highlightStyle}
          onToggleHighlightStyle={handleToggleHighlightStyle}
          onHighlight={(color) => {
            const sel = textSelection;
            clearNativeSelection();
            if (!sel.highlightRects.length) return;
            void onCreateHighlight({
              pdf_page: sel.region.pdf_page,
              rects: sel.highlightRects,
              color,
              selected_text: sel.region.selected_text ?? '',
            });
          }}
          onAskAi={() => {
            const region = textSelection.region;
            clearNativeSelection();
            onAskTextSelection(region);
          }}
          onTranslate={() => {
            if (onBeforeQuickTranslate && !onBeforeQuickTranslate()) {
              clearNativeSelection();
              return;
            }
            const sel = textSelection;
            const rect = containerRef.current?.getBoundingClientRect();
            if (rect) {
              setContainerSize({
                width: containerRef.current?.clientWidth || rect.width || 720,
                height: containerRef.current?.clientHeight || rect.height || 640,
              });
            }
            const anchor: QuickTranslateAnchor = {
              region: sel.region,
              left: sel.left,
              top: sel.top,
              placeBelow: sel.placeBelow,
            };
            // 拼接模式下窗口已打开时保留黑色划词工具条，方便顺手高亮或问 AI
            if (!(appendTranslate && quickTranslate)) {
              clearNativeSelection();
            }
            lastAutoFedSelectionRef.current = sel;
            if (quickTranslate) {
              incomingTranslateSeqRef.current += 1;
              const nextSeq = incomingTranslateSeqRef.current;
              const nextMode: 'append' | 'replace' = appendTranslate ? 'append' : 'replace';
              setQuickTranslate((prev) =>
                prev
                  ? {
                      anchor: prev.anchor,
                      incomingSelection: {
                        seq: nextSeq,
                        region: sel.region,
                        mode: nextMode,
                      },
                    }
                  : { anchor, incomingSelection: null }
              );
            } else {
              setQuickTranslate({
                anchor,
                incomingSelection: null,
              });
            }
          }}
          onCopied={clearNativeSelection}
        />
      )}

      {/* Lightweight Quick Translate Popover */}
      {quickTranslate && paperId && (
        <QuickTranslatePopover
          paperId={paperId}
          paperTitle={paperTitle}
          anchor={quickTranslate.anchor}
          incomingSelection={quickTranslate.incomingSelection}
          appendMode={appendTranslate}
          onAppendModeChange={handleAppendTranslateChange}
          containerWidth={containerSize.width}
          containerHeight={containerSize.height}
          onClose={() => setQuickTranslate(null)}
          onPromoteToChat={(region, translatedText, openInNewThread) => {
            onPromoteQuickTranslate?.(region, translatedText, openInNewThread);
          }}
        />
      )}

      {/* Existing Highlight Edit Popover */}
      {annotationVisibility.highlights &&
        activeEditingHighlight &&
        editingHighlight &&
        !selectMode &&
        !isPanActive && (
        <HighlightEditPopover
          highlight={activeEditingHighlight}
          left={editingHighlight.left}
          top={editingHighlight.top}
          placeBelow={editingHighlight.placeBelow}
          highlightStyle={highlightStyle}
          onToggleHighlightStyle={handleToggleHighlightStyle}
          onChangeColor={(id, color) => onUpdateHighlight(id, { color })}
          onSaveComment={(id, comment) => onUpdateHighlight(id, { comment })}
          onAskAi={(hl) => {
            setEditingHighlight(null);
            onClearActiveHighlight?.();
            onAskHighlight(hl);
          }}
          onDelete={async (id) => {
            setEditingHighlight(null);
            await onDeleteHighlight(id);
          }}
          onClose={() => {
            setEditingHighlight(null);
            onClearActiveHighlight?.();
          }}
        />
      )}

      <div
        ref={scrollRef}
        data-pan-active={isPanActive ? 'true' : undefined}
        onScroll={handleScroll}
        onWheel={onUserScrollIntent}
        onTouchStart={onUserScrollIntent}
        onPointerDown={onUserScrollIntent}
        onKeyDown={(e) => {
          if (
            e.key === 'ArrowUp' ||
            e.key === 'ArrowDown' ||
            e.key === 'PageUp' ||
            e.key === 'PageDown' ||
            e.key === 'Home' ||
            e.key === 'End' ||
            e.key === ' '
          ) {
            onUserScrollIntent?.();
          }
        }}
        onMouseDown={(e) => {
          if (textSelection && !(e.target instanceof HTMLElement && e.target.closest('.textLayer'))) {
            setTextSelection(null);
          }
          setSelectedTextBoxId(null);
        }}
        onMouseUp={handleTextMouseUp}
        className={`flex-1 overflow-y-auto overflow-x-auto px-2.5 sm:px-3.5 py-4 pb-14 flex flex-col gap-5 ${
          isDragging ? 'cursor-grabbing select-none' : isPanActive ? 'cursor-grab select-none' : ''
        }`}
      >
        {!paperId ? (
          hasPapers ? (
            <div className="ios-card mx-auto mt-24 px-6 py-4 text-center text-[13px] text-[#57606A]">
              请从左上角选择一篇论文，或点击「上传 PDF」添加新论文
            </div>
          ) : (
            <div className="ios-card mx-auto mt-20 w-full max-w-[420px] p-7 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] mx-auto">
                <BookOpen className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-[16px] font-semibold text-[#1F2328]">
                  你的书架还没有论文
                </h3>
                <p className="text-[13px] text-[#57606A] leading-relaxed">
                  上传第一篇 PDF 论文，AI 将自动解析排版、图表与公式
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenUpload}
                className="ios-press h-10 px-5 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[13.5px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-xs"
              >
                <FileUp className="w-4 h-4" />
                <span>上传 PDF 论文</span>
              </button>
            </div>
          )
        ) : loading ? (
          <PdfLoadingSkeleton />
        ) : error ? (
          <div className="mx-auto mt-24 px-4 py-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[13px]">
            PDF 加载失败：{error}
          </div>
        ) : pdfDoc ? (
          <div ref={pagesLayerRef} className="flex flex-col gap-5 w-fit min-w-full">
            {pageNumbers.map((pageNum) => (
              <PdfPageView
                key={`${paperId}-${pageNum}`}
                pdfDoc={pdfDoc}
                pageNum={pageNum}
                scale={scale}
                renderScale={renderScale}
                devicePixelRatio={devicePixelRatio}
                scrollRef={scrollRef}
                detailViewportVersion={detailViewportVersion}
                isCurrentPage={pageNum === currentPage}
                isVisible={visiblePages.has(pageNum)}
                defaultBaseSize={defaultBaseSize}
                selectMode={effectiveSelectMode}
                textBoxMode={textBoxMode && !pinPlacementTarget}
                pinMode={Boolean(pinPlacementTarget)}
                annotationVisibility={annotationVisibility}
                annotations={annotations}
                noteTags={noteTags}
                threads={threads}
                highlights={highlights}
                highlightStyle={highlightStyle}
                focusedHighlightId={focusedHighlightId}
                activeAnnotationId={activeAnnotationId}
                activeNoteTagId={activeNoteTagId}
                activeThreadId={activeThreadId}
                pendingRegions={pendingRegions}
                draftRegionChoice={regionChoice?.region ?? null}
                visualBBoxes={visualBBoxesByPage?.[pageNum]}
                textBBoxes={textBBoxesByPage?.[pageNum]}
                tocHighlight={
                  tocHighlight && tocHighlight.pdf_page === pageNum ? tocHighlight : null
                }
                activeHighlights={activeHighlights}
                activeCitationId={activeCitationId}
                highlightVersion={highlightVersion}
                onClearCitation={onClearCitation}
                searchQuery={effectiveSearchQuery}
                activeMatchIndexInPage={
                  activeMatch && activeMatch.pageNum === pageNum
                    ? activeMatch.matchIndexInPage
                    : null
                }
                selectedTextBoxId={selectedTextBoxId}
                editingTextBoxId={editingTextBoxId}
                draftTextBox={draftTextBox}
                getCachedTextContent={getCachedTextContent}
                onPageMeasured={registerPageNode}
                onRegionSelected={handleRegionBoxCompleted}
                onClickNoteTag={onClickNoteTag}
                onMoveNotePin={onMoveNotePin}
                onUnpinNoteTag={onUnpinNoteTag}
                onClickThreadPin={onClickThreadPin}
                onMoveThreadPin={onMoveThreadPin}
                onUnpinThreadPin={onUnpinThreadPin}
                onPlacePinAt={handlePlacePinAt}
                onDropDraftTextBox={(pNum, x0, y0, widthNorm = 240, minHeightNorm) => {
                  setSelectedTextBoxId(null);
                  setEditingTextBoxId(null);
                  setDraftTextBox({
                    pageNum: pNum,
                    x0,
                    y0,
                    widthNorm,
                    minHeightNorm,
                    color: 'ink',
                    fontSize: 14,
                    style: { ...DEFAULT_NEW_TEXTBOX_STYLE },
                  });
                }}
                onSelectTextBox={(id) => {
                  setEditingHighlight(null);
                  setTextSelection(null);
                  setSelectedTextBoxId(id);
                }}
                onStartEditTextBox={(id) => {
                  setSelectedTextBoxId(id);
                  setEditingTextBoxId(id);
                }}
                onStopEditTextBox={() => setEditingTextBoxId(null)}
                onCommitDraftTextBox={async (payload) => {
                  setDraftTextBox(null);
                  const created = await onCreateTextBox(payload);
                  onExitTextBoxMode();
                  if (created?.id) {
                    setSelectedTextBoxId(created.id);
                  }
                }}
                onCancelDraftTextBox={() => setDraftTextBox(null)}
                onUpdateTextBox={onUpdateHighlight}
                onDeleteTextBox={async (id) => {
                  if (selectedTextBoxId === id) setSelectedTextBoxId(null);
                  if (editingTextBoxId === id) setEditingTextBoxId(null);
                  await onDeleteHighlight(id);
                }}
              />
            ))}
          </div>
        ) : null}
      </div>
    </main>
  );
});
