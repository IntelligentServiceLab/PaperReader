import { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Bookmark,
  CheckCircle2,
  Circle,
  Clock,
  Loader2,
  MessageSquare,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { PaperItem, PaperStatusResponse } from '../types/workbench';
import { formatBytes, formatRelativeTime } from '../utils/format';

interface PaperCardProps {
  paper: PaperItem;
  liveStatus?: PaperStatusResponse;
  removing: boolean;
  onOpenReader: (paperId: string) => void;
  onRename: (paper: PaperItem) => void;
  onRemove: (paperId: string) => Promise<void>;
  onToggleCompleted: (paperId: string, isCompleted: boolean) => Promise<void>;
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
  liveStatus,
  removing,
  onOpenReader,
  onRename,
  onRemove,
  onToggleCompleted,
}: PaperCardProps) {
  const [confirmRemove, setConfirmRemove] = useState(false);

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

  return (
    <article
      onClick={() => {
        if (canOpenReader && !confirmRemove) {
          onOpenReader(paper.paper_id);
        }
      }}
      className={`group ios-card p-5 flex flex-col justify-between gap-4 ${
        canOpenReader ? 'ios-card-interactive cursor-pointer' : 'opacity-90'
      }`}
    >
      {/* Top: Completion toggle / Status badge + Card actions */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          {isProcessing ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] text-[11px] font-medium">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>
                解析中 · {getStageText(liveStatus?.stage)} {procPct}%
              </span>
            </span>
          ) : isFailed ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[11px] font-medium">
              <AlertCircle className="w-3 h-3" />
              <span>解析失败</span>
            </span>
          ) : (
            <div className="inline-flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void onToggleCompleted(paper.paper_id, !isCompleted);
                }}
                title={isCompleted ? '点击取消已读完标记' : '点击标记为已读完'}
                className={`ios-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11.5px] font-medium cursor-pointer ${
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
                <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#F5F3EE] border border-[#E6E4DD] text-[#78716C] text-[11px] font-medium">
                  仅阅读
                </span>
              )}
            </div>
          )}

          <div
            className="flex items-center gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => onRename(paper)}
              title="重命名论文别名"
              className="ios-press h-7.5 w-7.5 rounded-lg border border-transparent hover:border-[#E6E4DD] hover:bg-[#F5F3EE] text-[#8C959F] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={removing}
              onClick={() => setConfirmRemove((v) => !v)}
              title="从我的书架移除论文"
              className="ios-press h-7.5 w-7.5 rounded-lg border border-transparent hover:border-[#FECACA] hover:bg-[#FEF2F2] text-[#8C959F] hover:text-[#DC2626] disabled:opacity-40 inline-flex items-center justify-center cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Title & Original Title */}
        <div>
          <h3
            title={displayTitle}
            className="text-[15.5px] font-semibold text-[#1F2328] leading-snug line-clamp-2"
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
            仅从你的书架移除，不影响其他用户，重新上传同一 PDF 可秒传。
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
