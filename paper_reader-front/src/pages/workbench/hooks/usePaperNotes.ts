import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { formatClientError, isAbortError } from '../../../api/client';
import {
  appendNoteTagApi,
  createNoteTagApi,
  deleteNoteTagApi,
  fetchNoteTagsApi,
  organizeNotePreviewApi,
  updateNoteTagApi,
} from '../../../api/noteTags';
import {
  createHighlightApi,
  deleteAnnotationApi,
  deleteHighlightApi,
  fetchAnnotationsApi,
  fetchHighlightsApi,
  fetchPaperTocApi,
  fetchThreadsApi,
  updateAnnotationApi,
  updateHighlightApi,
} from '../../../api/papers';
import type { PdfWorkspaceHandle } from '../../../components/PdfWorkspace';
import type {
  AnnotationItem,
  AppendNoteTagPayload,
  BBox,
  CitationHighlight,
  CitationTarget,
  CreateNoteTagPayload,
  HighlightColor,
  NoteTagItem,
  OrganizeNotePreviewPayload,
  OrganizeNotePreviewResponse,
  PaperItem,
  PdfHighlightItem,
  PendingRegion,
  TextBoxStyle,
  ThreadItem,
  TocItem,
  UndoNoteBannerState,
  UpdateNoteTagPayload,
} from '../../../types/workbench';
import {
  DEFAULT_EXPORT_NOTES_OPTIONS,
  exportPaperNotesMarkdown,
  type ExportNotesOptions,
} from '../../../utils/exportNotes';

/** 与后端 UpdateAnnotationRequest @Size(max = 10000) 对齐的旧标签笔记长度上限。 */
export const MAX_ANNOTATION_NOTE_LENGTH = 10000;
/** 与后端 UserNoteTag 精读笔记正文上限对齐。 */
export const MAX_NOTE_TAG_CONTENT_LENGTH = 50000;

export interface SaveAssistantNoteResult {
  status: 'saved' | 'duplicate' | 'too_long' | 'error';
  message?: string;
}

interface UsePaperNotesOptions {
  activePaperId: string | null;
  activePaperIdRef: RefObject<string | null>;
  activePaper: PaperItem | null;
  pdfRef: RefObject<PdfWorkspaceHandle | null>;
  setPapers: Dispatch<SetStateAction<PaperItem[]>>;
  setBannerError: Dispatch<SetStateAction<string | null>>;
}

function sortNoteTagsList(items: NoteTagItem[]): NoteTagItem[] {
  return [...items].sort((a, b) => {
    const aHasPage = typeof a.pdf_page === 'number' && a.pdf_page >= 1;
    const bHasPage = typeof b.pdf_page === 'number' && b.pdf_page >= 1;
    if (aHasPage !== bHasPage) return aHasPage ? 1 : -1;
    if (aHasPage && bHasPage && a.pdf_page !== b.pdf_page) {
      return (a.pdf_page ?? 0) - (b.pdf_page ?? 0);
    }
    return (a.id ?? 0) - (b.id ?? 0);
  });
}

