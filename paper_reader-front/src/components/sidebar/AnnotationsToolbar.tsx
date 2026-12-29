import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Loader2, Plus, Search, X } from 'lucide-react';
import type { NoteTagItem, PdfHighlightItem, ThreadItem } from '../../types/workbench';
import {
  computeExportNotesSummary,
  readStoredExportNotesOptions,
  saveStoredExportNotesOptions,
  type ExportNotesOptions,
} from '../../utils/exportNotes';
import { HIGHLIGHT_COLORS } from '../../utils/highlights';
import type { AnnotationSubFilter, NotesSubTab, NoteTagSubFilter } from './types';

interface AnnotationsToolbarProps {
  notesSubTab: NotesSubTab;
  filterText: string;
  onFilterTextChange: (value: string) => void;
  annFilter: AnnotationSubFilter;
  onAnnFilterChange: (updater: (prev: AnnotationSubFilter) => AnnotationSubFilter) => void;
  noteFilter: NoteTagSubFilter;
  onNoteFilterChange: (updater: (prev: NoteTagSubFilter) => NoteTagSubFilter) => void;
  noteTags: NoteTagItem[];
  highlights: PdfHighlightItem[];
  threads: ThreadItem[];
  commentedHighlightsCount: number;
  plainHighlightsCount: number;
  textboxCount: number;
  pinnedNotesCount: number;
  globalNotesCount: number;
  fromChatNotesCount: number;
  visibleCount: number;
  totalInSubTab: number;
  exportingNotes: boolean;
  exportDisabled: boolean;
  onCreateGlobalNote: () => void;
  onExportNotes: (options: ExportNotesOptions) => void;
}

