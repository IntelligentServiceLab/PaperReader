import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  BookmarkPlus,
  Check,
  Columns2,
  Eye,
  Loader2,
  MapPin,
  PenLine,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { formatClientError } from '../api/client';
import type {
  AppendNoteTagPayload,
  CreateNoteTagPayload,
  NoteTagItem,
  OrganizeNoteMode,
  OrganizeNotePreviewPayload,
  OrganizeNotePreviewResponse,
  SaveToNoteDraft,
  UpdateNoteTagPayload,
} from '../types/workbench';
import { MarkdownContent } from './MarkdownContent';

interface SaveToNoteModalProps {
  draft: SaveToNoteDraft | null;
  noteTags: NoteTagItem[];
  onClose: () => void;
  onCreateNoteTag: (payload: CreateNoteTagPayload) => Promise<NoteTagItem>;
  onAppendNoteTag: (id: number, payload: AppendNoteTagPayload) => Promise<NoteTagItem>;
  onUpdateNoteTag: (
    id: number,
    payload: UpdateNoteTagPayload,
    options?: { recordUndo?: boolean }
  ) => Promise<NoteTagItem>;
  onOrganizePreview: (
    payload: OrganizeNotePreviewPayload,
    signal?: AbortSignal
  ) => Promise<OrganizeNotePreviewResponse>;
  onSavedNotice?: (message: string) => void;
  onBeforeAiOrganize?: () => boolean;
}

const ORGANIZE_MODES: Array<{ key: OrganizeNoteMode; label: string; desc: string }> = [
  { key: 'merge_dedup', label: '去重融合', desc: '合并重复表述并理顺结构' },
  { key: 'bullet_summary', label: '提炼要点', desc: '高密度要点清单便于回顾' },
  { key: 'preserve_math', label: '保留公式与数据', desc: '严守推导、LaTeX 与指标数值' },
];

