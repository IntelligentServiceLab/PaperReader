import type { ThreadItem } from '../../types/workbench';

interface ThreadsPanelProps {
  freeThreads: ThreadItem[];
  activeThreadId: string | null;
  activeAnnotationId: string | null;
  onOpenThread: (threadId: string) => void;
}

export function ThreadsPanel({
  freeThreads,
  activeThreadId,
  activeAnnotationId,
  onOpenThread,
}: ThreadsPanelProps) {
  if (!freeThreads.length) {
    return (
      <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F] leading-relaxed">
        暂无全篇自由对话
        <br />
        可在右侧工作台直接发起全篇提问
      </div>
    );
  }

  return (
    <>
      {freeThreads.map((thr) => {
        const isActive = thr.thread_id === activeThreadId && !activeAnnotationId;
        return (
          <button
            key={thr.thread_id}
            type="button"
            onClick={() => onOpenThread(thr.thread_id)}
            className={`ios-press relative w-full text-left p-2.5 rounded-xl border transition-all cursor-pointer overflow-hidden ${
              isActive
                ? 'border-[#D97706] bg-[#FFFBEB] shadow-xs'
                : 'border-[#E6E4DD] bg-white hover:border-[#D97706]/60 hover:bg-[#FAF9F6]'
            }`}
          >
            {isActive && (
              <span className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#D97706]" />
            )}
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[10.5px] font-medium px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#92400E]">
                全篇对话
              </span>
              <span className="text-[10.5px] font-mono text-[#8C959F]">
                {thr.thread_id.slice(-6)}
              </span>
            </div>
            <p className="text-[12.5px] text-[#1F2328] line-clamp-2 leading-snug">
              {thr.title || '未命名自由对话'}
            </p>
          </button>
        );
      })}
    </>
  );
}
