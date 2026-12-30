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
  computeIncrementalTranslateDelta,
  computeInitialFloatingPosition,
  mergeIncrementalTranslation,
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
  mode: 'append' | 'replace';
}

interface QuickTranslatePopoverProps {
  paperId: string;
  paperTitle?: string;
  anchor: QuickTranslateAnchor;
  /** 拼接模式划词或再次点击划词「翻译」时送入的新选区（按 seq 递增驱动，不重置拖拽坐标）。 */
  incomingSelection?: QuickTranslateIncomingSelection | null;
  appendMode: boolean;
  onAppendModeChange: (next: boolean) => void;
  containerWidth: number;
  containerHeight: number;
  onClose: () => void;
  onPromoteToChat: (
    region: PendingRegion,
    translatedText: string,
    openInNewThread?: boolean
  ) => void;
}

interface TranslateRequestPayload {
  /** 实际发送给 API 的文本（全量模式下为完整原文，增量模式下仅为新增后缀）。 */
  queryText: string;
  /** 本次请求对应的完整目标原文（成功返回后更新基准快照）。 */
  fullSource: string;
  lang: QuickTranslateLang;
  kind: 'full' | 'incremental';
  baseTranslated: string;
  hasParagraphBreak: boolean;
  tick: number;
}

interface TranslatedSnapshot {
  source: string;
  translated: string;
  lang: QuickTranslateLang;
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
  appendMode,
  onAppendModeChange,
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
  const [targetLang, setTargetLang] = useState<QuickTranslateLang>(
    () => readQuickTranslatePrefs().targetLang
  );
  const [truncatedNotice, setTruncatedNotice] = useState(false);

