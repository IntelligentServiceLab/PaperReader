import { useEffect, useRef, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { ViewportAnchor } from '../../types/workbench';
import {
  computeViewportReadingPosition,
  type PageLayoutBox,
} from '../../utils/pdfViewportPage';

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

/**
 * 通过单一事实源阅读基线计算当前页与视口锚点（恒保证 currentPage === anchor.page），
 * 节流上报并防抖保存阅读进度。
 */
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
    lastReportedPageRef.current = initialPage;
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

      const containerRect = container.getBoundingClientRect();
      const viewTop = container.scrollTop;
      // 使用与 usePdfPages.scrollToHighlight 完全一致的视口相对坐标系，
      // 避免无 relative 的滚动容器下 offsetTop 混入工具栏/搜索栏高度。
      const pages: PageLayoutBox[] = [];
      for (const [pageNum, wrap] of pageNodesRef.current.entries()) {
        const rect = wrap.getBoundingClientRect();
        pages.push({
          page: pageNum,
          top: viewTop + (rect.top - containerRect.top),
          height: rect.height,
        });
      }

      const readingPos = computeViewportReadingPosition({
        viewTop,
        clientHeight: container.clientHeight,
        scrollHeight: container.scrollHeight,
        pages,
      });
      if (!readingPos) return;

      const { currentPage: current, anchor: nextAnchor } = readingPos;

      if (current !== lastReportedPageRef.current) {
        lastReportedPageRef.current = current;
        onCurrentPageChange(current);
      }

      const lastAnchor = lastReportedAnchorRef.current;
      if (
        !lastAnchor ||
        lastAnchor.page !== nextAnchor.page ||
        Math.abs(lastAnchor.yNorm - nextAnchor.yNorm) >= 15
      ) {
        lastReportedAnchorRef.current = nextAnchor;
        onViewportAnchorChange?.(nextAnchor);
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
