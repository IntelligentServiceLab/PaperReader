import { useEffect, useRef, useState, type RefObject } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

interface PageThumbnailItemProps {
  pdfDoc: PDFDocumentProxy;
  pageNum: number;
  isCurrent: boolean;
  isVisible: boolean;
  onRegisterNode: (pageNum: number, node: HTMLButtonElement | null) => void;
  onClick: () => void;
}

function PageThumbnailItem({
  pdfDoc,
  pageNum,
  isCurrent,
  isVisible,
  onRegisterNode,
  onClick,
}: PageThumbnailItemProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderedSize, setRenderedSize] = useState<{ w: number; h: number }>({ w: 96, h: 136 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!isVisible) {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;

    pdfDoc
      .getPage(pageNum)
      .then((page) => {
        if (cancelled) return;
        const vp = page.getViewport({ scale: 0.22 });
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        setRenderedSize({ w: Math.round(vp.width), h: Math.round(vp.height) });

        const targetCanvas = canvasRef.current;
        const ctx = targetCanvas?.getContext('2d');
        if (!targetCanvas || !ctx) return;

        targetCanvas.width = Math.max(1, Math.floor(vp.width * dpr));
        targetCanvas.height = Math.max(1, Math.floor(vp.height * dpr));
        targetCanvas.style.width = '100%';
        targetCanvas.style.height = 'auto';

        renderTask = page.render({
          canvas: targetCanvas,
          canvasContext: ctx,
          viewport: vp,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        return renderTask.promise;
      })
      .catch(() => {
        // Ignore cancelled/aborted thumbnail render
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNum, isVisible]);

  return (
    <button
      ref={(node) => onRegisterNode(pageNum, node)}
      data-thumb-page={pageNum}
      type="button"
      onClick={onClick}
      className={`ios-press group flex flex-col items-center gap-1.5 p-1.5 rounded-xl border transition-all cursor-pointer ${
        isCurrent
          ? 'border-[#D97706] bg-[#FFFBEB] ring-2 ring-[#D97706]/25 shadow-xs'
          : 'border-[#E6E4DD] bg-[#FAF9F6] hover:border-[#D97706]/60 hover:bg-white'
      }`}
    >
      <div
        style={{ aspectRatio: `${renderedSize.w} / ${renderedSize.h}` }}
        className="w-full rounded-lg bg-white border border-[#E6E4DD]/80 overflow-hidden flex items-center justify-center shadow-2xs"
      >
        <canvas ref={canvasRef} className="block w-full h-auto" />
      </div>
      <span
        className={`px-2 py-0.5 rounded-full text-[10.5px] font-mono tabular-nums font-medium ${
          isCurrent
            ? 'bg-[#D97706] text-white'
            : 'text-[#57606A] group-hover:text-[#1F2328]'
        }`}
      >
        {pageNum}
      </span>
    </button>
  );
}

interface ThumbnailsPanelProps {
  pdfDoc: PDFDocumentProxy | null;
  pageNumbers: number[];
  currentPage: number;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  onJumpToPage: (pdfPage: number) => void;
}

export function ThumbnailsPanel({
  pdfDoc,
  pageNumbers,
  currentPage,
  scrollContainerRef,
  onJumpToPage,
}: ThumbnailsPanelProps) {
  const [visibleThumbs, setVisibleThumbs] = useState<Set<number>>(() => new Set([1, 2, 3, 4, 5, 6]));
  const observerRef = useRef<IntersectionObserver | null>(null);
  const nodesRef = useRef<Map<number, HTMLButtonElement>>(new Map());

  useEffect(() => {
    if (!pdfDoc) return;
    const root = scrollContainerRef.current;
    if (!root) return;

    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleThumbs((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const attr = entry.target.getAttribute('data-thumb-page');
            const pageNum = attr ? Number(attr) : NaN;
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
      { root, rootMargin: '260px 0px', threshold: 0.01 }
    );

    observerRef.current = observer;
    for (const node of nodesRef.current.values()) {
      observer.observe(node);
    }

    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [pdfDoc, scrollContainerRef]);

  const registerThumbNode = (pageNum: number, node: HTMLButtonElement | null) => {
    const prev = nodesRef.current.get(pageNum);
    if (prev && prev !== node && observerRef.current) {
      observerRef.current.unobserve(prev);
    }
    if (node) {
      nodesRef.current.set(pageNum, node);
      observerRef.current?.observe(node);
    } else {
      nodesRef.current.delete(pageNum);
    }
  };

  if (!pdfDoc || !pageNumbers.length) {
    return (
      <div className="mt-4 p-4 rounded-xl border border-dashed border-[#E6E4DD] bg-[#FAF9F6] text-center text-[12px] text-[#8C959F]">
        等待 PDF 页面加载…
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-2.5 pb-4">
      {pageNumbers.map((pageNum) => (
        <PageThumbnailItem
          key={pageNum}
          pdfDoc={pdfDoc}
          pageNum={pageNum}
          isCurrent={currentPage === pageNum}
          isVisible={visibleThumbs.has(pageNum)}
          onRegisterNode={registerThumbNode}
          onClick={() => onJumpToPage(pageNum)}
        />
      ))}
    </div>
  );
}