function buildDefaultTitle(draft: SaveToNoteDraft): string {
  if (draft.suggestedTitle?.trim()) {
    return draft.suggestedTitle.trim().slice(0, 80);
  }
  if (draft.questionContext?.trim()) {
    const cleaned = draft.questionContext
      .trim()
      .replace(/^>+\s*/gm, '')
      .replace(/\s+/g, ' ');
    if (cleaned) return cleaned.slice(0, 48);
  }
  const firstLine = draft.incomingContent
    .trim()
    .split(/\r?\n/)[0]
    ?.replace(/^#+\s*/, '')
    .replace(/\*\*|`/g, '')
    .trim();
  if (firstLine) {
    return firstLine.slice(0, 48);
  }
  if (draft.defaultRegion?.pdf_page) {
    return `第 ${draft.defaultRegion.pdf_page} 页精读笔记`;
  }
  return '新精读笔记';
}

/** 统一「存为笔记」Portal 弹窗：支持新建/追加、默认直写与 AI 梳理预览确认微调。 */
export function SaveToNoteModal({
  draft,
  noteTags,
  onClose,
  onCreateNoteTag,
  onAppendNoteTag,
  onUpdateNoteTag,
  onOrganizePreview,
  onSavedNotice,
  onBeforeAiOrganize,
}: SaveToNoteModalProps) {
  const [targetMode, setTargetMode] = useState<'new' | 'append'>('new');
  const [title, setTitle] = useState('');
  const [attachRegion, setAttachRegion] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedNoteTagId, setSelectedNoteTagId] = useState<number | null>(null);
  const [expandedSummaryId, setExpandedSummaryId] = useState<number | null>(null);

  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [organizeMode, setOrganizeMode] = useState<OrganizeNoteMode>('merge_dedup');
  const [customInstruction, setCustomInstruction] = useState('');
  const [organizing, setOrganizing] = useState(false);
  const [previewMd, setPreviewMd] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<'edit' | 'preview' | 'diff'>('edit');
  const [previewTokens, setPreviewTokens] = useState<number | null>(null);

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const [prevDraft, setPrevDraft] = useState<SaveToNoteDraft | null>(null);

  if (draft !== prevDraft) {
    setPrevDraft(draft);
    if (draft) {
      setTargetMode('new');
      setTitle(buildDefaultTitle(draft));
      setAttachRegion(Boolean(draft.defaultRegion?.pdf_page));
      setSearchQuery('');
      const samePage = draft.defaultRegion?.pdf_page
        ? noteTags.find((t) => t.pdf_page === draft.defaultRegion?.pdf_page)
        : undefined;
      setSelectedNoteTagId(samePage?.id ?? noteTags[0]?.id ?? null);
      setExpandedSummaryId(null);
      setAiPanelOpen(false);
      setOrganizeMode('merge_dedup');
      setCustomInstruction('');
      setOrganizing(false);
      setPreviewMd(null);
      setPreviewTab('edit');
      setPreviewTokens(null);
      setSaving(false);
      setErrorMsg(null);
      setInfoMsg(null);
    }
  }

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!draft) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !saving) {
        abortRef.current?.abort();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [draft, saving, onClose]);

  const sortedFilteredTags = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const targetPage = draft?.defaultRegion?.pdf_page ?? null;
    const list = noteTags.filter((tag) => {
      if (!q) return true;
      return (
        tag.title.toLowerCase().includes(q) ||
        tag.content_md.toLowerCase().includes(q) ||
        (tag.pdf_page ? `p.${tag.pdf_page} 第${tag.pdf_page}页`.toLowerCase().includes(q) : '全篇主题'.includes(q))
      );
    });
    return [...list].sort((a, b) => {
      const aSame = targetPage != null && a.pdf_page === targetPage ? 1 : 0;
      const bSame = targetPage != null && b.pdf_page === targetPage ? 1 : 0;
      if (aSame !== bSame) return bSame - aSame;
      const aHasPage = typeof a.pdf_page === 'number' && a.pdf_page >= 1;
      const bHasPage = typeof b.pdf_page === 'number' && b.pdf_page >= 1;
      if (aHasPage !== bHasPage) return aHasPage ? 1 : -1;
      return (a.pdf_page ?? 0) - (b.pdf_page ?? 0);
    });
  }, [draft, noteTags, searchQuery]);

  if (!draft) return null;

  const selectedTag =
    targetMode === 'append'
      ? noteTags.find((t) => t.id === selectedNoteTagId) ?? null
      : null;

  const handleDirectSave = async () => {
    if (saving || organizing) return;
    setErrorMsg(null);
    setInfoMsg(null);

    if (targetMode === 'new') {
      const trimmedTitle = title.trim();
      if (!trimmedTitle) {
        setErrorMsg('请输入精读笔记标题');
        return;
      }
      setSaving(true);
      try {
        const useRegion = attachRegion && draft.defaultRegion?.pdf_page && draft.defaultRegion?.bbox;
        await onCreateNoteTag({
          title: trimmedTitle,
          content_md: draft.incomingContent.trim(),
          pdf_page: useRegion ? draft.defaultRegion!.pdf_page : null,
          bbox: useRegion ? draft.defaultRegion!.bbox : null,
          selected_text: useRegion ? draft.defaultRegion!.selected_text ?? null : null,
          source_ref: draft.sourceRef ?? null,
        });
        onSavedNotice?.(`已新建精读笔记「${trimmedTitle}」`);
        onClose();
      } catch (err) {
        setErrorMsg(formatClientError(err, '创建精读笔记失败'));
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!selectedTag) {
      setErrorMsg('请先选择一条已有精读笔记');
      return;
    }
    setSaving(true);
    try {
      const updated = await onAppendNoteTag(selectedTag.id, {
        incoming_content: draft.incomingContent.trim(),
        source_ref: draft.sourceRef ?? null,
      });
      if (updated.duplicate) {
        setInfoMsg('该精读笔记已包含完全相同的片段，已为你跳过重复追加。');
      } else {
        onSavedNotice?.(`已追加到「${selectedTag.title}」`);
        onClose();
      }
    } catch (err) {
      setErrorMsg(formatClientError(err, '追加精读笔记失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleStartOrganize = async () => {
    if (organizing || saving) return;
    if (onBeforeAiOrganize && !onBeforeAiOrganize()) return;
    if (targetMode === 'append' && !selectedTag) {
      setErrorMsg('请先选择要合并整理的目标精读笔记');
      return;
    }
    setErrorMsg(null);
    setInfoMsg(null);
    setOrganizing(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await onOrganizePreview(
        {
          note_tag_id: targetMode === 'append' ? selectedTag?.id ?? null : null,
          existing_note: targetMode === 'append' ? selectedTag?.content_md ?? '' : '',
          incoming_content: draft.incomingContent.trim(),
          question_context: draft.questionContext?.trim() || undefined,
          mode: organizeMode,
          custom_instruction: customInstruction.trim() || undefined,
        },
        controller.signal
      );
      setPreviewMd(res.organized_md ?? '');
      setPreviewTab('edit');
      setPreviewTokens(
        typeof res.usage?.total_tokens === 'number' ? res.usage.total_tokens : null
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        setErrorMsg(formatClientError(err, 'AI 梳理失败，你可以直接点击保存/追加'));
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setOrganizing(false);
    }
  };

  const handleConfirmWriteOrganized = async () => {
    if (saving || previewMd === null) return;
    const cleaned = previewMd.trim();
    if (!cleaned) {
      setErrorMsg('整理后内容不能为空');
      return;
    }
    setErrorMsg(null);
    setSaving(true);
    try {
      if (targetMode === 'new') {
        const trimmedTitle = title.trim() || buildDefaultTitle(draft);
        const useRegion = attachRegion && draft.defaultRegion?.pdf_page && draft.defaultRegion?.bbox;
        await onCreateNoteTag({
          title: trimmedTitle,
          content_md: cleaned,
          pdf_page: useRegion ? draft.defaultRegion!.pdf_page : null,
          bbox: useRegion ? draft.defaultRegion!.bbox : null,
          selected_text: useRegion ? draft.defaultRegion!.selected_text ?? null : null,
          source_ref: draft.sourceRef ?? null,
        });
        onSavedNotice?.(`已按 AI 梳理结果创建「${trimmedTitle}」`);
      } else if (selectedTag) {
        await onUpdateNoteTag(
          selectedTag.id,
          {
            content_md: cleaned,
            source_ref: draft.sourceRef ?? null,
          },
          { recordUndo: true }
        );
        onSavedNotice?.(`已更新「${selectedTag.title}」（支持 8 秒内撤销）`);
      }
      onClose();
    } catch (err) {
      setErrorMsg(formatClientError(err, '写入精读笔记失败'));
    } finally {
      setSaving(false);
    }
  };

  const inPreviewMode = previewMd !== null;

  return createPortal(
    <div
      className="themed-shell fixed inset-0 z-50 ios-modal-backdrop flex items-center justify-center p-4"
      onClick={() => {
        if (!saving) {
          abortRef.current?.abort();
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="存为精读笔记"
        className="ios-modal-enter w-full max-w-[780px] max-h-[86vh] bg-white border border-black/10 rounded-[22px] shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#ECEAE4] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[10px] bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0">
              <BookmarkPlus className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[#1C1917] tracking-[-0.01em]">
                {inPreviewMode ? '预览 AI 梳理结果（确认后才写入）' : '存为精读笔记'}
              </h2>
              <p className="text-[11.5px] text-[#78716C] mt-0.5 truncate">
                沉淀至个人 MySQL 精读笔记库 · 与 AI 对话彻底解耦，删对话不丢笔记
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            aria-label="关闭"
            className="ios-press p-1.5 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {!inPreviewMode ? (
            <>
              {/* 待存片段摘要 */}
              <div className="rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] p-3 space-y-1">
                <div className="flex items-center justify-between text-[11px] text-[#78716C]">
                  <span className="font-medium">待沉淀内容</span>
                  <span className="font-mono tabular-nums">
                    {draft.incomingContent.trim().length} 字
                  </span>
                </div>
                <p className="text-[12px] text-[#1F2328] line-clamp-3 whitespace-pre-wrap leading-relaxed">
                  {draft.incomingContent.trim()}
                </p>
              </div>

              {/* 新建 vs 追加 */}
              <div
                role="tablist"
                aria-label="保存方式"
                className="ios-segment grid grid-cols-2 p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={targetMode === 'new'}
                  onClick={() => {
                    setTargetMode('new');
                    setErrorMsg(null);
                    setInfoMsg(null);
                  }}
                  className={`py-1.5 rounded-[9px] text-[12.5px] font-medium cursor-pointer transition-all ${
                    targetMode === 'new'
                      ? 'ios-segment-active text-[#1C1917]'
                      : 'text-[#57606A] hover:text-[#1C1917]'
                  }`}
                >
                  新建精读笔记
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={targetMode === 'append'}
                  onClick={() => {
                    setTargetMode('append');
                    setErrorMsg(null);
                    setInfoMsg(null);
                  }}
                  className={`py-1.5 rounded-[9px] text-[12.5px] font-medium cursor-pointer transition-all ${
                    targetMode === 'append'
                      ? 'ios-segment-active text-[#1C1917]'
                      : 'text-[#57606A] hover:text-[#1C1917]'
                  }`}
                >
                  追加到已有精读笔记 ({noteTags.length})
                </button>
              </div>

              {targetMode === 'new' ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="save-note-title-input"
                      className="text-[12px] font-medium text-[#44403C]"
                    >
                      笔记标题
                    </label>
                    <input
                      id="save-note-title-input"
                      type="text"
                      value={title}
                      maxLength={255}
                      onChange={(e) => {
                        setTitle(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="例如：双流融合注意力机制要点"
                      className="ios-input w-full h-9 px-3 rounded-xl text-[13px] text-[#1F2328] bg-white"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[12px] text-[#57606A]">关联位置</span>
                    {draft.defaultRegion?.pdf_page && attachRegion ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[11.5px] text-[#92400E]">
                        <MapPin className="w-3 h-3" />
                        <span className="font-mono tabular-nums">
                          p.{draft.defaultRegion.pdf_page} 选区
                        </span>
                        <button
                          type="button"
                          onClick={() => setAttachRegion(false)}
                          title="取消区域绑定，存为全篇主题笔记"
                          aria-label="取消区域绑定"
                          className="p-0.5 rounded-full hover:bg-[#FDE68A] cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F5F3EE] border border-[#E6E4DD] text-[11.5px] text-[#57606A]">
                        <span>全篇主题笔记（不绑 PDF 区域）</span>
                        {draft.defaultRegion?.pdf_page && !attachRegion && (
                          <button
                            type="button"
                            onClick={() => setAttachRegion(true)}
                            className="text-[#B45309] hover:underline cursor-pointer"
                          >
                            重新绑定 p.{draft.defaultRegion.pdf_page}
                          </button>
                        )}
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="搜索已有精读笔记标题、正文或页码…"
                      className="ios-input w-full h-8.5 pl-8.5 pr-3 rounded-xl text-[12.5px] bg-white"
                    />
                  </div>

                  {sortedFilteredTags.length === 0 ? (
                    <div className="p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F]">
                      {noteTags.length === 0
                        ? '当前论文还没有精读笔记，请先切换到「新建精读笔记」'
                        : '未匹配到相关精读笔记'}
                    </div>
                  ) : (
                    <div className="max-h-52 overflow-y-auto space-y-1.5 pr-0.5">
                      {sortedFilteredTags.map((tag) => {
                        const selected = tag.id === selectedNoteTagId;
                        const isSamePage =
                          draft.defaultRegion?.pdf_page != null &&
                          tag.pdf_page === draft.defaultRegion.pdf_page;
                        const expanded = expandedSummaryId === tag.id;
                        return (
                          <div
                            key={tag.id}
                            className={`rounded-xl border p-2.5 transition-all cursor-pointer ${
                              selected
                                ? 'border-[#D97706] bg-[#FFFBEB]'
                                : 'border-[#E6E4DD] bg-white hover:border-[#D97706]/50'
                            }`}
                            onClick={() => {
                              setSelectedNoteTagId(tag.id);
                              setErrorMsg(null);
                              setInfoMsg(null);
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums shrink-0 ${
                                    tag.pdf_page
                                      ? 'bg-[#FEF3C7] text-[#92400E]'
                                      : 'bg-[#F5F3EE] text-[#57606A]'
                                  }`}
                                >
                                  {tag.pdf_page ? `P.${tag.pdf_page}` : '全篇'}
                                </span>
                                {isSamePage && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#ECFDF5] text-[#047857] text-[10px] font-medium shrink-0">
                                    同页
                                  </span>
                                )}
                                <span className="text-[12.5px] font-medium text-[#1F2328] truncate">
                                  {tag.title}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExpandedSummaryId(expanded ? null : tag.id);
                                }}
                                className="text-[10.5px] text-[#78716C] hover:text-[#B45309] cursor-pointer shrink-0"
                              >
                                {expanded ? '收起' : '摘要'}
                              </button>
                            </div>
                            {expanded && (
                              <p className="mt-1.5 pt-1.5 border-t border-[#E6E4DD] text-[11.5px] text-[#57606A] line-clamp-4 whitespace-pre-wrap leading-relaxed">
                                {tag.content_md.trim() || '（暂无正文）'}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* AI 梳理并整理折叠区 */}
              <div className="rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setAiPanelOpen((v) => !v)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-[#F5F3EE] transition-colors"
                >
                  <div className="flex items-center gap-2 text-[12.5px] font-medium text-[#1F2328]">
                    <Sparkles className="w-3.5 h-3.5 text-[#D97706]" />
                    <span>AI 梳理并整理（先预览微调，确认后写入）</span>
                  </div>
                  <span className="text-[11px] text-[#78716C]">
                    {aiPanelOpen ? '收起' : '展开选项'}
                  </span>
                </button>

                {aiPanelOpen && (
                  <div className="px-3.5 pb-3.5 pt-1 space-y-2.5 border-t border-[#E6E4DD]">
                    <div className="flex flex-wrap gap-1.5">
                      {ORGANIZE_MODES.map((m) => {
                        const active = organizeMode === m.key;
                        return (
                          <button
                            key={m.key}
                            type="button"
                            onClick={() => setOrganizeMode(m.key)}
                            title={m.desc}
                            className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium border cursor-pointer transition-colors ${
                              active
                                ? 'bg-[#D97706] border-[#D97706] text-white'
                                : 'bg-white border-[#E6E4DD] text-[#57606A] hover:border-[#D97706]/60'
                            }`}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      type="text"
                      value={customInstruction}
                      maxLength={300}
                      onChange={(e) => setCustomInstruction(e.target.value)}
                      placeholder="可选补充指令（≤300字），如：保留表格对比并突出时间复杂度"
                      className="ios-input w-full h-8 px-2.5 rounded-lg text-[12px] bg-white"
                    />
                    <div className="flex items-center justify-end gap-2">
                      {organizing && (
                        <button
                          type="button"
                          onClick={() => abortRef.current?.abort()}
                          className="h-7.5 px-3 rounded-lg border border-[#E6E4DD] bg-white text-[11.5px] text-[#57606A] hover:bg-[#F5F3EE] cursor-pointer"
                        >
                          取消生成
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={organizing || saving}
                        onClick={() => void handleStartOrganize()}
                        className="ios-press h-7.5 px-3 rounded-lg bg-[#1C1917] hover:bg-[#292524] disabled:opacity-50 text-white text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {organizing ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Sparkles className="w-3 h-3 text-[#FBBF24]" />
                        )}
                        <span>{organizing ? '正在梳理预览…' : '生成整理预览'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div
                  role="tablist"
                  className="ios-segment inline-flex p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === 'edit'}
                    onClick={() => setPreviewTab('edit')}
                    className={`px-2.5 py-1 rounded-[8px] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                      previewTab === 'edit' ? 'ios-segment-active text-[#1C1917]' : 'text-[#57606A]'
                    }`}
                  >
                    <PenLine className="w-3 h-3" />
                    <span>微调编辑</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === 'preview'}
                    onClick={() => setPreviewTab('preview')}
                    className={`px-2.5 py-1 rounded-[8px] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                      previewTab === 'preview' ? 'ios-segment-active text-[#1C1917]' : 'text-[#57606A]'
                    }`}
                  >
                    <Eye className="w-3 h-3" />
                    <span>排版预览</span>
                  </button>
                  {targetMode === 'append' && selectedTag && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={previewTab === 'diff'}
                      onClick={() => setPreviewTab('diff')}
                      className={`px-2.5 py-1 rounded-[8px] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                        previewTab === 'diff' ? 'ios-segment-active text-[#1C1917]' : 'text-[#57606A]'
                      }`}
                    >
                      <Columns2 className="w-3 h-3" />
                      <span>原笔记对照</span>
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[11px] text-[#78716C]">
                  {previewTokens != null && (
                    <span className="font-mono tabular-nums">
                      消耗 {previewTokens} tokens
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setPreviewMd(null)}
                    className="text-[#B45309] hover:underline cursor-pointer"
                  >
                    返回调整选项
                  </button>
                </div>
              </div>

              {previewTab === 'edit' && (
                <textarea
                  value={previewMd ?? ''}
                  onChange={(e) => setPreviewMd(e.target.value)}
                  className="w-full h-[320px] p-3.5 rounded-xl border border-[#E6E4DD] bg-white font-mono text-[13px] leading-relaxed text-[#1F2328] focus:outline-none focus:border-[#D97706] resize-y"
                />
              )}
              {previewTab === 'preview' && (
                <div className="w-full min-h-[240px] max-h-[340px] overflow-y-auto p-4 rounded-xl border border-[#E6E4DD] bg-white">
                  <MarkdownContent content={previewMd ?? ''} className="markdown-note-preview" />
                </div>
              )}
              {previewTab === 'diff' && selectedTag && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold text-[#78716C]">原笔记</div>
                    <div className="max-h-[290px] overflow-y-auto text-[12px] whitespace-pre-wrap text-[#44403C] leading-relaxed">
                      {selectedTag.content_md.trim() || '（原笔记为空）'}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB]/50 p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold text-[#92400E]">整理后结果</div>
                    <div className="max-h-[290px] overflow-y-auto text-[12px] whitespace-pre-wrap text-[#1C1917] leading-relaxed">
                      {previewMd}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="px-3 py-2 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[12px] text-[#B91C1C] flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
          {infoMsg && (
            <div className="px-3 py-2 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-[12px] text-[#92400E]">
              {infoMsg}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[#FAF9F6] border-t border-[#ECEAE4] flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11.5px] text-[#78716C]">
            {inPreviewMode
              ? '确认前不会修改数据库；覆盖后可 8 秒内一键撤销'
              : '默认直接保存/追加（0 延迟、0 Token）'}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                abortRef.current?.abort();
                onClose();
              }}
              className="ios-press h-8 px-3.5 rounded-xl border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] disabled:opacity-50 text-[12.5px] font-medium text-[#57606A] cursor-pointer"
            >
              取消
            </button>
            {inPreviewMode ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmWriteOrganized()}
                className="ios-press h-8 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                <span>{saving ? '写入中…' : '确认写入'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={saving || organizing}
                onClick={() => void handleDirectSave()}
                className="ios-press h-8 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                {saving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <BookmarkPlus className="w-3.5 h-3.5" />
                )}
                <span>
                  {saving
                    ? '保存中…'
                    : targetMode === 'new'
                      ? '直接保存'
                      : '直接追加'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
