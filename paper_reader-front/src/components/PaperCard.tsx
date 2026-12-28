import { useState, type DragEvent, type MouseEvent } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Bookmark,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Folder,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  CollectionItem,
  PaperItem,
  PaperStatusResponse,
  PaperTagItem,
} from '../types/workbench';
import { formatBytes, formatRelativeTime } from '../utils/format';
import { getTagPillClass } from '../utils/taxonomy';

interface PaperCardProps {
  paper: PaperItem;
  collections?: CollectionItem[];
  tags?: PaperTagItem[];
  liveStatus?: PaperStatusResponse;
  removing: boolean;
  selected?: boolean;
  selectionMode?: boolean;
  onToggleSelect?: (paperId: string) => void;
  onOpenReader: (paperId: string) => void;
  onRename: (paper: PaperItem) => void;
  onRemove: (paperId: string) => Promise<void>;
  onToggleCompleted: (paperId: string, isCompleted: boolean) => Promise<void>;
  onOpenFolderPopover?: (paper: PaperItem, anchorRect: DOMRect) => void;
  onOpenTagPopover?: (paper: PaperItem, anchorRect: DOMRect) => void;
  onDetachTag?: (paperId: string, tagId: number) => Promise<void>;
  onContextMenu?: (paper: PaperItem, x: number, y: number) => void;
  onDragStartPapers?: (paperId: string, e: DragEvent<HTMLElement>) => void;
}

function getStageText(stage?: string): string {
  switch (stage) {
    case 'parsing':
      return '解析 PDF 版面';
    case 'enriching':
      return '多模态图表增强';
    case 'indexing':
      return '构建向量索引';
    default:
      return '排队解析中';
  }
}

