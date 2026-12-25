import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BookOpen,
  BookX,
  CheckCircle2,
  FolderInput,
  Pencil,
  Tags,
  Trash2,
} from 'lucide-react';
import type { PaperItem, ReadingStatus } from '../../types/workbench';
import { getEffectiveReadingStatus } from '../../utils/taxonomy';

interface PaperContextMenuProps {
  x: number;
  y: number;
  paper: PaperItem;
  onClose: () => void;
  onOpenReader: () => void;
  onChangeReadingStatus: (next: ReadingStatus) => void;
  onOpenFolderPopover: (anchorRect: DOMRect) => void;
  onOpenTagPopover: (anchorRect: DOMRect) => void;
  onRename: () => void;
  onRemove: () => void;
}

export function PaperContextMenu({
  x,
  y,
  paper,
  onClose,
  onOpenReader,
  onChangeReadingStatus,
  onOpenFolderPopover,
  onOpenTagPopover,
  onRename,
  onRemove,
}: PaperContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: y, left: x });

  const status = getEffectiveReadingStatus(paper);
  const onShelf = status === 'READING';
  const isCompleted = status === 'COMPLETED' || Boolean(paper.is_completed);

  useLayoutEffect(() => {
    const el = menuRef.current;
    const width = el?.offsetWidth ?? 196;
    const height = el?.offsetHeight ?? 250;
    const left = Math.min(x, Math.max(8, window.innerWidth - width - 8));
    const top = Math.min(y, Math.max(8, window.innerHeight - height - 8));
    setPos({ top, left });
  }, [x, y]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [onClose]);

  const makePointRect = () => new DOMRect(pos.left, pos.top, 8, 8);

  return (
    <div
      ref={menuRef}
      role="menu"
      style={{ top: pos.top, left: pos.left }}
      onClick={(e) => e.stopPropagation()}
      className="ios-popover-enter ios-floating-menu fixed z-50 w-[196px] rounded-2xl p-1.5 space-y-0.5 text-[12.5px]"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onOpenReader();
          onClose();
        }}
        className="w-full h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[#1F2328] flex items-center gap-2 cursor-pointer"
      >
        <BookOpen className="w-3.5 h-3.5 text-[#D97706]" />
        <span>打开阅读</span>
      </button>

      <div className="h-px bg-[#ECEAE4] my-1 mx-1.5" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          const rect = makePointRect();
          onClose();
          onOpenFolderPopover(rect);
        }}
        className="w-full h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[#1F2328] flex items-center gap-2 cursor-pointer"
      >
        <FolderInput className="w-3.5 h-3.5 text-[#D97706]" />
        <span>移动到合集…</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          const rect = makePointRect();
          onClose();
          onOpenTagPopover(rect);
        }}
        className="w-full h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[#1F2328] flex items-center gap-2 cursor-pointer"
      >
        <Tags className="w-3.5 h-3.5 text-[#B45309]" />
        <span>管理标签…</span>
      </button>

      <div className="h-px bg-[#ECEAE4] my-1 mx-1.5" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onChangeReadingStatus(onShelf ? 'LIBRARY' : 'READING');
          onClose();
        }}
        className="w-full h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[#1F2328] flex items-center gap-2 cursor-pointer"
      >
        {onShelf ? (
          <>
            <BookX className="w-3.5 h-3.5 text-[#57606A]" />
            <span>移回论文库</span>
          </>
        ) : (
          <>
            <BookOpen className="w-3.5 h-3.5 text-[#D97706]" />
            <span>移入在读书架</span>
          </>
        )}
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onChangeReadingStatus(isCompleted ? 'READING' : 'COMPLETED');
          onClose();
        }}
        className="w-full h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[#1F2328] flex items-center gap-2 cursor-pointer"
      >
        <CheckCircle2 className="w-3.5 h-3.5 text-[#2E9E5B]" />
        <span>{isCompleted ? '取消已读完' : '标为已读完'}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onRename();
          onClose();
        }}
        className="w-full h-8 px-2.5 rounded-xl hover:bg-[#F5F3EE] text-[#1F2328] flex items-center gap-2 cursor-pointer"
      >
        <Pencil className="w-3.5 h-3.5 text-[#57606A]" />
        <span>重命名</span>
      </button>

      <div className="h-px bg-[#ECEAE4] my-1 mx-1.5" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onRemove();
          onClose();
        }}
        className="w-full h-8 px-2.5 rounded-xl hover:bg-[#FEF2F2] text-[#DC2626] flex items-center gap-2 cursor-pointer"
      >
        <Trash2 className="w-3.5 h-3.5" />
        <span>从论文库移除</span>
      </button>
    </div>
  );
}
