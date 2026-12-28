import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { formatClientError } from '../../../api/client';
import {
  cancelTranslationApi,
  fetchPaperTranslationApi,
  retryTranslationBlockApi,
  streamTranslateFullApi,
} from '../../../api/translation';
import type { PaperTranslationPaneHandle } from '../../../components/PaperTranslationPane';
import type { PdfWorkspaceHandle } from '../../../components/PdfWorkspace';
import type {
  CitationHighlight,
  PaperTranslationState,
  TocItem,
  TranslationBlock,
  TranslationSseEvent,
  TranslationViewMode,
} from '../../../types/workbench';
import {
  DEFAULT_TRANS_FONT_SCALE,
  MAX_TRANS_FONT_SCALE,
  MIN_TRANS_FONT_SCALE,
  TRANS_FONT_SCALE_STEPS,
  TRANSLATION_FONT_SCALE_KEY,
  TRANSLATION_LANG,
  TRANSLATION_SPLIT_KEY,
  TRANSLATION_VIEW_KEY,
} from '../constants';
import {
  readStoredSplitPct,
  readStoredTransFontScale,
  readStoredTranslationViewMode,
} from '../storage';
import { reduceTranslationEvent, upsertBlockInList } from '../translationState';

interface UsePaperTranslationOptions {
  activePaperId: string | null;
  activePaperIdRef: RefObject<string | null>;
  activeParseStatus: string;
  pdfRef: RefObject<PdfWorkspaceHandle | null>;
  translationPaneRef: RefObject<PaperTranslationPaneHandle | null>;
  centerSplitAreaRef: RefObject<HTMLDivElement | null>;
  pdfDoc: PDFDocumentProxy | null;
  setIsResizingLayout: Dispatch<SetStateAction<boolean>>;
  updateRightCollapsed: (next: boolean | ((prev: boolean) => boolean)) => void;
  requireLlmKey: (reason: string) => boolean;
  setBannerError: Dispatch<SetStateAction<string | null>>;
  totalPagesRef: RefObject<number>;
  currentPage: number;
  setCurrentPage: Dispatch<SetStateAction<number>>;
  currentPageRef: RefObject<number>;
  setScale: Dispatch<SetStateAction<number>>;
  setZoomMode: Dispatch<SetStateAction<'fit-width' | 'manual'>>;
  setActiveHighlights: Dispatch<SetStateAction<CitationHighlight[]>>;
  setActiveCitationId: Dispatch<SetStateAction<string | null>>;
  setHighlightVersion: Dispatch<SetStateAction<number>>;
  setActiveTransBlockId: Dispatch<SetStateAction<string | null>>;
}

