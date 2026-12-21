import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { fetchPaperStatusApi, fetchPaperTocApi } from '../../../api/papers';
import type { PaperItem, PaperStatusResponse, TocItem } from '../../../types/workbench';

interface UsePaperIngestPollingOptions {
  activePaperId: string | null;
  activePaperIdRef: RefObject<string | null>;
  isIngesting: boolean;
  setPaperIngestStatus: Dispatch<SetStateAction<PaperStatusResponse | null>>;
  setPapers: Dispatch<SetStateAction<PaperItem[]>>;
  setToc: Dispatch<SetStateAction<TocItem[]>>;
}

/** 论文处于 PENDING/PROCESSING 时按 2.5 秒轮询后台解析状态，READY 后刷新目录。 */
export function usePaperIngestPolling({
  activePaperId,
  activePaperIdRef,
  isIngesting,
  setPaperIngestStatus,
  setPapers,
  setToc,
}: UsePaperIngestPollingOptions) {
  useEffect(() => {
    if (!activePaperId || !isIngesting) return;

    let cancelled = false;
    let timerId: number | null = null;

    const poll = async () => {
      try {
        const status = await fetchPaperStatusApi(activePaperId);
        if (cancelled) return;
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
          fetchPaperTocApi(activePaperId)
            .then((tocRes) => {
              if (!cancelled && activePaperIdRef.current === activePaperId) {
                setToc(tocRes);
              }
            })
            .catch(() => {
              // Ignore silent TOC refresh failures
            });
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
      } catch {
        // Silent retry on next tick
      }
    };

    void poll();
    timerId = window.setInterval(() => {
      void poll();
    }, 2500);

    return () => {
      cancelled = true;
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
    setToc,
  ]);
}
