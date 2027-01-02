/**
 * 工作台页面编排入口：只负责组合各领域 hooks 与布局组件。
 * 状态与行为位于 ./workbench/hooks，中心阅读区与弹窗位于 ./workbench/WorkbenchCenterPane 与 WorkbenchOverlays。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  alignOutlineWithMineruToc,
  extractPdfOutlineEntries,
  type RawOutlineEntry,
} from '../components/pdf-workspace/pdfOutline';
import { useNavigate, useParams } from 'react-router-dom';
import { LeftSidebar, type NotesSubTab } from '../components/LeftSidebar';
import type { PaperTranslationPaneHandle } from '../components/PaperTranslationPane';
import type { PdfWorkspaceHandle } from '../components/PdfWorkspace';
import { RightChatPanel } from '../components/RightChatPanel';
import { TopToolbar } from '../components/TopToolbar';
import { useAuth } from '../context/AuthContext';
import type { NoteEditorSavePayload, NoteEditorTarget } from '../components/sidebar/NoteEditorModal';
import type {
  BBox,
  NoteTagItem,
  PendingRegion,
  SaveToNoteDraft,
  ThreadItem,
  TocItem,
} from '../types/workbench';
import type { PinPlacementTarget } from '../utils/notePin';
import { ENABLE_PPT_STUDIO, MAX_ZOOM_SCALE, MIN_ZOOM_SCALE } from './workbench/constants';
import { computeEffectiveSidebarWidths } from './workbench/helpers';
import { usePaperConversation } from './workbench/hooks/usePaperConversation';
import { usePaperIngestPolling } from './workbench/hooks/usePaperIngestPolling';
import { usePaperLifecycle } from './workbench/hooks/usePaperLifecycle';
import { usePaperLibrary } from './workbench/hooks/usePaperLibrary';
import { usePaperNotes } from './workbench/hooks/usePaperNotes';
import { usePaperTranslation } from './workbench/hooks/usePaperTranslation';
import { usePdfViewerState } from './workbench/hooks/usePdfViewerState';
import { useWorkbenchLayout } from './workbench/hooks/useWorkbenchLayout';
import { useWorkbenchShell } from './workbench/hooks/useWorkbenchShell';
import { useWorkbenchShortcuts } from './workbench/hooks/useWorkbenchShortcuts';
import {
  ALL_ANNOTATIONS_HIDDEN,
  ALL_ANNOTATIONS_VISIBLE,
} from './workbench/storage';
import { WorkbenchCenterPane } from './workbench/WorkbenchCenterPane';
import { WorkbenchOverlays } from './workbench/WorkbenchOverlays';

export function WorkbenchPage() {
  const navigate = useNavigate();
  const { paperId: routePaperId } = useParams<{ paperId?: string }>();
  const { user, signOut, signOutAll } = useAuth();
  const pdfRef = useRef<PdfWorkspaceHandle | null>(null);
  const translationPaneRef = useRef<PaperTranslationPaneHandle | null>(null);
  const [scrollIntentVersion, setScrollIntentVersion] = useState(0);
  const handleUserScrollIntent = useCallback(() => {
    setScrollIntentVersion((v) => v + 1);
  }, []);
  const tocHighlightTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [saveToNoteDraft, setSaveToNoteDraft] = useState<SaveToNoteDraft | null>(null);
  const [regionNoteDraft, setRegionNoteDraft] = useState<{
    region: PendingRegion;
    target: NoteEditorTarget;
  } | null>(null);
  const [notesSubTab, setNotesSubTab] = useState<NotesSubTab>(() => {
    try {
      const raw = localStorage.getItem('pr_left_notes_subtab');
      return raw === 'annotations' || raw === 'notes' ? raw : 'notes';
    } catch {
      return 'notes';
    }
  });
  const handleNotesSubTabChange = useCallback((next: NotesSubTab) => {
    setNotesSubTab(next);
    try {
      localStorage.setItem('pr_left_notes_subtab', next);
    } catch {
      // ignore storage errors
    }
  }, []);
  const [pinPlacementTarget, setPinPlacementTarget] = useState<PinPlacementTarget | null>(null);
  const [toastNotice, setToastNotice] = useState<string | null>(null);

  const showToastNotice = useCallback((message: string) => {
    setToastNotice(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastNotice(null);
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (tocHighlightTimerRef.current !== null) {
        window.clearTimeout(tocHighlightTimerRef.current);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const shell = useWorkbenchShell();
  const layout = useWorkbenchLayout();

  const library = usePaperLibrary({
    requireLlmKey: shell.requireLlmKey,
    setAiConfig: shell.setAiConfig,
    setBannerError: shell.setBannerError,
  });

  const notes = usePaperNotes({
    activePaperId: library.activePaperId,
    activePaperIdRef: library.activePaperIdRef,
    activePaper: library.activePaper,
    pdfRef,
    setPapers: library.setPapers,
    setBannerError: shell.setBannerError,
  });

  usePaperIngestPolling({
    activePaperId: library.activePaperId,
    activePaperIdRef: library.activePaperIdRef,
    isIngesting: library.isIngesting,
    setPaperIngestStatus: library.setPaperIngestStatus,
    setPapers: library.setPapers,
    refreshToc: notes.refreshToc,
  });

  const viewer = usePdfViewerState({
    pdfRef,
    papersRef: library.papersRef,
    activePaperIdRef: library.activePaperIdRef,
    setPapers: library.setPapers,
  });

  const llmConfigured = shell.aiConfigLoaded ? Boolean(shell.aiConfig?.llm_configured) : true;

  const conversation = usePaperConversation({
    activePaperId: library.activePaperId,
    isIngesting: library.isIngesting,
    activeParseStatus: library.activeParseStatus,
    llmConfigured,
    requireLlmKey: shell.requireLlmKey,
    updateRightCollapsed: layout.updateRightCollapsed,
    setBannerError: shell.setBannerError,
    setAnnotations: notes.setAnnotations,
    setThreads: notes.setThreads,
    activeAnnotationId: notes.activeAnnotationId,
    setActiveAnnotationId: notes.setActiveAnnotationId,
    activeThreadId: notes.activeThreadId,
    setActiveThreadId: notes.setActiveThreadId,
    pendingRegions: notes.pendingRegions,
    setPendingRegions: notes.setPendingRegions,
    clearCitationHighlight: notes.clearCitationHighlight,
    pdfRef,
  });

  const translation = usePaperTranslation({
    activePaperId: library.activePaperId,
    activePaperIdRef: library.activePaperIdRef,
    activeParseStatus: library.activeParseStatus,
    pdfRef,
    translationPaneRef,
    centerSplitAreaRef: layout.centerSplitAreaRef,
    pdfDoc: viewer.pdfDoc,
    setIsResizingLayout: layout.setIsResizingLayout,
    updateRightCollapsed: layout.updateRightCollapsed,
    requireLlmKey: shell.requireLlmKey,
    setBannerError: shell.setBannerError,
    totalPagesRef: viewer.totalPagesRef,
    currentPage: viewer.currentPage,
    setCurrentPage: viewer.setCurrentPage,
    currentPageRef: viewer.currentPageRef,
    setScale: viewer.setScale,
    setZoomMode: viewer.setZoomMode,
    setActiveHighlights: notes.setActiveHighlights,
    setActiveCitationId: notes.setActiveCitationId,
    setHighlightVersion: notes.setHighlightVersion,
    setActiveTransBlockId: notes.setActiveTransBlockId,
  });

  const jumpToTocItem = translation.handleJumpToTocItem;
  const translationViewMode = translation.translationViewMode;
  const setTocHighlight = viewer.setTocHighlight;

  const [outlineState, setOutlineState] = useState<{
    paperId: string | null;
    pdfDoc: PDFDocumentProxy | null;
    items: RawOutlineEntry[];
  }>({ paperId: null, pdfDoc: null, items: [] });

  useEffect(() => {
    const activePaperId = library.activePaperId;
    const pdfDoc = viewer.pdfDoc;
    if (!activePaperId || !pdfDoc) return;

    let cancelled = false;
    extractPdfOutlineEntries(pdfDoc)
      .then((items) => {
        if (!cancelled) {
          setOutlineState({ paperId: activePaperId, pdfDoc, items });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOutlineState({ paperId: activePaperId, pdfDoc, items: [] });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [library.activePaperId, viewer.pdfDoc]);

  const resolvedToc = useMemo(() => {
    if (
      library.activePaperId &&
      viewer.pdfDoc &&
      outlineState.paperId === library.activePaperId &&
      outlineState.pdfDoc === viewer.pdfDoc &&
      outlineState.items.length > 0
    ) {
      return alignOutlineWithMineruToc(outlineState.items, notes.toc);
    }
    return notes.toc;
  }, [library.activePaperId, viewer.pdfDoc, outlineState, notes.toc]);

  const handleJumpToTocItem = useCallback(
    (item: TocItem) => {
      jumpToTocItem(item);
      // 原生书签未对齐到 MinerU 标题块时仅精准滚至目标高度，不绘制全宽假脉冲框
      if (!item.bbox || item.isSyntheticBBox || translationViewMode === 'only') return;
      const bbox = item.bbox;
      setTocHighlight((prev) => ({
        pdf_page: item.pdf_page,
        bbox,
        token: (prev?.token ?? 0) + 1,
      }));
      if (tocHighlightTimerRef.current !== null) {
        window.clearTimeout(tocHighlightTimerRef.current);
      }
      tocHighlightTimerRef.current = window.setTimeout(() => {
        tocHighlightTimerRef.current = null;
        setTocHighlight(null);
      }, 2600);
    },
    [jumpToTocItem, translationViewMode, setTocHighlight]
  );

  const handleOpenThread = conversation.handleOpenThread;
  const restoreThread = useCallback(
    (threadId: string, paperId: string) =>
      handleOpenThread(threadId, { silentExpand: true, paperIdOverride: paperId }),
    [handleOpenThread]
  );

  const lifecycle = usePaperLifecycle({
    navigate,
    routePaperId,
    busy: conversation.busy,
    papers: library.papers,
    activePaperIdRef: library.activePaperIdRef,
    removingPaper: library.removingPaper,
    setRemovingPaper: library.setRemovingPaper,
    setPapers: library.setPapers,
    setActivePaperId: library.setActivePaperId,
    setPaperIngestStatus: library.setPaperIngestStatus,
    setBannerError: shell.setBannerError,
    loadPaperNotes: notes.loadPaperNotes,
    resetPaperNotes: notes.resetPaperNotes,
    restoreThread,
    abortChatStream: conversation.abortChatStream,
    resetConversation: conversation.resetConversation,
    resetReaderForPaper: viewer.resetReaderForPaper,
    abortTranslationStreams: translation.abortTranslationStreams,
    resetTranslationForPaper: translation.resetTranslationForPaper,
    loggingOut: shell.loggingOut,
    setLoggingOut: shell.setLoggingOut,
    setSecurityOpen: shell.setSecurityOpen,
    signOut,
    signOutAll,
  });

  const setZoomMode = viewer.setZoomMode;
  const setScale = viewer.setScale;
  const handleZoomIn = viewer.handleZoomIn;
  const handleZoomOut = viewer.handleZoomOut;
  const handleFitWidthViewer = viewer.handleFitWidth;

  const handleToggleFitWidth = useCallback(() => {
    if (translationViewMode === 'only') {
      setZoomMode((prev) => (prev === 'fit-width' ? 'manual' : 'fit-width'));
      return;
    }
    void handleFitWidthViewer();
  }, [translationViewMode, setZoomMode, handleFitWidthViewer]);

  const handleTransFontZoomIn = translation.handleTransFontZoomIn;
  const handleTransFontZoomOut = translation.handleTransFontZoomOut;

  const toolMode = viewer.toolMode;
  const setToolMode = viewer.setToolMode;
  const clearCitationHighlight = notes.clearCitationHighlight;
  const setActiveHighlightId = notes.setActiveHighlightId;
  const setActiveAnnotationId = notes.setActiveAnnotationId;

  const handleTogglePanMode = useCallback(() => {
    const next = toolMode === 'pan' ? 'select' : 'pan';
    setToolMode(next);
    if (next === 'pan') {
      // 切入抓手模式时同步清空其他选中/编辑/引用高亮状态，防止拖动误触
      pdfRef.current?.clearAllInteraction();
      setActiveHighlightId(null);
      setActiveAnnotationId(null);
      clearCitationHighlight();
    }
  }, [toolMode, setToolMode, setActiveHighlightId, setActiveAnnotationId, clearCitationHighlight]);

  const handleShortcutZoomIn = useCallback(() => {
    if (translationViewMode === 'only') {
      handleTransFontZoomIn();
      return;
    }
    handleZoomIn();
  }, [translationViewMode, handleTransFontZoomIn, handleZoomIn]);

  const handleShortcutZoomOut = useCallback(() => {
    if (translationViewMode === 'only') {
      handleTransFontZoomOut();
      return;
    }
    handleZoomOut();
  }, [translationViewMode, handleTransFontZoomOut, handleZoomOut]);

  const anyModalOpen =
    shell.anyModalOpen || Boolean(saveToNoteDraft) || Boolean(regionNoteDraft);

  useWorkbenchShortcuts({
    activePaperId: library.activePaperId,
    translationViewMode: translation.translationViewMode,
    searchOpen: viewer.searchOpen,
    setSearchOpen: viewer.setSearchOpen,
    setSearchFocusTrigger: viewer.setSearchFocusTrigger,
    anyModalOpen,
    updateLeftCollapsed: layout.updateLeftCollapsed,
    updateRightCollapsed: layout.updateRightCollapsed,
    focusChatInput: conversation.focusChatInput,
    handleZoomIn: handleShortcutZoomIn,
    handleZoomOut: handleShortcutZoomOut,
    handleFitWidth: handleToggleFitWidth,
    onTogglePanMode: handleTogglePanMode,
  });

  const handleSetScale = useCallback(
    (nextScale: number) => {
      setZoomMode('manual');
      setScale(Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, nextScale)));
    },
    [setZoomMode, setScale]
  );

  const handleCreateNoteFromRegion = useCallback((region: PendingRegion) => {
    setRegionNoteDraft({
      region,
      target: {
        kind: 'note_tag',
        id: `new-region-${region.pdf_page}-${Date.now()}`,
        page: region.pdf_page,
        modalTitle: '新建区域精读笔记',
        badgeText: '精读笔记',
        allowClearRegion: true,
        initialTitle: '',
        titlePlaceholder: `例如：第 ${region.pdf_page} 页核心图表解读`,
        titleRequired: true,
        titleMaxLength: 255,
        initialValue: '',
        placeholder: '记录对该选区的精读笔记、推导或疑问（支持 Markdown 与 $LaTeX$ 公式）…',
      },
    });
  }, []);

  const handleSaveRegionNote = useCallback(
    async (_target: NoteEditorTarget, payload: NoteEditorSavePayload) => {
      if (!regionNoteDraft) return;
      const { region } = regionNoteDraft;
      const useRegion = !payload.clearRegion;
      await notes.createNoteTag({
        title: payload.title,
        content_md: payload.note,
        pdf_page: useRegion ? region.pdf_page : null,
        bbox: useRegion ? region.bbox : null,
        selected_text: useRegion ? region.selected_text ?? null : null,
      });
      viewer.setAnnotationVisibility((prev) =>
        prev.aiAnnotations ? prev : { ...prev, aiAnnotations: true }
      );
      viewer.setToolMode('select');
      layout.updateLeftCollapsed(false);
      layout.handleLeftTabChange('annotations');
      handleNotesSubTabChange('notes');
      showToastNotice(`已创建精读笔记「${payload.title}」`);
    },
    [regionNoteDraft, notes, viewer, layout, handleNotesSubTabChange, showToastNotice]
  );

  const handleClickNoteTagOnPdf = useCallback(
    (noteTagId: number) => {
      notes.setActiveNoteTagId(noteTagId);
      layout.updateLeftCollapsed(false);
      layout.handleLeftTabChange('annotations');
      handleNotesSubTabChange('notes');
    },
    [notes, layout, handleNotesSubTabChange]
  );

  const handleClickThreadPinOnPdf = useCallback(
    (threadId: string) => {
      void conversation.handleOpenThread(threadId);
    },
    [conversation]
  );

  const handleStartPlaceNotePin = useCallback(
    (noteTag: NoteTagItem) => {
      setPinPlacementTarget({ kind: 'note_tag', id: noteTag.id, title: noteTag.title });
      viewer.setAnnotationVisibility((prev) =>
        prev.aiAnnotations ? prev : { ...prev, aiAnnotations: true }
      );
      viewer.setToolMode('select');
      showToastNotice('请单击 PDF 任意位置放置笔记图钉');
    },
    [viewer, showToastNotice]
  );

  const handleStartPlaceThreadPin = useCallback(
    (thread: ThreadItem) => {
      setPinPlacementTarget({
        kind: 'thread',
        id: thread.thread_id,
        title: thread.title || '未命名对话',
      });
      viewer.setAnnotationVisibility((prev) =>
        prev.threadPins === false ? { ...prev, threadPins: true } : prev
      );
      viewer.setToolMode('select');
      showToastNotice('请单击 PDF 任意位置放置对话图钉');
    },
    [viewer, showToastNotice]
  );

  const handleCompletePlacePin = useCallback(
    async (target: PinPlacementTarget, pdfPage: number, pinBBox: BBox) => {
      setPinPlacementTarget(null);
      if (target.kind === 'note_tag') {
        await notes.moveNotePin(target.id, pdfPage, pinBBox);
        notes.setActiveNoteTagId(target.id);
        showToastNotice(`已将笔记「${target.title}」钉在第 ${pdfPage} 页`);
      } else {
        try {
          await conversation.pinThread(target.id, pdfPage, pinBBox);
          showToastNotice(`已将对话「${target.title}」钉在第 ${pdfPage} 页`);
        } catch {
          // 错误横幅已由 pinThread 提示
        }
      }
    },
    [notes, conversation, showToastNotice]
  );

  const handleUnpinNoteTag = useCallback(
    async (noteTagId: number) => {
      try {
        await notes.unpinNoteTag(noteTagId);
        showToastNotice('已取下笔记图钉，转为全篇主题笔记');
      } catch {
        // 错误横幅已由 unpinNoteTag 提示
      }
    },
    [notes, showToastNotice]
  );

  const handleUnpinThread = useCallback(
    async (threadId: string) => {
      try {
        await conversation.unpinThread(threadId);
        showToastNotice('已取下对话图钉');
      } catch {
        // 错误横幅已由 unpinThread 提示
      }
    },
    [conversation, showToastNotice]
  );

  const handleJumpToThreadPin = useCallback(
    (thread: ThreadItem) => {
      if (typeof thread.pin_page === 'number' && thread.pin_page >= 1) {
        viewer.setAnnotationVisibility((prev) =>
          prev.threadPins === false ? { ...prev, threadPins: true } : prev
        );
        pdfRef.current?.scrollToHighlight(
          thread.pin_page,
          thread.pin_bbox ?? undefined
        );
      }
    },
    [viewer]
  );

  const activeThreadObj =
    notes.threads.find((t) => t.thread_id === notes.activeThreadId) ?? null;

  const { effectiveLeftWidth, effectiveRightWidth } = computeEffectiveSidebarWidths({
    leftCollapsed: layout.leftCollapsed,
    rightCollapsed: layout.rightCollapsed,
    leftWidth: layout.leftWidth,
    rightWidth: layout.rightWidth,
    viewportWidth: layout.viewportWidth,
    translationViewMode: translation.translationViewMode,
  });

  // 折叠动画期间保持内层面板为展开态目标宽度，避免文字随外层 width 过渡被挤压换行
  const leftRenderWidth = layout.leftCollapsed
    ? computeEffectiveSidebarWidths({
        leftCollapsed: false,
        rightCollapsed: layout.rightCollapsed,
        leftWidth: layout.leftWidth,
        rightWidth: layout.rightWidth,
        viewportWidth: layout.viewportWidth,
        translationViewMode: translation.translationViewMode,
      }).effectiveLeftWidth
    : effectiveLeftWidth;

  const rightRenderWidth = layout.rightCollapsed
    ? computeEffectiveSidebarWidths({
        leftCollapsed: layout.leftCollapsed,
        rightCollapsed: false,
        leftWidth: layout.leftWidth,
        rightWidth: layout.rightWidth,
        viewportWidth: layout.viewportWidth,
        translationViewMode: translation.translationViewMode,
      }).effectiveRightWidth
    : effectiveRightWidth;

  // 预测侧栏动画落稳后的 PDF 容器宽度，驱动 PDF 自适应缩放与侧栏同步平滑过渡
  const reservedSidebarPx =
    (layout.leftCollapsed ? 0 : effectiveLeftWidth + 8) +
    (layout.rightCollapsed ? 0 : effectiveRightWidth + 8);
  const settledCenterWidth = Math.max(240, layout.viewportWidth - reservedSidebarPx);
  const expectedPdfWidth =
    translation.translationViewMode === 'split'
      ? Math.max(240, settledCenterWidth * (translation.splitLeftPct / 100) - 4)
      : settledCenterWidth;
  const expectedTransWidth =
    translation.translationViewMode === 'split'
      ? Math.max(240, settledCenterWidth * ((100 - translation.splitLeftPct) / 100) - 4)
      : settledCenterWidth;
  // 把翻译视图模式纳入过渡键，使 off ↔ split ↔ only 与侧栏折叠共享同一帧 GPU 缩放与宽度锁
  const layoutTransitionKey = `${layout.leftCollapsed ? '1' : '0'}-${layout.rightCollapsed ? '1' : '0'}-${translation.translationViewMode}`;

  return (
    <div className="workbench-root h-screen w-screen flex flex-col bg-[#F3F1EC] overflow-hidden">
      <TopToolbar
        papers={library.papers}
        activePaperId={library.activePaperId}
        onSelectPaper={(id) => void lifecycle.selectPaper(id, true)}
        onBackToLibrary={() => navigate('/library')}
        currentPage={viewer.currentPage}
        totalPages={viewer.totalPages}
        onJumpToPage={translation.handleJumpToPage}
        scale={viewer.scale}
        isFitWidth={viewer.zoomMode === 'fit-width'}
        onZoomOut={viewer.handleZoomOut}
        onZoomIn={viewer.handleZoomIn}
        onSetScale={handleSetScale}
        onFitWidth={handleToggleFitWidth}
        transFontScale={translation.transFontScale}
        onTransFontZoomOut={translation.handleTransFontZoomOut}
        onTransFontZoomIn={translation.handleTransFontZoomIn}
        onSetTransFontScale={translation.handleSetTransFontScale}
        panMode={viewer.panMode}
        onTogglePanMode={handleTogglePanMode}
        selectMode={viewer.selectMode}
        onToggleSelectMode={() => {
          const next = viewer.toolMode === 'region' ? 'select' : 'region';
          viewer.setToolMode(next);
          if (next === 'region') {
            notes.clearCitationHighlight();
          }
        }}
        textBoxMode={viewer.textBoxMode}
        onToggleTextBoxMode={() => {
          const next = viewer.toolMode === 'textbox' ? 'select' : 'textbox';
          viewer.setToolMode(next);
          if (next === 'textbox') {
            viewer.setAnnotationVisibility((vis) =>
              vis.textBoxes ? vis : { ...vis, textBoxes: true }
            );
            notes.clearCitationHighlight();
          }
        }}
        annotationVisibility={viewer.annotationVisibility}
        onChangeAnnotationVisibility={(next) => {
          viewer.setAnnotationVisibility(next);
          if (!next.highlights) {
            pdfRef.current?.clearHighlightInteraction();
            notes.setActiveHighlightId(null);
          }
          if (!next.textBoxes) {
            viewer.setToolMode((prev) => (prev === 'textbox' ? 'select' : prev));
            pdfRef.current?.clearTextBoxInteraction();
          }
          if (!next.aiAnnotations) {
            notes.setActiveAnnotationId(null);
            notes.setActiveNoteTagId(null);
          }
        }}
        onToggleCleanReading={() => {
          const { aiAnnotations, highlights, textBoxes } = viewer.annotationVisibility;
          const anyHidden = !aiAnnotations || !highlights || !textBoxes;
          if (anyHidden) {
            viewer.setAnnotationVisibility({ ...ALL_ANNOTATIONS_VISIBLE });
          } else {
            viewer.setAnnotationVisibility({ ...ALL_ANNOTATIONS_HIDDEN });
            viewer.setToolMode((prev) => (prev === 'textbox' ? 'select' : prev));
            pdfRef.current?.clearAnnotationInteraction();
            notes.setActiveHighlightId(null);
            notes.setActiveAnnotationId(null);
            notes.setActiveNoteTagId(null);
          }
        }}
        onOpenSearch={() => {
          viewer.setSearchOpen(true);
          viewer.setSearchFocusTrigger((v) => v + 1);
        }}
        translationViewMode={translation.translationViewMode}
        onChangeTranslationViewMode={translation.handleChangeTranslationViewMode}
        theme={shell.theme}
        onCycleTheme={shell.cycleTheme}
        onOpenPpt={ENABLE_PPT_STUDIO ? () => shell.setPptOpen(true) : undefined}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div
          aria-hidden={layout.leftCollapsed}
          inert={layout.leftCollapsed}
          style={{ width: layout.leftCollapsed ? 0 : effectiveLeftWidth }}
          className={`sidebar-shell shrink-0 min-h-0 flex justify-end overflow-hidden ${
            layout.isResizingLayout ? 'sidebar-shell-resizing' : ''
          }`}
        >
          <div
            style={{ width: leftRenderWidth }}
            className={`sidebar-inner sidebar-inner-left h-full min-h-0 flex shrink-0 ${
              layout.leftCollapsed ? 'sidebar-inner-collapsed' : ''
            } ${layout.isResizingLayout ? 'sidebar-shell-resizing' : ''}`}
          >
            <LeftSidebar
              collapsed={false}
              width={leftRenderWidth}
              currentPage={viewer.currentPage}
              totalPages={viewer.totalPages}
              pdfDoc={viewer.pdfDoc}
              activeTab={layout.leftTab}
              onTabChange={layout.handleLeftTabChange}
              notesSubTab={notesSubTab}
              onNotesSubTabChange={handleNotesSubTabChange}
              toc={resolvedToc}
              viewportAnchor={viewer.viewportAnchor}
              scrollIntentVersion={scrollIntentVersion}
              annotations={notes.annotations}
              noteTags={notes.noteTags}
              noteTagsLoading={notes.noteTagsLoading}
              noteTagsError={notes.noteTagsError}
              onReloadNoteTags={() => void notes.reloadNoteTags()}
              highlights={notes.highlights}
              highlightsLoading={notes.highlightsLoading}
              highlightsError={notes.highlightsError}
              onReloadHighlights={() => void notes.reloadHighlights()}
              threads={notes.threads}
              activeAnnotationId={notes.activeAnnotationId}
              activeNoteTagId={notes.activeNoteTagId}
              activeHighlightId={notes.activeHighlightId}
              activeThreadId={notes.activeThreadId}
              busy={conversation.busy}
              exportingNotes={notes.exportingNotes}
              onJumpToPage={translation.handleJumpToPage}
              onJumpToTocItem={handleJumpToTocItem}
              onJumpToHighlightRect={(pdfPage, bbox, highlightId) => {
                viewer.setAnnotationVisibility((prev) =>
                  prev.highlights ? prev : { ...prev, highlights: true }
                );
                notes.handleJumpToHighlightRect(pdfPage, bbox, highlightId);
              }}
              onJumpToNoteTag={(tag) => {
                if (tag.pdf_page && tag.pdf_page >= 1) {
                  viewer.setAnnotationVisibility((prev) =>
                    prev.aiAnnotations ? prev : { ...prev, aiAnnotations: true }
                  );
                }
                notes.handleJumpToNoteTag(tag);
              }}
              onCreateNoteTag={notes.createNoteTag}
              onUpdateNoteTag={(id, payload) => notes.updateNoteTag(id, payload)}
              onUnpinNoteTag={handleUnpinNoteTag}
              onDeleteNoteTag={notes.deleteNoteTag}
              onStartPlaceNotePin={handleStartPlaceNotePin}
              onUpdateHighlightContent={(id, patch) =>
                notes.handleUpdateHighlight(id, patch)
              }
              onChangeHighlightColor={(id, color) => notes.handleUpdateHighlight(id, { color })}
              onDeleteHighlight={notes.handleDeleteHighlight}
              onOpenThread={(id) => void conversation.handleOpenThread(id)}
              onNewThread={conversation.handleNewThread}
              onRenameThread={conversation.handleRenameThread}
              onDeleteThread={conversation.handleDeleteThread}
              onStartPlaceThreadPin={handleStartPlaceThreadPin}
              onUnpinThread={handleUnpinThread}
              onJumpToThreadPin={handleJumpToThreadPin}
              onExportNotes={(options) => void notes.handleExportNotes(options)}
            />
          </div>
        </div>

        <div
          role="separator"
          aria-orientation="vertical"
          aria-hidden={layout.leftCollapsed}
          title="拖拽调整左栏宽度（双击恢复默认）"
          onMouseDown={(e) => layout.startResizeLeft(e.clientX)}
          onDoubleClick={layout.resetLeftWidth}
          className={`pane-resizer shrink-0 sidebar-resizer ${
            layout.leftCollapsed ? 'sidebar-resizer-collapsed' : 'w-2'
          } ${layout.isResizingLayout ? 'sidebar-shell-resizing' : ''}`}
        />

        <WorkbenchCenterPane
          centerSplitAreaRef={layout.centerSplitAreaRef}
          onCenterMouseMove={layout.handleCenterMouseMove}
          onCenterMouseLeave={layout.handleCenterMouseLeave}
          translationViewMode={translation.translationViewMode}
          hasOpenedTranslation={translation.hasOpenedTranslation}
          onChangeTranslationViewMode={translation.handleChangeTranslationViewMode}
          splitLeftPct={translation.splitLeftPct}
          transFontScale={translation.transFontScale}
          onSetTransFontScale={translation.handleSetTransFontScale}
          onTransFontZoomIn={translation.handleTransFontZoomIn}
          onTransFontZoomOut={translation.handleTransFontZoomOut}
          onResetTransFontScale={translation.handleResetTransFontScale}
          onStartResizeSplit={translation.startResizeSplit}
          onResetSplitLeftPct={translation.resetSplitLeftPct}
          pdfRef={pdfRef}
          activePaperId={library.activePaperId}
          hasPapers={library.papers.length > 0}
          onOpenUpload={() => shell.setUploadOpen(true)}
          initialPage={library.activePaper?.last_page ?? 1}
          currentPage={viewer.currentPage}
          tocHighlight={viewer.tocHighlight}
          scale={viewer.scale}
          zoomMode={viewer.zoomMode}
          isResizingLayout={layout.isResizingLayout}
          layoutTransitionKey={layoutTransitionKey}
          expectedPdfWidth={expectedPdfWidth}
          expectedTransWidth={expectedTransWidth}
          onAutoFitScale={viewer.setScale}
          panMode={viewer.panMode}
          selectMode={viewer.selectMode}
          textBoxMode={viewer.textBoxMode}
          annotationVisibility={viewer.annotationVisibility}
          annotations={notes.annotations}
          noteTags={notes.noteTags}
          threads={notes.threads}
          highlights={notes.highlights}
          activeHighlightId={notes.activeHighlightId}
          activeAnnotationId={notes.activeAnnotationId}
          activeNoteTagId={notes.activeNoteTagId}
          activeThreadId={notes.activeThreadId}
          pinPlacementTarget={pinPlacementTarget}
          pendingRegions={notes.pendingRegions}
          activeHighlights={notes.activeHighlights}
          activeCitationId={notes.activeCitationId}
          highlightVersion={notes.highlightVersion}
          searchOpen={viewer.searchOpen}
          hasOpenModal={anyModalOpen}
          searchFocusTrigger={viewer.searchFocusTrigger}
          onCloseSearch={() => viewer.setSearchOpen(false)}
          onClearCitation={notes.clearCitationHighlight}
          onClearActiveHighlight={() => notes.setActiveHighlightId(null)}
          onClearActiveAnnotation={() => {
            notes.setActiveAnnotationId(null);
            notes.setActiveNoteTagId(null);
          }}
          onFocusCitation={notes.handleFocusCitation}
          onTotalPagesChange={viewer.handleTotalPagesChange}
          onPdfDocChange={viewer.setPdfDoc}
          onCurrentPageChange={viewer.handleCurrentPageChange}
          onViewportAnchorChange={viewer.setViewportAnchor}
          onUserScrollIntent={handleUserScrollIntent}
          onSaveProgress={viewer.handleSaveProgress}
          onRegionSelected={conversation.handleRegionSelected}
          onCreateNoteFromRegion={handleCreateNoteFromRegion}
          onClickNoteTag={handleClickNoteTagOnPdf}
          onMoveNotePin={(id, page, bbox) => void notes.moveNotePin(id, page, bbox)}
          onUnpinNoteTag={(id) => void handleUnpinNoteTag(id)}
          onClickThreadPin={handleClickThreadPinOnPdf}
          onMoveThreadPin={(id, page, bbox) => void conversation.pinThread(id, page, bbox)}
          onUnpinThreadPin={(id) => void handleUnpinThread(id)}
          onCompletePlacePin={(target, page, bbox) => void handleCompletePlacePin(target, page, bbox)}
          onCancelPlacePin={() => setPinPlacementTarget(null)}
          onAskTextSelection={conversation.handleRegionSelected}
          onBeforeQuickTranslate={() =>
            shell.requireLlmKey('请先配置个人 LLM API Key，即可使用临时翻译功能。')
          }
          onPromoteQuickTranslate={conversation.handlePromoteQuickTranslateToChat}
          paperTitle={library.activePaper?.alias_title || library.activePaper?.title}
          onCreateHighlight={async (payload) => {
            viewer.setAnnotationVisibility((prev) =>
              prev.highlights ? prev : { ...prev, highlights: true }
            );
            await notes.handleCreateHighlight(payload);
          }}
          onCreateTextBox={notes.handleCreateTextBox}
          onUpdateHighlight={notes.handleUpdateHighlight}
          onDeleteHighlight={notes.handleDeleteHighlight}
          onAskHighlight={conversation.handleAskHighlight}
          onExitPanMode={() => viewer.setToolMode('select')}
          onExitSelectMode={() => viewer.setToolMode('select')}
          onExitTextBoxMode={() => viewer.setToolMode('select')}
          onZoomIn={viewer.handleZoomIn}
          onZoomOut={viewer.handleZoomOut}
          onSetScale={handleSetScale}
          translationPaneRef={translationPaneRef}
          paperParseStatus={library.activeParseStatus}
          paperIngestStatus={library.paperIngestStatus}
          aiConfig={shell.aiConfig}
          aiConfigLoaded={shell.aiConfigLoaded}
          enablingAi={library.enablingAi}
          totalPages={viewer.totalPages}
          translation={translation.translation}
          translationLoadingInitial={translation.translationLoadingInitial}
          translationLoadError={translation.translationLoadError}
          isFullTranslating={translation.isFullTranslating}
          retryingBlockIds={translation.retryingBlockIds}
          blockErrors={translation.blockErrors}
          rateLimitNotice={translation.rateLimitNotice}
          onDismissBlockError={translation.dismissBlockError}
          activeTransBlockId={notes.activeTransBlockId}
          syncScroll={translation.syncScroll}
          onToggleSyncScroll={() => translation.setSyncScroll((v) => !v)}
          onTranslateFull={() => void translation.handleTranslateFull()}
          onStopFull={translation.handleStopFull}
          onRetryBlock={(blockId) => void translation.handleRetryTranslationBlock(blockId)}
          onSelectBlock={translation.handleSelectTranslationBlock}
          onEnablePaperAi={() => void library.handleEnablePaperAi()}
          onOpenAiSettings={(notice) => shell.openAiSettingsWithNotice(notice)}
          onReuploadPaper={() => shell.setUploadOpen(true)}
          onPreviewImage={(src, caption) => shell.setPreviewImg({ src, caption })}
          rightCollapsed={layout.rightCollapsed}
          onExpandRight={() => layout.updateRightCollapsed(false)}
          isIngesting={library.isIngesting}
          ingestPct={library.ingestPct}
          busy={conversation.busy}
          leftCollapsed={layout.leftCollapsed}
          leftHandleVisible={layout.leftHandleVisible}
          onToggleLeft={() => layout.updateLeftCollapsed((v) => !v)}
          onLeftHandleMouseEnter={layout.handleLeftHandleMouseEnter}
          onLeftHandleMouseLeave={layout.handleLeftHandleMouseLeave}
          rightHandleVisible={layout.rightHandleVisible}
          onToggleRight={() => layout.updateRightCollapsed((v) => !v)}
          onRightHandleMouseEnter={layout.handleRightHandleMouseEnter}
          onRightHandleMouseLeave={layout.handleRightHandleMouseLeave}
        />

        <div
          role="separator"
          aria-orientation="vertical"
          aria-hidden={layout.rightCollapsed}
          title="拖拽调整右栏宽度（双击恢复默认）"
          onMouseDown={(e) => layout.startResizeRight(e.clientX)}
          onDoubleClick={layout.resetRightWidth}
          className={`pane-resizer shrink-0 sidebar-resizer ${
            layout.rightCollapsed ? 'sidebar-resizer-collapsed' : 'w-2'
          } ${layout.isResizingLayout ? 'sidebar-shell-resizing' : ''}`}
        />

        <div
          aria-hidden={layout.rightCollapsed}
          inert={layout.rightCollapsed}
          style={{ width: layout.rightCollapsed ? 0 : effectiveRightWidth }}
          className={`sidebar-shell shrink-0 min-h-0 flex justify-start overflow-hidden ${
            layout.isResizingLayout ? 'sidebar-shell-resizing' : ''
          }`}
        >
          <div
            style={{ width: rightRenderWidth }}
            className={`sidebar-inner sidebar-inner-right h-full min-h-0 flex shrink-0 ${
              layout.rightCollapsed ? 'sidebar-inner-collapsed' : ''
            } ${layout.isResizingLayout ? 'sidebar-shell-resizing' : ''}`}
          >
            <RightChatPanel
              width={rightRenderWidth}
              paperId={library.activePaperId}
              paperParseStatus={library.activeParseStatus}
              paperIngestStatus={library.paperIngestStatus}
              aiConfig={shell.aiConfig}
              aiConfigLoaded={shell.aiConfigLoaded}
              enablingAi={library.enablingAi}
              onOpenAiSettings={(notice) => shell.openAiSettingsWithNotice(notice)}
              onEnablePaperAi={() => void library.handleEnablePaperAi()}
              onReuploadPaper={() => shell.setUploadOpen(true)}
              activeAnnotation={notes.activeAnnotation}
              activeThreadId={notes.activeThreadId}
              activeThreadTitle={activeThreadObj?.title}
              activeThreadPinPage={activeThreadObj?.pin_page ?? null}
              pendingRegions={notes.pendingRegions}
              regionNotice={conversation.regionNotice}
              onClearRegionNotice={conversation.clearRegionNotice}
              messages={conversation.messages}
              latestRun={conversation.latestRun}
              contextStatus={conversation.contextStatus}
              busy={conversation.busy}
              compacting={conversation.compacting}
              focusInputTrigger={conversation.chatFocusTrigger}
              prefillInput={conversation.prefillInput}
              onNewThread={conversation.handleNewThread}
              onRenameThread={conversation.handleRenameThread}
              onCompactThread={() => void conversation.handleCompactThread()}
              onPinActiveThread={
                activeThreadObj
                  ? () => handleStartPlaceThreadPin(activeThreadObj)
                  : undefined
              }
              onUnpinActiveThread={
                activeThreadObj
                  ? () => void handleUnpinThread(activeThreadObj.thread_id)
                  : undefined
              }
              onRemovePendingRegion={conversation.handleRemovePendingRegion}
              onClearPendingRegionCrop={conversation.handleClearPendingRegionCrop}
              onClearAllPendingRegions={conversation.handleClearAllPendingRegions}
              onSendQuestion={(q, images) =>
                void conversation.sendQuestionInternal(q, undefined, images)
              }
              onRetryMessage={conversation.handleRetryMessage}
              onJumpToRegion={conversation.handleJumpToRegion}
              onStopStreaming={conversation.handleStopStreaming}
              onSaveAssistantNote={notes.handleAppendAnnotationNote}
              onOpenSaveToNote={(draft) => setSaveToNoteDraft(draft)}
              onCitationClick={notes.handleCitationClick}
              onPreviewImage={(src, caption) => shell.setPreviewImg({ src, caption })}
            />
          </div>
        </div>
      </div>

      <WorkbenchOverlays
        uploadOpen={shell.uploadOpen}
        onCloseUpload={() => shell.setUploadOpen(false)}
        onPaperReady={lifecycle.handlePaperUploadedReady}
        onItemUploaded={() => {
          void lifecycle.handleRefreshPapers().catch(() => {
            // 批量上传途中单次刷新失败不中断队列
          });
        }}
        onBatchComplete={async () => {
          try {
            await lifecycle.handleRefreshPapers();
          } catch (err) {
            shell.setBannerError(err instanceof Error ? err.message : '刷新论文列表失败');
          }
        }}
        usageOpen={shell.usageOpen}
        onCloseUsage={() => shell.setUsageOpen(false)}
        guideOpen={shell.guideOpen}
        onCloseGuide={() => shell.setGuideOpen(false)}
        enablePptStudio={ENABLE_PPT_STUDIO}
        pptOpen={shell.pptOpen}
        activePaperId={library.activePaperId}
        paperTitle={library.activePaper?.alias_title || library.activePaper?.title}
        onClosePpt={() => shell.setPptOpen(false)}
        aiSettingsOpen={shell.aiSettingsOpen}
        aiConfig={shell.aiConfig}
        aiSettingsNotice={shell.aiSettingsNotice}
        onCloseAiSettings={() => {
          shell.setAiSettingsOpen(false);
          shell.setAiSettingsNotice(null);
        }}
        onAiConfigSaved={(cfg) => {
          shell.setAiConfig(cfg);
          shell.setAiConfigLoaded(true);
        }}
        securityOpen={shell.securityOpen}
        username={user?.username}
        onCloseSecurity={() => shell.setSecurityOpen(false)}
        onLogoutAll={lifecycle.handleLogoutAll}
        previewImg={shell.previewImg}
        onClosePreview={() => shell.setPreviewImg(null)}
        saveToNoteDraft={saveToNoteDraft}
        noteTags={notes.noteTags}
        onCloseSaveToNote={() => setSaveToNoteDraft(null)}
        onCreateNoteTag={notes.createNoteTag}
        onAppendNoteTag={notes.appendNoteTag}
        onUpdateNoteTag={notes.updateNoteTag}
        onOrganizePreview={notes.organizeNotePreview}
        onBeforeAiOrganize={() =>
          shell.requireLlmKey('请先配置个人 LLM API Key，即可使用「AI 梳理并整理」功能（直接保存/追加免 Key）。')
        }
        onSavedNoteNotice={(msg) => showToastNotice(msg)}
        createRegionNoteTarget={regionNoteDraft?.target ?? null}
        onCloseCreateRegionNote={() => setRegionNoteDraft(null)}
        onSaveCreateRegionNote={handleSaveRegionNote}
        undoNoteBanner={notes.undoNoteBanner}
        onUndoNoteOverwrite={() => void notes.undoLastNoteOverwrite()}
        onDismissUndoBanner={notes.clearUndoNoteBanner}
        toastNotice={toastNotice}
        onDismissToast={() => setToastNotice(null)}
        gateHint={shell.gateHint}
        bannerError={shell.bannerError}
        onDismissBanner={() => shell.setBannerError(null)}
      />
    </div>
  );
}
