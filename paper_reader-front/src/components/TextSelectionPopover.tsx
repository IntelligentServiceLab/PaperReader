import { useState } from 'react';
import { Check, Copy, Highlighter, Languages, Sparkles, Underline } from 'lucide-react';
import type { HighlightColor } from '../types/workbench';
import { copyTextToClipboard } from '../utils/clipboard';
import {
  HIGHLIGHT_COLORS,
  type HighlightDisplayStyle,
} from '../utils/highlights';

interface TextSelectionPopoverProps {
  left: number;
  top: number;
  placeBelow?: boolean;
  selectedText: string;
  canHighlight?: boolean;
  highlightStyle: HighlightDisplayStyle;
  onToggleHighlightStyle: () => void;
  onHighlight: (color: HighlightColor) => void;
  onAskAi: () => void;
  onTranslate: () => void;
  onCopied: () => void;
}

export function TextSelectionPopover({
  left,
  top,
  placeBelow = false,
  selectedText,
  canHighlight = true,
  highlightStyle,
  onToggleHighlightStyle,
  onHighlight,
  onAskAi,
  onTranslate,
  onCopied,
}: TextSelectionPopoverProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(selectedText);
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
        onCopied();
      }, 650);
    } catch {
      onCopied();
    }
  };

  return (
    <div
      style={{
        left,
        top,
        transform: placeBelow ? 'translate(-50%, 8px)' : 'translate(-50%, calc(-100% - 8px))',
      }}
      onMouseDown={(e) => e.preventDefault()}
      className="absolute z-30 select-none"
    >
      <div className="ios-popover-enter inline-flex items-center gap-1 px-2 py-1.5 rounded-2xl bg-[#1C1917]/95 backdrop-blur-md text-white shadow-[0_10px_28px_rgba(0,0,0,0.28)] border border-white/15">
      {canHighlight ? (
        <>
          {/* 5-color Zotero-style highlight dots */}
          <div className="inline-flex items-center gap-1.5 px-1.5">
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c.key}
                type="button"
                title={
                  highlightStyle === 'underline'
                    ? `彩色下划线（${c.label}）`
                    : `荧光色块高亮（${c.label}）`
                }
                aria-label={
                  highlightStyle === 'underline'
                    ? `彩色下划线（${c.label}）`
                    : `荧光色块高亮（${c.label}）`
                }
                onClick={() => onHighlight(c.key)}
                style={
                  highlightStyle === 'underline'
                    ? {
                        backgroundColor: 'rgba(255, 255, 255, 0.08)',
                        borderBottom: `3px solid ${c.stripe}`,
                      }
                    : { backgroundColor: c.dot }
                }
                className={`w-4 h-4 rounded-full hover:scale-125 active:scale-95 transition-transform cursor-pointer shadow-xs ${
                  highlightStyle === 'underline'
                    ? 'border border-white/25'
                    : 'border border-black/20'
                }`}
              />
            ))}
          </div>

          {/* Highlight visual style toggle: fill / underline */}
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
                : 'text-[#D6D3CD] hover:text-white hover:bg-white/15'
            }`}
          >
            {highlightStyle === 'underline' ? (
              <Underline className="w-3.5 h-3.5" />
            ) : (
              <Highlighter className="w-3.5 h-3.5" />
            )}
          </button>
        </>
      ) : (
        <span
          title="独立公式区建议使用顶部「框选提问」，也可直接点击右侧问 AI / 翻译 / 复制"
          className="px-2 py-1 text-[11px] text-white/60 whitespace-nowrap"
        >
          公式区不支持高亮
        </span>
      )}

      <div className="w-px h-4 bg-white/15 mx-0.5" />

      <button
        type="button"
        onClick={onAskAi}
        className="ios-press h-7 px-2.5 rounded-xl hover:bg-white/15 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
      >
        <Sparkles className="w-3.5 h-3.5 text-[#FBBF24]" />
        <span>问 AI</span>
      </button>

      <div className="w-px h-4 bg-white/15" />

      <button
        type="button"
        onClick={onTranslate}
        className="ios-press h-7 px-2.5 rounded-xl hover:bg-white/15 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
      >
        <Languages className="w-3.5 h-3.5 text-[#93C5FD]" />
        <span>翻译</span>
      </button>

      <div className="w-px h-4 bg-white/15" />

      <button
        type="button"
        onClick={() => void handleCopy()}
        className="ios-press h-7 px-2.5 rounded-xl hover:bg-white/15 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
      >
        {copied ? (
          <>
            <Check className="w-3.5 h-3.5 text-[#34D399]" />
            <span className="text-[#34D399]">已复制</span>
          </>
        ) : (
          <>
            <Copy className="w-3.5 h-3.5 text-[#D6D3CD]" />
            <span>复制</span>
          </>
        )}
      </button>
      </div>
    </div>
  );
}
