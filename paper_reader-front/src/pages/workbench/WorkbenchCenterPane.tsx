import { useLayoutEffect, useMemo, useRef, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Sparkles } from 'lucide-react';
import { PaneEdgeHandle } from '../../components/PaneEdgeHandle';
import {
  PaperTranslationPane,
  type PaperTranslationPaneHandle,
} from '../../components/PaperTranslationPane';
import { PdfWorkspace, type PdfWorkspaceHandle, type PdfWorkspaceProps } from '../../components/PdfWorkspace';
import { TranslationSplitHandles } from '../../components/TranslationSplitHandles';
import type {
  AiConfigStatus,
  AnnotationItem,
  AnnotationLayerVisibility,
  BBox,
  CitationHighlight,
  PaperStatusResponse,
  PaperTranslationState,
  PdfHighlightItem,
  PendingRegion,
  TocHighlightTarget,
  TranslationBlock,
  TranslationViewMode,
  ViewportAnchor,
} from '../../types/workbench';

interface WorkbenchCenterPaneProps {
  centerSplitAreaRef: RefObject<HTMLDivElement | null>;
  onCenterMouseMove: (ev: ReactMouseEvent<HTMLDivElement>) => void;
  onCenterMouseLeave: () => void;
  translationViewMode: TranslationViewMode;
  hasOpenedTranslation: boolean;
  onChangeTranslationViewMode: (mode: TranslationViewMode) => void;
  splitLeftPct: number;
  transFontScale: number;
  onSetTransFontScale: (nextScale: number) => void;
  onTransFontZoomIn: () => void;
  onTransFontZoomOut: () => void;
  onResetTransFontScale: () => void;
  onStartResizeSplit: (startClientX: number) => void;
  onResetSplitLeftPct: () => void;

  pdfRef: RefObject<PdfWorkspaceHandle | null>;
  activePaperId: string | null;
  hasPapers: boolean;
  onOpenUpload: () => void;
  initialPage: number;
  currentPage: number;
  tocHighlight?: TocHighlightTarget | null;
  scale: number;
  zoomMode: 'fit-width' | 'manual';
  isResizingLayout: boolean;
  layoutTransitionKey?: string;
  expectedPdfWidth?: number;
  expectedTransWidth?: number;
  onAutoFitScale: PdfWorkspaceProps['onAutoFitScale'];
  panMode: boolean;
  selectMode: boolean;
  textBoxMode: boolean;
  annotationVisibility: AnnotationLayerVisibility;
  annotations: AnnotationItem[];
  highlights: PdfHighlightItem[];
  activeHighlightId: number | null;
  activeAnnotationId: string | null;
  pendingRegion: PendingRegion | null;
  activeHighlights: CitationHighlight[];
  activeCitationId: string | null;
  highlightVersion: number;
  searchOpen: boolean;
  hasOpenModal: boolean;
  searchFocusTrigger: number;
  onCloseSearch: () => void;
  onClearCitation: () => void;
  onClearActiveHighlight: () => void;
  onClearActiveAnnotation: () => void;
  onFocusCitation: () => void;
  onTotalPagesChange: (total: number) => void;
  onPdfDocChange: (doc: PDFDocumentProxy | null) => void;
  onCurrentPageChange: (page: number) => void;
  onViewportAnchorChange: (anchor: ViewportAnchor) => void;
  onUserScrollIntent: () => void;
  onSaveProgress: (paperId: string, page: number) => void;
  onRegionSelected: (region: PendingRegion) => void;
  onAskTextSelection: (region: PendingRegion) => void;
  onTranslateTextSelection: (region: PendingRegion) => void;
  onCreateHighlight: PdfWorkspaceProps['onCreateHighlight'];
  onCreateTextBox: PdfWorkspaceProps['onCreateTextBox'];
  onUpdateHighlight: PdfWorkspaceProps['onUpdateHighlight'];
  onDeleteHighlight: PdfWorkspaceProps['onDeleteHighlight'];
  onAskHighlight: PdfWorkspaceProps['onAskHighlight'];
  onExitPanMode: () => void;
  onExitSelectMode: () => void;
  onExitTextBoxMode: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onSetScale?: (nextScale: number) => void;

