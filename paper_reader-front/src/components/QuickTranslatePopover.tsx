import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Languages,
  Loader2,
  MessageSquarePlus,
  RotateCcw,
  X,
} from 'lucide-react';
import { formatClientError } from '../api/client';
import { quickTranslateApi } from '../api/translation';
import type { PendingRegion } from '../types/workbench';
import { copyTextToClipboard } from '../utils/clipboard';

export interface QuickTranslateAnchor {
  region: PendingRegion;
  left: number;
  top: number;
  placeBelow: boolean;
}

interface QuickTranslatePopoverProps {
  paperId: string;
  paperTitle?: string;
  anchor: QuickTranslateAnchor;
  containerWidth: number;
  containerHeight: number;
  onClose: () => void;
  onPromoteToChat: (region: PendingRegion, translatedText: string) => void;
}

const POPOVER_WIDTH = 360;
const EDGE_PADDING = 12;

/**
 * 轻量定位划词快译气泡：走无状态 `/api/v1/papers/{paperId}/quick-translate`，
 * 不清空当前右侧对话、不创建 PDF 永久标签；支持三套主题变量、Abort 取消、复制与转入右侧追问。
 */
export function QuickTranslatePopover({
  paperId,
  paperTitle,
  anchor,
  containerWidth,
  containerHeight,
  onClose,
  onPromoteToChat,
}: QuickTranslatePopoverProps) {
  const sourceText = (anchor.region.selected_text ?? '').trim();
  const [translatedText, setTranslatedText] = useState('');
  const [loading, setLoading] = useState(() => Boolean(sourceText));
  const [errorMsg, setErrorMsg] = useState<string | null>(() =>
    sourceText ? null : '选中文本为空，请重新划选。'
  );
  const [copied, setCopied] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!sourceText) return;
    const controller = new AbortController();
    abortRef.current = controller;

    void quickTranslateApi(
      paperId,
      {
        text: sourceText,
        target_lang: 'zh-CN',
        context_hint: paperTitle?.trim() || undefined,
      },
      controller.signal
    )
      .then((resp) => {
        if (controller.signal.aborted) return;
        setTranslatedText((resp.translated_text || '').trim());
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setErrorMsg(formatClientError(err, '划词快译失败，请稍后重试'));
        setLoading(false);
      });

    return () => {
      controller.abort();
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    };
  }, [paperId, paperTitle, sourceText, retryTick]);

  const handleRetry = () => {
    if (!sourceText) return;
    setLoading(true);
    setErrorMsg(null);
    setTranslatedText('');
    setRetryTick((v) => v + 1);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        abortRef.current?.abort();
        onClose();
      }
    };
    const handlePointerDown = (e: MouseEvent) => {
      if (
        e.target instanceof Element &&
        e.target.closest('[data-quick-translate-popover]')
      ) {
        return;
      }
      abortRef.current?.abort();
      onClose();
    };
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('mousedown', handlePointerDown);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [onClose]);

  const handleCopy = async () => {
    if (!translatedText) return;
    try {
      await copyTextToClipboard(translatedText);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  const handlePromote = () => {
    abortRef.current?.abort();
    onPromoteToChat(anchor.region, translatedText);
    onClose();
  };

  // 视口边界钳制，保证气泡在窄分栏或靠近页首/页尾时都不溢出
  const effectiveWidth = Math.max(
    260,
    Math.min(POPOVER_WIDTH, Math.max(260, containerWidth - EDGE_PADDING * 2))
  );
  const halfW = effectiveWidth / 2;
  const clampedLeft = Math.min(
    Math.max(halfW + EDGE_PADDING, anchor.left),
    Math.max(halfW + EDGE_PADDING, containerWidth - halfW - EDGE_PADDING)
  );
  const safeTop = anchor.placeBelow
    ? Math.min(anchor.top, Math.max(EDGE_PADDING, containerHeight - 240))
    : Math.max(220, Math.min(anchor.top, containerHeight - EDGE_PADDING));

  return (
    <div
      data-quick-translate-popover
      role="dialog"
      aria-label="划词快译"
      style={{
        left: clampedLeft,
        top: safeTop,
        width: effectiveWidth,
        transform: anchor.placeBelow
          ? 'translate(-50%, 10px)'
          : 'translate(-50%, calc(-100% - 10px))',
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-strong)',
        color: 'var(--text-main)',
        boxShadow: '0 14px 36px rgba(0, 0, 0, 0.18)',
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="ios-popover-enter absolute z-40 rounded-2xl border backdrop-blur-md overflow-hidden flex flex-col max-h-[340px]"
    >
      {/* 顶栏 */}
      <div
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-subtle)',
        }}
        className="px-3 py-2 border-b flex items-center justify-between gap-2 shrink-0"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Languages
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: 'var(--amber-accent)' }}
          />
          <span className="text-[12px] font-semibold truncate">划词快译</span>
          <span
            style={{
              backgroundColor: 'var(--badge-neutral-bg)',
              color: 'var(--text-faint)',
            }}
            className="px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums shrink-0"
          >
            p.{anchor.region.pdf_page}
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            abortRef.current?.abort();
            onClose();
          }}
          title="关闭 (Esc)"
          aria-label="关闭划词快译"
          style={{ color: 'var(--text-faint)' }}
          className="w-6 h-6 rounded-lg hover:bg-black/5 inline-flex items-center justify-center cursor-pointer transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 内容区 */}
      <div className="p-3 overflow-y-auto space-y-2.5 text-[12.5px] leading-relaxed">
        {sourceText && (
          <div
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-sub)',
            }}
            className="rounded-xl border px-2.5 py-1.5"
          >
            <button
              type="button"
              onClick={() => setShowSource((v) => !v)}
              className="w-full flex items-center justify-between gap-2 text-left text-[11px] cursor-pointer"
            >
              <span className="truncate opacity-80">
                原文：{showSource ? '收起' : sourceText}
              </span>
              {showSource ? (
                <ChevronUp className="w-3.5 h-3.5 shrink-0 opacity-70" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-70" />
              )}
            </button>
            {showSource && (
              <p className="mt-1.5 text-[11.5px] leading-relaxed whitespace-pre-wrap break-words opacity-90">
                {sourceText}
              </p>
            )}
          </div>
        )}

        {loading ? (
          <div
            style={{ color: 'var(--text-sub)' }}
            className="py-5 flex items-center justify-center gap-2 text-[12px]"
          >
            <Loader2
              className="w-4 h-4 animate-spin"
              style={{ color: 'var(--amber-accent)' }}
            />
            <span>正在翻译…</span>
          </div>
        ) : errorMsg ? (
          <div
            style={{
              backgroundColor: 'var(--danger-tint-bg)',
              borderColor: 'var(--danger-tint-border)',
              color: 'var(--danger-tint-text)',
            }}
            className="rounded-xl border p-2.5 space-y-2"
          >
            <div className="flex items-start gap-2 text-[12px]">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="leading-snug break-words">{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={handleRetry}
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--danger-tint-border)',
                color: 'var(--danger-tint-text)',
              }}
              className="h-7 px-2.5 rounded-lg border text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>重试</span>
            </button>
          </div>
        ) : (
          <div className="whitespace-pre-wrap break-words select-text">
            {translatedText || '（未返回译文）'}
          </div>
        )}
      </div>

      {/* 底栏 */}
      <div
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-subtle)',
        }}
        className="px-3 py-2 border-t flex items-center justify-between gap-2 shrink-0"
      >
        <button
          type="button"
          disabled={!translatedText || loading}
          onClick={() => void handleCopy()}
          style={{
            borderColor: 'var(--border-strong)',
            backgroundColor: 'var(--bg-surface)',
            color: copied ? 'var(--success-tint-text)' : 'var(--text-main)',
          }}
          className="ios-press h-7.5 px-2.5 rounded-lg border disabled:opacity-45 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>复制译文</span>
            </>
          )}
        </button>

        <button
          type="button"
          disabled={loading}
          onClick={handlePromote}
          style={{
            backgroundColor: 'var(--amber-accent)',
          }}
          className="ios-press h-7.5 px-3 rounded-lg hover:brightness-95 disabled:opacity-45 text-white text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed transition-all"
        >
          <MessageSquarePlus className="w-3.5 h-3.5" />
          <span>转入右侧追问</span>
        </button>
      </div>
    </div>
  );
}
