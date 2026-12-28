import { useMemo, useState, type DragEvent } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Inbox,
  Library,
  Pencil,
  Plus,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { CollectionItem, PaperTagItem, TagColor } from '../../types/workbench';
import {
  buildCollectionTree,
  type CollectionTreeNode,
  getTagDotColor,
  MAX_COLLECTION_DEPTH,
  READING_SHELF_LIMIT,
} from '../../utils/taxonomy';
import { TagColorPicker, TaxonomyConfirmDeleteBar } from './TaxonomyEditors';

export type CoreLibraryView = 'READING' | 'ALL' | 'UNCLASSIFIED' | 'COMPLETED';

export interface LibrarySidebarCounts {
  reading: number;
  all: number;
  unclassified: number;
  completed: number;
}

interface LibrarySidebarProps {
  activeCoreView: CoreLibraryView;
  selectedCollectionId: number | null;
  selectedTagIds: number[];
  counts: LibrarySidebarCounts;
  collections: CollectionItem[];
  collectionPaperCounts: Map<number, number>;
  tags: PaperTagItem[];
  tagPaperCounts: Map<number, number>;
  open: boolean;
  onClose: () => void;
  onSelectCoreView: (view: CoreLibraryView) => void;
  onSelectCollection: (collectionId: number | null) => void;
  onToggleTag: (tagId: number) => void;
  onCreateCollection: (name: string, parentId: number | null) => Promise<void>;
  onRenameCollection: (id: number, name: string) => Promise<void>;
  onDeleteCollection: (id: number) => Promise<void>;
  onCreateTag: (name: string, color: TagColor) => Promise<void>;
  onUpdateTag: (id: number, name: string, color: TagColor) => Promise<void>;
  onDeleteTag: (id: number) => Promise<void>;
  onDropPapersOnCore?: (view: CoreLibraryView, e: DragEvent<HTMLElement>) => void;
  onDropPapersOnCollection?: (collectionId: number, e: DragEvent<HTMLElement>) => void;
}

function closeOnCompactViewport(onClose: () => void) {
  if (typeof window !== 'undefined' && window.innerWidth < 1024) {
    onClose();
  }
}

