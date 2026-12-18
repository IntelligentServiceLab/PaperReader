import { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import {
  Bookmark,
  Check,
  Download,
  ListTree,
  Loader2,
  MessageSquare,
  Pencil,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AnnotationItem,
  BBox,
  HighlightColor,
  PdfHighlightItem,
  ThreadItem,
  TocItem,
} from '../types/workbench';
import { getHighlightColorMeta, HIGHLIGHT_COLORS, mergeBBoxes, TEXTBOX_COLORS } from '../utils/highlights';

export type LeftTabKey = 'toc' | 'annotations' | 'threads';
type TocSubTab = 'outline' | 'thumbnails';
type AnnotationFilter = 'all' | 'ai' | 'textbox' | HighlightColor;

const LEFT_TOC_SUBTAB_KEY = 'pr_left_toc_subtab';

function readStoredTocSubTab(): TocSubTab {
  try {
    const raw = localStorage.getItem(LEFT_TOC_SUBTAB_KEY);
    if (raw === 'outline' || raw === 'thumbnails') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'outline';
}

interface LeftSidebarProps {
  collapsed: boolean;
  width: number;
  currentPage: number;
  totalPages: number;
  pdfDoc: PDFDocumentProxy | null;
  activeTab: LeftTabKey;
  onTabChange: (tab: LeftTabKey) => void;
  toc: TocItem[];
  annotations: AnnotationItem[];
  highlights: PdfHighlightItem[];
  threads: ThreadItem[];
  activeAnnotationId: string | null;
  activeHighlightId?: number | null;
  activeThreadId: string | null;
  busy: boolean;
  exportingNotes: boolean;
  onJumpToPage: (pdfPage: number) => void;
  onJumpToHighlightRect: (pdfPage: number, bbox: BBox, highlightId: number) => void;
  onOpenAnnotation: (annotationId: string) => void;
  onUpdateAnnotationNote: (annotationId: string, note: string) => Promise<void>;
  onDeleteAnnotation: (annotationId: string) => void;
  onUpdateHighlightComment: (id: number, comment: string) => Promise<void>;
  onChangeHighlightColor: (id: number, color: HighlightColor) => Promise<void>;
  onDeleteHighlight: (id: number) => Promise<void>;
  onOpenThread: (threadId: string) => void;
  onExportNotes: () => void;
}

interface PageThumbnailItemProps {
  pdfDoc: PDFDocumentProxy;
  pageNum: number;
  isCurrent: boolean;
  isVisible: boolean;
  onRegisterNode: (pageNum: number, node: HTMLButtonElement | null) => void;
  onClick: () => void;
}

function PageThumbnailItem({
  pdfDoc,
  pageNum,
  isCurrent,
  isVisible,
  onRegisterNode,
  onClick,
}: PageThumbnailItemProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderedSize, setRenderedSize] = useState<{ w: number; h: number }>({ w: 96, h: 136 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!isVisible) {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;

    pdfDoc
      .getPage(pageNum)
      .then((page) => {
        if (cancelled) return;
        const vp = page.getViewport({ scale: 0.22 });
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        setRenderedSize({ w: Math.round(vp.width), h: Math.round(vp.height) });

        const targetCanvas = canvasRef.current;
        const ctx = targetCanvas?.getContext('2d');
        if (!targetCanvas || !ctx) return;

        targetCanvas.width = Math.max(1, Math.floor(vp.width * dpr));
        targetCanvas.height = Math.max(1, Math.floor(vp.height * dpr));
        targetCanvas.style.width = '100%';
        targetCanvas.style.height = 'auto';

        renderTask = page.render({
          canvas: targetCanvas,
          canvasContext: ctx,
          viewport: vp,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        return renderTask.promise;
      })
      .catch(() => {
        // Ignore cancelled/aborted thumbnail render
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNum, isVisible]);

  return (
    <button
      ref={(node) => onRegisterNode(pageNum, node)}
      data-thumb-page={pageNum}
      type="button"
      onClick={onClick}
      className={`ios-press group flex flex-col items-center gap-1.5 p-1.5 rounded-xl border transition-all cursor-pointer ${
        isCurrent
          ? 'border-[#D97706] bg-[#FFFBEB] ring-2 ring-[#D97706]/25 shadow-xs'
          : 'border-[#E6E4DD] bg-[#FAF9F6] hover:border-[#D97706]/60 hover:bg-white'
      }`}
    >
      <div
        style={{ aspectRatio: `${renderedSize.w} / ${renderedSize.h}` }}
        className="w-full rounded-lg bg-white border border-[#E6E4DD]/80 overflow-hidden flex items-center justify-center shadow-2xs"
      >
        <canvas ref={canvasRef} className="block w-full h-auto pdf-page-canvas" />
      </div>
      <span
        className={`px-2 py-0.5 rounded-full text-[10.5px] font-mono tabular-nums font-medium ${
          isCurrent
            ? 'bg-[#D97706] text-white'
            : 'text-[#57606A] group-hover:text-[#1F2328]'
        }`}
      >
        {pageNum}
      </span>
    </button>
  );
}

type MergedNoteItem =
  | { kind: 'highlight'; page: number; item: PdfHighlightItem }
  | { kind: 'annotation'; page: number; item: AnnotationItem };

export function LeftSidebar({
  collapsed,
  width,
  currentPage,
  totalPages,
  pdfDoc,
  activeTab,
  onTabChange,
  toc,
  annotations,
  highlights,
  threads,
  activeAnnotationId,
  activeHighlightId = null,
  activeThreadId,
  busy,
  exportingNotes,
  onJumpToPage,
  onJumpToHighlightRect,
  onOpenAnnotation,
  onUpdateAnnotationNote,
  onDeleteAnnotation,
  onUpdateHighlightComment,
  onChangeHighlightColor,
  onDeleteHighlight,
  onOpenThread,
  onExportNotes,
}: LeftSidebarProps) {
  const [tocSubTab, setTocSubTab] = useState<TocSubTab>(() => readStoredTocSubTab());
  const updateTocSubTab = (next: TocSubTab) => {
    setTocSubTab(next);
    try {
      localStorage.setItem(LEFT_TOC_SUBTAB_KEY, next);
    } catch {
      // ignore storage errors
    }
  };
  const [visibleThumbs, setVisibleThumbs] = useState<Set<number>>(() => new Set([1, 2, 3, 4, 5, 6]));
  const thumbScrollRef = useRef<HTMLDivElement | null>(null);
  const thumbObserverRef = useRef<IntersectionObserver | null>(null);
  const thumbNodesRef = useRef<Map<number, HTMLButtonElement>>(new Map());

  const [annFilter, setAnnFilter] = useState<AnnotationFilter>('all');
  const [filterText, setFilterText] = useState('');

  // Inline states for AI annotations
  const [confirmDeleteAnnId, setConfirmDeleteAnnId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState('');
  const [savingNoteId, setSavingNoteId] = useState<string | null>(null);

  // Inline states for Highlights
  const [confirmDeleteHlId, setConfirmDeleteHlId] = useState<number | null>(null);
  const [editingHlId, setEditingHlId] = useState<number | null>(null);
  const [draftHlComment, setDraftHlComment] = useState('');
  const [savingHlId, setSavingHlId] = useState<number | null>(null);

  useEffect(() => {
    if (collapsed || activeTab !== 'toc' || tocSubTab !== 'thumbnails' || !pdfDoc) {
      return;
    }
    const root = thumbScrollRef.current;
    if (!root) return;

    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleThumbs((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const attr = entry.target.getAttribute('data-thumb-page');
            const pageNum = attr ? Number(attr) : NaN;
            if (!Number.isFinite(pageNum)) continue;
            if (entry.isIntersecting) {
              if (!next.has(pageNum)) {
                next.add(pageNum);
                changed = true;
              }
            } else if (next.has(pageNum)) {
              next.delete(pageNum);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: '260px 0px', threshold: 0.01 }
    );

    thumbObserverRef.current = observer;
    for (const node of thumbNodesRef.current.values()) {
      observer.observe(node);
    }

    return () => {
      observer.disconnect();
      thumbObserverRef.current = null;
    };
  }, [collapsed, activeTab, tocSubTab, pdfDoc]);

  const registerThumbNode = (pageNum: number, node: HTMLButtonElement | null) => {
    const prev = thumbNodesRef.current.get(pageNum);
    if (prev && prev !== node && thumbObserverRef.current) {
      thumbObserverRef.current.unobserve(prev);
    }
    if (node) {
      thumbNodesRef.current.set(pageNum, node);
      thumbObserverRef.current?.observe(node);
    } else {
      thumbNodesRef.current.delete(pageNum);
    }
  };

  const freeThreads = useMemo(
    () => threads.filter((t) => !t.annotation_id),
    [threads]
  );

  const totalNotesCount = highlights.length + annotations.length;

  const mergedFilteredNotes = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list: MergedNoteItem[] = [];

    if (annFilter !== 'ai') {
      for (const hl of highlights) {
        const isTextBox = hl.kind === 'textbox';
        if (annFilter === 'textbox' && !isTextBox) continue;
        if (annFilter !== 'all' && annFilter !== 'textbox' && hl.color !== annFilter) continue;
        if (q) {
          const textMatch = (hl.selected_text ?? '').toLowerCase().includes(q);
          const commentMatch = (hl.comment ?? '').toLowerCase().includes(q);
          const pageMatch = `p.${hl.pdf_page} 第${hl.pdf_page}页`.toLowerCase().includes(q);
          if (!textMatch && !commentMatch && !pageMatch) continue;
        }
        list.push({ kind: 'highlight', page: Number(hl.pdf_page) || 1, item: hl });
      }
    }

    if (annFilter === 'all' || annFilter === 'ai') {
      for (const ann of annotations) {
        if (q) {
          const textMatch = (ann.selected_text ?? '').toLowerCase().includes(q);
          const noteMatch = (ann.note ?? '').toLowerCase().includes(q);
          const titleMatch = (ann.title ?? '').toLowerCase().includes(q);
          const pageMatch = `p.${ann.pdf_page} 第${ann.pdf_page}页`.toLowerCase().includes(q);
          if (!textMatch && !noteMatch && !titleMatch && !pageMatch) continue;
        }
        list.push({ kind: 'annotation', page: Number(ann.pdf_page) || 1, item: ann });
      }
    }

    list.sort((a, b) => a.page - b.page);
    return list;
  }, [highlights, annotations, annFilter, filterText]);

  const activeTocIndex = useMemo(() => {
    let bestIdx = -1;
    for (let i = 0; i < toc.length; i += 1) {
      if (toc[i].pdf_page <= currentPage) {
        bestIdx = i;
      }
    }
    return bestIdx;
  }, [toc, currentPage]);

  if (collapsed) {
    return null;
  }

  const startEditingNote = (ann: AnnotationItem) => {
    setConfirmDeleteAnnId(null);
    setEditingNoteId(ann.annotation_id);
    setDraftNote(ann.note ?? '');
  };

  const handleSaveNote = async (annotationId: string) => {
    if (savingNoteId) return;
    setSavingNoteId(annotationId);
    try {
      await onUpdateAnnotationNote(annotationId, draftNote);
      setEditingNoteId(null);
    } finally {
      setSavingNoteId(null);
    }
  };

  const startEditingHl = (hl: PdfHighlightItem) => {
    setConfirmDeleteHlId(null);
    setEditingHlId(hl.id);
    setDraftHlComment(hl.comment ?? '');
  };

  const handleSaveHl = async (id: number) => {
    if (savingHlId) return;
    setSavingHlId(id);
    try {
      await onUpdateHighlightComment(id, draftHlComment.trim());
      setEditingHlId(null);
    } finally {
      setSavingHlId(null);
    }
  };

  const pageNumbers =
    pdfDoc && totalPages > 0
      ? Array.from({ length: totalPages }, (_, idx) => idx + 1)
      : pdfDoc
        ? Array.from({ length: pdfDoc.numPages }, (_, idx) => idx + 1)
        : [];

  return (
    <aside
      id="workbench-left-sidebar"
      style={{ width }}
      className="shrink-0 bg-white border-r border-[#E6E4DD] flex flex-col min-h-0"
    >
      {/* iOS Segmented Top Tabs */}
      <div className="p-2 border-b border-[#E6E4DD] bg-[#FAF9F6] shrink-0 space-y-2">
        <div
          role="tablist"
          aria-label="左侧栏视图"
          className="ios-segment grid grid-cols-3 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'toc'}
            onClick={() => onTabChange('toc')}
            className={`py-1.5 px-1 text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer transition-all rounded-[9px] ${
              activeTab === 'toc'
                ? 'ios-segment-active text-[#1F2328]'
                : 'text-[#57606A] hover:text-[#1F2328]'
            }`}
          >
            <ListTree className="w-3.5 h-3.5 shrink-0" />
            <span>目录</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'annotations'}
            onClick={() => onTabChange('annotations')}
            className={`py-1.5 px-1 text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer transition-all rounded-[9px] ${
              activeTab === 'annotations'
                ? 'ios-segment-active text-[#1F2328]'
                : 'text-[#57606A] hover:text-[#1F2328]'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5 shrink-0" />
            <span>批注</span>
            {totalNotesCount > 0 && (
              <span className="px-1 rounded-full bg-[#FEF3C7] text-[#92400E] text-[10px] font-mono tabular-nums">
                {totalNotesCount}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'threads'}
            onClick={() => onTabChange('threads')}
            className={`py-1.5 px-1 text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer transition-all rounded-[9px] ${
              activeTab === 'threads'
                ? 'ios-segment-active text-[#1F2328]'
                : 'text-[#57606A] hover:text-[#1F2328]'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5 shrink-0" />
            <span>全篇</span>
            {freeThreads.length > 0 && (
              <span className="px-1 rounded-full bg-[#FEF3C7] text-[#92400E] text-[10px] font-mono tabular-nums">
                {freeThreads.length}
              </span>
            )}
          </button>
        </div>

        {/* TOC Sub-tabs: 大纲 | 缩略图 */}
        {activeTab === 'toc' && (
          <div
            role="tablist"
            aria-label="目录视图"
            className="ios-segment grid grid-cols-2 p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tocSubTab === 'outline'}
              onClick={() => updateTocSubTab('outline')}
              className={`py-1 px-1 text-[11px] font-medium rounded-[8px] cursor-pointer transition-all ${
                tocSubTab === 'outline'
                  ? 'ios-segment-active text-[#1F2328]'
                  : 'text-[#57606A] hover:text-[#1F2328]'
              }`}
            >
              大纲目录
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tocSubTab === 'thumbnails'}
              onClick={() => updateTocSubTab('thumbnails')}
              className={`py-1 px-1 text-[11px] font-medium rounded-[8px] cursor-pointer transition-all ${
                tocSubTab === 'thumbnails'
                  ? 'ios-segment-active text-[#1F2328]'
                  : 'text-[#57606A] hover:text-[#1F2328]'
              }`}
            >
              页面缩略图
            </button>
          </div>
        )}
      </div>

      {/* Annotations Search + Color Filter + Export Bar */}
      {activeTab === 'annotations' && (
        <div className="px-2.5 pt-2.5 pb-2 border-b border-[#E6E4DD] bg-[#FAF9F6] space-y-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="筛选高亮、标签或页码…"
                className="ios-input w-full h-7.5 pl-7.5 pr-6 text-[12px] rounded-xl text-[#1F2328] placeholder:text-[#8C959F]"
              />
              {filterText && (
                <button
                  type="button"
                  onClick={() => setFilterText('')}
                  aria-label="清空筛选"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={(!annotations.length && !highlights.length) || exportingNotes}
              onClick={onExportNotes}
              title="将全部高亮批注与 AI 标签问答导出为 Markdown 笔记"
              className="ios-press h-7.5 px-2.5 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#FFFBEB] hover:border-[#F59E0B] disabled:opacity-45 text-[11.5px] font-medium text-[#1F2328] inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed shrink-0 transition-colors"
            >
              {exportingNotes ? (
                <Loader2 className="w-3 h-3 animate-spin text-[#D97706]" />
              ) : (
                <Download className="w-3 h-3 text-[#D97706]" />
              )}
              <span>导出笔记</span>
            </button>
          </div>

          {/* 5 Color Dots + AI 标签 + 全部 Filter Strip */}
          <div className="flex items-center justify-between gap-1 pt-0.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setAnnFilter('all')}
                className={`h-5.5 px-2 rounded-full text-[10.5px] font-medium cursor-pointer transition-colors ${
                  annFilter === 'all'
                    ? 'bg-[#1C1917] text-white'
                    : 'bg-white border border-[#E6E4DD] text-[#57606A] hover:text-[#1F2328]'
                }`}
              >
                全部
              </button>
              <button
                type="button"
                onClick={() => setAnnFilter((v) => (v === 'ai' ? 'all' : 'ai'))}
                className={`h-5.5 px-2 rounded-full text-[10.5px] font-medium cursor-pointer transition-colors ${
                  annFilter === 'ai'
                    ? 'bg-[#D97706] text-white'
                    : 'bg-white border border-[#E6E4DD] text-[#57606A] hover:text-[#B45309]'
                }`}
              >
                AI 标签
              </button>
              <button
                type="button"
                onClick={() => setAnnFilter((v) => (v === 'textbox' ? 'all' : 'textbox'))}
                className={`h-5.5 px-2 rounded-full text-[10.5px] font-medium cursor-pointer transition-colors ${
                  annFilter === 'textbox'
                    ? 'bg-[#D97706] text-white'
                    : 'bg-white border border-[#E6E4DD] text-[#57606A] hover:text-[#B45309]'
                }`}
              >
                文字框
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {HIGHLIGHT_COLORS.map((c) => {
                const selected = annFilter === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    title={`筛选${c.label}高亮`}
                    aria-label={`筛选${c.label}高亮`}
                    onClick={() => setAnnFilter((v) => (v === c.key ? 'all' : c.key))}
                    style={{ backgroundColor: c.dot }}
                    className={`w-3.5 h-3.5 rounded-full cursor-pointer transition-transform ${
                      selected
                        ? 'scale-125 ring-2 ring-[#D97706] ring-offset-1'
                        : 'border border-black/15 opacity-75 hover:opacity-100 hover:scale-110'
                    }`}
                  />
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Scrollable Tab Content */}
      <div
        ref={thumbScrollRef}
        className="flex-1 overflow-y-auto p-2.5 space-y-1.5"
      >
        {activeTab === 'toc' && tocSubTab === 'outline' && (
          <>
            {!toc.length ? (
              <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F]">
                当前论文暂无目录结构
              </div>
            ) : (
              toc.map((item, idx) => {
                const isActive = idx === activeTocIndex;
                const indent = Math.max(0, (item.level || 1) - 1) * 12;
                return (
                  <button
                    key={`${item.source_block_id ?? idx}-${item.pdf_page}`}
                    type="button"
                    onClick={() => onJumpToPage(item.pdf_page)}
                    style={{ paddingLeft: `${10 + indent}px` }}
                    className={`w-full text-left py-1.5 pr-2 rounded-lg text-[12.5px] leading-snug flex items-baseline justify-between gap-2 cursor-pointer transition-colors relative ${
                      isActive
                        ? 'bg-[#FFFBEB] text-[#92400E] font-medium'
                        : 'text-[#1F2328] hover:bg-[#F5F3EE]'
                    }`}
                  >
                    {isActive && (
                      <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-full bg-[#D97706]" />
                    )}
                    <span className="truncate">{item.title}</span>
                    <span
                      className={`text-[11px] font-mono tabular-nums shrink-0 ${
                        isActive ? 'text-[#B45309]' : 'text-[#8C959F]'
                      }`}
                    >
                      p.{item.pdf_page}
                    </span>
                  </button>
                );
              })
            )}
          </>
        )}

        {activeTab === 'toc' && tocSubTab === 'thumbnails' && (
          <>
            {!pdfDoc || !pageNumbers.length ? (
              <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F]">
                等待 PDF 页面加载…
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5 pb-4">
                {pageNumbers.map((pageNum) => (
                  <PageThumbnailItem
                    key={pageNum}
                    pdfDoc={pdfDoc}
                    pageNum={pageNum}
                    isCurrent={currentPage === pageNum}
                    isVisible={visibleThumbs.has(pageNum)}
                    onRegisterNode={registerThumbNode}
                    onClick={() => onJumpToPage(pageNum)}
                  />
                ))}
              </div>
            )}
          </>
        )}

        {activeTab === 'annotations' && (
          <>
            {totalNotesCount === 0 ? (
              <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F] leading-relaxed">
                暂无高亮与标签
                <br />
                划词选择高亮颜色或开启「框选提问」即可创建
              </div>
            ) : mergedFilteredNotes.length === 0 ? (
              <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F]">
                未找到匹配的批注内容
              </div>
            ) : (
              mergedFilteredNotes.map((entry) => {
                if (entry.kind === 'highlight') {
                  const hl = entry.item;
                  const isTextBox = hl.kind === 'textbox';
                  const meta = getHighlightColorMeta(hl.color);
                  const palette = isTextBox ? TEXTBOX_COLORS : HIGHLIGHT_COLORS;
                  const isActive = activeHighlightId === hl.id;
                  const isEditing = editingHlId === hl.id;
                  const isSaving = savingHlId === hl.id;
                  const isConfirming = confirmDeleteHlId === hl.id;

                  return (
                    <div
                      key={`hl-${hl.id}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        if (!isEditing) {
                          onJumpToHighlightRect(hl.pdf_page, mergeBBoxes(hl.rects), hl.id);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          onJumpToHighlightRect(hl.pdf_page, mergeBBoxes(hl.rects), hl.id);
                        }
                      }}
                      className={`group relative pl-3 pr-2.5 py-2.5 rounded-xl border transition-all cursor-pointer overflow-hidden ${
                        isActive
                          ? 'border-[#D97706] bg-[#FFFBEB] shadow-xs'
                          : 'border-[#E6E4DD] bg-white hover:border-[#D97706]/60 hover:bg-[#FAF9F6]'
                      }`}
                    >
                      <span
                        style={{ backgroundColor: meta.stripe }}
                        className="absolute left-0 top-0 bottom-0 w-[3.5px]"
                      />
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5">
                          <span
                            style={{ backgroundColor: meta.fillLight }}
                            className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[#1C1917] text-[10.5px] font-semibold font-mono tabular-nums"
                          >
                            P.{hl.pdf_page}
                          </span>
                          {isTextBox ? (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] text-[10px] font-medium">
                              文字框
                            </span>
                          ) : (
                            <span className="text-[10.5px] text-[#78716C]">{meta.label}</span>
                          )}
                        </div>

                        <div
                          className="flex items-center gap-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isConfirming ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteHlId(null);
                                  void onDeleteHighlight(hl.id);
                                }}
                                className="px-1.5 py-0.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[10.5px] font-medium cursor-pointer"
                              >
                                确认
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteHlId(null)}
                                className="px-1.5 py-0.5 rounded bg-[#F1EFEA] hover:bg-[#E5E7EB] text-[#57606A] text-[10.5px] cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <>
                              <div className="hidden group-hover:inline-flex items-center gap-1 mr-1">
                                {palette.map((c) => (
                                  <button
                                    key={c.key}
                                    type="button"
                                    title={c.label}
                                    onClick={() => void onChangeHighlightColor(hl.id, c.key)}
                                    style={{ backgroundColor: c.dot }}
                                    className={`w-2.5 h-2.5 rounded-full cursor-pointer ${
                                      hl.color === c.key ? 'ring-1 ring-[#1C1917]' : 'opacity-70 hover:opacity-100'
                                    }`}
                                  />
                                ))}
                              </div>
                              {!isTextBox && (
                                <button
                                  type="button"
                                  title="编辑批注笔记"
                                  onClick={() => startEditingHl(hl)}
                                  className="p-1 rounded text-[#8C959F] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#1F2328] hover:bg-[#F1EFEA] cursor-pointer transition-opacity"
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
                              )}
                              <button
                                type="button"
                                title={isTextBox ? '删除文字框' : '删除高亮'}
                                onClick={() => setConfirmDeleteHlId(hl.id)}
                                className="p-1 rounded text-[#8C959F] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#DC2626] hover:bg-[#FEE2E2] cursor-pointer transition-opacity"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      <p className="text-[12.5px] text-[#1F2328] line-clamp-2 leading-snug">
                        {hl.selected_text}
                      </p>

                      {isEditing ? (
                        <div className="mt-2 space-y-1.5" onClick={(e) => e.stopPropagation()}>
                          <textarea
                            rows={2}
                            autoFocus
                            value={draftHlComment}
                            onChange={(e) => setDraftHlComment(e.target.value)}
                            placeholder="添加高亮批注笔记…"
                            className="ios-input w-full px-2 py-1.5 text-[12px] rounded-lg resize-y"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => setEditingHlId(null)}
                              className="h-6 px-2 rounded-md border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[11px] text-[#57606A] cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => void handleSaveHl(hl.id)}
                              className="h-6 px-2 rounded-md bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              {isSaving ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Check className="w-3 h-3" />
                              )}
                              <span>保存</span>
                            </button>
                          </div>
                        </div>
                      ) : hl.comment?.trim() ? (
                        <div className="mt-1.5 px-2 py-1 rounded-lg bg-[#FAF9F6] border border-[#E6E4DD] text-[11.5px] text-[#57606A] line-clamp-2">
                          笔记：{hl.comment.trim()}
                        </div>
                      ) : null}
                    </div>
                  );
                }

                // AI Annotation card
                const ann = entry.item;
                const isActive = ann.annotation_id === activeAnnotationId;
                const isConfirming = confirmDeleteAnnId === ann.annotation_id;
                const isEditingNote = editingNoteId === ann.annotation_id;
                const isSavingNote = savingNoteId === ann.annotation_id;
                const summary = (
                  ann.selected_text ||
                  ann.title ||
                  `选区 [${ann.bbox.map((v) => Math.round(v)).join(', ')}]`
                ).trim();

                return (
                  <div
                    key={ann.annotation_id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (!isEditingNote) onOpenAnnotation(ann.annotation_id);
                    }}
                    onKeyDown={(e) => {
                      if (!isEditingNote && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        onOpenAnnotation(ann.annotation_id);
                      }
                    }}
                    className={`group relative pl-3 pr-2.5 py-2.5 rounded-xl border transition-all cursor-pointer overflow-hidden ${
                      isActive
                        ? 'border-[#F59E0B] bg-[#FFFBEB] shadow-xs'
                        : 'border-[#E6E4DD] bg-white hover:border-[#F59E0B]/70 hover:bg-[#FFFDF8]'
                    }`}
                  >
                    <span
                      className={`absolute left-0 top-0 bottom-0 w-[3.5px] ${
                        isActive ? 'bg-[#D97706]' : 'bg-[#F59E0B]/45'
                      }`}
                    />
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#92400E] text-[10.5px] font-semibold font-mono tabular-nums">
                          P.{ann.pdf_page}
                        </span>
                        <span className="text-[10.5px] text-[#B45309] font-medium">AI 标签</span>
                      </div>
                      <div
                        className="flex items-center gap-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="text-[10.5px] font-mono text-[#8C959F] mr-1">
                          #{ann.annotation_id.slice(-6)}
                        </span>
                        {isConfirming ? (
                          <div className="inline-flex items-center gap-1 ml-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setConfirmDeleteAnnId(null);
                                onDeleteAnnotation(ann.annotation_id);
                              }}
                              className="px-1.5 py-0.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[10.5px] font-medium cursor-pointer disabled:opacity-50"
                            >
                              确认
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteAnnId(null)}
                              className="px-1.5 py-0.5 rounded bg-[#F1EFEA] hover:bg-[#E5E7EB] text-[#57606A] text-[10.5px] cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              title="编辑备注"
                              onClick={() => startEditingNote(ann)}
                              className="p-1 rounded text-[#8C959F] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#1F2328] hover:bg-[#F1EFEA] cursor-pointer disabled:opacity-30 transition-opacity"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              title="删除标签"
                              onClick={() => setConfirmDeleteAnnId(ann.annotation_id)}
                              className="p-1 rounded text-[#8C959F] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#DC2626] hover:bg-[#FEE2E2] cursor-pointer disabled:opacity-30 transition-opacity"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <p className="text-[12.5px] text-[#1F2328] line-clamp-2 leading-snug">
                      {summary}
                    </p>

                    {isEditingNote ? (
                      <div
                        className="mt-2 space-y-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <textarea
                          rows={2}
                          autoFocus
                          value={draftNote}
                          onChange={(e) => setDraftNote(e.target.value)}
                          placeholder="添加标签阅读备注…"
                          className="ios-input w-full px-2 py-1.5 text-[12px] rounded-lg resize-y"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={isSavingNote}
                            onClick={() => setEditingNoteId(null)}
                            className="h-6 px-2 rounded-md border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[11px] text-[#57606A] cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={isSavingNote}
                            onClick={() => void handleSaveNote(ann.annotation_id)}
                            className="h-6 px-2 rounded-md bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            {isSavingNote ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Check className="w-3 h-3" />
                            )}
                            <span>保存</span>
                          </button>
                        </div>
                      </div>
                    ) : ann.note?.trim() ? (
                      <div className="mt-1.5 px-2 py-1 rounded-lg bg-[#FAF9F6] border border-[#E6E4DD] text-[11.5px] text-[#57606A] line-clamp-2">
                        备注：{ann.note.trim()}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </>
        )}

        {activeTab === 'threads' && (
          <>
            {!freeThreads.length ? (
              <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F] leading-relaxed">
                暂无全篇自由对话
                <br />
                可在右侧工作台直接发起全篇提问
              </div>
            ) : (
              freeThreads.map((thr) => {
                const isActive = thr.thread_id === activeThreadId && !activeAnnotationId;
                return (
                  <button
                    key={thr.thread_id}
                    type="button"
                    onClick={() => onOpenThread(thr.thread_id)}
                    className={`ios-press relative w-full text-left p-2.5 rounded-xl border transition-all cursor-pointer overflow-hidden ${
                      isActive
                        ? 'border-[#D97706] bg-[#FFFBEB] shadow-xs'
                        : 'border-[#E6E4DD] bg-white hover:border-[#D97706]/60 hover:bg-[#FAF9F6]'
                    }`}
                  >
                    {isActive && (
                      <span className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#D97706]" />
                    )}
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[10.5px] font-medium px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#92400E]">
                        全篇对话
                      </span>
                      <span className="text-[10.5px] font-mono text-[#8C959F]">
                        {thr.thread_id.slice(-6)}
                      </span>
                    </div>
                    <p className="text-[12.5px] text-[#1F2328] line-clamp-2 leading-snug">
                      {thr.title || '未命名自由对话'}
                    </p>
                  </button>
                );
              })
            )}
          </>
        )}
      </div>
    </aside>
  );
}
