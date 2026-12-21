import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { fetchAiConfigApi } from '../../../api/aiConfig';
import {
  enablePaperAiApi,
  togglePaperCompletedApi,
} from '../../../api/papers';
import type { AiConfigStatus, PaperItem, PaperStatusResponse } from '../../../types/workbench';

interface UsePaperLibraryOptions {
  requireLlmKey: (reason: string) => boolean;
  setAiConfig: Dispatch<SetStateAction<AiConfigStatus | null>>;
  setBannerError: Dispatch<SetStateAction<string | null>>;
}

/** 书架列表与当前论文元数据：激活论文、解析状态派生、完成状态切换与后台 AI 解析启用。 */
export function usePaperLibrary({
  requireLlmKey,
  setAiConfig,
  setBannerError,
}: UsePaperLibraryOptions) {
  const [papers, setPapers] = useState<PaperItem[]>([]);
  const [activePaperId, setActivePaperId] = useState<string | null>(null);
  const [removingPaper, setRemovingPaper] = useState(false);
  const [togglingCompleted, setTogglingCompleted] = useState(false);
  const [paperIngestStatus, setPaperIngestStatus] = useState<PaperStatusResponse | null>(null);
  const [enablingAi, setEnablingAi] = useState(false);

  const papersRef = useRef<PaperItem[]>([]);
  const activePaperIdRef = useRef<string | null>(null);

  useEffect(() => {
    papersRef.current = papers;
    activePaperIdRef.current = activePaperId;
  }, [papers, activePaperId]);

  const activePaper = papers.find((p) => p.paper_id === activePaperId) ?? null;

  const activeParseStatus = (
    (paperIngestStatus?.paperId === activePaperId ? paperIngestStatus?.parseStatus : undefined) ??
    activePaper?.parse_status ??
    'READY'
  ).toUpperCase();
  const isIngesting =
    Boolean(activePaperId) &&
    (activeParseStatus === 'PROCESSING' || activeParseStatus === 'PENDING');
  const ingestPct = Math.min(
    100,
    Math.max(0, Math.round(paperIngestStatus?.progress ?? 0))
  );

  const handleTogglePaperCompleted = async () => {
    if (!activePaper || togglingCompleted) return;
    const nextCompleted = !activePaper.is_completed;
    const prevSnapshot = papers;
    setTogglingCompleted(true);
    setPapers((prev) =>
      prev.map((p) =>
        p.paper_id === activePaper.paper_id
          ? {
              ...p,
              is_completed: nextCompleted,
              completed_at: nextCompleted ? new Date().toISOString() : null,
            }
          : p
      )
    );
    try {
      const updated = await togglePaperCompletedApi(activePaper.paper_id, nextCompleted);
      setPapers((prev) =>
        prev.map((p) => (p.paper_id === activePaper.paper_id ? { ...p, ...updated } : p))
      );
    } catch (err) {
      setPapers(prevSnapshot);
      setBannerError(err instanceof Error ? err.message : '更新阅读状态失败');
    } finally {
      setTogglingCompleted(false);
    }
  };

  const handleEnablePaperAi = async () => {
    if (!activePaperId || enablingAi) return;
    if (!requireLlmKey('请先配置个人 LLM API Key，再启用论文后台 AI 解析。')) {
      return;
    }
    setEnablingAi(true);
    setBannerError(null);
    try {
      const statusResp = await enablePaperAiApi(activePaperId);
      const nextStatus = (statusResp.parseStatus || 'PROCESSING').toUpperCase();
      setPaperIngestStatus(statusResp);
      setPapers((prev) =>
        prev.map((p) =>
          p.paper_id === activePaperId
            ? { ...p, parse_status: nextStatus, error_message: statusResp.errorMessage ?? null }
            : p
        )
      );
      fetchAiConfigApi()
        .then((cfg) => setAiConfig(cfg))
        .catch(() => {});
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '启动 AI 解析失败');
    } finally {
      setEnablingAi(false);
    }
  };

  return {
    papers,
    setPapers: setPapers as Dispatch<SetStateAction<PaperItem[]>>,
    papersRef,
    activePaperId,
    setActivePaperId: setActivePaperId as Dispatch<SetStateAction<string | null>>,
    activePaperIdRef,
    activePaper,
    removingPaper,
    setRemovingPaper: setRemovingPaper as Dispatch<SetStateAction<boolean>>,
    togglingCompleted,
    paperIngestStatus,
    setPaperIngestStatus: setPaperIngestStatus as Dispatch<SetStateAction<PaperStatusResponse | null>>,
    activeParseStatus,
    isIngesting,
    ingestPct,
    enablingAi,
    handleTogglePaperCompleted,
    handleEnablePaperAi,
  };
}
