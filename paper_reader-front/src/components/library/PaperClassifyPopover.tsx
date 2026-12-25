import { useMemo, useState } from 'react';
import {
  Check,
  Folder,
  Loader2,
  Plus,
  Search,
  Tags,
  X,
} from 'lucide-react';
import type { CollectionItem, PaperTagItem, TagColor } from '../../types/workbench';
import {
  buildCollectionTree,
  flattenCollectionTree,
  getTagDotColor,
  TAG_COLOR_OPTIONS,
} from '../../utils/taxonomy';

export type ClassifyModalMode = 'single' | 'batch-collections' | 'batch-tags';

interface PaperClassifyPopoverProps {
  open: boolean;
  mode: ClassifyModalMode;
  title: string;
  collections: CollectionItem[];
  tags: PaperTagItem[];
  initialCollectionIds: number[];
  initialTagIds: number[];
  onClose: () => void;
  onCreateCollection: (name: string) => Promise<CollectionItem>;
  onCreateTag: (name: string, color: TagColor) => Promise<PaperTagItem>;
  onConfirm: (collectionIds: number[], tagIds: number[]) => Promise<void>;
}

export function PaperClassifyPopover({
  open,
  mode,
  title,
  collections,
  tags,
  initialCollectionIds,
  initialTagIds,
  onClose,
  onCreateCollection,
  onCreateTag,
  onConfirm,
}: PaperClassifyPopoverProps) {
  const [query, setQuery] = useState('');
  const [selectedCols, setSelectedCols] = useState<Set<number>>(
    () => new Set(initialCollectionIds)
  );
  const [selectedTags, setSelectedTags] = useState<Set<number>>(
    () => new Set(initialTagIds)
  );
  const [newTagColor, setNewTagColor] = useState<TagColor>('amber');
  const [submitting, setSubmitting] = useState(false);
  const [creating, setCreating] = useState(false);

  const flatCollections = useMemo(
    () => flattenCollectionTree(buildCollectionTree(collections)),
    [collections]
  );

  const filteredCols = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return flatCollections;
    return flatCollections.filter((entry) => entry.item.name.toLowerCase().includes(q));
  }, [flatCollections, query]);

  const filteredTags = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter((t) => t.name.toLowerCase().includes(q));
  }, [tags, query]);

  if (!open) return null;

  const showCols = mode === 'single' || mode === 'batch-collections';
  const showTags = mode === 'single' || mode === 'batch-tags';
  const trimmedQuery = query.trim();

  const toggleCol = (id: number) => {
    setSelectedCols((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleTag = (id: number) => {
    setSelectedTags((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleQuickCreateCollection = async () => {
    if (!trimmedQuery || creating) return;
    setCreating(true);
    try {
      const created = await onCreateCollection(trimmedQuery);
      setSelectedCols((prev) => new Set(prev).add(created.id));
      setQuery('');
    } finally {
      setCreating(false);
    }
  };

  const handleQuickCreateTag = async () => {
    if (!trimmedQuery || creating) return;
    setCreating(true);
    try {
      const created = await onCreateTag(trimmedQuery, newTagColor);
      setSelectedTags((prev) => new Set(prev).add(created.id));
      setQuery('');
    } finally {
      setCreating(false);
    }
  };

  const handleSave = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(Array.from(selectedCols), Array.from(selectedTags));
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const exactColExists = collections.some(
    (c) => c.name.trim().toLowerCase() === trimmedQuery.toLowerCase()
  );
  const exactTagExists = tags.some(
    (t) => t.name.trim().toLowerCase() === trimmedQuery.toLowerCase()
  );

  return (
    <div
      className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="ios-modal-enter bg-white w-full max-w-[440px] p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold text-[#1F2328] truncate">
              {title}
            </h2>
            <p className="mt-0.5 text-[12px] text-[#8C959F]">
              {mode === 'single'
                ? '勾选合集与标签，可输入关键词筛选或直接新建'
                : mode === 'batch-collections'
                  ? '将所选论文批量加入以下合集（幂等不重复）'
                  : '为所选论文批量添加以下标签（幂等不重复）'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-1.5 rounded-xl text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search / Quick Create */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && trimmedQuery) {
                if (mode === 'batch-collections' && !exactColExists) {
                  void handleQuickCreateCollection();
                } else if (mode === 'batch-tags' && !exactTagExists) {
                  void handleQuickCreateTag();
                }
              }
              if (e.key === 'Escape') onClose();
            }}
            placeholder={
              mode === 'batch-collections'
                ? '搜索或输入新合集名回车创建…'
                : mode === 'batch-tags'
                  ? '搜索或输入新标签名回车创建…'
                  : '搜索或直接输入新名称…'
            }
            className="ios-input w-full h-9 pl-9 pr-3 text-[12.5px]"
          />
        </div>

        <div className="max-h-[320px] overflow-y-auto space-y-4 pr-0.5">
          {showCols && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11.5px] font-medium text-[#8C959F]">
                <span className="inline-flex items-center gap-1.5">
                  <Folder className="w-3.5 h-3.5 text-[#D97706]" />
                  合集文件夹
                </span>
                {trimmedQuery && !exactColExists && (
                  <button
                    type="button"
                    disabled={creating}
                    onClick={() => void handleQuickCreateCollection()}
                    className="inline-flex items-center gap-1 text-[#B45309] hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    新建合集「{trimmedQuery}」
                  </button>
                )}
              </div>

              {filteredCols.length === 0 ? (
                <p className="text-[12px] text-[#8C959F] py-2">
                  暂无匹配合集
                </p>
              ) : (
                <div className="space-y-1">
                  {filteredCols.map(({ item, depth }) => {
                    const checked = selectedCols.has(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => toggleCol(item.id)}
                        style={{ paddingLeft: `${10 + (depth - 1) * 16}px` }}
                        className={`w-full h-8.5 pr-3 rounded-xl flex items-center justify-between gap-2 text-[12.5px] cursor-pointer transition-colors ${
                          checked
                            ? 'bg-[#FFFBEB] text-[#B45309] border border-[#FDE68A]'
                            : 'hover:bg-[#F5F3EE] text-[#1F2328] border border-transparent'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 min-w-0 truncate">
                          <span
                            className={`w-4 h-4 rounded-[5px] border inline-flex items-center justify-center shrink-0 ${
                              checked
                                ? 'bg-[#D97706] border-[#D97706] text-white'
                                : 'border-[#D1D5DB] bg-white'
                            }`}
                          >
                            {checked && <Check className="w-2.5 h-2.5 stroke-[2.8]" />}
                          </span>
                          <Folder className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                          <span className="truncate">{item.name}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {showTags && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-[#8C959F]">
                <span className="inline-flex items-center gap-1.5">
                  <Tags className="w-3.5 h-3.5 text-[#B45309]" />
                  标签
                </span>
                {trimmedQuery && !exactTagExists && (
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1">
                      {TAG_COLOR_OPTIONS.map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          title={opt.label}
                          onClick={() => setNewTagColor(opt.key)}
                          style={{ backgroundColor: opt.dot }}
                          className={`w-3.5 h-3.5 rounded-full cursor-pointer ${
                            newTagColor === opt.key ? 'ring-2 ring-offset-1 ring-[#D97706]' : 'opacity-70'
                          }`}
                        />
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={creating}
                      onClick={() => void handleQuickCreateTag()}
                      className="inline-flex items-center gap-1 text-[#B45309] hover:underline cursor-pointer shrink-0"
                    >
                      <Plus className="w-3 h-3" />
                      新建「{trimmedQuery}」
                    </button>
                  </div>
                )}
              </div>

              {filteredTags.length === 0 ? (
                <p className="text-[12px] text-[#8C959F] py-2">
                  暂无匹配标签
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {filteredTags.map((tag) => {
                    const checked = selectedTags.has(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        onClick={() => toggleTag(tag.id)}
                        className={`ios-press h-7.5 px-2.5 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer border ${
                          checked
                            ? 'bg-[#FFFBEB] border-[#D97706] text-[#B45309]'
                            : 'bg-[#F5F3EE] border-[#E6E4DD] text-[#57606A] hover:text-[#1F2328]'
                        }`}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: getTagDotColor(tag.color) }}
                        />
                        <span>#{tag.name}</span>
                        {checked && <Check className="w-3 h-3" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="pt-2 border-t border-[#E6E4DD] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="ios-press h-8.5 px-4 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F5F3EE] text-[12.5px] text-[#57606A] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleSave()}
            className="ios-press night-solid-amber h-8.5 px-4.5 rounded-full bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>保存</span>
          </button>
        </div>
      </div>
    </div>
  );
}
