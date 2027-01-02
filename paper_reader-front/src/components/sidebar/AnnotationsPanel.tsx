import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Loader2,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type {
  BBox,
  HighlightColor,
  NoteTagItem,
  PdfHighlightItem,
  ThreadItem,
} from '../../types/workbench';
import {
  isCommentedHighlight,
  isGlobalNoteTag,
  isPlainHighlight,
  isTextBoxHighlight,
} from '../../utils/exportNotes';
import {
  getHighlightColorMeta,
  HIGHLIGHT_COLORS,
  mergeBBoxes,
  TEXTBOX_COLORS,
} from '../../utils/highlights';
import { MarkdownContent } from '../MarkdownContent';
import type { NoteEditorSavePayload, NoteEditorTarget } from './NoteEditorModal';
import type { AnnotationSubFilter, NotesSubTab, NoteTagSubFilter } from './types';

interface AnnotationsPanelProps {
  notesSubTab: NotesSubTab;
  noteTags: NoteTagItem[];
  noteTagsLoading?: boolean;
  noteTagsError?: string | null;
  onReloadNoteTags?: () => void;
  highlights: PdfHighlightItem[];
  highlightsLoading?: boolean;
  highlightsError?: string | null;
  onReloadHighlights?: () => void;
  threads: ThreadItem[];
  plainHighlightsCount: number;
  activeNoteTagId: number | null;
  activeHighlightId?: number | null;
  busy: boolean;
  annFilter: AnnotationSubFilter;
  onAnnFilterChange: (next: AnnotationSubFilter) => void;
  noteFilter: NoteTagSubFilter;
  onNoteFilterChange: (next: NoteTagSubFilter) => void;
  filterText: string;
  onJumpToHighlightRect: (pdfPage: number, bbox: BBox, highlightId: number) => void;
  onJumpToNoteTag: (noteTag: NoteTagItem) => void;
  onOpenEditor: (
    target: NoteEditorTarget,
    onSave: (t: NoteEditorTarget, p: NoteEditorSavePayload) => Promise<void>
  ) => void;
  onCreateGlobalNote: () => void;
  onUpdateNoteTag: (
    id: number,
    patch: { title?: string; content_md?: string; clear_region?: boolean }
  ) => Promise<unknown>;
  onUnpinNoteTag: (id: number) => Promise<void>;
  onDeleteNoteTag: (id: number) => Promise<void>;
  onStartPlaceNotePin: (noteTag: NoteTagItem) => void;
  onOpenSourceThread: (threadId: string) => void;
  onUpdateHighlightContent: (
    id: number,
    patch: { selected_text?: string; comment?: string }
  ) => Promise<void>;
  onChangeHighlightColor: (id: number, color: HighlightColor) => Promise<void>;
  onDeleteHighlight: (id: number) => Promise<void>;
}

