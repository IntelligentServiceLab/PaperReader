import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { AlertCircle, KeyRound, Sparkles, X } from 'lucide-react';
import { fetchAiConfigApi } from '../api/aiConfig';
import {
  compactThreadApi,
  createHighlightApi,
  deleteAnnotationApi,
  deleteHighlightApi,
  enablePaperAiApi,
  fetchAnnotationsApi,
  fetchHighlightsApi,
  fetchPaperStatusApi,
  fetchPaperTocApi,
  fetchThreadsApi,
  interruptRunApi,
  listPapersApi,
  openAnnotationApi,
  openThreadApi,
  removePaperApi,
  togglePaperCompletedApi,
  updateAnnotationApi,
  updateHighlightApi,
  updatePaperProgressApi,
} from '../api/papers';
import { streamAskPaperApi } from '../api/stream';
import {
  cancelTranslationApi,
  fetchPaperTranslationApi,
  retryTranslationBlockApi,
  streamTranslateFullApi,
} from '../api/translation';
import { AccountSecurityModal } from '../components/AccountSecurityModal';
import { AiSettingsModal } from '../components/AiSettingsModal';
import { ImagePreviewModal } from '../components/ImagePreviewModal';
import { LeftSidebar, type LeftTabKey } from '../components/LeftSidebar';
import {
  PaperTranslationPane,
  type PaperTranslationPaneHandle,
} from '../components/PaperTranslationPane';
import { PaneEdgeHandle } from '../components/PaneEdgeHandle';
import { PdfWorkspace, type PdfWorkspaceHandle } from '../components/PdfWorkspace';
import { PptStudioModal } from '../components/PptStudioModal';
import { RightChatPanel } from '../components/RightChatPanel';
import { TopToolbar } from '../components/TopToolbar';
import { UploadPaperModal } from '../components/UploadPaperModal';
import { UsageModal } from '../components/UsageModal';
import { UserGuideModal } from '../components/UserGuideModal';
import { useAuth } from '../context/AuthContext';
import type {
  AiConfigStatus,
  AnnotationItem,
  AskStreamRequest,
  BBox,
  ChatMessage,
  CitationHighlight,
  CitationTarget,
  HighlightColor,
  PaperItem,
  PaperStatusResponse,
  PaperTranslationState,
  PdfHighlightItem,
  PendingRegion,
  ReaderTheme,
  RunMeta,
  ThreadItem,
  TocItem,
  TranslationBlock,
  TranslationPage,
  TranslationSseEvent,
  TranslationViewMode,
} from '../types/workbench';
import { exportPaperNotesMarkdown } from '../utils/exportNotes';
import { mergeBBoxes } from '../utils/highlights';
import {
  applyStoredTheme,
  nextReaderTheme,
  readStoredTheme,
} from '../utils/theme';

const DEFAULT_LEFT_WIDTH = 272;
const DEFAULT_RIGHT_WIDTH = 420;
const LEFT_WIDTH_KEY = 'pr_left_width';
const RIGHT_WIDTH_KEY = 'pr_right_width';
const LEFT_COLLAPSED_KEY = 'pr_left_collapsed';
const RIGHT_COLLAPSED_KEY = 'pr_right_collapsed';
const LEFT_TAB_KEY = 'pr_left_tab';
const TRANSLATION_VIEW_KEY = 'pr_translation_view_mode';
const TRANSLATION_SPLIT_KEY = 'pr_translation_split_pct';
// 鼠标靠近阅读区左右边缘该距离内时浮现折叠把手
const EDGE_HOVER_PX = 32;
const TRANSLATION_LANG = 'zh-CN';
const ZOOM_STEPS = [0.5, 0.65, 0.75, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 3.5, 4.0];

