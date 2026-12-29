import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { MessageSquare, NotebookPen, PinOff, X } from 'lucide-react';
import type { BBox, NoteTagItem, ThreadItem } from '../../types/workbench';
import {
  clampNormalizedPinPoint,
  getPinAnchorPoint,
  isPinAnchorBBox,
  pointToPinBBox,
} from '../../utils/notePin';
import { bboxToStyle } from './geometry';

interface PagePinsLayerProps {
  pageNum: number;
  pageWidth: number;
  pageHeight: number;
  showNotePins: boolean;
  showThreadPins: boolean;
  noteTags: NoteTagItem[];
  threads: ThreadItem[];
  activeNoteTagId: number | null;
  activeThreadId: string | null;
  onClickNoteTag?: (noteTagId: number) => void;
  onMoveNotePin?: (noteTagId: number, pdfPage: number, pinBBox: BBox) => void;
  onUnpinNoteTag?: (noteTagId: number) => void;
  onClickThreadPin?: (threadId: string) => void;
  onMoveThreadPin?: (threadId: string, pdfPage: number, pinBBox: BBox) => void;
  onUnpinThreadPin?: (threadId: string) => void;
}

type ActiveBubbleState =
  | { kind: 'note_tag'; id: number }
  | { kind: 'thread'; id: string }
  | null;

type DragPreviewState =
  | { kind: 'note_tag'; id: number; x: number; y: number }
  | { kind: 'thread'; id: string; x: number; y: number }
  | null;

/**
 * Zotero 式统一双类型 PDF 图钉图层：
 * - 笔记图钉（琥珀色 + NotebookPen）：对应 user_note_tag；
 * - 对话图钉（青绿色 + MessageSquare）：对应 user_annotation_acl 已钉页会话；
 * 平时仅渲染 22x22 固定尺寸小图钉，历史/框选区域仅在 hover 或选中时柔和虚线淡显；
 * 单击（移动 < 3px）定位并弹出轻量操作气泡，按住拖拽（移动 >= 3px）平滑移位并持久化。
 */