export function PaperCard({
  paper,
  collections = [],
  tags = [],
  liveStatus,
  removing,
  selected = false,
  selectionMode = false,
  onToggleSelect,
  onOpenReader,
  onRename,
  onRemove,
  onToggleCompleted,
  onOpenFolderPopover,
  onOpenTagPopover,
  onDetachTag,
  onContextMenu,
  onDragStartPapers,
}: PaperCardProps) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [dragging, setDragging] = useState(false);

  const effectiveStatus = (
    liveStatus?.parseStatus ??
    paper.parse_status ??
    'READY'
  ).toUpperCase();
  const isProcessing =
    effectiveStatus === 'PROCESSING' || effectiveStatus === 'PENDING';
  const isFailed = effectiveStatus === 'FAILED';
  const isLocalOnly = effectiveStatus === 'LOCAL_ONLY';
  const isReady = !isProcessing && !isFailed && !isLocalOnly;
  const canOpenReader = !isFailed;

  const isCompleted = Boolean(paper.is_completed);
  const totalPages = paper.total_pages ?? 0;
  const lastPage = Math.max(1, paper.last_page ?? 1);
  const hasTotalPages = totalPages > 0;
  const progressPct = hasTotalPages
    ? Math.min(100, Math.round((lastPage / totalPages) * 100))
    : 0;

  const displayTitle =
    paper.title || paper.alias_title || paper.original_title || paper.paper_id;
  const showOriginalTitle =
    Boolean(paper.original_title) &&
    paper.original_title!.trim() !== displayTitle.trim();

  const fileSizeLabel = formatBytes(paper.file_size_bytes);
  const errorMsg = liveStatus?.errorMessage ?? paper.error_message;
  const procPct = Math.min(100, Math.max(0, liveStatus?.progress ?? 12));

  const handleContextMenu = (e: MouseEvent<HTMLElement>) => {
    if (!onContextMenu) return;
    e.preventDefault();
    onContextMenu(paper, e.clientX, e.clientY);
  };

  return (
    <article
      draggable={Boolean(onDragStartPapers) && !confirmRemove}
      onDragStart={(e) => {
        if (!onDragStartPapers) return;
        setDragging(true);
        onDragStartPapers(paper.paper_id, e);
      }}
      onDragEnd={() => setDragging(false)}
      onContextMenu={handleContextMenu}
      onClick={() => {
        if (canOpenReader && !confirmRemove) {
          onOpenReader(paper.paper_id);
        }
      }}
      className={`group relative ios-card h-full min-w-0 p-5 flex flex-col justify-between gap-3.5 ${
        selected ? 'border-[#D97706] ring-2 ring-[#D97706]/20' : ''
      } ${dragging ? 'opacity-55 scale-[0.98]' : ''} ${
        canOpenReader ? 'ios-card-interactive cursor-pointer' : 'opacity-90'
      }`}
    >
      {/* Floating corner checkbox: never steals header width or wraps pills */}
      {onToggleSelect && (
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`选择论文 ${displayTitle}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect(paper.paper_id);
          }}
          className={`absolute -top-2 -left-2 z-10 w-5 h-5 rounded-md border shadow-xs inline-flex items-center justify-center cursor-pointer transition-all ${
            selected
              ? 'bg-[#D97706] border-[#D97706] text-white opacity-100 scale-100'
              : selectionMode
                ? 'bg-white border-[#D1D5DB] opacity-100 hover:border-[#D97706]'
                : 'bg-white border-[#D1D5DB] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 hover:border-[#D97706]'
          }`}
        >
          {selected && <Check className="w-3 h-3 stroke-[2.8]" />}
        </button>
      )}

      {/* Top: Exact original clean header layout */}
      <div className="space-y-3 min-w-0">
        <div className="flex items-center justify-between gap-2">
          {isProcessing ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] text-[11px] font-medium whitespace-nowrap">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>
                解析中 · {getStageText(liveStatus?.stage)} {procPct}%
              </span>
            </span>
          ) : isFailed ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[11px] font-medium whitespace-nowrap">
              <AlertCircle className="w-3 h-3" />
              <span>解析失败</span>
            </span>
          ) : (
            <div className="inline-flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void onToggleCompleted(paper.paper_id, !isCompleted);
                }}
                title={isCompleted ? '点击取消已读完标记' : '点击标记为已读完'}
                className={`ios-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11.5px] font-medium whitespace-nowrap cursor-pointer ${
                  isCompleted
                    ? 'bg-[#2E9E5B]/12 border-[#2E9E5B]/35 text-[#2E9E5B]'
                    : 'bg-[#F5F3EE] border-[#E6E4DD] text-[#57606A] hover:border-[#D97706]/50 hover:text-[#B45309]'
                }`}
              >
                {isCompleted ? (
                  <CheckCircle2 className="w-3.5 h-3.5 fill-[#2E9E5B] text-white" />
                ) : (
                  <Circle className="w-3.5 h-3.5" />
                )}
                <span>{isCompleted ? '已读完' : '标记已读完'}</span>
              </button>
              {isLocalOnly && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#F5F3EE] border border-[#E6E4DD] text-[#78716C] text-[11px] font-medium whitespace-nowrap">
                  仅阅读
                </span>
              )}
              {paper.source_type === 'GROUP_IMPORT' && (
                <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] text-[10.5px] font-medium whitespace-nowrap">
                  <Users className="w-2.5 h-2.5" />
                  <span>小组</span>
                </span>
              )}
            </div>
          )}

          <div
            className="flex items-center gap-1 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => onRename(paper)}
              title="重命名论文别名"
              aria-label="重命名论文别名"
              className="ios-press h-7.5 w-7.5 rounded-lg border border-transparent hover:border-[#E6E4DD] hover:bg-[#F5F3EE] text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={removing}
              onClick={() => setConfirmRemove((v) => !v)}
              title="从我的论文库移除论文"
              aria-label="移除论文"
              className="ios-press h-7.5 w-7.5 rounded-lg border border-transparent hover:border-[#FECACA] hover:bg-[#FEF2F2] text-[#8C959F] hover:text-[#DC2626] disabled:opacity-40 inline-flex items-center justify-center cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Title & Original Title */}
        <div className="min-w-0">
          <h3
            title={displayTitle}
            className="text-[15.5px] font-semibold text-[#1F2328] leading-snug line-clamp-2 break-words [overflow-wrap:anywhere]"
          >
            {displayTitle}
          </h3>
          {showOriginalTitle && (
            <p
              title={paper.original_title}
              className="mt-1 text-[11.5px] text-[#8C959F] truncate"
            >
              原标题：{paper.original_title}
            </p>
          )}
        </div>

        {/* Direct File-Style Folder & Tag Controls right on the card */}
        {(onOpenFolderPopover || onOpenTagPopover) && (
          <div
            className="flex items-center gap-1.5 flex-wrap"
            onClick={(e) => e.stopPropagation()}
          >
            {onOpenFolderPopover && (
              <button
                type="button"
                onClick={(e) =>
                  onOpenFolderPopover(paper, e.currentTarget.getBoundingClientRect())
                }
                title="移动或管理所属合集（也可拖拽到面包屑路径或左侧文件夹）"
                className={`ios-press h-5 px-1.5 rounded-md border text-[10.5px] inline-flex items-center gap-1 max-w-[130px] cursor-pointer ${
                  collections.length > 0
                    ? 'bg-[#F5F3EE] border-[#E6E4DD] text-[#57606A] hover:border-[#D97706]/60 hover:text-[#B45309]'
                    : 'border-dashed border-[#D1D5DB] text-[#8C959F] hover:border-[#D97706]/60 hover:text-[#B45309] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity'
                }`}
              >
                <Folder className="w-2.5 h-2.5 text-[#D97706] shrink-0" />
                <span className="truncate">
                  {collections.length > 0
                    ? collections.length === 1
                      ? collections[0].name
                      : `${collections[0].name} +${collections.length - 1}`
                    : '移入合集'}
                </span>
              </button>
            )}

            {tags.slice(0, 3).map((tag) => (
              <span
                key={tag.id}
                onClick={(e) =>
                  onOpenTagPopover?.(paper, e.currentTarget.getBoundingClientRect())
                }
                title="点击管理标签，或点 × 移除"
                className={`group/pill h-5 pl-1.5 pr-1 rounded-full text-[10px] font-medium inline-flex items-center gap-0.5 cursor-pointer ${getTagPillClass(
                  tag.color
                )}`}
              >
                <span>#{tag.name}</span>
                {onDetachTag && (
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
                )}
              </span>
            ))}
            {tags.length > 3 && onOpenTagPopover && (
              <button
                type="button"
                onClick={(e) =>
                  onOpenTagPopover(paper, e.currentTarget.getBoundingClientRect())
                }
                className="h-5 px-1.5 rounded-full bg-[#F5F3EE] text-[10px] font-mono text-[#57606A] hover:text-[#B45309] cursor-pointer"
              >
                +{tags.length - 3}
              </button>
            )}

            {onOpenTagPopover && (
              <button
                type="button"
                onClick={(e) =>
                  onOpenTagPopover(paper, e.currentTarget.getBoundingClientRect())
                }
                title="添加、新建、编辑或删除标签"
                className="ios-press h-5 px-1.5 rounded-full border border-dashed border-[#D1D5DB] text-[10px] text-[#8C959F] hover:border-[#D97706] hover:text-[#B45309] inline-flex items-center gap-0.5 cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity"
              >
                <Plus className="w-2.5 h-2.5" />
                <span>标签</span>
              </button>
            )}
          </div>
        )}

        {/* Failed message or Processing progress */}
        {isFailed && errorMsg && (
          <div className="px-3 py-2 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[11.5px] text-[#DC2626] line-clamp-2">
            {errorMsg}
          </div>
        )}

        {isProcessing && (
          <div className="h-1.5 w-full rounded-full bg-[#EFECE5] overflow-hidden">
            <div
              style={{ width: `${procPct}%` }}
              className="h-full rounded-full bg-[#D97706] transition-all duration-300"
            />
          </div>
        )}
      </div>

      {/* Inline Remove Confirmation */}
      {confirmRemove ? (
        <div
          onClick={(e) => e.stopPropagation()}
          className="p-3.5 rounded-2xl bg-[#FEF2F2] border border-[#FECACA] space-y-2.5"
        >
          <p className="text-[11.5px] text-[#B91C1C] leading-relaxed">
            仅从你的论文库移除，不影响其他用户，重新上传同一 PDF 可秒传。
          </p>
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={removing}
              onClick={() => setConfirmRemove(false)}
              className="ios-press h-7.5 px-3 rounded-lg border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[11.5px] text-[#57606A] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={removing}
              onClick={() => {
                setConfirmRemove(false);
                void onRemove(paper.paper_id);
              }}
              className="ios-press h-7.5 px-3 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 text-white text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              {removing && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>确认移除</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3 pt-1">
          {/* Objective Reading Progress Bar (Pure Warm Amber) */}
          {(isReady || isLocalOnly) && (
            <div className="space-y-1.5">
              {hasTotalPages ? (
                <>
                  <div className="h-1.5 w-full rounded-full bg-[#EFECE5] overflow-hidden">
                    <div
                      style={{ width: `${progressPct}%` }}
                      className="h-full rounded-full bg-[#D97706] transition-all"
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11.5px] font-mono tabular-nums text-[#57606A]">
                    <span>
                      第 {lastPage} / {totalPages} 页
                    </span>
                    <span className="text-[#B45309] font-medium">{progressPct}%</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="h-1.5 w-full rounded-full border border-dashed border-[#D1D5DB] bg-[#FAF9F6]" />
                  <div className="text-[11.5px] text-[#8C959F] font-mono tabular-nums">
                    上次第 {lastPage} 页 · 打开后同步总页数
                  </div>
                </>
              )}
            </div>
          )}

          {/* Meta Row + CTA */}
          <div className="pt-3 border-t border-[#E6E4DD] flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#8C959F] font-mono tabular-nums min-w-0">
              {fileSizeLabel !== '-' && <span>{fileSizeLabel}</span>}
              <span className="inline-flex items-center gap-0.5">
                <Bookmark className="w-3 h-3 text-[#D97706]" />
                {paper.annotation_count ?? 0} 个标签
              </span>
              <span className="inline-flex items-center gap-0.5">
                <MessageSquare className="w-3 h-3 text-[#B45309]" />
                {paper.thread_count ?? 0} 个对话
              </span>
              {paper.updated_at && (
                <span className="inline-flex items-center gap-0.5">
                  <Clock className="w-3 h-3" />
                  {formatRelativeTime(paper.updated_at)}
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={!canOpenReader}
              onClick={(e) => {
                e.stopPropagation();
                if (canOpenReader) onOpenReader(paper.paper_id);
              }}
              className="ios-press glass-cta h-8 px-3.5 rounded-full bg-[#D97706] hover:bg-[#B45309] disabled:opacity-40 text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed shrink-0 shadow-xs"
            >
              <span>
                {isProcessing
                  ? '立即阅读（AI 解析中）'
                  : isFailed
                    ? '不可用'
                    : lastPage > 1
                      ? '继续阅读'
                      : '开始阅读'}
              </span>
              {canOpenReader && <ArrowRight className="w-3 h-3" />}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
