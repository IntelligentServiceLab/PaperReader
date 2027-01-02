import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { isAbortError } from '../../../api/client';
import { fetchPaperStatusApi } from '../../../api/papers';
import type { PaperItem, PaperStatusResponse } from '../../../types/workbench';

interface UsePaperIngestPollingOptions {
  activePaperId: string | null;
  activePaperIdRef: RefObject<string | null>;
  isIngesting: boolean;
  setPaperIngestStatus: Dispatch<SetStateAction<PaperStatusResponse | null>>;
  setPapers: Dispatch<SetStateAction<PaperItem[]>>;
  /** 独立于轮询 cleanup 的目录刷新动作，避免 isIngesting 翻 false 时误取消 300ms 延迟 /toc */
  refreshToc: (paperId: string) => Promise<void>;
}

/** 论文处于 PENDING/PROCESSING 时按 2.5 秒轮询后台解析状态，READY 后交由 usePaperNotes 独立刷新目录。 */
export function usePaperIngestPolling({
  activePaperId,
  activePaperIdRef,
  isIngesting,
  setPaperIngestStatus,
  setPapers,
  refreshToc,
}: UsePaperIngestPollingOptions) {
  useEffect(() => {
    if (!activePaperId || !isIngesting) return;

    let cancelled = false;
    let timerId: number | null = null;
    let statusAbort: AbortController | null = null;

    const poll = async () => {
      statusAbort?.abort();
      const controller = new AbortController();
      statusAbort = controller;

      try {
        const status = await fetchPaperStatusApi(activePaperId, controller.signal);
        if (cancelled || activePaperIdRef.current !== activePaperId) return;
        setPaperIngestStatus(status);
        const st = (status.parseStatus || '').toUpperCase();

        if (st === 'READY') {
          if (timerId !== null) {
            window.clearInterval(timerId);
            timerId = null;
          }
          setPapers((prev) =>
            prev.map((p) =>
              p.paper_id === activePaperId
                ? { ...p, parse_status: 'READY', error_message: null }
                : p
            )
          );
          // 关键：refreshToc 生命周期绑定在 usePaperNotes（切论文/卸载才取消），
          // 不受上方 setPapers 使 isIngesting 翻 false 触发本 effect cleanup 的影响。
          void refreshToc(activePaperId);
        } else if (st === 'FAILED') {
          if (timerId !== null) {
            window.clearInterval(timerId);
            timerId = null;
          }
          setPapers((prev) =>
            prev.map((p) =>
              p.paper_id === activePaperId
                ? {
                    ...p,
                    parse_status: 'FAILED',
                    error_message: status.errorMessage ?? '论文解析失败',
                  }
                : p
            )
          );
        }
      } catch (err) {
        if (isAbortError(err)) return;
        // Silent retry on next tick
      } finally {
        if (statusAbort === controller) {
          statusAbort = null;
        }
      }
    };

    void poll();
    timerId = window.setInterval(() => {
      void poll();
    }, 2500);

    return () => {
      cancelled = true;
      statusAbort?.abort();
      if (timerId !== null) {
        window.clearInterval(timerId);
      }
    };
  }, [
    activePaperId,
    isIngesting,
    activePaperIdRef,
    setPaperIngestStatus,
    setPapers,
    refreshToc,
  ]);
}
