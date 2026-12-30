import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  AlertCircle,
  ArrowDown,
  BookmarkPlus,
  Check,
  ChevronDown,
  Code2,
  Copy,
  FileUp,
  ImagePlus,
  KeyRound,
  Layers,
  Loader2,
  MapPin,
  MessageSquareQuote,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AiConfigStatus,
  AnnotationItem,
  BBox,
  ChatMessage,
  ChatRetryContext,
  CitationTarget,
  ContextStatus,
  PaperStatusResponse,
  PendingRegion,
  RunMeta,
  SaveToNoteDraft,
  ToolTraceItem,
} from '../types/workbench';
import { AuthCropImage } from './AuthCropImage';
import { ContextMeterPill } from './ContextMeterPill';
import {
  ChatSelectionPopover,
  type ChatSelectionState,
} from './ChatSelectionPopover';
import {
  formatQuoteFollowupQuestion,
  normalizeSelectedQuote,
} from '../utils/chatQuote';
import { MarkdownContent } from './MarkdownContent';
import { copyTextToClipboard } from '../utils/clipboard';
import {
  compressImageFile,
  MAX_CHAT_IMAGES,
  type PendingChatImage,
} from '../utils/imageUpload';
import {
  CHAT_FONT_SCALE_KEY,
  CHAT_FONT_SCALE_STEPS,
  DEFAULT_CHAT_FONT_SCALE,
} from '../pages/workbench/constants';
import { readStoredChatFontScale } from '../pages/workbench/storage';
import type { SaveAssistantNoteResult } from '../pages/workbench/hooks/usePaperNotes';

interface RightChatPanelProps {
  width: number;
  paperId: string | null;
  paperParseStatus?: string;
  paperIngestStatus?: PaperStatusResponse | null;
  aiConfig?: AiConfigStatus | null;
  aiConfigLoaded?: boolean;
  enablingAi?: boolean;
  onOpenAiSettings?: (notice?: string) => void;
  onEnablePaperAi?: () => void;
  onReuploadPaper?: () => void;
  activeAnnotation: AnnotationItem | null;
  activeThreadId: string | null;
  activeThreadTitle?: string;
  activeThreadPinPage?: number | null;
  pendingRegions: PendingRegion[];
  regionNotice?: string | null;
  onClearRegionNotice?: () => void;
  messages: ChatMessage[];
  latestRun: RunMeta | null;
  contextStatus?: ContextStatus | null;
  busy: boolean;
  compacting: boolean;
  focusInputTrigger: number;
  prefillInput?: { text: string; token: number } | null;
  onNewThread: () => void;
  onRenameThread?: (threadId: string, title: string) => Promise<void>;
  onCompactThread: () => void;
  onPinActiveThread?: () => void;
  onUnpinActiveThread?: () => void;
  onRemovePendingRegion: (index: number) => void;
  onClearPendingRegionCrop?: (index: number) => void;
  onClearAllPendingRegions: () => void;
  onSendQuestion: (question: string, images?: PendingChatImage[]) => void;
  onRetryMessage?: (ctx: ChatRetryContext) => void;
  onJumpToRegion?: (pdfPage: number, bbox: BBox) => void;
  onStopStreaming: () => void;
  onSaveAssistantNote?: (
    annotationId: string,
    content: string
  ) => Promise<SaveAssistantNoteResult>;
  onOpenSaveToNote?: (draft: SaveToNoteDraft) => void;
  onCitationClick: (target: CitationTarget, citationId: string) => void;
  onPreviewImage: (blobUrl: string, caption: string) => void;
}

const INGEST_STEPS = [
  { key: 'parsing', label: 'MinerU 排版与图表解析' },
  { key: 'enriching', label: '视觉模型增强图表与公式' },
  { key: 'indexing', label: '构建混合检索与向量知识库' },
] as const;

function resolveIngestStepIndex(stage?: string): number {
  const s = (stage || '').toLowerCase();
  if (s === 'indexing') return 2;
  if (s === 'enriching') return 1;
  return 0; // queued / parsing
}

const PIPELINE_STEPS = [
  { key: 'plan_and_route', label: '规划' },
  { key: 'execute_tools', label: '检索' },
  { key: 'reflect_and_decide', label: '评估' },
  { key: 'synthesize_answer', label: '生成' },
] as const;

const REGION_QUICK_PROMPTS = [
  '解释这部分内容',
  '提炼核心要点',
  '核对图中/表内数值',
];

const FULL_PAPER_QUICK_PROMPTS = [
  '总结本文核心贡献',
  '梳理方法架构',
  '概括主要实验结论',
];

function resolveStageIndex(stage?: string): number {
  if (!stage) return 0;
  const idx = PIPELINE_STEPS.findIndex((s) => s.key === stage);
  return idx >= 0 ? idx : 0;
}

function getStageBadgeText(stage?: string): string {
  switch (stage) {
    case 'plan_and_route':
      return '规划中';
    case 'execute_tools':
      return '检索 / 看图中';
    case 'reflect_and_decide':
      return '评估证据中';
    case 'synthesize_answer':
      return '生成中';
    default:
      return '连接中';
  }
}

