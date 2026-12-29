import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Check, Copy, MessageSquareQuote } from 'lucide-react';
import { copyTextToClipboard } from '../utils/clipboard';

export interface ChatSelectionState {
  text: string;
  left: number;
  top: number;
  placeBelow: boolean;
  messageIndex?: number;
}

interface ChatSelectionPopoverProps {
  selection: ChatSelectionState;
  onFollowup: () => void;
  onSaveToNote?: () => void;
  onDismiss: () => void;
}

/** 右侧 AI 回复气泡划词轻量暗色浮层：提供「追问」「复制」「存为笔记」三个快捷动作。 */
export function ChatSelectionPopover({
  selection,
  onFollowup,
  onSaveToNote,
  onDismiss,
}: ChatSelectionPopoverProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(selection.text);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        onDismiss();
      }, 650);
    } catch {
      onDismiss();
    }
  };

  return (
    <div
      data-chat-selection-popover
      style={{
        left: selection.left,
        top: selection.top,
        transform: selection.placeBelow
          ? 'translate(-50%, 8px)'
          : 'translate(-50%, calc(-100% - 8px))',
      }}
      onMouseDown={(e) => {
        // 阻止点击浮层时清空当前浏览器文本选区或触发外部关闭
        e.preventDefault();
        e.stopPropagation();
      }}
      className="absolute z-30 select-none"
    >
      <div className="ios-popover-enter inline-flex items-center gap-1 px-2 py-1.5 rounded-2xl bg-[#1C1917]/95 backdrop-blur-md text-white shadow-[0_10px_28px_rgba(0,0,0,0.28)] border border-white/15">
        <button
          type="button"
          onClick={onFollowup}
          className="ios-press h-7 px-2.5 rounded-xl hover:bg-white/15 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
        >
          <MessageSquareQuote className="w-3.5 h-3.5 text-[#FBBF24]" />
          <span>追问</span>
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

        {onSaveToNote && (
          <>
            <div className="w-px h-4 bg-white/15" />
            <button
              type="button"
              onClick={onSaveToNote}
              className="ios-press h-7 px-2.5 rounded-xl hover:bg-white/15 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
            >
              <BookmarkPlus className="w-3.5 h-3.5 text-[#FBBF24]" />
              <span>存为笔记</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
