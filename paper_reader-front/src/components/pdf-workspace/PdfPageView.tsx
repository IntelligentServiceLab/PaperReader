import {
  Fragment,
  memo,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { RenderTask } from 'pdfjs-dist';
import { NotebookPen, X } from 'lucide-react';
import {
  getHighlightColorMeta,
  HIGHLIGHT_FOCUS_GROUP_OPACITY,
  HIGHLIGHT_GROUP_OPACITY,
} from '../../utils/highlights';
import { bindTextLayerSelection } from '../../utils/pdfTextSelection';
import { cropPdfRegionWithGates } from '../../utils/pdfRegionCrop';
import { PageTextBoxLayer } from '../PageTextBoxLayer';
import { bboxToStyle, normalizeHighlightRectsForRender } from './geometry';
import { pdfjsLib } from './pdfjs';
import { applySearchHighlightsToTextLayer } from './textLayerSearch';
import type { DragRect, PageBoxProps, PageSize } from './types';
import {
  getTargetRasterDpr,
  MAX_CANVAS_PIXELS,
  useHighZoomDetailLayer,
} from './useHighZoomDetailLayer';

export const PdfPageView = memo(function PdfPageView({
  pdfDoc,
  pageNum,
  scale,
  renderScale,
  devicePixelRatio,
  scrollRef,
  detailViewportVersion,
  isCurrentPage,
  isVisible,
  defaultBaseSize,
  selectMode,
  textBoxMode,
  annotationVisibility,
  noteTags = [],
  highlights,
  highlightStyle,
  focusedHighlightId,
  activeNoteTagId = null,
  pendingRegion,
  draftRegionChoice = null,
  visualBBoxes,
  textBBoxes,
  tocHighlight,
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
  onClickNoteTag,
  onDropDraftTextBox,
  onSelectTextBox,
  onStartEditTextBox,
  onStopEditTextBox,
  onCommitDraftTextBox,
  onCancelDraftTextBox,
  onUpdateTextBox,
  onDeleteTextBox,
}: PageBoxProps) {
  const pageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const detailSlotRef = useRef<HTMLDivElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const isCurrentPageRef = useRef(isCurrentPage);
  const renderedKeyRef = useRef<string | null>(null);
  const renderedBaseBackingRef = useRef<{
    pageNum: number;
    dprKey: string;
    backingW: number;
    backingH: number;
  } | null>(null);
  const clearDetailRef = useRef<() => void>(() => {});
  isCurrentPageRef.current = isCurrentPage;
  const [baseSize, setBaseSize] = useState<PageSize>(defaultBaseSize);
  const [textLayerReady, setTextLayerReady] = useState(0);
  const [dragRect, setDragRect] = useState<DragRect | null>(null);

  const width = Math.round(baseSize.width * scale);
  const height = Math.round(baseSize.height * scale);

  const clearDetail = useHighZoomDetailLayer({
    pdfDoc,
    pageNum,
    scale,
    renderScale,
    devicePixelRatio,
    isVisible,
    viewportVersion: detailViewportVersion,
    scrollRef,
    canvasRef,
    detailSlotRef,
  });
  clearDetailRef.current = clearDetail;

  useEffect(() => {
    setBaseSize(defaultBaseSize);
  }, [defaultBaseSize]);

  // 1. Double-buffered canvas rasterization (driven by debounced renderScale & dpr, zero white flash)
  useEffect(() => {
    const canvas = canvasRef.current;

    if (!isVisible) {
      renderedKeyRef.current = null;
      renderedBaseBackingRef.current = null;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }

    const dprKey = devicePixelRatio.toFixed(3);
    const targetKey = `${pageNum}@${renderScale.toFixed(3)}@${dprKey}`;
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
          // At least 2x supersampling so small 2-column academic fonts stay crisp even in split mode or 1x displays
          const rawDpr = getTargetRasterDpr(devicePixelRatio);
          const pixelCap = Math.sqrt(
            MAX_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height)
          );
          // Strictly enforce MAX_CANVAS_PIXELS even on oversized pages or high zoom so canvases never OOM or turn blank
          const outputScale = Math.min(rawDpr, pixelCap);
          const backingW = Math.max(1, Math.round(viewport.width * outputScale));
          const backingH = Math.max(1, Math.round(viewport.height * outputScale));
          const needsDetailLayer = pixelCap < rawDpr - 0.02;

          // 高倍下底层整页位图已达 16M px 封顶且尺寸不变，跳过无意义整页重绘，消除主线程卡顿与闪烁
          const prevBacking = renderedBaseBackingRef.current;
          if (
            needsDetailLayer &&
            prevBacking &&
            prevBacking.pageNum === pageNum &&
            prevBacking.dprKey === dprKey &&
            Math.abs(prevBacking.backingW - backingW) <= 2 &&
            Math.abs(prevBacking.backingH - backingH) <= 2 &&
            canvas &&
            canvas.width > 0
          ) {
            renderedKeyRef.current = targetKey;
            return;
          }

          // Render to offscreen canvas first so visible canvas never flashes blank white
          const offscreen = document.createElement('canvas');
          offscreen.width = backingW;
          offscreen.height = backingH;
          const offCtx = offscreen.getContext('2d');
          if (!offCtx) {
            offscreen.width = 0;
            offscreen.height = 0;
            return;
          }

          const scaleX = backingW / Math.max(1, viewport.width);
          const scaleY = backingH / Math.max(1, viewport.height);
          try {
            offCtx.setTransform(1, 0, 0, 1, 0, 0);
            renderTask = page.render({
              canvas: offscreen,
              viewport,
              transform: [scaleX, 0, 0, scaleY, 0, 0],
            });
            await renderTask.promise;

            if (cancelled) return;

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
              renderedBaseBackingRef.current = { pageNum, dprKey, backingW, backingH };
              // 退回常规倍率时与底层新整页位图在同一帧同步卸载局部高清层，消除锐→糊→锐闪烁
              if (!needsDetailLayer) {
                clearDetailRef.current();
              }
            }
          } finally {
            offscreen.width = 0;
            offscreen.height = 0;
          }
        })
        .catch(() => {
          // Cancelled or failed render
        });
    };

    // 当前页或实际位于视口内的跳转目标页立即光栅化（零 100ms 空白延迟），仅视口外预加载页错峰
    const pageEl = pageRef.current;
    const scrollerEl = pageEl?.closest('.overflow-y-auto');
    let inViewportNow = false;
    if (pageEl && scrollerEl) {
      const pr = pageEl.getBoundingClientRect();
      const sr = scrollerEl.getBoundingClientRect();
      inViewportNow = pr.bottom > sr.top && pr.top < sr.bottom;
    }
    if (isCurrentPageRef.current || inViewportNow) {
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
    if (ev.button !== 0) return;
    const overlay = overlayRef.current;
    if (!overlay) return;

    // 添加文字模式：支持单击放置默认宽自由框，或拖拽拉出指定大小草稿框
    if (textBoxMode && !selectMode) {
      // 已有草稿框打开时，点击空白处仅触发失焦提交，不再开启第二个框
      if (draftTextBox) return;
      const rect = overlay.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const startClientX = ev.clientX;
      const startClientY = ev.clientY;
      const startX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
      const startY = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
      let dragged = false;
      ev.preventDefault();

      const onMove = (moveEv: MouseEvent) => {
        const curX = Math.max(0, Math.min(rect.width, moveEv.clientX - rect.left));
        const curY = Math.max(0, Math.min(rect.height, moveEv.clientY - rect.top));
        if (Math.hypot(moveEv.clientX - startClientX, moveEv.clientY - startClientY) < 8) {
          return;
        }
        dragged = true;
        const left = Math.min(startX, curX);
        const top = Math.min(startY, curY);
        const w = Math.abs(curX - startX);
        const h = Math.abs(curY - startY);
        setDragRect({
          pageNum,
          leftPct: (left / rect.width) * 100,
          topPct: (top / rect.height) * 100,
          widthPct: (w / rect.width) * 100,
          heightPct: (h / rect.height) * 100,
          bboxLabel: `${Math.round((w / rect.width) * 100)}% 宽`,
        });
      };

      const onUp = (upEv: MouseEvent) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        setDragRect(null);

        const curX = Math.max(0, Math.min(rect.width, upEv.clientX - rect.left));
        const curY = Math.max(0, Math.min(rect.height, upEv.clientY - rect.top));

        if (!dragged) {
          const nx = (startX / rect.width) * 1000;
          const ny = (startY / rect.height) * 1000;
          const x0 = Math.max(12, Math.min(1000 - 240 - 12, Math.round(nx * 10) / 10));
          const y0 = Math.max(12, Math.min(940, Math.round(ny * 10) / 10));
          onDropDraftTextBox(pageNum, x0, y0, 240);
          return;
        }

        const rawX0 = (Math.min(startX, curX) / rect.width) * 1000;
        const rawY0 = (Math.min(startY, curY) / rect.height) * 1000;
        const rawX1 = (Math.max(startX, curX) / rect.width) * 1000;
        const rawY1 = (Math.max(startY, curY) / rect.height) * 1000;
        const widthNorm = Math.max(100, Math.min(976, Math.round((rawX1 - rawX0) * 10) / 10));
        const minHeightNorm = Math.max(32, Math.min(600, Math.round((rawY1 - rawY0) * 10) / 10));
        const x0 = Math.max(12, Math.min(1000 - widthNorm - 12, Math.round(rawX0 * 10) / 10));
        const y0 = Math.max(12, Math.min(960 - 32, Math.round(rawY0 * 10) / 10));
        onDropDraftTextBox(pageNum, x0, y0, widthNorm, minHeightNorm);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return;
    }

    if (!selectMode) return;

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
      const bbox: [number, number, number, number] = [x0, y0, x1, y1];
      void (async () => {
        try {
          const { crop } = await cropPdfRegionWithGates(
            pdfDoc,
            pageNum,
            bbox,
            visualBBoxes,
            textBBoxes
          );
          onRegionSelected({
            pdf_page: pageNum,
            bbox,
            crop_focus: crop ?? undefined,
          });
        } catch {
          onRegionSelected({
            pdf_page: pageNum,
            bbox,
          });
        }
      })();
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleOverlayClick = (ev: ReactMouseEvent<HTMLDivElement>) => {
    // textBoxMode 创建已统一由 handleMouseDown/mouseup（单击或拉框）处理
    void ev;
  };

  const pageNoteTags = annotationVisibility.aiAnnotations
    ? noteTags.filter(
        (t) =>
          Number(t.pdf_page) === pageNum &&
          Array.isArray(t.bbox) &&
          t.bbox.length === 4
      )
    : [];
  const showDraftChoice =
    draftRegionChoice && Number(draftRegionChoice.pdf_page) === pageNum;
  const pageTextHighlights = annotationVisibility.highlights
    ? highlights.filter(
        (h) =>
          Number(h.pdf_page) === pageNum &&
          (h.kind ?? 'highlight') === 'highlight' &&
          Array.isArray(h.rects) &&
          h.rects.length > 0
      )
    : [];
  const pageTextBoxes = annotationVisibility.textBoxes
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
      ref={(node) => {
        pageRef.current = node;
        onPageMeasured(pageNum, node);
      }}
      data-page={pageNum}
      style={{ width, height, backgroundColor: '#FFFFFF' }}
      className="relative mx-auto border border-[#E2DFD7] rounded-[3px] shadow-[0_1px_3px_rgba(31,35,40,0.06),0_8px_24px_rgba(31,35,40,0.04)] shrink-0"
    >
      <canvas ref={canvasRef} className="block w-full h-full" />
      <div
        ref={detailSlotRef}
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none overflow-hidden"
      />

      {/* 0. Zotero-style 5-color highlights (group-level opacity + multiply eliminates overlap bands) */}
      <div className="absolute inset-0 pointer-events-none">
        {pageTextHighlights.map((hl) => {
          const meta = getHighlightColorMeta(hl.color);
          const isFocused = focusedHighlightId === hl.id;
          const renderRects = normalizeHighlightRectsForRender(hl.rects);
          if (!renderRects.length) return null;

          if (highlightStyle === 'underline') {
            return (
              <div key={hl.id} className="absolute inset-0 pointer-events-none">
                {renderRects.map((r, idx) => (
                  <div
                    key={`${hl.id}-${idx}`}
                    style={{
                      ...bboxToStyle(r),
                      borderBottom: `${isFocused ? 3 : 2}px solid ${meta.stripe}`,
                      backgroundColor: isFocused ? meta.fillLight : 'transparent',
                    }}
                    className="absolute rounded-[1px] transition-colors"
                  />
                ))}
              </div>
            );
          }

          return (
            <Fragment key={hl.id}>
              <div
                style={{
                  opacity: isFocused ? HIGHLIGHT_FOCUS_GROUP_OPACITY : HIGHLIGHT_GROUP_OPACITY,
                }}
                className="pdf-highlight-group absolute inset-0 pointer-events-none transition-opacity"
              >
                {renderRects.map((r, idx) => (
                  <div
                    key={`${hl.id}-${idx}`}
                    style={{
                      ...bboxToStyle(r),
                      backgroundColor: meta.solidFill,
                    }}
                    className="absolute rounded-[2px]"
                  />
                ))}
              </div>
              {isFocused && (
                <div className="absolute inset-0 pointer-events-none">
                  {renderRects.map((r, idx) => (
                    <div
                      key={`${hl.id}-focus-${idx}`}
                      style={{
                        ...bboxToStyle(r),
                        boxShadow: `0 0 0 1.5px ${meta.stripe}`,
                      }}
                      className="absolute rounded-[2px]"
                    />
                  ))}
                </div>
              )}
            </Fragment>
          );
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
        {/* 1. 持久化琥珀色精读笔记框：框内保持 pointer-events-none 不遮挡划词（A5），仅左上角小标签可点击定位到左栏笔记卡片 */}
        {pageNoteTags.map((tag) => {
          const isActive = tag.id === activeNoteTagId;
          if (!tag.bbox) return null;
          return (
            <div
              key={`nt-box-${tag.id}`}
              data-annotation-box
              style={bboxToStyle(tag.bbox)}
              className={`pointer-events-none absolute rounded-[8px] border-[1.5px] transition-all duration-150 ${
                isActive
                  ? 'border-[#D97706] bg-[rgba(217,119,6,0.05)] shadow-[0_0_0_3px_rgba(217,119,6,0.16)]'
                  : 'border-[rgba(217,119,6,0.52)] bg-transparent'
              }`}
            >
              <button
                type="button"
                data-annotation-trigger
                title={`精读笔记：${tag.title}（点击在左侧栏定位）`}
                aria-label={`定位精读笔记 ${tag.title}`}
                onMouseDown={(e) => e.stopPropagation()}
                onMouseUp={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onClickNoteTag?.(tag.id);
                }}
                className={`pointer-events-auto absolute -top-[18px] left-1 px-1.5 py-[1px] rounded-full text-[9.5px] font-medium inline-flex items-center gap-0.5 shadow-xs cursor-pointer transition-colors max-w-[140px] ${
                  isActive
                    ? 'bg-[#D97706] text-white'
                    : 'bg-[#FEF3C7]/95 text-[#92400E] border border-[#FDE68A] hover:bg-[#FDE68A]'
                }`}
              >
                <NotebookPen className="w-2.5 h-2.5 shrink-0" />
                <span className="truncate">{tag.title}</span>
              </button>
            </div>
          );
        })}

        {/* 1b. 框选双入口待确认选区框 */}
        {showDraftChoice && draftRegionChoice && (
          <div
            style={bboxToStyle(draftRegionChoice.bbox)}
            className="absolute border-[1.5px] border-dashed border-[#D97706] bg-[rgba(217,119,6,0.06)] rounded-[8px] shadow-[0_0_0_2px_rgba(217,119,6,0.14)] pointer-events-none"
          />
        )}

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

        {/* 2c. 目录定位目标块脉冲提示 */}
        {tocHighlight && (
          <div
            key={tocHighlight.token}
            style={bboxToStyle(tocHighlight.bbox)}
            className="absolute rounded-[8px] border-[1.5px] border-[#D97706] bg-[rgba(217,119,6,0.12)] pointer-events-none toc-target-pulse"
          />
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
