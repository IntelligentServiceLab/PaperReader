import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { formatClientError } from '../../../api/client';
import {
  compactThreadApi,
  deleteThreadApi,
  fetchAnnotationsApi,
  fetchThreadsApi,
  interruptRunApi,
  openAnnotationApi,
  openThreadApi,
  renameThreadApi,
  updateThreadPinApi,
} from '../../../api/papers';
import { streamAskPaperApi } from '../../../api/stream';
import type { PdfWorkspaceHandle } from '../../../components/PdfWorkspace';
import type {
  AnnotationItem,
  AskStreamRequest,
  BBox,
  ChatMessage,
  ChatMessageRegionMeta,
  ChatRetryContext,
  ContextStatus,
  PdfHighlightItem,
  PendingRegion,
  RegionCropsMap,
  RunMeta,
  ThreadItem,
} from '../../../types/workbench';
import { mergeBBoxes } from '../../../utils/highlights';
import {
  DEFAULT_VISUAL_QUESTION,
  type PendingChatImage,
} from '../../../utils/imageUpload';
import { writeLastThreadForPaper } from '../storage';

export const MAX_PENDING_REGIONS = 4;
export const MAX_PENDING_REGION_CROPS = 3;
const DEFAULT_REGION_QUESTION = '请结合选中的内容进行详细解析。';

/** 计算两个归一化选区矩形的 IoU（用于多选区自动去重）。 */
function computeBBoxIoU(a: BBox, b: BBox): number {
  const ix0 = Math.max(a[0], b[0]);
  const iy0 = Math.max(a[1], b[1]);
  const ix1 = Math.min(a[2], b[2]);
  const iy1 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix1 - ix0);
  const ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

let pendingRegionSeq = 0;
function nextPendingRegionId(): string {
  pendingRegionSeq += 1;
  return `pr-${Date.now().toString(36)}-${pendingRegionSeq}`;
}

interface UsePaperConversationOptions {
  activePaperId: string | null;
  isIngesting: boolean;
  activeParseStatus: string;
  llmConfigured: boolean;
  requireLlmKey: (reason: string) => boolean;
  updateRightCollapsed: (next: boolean | ((prev: boolean) => boolean)) => void;
  setBannerError: Dispatch<SetStateAction<string | null>>;
  setAnnotations: Dispatch<SetStateAction<AnnotationItem[]>>;
  setThreads: Dispatch<SetStateAction<ThreadItem[]>>;
  activeAnnotationId: string | null;
  setActiveAnnotationId: Dispatch<SetStateAction<string | null>>;
  activeThreadId: string | null;
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  pendingRegions: PendingRegion[];
  setPendingRegions: Dispatch<SetStateAction<PendingRegion[]>>;
  clearCitationHighlight: () => void;
  pdfRef: RefObject<PdfWorkspaceHandle | null>;
}

