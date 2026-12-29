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
import type { AnnotationFilter } from './types';

interface AnnotationsToolbarProps {
  filterText: string;
  onFilterTextChange: (value: string) => void;
  annFilter: AnnotationFilter;
  onAnnFilterChange: (updater: (prev: AnnotationFilter) => AnnotationFilter) => void;
  noteTags: NoteTagItem[];
  highlights: PdfHighlightItem[];
  threads: ThreadItem[];
  commentedCount: number;
  plainHighlightsCount: number;
  noteTagsCount: number;
  visibleCount: number;
  totalNotesCount: number;
  exportingNotes: boolean;
  exportDisabled: boolean;
  onCreateGlobalNote: () => void;
  onExportNotes: (options: ExportNotesOptions) => void;
}

export function AnnotationsToolbar({
  filterText,
  onFilterTextChange,
  annFilter,
  onAnnFilterChange,
  noteTags,
  highlights,
  threads,
  commentedCount,
  plainHighlightsCount,
  noteTagsCount,
  visibleCount,
  totalNotesCount,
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

  const typeChips: Array<{
    key: 'commented' | 'highlight_only' | 'note_tag' | 'textbox' | 'all';
    label: string;
    count?: number;
    activeClass: string;
    toggleToAll?: boolean;
  }> = [
    {
      key: 'commented',
      label: '批注',
      count: commentedCount,
      activeClass: 'bg-[#D97706] text-white',
    },
    {
      key: 'highlight_only',
      label: '纯高亮',
      count: plainHighlightsCount,
      activeClass: 'bg-[#D97706] text-white',
    },
    {
      key: 'note_tag',
      label: '精读笔记',
      count: noteTagsCount,
      activeClass: 'bg-[#D97706] text-white',
      toggleToAll: true,
    },
    {
      key: 'textbox',
      label: '文字框',
      activeClass: 'bg-[#D97706] text-white',
      toggleToAll: true,
    },
    {
      key: 'all',
      label: '全部',
      activeClass: 'bg-[#1C1917] text-white',
    },
  ];

  const countText =
    annFilter === 'all' && !filterText.trim()
      ? `共 ${totalNotesCount} 条`
      : `${visibleCount}/${totalNotesCount} 条`;

  return (
    <div className="px-2.5 pt-2.5 pb-2 border-b border-[#E6E4DD] bg-[#FAF9F6] space-y-2 shrink-0">
      {/* Search + New Global Note + Export Notes Popover */}
      <div ref={exportWrapRef} className="relative flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => onFilterTextChange(e.target.value)}
            placeholder="筛选精读笔记、高亮或页码…"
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

        <button
          type="button"
          onClick={onCreateGlobalNote}
          title="新建全篇主题精读笔记（不绑定 PDF 区域）"
          aria-label="新建主题笔记"
          className="ios-press h-7.5 px-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7] text-[#92400E] text-[11.5px] font-medium inline-flex items-center gap-0.5 cursor-pointer shrink-0 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">笔记</span>
        </button>

        <button
          type="button"
          disabled={exportDisabled}
          aria-haspopup="dialog"
          aria-expanded={exportMenuOpen}
          onClick={() => setExportMenuOpen((v) => !v)}
          title="选择内容并导出为 Obsidian/Notion Markdown 笔记"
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
            aria-label="导出笔记选项"
            className="ios-floating-menu ios-popover-enter absolute right-0 top-full mt-1.5 z-40 w-[248px] max-w-full rounded-2xl p-3 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[#E6E4DD]">
              <span className="text-[12px] font-semibold text-[#1F2328]">
                导出 Markdown 笔记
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
                    <span>精读笔记与批注</span>
                    <span className="font-mono tabular-nums text-[10.5px] text-[#8C959F]">
                      {exportSummary.commentsCount}
                    </span>
                  </span>
                  <span className="block text-[10.5px] text-[#8C959F]">
                    含全篇/区域精读笔记、带评论高亮与文字框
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
                    <span>附带来源 AI 对话记录</span>
                    <span className="font-mono tabular-nums text-[10.5px] text-[#8C959F]">
                      {exportSummary.aiChatsCount}
                    </span>
                  </span>
                  <span className="block text-[10.5px] text-[#8C959F]">
                    默认关闭；勾选时按 source_refs 按需拉取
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

      {/* 第 1 行：类型胶囊（允许换行适配窄侧栏） */}
      <div className="flex flex-wrap items-center gap-1">
        {typeChips.map((chip) => {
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

      {/* 第 2 行：5 色圆点 + 紧凑条数统计 */}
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
    </div>
  );
}