function readStoredLeftCollapsed(): boolean {
  try {
    const raw = localStorage.getItem(LEFT_COLLAPSED_KEY);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return typeof window !== 'undefined' ? window.innerWidth < 1024 : false;
}

function readStoredLeftTab(): LeftTabKey {
  try {
    const raw = localStorage.getItem(LEFT_TAB_KEY);
    if (raw === 'toc' || raw === 'annotations' || raw === 'threads') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'toc';
}

function readStoredTranslationViewMode(): TranslationViewMode {
  try {
    const raw = localStorage.getItem(TRANSLATION_VIEW_KEY);
    if (raw === 'split' || raw === 'only' || raw === 'off') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'off';
}

function readStoredSplitPct(): number {
  try {
    const raw = localStorage.getItem(TRANSLATION_SPLIT_KEY);
    if (raw) {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed)) {
        return Math.min(70, Math.max(30, parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
  return 50;
}

function ensureTranslationPagesMap(pages: TranslationPage[]): Map<number, TranslationPage> {
  const map = new Map<number, TranslationPage>();
  for (const p of pages) {
    map.set(p.pdf_page, p);
  }
  return map;
}

function upsertBlockInList(blocks: TranslationBlock[], incoming: TranslationBlock): TranslationBlock[] {
  const idx = blocks.findIndex((b) => b.block_id === incoming.block_id);
  if (idx >= 0) {
    const next = [...blocks];
    next[idx] = { ...next[idx], ...incoming };
    return next;
  }
  const next = [...blocks, incoming];
  if (next.some((b) => b.order_idx !== undefined)) {
    next.sort((a, b) => (a.order_idx ?? Number.MAX_SAFE_INTEGER) - (b.order_idx ?? Number.MAX_SAFE_INTEGER));
  }
  return next;
}

function reduceTranslationEvent(
  prev: PaperTranslationState | null,
  event: TranslationSseEvent,
  paperId: string,
  fallbackTotalPages: number
): PaperTranslationState {
  const base: PaperTranslationState = prev ?? {
    paper_id: paperId,
    lang: TRANSLATION_LANG,
    total_pages: fallbackTotalPages,
    glossary: {},
    pages: [],
  };

  const pageMap = ensureTranslationPagesMap(base.pages);

  switch (event.type) {
    case 'glossary':
      return {
        ...base,
        glossary: { ...base.glossary, ...event.glossary },
      };

    case 'page_start': {
      const existing = pageMap.get(event.pdf_page);
      pageMap.set(event.pdf_page, {
        pdf_page: event.pdf_page,
        status: 'translating',
        error: null,
        blocks: existing?.blocks ?? [],
      });
      break;
    }

    case 'block_done': {
      const pageNum = event.block.pdf_page || event.pdf_page;
      const existing = pageMap.get(pageNum);
      const nextBlocks = upsertBlockInList(existing?.blocks ?? [], event.block);
      pageMap.set(pageNum, {
        pdf_page: pageNum,
        status: existing?.status === 'done' ? 'done' : 'translating',
        error: existing?.error ?? null,
        blocks: nextBlocks,
      });
      break;
    }

    case 'page_done': {
      const existing = pageMap.get(event.pdf_page);
      const blocks =
        event.page?.blocks && event.page.blocks.length > 0
          ? event.page.blocks
          : existing?.blocks ?? [];
      pageMap.set(event.pdf_page, {
        pdf_page: event.pdf_page,
        status: 'done',
        error: null,
        blocks,
      });
      break;
    }

    case 'page_error': {
      const existing = pageMap.get(event.pdf_page);
      pageMap.set(event.pdf_page, {
        pdf_page: event.pdf_page,
        status: 'error',
        error: event.message,
        blocks: existing?.blocks ?? [],
      });
      break;
    }

    case 'done': {
      const sorted = Array.from(pageMap.values()).sort((a, b) => a.pdf_page - b.pdf_page);
      const doneCount = sorted.filter((p) => p.status === 'done').length;
      return {
        ...base,
        total_pages: Math.max(base.total_pages, event.total_pages ?? 0, fallbackTotalPages),
        translated_pages: event.translated_pages ?? doneCount,
        status: event.status ?? 'done',
        pages: sorted,
      };
    }

    default:
      return base;
  }

  const nextPages = Array.from(pageMap.values()).sort((a, b) => a.pdf_page - b.pdf_page);
  const doneCount = nextPages.filter((p) => p.status === 'done').length;
  return {
    ...base,
    total_pages: Math.max(base.total_pages, fallbackTotalPages),
    translated_pages: doneCount,
    pages: nextPages,
  };
}

function readStoredRightCollapsed(): boolean {
  try {
    return localStorage.getItem(RIGHT_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

function stepZoomIn(current: number): number {
  const next = ZOOM_STEPS.find((step) => step > current + 0.005);
  return next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
}

function stepZoomOut(current: number): number {
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (ZOOM_STEPS[i] < current - 0.005) {
      return ZOOM_STEPS[i];
    }
  }
  return ZOOM_STEPS[0];
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) {
      return Math.min(max, Math.max(min, parsed));
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function WorkbenchPage() {
  const navigate = useNavigate();
  const { paperId: routePaperId } = useParams<{ paperId?: string }>();
  const { user, signOut, signOutAll } = useAuth();
  const pdfRef = useRef<PdfWorkspaceHandle | null>(null);
  const translationPaneRef = useRef<PaperTranslationPaneHandle | null>(null);
  const centerSplitAreaRef = useRef<HTMLDivElement | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const fetchTransAbortRef = useRef<AbortController | null>(null);
  const fullTransAbortRef = useRef<AbortController | null>(null);
  const syncLockUntilRef = useRef<number>(0);
  const initialSplitFitPaperRef = useRef<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);

  const [theme, setTheme] = useState<ReaderTheme>(() => readStoredTheme());
  const [papers, setPapers] = useState<PaperItem[]>([]);
  const [activePaperId, setActivePaperId] = useState<string | null>(null);
  const [removingPaper, setRemovingPaper] = useState(false);

  const papersRef = useRef<PaperItem[]>([]);
  const activePaperIdRef = useRef<string | null>(null);
  const totalPagesRef = useRef<number>(0);
  const currentPageRef = useRef<number>(1);

  useEffect(() => {
    papersRef.current = papers;
    activePaperIdRef.current = activePaperId;
  }, [papers, activePaperId]);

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
  const [toc, setToc] = useState<TocItem[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const [highlights, setHighlights] = useState<PdfHighlightItem[]>([]);
  const [threads, setThreads] = useState<ThreadItem[]>([]);

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [scale, setScale] = useState(1.25);
  const [zoomMode, setZoomMode] = useState<'fit-width' | 'manual'>('fit-width');
  const [totalPages, setTotalPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [selectMode, setSelectMode] = useState(false);
  const [textBoxMode, setTextBoxMode] = useState(false);
  const [showAnnotations, setShowAnnotations] = useState(true);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);
  const [chatFocusTrigger, setChatFocusTrigger] = useState(0);

  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [activeHighlightId, setActiveHighlightId] = useState<number | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [togglingCompleted, setTogglingCompleted] = useState(false);
  const [pendingRegion, setPendingRegion] = useState<PendingRegion | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [latestRun, setLatestRun] = useState<RunMeta | null>(null);
  const [activeHighlights, setActiveHighlights] = useState<CitationHighlight[]>([]);
  const [activeCitationId, setActiveCitationId] = useState<string | null>(null);
  const [highlightVersion, setHighlightVersion] = useState(0);

  const [busy, setBusy] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [exportingNotes, setExportingNotes] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [pptOpen, setPptOpen] = useState(false);
  const ENABLE_PPT_STUDIO = false;
  const [securityOpen, setSecurityOpen] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiSettingsNotice, setAiSettingsNotice] = useState<string | null>(null);
  const [aiConfig, setAiConfig] = useState<AiConfigStatus | null>(null);
  const [aiConfigLoaded, setAiConfigLoaded] = useState(false);
  const [enablingAi, setEnablingAi] = useState(false);
  const [gateHint, setGateHint] = useState<string | null>(null);
  const [previewImg, setPreviewImg] = useState<{ src: string; caption: string } | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [paperIngestStatus, setPaperIngestStatus] = useState<PaperStatusResponse | null>(null);

  const [translationViewMode, setTranslationViewMode] = useState<TranslationViewMode>(() =>
    readStoredTranslationViewMode()
  );
  const [splitLeftPct, setSplitLeftPct] = useState<number>(() => readStoredSplitPct());
  const [syncScroll, setSyncScroll] = useState(true);
  const [translation, setTranslation] = useState<PaperTranslationState | null>(null);
  const [translationLoadedForPaperId, setTranslationLoadedForPaperId] = useState<string | null>(null);
  const [translationLoadingInitial, setTranslationLoadingInitial] = useState(false);
  const [translationLoadError, setTranslationLoadError] = useState<string | null>(null);
  const [isFullTranslating, setIsFullTranslating] = useState(false);
  const [retryingBlockIds, setRetryingBlockIds] = useState<Set<string>>(() => new Set());
  const [activeTransBlockId, setActiveTransBlockId] = useState<string | null>(null);

  const activePaper = papers.find((p) => p.paper_id === activePaperId) ?? null;
  const activeAnnotation =
    annotations.find((a) => a.annotation_id === activeAnnotationId) ?? null;

  const llmConfigured = aiConfigLoaded ? Boolean(aiConfig?.llm_configured) : true;
  const activeParseStatus = (
    (paperIngestStatus?.paperId === activePaperId ? paperIngestStatus?.parseStatus : undefined) ??
    activePaper?.parse_status ??
    'READY'
  ).toUpperCase();
  const isIngesting =
    Boolean(activePaperId) &&
    (activeParseStatus === 'PROCESSING' || activeParseStatus === 'PENDING');
  const ingestPct = Math.min(
    100,
    Math.max(0, Math.round(paperIngestStatus?.progress ?? 0))
  );

  const openAiSettingsWithNotice = useCallback((notice?: string) => {
    setAiSettingsNotice(notice ?? null);
    setAiSettingsOpen(true);
    if (notice) {
      setGateHint(notice);
    }
  }, []);

  const requireLlmKey = useCallback(
    (reason: string): boolean => {
      if (aiConfigLoaded && !aiConfig?.llm_configured) {
        openAiSettingsWithNotice(reason);
        return false;
      }
      return true;
    },
    [aiConfigLoaded, aiConfig, openAiSettingsWithNotice]
  );

  useEffect(() => {
    if (!gateHint) return;
    const timer = window.setTimeout(() => setGateHint(null), 3600);
    return () => window.clearTimeout(timer);
  }, [gateHint]);

  useEffect(() => {
    let cancelled = false;
    fetchAiConfigApi()
      .then((cfg) => {
        if (!cancelled) setAiConfig(cfg);
      })
      .catch(() => {
        if (!cancelled) setAiConfig(null);
      })
      .finally(() => {
        if (!cancelled) setAiConfigLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    applyStoredTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!activePaperId || !isIngesting) return;

    let cancelled = false;
    let timerId: number | null = null;

    const poll = async () => {
      try {
        const status = await fetchPaperStatusApi(activePaperId);
        if (cancelled) return;
        setPaperIngestStatus(status);
        const st = (status.parseStatus || '').toUpperCase();

        if (st === 'READY') {
          if (timerId !== null) {
            window.clearInterval(timerId);
            timerId = null;
          }
          setPapers((prev) =>
            prev.map((p) =>
              p.paper_id === activePaperId
                ? { ...p, parse_status: 'READY', error_message: null }
                : p
            )
          );
          fetchPaperTocApi(activePaperId)
            .then((tocRes) => {
              if (!cancelled && activePaperIdRef.current === activePaperId) {
                setToc(tocRes);
              }
            })
            .catch(() => {
              // Ignore silent TOC refresh failures
            });
        } else if (st === 'FAILED') {
          if (timerId !== null) {
            window.clearInterval(timerId);
            timerId = null;
          }
          setPapers((prev) =>
            prev.map((p) =>
              p.paper_id === activePaperId
                ? {
                    ...p,
                    parse_status: 'FAILED',
                    error_message: status.errorMessage ?? '论文解析失败',
                  }
                : p
            )
          );
        }
      } catch {
        // Silent retry on next tick
      }
    };

    void poll();
    timerId = window.setInterval(() => {
      void poll();
    }, 2500);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearInterval(timerId);
      }
    };
  }, [activePaperId, isIngesting]);

  const cycleTheme = () => {
    setTheme((prev) => nextReaderTheme(prev));
  };

  const clearCitationHighlight = useCallback(() => {
    setActiveHighlights([]);
    setActiveCitationId(null);
    setActiveTransBlockId(null);
  }, []);

  const abortTranslationStreams = useCallback(() => {
    fetchTransAbortRef.current?.abort();
    fetchTransAbortRef.current = null;
    fullTransAbortRef.current?.abort();
    fullTransAbortRef.current = null;
  }, []);

  const selectPaper = useCallback(
    async (paperId: string, syncUrl = true) => {
      streamAbortRef.current?.abort();
      abortTranslationStreams();
      activeRunIdRef.current = null;
      setBannerError(null);
      setPaperIngestStatus(null);
      setActivePaperId(paperId);
      setActiveAnnotationId(null);
      setActiveHighlightId(null);
      setActiveThreadId(null);
      setPendingRegion(null);
      setMessages([]);
      setLatestRun(null);
      clearCitationHighlight();
      setHighlights([]);
      setPdfDoc(null);
      setSearchOpen(false);
      setTotalPages(0);
      totalPagesRef.current = 0;
      setCurrentPage(1);
      currentPageRef.current = 1;
      setTranslation(null);
      setTranslationLoadedForPaperId(null);
      setTranslationLoadError(null);
      setIsFullTranslating(false);
      setRetryingBlockIds(new Set());
      setActiveTransBlockId(null);

      if (syncUrl) {
        navigate(`/reader/${encodeURIComponent(paperId)}`, { replace: true });
      }

      try {
        const [tocRes, annRes, thrRes, hlRes] = await Promise.all([
          fetchPaperTocApi(paperId).catch(() => [] as TocItem[]),
          fetchAnnotationsApi(paperId).catch(() => [] as AnnotationItem[]),
          fetchThreadsApi(paperId).catch(() => [] as ThreadItem[]),
          fetchHighlightsApi(paperId).catch(() => [] as PdfHighlightItem[]),
        ]);
        setToc(tocRes);
        setAnnotations(annRes);
        setThreads(thrRes);
        setHighlights(hlRes);
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : '加载论文元数据失败');
      }
    },
    [navigate, clearCitationHighlight, abortTranslationStreams]
  );

  useEffect(() => {
    let cancelled = false;
    listPapersApi()
      .then((list) => {
        if (cancelled) return;
        setPapers(list);

        if (routePaperId) {
          const exists = list.some((p) => p.paper_id === routePaperId);
          if (exists) {
            void selectPaper(routePaperId, false);
          } else {
            navigate('/library', {
              replace: true,
              state: { notice: '未在你的书架中找到该论文' },
            });
          }
          return;
        }

        if (list.length > 0) {
          void selectPaper(list[0].paper_id, true);
        } else {
          navigate('/library', { replace: true });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setBannerError(err instanceof Error ? err.message : '加载论文列表失败');
        }
      });

    return () => {
      cancelled = true;
      streamAbortRef.current?.abort();
      abortTranslationStreams();
    };
    // Initial paper shelf fetch & route reconciliation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!routePaperId || !papers.length) return;
    if (routePaperId !== activePaperIdRef.current) {
      const exists = papers.some((p) => p.paper_id === routePaperId);
      if (exists) {
        void selectPaper(routePaperId, false);
      } else {
        navigate('/library', {
          replace: true,
          state: { notice: '未在你的书架中找到该论文' },
        });
      }
    }
  }, [routePaperId, papers, selectPaper, navigate]);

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

  const handleZoomIn = useCallback(() => {
    setZoomMode('manual');
    setScale((s) => stepZoomIn(s));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoomMode('manual');
    setScale((s) => stepZoomOut(s));
  }, []);

  const handleFitWidth = useCallback(async () => {
    setZoomMode('fit-width');
    const nextScale = await pdfRef.current?.computeFitWidthScale();
    if (nextScale !== null && nextScale !== undefined) {
      setScale(nextScale);
    }
  }, []);

  // 所有弹窗共用的唯一守卫：全局快捷键与 PdfWorkspace 的 Esc 处理都以此为准
  const anyModalOpen =
    uploadOpen ||
    usageOpen ||
    guideOpen ||
    pptOpen ||
    securityOpen ||
    aiSettingsOpen ||
    Boolean(previewImg);

  // Global desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const hasModifier = ev.ctrlKey || ev.metaKey;

      if (ev.key === 'Escape') {
        if (searchOpen && !anyModalOpen) {
          setSearchOpen(false);
        }
        return;
      }

      if (anyModalOpen) return;

      if (hasModifier && ev.key.toLowerCase() === 'f' && activePaperId) {
        ev.preventDefault();
        setSearchOpen(true);
        setSearchFocusTrigger((v) => v + 1);
        return;
      }

      if (isEditableElement(ev.target)) return;

      if (hasModifier && ev.key.toLowerCase() === 'b') {
        ev.preventDefault();
        updateLeftCollapsed((v) => !v);
      } else if (hasModifier && ev.key.toLowerCase() === 'j') {
        ev.preventDefault();
        updateRightCollapsed((v) => !v);
      } else if (hasModifier && ev.key === '/') {
        ev.preventDefault();
        updateRightCollapsed(false);
        setChatFocusTrigger((v) => v + 1);
      } else if (hasModifier && (ev.key === '=' || ev.key === '+')) {
        ev.preventDefault();
        handleZoomIn();
      } else if (hasModifier && (ev.key === '-' || ev.key === '_')) {
        ev.preventDefault();
        handleZoomOut();
      } else if (hasModifier && ev.key === '0') {
        ev.preventDefault();
        void handleFitWidth();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activePaperId,
    searchOpen,
    anyModalOpen,
    updateLeftCollapsed,
    updateRightCollapsed,
    handleZoomIn,
    handleZoomOut,
    handleFitWidth,
  ]);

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

  const handleRemovePaper = async (paperId: string) => {
    if (removingPaper || busy) return;
    setRemovingPaper(true);
    setBannerError(null);
    try {
      await removePaperApi(paperId);
      const updated = await listPapersApi();
      setPapers(updated);

      if (updated.length > 0) {
        await selectPaper(updated[0].paper_id, true);
      } else {
        streamAbortRef.current?.abort();
        activeRunIdRef.current = null;
        navigate('/library', { replace: true });
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '移除论文失败');
    } finally {
      setRemovingPaper(false);
    }
  };

  const handlePaperUploadedReady = async (paperId: string) => {
    const updated = await listPapersApi();
    setPapers(updated);
    await selectPaper(paperId, true);
  };

  const handleOpenAnnotation = async (annotationId: string) => {
    if (busy) return;
    setBannerError(null);
    updateRightCollapsed(false);
    try {
      const data = await openAnnotationApi(annotationId);
      setActiveAnnotationId(annotationId);
      setActiveThreadId(data.thread_id);
      setPendingRegion(null);
      setMessages(data.messages ?? []);
      setLatestRun(data.latest_run ?? null);
      clearCitationHighlight();
      if (data.annotation?.pdf_page) {
        pdfRef.current?.scrollToHighlight(data.annotation.pdf_page, data.annotation.bbox);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '打开文档标签失败');
    }
  };

  const handleUpdateAnnotationNote = async (annotationId: string, note: string) => {
    setBannerError(null);
    try {
      await updateAnnotationApi(annotationId, { note });
      setAnnotations((prev) =>
        prev.map((a) => (a.annotation_id === annotationId ? { ...a, note } : a))
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '保存标签备注失败');
      throw err;
    }
  };

  const handleDeleteAnnotation = async (annotationId: string) => {
    if (busy) return;
    setBannerError(null);
    try {
      await deleteAnnotationApi(annotationId);
      setAnnotations((prev) => prev.filter((a) => a.annotation_id !== annotationId));
      setPapers((prev) =>
        prev.map((p) =>
          p.paper_id === activePaperId
            ? { ...p, annotation_count: Math.max(0, (p.annotation_count ?? 1) - 1) }
            : p
        )
      );
      if (activeAnnotationId === annotationId) {
        setActiveAnnotationId(null);
        setActiveThreadId(null);
        setPendingRegion(null);
        setMessages([]);
        setLatestRun(null);
        clearCitationHighlight();
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '删除文档标签失败');
    }
  };

  const handleExportNotes = async () => {
    if (!activePaper || (!annotations.length && !highlights.length) || exportingNotes) return;
    setExportingNotes(true);
    setBannerError(null);
    try {
      await exportPaperNotesMarkdown(activePaper, annotations, highlights);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '导出笔记失败');
    } finally {
      setExportingNotes(false);
    }
  };

  const handleTogglePaperCompleted = async () => {
    if (!activePaper || togglingCompleted) return;
    const nextCompleted = !activePaper.is_completed;
    const prevSnapshot = papers;
    setTogglingCompleted(true);
    setPapers((prev) =>
      prev.map((p) =>
        p.paper_id === activePaper.paper_id
          ? {
              ...p,
              is_completed: nextCompleted,
              completed_at: nextCompleted ? new Date().toISOString() : null,
            }
          : p
      )
    );
    try {
      const updated = await togglePaperCompletedApi(activePaper.paper_id, nextCompleted);
      setPapers((prev) =>
        prev.map((p) => (p.paper_id === activePaper.paper_id ? { ...p, ...updated } : p))
      );
    } catch (err) {
      setPapers(prevSnapshot);
      setBannerError(err instanceof Error ? err.message : '更新阅读状态失败');
    } finally {
      setTogglingCompleted(false);
    }
  };

  const handleCreateHighlight = async (payload: {
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
  }) => {
    if (!activePaperId) return;
    setBannerError(null);
    try {
      const created = await createHighlightApi(activePaperId, payload);
      setHighlights((prev) => [...prev, created]);
      setActiveHighlightId(created.id);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '创建文本高亮失败');
    }
  };

  const handleCreateTextBox = async (payload: {
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
    font_size: number;
  }) => {
    if (!activePaperId) return;
    setBannerError(null);
    try {
      const created = await createHighlightApi(activePaperId, {
        kind: 'textbox',
        ...payload,
      });
      setHighlights((prev) => [...prev, created]);
      setActiveHighlightId(created.id);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '创建文字框批注失败');
    }
  };

  const handleUpdateHighlight = async (
    id: number,
    payload: {
      color?: HighlightColor;
      comment?: string;
      selected_text?: string;
      font_size?: number;
      rects?: BBox[];
    }
  ) => {
    setBannerError(null);
    try {
      const updated = await updateHighlightApi(id, payload);
      setHighlights((prev) => prev.map((h) => (h.id === id ? updated : h)));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '更新高亮批注失败');
    }
  };

  const handleDeleteHighlight = async (id: number) => {
    setBannerError(null);
    try {
      await deleteHighlightApi(id);
      setHighlights((prev) => prev.filter((h) => h.id !== id));
      if (activeHighlightId === id) {
        setActiveHighlightId(null);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '删除高亮失败');
    }
  };

  const handleJumpToHighlightRect = (pdfPage: number, bbox: BBox, highlightId: number) => {
    setActiveHighlightId(highlightId);
    pdfRef.current?.scrollToHighlight(pdfPage, bbox);
  };

  const handleAskHighlight = (highlight: PdfHighlightItem) => {
    handleRegionSelected({
      pdf_page: highlight.pdf_page,
      bbox: mergeBBoxes(highlight.rects),
      rects: highlight.rects,
      selected_text: highlight.selected_text,
    });
  };

  const handleOpenThread = async (threadId: string) => {
    if (busy) return;
    setBannerError(null);
    updateRightCollapsed(false);
    try {
      const data = await openThreadApi(threadId);
      setActiveAnnotationId(null);
      setActiveThreadId(threadId);
      setPendingRegion(null);
      setMessages(data.messages ?? []);
      setLatestRun(data.latest_run ?? null);
      clearCitationHighlight();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '打开全篇会话失败');
    }
  };

  const handleNewThread = () => {
    if (busy) return;
    setActiveAnnotationId(null);
    setActiveThreadId(null);
    setPendingRegion(null);
    setMessages([]);
    setLatestRun(null);
    clearCitationHighlight();
  };

  const handleCompactThread = async () => {
    if (!activeThreadId || busy || compacting) return;
    setCompacting(true);
    setBannerError(null);
    try {
      const res = await compactThreadApi(activeThreadId);
      const epochLabel = res.epoch_index ? `（已进入第 ${res.epoch_index} 纪元）` : '';
      setMessages((prev) => [
        ...prev,
        {
          role: 'system',
          content: res.summary
            ? `**上下文纪元已压缩${epochLabel}**\n\n${res.summary}`
            : `上下文纪元已压缩${epochLabel}，已释放前序冗余图片与上下文。`,
        },
      ]);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '压缩上下文失败');
    } finally {
      setCompacting(false);
    }
  };

  const handleTotalPagesChange = useCallback((numPages: number) => {
    setTotalPages(numPages);
    totalPagesRef.current = numPages;
    const currentId = activePaperIdRef.current;
    if (!currentId || numPages <= 0) return;

    const existing = papersRef.current.find((p) => p.paper_id === currentId);
    if (existing && existing.total_pages !== numPages) {
      const pageToKeep = Math.max(1, existing.last_page ?? currentPageRef.current);
      setPapers((prev) =>
        prev.map((p) =>
          p.paper_id === currentId ? { ...p, total_pages: numPages } : p
        )
      );
      void updatePaperProgressApi(currentId, pageToKeep, numPages).catch(() => {
        // Silent background metadata sync
      });
    }
  }, []);

  const handleCurrentPageChange = useCallback((page: number) => {
    setCurrentPage(page);
    currentPageRef.current = page;
  }, []);

  const handleSaveProgress = useCallback((paperId: string, page: number) => {
    const total = totalPagesRef.current > 0 ? totalPagesRef.current : undefined;
    setPapers((prev) =>
      prev.map((p) =>
        p.paper_id === paperId
          ? { ...p, last_page: page, ...(total ? { total_pages: total } : {}) }
          : p
      )
    );
    void updatePaperProgressApi(paperId, page, total).catch(() => {
      // Ignore silent background progress error
    });
  }, []);

  const handleRegionSelected = (region: PendingRegion) => {
    if (busy) return;
    if (!requireLlmKey('请先配置个人 LLM API Key，即可使用划词问 AI 与框选精读功能。')) {
      return;
    }
    updateRightCollapsed(false);
    setPendingRegion(region);
    setActiveAnnotationId(null);
    setActiveThreadId(null);
    clearCitationHighlight();
    setChatFocusTrigger((v) => v + 1);
  };

  const handleEnablePaperAi = async () => {
    if (!activePaperId || enablingAi) return;
    if (!requireLlmKey('请先配置个人 LLM API Key，再启用论文后台 AI 解析。')) {
      return;
    }
    setEnablingAi(true);
    setBannerError(null);
    try {
      const statusResp = await enablePaperAiApi(activePaperId);
      const nextStatus = (statusResp.parseStatus || 'PROCESSING').toUpperCase();
      setPaperIngestStatus(statusResp);
      setPapers((prev) =>
        prev.map((p) =>
          p.paper_id === activePaperId
            ? { ...p, parse_status: nextStatus, error_message: statusResp.errorMessage ?? null }
            : p
        )
      );
      fetchAiConfigApi()
        .then((cfg) => setAiConfig(cfg))
        .catch(() => {});
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '启动 AI 解析失败');
    } finally {
      setEnablingAi(false);
    }
  };

  const handleCitationClick = (target: CitationTarget, citationId: string) => {
    if (!target.highlights || !target.highlights.length) return;
    setActiveHighlights(target.highlights);
    setActiveCitationId(citationId);
    setHighlightVersion((v) => v + 1);
    const first = target.highlights[0];
    const firstPage = first?.pdf_page ?? target.pdf_pages?.[0];
    if (firstPage) {
      pdfRef.current?.scrollToHighlight(firstPage, first?.bbox);
    }
  };

  const handleFocusCitation = useCallback(() => {
    if (!activeHighlights.length) return;
    setHighlightVersion((v) => v + 1);
    const first = activeHighlights[0];
    if (first?.pdf_page) {
      pdfRef.current?.scrollToHighlight(first.pdf_page, first.bbox);
    }
  }, [activeHighlights]);

  const sendQuestionInternal = async (
    question: string,
    overrideRegion?: PendingRegion | null
  ) => {
    if (
      !activePaperId ||
      busy ||
      !llmConfigured ||
      isIngesting ||
      activeParseStatus === 'LOCAL_ONLY' ||
      activeParseStatus === 'FAILED'
    ) {
      return;
    }

    const effectiveRegion = overrideRegion !== undefined ? overrideRegion : pendingRegion;

    const payload: AskStreamRequest = { question };
    if (overrideRegion) {
      payload.region = { pdf_page: overrideRegion.pdf_page, bbox: overrideRegion.bbox };
      if (overrideRegion.selected_text) {
        payload.selected_text = overrideRegion.selected_text;
      }
    } else if (activeThreadId) {
      payload.thread_id = activeThreadId;
    } else if (activeAnnotationId) {
      payload.annotation_id = activeAnnotationId;
    } else if (effectiveRegion) {
      payload.region = { pdf_page: effectiveRegion.pdf_page, bbox: effectiveRegion.bbox };
      if (effectiveRegion.selected_text) {
        payload.selected_text = effectiveRegion.selected_text;
      }
    }

    const userMsg: ChatMessage = { role: 'user', content: question };
    const assistantPlaceholder: ChatMessage = {
      role: 'assistant',
      content: '',
      isStreaming: true,
      statusStage: 'plan_and_route',
      statusMessage: '正在理解问题并规划检索路径…',
    };

    setBusy(true);
    setBannerError(null);
    clearCitationHighlight();
    activeRunIdRef.current = null;
    setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);

    const abortController = new AbortController();
    streamAbortRef.current = abortController;
    let accumulatedContent = '';

    try {
      const finalResult = await streamAskPaperApi(
        activePaperId,
        payload,
        {
          onStatus: (stage, message, runId) => {
            if (runId) {
              activeRunIdRef.current = runId;
            }
            setMessages((prev) => {
              const next = [...prev];
              const lastIdx = next.length - 1;
              if (lastIdx >= 0 && next[lastIdx].role === 'assistant') {
                next[lastIdx] = {
                  ...next[lastIdx],
                  statusStage: stage,
                  statusMessage: message,
                };
              }
              return next;
            });
          },
          onToken: (piece, runId) => {
            if (runId) {
              activeRunIdRef.current = runId;
            }
            accumulatedContent += piece;
            const snapshot = accumulatedContent;
            setMessages((prev) => {
              const next = [...prev];
              const lastIdx = next.length - 1;
              if (lastIdx >= 0 && next[lastIdx].role === 'assistant') {
                next[lastIdx] = {
                  ...next[lastIdx],
                  content: snapshot,
                  statusStage: 'synthesize_answer',
                  statusMessage: undefined,
                };
              }
              return next;
            });
          },
        },
        abortController.signal
      );

      if (!finalResult) {
        throw new Error('未收到完整响应结果');
      }

      if (finalResult.run_id) {
        activeRunIdRef.current = finalResult.run_id;
      }
      setActiveThreadId(finalResult.thread_id);
      if (finalResult.annotation_id) {
        setActiveAnnotationId(finalResult.annotation_id);
      }
      setPendingRegion(null);
      setLatestRun(finalResult);

      setMessages((prev) => {
        const next = [...prev];
        const lastIdx = next.length - 1;
        if (lastIdx >= 0 && next[lastIdx].role === 'assistant') {
          next[lastIdx] = {
            ...next[lastIdx],
            content: finalResult.answer,
            citation_targets: finalResult.citation_targets ?? {},
            runMeta: finalResult,
            isStreaming: false,
            statusMessage: undefined,
          };
        }
        return next;
      });

      const [annRes, thrRes] = await Promise.all([
        fetchAnnotationsApi(activePaperId).catch(() => null),
        fetchThreadsApi(activePaperId).catch(() => null),
      ]);
      if (annRes) {
        setAnnotations(annRes);
        setPapers((prev) =>
          prev.map((p) =>
            p.paper_id === activePaperId ? { ...p, annotation_count: annRes.length } : p
          )
        );
      }
      if (thrRes) {
        setThreads(thrRes);
      }
    } catch (err) {
      const aborted = abortController.signal.aborted;
      const errText = aborted
        ? accumulatedContent || '已停止本次生成。'
        : `请求失败：${err instanceof Error ? err.message : '未知错误'}`;

      setMessages((prev) => {
        const next = [...prev];
        const lastIdx = next.length - 1;
        if (lastIdx >= 0 && next[lastIdx].role === 'assistant') {
          next[lastIdx] = {
            ...next[lastIdx],
            content: errText,
            isStreaming: false,
            statusMessage: undefined,
          };
        }
        return next;
      });
    } finally {
      if (streamAbortRef.current === abortController) {
        streamAbortRef.current = null;
      }
      activeRunIdRef.current = null;
      setBusy(false);
    }
  };

  const handleStopStreaming = () => {
    const runIdToInterrupt = activeRunIdRef.current;
    streamAbortRef.current?.abort();
    if (runIdToInterrupt) {
      void interruptRunApi(runIdToInterrupt, 'user_cancelled').catch(() => {
        // Silent background interrupt
      });
    }
  };

  const handleTranslateTextSelection = (region: PendingRegion) => {
    if (busy) return;
    if (!requireLlmKey('请先配置个人 LLM API Key，即可使用划词翻译功能。')) {
      return;
    }
    updateRightCollapsed(false);
    setActiveAnnotationId(null);
    setActiveThreadId(null);
    setPendingRegion(region);
    setMessages([]);
    setLatestRun(null);
    clearCitationHighlight();
    void sendQuestionInternal(
      '请将我选中的这段内容准确翻译为中文，保留专业术语',
      region
    );
  };

  const applyTranslationEvent = useCallback(
    (paperId: string, event: TranslationSseEvent) => {
      setTranslation((prev) =>
        reduceTranslationEvent(prev, event, paperId, totalPagesRef.current)
      );
    },
    []
  );

  // Load persisted translation immediately when entering translation view or switching papers
  useEffect(() => {
    if (!activePaperId || activeParseStatus !== 'READY' || translationViewMode === 'off') {
      return;
    }
    if (translationLoadedForPaperId === activePaperId) {
      return;
    }

    fetchTransAbortRef.current?.abort();
    const controller = new AbortController();
    fetchTransAbortRef.current = controller;
    const targetPaperId = activePaperId;
    setTranslationLoadingInitial(true);
    setTranslationLoadError(null);

    fetchPaperTranslationApi(targetPaperId, TRANSLATION_LANG, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || activePaperIdRef.current !== targetPaperId) return;
        setTranslation(res);
        setTranslationLoadedForPaperId(targetPaperId);
        if (currentPageRef.current > 1) {
          window.requestAnimationFrame(() => {
            translationPaneRef.current?.scrollToPage(currentPageRef.current, false);
          });
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || activePaperIdRef.current !== targetPaperId) return;
        setTranslationLoadError(err instanceof Error ? err.message : '加载译文缓存失败');
        setTranslationLoadedForPaperId(targetPaperId);
      })
      .finally(() => {
        if (!controller.signal.aborted && activePaperIdRef.current === targetPaperId) {
          setTranslationLoadingInitial(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [activePaperId, activeParseStatus, translationViewMode, translationLoadedForPaperId]);

  // Fit PDF width or collapse AI panel cleanly on initial load when page refreshes in split / only mode
  useEffect(() => {
    if (
      translationViewMode === 'off' ||
      !activePaperId ||
      !pdfDoc ||
      initialSplitFitPaperRef.current === activePaperId
    ) {
      return;
    }
    initialSplitFitPaperRef.current = activePaperId;
    updateRightCollapsed(true);
    if (translationViewMode === 'split') {
      const timer = window.setTimeout(() => {
        void pdfRef.current?.computeFitWidthScale().then((nextScale) => {
          if (nextScale !== null && nextScale !== undefined) {
            setScale(nextScale);
          }
        });
      }, 80);
      return () => window.clearTimeout(timer);
    }
  }, [translationViewMode, activePaperId, pdfDoc, updateRightCollapsed]);

  // Left -> Right synchronized smooth scroll with 450ms lock
  useEffect(() => {
    if (!syncScroll || translationViewMode !== 'split' || !activePaperId) return;
    if (Date.now() < syncLockUntilRef.current) return;
    syncLockUntilRef.current = Date.now() + 450;
    translationPaneRef.current?.scrollToPage(currentPage, true);
  }, [currentPage, syncScroll, translationViewMode, activePaperId]);

  const handleJumpToPage = useCallback(
    (page: number) => {
      if (translationViewMode === 'only') {
        setCurrentPage(page);
        currentPageRef.current = page;
        translationPaneRef.current?.scrollToPage(page, true);
        return;
      }
      pdfRef.current?.scrollToPage(page, true);
    },
    [translationViewMode]
  );

  const handleChangeTranslationViewMode = (nextMode: TranslationViewMode) => {
    if (nextMode === translationViewMode) return;
    const prevMode = translationViewMode;
    setTranslationViewMode(nextMode);
    try {
      localStorage.setItem(TRANSLATION_VIEW_KEY, nextMode);
    } catch {
      // ignore storage errors
    }

    if (nextMode === 'only') {
      updateRightCollapsed(true);
      window.setTimeout(() => {
        translationPaneRef.current?.scrollToPage(currentPageRef.current, false);
      }, 70);
      return;
    }

    if (nextMode === 'split') {
      if (activePaperId) {
        initialSplitFitPaperRef.current = activePaperId;
      }
      updateRightCollapsed(true);
      syncLockUntilRef.current = Date.now() + 700;
      window.setTimeout(() => {
        void pdfRef.current?.computeFitWidthScale().then((nextScale) => {
          if (nextScale !== null && nextScale !== undefined) {
            setScale(nextScale);
          }
        });
        if (prevMode === 'only') {
          pdfRef.current?.scrollToPage(currentPageRef.current, false);
        }
        if (syncScroll) {
          translationPaneRef.current?.scrollToPage(currentPageRef.current, false);
        }
      }, 70);
      return;
    }

    if (nextMode === 'off' && prevMode === 'only') {
      window.setTimeout(() => {
        void pdfRef.current?.computeFitWidthScale().then((nextScale) => {
          if (nextScale !== null && nextScale !== undefined) {
            setScale(nextScale);
          }
        });
        pdfRef.current?.scrollToPage(currentPageRef.current, false);
      }, 70);
    }
  };

  const handleTranslateFull = async () => {
    if (!activePaperId || isFullTranslating) return;
    if (!requireLlmKey('请先配置个人 LLM API Key，即可使用一键全文翻译。')) {
      return;
    }

    const targetPaperId = activePaperId;
    fullTransAbortRef.current?.abort();
    const controller = new AbortController();
    fullTransAbortRef.current = controller;
    setIsFullTranslating(true);
    setTranslationLoadError(null);

    try {
      await streamTranslateFullApi(
        targetPaperId,
        TRANSLATION_LANG,
        (evt) => {
          if (controller.signal.aborted || activePaperIdRef.current !== targetPaperId) return;
          applyTranslationEvent(targetPaperId, evt);
        },
        controller.signal
      );
    } catch (err) {
      if (!controller.signal.aborted && activePaperIdRef.current === targetPaperId) {
        setTranslationLoadError(err instanceof Error ? err.message : '全篇翻译中断，请稍后重试');
      }
    } finally {
      if (fullTransAbortRef.current === controller) {
        fullTransAbortRef.current = null;
      }
      if (activePaperIdRef.current === targetPaperId) {
        setIsFullTranslating(false);
        setTranslation((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            pages: prev.pages.map((p) =>
              p.status === 'translating' ? { ...p, status: 'idle' } : p
            ),
          };
        });
      }
    }
  };

  const handleStopFull = () => {
    if (!activePaperId) return;
    fullTransAbortRef.current?.abort();
    fullTransAbortRef.current = null;
    setIsFullTranslating(false);
    void cancelTranslationApi(activePaperId, TRANSLATION_LANG).catch(() => {
      // ignore silent cancel errors
    });
  };

  const handleRetryTranslationBlock = async (blockId: string) => {
    if (!activePaperId || retryingBlockIds.has(blockId)) return;
    if (!requireLlmKey('请先配置个人 LLM API Key，即可翻译该段落。')) {
      return;
    }
    const targetPaperId = activePaperId;
    setRetryingBlockIds((prev) => new Set(prev).add(blockId));
    try {
      const updatedBlock = await retryTranslationBlockApi(
        targetPaperId,
        blockId,
        TRANSLATION_LANG
      );
      if (activePaperIdRef.current !== targetPaperId) return;
      setTranslation((prev) => {
        if (!prev) return prev;
        const nextPages = prev.pages.map((p) => {
          if (p.pdf_page !== updatedBlock.pdf_page && !p.blocks.some((b) => b.block_id === blockId)) {
            return p;
          }
          return {
            ...p,
            blocks: upsertBlockInList(p.blocks, updatedBlock),
          };
        });
        return { ...prev, pages: nextPages };
      });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '翻译该段落失败');
    } finally {
      setRetryingBlockIds((prev) => {
        const next = new Set(prev);
        next.delete(blockId);
        return next;
      });
    }
  };

  const handleSelectTranslationBlock = (block: TranslationBlock) => {
    syncLockUntilRef.current = Date.now() + 900;
    setActiveTransBlockId(block.block_id);
    if (block.bbox && block.bbox.length === 4) {
      setActiveHighlights([
        {
          pdf_page: block.pdf_page,
          bbox: block.bbox,
          kind: block.block_type,
        },
      ]);
      setActiveCitationId(null);
      setHighlightVersion((v) => v + 1);
      pdfRef.current?.scrollToHighlight(block.pdf_page, block.bbox);
    } else if (block.pdf_page) {
      pdfRef.current?.scrollToPage(block.pdf_page, true);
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

  const startResizeSplit = (startClientX: number) => {
    const container = centerSplitAreaRef.current;
    if (!container) return;
    const totalW = container.getBoundingClientRect().width;
    if (totalW <= 0) return;

    const startPct = splitLeftPct;
    let rafId = 0;
    let latestClientX = startClientX;
    setIsResizingLayout(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const computePct = (clientX: number) => {
      const deltaPct = ((clientX - startClientX) / totalW) * 100;
      return Math.min(70, Math.max(30, Math.round((startPct + deltaPct) * 10) / 10));
    };

    const onMove = (ev: MouseEvent) => {
      latestClientX = ev.clientX;
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        setSplitLeftPct(computePct(latestClientX));
      });
    };
    const onUp = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (rafId) window.cancelAnimationFrame(rafId);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      const finalPct = computePct(ev.clientX);
      setSplitLeftPct(finalPct);
      setIsResizingLayout(false);
      try {
        localStorage.setItem(TRANSLATION_SPLIT_KEY, String(finalPct));
      } catch {
        // ignore
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    streamAbortRef.current?.abort();
    try {
      await signOut();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  const handleLogoutAll = async () => {
    streamAbortRef.current?.abort();
    await signOutAll();
    setSecurityOpen(false);
    navigate('/login', { replace: true });
  };

  // Dynamically clamp rendered sidebar widths on narrow/high-zoom viewports
  // while preserving user's stored preferences for wider viewports.
  const minCenterWidth = translationViewMode === 'split' ? 520 : 380;
  const rawLeft = leftCollapsed ? 0 : leftWidth;
  const rawRight = rightCollapsed ? 0 : rightWidth;
  const sidebarBudget = Math.max(0, viewportWidth - minCenterWidth);
  let effectiveLeftWidth = rawLeft;
  let effectiveRightWidth = rawRight;
  if (rawLeft + rawRight > sidebarBudget && rawLeft + rawRight > 0) {
    if (rawLeft > 0 && rawRight > 0) {
      const ratio = sidebarBudget / (rawLeft + rawRight);
      effectiveLeftWidth = Math.max(180, Math.min(rawLeft, Math.floor(rawLeft * ratio)));
      effectiveRightWidth = Math.max(260, Math.min(rawRight, Math.floor(rawRight * ratio)));
    } else if (rawLeft > 0) {
      effectiveLeftWidth = Math.max(180, Math.min(rawLeft, sidebarBudget));
    } else if (rawRight > 0) {
      effectiveRightWidth = Math.max(260, Math.min(rawRight, sidebarBudget));
    }
  }

  return (
    <div className="workbench-root h-screen w-screen flex flex-col bg-[#F3F1EC] overflow-hidden">
      <TopToolbar
        papers={papers}
        activePaperId={activePaperId}
        activePaperCompleted={Boolean(activePaper?.is_completed)}
        onTogglePaperCompleted={() => void handleTogglePaperCompleted()}
        togglingCompleted={togglingCompleted}
        onSelectPaper={(id) => void selectPaper(id, true)}
        onBackToLibrary={() => navigate('/library')}
        onRemovePaper={handleRemovePaper}
        removingPaper={removingPaper}
        currentPage={currentPage}
        totalPages={totalPages}
        onJumpToPage={handleJumpToPage}
        scale={scale}
        isFitWidth={zoomMode === 'fit-width'}
        onZoomOut={handleZoomOut}
        onZoomIn={handleZoomIn}
        onSetScale={(nextScale) => {
          setZoomMode('manual');
          setScale(Math.max(0.5, Math.min(4.0, nextScale)));
        }}
        onFitWidth={() => void handleFitWidth()}
        selectMode={selectMode}
        onToggleSelectMode={() => {
          if (!selectMode && !requireLlmKey('请先配置个人 LLM API Key，即可开启「框选提问」精读图表与公式。')) {
            return;
          }
          setSelectMode((v) => {
            const next = !v;
            if (next) {
              setTextBoxMode(false);
              clearCitationHighlight();
            }
            return next;
          });
        }}
        textBoxMode={textBoxMode}
        onToggleTextBoxMode={() => {
          setTextBoxMode((v) => {
            const next = !v;
            if (next) {
              setSelectMode(false);
              clearCitationHighlight();
            }
            return next;
          });
        }}
        showAnnotations={showAnnotations}
        onToggleShowAnnotations={() => setShowAnnotations((v) => !v)}
        onOpenSearch={() => {
          setSearchOpen(true);
          setSearchFocusTrigger((v) => v + 1);
        }}
        translationViewMode={translationViewMode}
        onChangeTranslationViewMode={handleChangeTranslationViewMode}
        theme={theme}
        onCycleTheme={cycleTheme}
        aiConfigured={Boolean(aiConfig?.llm_configured)}
        onOpenAiSettings={() => openAiSettingsWithNotice()}
        onOpenGuide={() => setGuideOpen(true)}
        onOpenUsage={() => setUsageOpen(true)}
        onOpenPpt={ENABLE_PPT_STUDIO ? () => setPptOpen(true) : undefined}
        onOpenSecurity={() => setSecurityOpen(true)}
        user={user}
        onLogout={() => void handleLogout()}
        loggingOut={loggingOut}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <LeftSidebar
          collapsed={leftCollapsed}
          width={effectiveLeftWidth}
          currentPage={currentPage}
          totalPages={totalPages}
          pdfDoc={pdfDoc}
          activeTab={leftTab}
          onTabChange={handleLeftTabChange}
          toc={toc}
          annotations={annotations}
          highlights={highlights}
          threads={threads}
          activeAnnotationId={activeAnnotationId}
          activeHighlightId={activeHighlightId}
          activeThreadId={activeThreadId}
          busy={busy}
          exportingNotes={exportingNotes}
          onJumpToPage={handleJumpToPage}
          onJumpToHighlightRect={handleJumpToHighlightRect}
          onOpenAnnotation={(id) => void handleOpenAnnotation(id)}
          onUpdateAnnotationNote={handleUpdateAnnotationNote}
          onDeleteAnnotation={(id) => void handleDeleteAnnotation(id)}
          onUpdateHighlightComment={(id, comment) =>
            handleUpdateHighlight(id, { comment })
          }
          onChangeHighlightColor={(id, color) => handleUpdateHighlight(id, { color })}
          onDeleteHighlight={handleDeleteHighlight}
          onOpenThread={(id) => void handleOpenThread(id)}
          onExportNotes={() => void handleExportNotes()}
        />

        {!leftCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖拽调整左栏宽度（双击恢复默认）"
            onMouseDown={(e) => startResizeLeft(e.clientX)}
            onDoubleClick={() => {
              setLeftWidth(DEFAULT_LEFT_WIDTH);
              try {
                localStorage.setItem(LEFT_WIDTH_KEY, String(DEFAULT_LEFT_WIDTH));
              } catch {
                // ignore
              }
            }}
            className="pane-resizer w-2 shrink-0"
          />
        )}

        <div
          ref={centerSplitAreaRef}
          onMouseMove={handleCenterMouseMove}
          onMouseLeave={handleCenterMouseLeave}
          className="relative flex-1 min-w-0 flex min-h-0 overflow-hidden"
        >
          <div
            style={
              translationViewMode === 'split'
                ? { width: `${splitLeftPct}%` }
                : undefined
            }
            className={
              translationViewMode === 'only'
                ? 'hidden'
                : translationViewMode === 'split'
                  ? 'relative shrink-0 min-w-0 flex min-h-0 overflow-hidden'
                  : 'relative flex-1 min-w-0 flex min-h-0 overflow-hidden'
            }
          >
            <PdfWorkspace
              ref={pdfRef}
              paperId={activePaperId}
              hasPapers={papers.length > 0}
              theme={theme}
              onOpenUpload={() => setUploadOpen(true)}
              initialPage={activePaper?.last_page ?? 1}
              currentPage={currentPage}
              scale={scale}
              fitWidthMode={zoomMode === 'fit-width' && translationViewMode !== 'only'}
              isResizingLayout={isResizingLayout}
              onAutoFitScale={setScale}
              selectMode={selectMode}
              textBoxMode={textBoxMode}
              showAnnotations={showAnnotations}
              annotations={annotations}
              highlights={highlights}
              activeHighlightId={activeHighlightId}
              activeAnnotationId={activeAnnotationId}
              pendingRegion={pendingRegion}
              activeHighlights={activeHighlights}
              activeCitationId={activeCitationId}
              highlightVersion={highlightVersion}
              searchOpen={searchOpen}
              hasOpenModal={anyModalOpen}
              searchFocusTrigger={searchFocusTrigger}
              onCloseSearch={() => setSearchOpen(false)}
              onClearCitation={clearCitationHighlight}
              onClearActiveHighlight={() => setActiveHighlightId(null)}
              onFocusCitation={handleFocusCitation}
              onTotalPagesChange={handleTotalPagesChange}
              onPdfDocChange={setPdfDoc}
              onCurrentPageChange={handleCurrentPageChange}
              onSaveProgress={handleSaveProgress}
              onRegionSelected={handleRegionSelected}
              onAskTextSelection={handleRegionSelected}
              onTranslateTextSelection={handleTranslateTextSelection}
              onCreateHighlight={handleCreateHighlight}
              onCreateTextBox={handleCreateTextBox}
              onUpdateHighlight={handleUpdateHighlight}
              onDeleteHighlight={handleDeleteHighlight}
              onAskHighlight={handleAskHighlight}
              onExitSelectMode={() => setSelectMode(false)}
              onExitTextBoxMode={() => setTextBoxMode(false)}
              onZoomIn={handleZoomIn}
              onZoomOut={handleZoomOut}
              onOpenAnnotation={(id) => void handleOpenAnnotation(id)}
            />
          </div>

          {translationViewMode === 'split' && (
            <div
              role="separator"
              aria-orientation="vertical"
              title="拖拽调整中英对照分栏宽度（双击恢复对半）"
              onMouseDown={(e) => startResizeSplit(e.clientX)}
              onDoubleClick={() => {
                setSplitLeftPct(50);
                try {
                  localStorage.setItem(TRANSLATION_SPLIT_KEY, '50');
                } catch {
                  // ignore
                }
              }}
              className="pane-resizer w-2 shrink-0"
            />
          )}

          {translationViewMode !== 'off' && (
            <PaperTranslationPane
              ref={translationPaneRef}
              paperId={activePaperId}
              paperParseStatus={activeParseStatus}
              paperIngestStatus={paperIngestStatus}
              aiConfig={aiConfig}
              aiConfigLoaded={aiConfigLoaded}
              enablingAi={enablingAi}
              viewMode={translationViewMode}
              scale={scale}
              totalPages={totalPages}
              currentPage={currentPage}
              translation={translation}
              loadingInitial={translationLoadingInitial}
              loadError={translationLoadError}
              isFullTranslating={isFullTranslating}
              retryingBlockIds={retryingBlockIds}
              activeBlockId={activeTransBlockId}
              syncScroll={syncScroll}
              onToggleSyncScroll={() => setSyncScroll((v) => !v)}
              onCurrentPageChange={handleCurrentPageChange}
              onTranslateFull={() => void handleTranslateFull()}
              onStopFull={handleStopFull}
              onRetryBlock={(blockId) => void handleRetryTranslationBlock(blockId)}
              onSelectBlock={handleSelectTranslationBlock}
              onEnablePaperAi={() => void handleEnablePaperAi()}
              onOpenAiSettings={(notice) => openAiSettingsWithNotice(notice)}
              onReuploadPaper={() => setUploadOpen(true)}
              onPreviewImage={(src, caption) => setPreviewImg({ src, caption })}
            />
          )}

          {rightCollapsed && (
            <button
              type="button"
              onClick={() => updateRightCollapsed(false)}
              title="展开右侧 AI 助手 (Ctrl+J)"
              className="ios-press ios-modal-enter absolute right-5 bottom-5 z-30 h-10 px-4 rounded-full bg-white/88 backdrop-blur-xl border border-black/10 shadow-[0_10px_28px_rgba(28,25,23,0.14)] hover:border-[#D97706]/50 text-[13px] font-medium text-[#1F2328] inline-flex items-center gap-2 cursor-pointer transition-all"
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
            visible={
              !leftCollapsed ||
              leftPeek ||
              activeEdge === 'left' ||
              hoveredHandle === 'left'
            }
            onToggle={() => updateLeftCollapsed((v) => !v)}
            onMouseEnter={() => {
              setHoveredHandle('left');
              clearEdgePeekTimer('left');
            }}
            onMouseLeave={() => {
              setHoveredHandle((prev) => (prev === 'left' ? null : prev));
              if (leftCollapsedRef.current) {
                triggerEdgePeek('left', 600);
              }
            }}
            expandLabel="展开左侧栏 (Ctrl+B)"
            collapseLabel="折叠左侧栏 (Ctrl+B)"
            ariaControlsId="workbench-left-sidebar"
          />
          <PaneEdgeHandle
            side="right"
            collapsed={rightCollapsed}
            visible={
              !rightCollapsed ||
              rightPeek ||
              activeEdge === 'right' ||
              hoveredHandle === 'right'
            }
            onToggle={() => updateRightCollapsed((v) => !v)}
            onMouseEnter={() => {
              setHoveredHandle('right');
              clearEdgePeekTimer('right');
            }}
            onMouseLeave={() => {
              setHoveredHandle((prev) => (prev === 'right' ? null : prev));
              if (rightCollapsedRef.current) {
                triggerEdgePeek('right', 600);
              }
            }}
            expandLabel="展开右侧 AI 助手 (Ctrl+J)"
            collapseLabel="收起右侧 AI 助手 (Ctrl+J)"
            ariaControlsId="workbench-right-panel"
          />
        </div>

        {!rightCollapsed && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              title="拖拽调整右栏宽度（双击恢复默认）"
              onMouseDown={(e) => startResizeRight(e.clientX)}
              onDoubleClick={() => {
                setRightWidth(DEFAULT_RIGHT_WIDTH);
                try {
                  localStorage.setItem(RIGHT_WIDTH_KEY, String(DEFAULT_RIGHT_WIDTH));
                } catch {
                  // ignore
                }
              }}
              className="pane-resizer w-2 shrink-0"
            />

            <RightChatPanel
              width={effectiveRightWidth}
              paperId={activePaperId}
              paperParseStatus={activeParseStatus}
              paperIngestStatus={paperIngestStatus}
              aiConfig={aiConfig}
              aiConfigLoaded={aiConfigLoaded}
              enablingAi={enablingAi}
              onOpenAiSettings={(notice) => openAiSettingsWithNotice(notice)}
              onEnablePaperAi={() => void handleEnablePaperAi()}
              onReuploadPaper={() => setUploadOpen(true)}
              activeAnnotation={activeAnnotation}
              activeThreadId={activeThreadId}
              pendingRegion={pendingRegion}
              messages={messages}
              latestRun={latestRun}
              busy={busy}
              compacting={compacting}
              focusInputTrigger={chatFocusTrigger}
              onNewThread={handleNewThread}
              onCompactThread={() => void handleCompactThread()}
              onClearPendingRegion={() => setPendingRegion(null)}
              onSendQuestion={(q) => void sendQuestionInternal(q)}
              onStopStreaming={handleStopStreaming}
              onCitationClick={handleCitationClick}
              onPreviewImage={(src, caption) => setPreviewImg({ src, caption })}
            />
          </>
        )}
      </div>

      <UploadPaperModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onPaperReady={handlePaperUploadedReady}
      />
      <UsageModal open={usageOpen} onClose={() => setUsageOpen(false)} />
      <UserGuideModal open={guideOpen} onClose={() => setGuideOpen(false)} />
      {ENABLE_PPT_STUDIO && (
        <PptStudioModal
          open={pptOpen}
          paperId={activePaperId}
          paperTitle={activePaper?.alias_title || activePaper?.title}
          onClose={() => setPptOpen(false)}
        />
      )}
      <AiSettingsModal
        open={aiSettingsOpen}
        initialConfig={aiConfig}
        notice={aiSettingsNotice}
        onClose={() => {
          setAiSettingsOpen(false);
          setAiSettingsNotice(null);
        }}
        onSaved={(cfg) => {
          setAiConfig(cfg);
          setAiConfigLoaded(true);
        }}
      />
      <AccountSecurityModal
        open={securityOpen}
        username={user?.username}
        onClose={() => setSecurityOpen(false)}
        onLogoutAll={handleLogoutAll}
      />
      <ImagePreviewModal
        src={previewImg?.src ?? null}
        caption={previewImg?.caption ?? ''}
        onClose={() => setPreviewImg(null)}
      />

      {gateHint && (
        <div
          role="status"
          aria-live="polite"
          className="ios-card fixed top-14 right-4 z-40 max-w-[340px] border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 flex items-center gap-2.5 shadow-lg"
        >
          <KeyRound className="w-4 h-4 text-[#D97706] shrink-0" />
          <span className="text-[12px] text-[#92400E] leading-snug">{gateHint}</span>
        </div>
      )}

      {bannerError && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-14 left-4 z-40 max-w-[380px] bg-white border border-[#FECACA] rounded-xl shadow-[0_8px_24px_rgba(31,35,40,0.10)] px-3.5 py-3 flex items-start gap-2.5"
        >
          <div className="w-7 h-7 rounded-lg bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-center text-[#DC2626] shrink-0 mt-0.5">
            <AlertCircle className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-semibold text-[#1F2328]">提示</div>
            <p className="mt-0.5 text-[12px] text-[#57606A] leading-relaxed break-words">
              {bannerError}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setBannerError(null)}
            aria-label="关闭提示"
            className="p-1 rounded-md text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer shrink-0 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