  translationPaneRef: RefObject<PaperTranslationPaneHandle | null>;
  paperParseStatus: string;
  paperIngestStatus: PaperStatusResponse | null;
  aiConfig: AiConfigStatus | null;
  aiConfigLoaded: boolean;
  enablingAi: boolean;
  totalPages: number;
  translation: PaperTranslationState | null;
  translationLoadingInitial: boolean;
  translationLoadError: string | null;
  isFullTranslating: boolean;
  retryingBlockIds: Set<string>;
  activeTransBlockId: string | null;
  syncScroll: boolean;
  onToggleSyncScroll: () => void;
  onTranslateFull: () => void;
  onStopFull: () => void;
  onRetryBlock: (blockId: string) => void;
  onSelectBlock: (block: TranslationBlock) => void;
  onEnablePaperAi: () => void;
  onOpenAiSettings: (notice?: string) => void;
  onReuploadPaper: () => void;
  onPreviewImage: (src: string, caption: string) => void;

  rightCollapsed: boolean;
  onExpandRight: () => void;
  isIngesting: boolean;
  ingestPct: number;
  busy: boolean;

  leftCollapsed: boolean;
  leftHandleVisible: boolean;
  onToggleLeft: () => void;
  onLeftHandleMouseEnter: () => void;
  onLeftHandleMouseLeave: () => void;
  rightHandleVisible: boolean;
  onToggleRight: () => void;
  onRightHandleMouseEnter: () => void;
  onRightHandleMouseLeave: () => void;
}

