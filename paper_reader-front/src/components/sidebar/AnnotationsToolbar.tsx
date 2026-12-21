import { Download, Loader2, Search, X } from 'lucide-react';
import { HIGHLIGHT_COLORS } from '../../utils/highlights';
import type { AnnotationFilter } from './types';

interface AnnotationsToolbarProps {
  filterText: string;
  onFilterTextChange: (value: string) => void;
  annFilter: AnnotationFilter;
  onAnnFilterChange: (updater: (prev: AnnotationFilter) => AnnotationFilter) => void;
  exportingNotes: boolean;
  exportDisabled: boolean;
  onExportNotes: () => void;
}

export function AnnotationsToolbar({
  filterText,
  onFilterTextChange,
  annFilter,
  onAnnFilterChange,
  exportingNotes,
  exportDisabled,
  onExportNotes,
}: AnnotationsToolbarProps) {
  return (
    <div className="px-2.5 pt-2.5 pb-2 border-b border-[#E6E4DD] bg-[#FAF9F6] space-y-2 shrink-0">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => onFilterTextChange(e.target.value)}
            placeholder="筛选高亮、标签或页码…"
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
          disabled={exportDisabled}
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
            onClick={() => onAnnFilterChange(() => 'all')}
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
            onClick={() => onAnnFilterChange((v) => (v === 'ai' ? 'all' : 'ai'))}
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
            onClick={() => onAnnFilterChange((v) => (v === 'textbox' ? 'all' : 'textbox'))}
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
      </div>
    </div>
  );
}