export function AnnotationsPanel({
  notesSubTab,
  noteTags,
  noteTagsLoading = false,
  noteTagsError = null,
  onReloadNoteTags,
  highlights,
  highlightsLoading = false,
  highlightsError = null,
  onReloadHighlights,
  threads,
  plainHighlightsCount,
  activeNoteTagId,
  activeHighlightId = null,
  busy,
  annFilter,
  onAnnFilterChange,
  noteFilter,
  onNoteFilterChange,
  filterText,
  onJumpToHighlightRect,
  onJumpToNoteTag,
  onOpenEditor,
  onCreateGlobalNote,
  onUpdateNoteTag,
  onUnpinNoteTag,
  onDeleteNoteTag,
  onStartPlaceNotePin,
  onOpenSourceThread,
  onUpdateHighlightContent,
  onChangeHighlightColor,
  onDeleteHighlight,
}: AnnotationsPanelProps) {
  const [confirmDeleteTagId, setConfirmDeleteTagId] = useState<number | null>(null);
  const [confirmDeleteHlId, setConfirmDeleteHlId] = useState<number | null>(null);
  const cardRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const existingThreadIds = useMemo(
    () => new Set(threads.map((t) => t.thread_id)),
    [threads]
  );

  useEffect(() => {
    if (notesSubTab !== 'notes' || activeNoteTagId == null) return;
    const el = cardRefs.current.get(activeNoteTagId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [notesSubTab, activeNoteTagId]);

  const filteredHighlights = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list: PdfHighlightItem[] = [];
    for (const hl of highlights) {
      if (annFilter === 'commented' && !isCommentedHighlight(hl)) continue;
      if (annFilter === 'highlight_only' && !isPlainHighlight(hl)) continue;
      if (annFilter === 'textbox' && !isTextBoxHighlight(hl)) continue;
      if (
        annFilter !== 'all' &&
        annFilter !== 'commented' &&
        annFilter !== 'highlight_only' &&
        annFilter !== 'textbox' &&
        hl.color !== annFilter
      ) {
        continue;
      }
      if (q) {
        const textMatch = (hl.selected_text ?? '').toLowerCase().includes(q);
        const commentMatch = (hl.comment ?? '').toLowerCase().includes(q);
        const pageMatch = `p.${hl.pdf_page} 第${hl.pdf_page}页`.toLowerCase().includes(q);
        if (!textMatch && !commentMatch && !pageMatch) continue;
      }
      list.push(hl);
    }
    list.sort((a, b) => (Number(a.pdf_page) || 1) - (Number(b.pdf_page) || 1));
    return list;
  }, [highlights, annFilter, filterText]);

  const filteredNoteTags = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list: NoteTagItem[] = [];
    for (const tag of noteTags) {
      const isGlobal = isGlobalNoteTag(tag);
      const hasChatSource = (tag.source_refs ?? []).some((r) => Boolean(r?.thread_id));
      if (noteFilter === 'pinned' && isGlobal) continue;
      if (noteFilter === 'global' && !isGlobal) continue;
      if (noteFilter === 'from_chat' && !hasChatSource) continue;
      if (q) {
        const textMatch = (tag.selected_text ?? '').toLowerCase().includes(q);
        const noteMatch = (tag.content_md ?? '').toLowerCase().includes(q);
        const titleMatch = (tag.title ?? '').toLowerCase().includes(q);
        const pageMatch = tag.pdf_page
          ? `p.${tag.pdf_page} 第${tag.pdf_page}页`.toLowerCase().includes(q)
          : '全篇主题'.includes(q);
        if (!textMatch && !noteMatch && !titleMatch && !pageMatch) continue;
      }
      list.push(tag);
    }
    list.sort((a, b) => {
      const pa = isGlobalNoteTag(a) ? 0 : Number(a.pdf_page) || 1;
      const pb = isGlobalNoteTag(b) ? 0 : Number(b.pdf_page) || 1;
      return pa !== pb ? pa - pb : a.id - b.id;
    });
    return list;
  }, [noteTags, noteFilter, filterText]);

  const startEditingNoteTag = (tag: NoteTagItem) => {
    setConfirmDeleteTagId(null);
    const hasPin = !isGlobalNoteTag(tag);
    onOpenEditor(
      {
        kind: 'note_tag',
        id: tag.id,
        page: hasPin ? tag.pdf_page : null,
        modalTitle: '编辑精读笔记',
        badgeText: '精读笔记',
        metaText: `#${tag.id}`,
        allowClearRegion: hasPin,
        initialTitle: tag.title,
        titlePlaceholder: '输入精读笔记标题…',
        titleRequired: true,
        titleMaxLength: 255,
        initialValue: tag.content_md ?? '',
        placeholder: '在此记录你的精读总结、推导或疑问（支持 Markdown 与 $LaTeX$ 公式）…',
      },
      async (target, payload) => {
        const patch: { title?: string; content_md?: string; clear_region?: boolean } = {};
        if (payload.titleChanged) patch.title = payload.title;
        if (payload.noteChanged) patch.content_md = payload.note;
        if (payload.clearRegion) patch.clear_region = true;
        if (Object.keys(patch).length === 0) return;
        await onUpdateNoteTag(Number(target.id), patch);
      }
    );
  };

  const startEditingHl = (hl: PdfHighlightItem) => {
    setConfirmDeleteHlId(null);
    const meta = getHighlightColorMeta(hl.color);
    onOpenEditor(
      {
        kind: 'highlight',
        id: hl.id,
        page: Number(hl.pdf_page) || 1,
        modalTitle: '编辑高亮批注',
        badgeText: meta.label,
        badgeBg: meta.fillLight,
        badgeColor: '#1C1917',
        initialTitle: (hl.selected_text ?? '').trim(),
        titlePlaceholder: '输入高亮摘录…',
        titleRequired: true,
        initialValue: hl.comment ?? '',
        placeholder: '在此记录对该处原文的批注说明（支持 Markdown 与 $LaTeX$ 公式）…',
      },
      async (target, payload) => {
        const patch: { selected_text?: string; comment?: string } = {};
        if (payload.titleChanged) patch.selected_text = payload.title;
        if (payload.noteChanged) patch.comment = payload.note.trim();
        if (Object.keys(patch).length === 0) return;
        await onUpdateHighlightContent(Number(target.id), patch);
      }
    );
  };

  const handleNoteMarkdownClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLElement && e.target.closest('a')) {
      e.stopPropagation();
    }
  };

  // ==================== 子视图 1：批注（高亮 / 文字框） ====================
  if (notesSubTab === 'annotations') {
    if (highlightsLoading && highlights.length === 0) {
      return (
        <div
          role="status"
          aria-live="polite"
          className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center space-y-2"
        >
          <Loader2 className="w-4 h-4 text-[#D97706] animate-spin mx-auto" />
          <div className="text-[12px] text-[#57606A]">正在加载 PDF 批注…</div>
        </div>
      );
    }

    if (highlightsError && highlights.length === 0) {
      return (
        <div
          role="alert"
          className="mt-4 p-4 rounded-xl border border-[#FECACA] bg-[#FEF2F2] text-center space-y-2.5"
        >
          <div className="w-8 h-8 rounded-lg bg-white border border-[#FECACA] flex items-center justify-center text-[#DC2626] mx-auto">
            <AlertCircle className="w-4 h-4" />
          </div>
          <div className="space-y-1">
            <div className="text-[12.5px] font-semibold text-[#B91C1C]">
              PDF 批注加载失败
            </div>
            <p className="text-[11.5px] text-[#B91C1C]/90 leading-relaxed break-words">
              {highlightsError}
            </p>
          </div>
          {onReloadHighlights && (
            <button
              type="button"
              disabled={highlightsLoading}
              onClick={onReloadHighlights}
              className="ios-press h-7.5 px-3 rounded-xl border border-[#FECACA] bg-white hover:bg-[#FEF2F2] disabled:opacity-50 text-[11.5px] font-medium text-[#B91C1C] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <RotateCcw className={`w-3 h-3 ${highlightsLoading ? 'animate-spin' : ''}`} />
              <span>重新加载</span>
            </button>
          )}
        </div>
      );
    }

    if (highlights.length === 0) {
      return (
        <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center space-y-2">
          <div className="text-[12px] text-[#8C959F] leading-relaxed">
            暂无 PDF 批注
            <br />
            划选正文即可多色高亮或写批注，也可使用顶部「文字框」工具
          </div>
        </div>
      );
    }

    const highlightsErrorBanner = highlightsError ? (
      <div
        role="alert"
        className="mb-1.5 px-2.5 py-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <AlertCircle className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />
          <span className="text-[11px] text-[#B91C1C] truncate" title={highlightsError}>
            刷新失败：{highlightsError}
          </span>
        </div>
        {onReloadHighlights && (
          <button
            type="button"
            disabled={highlightsLoading}
            onClick={onReloadHighlights}
            className="ios-press shrink-0 px-2 py-0.5 rounded-lg border border-[#FECACA] bg-white hover:bg-[#FEF2F2] text-[10.5px] font-medium text-[#B91C1C] cursor-pointer"
          >
            重新加载
          </button>
        )}
      </div>
    ) : null;

    if (filteredHighlights.length === 0) {
      return (
        <>
          {highlightsErrorBanner}
          <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center space-y-2.5">
            <div className="text-[12px] text-[#57606A] leading-relaxed">
              当前筛选下暂无批注
              {annFilter === 'commented' && plainHighlightsCount > 0 && (
                <>
                  <br />
                  另有 {plainHighlightsCount} 条纯高亮
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {annFilter === 'commented' && plainHighlightsCount > 0 && (
                <button
                  type="button"
                  onClick={() => onAnnFilterChange('highlight_only')}
                  className="ios-press h-6.5 px-2.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7] text-[11px] font-medium text-[#92400E] cursor-pointer transition-colors"
                >
                  查看纯高亮
                </button>
              )}
              {annFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => onAnnFilterChange('all')}
                  className="ios-press h-6.5 px-2.5 rounded-full border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] text-[11px] font-medium text-[#1F2328] cursor-pointer transition-colors"
                >
                  查看全部批注
                </button>
              )}
            </div>
          </div>
        </>
      );
    }

    return (
      <>
        {highlightsErrorBanner}
        {filteredHighlights.map((hl) => {
          const isTextBox = isTextBoxHighlight(hl);
          const isPlain = isPlainHighlight(hl);
          const meta = getHighlightColorMeta(hl.color);
          const palette = isTextBox ? TEXTBOX_COLORS : HIGHLIGHT_COLORS;
          const isActive = activeHighlightId === hl.id;
          const isConfirming = confirmDeleteHlId === hl.id;

          return (
            <div
              key={`hl-${hl.id}`}
              role="button"
              tabIndex={0}
              onClick={() => {
                onJumpToHighlightRect(hl.pdf_page, mergeBBoxes(hl.rects), hl.id);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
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
                    <>
                      <span className="text-[10.5px] text-[#78716C]">{meta.label}</span>
                      {isPlain && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#FAF9F6] border border-[#E6E4DD] text-[#8C959F] text-[10px]">
                          纯高亮
                        </span>
                      )}
                    </>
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
                          title="编辑批注"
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

              {hl.comment?.trim() ? (
                <div
                  onClick={handleNoteMarkdownClick}
                  className="mt-1.5 px-2 py-1.5 rounded-lg bg-[#FAF9F6] border border-[#E6E4DD]"
                >
                  <div className="text-[10px] font-medium text-[#8C959F] mb-0.5">批注</div>
                  <div className="note-card-md-box">
                    <MarkdownContent
                      content={hl.comment.trim()}
                      className="markdown-note-compact"
                    />
                  </div>
                </div>
              ) : isPlain ? (
                <div
                  className="mt-1.5 flex items-center justify-end"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => startEditingHl(hl)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] text-[#8C959F] hover:text-[#B45309] hover:bg-[#FFFBEB] cursor-pointer transition-colors"
                  >
                    <Pencil className="w-2.5 h-2.5" />
                    <span>写批注</span>
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </>
    );
  }

  // ==================== 子视图 2：笔记（MySQL 独立精读笔记 + 图钉） ====================
  if (noteTagsLoading && noteTags.length === 0) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center space-y-2"
      >
        <Loader2 className="w-4 h-4 text-[#D97706] animate-spin mx-auto" />
        <div className="text-[12px] text-[#57606A]">正在加载精读笔记…</div>
      </div>
    );
  }

  if (noteTagsError && noteTags.length === 0) {
    return (
      <div
        role="alert"
        className="mt-4 p-4 rounded-xl border border-[#FECACA] bg-[#FEF2F2] text-center space-y-2.5"
      >
        <div className="w-8 h-8 rounded-lg bg-white border border-[#FECACA] flex items-center justify-center text-[#DC2626] mx-auto">
          <AlertCircle className="w-4 h-4" />
        </div>
        <div className="space-y-1">
          <div className="text-[12.5px] font-semibold text-[#B91C1C]">
            精读笔记加载失败
          </div>
          <p className="text-[11.5px] text-[#B91C1C]/90 leading-relaxed break-words">
            {noteTagsError}
          </p>
        </div>
        {onReloadNoteTags && (
          <button
            type="button"
            disabled={noteTagsLoading}
            onClick={onReloadNoteTags}
            className="ios-press h-7.5 px-3 rounded-xl border border-[#FECACA] bg-white hover:bg-[#FEF2F2] disabled:opacity-50 text-[11.5px] font-medium text-[#B91C1C] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <RotateCcw className={`w-3 h-3 ${noteTagsLoading ? 'animate-spin' : ''}`} />
            <span>重新加载</span>
          </button>
        )}
      </div>
    );
  }

  if (noteTags.length === 0) {
    return (
      <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center space-y-3">
        <div className="text-[12px] text-[#8C959F] leading-relaxed">
          暂无精读笔记
          <br />
          可将 AI 回复「存为笔记」、框选「建精读笔记」或点击下方新建全篇主题笔记
        </div>
        <button
          type="button"
          onClick={onCreateGlobalNote}
          className="ios-press h-7.5 px-3 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新建笔记</span>
        </button>
      </div>
    );
  }

  const noteTagsErrorBanner = noteTagsError ? (
    <div
      role="alert"
      className="mb-1.5 px-2.5 py-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] flex items-center justify-between gap-2"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <AlertCircle className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />
        <span className="text-[11px] text-[#B91C1C] truncate" title={noteTagsError}>
          刷新失败：{noteTagsError}
        </span>
      </div>
      {onReloadNoteTags && (
        <button
          type="button"
          disabled={noteTagsLoading}
          onClick={onReloadNoteTags}
          className="ios-press shrink-0 px-2 py-0.5 rounded-lg border border-[#FECACA] bg-white hover:bg-[#FEF2F2] text-[10.5px] font-medium text-[#B91C1C] cursor-pointer"
        >
          重新加载
        </button>
      )}
    </div>
  ) : null;

  if (filteredNoteTags.length === 0) {
    return (
      <>
        {noteTagsErrorBanner}
        <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center space-y-2">
          <div className="text-[12px] text-[#8C959F]">当前筛选下暂无匹配的精读笔记</div>
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {noteFilter !== 'all' && (
              <button
                type="button"
                onClick={() => onNoteFilterChange('all')}
                className="ios-press h-6.5 px-2.5 rounded-full border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] text-[11px] font-medium text-[#1F2328] cursor-pointer transition-colors"
              >
                查看全部笔记
              </button>
            )}
            <button
              type="button"
              onClick={onCreateGlobalNote}
              className="ios-press h-6.5 px-2.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7] text-[11px] font-medium text-[#92400E] cursor-pointer transition-colors"
            >
              + 新建笔记
            </button>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {noteTagsErrorBanner}
      {filteredNoteTags.map((tag) => {
        const isActive = tag.id === activeNoteTagId;
        const isConfirming = confirmDeleteTagId === tag.id;
        const isGlobal = isGlobalNoteTag(tag);
        const liveSourceRef = (tag.source_refs ?? []).find(
          (ref) => ref?.thread_id && existingThreadIds.has(ref.thread_id)
        );

        return (
          <div
            key={`nt-${tag.id}`}
            ref={(node) => {
              if (node) cardRefs.current.set(tag.id, node);
              else cardRefs.current.delete(tag.id);
            }}
            role="button"
            tabIndex={0}
            onClick={() => onJumpToNoteTag(tag)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onJumpToNoteTag(tag);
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
                isActive ? 'bg-[#D97706]' : isGlobal ? 'bg-[#1C1917]/30' : 'bg-[#F59E0B]/65'
              }`}
            />
            <div className="flex items-center justify-between gap-1.5 mb-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                {isGlobal ? (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] text-[10px] font-medium shrink-0">
                    全篇主题
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#92400E] text-[10.5px] font-semibold font-mono tabular-nums shrink-0">
                    <Pin className="w-2.5 h-2.5 shrink-0" />
                    <span>P.{tag.pdf_page}</span>
                  </span>
                )}
              </div>
              <div
                className="flex items-center gap-0.5 shrink-0"
                onClick={(e) => e.stopPropagation()}
              >
                {isConfirming ? (
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setConfirmDeleteTagId(null);
                        void onDeleteNoteTag(tag.id);
                      }}
                      className="px-1.5 py-0.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[10.5px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      确认
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteTagId(null)}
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
                      title={isGlobal ? '钉到 PDF 页面' : '重新放置图钉'}
                      onClick={() => onStartPlaceNotePin(tag)}
                      className="p-1 rounded text-[#8C959F] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#B45309] hover:bg-[#FEF3C7] cursor-pointer transition-opacity disabled:opacity-40"
                    >
                      <Pin className="w-3 h-3" />
                    </button>
                    {!isGlobal && (
                      <button
                        type="button"
                        disabled={busy}
                        title="取下图钉（转为全篇主题笔记）"
                        aria-label="取下图钉"
                        onClick={() => void onUnpinNoteTag(tag.id)}
                        className="p-1 rounded text-[#8C959F] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#DC2626] hover:bg-[#FEF2F2] cursor-pointer transition-opacity disabled:opacity-40"
                      >
                        <PinOff className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      title="编辑精读笔记"
                      onClick={() => startEditingNoteTag(tag)}
                      className="p-1 rounded text-[#8C959F] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#1F2328] hover:bg-[#F1EFEA] cursor-pointer transition-opacity"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      title="删除精读笔记（绝不删除原 AI 对话）"
                      onClick={() => setConfirmDeleteTagId(tag.id)}
                      className="p-1 rounded text-[#8C959F] opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#DC2626] hover:bg-[#FEE2E2] cursor-pointer transition-opacity"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </>
                )}
              </div>
            </div>

            <p className="text-[12.5px] font-medium text-[#1F2328] line-clamp-2 leading-snug">
              {tag.title}
            </p>

            {tag.content_md?.trim() ? (
              <div
                onClick={handleNoteMarkdownClick}
                className="mt-1.5 px-2 py-1.5 rounded-lg bg-[#FAF9F6] border border-[#E6E4DD]"
              >
                <div className="note-card-md-box">
                  <MarkdownContent
                    content={tag.content_md.trim()}
                    className="markdown-note-compact"
                  />
                </div>
              </div>
            ) : null}

            {liveSourceRef?.thread_id && (
              <div
                className="mt-1.5 flex items-center justify-end"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => onOpenSourceThread(liveSourceRef.thread_id!)}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10.5px] text-[#78716C] hover:text-[#B45309] hover:bg-[#FFFBEB] cursor-pointer transition-colors"
                >
                  <ArrowUpRight className="w-3 h-3" />
                  <span>回看原对话</span>
                </button>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