export function AnnotationsToolbar({
  notesSubTab,
  filterText,
  onFilterTextChange,
  annFilter,
  onAnnFilterChange,
  noteFilter,
  onNoteFilterChange,
  noteTags,
  highlights,
  threads,
  commentedHighlightsCount,
  plainHighlightsCount,
  textboxCount,
  pinnedNotesCount,
  globalNotesCount,
  fromChatNotesCount,
  visibleCount,
  totalInSubTab,
  exportingNotes,
  exportDisabled,
  onCreateGlobalNote,
  onExportNotes,
}: AnnotationsToolbarProps) {
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportOptions, setExportOptions] = useState<ExportNotesOptions>(() =>
    readStoredExportNotesOptions()
  );
  const exportWrapRef = useRef<HTMLDivElement | null>(null);

  const exportSummary = useMemo(
    () => computeExportNotesSummary(noteTags, highlights, exportOptions, threads),
    [noteTags, highlights, exportOptions, threads]
  );

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleMouseDown = (ev: MouseEvent) => {
      if (
        exportWrapRef.current &&
        ev.target instanceof Node &&
        !exportWrapRef.current.contains(ev.target)
      ) {
        setExportMenuOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [exportMenuOpen]);

  const updateExportOption = <K extends keyof ExportNotesOptions>(
    key: K,
    value: ExportNotesOptions[K]
  ) => {
    setExportOptions((prev) => {
      const next = { ...prev, [key]: value };
      saveStoredExportNotesOptions(next);
      return next;
    });
  };

  const handleConfirmExport = () => {
    if (exportSummary.estimatedTotal === 0 || exportingNotes) return;
    setExportMenuOpen(false);
    onExportNotes(exportOptions);
  };

  const annChips: Array<{
    key: 'commented' | 'highlight_only' | 'textbox' | 'all';
    label: string;
    count?: number;
    activeClass: string;
    toggleToAll?: boolean;
  }> = [
    { key: 'all', label: '全部', activeClass: 'bg-[#1C1917] text-white' },
    {
      key: 'commented',
      label: '带批注',
      count: commentedHighlightsCount,
      activeClass: 'bg-[#D97706] text-white',
    },
    {
      key: 'highlight_only',
      label: '纯高亮',
      count: plainHighlightsCount,
      activeClass: 'bg-[#D97706] text-white',
    },
    {
      key: 'textbox',
      label: '文字框',
      count: textboxCount,
      activeClass: 'bg-[#D97706] text-white',
      toggleToAll: true,
    },
  ];

  const noteChips: Array<{
    key: NoteTagSubFilter;
    label: string;
    count?: number;
    activeClass: string;
  }> = [
    { key: 'all', label: '全部', activeClass: 'bg-[#1C1917] text-white' },
    { key: 'pinned', label: '已钉页', count: pinnedNotesCount, activeClass: 'bg-[#D97706] text-white' },
    { key: 'global', label: '全篇主题', count: globalNotesCount, activeClass: 'bg-[#D97706] text-white' },
    { key: 'from_chat', label: '来自对话', count: fromChatNotesCount, activeClass: 'bg-[#D97706] text-white' },
  ];

  const isAllFilter =
    notesSubTab === 'annotations' ? annFilter === 'all' : noteFilter === 'all';
  const countText =
    isAllFilter && !filterText.trim()
      ? `共 ${totalInSubTab} 条`
      : `${visibleCount}/${totalInSubTab} 条`;

  return (
    <div className="px-2.5 pt-2.5 pb-2 border-b border-[#E6E4DD] bg-[#FAF9F6] space-y-2 shrink-0">
      {/* Search + Optional New Note + Export Notes Popover */}
      <div ref={exportWrapRef} className="relative flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => onFilterTextChange(e.target.value)}
            placeholder={
              notesSubTab === 'annotations'
                ? '筛选高亮、文字框或页码…'
                : '筛选笔记标题、正文或页码…'
            }
            className="ios-input w-full h-7.5 pl-7.5 pr-6 text-[12px] rounded-xl text-[#1F2328] placeholder:text-[#8C959F]"
          />
          {filterText && (
            <button
              type="button"
              onClick={() => onFilterTextChange('')}
              aria-label="清空筛选"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {notesSubTab === 'notes' && (
          <button
            type="button"
            onClick={onCreateGlobalNote}
            title="新建全篇主题精读笔记（可随时钉到 PDF 任意位置）"
            aria-label="新建笔记"
            className="ios-press h-7.5 px-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7] text-[#92400E] text-[11.5px] font-medium inline-flex items-center gap-0.5 cursor-pointer shrink-0 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">笔记</span>
          </button>
        )}

        <button
          type="button"
          disabled={exportDisabled}
          aria-haspopup="dialog"
          aria-expanded={exportMenuOpen}
          onClick={() => setExportMenuOpen((v) => !v)}
          title="选择内容并导出为 Obsidian/Notion Markdown"
          className={`ios-press h-7.5 px-2 rounded-xl border disabled:opacity-45 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed shrink-0 transition-colors ${
            exportMenuOpen
              ? 'border-[#F59E0B] bg-[#FFFBEB] text-[#92400E]'
              : 'border-[#D1D5DB] bg-white hover:bg-[#FFFBEB] hover:border-[#F59E0B] text-[#1F2328]'
          }`}
        >
          {exportingNotes ? (
            <Loader2 className="w-3 h-3 animate-spin text-[#D97706]" />
          ) : (
            <Download className="w-3 h-3 text-[#D97706]" />
          )}
          <span>导出</span>
        </button>

        {exportMenuOpen && (
          <div
            role="dialog"
            aria-label="导出选项"
            className="ios-floating-menu ios-popover-enter absolute right-0 top-full mt-1.5 z-40 w-[248px] max-w-full rounded-2xl p-3 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[#E6E4DD]">
              <span className="text-[12px] font-semibold text-[#1F2328]">
                导出 Markdown
              </span>
              <button
                type="button"
                aria-label="关闭导出选项"
                onClick={() => setExportMenuOpen(false)}
                className="p-0.5 rounded-md text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="flex items-start gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={exportOptions.includeComments}
                  onChange={(e) => updateExportOption('includeComments', e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded accent-[#D97706] cursor-pointer shrink-0"
                />
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-[#1F2328]">
                    <span>笔记与带评论批注</span>
                    <span className="font-mono tabular-nums text-[10.5px] text-[#8C959F]">
                      {exportSummary.commentsCount}
                    </span>
                  </span>
                  <span className="block text-[10.5px] text-[#8C959F]">
                    精读笔记 + 带批注高亮 + 文字框
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={exportOptions.includePlainHighlights}
                  onChange={(e) => updateExportOption('includePlainHighlights', e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded accent-[#D97706] cursor-pointer shrink-0"
                />
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-[#1F2328]">
                    <span>纯高亮摘录</span>
                    <span className="font-mono tabular-nums text-[10.5px] text-[#8C959F]">
                      {exportSummary.plainHighlightsCount}
                    </span>
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={exportOptions.includeAiChats}
                  onChange={(e) => updateExportOption('includeAiChats', e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded accent-[#D97706] cursor-pointer shrink-0"
                />
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-[#1F2328]">
                    <span>附带来源 AI 对话</span>
                    <span className="font-mono tabular-nums text-[10.5px] text-[#8C959F]">
                      {exportSummary.aiChatsCount}
                    </span>
                  </span>
                  <span className="block text-[10.5px] text-[#8C959F]">
                    默认关闭；勾选时按 source_refs 拉取
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2 pt-1.5 border-t border-[#E6E4DD] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={exportOptions.includeTechMeta}
                  onChange={(e) => updateExportOption('includeTechMeta', e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded accent-[#D97706] cursor-pointer shrink-0"
                />
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="block text-[11.5px] font-medium text-[#57606A]">
                    附带定位坐标等技术元信息
                  </span>
                  <span className="block text-[10.5px] text-[#8C959F]">
                    默认关闭，更适合 Obsidian / Notion
                  </span>
                </span>
              </label>
            </div>

            <div className="pt-2 border-t border-[#E6E4DD] flex items-center justify-between gap-2">
              <span className="text-[11px] font-mono tabular-nums text-[#57606A]">
                共导出 {exportSummary.estimatedTotal} 条
              </span>
              <button
                type="button"
                disabled={exportSummary.estimatedTotal === 0 || exportingNotes}
                onClick={handleConfirmExport}
                className="ios-press h-7 px-2.5 rounded-lg bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 text-white text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed transition-colors"
              >
                {exportingNotes ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Download className="w-3 h-3" />
                )}
                <span>确认导出</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 子视图专属筛选条 */}
      {notesSubTab === 'annotations' ? (
        <>
          <div className="flex flex-wrap items-center gap-1">
            {annChips.map((chip) => {
              const active = annFilter === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() =>
                    onAnnFilterChange((prev) =>
                      chip.toggleToAll && prev === chip.key ? 'all' : chip.key
                    )
                  }
                  className={`h-5.5 px-2 rounded-full text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                    active
                      ? chip.activeClass
                      : 'bg-white border border-[#E6E4DD] text-[#57606A] hover:text-[#1F2328]'
                  }`}
                >
                  <span>{chip.label}</span>
                  {chip.count !== undefined && (
                    <span
                      className={`font-mono tabular-nums text-[9.5px] ${
                        active ? 'opacity-90' : 'text-[#8C959F]'
                      }`}
                    >
                      {chip.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-1.5">
              {HIGHLIGHT_COLORS.map((c) => {
                const selected = annFilter === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    title={`筛选${c.label}高亮`}
                    aria-label={`筛选${c.label}高亮`}
                    onClick={() => onAnnFilterChange((v) => (v === c.key ? 'all' : c.key))}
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
            <span className="text-[10.5px] font-mono tabular-nums text-[#8C959F] shrink-0">
              {countText}
            </span>
          </div>
        </>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1 min-w-0">
            {noteChips.map((chip) => {
              const active = noteFilter === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() =>
                    onNoteFilterChange((prev) =>
                      chip.key !== 'all' && prev === chip.key ? 'all' : chip.key
                    )
                  }
                  className={`h-5.5 px-2 rounded-full text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                    active
                      ? chip.activeClass
                      : 'bg-white border border-[#E6E4DD] text-[#57606A] hover:text-[#1F2328]'
                  }`}
                >
                  <span>{chip.label}</span>
                  {chip.count !== undefined && (
                    <span
                      className={`font-mono tabular-nums text-[9.5px] ${
                        active ? 'opacity-90' : 'text-[#8C959F]'
                      }`}
                    >
                      {chip.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <span className="text-[10.5px] font-mono tabular-nums text-[#8C959F] shrink-0">
            {countText}
          </span>
        </div>
      )}
    </div>
  );
}