/** 全文翻译与中英对照布局：缓存加载、SSE 流式全文翻译、单块重试、分栏拖拽及滚动同步。 */
export function usePaperTranslation({
  activePaperId,
  activePaperIdRef,
  activeParseStatus,
  pdfRef,
  translationPaneRef,
  centerSplitAreaRef,
  pdfDoc,
  setIsResizingLayout,
  updateRightCollapsed,
  requireLlmKey,
  setBannerError,
  totalPagesRef,
  currentPage,
  setCurrentPage,
  currentPageRef,
  setScale,
  setZoomMode,
  setActiveHighlights,
  setActiveCitationId,
  setHighlightVersion,
  setActiveTransBlockId,
}: UsePaperTranslationOptions) {
  const [translationViewMode, setTranslationViewMode] = useState<TranslationViewMode>(() =>
    readStoredTranslationViewMode()
  );
  // 首次打开译文区后保持 DOM 保活，二次折叠/展开瞬时响应且保留滚动位置
  const [hasOpenedTranslation, setHasOpenedTranslation] = useState<boolean>(
    () => readStoredTranslationViewMode() !== 'off'
  );
  const [splitLeftPct, setSplitLeftPct] = useState<number>(() => readStoredSplitPct());
  const [transFontScale, setTransFontScale] = useState<number>(() => readStoredTransFontScale());
  const [syncScroll, setSyncScroll] = useState(true);
  const [translation, setTranslation] = useState<PaperTranslationState | null>(null);
  const [translationLoadedForPaperId, setTranslationLoadedForPaperId] = useState<string | null>(null);
  const [translationLoadingInitial, setTranslationLoadingInitial] = useState(false);
  const [translationLoadError, setTranslationLoadError] = useState<string | null>(null);
  const [isFullTranslating, setIsFullTranslating] = useState(false);
  const [retryingBlockIds, setRetryingBlockIds] = useState<Set<string>>(() => new Set());
  const [blockErrors, setBlockErrors] = useState<Record<string, string>>({});
  const [rateLimitNotice, setRateLimitNotice] = useState<string | null>(null);

  const fetchTransAbortRef = useRef<AbortController | null>(null);
  const fullTransAbortRef = useRef<AbortController | null>(null);
  const syncLockUntilRef = useRef<number>(0);
  const initialSplitFitPaperRef = useRef<string | null>(null);
  const selectBlockSeqRef = useRef<number>(0);

  const abortTranslationStreams = useCallback(() => {
    fetchTransAbortRef.current?.abort();
    fetchTransAbortRef.current = null;
    fullTransAbortRef.current?.abort();
    fullTransAbortRef.current = null;
  }, []);

  const resetTranslationForPaper = useCallback(() => {
    setTranslation(null);
    setTranslationLoadedForPaperId(null);
    setTranslationLoadError(null);
    setIsFullTranslating(false);
    setRetryingBlockIds(new Set());
    setBlockErrors({});
    setRateLimitNotice(null);
  }, []);

  const dismissBlockError = useCallback((blockId: string) => {
    setBlockErrors((prev) => {
      if (!(blockId in prev)) return prev;
      const next = { ...prev };
      delete next[blockId];
      return next;
    });
  }, []);

  const applyTranslationEvent = useCallback(
    (paperId: string, event: TranslationSseEvent) => {
      if (event.type === 'rate_limit_wait') {
        setRateLimitNotice(event.detail || '触发接口限流，正在退避重试中…');
        return;
      }
      if (
        event.type === 'page_done' ||
        event.type === 'block_done' ||
        event.type === 'done' ||
        event.type === 'error'
      ) {
        setRateLimitNotice(null);
      }
      setTranslation((prev) =>
        reduceTranslationEvent(prev, event, paperId, totalPagesRef.current)
      );
    },
    [totalPagesRef]
  );

  // Load persisted MinerU layout & translation cache when paper is ready (read-only snapshot; enables equation bbox filtering in reading mode too)
  useEffect(() => {
    if (!activePaperId || activeParseStatus !== 'READY') {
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
        setTranslationLoadError(formatClientError(err, '加载译文缓存失败'));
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
  }, [
    activePaperId,
    activeParseStatus,
    translationLoadedForPaperId,
    activePaperIdRef,
    currentPageRef,
    translationPaneRef,
  ]);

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
        setZoomMode('fit-width');
        void pdfRef.current?.computeFitWidthScale().then((nextScale) => {
          if (nextScale !== null && nextScale !== undefined) {
            setScale(nextScale);
          }
        });
      }, 80);
      return () => window.clearTimeout(timer);
    }
  }, [
    translationViewMode,
    activePaperId,
    pdfDoc,
    pdfRef,
    updateRightCollapsed,
    setScale,
    setZoomMode,
  ]);

  // Left -> Right synchronized smooth scroll with 450ms lock
  useEffect(() => {
    if (!syncScroll || translationViewMode !== 'split' || !activePaperId) return;
    if (Date.now() < syncLockUntilRef.current) return;
    syncLockUntilRef.current = Date.now() + 450;
    translationPaneRef.current?.scrollToPage(currentPage, true);
  }, [currentPage, syncScroll, translationViewMode, activePaperId, translationPaneRef]);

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
    [translationViewMode, setCurrentPage, currentPageRef, translationPaneRef, pdfRef]
  );

  const handleJumpToTocItem = useCallback(
    (item: TocItem) => {
      const page = item.pdf_page;
      const bbox = item.bbox ?? undefined;
      if (translationViewMode === 'split' && syncScroll) {
        syncLockUntilRef.current = Date.now() + 1200;
      }
      setCurrentPage(page);
      currentPageRef.current = page;

      if (translationViewMode === 'only') {
        translationPaneRef.current?.scrollToBlock(
          page,
          item.source_block_id,
          item.bbox ?? null,
          true
        );
        return;
      }

      if (bbox) {
        pdfRef.current?.scrollToHighlight(page, bbox, 'top');
      } else {
        pdfRef.current?.scrollToPage(page, true);
      }

      if (translationViewMode === 'split' && syncScroll) {
        translationPaneRef.current?.scrollToBlock(
          page,
          item.source_block_id,
          item.bbox ?? null,
          true
        );
      }
    },
    [
      translationViewMode,
      syncScroll,
      setCurrentPage,
      currentPageRef,
      pdfRef,
      translationPaneRef,
    ]
  );

  const handleChangeTranslationViewMode = (nextMode: TranslationViewMode) => {
    if (nextMode === translationViewMode) return;
    const prevMode = translationViewMode;
    setTranslationViewMode(nextMode);
    if (nextMode !== 'off') {
      setHasOpenedTranslation(true);
    }
    try {
      localStorage.setItem(TRANSLATION_VIEW_KEY, nextMode);
    } catch {
      // ignore storage errors
    }

    if (nextMode === 'only') {
      updateRightCollapsed(true);
      window.setTimeout(() => {
        translationPaneRef.current?.scrollToPage(currentPageRef.current, false);
      }, 30);
      return;
    }

    if (nextMode === 'split') {
      if (activePaperId) {
        initialSplitFitPaperRef.current = activePaperId;
      }
      updateRightCollapsed(true);
      syncLockUntilRef.current = Date.now() + 700;
      // PDF 宽度缩放交由 layoutTransitionKey + usePdfScale 在同一帧平滑驱动，不再 70ms 后抢跑 setScale
      window.requestAnimationFrame(() => {
        if (prevMode === 'only') {
          pdfRef.current?.scrollToPage(currentPageRef.current, false);
        }
        if (syncScroll) {
          translationPaneRef.current?.scrollToPage(currentPageRef.current, false);
        }
      });
      return;
    }

    if (nextMode === 'off' && prevMode === 'only') {
      window.requestAnimationFrame(() => {
        pdfRef.current?.scrollToPage(currentPageRef.current, false);
      });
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
    setRateLimitNotice(null);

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
        setTranslationLoadError(formatClientError(err, '全篇翻译中断，请稍后重试'));
      }
    } finally {
      if (fullTransAbortRef.current === controller) {
        fullTransAbortRef.current = null;
      }
      if (activePaperIdRef.current === targetPaperId) {
        setIsFullTranslating(false);
        setRateLimitNotice(null);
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
    setRateLimitNotice(null);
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
    // 用户主动点击「重译」默认传 force=true，确保 code 与误判为作者/机构的元数据块都能显式放行翻译
    const forceTranslate = true;
    setRetryingBlockIds((prev) => new Set(prev).add(blockId));
    dismissBlockError(blockId);
    try {
      const updatedBlock = await retryTranslationBlockApi(
        targetPaperId,
        blockId,
        TRANSLATION_LANG,
        forceTranslate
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
      const explicitErr = (updatedBlock.error_message ?? '').trim();
      if (updatedBlock.status === 'error' || explicitErr) {
        setBlockErrors((prev) => ({
          ...prev,
          [blockId]: explicitErr || '模型未返回有效中文译文，请重试或更换模型',
        }));
      } else {
        dismissBlockError(blockId);
      }
    } catch (err) {
      if (activePaperIdRef.current === targetPaperId) {
        const msg = formatClientError(err, '翻译该段落失败');
        setBlockErrors((prev) => ({ ...prev, [blockId]: msg }));
      } else {
        setBannerError(formatClientError(err, '翻译该段落失败'));
      }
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
    const seq = ++selectBlockSeqRef.current;
    setActiveTransBlockId(block.block_id);
    const regions =
      block.source_regions && block.source_regions.length > 0
        ? block.source_regions.filter((r) => r.pdf_page >= 1 && r.bbox?.length === 4)
        : [];

    if (regions.length > 1) {
      setActiveHighlights(
        regions.map((r) => ({
          pdf_page: r.pdf_page,
          bbox: r.bbox,
          kind: block.block_type,
          source_block_id: block.block_id,
        }))
      );
      setActiveCitationId(null);
      setHighlightVersion((v) => v + 1);
      pdfRef.current?.scrollToHighlight(regions[0].pdf_page, regions[0].bbox);
      return;
    }

    if (block.bbox && block.bbox.length === 4) {
      setActiveHighlights([
        {
          pdf_page: block.pdf_page,
          bbox: block.bbox,
          kind: block.block_type,
          source_block_id: block.block_id,
        },
      ]);
      setActiveCitationId(null);
      setHighlightVersion((v) => v + 1);
      pdfRef.current?.scrollToHighlight(block.pdf_page, block.bbox);

      // Layer 2 兜底：异步通过 pdf.js 文本层定向补齐老论文跨栏/跨页第二框
      const handle = pdfRef.current;
      if (handle && block.block_type === 'text' && (block.source_text?.length ?? 0) >= 120) {
        void handle.resolveBlockHighlights(block).then((resolved) => {
          if (selectBlockSeqRef.current !== seq) return;
          if (resolved.length > 1) {
            setActiveHighlights(resolved);
          }
        });
      }
    } else if (block.pdf_page) {
      pdfRef.current?.scrollToPage(block.pdf_page, true);
    }
  };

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

  const resetSplitLeftPct = () => {
    setSplitLeftPct(50);
    try {
      localStorage.setItem(TRANSLATION_SPLIT_KEY, '50');
    } catch {
      // ignore
    }
  };

  const handleSetTransFontScale = useCallback((next: number) => {
    const clamped = Math.min(
      MAX_TRANS_FONT_SCALE,
      Math.max(MIN_TRANS_FONT_SCALE, Number(next.toFixed(2)))
    );
    setTransFontScale(clamped);
    try {
      localStorage.setItem(TRANSLATION_FONT_SCALE_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleTransFontZoomIn = useCallback(() => {
    setTransFontScale((curr) => {
      const next =
        TRANS_FONT_SCALE_STEPS.find((step) => step > curr + 0.005) ??
        MAX_TRANS_FONT_SCALE;
      try {
        localStorage.setItem(TRANSLATION_FONT_SCALE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const handleTransFontZoomOut = useCallback(() => {
    setTransFontScale((curr) => {
      let next: number = MIN_TRANS_FONT_SCALE;
      for (let i = TRANS_FONT_SCALE_STEPS.length - 1; i >= 0; i -= 1) {
        if (TRANS_FONT_SCALE_STEPS[i] < curr - 0.005) {
          next = TRANS_FONT_SCALE_STEPS[i];
          break;
        }
      }
      try {
        localStorage.setItem(TRANSLATION_FONT_SCALE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const handleResetTransFontScale = useCallback(() => {
    handleSetTransFontScale(DEFAULT_TRANS_FONT_SCALE);
  }, [handleSetTransFontScale]);

  return {
    translationViewMode,
    hasOpenedTranslation,
    splitLeftPct,
    transFontScale,
    syncScroll,
    setSyncScroll: setSyncScroll as Dispatch<SetStateAction<boolean>>,
    translation,
    translationLoadingInitial,
    translationLoadError,
    isFullTranslating,
    retryingBlockIds,
    blockErrors,
    rateLimitNotice,
    dismissBlockError,
    abortTranslationStreams,
    resetTranslationForPaper,
    handleJumpToPage,
    handleJumpToTocItem,
    handleChangeTranslationViewMode,
    handleTranslateFull,
    handleStopFull,
    handleRetryTranslationBlock,
    handleSelectTranslationBlock,
    startResizeSplit,
    resetSplitLeftPct,
    handleSetTransFontScale,
    handleTransFontZoomIn,
    handleTransFontZoomOut,
    handleResetTransFontScale,
  };
}
