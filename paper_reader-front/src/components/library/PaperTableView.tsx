import { useState, type DragEvent } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Bookmark,
  BookOpen,
  BookX,
  Check,
  CheckCircle2,
  Folder,
  Loader2,
  Minus,
  Pencil,
  Plus,
  Tags,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  CollectionItem,
  PaperItem,
  PaperStatusResponse,
  PaperTagItem,
  ReadingStatus,
} from '../../types/workbench';
import { formatRelativeTime } from '../../utils/format';
import {
  getEffectiveReadingStatus,
  getProgressPct,
  getTagPillClass,
} from '../../utils/taxonomy';

export type ShelfSort = 'recent' | 'title' | 'annotations' | 'progress';
export type SortDir = 'asc' | 'desc';

interface PaperTableViewProps {
  papers: PaperItem[];
  collectionsById: Map<number, CollectionItem>;
  tagsById: Map<number, PaperTagItem>;
  liveStatusMap: Record<string, PaperStatusResponse>;
  selectedIds: Set<string>;
  removingPaperId: string | null;
  sortBy: ShelfSort;
  sortDir: SortDir;
  onSortChange: (col: ShelfSort) => void;
  onToggleSelect: (paperId: string) => void;
  onToggleSelectAll: () => void;
  onOpenReader: (paperId: string) => void;
  onChangeReadingStatus: (paperId: string, next: ReadingStatus) => Promise<void>;
  onOpenFolderPopover: (paper: PaperItem, anchorRect: DOMRect) => void;
  onOpenTagPopover: (paper: PaperItem, anchorRect: DOMRect) => void;
  onDetachTag: (paperId: string, tagId: number) => Promise<void>;
  onRename: (paper: PaperItem) => void;
  onRemove: (paperId: string) => Promise<void>;
  onContextMenu?: (paper: PaperItem, x: number, y: number) => void;
  onDragStartPapers?: (paperId: string, e: DragEvent<HTMLElement>) => void;
}

