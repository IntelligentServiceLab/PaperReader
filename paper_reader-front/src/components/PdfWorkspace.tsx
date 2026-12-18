import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import { BookOpen, FileUp, SquareDashedMousePointer, Type, X } from 'lucide-react';
import { fetchPaperPdfBufferApi } from '../api/papers';
import type {
  AnnotationItem,
  BBox,
  CitationHighlight,
  HighlightColor,
  PdfHighlightItem,
  PendingRegion,
  ReaderTheme,
} from '../types/workbench';
import { getHighlightColorMeta, mergeBBoxes } from '../utils/highlights';
import { bindTextLayerSelection } from '../utils/pdfTextSelection';
import { useDevicePixelRatio } from '../hooks/useDevicePixelRatio';
import { HighlightEditPopover } from './HighlightEditPopover';
import { PageTextBoxLayer, type DraftTextBoxState } from './PageTextBoxLayer';
import { PdfSearchBar } from './PdfSearchBar';
import { TextSelectionPopover } from './TextSelectionPopover';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

export interface PdfWorkspaceHandle {
  scrollToPage: (pdfPage: number, smooth?: boolean) => void;
  scrollToHighlight: (pdfPage: number, bbox?: BBox) => void;
  computeFitWidthScale: () => Promise<number | null>;
}

interface PdfWorkspaceProps {
  paperId: string | null;
  hasPapers: boolean;
  theme: ReaderTheme;
  onOpenUpload: () => void;
  initialPage?: number;
  currentPage?: number;
  scale: number;
  fitWidthMode?: boolean;
  isResizingLayout?: boolean;
  onAutoFitScale?: (nextScale: number) => void;
  selectMode: boolean;
  textBoxMode: boolean;
  showAnnotations: boolean;
  annotations: AnnotationItem[];
  highlights: PdfHighlightItem[];
  activeHighlightId?: number | null;
  activeAnnotationId: string | null;
  pendingRegion: PendingRegion | null;
  activeHighlights: CitationHighlight[];
  activeCitationId: string | null;
  highlightVersion: number;
  searchOpen: boolean;
  hasOpenModal?: boolean;
  searchFocusTrigger: number;
  onCloseSearch: () => void;
  onClearCitation?: () => void;
  onClearActiveHighlight?: () => void;
  onFocusCitation?: () => void;
  onTotalPagesChange: (total: number) => void;
  onPdfDocChange?: (doc: PDFDocumentProxy | null) => void;
  onCurrentPageChange: (page: number) => void;
  onSaveProgress: (paperId: string, page: number) => void;
  onRegionSelected: (region: PendingRegion) => void;
  onAskTextSelection: (region: PendingRegion) => void;
  onTranslateTextSelection: (region: PendingRegion) => void;
  onCreateHighlight: (payload: {
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
  }) => Promise<void>;
  onCreateTextBox: (payload: {
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
    font_size: number;
  }) => Promise<void>;
  onUpdateHighlight: (
    id: number,
    payload: {
      color?: HighlightColor;
      comment?: string;
      selected_text?: string;
      font_size?: number;
      rects?: BBox[];
    }
  ) => Promise<void>;
  onDeleteHighlight: (id: number) => Promise<void>;
  onAskHighlight: (highlight: PdfHighlightItem) => void;
  onExitSelectMode: () => void;
  onExitTextBoxMode: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onOpenAnnotation: (annotationId: string) => void;
}

interface DragRect {
  pageNum: number;
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
  bboxLabel: string;
}

interface TextSelectionState {
  region: PendingRegion;
  rects: BBox[];
  left: number;
  top: number;
  placeBelow: boolean;
}

interface HighlightEditState {
  highlightId: number;
  left: number;
  top: number;
  placeBelow: boolean;
}

interface SearchMatch {
  pageNum: number;
  matchIndexInPage: number;
}

interface PageSize {
  width: number;
  height: number;
}

interface PageBoxProps {
  pdfDoc: PDFDocumentProxy;
  pageNum: number;
  scale: number;
  renderScale: number;
  devicePixelRatio: number;
  isCurrentPage: boolean;
  theme: ReaderTheme;
  isVisible: boolean;
  defaultBaseSize: PageSize;
  selectMode: boolean;
  textBoxMode: boolean;
  showAnnotations: boolean;
  annotations: AnnotationItem[];
  highlights: PdfHighlightItem[];
  focusedHighlightId: number | null;
  activeAnnotationId: string | null;
  pendingRegion: PendingRegion | null;
  activeHighlights: CitationHighlight[];
  activeCitationId: string | null;
  highlightVersion: number;
  onClearCitation?: () => void;
  searchQuery: string;
  activeMatchIndexInPage: number | null;
  selectedTextBoxId: number | null;
  editingTextBoxId: number | null;
  draftTextBox: DraftTextBoxState | null;
  getCachedTextContent: (pageNum: number) => Promise<TextContent>;
  onPageMeasured: (pageNum: number, node: HTMLDivElement | null) => void;
  onRegionSelected: (region: PendingRegion) => void;
  onOpenAnnotation: (annotationId: string) => void;
  onDropDraftTextBox: (pageNum: number, x0: number, y0: number) => void;
  onSelectTextBox: (id: number) => void;
  onStartEditTextBox: (id: number) => void;
  onStopEditTextBox: () => void;
  onCommitDraftTextBox: (payload: {
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
    font_size: number;
  }) => Promise<void>;
  onCancelDraftTextBox: () => void;
  onUpdateTextBox: (
    id: number,
    payload: {
      color?: HighlightColor;
      selected_text?: string;
      font_size?: number;
      rects?: BBox[];
    }
  ) => Promise<void>;
  onDeleteTextBox: (id: number) => Promise<void>;
}

function bboxToStyle(bbox: BBox): CSSProperties {
  const [x0, y0, x1, y1] = bbox;
  return {
    left: `${(x0 / 10).toFixed(2)}%`,
    top: `${(y0 / 10).toFixed(2)}%`,
    width: `${(Math.max(1, x1 - x0) / 10).toFixed(2)}%`,
    height: `${(Math.max(1, y1 - y0) / 10).toFixed(2)}%`,
  };
}

