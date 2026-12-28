import { useMemo, useState } from 'react';
import { Check, Loader2, Pencil, Trash2 } from 'lucide-react';
import type {
  AnnotationItem,
  BBox,
  HighlightColor,
  PdfHighlightItem,
} from '../../types/workbench';
import {
  isCommentedAnnotation,
  isCommentedHighlight,
  isPlainHighlight,
  isTextBoxHighlight,
} from '../../utils/exportNotes';
import {
  getHighlightColorMeta,
  HIGHLIGHT_COLORS,
  mergeBBoxes,
  TEXTBOX_COLORS,
} from '../../utils/highlights';
import type { AnnotationFilter, MergedNoteItem } from './types';

interface AnnotationsPanelProps {
  annotations: AnnotationItem[];
  highlights: PdfHighlightItem[];
  totalNotesCount: number;
  plainHighlightsCount: number;
  activeAnnotationId: string | null;
  activeHighlightId?: number | null;
  busy: boolean;
  annFilter: AnnotationFilter;
  onAnnFilterChange: (next: AnnotationFilter) => void;
  filterText: string;
  onJumpToHighlightRect: (pdfPage: number, bbox: BBox, highlightId: number) => void;
  onOpenAnnotation: (annotationId: string) => void;
  onUpdateAnnotationNote: (annotationId: string, note: string) => Promise<void>;
  onDeleteAnnotation: (annotationId: string) => void;
  onUpdateHighlightComment: (id: number, comment: string) => Promise<void>;
  onChangeHighlightColor: (id: number, color: HighlightColor) => Promise<void>;
  onDeleteHighlight: (id: number) => Promise<void>;
}

export function AnnotationsPanel({
  annotations,
  highlights,
  totalNotesCount,
  plainHighlightsCount,
  activeAnnotationId,
  activeHighlightId = null,
  busy,
  annFilter,
  onAnnFilterChange,
  filterText,
  onJumpToHighlightRect,
  onOpenAnnotation,
  onUpdateAnnotationNote,
  onDeleteAnnotation,
  onUpdateHighlightComment,
  onChangeHighlightColor,
  onDeleteHighlight,
}: AnnotationsPanelProps) {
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

  const mergedFilteredNotes = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list: MergedNoteItem[] = [];

    if (annFilter !== 'ai') {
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
        list.push({ kind: 'highlight', page: Number(hl.pdf_page) || 1, item: hl });
      }
    }

    if (annFilter === 'all' || annFilter === 'ai' || annFilter === 'commented') {
      for (const ann of annotations) {
        if (annFilter === 'commented' && !isCommentedAnnotation(ann)) continue;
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

  if (totalNotesCount === 0) {
    return (
      <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F] leading-relaxed">
        暂无高亮与标签
        <br />
        划词选择高亮颜色或开启「框选提问」即可创建
      </div>
    );
  }

  if (mergedFilteredNotes.length === 0) {
    // 防空态误导护栏：默认「批注」下无手写批注但存在纯高亮或 AI 标签时，给出明确数量与一键切换按钮
    if (annFilter === 'commented' && !filterText.trim() && totalNotesCount > 0) {
      const otherParts: string[] = [];
      if (plainHighlightsCount > 0) otherParts.push(`${plainHighlightsCount} 条纯高亮`);
      if (annotations.length > 0) otherParts.push(`${annotations.length} 个 AI 标签`);

      return (
        <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center space-y-2.5">
          <div className="text-[12px] text-[#57606A] leading-relaxed">
            当前无手写批注
            {otherParts.length > 0 && (
              <>
                <br />
                另有 {otherParts.join('、')}
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {plainHighlightsCount > 0 && (
              <button
                type="button"
                onClick={() => onAnnFilterChange('highlight_only')}
                className="ios-press h-6.5 px-2.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7] text-[11px] font-medium text-[#92400E] cursor-pointer transition-colors"
              >
                查看纯高亮
              </button>
            )}
            <button
              type="button"
              onClick={() => onAnnFilterChange('all')}
              className="ios-press h-6.5 px-2.5 rounded-full border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] text-[11px] font-medium text-[#1F2328] cursor-pointer transition-colors"
            >
              查看全部
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center space-y-2">
        <div className="text-[12px] text-[#8C959F]">未找到匹配的笔记内容</div>
        {annFilter !== 'all' && (
          <button
            type="button"
            onClick={() => onAnnFilterChange('all')}
            className="ios-press h-6.5 px-2.5 rounded-full border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] text-[11px] font-medium text-[#1F2328] cursor-pointer transition-colors"
          >
            查看全部
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      {mergedFilteredNotes.map((entry) => {
        if (entry.kind === 'highlight') {
          const hl = entry.item;
          const isTextBox = isTextBoxHighlight(hl);
          const isPlain = isPlainHighlight(hl);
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
      })}
    </>
  );
}
