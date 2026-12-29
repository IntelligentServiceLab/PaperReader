import { useMemo, useState, type KeyboardEvent } from 'react';
import { Check, Pencil, Pin, PinOff, Plus, Search, Trash2, X } from 'lucide-react';
import type { ThreadItem } from '../../types/workbench';

interface ThreadsPanelProps {
  threads: ThreadItem[];
  activeThreadId: string | null;
  busy: boolean;
  onOpenThread: (threadId: string) => void;
  onNewThread: () => void;
  onRenameThread: (threadId: string, title: string) => Promise<void>;
  onDeleteThread: (threadId: string) => Promise<void>;
  onStartPlaceThreadPin: (thread: ThreadItem) => void;
  onUnpinThread: (threadId: string) => Promise<void>;
  onJumpToThreadPin?: (thread: ThreadItem) => void;
}

function formatRelativeTime(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)}天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function ThreadsPanel({
  threads,
  activeThreadId,
  busy,
  onOpenThread,
  onNewThread,
  onRenameThread,
  onDeleteThread,
  onStartPlaceThreadPin,
  onUnpinThread,
  onJumpToThreadPin,
}: ThreadsPanelProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [pinFilter, setPinFilter] = useState<'all' | 'pinned'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const pinnedCount = useMemo(
    () => threads.filter((t) => typeof t.pin_page === 'number' && t.pin_page >= 1).length,
    [threads]
  );

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return threads.filter((t) => {
      if (pinFilter === 'pinned' && !(typeof t.pin_page === 'number' && t.pin_page >= 1)) {
        return false;
      }
      if (!q) return true;
      const titleMatch = (t.title || '').toLowerCase().includes(q);
      const idMatch = t.thread_id.toLowerCase().includes(q);
      return titleMatch || idMatch;
    });
  }, [threads, searchQuery, pinFilter]);

  const startRename = (thr: ThreadItem) => {
    setConfirmDeleteId(null);
    setEditingId(thr.thread_id);
    setEditingTitle(thr.title || '');
  };

  const cancelRename = () => {
    setEditingId(null);
    setEditingTitle('');
  };

  const commitRename = async (threadId: string) => {
    const trimmed = editingTitle.trim();
    if (!trimmed || savingId) return;
    setSavingId(threadId);
    try {
      await onRenameThread(threadId, trimmed);
      setEditingId(null);
      setEditingTitle('');
    } finally {
      setSavingId(null);
    }
  };

  const handleRenameKeyDown = (e: KeyboardEvent<HTMLInputElement>, threadId: string) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitRename(threadId);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelRename();
    }
  };

  const handleConfirmDelete = async (threadId: string) => {
    if (deletingId) return;
    setDeletingId(threadId);
    try {
      await onDeleteThread(threadId);
      setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-2">
      {/* 顶部新建 + 搜索 */}
      <div className="space-y-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={onNewThread}
          className="ios-press w-full h-8 px-2.5 rounded-xl border border-[#E6E4DD] bg-white hover:bg-[#FFFBEB] hover:border-[#D97706]/70 disabled:opacity-45 text-[12px] font-medium text-[#1F2328] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed transition-colors"
        >
          <Plus className="w-3.5 h-3.5 text-[#D97706]" />
          <span>新建对话</span>
        </button>

        {threads.length > 0 && (
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索对话标题…"
              className="w-full h-7.5 pl-7.5 pr-7 rounded-lg border border-[#E6E4DD] bg-[#FAF9F6] focus:bg-white focus:border-[#D97706] focus:outline-none text-[11.5px] text-[#1F2328] placeholder:text-[#8C959F]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="清空搜索"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}
        {threads.length > 0 && pinnedCount > 0 && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPinFilter('all')}
              className={`h-5 px-2 rounded-full text-[10px] font-medium cursor-pointer transition-colors ${
                pinFilter === 'all'
                  ? 'bg-[#1C1917] text-white'
                  : 'bg-white border border-[#E6E4DD] text-[#57606A] hover:text-[#1F2328]'
              }`}
            >
              全部 {threads.length}
            </button>
            <button
              type="button"
              onClick={() => setPinFilter((v) => (v === 'pinned' ? 'all' : 'pinned'))}
              className={`h-5 px-2 rounded-full text-[10px] font-medium inline-flex items-center gap-0.5 cursor-pointer transition-colors ${
                pinFilter === 'pinned'
                  ? 'bg-[#0F766E] text-white'
                  : 'bg-white border border-[#E6E4DD] text-[#0F766E] hover:bg-[#CCFBF1]'
              }`}
            >
              <Pin className="w-2.5 h-2.5" />
              <span>已钉页 {pinnedCount}</span>
            </button>
          </div>
        )}
      </div>

      {!threads.length ? (
        <div className="mt-3 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F] leading-relaxed">
          暂无 AI 对话记录
          <br />
          可在右侧提问或划选原文发起对话
        </div>
      ) : !filteredThreads.length ? (
        <div className="mt-3 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F]">
          没有匹配的对话
        </div>
      ) : (
        <div className="space-y-1.5">
          {filteredThreads.map((thr) => {
            const isActive = thr.thread_id === activeThreadId;
            const isEditing = editingId === thr.thread_id;
            const isConfirmingDelete = confirmDeleteId === thr.thread_id;
            const timeLabel = formatRelativeTime(thr.updated_at || thr.created_at);

            if (isEditing) {
              return (
                <div
                  key={thr.thread_id}
                  className="p-2 rounded-xl border border-[#D97706] bg-[#FFFBEB] space-y-1.5"
                >
                  <input
                    type="text"
                    value={editingTitle}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    onKeyDown={(e) => handleRenameKeyDown(e, thr.thread_id)}
                    maxLength={120}
                    autoFocus
                    placeholder="输入对话标题…"
                    className="w-full h-7 px-2 rounded-lg border border-[#FDE68A] bg-white focus:border-[#D97706] focus:outline-none text-[12px] text-[#1F2328]"
                  />
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={cancelRename}
                      className="h-6 px-2 rounded-md border border-[#E6E4DD] bg-white text-[11px] text-[#57606A] hover:text-[#1F2328] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!editingTitle.trim() || savingId === thr.thread_id}
                      onClick={() => void commitRename(thr.thread_id)}
                      className="h-6 px-2 rounded-md bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 text-[11px] font-medium text-white inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Check className="w-3 h-3" />
                      <span>保存</span>
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={thr.thread_id}
                className={`group relative w-full text-left rounded-xl border transition-all overflow-hidden ${
                  isActive
                    ? 'border-[#D97706] bg-[#FFFBEB] shadow-xs'
                    : 'border-[#E6E4DD] bg-white hover:border-[#D97706]/60 hover:bg-[#FAF9F6]'
                }`}
              >
                {isActive && (
                  <span className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#D97706]" />
                )}

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (!isConfirmingDelete) {
                      onOpenThread(thr.thread_id);
                      if (typeof thr.pin_page === 'number' && thr.pin_page >= 1) {
                        onJumpToThreadPin?.(thr);
                      }
                    }
                  }}
                  className="w-full text-left p-2.5 pr-16 cursor-pointer disabled:cursor-not-allowed"
                >
                  <p className="text-[12.5px] font-medium text-[#1F2328] line-clamp-2 leading-snug">
                    {thr.title || '未命名对话'}
                  </p>
                  <div className="mt-1 flex items-center gap-1.5 text-[10.5px] text-[#8C959F] flex-wrap">
                    {typeof thr.pin_page === 'number' && thr.pin_page >= 1 && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0 rounded-md bg-[#CCFBF1] border border-[#99F6E4] text-[#0F766E] text-[10px] font-semibold font-mono tabular-nums">
                        <Pin className="w-2.5 h-2.5 shrink-0" />
                        <span>P.{thr.pin_page}</span>
                      </span>
                    )}
                    {timeLabel && <span>{timeLabel}</span>}
                    {thr.annotation_id && (
                      <span
                        title="历史选区标签关联会话"
                        className="px-1.5 py-0 rounded bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] text-[10px]"
                      >
                        旧标签
                      </span>
                    )}
                  </div>
                </button>

                {isConfirmingDelete ? (
                  <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1 bg-white/95 px-1.5 py-1 rounded-lg border border-[#FECACA] shadow-xs">
                    <button
                      type="button"
                      disabled={deletingId === thr.thread_id}
                      onClick={() => void handleConfirmDelete(thr.thread_id)}
                      className="px-1.5 py-0.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-[10.5px] font-medium text-white cursor-pointer disabled:opacity-50"
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-1 py-0.5 rounded text-[10.5px] text-[#57606A] hover:text-[#1F2328] cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <div className="absolute right-1.5 top-1.5 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        onStartPlaceThreadPin(thr);
                      }}
                      title={
                        typeof thr.pin_page === 'number' && thr.pin_page >= 1
                          ? '移动对话图钉位置'
                          : '将此对话钉到 PDF 页面'
                      }
                      aria-label="钉到页面"
                      className="w-6 h-6 rounded-md bg-white/90 hover:bg-[#CCFBF1] border border-[#E6E4DD] hover:border-[#99F6E4] text-[#57606A] hover:text-[#0F766E] inline-flex items-center justify-center cursor-pointer"
                    >
                      <Pin className="w-3 h-3" />
                    </button>
                    {typeof thr.pin_page === 'number' && thr.pin_page >= 1 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void onUnpinThread(thr.thread_id);
                        }}
                        title="取下对话图钉"
                        aria-label="取下对话图钉"
                        className="w-6 h-6 rounded-md bg-white/90 hover:bg-[#FEF2F2] border border-[#E6E4DD] hover:border-[#FECACA] text-[#57606A] hover:text-[#DC2626] inline-flex items-center justify-center cursor-pointer"
                      >
                        <PinOff className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        startRename(thr);
                      }}
                      title="重命名对话"
                      aria-label="重命名对话"
                      className="w-6 h-6 rounded-md bg-white/90 hover:bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteId(thr.thread_id);
                      }}
                      title="删除对话"
                      aria-label="删除对话"
                      className="w-6 h-6 rounded-md bg-white/90 hover:bg-[#FEF2F2] border border-[#E6E4DD] hover:border-[#FECACA] text-[#57606A] hover:text-[#DC2626] inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
