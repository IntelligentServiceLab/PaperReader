import { useEffect, useRef, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';

interface UsePdfScrollTrackingOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  pdfDoc: PDFDocumentProxy | null;
  paperId: string | null;
  initialPage: number;
  pageNodesRef: RefObject<Map<number, HTMLDivElement>>;
  onCurrentPageChange: (page: number) => void;
  onSaveProgress: (paperId: string, page: number) => void;
}

/** 通过滚动位置计算当前页，节流上报页码并防抖保存阅读进度。 */
export function usePdfScrollTracking({
  scrollRef,
  pdfDoc,
  paperId,
  initialPage,
  pageNodesRef,
  onCurrentPageChange,
  onSaveProgress,
}: UsePdfScrollTrackingOptions) {
  const progressTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const lastReportedPageRef = useRef<number>(initialPage);
  const lastSavedPageRef = useRef<number>(initialPage);

  useEffect(() => {
    lastSavedPageRef.current = initialPage;
    // Match the original load lifecycle: only reset the saved-page baseline when paperId changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paperId]);

  useEffect(() => {
    return () => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const scheduleScrollTracking = () => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const container = scrollRef.current;
      if (!container || !pdfDoc || !paperId) return;

      const viewTop = container.scrollTop;
      const viewBottom = viewTop + container.clientHeight;
      let current = 1;
      let bestVisible = -1;

      const sortedPages = Array.from(pageNodesRef.current.entries()).sort((a, b) => a[0] - b[0]);
      for (const [pageNum, wrap] of sortedPages) {
        const top = wrap.offsetTop;
        const bottom = top + wrap.offsetHeight;
        const overlap = Math.min(viewBottom, bottom) - Math.max(viewTop, top);
        if (overlap > bestVisible) {
          bestVisible = overlap;
          current = pageNum;
        }
      }
      if (bestVisible <= 0) {
        const probe = viewTop + 72;
        for (const [pageNum, wrap] of sortedPages) {
          if (wrap.offsetTop <= probe) {
            current = pageNum;
          }
        }
      }

      if (current !== lastReportedPageRef.current) {
        lastReportedPageRef.current = current;
        onCurrentPageChange(current);
      }

      if (current !== lastSavedPageRef.current) {
        if (progressTimerRef.current !== null) {
          window.clearTimeout(progressTimerRef.current);
        }
        const targetPaper = paperId;
        progressTimerRef.current = window.setTimeout(() => {
          lastSavedPageRef.current = current;
          onSaveProgress(targetPaper, current);
        }, 600);
      }
    });
  };

  return { scheduleScrollTracking };
}
