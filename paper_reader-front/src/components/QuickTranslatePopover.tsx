import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Eraser,
  GripHorizontal,
  Languages,
  Loader2,
  MessageSquarePlus,
  Pin,
  Plus,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import { formatClientError } from '../api/client';
import { quickTranslateApi } from '../api/translation';
import type { PendingRegion } from '../types/workbench';
import { copyTextToClipboard } from '../utils/clipboard';
import {
  DEFAULT_QUICK_TRANSLATE_HEIGHT,
  MAX_QUICK_TRANSLATE_CHARS,
  MAX_QUICK_TRANSLATE_HEIGHT,
  MAX_QUICK_TRANSLATE_WIDTH,
  MIN_QUICK_TRANSLATE_HEIGHT,
  MIN_QUICK_TRANSLATE_WIDTH,
  appendSelectedTextForTranslate,
  clampFloatingPosition,
  clampFloatingSize,
  cleanSelectedTextForTranslate,
  computeInitialFloatingPosition,
  readQuickTranslatePrefs,
  saveQuickTranslatePrefs,
  type FloatingPosition,
  type FloatingSize,
  type QuickTranslateLang,
} from '../utils/quickTranslate';

export interface QuickTranslateAnchor {
  region: PendingRegion;
  left: number;
  top: number;
  placeBelow: boolean;
}

export interface QuickTranslateIncomingSelection {
  seq: number;
  region: PendingRegion;
}

interface QuickTranslatePopoverProps {
  paperId: string;
  paperTitle?: string;
  anchor: QuickTranslateAnchor;
  /** 连翻或再次点击划词「翻译」时送入的新选区（按 seq 递增驱动，不重置拖拽坐标）。 */
  incomingSelection?: QuickTranslateIncomingSelection | null;
  continuousMode: boolean;
  onContinuousModeChange: (next: boolean) => void;
  containerWidth: number;
  containerHeight: number;
  onClose: () => void;
  onPromoteToChat: (region: PendingRegion, translatedText: string) => void;
}

interface TranslateRequestPayload {
  text: string;
  lang: QuickTranslateLang;
  tick: number;
}

const EDGE_PADDING = 12;

type ResizeEdge = 'e' | 's' | 'se' | 'sw';

function computeDefaultWidth(containerWidth: number): number {
  return Math.max(
    MIN_QUICK_TRANSLATE_WIDTH,
    Math.min(410, Math.max(MIN_QUICK_TRANSLATE_WIDTH, containerWidth - EDGE_PADDING * 2))
  );
}

/**
 * 可自由拖动、支持连续收集/拼接与原文自由改写的临时翻译悬浮窗：
 * - 走无状态 `/api/v1/papers/{paperId}/quick-translate`，不清空右侧对话、不新建永久标签；
 * - 弃用 CSS transform 偏移，首次打开即转为精确左上角 `(x, y)` 像素坐标，零首拖跳帧；
 * - 划词仅填入/拼接到上方原文框，需用户明确点击「翻译」或按 `Ctrl/Cmd + Enter` 才发起 LLM 请求。
 */