export function WorkbenchCenterPane({
  centerSplitAreaRef,
  onCenterMouseMove,
  onCenterMouseLeave,
  translationViewMode,
  hasOpenedTranslation,
  onChangeTranslationViewMode,
  splitLeftPct,
  transFontScale,
  onSetTransFontScale,
  onTransFontZoomIn,
  onTransFontZoomOut,
  onResetTransFontScale,
  onStartResizeSplit,
  onResetSplitLeftPct,
  pdfRef,
  activePaperId,
  hasPapers,
  onOpenUpload,
  initialPage,
  currentPage,
  tocHighlight = null,
  scale,
  zoomMode,
  isResizingLayout,
  layoutTransitionKey,
  expectedPdfWidth,
  expectedTransWidth,
  onAutoFitScale,
  panMode,
  selectMode,
  textBoxMode,
  annotationVisibility,
  annotations,
  highlights,
  activeHighlightId,
  activeAnnotationId,
  pendingRegion,
  activeHighlights,
  activeCitationId,
  highlightVersion,
  searchOpen,
  hasOpenModal,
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
  onAskTextSelection,
  onTranslateTextSelection,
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
  translationPaneRef,
  paperParseStatus,
  paperIngestStatus,
  aiConfig,
  aiConfigLoaded,
  enablingAi,
  totalPages,
  translation,
  translationLoadingInitial,
  translationLoadError,
  isFullTranslating,
  retryingBlockIds,
  activeTransBlockId,
  syncScroll,
  onToggleSyncScroll,
  onTranslateFull,
  onStopFull,
  onRetryBlock,
  onSelectBlock,
  onEnablePaperAi,
  onOpenAiSettings,
  onReuploadPaper,
  onPreviewImage,
  rightCollapsed,
  onExpandRight,
  isIngesting,
  ingestPct,
  busy,
  leftCollapsed,
  leftHandleVisible,
  onToggleLeft,
  onLeftHandleMouseEnter,
  onLeftHandleMouseLeave,
  rightHandleVisible,
  onToggleRight,
  onRightHandleMouseEnter,
  onRightHandleMouseLeave,
}: WorkbenchCenterPaneProps) {
  const { equationBBoxesByPage, textBBoxesByPage } = useMemo(() => {
    const eqMap: Record<number, BBox[]> = {};
    const txtMap: Record<number, BBox[]> = {};
    if (!translation?.pages?.length) {
      return { equationBBoxesByPage: eqMap, textBBoxesByPage: txtMap };
    }
    for (const page of translation.pages) {
      const eqBoxes: BBox[] = [];
      const txtBoxes: BBox[] = [];
      for (const block of page.blocks ?? []) {
        if (!Array.isArray(block.bbox) || block.bbox.length < 4) continue;
        const type = String(block.block_type ?? '').toLowerCase();
        if (type === 'equation' || type === 'formula' || type === 'interline_equation') {
          eqBoxes.push(block.bbox);
        } else if (type === 'text' || type === 'title' || type === 'ref_text') {
          txtBoxes.push(block.bbox);
        }
      }
      if (eqBoxes.length > 0) {
        eqMap[page.pdf_page] = eqBoxes;
      }
      if (txtBoxes.length > 0) {
        txtMap[page.pdf_page] = txtBoxes;
      }
    }
    return { equationBBoxesByPage: eqMap, textBBoxesByPage: txtMap };
  }, [translation]);

  const transInnerRef = useRef<HTMLDivElement | null>(null);
  const prevTransModeRef = useRef<TranslationViewMode>(translationViewMode);
  const transLockTimerRef = useRef<number | null>(null);
  const lastTransWidthRef = useRef<number>(expectedTransWidth ?? 0);

  // 视图切换（含首次 off → split）的 360ms 动画期间锁定译文内层宽度，消除逐帧重排与工具栏换行
  useLayoutEffect(() => {
    const prevMode = prevTransModeRef.current;
    prevTransModeRef.current = translationViewMode;
    const innerEl = transInnerRef.current;
    if (!innerEl) return;

    if (isResizingLayout) {
      if (transLockTimerRef.current !== null) {
        window.clearTimeout(transLockTimerRef.current);
        transLockTimerRef.current = null;
      }
      innerEl.style.width = '';
      innerEl.style.minWidth = '';
      return;
    }

    if (prevMode === translationViewMode) {
      if (expectedTransWidth && expectedTransWidth > 0 && translationViewMode !== 'off') {
        lastTransWidthRef.current = expectedTransWidth;
      }
      return;
    }

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      innerEl.style.width = '';
      innerEl.style.minWidth = '';
      return;
    }

    if (transLockTimerRef.current !== null) {
      window.clearTimeout(transLockTimerRef.current);
      transLockTimerRef.current = null;
    }

    const measuredW = innerEl.getBoundingClientRect().width;
    const lockW =
      translationViewMode === 'off'
        ? Math.max(measuredW, lastTransWidthRef.current)
        : expectedTransWidth && expectedTransWidth > 0
          ? Math.max(measuredW, expectedTransWidth)
          : Math.max(measuredW, lastTransWidthRef.current);

    if (lockW > 0) {
      const px = `${Math.round(lockW)}px`;
      innerEl.style.width = px;
      innerEl.style.minWidth = px;
      if (translationViewMode !== 'off' && expectedTransWidth && expectedTransWidth > 0) {
        lastTransWidthRef.current = expectedTransWidth;
      }
    }

    transLockTimerRef.current = window.setTimeout(() => {
      transLockTimerRef.current = null;
      innerEl.style.width = '';
      innerEl.style.minWidth = '';
    }, 380);

    return () => {
      if (transLockTimerRef.current !== null) {
        window.clearTimeout(transLockTimerRef.current);
        transLockTimerRef.current = null;
      }
    };
  }, [translationViewMode, expectedTransWidth, isResizingLayout]);

  const isSplit = translationViewMode === 'split';
  const isOnly = translationViewMode === 'only';
  const isOff = translationViewMode === 'off';

  const pdfSlotWidth = isOnly
    ? '0%'
    : isSplit
      ? `calc(${splitLeftPct}% - 4px)`
      : '100%';
  const transSlotWidth = isOnly
    ? '100%'
    : isSplit
      ? `calc(${100 - splitLeftPct}% - 4px)`
      : '0%';

  return (
    <div
      ref={centerSplitAreaRef}
      onMouseMove={onCenterMouseMove}
      onMouseLeave={onCenterMouseLeave}
      className="relative flex-1 min-w-0 flex min-h-0 overflow-hidden"
    >
      <div
        aria-hidden={isOnly}
        inert={isOnly}
        style={{ width: pdfSlotWidth }}
        className={`split-pane-shell relative shrink-0 min-w-0 flex min-h-0 overflow-hidden ${
          isResizingLayout ? 'sidebar-shell-resizing' : ''
        }`}
      >
        <div
          className={`split-pane-inner flex-1 min-w-0 flex min-h-0 overflow-hidden ${
            isOnly ? 'split-pane-inner-collapsed' : ''
          } ${isResizingLayout ? 'sidebar-shell-resizing' : ''}`}
        >
          <PdfWorkspace
            ref={pdfRef}
            paperId={activePaperId}
            hasPapers={hasPapers}
            onOpenUpload={onOpenUpload}
            initialPage={initialPage}
            currentPage={currentPage}
            isHidden={isOnly}
            tocHighlight={tocHighlight}
            scale={scale}
            fitWidthMode={zoomMode === 'fit-width' && !isOnly}
            isResizingLayout={isResizingLayout}
            layoutTransitionKey={layoutTransitionKey}
            expectedPdfWidth={expectedPdfWidth}
            onAutoFitScale={onAutoFitScale}
            panMode={panMode}
            selectMode={selectMode}
            textBoxMode={textBoxMode}
            annotationVisibility={annotationVisibility}
            annotations={annotations}
            highlights={highlights}
            equationBBoxesByPage={equationBBoxesByPage}
            textBBoxesByPage={textBBoxesByPage}
            activeHighlightId={activeHighlightId}
            activeAnnotationId={activeAnnotationId}
            pendingRegion={pendingRegion}
            activeHighlights={activeHighlights}
            activeCitationId={activeCitationId}
            highlightVersion={highlightVersion}
            searchOpen={searchOpen}
            hasOpenModal={hasOpenModal}
            searchFocusTrigger={searchFocusTrigger}
            onCloseSearch={onCloseSearch}
            onClearCitation={onClearCitation}
            onClearActiveHighlight={onClearActiveHighlight}
            onClearActiveAnnotation={onClearActiveAnnotation}
            onFocusCitation={onFocusCitation}
            onTotalPagesChange={onTotalPagesChange}
            onPdfDocChange={onPdfDocChange}
            onCurrentPageChange={onCurrentPageChange}
            onViewportAnchorChange={onViewportAnchorChange}
            onUserScrollIntent={onUserScrollIntent}
            onSaveProgress={onSaveProgress}
            onRegionSelected={onRegionSelected}
            onAskTextSelection={onAskTextSelection}
            onTranslateTextSelection={onTranslateTextSelection}
            onCreateHighlight={onCreateHighlight}
            onCreateTextBox={onCreateTextBox}
            onUpdateHighlight={onUpdateHighlight}
            onDeleteHighlight={onDeleteHighlight}
            onAskHighlight={onAskHighlight}
            onExitPanMode={onExitPanMode}
            onExitSelectMode={onExitSelectMode}
            onExitTextBoxMode={onExitTextBoxMode}
            onZoomIn={onZoomIn}
            onZoomOut={onZoomOut}
            onSetScale={onSetScale}
          />
        </div>
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-hidden={!isSplit}
        title="拖拽调整中英对照分栏宽度（双击恢复对半）"
        onMouseDown={(e) => onStartResizeSplit(e.clientX)}
        onDoubleClick={onResetSplitLeftPct}
        className={`pane-resizer split-resizer-shell shrink-0 ${
          isSplit ? 'w-2' : 'split-resizer-collapsed'
        } ${isResizingLayout ? 'sidebar-shell-resizing' : ''}`}
      />

      <div
        aria-hidden={isOff}
        inert={isOff}
        style={{ width: transSlotWidth }}
        className={`split-pane-shell relative shrink-0 min-w-0 flex min-h-0 overflow-hidden ${
          isResizingLayout ? 'sidebar-shell-resizing' : ''
        }`}
      >
        <div
          ref={transInnerRef}
          className={`split-pane-inner flex-1 min-w-0 flex min-h-0 overflow-hidden ${
            isOff ? 'split-pane-inner-collapsed' : ''
          } ${isResizingLayout ? 'sidebar-shell-resizing' : ''}`}
        >
          {hasOpenedTranslation && (
            <PaperTranslationPane
              ref={translationPaneRef}
              paperId={activePaperId}
              paperParseStatus={paperParseStatus}
              paperIngestStatus={paperIngestStatus}
              aiConfig={aiConfig}
              aiConfigLoaded={aiConfigLoaded}
              enablingAi={enablingAi}
              viewMode={isOnly ? 'only' : 'split'}
              isFitWidth={zoomMode === 'fit-width'}
              scale={scale}
              transFontScale={transFontScale}
              onSetTransFontScale={onSetTransFontScale}
              onTransFontZoomIn={onTransFontZoomIn}
              onTransFontZoomOut={onTransFontZoomOut}
              onResetTransFontScale={onResetTransFontScale}
              layoutTransitionKey={layoutTransitionKey}
              expectedTransWidth={expectedTransWidth}
              totalPages={totalPages}
              currentPage={currentPage}
              translation={translation}
              loadingInitial={translationLoadingInitial}
              loadError={translationLoadError}
              isFullTranslating={isFullTranslating}
              retryingBlockIds={retryingBlockIds}
              activeBlockId={activeTransBlockId}
              syncScroll={syncScroll}
              onToggleSyncScroll={onToggleSyncScroll}
              onCurrentPageChange={onCurrentPageChange}
              onViewportAnchorChange={onViewportAnchorChange}
              onUserScrollIntent={onUserScrollIntent}
              onTranslateFull={onTranslateFull}
              onStopFull={onStopFull}
              onRetryBlock={onRetryBlock}
              onSelectBlock={onSelectBlock}
              onClearActiveBlock={onClearCitation}
              onAskTextSelection={onAskTextSelection}
              onEnablePaperAi={onEnablePaperAi}
              onOpenAiSettings={onOpenAiSettings}
              onReuploadPaper={onReuploadPaper}
              onPreviewImage={onPreviewImage}
            />
          )}
        </div>
      </div>

      <TranslationSplitHandles
        viewMode={translationViewMode}
        splitLeftPct={splitLeftPct}
        isResizingLayout={isResizingLayout}
        enabled={Boolean(activePaperId)}
        rightHandleVisible={rightHandleVisible}
        onRightHandleMouseEnter={onRightHandleMouseEnter}
        onRightHandleMouseLeave={onRightHandleMouseLeave}
        onChangeViewMode={onChangeTranslationViewMode}
      />

      {rightCollapsed && (
        <button
          type="button"
          onClick={onExpandRight}
          title="展开右侧 AI 助手 (Ctrl+J)"
          className="ios-press ios-popover-enter absolute right-5 bottom-5 z-30 h-10 px-4 rounded-full bg-white/88 backdrop-blur-xl border border-black/10 shadow-[0_10px_28px_rgba(28,25,23,0.14)] hover:border-[#D97706]/50 text-[13px] font-medium text-[#1F2328] inline-flex items-center gap-2 cursor-pointer transition-all"
        >
          <Sparkles className="w-4 h-4 text-[#D97706]" />
          <span>
            {isIngesting
              ? `AI 解析中${ingestPct > 0 ? ` ${ingestPct}%` : ''}`
              : 'AI 助手'}
          </span>
          {(busy || isIngesting) && (
            <span className="w-2 h-2 rounded-full bg-[#D97706] animate-pulse" />
          )}
        </button>
      )}

      <PaneEdgeHandle
        side="left"
        collapsed={leftCollapsed}
        visible={leftHandleVisible}
        onToggle={onToggleLeft}
        onMouseEnter={onLeftHandleMouseEnter}
        onMouseLeave={onLeftHandleMouseLeave}
        expandLabel="展开左侧栏 (Ctrl+B)"
        collapseLabel="折叠左侧栏 (Ctrl+B)"
        ariaControlsId="workbench-left-sidebar"
      />
      <PaneEdgeHandle
        side="right"
        collapsed={rightCollapsed}
        visible={rightHandleVisible}
        onToggle={onToggleRight}
        onMouseEnter={onRightHandleMouseEnter}
        onMouseLeave={onRightHandleMouseLeave}
        expandLabel="展开右侧 AI 助手 (Ctrl+J)"
        collapseLabel="收起右侧 AI 助手 (Ctrl+J)"
        ariaControlsId="workbench-right-panel"
      />
    </div>
  );
}
