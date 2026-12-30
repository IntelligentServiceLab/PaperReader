import {
  useCallback,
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
  ChatRetryContext,
  ContextStatus,
  PdfHighlightItem,
  PendingRegion,
  RunMeta,
  ThreadItem,
} from '../../../types/workbench';
import { mergeBBoxes } from '../../../utils/highlights';
import {
  DEFAULT_VISUAL_QUESTION,
  type PendingChatImage,
} from '../../../utils/imageUpload';
import { writeLastThreadForPaper } from '../storage';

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
  pendingRegion: PendingRegion | null;
  setPendingRegion: Dispatch<SetStateAction<PendingRegion | null>>;
  clearCitationHighlight: () => void;
  pdfRef: RefObject<PdfWorkspaceHandle | null>;
}

/** 右侧 AI 问答会话：消息流式问答、选区提问/划词翻译、会话与标签切换、上下文压缩。 */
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
  pendingRegion,
  setPendingRegion,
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
  const prefillSeqRef = useRef(0);

  const streamAbortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);

  const abortChatStream = useCallback(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    activeRunIdRef.current = null;
  }, []);

  const resetConversation = useCallback(() => {
    setMessages([]);
    setLatestRun(null);
    setContextStatus(null);
  }, []);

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
      setPendingRegion(null);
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
        setPendingRegion(null);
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
      setPendingRegion,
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
    setPendingRegion(null);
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
        setPendingRegion(null);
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

  const handleRegionSelected = (region: PendingRegion) => {
    if (busy) {
      setBannerError('当前正在生成回答，请等待本轮结束或点击停止后再框选追问。');
      return;
    }
    if (!requireLlmKey('请先配置个人 LLM API Key，即可使用划词问 AI 与框选精读功能。')) {
      return;
    }
    updateRightCollapsed(false);
    setPendingRegion(region);
    // 已有会话（自由会话或文档标签）时仅挂载临时选区并保留上下文，不清空会话 ID。
    if (!activeThreadId && !activeAnnotationId) {
      setActiveAnnotationId(null);
      setActiveThreadId(null);
    }
    clearCitationHighlight();
    setChatFocusTrigger((v) => v + 1);
  };

  /** 门禁 4：仅移除当前选区附带的局部裁图，保留 region 纯坐标与文本追问。 */
  const handleClearPendingRegionCrop = () => {
    setPendingRegion((prev) => {
      if (!prev || !prev.crop_focus) return prev;
      return { ...prev, crop_focus: undefined };
    });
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
    overrideRegion?: PendingRegion | null,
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

    const hasImages = Boolean(attachedImages && attachedImages.length > 0);
    const effectiveQuestion =
      question.trim() || (hasImages ? DEFAULT_VISUAL_QUESTION : '');
    if (!effectiveQuestion) {
      return;
    }

    const effectiveRegion = overrideRegion !== undefined ? overrideRegion : pendingRegion;
    const focusCrop =
      !overrideRegion && effectiveRegion?.crop_focus ? effectiveRegion.crop_focus : null;

    const payload: AskStreamRequest = {
      question: effectiveQuestion,
      // Wave 1 统一会话模式：不再因携带选区而自动在 PDF 上钉永久黄色标签框。
      pin_annotation: false,
    };
    if (hasImages && attachedImages) {
      payload.images = attachedImages.map((img) => ({
        data_url: img.dataUrl,
        name: img.name,
      }));
    }
    if (focusCrop) {
      payload.region_crops = {
        focus: {
          data_url: focusCrop.dataUrl,
          name: focusCrop.name,
        },
      };
    }
    if (overrideRegion) {
      if (activeThreadId) {
        payload.thread_id = activeThreadId;
      } else if (activeAnnotationId) {
        payload.annotation_id = activeAnnotationId;
      }
      payload.region = { pdf_page: overrideRegion.pdf_page, bbox: overrideRegion.bbox };
      if (overrideRegion.selected_text) {
        payload.selected_text = overrideRegion.selected_text;
      }
    } else {
      // 续聊与临时选区可同时携带，由后端仅在本轮临时覆盖锚点而不改动原标签。
      if (activeThreadId) {
        payload.thread_id = activeThreadId;
      } else if (activeAnnotationId) {
        payload.annotation_id = activeAnnotationId;
      }
      if (effectiveRegion) {
        payload.region = { pdf_page: effectiveRegion.pdf_page, bbox: effectiveRegion.bbox };
        if (effectiveRegion.selected_text) {
          payload.selected_text = effectiveRegion.selected_text;
        }
      }
    }

    const retryContext: ChatRetryContext = {
      question: effectiveQuestion,
      region: effectiveRegion ?? null,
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

    const userRegionMeta = effectiveRegion
      ? {
          pdf_page: effectiveRegion.pdf_page,
          bbox: effectiveRegion.bbox,
          ...(effectiveRegion.selected_text
            ? { selected_text: effectiveRegion.selected_text }
            : {}),
        }
      : null;

    const userMsg: ChatMessage = {
      role: 'user',
      content: effectiveQuestion,
      region_meta: userRegionMeta,
      region_badge: userRegionMeta ?? undefined,
      region_crops: focusCrop
        ? {
            focus: {
              name: focusCrop.name,
              previewUrl: focusCrop.dataUrl,
            },
          }
        : undefined,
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
      setPendingRegion(null);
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
          const hasPersistedCrops =
            Boolean(
              finalResult.region_crops &&
                (finalResult.region_crops.focus || finalResult.region_crops.context)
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
    void sendQuestionInternal(ctx.question, ctx.region ?? null, retryImages);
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
    setPendingRegion(region);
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
    handleClearPendingRegionCrop,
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