function SaveToNoteButton({
  annotation,
  content,
  onSaveAssistantNote,
}: {
  annotation: AnnotationItem;
  content: string;
  onSaveAssistantNote: (
    annotationId: string,
    content: string
  ) => Promise<SaveAssistantNoteResult>;
}) {
  const [saving, setSaving] = useState(false);
  const [savedLocal, setSavedLocal] = useState(false);
  const [limitHit, setLimitHit] = useState(false);

  const trimmedContent = content.trim();
  const existingNote = annotation.note?.trim() ?? '';
  const isSaved =
    savedLocal || (Boolean(trimmedContent) && existingNote.includes(trimmedContent));

  const handleSave = async () => {
    if (saving || isSaved || !trimmedContent) return;
    setSaving(true);
    setLimitHit(false);
    try {
      const res = await onSaveAssistantNote(annotation.annotation_id, trimmedContent);
      if (res.status === 'saved' || res.status === 'duplicate') {
        setSavedLocal(true);
      } else if (res.status === 'too_long') {
        setLimitHit(true);
        window.setTimeout(() => setLimitHit(false), 3200);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <button
      type="button"
      disabled={saving || isSaved}
      onClick={() => void handleSave()}
      title={
        isSaved
          ? '该回复已存入当前选区标签笔记'
          : limitHit
            ? '已超过 10,000 字上限，请精简后再保存或先复制'
            : '安全追加至当前选区标签的笔记'
      }
      className={`h-6 px-1.5 rounded border text-[11px] inline-flex items-center gap-1 transition-colors ${
        isSaved
          ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857] cursor-default'
          : limitHit
            ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309] cursor-pointer'
            : 'border-transparent hover:border-[#E6E4DD] hover:bg-[#FAF9F6] text-[#8C959F] hover:text-[#1F2328] cursor-pointer disabled:opacity-50'
      }`}
    >
      {saving ? (
        <>
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>保存中</span>
        </>
      ) : isSaved ? (
        <>
          <Check className="w-3 h-3 text-[#059669]" />
          <span>已存笔记</span>
        </>
      ) : limitHit ? (
        <>
          <AlertCircle className="w-3 h-3 text-[#D97706]" />
          <span>超 1 万字</span>
        </>
      ) : (
        <>
          <BookmarkPlus className="w-3 h-3" />
          <span>存为笔记</span>
        </>
      )}
    </button>
  );
}

function CopyMarkdownButton({ markdown }: { markdown: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      title="复制原始 Markdown"
      className="h-6 px-1.5 rounded border border-transparent hover:border-[#E6E4DD] hover:bg-[#FAF9F6] text-[11px] text-[#8C959F] hover:text-[#1F2328] inline-flex items-center gap-1 cursor-pointer transition-colors"
    >
      {copied ? (
        <>
          <Check className="w-3 h-3 text-[#059669]" />
          <span className="text-[#047857]">已复制</span>
        </>
      ) : (
        <>
          <Copy className="w-3 h-3" />
          <span>复制</span>
        </>
      )}
    </button>
  );
}

function TraceInspector({
  runMeta,
  promptTokens,
  completionTokens,
  cachedTokens,
  cacheRate,
}: {
  runMeta: RunMeta;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cacheRate: number;
}) {
  const [showRawJson, setShowRawJson] = useState(false);
  const usage = runMeta.usage;
  const trace: ToolTraceItem[] = runMeta.tool_traces ?? runMeta.trace ?? [];

  return (
    <details className="mt-3 pt-2.5 border-t border-[#E6E4DD] text-[11.5px] text-[#57606A] group">
      <summary className="cursor-pointer select-none flex items-center justify-between gap-2 list-none">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="px-2 py-0.5 rounded-md bg-[#F5F3EE] border border-[#E6E4DD] font-mono tabular-nums text-[10.5px] text-[#1F2328]">
            {usage?.duration_ms ?? 0} ms
          </span>
          <span
            title={`调用 ${usage?.llm_calls ?? 0} 次 · 输入 ${promptTokens} · 输出 ${completionTokens}`}
            className="px-2 py-0.5 rounded-md bg-[#F5F3EE] border border-[#E6E4DD] font-mono tabular-nums text-[10.5px] text-[#1F2328]"
          >
            {usage?.total_tokens ?? 0} tokens
          </span>
          <span
            title={`缓存命中 ${cachedTokens} / 输入 ${promptTokens} tokens`}
            className={`px-2 py-0.5 rounded-md border font-mono tabular-nums text-[10.5px] ${
              cachedTokens > 0
                ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                : 'bg-[#F5F3EE] border-[#E6E4DD] text-[#57606A]'
            }`}
          >
            cache {cacheRate}%
          </span>
          {typeof usage?.output_tok_per_s === 'number' && usage.output_tok_per_s > 0 && (
            <span
              title={
                usage.answer_ttft_ms
                  ? `首字延迟 ${usage.answer_ttft_ms} ms · 生成耗时 ${usage.answer_gen_ms ?? 0} ms`
                  : `生成耗时 ${usage.answer_gen_ms ?? 0} ms`
              }
              className="px-2 py-0.5 rounded-md bg-[#F5F3EE] border border-[#E6E4DD] font-mono tabular-nums text-[10.5px] text-[#475569]"
            >
              {Math.round(usage.output_tok_per_s)} tok/s
            </span>
          )}
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] text-[#8C959F] group-hover:text-[#57606A] shrink-0">
          <span>Trace</span>
          <ChevronDown className="w-3.5 h-3.5 transition-transform group-open:rotate-180" />
        </span>
      </summary>

      <div className="mt-2.5 p-2.5 rounded-lg bg-[#FAF9F6] border border-[#E6E4DD] space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
            <span className="px-1.5 py-0.5 rounded bg-white border border-[#E6E4DD]">
              route: {runMeta.route || 'paper_qa'}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-white border border-[#E6E4DD]">
              stop: {runMeta.stop_reason || runMeta.status || '-'}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-white border border-[#E6E4DD]">
              steps: {runMeta.step_count ?? '-'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowRawJson((v) => !v)}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#E6E4DD] bg-white hover:bg-[#F1EFEA] text-[10.5px] text-[#57606A] cursor-pointer"
          >
            <Code2 className="w-3 h-3" />
            <span>{showRawJson ? '时间线视图' : 'Raw JSON'}</span>
          </button>
        </div>

        {showRawJson ? (
          <pre className="p-2 rounded bg-white border border-[#E6E4DD] font-mono text-[11px] max-h-44 overflow-y-auto whitespace-pre-wrap text-[#1F2328]">
            {JSON.stringify(trace, null, 2)}
          </pre>
        ) : trace.length === 0 ? (
          <div className="text-[11px] text-[#8C959F] py-1">本轮未调用检索工具。</div>
        ) : (
          <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
            {trace.map((item, idx) => {
              const toolName = String(item.tool || item.name || `step_${idx + 1}`);
              const summaryText =
                typeof item.summary === 'string' && item.summary.trim()
                  ? item.summary
                  : item.args
                    ? JSON.stringify(item.args)
                    : '';
              return (
                <div
                  key={`${toolName}-${idx}`}
                  className="flex items-start gap-2 px-2 py-1.5 rounded bg-white border border-[#E6E4DD]"
                >
                  <Wrench className="w-3 h-3 text-[#D97706] mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-medium text-[#1F2328] truncate">
                        {toolName}
                      </span>
                      {item.step !== undefined && (
                        <span className="font-mono text-[10px] text-[#8C959F] shrink-0">
                          #{item.step}
                        </span>
                      )}
                    </div>
                    {summaryText && (
                      <p className="mt-0.5 text-[11px] text-[#57606A] line-clamp-2 break-all">
                        {summaryText}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </details>
  );
}

export function RightChatPanel({
  width,
  paperId,
  paperParseStatus,
  paperIngestStatus,
  aiConfig,
  aiConfigLoaded = false,
  enablingAi = false,
  onOpenAiSettings,
  onEnablePaperAi,
  onReuploadPaper,
  activeAnnotation,
  activeThreadId,
  activeThreadTitle,
  activeThreadPinPage = null,
  pendingRegions,
  regionNotice = null,
  onClearRegionNotice,
  messages,
  latestRun,
  contextStatus = null,
  busy,
  compacting,
  focusInputTrigger,
  prefillInput = null,
  onNewThread,
  onRenameThread,
  onCompactThread,
  onPinActiveThread,
  onUnpinActiveThread,
  onRemovePendingRegion,
  onClearPendingRegionCrop,
  onClearAllPendingRegions,
  onSendQuestion,
  onRetryMessage,
  onJumpToRegion,
  onStopStreaming,
  onSaveAssistantNote,
  onOpenSaveToNote,
  onCitationClick,
  onPreviewImage,
}: RightChatPanelProps) {
  const [input, setInput] = useState('');
  const [chatFontScale, setChatFontScale] = useState<number>(() => readStoredChatFontScale());
  const [pendingImages, setPendingImages] = useState<PendingChatImage[]>([]);
  const [pendingQuote, setPendingQuote] = useState<string | null>(null);
  const [activeChatSelection, setActiveChatSelection] = useState<ChatSelectionState | null>(null);
  const [imageNotice, setImageNotice] = useState<string | null>(null);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [compressingImages, setCompressingImages] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [editingHeaderTitle, setEditingHeaderTitle] = useState(false);
  const [headerTitleDraft, setHeaderTitleDraft] = useState('');
  const [savingHeaderTitle, setSavingHeaderTitle] = useState(false);
  const [lastPrefillToken, setLastPrefillToken] = useState<number>(0);
  const [lastPaperId, setLastPaperId] = useState<string | null>(paperId);
  const sessionResetKey = `${paperId ?? ''}|${activeThreadId ?? ''}|${activeAnnotation?.annotation_id ?? ''}`;
  const [lastSessionResetKey, setLastSessionResetKey] = useState(sessionResetKey);
  const messagesWrapRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const imageNoticeTimerRef = useRef<number | null>(null);
  const selectionTimerRef = useRef<number | null>(null);
  const isAtBottomRef = useRef(true);

  if (lastPaperId !== paperId) {
    setLastPaperId(paperId);
    setPendingImages([]);
    setImageNotice(null);
    setIsDraggingImage(false);
    setShowScrollBottom(false);
    setMoreMenuOpen(false);
    setEditingHeaderTitle(false);
  }

  // 切论文、新建对话或切换会话/标签时自动重置引用追问与划词浮层。
  if (lastSessionResetKey !== sessionResetKey) {
    setLastSessionResetKey(sessionResetKey);
    setPendingQuote(null);
    setActiveChatSelection(null);
    setEditingHeaderTitle(false);
    setShowScrollBottom(false);
  }

  // 来自划词快译气泡的「转入右侧追问」预填文案（不清空当前对话）。
  if (prefillInput && prefillInput.token !== lastPrefillToken) {
    setLastPrefillToken(prefillInput.token);
    setInput(prefillInput.text);
  }

  useEffect(() => {
    return () => {
      if (imageNoticeTimerRef.current !== null) {
        window.clearTimeout(imageNoticeTimerRef.current);
      }
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current);
      }
    };
  }, []);

  const dismissChatSelection = useCallback((clearBrowserSelection = false) => {
    if (selectionTimerRef.current !== null) {
      window.clearTimeout(selectionTimerRef.current);
      selectionTimerRef.current = null;
    }
    setActiveChatSelection(null);
    if (clearBrowserSelection) {
      window.getSelection()?.removeAllRanges();
    }
  }, []);

  useEffect(() => {
    if (!activeChatSelection) return;
    const handleDocMouseDown = (e: MouseEvent) => {
      if (
        e.target instanceof Element &&
        e.target.closest('[data-chat-selection-popover]')
      ) {
        return;
      }
      dismissChatSelection(false);
    };
    const handleDocKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        dismissChatSelection(false);
      }
    };
    document.addEventListener('mousedown', handleDocMouseDown);
    document.addEventListener('keydown', handleDocKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleDocMouseDown);
      document.removeEventListener('keydown', handleDocKeyDown);
    };
  }, [activeChatSelection, dismissChatSelection]);

  const showImageNotice = (text: string) => {
    setImageNotice(text);
    if (imageNoticeTimerRef.current !== null) {
      window.clearTimeout(imageNoticeTimerRef.current);
    }
    imageNoticeTimerRef.current = window.setTimeout(() => {
      imageNoticeTimerRef.current = null;
      setImageNotice(null);
    }, 3600);
  };

  const normalizedParseStatus = (
    paperIngestStatus?.parseStatus ??
    paperParseStatus ??
    'READY'
  ).toUpperCase();
  const llmConfigured = aiConfigLoaded ? Boolean(aiConfig?.llm_configured) : true;
  const isMissingLlmKey = Boolean(paperId) && aiConfigLoaded && !llmConfigured;
  const isLocalOnly =
    Boolean(paperId) && !isMissingLlmKey && normalizedParseStatus === 'LOCAL_ONLY';
  const isIngesting =
    Boolean(paperId) &&
    !isMissingLlmKey &&
    (normalizedParseStatus === 'PROCESSING' || normalizedParseStatus === 'PENDING');
  const isParseFailed =
    Boolean(paperId) && !isMissingLlmKey && normalizedParseStatus === 'FAILED';
  const aiLocked = isMissingLlmKey || isLocalOnly || isIngesting || isParseFailed;
  const ingestProgress = Math.min(
    100,
    Math.max(0, Math.round(paperIngestStatus?.progress ?? 8))
  );
  const activeIngestIdx = resolveIngestStepIndex(paperIngestStatus?.stage);

  const hasPersonalMineru = Boolean(aiConfig?.mineru_configured);
  const mineruUsed = aiConfig?.platform_mineru_used ?? 0;
  const mineruLimit = Math.max(1, aiConfig?.platform_mineru_limit ?? 3);
  const mineruRemaining = Math.max(0, mineruLimit - mineruUsed);
  const canEnableAi = hasPersonalMineru || mineruRemaining > 0;

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [moreMenuOpen]);

  useEffect(() => {
    isAtBottomRef.current = true;
  }, [sessionResetKey]);

  useEffect(() => {
    if (pendingRegions.length > 0 || focusInputTrigger > 0) {
      inputRef.current?.focus();
    }
  }, [pendingRegions.length, focusInputTrigger]);

  // 智能防抢滚：仅当用户本来就停在底部（距底部 < 48px）时才跟随流式输出自动滚底。
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (isAtBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = listRef.current;
    if (!el) return;
    isAtBottomRef.current = true;
    setShowScrollBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const handleListScroll = useCallback(() => {
    dismissChatSelection(false);
    const el = listRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceToBottom < 48;
    isAtBottomRef.current = atBottom;
    setShowScrollBottom(!atBottom && el.scrollHeight > el.clientHeight + 80);
  }, [dismissChatSelection]);

  const addImageFiles = async (files: File[]) => {
    if (!files.length || !paperId || aiLocked) return;
    const availableSlots = MAX_CHAT_IMAGES - pendingImages.length;
    if (availableSlots <= 0) {
      showImageNotice(`最多支持上传 ${MAX_CHAT_IMAGES} 张图片。`);
      return;
    }

    const targets = files.slice(0, availableSlots);
    const overflow = files.length > availableSlots;
    setCompressingImages(true);
    try {
      const added: PendingChatImage[] = [];
      let firstError: string | null = null;
      for (let i = 0; i < targets.length; i += 1) {
        try {
          const compressed = await compressImageFile(targets[i], pendingImages.length + i + 1);
          added.push(compressed);
        } catch (err) {
          if (!firstError) {
            firstError = err instanceof Error ? err.message : '图片处理失败。';
          }
        }
      }
      if (added.length > 0) {
        setPendingImages((prev) => [...prev, ...added].slice(0, MAX_CHAT_IMAGES));
      }
      if (firstError) {
        showImageNotice(firstError);
      } else if (overflow) {
        showImageNotice(`单条消息最多支持 ${MAX_CHAT_IMAGES} 张图片，已保留前 ${MAX_CHAT_IMAGES} 张。`);
      }
    } finally {
      setCompressingImages(false);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items || !items.length) return;
    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      // 仅在剪贴板含图片时拦截默认粘贴，纯文本粘贴保持原样。
      e.preventDefault();
      void addImageFiles(imageFiles);
    }
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length > 0) {
      void addImageFiles(files);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!paperId || aiLocked) return;
    if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) {
      e.preventDefault();
      if (!isDraggingImage) setIsDraggingImage(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDraggingImage(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    setIsDraggingImage(false);
    if (!paperId || aiLocked) return;
    const droppedFiles = Array.from(e.dataTransfer?.files ?? []).filter((f) =>
      f.type.startsWith('image/')
    );
    if (droppedFiles.length > 0) {
      e.preventDefault();
      void addImageFiles(droppedFiles);
    }
  };

  const handleMessagesMouseUp = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (busy || !paperId || aiLocked) {
      dismissChatSelection(false);
      return;
    }
    if (
      e.target instanceof Element &&
      e.target.closest('button, a, summary, [data-chat-selection-popover]')
    ) {
      dismissChatSelection(false);
      return;
    }
    if (selectionTimerRef.current !== null) {
      window.clearTimeout(selectionTimerRef.current);
    }
    selectionTimerRef.current = window.setTimeout(() => {
      selectionTimerRef.current = null;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setActiveChatSelection(null);
        return;
      }
      const normalized = normalizeSelectedQuote(sel.toString());
      if (!normalized) {
        setActiveChatSelection(null);
        return;
      }
      const range = sel.getRangeAt(0);
      const startEl =
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement;
      const endEl =
        range.endContainer instanceof Element
          ? range.endContainer
          : range.endContainer.parentElement;
      const startBubble = startEl?.closest('[data-assistant-markdown] .markdown-body') ?? null;
      const endBubble = endEl?.closest('[data-assistant-markdown] .markdown-body') ?? null;
      // 仅允许同一条助手回答正文内划词弹出追问浮层，屏蔽用户消息、系统消息与跨气泡拖选。
      if (!startBubble || startBubble !== endBubble) {
        setActiveChatSelection(null);
        return;
      }
      const wrapEl = messagesWrapRef.current;
      if (!wrapEl) {
        setActiveChatSelection(null);
        return;
      }
      const clientRects = Array.from(range.getClientRects()).filter(
        (r) => r.width > 0 || r.height > 0
      );
      const rect = clientRects[0] ?? range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setActiveChatSelection(null);
        return;
      }
      const wrapRect = wrapEl.getBoundingClientRect();
      const halfPopoverW = 116;
      const rawLeft = rect.left + rect.width / 2 - wrapRect.left;
      const clampedLeft = Math.min(
        Math.max(halfPopoverW, wrapRect.width - halfPopoverW),
        Math.max(halfPopoverW, rawLeft)
      );
      const relTop = rect.top - wrapRect.top;
      const relBottom = rect.bottom - wrapRect.top;
      const placeBelow = relTop < 48;
      const clampedTop = placeBelow
        ? Math.min(Math.max(8, wrapRect.height - 44), Math.max(8, relBottom))
        : Math.min(Math.max(48, wrapRect.height - 8), Math.max(48, relTop));

      const msgWrapper = startBubble.closest('[data-assistant-markdown]');
      const rawIdx = msgWrapper?.getAttribute('data-msg-index');
      const parsedIdx = rawIdx != null ? Number.parseInt(rawIdx, 10) : NaN;

      setActiveChatSelection({
        text: normalized,
        left: clampedLeft,
        top: clampedTop,
        placeBelow,
        messageIndex: Number.isFinite(parsedIdx) ? parsedIdx : undefined,
      });
    }, 0);
  };

  const buildSaveToNoteDraft = useCallback(
    (msgIndex: number | undefined, incomingContent: string): SaveToNoteDraft => {
      const assistantMsg =
        msgIndex != null && msgIndex >= 0 && msgIndex < messages.length
          ? messages[msgIndex]
          : null;
      let prevUserMsg: ChatMessage | null = null;
      if (msgIndex != null && msgIndex > 0) {
        for (let i = msgIndex - 1; i >= 0; i -= 1) {
          if (messages[i]?.role === 'user') {
            prevUserMsg = messages[i];
            break;
          }
        }
      }
      const region =
        prevUserMsg?.regions_meta?.[0] ??
        prevUserMsg?.region_meta ??
        prevUserMsg?.region_badge ??
        null;
      const sourceThreadId = assistantMsg?.thread_id ?? activeThreadId ?? null;
      const sourceMessageId = assistantMsg?.message_id ?? null;
      return {
        incomingContent,
        questionContext: prevUserMsg?.content?.trim() || undefined,
        defaultRegion: region
          ? {
              pdf_page: region.pdf_page,
              bbox: region.bbox,
              selected_text: region.selected_text,
            }
          : null,
        sourceRef: sourceThreadId
          ? {
              thread_id: sourceThreadId,
              ...(sourceMessageId ? { message_id: sourceMessageId } : {}),
            }
          : null,
      };
    },
    [activeThreadId, messages]
  );

  const handleSaveSelectedQuoteToNote = () => {
    if (!activeChatSelection || !onOpenSaveToNote) return;
    const text = activeChatSelection.text;
    const msgIdx = activeChatSelection.messageIndex;
    dismissChatSelection(true);
    onOpenSaveToNote(buildSaveToNoteDraft(msgIdx, text));
  };

  const handleFollowupSelectedQuote = () => {
    if (!activeChatSelection) return;
    const quoted = activeChatSelection.text;
    dismissChatSelection(true);
    setPendingQuote(quoted);
    inputRef.current?.focus();
  };

  const sendWithOptionalQuote = (rawQuestion: string, images?: PendingChatImage[]) => {
    const trimmed = rawQuestion.trim();
    const composed = pendingQuote
      ? formatQuoteFollowupQuestion(pendingQuote, trimmed)
      : trimmed;
    setPendingQuote(null);
    // 用户主动发起新一轮提问时恢复自动跟滚。
    isAtBottomRef.current = true;
    setShowScrollBottom(false);
    onSendQuestion(composed, images);
  };

  const submit = () => {
    const trimmed = input.trim();
    if (
      (!trimmed &&
        pendingImages.length === 0 &&
        pendingRegions.length === 0 &&
        !pendingQuote) ||
      !paperId ||
      busy ||
      aiLocked ||
      compressingImages
    ) {
      return;
    }
    const attached = pendingImages.length > 0 ? pendingImages : undefined;
    setInput('');
    setPendingImages([]);
    setImageNotice(null);
    dismissChatSelection(false);
    sendWithOptionalQuote(trimmed, attached);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const resolvedHeaderTitle = activeThreadId
    ? activeThreadTitle?.trim() || '未命名对话'
    : '新对话';
  const visibleChatSelection =
    !busy && !aiLocked && paperId ? activeChatSelection : null;

  const startHeaderRename = () => {
    if (!activeThreadId || !onRenameThread || busy) return;
    setHeaderTitleDraft(resolvedHeaderTitle);
    setEditingHeaderTitle(true);
  };

  const commitHeaderRename = async () => {
    const trimmed = headerTitleDraft.trim();
    if (!activeThreadId || !onRenameThread || !trimmed || savingHeaderTitle) {
      setEditingHeaderTitle(false);
      return;
    }
    setSavingHeaderTitle(true);
    try {
      await onRenameThread(activeThreadId, trimmed);
      setEditingHeaderTitle(false);
    } catch {
      // keep editing state open on error
    } finally {
      setSavingHeaderTitle(false);
    }
  };

  const quickPrompts =
    pendingRegions.length > 0 || activeAnnotation
      ? REGION_QUICK_PROMPTS
      : FULL_PAPER_QUICK_PROMPTS;

  const updateChatFontScale = (next: number) => {
    setChatFontScale(next);
    try {
      localStorage.setItem(CHAT_FONT_SCALE_KEY, String(next));
    } catch {
      // ignore storage errors
    }
  };

  const handleChatFontStep = (delta: -1 | 1) => {
    const curIdx = CHAT_FONT_SCALE_STEPS.reduce(
      (best, val, idx) =>
        Math.abs(val - chatFontScale) < Math.abs(CHAT_FONT_SCALE_STEPS[best] - chatFontScale)
          ? idx
          : best,
      0
    );
    const nextIdx = Math.max(0, Math.min(CHAT_FONT_SCALE_STEPS.length - 1, curIdx + delta));
    updateChatFontScale(CHAT_FONT_SCALE_STEPS[nextIdx]);
  };

  return (
    <aside
      id="workbench-right-panel"
      style={{ width, '--chat-font-scale': chatFontScale } as CSSProperties}
      className="shrink-0 bg-white border-l border-[#E6E4DD] flex flex-col min-h-0"
    >
      {/* Header：精简为可内联重命名的会话标题 + 新建对话 + 更多菜单 */}
      <div className="h-11 px-3 border-b border-[#E6E4DD] flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0 flex-1 flex items-center gap-1.5">
          {editingHeaderTitle && activeThreadId ? (
            <input
              type="text"
              value={headerTitleDraft}
              onChange={(e) => setHeaderTitleDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitHeaderRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditingHeaderTitle(false);
                }
              }}
              onBlur={() => void commitHeaderRename()}
              maxLength={120}
              autoFocus
              className="w-full h-7 px-2 rounded-lg border border-[#D97706] bg-white focus:outline-none text-[12.5px] font-medium text-[#1F2328]"
            />
          ) : (
            <button
              type="button"
              disabled={!activeThreadId || !onRenameThread || busy}
              onClick={startHeaderRename}
              title={activeThreadId ? '点击重命名当前对话' : '新对话'}
              className={`min-w-0 max-w-full inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[12.5px] font-medium text-[#1F2328] transition-colors ${
                activeThreadId && onRenameThread
                  ? 'hover:bg-[#F5F3EE] cursor-pointer'
                  : 'cursor-default'
              }`}
            >
              <span className="truncate">{resolvedHeaderTitle}</span>
              {activeThreadId && onRenameThread && (
                <Pencil className="w-3 h-3 text-[#8C959F] shrink-0 opacity-60" />
              )}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={busy || aiLocked}
            onClick={() => {
              setPendingQuote(null);
              dismissChatSelection(true);
              onNewThread();
            }}
            title="新建对话"
            className="ios-press h-7 px-2 rounded-lg border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] disabled:opacity-45 text-[11.5px] text-[#1F2328] inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新对话</span>
          </button>

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="更多选项"
              aria-label="更多选项"
              className="ios-press h-7 w-7 rounded-lg border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] text-[#57606A] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer transition-colors"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {moreMenuOpen && (
              <div className="ios-popover-enter absolute right-0 top-full mt-1.5 z-40 w-48 rounded-xl border border-[#E6E4DD] bg-white shadow-[0_10px_28px_rgba(28,25,23,0.14)] p-1.5 space-y-1">
                <button
                  type="button"
                  disabled={!activeThreadId || busy || compacting || aiLocked}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onCompactThread();
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[#F5F3EE] disabled:opacity-45 text-[12px] text-[#1F2328] flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed transition-colors"
                >
                  {compacting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97706]" />
                  ) : (
                    <Layers className="w-3.5 h-3.5 text-[#57606A]" />
                  )}
                  <span>压缩上下文</span>
                </button>

                {activeThreadId && (onPinActiveThread || onUnpinActiveThread) && (
                  <>
                    {onPinActiveThread && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          onPinActiveThread();
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[#CCFBF1]/60 disabled:opacity-45 text-[12px] text-[#0F766E] flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed transition-colors"
                      >
                        <Pin className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {activeThreadPinPage && activeThreadPinPage >= 1
                            ? `移动对话图钉 (P.${activeThreadPinPage})`
                            : '将对话钉到 PDF'}
                        </span>
                      </button>
                    )}
                    {activeThreadPinPage && activeThreadPinPage >= 1 && onUnpinActiveThread && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          onUnpinActiveThread();
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg hover:bg-[#FEF2F2] disabled:opacity-45 text-[12px] text-[#DC2626] flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed transition-colors"
                      >
                        <PinOff className="w-3.5 h-3.5 shrink-0" />
                        <span>取下对话图钉</span>
                      </button>
                    )}
                  </>
                )}

                <div className="h-px bg-[#E6E4DD] mx-1" />

                <div className="px-2.5 py-1 flex items-center justify-between gap-2">
                  <span className="text-[11.5px] text-[#57606A]">问答字号</span>
                  <div
                    className="inline-flex items-center rounded-lg border border-[#E6E4DD] bg-[#FAF9F6] overflow-hidden"
                    role="group"
                    aria-label="调整 AI 问答字号"
                  >
                    <button
                      type="button"
                      disabled={chatFontScale <= CHAT_FONT_SCALE_STEPS[0]}
                      onClick={() => handleChatFontStep(-1)}
                      title="缩小 AI 问答字号"
                      className="h-6 px-1.5 hover:bg-[#F5F3EE] disabled:opacity-35 text-[11px] font-medium text-[#57606A] hover:text-[#1F2328] cursor-pointer disabled:cursor-not-allowed"
                    >
                      A-
                    </button>
                    <button
                      type="button"
                      onClick={() => updateChatFontScale(DEFAULT_CHAT_FONT_SCALE)}
                      title="点击恢复默认字号"
                      className="h-6 px-1.5 border-x border-[#E6E4DD] hover:bg-[#F5F3EE] text-[10.5px] font-mono tabular-nums text-[#57606A] hover:text-[#1F2328] cursor-pointer"
                    >
                      {Math.round(chatFontScale * 100)}%
                    </button>
                    <button
                      type="button"
                      disabled={
                        chatFontScale >=
                        CHAT_FONT_SCALE_STEPS[CHAT_FONT_SCALE_STEPS.length - 1]
                      }
                      onClick={() => handleChatFontStep(1)}
                      title="放大 AI 问答字号"
                      className="h-6 px-1.5 hover:bg-[#F5F3EE] disabled:opacity-35 text-[11px] font-medium text-[#57606A] hover:text-[#1F2328] cursor-pointer disabled:cursor-not-allowed"
                    >
                      A+
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Messages */}
      <div ref={messagesWrapRef} className="relative flex-1 min-h-0 flex flex-col">
        {visibleChatSelection && (
          <ChatSelectionPopover
            selection={visibleChatSelection}
            onFollowup={handleFollowupSelectedQuote}
            onSaveToNote={onOpenSaveToNote ? handleSaveSelectedQuoteToNote : undefined}
            onDismiss={() => dismissChatSelection(false)}
          />
        )}
        <div
          ref={listRef}
          onScroll={handleListScroll}
          onMouseUp={handleMessagesMouseUp}
          className="flex-1 overflow-y-auto p-3.5 space-y-3 bg-[#F8F7F4]"
        >
        {isMissingLlmKey ? (
          <div className="ios-card mt-3 p-4 space-y-3.5 border-[#FDE68A]">
            <div className="flex items-start gap-2.5">
              <div className="w-8.5 h-8.5 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0">
                <KeyRound className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="text-[13.5px] font-semibold text-[#1F2328] leading-snug">
                  配置 API Key 解锁 AI 学术助手
                </h3>
                <p className="text-[12px] text-[#57606A] leading-relaxed">
                  填写个人 OpenAI 兼容多模态密钥（支持百炼 / Command Code / DeepSeek / 硅基流动），即时解锁：
                </p>
              </div>
            </div>

            <ul className="space-y-1.5 text-[12px] text-[#57606A] bg-[#FAF9F6] border border-[#E6E4DD] rounded-xl p-3">
              <li className="flex items-center gap-2">
                <Check className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                <span>划词问 AI、保留专业术语的一键中文翻译</span>
              </li>
              <li className="flex items-center gap-2">
                <Check className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                <span>框选论文图表 / 公式与多模态跨页问答</span>
              </li>
              <li className="flex items-center gap-2">
                <Check className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                <span>[E1] / [R1] 证据引用溯源与原文高亮定位</span>
              </li>
            </ul>

            <button
              type="button"
              onClick={() => onOpenAiSettings?.()}
              className="ios-press w-full h-9.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>立即配置 API Key</span>
            </button>

            <p className="text-[11px] text-[#8C959F] leading-relaxed text-center">
              划词 5 色荧光高亮、添加文字框批注与页内搜索当前可免费使用
            </p>
          </div>
        ) : isLocalOnly ? (
          <div className="ios-card mt-3 p-4 space-y-3.5 border-[#FDE68A]">
            <div className="flex items-start gap-2.5">
              <div className="w-8.5 h-8.5 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#D97706] shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="text-[13.5px] font-semibold text-[#1F2328] leading-snug">
                  启用 AI 解析与索引
                </h3>
                <p className="text-[12px] text-[#57606A] leading-relaxed">
                  当前论文处于「仅阅读」模式，启用后台版面解析与向量索引后即可解锁智能问答与引用定位。
                </p>
              </div>
            </div>

            {canEnableAi ? (
              <>
                <div className="px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] flex items-center justify-between text-[11.5px]">
                  <span className="text-[#57606A]">解析额度状态</span>
                  {hasPersonalMineru ? (
                    <span className="text-[#2E9E5B] font-medium">
                      已配置个人 MinerU Token
                    </span>
                  ) : (
                    <span className="text-[#B45309] font-medium font-mono tabular-nums">
                      平台免费剩余 {mineruRemaining} / {mineruLimit} 篇
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={enablingAi}
                  onClick={() => onEnablePaperAi?.()}
                  className="ios-press w-full h-9.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-55 text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                >
                  {enablingAi ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>{enablingAi ? '正在启动后台解析…' : '立即启用 AI 解析'}</span>
                </button>
              </>
            ) : (
              <>
                <div className="px-3 py-2.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-[12px] text-[#92400E] leading-relaxed">
                  3 篇平台免费新解析额度已用完，填写个人 MinerU Token（官网每日免费 5000 页）即可继续启用 AI 解析。
                </div>

                <button
                  type="button"
                  onClick={() =>
                    onOpenAiSettings?.('填写个人 MinerU API Token 后，即可继续解析新论文。')
                  }
                  className="ios-press w-full h-9.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>去填写 MinerU Token</span>
                </button>
              </>
            )}
          </div>
        ) : isIngesting ? (
          <div className="ios-card mt-3 p-4 space-y-3.5 border-[#FDE68A]">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#D97706] shrink-0">
                <Sparkles className="w-4 h-4 animate-pulse" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-[13.5px] font-semibold text-[#1F2328] leading-snug">
                  左侧 PDF 已可流畅阅读，AI 正在后台解析…
                </h3>
                <div className="mt-2 flex items-center gap-2">
                  <div className="flex-1 h-2 rounded-full bg-[#EFECE5] overflow-hidden">
                    <div
                      style={{ width: `${ingestProgress}%` }}
                      className="h-full rounded-full bg-[#D97706] transition-all duration-300"
                    />
                  </div>
                  <span className="text-[12px] font-mono font-semibold tabular-nums text-[#B45309] shrink-0">
                    {ingestProgress}%
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-2 pt-1">
              {INGEST_STEPS.map((step, sIdx) => {
                const done = sIdx < activeIngestIdx;
                const current = sIdx === activeIngestIdx;
                return (
                  <div
                    key={step.key}
                    className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border text-[12px] transition-colors ${
                      current
                        ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E] font-medium'
                        : done
                          ? 'bg-[#ECFDF5]/70 border-[#A7F3D0] text-[#047857]'
                          : 'bg-[#FAF9F6] border-[#E6E4DD] text-[#8C959F]'
                    }`}
                  >
                    <span className="w-4.5 h-4.5 rounded-full flex items-center justify-center shrink-0">
                      {done ? (
                        <Check className="w-3.5 h-3.5 text-[#2E9E5B]" />
                      ) : current ? (
                        <Loader2 className="w-3.5 h-3.5 text-[#D97706] animate-spin" />
                      ) : (
                        <span className="w-2 h-2 rounded-full bg-[#D1D5DB]" />
                      )}
                    </span>
                    <span className="truncate">{step.label}</span>
                  </div>
                );
              })}
            </div>

            <p className="text-[11.5px] text-[#57606A] leading-relaxed bg-[#FAF9F6] border border-[#E6E4DD] rounded-xl px-3 py-2.5">
              你可以先自由阅读、荧光高亮、添加文字框或 <kbd className="font-mono text-[11px]">Ctrl+F</kbd> 搜索，解析完成后将自动解锁 AI 提问与引用定位。
            </p>
          </div>
        ) : isParseFailed ? (
          <div className="ios-card mt-3 p-4 space-y-3 border-[#FECACA] bg-[#FEF2F2]/60">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-center text-[#DC2626] shrink-0">
                <AlertCircle className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="text-[13.5px] font-semibold text-[#991B1B]">
                  后台 AI 解析失败
                </h3>
                <p className="text-[12px] text-[#B91C1C] leading-relaxed break-words">
                  {paperIngestStatus?.errorMessage || 'PDF 解析或索引构建未能完成，请尝试重新上传。'}
                </p>
              </div>
            </div>
            {onReuploadPaper && (
              <button
                type="button"
                onClick={onReuploadPaper}
                className="ios-press w-full h-9 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
              >
                <FileUp className="w-3.5 h-3.5" />
                <span>重新上传解析</span>
              </button>
            )}
          </div>
        ) : !messages.length ? (
          <div className="ios-card mt-3 p-4 space-y-3">
            <div className="chat-empty-state-title flex items-center gap-2 font-medium text-[#1F2328]">
              <Sparkles className="w-4 h-4 text-[#D97706] shrink-0" />
              <span>
                {pendingRegions.length >= 2
                  ? `已锚定 ${pendingRegions.length} 处选区，点击快捷提问或输入对比问题`
                  : pendingRegions.length === 1
                    ? `已锚定第 ${pendingRegions[0].pdf_page} 页选区，点击快捷提问或自由输入`
                    : '针对当前论文提问，或划词 / 框选页面图表精读'}
              </span>
            </div>
            <div className="space-y-1.5">
              {quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={!paperId || busy}
                  onClick={() => onSendQuestion(prompt)}
                  className="chat-empty-state-prompt ios-press w-full text-left px-3 py-2 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#FFFBEB] hover:border-[#F59E0B]/70 text-[#57606A] hover:text-[#1F2328] transition-colors cursor-pointer disabled:opacity-50"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg, idx) => {
            if (msg.role === 'system') {
              return (
                <div
                  key={msg.message_id ?? `sys-${idx}`}
                  className="ios-msg-enter px-3 py-2.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[12px]"
                >
                  <MarkdownContent content={msg.content} className="markdown-body-system" />
                </div>
              );
            }

            if (msg.role === 'user') {
              const userImages = msg.user_images ?? [];
              const regionChips =
                msg.regions_meta && msg.regions_meta.length > 0
                  ? msg.regions_meta
                  : msg.region_badges && msg.region_badges.length > 0
                    ? msg.region_badges
                    : msg.region_meta
                      ? [msg.region_meta]
                      : msg.region_badge
                        ? [msg.region_badge]
                        : [];
              const multiCropItems = msg.region_crops?.items ?? [];
              return (
                <div
                  key={msg.message_id ?? `usr-${idx}`}
                  className="group/usr relative ml-auto max-w-[88%] flex flex-col items-end gap-1"
                >
                  <div className="chat-message-user ios-msg-enter w-full px-3.5 py-2.5 rounded-2xl border border-[#F59E0B]/30 bg-[#FFFBEB] text-[#1F2328] shadow-2xs space-y-2">
                    {regionChips.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {regionChips.map((chip, chipIdx) => {
                          const chipNumber = chip.region_index ?? chipIdx + 1;
                          const chipExcerpt = chip.selected_text
                            ? chip.selected_text.length > (regionChips.length >= 2 ? 14 : 26)
                              ? `${chip.selected_text.slice(0, regionChips.length >= 2 ? 14 : 26)}…`
                              : chip.selected_text
                            : '';
                          return (
                            <button
                              key={`rchip-${chipIdx}-${chip.pdf_page}`}
                              type="button"
                              onClick={() => onJumpToRegion?.(chip.pdf_page, chip.bbox)}
                              title={`点击回跳并高亮第 ${chip.pdf_page} 页选区${chip.selected_text ? `：${chip.selected_text}` : ''}`}
                              className="ios-press max-w-full inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#FEF3C7] hover:bg-[#FDE68A] border border-[#FDE68A] text-[10.5px] text-[#92400E] cursor-pointer transition-colors"
                            >
                              <MapPin className="w-3 h-3 shrink-0" />
                              <span className="font-mono tabular-nums shrink-0">
                                {regionChips.length >= 2
                                  ? `#${chipNumber} p.${chip.pdf_page}`
                                  : `p.${chip.pdf_page} 选区`}
                              </span>
                              {chipExcerpt && (
                                <span className="truncate opacity-85">· “{chipExcerpt}”</span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {multiCropItems.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {multiCropItems.map((crop, cropIdx) => {
                          const ridx = crop.region_index ?? cropIdx + 1;
                          const label = `选区 #${ridx}`;
                          const caption = crop.name || label;
                          if (crop.url) {
                            return (
                              <AuthCropImage
                                key={`${crop.url}-${ridx}`}
                                url={crop.url}
                                alt={label}
                                caption={caption}
                                onPreview={onPreviewImage}
                              />
                            );
                          }
                          if (crop.previewUrl) {
                            return (
                              <button
                                key={`crop-item-preview-${ridx}-${cropIdx}`}
                                type="button"
                                onClick={() => onPreviewImage(crop.previewUrl as string, caption)}
                                title={`点击放大查看 ${label} 局部裁图`}
                                className="flex flex-col items-center gap-1 p-1 border border-[#FDE68A] rounded-md bg-[#FFFBEB] hover:border-[#D97706] transition-colors cursor-pointer"
                              >
                                <div className="w-[74px] h-[54px] rounded overflow-hidden bg-white flex items-center justify-center">
                                  <img
                                    src={crop.previewUrl}
                                    alt={caption}
                                    className="w-full h-full object-contain"
                                  />
                                </div>
                                <span className="text-[10px] font-medium text-[#92400E]">
                                  {label}
                                </span>
                              </button>
                            );
                          }
                          return null;
                        })}
                      </div>
                    ) : (
                      (msg.region_crops?.focus || msg.region_crops?.context) && (
                        <div className="flex flex-wrap gap-1.5">
                          {(['focus', 'context'] as const).map((slotKey) => {
                            const crop = msg.region_crops?.[slotKey];
                            if (!crop) return null;
                            const label = slotKey === 'focus' ? '局部选区' : '整图参考';
                            const caption = crop.name || label;
                            if (crop.url) {
                              return (
                                <AuthCropImage
                                  key={`${crop.url}-${slotKey}`}
                                  url={crop.url}
                                  alt={label}
                                  caption={caption}
                                  onPreview={onPreviewImage}
                                />
                              );
                            }
                            if (crop.previewUrl) {
                              return (
                                <button
                                  key={`crop-preview-${slotKey}`}
                                  type="button"
                                  onClick={() => onPreviewImage(crop.previewUrl as string, caption)}
                                  title="点击放大查看局部裁图"
                                  className="flex flex-col items-center gap-1 p-1 border border-[#FDE68A] rounded-md bg-[#FFFBEB] hover:border-[#D97706] transition-colors cursor-pointer"
                                >
                                  <div className="w-[74px] h-[54px] rounded overflow-hidden bg-white flex items-center justify-center">
                                    <img
                                      src={crop.previewUrl}
                                      alt={caption}
                                      className="w-full h-full object-contain"
                                    />
                                  </div>
                                  <span className="text-[10px] font-medium text-[#92400E]">
                                    {label}
                                  </span>
                                </button>
                              );
                            }
                            return null;
                          })}
                        </div>
                      )
                    )}
                  {userImages.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {userImages.map((img, imgIdx) => {
                        const caption = img.name || `截图 ${imgIdx + 1}`;
                        if (img.url) {
                          return (
                            <AuthCropImage
                              key={`${img.url}-${imgIdx}`}
                              url={img.url}
                              alt={`图 ${imgIdx + 1}`}
                              caption={caption}
                              onPreview={onPreviewImage}
                            />
                          );
                        }
                        if (img.previewUrl) {
                          return (
                            <button
                              key={`preview-${imgIdx}`}
                              type="button"
                              onClick={() => onPreviewImage(img.previewUrl as string, caption)}
                              title="点击查看大图"
                              className="flex flex-col items-center gap-1 p-1 border border-[#E6E4DD] rounded-md bg-[#FAF9F6] hover:border-[#D97706] transition-colors cursor-pointer"
                            >
                              <div className="w-[74px] h-[54px] rounded overflow-hidden bg-[#F1EFEA] flex items-center justify-center">
                                <img
                                  src={img.previewUrl}
                                  alt={caption}
                                  className="w-full h-full object-cover"
                                />
                              </div>
                              <span className="text-[10.5px] font-mono text-[#57606A]">
                                {`图 ${imgIdx + 1}`}
                              </span>
                            </button>
                          );
                        }
                        return null;
                      })}
                    </div>
                  )}
                  <div className="whitespace-pre-wrap leading-relaxed">{msg.content}</div>
                  </div>
                </div>
              );
            }

            const isLastAssistant = idx === messages.length - 1;
            const runMeta = msg.runMeta ?? msg._runMeta ?? (isLastAssistant ? latestRun : null);
            const sentImages = runMeta?.sent_images ?? [];
            const usage = runMeta?.usage;
            const promptTokens = Number(usage?.prompt_tokens ?? 0);
            const completionTokens = Number(usage?.completion_tokens ?? 0);
            const cachedTokens = Number(usage?.cached_tokens ?? 0);
            const cacheRate =
              usage?.cache_hit_rate != null
                ? usage.cache_hit_rate
                : promptTokens > 0
                  ? Math.round((cachedTokens / promptTokens) * 1000) / 10
                  : 0;
            const activeStepIdx = resolveStageIndex(msg.statusStage);

            return (
              <div
                key={msg.message_id ?? `ast-${idx}`}
                className="ios-msg-enter px-3.5 py-3 rounded-2xl border border-[#E6E4DD] bg-white text-[13px] text-[#1F2328] shadow-[0_2px_8px_rgba(28,25,23,0.03)]"
              >
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-[11px] font-semibold tracking-wide text-[#8C959F]">
                    AI 工作台
                  </span>
                  {msg.isStreaming ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFFBEB] border border-[#FDE68A] text-[#B45309] text-[10.5px] font-medium">
                      <Loader2 className="w-3 h-3 animate-spin text-[#D97706]" />
                      <span>{getStageBadgeText(msg.statusStage)}</span>
                    </span>
                  ) : msg.content.trim() ? (
                    <div className="flex items-center gap-1 shrink-0">
                      {!msg.isError && (
                        onOpenSaveToNote ? (
                          <button
                            type="button"
                            onClick={() => onOpenSaveToNote(buildSaveToNoteDraft(idx, msg.content))}
                            title="沉淀到 MySQL 精读笔记（新建 / 追加 / AI 梳理）"
                            className="h-6 px-1.5 rounded border border-transparent hover:border-[#FDE68A] hover:bg-[#FFFBEB] text-[11px] text-[#8C959F] hover:text-[#B45309] inline-flex items-center gap-1 cursor-pointer transition-colors"
                          >
                            <BookmarkPlus className="w-3 h-3" />
                            <span>存为笔记</span>
                          </button>
                        ) : (
                          activeAnnotation &&
                          onSaveAssistantNote && (
                            <SaveToNoteButton
                              key={`${activeAnnotation.annotation_id}-${msg.message_id ?? idx}`}
                              annotation={activeAnnotation}
                              content={msg.content}
                              onSaveAssistantNote={onSaveAssistantNote}
                            />
                          )
                        )
                      )}
                      <CopyMarkdownButton markdown={msg.content} />
                    </div>
                  ) : null}
                </div>

                {/* 4-Stage SSE Pipeline Stepper */}
                {msg.isStreaming && !msg.content && (
                  <div className="mb-2.5 p-2.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-2">
                    <div className="flex items-center justify-between gap-1">
                      {PIPELINE_STEPS.map((step, sIdx) => {
                        const done = sIdx < activeStepIdx;
                        const current = sIdx === activeStepIdx;
                        return (
                          <div key={step.key} className="flex items-center gap-1 flex-1 min-w-0">
                            <span
                              className={`w-4 h-4 rounded-full flex items-center justify-center text-[9.5px] shrink-0 ${
                                done
                                  ? 'bg-[#2E9E5B] text-white'
                                  : current
                                    ? 'bg-[#D97706] text-white'
                                    : 'bg-[#E5E7EB] text-[#8C959F]'
                              }`}
                            >
                              {done ? (
                                <Check className="w-2.5 h-2.5" />
                              ) : current ? (
                                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                              ) : (
                                sIdx + 1
                              )}
                            </span>
                            <span
                              className={`text-[11px] truncate ${
                                current
                                  ? 'text-[#1F2328] font-medium'
                                  : done
                                    ? 'text-[#047857]'
                                    : 'text-[#8C959F]'
                              }`}
                            >
                              {step.label}
                            </span>
                            {sIdx < PIPELINE_STEPS.length - 1 && (
                              <span
                                className={`h-px flex-1 ${
                                  done ? 'bg-[#A7F3D0]' : 'bg-[#E5E7EB]'
                                }`}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {msg.statusMessage && (
                      <div className="text-[11.5px] text-[#57606A]">
                        {msg.statusMessage}
                      </div>
                    )}
                  </div>
                )}

                {msg.content && (
                  <div data-assistant-markdown data-msg-index={idx}>
                    <MarkdownContent
                      content={msg.content}
                      citationTargets={msg.citation_targets}
                      onCitationClick={onCitationClick}
                    />
                  </div>
                )}

                {/* Sent crop thumbnails (fetched with JWT -> Blob URL) */}
                {sentImages.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-[#E6E4DD] flex flex-wrap gap-2">
                    {sentImages.map((img, imgIdx) => {
                      if (!img.url) return null;
                      const cid = img.citation_id || '图';
                      const pages = (img.pdf_pages ?? []).join(',');
                      const label = `[${cid}] p.${pages || '-'}`;
                      const caption = `[${cid}] ${img.kind || ''} · 第 ${pages || '-'} 页`;
                      return (
                        <AuthCropImage
                          key={`${img.url}-${imgIdx}`}
                          url={img.url}
                          alt={label}
                          caption={caption}
                          onPreview={onPreviewImage}
                        />
                      );
                    })}
                  </div>
                )}

                {runMeta && !msg.isStreaming && (
                  <TraceInspector
                    runMeta={runMeta}
                    promptTokens={promptTokens}
                    completionTokens={completionTokens}
                    cachedTokens={cachedTokens}
                    cacheRate={cacheRate}
                  />
                )}

                {msg.isError && msg.retryContext && onRetryMessage && !busy && !aiLocked && (
                  <div className="mt-2.5 pt-2 border-t border-[#E6E4DD] flex items-center justify-end">
                    <button
                      type="button"
                      onClick={() => onRetryMessage(msg.retryContext!)}
                      className="ios-press h-7 px-2.5 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7] text-[#B45309] text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>重试</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
        </div>

        {/* 悬浮「回到底部」按钮（用户主动上滚回看时显示） */}
        {showScrollBottom && (
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            className="ios-press ios-popover-enter absolute bottom-3 left-1/2 -translate-x-1/2 z-20 h-7.5 px-3 rounded-full bg-white/95 border border-[#E6E4DD] shadow-[0_6px_18px_rgba(28,25,23,0.12)] hover:border-[#D97706] text-[11.5px] font-medium text-[#1F2328] inline-flex items-center gap-1 cursor-pointer backdrop-blur-xs"
          >
            <ArrowDown className="w-3 h-3 text-[#D97706]" />
            <span>回到底部</span>
          </button>
        )}
      </div>

      {/* Unified Composer */}
      <div className="p-3 bg-white border-t border-[#E6E4DD] shrink-0 space-y-2">
        {/* Compact quick chips when regions are selected while chat already has messages */}
        {pendingRegions.length > 0 && messages.length > 0 && !busy && !aiLocked && (
          <div className="flex flex-wrap gap-1.5">
            {REGION_QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => sendWithOptionalQuote(prompt)}
                className="px-2.5 py-1 rounded-full border border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7] text-[11px] font-medium text-[#92400E] cursor-pointer transition-colors"
              >
                {prompt}
              </button>
            ))}
          </div>
        )}

        {regionNotice && (
          <div className="px-2.5 py-1.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] text-[11.5px] flex items-center justify-between gap-2">
            <span>{regionNotice}</span>
            {onClearRegionNotice && (
              <button
                type="button"
                onClick={onClearRegionNotice}
                className="p-0.5 rounded hover:bg-[#FEF3C7] cursor-pointer shrink-0"
                aria-label="关闭选区提示"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {imageNotice && (
          <div className="px-2.5 py-1.5 rounded-xl border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] text-[11.5px] flex items-center justify-between gap-2">
            <span>{imageNotice}</span>
            <button
              type="button"
              onClick={() => setImageNotice(null)}
              className="p-0.5 rounded hover:bg-[#FEE2E2] cursor-pointer shrink-0"
              aria-label="关闭提示"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`rounded-2xl border bg-[#FAF9F6] focus-within:bg-white focus-within:border-[#D97706] focus-within:ring-4 focus-within:ring-[#D97706]/15 transition-all overflow-hidden ${
            isDraggingImage
              ? 'border-dashed border-[#D97706] bg-[#FFFBEB]'
              : 'border-[#D1D5DB]'
          }`}
        >
          {pendingRegions.length === 1 && (
            <div className="px-3 py-1.5 bg-[#FEF3C7] border-b border-[#FDE68A] text-[#92400E] text-[11.5px] flex items-center justify-between gap-2">
              {pendingRegions[0].crop_focus && (
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      onPreviewImage(
                        pendingRegions[0].crop_focus!.dataUrl,
                        `第 ${pendingRegions[0].pdf_page} 页局部裁图`
                      )
                    }
                    title="点击放大预览将发送的局部高清裁图"
                    className="block w-12 h-10 rounded-md overflow-hidden border border-[#F59E0B]/50 bg-white cursor-pointer"
                  >
                    <img
                      src={pendingRegions[0].crop_focus.dataUrl}
                      alt={pendingRegions[0].crop_focus.name}
                      className="w-full h-full object-contain"
                    />
                  </button>
                  {onClearPendingRegionCrop && (
                    <button
                      type="button"
                      onClick={() => onClearPendingRegionCrop(0)}
                      title="仅移除局部裁图（保留纯选区坐标）"
                      aria-label="仅移除局部裁图"
                      className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-[#1C1917] text-white flex items-center justify-center shadow-xs hover:bg-[#DC2626] transition-colors cursor-pointer"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={() =>
                  onJumpToRegion?.(pendingRegions[0].pdf_page, pendingRegions[0].bbox)
                }
                title="点击定位到 PDF 对应页选区（再次框选可自动追加）"
                className="min-w-0 flex-1 text-left cursor-pointer"
              >
                <div className="font-medium font-mono tabular-nums truncate">
                  <span className="inline-flex items-center px-1 py-0 mr-1 rounded bg-[#B45309] text-white text-[10px] font-semibold">
                    #1
                  </span>
                  {activeThreadId ? '追问选区 · ' : '已选'}第 {pendingRegions[0].pdf_page} 页 [
                  {pendingRegions[0].bbox.map((v) => Math.round(v)).join(', ')}]
                </div>
                {pendingRegions[0].crop_focus && (
                  <div className="text-[10.5px] text-[#B45309] truncate">
                    已附局部高清裁图（点 × 可仅留坐标 · 再框选可追加）
                  </div>
                )}
                {pendingRegions[0].selected_text && (
                  <div className="text-[11px] text-[#B45309] truncate">
                    “{pendingRegions[0].selected_text}”
                  </div>
                )}
              </button>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onRemovePendingRegion(0)}
                  title="清除选区"
                  aria-label="清除选区"
                  className="p-0.5 rounded hover:bg-[#FDE68A] text-[#92400E] cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {pendingRegions.length >= 2 && (
            <div className="px-2.5 py-2 bg-[#FEF3C7]/90 border-b border-[#FDE68A] text-[#92400E] space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium">
                  已选 <span className="font-mono tabular-nums">{pendingRegions.length}/4</span> 个选区（点击芯片定位 PDF）
                </span>
                <button
                  type="button"
                  onClick={onClearAllPendingRegions}
                  className="px-1.5 py-0.5 rounded hover:bg-[#FDE68A] text-[10.5px] font-medium text-[#92400E] cursor-pointer transition-colors"
                >
                  清空
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {pendingRegions.map((region, idx) => {
                  const excerptRaw = (region.selected_text ?? '').trim();
                  const chipLabel = excerptRaw
                    ? excerptRaw.length > 14
                      ? `${excerptRaw.slice(0, 14)}…`
                      : excerptRaw
                    : '图表/公式选区';
                  return (
                    <div
                      key={region.id ?? `pr-chip-${idx}-${region.pdf_page}`}
                      className="inline-flex items-center gap-1.5 pl-1.5 pr-1 py-1 rounded-lg bg-white/90 border border-[#F59E0B]/45 max-w-full shadow-2xs"
                    >
                      {region.crop_focus && (
                        <div className="relative shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              onPreviewImage(
                                region.crop_focus!.dataUrl,
                                `选区 #${idx + 1} · 第 ${region.pdf_page} 页局部裁图`
                              )
                            }
                            title="点击放大预览局部裁图"
                            className="block w-8 h-7 rounded overflow-hidden border border-[#FDE68A] bg-white cursor-pointer"
                          >
                            <img
                              src={region.crop_focus.dataUrl}
                              alt={region.crop_focus.name}
                              className="w-full h-full object-contain"
                            />
                          </button>
                          {onClearPendingRegionCrop && (
                            <button
                              type="button"
                              onClick={() => onClearPendingRegionCrop(idx)}
                              title="仅移除此选区的裁图（保留坐标）"
                              aria-label={`仅移除选区 #${idx + 1} 的裁图`}
                              className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-[#1C1917] text-white flex items-center justify-center hover:bg-[#DC2626] transition-colors cursor-pointer"
                            >
                              <X className="w-2 h-2" />
                            </button>
                          )}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => onJumpToRegion?.(region.pdf_page, region.bbox)}
                        title={`定位到第 ${region.pdf_page} 页选区 #${idx + 1}${excerptRaw ? `：${excerptRaw}` : ''}`}
                        className="inline-flex items-center gap-1 min-w-0 text-left text-[11px] cursor-pointer"
                      >
                        <span className="px-1 py-0 rounded bg-[#B45309] text-white font-mono text-[9.5px] font-semibold shrink-0">
                          #{idx + 1}
                        </span>
                        <span className="font-mono tabular-nums text-[10.5px] font-medium shrink-0">
                          p.{region.pdf_page}
                        </span>
                        <span className="truncate max-w-[96px] text-[#B45309]">
                          {chipLabel}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemovePendingRegion(idx)}
                        title={`移除选区 #${idx + 1}`}
                        aria-label={`移除选区 #${idx + 1}`}
                        className="p-0.5 rounded hover:bg-[#FEF3C7] text-[#92400E] cursor-pointer shrink-0"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {pendingQuote && (
            <div className="px-3 py-1.5 bg-[#F5F3EE] border-b border-[#E6E4DD] border-l-2 border-l-[var(--amber-accent)] text-[11.5px] flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="text-[10.5px] font-medium text-[#B45309] inline-flex items-center gap-1">
                  <MessageSquareQuote className="w-3 h-3 shrink-0" />
                  <span>引用 AI 回复追问</span>
                </div>
                <div className="text-[11px] text-[#57606A] line-clamp-2 whitespace-pre-wrap break-words">
                  {pendingQuote}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingQuote(null)}
                title="清除引用"
                aria-label="清除引用"
                className="p-0.5 rounded hover:bg-[#E5E7EB] text-[#8C959F] hover:text-[#1F2328] cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {(pendingImages.length > 0 || compressingImages) && (
            <div className="px-2.5 pt-2 pb-1 flex flex-wrap items-center gap-2 border-b border-[#E6E4DD]">
              {pendingImages.map((img) => (
                <div
                  key={img.id}
                  className="relative group/thumb p-0.5 rounded-lg border border-[#E6E4DD] bg-white"
                >
                  <button
                    type="button"
                    onClick={() => onPreviewImage(img.dataUrl, img.name)}
                    title={`点击放大预览：${img.name}`}
                    className="block w-14 h-12 rounded-md overflow-hidden bg-[#F1EFEA] cursor-pointer"
                  >
                    <img
                      src={img.dataUrl}
                      alt={img.name}
                      className="w-full h-full object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingImages((prev) => prev.filter((item) => item.id !== img.id))
                    }
                    title="移除图片"
                    aria-label={`移除图片 ${img.name}`}
                    className="absolute -top-1.5 -right-1.5 w-4.5 h-4.5 rounded-full bg-[#1C1917] text-white flex items-center justify-center shadow-xs hover:bg-[#DC2626] transition-colors cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ))}
              {compressingImages && (
                <div className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-[#8C959F]">
                  <Loader2 className="w-3 h-3 animate-spin text-[#D97706]" />
                  <span>正在压缩图片…</span>
                </div>
              )}
            </div>
          )}

          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            disabled={!paperId || aiLocked}
            placeholder={
              isMissingLlmKey
                ? '请先配置个人 LLM API Key 解锁提问…'
                : isLocalOnly
                  ? '启用 AI 解析与索引后即可提问…'
                  : isIngesting
                    ? 'AI 索引构建完成后自动解锁提问…'
                    : isParseFailed
                      ? '论文解析失败，请先重新上传解析…'
                      : pendingQuote
                        ? '输入针对上述引用的追问（留空 Enter 将自动请求详细解释）…'
                        : '针对论文或框选区域提问，支持 Ctrl+V 粘贴截图…'
            }
            className="chat-composer-input w-full min-h-[58px] max-h-[140px] resize-y px-3 pt-2.5 pb-1 bg-transparent focus:outline-none text-[#1F2328] placeholder:text-[#8C959F] disabled:cursor-not-allowed disabled:opacity-65"
          />

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            className="hidden"
            onChange={handleFileInputChange}
          />

          <div className="px-2.5 pb-2 pt-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                disabled={!paperId || aiLocked || busy || pendingImages.length >= MAX_CHAT_IMAGES}
                onClick={() => fileInputRef.current?.click()}
                title={`上传图片（最多 ${MAX_CHAT_IMAGES} 张，支持 Ctrl+V 粘贴或拖拽）`}
                className="ios-press h-7 w-7 rounded-lg border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] hover:border-[#D97706] disabled:opacity-40 text-[#57606A] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer disabled:cursor-not-allowed shrink-0 transition-colors"
              >
                <ImagePlus className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] text-[#8C959F] truncate hidden sm:inline">
                {pendingImages.length > 0
                  ? `已附 ${pendingImages.length}/${MAX_CHAT_IMAGES} 张图`
                  : 'Enter 发送 · Shift+Enter 换行'}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <ContextMeterPill
                visible={Boolean(paperId)}
                contextStatus={contextStatus}
                outputTokPerS={latestRun?.usage?.output_tok_per_s}
                fallbackWindowTokens={aiConfig?.context_window_tokens}
                fallbackWindowSource={aiConfig?.context_window_source}
                fallbackUsedTokens={
                  latestRun?.usage?.answer_prompt_tokens || latestRun?.usage?.prompt_tokens || 0
                }
              />
              {busy ? (
              <button
                type="button"
                onClick={onStopStreaming}
                title="停止当前生成"
                className="ios-press h-8 px-3.5 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={
                  !paperId ||
                  aiLocked ||
                  compressingImages ||
                  (!input.trim() &&
                    pendingImages.length === 0 &&
                    pendingRegions.length === 0 &&
                    !pendingQuote)
                }
                className="ios-press h-8 px-3.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-40 text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed shrink-0 transition-colors shadow-xs"
              >
                <Send className="w-3 h-3" />
                <span>发送</span>
              </button>
            )}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
