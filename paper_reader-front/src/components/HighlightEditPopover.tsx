import { useEffect, useState } from 'react';
import { Check, Highlighter, Sparkles, Trash2, Underline, X } from 'lucide-react';
import type { HighlightColor, PdfHighlightItem } from '../types/workbench';
import {
  HIGHLIGHT_COLORS,
  type HighlightDisplayStyle,
} from '../utils/highlights';

interface HighlightEditPopoverProps {
  highlight: PdfHighlightItem;
  left: number;
  top: number;
  placeBelow?: boolean;
  highlightStyle: HighlightDisplayStyle;
  onToggleHighlightStyle: () => void;
  onChangeColor: (id: number, color: HighlightColor) => Promise<void>;
  onSaveComment: (id: number, comment: string) => Promise<void>;
  onAskAi: (highlight: PdfHighlightItem) => void;
  onDelete: (id: number) => Promise<void>;
  onClose: () => void;
}

export function HighlightEditPopover({
  highlight,
  left,
  top,
  placeBelow = false,
  highlightStyle,
  onToggleHighlightStyle,
  onChangeColor,
  onSaveComment,
  onAskAi,
  onDelete,
  onClose,
}: HighlightEditPopoverProps) {
  const [comment, setComment] = useState(highlight.comment ?? '');
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  useEffect(() => {
    setComment(highlight.comment ?? '');
    setSavedToast(false);
  }, [highlight.id, highlight.comment]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveComment(highlight.id, comment.trim());
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 1200);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      style={{
        left,
        top,
        transform: placeBelow ? 'translate(-50%, 10px)' : 'translate(-50%, calc(-100% - 10px))',
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      className="absolute z-30 w-[312px]"
    >
      <div className="ios-popover-enter w-full p-3 rounded-[18px] bg-[#1C1917]/95 backdrop-blur-md text-white shadow-[0_14px_34px_rgba(0,0,0,0.32)] border border-white/15">
      {/* Top row: 5 colors + actions */}
      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-white/10">
        <div className="inline-flex items-center gap-1.5">
          {HIGHLIGHT_COLORS.map((c) => {
            const active = highlight.color === c.key;
            return (
              <button
                key={c.key}
                type="button"
                title={`切换为${c.label}`}
                aria-label={`切换为${c.label}`}
                onClick={() => void onChangeColor(highlight.id, c.key)}
                style={{ backgroundColor: c.dot }}
                className={`w-4.5 h-4.5 rounded-full transition-transform cursor-pointer ${
                  active
                    ? 'scale-115 ring-2 ring-white ring-offset-1 ring-offset-[#1C1917]'
                    : 'border border-black/25 hover:scale-115 opacity-85 hover:opacity-100'
                }`}
              />
            );
          })}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleHighlightStyle}
            title={
              highlightStyle === 'fill'
                ? '当前：荧光色块（点击切换彩色下划线）'
                : '当前：彩色下划线（点击切换荧光色块）'
            }
            aria-label={
              highlightStyle === 'fill'
                ? '切换高亮风格为彩色下划线'
                : '切换高亮风格为荧光色块'
            }
            aria-pressed={highlightStyle === 'underline'}
            className={`ios-press h-6.5 w-6.5 rounded-lg inline-flex items-center justify-center cursor-pointer transition-colors ${
              highlightStyle === 'underline'
                ? 'bg-white/20 text-[#FDE047]'
                : 'text-white/70 hover:text-white hover:bg-white/10'
            }`}
          >
            {highlightStyle === 'underline' ? (
              <Underline className="w-3.5 h-3.5" />
            ) : (
              <Highlighter className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => onAskAi(highlight)}
            title="就该高亮向 AI 提问"
            className="ios-press h-6.5 px-2 rounded-lg bg-[#D97706]/90 hover:bg-[#D97706] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <Sparkles className="w-3 h-3" />
            <span>问 AI</span>
          </button>
          <button
            type="button"
            onClick={() => void onDelete(highlight.id)}
            title="删除高亮"
            aria-label="删除高亮"
            className="ios-press p-1 rounded-lg text-[#FCA5A5] hover:bg-white/10 cursor-pointer transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            aria-label="关闭"
            className="ios-press p-1 rounded-lg text-white/60 hover:text-white hover:bg-white/10 cursor-pointer transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Note / Comment editor */}
      <div className="pt-2.5 space-y-2">
        <textarea
          rows={2}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSave();
            }
          }}
          placeholder="添加批注笔记… (Ctrl+Enter 保存)"
          className="w-full px-2.5 py-1.5 rounded-xl bg-white/10 border border-white/15 text-[12px] text-white placeholder:text-white/45 focus:outline-none focus:border-[#FBBF24] focus:bg-white/15 resize-none leading-relaxed"
        />
        <div className="flex items-center justify-between">
          <span className="text-[10.5px] text-white/50 truncate max-w-[165px]">
            第 {highlight.pdf_page} 页 · 「{highlight.selected_text.slice(0, 18)}
            {highlight.selected_text.length > 18 ? '…' : ''}」
          </span>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="ios-press h-6.5 px-2.5 rounded-lg bg-white/15 hover:bg-white/25 disabled:opacity-50 text-[11px] font-medium text-white inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            {savedToast ? (
              <>
                <Check className="w-3 h-3 text-[#34D399]" />
                <span className="text-[#34D399]">已保存</span>
              </>
            ) : (
              <span>{saving ? '保存中…' : '保存笔记'}</span>
            )}
          </button>
        </div>
      </div>
      </div>
    </div>
  );
}
