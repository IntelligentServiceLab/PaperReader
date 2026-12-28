import {
  useCallback,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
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
  BBox,
  CitationHighlight,
  CitationTarget,
  HighlightColor,
  PaperItem,
  PdfHighlightItem,
  PendingRegion,
  TextBoxStyle,
  ThreadItem,
  TocItem,
} from '../../../types/workbench';
import {
  DEFAULT_EXPORT_NOTES_OPTIONS,
  exportPaperNotesMarkdown,
  type ExportNotesOptions,
} from '../../../utils/exportNotes';

/** 与后端 UpdateAnnotationRequest @Size(max = 10000) 对齐的标签笔记长度上限。 */
export const MAX_ANNOTATION_NOTE_LENGTH = 10000;

export interface SaveAssistantNoteResult {
  status: 'saved' | 'duplicate' | 'too_long' | 'error';
  message?: string;
}

interface UsePaperNotesOptions {
  activePaperId: string | null;
  activePaper: PaperItem | null;
  pdfRef: RefObject<PdfWorkspaceHandle | null>;
  setPapers: Dispatch<SetStateAction<PaperItem[]>>;
  setBannerError: Dispatch<SetStateAction<string | null>>;
}

/** 论文元数据与批注数据：目录/批注/高亮/会话列表、高亮与 AI 标签 CRUD、引用回指与笔记导出。 */
export function usePaperNotes({
  activePaperId,
  activePaper,
  pdfRef,
  setPapers,
  setBannerError,
}: UsePaperNotesOptions) {
  const [toc, setToc] = useState<TocItem[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const [highlights, setHighlights] = useState<PdfHighlightItem[]>([]);
  const [threads, setThreads] = useState<ThreadItem[]>([]);

  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);
  const [activeHighlightId, setActiveHighlightId] = useState<number | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [pendingRegion, setPendingRegion] = useState<PendingRegion | null>(null);

  const [activeHighlights, setActiveHighlights] = useState<CitationHighlight[]>([]);
  const [activeCitationId, setActiveCitationId] = useState<string | null>(null);
  const [activeTransBlockId, setActiveTransBlockId] = useState<string | null>(null);
  const [highlightVersion, setHighlightVersion] = useState(0);
  const [exportingNotes, setExportingNotes] = useState(false);

  const activeAnnotation =
    annotations.find((a) => a.annotation_id === activeAnnotationId) ?? null;

  const clearCitationHighlight = useCallback(() => {
    setActiveHighlights([]);
    setActiveCitationId(null);
    setActiveTransBlockId(null);
  }, []);

  const loadPaperNotes = useCallback(async (paperId: string) => {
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
  }, []);

  const resetPaperNotes = useCallback(() => {
    setActiveAnnotationId(null);
    setActiveHighlightId(null);
    setActiveThreadId(null);
    setPendingRegion(null);
    clearCitationHighlight();
    setHighlights([]);
  }, [clearCitationHighlight]);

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

  /**
   * 删除 AI 标签并同步关闭激活态；返回 true 表示被删标签正是当前激活标签，
   * 调用方据此清理会话消息（与标签强关联的对话状态）。
   */
  const deleteAnnotation = async (annotationId: string): Promise<boolean> => {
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
        clearCitationHighlight();
        return true;
      }
      return false;
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '删除文档标签失败');
      return false;
    }
  };

  /**
   * 安全追加 AI 回复到选区标签的 note 字段：
   * - 原笔记非空时以 `\n\n---\n\n` 分隔追加，绝不覆盖手写笔记；
   * - 防重复追加检测；
   * - 对齐后端 @Size(max = 10000) 执行前端长度护栏，避免无意义 400 报错。
   */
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
    if (!activePaper || (!annotations.length && !highlights.length) || exportingNotes) return;
    setExportingNotes(true);
    setBannerError(null);
    try {
      await exportPaperNotesMarkdown(activePaper, annotations, highlights, options);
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
    highlights,
    setHighlights: setHighlights as Dispatch<SetStateAction<PdfHighlightItem[]>>,
    threads,
    setThreads: setThreads as Dispatch<SetStateAction<ThreadItem[]>>,
    activeAnnotation,
    activeAnnotationId,
    setActiveAnnotationId: setActiveAnnotationId as Dispatch<SetStateAction<string | null>>,
    activeHighlightId,
    setActiveHighlightId: setActiveHighlightId as Dispatch<SetStateAction<number | null>>,
    activeThreadId,
    setActiveThreadId: setActiveThreadId as Dispatch<SetStateAction<string | null>>,
    pendingRegion,
    setPendingRegion: setPendingRegion as Dispatch<SetStateAction<PendingRegion | null>>,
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
