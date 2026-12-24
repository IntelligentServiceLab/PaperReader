import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import {
  compactThreadApi,
  fetchAnnotationsApi,
  fetchThreadsApi,
  interruptRunApi,
  openAnnotationApi,
  openThreadApi,
} from '../../../api/papers';
import { streamAskPaperApi } from '../../../api/stream';
import type { PdfWorkspaceHandle } from '../../../components/PdfWorkspace';
import type {
  AnnotationItem,
  AskStreamRequest,
  ChatMessage,
  PaperItem,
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

interface UsePaperConversationOptions {
  activePaperId: string | null;
  isIngesting: boolean;
  activeParseStatus: string;
  llmConfigured: boolean;
  requireLlmKey: (reason: string) => boolean;
  updateRightCollapsed: (next: boolean | ((prev: boolean) => boolean)) => void;
  setBannerError: Dispatch<SetStateAction<string | null>>;
  setPapers: Dispatch<SetStateAction<PaperItem[]>>;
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
  setPapers,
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
  const [busy, setBusy] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [chatFocusTrigger, setChatFocusTrigger] = useState(0);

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
      setPendingRegion(null);
      setMessages(data.messages ?? []);
      setLatestRun(data.latest_run ?? null);
      clearCitationHighlight();
      if (data.annotation?.pdf_page) {
        pdfRef.current?.scrollToHighlight(data.annotation.pdf_page, data.annotation.bbox);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '打开文档标签失败');
    }
  };

  const handleOpenThread = async (threadId: string) => {
    if (busy) return;
    setBannerError(null);
    updateRightCollapsed(false);
    try {
      const data = await openThreadApi(threadId);
      setActiveAnnotationId(null);
      setActiveThreadId(threadId);
      setPendingRegion(null);
      setMessages(data.messages ?? []);
      setLatestRun(data.latest_run ?? null);
      clearCitationHighlight();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '打开全篇会话失败');
    }
  };

  const handleNewThread = () => {
    if (busy) return;
    setActiveAnnotationId(null);
    setActiveThreadId(null);
    setPendingRegion(null);
    setMessages([]);
    setLatestRun(null);
    clearCitationHighlight();
  };

  const handleCompactThread = async () => {
    if (!activeThreadId || busy || compacting) return;
    setCompacting(true);
    setBannerError(null);
    try {
      const res = await compactThreadApi(activeThreadId);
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
      setBannerError(err instanceof Error ? err.message : '压缩上下文失败');
    } finally {
      setCompacting(false);
    }
  };

  const handleRegionSelected = (region: PendingRegion) => {
    if (busy) return;
    if (!requireLlmKey('请先配置个人 LLM API Key，即可使用划词问 AI 与框选精读功能。')) {
      return;
    }
    updateRightCollapsed(false);
    setPendingRegion(region);
    setActiveAnnotationId(null);
    setActiveThreadId(null);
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

    const payload: AskStreamRequest = { question: effectiveQuestion };
    if (hasImages && attachedImages) {
      payload.images = attachedImages.map((img) => ({
        data_url: img.dataUrl,
        name: img.name,
      }));
    }
    if (overrideRegion) {
      payload.region = { pdf_page: overrideRegion.pdf_page, bbox: overrideRegion.bbox };
      if (overrideRegion.selected_text) {
        payload.selected_text = overrideRegion.selected_text;
      }
    } else if (activeThreadId) {
      payload.thread_id = activeThreadId;
    } else if (activeAnnotationId) {
      payload.annotation_id = activeAnnotationId;
    } else if (effectiveRegion) {
      payload.region = { pdf_page: effectiveRegion.pdf_page, bbox: effectiveRegion.bbox };
      if (effectiveRegion.selected_text) {
        payload.selected_text = effectiveRegion.selected_text;
      }
    }

    const userMsg: ChatMessage = {
      role: 'user',
      content: effectiveQuestion,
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
      if (finalResult.annotation_id) {
        setActiveAnnotationId(finalResult.annotation_id);
      }
      setPendingRegion(null);
      setLatestRun(finalResult);

      setMessages((prev) => {
        const next = [...prev];
        const lastIdx = next.length - 1;
        // 收到 done 后用持久化的鉴权 crop URL 回填刚刚发送的用户消息图片，替代临时 base64 预览。
        if (
          finalResult.user_images &&
          finalResult.user_images.length > 0 &&
          lastIdx >= 1 &&
          next[lastIdx - 1].role === 'user'
        ) {
          next[lastIdx - 1] = {
            ...next[lastIdx - 1],
            user_images: finalResult.user_images,
          };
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
        setPapers((prev) =>
          prev.map((p) =>
            p.paper_id === activePaperId ? { ...p, annotation_count: annRes.length } : p
          )
        );
      }
      if (thrRes) {
        setThreads(thrRes);
      }
    } catch (err) {
      const aborted = abortController.signal.aborted;
      const errText = aborted
        ? accumulatedContent || '已停止本次生成。'
        : `请求失败：${err instanceof Error ? err.message : '未知错误'}`;

      setMessages((prev) => {
        const next = [...prev];
        const lastIdx = next.length - 1;
        if (lastIdx >= 0 && next[lastIdx].role === 'assistant') {
          next[lastIdx] = {
            ...next[lastIdx],
            content: errText,
            isStreaming: false,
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

  const handleTranslateTextSelection = (region: PendingRegion) => {
    if (busy) return;
    if (!requireLlmKey('请先配置个人 LLM API Key，即可使用划词翻译功能。')) {
      return;
    }
    updateRightCollapsed(false);
    setActiveAnnotationId(null);
    setActiveThreadId(null);
    setPendingRegion(region);
    setMessages([]);
    setLatestRun(null);
    clearCitationHighlight();
    void sendQuestionInternal(
      '请将我选中的这段内容准确翻译为中文，保留专业术语',
      region
    );
  };

  return {
    messages,
    latestRun,
    busy,
    compacting,
    chatFocusTrigger,
    focusChatInput,
    abortChatStream,
    resetConversation,
    handleOpenAnnotation,
    handleOpenThread,
    handleNewThread,
    handleCompactThread,
    handleRegionSelected,
    handleAskHighlight,
    sendQuestionInternal,
    handleStopStreaming,
    handleTranslateTextSelection,
  };
}
