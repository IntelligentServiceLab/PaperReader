import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Folder,
  FolderInput,
  FolderMinus,
  FolderPlus,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { CollectionItem } from '../../types/workbench';
import {
  buildCollectionTree,
  flattenCollectionTree,
  MAX_COLLECTION_DEPTH,
} from '../../utils/taxonomy';
import { TaxonomyConfirmDeleteBar } from './TaxonomyEditors';

type FolderOpMode = 'move' | 'multi';

interface PaperFolderPopoverProps {
  anchorRect: DOMRect;
  paperTitle: string;
  collections: CollectionItem[];
  attachedCollectionIds: number[];
  activeCollectionId: number | null;
  onClose: () => void;
  onMoveToFolder: (targetCollectionId: number | null) => Promise<void>;
  onToggleFolder: (collectionId: number, attach: boolean) => Promise<void>;
  onCreateCollection: (name: string, parentId: number | null) => Promise<CollectionItem>;
  onRenameCollection: (id: number, name: string) => Promise<void>;
  onDeleteCollection: (id: number) => Promise<void>;
}

export function PaperFolderPopover({
  anchorRect,
  paperTitle,
  collections,
  attachedCollectionIds,
  activeCollectionId,
  onClose,
  onMoveToFolder,
  onToggleFolder,
  onCreateCollection,
  onRenameCollection,
  onDeleteCollection,
}: PaperFolderPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({
    top: anchorRect.bottom + 6,
    left: anchorRect.left,
  });

  const [opMode, setOpMode] = useState<FolderOpMode>('move');
  const [newName, setNewName] = useState('');
  const [newParentId, setNewParentId] = useState<number | null>(activeCollectionId);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const attachedSet = useMemo(() => new Set(attachedCollectionIds), [attachedCollectionIds]);
  const flatTree = useMemo(
    () => flattenCollectionTree(buildCollectionTree(collections)),
    [collections]
  );

  useLayoutEffect(() => {
    const el = popoverRef.current;
    const width = el?.offsetWidth ?? 296;
    const height = el?.offsetHeight ?? 340;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = anchorRect.left;
    if (left + width > vw - 12) left = Math.max(12, vw - width - 12);
    let top = anchorRect.bottom + 6;
    if (top + height > vh - 12) {
      top = Math.max(12, anchorRect.top - height - 6);
    }
    setPos({ top, left });
  }, [anchorRect, collections.length, editingId, confirmDeleteId]);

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

  const handleFolderClick = async (folderId: number) => {
    if (busy) return;
    setBusy(true);
    try {
      if (opMode === 'move') {
        await onMoveToFolder(folderId);
        onClose();
      } else {
        await onToggleFolder(folderId, !attachedSet.has(folderId));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const created = await onCreateCollection(trimmed, newParentId);
      if (opMode === 'move') {
        await onMoveToFolder(created.id);
        onClose();
      } else {
        await onToggleFolder(created.id, true);
        setNewName('');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRename = async () => {
    const trimmed = editingName.trim();
    if (!trimmed || editingId === null || busy) return;
    setBusy(true);
    try {
      await onRenameCollection(editingId, trimmed);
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
      await onDeleteCollection(id);
      setConfirmDeleteId(null);
      if (newParentId === id) setNewParentId(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="移动或管理合集"
      style={{ top: pos.top, left: pos.left }}
      onClick={(e) => e.stopPropagation()}
      className="ios-popover-enter ios-floating-menu fixed z-50 w-[300px] rounded-2xl p-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-[#1F2328]">文件夹操作</div>
          <div className="text-[11px] text-[#8C959F] truncate" title={paperTitle}>
            {paperTitle}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭文件夹面板"
          className="p-1 rounded-lg text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Mode Switch: Move (file-explorer feel) vs Multi-folder shortcut */}
      <div className="ios-segment grid grid-cols-2">
        <button
          type="button"
          onClick={() => setOpMode('move')}
          className={`h-7 rounded-[9px] text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
            opMode === 'move' ? 'ios-segment-active' : 'text-[#57606A]'
          }`}
        >
          <FolderInput className="w-3 h-3 text-[#D97706]" />
          <span>移动到</span>
        </button>
        <button
          type="button"
          onClick={() => setOpMode('multi')}
          className={`h-7 rounded-[9px] text-[11.5px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
            opMode === 'multi' ? 'ios-segment-active' : 'text-[#57606A]'
          }`}
        >
          <FolderPlus className="w-3 h-3 text-[#D97706]" />
          <span>多合集归类</span>
        </button>
      </div>

      {/* Quick Remove / Unclassify */}
      {attachedCollectionIds.length > 0 && (
        <div className="flex items-center gap-1.5">
          {activeCollectionId !== null && attachedSet.has(activeCollectionId) && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onToggleFolder(activeCollectionId, false);
                  onClose();
                } finally {
                  setBusy(false);
                }
              }}
              className="flex-1 h-7 px-2 rounded-lg border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F5F3EE] text-[11px] text-[#57606A] inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <FolderMinus className="w-3 h-3" />
              <span>移出当前合集</span>
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onMoveToFolder(null);
                onClose();
              } finally {
                setBusy(false);
              }
            }}
            className="flex-1 h-7 px-2 rounded-lg border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F5F3EE] text-[11px] text-[#57606A] inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            <FolderMinus className="w-3 h-3" />
            <span>移回未分类</span>
          </button>
        </div>
      )}

      {/* Folder Tree */}
      <div className="max-h-[210px] overflow-y-auto space-y-0.5 pr-0.5">
        {flatTree.length === 0 ? (
          <p className="py-3 text-center text-[11.5px] text-[#8C959F]">
            暂无文件夹，在下方新建并直接移入
          </p>
        ) : (
          flatTree.map(({ item, depth }) => {
            const attached = attachedSet.has(item.id);
            const isEditing = editingId === item.id;
            const isConfirming = confirmDeleteId === item.id;

            if (isEditing) {
              return (
                <div
                  key={item.id}
                  style={{ paddingLeft: `${6 + (depth - 1) * 14}px` }}
                  className="flex items-center gap-1 py-0.5"
                >
                  <input
                    type="text"
                    value={editingName}
                    autoFocus
                    maxLength={100}
                    onChange={(e) => setEditingName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveRename();
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    className="ios-input flex-1 min-w-0 h-7 px-2 text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveRename()}
                    className="h-6.5 w-6.5 rounded-lg bg-[#D97706] text-white inline-flex items-center justify-center cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="h-6.5 w-6.5 rounded-lg text-[#8C959F] inline-flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            }

            return (
              <div key={item.id} className="space-y-0.5">
                <div
                  style={{ paddingLeft: `${6 + (depth - 1) * 14}px` }}
                  className={`group/fol h-8 pr-1.5 rounded-xl flex items-center justify-between gap-1 transition-colors ${
                    attached
                      ? 'bg-[#FFFBEB] border border-[#FDE68A]'
                      : 'hover:bg-[#F5F3EE] border border-transparent'
                  }`}
                >
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleFolderClick(item.id)}
                    className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-[12.5px] cursor-pointer"
                  >
                    {opMode === 'multi' && (
                      <span
                        className={`w-4 h-4 rounded-[5px] border inline-flex items-center justify-center shrink-0 ${
                          attached
                            ? 'bg-[#D97706] border-[#D97706] text-white'
                            : 'border-[#D1D5DB] bg-white'
                        }`}
                      >
                        {attached && <Check className="w-2.5 h-2.5 stroke-[2.8]" />}
                      </span>
                    )}
                    <Folder className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                    <span className="truncate text-[#1F2328]">{item.name}</span>
                    {opMode === 'move' && attached && (
                      <span className="text-[10px] text-[#B45309] shrink-0">当前</span>
                    )}
                  </button>

                  <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover/fol:opacity-100 focus-within:opacity-100 transition-opacity">
                    {depth < MAX_COLLECTION_DEPTH && (
                      <button
                        type="button"
                        onClick={() => setNewParentId(item.id)}
                        title="在此下新建子文件夹"
                        className="w-5 h-5 rounded hover:bg-black/5 text-[#8C959F] hover:text-[#B45309] inline-flex items-center justify-center cursor-pointer"
                      >
                        <FolderPlus className="w-2.5 h-2.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(item.id);
                        setEditingName(item.name);
                        setConfirmDeleteId(null);
                      }}
                      title="重命名文件夹"
                      className="w-5 h-5 rounded hover:bg-black/5 text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer"
                    >
                      <Pencil className="w-2.5 h-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(isConfirming ? null : item.id)}
                      title="删除文件夹（不删论文）"
                      className="w-5 h-5 rounded hover:bg-[#FEF2F2] text-[#8C959F] hover:text-[#DC2626] inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  </div>
                </div>

                {isConfirming && (
                  <TaxonomyConfirmDeleteBar
                    indentPx={8 + (depth - 1) * 14}
                    message="删除合集不删论文"
                    confirmLabel="删除"
                    busy={busy}
                    onCancel={() => setConfirmDeleteId(null)}
                    onConfirm={() => void handleConfirmDelete(item.id)}
                  />
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Create New Folder & Move/Attach */}
      <div className="pt-2 border-t border-[#E6E4DD] space-y-1.5">
        {newParentId !== null && (
          <div className="flex items-center justify-between text-[11px] text-[#8C959F]">
            <span className="truncate">
              父目录：{collections.find((c) => c.id === newParentId)?.name ?? '顶级'}
            </span>
            <button
              type="button"
              onClick={() => setNewParentId(null)}
              className="text-[#B45309] hover:underline cursor-pointer shrink-0"
            >
              改为顶级
            </button>
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={newName}
            maxLength={100}
            placeholder={opMode === 'move' ? '新建文件夹并移入…' : '新建文件夹并加入…'}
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
            className="h-7.5 px-2 rounded-lg bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 text-white text-[11.5px] font-medium inline-flex items-center gap-0.5 cursor-pointer shrink-0"
          >
            <Plus className="w-3 h-3" />
            <span>新建</span>
          </button>
        </div>
      </div>
    </div>
  );
}
