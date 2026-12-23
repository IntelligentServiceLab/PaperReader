import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  Check,
  FileText,
  Loader2,
  Pencil,
  Sparkles,
  Trash2,
  UserCheck,
} from 'lucide-react';
import type { GroupPaperItem } from '../types/workbench';
import { formatBytes, formatRelativeTime } from '../utils/format';

interface GroupPaperCardProps {
  paper: GroupPaperItem;
  isLeader: boolean;
  canRemove: boolean;
  opening: boolean;
  savingToShelf: boolean;
  removing: boolean;
  onOpen: (paper: GroupPaperItem) => void;
  onSaveToShelf: (paper: GroupPaperItem) => void;
  onEditRecommend: (paper: GroupPaperItem) => void;
  onRemove: (paperId: string) => Promise<void>;
}

export function GroupPaperCard({
  paper,
  isLeader,
  canRemove,
  opening,
  savingToShelf,
  removing,
  onOpen,
  onSaveToShelf,
  onEditRecommend,
  onRemove,
}: GroupPaperCardProps) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [readersPopoverOpen, setReadersPopoverOpen] = useState(false);
  const readersRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!readersPopoverOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (readersRef.current && !readersRef.current.contains(ev.target as Node)) {
        setReadersPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [readersPopoverOpen]);

  const recommendedNames = paper.recommended_members.map((m) => m.username).filter(Boolean);
  const recommendedNamesText = recommendedNames.join('、');

  const readers = paper.completed_readers ?? [];
  const visibleReaders = readers.slice(0, 3);
  const hasMoreReaders = readers.length > 3;
  const visibleReaderNames = visibleReaders.map((r) => r.username).join('、');

  const displayTitle = paper.title || paper.original_title || paper.file_name || paper.paper_id;
  const showOriginalTitle =
    Boolean(paper.original_title) && paper.original_title!.trim() !== displayTitle.trim();

  const renderRecommendationBadge = () => {
    if (!paper.is_recommended) return null;

    if (paper.recommend_scope === 'SPECIFIC') {
      if (paper.recommended_to_me) {
        return (
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#FEF3C7] border border-[#F59E0B]/50 text-[#B45309] text-[11px] font-semibold">
              <Sparkles className="w-3 h-3 text-[#D97706]" />
              <span>推荐给你</span>
            </span>
            {recommendedNamesText && (
              <p className="text-[11px] text-[#78716C] pl-0.5">
                推荐给：{recommendedNamesText}
              </p>
            )}
          </div>
        );
      }
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#FAF9F6] border border-[#E6E4DD] text-[#57606A] text-[11px] font-medium">
          <span>
            组长推荐 · 面向 {recommendedNamesText || '指定成员'}
          </span>
        </span>
      );
    }

    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] text-[11px] font-semibold">
        <Sparkles className="w-3 h-3 text-[#D97706]" />
        <span>组长推荐 · 全组</span>
      </span>
    );
  };

  return (
    <article
      onClick={() => {
        if (!confirmRemove && !opening) {
          onOpen(paper);
        }
      }}
      className="group ios-card ios-card-interactive p-5 flex flex-col justify-between gap-4 cursor-pointer"
    >
      <div className="space-y-3">
        {/* Top Recommendation Badge + Actions */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 flex flex-wrap items-center gap-1.5">
            {renderRecommendationBadge()}
            {!paper.is_recommended && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] text-[11px] font-medium">
                <FileText className="w-3 h-3 text-[#8C959F]" />
                <span>共享论文</span>
              </span>
            )}
            {paper.my_completed && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[10.5px] font-medium">
                <Check className="w-2.5 h-2.5 text-[#2E9E5B]" />
                <span>我已读完</span>
              </span>
            )}
          </div>

          <div
            className="flex items-center gap-1 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            {isLeader && (
              <button
                type="button"
                onClick={() => onEditRecommend(paper)}
                title="编辑组长推荐与导读语"
                className="ios-press h-7.5 px-2 rounded-lg border border-transparent hover:border-[#FDE68A] hover:bg-[#FFFBEB] text-[#8C959F] hover:text-[#B45309] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Pencil className="w-3 h-3" />
                <span>编辑推荐</span>
              </button>
            )}
            {canRemove && (
              <button
                type="button"
                disabled={removing}
                onClick={() => setConfirmRemove((v) => !v)}
                title="移出小组共享库"
                className="ios-press h-7.5 w-7.5 rounded-lg border border-transparent hover:border-[#FECACA] hover:bg-[#FEF2F2] text-[#8C959F] hover:text-[#DC2626] disabled:opacity-40 inline-flex items-center justify-center cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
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
              title={paper.original_title ?? undefined}
              className="mt-1 text-[11.5px] text-[#8C959F] truncate"
            >
              原标题：{paper.original_title}
            </p>
          )}
        </div>

        {/* Leader Guide Note Quote Block */}
        {paper.guide_note && (
          <blockquote className="bg-[#FAF9F6] border-l-2 border-[#D97706]/65 px-3 py-2 rounded-r-xl text-[12px] text-[#57534E] leading-relaxed">
            <span className="text-[11px] font-semibold text-[#B45309] mr-1.5">导读</span>
            <span>{paper.guide_note}</span>
          </blockquote>
        )}

        {/* Meta line */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[#57606A]">
          <span>分享者：{paper.shared_by_username || '小组成员'}</span>
          {typeof paper.total_pages === 'number' && paper.total_pages > 0 && (
            <span className="font-mono tabular-nums">{paper.total_pages} 页</span>
          )}
          {typeof paper.file_size_bytes === 'number' && paper.file_size_bytes > 0 && (
            <span className="font-mono tabular-nums">{formatBytes(paper.file_size_bytes)}</span>
          )}
          {paper.created_at && <span>{formatRelativeTime(paper.created_at)}</span>}
        </div>
      </div>

      {/* Inline Remove Confirmation or Bottom Co-reading Footer */}
      {confirmRemove ? (
        <div
          onClick={(e) => e.stopPropagation()}
          className="p-3.5 rounded-2xl bg-[#FEF2F2] border border-[#FECACA] space-y-2.5"
        >
          <p className="text-[11.5px] text-[#B91C1C] leading-relaxed">
            确认从本科研小组移出这篇论文吗？仅移出小组共享，不影响分享者个人书架。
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
              <span>确认移出</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="pt-2.5 border-t border-[#ECEAE4] space-y-2.5">
          {/* Lightweight Completed Readers (no progress bars / no pressure) */}
          <div
            ref={readersRef}
            className="relative min-w-0"
            onClick={(e) => e.stopPropagation()}
          >
            {readers.length === 0 ? (
              <span className="text-[11.5px] text-[#8C959F]">暂无人标记已读</span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (hasMoreReaders) {
                    setReadersPopoverOpen((v) => !v);
                  }
                }}
                className={`inline-flex items-center gap-1.5 text-left min-w-0 max-w-full ${
                  hasMoreReaders ? 'cursor-pointer hover:opacity-80' : 'cursor-default'
                }`}
              >
                <span className="inline-flex items-center -space-x-1.5 shrink-0">
                  {visibleReaders.map((reader) => (
                    <span
                      key={reader.user_id || reader.username}
                      title={reader.username}
                      className="w-5 h-5 rounded-full bg-[#FEF3C7] border border-white text-[#B45309] text-[10px] font-semibold flex items-center justify-center ring-1 ring-[#FDE68A]"
                    >
                      {reader.username.slice(0, 1).toUpperCase()}
                    </span>
                  ))}
                </span>
                <span className="text-[11.5px] text-[#57606A] truncate">
                  ✓ {visibleReaderNames}
                  {hasMoreReaders ? ` 等 ${readers.length} 人已读` : ' 已读'}
                </span>
              </button>
            )}

            {readersPopoverOpen && readers.length > 0 && (
              <div className="absolute left-0 bottom-full mb-2 z-20 w-56 bg-white border border-black/10 rounded-xl shadow-[0_12px_32px_-8px_rgba(28,25,23,0.18)] p-2.5 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#57534E] px-1">
                  <UserCheck className="w-3.5 h-3.5 text-[#2E9E5B]" />
                  <span>已读成员（{readers.length}）</span>
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1">
                  {readers.map((reader) => (
                    <div
                      key={reader.user_id || reader.username}
                      className="flex items-center justify-between gap-2 px-1.5 py-1 rounded-lg bg-[#FAF9F6] text-[11.5px] text-[#1F2328]"
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <span className="w-4.5 h-4.5 rounded-full bg-[#FEF3C7] text-[#B45309] text-[10px] font-semibold flex items-center justify-center shrink-0">
                          {reader.username.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="truncate">{reader.username}</span>
                      </span>
                      {reader.completed_at && (
                        <span className="text-[10.5px] text-[#8C959F] shrink-0">
                          {formatRelativeTime(reader.completed_at)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Card Footer Actions: Save to Shelf + Open Reader */}
          <div
            className="flex items-center justify-end gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            {paper.in_my_shelf ? (
              <span className="h-8 px-3 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[12px] font-medium inline-flex items-center gap-1 shrink-0 select-none">
                <Check className="w-3.5 h-3.5 text-[#2E9E5B]" />
                <span>已在书架</span>
              </span>
            ) : (
              <button
                type="button"
                disabled={savingToShelf}
                onClick={() => onSaveToShelf(paper)}
                className="ios-press h-8 px-3 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#FFFBEB] hover:border-[#F59E0B]/50 hover:text-[#B45309] disabled:opacity-55 text-[#57606A] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                {savingToShelf ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97706]" />
                ) : (
                  <BookmarkPlus className="w-3.5 h-3.5 text-[#D97706]" />
                )}
                <span>{savingToShelf ? '加入中' : '加入书架'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={opening}
              onClick={() => onOpen(paper)}
              className="ios-press glass-cta h-8 px-3.5 rounded-full bg-[#D97706] hover:bg-[#B45309] disabled:opacity-60 text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 shadow-2xs"
            >
              {opening ? (
                <>
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>打开中</span>
                </>
              ) : (
                <>
                  <span>打开阅读</span>
                  <ArrowRight className="w-3 h-3" />
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