/** 论文元数据与批注数据：目录/精读笔记(MySQL)/高亮/会话列表、CRUD、AI 梳理预览、撤销与笔记导出。 */
export function usePaperNotes({
  activePaperId,
  activePaperIdRef,
  activePaper,
  pdfRef,
  setPapers,
  setBannerError,
}: UsePaperNotesOptions) {
  const [toc, setToc] = useState<TocItem[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const [noteTags, setNoteTags] = useState<NoteTagItem[]>([]);
  const [highlights, setHighlights] = useState<PdfHighlightItem[]>([]);
  const [threads, setThreads] = useState<ThreadItem[]>([]);

  const [highlightsLoading, setHighlightsLoading] = useState(false);
  const [highlightsError, setHighlightsError] = useState<string | null>(null);
  const [noteTagsLoading, setNoteTagsLoading] = useState(false);
  const [noteTagsError, setNoteTagsError] = useState<string | null>(null);

  // 分域单调请求序号 + AbortController，防范切论文/慢响应覆盖新状态
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const tocSeqRef = useRef(0);
  const tocAbortRef = useRef<AbortController | null>(null);
  const highlightsSeqRef = useRef(0);
  const highlightsAbortRef = useRef<AbortController | null>(null);
  const noteTagsSeqRef = useRef(0);
  const noteTagsAbortRef = useRef<AbortController | null>(null);

  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [activeNoteTagId, setActiveNoteTagId] = useState<number | null>(null);
  const [activeHighlightId, setActiveHighlightId] = useState<number | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [pendingRegions, setPendingRegions] = useState<PendingRegion[]>([]);

  const [bindingRegionNoteTagId, setBindingRegionNoteTagId] = useState<number | null>(null);
  const [undoNoteBanner, setUndoNoteBanner] = useState<UndoNoteBannerState | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  const [activeHighlights, setActiveHighlights] = useState<CitationHighlight[]>([]);
  const [activeCitationId, setActiveCitationId] = useState<string | null>(null);
  const [activeTransBlockId, setActiveTransBlockId] = useState<string | null>(null);
  const [highlightVersion, setHighlightVersion] = useState(0);
  const [exportingNotes, setExportingNotes] = useState(false);

  const activeAnnotation =
    annotations.find((a) => a.annotation_id === activeAnnotationId) ?? null;

  const clearUndoNoteBanner = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoNoteBanner(null);
  }, []);

  const showUndoNoteBanner = useCallback((snapshot: UndoNoteBannerState) => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
    }
    setUndoNoteBanner(snapshot);
    undoTimerRef.current = window.setTimeout(() => {
      undoTimerRef.current = null;
      setUndoNoteBanner(null);
    }, 8000);
  }, []);

  const abortAllPaperRequests = useCallback(() => {
    loadSeqRef.current += 1;
    tocSeqRef.current += 1;
    highlightsSeqRef.current += 1;
    noteTagsSeqRef.current += 1;

    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    tocAbortRef.current?.abort();
    tocAbortRef.current = null;
    highlightsAbortRef.current?.abort();
    highlightsAbortRef.current = null;
    noteTagsAbortRef.current?.abort();
    noteTagsAbortRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
      }
      abortAllPaperRequests();
    };
  }, [abortAllPaperRequests]);

  const clearCitationHighlight = useCallback(() => {
    setActiveHighlights([]);
    setActiveCitationId(null);
    setActiveTransBlockId(null);
  }, []);

  /**
   * 独立刷新目录（供解析 READY 轮询回调使用）。
   * 生命周期绑定在当前论文与工作台卸载，不受 isIngesting 翻转 cleanup 影响。
   */
  const refreshToc = useCallback(
    async (paperId: string): Promise<void> => {
      if (!paperId) return;
      tocAbortRef.current?.abort();
      const controller = new AbortController();
      tocAbortRef.current = controller;
      const tocSeq = ++tocSeqRef.current;

      try {
        const tocRes = await fetchPaperTocApi(paperId, controller.signal);
        if (
          tocSeq !== tocSeqRef.current ||
          activePaperIdRef.current !== paperId
        ) {
          return;
        }
        setToc(tocRes);
      } catch (err) {
        if (isAbortError(err)) return;
        // 静默忽略后台目录刷新失败，保留现有目录
      } finally {
        if (tocAbortRef.current === controller) {
          tocAbortRef.current = null;
        }
      }
    },
    [activePaperIdRef]
  );

  /** 独立重拉 PDF 批注（供侧栏 503/网络错误告警卡片「重新加载」按钮调用）。 */
  const reloadHighlights = useCallback(async (): Promise<void> => {
    const paperId = activePaperIdRef.current;
    if (!paperId) return;
    highlightsAbortRef.current?.abort();
    const controller = new AbortController();
    highlightsAbortRef.current = controller;
    const hlSeq = ++highlightsSeqRef.current;
    setHighlightsLoading(true);
    setHighlightsError(null);

    try {
      const hlRes = await fetchHighlightsApi(paperId, controller.signal);
      if (
        hlSeq !== highlightsSeqRef.current ||
        activePaperIdRef.current !== paperId
      ) {
        return;
      }
      setHighlights(hlRes);
      setHighlightsError(null);
    } catch (err) {
      if (isAbortError(err)) return;
      if (
        hlSeq !== highlightsSeqRef.current ||
        activePaperIdRef.current !== paperId
      ) {
        return;
      }
      setHighlightsError(formatClientError(err, '加载 PDF 批注失败，请重试'));
    } finally {
      if (highlightsAbortRef.current === controller) {
        highlightsAbortRef.current = null;
      }
      if (
        hlSeq === highlightsSeqRef.current &&
        activePaperIdRef.current === paperId
      ) {
        setHighlightsLoading(false);
      }
    }
  }, [activePaperIdRef]);

  /** 独立重拉精读笔记（供侧栏 503/网络错误告警卡片「重新加载」按钮调用）。 */
  const reloadNoteTags = useCallback(async (): Promise<void> => {
    const paperId = activePaperIdRef.current;
    if (!paperId) return;
    noteTagsAbortRef.current?.abort();
    const controller = new AbortController();
    noteTagsAbortRef.current = controller;
    const ntSeq = ++noteTagsSeqRef.current;
    setNoteTagsLoading(true);
    setNoteTagsError(null);

    try {
      const ntRes = await fetchNoteTagsApi(paperId, controller.signal);
      if (
        ntSeq !== noteTagsSeqRef.current ||
        activePaperIdRef.current !== paperId
      ) {
        return;
      }
      setNoteTags(sortNoteTagsList(ntRes));
      setNoteTagsError(null);
    } catch (err) {
      if (isAbortError(err)) return;
      if (
        ntSeq !== noteTagsSeqRef.current ||
        activePaperIdRef.current !== paperId
      ) {
        return;
      }
      setNoteTagsError(formatClientError(err, '加载精读笔记失败，请重试'));
    } finally {
      if (noteTagsAbortRef.current === controller) {
        noteTagsAbortRef.current = null;
      }
      if (
        ntSeq === noteTagsSeqRef.current &&
        activePaperIdRef.current === paperId
      ) {
        setNoteTagsLoading(false);
      }
    }
  }, [activePaperIdRef]);

  const loadPaperNotes = useCallback(
    async (paperId: string): Promise<ThreadItem[]> => {
      abortAllPaperRequests();

      const seq = loadSeqRef.current;
      const tocSeq = tocSeqRef.current;
      const hlSeq = highlightsSeqRef.current;
      const ntSeq = noteTagsSeqRef.current;

      const loadController = new AbortController();
      const tocController = new AbortController();
      const hlController = new AbortController();
      const ntController = new AbortController();

      loadAbortRef.current = loadController;
      tocAbortRef.current = tocController;
      highlightsAbortRef.current = hlController;
      noteTagsAbortRef.current = ntController;

      setHighlightsLoading(true);
      setHighlightsError(null);
      setNoteTagsLoading(true);
      setNoteTagsError(null);

      const isCurrentLoad = () =>
        seq === loadSeqRef.current && activePaperIdRef.current === paperId;

      const tocTask = fetchPaperTocApi(paperId, tocController.signal)
        .then((res) => ({ ok: true as const, data: res }))
        .catch((err) => ({ ok: false as const, err }));
      const annTask = fetchAnnotationsApi(paperId, loadController.signal)
        .then((res) => ({ ok: true as const, data: res }))
        .catch((err) => ({ ok: false as const, err }));
      const noteTagTask = fetchNoteTagsApi(paperId, ntController.signal)
        .then((res) => ({ ok: true as const, data: res }))
        .catch((err) => ({ ok: false as const, err }));
      const thrTask = fetchThreadsApi(paperId, loadController.signal)
        .then((res) => ({ ok: true as const, data: res }))
        .catch((err) => ({ ok: false as const, err }));
      const hlTask = fetchHighlightsApi(paperId, hlController.signal)
        .then((res) => ({ ok: true as const, data: res }))
        .catch((err) => ({ ok: false as const, err }));

      try {
        // 单独落位 highlights / noteTags / toc，避免某个慢请求拖延已就绪域或吞掉真实错误
        const [tocOutcome, annOutcome, ntOutcome, thrOutcome, hlOutcome] =
          await Promise.all([tocTask, annTask, noteTagTask, thrTask, hlTask]);

        if (!isCurrentLoad()) {
          return [];
        }

        if (tocSeq === tocSeqRef.current) {
          if (tocOutcome.ok) {
            setToc(tocOutcome.data);
          } else if (!isAbortError(tocOutcome.err)) {
            setToc([]);
          }
        }

        if (annOutcome.ok) {
          setAnnotations(annOutcome.data);
        } else if (!isAbortError(annOutcome.err)) {
          setAnnotations([]);
        }

        if (ntSeq === noteTagsSeqRef.current) {
          if (ntOutcome.ok) {
            setNoteTags(sortNoteTagsList(ntOutcome.data));
            setNoteTagsError(null);
          } else if (!isAbortError(ntOutcome.err)) {
            setNoteTags([]);
            setNoteTagsError(
              formatClientError(ntOutcome.err, '加载精读笔记失败，请重试')
            );
          }
        }

        if (hlSeq === highlightsSeqRef.current) {
          if (hlOutcome.ok) {
            setHighlights(hlOutcome.data);
            setHighlightsError(null);
          } else if (!isAbortError(hlOutcome.err)) {
            setHighlights([]);
            setHighlightsError(
              formatClientError(hlOutcome.err, '加载 PDF 批注失败，请重试')
            );
          }
        }

        if (thrOutcome.ok) {
          setThreads(thrOutcome.data);
          return thrOutcome.data;
        }
        if (!isAbortError(thrOutcome.err)) {
          setThreads([]);
        }
        return [];
      } finally {
        if (loadAbortRef.current === loadController) loadAbortRef.current = null;
        if (tocAbortRef.current === tocController) tocAbortRef.current = null;
        if (highlightsAbortRef.current === hlController) highlightsAbortRef.current = null;
        if (noteTagsAbortRef.current === ntController) noteTagsAbortRef.current = null;

        if (
          hlSeq === highlightsSeqRef.current &&
          activePaperIdRef.current === paperId
        ) {
          setHighlightsLoading(false);
        }
        if (
          ntSeq === noteTagsSeqRef.current &&
          activePaperIdRef.current === paperId
        ) {
          setNoteTagsLoading(false);
        }
      }
    },
    [abortAllPaperRequests, activePaperIdRef]
  );

  const resetPaperNotes = useCallback(() => {
    abortAllPaperRequests();
    setActiveAnnotationId(null);
    setActiveNoteTagId(null);
    setActiveHighlightId(null);
    setActiveThreadId(null);
    setPendingRegions([]);
    setBindingRegionNoteTagId(null);
    clearUndoNoteBanner();
    clearCitationHighlight();
    setToc([]);
    setAnnotations([]);
    setThreads([]);
    setHighlights([]);
    setNoteTags([]);
    setHighlightsLoading(false);
    setHighlightsError(null);
    setNoteTagsLoading(false);
    setNoteTagsError(null);
  }, [abortAllPaperRequests, clearCitationHighlight, clearUndoNoteBanner]);

  const syncPaperNoteCount = useCallback(
    (delta: number) => {
      if (!activePaperId) return;
      setPapers((prev) =>
        prev.map((p) =>
          p.paper_id === activePaperId
            ? { ...p, annotation_count: Math.max(0, (p.annotation_count ?? 0) + delta) }
            : p
        )
      );
    },
    [activePaperId, setPapers]
  );

  // ---- MySQL 原生精读笔记 CRUD ----

  const createNoteTag = useCallback(
    async (payload: CreateNoteTagPayload): Promise<NoteTagItem> => {
      if (!activePaperId) {
        throw new Error('当前未选中论文');
      }
      setBannerError(null);
      try {
        const created = await createNoteTagApi(activePaperId, payload);
        setNoteTags((prev) => sortNoteTagsList([...prev, created]));
        setActiveNoteTagId(created.id);
        syncPaperNoteCount(1);
        return created;
      } catch (err) {
        setBannerError(formatClientError(err, '创建精读笔记失败'));
        throw err;
      }
    },
    [activePaperId, setBannerError, syncPaperNoteCount]
  );

  const updateNoteTag = useCallback(
    async (
      id: number,
      payload: UpdateNoteTagPayload,
      options?: { recordUndo?: boolean }
    ): Promise<NoteTagItem> => {
      setBannerError(null);
      const previous = options?.recordUndo
        ? noteTags.find((t) => t.id === id) ?? null
        : null;
      try {
        const updated = await updateNoteTagApi(id, payload);
        setNoteTags((prev) =>
          sortNoteTagsList(prev.map((t) => (t.id === id ? updated : t)))
        );
        if (previous) {
          showUndoNoteBanner({
            noteTagId: id,
            title: updated.title,
            previousTitle: previous.title,
            previousContentMd: previous.content_md,
          });
        }
        return updated;
      } catch (err) {
        setBannerError(formatClientError(err, '更新精读笔记失败'));
        throw err;
      }
    },
    [noteTags, setBannerError, showUndoNoteBanner]
  );

  const appendNoteTag = useCallback(
    async (id: number, payload: AppendNoteTagPayload): Promise<NoteTagItem> => {
      setBannerError(null);
      try {
        const updated = await appendNoteTagApi(id, payload);
        setNoteTags((prev) =>
          sortNoteTagsList(prev.map((t) => (t.id === id ? updated : t)))
        );
        setActiveNoteTagId(id);
        return updated;
      } catch (err) {
        setBannerError(formatClientError(err, '追加精读笔记失败'));
        throw err;
      }
    },
    [setBannerError]
  );

  const deleteNoteTag = useCallback(
    async (id: number): Promise<void> => {
      setBannerError(null);
      try {
        await deleteNoteTagApi(id);
        setNoteTags((prev) => prev.filter((t) => t.id !== id));
        if (activeNoteTagId === id) {
          setActiveNoteTagId(null);
        }
        if (bindingRegionNoteTagId === id) {
          setBindingRegionNoteTagId(null);
        }
        if (undoNoteBanner?.noteTagId === id) {
          clearUndoNoteBanner();
        }
        syncPaperNoteCount(-1);
      } catch (err) {
        setBannerError(formatClientError(err, '删除精读笔记失败'));
        throw err;
      }
    },
    [
      activeNoteTagId,
      bindingRegionNoteTagId,
      clearUndoNoteBanner,
      setBannerError,
      syncPaperNoteCount,
      undoNoteBanner,
    ]
  );

  const organizeNotePreview = useCallback(
    async (
      payload: OrganizeNotePreviewPayload,
      signal?: AbortSignal
    ): Promise<OrganizeNotePreviewResponse> => {
      if (!activePaperId) {
        throw new Error('当前未选中论文');
      }
      return organizeNotePreviewApi(activePaperId, payload, signal);
    },
    [activePaperId]
  );

  const undoLastNoteOverwrite = useCallback(async () => {
    if (!undoNoteBanner) return;
    const snap = undoNoteBanner;
    clearUndoNoteBanner();
    try {
      await updateNoteTag(snap.noteTagId, {
        title: snap.previousTitle,
        content_md: snap.previousContentMd,
      });
    } catch {
      // 错误提示已由 updateNoteTag 设置
    }
  }, [clearUndoNoteBanner, undoNoteBanner, updateNoteTag]);

  const handleJumpToNoteTag = useCallback(
    (noteTag: NoteTagItem) => {
      setActiveNoteTagId(noteTag.id);
      if (noteTag.pdf_page && noteTag.pdf_page >= 1) {
        pdfRef.current?.scrollToHighlight(
          noteTag.pdf_page,
          noteTag.bbox ?? undefined
        );
      }
    },
    [pdfRef]
  );

  const moveNotePin = useCallback(
    async (id: number, pdfPage: number, pinBBox: BBox): Promise<void> => {
      setBannerError(null);
      let snapshot: NoteTagItem | null = null;
      setNoteTags((prev) =>
        sortNoteTagsList(
          prev.map((t) => {
            if (t.id !== id) return t;
            snapshot = t;
            return { ...t, pdf_page: pdfPage, bbox: pinBBox };
          })
        )
      );
      try {
        const updated = await updateNoteTagApi(id, { pdf_page: pdfPage, bbox: pinBBox });
        setNoteTags((prev) =>
          sortNoteTagsList(prev.map((t) => (t.id === id ? updated : t)))
        );
      } catch (err) {
        if (snapshot) {
          const rollback = snapshot;
          setNoteTags((prev) =>
            sortNoteTagsList(prev.map((t) => (t.id === id ? rollback : t)))
          );
        }
        setBannerError(formatClientError(err, '移动笔记图钉失败'));
      }
    },
    [setBannerError]
  );

  const unpinNoteTag = useCallback(
    async (id: number): Promise<void> => {
      setBannerError(null);
      let snapshot: NoteTagItem | null = null;
      setNoteTags((prev) =>
        sortNoteTagsList(
          prev.map((t) => {
            if (t.id !== id) return t;
            snapshot = t;
            return { ...t, pdf_page: null, bbox: null };
          })
        )
      );
      try {
        const updated = await updateNoteTagApi(id, { clear_region: true });
        setNoteTags((prev) =>
          sortNoteTagsList(prev.map((t) => (t.id === id ? updated : t)))
        );
      } catch (err) {
        if (snapshot) {
          const rollback = snapshot;
          setNoteTags((prev) =>
            sortNoteTagsList(prev.map((t) => (t.id === id ? rollback : t)))
          );
        }
        setBannerError(formatClientError(err, '取下笔记图钉失败'));
        throw err;
      }
    },
    [setBannerError]
  );

  // ---- 历史旧标签兼容 ----

  const handleUpdateAnnotation = async (
    annotationId: string,
    patch: { title?: string; note?: string }
  ) => {
    setBannerError(null);
    try {
      await updateAnnotationApi(annotationId, patch);
      setAnnotations((prev) =>
        prev.map((a) => (a.annotation_id === annotationId ? { ...a, ...patch } : a))
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '保存标签笔记失败');
      throw err;
    }
  };

  const handleUpdateAnnotationNote = async (annotationId: string, note: string) => {
    await handleUpdateAnnotation(annotationId, { note });
  };

  const deleteAnnotation = async (annotationId: string): Promise<boolean> => {
    setBannerError(null);
    try {
      await deleteAnnotationApi(annotationId);
      setAnnotations((prev) => prev.filter((a) => a.annotation_id !== annotationId));
      if (activeAnnotationId === annotationId) {
        setActiveAnnotationId(null);
        setActiveThreadId(null);
        setPendingRegions([]);
        clearCitationHighlight();
        return true;
      }
      return false;
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '删除文档标签失败');
      return false;
    }
  };

  const handleAppendAnnotationNote = async (
    annotationId: string,
    content: string
  ): Promise<SaveAssistantNoteResult> => {
    const trimmedContent = content.trim();
    if (!trimmedContent) {
      return { status: 'error', message: '回复内容为空' };
    }
    const target = annotations.find((a) => a.annotation_id === annotationId);
    const existingNote = (target?.note ?? '').trim();
    if (existingNote && existingNote.includes(trimmedContent)) {
      return { status: 'duplicate' };
    }
    const nextNote = existingNote
      ? `${existingNote}\n\n---\n\n${trimmedContent}`
      : trimmedContent;
    if (nextNote.length > MAX_ANNOTATION_NOTE_LENGTH) {
      const msg = '该标签笔记已接近 10,000 字上限，请精简后再保存或先复制';
      setBannerError(msg);
      return { status: 'too_long', message: msg };
    }
    try {
      await handleUpdateAnnotationNote(annotationId, nextNote);
      return { status: 'saved' };
    } catch {
      return { status: 'error' };
    }
  };

  const handleExportNotes = async (
    options: ExportNotesOptions = DEFAULT_EXPORT_NOTES_OPTIONS
  ) => {
    if (!activePaper || exportingNotes) return;
    if (!noteTags.length && !highlights.length && !(options.includeAiChats && threads.length)) {
      return;
    }
    setExportingNotes(true);
    setBannerError(null);
    try {
      await exportPaperNotesMarkdown(activePaper, noteTags, highlights, options, threads);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '导出笔记失败');
    } finally {
      setExportingNotes(false);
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
    style?: TextBoxStyle | null;
  }): Promise<PdfHighlightItem | null> => {
    if (!activePaperId) return null;
    setBannerError(null);
    try {
      const created = await createHighlightApi(activePaperId, {
        kind: 'textbox',
        ...payload,
      });
      setHighlights((prev) => [...prev, created]);
      setActiveHighlightId(created.id);
      return created;
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '创建文字框批注失败');
      return null;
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
      style?: TextBoxStyle | null;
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
  }, [activeHighlights, pdfRef]);

  return {
    toc,
    setToc: setToc as Dispatch<SetStateAction<TocItem[]>>,
    annotations,
    setAnnotations: setAnnotations as Dispatch<SetStateAction<AnnotationItem[]>>,
    noteTags,
    setNoteTags: setNoteTags as Dispatch<SetStateAction<NoteTagItem[]>>,
    highlights,
    setHighlights: setHighlights as Dispatch<SetStateAction<PdfHighlightItem[]>>,
    highlightsLoading,
    highlightsError,
    noteTagsLoading,
    noteTagsError,
    threads,
    setThreads: setThreads as Dispatch<SetStateAction<ThreadItem[]>>,
    activeAnnotation,
    activeAnnotationId,
    setActiveAnnotationId: setActiveAnnotationId as Dispatch<SetStateAction<string | null>>,
    activeNoteTagId,
    setActiveNoteTagId: setActiveNoteTagId as Dispatch<SetStateAction<number | null>>,
    activeHighlightId,
    setActiveHighlightId: setActiveHighlightId as Dispatch<SetStateAction<number | null>>,
    activeThreadId,
    setActiveThreadId: setActiveThreadId as Dispatch<SetStateAction<string | null>>,
    pendingRegions,
    setPendingRegions: setPendingRegions as Dispatch<SetStateAction<PendingRegion[]>>,
    bindingRegionNoteTagId,
    setBindingRegionNoteTagId: setBindingRegionNoteTagId as Dispatch<SetStateAction<number | null>>,
    undoNoteBanner,
    clearUndoNoteBanner,
    undoLastNoteOverwrite,
    activeHighlights,
    setActiveHighlights: setActiveHighlights as Dispatch<SetStateAction<CitationHighlight[]>>,
    activeCitationId,
    setActiveCitationId: setActiveCitationId as Dispatch<SetStateAction<string | null>>,
    activeTransBlockId,
    setActiveTransBlockId: setActiveTransBlockId as Dispatch<SetStateAction<string | null>>,
    highlightVersion,
    setHighlightVersion: setHighlightVersion as Dispatch<SetStateAction<number>>,
    exportingNotes,
    clearCitationHighlight,
    loadPaperNotes,
    resetPaperNotes,
    refreshToc,
    reloadHighlights,
    reloadNoteTags,
    createNoteTag,
    updateNoteTag,
    moveNotePin,
    unpinNoteTag,
    appendNoteTag,
    deleteNoteTag,
    organizeNotePreview,
    handleJumpToNoteTag,
    handleUpdateAnnotation,
    handleUpdateAnnotationNote,
    handleAppendAnnotationNote,
    deleteAnnotation,
    handleExportNotes,
    handleCreateHighlight,
    handleCreateTextBox,
    handleUpdateHighlight,
    handleDeleteHighlight,
    handleJumpToHighlightRect,
    handleCitationClick,
    handleFocusCitation,
  };
}
