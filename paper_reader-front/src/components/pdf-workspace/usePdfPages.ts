import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { BBox } from '../../types/workbench';

interface UsePdfPagesOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  pdfDoc: PDFDocumentProxy | null;
  paperId: string | null;
  initialPage: number;
  /** 纯译文模式 PDF 槽位宽为 0 时暂停观察，避免误判离屏并清空所有 Canvas 位图 */
  paused?: boolean;
}

/** 跨页距离超过该视口倍数时改用 instant 直跳，避免 smooth 扫过沿途页触发光栅化与 textLayer 渲染风暴。 */
const SMOOTH_SCROLL_MAX_VIEWPORTS = 1.5;

function getPageTopInContainer(container: HTMLElement, pageEl: HTMLElement): number {
  return container.scrollTop + (pageEl.getBoundingClientRect().top - container.getBoundingClientRect().top);
}

function resolveScrollBehavior(
  container: HTMLElement,
  targetTop: number,
  preferSmooth: boolean
): ScrollBehavior {
  if (!preferSmooth) return 'auto';
  const distance = Math.abs(targetTop - container.scrollTop);
  return distance > container.clientHeight * SMOOTH_SCROLL_MAX_VIEWPORTS ? 'auto' : 'smooth';
}

/** 管理页面节点注册、视口内懒渲染集与按页/高亮滚动定位。 */
export function usePdfPages({
  scrollRef,
  pdfDoc,
  paperId,
  initialPage,
  paused = false,
}: UsePdfPagesOptions) {
  const pageNodesRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const restoredForPaperRef = useRef<string | null>(null);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2, 3]));

  const registerPageNode = useCallback((pageNum: number, node: HTMLDivElement | null) => {
    const prevNode = pageNodesRef.current.get(pageNum);
    if (prevNode && prevNode !== node && observerRef.current) {
      observerRef.current.unobserve(prevNode);
    }

    if (node) {
      pageNodesRef.current.set(pageNum, node);
      if (observerRef.current) {
        observerRef.current.observe(node);
      }
    } else {
      pageNodesRef.current.delete(pageNum);
    }
  }, []);

  const scrollToPage = useCallback(
    (pdfPage: number, smooth = true) => {
      const container = scrollRef.current;
      const wrap = pageNodesRef.current.get(Number(pdfPage));
      if (!wrap) return;
      if (!container) {
        wrap.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
        return;
      }
      const targetTop = Math.max(0, getPageTopInContainer(container, wrap) - 16);
      container.scrollTo({
        top: targetTop,
        behavior: resolveScrollBehavior(container, targetTop, smooth),
      });
    },
    [scrollRef]
  );

  const scrollToHighlight = useCallback(
    (
      pdfPage: number,
      bbox?: BBox,
      align: 'center' | 'top' = 'center',
      smooth = true
    ) => {
      const container = scrollRef.current;
      const wrap = pageNodesRef.current.get(Number(pdfPage));
      if (!container || !wrap) return;

      if (!bbox) {
        if (align === 'top') {
          scrollToPage(pdfPage, smooth);
        } else {
          const pageRect = wrap.getBoundingClientRect();
          const pageTop = getPageTopInContainer(container, wrap);
          const targetTop = Math.max(
            0,
            pageTop + pageRect.height * 0.5 - container.clientHeight * 0.5
          );
          container.scrollTo({
            top: targetTop,
            behavior: resolveScrollBehavior(container, targetTop, smooth),
          });
        }
        return;
      }

      const pageRect = wrap.getBoundingClientRect();
      const pageTop = getPageTopInContainer(container, wrap);
      const yRatio =
        align === 'top' ? bbox[1] / 1000 : ((bbox[1] + bbox[3]) / 2) / 1000;
      const viewportOffset =
        align === 'top'
          ? Math.max(28, container.clientHeight * 0.12)
          : container.clientHeight * 0.42;
      const targetTop = Math.max(0, pageTop + pageRect.height * yRatio - viewportOffset);

      container.scrollTo({
        top: targetTop,
        behavior: resolveScrollBehavior(container, targetTop, smooth),
      });
    },
    [scrollRef, scrollToPage]
  );

  useEffect(() => {
    restoredForPaperRef.current = null;
    if (!paperId) return;
    pageNodesRef.current.clear();
    const seedStart = Math.max(1, initialPage - 1);
    setVisiblePages(new Set([seedStart, seedStart + 1, seedStart + 2]));
    // Intentionally reset only when switching papers, matching the original load lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paperId]);

  // IntersectionObserver for viewport lazy rendering (+/- ~2 pages via 900px rootMargin)
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !pdfDoc || paused) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (root.clientWidth < 10) return;
        setVisiblePages((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const pageAttr = entry.target.getAttribute('data-page');
            const pageNum = pageAttr ? Number(pageAttr) : NaN;
            if (!Number.isFinite(pageNum)) continue;
            if (entry.isIntersecting) {
              if (!next.has(pageNum)) {
                next.add(pageNum);
                changed = true;
              }
            } else if (next.has(pageNum)) {
              next.delete(pageNum);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: '900px 0px', threshold: 0 }
    );

    observerRef.current = observer;
    for (const node of pageNodesRef.current.values()) {
      observer.observe(node);
    }

    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [pdfDoc, scrollRef, paused]);

  useEffect(() => {
    if (!pdfDoc || !paperId) return;
    if (restoredForPaperRef.current === paperId) return;
    restoredForPaperRef.current = paperId;

    const targetPage = Math.min(Math.max(1, initialPage), pdfDoc.numPages);
    if (targetPage > 1) {
      const timer = window.setTimeout(() => {
        scrollToPage(targetPage, false);
      }, 120);
      return () => window.clearTimeout(timer);
    }
  }, [pdfDoc, paperId, initialPage, scrollToPage]);

  return {
    visiblePages,
    pageNodesRef,
    registerPageNode,
    scrollToPage,
    scrollToHighlight,
  };
}