export function QuickTranslatePopover({
  paperId,
  paperTitle,
  anchor,
  incomingSelection = null,
  continuousMode,
  onContinuousModeChange,
  containerWidth,
  containerHeight,
  onClose,
  onPromoteToChat,
}: QuickTranslatePopoverProps) {
  const [customSize, setCustomSize] = useState<FloatingSize | null>(
    () => readQuickTranslatePrefs().windowSize
  );
  const renderedSize: FloatingSize | null = customSize
    ? clampFloatingSize({
        width: customSize.width,
        height: customSize.height,
        containerWidth,
        containerHeight,
        padding: EDGE_PADDING,
      })
    : null;
  const effectiveWidth = renderedSize?.width ?? computeDefaultWidth(containerWidth);
  const effectiveHeightEstimate = renderedSize?.height ?? DEFAULT_QUICK_TRANSLATE_HEIGHT;

  const [pos, setPos] = useState<FloatingPosition>(() => {
    const prefs = readQuickTranslatePrefs();
    const initialSize = prefs.windowSize
      ? clampFloatingSize({
          width: prefs.windowSize.width,
          height: prefs.windowSize.height,
          containerWidth,
          containerHeight,
          padding: EDGE_PADDING,
        })
      : null;
    return computeInitialFloatingPosition({
      anchor,
      width: initialSize?.width ?? computeDefaultWidth(containerWidth),
      estimatedHeight: initialSize?.height ?? DEFAULT_QUICK_TRANSLATE_HEIGHT,
      containerWidth,
      containerHeight,
      padding: EDGE_PADDING,
    });
  });
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);

  const [activeRegion, setActiveRegion] = useState<PendingRegion>(anchor.region);
  const [draftSource, setDraftSource] = useState<string>(() =>
    cleanSelectedTextForTranslate(anchor.region.selected_text ?? '')
  );
  const [appendMode, setAppendMode] = useState<boolean>(
    () => readQuickTranslatePrefs().appendMode
  );
  const [targetLang, setTargetLang] = useState<QuickTranslateLang>(
    () => readQuickTranslatePrefs().targetLang
  );
  const [truncatedNotice, setTruncatedNotice] = useState(false);

  const [requestPayload, setRequestPayload] = useState<TranslateRequestPayload | null>(null);
  const [translatedText, setTranslatedText] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(() => {
    const text = cleanSelectedTextForTranslate(anchor.region.selected_text ?? '').trim();
    if (!text) return null;
    if (text.length > MAX_QUICK_TRANSLATE_CHARS) {
      return `原文超出 ${MAX_QUICK_TRANSLATE_CHARS} 字符上限，请精简后再翻译。`;
    }
    return null;
  });
  const [copied, setCopied] = useState(false);

  const boxRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const resizeRef = useRef<{
    pointerId: number;
    edge: ResizeEdge;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    originW: number;
    originH: number;
    lastSize: FloatingSize;
  } | null>(null);
  const lastHandledSeqRef = useRef<number>(incomingSelection?.seq ?? 0);
  const draftSourceRef = useRef<string>(draftSource);
  const appendModeRef = useRef<boolean>(appendMode);
  const targetLangRef = useRef<QuickTranslateLang>(targetLang);
  const tickRef = useRef<number>(0);

  useEffect(() => {
    draftSourceRef.current = draftSource;
  }, [draftSource]);

  useEffect(() => {
    appendModeRef.current = appendMode;
  }, [appendMode]);

  useEffect(() => {
    targetLangRef.current = targetLang;
  }, [targetLang]);

  const dispatchTranslate = useCallback((rawText: string, lang: QuickTranslateLang) => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      abortRef.current?.abort();
      setLoading(false);
      setErrorMsg('原文为空，请划选或输入需要翻译的内容。');
      setTranslatedText('');
      setRequestPayload(null);
      return;
    }
    if (trimmed.length > MAX_QUICK_TRANSLATE_CHARS) {
      abortRef.current?.abort();
      setLoading(false);
      setErrorMsg(`原文超出 ${MAX_QUICK_TRANSLATE_CHARS} 字符上限，请精简后再翻译。`);
      return;
    }
    tickRef.current += 1;
    setLoading(true);
    setErrorMsg(null);
    setTranslatedText('');
    setRequestPayload({ text: trimmed, lang, tick: tickRef.current });
  }, []);

  // 容器尺寸变化（如开关左右侧栏）时实时重新钳制坐标，防止窗口飞出可视区
  useEffect(() => {
    const el = boxRef.current;
    const measuredW = renderedSize?.width ?? (el?.offsetWidth || effectiveWidth);
    const measuredH = renderedSize?.height ?? (el?.offsetHeight || effectiveHeightEstimate);
    setPos((prev) => {
      const next = clampFloatingPosition({
        x: prev.x,
        y: prev.y,
        width: measuredW,
        height: measuredH,
        containerWidth,
        containerHeight,
        padding: EDGE_PADDING,
      });
      if (next.x === prev.x && next.y === prev.y) return prev;
      return next;
    });
  }, [
    containerWidth,
    containerHeight,
    effectiveWidth,
    effectiveHeightEstimate,
    renderedSize?.width,
    renderedSize?.height,
  ]);

  // 接收连翻模式或再次点击划词工具条「翻译」送入的新选区（仅填入/拼接，不重置坐标、不自动发请求）
  useEffect(() => {
    if (!incomingSelection) return;
    if (incomingSelection.seq === lastHandledSeqRef.current) return;
    lastHandledSeqRef.current = incomingSelection.seq;

    setActiveRegion(incomingSelection.region);
    const incomingRaw = incomingSelection.region.selected_text ?? '';

    let nextSource: string;
    let wasTruncated = false;
    if (appendModeRef.current) {
      const merged = appendSelectedTextForTranslate(
        draftSourceRef.current,
        incomingRaw,
        MAX_QUICK_TRANSLATE_CHARS
      );
      nextSource = merged.text;
      wasTruncated = merged.truncated;
    } else {
      nextSource = cleanSelectedTextForTranslate(incomingRaw);
    }

    // 填入新原文时中止上一条在途请求并清空旧译文，由用户确认后点击「翻译」启动
    abortRef.current?.abort();
    draftSourceRef.current = nextSource;
    setDraftSource(nextSource);
    setTruncatedNotice(wasTruncated);
    setLoading(false);
    setTranslatedText('');
    setRequestPayload(null);
    setErrorMsg(
      nextSource.trim().length > MAX_QUICK_TRANSLATE_CHARS
        ? `原文超出 ${MAX_QUICK_TRANSLATE_CHARS} 字符上限，请精简后再翻译。`
        : null
    );
  }, [incomingSelection]);

  // 执行翻译请求；每次变更自动 abort 上一条未完成请求防竞态串台
  useEffect(() => {
    if (!requestPayload) return;
    const controller = new AbortController();
    abortRef.current = controller;

    void quickTranslateApi(
      paperId,
      {
        text: requestPayload.text,
        target_lang: requestPayload.lang,
        context_hint: paperTitle?.trim() || undefined,
      },
      controller.signal
    )
      .then((resp) => {
        if (controller.signal.aborted) return;
        setTranslatedText((resp.translated_text || '').trim());
        setErrorMsg(null);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setErrorMsg(formatClientError(err, '临时翻译失败，请稍后重试'));
        setLoading(false);
      });

    return () => {
      controller.abort();
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    };
  }, [paperId, paperTitle, requestPayload]);

  // 仅允许通过点击右上角 × 关闭（不响应外部点击与 Esc，防止误触丢失已编辑/收集的原文）
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (
      e.target instanceof Element &&
      e.target.closest('button, input, textarea, [data-no-drag]')
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: pos.x,
      originY: pos.y,
    };
    setIsDragging(true);
  };

  const handleHeaderPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    const el = boxRef.current;
    const measuredW = renderedSize?.width ?? (el?.offsetWidth || effectiveWidth);
    const measuredH = renderedSize?.height ?? (el?.offsetHeight || effectiveHeightEstimate);
    setPos(
      clampFloatingPosition({
        x: drag.originX + dx,
        y: drag.originY + dy,
        width: measuredW,
        height: measuredH,
        containerWidth,
        containerHeight,
        padding: EDGE_PADDING,
      })
    );
  };

  const endHeaderDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore capture release errors
    }
    dragRef.current = null;
    setIsDragging(false);
  };

  const handleResizePointerDown = (
    edge: ResizeEdge,
    e: ReactPointerEvent<HTMLDivElement>
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = boxRef.current;
    const originW = el?.offsetWidth || effectiveWidth;
    const originH = el?.offsetHeight || effectiveHeightEstimate;
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeRef.current = {
      pointerId: e.pointerId,
      edge,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: pos.x,
      originY: pos.y,
      originW,
      originH,
      lastSize: { width: originW, height: originH },
    };
    setIsResizing(true);
  };

  const handleResizePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - resize.startClientX;
    const dy = e.clientY - resize.startClientY;

    const maxWFromRight = Math.max(
      MIN_QUICK_TRANSLATE_WIDTH,
      containerWidth - EDGE_PADDING - resize.originX
    );
    const maxWFromLeft = Math.max(
      MIN_QUICK_TRANSLATE_WIDTH,
      resize.originX + resize.originW - EDGE_PADDING
    );
    const maxHFromBottom = Math.max(
      MIN_QUICK_TRANSLATE_HEIGHT,
      containerHeight - EDGE_PADDING - resize.originY
    );

    let rawW = resize.originW;
    let rawH = resize.originH;
    let allowedMaxW = MAX_QUICK_TRANSLATE_WIDTH;

    if (resize.edge === 'e' || resize.edge === 'se') {
      rawW = resize.originW + dx;
      allowedMaxW = Math.min(MAX_QUICK_TRANSLATE_WIDTH, maxWFromRight);
    } else if (resize.edge === 'sw') {
      rawW = resize.originW - dx;
      allowedMaxW = Math.min(MAX_QUICK_TRANSLATE_WIDTH, maxWFromLeft);
    }

    if (resize.edge === 's' || resize.edge === 'se' || resize.edge === 'sw') {
      rawH = resize.originH + dy;
    }

    const nextSize = clampFloatingSize({
      width: rawW,
      height: rawH,
      containerWidth,
      containerHeight,
      padding: EDGE_PADDING,
      minWidth: MIN_QUICK_TRANSLATE_WIDTH,
      minHeight: MIN_QUICK_TRANSLATE_HEIGHT,
      maxWidth: allowedMaxW,
      maxHeight: Math.min(MAX_QUICK_TRANSLATE_HEIGHT, maxHFromBottom),
    });

    resize.lastSize = nextSize;
    setCustomSize(nextSize);

    if (resize.edge === 'sw') {
      const nextX = Math.max(EDGE_PADDING, resize.originX + resize.originW - nextSize.width);
      setPos((prev) => (prev.x === nextX ? prev : { x: nextX, y: prev.y }));
    }
  };

  const endResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== e.pointerId) return;
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore capture release errors
    }
    const finalSize = resize.lastSize;
    resizeRef.current = null;
    setIsResizing(false);
    saveQuickTranslatePrefs({ windowSize: finalSize });
  };

  const handleResetSize = () => {
    setCustomSize(null);
    saveQuickTranslatePrefs({ windowSize: null });
  };

  const handleToggleAppendMode = () => {
    const next = !appendMode;
    setAppendMode(next);
    appendModeRef.current = next;
    saveQuickTranslatePrefs({ appendMode: next });
  };

  const handleToggleTargetLang = (nextLang: QuickTranslateLang) => {
    if (nextLang === targetLang) return;
    setTargetLang(nextLang);
    targetLangRef.current = nextLang;
    saveQuickTranslatePrefs({ targetLang: nextLang });
  };

  const handleSourceChange = (nextValue: string) => {
    draftSourceRef.current = nextValue;
    setDraftSource(nextValue);
    if (truncatedNotice && nextValue.length < MAX_QUICK_TRANSLATE_CHARS) {
      setTruncatedNotice(false);
    }
  };

  const handleClearSource = () => {
    abortRef.current?.abort();
    draftSourceRef.current = '';
    setDraftSource('');
    setTruncatedNotice(false);
    setTranslatedText('');
    setErrorMsg(null);
    setLoading(false);
    setRequestPayload(null);
  };

  const handleManualTranslate = () => {
    setTruncatedNotice(false);
    dispatchTranslate(draftSource, targetLang);
  };

  const handleTextareaKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!loading && draftSource.trim() && draftSource.trim().length <= MAX_QUICK_TRANSLATE_CHARS) {
        handleManualTranslate();
      }
    }
  };

  const handleRetry = () => {
    dispatchTranslate(draftSource, targetLang);
  };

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
    const latestText = draftSource.trim();
    const nextRegion: PendingRegion = latestText
      ? { ...activeRegion, selected_text: latestText }
      : activeRegion;
    onPromoteToChat(nextRegion, translatedText);
    onClose();
  };

  const trimmedDraft = draftSource.trim();
  const charCount = draftSource.length;
  const isOverLimit = charCount > MAX_QUICK_TRANSLATE_CHARS;
  const lastSentKey = requestPayload
    ? `${requestPayload.text}__${requestPayload.lang}`
    : null;
  const currentKey = `${trimmedDraft}__${targetLang}`;
  const hasTextChanged =
    lastSentKey !== null && requestPayload !== null && trimmedDraft !== requestPayload.text;
  const hasLangChanged =
    lastSentKey !== null && requestPayload !== null && targetLang !== requestPayload.lang;
  const needsTranslate =
    Boolean(trimmedDraft) &&
    !isOverLimit &&
    !loading &&
    (lastSentKey === null || currentKey !== lastSentKey);
  const canTranslateNow = Boolean(trimmedDraft) && !isOverLimit && !loading;

  return (
    <div
      ref={boxRef}
      data-quick-translate-popover
      role="dialog"
      aria-label="临时翻译"
      style={{
        left: pos.x,
        top: pos.y,
        width: effectiveWidth,
        ...(renderedSize ? { height: renderedSize.height } : { height: Math.min(DEFAULT_QUICK_TRANSLATE_HEIGHT, Math.max(MIN_QUICK_TRANSLATE_HEIGHT, containerHeight - EDGE_PADDING * 2)) }),
        borderColor: 'var(--border-strong)',
        color: 'var(--text-main)',
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className={`ios-popover-enter ios-floating-menu absolute z-40 rounded-2xl overflow-hidden flex flex-col ${
        isResizing ? 'select-none' : ''
      }`}
    >
      {/* 顶栏（拖拽把手 + 页码 + 目标语种 + 连翻开关 + 关闭） */}
      <div
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={endHeaderDrag}
        onPointerCancel={endHeaderDrag}
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-subtle)',
        }}
        className={`px-2.5 py-2 border-b flex items-center justify-between gap-1.5 shrink-0 select-none touch-none ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        title="按住顶栏可自由拖动"
      >
        <div className="flex items-center gap-1 min-w-0">
          <GripHorizontal
            className="w-3.5 h-3.5 shrink-0 opacity-60"
            style={{ color: 'var(--text-faint)' }}
          />
          <Languages
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: 'var(--amber-accent)' }}
          />
          <span className="text-[12px] font-semibold whitespace-nowrap">临时翻译</span>
          <span
            style={{
              backgroundColor: 'var(--badge-neutral-bg)',
              color: 'var(--text-faint)',
            }}
            className="px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums shrink-0"
          >
            p.{activeRegion.pdf_page}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0" data-no-drag>
          {/* 译中 / 译英快捷切换 */}
          <div
            style={{
              borderColor: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-surface)',
            }}
            className="inline-flex items-center rounded-lg border p-0.5 text-[10.5px] font-medium"
          >
            <button
              type="button"
              onClick={() => handleToggleTargetLang('zh-CN')}
              style={
                targetLang === 'zh-CN'
                  ? {
                      backgroundColor: 'var(--amber-tint-bg)',
                      color: 'var(--amber-ink)',
                    }
                  : { color: 'var(--text-faint)' }
              }
              className="px-1.5 py-0.5 rounded-md cursor-pointer transition-colors"
              title="翻译为简体中文"
            >
              译中
            </button>
            <button
              type="button"
              onClick={() => handleToggleTargetLang('en')}
              style={
                targetLang === 'en'
                  ? {
                      backgroundColor: 'var(--amber-tint-bg)',
                      color: 'var(--amber-ink)',
                    }
                  : { color: 'var(--text-faint)' }
              }
              className="px-1.5 py-0.5 rounded-md cursor-pointer transition-colors"
              title="翻译为英文"
            >
              译英
            </button>
          </div>

          {/* 连翻开关 */}
          <button
            type="button"
            aria-pressed={continuousMode}
            onClick={() => onContinuousModeChange(!continuousMode)}
            style={
              continuousMode
                ? {
                    backgroundColor: 'var(--amber-tint-bg)',
                    borderColor: 'var(--amber-tint-border)',
                    color: 'var(--amber-ink)',
                  }
                : {
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-sub)',
                  }
            }
            className="h-6 px-1.5 rounded-lg border text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
            title={
              continuousMode
                ? '连翻已开启：PDF 划词自动填入原文（点击「翻译」或 Ctrl+Enter 启动）'
                : '开启连翻：划词自动填入原文，编辑或拼接后再点「翻译」'
            }
          >
            <Pin className="w-3 h-3" />
            <span>连翻</span>
          </button>

          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            title="关闭"
            aria-label="关闭临时翻译"
            style={{ color: 'var(--text-faint)' }}
            className="w-6 h-6 rounded-lg hover:bg-black/10 inline-flex items-center justify-center cursor-pointer transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 上半区：可自由改写原文区（与下半区译文按黄金分割比 38.2% : 61.8% 分配） */}
      <div
        style={{ borderColor: 'var(--border-subtle)' }}
        className="px-3 pt-2.5 pb-2 border-b flex flex-col gap-1.5 flex-[382] min-h-[112px] overflow-hidden"
      >
        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              style={{ color: 'var(--text-faint)' }}
              className="text-[11px] font-medium shrink-0"
            >
              原文
            </span>
            {(hasTextChanged || hasLangChanged) && !loading && (
              <span
                style={{
                  backgroundColor: 'var(--amber-tint-bg)',
                  borderColor: 'var(--amber-tint-border)',
                  color: 'var(--amber-ink)',
                }}
                className="px-1.5 py-0.5 rounded border text-[10px] font-medium truncate"
              >
                {hasTextChanged ? '已修改' : '已切语种'} · Ctrl+Enter
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-pressed={appendMode}
              onClick={handleToggleAppendMode}
              style={
                appendMode
                  ? {
                      backgroundColor: 'var(--amber-tint-bg)',
                      borderColor: 'var(--amber-tint-border)',
                      color: 'var(--amber-ink)',
                    }
                  : {
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-sub)',
                    }
              }
              className="h-5.5 px-1.5 rounded-md border text-[10.5px] font-medium inline-flex items-center gap-0.5 cursor-pointer transition-colors"
              title={
                appendMode
                  ? '拼接模式已开启：新划词将智能追加到原文末尾（点击切回替换）'
                  : '点击开启拼接模式：跨栏/跨页划词自动拼接合并'
              }
            >
              <Plus className="w-2.5 h-2.5" />
              <span>拼接</span>
            </button>

            <button
              type="button"
              onClick={handleClearSource}
              disabled={!draftSource}
              title="清空原文"
              aria-label="清空原文"
              style={{ color: 'var(--text-faint)' }}
              className="h-5.5 w-5.5 rounded-md hover:bg-black/10 disabled:opacity-35 inline-flex items-center justify-center cursor-pointer disabled:cursor-not-allowed transition-colors"
            >
              <Eraser className="w-3 h-3" />
            </button>
          </div>
        </div>

        <textarea
          value={draftSource}
          onChange={(e) => handleSourceChange(e.target.value)}
          onKeyDown={handleTextareaKeyDown}
          spellCheck={false}
          placeholder="划选 PDF 正文自动填入，或直接在此输入/改写…"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: isOverLimit
              ? 'var(--danger-tint-border)'
              : hasTextChanged || hasLangChanged
                ? 'var(--amber-tint-border)'
                : 'var(--border-subtle)',
            color: 'var(--text-main)',
          }}
          className="w-full flex-1 min-h-[56px] resize-none rounded-xl border px-2.5 py-2 text-[12px] leading-relaxed focus:outline-none transition-colors select-text overflow-y-auto"
        />

        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span
              style={{
                color: isOverLimit ? 'var(--danger-tint-text)' : 'var(--text-faint)',
              }}
              className="text-[10.5px] font-mono tabular-nums shrink-0"
            >
              {charCount} / {MAX_QUICK_TRANSLATE_CHARS}
            </span>
            {truncatedNotice && (
              <span
                style={{ color: 'var(--amber-ink)' }}
                className="text-[10.5px] truncate"
              >
                已达上限，超出部分已截断
              </span>
            )}
            {isOverLimit && !truncatedNotice && (
              <span
                style={{ color: 'var(--danger-tint-text)' }}
                className="text-[10.5px] truncate"
              >
                超出上限，请精简后再翻
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={!canTranslateNow}
            onClick={handleManualTranslate}
            style={
              needsTranslate
                ? {
                    backgroundColor: 'var(--amber-accent)',
                    borderColor: 'var(--amber-accent)',
                    color: '#FFFFFF',
                  }
                : {
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-main)',
                  }
            }
            className="ios-press h-6 px-2.5 rounded-lg border disabled:opacity-40 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed transition-all shrink-0"
            title="翻译当前原文 (Ctrl/Cmd + Enter)"
          >
            <Send className="w-3 h-3" />
            <span>翻译</span>
          </button>
        </div>
      </div>

      {/* 下半区：译文展示区（占 61.8%） */}
      <div className="px-3 py-2.5 flex-[618] min-h-[84px] overflow-y-auto text-[12.5px] leading-relaxed">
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
              disabled={!trimmedDraft || isOverLimit}
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--danger-tint-border)',
                color: 'var(--danger-tint-text)',
              }}
              className="h-7 px-2.5 rounded-lg border disabled:opacity-40 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
            >
              <RotateCcw className="w-3 h-3" />
              <span>重试</span>
            </button>
          </div>
        ) : translatedText ? (
          <div className="whitespace-pre-wrap break-words select-text">
            {translatedText}
          </div>
        ) : (
          <div
            style={{ color: 'var(--text-faint)' }}
            className="py-4 text-center text-[11.5px]"
          >
            {draftSource.trim()
              ? '已填入原文，点击「翻译」或按 Ctrl+Enter 开始翻译'
              : '等待划选或输入原文…'}
          </div>
        )}
      </div>

      {/* 底栏 */}
      <div
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--bg-subtle)',
        }}
        className="pl-3 pr-5 py-2 border-t flex items-center justify-between gap-2 shrink-0"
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

      {/* 右边 / 底边 / 左下角 / 右下角自由缩放把手（Pointer Capture 防丢帧，双击右下角复位） */}
      <div
        data-no-drag
        aria-hidden="true"
        onPointerDown={(e) => handleResizePointerDown('e', e)}
        onPointerMove={handleResizePointerMove}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        className="absolute top-10 bottom-4 right-0 w-1.5 cursor-ew-resize touch-none"
      />
      <div
        data-no-drag
        aria-hidden="true"
        onPointerDown={(e) => handleResizePointerDown('s', e)}
        onPointerMove={handleResizePointerMove}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        className="absolute bottom-0 left-4 right-4 h-1.5 cursor-ns-resize touch-none"
      />
      <div
        data-no-drag
        aria-hidden="true"
        onPointerDown={(e) => handleResizePointerDown('sw', e)}
        onPointerMove={handleResizePointerMove}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        title="拖动调整窗口大小"
        className="absolute bottom-0 left-0 w-4 h-4 cursor-nesw-resize touch-none"
      />
      <div
        data-no-drag
        role="separator"
        aria-label="拖动缩放临时翻译窗口"
        onPointerDown={(e) => handleResizePointerDown('se', e)}
        onPointerMove={handleResizePointerMove}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onDoubleClick={handleResetSize}
        title="拖动自由调整大小（双击恢复默认）"
        className="absolute bottom-0 right-0 w-4 h-4 cursor-nwse-resize touch-none flex items-end justify-end p-0.5 group"
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          className="opacity-45 group-hover:opacity-90 transition-opacity pointer-events-none"
          style={{ color: isResizing ? 'var(--amber-accent)' : 'var(--text-faint)' }}
        >
          <path
            d="M9 1L1 9M9 5L5 9"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      </div>
    </div>
  );
}
