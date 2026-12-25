import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { PaperTagItem, TagColor } from '../../types/workbench';
import { getTagDotColor } from '../../utils/taxonomy';
import { TagColorPicker, TaxonomyConfirmDeleteBar } from './TaxonomyEditors';

interface PaperTagPopoverProps {
  anchorRect: DOMRect;
  paperTitle: string;
  tags: PaperTagItem[];
  attachedTagIds: number[];
  onClose: () => void;
  onToggleTag: (tagId: number, attach: boolean) => Promise<void>;
  onCreateTag: (name: string, color: TagColor) => Promise<PaperTagItem>;
  onUpdateTag: (id: number, name: string, color: TagColor) => Promise<void>;
  onDeleteTag: (id: number) => Promise<void>;
}

export function PaperTagPopover({
  anchorRect,
  paperTitle,
  tags,
  attachedTagIds,
  onClose,
  onToggleTag,
  onCreateTag,
  onUpdateTag,
  onDeleteTag,
}: PaperTagPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({
    top: anchorRect.bottom + 6,
    left: anchorRect.left,
  });

  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<TagColor>('amber');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState('');
  const [editingColor, setEditingColor] = useState<TagColor>('amber');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const attachedSet = new Set(attachedTagIds);

  useLayoutEffect(() => {
    const el = popoverRef.current;
    const width = el?.offsetWidth ?? 284;
    const height = el?.offsetHeight ?? 320;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = anchorRect.left;
    if (left + width > vw - 12) left = Math.max(12, vw - width - 12);
    let top = anchorRect.bottom + 6;
    if (top + height > vh - 12) {
      top = Math.max(12, anchorRect.top - height - 6);
    }
    setPos({ top, left });
  }, [anchorRect, tags.length, editingId, confirmDeleteId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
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

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const created = await onCreateTag(trimmed, newColor);
      await onToggleTag(created.id, true);
      setNewName('');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async () => {
    const trimmed = editingName.trim();
    if (!trimmed || editingId === null || busy) return;
    setBusy(true);
    try {
      await onUpdateTag(editingId, trimmed, editingColor);
      setEditingId(null);
      setEditingName('');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async (id: number) => {
    if (busy) return;
    setBusy(true);
    try {
      await onDeleteTag(id);
      setConfirmDeleteId(null);
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (tagId: number) => {
    if (busy) return;
    setBusy(true);
    try {
      await onToggleTag(tagId, !attachedSet.has(tagId));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="管理论文标签"
      style={{ top: pos.top, left: pos.left }}
      onClick={(e) => e.stopPropagation()}
      className="ios-popover-enter ios-floating-menu fixed z-50 w-[288px] rounded-2xl p-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-[#1F2328]">标签操作</div>
          <div className="text-[11px] text-[#8C959F] truncate" title={paperTitle}>
            {paperTitle}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭标签面板"
          className="p-1 rounded-lg text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Create New Tag */}
      <div className="p-2 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-2">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={newName}
            autoFocus
            maxLength={64}
            placeholder="新建标签并贴到这篇论文…"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleCreate();
            }}
            className="ios-input flex-1 min-w-0 h-7.5 px-2.5 text-[12px]"
          />
          <button
            type="button"
            disabled={busy || !newName.trim()}
            onClick={() => void handleCreate()}
            aria-label="创建并添加标签"
            className="h-7.5 px-2 rounded-lg bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 text-white text-[11.5px] font-medium inline-flex items-center gap-0.5 cursor-pointer shrink-0"
          >
            <Plus className="w-3 h-3" />
            <span>添加</span>
          </button>
        </div>
        <TagColorPicker value={newColor} onChange={setNewColor} />
      </div>

      {/* Tag List: Toggle / Edit Name & Color / Delete */}
      <div className="max-h-[220px] overflow-y-auto space-y-1 pr-0.5">
        {tags.length === 0 ? (
          <p className="py-3 text-center text-[11.5px] text-[#8C959F]">
            还没有标签，在上方输入即可创建
          </p>
        ) : (
          tags.map((tag) => {
            const attached = attachedSet.has(tag.id);
            const isEditing = editingId === tag.id;
            const isConfirming = confirmDeleteId === tag.id;

            if (isEditing) {
              return (
                <div
                  key={tag.id}
                  className="p-2 rounded-xl bg-[#FAF9F6] border border-[#FDE68A] space-y-1.5"
                >
                  <input
                    type="text"
                    value={editingName}
                    autoFocus
                    maxLength={64}
                    onChange={(e) => setEditingName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveEdit();
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    className="ios-input w-full h-7 px-2 text-[12px]"
                  />
                  <div className="flex items-center justify-between gap-1">
                    <TagColorPicker value={editingColor} onChange={setEditingColor} size="sm" />
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="h-6 px-1.5 rounded text-[11px] text-[#8C959F] cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={busy || !editingName.trim()}
                        onClick={() => void handleSaveEdit()}
                        className="h-6 px-2 rounded bg-[#D97706] text-white text-[11px] font-medium cursor-pointer disabled:opacity-45"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <div key={tag.id} className="space-y-1">
                <div
                  className={`group/item h-8 px-2 rounded-xl flex items-center justify-between gap-1.5 transition-colors ${
                    attached
                      ? 'bg-[#FFFBEB] border border-[#FDE68A]'
                      : 'hover:bg-[#F5F3EE] border border-transparent'
                  }`}
                >
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggle(tag.id)}
                    className="flex-1 min-w-0 flex items-center gap-2 text-left text-[12.5px] cursor-pointer"
                  >
                    <span
                      className={`w-4 h-4 rounded-[5px] border inline-flex items-center justify-center shrink-0 ${
                        attached
                          ? 'bg-[#D97706] border-[#D97706] text-white'
                          : 'border-[#D1D5DB] bg-white'
                      }`}
                    >
                      {attached && <Check className="w-2.5 h-2.5 stroke-[2.8]" />}
                    </span>
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: getTagDotColor(tag.color) }}
                    />
                    <span className="truncate text-[#1F2328]">#{tag.name}</span>
                  </button>

                  <div className="flex items-center gap-0.5 shrink-0 opacity-70 group-hover/item:opacity-100">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(tag.id);
                        setEditingName(tag.name);
                        setEditingColor(tag.color);
                        setConfirmDeleteId(null);
                      }}
                      title="重命名或改色"
                      aria-label={`编辑标签 ${tag.name}`}
                      className="w-5.5 h-5.5 rounded-md hover:bg-black/5 text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(isConfirming ? null : tag.id)}
                      title="删除标签"
                      aria-label={`删除标签 ${tag.name}`}
                      className="w-5.5 h-5.5 rounded-md hover:bg-[#FEF2F2] text-[#8C959F] hover:text-[#DC2626] inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {isConfirming && (
                  <TaxonomyConfirmDeleteBar
                    indentPx={4}
                    message="从全部论文删除？"
                    confirmLabel="确认"
                    busy={busy}
                    onCancel={() => setConfirmDeleteId(null)}
                    onConfirm={() => void handleConfirmDelete(tag.id)}
                  />
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
