import { useEffect, useRef, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { ViewportAnchor } from '../../types/workbench';

interface UsePdfScrollTrackingOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  pdfDoc: PDFDocumentProxy | null;
  paperId: string | null;
  initialPage: number;
  pageNodesRef: RefObject<Map<number, HTMLDivElement>>;
  onCurrentPageChange: (page: number) => void;
  onViewportAnchorChange?: (anchor: ViewportAnchor) => void;
  onSaveProgress: (paperId: string, page: number) => void;
}

/** 通过滚动位置计算当前页与视口锚点，节流上报并防抖保存阅读进度。 */
export function usePdfScrollTracking({
  scrollRef,
  pdfDoc,
  paperId,
  initialPage,
  pageNodesRef,
  onCurrentPageChange,
  onViewportAnchorChange,
  onSaveProgress,
}: UsePdfScrollTrackingOptions) {
  const progressTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const lastReportedPageRef = useRef<number>(initialPage);
  const lastReportedAnchorRef = useRef<ViewportAnchor | null>(null);
  const lastSavedPageRef = useRef<number>(initialPage);

  useEffect(() => {
    lastSavedPageRef.current = initialPage;
    lastReportedAnchorRef.current = null;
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

      if (sortedPages.length > 0) {
        const probeY = viewTop + container.clientHeight * 0.18;
        let anchorPage = sortedPages[0][0];
        let anchorWrap = sortedPages[0][1];
        for (const [pageNum, wrap] of sortedPages) {
          if (wrap.offsetTop <= probeY) {
            anchorPage = pageNum;
            anchorWrap = wrap;
          } else {
            break;
          }
        }
        const yNorm = Math.round(
          Math.min(
            1000,
            Math.max(
              0,
              ((probeY - anchorWrap.offsetTop) / Math.max(1, anchorWrap.offsetHeight)) * 1000
            )
          )
        );
        const lastAnchor = lastReportedAnchorRef.current;
        if (
          !lastAnchor ||
          lastAnchor.page !== anchorPage ||
          Math.abs(lastAnchor.yNorm - yNorm) >= 15
        ) {
          const nextAnchor: ViewportAnchor = { page: anchorPage, yNorm };
          lastReportedAnchorRef.current = nextAnchor;
          onViewportAnchorChange?.(nextAnchor);
        }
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