export function PagePinsLayer({
  pageNum,
  pageWidth,
  pageHeight,
  showNotePins,
  showThreadPins,
  noteTags,
  threads,
  activeNoteTagId,
  activeThreadId,
  onClickNoteTag,
  onMoveNotePin,
  onUnpinNoteTag,
  onClickThreadPin,
  onMoveThreadPin,
  onUnpinThreadPin,
}: PagePinsLayerProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [openBubble, setOpenBubble] = useState<ActiveBubbleState>(null);
  const [dragPreview, setDragPreview] = useState<DragPreviewState>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openBubble) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target;
      if (target instanceof HTMLElement && target.closest('[data-pin-root]')) {
        return;
      }
      setOpenBubble(null);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setOpenBubble(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openBubble]);

  const pageNotePins = showNotePins
    ? noteTags.filter(
        (t) =>
          Number(t.pdf_page) === pageNum &&
          Array.isArray(t.bbox) &&
          t.bbox.length === 4
      )
    : [];

  const pageThreadPins = showThreadPins
    ? threads.filter(
        (t) =>
          Number(t.pin_page) === pageNum &&
          Array.isArray(t.pin_bbox) &&
          t.pin_bbox.length === 4
      )
    : [];

  if (pageNotePins.length === 0 && pageThreadPins.length === 0) {
    return null;
  }

  const startPinDrag = (
    ev: ReactMouseEvent<HTMLButtonElement>,
    kind: 'note_tag' | 'thread',
    id: number | string,
    initialX: number,
    initialY: number
  ) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    ev.preventDefault();

    const startClientX = ev.clientX;
    const startClientY = ev.clientY;
    const effW = Math.max(1, pageWidth || rootRef.current?.clientWidth || 1);
    const effH = Math.max(1, pageHeight || rootRef.current?.clientHeight || 1);
    let moved = false;
    let latestPt = { x: initialX, y: initialY };

    const onMove = (moveEv: MouseEvent) => {
      const dx = moveEv.clientX - startClientX;
      const dy = moveEv.clientY - startClientY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      latestPt = clampNormalizedPinPoint(
        initialX + (dx / effW) * 1000,
        initialY + (dy / effH) * 1000
      );
      if (kind === 'note_tag') {
        setDragPreview({ kind: 'note_tag', id: Number(id), x: latestPt.x, y: latestPt.y });
      } else {
        setDragPreview({ kind: 'thread', id: String(id), x: latestPt.x, y: latestPt.y });
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDragPreview(null);
      if (moved) {
        const nextBBox = pointToPinBBox(latestPt.x, latestPt.y);
        if (kind === 'note_tag') {
          onMoveNotePin?.(Number(id), pageNum, nextBBox);
        } else {
          onMoveThreadPin?.(String(id), pageNum, nextBBox);
        }
      } else {
        if (kind === 'note_tag') {
          const nid = Number(id);
          setOpenBubble((prev) =>
            prev?.kind === 'note_tag' && prev.id === nid ? null : { kind: 'note_tag', id: nid }
          );
          onClickNoteTag?.(nid);
        } else {
          const tid = String(id);
          setOpenBubble((prev) =>
            prev?.kind === 'thread' && prev.id === tid ? null : { kind: 'thread', id: tid }
          );
          onClickThreadPin?.(tid);
        }
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const getBubblePlacementStyle = (x: number, y: number) => {
    const placeLeft = x > 660;
    const placeAbove = y > 720;
    return {
      left: `${x / 10}%`,
      top: `${y / 10}%`,
      transform: `translate(${placeLeft ? 'calc(-100% - 14px)' : '14px'}, ${
        placeAbove ? 'calc(-100% + 10px)' : '-10px'
      })`,
    };
  };

  return (
    <div ref={rootRef} className="absolute inset-0 pointer-events-none z-25">
      {/* 1. 笔记图钉（琥珀色） */}
      {pageNotePins.map((tag) => {
        if (!tag.bbox) return null;
        const key = `note-${tag.id}`;
        const isActive = tag.id === activeNoteTagId;
        const isHovered = hoveredKey === key;
        const isBubbleOpen = openBubble?.kind === 'note_tag' && openBubble.id === tag.id;
        const isDragging = dragPreview?.kind === 'note_tag' && dragPreview.id === tag.id;
        const basePt = getPinAnchorPoint(tag.bbox);
        const pt = isDragging ? { x: dragPreview.x, y: dragPreview.y } : basePt;
        const hasAreaRect = !isPinAnchorBBox(tag.bbox);
        const summary = (tag.content_md ?? '').replace(/\s+/g, ' ').trim();

        return (
          <div key={key} data-pin-root>
            {hasAreaRect && (isActive || isHovered || isBubbleOpen) && !isDragging && (
              <div
                style={bboxToStyle(tag.bbox)}
                className="pointer-events-none absolute rounded-[8px] border-[1.5px] border-dashed border-[#D97706]/70 bg-[rgba(217,119,6,0.05)] transition-opacity"
              />
            )}
            <button
              type="button"
              data-annotation-trigger
              title={`精读笔记：${tag.title}（点击查看 · 拖拽移动）`}
              aria-label={`精读笔记图钉 ${tag.title}`}
              style={{
                left: `${pt.x / 10}%`,
                top: `${pt.y / 10}%`,
                transform: 'translate(-50%, -50%)',
              }}
              onMouseEnter={() => setHoveredKey(key)}
              onMouseLeave={() => setHoveredKey((prev) => (prev === key ? null : prev))}
              onMouseDown={(e) => startPinDrag(e, 'note_tag', tag.id, basePt.x, basePt.y)}
              onClick={(e) => e.stopPropagation()}
              className={`pointer-events-auto absolute w-[22px] h-[22px] rounded-lg border-[1.5px] inline-flex items-center justify-center transition-shadow select-none ${
                isDragging ? 'cursor-grabbing scale-110 z-40' : 'cursor-grab z-25'
              } ${
                isActive || isBubbleOpen
                  ? 'bg-[#D97706] border-white text-white shadow-[0_2px_8px_rgba(217,119,6,0.45),0_0_0_3px_rgba(217,119,6,0.22)]'
                  : 'bg-[#FEF3C7] border-[#D97706]/80 text-[#B45309] shadow-[0_1px_4px_rgba(28,25,23,0.18)] hover:scale-110'
              }`}
            >
              <NotebookPen className="w-3 h-3 shrink-0" />
            </button>

            {isBubbleOpen && !isDragging && (
              <div
                style={getBubblePlacementStyle(pt.x, pt.y)}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute z-40 w-[224px] rounded-xl bg-white border border-[#FDE68A] shadow-lg p-2.5 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="inline-flex items-center px-1.5 py-0 rounded bg-[#FEF3C7] text-[#92400E] text-[9.5px] font-medium mb-0.5">
                      精读笔记 · P.{pageNum}
                    </span>
                    <div className="text-[12px] font-semibold text-[#1F2328] line-clamp-1">
                      {tag.title}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭气泡"
                    onClick={() => setOpenBubble(null)}
                    className="p-0.5 rounded text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
                {summary && (
                  <p className="text-[11px] text-[#57606A] line-clamp-2 leading-relaxed">
                    {summary}
                  </p>
                )}
                <div className="pt-1 border-t border-[#F1EFEA] flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenBubble(null);
                      onUnpinNoteTag?.(tag.id);
                    }}
                    className="h-6 px-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[10.5px] font-medium text-[#DC2626] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <PinOff className="w-3 h-3" />
                    <span>取下图钉</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {/* 2. 对话图钉（青绿色） */}
      {pageThreadPins.map((thr) => {
        if (!thr.pin_bbox) return null;
        const key = `thread-${thr.thread_id}`;
        const isActive = thr.thread_id === activeThreadId;
        const isBubbleOpen = openBubble?.kind === 'thread' && openBubble.id === thr.thread_id;
        const isDragging = dragPreview?.kind === 'thread' && dragPreview.id === thr.thread_id;
        const basePt = getPinAnchorPoint(thr.pin_bbox);
        const pt = isDragging ? { x: dragPreview.x, y: dragPreview.y } : basePt;
        const title = thr.title || '未命名对话';

        return (
          <div key={key} data-pin-root>
            <button
              type="button"
              data-annotation-trigger
              title={`AI 对话：${title}（点击打开 · 拖拽移动）`}
              aria-label={`AI 对话图钉 ${title}`}
              style={{
                left: `${pt.x / 10}%`,
                top: `${pt.y / 10}%`,
                transform: 'translate(-50%, -50%)',
              }}
              onMouseEnter={() => setHoveredKey(key)}
              onMouseLeave={() => setHoveredKey((prev) => (prev === key ? null : prev))}
              onMouseDown={(e) => startPinDrag(e, 'thread', thr.thread_id, basePt.x, basePt.y)}
              onClick={(e) => e.stopPropagation()}
              className={`pointer-events-auto absolute w-[22px] h-[22px] rounded-lg border-[1.5px] inline-flex items-center justify-center transition-shadow select-none ${
                isDragging ? 'cursor-grabbing scale-110 z-40' : 'cursor-grab z-25'
              } ${
                isActive || isBubbleOpen
                  ? 'bg-[#0F766E] border-white text-white shadow-[0_2px_8px_rgba(15,118,110,0.45),0_0_0_3px_rgba(15,118,110,0.22)]'
                  : 'bg-[#CCFBF1] border-[#0F766E]/80 text-[#0F766E] shadow-[0_1px_4px_rgba(28,25,23,0.18)] hover:scale-110'
              }`}
            >
              <MessageSquare className="w-3 h-3 shrink-0" />
            </button>

            {isBubbleOpen && !isDragging && (
              <div
                style={getBubblePlacementStyle(pt.x, pt.y)}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                className="pointer-events-auto absolute z-40 w-[224px] rounded-xl bg-white border border-[#99F6E4] shadow-lg p-2.5 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="inline-flex items-center px-1.5 py-0 rounded bg-[#CCFBF1] text-[#0F766E] text-[9.5px] font-medium mb-0.5">
                      AI 对话 · P.{pageNum}
                    </span>
                    <div className="text-[12px] font-semibold text-[#1F2328] line-clamp-2">
                      {title}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭气泡"
                    onClick={() => setOpenBubble(null)}
                    className="p-0.5 rounded text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
                <div className="pt-1 border-t border-[#F1EFEA] flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenBubble(null);
                      onUnpinThreadPin?.(thr.thread_id);
                    }}
                    className="h-6 px-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[10.5px] font-medium text-[#DC2626] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <PinOff className="w-3 h-3" />
                    <span>取下图钉</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
