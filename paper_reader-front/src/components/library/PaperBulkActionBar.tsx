import {
  BookOpen,
  CheckCircle2,
  FolderPlus,
  Library,
  Tags,
  X,
} from 'lucide-react';

interface PaperBulkActionBarProps {
  selectedCount: number;
  busy: boolean;
  showMoveToReading?: boolean;
  showMoveToLibrary?: boolean;
  showMarkCompleted?: boolean;
  onMoveToReading: () => void;
  onMoveToLibrary: () => void;
  onMarkCompleted: () => void;
  onOpenAddCollections: () => void;
  onOpenAddTags: () => void;
  onClearSelection: () => void;
}

export function PaperBulkActionBar({
  selectedCount,
  busy,
  showMoveToReading = true,
  showMoveToLibrary = true,
  showMarkCompleted = true,
  onMoveToReading,
  onMoveToLibrary,
  onMarkCompleted,
  onOpenAddCollections,
  onOpenAddTags,
  onClearSelection,
}: PaperBulkActionBarProps) {
  if (selectedCount <= 0) return null;

  return (
    <div className="ios-pill-enter ios-bulk-bar fixed bottom-5 left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-24px)] rounded-2xl px-3 py-2 flex items-center gap-1.5 sm:gap-2 overflow-x-auto no-scrollbar">
      <span className="px-2.5 py-1 rounded-full bg-[#FEF3C7] text-[#B45309] text-[12px] font-semibold font-mono tabular-nums whitespace-nowrap shrink-0">
        已选 {selectedCount} 篇
      </span>

      <div className="w-px h-5 bg-[#E6E4DD] shrink-0" />

      {showMoveToReading && (
        <button
          type="button"
          disabled={busy}
          onClick={onMoveToReading}
          className="ios-press h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[12px] font-medium text-[#1F2328] whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 shrink-0"
        >
          <BookOpen className="w-3.5 h-3.5 text-[#D97706]" />
          <span>移入在读</span>
        </button>
      )}

      {showMoveToLibrary && (
        <button
          type="button"
          disabled={busy}
          onClick={onMoveToLibrary}
          className="ios-press h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[12px] font-medium text-[#1F2328] whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 shrink-0"
        >
          <Library className="w-3.5 h-3.5 text-[#57606A]" />
          <span>移回论文库</span>
        </button>
      )}

      <button
        type="button"
        disabled={busy}
        onClick={onOpenAddCollections}
        className="ios-press h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[12px] font-medium text-[#1F2328] whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 shrink-0"
      >
        <FolderPlus className="w-3.5 h-3.5 text-[#D97706]" />
        <span>加入合集</span>
      </button>

      <button
        type="button"
        disabled={busy}
        onClick={onOpenAddTags}
        className="ios-press h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[12px] font-medium text-[#1F2328] whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 shrink-0"
      >
        <Tags className="w-3.5 h-3.5 text-[#B45309]" />
        <span>打标签</span>
      </button>

      {showMarkCompleted && (
        <button
          type="button"
          disabled={busy}
          onClick={onMarkCompleted}
          className="ios-press h-8 px-2.5 rounded-xl hover:bg-[#ECFDF5] text-[12px] font-medium text-[#047857] whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 shrink-0"
        >
          <CheckCircle2 className="w-3.5 h-3.5 text-[#2E9E5B]" />
          <span>标为已读完</span>
        </button>
      )}

      <div className="w-px h-5 bg-[#E6E4DD] shrink-0" />

      <button
        type="button"
        onClick={onClearSelection}
        aria-label="取消选择"
        className="ios-press h-8 px-2 rounded-xl hover:bg-[#F5F3EE] text-[12px] text-[#8C959F] hover:text-[#1F2328] whitespace-nowrap inline-flex items-center gap-1 cursor-pointer shrink-0"
      >
        <X className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">取消</span>
      </button>
    </div>
  );
}
