import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { GripHorizontal, Minus, Pencil, Plus, Trash2 } from 'lucide-react';
import type { BBox, HighlightColor, PdfHighlightItem, ReaderTheme } from '../types/workbench';
import { getHighlightColorMeta, TEXTBOX_COLORS } from '../utils/highlights';

export interface DraftTextBoxState {
  pageNum: number;
  x0: number;
  y0: number;
  widthNorm: number;
  color: HighlightColor;
  fontSize: number;
}

interface PageTextBoxLayerProps {
  pageNum: number;
  scale: number;
  theme: ReaderTheme;
  pageWidth: number;
  pageHeight: number;
  textBoxes: PdfHighlightItem[];
  selectedTextBoxId: number | null;
  editingTextBoxId: number | null;
  draftTextBox: DraftTextBoxState | null;
  onSelectTextBox: (id: number) => void;
  onStartEditTextBox: (id: number) => void;
  onStopEditTextBox: () => void;
  onCommitDraft: (payload: {
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
    font_size: number;
  }) => Promise<void>;
  onCancelDraft: () => void;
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

interface DraftTextBoxEditorProps {
  draft: DraftTextBoxState;
  scale: number;
  theme: ReaderTheme;
  pageHeight: number;
  onCommit: (text: string, heightNorm: number) => Promise<void>;
  onCancel: () => void;
}

function DraftTextBoxEditor({
  draft,
  scale,
  theme,
  pageHeight,
  onCommit,
  onCancel,
}: DraftTextBoxEditorProps) {
  const [text, setText] = useState('');
  const boxRef = useRef<HTMLDivElement | null>(null);
  const doneRef = useRef(false);
  const meta = getHighlightColorMeta(draft.color);
  const textColor = theme === 'night' ? meta.textNight : meta.textLight;
  const scaledFont = Math.max(10, Math.round(draft.fontSize * scale * 10) / 10);

  const commitIfNeeded = async () => {
    if (doneRef.current) return;
    doneRef.current = true;
    const trimmed = text.trim();
    if (!trimmed) {
      onCancel();
      return;
    }
    const hPx = boxRef.current?.offsetHeight ?? 48;
    const heightNorm = pageHeight > 0 ? (hPx / pageHeight) * 1000 : 40;
    await onCommit(trimmed, Math.max(24, Math.round(heightNorm * 10) / 10));
  };

  return (
    <div
      ref={boxRef}
      style={{
        left: `${(draft.x0 / 10).toFixed(2)}%`,
        top: `${(draft.y0 / 10).toFixed(2)}%`,
        width: `${(draft.widthNorm / 10).toFixed(2)}%`,
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      className={`pointer-events-auto absolute z-30 rounded-lg bg-transparent border border-dashed p-2 ${
        theme === 'night' ? 'border-[#FBBF24]' : 'border-[#D97706]'
      }`}
    >
      <textarea
        autoFocus
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void commitIfNeeded()}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            void commitIfNeeded();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            doneRef.current = true;
            onCancel();
          }
        }}
        style={{
          color: textColor,
          fontSize: `${scaledFont}px`,
          lineHeight: 1.45,
        }}
        placeholder="输入批注文字… (Ctrl+Enter 保存)"
        className="w-full bg-transparent focus:outline-none resize-none placeholder:text-[#9CA3AF]"
      />
    </div>
  );
}

interface TextBoxCardProps {
  tb: PdfHighlightItem;
  scale: number;
  theme: ReaderTheme;
  pageWidth: number;
  pageHeight: number;
  isSelected: boolean;
  isEditing: boolean;
  onSelect: () => void;
  onStartEdit: () => void;
  onStopEdit: () => void;
  onUpdate: (payload: {
    color?: HighlightColor;
    selected_text?: string;
    font_size?: number;
    rects?: BBox[];
  }) => Promise<void>;
  onDelete: () => Promise<void>;
}