  const [requestPayload, setRequestPayload] = useState<TranslateRequestPayload | null>(null);
  const [snapshot, setSnapshot] = useState<TranslatedSnapshot | null>(null);
  const [translatedText, setTranslatedText] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingKind, setLoadingKind] = useState<'full' | 'incremental'>('full');
  const [errorMsg, setErrorMsg] = useState<string | null>(() => {
    const text = cleanSelectedTextForTranslate(anchor.region.selected_text ?? '').trim();
    if (!text) return null;
    if (text.length > MAX_QUICK_TRANSLATE_CHARS) {
      return `原文超出 ${MAX_QUICK_TRANSLATE_CHARS} 字符上限，请精简后再翻译。`;
    }
    return null;
  });
  const [copied, setCopied] = useState(false);
  const [highlightRange, setHighlightRange] = useState<{
    start: number;
    end: number;
    key: number;
  } | null>(null);
  const [highlightFading, setHighlightFading] = useState(false);

  const boxRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const highlightTimersRef = useRef<{ fade: number | null; clear: number | null }>({
    fade: null,
    clear: null,
  });
  const highlightKeyRef = useRef(0);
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
  const tickRef = useRef<number>(0);

  const clearHighlightTimers = useCallback(() => {
    if (highlightTimersRef.current.fade !== null) {
      window.clearTimeout(highlightTimersRef.current.fade);
      highlightTimersRef.current.fade = null;
    }
    if (highlightTimersRef.current.clear !== null) {
      window.clearTimeout(highlightTimersRef.current.clear);
      highlightTimersRef.current.clear = null;
    }
  }, []);

  const flashAppendedHighlight = useCallback(
    (start: number, end: number) => {
      if (end <= start) return;
      clearHighlightTimers();
      highlightKeyRef.current += 1;
      setHighlightRange({ start, end, key: highlightKeyRef.current });
      setHighlightFading(false);
      // 先保持约 350ms 清晰提示，再用 1400ms 平滑淡出（总计约 1.75s）
      highlightTimersRef.current.fade = window.setTimeout(() => {
        setHighlightFading(true);
      }, 350);
      highlightTimersRef.current.clear = window.setTimeout(() => {
        setHighlightRange(null);
        setHighlightFading(false);
      }, 1850);
    },
    [clearHighlightTimers]
  );

  useEffect(() => {
    draftSourceRef.current = draftSource;
  }, [draftSource]);

  const dispatchTranslate = useCallback(
    (rawText: string, lang: QuickTranslateLang, currentSnapshot: TranslatedSnapshot | null) => {
      const trimmed = rawText.trim();
      if (!trimmed) {
        abortRef.current?.abort();
        setLoading(false);
        setErrorMsg('原文为空，请划选或输入需要翻译的内容。');
        setTranslatedText('');
        setSnapshot(null);
        setRequestPayload(null);
        return;
      }
      if (trimmed.length > MAX_QUICK_TRANSLATE_CHARS) {
        abortRef.current?.abort();
        setLoading(false);
        setErrorMsg(`原文超出 ${MAX_QUICK_TRANSLATE_CHARS} 字符上限，请精简后再翻译。`);
        return;
      }

      const canCheckIncremental =
        currentSnapshot !== null &&
        currentSnapshot.lang === lang &&
        Boolean(currentSnapshot.translated.trim());
      const diff = canCheckIncremental
        ? computeIncrementalTranslateDelta(currentSnapshot.source, trimmed)
        : { mode: 'full' as const, delta: trimmed, hasParagraphBreak: false };

      if (diff.mode === 'none') {
        return;
      }

      tickRef.current += 1;
      setLoading(true);
      setLoadingKind(diff.mode);
      setErrorMsg(null);
      if (diff.mode === 'full') {
        clearHighlightTimers();
        setHighlightRange(null);
        setHighlightFading(false);
        setTranslatedText('');
      }
      setRequestPayload({
        queryText: diff.delta,
        fullSource: trimmed,
        lang,
        kind: diff.mode,
        baseTranslated: diff.mode === 'incremental' ? currentSnapshot!.translated : '',
        hasParagraphBreak: diff.hasParagraphBreak,
        tick: tickRef.current,
      });
    },
    [clearHighlightTimers]
  );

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

  // 接收拼接划词或再次点击工具条「翻译」送入的新选区（不重置坐标、不自动发请求）
  useEffect(() => {
    if (!incomingSelection) return;
    if (incomingSelection.seq === lastHandledSeqRef.current) return;
    lastHandledSeqRef.current = incomingSelection.seq;

    setActiveRegion(incomingSelection.region);
    const incomingRaw = incomingSelection.region.selected_text ?? '';

    let nextSource: string;
    let wasTruncated = false;
    if (incomingSelection.mode === 'append') {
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

    abortRef.current?.abort();
    draftSourceRef.current = nextSource;
    setDraftSource(nextSource);
    setTruncatedNotice(wasTruncated);
    setLoading(false);
    setRequestPayload(null);
    setErrorMsg(
      nextSource.trim().length > MAX_QUICK_TRANSLATE_CHARS
        ? `原文超出 ${MAX_QUICK_TRANSLATE_CHARS} 字符上限，请精简后再翻译。`
        : null
    );
    // 拼接模式完整保留已有译文与基准快照；替换模式则清空旧译文重新开始
    if (incomingSelection.mode === 'replace') {
      clearHighlightTimers();
      setHighlightRange(null);
      setHighlightFading(false);
      setTranslatedText('');
      setSnapshot(null);
    }
  }, [incomingSelection, clearHighlightTimers]);

  // 执行翻译请求；每次变更自动 abort 上一条未完成请求防竞态串台
  useEffect(() => {
    if (!requestPayload) return;
    const controller = new AbortController();
    abortRef.current = controller;

    void quickTranslateApi(
      paperId,
      {
        text: requestPayload.queryText,
        target_lang: requestPayload.lang,
        context_hint: paperTitle?.trim() || undefined,
      },
      controller.signal
    )
      .then((resp) => {
        if (controller.signal.aborted) return;
        const incomingTranslated = (resp.translated_text || '').trim();
        const finalTranslated =
          requestPayload.kind === 'incremental'
            ? mergeIncrementalTranslation(
                requestPayload.baseTranslated,
                incomingTranslated,
                requestPayload.lang,
                requestPayload.hasParagraphBreak
              )
            : incomingTranslated;
        setTranslatedText(finalTranslated);
        setSnapshot({
          source: requestPayload.fullSource,
          translated: finalTranslated,
          lang: requestPayload.lang,
        });
        if (requestPayload.kind === 'incremental' && incomingTranslated) {
          const start = Math.max(0, finalTranslated.length - incomingTranslated.length);
          flashAppendedHighlight(start, finalTranslated.length);
        } else {
          clearHighlightTimers();
          setHighlightRange(null);
          setHighlightFading(false);
        }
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
  }, [paperId, paperTitle, requestPayload, flashAppendedHighlight, clearHighlightTimers]);

  // 仅允许通过点击右上角 × 关闭（不响应外部点击与 Esc，防止误触丢失已编辑/收集的原文）
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      clearHighlightTimers();
    };
  }, [clearHighlightTimers]);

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

  const handleToggleTargetLang = (nextLang: QuickTranslateLang) => {
    if (nextLang === targetLang) return;
    setTargetLang(nextLang);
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
    clearHighlightTimers();
    setHighlightRange(null);
    setHighlightFading(false);
    draftSourceRef.current = '';
    setDraftSource('');
    setTruncatedNotice(false);
    setTranslatedText('');
    setSnapshot(null);
    setErrorMsg(null);
    setLoading(false);
    setRequestPayload(null);
  };

  const handleManualTranslate = () => {
    setTruncatedNotice(false);
    dispatchTranslate(draftSource, targetLang, snapshot);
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
    dispatchTranslate(draftSource, targetLang, snapshot);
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

  const handlePromote = (openInNewThread = false) => {
    const latestText = draftSource.trim();
    const nextRegion: PendingRegion = latestText
      ? { ...activeRegion, selected_text: latestText }
      : activeRegion;
    // 追问时保留当前临时翻译窗口，不中止正在进行的翻译请求、不关闭窗口
    onPromoteToChat(nextRegion, translatedText, openInNewThread);
  };

  const trimmedDraft = draftSource.trim();
  const charCount = draftSource.length;
  const isOverLimit = charCount > MAX_QUICK_TRANSLATE_CHARS;
  const hasSnapshot = snapshot !== null && Boolean(snapshot.translated.trim());
  const hasLangChanged = hasSnapshot && snapshot.lang !== targetLang;
  const incrementalDiff =
    hasSnapshot && !hasLangChanged
      ? computeIncrementalTranslateDelta(snapshot.source, trimmedDraft)
      : null;
  const isIncrementalPending =
    incrementalDiff !== null && incrementalDiff.mode === 'incremental' && !isOverLimit;
  const hasPrefixModified =
    hasSnapshot && !hasLangChanged && incrementalDiff !== null && incrementalDiff.mode === 'full';
  const needsTranslate =
    Boolean(trimmedDraft) &&
    !isOverLimit &&
    !loading &&
    (!hasSnapshot || hasLangChanged || isIncrementalPending || hasPrefixModified);
  const canTranslateNow = Boolean(trimmedDraft) && !isOverLimit && !loading;
  const actionButtonLabel = isIncrementalPending ? '补充翻译' : '翻译';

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

          {/* 统一的拼接开关（开启后划词自动追加到原文末尾，且保留已有译文仅补充翻译新增片段） */}
          <button
            type="button"
            aria-pressed={appendMode}
            onClick={() => onAppendModeChange(!appendMode)}
            style={
              appendMode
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
            className="h-6 px-1.5 rounded-lg border text-[10.5px] font-medium inline-flex items-center gap-0.5 cursor-pointer transition-colors"
            title={
              appendMode
                ? '拼接模式已开启：PDF 划词自动追加到原文末尾，保留已有译文并支持仅补充翻译新增片段'
                : '开启拼接模式：PDF 划词自动追加到原文末尾（适合跨栏/跨页拼句）'
            }
          >
            <Plus className="w-3 h-3" />
            <span>拼接</span>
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
            {isIncrementalPending && !loading && (
              <span
                style={{
                  backgroundColor: 'var(--amber-tint-bg)',
                  borderColor: 'var(--amber-tint-border)',
                  color: 'var(--amber-ink)',
                }}
                className="px-1.5 py-0.5 rounded border text-[10px] font-medium truncate"
              >
                新增 {incrementalDiff.delta.length} 字 · Ctrl+Enter
              </span>
            )}
            {(hasPrefixModified || hasLangChanged) && !loading && (
              <span
                style={{
                  backgroundColor: 'var(--amber-tint-bg)',
                  borderColor: 'var(--amber-tint-border)',
                  color: 'var(--amber-ink)',
                }}
                className="px-1.5 py-0.5 rounded border text-[10px] font-medium truncate"
              >
                {hasPrefixModified ? '已修改' : '已切语种'} · Ctrl+Enter
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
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
              : isIncrementalPending || hasPrefixModified || hasLangChanged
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
            title={
              isIncrementalPending
                ? '保留已有译文，仅翻译新增拼接片段 (Ctrl/Cmd + Enter)'
                : '翻译当前原文 (Ctrl/Cmd + Enter)'
            }
          >
            <Send className="w-3 h-3" />
            <span>{actionButtonLabel}</span>
          </button>
        </div>
      </div>

      {/* 下半区：译文展示区（占 61.8%，拼接模式下保留已有译文仅在下方补充新增部分） */}
      <div className="px-3 py-2.5 flex-[618] min-h-[84px] overflow-y-auto text-[12.5px] leading-relaxed space-y-2.5">
        {translatedText && (
          <div className="whitespace-pre-wrap break-words select-text">
            {highlightRange &&
            highlightRange.start >= 0 &&
            highlightRange.end <= translatedText.length &&
            highlightRange.end > highlightRange.start ? (
              <>
                {translatedText.slice(0, highlightRange.start)}
                <mark
                  key={highlightRange.key}
                  style={{
                    backgroundColor: highlightFading
                      ? 'transparent'
                      : 'var(--amber-tint-bg-hover)',
                    color: 'inherit',
                    transition: 'background-color 1400ms ease-out',
                  }}
                  className="rounded px-0.5 -mx-0.5"
                >
                  {translatedText.slice(highlightRange.start, highlightRange.end)}
                </mark>
                {translatedText.slice(highlightRange.end)}
              </>
            ) : (
              translatedText
            )}
          </div>
        )}

        {loading ? (
          <div
            style={{ color: 'var(--text-sub)' }}
            className={`${
              translatedText ? 'pt-2 border-t border-dashed' : 'py-5'
            } flex items-center justify-center gap-2 text-[12px]`}
          >
            <Loader2
              className="w-4 h-4 animate-spin"
              style={{ color: 'var(--amber-accent)' }}
            />
            <span>
              {loadingKind === 'incremental' ? '正在补充翻译新增片段…' : '正在翻译…'}
            </span>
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
              <span>{isIncrementalPending ? '重试补充' : '重试'}</span>
            </button>
          </div>
        ) : isIncrementalPending && translatedText ? (
          <div
            style={{
              borderColor: 'var(--amber-tint-border)',
              backgroundColor: 'var(--amber-tint-bg)',
              color: 'var(--amber-ink)',
            }}
            className="rounded-xl border border-dashed px-2.5 py-2 text-[11px] leading-snug"
          >
            已保留上方译文；点击「补充翻译」或按 Ctrl+Enter，仅翻译新增 {incrementalDiff.delta.length} 字片段。
          </div>
        ) : !translatedText ? (
          <div
            style={{ color: 'var(--text-faint)' }}
            className="py-4 text-center text-[11.5px]"
          >
            {draftSource.trim()
              ? '已填入原文，点击「翻译」或按 Ctrl+Enter 开始翻译'
              : '等待划选或输入原文…'}
          </div>
        ) : null}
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

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => handlePromote(true)}
            style={{
              borderColor: 'var(--amber-tint-border)',
              backgroundColor: 'var(--amber-tint-bg)',
              color: 'var(--amber-ink)',
            }}
            className="ios-press h-7.5 px-2.5 rounded-lg border hover:brightness-95 disabled:opacity-45 text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed transition-all whitespace-nowrap"
            title="新建右侧对话并携带当前原文与译文（保留本窗口）"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新对话</span>
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={() => handlePromote(false)}
            style={{
              backgroundColor: 'var(--amber-accent)',
            }}
            className="ios-press h-7.5 px-2.5 rounded-lg hover:brightness-95 disabled:opacity-45 text-white text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed transition-all whitespace-nowrap"
            title="在当前右侧对话中继续追问（保留本窗口）"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            <span>转入追问</span>
          </button>
        </div>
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