function extractNormalizedLineRects(range: Range, pageRect: DOMRect): BBox[] {
  const raw: BBox[] = [];
  for (const r of Array.from(range.getClientRects())) {
    if (r.width <= 1.5 || r.height <= 1.5) continue;
    if (
      r.right <= pageRect.left ||
      r.left >= pageRect.right ||
      r.bottom <= pageRect.top ||
      r.top >= pageRect.bottom
    ) {
      continue;
    }
    const left = Math.max(pageRect.left, r.left);
    const top = Math.max(pageRect.top, r.top);
    const right = Math.min(pageRect.right, r.right);
    const bottom = Math.min(pageRect.bottom, r.bottom);
    const x0 = Math.round(((left - pageRect.left) / pageRect.width) * 10000) / 10;
    const y0 = Math.round(((top - pageRect.top) / pageRect.height) * 10000) / 10;
    const x1 = Math.round(((right - pageRect.left) / pageRect.width) * 10000) / 10;
    const y1 = Math.round(((bottom - pageRect.top) / pageRect.height) * 10000) / 10;
    if (x1 - x0 >= 1.5 && y1 - y0 >= 1.5) {
      raw.push([x0, y0, x1, y1]);
    }
  }

  if (raw.length <= 1) return raw;
  raw.sort((a, b) => (Math.abs(a[1] - b[1]) < 4 ? a[0] - b[0] : a[1] - b[1]));

  const merged: BBox[] = [raw[0]];
  for (let i = 1; i < raw.length; i += 1) {
    const cur = raw[i];
    const prev = merged[merged.length - 1];
    if (
      Math.abs(prev[1] - cur[1]) < 6 &&
      Math.abs(prev[3] - cur[3]) < 6 &&
      cur[0] <= prev[2] + 8
    ) {
      merged[merged.length - 1] = [
        Math.min(prev[0], cur[0]),
        Math.min(prev[1], cur[1]),
        Math.max(prev[2], cur[2]),
        Math.max(prev[3], cur[3]),
      ];
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function extractPlainTextFromContent(tc: TextContent): string {
  let out = '';
  for (const item of tc.items) {
    if ('str' in item) {
      out += item.str;
    }
  }
  return out;
}

function applySearchHighlightsToTextLayer(
  container: HTMLElement,
  query: string,
  activeMatchInPage: number | null
): void {
  const spans = Array.from(container.querySelectorAll<HTMLSpanElement>('span'));
  for (const span of spans) {
    if (span.dataset.rawText !== undefined) {
      span.textContent = span.dataset.rawText;
    } else {
      span.dataset.rawText = span.textContent ?? '';
    }
  }

  const trimmed = query.trim();
  if (!trimmed) return;

  const lowerQuery = trimmed.toLowerCase();
  const spanSlices: Array<{ span: HTMLSpanElement; raw: string; start: number; end: number }> = [];
  let cursor = 0;
  let fullText = '';

  for (const span of spans) {
    const raw = span.dataset.rawText ?? '';
    if (!raw) continue;
    spanSlices.push({ span, raw, start: cursor, end: cursor + raw.length });
    fullText += raw;
    cursor += raw.length;
  }

  const lowerFull = fullText.toLowerCase();
  const matches: Array<{ start: number; end: number; matchIdx: number }> = [];
  let searchFrom = 0;
  let matchIdx = 0;

  while (searchFrom <= lowerFull.length - lowerQuery.length) {
    const found = lowerFull.indexOf(lowerQuery, searchFrom);
    if (found === -1) break;
    matches.push({ start: found, end: found + lowerQuery.length, matchIdx });
    matchIdx += 1;
    searchFrom = found + Math.max(1, lowerQuery.length);
  }

  if (!matches.length) return;

  for (const slice of spanSlices) {
    const overlapping = matches.filter((m) => m.end > slice.start && m.start < slice.end);
    if (!overlapping.length) continue;

    let html = '';
    let localPos = 0;
    for (const m of overlapping) {
      const relStart = Math.max(0, m.start - slice.start);
      const relEnd = Math.min(slice.raw.length, m.end - slice.start);
      if (relStart > localPos) {
        html += escapeHtmlText(slice.raw.slice(localPos, relStart));
      }
      const isActive = activeMatchInPage !== null && m.matchIdx === activeMatchInPage;
      html += `<mark class="pdf-search-match${isActive ? ' active' : ''}">${escapeHtmlText(
        slice.raw.slice(relStart, relEnd)
      )}</mark>`;
      localPos = relEnd;
    }
    if (localPos < slice.raw.length) {
      html += escapeHtmlText(slice.raw.slice(localPos));
    }
    slice.span.innerHTML = html;
  }
}

const PdfPageView = memo(function PdfPageView({
  pdfDoc,
  pageNum,
  scale,
  renderScale,
  devicePixelRatio,
  isCurrentPage,
  theme,
  isVisible,
  defaultBaseSize,
  selectMode,
  textBoxMode,
  showAnnotations,
  annotations,
  highlights,
  focusedHighlightId,
  activeAnnotationId,
  pendingRegion,
  activeHighlights,
  activeCitationId,
  highlightVersion,
  onClearCitation,
  searchQuery,
  activeMatchIndexInPage,
  selectedTextBoxId,
  editingTextBoxId,
  draftTextBox,
  getCachedTextContent,
  onPageMeasured,
  onRegionSelected,
  onOpenAnnotation,
  onDropDraftTextBox,
  onSelectTextBox,
  onStartEditTextBox,
  onStopEditTextBox,
  onCommitDraftTextBox,
  onCancelDraftTextBox,
  onUpdateTextBox,
  onDeleteTextBox,
}: PageBoxProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const isCurrentPageRef = useRef(isCurrentPage);
  const renderedKeyRef = useRef<string | null>(null);
  isCurrentPageRef.current = isCurrentPage;
  const [baseSize, setBaseSize] = useState<PageSize>(defaultBaseSize);
  const [textLayerReady, setTextLayerReady] = useState(0);
  const [dragRect, setDragRect] = useState<DragRect | null>(null);

  const width = Math.round(baseSize.width * scale);
  const height = Math.round(baseSize.height * scale);

  useEffect(() => {
    setBaseSize(defaultBaseSize);
  }, [defaultBaseSize]);

  // 1. Double-buffered canvas rasterization (driven by debounced renderScale & dpr, zero white flash)
  useEffect(() => {
    const canvas = canvasRef.current;

    if (!isVisible) {
      renderedKeyRef.current = null;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }

    const targetKey = `${pageNum}@${renderScale.toFixed(3)}@${devicePixelRatio.toFixed(3)}`;
    if (renderedKeyRef.current === targetKey && canvas && canvas.width > 0) {
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let staggerTimer: number | null = null;

    const startRender = () => {
      pdfDoc
        .getPage(pageNum)
        .then(async (page) => {
          if (cancelled) return;
          const baseVp = page.getViewport({ scale: 1.0 });
          setBaseSize((prev) =>
            Math.abs(prev.width - baseVp.width) > 0.5 ||
            Math.abs(prev.height - baseVp.height) > 0.5
              ? { width: baseVp.width, height: baseVp.height }
              : prev
          );

          const viewport = page.getViewport({ scale: renderScale });
          const MAX_CANVAS_PIXELS = 16_000_000;
          // At least 2x supersampling so small 2-column academic fonts stay crisp even in split mode or 1x displays
          const rawDpr = Math.min(Math.max(devicePixelRatio || 1, 2), 3);
          const pixelCap = Math.sqrt(
            MAX_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height)
          );
          const outputScale = Math.max(1, Math.min(rawDpr, pixelCap));
          const backingW = Math.max(1, Math.round(viewport.width * outputScale));
          const backingH = Math.max(1, Math.round(viewport.height * outputScale));

          // Render to offscreen canvas first so visible canvas never flashes blank white
          const offscreen = document.createElement('canvas');
          offscreen.width = backingW;
          offscreen.height = backingH;
          const offCtx = offscreen.getContext('2d');
          if (!offCtx) return;

          const scaleX = backingW / Math.max(1, viewport.width);
          const scaleY = backingH / Math.max(1, viewport.height);
          offCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
          renderTask = page.render({ canvas: offscreen, canvasContext: offCtx, viewport });
          await renderTask.promise;

          if (cancelled) {
            offscreen.width = 0;
            offscreen.height = 0;
            return;
          }

          const targetCanvas = canvasRef.current;
          if (targetCanvas) {
            targetCanvas.width = backingW;
            targetCanvas.height = backingH;
            const targetCtx = targetCanvas.getContext('2d');
            if (targetCtx) {
              targetCtx.imageSmoothingEnabled = false;
              targetCtx.setTransform(1, 0, 0, 1, 0, 0);
              targetCtx.drawImage(offscreen, 0, 0);
            }
            renderedKeyRef.current = targetKey;
          }
          offscreen.width = 0;
          offscreen.height = 0;
        })
        .catch(() => {
          // Cancelled or failed render
        });
    };

    // Prioritize current reading page; stagger off-viewport buffer pages without re-triggering on scroll
    if (isCurrentPageRef.current) {
      startRender();
    } else {
      staggerTimer = window.setTimeout(startRender, 100);
    }

    return () => {
      cancelled = true;
      if (staggerTimer !== null) window.clearTimeout(staggerTimer);
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNum, renderScale, devicePixelRatio, isVisible]);

  // 2. TextLayer built once per visible page (CSS --total-scale-factor handles zoom with zero DOM rebuild)
  useEffect(() => {
    const textLayerEl = textLayerRef.current;
    if (!isVisible) {
      if (textLayerEl) {
        textLayerEl.innerHTML = '';
      }
      return;
    }

    let cancelled = false;
    let textLayerInstance: pdfjsLib.TextLayer | null = null;
    let cleanupSelection: (() => void) | null = null;

    Promise.all([pdfDoc.getPage(pageNum), getCachedTextContent(pageNum)])
      .then(async ([page, tc]) => {
        if (cancelled) return;
        const targetTextEl = textLayerRef.current;
        if (!targetTextEl) return;
        const baseVp = page.getViewport({ scale: 1.0 });
        targetTextEl.innerHTML = '';
        textLayerInstance = new pdfjsLib.TextLayer({
          textContentSource: tc,
          container: targetTextEl,
          viewport: baseVp,
        });
        await textLayerInstance.render();
        if (!cancelled) {
          cleanupSelection = bindTextLayerSelection(targetTextEl);
          setTextLayerReady((v) => v + 1);
        }
      })
      .catch(() => {
        // Cancelled or failed text layer render
      });

    return () => {
      cancelled = true;
      cleanupSelection?.();
      textLayerInstance?.cancel();
    };
  }, [pdfDoc, pageNum, isVisible, getCachedTextContent]);

  useEffect(() => {
    const textLayerEl = textLayerRef.current;
    if (!textLayerEl || !isVisible) return;
    applySearchHighlightsToTextLayer(textLayerEl, searchQuery, activeMatchIndexInPage);
  }, [isVisible, searchQuery, activeMatchIndexInPage, textLayerReady]);

  const handleMouseDown = (ev: ReactMouseEvent<HTMLDivElement>) => {
    if (!selectMode || ev.button !== 0) return;
    const overlay = overlayRef.current;
    if (!overlay) return;

    const rect = overlay.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const startX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
    const startY = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
    ev.preventDefault();

    const onMove = (moveEv: MouseEvent) => {
      const curX = Math.max(0, Math.min(rect.width, moveEv.clientX - rect.left));
      const curY = Math.max(0, Math.min(rect.height, moveEv.clientY - rect.top));
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const w = Math.abs(curX - startX);
      const h = Math.abs(curY - startY);

      const x0 = Math.round((left / rect.width) * 1000);
      const y0 = Math.round((top / rect.height) * 1000);
      const x1 = Math.round(((left + w) / rect.width) * 1000);
      const y1 = Math.round(((top + h) / rect.height) * 1000);

      setDragRect({
        pageNum,
        leftPct: (left / rect.width) * 100,
        topPct: (top / rect.height) * 100,
        widthPct: (w / rect.width) * 100,
        heightPct: (h / rect.height) * 100,
        bboxLabel: `[${x0}, ${y0}, ${x1}, ${y1}]`,
      });
    };

    const onUp = (upEv: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDragRect(null);

      const curX = Math.max(0, Math.min(rect.width, upEv.clientX - rect.left));
      const curY = Math.max(0, Math.min(rect.height, upEv.clientY - rect.top));

      const x0 = Math.round((Math.min(startX, curX) / rect.width) * 10000) / 10;
      const y0 = Math.round((Math.min(startY, curY) / rect.height) * 10000) / 10;
      const x1 = Math.round((Math.max(startX, curX) / rect.width) * 10000) / 10;
      const y1 = Math.round((Math.max(startY, curY) / rect.height) * 10000) / 10;

      if (x1 - x0 < 5 || y1 - y0 < 5) return;
      onRegionSelected({
        pdf_page: pageNum,
        bbox: [x0, y0, x1, y1],
      });
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleOverlayClick = (ev: ReactMouseEvent<HTMLDivElement>) => {
    if (!textBoxMode || selectMode || ev.button !== 0) return;
    const overlay = overlayRef.current;
    if (!overlay) return;
    const rect = overlay.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const nx = ((ev.clientX - rect.left) / rect.width) * 1000;
    const ny = ((ev.clientY - rect.top) / rect.height) * 1000;
    const x0 = Math.max(12, Math.min(1000 - 240 - 12, Math.round(nx * 10) / 10));
    const y0 = Math.max(12, Math.min(940, Math.round(ny * 10) / 10));
    onDropDraftTextBox(pageNum, x0, y0);
  };

  const pageAnnotations = showAnnotations
    ? annotations.filter((a) => Number(a.pdf_page) === pageNum)
    : [];
  const pageTextHighlights = highlights.filter(
    (h) =>
      Number(h.pdf_page) === pageNum &&
      (h.kind ?? 'highlight') === 'highlight' &&
      Array.isArray(h.rects) &&
      h.rects.length > 0
  );
  const pageTextBoxes = showAnnotations
    ? highlights.filter(
        (h) =>
          Number(h.pdf_page) === pageNum &&
          h.kind === 'textbox' &&
          Array.isArray(h.rects) &&
          h.rects.length > 0
      )
    : [];
  const pageHighlights = activeHighlights.filter(
    (h) => Number(h.pdf_page) === pageNum && Array.isArray(h.bbox)
  );
  const showPending = pendingRegion && Number(pendingRegion.pdf_page) === pageNum;

  return (
    <div
      ref={(node) => onPageMeasured(pageNum, node)}
      data-page={pageNum}
      style={{ width, height, backgroundColor: 'var(--pdf-page-bg)' }}
      className="relative border border-[#E2DFD7] rounded-[3px] shadow-[0_1px_3px_rgba(31,35,40,0.06),0_8px_24px_rgba(31,35,40,0.04)] shrink-0"
    >
      <canvas ref={canvasRef} className="block w-full h-full pdf-page-canvas" />

      {/* 0. Zotero-style 5-color highlights (stacked above canvas without isolation) */}
      <div className="absolute inset-0 pointer-events-none">
        {pageTextHighlights.map((hl) => {
          const meta = getHighlightColorMeta(hl.color);
          const fill = theme === 'night' ? meta.fillNight : meta.fillLight;
          const isFocused = focusedHighlightId === hl.id;
          return hl.rects.map((r, idx) => (
            <div
              key={`${hl.id}-${idx}`}
              style={{
                ...bboxToStyle(r),
                backgroundColor: fill,
                boxShadow: isFocused ? `0 0 0 2px ${meta.stripe}` : undefined,
              }}
              className="pdf-highlight-rect absolute rounded-[2px] transition-shadow"
            />
          ));
        })}
      </div>

      <div
        ref={textLayerRef}
        style={{ '--total-scale-factor': scale } as CSSProperties}
        className={`textLayer ${
          selectMode || textBoxMode ? 'pointer-events-none select-none' : 'pointer-events-auto'
        }`}
      />

      <div
        ref={overlayRef}
        onMouseDown={handleMouseDown}
        onClick={handleOverlayClick}
        className={`absolute inset-0 z-20 ${
          selectMode
            ? 'pointer-events-auto cursor-crosshair'
            : textBoxMode
              ? 'pointer-events-auto cursor-text'
              : 'pointer-events-none'
        }`}
      >
        {/* 0b. 自由文字框批注 */}
        <PageTextBoxLayer
          pageNum={pageNum}
          scale={scale}
          theme={theme}
          pageWidth={width}
          pageHeight={height}
          textBoxes={pageTextBoxes}
          selectedTextBoxId={selectedTextBoxId}
          editingTextBoxId={editingTextBoxId}
          draftTextBox={draftTextBox}
          onSelectTextBox={onSelectTextBox}
          onStartEditTextBox={onStartEditTextBox}
          onStopEditTextBox={onStopEditTextBox}
          onCommitDraft={onCommitDraftTextBox}
          onCancelDraft={onCancelDraftTextBox}
          onUpdateTextBox={onUpdateTextBox}
          onDeleteTextBox={onDeleteTextBox}
        />
        {/* 1. 持久化琥珀色文档标签框 */}
        {pageAnnotations.map((ann) => {
          const isActive = ann.annotation_id === activeAnnotationId;
          return (
            <div
              key={ann.annotation_id}
              data-annotation-box
              style={bboxToStyle(ann.bbox)}
              title={`[${ann.annotation_id}] ${ann.selected_text || `第 ${ann.pdf_page} 页标签`}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenAnnotation(ann.annotation_id);
              }}
              className={`group pointer-events-auto absolute rounded-[8px] border-[1.5px] cursor-pointer transition-all duration-150 ${
                isActive
                  ? 'border-[#D97706] bg-[rgba(217,119,6,0.04)] shadow-[0_0_0_3px_rgba(217,119,6,0.14)]'
                  : 'border-[rgba(217,119,6,0.48)] bg-transparent hover:border-[#D97706] hover:bg-[rgba(217,119,6,0.035)] hover:shadow-[0_0_0_2px_rgba(217,119,6,0.10)]'
              }`}
            >
              <span
                className={`absolute -top-[22px] left-1 bg-[#D97706]/95 backdrop-blur-xs text-white text-[10px] font-semibold font-mono px-2 py-[1px] rounded-full shadow-xs ring-1 ring-white/45 whitespace-nowrap pointer-events-none transition-all duration-150 ${
                  isActive ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-0.5 group-hover:opacity-100 group-hover:translate-y-0'
                }`}
              >
                #{ann.annotation_id.slice(-6)}
              </span>
            </div>
          );
        })}

        {/* 2. 待提问选区框 */}
        {showPending && pendingRegion && (
          <div
            style={bboxToStyle(pendingRegion.bbox)}
            className="absolute border-[1.5px] border-dashed border-[#D97706] bg-[rgba(217,119,6,0.05)] rounded-[8px] shadow-[0_0_0_2px_rgba(217,119,6,0.10)] pointer-events-none"
          >
            <span className="absolute -top-[22px] left-1 bg-[#B45309]/95 backdrop-blur-xs text-white text-[10px] font-medium px-2 py-[1px] rounded-full shadow-xs ring-1 ring-white/40 whitespace-nowrap">
              待提问选区
            </span>
          </div>
        )}

        {/* 2b. 实时拖拽预览框 */}
        {dragRect && dragRect.pageNum === pageNum && (
          <div
            style={{
              left: `${dragRect.leftPct.toFixed(2)}%`,
              top: `${dragRect.topPct.toFixed(2)}%`,
              width: `${dragRect.widthPct.toFixed(2)}%`,
              height: `${dragRect.heightPct.toFixed(2)}%`,
            }}
            className="absolute border-[1.5px] border-dashed border-[#D97706] bg-[rgba(217,119,6,0.06)] rounded-[8px] shadow-[0_0_0_2px_rgba(217,119,6,0.10)] pointer-events-none"
          >
            <span className="absolute -bottom-6 right-1 px-2 py-0.5 rounded-full bg-[#1C1917]/80 backdrop-blur-xs text-white font-mono text-[10px] tabular-nums shadow-xs whitespace-nowrap">
              {dragRect.bboxLabel}
            </span>
          </div>
        )}

        {/* 3. 引用回指蓝色脉冲框 */}
        {pageHighlights.map((hl, idx) => (
          <div
            key={`${highlightVersion}-${pageNum}-${idx}`}
            style={bboxToStyle(hl.bbox)}
            className="absolute border-[1.5px] border-[rgba(37,99,235,0.88)] bg-[rgba(37,99,235,0.035)] rounded-[8px] pointer-events-none cite-highlight-pulse"
          >
            {idx === 0 && activeCitationId && (
              <span
                data-citation-badge
                className="pointer-events-auto absolute -top-[22px] right-1 pl-2 pr-1 py-[1px] rounded-full bg-[#2563EB]/92 backdrop-blur-xs text-white font-mono text-[10px] font-semibold whitespace-nowrap shadow-xs ring-1 ring-white/45 inline-flex items-center gap-1"
              >
                <span>[{activeCitationId}]</span>
                <button
                  type="button"
                  onMouseDown={(e) => e.stopPropagation()}
                  onMouseUp={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onClearCitation?.();
                  }}
                  title="关闭引用定位框 (Esc)"
                  aria-label="关闭引用定位框"
                  className="p-0.5 rounded-full hover:bg-white/25 text-white/85 hover:text-white cursor-pointer inline-flex items-center justify-center"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            )}
          </div>
        ))}
      </div>

      {/* Subtle page footer indicator */}
      <span className="absolute bottom-2 right-2.5 z-20 px-1.5 py-0.5 rounded bg-[#F8F7F4]/85 border border-[#E6E4DD] text-[10.5px] font-mono tabular-nums text-[#8C959F] pointer-events-none">
        Page {pageNum}
      </span>
    </div>
  );
});

function PdfLoadingSkeleton() {
  return (
    <div className="w-full max-w-[660px] space-y-5 mt-2 animate-pulse">
      {[0, 1].map((idx) => (
        <div
          key={idx}
          className="bg-white border border-[#E6E4DD] rounded-[2px] shadow-xs p-10 space-y-4 h-[780px]"
        >
          <div className="h-5 w-2/3 bg-[#EFECE5] rounded" />
          <div className="h-3 w-1/3 bg-[#F3F1EC] rounded" />
          <div className="pt-4 space-y-2.5">
            <div className="h-3 w-full bg-[#F3F1EC] rounded" />
            <div className="h-3 w-11/12 bg-[#F3F1EC] rounded" />
            <div className="h-3 w-4/5 bg-[#F3F1EC] rounded" />
          </div>
          <div className="mt-6 h-44 w-full bg-[#F7F5F0] border border-[#EFECE5] rounded" />
          <div className="pt-4 space-y-2.5">
            <div className="h-3 w-full bg-[#F3F1EC] rounded" />
            <div className="h-3 w-5/6 bg-[#F3F1EC] rounded" />
            <div className="h-3 w-11/12 bg-[#F3F1EC] rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

export const PdfWorkspace = forwardRef<PdfWorkspaceHandle, PdfWorkspaceProps>(function PdfWorkspace(
  {
    paperId,
    hasPapers,
    theme,
    onOpenUpload,
    initialPage = 1,
    currentPage = 1,
    scale,
    fitWidthMode = false,
    isResizingLayout = false,
    onAutoFitScale,
    selectMode,
    textBoxMode,
    showAnnotations,
    annotations,
    highlights,
    activeHighlightId = null,
    activeAnnotationId,
    pendingRegion,
    activeHighlights,
    activeCitationId,
    highlightVersion,
    searchOpen,
    hasOpenModal = false,
    searchFocusTrigger,
    onCloseSearch,
    onClearCitation,
    onClearActiveHighlight,
    onFocusCitation,
    onTotalPagesChange,
    onPdfDocChange,
    onCurrentPageChange,
    onSaveProgress,
    onRegionSelected,
    onAskTextSelection,
    onTranslateTextSelection,
    onCreateHighlight,
    onCreateTextBox,
    onUpdateHighlight,
    onDeleteHighlight,
    onAskHighlight,
    onExitSelectMode,
    onExitTextBoxMode,
    onZoomIn,
    onZoomOut,
    onOpenAnnotation,
  },
  ref
) {
  const containerRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageNodesRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const textContentCacheRef = useRef<Map<number, TextContent>>(new Map());
  const textContentInflightRef = useRef<Map<number, Promise<TextContent>>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const lastReportedPageRef = useRef<number>(initialPage);
  const restoredForPaperRef = useRef<string | null>(null);
  const lastSavedPageRef = useRef<number>(initialPage);
  const onZoomInRef = useRef(onZoomIn);
  const onZoomOutRef = useRef(onZoomOut);
  const onAutoFitScaleRef = useRef(onAutoFitScale);
  const scaleRef = useRef(scale);
  const prevScaleRef = useRef(scale);
  const lastWheelZoomAtRef = useRef(0);
  const lastContainerWidthRef = useRef(0);
  onZoomInRef.current = onZoomIn;
  onZoomOutRef.current = onZoomOut;
  onAutoFitScaleRef.current = onAutoFitScale;
  scaleRef.current = scale;

  const devicePixelRatio = useDevicePixelRatio(260);
  const [renderScale, setRenderScale] = useState(scale);

  // Two-phase zoom: pause rasterization during layout drag, debounce commit after scale settles
  useEffect(() => {
    if (isResizingLayout) return;
    if (Math.abs(scale - renderScale) < 0.005) return;
    const timer = window.setTimeout(() => {
      setRenderScale(scale);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [scale, renderScale, isResizingLayout]);

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [defaultBaseSize, setDefaultBaseSize] = useState<PageSize>({ width: 595, height: 842 });
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2, 3]));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [textSelection, setTextSelection] = useState<TextSelectionState | null>(null);
  const [editingHighlight, setEditingHighlight] = useState<HighlightEditState | null>(null);
  const [selectedTextBoxId, setSelectedTextBoxId] = useState<number | null>(null);
  const [editingTextBoxId, setEditingTextBoxId] = useState<number | null>(null);
  const [draftTextBox, setDraftTextBox] = useState<DraftTextBoxState | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [currentMatchIdx, setCurrentMatchIdx] = useState(0);
  const [searching, setSearching] = useState(false);

  const getCachedTextContent = useCallback(
    async (pageNum: number): Promise<TextContent> => {
      const cached = textContentCacheRef.current.get(pageNum);
      if (cached) return cached;

      const inflight = textContentInflightRef.current.get(pageNum);
      if (inflight) return inflight;

      if (!pdfDoc) {
        return { items: [], styles: {}, lang: null };
      }

      const promise = pdfDoc
        .getPage(pageNum)
        .then((p) => p.getTextContent())
        .then((tc) => {
          textContentCacheRef.current.set(pageNum, tc);
          textContentInflightRef.current.delete(pageNum);
          return tc;
        })
        .catch((err) => {
          textContentInflightRef.current.delete(pageNum);
          throw err;
        });

      textContentInflightRef.current.set(pageNum, promise);
      return promise;
    },
    [pdfDoc]
  );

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

  const scrollToPage = useCallback((pdfPage: number, smooth = true) => {
    const wrap = pageNodesRef.current.get(Number(pdfPage));
    if (wrap) {
      wrap.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    }
  }, []);

  const scrollToHighlight = useCallback((pdfPage: number, bbox?: BBox) => {
    const container = scrollRef.current;
    const wrap = pageNodesRef.current.get(Number(pdfPage));
    if (!container || !wrap) return;

    if (!bbox) {
      wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const centerYRatio = ((bbox[1] + bbox[3]) / 2) / 1000;
    const targetTop =
      wrap.offsetTop +
      wrap.offsetHeight * centerYRatio -
      container.clientHeight * 0.42;

    container.scrollTo({
      top: Math.max(0, targetTop),
      behavior: 'smooth',
    });
  }, []);

  const computeFitWidthScale = useCallback(
    async (maxAutoScale = 4.0): Promise<number | null> => {
      if (!pdfDoc || !scrollRef.current) return null;
      const clientW = scrollRef.current.clientWidth;
      if (clientW <= 0) return null;
      const page = await pdfDoc.getPage(1);
      const baseVp = page.getViewport({ scale: 1.0 });
      const horizontalPad = clientW < 640 ? 20 : 28;
      const avail = Math.max(240, clientW - horizontalPad);
      return Math.max(
        0.5,
        Math.min(maxAutoScale, Number((avail / baseVp.width).toFixed(2)))
      );
    },
    [pdfDoc]
  );

  useImperativeHandle(
    ref,
    () => ({
      scrollToPage,
      scrollToHighlight,
      computeFitWidthScale: () => computeFitWidthScale(4.0),
    }),
    [computeFitWidthScale, scrollToPage, scrollToHighlight]
  );

  // Auto-fit PDF width when container resizes (paused during active drag, committed once settled)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pdfDoc || !fitWidthMode || isResizingLayout) return;

    let timer: number | null = null;
    let cancelled = false;

    const scheduleFit = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (cancelled) return;
        void computeFitWidthScale(4.0).then((nextScale) => {
          if (cancelled || nextScale === null) return;
          if (Math.abs(nextScale - scaleRef.current) >= 0.02) {
            onAutoFitScaleRef.current?.(nextScale);
          }
        });
      }, 180);
    };

    lastContainerWidthRef.current = el.clientWidth;
    scheduleFit();

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        cancelled = true;
        if (timer !== null) window.clearTimeout(timer);
      };
    }

    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      if (width <= 0) return;
      if (Math.abs(width - lastContainerWidthRef.current) < 2) return;
      lastContainerWidthRef.current = width;
      scheduleFit();
    });
    ro.observe(el);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      ro.disconnect();
    };
  }, [pdfDoc, fitWidthMode, isResizingLayout, computeFitWidthScale]);

  // Preserve vertical reading anchor when PDF scale changes
  useEffect(() => {
    const prev = prevScaleRef.current;
    prevScaleRef.current = scale;
    if (Math.abs(prev - scale) < 0.005) return;
    const container = scrollRef.current;
    if (!container || container.scrollHeight <= 0) return;
    const ratio = scale / Math.max(0.1, prev);
    const centerY = container.scrollTop + container.clientHeight * 0.5;
    const nextTop = Math.max(0, centerY * ratio - container.clientHeight * 0.5);
    const raf = window.requestAnimationFrame(() => {
      container.scrollTop = nextTop;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [scale]);

  // IntersectionObserver for viewport lazy rendering (+/- ~2 pages via 900px rootMargin)
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !pdfDoc) return;

    const observer = new IntersectionObserver(
      (entries) => {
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
  }, [pdfDoc]);

  // Ctrl/Cmd + Wheel smooth zoom inside PDF canvas (throttled for trackpad pinch)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      if (!(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      const now = Date.now();
      if (now - lastWheelZoomAtRef.current < 100) return;
      lastWheelZoomAtRef.current = now;
      if (ev.deltaY < 0) {
        onZoomInRef.current();
      } else if (ev.deltaY > 0) {
        onZoomOutRef.current();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Esc key exits select/textbox mode, clears text selection / highlight edit popover, or dismisses citation box
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (hasOpenModal || searchOpen) return;
        if (draftTextBox) {
          setDraftTextBox(null);
        } else if (editingTextBoxId !== null) {
          setEditingTextBoxId(null);
        } else if (selectedTextBoxId !== null) {
          setSelectedTextBoxId(null);
        } else if (editingHighlight) {
          setEditingHighlight(null);
          onClearActiveHighlight?.();
        } else if (activeHighlightId !== null && onClearActiveHighlight) {
          onClearActiveHighlight();
        } else if (textSelection) {
          setTextSelection(null);
          window.getSelection()?.removeAllRanges();
        } else if (selectMode) {
          onExitSelectMode();
        } else if (textBoxMode) {
          onExitTextBoxMode();
        } else if ((activeCitationId || activeHighlights.length > 0) && onClearCitation) {
          onClearCitation();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    hasOpenModal,
    searchOpen,
    selectMode,
    textBoxMode,
    textSelection,
    editingHighlight,
    activeHighlightId,
    draftTextBox,
    editingTextBoxId,
    selectedTextBoxId,
    activeCitationId,
    activeHighlights.length,
    onExitSelectMode,
    onExitTextBoxMode,
    onClearCitation,
    onClearActiveHighlight,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    let loadingTask: PDFDocumentLoadingTask | null = null;

    if (!paperId) {
      setPdfDoc(null);
      onPdfDocChange?.(null);
      setError(null);
      setTextSelection(null);
      setEditingHighlight(null);
      setSelectedTextBoxId(null);
      setEditingTextBoxId(null);
      setDraftTextBox(null);
      setSearchMatches([]);
      onTotalPagesChange(0);
      return;
    }

    setLoading(true);
    setError(null);
    setPdfDoc(null);
    onPdfDocChange?.(null);
    setTextSelection(null);
    setEditingHighlight(null);
    setSelectedTextBoxId(null);
    setEditingTextBoxId(null);
    setDraftTextBox(null);
    setSearchMatches([]);
    pageNodesRef.current.clear();
    textContentCacheRef.current.clear();
    textContentInflightRef.current.clear();
    restoredForPaperRef.current = null;
    lastSavedPageRef.current = initialPage;

    const seedStart = Math.max(1, initialPage - 1);
    setVisiblePages(new Set([seedStart, seedStart + 1, seedStart + 2]));

    fetchPaperPdfBufferApi(paperId, controller.signal)
      .then((buffer) => {
        if (controller.signal.aborted) return null;
        const pdfAssetBase = `${window.location.origin}${import.meta.env.BASE_URL}pdfjs/`;
        loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(buffer),
          cMapUrl: `${pdfAssetBase}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${pdfAssetBase}standard_fonts/`,
          wasmUrl: `${pdfAssetBase}wasm/`,
          iccUrl: `${pdfAssetBase}iccs/`,
          useSystemFonts: true,
        });
        return loadingTask.promise;
      })
      .then(async (doc) => {
        if (!doc || controller.signal.aborted) {
          void doc?.cleanup();
          return;
        }
        try {
          const p1 = await doc.getPage(1);
          const vp1 = p1.getViewport({ scale: 1.0 });
          if (!controller.signal.aborted) {
            setDefaultBaseSize({ width: vp1.width, height: vp1.height });
          }
        } catch {
          // Keep default A4 fallback
        }
        if (controller.signal.aborted) return;
        setPdfDoc(doc);
        onPdfDocChange?.(doc);
        onTotalPagesChange(doc.numPages);
        onCurrentPageChange(Math.min(Math.max(1, initialPage), doc.numPages));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'PDF 加载失败');
        onTotalPagesChange(0);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
    // Only reload PDF binary when paperId changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paperId]);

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

  useEffect(() => {
    return () => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
      }
    };
  }, []);

  // Full-text search across cached/lazy-loaded PDF pages
  useEffect(() => {
    if (!searchOpen || !pdfDoc) {
      setSearchMatches([]);
      setSearching(false);
      return;
    }

    const trimmed = searchQuery.trim().toLowerCase();
    if (!trimmed) {
      setSearchMatches([]);
      setCurrentMatchIdx(0);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);

    const timer = window.setTimeout(async () => {
      try {
        const allMatches: SearchMatch[] = [];
        for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
          if (cancelled) return;
          const tc = await getCachedTextContent(pageNum);
          const plain = extractPlainTextFromContent(tc).toLowerCase();
          let fromIdx = 0;
          let inPageIdx = 0;
          while (fromIdx <= plain.length - trimmed.length) {
            const found = plain.indexOf(trimmed, fromIdx);
            if (found === -1) break;
            allMatches.push({ pageNum, matchIndexInPage: inPageIdx });
            inPageIdx += 1;
            fromIdx = found + Math.max(1, trimmed.length);
          }
        }
        if (!cancelled) {
          setSearchMatches(allMatches);
          setCurrentMatchIdx(0);
          if (allMatches.length > 0) {
            scrollToPage(allMatches[0].pageNum, true);
          }
        }
      } finally {
        if (!cancelled) {
          setSearching(false);
        }
      }
    }, 160);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchOpen, searchQuery, pdfDoc, getCachedTextContent, scrollToPage]);

  const jumpToSearchMatch = useCallback(
    (nextIdx: number) => {
      if (!searchMatches.length) return;
      const wrapped = (nextIdx + searchMatches.length) % searchMatches.length;
      setCurrentMatchIdx(wrapped);
      const match = searchMatches[wrapped];
      scrollToPage(match.pageNum, true);
      window.setTimeout(() => {
        const activeMark = scrollRef.current?.querySelector('mark.pdf-search-match.active');
        if (activeMark instanceof HTMLElement) {
          activeMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 120);
    },
    [searchMatches, scrollToPage]
  );

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const handleScroll = () => {
    if (textSelection) {
      setTextSelection(null);
    }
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

  const tryOpenClickedHighlight = (ev: ReactMouseEvent<HTMLDivElement>): boolean => {
    const target = ev.target;
    const pageEl =
      target instanceof Element ? target.closest<HTMLElement>('[data-page]') : null;
    const rootEl = containerRef.current;
    if (!pageEl || !rootEl) {
      setEditingHighlight(null);
      return false;
    }

    const pageNum = Number(pageEl.getAttribute('data-page'));
    if (!Number.isFinite(pageNum)) {
      setEditingHighlight(null);
      return false;
    }

    const pageRect = pageEl.getBoundingClientRect();
    if (pageRect.width <= 0 || pageRect.height <= 0) return false;

    const nx = ((ev.clientX - pageRect.left) / pageRect.width) * 1000;
    const ny = ((ev.clientY - pageRect.top) / pageRect.height) * 1000;

    const hit = highlights.find(
      (h) =>
        Number(h.pdf_page) === pageNum &&
        (h.kind ?? 'highlight') === 'highlight' &&
        Array.isArray(h.rects) &&
        h.rects.some(([x0, y0, x1, y1]) => nx >= x0 - 3 && nx <= x1 + 3 && ny >= y0 - 3 && ny <= y1 + 3)
    );

    if (!hit || !hit.rects.length) {
      setEditingHighlight(null);
      return false;
    }

    const merged = mergeBBoxes(hit.rects);
    const rootRect = rootEl.getBoundingClientRect();
    const minL = pageRect.left + (merged[0] / 1000) * pageRect.width;
    const maxR = pageRect.left + (merged[2] / 1000) * pageRect.width;
    const minT = pageRect.top + (merged[1] / 1000) * pageRect.height;
    const maxB = pageRect.top + (merged[3] / 1000) * pageRect.height;

    const rawCenterX = (minL + maxR) / 2 - rootRect.left;
    const clampedLeft = Math.min(
      Math.max(160, rawCenterX),
      Math.max(160, rootRect.width - 160)
    );
    const topRel = minT - rootRect.top;
    const bottomRel = maxB - rootRect.top;
    const placeBelow = topRel < 165;

    setEditingHighlight({
      highlightId: hit.id,
      left: clampedLeft,
      top: placeBelow ? bottomRel : topRel,
      placeBelow,
    });
    onClearActiveHighlight?.();
    return true;
  };

  const handleTextMouseUp = (ev: ReactMouseEvent<HTMLDivElement>) => {
    if (selectMode) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setTextSelection(null);
      const openedHighlight = tryOpenClickedHighlight(ev);
      if (
        !openedHighlight &&
        !textBoxMode &&
        !(
          ev.target instanceof Element &&
          ev.target.closest('[data-annotation-box], [data-citation-badge], textarea, input, button')
        )
      ) {
        const scroller = scrollRef.current;
        const clickedScrollbar =
          scroller &&
          ev.target === scroller &&
          (ev.clientX >= scroller.getBoundingClientRect().left + scroller.clientWidth ||
            ev.clientY >= scroller.getBoundingClientRect().top + scroller.clientHeight);
        if (!clickedScrollbar) {
          if (activeHighlightId !== null && onClearActiveHighlight) {
            onClearActiveHighlight();
          }
          if ((activeCitationId || activeHighlights.length > 0) && onClearCitation) {
            onClearCitation();
          }
        }
      }
      return;
    }

    const selectedText = sel.toString().trim();
    if (!selectedText) {
      setTextSelection(null);
      const openedHighlight = tryOpenClickedHighlight(ev);
      if (!openedHighlight && activeHighlightId !== null && onClearActiveHighlight) {
        onClearActiveHighlight();
      }
      return;
    }

    setEditingHighlight(null);
    onClearActiveHighlight?.();

    const range = sel.getRangeAt(0);
    const ancestorNode = range.commonAncestorContainer;
    const ancestorEl =
      ancestorNode instanceof HTMLElement ? ancestorNode : ancestorNode.parentElement;
    const pageEl = ancestorEl?.closest<HTMLElement>('[data-page]');
    const inTextLayer = Boolean(ancestorEl?.closest('.textLayer'));

    if (!pageEl || !inTextLayer) {
      setTextSelection(null);
      return;
    }

    const pageNum = Number(pageEl.getAttribute('data-page'));
    if (!Number.isFinite(pageNum)) return;

    const pageRect = pageEl.getBoundingClientRect();
    const rootEl = containerRef.current;
    if (!rootEl || pageRect.width <= 0 || pageRect.height <= 0) return;

    const rects = extractNormalizedLineRects(range, pageRect);
    if (!rects.length) {
      setTextSelection(null);
      return;
    }

    const mergedBBox = mergeBBoxes(rects);
    const [x0, y0, x1, y1] = mergedBBox;

    const rootRect = rootEl.getBoundingClientRect();
    const minL = pageRect.left + (x0 / 1000) * pageRect.width;
    const maxR = pageRect.left + (x1 / 1000) * pageRect.width;
    const minT = pageRect.top + (y0 / 1000) * pageRect.height;
    const maxB = pageRect.top + (y1 / 1000) * pageRect.height;

    const rawCenterX = (minL + maxR) / 2 - rootRect.left;
    const clampedLeft = Math.min(
      Math.max(170, rawCenterX),
      Math.max(170, rootRect.width - 170)
    );
    const topRel = minT - rootRect.top;
    const bottomRel = maxB - rootRect.top;
    const placeBelow = topRel < 64;

    setTextSelection({
      region: {
        pdf_page: pageNum,
        bbox: mergedBBox,
        rects,
        selected_text: selectedText,
      },
      rects,
      left: clampedLeft,
      top: placeBelow ? bottomRel : topRel,
      placeBelow,
    });
  };

  const clearNativeSelection = () => {
    setTextSelection(null);
    window.getSelection()?.removeAllRanges();
  };

  const activeEditingHighlight = editingHighlight
    ? highlights.find((h) => h.id === editingHighlight.highlightId) ?? null
    : null;
  const focusedHighlightId = editingHighlight?.highlightId ?? activeHighlightId ?? null;

  const activeMatch = searchMatches[currentMatchIdx] ?? null;
  const effectiveSearchQuery = searchOpen ? searchQuery : '';

  const pageNumbers = pdfDoc
    ? Array.from({ length: pdfDoc.numPages }, (_, idx) => idx + 1)
    : [];

  return (
    <main
      ref={containerRef}
      className="relative flex-1 min-w-0 bg-[#F3F1EC] flex flex-col overflow-hidden"
    >
      {/* Floating Box-Select Guide Pill */}
      {selectMode && paperId && !loading && !error && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-full bg-[#1F2328]/90 text-white text-[12px] shadow-md flex items-center gap-2 backdrop-blur-xs">
          <SquareDashedMousePointer className="w-3.5 h-3.5 text-[#FBBF24]" />
          <span>按住左键拖拽框选图表、公式或段落 · 按 Esc 退出</span>
          <button
            type="button"
            onClick={onExitSelectMode}
            title="退出框选模式"
            className="p-0.5 rounded-full hover:bg-white/15 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Floating Add-TextBox Guide Pill */}
      {textBoxMode && !selectMode && paperId && !loading && !error && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-full bg-[#1F2328]/90 text-white text-[12px] shadow-md flex items-center gap-2 backdrop-blur-xs">
          <Type className="w-3.5 h-3.5 text-[#FBBF24]" />
          <span>点击页面任意空白处落笔输入文字 · 按 Esc 退出</span>
          <button
            type="button"
            onClick={onExitTextBoxMode}
            title="退出添加文字模式"
            className="p-0.5 rounded-full hover:bg-white/15 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Floating Citation Locator Pill */}
      {!selectMode &&
        !textBoxMode &&
        activeCitationId &&
        activeHighlights.length > 0 &&
        paperId &&
        !loading &&
        !error && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 pl-3 pr-1.5 py-1.5 rounded-full bg-[#1F2328]/88 text-white text-[12px] shadow-md flex items-center gap-2 backdrop-blur-xs">
            <button
              type="button"
              onClick={() => onFocusCitation?.()}
              title="点击重新定位到该引用区域"
              className="inline-flex items-center gap-1.5 hover:text-[#93C5FD] transition-colors cursor-pointer"
            >
              <span className="w-2 h-2 rounded-full bg-[#60A5FA] animate-pulse" />
              <span className="font-mono font-semibold">[{activeCitationId}]</span>
              <span className="text-white/85">引用定位中 · 点击空白处或 Esc 关闭</span>
            </button>
            <button
              type="button"
              onClick={() => onClearCitation?.()}
              title="关闭引用定位框 (Esc)"
              aria-label="关闭引用定位框"
              className="p-0.5 rounded-full hover:bg-white/15 text-white/80 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

      {/* In-PDF Full-Text Search Bar */}
      <PdfSearchBar
        open={searchOpen && Boolean(pdfDoc)}
        focusTrigger={searchFocusTrigger}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        currentIndex={currentMatchIdx}
        totalMatches={searchMatches.length}
        searching={searching}
        onPrev={() => jumpToSearchMatch(currentMatchIdx - 1)}
        onNext={() => jumpToSearchMatch(currentMatchIdx + 1)}
        onClose={() => {
          setSearchQuery('');
          setSearchMatches([]);
          onCloseSearch();
        }}
      />

      {/* Native Text Selection Floating Action Bar */}
      {textSelection && !selectMode && (
        <TextSelectionPopover
          left={textSelection.left}
          top={textSelection.top}
          placeBelow={textSelection.placeBelow}
          selectedText={textSelection.region.selected_text ?? ''}
          onHighlight={(color) => {
            const sel = textSelection;
            clearNativeSelection();
            void onCreateHighlight({
              pdf_page: sel.region.pdf_page,
              rects: sel.rects,
              color,
              selected_text: sel.region.selected_text ?? '',
            });
          }}
          onAskAi={() => {
            const region = textSelection.region;
            clearNativeSelection();
            onAskTextSelection(region);
          }}
          onTranslate={() => {
            const region = textSelection.region;
            clearNativeSelection();
            onTranslateTextSelection(region);
          }}
          onCopied={clearNativeSelection}
        />
      )}

      {/* Existing Highlight Edit Popover */}
      {activeEditingHighlight && editingHighlight && !selectMode && (
        <HighlightEditPopover
          highlight={activeEditingHighlight}
          left={editingHighlight.left}
          top={editingHighlight.top}
          placeBelow={editingHighlight.placeBelow}
          onChangeColor={(id, color) => onUpdateHighlight(id, { color })}
          onSaveComment={(id, comment) => onUpdateHighlight(id, { comment })}
          onAskAi={(hl) => {
            setEditingHighlight(null);
            onClearActiveHighlight?.();
            onAskHighlight(hl);
          }}
          onDelete={async (id) => {
            setEditingHighlight(null);
            await onDeleteHighlight(id);
          }}
          onClose={() => {
            setEditingHighlight(null);
            onClearActiveHighlight?.();
          }}
        />
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onMouseDown={(e) => {
          if (textSelection && !(e.target instanceof HTMLElement && e.target.closest('.textLayer'))) {
            setTextSelection(null);
          }
          setSelectedTextBoxId(null);
        }}
        onMouseUp={handleTextMouseUp}
        className="flex-1 overflow-y-auto overflow-x-auto px-2.5 sm:px-3.5 py-4 pb-14 flex flex-col items-center gap-5"
      >
        {!paperId ? (
          hasPapers ? (
            <div className="ios-card mt-24 px-6 py-4 text-center text-[13px] text-[#57606A]">
              请从左上角选择一篇论文，或点击「上传 PDF」添加新论文
            </div>
          ) : (
            <div className="ios-card mt-20 w-full max-w-[420px] p-7 text-center space-y-4">
              <div className="w-12 h-12 rounded-2xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] mx-auto">
                <BookOpen className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-[16px] font-semibold text-[#1F2328]">
                  你的书架还没有论文
                </h3>
                <p className="text-[13px] text-[#57606A] leading-relaxed">
                  上传第一篇 PDF 论文，AI 将自动解析排版、图表与公式
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenUpload}
                className="ios-press h-10 px-5 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[13.5px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-xs"
              >
                <FileUp className="w-4 h-4" />
                <span>上传 PDF 论文</span>
              </button>
            </div>
          )
        ) : loading ? (
          <PdfLoadingSkeleton />
        ) : error ? (
          <div className="mt-24 px-4 py-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[13px]">
            PDF 加载失败：{error}
          </div>
        ) : pdfDoc ? (
          pageNumbers.map((pageNum) => (
            <PdfPageView
              key={`${paperId}-${pageNum}`}
              pdfDoc={pdfDoc}
              pageNum={pageNum}
              scale={scale}
              renderScale={renderScale}
              devicePixelRatio={devicePixelRatio}
              isCurrentPage={pageNum === currentPage}
              theme={theme}
              isVisible={visiblePages.has(pageNum)}
              defaultBaseSize={defaultBaseSize}
              selectMode={selectMode}
              textBoxMode={textBoxMode}
              showAnnotations={showAnnotations}
              annotations={annotations}
              highlights={highlights}
              focusedHighlightId={focusedHighlightId}
              activeAnnotationId={activeAnnotationId}
              pendingRegion={pendingRegion}
              activeHighlights={activeHighlights}
              activeCitationId={activeCitationId}
              highlightVersion={highlightVersion}
              onClearCitation={onClearCitation}
              searchQuery={effectiveSearchQuery}
              activeMatchIndexInPage={
                activeMatch && activeMatch.pageNum === pageNum
                  ? activeMatch.matchIndexInPage
                  : null
              }
              selectedTextBoxId={selectedTextBoxId}
              editingTextBoxId={editingTextBoxId}
              draftTextBox={draftTextBox}
              getCachedTextContent={getCachedTextContent}
              onPageMeasured={registerPageNode}
              onRegionSelected={onRegionSelected}
              onOpenAnnotation={onOpenAnnotation}
              onDropDraftTextBox={(pNum, x0, y0) => {
                setSelectedTextBoxId(null);
                setEditingTextBoxId(null);
                setDraftTextBox({
                  pageNum: pNum,
                  x0,
                  y0,
                  widthNorm: 240,
                  color: 'ink',
                  fontSize: 14,
                });
              }}
              onSelectTextBox={(id) => {
                setEditingHighlight(null);
                setTextSelection(null);
                setSelectedTextBoxId(id);
              }}
              onStartEditTextBox={(id) => {
                setSelectedTextBoxId(id);
                setEditingTextBoxId(id);
              }}
              onStopEditTextBox={() => setEditingTextBoxId(null)}
              onCommitDraftTextBox={async (payload) => {
                setDraftTextBox(null);
                await onCreateTextBox(payload);
              }}
              onCancelDraftTextBox={() => setDraftTextBox(null)}
              onUpdateTextBox={onUpdateHighlight}
              onDeleteTextBox={async (id) => {
                if (selectedTextBoxId === id) setSelectedTextBoxId(null);
                if (editingTextBoxId === id) setEditingTextBoxId(null);
                await onDeleteHighlight(id);
              }}
            />
          ))
        ) : null}
      </div>
    </main>
  );
});