/** 右侧 AI 问答会话：消息流式问答、多选区联合提问/划词翻译、会话与标签切换、上下文压缩。 */
export function usePaperConversation({
  activePaperId,
  isIngesting,
  activeParseStatus,
  llmConfigured,
  requireLlmKey,
  updateRightCollapsed,
  setBannerError,
  setAnnotations,
  setThreads,
  activeAnnotationId,
  setActiveAnnotationId,
  activeThreadId,
  setActiveThreadId,
  pendingRegions,
  setPendingRegions,
  clearCitationHighlight,
  pdfRef,
}: UsePaperConversationOptions) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [latestRun, setLatestRun] = useState<RunMeta | null>(null);
  const [contextStatus, setContextStatus] = useState<ContextStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [chatFocusTrigger, setChatFocusTrigger] = useState(0);
  const [prefillInput, setPrefillInput] = useState<{ text: string; token: number } | null>(null);
  const [regionNotice, setRegionNotice] = useState<string | null>(null);
  const prefillSeqRef = useRef(0);
  const regionNoticeTimerRef = useRef<number | null>(null);

  const streamAbortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);

  const clearRegionNotice = useCallback(() => {
    if (regionNoticeTimerRef.current !== null) {
      window.clearTimeout(regionNoticeTimerRef.current);
      regionNoticeTimerRef.current = null;
    }
    setRegionNotice(null);
  }, []);

  const showRegionNotice = useCallback((text: string) => {
    setRegionNotice(text);
    if (regionNoticeTimerRef.current !== null) {
      window.clearTimeout(regionNoticeTimerRef.current);
    }
    regionNoticeTimerRef.current = window.setTimeout(() => {
      regionNoticeTimerRef.current = null;
      setRegionNotice(null);
    }, 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (regionNoticeTimerRef.current !== null) {
        window.clearTimeout(regionNoticeTimerRef.current);
      }
    };
  }, []);

  const abortChatStream = useCallback(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    activeRunIdRef.current = null;
  }, []);

  const resetConversation = useCallback(() => {
    setMessages([]);
    setLatestRun(null);
    setContextStatus(null);
    clearRegionNotice();
  }, [clearRegionNotice]);

  const focusChatInput = useCallback(() => {
    setChatFocusTrigger((v) => v + 1);
  }, []);

  const handleOpenAnnotation = async (annotationId: string) => {
    if (busy) return;
    setBannerError(null);
    updateRightCollapsed(false);
    try {
      const data = await openAnnotationApi(annotationId);
      setActiveAnnotationId(annotationId);
      setActiveThreadId(data.thread_id);
      if (activePaperId) {
        writeLastThreadForPaper(activePaperId, data.thread_id);
      }
      setPendingRegions([]);
      clearRegionNotice();
      setMessages(data.messages ?? []);
      setLatestRun(data.latest_run ?? null);
      setContextStatus(data.context_status ?? data.latest_run?.context_status ?? null);
      clearCitationHighlight();
      if (data.annotation?.pdf_page) {
        pdfRef.current?.scrollToHighlight(data.annotation.pdf_page, data.annotation.bbox);
      }
    } catch (err) {
      setBannerError(formatClientError(err, '打开文档标签失败'));
    }
  };

  const handleOpenThread = useCallback(
    async (
      threadId: string,
      options?: { silentExpand?: boolean; paperIdOverride?: string }
    ) => {
      if (busy) return;
      setBannerError(null);
      if (!options?.silentExpand) {
        updateRightCollapsed(false);
      }
      try {
        const data = await openThreadApi(threadId);
        // 若该会话是历史旧标签会话，保留 annotation_id 仅用于兼容「存为笔记」等旧能力。
        setActiveAnnotationId(data.thread?.annotation_id ?? null);
        setActiveThreadId(threadId);
        const targetPaperId = options?.paperIdOverride ?? activePaperId;
        if (targetPaperId) {
          writeLastThreadForPaper(targetPaperId, threadId);
        }
        setPendingRegions([]);
        clearRegionNotice();
        setMessages(data.messages ?? []);
        setLatestRun(data.latest_run ?? null);
        setContextStatus(data.context_status ?? data.latest_run?.context_status ?? null);
        clearCitationHighlight();
      } catch (err) {
        if (!options?.silentExpand) {
          setBannerError(formatClientError(err, '打开对话失败'));
        }
      }
    },
    [
      busy,
      activePaperId,
      setBannerError,
      updateRightCollapsed,
      setActiveAnnotationId,
      setActiveThreadId,
      setPendingRegions,
      clearRegionNotice,
      clearCitationHighlight,
    ]
  );

  const handleNewThread = () => {
    if (busy) return;
    if (activePaperId) {
      writeLastThreadForPaper(activePaperId, null);
    }
    setActiveAnnotationId(null);
    setActiveThreadId(null);
    setPendingRegions([]);
    clearRegionNotice();
    setMessages([]);
    setLatestRun(null);
    setContextStatus(null);
    clearCitationHighlight();
    setChatFocusTrigger((v) => v + 1);
  };

  const handleRenameThread = async (threadId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    setBannerError(null);
    try {
      await renameThreadApi(threadId, trimmed);
      setThreads((prev) =>
        prev.map((t) =>
          t.thread_id === threadId
            ? { ...t, title: trimmed, updated_at: new Date().toISOString() }
            : t
        )
      );
    } catch (err) {
      setBannerError(formatClientError(err, '重命名对话失败'));
      throw err;
    }
  };

  const handleDeleteThread = async (threadId: string) => {
    if (busy) return;
    setBannerError(null);
    try {
      const target = threadsFindHelper(activeThreadId, threadId);
      await deleteThreadApi(threadId);
      setThreads((prev) => prev.filter((t) => t.thread_id !== threadId));
      // 同步刷新可能被级联移除的旧标签列表，保证旧兼容层一致（绝不改写精读笔记计数）。
      if (activePaperId) {
        void fetchAnnotationsApi(activePaperId)
          .then((annRes) => {
            setAnnotations(annRes);
          })
          .catch(() => {
            // ignore background sync errors
          });
      }
      if (target) {
        if (activePaperId) {
          writeLastThreadForPaper(activePaperId, null);
        }
        setActiveAnnotationId(null);
        setActiveThreadId(null);
        setPendingRegions([]);
        clearRegionNotice();
        setMessages([]);
        setLatestRun(null);
        setContextStatus(null);
        clearCitationHighlight();
      }
    } catch (err) {
      setBannerError(formatClientError(err, '删除对话失败'));
      throw err;
    }
  };

  const handleJumpToRegion = useCallback(
    (pdfPage: number, bbox: BBox) => {
      if (pdfPage >= 1) {
        pdfRef.current?.scrollToHighlight(pdfPage, bbox);
      }
    },
    [pdfRef]
  );

  const handleCompactThread = async () => {
    if (!activeThreadId || busy || compacting) return;
    setCompacting(true);
    setBannerError(null);
    try {
      const res = await compactThreadApi(activeThreadId);
      if (res.context_status) {
        setContextStatus(res.context_status);
      }
      const epochLabel = res.epoch_index ? `（已进入第 ${res.epoch_index} 纪元）` : '';
      setMessages((prev) => [
        ...prev,
        {
          role: 'system',
          content: res.summary
            ? `**上下文纪元已压缩${epochLabel}**\n\n${res.summary}`
            : `上下文纪元已压缩${epochLabel}，已释放前序冗余图片与上下文。`,
        },
      ]);
    } catch (err) {
      setBannerError(formatClientError(err, '压缩上下文失败'));
    } finally {
      setCompacting(false);
    }
  };

  /** 将新选区自动追加到待发选区栏（同区域 IoU>=0.85 去重、最多 4 选区 / 3 裁图）。 */
  const appendPendingRegion = (region: PendingRegion) => {
    const normalized: PendingRegion = {
      ...region,
      id: region.id || nextPendingRegionId(),
    };
    const nextText = (normalized.selected_text ?? '').trim();
    let noticeToShow: string | null = null;

    setPendingRegions((prev) => {
      const dupIdx = prev.findIndex((existing) => {
        if (existing.pdf_page !== normalized.pdf_page) return false;
        const existText = (existing.selected_text ?? '').trim();
        if (existText !== nextText) return false;
        return computeBBoxIoU(existing.bbox, normalized.bbox) >= 0.85;
      });
      if (dupIdx >= 0) {
        noticeToShow = `该选区已在待提问列表中（#${dupIdx + 1}）`;
        return prev;
      }
      if (prev.length >= MAX_PENDING_REGIONS) {
        noticeToShow = `单次提问最多同时附加 ${MAX_PENDING_REGIONS} 个选区，请先发送或移除后再选`;
        return prev;
      }
      const existingCropCount = prev.filter((item) => Boolean(item.crop_focus)).length;
      if (normalized.crop_focus && existingCropCount >= MAX_PENDING_REGION_CROPS) {
        noticeToShow = `单次最多附带 ${MAX_PENDING_REGION_CROPS} 张选区裁图，新增选区将按坐标与原文参与分析`;
        return [...prev, { ...normalized, crop_focus: undefined }];
      }
      return [...prev, normalized];
    });

    if (noticeToShow) {
      showRegionNotice(noticeToShow);
    }
  };

  const handleRegionSelected = (region: PendingRegion) => {
    if (busy) {
      setBannerError('当前正在生成回答，请等待本轮结束或点击停止后再框选追问。');
      return;
    }
    if (!requireLlmKey('请先配置个人 LLM API Key，即可使用划词问 AI 与框选精读功能。')) {
      return;
    }
    updateRightCollapsed(false);
    appendPendingRegion(region);
    // 已有会话（自由会话或文档标签）时仅挂载临时选区并保留上下文，不清空会话 ID。
    if (!activeThreadId && !activeAnnotationId) {
      setActiveAnnotationId(null);
      setActiveThreadId(null);
    }
    clearCitationHighlight();
    setChatFocusTrigger((v) => v + 1);
  };

  /** 移除指定下标的待发选区。 */
  const handleRemovePendingRegion = (index: number) => {
    setPendingRegions((prev) => prev.filter((_, idx) => idx !== index));
  };

  /** 门禁 4：仅移除指定选区附带的局部裁图，保留纯坐标与文本。 */
  const handleClearPendingRegionCrop = (index: number) => {
    setPendingRegions((prev) =>
      prev.map((item, idx) =>
        idx === index && item.crop_focus ? { ...item, crop_focus: undefined } : item
      )
    );
  };

  /** 一键清空全部待发选区。 */
  const handleClearAllPendingRegions = () => {
    setPendingRegions([]);
    clearRegionNotice();
  };

  /** 将当前挂载的临时选区转为全新的独立 PDF 选区标签会话。 */
  const handleConvertRegionToNewAnnotation = () => {
    if (busy) return;
    setActiveAnnotationId(null);
    setActiveThreadId(null);
    setMessages([]);
    setLatestRun(null);
    setContextStatus(null);
    clearCitationHighlight();
    setChatFocusTrigger((v) => v + 1);
  };

  const handleAskHighlight = (highlight: PdfHighlightItem) => {
    handleRegionSelected({
      pdf_page: highlight.pdf_page,
      bbox: mergeBBoxes(highlight.rects),
      rects: highlight.rects,
      selected_text: highlight.selected_text,
    });
  };

  const sendQuestionInternal = async (
    question: string,
    overrideRegions?: PendingRegion[] | null,
    attachedImages?: PendingChatImage[]
  ) => {
    if (
      !activePaperId ||
      busy ||
      !llmConfigured ||
      isIngesting ||
      activeParseStatus === 'LOCAL_ONLY' ||
      activeParseStatus === 'FAILED'
    ) {
      return;
    }

    const effectiveRegions =
      overrideRegions !== undefined ? (overrideRegions ?? []) : pendingRegions;
    const hasImages = Boolean(attachedImages && attachedImages.length > 0);
    const hasAnyRegionCrop = effectiveRegions.some((item) => Boolean(item.crop_focus));
    const effectiveQuestion =
      question.trim() ||
      (hasImages || hasAnyRegionCrop
        ? DEFAULT_VISUAL_QUESTION
        : effectiveRegions.length > 0
          ? DEFAULT_REGION_QUESTION
          : '');
    if (!effectiveQuestion) {
      return;
    }

    const payload: AskStreamRequest = {
      question: effectiveQuestion,
      // Wave 1 统一会话模式：不再因携带选区而自动在 PDF 上钉永久黄色标签框。
      pin_annotation: false,
    };
    if (activeThreadId) {
      payload.thread_id = activeThreadId;
    } else if (activeAnnotationId) {
      payload.annotation_id = activeAnnotationId;
    }
    if (hasImages && attachedImages) {
      payload.images = attachedImages.map((img) => ({
        data_url: img.dataUrl,
        name: img.name,
      }));
    }

    const isMultiRegion = effectiveRegions.length >= 2;
    const singleRegion = effectiveRegions.length === 1 ? effectiveRegions[0] : null;
    if (isMultiRegion) {
      payload.regions = effectiveRegions.map((item) => ({
        pdf_page: item.pdf_page,
        bbox: item.bbox,
        selected_text: item.selected_text ?? '',
        ...(item.crop_focus
          ? {
              crop_focus: {
                data_url: item.crop_focus.dataUrl,
                name: item.crop_focus.name,
              },
            }
          : {}),
      }));
    } else if (singleRegion) {
      payload.region = { pdf_page: singleRegion.pdf_page, bbox: singleRegion.bbox };
      if (singleRegion.selected_text) {
        payload.selected_text = singleRegion.selected_text;
      }
      if (singleRegion.crop_focus) {
        payload.region_crops = {
          focus: {
            data_url: singleRegion.crop_focus.dataUrl,
            name: singleRegion.crop_focus.name,
          },
        };
      }
    }

    const retryContext: ChatRetryContext = {
      question: effectiveQuestion,
      region: effectiveRegions[0] ?? null,
      regions: effectiveRegions.length > 0 ? effectiveRegions : undefined,
      images:
        hasImages && attachedImages
          ? attachedImages.map((img) => ({
              id: img.id,
              name: img.name,
              dataUrl: img.dataUrl,
              sizeBytes: img.sizeBytes,
            }))
          : undefined,
    };

    const userRegionsMeta: ChatMessageRegionMeta[] = effectiveRegions.map((item, idx) => ({
      pdf_page: item.pdf_page,
      bbox: item.bbox,
      region_index: idx + 1,
      ...(item.selected_text ? { selected_text: item.selected_text } : {}),
    }));
    const firstMeta = userRegionsMeta[0] ?? null;

    let optimisticRegionCrops: RegionCropsMap | undefined;
    if (isMultiRegion) {
      const previewItems = effectiveRegions
        .map((item, idx) =>
          item.crop_focus
            ? {
                region_index: idx + 1,
                name: item.crop_focus.name,
                previewUrl: item.crop_focus.dataUrl,
              }
            : null
        )
        .filter((x): x is NonNullable<typeof x> => x !== null);
      if (previewItems.length > 0) {
        optimisticRegionCrops = { items: previewItems };
      }
    } else if (singleRegion?.crop_focus) {
      optimisticRegionCrops = {
        focus: {
          name: singleRegion.crop_focus.name,
          previewUrl: singleRegion.crop_focus.dataUrl,
        },
      };
    }

    const userMsg: ChatMessage = {
      role: 'user',
      content: effectiveQuestion,
      region_meta: firstMeta,
      regions_meta: userRegionsMeta.length > 0 ? userRegionsMeta : undefined,
      region_badge: firstMeta ?? undefined,
      region_badges: userRegionsMeta.length > 0 ? userRegionsMeta : undefined,
      region_crops: optimisticRegionCrops,
      user_images:
        hasImages && attachedImages
          ? attachedImages.map((img) => ({
              name: img.name,
              previewUrl: img.dataUrl,
            }))
          : undefined,
    };
    const assistantPlaceholder: ChatMessage = {
      role: 'assistant',
      content: '',
      isStreaming: true,
      statusStage: 'plan_and_route',
      statusMessage: '正在理解问题并规划检索路径…',
    };

    setBusy(true);
    setBannerError(null);
    clearCitationHighlight();
    activeRunIdRef.current = null;
    setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);

    const abortController = new AbortController();
    streamAbortRef.current = abortController;
    let accumulatedContent = '';

    try {
      const finalResult = await streamAskPaperApi(
        activePaperId,
        payload,
        {
          onStatus: (stage, message, runId) => {
            if (runId) {
              activeRunIdRef.current = runId;
            }
            setMessages((prev) => {
              const next = [...prev];
              const lastIdx = next.length - 1;
              if (lastIdx >= 0 && next[lastIdx].role === 'assistant') {
                next[lastIdx] = {
                  ...next[lastIdx],
                  statusStage: stage,
                  statusMessage: message,
                };
              }
              return next;
            });
          },
          onToken: (piece, runId) => {
            if (runId) {
              activeRunIdRef.current = runId;
            }
            accumulatedContent += piece;
            const snapshot = accumulatedContent;
            setMessages((prev) => {
              const next = [...prev];
              const lastIdx = next.length - 1;
              if (lastIdx >= 0 && next[lastIdx].role === 'assistant') {
                next[lastIdx] = {
                  ...next[lastIdx],
                  content: snapshot,
                  statusStage: 'synthesize_answer',
                  statusMessage: undefined,
                };
              }
              return next;
            });
          },
        },
        abortController.signal
      );

      if (!finalResult) {
        throw new Error('未收到完整响应结果');
      }

      if (finalResult.run_id) {
        activeRunIdRef.current = finalResult.run_id;
      }
      setActiveThreadId(finalResult.thread_id);
      if (activePaperId && finalResult.thread_id) {
        writeLastThreadForPaper(activePaperId, finalResult.thread_id);
      }
      if (finalResult.annotation_id) {
        setActiveAnnotationId(finalResult.annotation_id);
      }
      setPendingRegions([]);
      clearRegionNotice();
      setLatestRun(finalResult);
      if (finalResult.context_status) {
        setContextStatus(finalResult.context_status);
      }

      setMessages((prev) => {
        const next = [...prev];
        const lastIdx = next.length - 1;
        // 收到 done 后用持久化的鉴权 crop URL 回填刚刚发送的用户贴图与局部裁图，替代临时 base64 预览。
        if (lastIdx >= 1 && next[lastIdx - 1].role === 'user') {
          const prevUser = next[lastIdx - 1];
          const hasPersistedUserImgs =
            Boolean(finalResult.user_images && finalResult.user_images.length > 0);
          const hasPersistedCrops = Boolean(
            finalResult.region_crops &&
              (finalResult.region_crops.focus ||
                finalResult.region_crops.context ||
                (finalResult.region_crops.items && finalResult.region_crops.items.length > 0))
          );
          if (hasPersistedUserImgs || hasPersistedCrops) {
            next[lastIdx - 1] = {
              ...prevUser,
              user_images: hasPersistedUserImgs
                ? finalResult.user_images
                : prevUser.user_images,
              region_crops: hasPersistedCrops
                ? finalResult.region_crops
                : prevUser.region_crops,
            };
          }
        }
        if (lastIdx >= 0 && next[lastIdx].role === 'assistant') {
          next[lastIdx] = {
            ...next[lastIdx],
            content: finalResult.answer,
            citation_targets: finalResult.citation_targets ?? {},
            runMeta: finalResult,
            isStreaming: false,
            statusMessage: undefined,
          };
        }
        return next;
      });

      const [annRes, thrRes] = await Promise.all([
        fetchAnnotationsApi(activePaperId).catch(() => null),
        fetchThreadsApi(activePaperId).catch(() => null),
      ]);
      if (annRes) {
        setAnnotations(annRes);
      }
      if (thrRes) {
        setThreads(thrRes);
      }
    } catch (err) {
      const aborted = abortController.signal.aborted;
      const errText = aborted
        ? accumulatedContent || '已停止本次生成。'
        : `请求失败：${formatClientError(err, '未知错误')}`;

      setMessages((prev) => {
        const next = [...prev];
        const lastIdx = next.length - 1;
        if (lastIdx >= 0 && next[lastIdx].role === 'assistant') {
          next[lastIdx] = {
            ...next[lastIdx],
            content: errText,
            isStreaming: false,
            isError: true,
            retryContext,
            statusMessage: undefined,
          };
        }
        return next;
      });
    } finally {
      if (streamAbortRef.current === abortController) {
        streamAbortRef.current = null;
      }
      activeRunIdRef.current = null;
      setBusy(false);
    }
  };

  const handleStopStreaming = () => {
    const runIdToInterrupt = activeRunIdRef.current;
    streamAbortRef.current?.abort();
    if (runIdToInterrupt) {
      void interruptRunApi(runIdToInterrupt, 'user_cancelled').catch(() => {
        // Silent background interrupt
      });
    }
  };

  const handleRetryMessage = (ctx: ChatRetryContext) => {
    if (busy) return;
    // 移除末尾失败/中断的助手占位及紧邻的同轮用户消息，避免重试产生重复气泡。
    setMessages((prev) => {
      const next = [...prev];
      if (next.length > 0 && next[next.length - 1].role === 'assistant' && next[next.length - 1].isError) {
        next.pop();
        if (next.length > 0 && next[next.length - 1].role === 'user') {
          next.pop();
        }
      }
      return next;
    });
    const retryImages: PendingChatImage[] | undefined = ctx.images?.length
      ? ctx.images.map((img) => ({
          id: img.id,
          name: img.name,
          dataUrl: img.dataUrl,
          sizeBytes: img.sizeBytes,
        }))
      : undefined;
    const retryRegions: PendingRegion[] | null =
      ctx.regions && ctx.regions.length > 0
        ? ctx.regions
        : ctx.region
          ? [ctx.region]
          : null;
    void sendQuestionInternal(ctx.question, retryRegions, retryImages);
  };

  /** 将临时翻译窗口转入右侧追问：默认复用当前对话，可选新建对话（调用方保留翻译窗口不关）。 */
  const handlePromoteQuickTranslateToChat = (
    region: PendingRegion,
    translatedText: string,
    openInNewThread = false
  ) => {
    if (busy) {
      setBannerError('当前正在生成回答，请等待本轮结束或点击停止后再追问。');
      return;
    }
    if (!requireLlmKey('请先配置个人 LLM API Key，即可在右侧继续追问。')) {
      return;
    }
    if (openInNewThread) {
      if (activePaperId) {
        writeLastThreadForPaper(activePaperId, null);
      }
      setActiveAnnotationId(null);
      setActiveThreadId(null);
      setMessages([]);
      setLatestRun(null);
      setContextStatus(null);
    }
    updateRightCollapsed(false);
    if (openInNewThread) {
      setPendingRegions([{ ...region, id: region.id || nextPendingRegionId() }]);
    } else {
      appendPendingRegion(region);
    }
    clearCitationHighlight();
    const cleanedTranslation = translatedText.trim();
    const snippet =
      cleanedTranslation.length > 260
        ? `${cleanedTranslation.slice(0, 260).trimEnd()}…`
        : cleanedTranslation;
    const prefill = snippet
      ? `参考译文：「${snippet}」\n请结合论文上下文进一步解释这部分：`
      : '请结合论文上下文详细解释这段内容：';
    prefillSeqRef.current += 1;
    setPrefillInput({ text: prefill, token: prefillSeqRef.current });
    setChatFocusTrigger((v) => v + 1);
  };

  const pinThread = useCallback(
    async (threadId: string, pdfPage: number, pinBBox: BBox): Promise<void> => {
      setBannerError(null);
      let snapshot: ThreadItem | null = null;
      setThreads((prev) =>
        prev.map((t) => {
          if (t.thread_id !== threadId) return t;
          snapshot = t;
          return { ...t, pin_page: pdfPage, pin_bbox: pinBBox };
        })
      );
      try {
        const resp = await updateThreadPinApi(threadId, {
          pdf_page: pdfPage,
          bbox: pinBBox,
        });
        setThreads((prev) =>
          prev.map((t) =>
            t.thread_id === threadId
              ? { ...t, pin_page: resp.pin_page, pin_bbox: resp.pin_bbox }
              : t
          )
        );
      } catch (err) {
        if (snapshot) {
          const rollback = snapshot;
          setThreads((prev) =>
            prev.map((t) => (t.thread_id === threadId ? rollback : t))
          );
        }
        setBannerError(formatClientError(err, '放置对话图钉失败'));
        throw err;
      }
    },
    [setBannerError, setThreads]
  );

  const unpinThread = useCallback(
    async (threadId: string): Promise<void> => {
      setBannerError(null);
      let snapshot: ThreadItem | null = null;
      setThreads((prev) =>
        prev.map((t) => {
          if (t.thread_id !== threadId) return t;
          snapshot = t;
          return { ...t, pin_page: null, pin_bbox: null };
        })
      );
      try {
        await updateThreadPinApi(threadId, { clear_pin: true });
      } catch (err) {
        if (snapshot) {
          const rollback = snapshot;
          setThreads((prev) =>
            prev.map((t) => (t.thread_id === threadId ? rollback : t))
          );
        }
        setBannerError(formatClientError(err, '取下对话图钉失败'));
        throw err;
      }
    },
    [setBannerError, setThreads]
  );

  return {
    messages,
    latestRun,
    contextStatus,
    busy,
    compacting,
    chatFocusTrigger,
    prefillInput,
    regionNotice,
    clearRegionNotice,
    focusChatInput,
    abortChatStream,
    resetConversation,
    handleOpenAnnotation,
    handleOpenThread,
    handleNewThread,
    handleRenameThread,
    handleDeleteThread,
    pinThread,
    unpinThread,
    handleJumpToRegion,
    handleCompactThread,
    handleRegionSelected,
    handleRemovePendingRegion,
    handleClearPendingRegionCrop,
    handleClearAllPendingRegions,
    handleConvertRegionToNewAnnotation,
    handleAskHighlight,
    sendQuestionInternal,
    handleRetryMessage,
    handleStopStreaming,
    handlePromoteQuickTranslateToChat,
  };
}

function threadsFindHelper(activeThreadId: string | null, deletedThreadId: string): boolean {
  return Boolean(activeThreadId && activeThreadId === deletedThreadId);
}
