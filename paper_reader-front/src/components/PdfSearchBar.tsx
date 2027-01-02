import { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Loader2, Search, X } from 'lucide-react';

interface PdfSearchBarProps {
  open: boolean;
  focusTrigger: number;
  query: string;
  onQueryChange: (q: string) => void;
  currentIndex: number;
  totalMatches: number;
  searching: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export function PdfSearchBar({
  open,
  focusTrigger,
  query,
  onQueryChange,
  currentIndex,
  totalMatches,
  searching,
  onPrev,
  onNext,
  onClose,
}: PdfSearchBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      const id = window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 10);
      return () => window.clearTimeout(id);
    }
  }, [open, focusTrigger]);

  if (!open) return null;

  return (
    <div className="ios-search-enter absolute top-3 left-2 right-2 sm:left-auto sm:right-5 z-30 max-w-[calc(100%-16px)] sm:max-w-[calc(100%-40px)] bg-white border border-[#D1D5DB] rounded-xl shadow-[0_6px_22px_rgba(31,35,40,0.12)] px-2 sm:px-2.5 py-1.5 flex items-center gap-1 sm:gap-1.5">
      <Search className="w-3.5 h-3.5 text-[#8C959F] shrink-0" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (e.shiftKey) {
              onPrev();
            } else {
              onNext();
            }
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        placeholder="在当前 PDF 中搜索…"
        className="flex-1 min-w-0 sm:flex-initial sm:w-48 h-7 px-1 sm:px-1.5 text-[12.5px] bg-transparent text-[#1F2328] placeholder:text-[#8C959F] focus:outline-none"
      />

      {searching || query.trim() ? (
        <span className="shrink-0 whitespace-nowrap text-[11px] sm:text-[11.5px] font-mono tabular-nums text-[#57606A] px-1 sm:px-1.5 min-w-0 sm:min-w-[68px] text-center">
          {searching ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin inline text-[#D97706]" />
          ) : totalMatches > 0 ? (
            <>
              <span className="sm:hidden">{`${currentIndex + 1}/${totalMatches}`}</span>
              <span className="hidden sm:inline">{`第 ${currentIndex + 1} / ${totalMatches} 处`}</span>
            </>
          ) : (
            <>
              <span className="sm:hidden">0/0</span>
              <span className="hidden sm:inline">0 / 0 处</span>
            </>
          )}
        </span>
      ) : (
        <span className="hidden sm:inline-block shrink-0 min-w-[68px] px-1.5" aria-hidden="true" />
      )}

      <div className="w-px h-4 bg-[#E6E4DD] shrink-0" />

      <button
        type="button"
        disabled={totalMatches === 0}
        onClick={onPrev}
        title="上一处 (Shift+Enter)"
        className="shrink-0 h-6.5 w-6.5 rounded hover:bg-[#F5F3EE] disabled:opacity-35 text-[#57606A] inline-flex items-center justify-center cursor-pointer disabled:cursor-default"
      >
        <ChevronUp className="w-3.5 h-3.5" />
      </button>

      <button
        type="button"
        disabled={totalMatches === 0}
        onClick={onNext}
        title="下一处 (Enter)"
        className="shrink-0 h-6.5 w-6.5 rounded hover:bg-[#F5F3EE] disabled:opacity-35 text-[#57606A] inline-flex items-center justify-center cursor-pointer disabled:cursor-default"
      >
        <ChevronDown className="w-3.5 h-3.5" />
      </button>

      <button
        type="button"
        onClick={onClose}
        title="关闭搜索 (Esc)"
        className="shrink-0 h-6.5 w-6.5 rounded hover:bg-[#F5F3EE] text-[#57606A] inline-flex items-center justify-center cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