export function PaperTableView({
  papers,
  collectionsById,
  tagsById,
  liveStatusMap,
  selectedIds,
  removingPaperId,
  sortBy,
  sortDir,
  onSortChange,
  onToggleSelect,
  onToggleSelectAll,
  onOpenReader,
  onChangeReadingStatus,
  onOpenFolderPopover,
  onOpenTagPopover,
  onDetachTag,
  onRename,
  onRemove,
  onContextMenu,
  onDragStartPapers,
}: PaperTableViewProps) {
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const visibleCount = papers.length;
  const selectedVisibleCount = papers.reduce(
    (acc, p) => (selectedIds.has(p.paper_id) ? acc + 1 : acc),
    0
  );
  const allSelected = visibleCount > 0 && selectedVisibleCount === visibleCount;
  const someSelected = selectedVisibleCount > 0 && !allSelected;

  const renderSortIcon = (col: ShelfSort) => {
    if (sortBy !== col) return null;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-[#D97706] shrink-0" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[#D97706] shrink-0" />
    );
  };

  return (
    <div className="ios-card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[780px] border-collapse text-left">
          <thead>
            <tr className="border-b border-[#E6E4DD] bg-[#FAF9F6] text-[11.5px] font-medium text-[#8C959F]">
              <th className="w-10 pl-3.5 pr-1 py-2.5">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
                  aria-label={allSelected ? '取消全选当前列表' : '全选当前列表'}
                  onClick={onToggleSelectAll}
                  className={`w-4.5 h-4.5 rounded-[5px] border inline-flex items-center justify-center cursor-pointer transition-colors ${
                    allSelected || someSelected
                      ? 'bg-[#D97706] border-[#D97706] text-white'
                      : 'border-[#D1D5DB] bg-white hover:border-[#D97706]'
                  }`}
                >
                  {allSelected ? (
                    <Check className="w-3 h-3 stroke-[2.6]" />
                  ) : someSelected ? (
                    <Minus className="w-3 h-3 stroke-[2.6]" />
                  ) : null}
                </button>
              </th>
              <th className="py-2.5 px-2.5">
                <button
                  type="button"
                  onClick={() => onSortChange('title')}
                  className="inline-flex items-center gap-1 hover:text-[#1F2328] cursor-pointer"
                >
                  <span>论文标题与标签</span>
                  {renderSortIcon('title')}
                </button>
              </th>
              <th className="w-40 py-2.5 px-2.5">合集</th>
              <th className="w-36 py-2.5 px-2.5">
                <button
                  type="button"
                  onClick={() => onSortChange('progress')}
                  className="inline-flex items-center gap-1 hover:text-[#1F2328] cursor-pointer"
                >
                  <span>进度 / 状态</span>
                  {renderSortIcon('progress')}
                </button>
              </th>
              <th className="w-20 py-2.5 px-2.5 text-center">
                <button
                  type="button"
                  onClick={() => onSortChange('annotations')}
                  className="inline-flex items-center gap-1 hover:text-[#1F2328] cursor-pointer"
                >
                  <span>笔记</span>
                  {renderSortIcon('annotations')}
                </button>
              </th>
              <th className="w-28 py-2.5 px-2.5">
                <button
                  type="button"
                  onClick={() => onSortChange('recent')}
                  className="inline-flex items-center gap-1 hover:text-[#1F2328] cursor-pointer"
                >
                  <span>更新</span>
                  {renderSortIcon('recent')}
                </button>
              </th>
              <th className="w-32 py-2.5 pr-3.5 pl-1 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#ECEAE4]">
            {papers.map((paper) => {
              const effectiveParse = (
                liveStatusMap[paper.paper_id]?.parseStatus ??
                paper.parse_status ??
                'READY'
              ).toUpperCase();
              const isProcessing =
                effectiveParse === 'PROCESSING' || effectiveParse === 'PENDING';
              const isFailed = effectiveParse === 'FAILED';
              const canOpen = !isFailed;
              const isSelected = selectedIds.has(paper.paper_id);
              const readingStatus = getEffectiveReadingStatus(paper);
              const onShelf = readingStatus === 'READING';
              const isCompleted = readingStatus === 'COMPLETED' || Boolean(paper.is_completed);
              const pct = getProgressPct(paper);
              const displayTitle =
                paper.title || paper.alias_title || paper.original_title || paper.paper_id;
              const colIds = paper.collection_ids ?? [];
              const tagIds = paper.tag_ids ?? [];
              const firstCols = colIds
                .map((id) => collectionsById.get(id))
                .filter((c): c is CollectionItem => Boolean(c));
              const resolvedTags = tagIds
                .map((id) => tagsById.get(id))
                .filter((t): t is PaperTagItem => Boolean(t));
              const isConfirming = confirmRemoveId === paper.paper_id;

              return (
                <tr
                  key={paper.paper_id}
                  draggable={Boolean(onDragStartPapers) && !isConfirming}
                  onDragStart={(e) => onDragStartPapers?.(paper.paper_id, e)}
                  onContextMenu={(e) => {
                    if (!onContextMenu) return;
                    e.preventDefault();
                    onContextMenu(paper, e.clientX, e.clientY);
                  }}
                  onClick={() => {
                    if (canOpen && !isConfirming) {
                      onOpenReader(paper.paper_id);
                    }
                  }}
                  className={`paper-table-row group/row transition-colors ${
                    isSelected
                      ? 'bg-[#FFFBEB]/75'
                      : 'hover:bg-[#FAF9F6]'
                  } ${canOpen ? 'cursor-pointer' : 'opacity-85'}`}
                >
                  <td
                    className="pl-3.5 pr-1 py-2.5 align-middle"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={`选择论文 ${displayTitle}`}
                      onClick={() => onToggleSelect(paper.paper_id)}
                      className={`w-4.5 h-4.5 rounded-[5px] border inline-flex items-center justify-center cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-[#D97706] border-[#D97706] text-white'
                          : 'border-[#D1D5DB] bg-white hover:border-[#D97706]'
                      }`}
                    >
                      {isSelected && <Check className="w-3 h-3 stroke-[2.6]" />}
                    </button>
                  </td>

                  <td className="py-2.5 px-2.5 align-middle">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          title={displayTitle}
                          className="text-[13.5px] font-medium text-[#1F2328] truncate max-w-[420px]"
                        >
                          {displayTitle}
                        </span>
                        {paper.source_type === 'GROUP_IMPORT' && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] text-[10px] font-medium shrink-0">
                            <Users className="w-2.5 h-2.5" />
                            小组
                          </span>
                        )}
                      </div>
                      <div
                        className="flex items-center gap-1.5 flex-wrap text-[11px] text-[#8C959F]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {paper.file_name && (
                          <span className="truncate max-w-[180px]">{paper.file_name}</span>
                        )}
                        {resolvedTags.slice(0, 3).map((tag) => (
                          <span
                            key={tag.id}
                            onClick={(e) =>
                              onOpenTagPopover(paper, e.currentTarget.getBoundingClientRect())
                            }
                            className={`inline-flex items-center gap-0.5 pl-1.5 pr-1 py-0.2 rounded-full text-[10px] font-medium cursor-pointer ${getTagPillClass(
                              tag.color
                            )}`}
                          >
                            <span>#{tag.name}</span>
                            <button
                              type="button"
                              aria-label={`移除标签 ${tag.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void onDetachTag(paper.paper_id, tag.id);
                              }}
                              className="w-3 h-3 rounded-full inline-flex items-center justify-center opacity-55 hover:opacity-100 hover:bg-black/10 cursor-pointer"
                            >
                              <X className="w-2 h-2" />
                            </button>
                          </span>
                        ))}
                        {resolvedTags.length > 3 && (
                          <button
                            type="button"
                            onClick={(e) =>
                              onOpenTagPopover(paper, e.currentTarget.getBoundingClientRect())
                            }
                            className="text-[10px] font-mono hover:text-[#B45309] cursor-pointer"
                          >
                            +{resolvedTags.length - 3}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) =>
                            onOpenTagPopover(paper, e.currentTarget.getBoundingClientRect())
                          }
                          title="添加/管理标签"
                          className="h-4.5 px-1.5 rounded-full border border-dashed border-[#D1D5DB] text-[10px] text-[#8C959F] hover:border-[#D97706] hover:text-[#B45309] inline-flex items-center gap-0.5 cursor-pointer opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 transition-opacity"
                        >
                          <Plus className="w-2.5 h-2.5" />
                          <span>标签</span>
                        </button>
                      </div>
                    </div>
                  </td>

                  <td
                    className="py-2.5 px-2.5 align-middle"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={(e) =>
                        onOpenFolderPopover(paper, e.currentTarget.getBoundingClientRect())
                      }
                      title="移动或管理合集（也可直接拖拽行到左侧文件夹）"
                      className="flex items-center gap-1 flex-wrap text-left cursor-pointer group/cellcol"
                    >
                      {firstCols.length === 0 ? (
                        <span className="text-[11.5px] text-[#8C959F] group-hover/cellcol:text-[#B45309] border border-dashed border-transparent group-hover/cellcol:border-[#D97706]/50 px-1.5 py-0.5 rounded-md">
                          未分类
                        </span>
                      ) : (
                        <>
                          {firstCols.slice(0, 2).map((col) => (
                            <span
                              key={col.id}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F5F3EE] border border-[#E6E4DD] group-hover/cellcol:border-[#D97706]/50 text-[#57606A] text-[11px] max-w-[120px]"
                            >
                              <Folder className="w-2.5 h-2.5 text-[#D97706] shrink-0" />
                              <span className="truncate">{col.name}</span>
                            </span>
                          ))}
                          {firstCols.length > 2 && (
                            <span className="text-[10.5px] text-[#8C959F] font-mono">
                              +{firstCols.length - 2}
                            </span>
                          )}
                        </>
                      )}
                    </button>
                  </td>

                  <td className="py-2.5 px-2.5 align-middle">
                    {isProcessing ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] text-[11px] font-medium">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        解析 {liveStatusMap[paper.paper_id]?.progress ?? 12}%
                      </span>
                    ) : isFailed ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[11px] font-medium">
                        <AlertCircle className="w-3 h-3" />
                        解析失败
                      </span>
                    ) : isCompleted ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[11px] font-medium">
                        <CheckCircle2 className="w-3 h-3" />
                        已读完
                      </span>
                    ) : onShelf ? (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                          <span className="text-[#B45309] font-medium">在读</span>
                          <span className="text-[#57606A]">
                            {(paper.total_pages ?? 0) > 0 ? `${pct}%` : `P${paper.last_page ?? 1}`}
                          </span>
                        </div>
                        {(paper.total_pages ?? 0) > 0 && (
                          <div className="h-1 w-full rounded-full bg-[#EFECE5] overflow-hidden">
                            <div
                              style={{ width: `${pct}%` }}
                              className="h-full rounded-full bg-[#D97706]"
                            />
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] text-[11px]">
                        {(paper.total_pages ?? 0) > 0 && (paper.last_page ?? 1) > 1
                          ? `待读 · ${pct}%`
                          : '待读'}
                      </span>
                    )}
                  </td>

                  <td className="py-2.5 px-2.5 align-middle text-center">
                    <span className="inline-flex items-center gap-1 text-[11.5px] font-mono tabular-nums text-[#57606A]">
                      <Bookmark className="w-3 h-3 text-[#D97706]" />
                      {paper.annotation_count ?? 0}
                    </span>
                  </td>

                  <td className="py-2.5 px-2.5 align-middle text-[11.5px] text-[#8C959F] font-mono tabular-nums whitespace-nowrap">
                    {formatRelativeTime(paper.last_opened_at ?? paper.updated_at)}
                  </td>

                  <td
                    className="py-2.5 pr-3.5 pl-1 align-middle text-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isConfirming ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveId(null)}
                          className="h-6 px-2 rounded-md border border-[#D1D5DB] bg-white text-[11px] text-[#57606A] cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={removingPaperId === paper.paper_id}
                          onClick={() => {
                            setConfirmRemoveId(null);
                            void onRemove(paper.paper_id);
                          }}
                          className="h-6 px-2 rounded-md bg-[#DC2626] text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                        >
                          移除
                        </button>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-0.5 opacity-80 lg:opacity-0 lg:group-hover/row:opacity-100 focus-within:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() =>
                            void onChangeReadingStatus(
                              paper.paper_id,
                              onShelf ? 'LIBRARY' : 'READING'
                            )
                          }
                          title={onShelf ? '移回论文库' : '移入在读书架'}
                          aria-label={onShelf ? '移回论文库' : '移入在读书架'}
                          className="w-7 h-7 rounded-lg hover:bg-[#F5F3EE] text-[#8C959F] hover:text-[#B45309] inline-flex items-center justify-center cursor-pointer"
                        >
                          {onShelf ? (
                            <BookX className="w-3.5 h-3.5" />
                          ) : (
                            <BookOpen className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={(e) =>
                            onOpenTagPopover(paper, e.currentTarget.getBoundingClientRect())
                          }
                          title="管理标签"
                          aria-label="管理标签"
                          className="w-7 h-7 rounded-lg hover:bg-[#F5F3EE] text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer"
                        >
                          <Tags className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRename(paper)}
                          title="重命名别名"
                          aria-label="重命名别名"
                          className="w-7 h-7 rounded-lg hover:bg-[#F5F3EE] text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={removingPaperId === paper.paper_id}
                          onClick={() => setConfirmRemoveId(paper.paper_id)}
                          title="移除论文"
                          aria-label="移除论文"
                          className="w-7 h-7 rounded-lg hover:bg-[#FEF2F2] text-[#8C959F] hover:text-[#DC2626] inline-flex items-center justify-center cursor-pointer disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