export function LibrarySidebar({
  activeCoreView,
  selectedCollectionId,
  selectedTagIds,
  counts,
  collections,
  collectionPaperCounts,
  tags,
  tagPaperCounts,
  open,
  onClose,
  onSelectCoreView,
  onSelectCollection,
  onToggleTag,
  onCreateCollection,
  onRenameCollection,
  onDeleteCollection,
  onCreateTag,
  onUpdateTag,
  onDeleteTag,
  onDropPapersOnCore,
  onDropPapersOnCollection,
}: LibrarySidebarProps) {
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [addingColParent, setAddingColParent] = useState<number | 'root' | null>(null);
  const [newColName, setNewColName] = useState('');
  const [editingColId, setEditingColId] = useState<number | null>(null);
  const [editingColName, setEditingColName] = useState('');
  const [confirmDeleteColId, setConfirmDeleteColId] = useState<number | null>(null);

  const [addingTag, setAddingTag] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState<TagColor>('amber');
  const [editingTagId, setEditingTagId] = useState<number | null>(null);
  const [editingTagName, setEditingTagName] = useState('');
  const [editingTagColor, setEditingTagColor] = useState<TagColor>('amber');
  const [confirmDeleteTagId, setConfirmDeleteTagId] = useState<number | null>(null);

  const [busy, setBusy] = useState(false);

  const tree = useMemo(() => buildCollectionTree(collections), [collections]);

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submitCreateCollection = async () => {
    const trimmed = newColName.trim();
    if (!trimmed || busy) return;
    const parentId = addingColParent === 'root' ? null : addingColParent;
    setBusy(true);
    try {
      await onCreateCollection(trimmed, parentId);
      if (parentId !== null) {
        setExpandedIds((prev) => new Set(prev).add(parentId));
      }
      setNewColName('');
      setAddingColParent(null);
    } finally {
      setBusy(false);
    }
  };

  const submitRenameCollection = async () => {
    const trimmed = editingColName.trim();
    if (!trimmed || editingColId === null || busy) return;
    setBusy(true);
    try {
      await onRenameCollection(editingColId, trimmed);
      setEditingColId(null);
      setEditingColName('');
    } finally {
      setBusy(false);
    }
  };

  const submitDeleteCollection = async (id: number) => {
    if (busy) return;
    setBusy(true);
    try {
      await onDeleteCollection(id);
      setConfirmDeleteColId(null);
    } finally {
      setBusy(false);
    }
  };

  const submitCreateTag = async () => {
    const trimmed = newTagName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onCreateTag(trimmed, newTagColor);
      setNewTagName('');
      setNewTagColor('amber');
      setAddingTag(false);
    } finally {
      setBusy(false);
    }
  };

  const submitUpdateTag = async () => {
    const trimmed = editingTagName.trim();
    if (!trimmed || editingTagId === null || busy) return;
    setBusy(true);
    try {
      await onUpdateTag(editingTagId, trimmed, editingTagColor);
      setEditingTagId(null);
      setEditingTagName('');
    } finally {
      setBusy(false);
    }
  };

  const submitDeleteTag = async (id: number) => {
    if (busy) return;
    setBusy(true);
    try {
      await onDeleteTag(id);
      setConfirmDeleteTagId(null);
    } finally {
      setBusy(false);
    }
  };

  const renderCoreNavItem = (
    view: CoreLibraryView,
    label: string,
    icon: React.ReactNode,
    badge: string
  ) => {
    const active = selectedCollectionId === null && activeCoreView === view;
    const canDrop = Boolean(onDropPapersOnCore) && view !== 'ALL';
    const isDropActive = dropTargetKey === `core:${view}`;
    return (
      <button
        key={view}
        type="button"
        onDragOver={(e) => {
          if (!canDrop) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDropTargetKey(`core:${view}`);
        }}
        onDragLeave={() => {
          if (dropTargetKey === `core:${view}`) setDropTargetKey(null);
        }}
        onDrop={(e) => {
          if (!canDrop || !onDropPapersOnCore) return;
          e.preventDefault();
          setDropTargetKey(null);
          onDropPapersOnCore(view, e);
        }}
        onClick={() => {
          onSelectCoreView(view);
          closeOnCompactViewport(onClose);
        }}
        className={`ios-press w-full h-8.5 px-2.5 rounded-xl flex items-center justify-between gap-2 text-[13px] cursor-pointer ${
          isDropActive
            ? 'bg-[#FEF3C7] text-[#B45309] font-medium border border-[#D97706] ring-2 ring-[#D97706]/25'
            : active
              ? 'bg-[#FFFBEB] text-[#B45309] font-medium border border-[#FDE68A]'
              : 'text-[#57606A] hover:bg-[#F5F3EE] hover:text-[#1F2328] border border-transparent'
        }`}
      >
        <span className="inline-flex items-center gap-2 min-w-0 truncate">
          {icon}
          <span className="truncate">{label}</span>
        </span>
        <span
          className={`px-1.5 py-0.2 rounded-full text-[11px] font-mono tabular-nums shrink-0 ${
            isDropActive || active ? 'bg-[#FEF3C7] text-[#B45309]' : 'bg-black/5 text-[#8C959F]'
          }`}
        >
          {isDropActive ? (view === 'UNCLASSIFIED' ? '移出' : '放入') : badge}
        </span>
      </button>
    );
  };

  const renderCollectionNode = (node: CollectionTreeNode) => {
    const { item, depth, children } = node;
    const isExpanded = expandedIds.has(item.id);
    const hasChildren = children.length > 0;
    const isSelected = selectedCollectionId === item.id;
    const isEditing = editingColId === item.id;
    const isConfirmingDelete = confirmDeleteColId === item.id;
    const count = collectionPaperCounts.get(item.id) ?? item.paper_count ?? 0;

    return (
      <div key={item.id} className="space-y-0.5">
        {isEditing ? (
          <div
            style={{ paddingLeft: `${8 + (depth - 1) * 14}px` }}
            className="flex items-center gap-1 pr-1 py-0.5"
          >
            <input
              type="text"
              value={editingColName}
              autoFocus
              maxLength={100}
              onChange={(e) => setEditingColName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitRenameCollection();
                if (e.key === 'Escape') setEditingColId(null);
              }}
              className="ios-input flex-1 min-w-0 h-7 px-2 text-[12px]"
            />
            <button
              type="button"
              onClick={() => void submitRenameCollection()}
              aria-label="保存合集名称"
              className="h-6.5 w-6.5 rounded-lg bg-[#D97706] text-white inline-flex items-center justify-center cursor-pointer shrink-0"
            >
              <Check className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => setEditingColId(null)}
              aria-label="取消重命名"
              className="h-6.5 w-6.5 rounded-lg text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        ) : (
          <div
            style={{ paddingLeft: `${6 + (depth - 1) * 14}px` }}
            onDragOver={(e) => {
              if (!onDropPapersOnCollection) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = e.ctrlKey || e.metaKey ? 'copy' : 'move';
              setDropTargetKey(`col:${item.id}`);
            }}
            onDragLeave={() => {
              if (dropTargetKey === `col:${item.id}`) setDropTargetKey(null);
            }}
            onDrop={(e) => {
              if (!onDropPapersOnCollection) return;
              e.preventDefault();
              setDropTargetKey(null);
              onDropPapersOnCollection(item.id, e);
            }}
            className={`group/col h-8 pr-1.5 rounded-xl flex items-center gap-1 text-[12.5px] transition-colors ${
              dropTargetKey === `col:${item.id}`
                ? 'bg-[#FEF3C7] text-[#B45309] font-medium border border-[#D97706] ring-2 ring-[#D97706]/25'
                : isSelected
                  ? 'bg-[#FFFBEB] text-[#B45309] font-medium border border-[#FDE68A]'
                  : 'text-[#57606A] hover:bg-[#F5F3EE] hover:text-[#1F2328] border border-transparent'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                if (hasChildren) toggleExpand(item.id);
              }}
              aria-label={isExpanded ? '收起子合集' : '展开子合集'}
              className={`w-4.5 h-4.5 rounded flex items-center justify-center shrink-0 ${
                hasChildren
                  ? 'text-[#8C959F] hover:text-[#1F2328] cursor-pointer'
                  : 'opacity-0 pointer-events-none'
              }`}
            >
              {isExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                onSelectCollection(item.id);
                closeOnCompactViewport(onClose);
              }}
              className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
            >
              {isSelected || (hasChildren && isExpanded) ? (
                <FolderOpen className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
              ) : (
                <Folder className="w-3.5 h-3.5 text-[#D97706]/80 shrink-0" />
              )}
              <span className="truncate">{item.name}</span>
            </button>

            <div className="hidden group-hover/col:flex items-center gap-0.5 shrink-0">
              {depth < MAX_COLLECTION_DEPTH && (
                <button
                  type="button"
                  onClick={() => {
                    setAddingColParent(item.id);
                    setNewColName('');
                    setExpandedIds((prev) => new Set(prev).add(item.id));
                  }}
                  title="新建子合集"
                  aria-label="新建子合集"
                  className="w-5.5 h-5.5 rounded-md hover:bg-black/5 text-[#8C959F] hover:text-[#B45309] inline-flex items-center justify-center cursor-pointer"
                >
                  <FolderPlus className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setEditingColId(item.id);
                  setEditingColName(item.name);
                  setConfirmDeleteColId(null);
                }}
                title="重命名合集"
                aria-label="重命名合集"
                className="w-5.5 h-5.5 rounded-md hover:bg-black/5 text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteColId(isConfirmingDelete ? null : item.id)}
                title="删除合集（不删除论文）"
                aria-label="删除合集"
                className="w-5.5 h-5.5 rounded-md hover:bg-[#FEF2F2] text-[#8C959F] hover:text-[#DC2626] inline-flex items-center justify-center cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>

            <span className="group-hover/col:hidden px-1.5 rounded-full text-[10.5px] font-mono tabular-nums text-[#8C959F] shrink-0">
              {dropTargetKey === `col:${item.id}`
                ? selectedCollectionId !== null && selectedCollectionId !== item.id
                  ? '移入'
                  : '放入'
                : count}
            </span>
          </div>
        )}

        {isConfirmingDelete && (
          <TaxonomyConfirmDeleteBar
            indentPx={10 + (depth - 1) * 14}
            message={`仅删除此合集${hasChildren ? '及其子合集' : ''}与分类关联，论文保留在全部论文库。`}
            confirmLabel="确认删除"
            busy={busy}
            onCancel={() => setConfirmDeleteColId(null)}
            onConfirm={() => void submitDeleteCollection(item.id)}
          />
        )}

        {addingColParent === item.id && (
          <div
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className="flex items-center gap-1 pr-1 py-0.5"
          >
            <input
              type="text"
              value={newColName}
              autoFocus
              maxLength={100}
              placeholder="输入子合集名称…"
              onChange={(e) => setNewColName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitCreateCollection();
                if (e.key === 'Escape') setAddingColParent(null);
              }}
              className="ios-input flex-1 min-w-0 h-7 px-2 text-[12px]"
            />
            <button
              type="button"
              onClick={() => void submitCreateCollection()}
              aria-label="创建子合集"
              className="h-6.5 w-6.5 rounded-lg bg-[#D97706] text-white inline-flex items-center justify-center cursor-pointer shrink-0"
            >
              <Check className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => setAddingColParent(null)}
              aria-label="取消"
              className="h-6.5 w-6.5 rounded-lg text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        {hasChildren && isExpanded && (
          <div className="space-y-0.5">
            {children.map((child) => renderCollectionNode(child))}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {/* 仅在窄屏 (<1024px) 启用轻量点击遮罩；桌面端同层无遮罩，卡片保持 100% 明亮可点可拖 */}
      <div
        onClick={onClose}
        aria-hidden="true"
        className={`lg:hidden fixed inset-0 top-14 z-20 bg-black/15 transition-opacity duration-200 ${
          open ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      />

      {/* 桌面端 (lg+) 同层粘性推挤侧栏（平滑宽度过渡、零遮挡卡片）；窄屏 (<1024px) 自动切换为带遮罩抽屉 */}
      <aside
        aria-label="论文库导航栏"
        aria-hidden={!open}
        className={`fixed left-0 top-14 bottom-0 z-20 w-[256px] max-w-[84vw] border-r library-sidebar-surface transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)] lg:bottom-auto lg:left-auto lg:z-10 lg:max-w-none lg:shrink-0 lg:overflow-hidden lg:translate-x-0 lg:shadow-none lg:transition-[width,opacity] lg:duration-300 lg:ease-[cubic-bezier(0.32,0.72,0,1)] ${
          open
            ? 'translate-x-0 shadow-[4px_0_18px_rgba(28,25,23,0.06)] lg:w-[256px] lg:opacity-100'
            : '-translate-x-full pointer-events-none shadow-none lg:w-0 lg:border-r-0 lg:opacity-0'
        }`}
      >
        <div className="w-[256px] max-w-[84vw] lg:max-w-none h-full flex flex-col gap-4 px-3 py-4 overflow-y-auto">
          {/* Core Views */}
          <section className="space-y-1">
            <div className="px-2 pb-1 flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wider text-[#8C959F]">
                核心视图
              </span>
              <button
                type="button"
                onClick={onClose}
                aria-label="收起侧栏"
                className="p-1 rounded-lg text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderCoreNavItem(
              'READING',
              '在读书架',
              <BookOpen className="w-3.5 h-3.5 shrink-0 text-[#D97706]" />,
              `${counts.reading}/${READING_SHELF_LIMIT}`
            )}
            {renderCoreNavItem(
              'ALL',
              '全部论文库',
              <Library className="w-3.5 h-3.5 shrink-0 text-[#B45309]" />,
              String(counts.all)
            )}
            {renderCoreNavItem(
              'UNCLASSIFIED',
              '未分类',
              <Inbox className="w-3.5 h-3.5 shrink-0 text-[#8C959F]" />,
              String(counts.unclassified)
            )}
            {renderCoreNavItem(
              'COMPLETED',
              '已读完',
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#2E9E5B]" />,
              String(counts.completed)
            )}
          </section>

          <div className="h-px bg-[#E6E4DD] mx-1" />

          {/* Collections Tree */}
          <section className="space-y-1">
            <div className="px-2 pb-1 flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wider text-[#8C959F]">
                我的合集
              </span>
              <button
                type="button"
                onClick={() => {
                  setAddingColParent('root');
                  setNewColName('');
                }}
                title="新建合集"
                aria-label="新建合集"
                className="w-5.5 h-5.5 rounded-md hover:bg-[#F5F3EE] text-[#8C959F] hover:text-[#B45309] inline-flex items-center justify-center cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {addingColParent === 'root' && (
              <div className="flex items-center gap-1 px-1 pb-1">
                <input
                  type="text"
                  value={newColName}
                  autoFocus
                  maxLength={100}
                  placeholder="新建合集名称…"
                  onChange={(e) => setNewColName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitCreateCollection();
                    if (e.key === 'Escape') setAddingColParent(null);
                  }}
                  className="ios-input flex-1 min-w-0 h-7.5 px-2.5 text-[12px]"
                />
                <button
                  type="button"
                  onClick={() => void submitCreateCollection()}
                  aria-label="创建合集"
                  className="h-7 w-7 rounded-lg bg-[#D97706] text-white inline-flex items-center justify-center cursor-pointer shrink-0"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setAddingColParent(null)}
                  aria-label="取消"
                  className="h-7 w-7 rounded-lg text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {tree.length === 0 && addingColParent !== 'root' ? (
              <p className="px-2 py-2 text-[11.5px] text-[#8C959F] leading-relaxed">
                点击右上角 + 创建合集文件夹，支持 3 层嵌套
              </p>
            ) : (
              <div className="space-y-0.5">
                {tree.map((node) => renderCollectionNode(node))}
              </div>
            )}
          </section>

          <div className="h-px bg-[#E6E4DD] mx-1" />

          {/* Tags */}
          <section className="space-y-1.5">
            <div className="px-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wider text-[#8C959F] inline-flex items-center gap-1">
                <Tag className="w-3 h-3" />
                我的标签
              </span>
              <button
                type="button"
                onClick={() => {
                  setAddingTag((v) => !v);
                  setNewTagName('');
                  setNewTagColor('amber');
                }}
                title="新建标签"
                aria-label="新建标签"
                className="w-5.5 h-5.5 rounded-md hover:bg-[#F5F3EE] text-[#8C959F] hover:text-[#B45309] inline-flex items-center justify-center cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {addingTag && (
              <div className="p-2 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-2">
                <input
                  type="text"
                  value={newTagName}
                  autoFocus
                  maxLength={64}
                  placeholder="输入标签名称…"
                  onChange={(e) => setNewTagName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitCreateTag();
                    if (e.key === 'Escape') setAddingTag(false);
                  }}
                  className="ios-input w-full h-7.5 px-2.5 text-[12px]"
                />
                <div className="flex items-center justify-between gap-1">
                  <TagColorPicker value={newTagColor} onChange={setNewTagColor} size="sm" />
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setAddingTag(false)}
                      className="h-6 px-2 rounded-md text-[11px] text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={busy || !newTagName.trim()}
                      onClick={() => void submitCreateTag()}
                      className="h-6 px-2.5 rounded-md bg-[#D97706] text-white text-[11px] font-medium cursor-pointer disabled:opacity-45"
                    >
                      添加
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tags.length === 0 && !addingTag ? (
              <p className="px-2 py-1 text-[11.5px] text-[#8C959F] leading-relaxed">
                支持多选标签交集筛选文献
              </p>
            ) : (
              <div className="space-y-0.5">
                {tags.map((tag) => {
                  const selected = selectedTagIds.includes(tag.id);
                  const isEditing = editingTagId === tag.id;
                  const isConfirmingDelete = confirmDeleteTagId === tag.id;
                  const count = tagPaperCounts.get(tag.id) ?? tag.paper_count ?? 0;

                  if (isEditing) {
                    return (
                      <div
                        key={tag.id}
                        className="p-2 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-2"
                      >
                        <input
                          type="text"
                          value={editingTagName}
                          autoFocus
                          maxLength={64}
                          onChange={(e) => setEditingTagName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void submitUpdateTag();
                            if (e.key === 'Escape') setEditingTagId(null);
                          }}
                          className="ios-input w-full h-7 px-2 text-[12px]"
                        />
                        <div className="flex items-center justify-between gap-1">
                          <TagColorPicker
                            value={editingTagColor}
                            onChange={setEditingTagColor}
                            size="sm"
                          />
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setEditingTagId(null)}
                              className="h-6 px-1.5 rounded text-[11px] text-[#8C959F] cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => void submitUpdateTag()}
                              className="h-6 px-2 rounded bg-[#D97706] text-white text-[11px] cursor-pointer"
                            >
                              保存
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div key={tag.id} className="space-y-0.5">
                      <div
                        className={`group/tag h-7.5 px-2 rounded-xl flex items-center justify-between gap-1.5 text-[12.5px] transition-colors ${
                          selected
                            ? 'bg-[#FFFBEB] text-[#B45309] font-medium border border-[#FDE68A]'
                            : 'text-[#57606A] hover:bg-[#F5F3EE] hover:text-[#1F2328] border border-transparent'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onToggleTag(tag.id)}
                          className="flex-1 min-w-0 inline-flex items-center gap-2 text-left cursor-pointer"
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: getTagDotColor(tag.color) }}
                          />
                          <span className="truncate">#{tag.name}</span>
                        </button>

                        <div className="hidden group-hover/tag:flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTagId(tag.id);
                              setEditingTagName(tag.name);
                              setEditingTagColor(tag.color);
                              setConfirmDeleteTagId(null);
                            }}
                            aria-label="编辑标签"
                            className="w-5 h-5 rounded hover:bg-black/5 text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer"
                          >
                            <Pencil className="w-2.5 h-2.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteTagId(isConfirmingDelete ? null : tag.id)}
                            aria-label="删除标签"
                            className="w-5 h-5 rounded hover:bg-[#FEF2F2] text-[#8C959F] hover:text-[#DC2626] inline-flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                          </button>
                        </div>

                        <span className="group-hover/tag:hidden px-1.5 rounded-full text-[10.5px] font-mono tabular-nums text-[#8C959F] shrink-0">
                          {count}
                        </span>
                      </div>

                      {isConfirmingDelete && (
                        <TaxonomyConfirmDeleteBar
                          indentPx={4}
                          message={`删除标签 #${tag.name}？`}
                          confirmLabel="删"
                          busy={busy}
                          onCancel={() => setConfirmDeleteTagId(null)}
                          onConfirm={() => void submitDeleteTag(tag.id)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </aside>
    </>
  );
}