function TextBoxCard({
  tb,
  scale,
  theme,
  pageWidth,
  pageHeight,
  isSelected,
  isEditing,
  onSelect,
  onStartEdit,
  onStopEdit,
  onUpdate,
  onDelete,
}: TextBoxCardProps) {
  const baseRect: BBox = tb.rects[0] ?? [40, 40, 280, 90];
  const [dragRect, setDragRect] = useState<BBox | null>(null);
  const [resizePreview, setResizePreview] = useState<{ rect: BBox; fontSize?: number } | null>(null);
  const [editDraft, setEditDraft] = useState(tb.selected_text);
  const savingEditRef = useRef(false);

  useEffect(() => {
    if (isEditing) {
      setEditDraft(tb.selected_text);
      savingEditRef.current = false;
    }
  }, [isEditing, tb.selected_text]);

  const activeRect = dragRect ?? resizePreview?.rect ?? baseRect;
  const widthNorm = Math.max(60, activeRect[2] - activeRect[0]);
  const fontSize = resizePreview?.fontSize ?? (tb.font_size ?? 14);
  const scaledFont = Math.max(6, Math.round(fontSize * scale * 10) / 10);
  const meta = getHighlightColorMeta(tb.color);
  const textColor = theme === 'night' ? meta.textNight : meta.textLight;
  const placeBelow = activeRect[1] < 75;

  const commitEdit = async () => {
    if (savingEditRef.current) return;
    savingEditRef.current = true;
    const trimmed = editDraft.trim();
    onStopEdit();
    if (trimmed && trimmed !== tb.selected_text) {
      await onUpdate({ selected_text: trimmed });
    }
  };

  const handleDragStart = (ev: ReactMouseEvent<HTMLDivElement>) => {
    if (ev.button !== 0 || isEditing) return;
    ev.preventDefault();
    ev.stopPropagation();
    onSelect();

    const startX = ev.clientX;
    const startY = ev.clientY;
    const [x0, y0, x1, y1] = baseRect;
    const w = x1 - x0;
    const h = y1 - y0;
    let latestRect: BBox = baseRect;
    let moved = false;

    const onMove = (moveEv: MouseEvent) => {
      if (pageWidth <= 0 || pageHeight <= 0) return;
      const dxNorm = ((moveEv.clientX - startX) / pageWidth) * 1000;
      const dyNorm = ((moveEv.clientY - startY) / pageHeight) * 1000;
      if (Math.abs(dxNorm) > 1.2 || Math.abs(dyNorm) > 1.2) {
        moved = true;
      }
      const nx0 = Math.max(0, Math.min(1000 - w, Math.round((x0 + dxNorm) * 10) / 10));
      const ny0 = Math.max(0, Math.min(1000 - h, Math.round((y0 + dyNorm) * 10) / 10));
      latestRect = [nx0, ny0, Math.round((nx0 + w) * 10) / 10, Math.round((ny0 + h) * 10) / 10];
      setDragRect(latestRect);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDragRect(null);
      if (moved) {
        void onUpdate({ rects: [latestRect] });
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleCornerResizeStart = (ev: ReactMouseEvent<HTMLDivElement>) => {
    if (ev.button !== 0 || isEditing) return;
    ev.preventDefault();
    ev.stopPropagation();
    onSelect();

    const startX = ev.clientX;
    const [x0, y0, x1, y1] = baseRect;
    const startW = Math.max(60, x1 - x0);
    const startH = Math.max(20, y1 - y0);
    const startFontSize = tb.font_size ?? 14;
    let latest: { rect: BBox; fontSize: number } = {
      rect: baseRect,
      fontSize: startFontSize,
    };
    let moved = false;

    const onMove = (moveEv: MouseEvent) => {
      if (pageWidth <= 0) return;
      const dxNorm = ((moveEv.clientX - startX) / pageWidth) * 1000;
      if (Math.abs(dxNorm) > 1.2) {
        moved = true;
      }
      const nextW = Math.max(60, Math.min(1000 - x0, startW + dxNorm));
      const ratio = nextW / startW;
      const nextFont = Math.max(8, Math.min(72, Math.round(startFontSize * ratio)));
      const nextH = Math.max(20, Math.min(1000 - y0, Math.round(startH * ratio * 10) / 10));
      latest = {
        rect: [
          x0,
          y0,
          Math.round((x0 + nextW) * 10) / 10,
          Math.round((y0 + nextH) * 10) / 10,
        ],
        fontSize: nextFont,
      };
      setResizePreview(latest);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setResizePreview(null);
      if (moved) {
        void onUpdate({ rects: [latest.rect], font_size: latest.fontSize });
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleWidthResizeStart = (ev: ReactMouseEvent<HTMLDivElement>) => {
    if (ev.button !== 0 || isEditing) return;
    ev.preventDefault();
    ev.stopPropagation();
    onSelect();

    const startX = ev.clientX;
    const [x0, y0, x1, y1] = baseRect;
    let latestRect: BBox = baseRect;
    let moved = false;

    const onMove = (moveEv: MouseEvent) => {
      if (pageWidth <= 0) return;
      const dxNorm = ((moveEv.clientX - startX) / pageWidth) * 1000;
      if (Math.abs(dxNorm) > 1.2) {
        moved = true;
      }
      const nextX1 = Math.max(x0 + 60, Math.min(1000, Math.round((x1 + dxNorm) * 10) / 10));
      latestRect = [x0, y0, nextX1, y1];
      setResizePreview({ rect: latestRect });
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setResizePreview(null);
      if (moved) {
        void onUpdate({ rects: [latestRect] });
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      style={{
        left: `${(activeRect[0] / 10).toFixed(2)}%`,
        top: `${(activeRect[1] / 10).toFixed(2)}%`,
        width: `${(widthNorm / 10).toFixed(2)}%`,
      }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onSelect();
        onStartEdit();
      }}
      onMouseDown={(e) => e.stopPropagation()}
      className={`group pointer-events-auto absolute rounded-lg bg-transparent border transition-colors ${
        isSelected || isEditing ? 'z-30' : 'z-20'
      } ${
        theme === 'night'
          ? isSelected || isEditing
            ? 'border-dashed border-[#FBBF24]'
            : 'border-transparent hover:border-dashed hover:border-white/25'
          : isSelected || isEditing
            ? 'border-dashed border-[#D97706]'
            : 'border-transparent hover:border-dashed hover:border-black/20'
      }`}
    >
      {/* Floating Mini Toolbar above selected textbox */}
      {isSelected && !isEditing && !dragRect && !resizePreview && (
        <div
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className={`ios-modal-enter absolute left-1/2 -translate-x-1/2 ${
            placeBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
          } z-40 inline-flex items-center gap-1 px-2 py-1 rounded-2xl bg-[#1C1917]/95 backdrop-blur-md text-white shadow-[0_10px_24px_rgba(0,0,0,0.28)] border border-white/15 whitespace-nowrap select-none`}
        >
          {/* 6 color dots */}
          <div className="inline-flex items-center gap-1 px-0.5">
            {TEXTBOX_COLORS.map((c) => {
              const active = tb.color === c.key;
              return (
                <button
                  key={c.key}
                  type="button"
                  title={c.label}
                  aria-label={c.label}
                  onClick={() => void onUpdate({ color: c.key })}
                  style={{ backgroundColor: c.dot }}
                  className={`w-3.5 h-3.5 rounded-full cursor-pointer transition-transform ${
                    active
                      ? 'scale-115 ring-2 ring-white ring-offset-1 ring-offset-[#1C1917]'
                      : 'border border-white/25 hover:scale-115 opacity-85 hover:opacity-100'
                  }`}
                />
              );
            })}
          </div>

          <div className="w-px h-3.5 bg-white/15 mx-0.5" />

          {/* Font size A- / A+ */}
          <button
            type="button"
            disabled={fontSize <= 8}
            onClick={() => void onUpdate({ font_size: Math.max(8, fontSize - 2) })}
            title="减小字号"
            className="h-6 px-1.5 rounded-lg hover:bg-white/15 disabled:opacity-35 text-[11px] font-medium inline-flex items-center gap-0.5 cursor-pointer"
          >
            <span className="text-[11px]">A</span>
            <Minus className="w-2.5 h-2.5" />
          </button>
          <span className="text-[10.5px] font-mono tabular-nums text-white/70 px-0.5">
            {fontSize}
          </span>
          <button
            type="button"
            disabled={fontSize >= 72}
            onClick={() => void onUpdate({ font_size: Math.min(72, fontSize + 2) })}
            title="增大字号"
            className="h-6 px-1.5 rounded-lg hover:bg-white/15 disabled:opacity-35 text-[11px] font-medium inline-flex items-center gap-0.5 cursor-pointer"
          >
            <span className="text-[11px]">A</span>
            <Plus className="w-2.5 h-2.5" />
          </button>

          <div className="w-px h-3.5 bg-white/15 mx-0.5" />

          <button
            type="button"
            onClick={onStartEdit}
            title="编辑文字内容"
            className="h-6 px-1.5 rounded-lg hover:bg-white/15 text-[11px] inline-flex items-center gap-1 cursor-pointer"
          >
            <Pencil className="w-3 h-3 text-[#FBBF24]" />
            <span>编辑</span>
          </button>

          <button
            type="button"
            onClick={() => void onDelete()}
            title="删除文字框"
            className="h-6 px-1.5 rounded-lg hover:bg-white/15 text-[#FCA5A5] text-[11px] inline-flex items-center gap-1 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Subtle Top Drag Handle */}
      {!isEditing && (
        <div
          onMouseDown={handleDragStart}
          title="按住拖拽移动文字框位置"
          className={`h-3.5 flex items-center justify-center cursor-grab active:cursor-grabbing rounded-t-lg transition-opacity ${
            isSelected ? 'opacity-90' : 'opacity-0 group-hover:opacity-80'
          }`}
        >
          <GripHorizontal
            className={`w-3.5 h-3.5 ${
              theme === 'night' ? 'text-white/50' : 'text-black/35'
            }`}
          />
        </div>
      )}

      {/* Textbox Body */}
      <div className={`px-2.5 pb-2 ${isEditing ? 'pt-2' : 'pt-0.5'}`}>
        {isEditing ? (
          <textarea
            autoFocus
            rows={Math.max(2, Math.min(6, tb.selected_text.split('\n').length))}
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            onBlur={() => void commitEdit()}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void commitEdit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                savingEditRef.current = true;
                onStopEdit();
              }
            }}
            style={{
              color: textColor,
              fontSize: `${scaledFont}px`,
              lineHeight: 1.45,
            }}
            className="w-full bg-transparent focus:outline-none resize-none"
          />
        ) : (
          <div
            style={{
              color: textColor,
              fontSize: `${scaledFont}px`,
              lineHeight: 1.45,
            }}
            className="whitespace-pre-wrap break-words select-none"
          >
            {tb.selected_text}
          </div>
        )}
      </div>

      {/* Right-edge wrap width handle + Bottom-right proportional text resize handle */}
      {isSelected && !isEditing && (
        <>
          <div
            onMouseDown={handleWidthResizeStart}
            title="拖拽右侧边缘调整换行宽度"
            className="absolute top-1/2 -right-1 -translate-y-1/2 w-1.5 h-5 rounded-full bg-[#D97706]/85 hover:bg-[#D97706] cursor-ew-resize shadow-xs"
          />
          <div
            onMouseDown={handleCornerResizeStart}
            title="拖拽右下角等比缩放文字框与字体大小"
            className="absolute -bottom-1.5 -right-1.5 w-3 h-3 rounded-full bg-white border-2 border-[#D97706] hover:scale-125 cursor-nwse-resize shadow-xs transition-transform"
          />
        </>
      )}
    </div>
  );
}

export function PageTextBoxLayer({
  pageNum,
  scale,
  theme,
  pageWidth,
  pageHeight,
  textBoxes,
  selectedTextBoxId,
  editingTextBoxId,
  draftTextBox,
  onSelectTextBox,
  onStartEditTextBox,
  onStopEditTextBox,
  onCommitDraft,
  onCancelDraft,
  onUpdateTextBox,
  onDeleteTextBox,
}: PageTextBoxLayerProps) {
  const showDraftHere = draftTextBox && draftTextBox.pageNum === pageNum;

  if (!textBoxes.length && !showDraftHere) {
    return null;
  }

  return (
    <>
      {textBoxes.map((tb) => (
        <TextBoxCard
          key={`tb-${tb.id}`}
          tb={tb}
          scale={scale}
          theme={theme}
          pageWidth={pageWidth}
          pageHeight={pageHeight}
          isSelected={selectedTextBoxId === tb.id}
          isEditing={editingTextBoxId === tb.id}
          onSelect={() => onSelectTextBox(tb.id)}
          onStartEdit={() => onStartEditTextBox(tb.id)}
          onStopEdit={onStopEditTextBox}
          onUpdate={(payload) => onUpdateTextBox(tb.id, payload)}
          onDelete={() => onDeleteTextBox(tb.id)}
        />
      ))}

      {showDraftHere && draftTextBox && (
        <DraftTextBoxEditor
          draft={draftTextBox}
          scale={scale}
          theme={theme}
          pageHeight={pageHeight}
          onCancel={onCancelDraft}
          onCommit={async (selectedText, heightNorm) => {
            const x1 = Math.min(995, Math.round((draftTextBox.x0 + draftTextBox.widthNorm) * 10) / 10);
            const y1 = Math.min(995, Math.round((draftTextBox.y0 + heightNorm) * 10) / 10);
            await onCommitDraft({
              pdf_page: pageNum,
              rects: [[draftTextBox.x0, draftTextBox.y0, x1, y1]],
              color: draftTextBox.color,
              selected_text: selectedText,
              font_size: draftTextBox.fontSize,
            });
          }}
        />
      )}
    </>
  );
}
