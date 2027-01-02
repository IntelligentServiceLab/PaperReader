import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { isAbortError } from '../../../api/client';
import { listPapersApi, removePaperApi } from '../../../api/papers';
import type { PaperItem, PaperStatusResponse, ThreadItem } from '../../../types/workbench';
import { readLastThreadForPaper } from '../storage';

interface UsePaperLifecycleOptions {
  navigate: NavigateFunction;
  routePaperId: string | undefined;
  busy: boolean;
  papers: PaperItem[];
  activePaperIdRef: { current: string | null };
  removingPaper: boolean;
  setRemovingPaper: Dispatch<SetStateAction<boolean>>;
  setPapers: Dispatch<SetStateAction<PaperItem[]>>;
  setActivePaperId: Dispatch<SetStateAction<string | null>>;
  setPaperIngestStatus: Dispatch<SetStateAction<PaperStatusResponse | null>>;
  setBannerError: Dispatch<SetStateAction<string | null>>;
  loadPaperNotes: (paperId: string) => Promise<ThreadItem[]>;
  resetPaperNotes: () => void;
  restoreThread: (threadId: string, paperId: string) => Promise<void>;
  abortChatStream: () => void;
  resetConversation: () => void;
  resetReaderForPaper: () => void;
  abortTranslationStreams: () => void;
  resetTranslationForPaper: () => void;
  loggingOut: boolean;
  setLoggingOut: Dispatch<SetStateAction<boolean>>;
  setSecurityOpen: Dispatch<SetStateAction<boolean>>;
  signOut: () => Promise<void>;
  signOutAll: () => Promise<void>;
}

/** 论文生命周期与路由协调：切换论文的全量状态重置、初始书架加载、路由同步、移除/上传与登出。 */
export function usePaperLifecycle({
  navigate,
  routePaperId,
  busy,
  papers,
  activePaperIdRef,
  removingPaper,
  setRemovingPaper,
  setPapers,
  setActivePaperId,
  setPaperIngestStatus,
  setBannerError,
  loadPaperNotes,
  resetPaperNotes,
  restoreThread,
  abortChatStream,
  resetConversation,
  resetReaderForPaper,
  abortTranslationStreams,
  resetTranslationForPaper,
  loggingOut,
  setLoggingOut,
  setSecurityOpen,
  signOut,
  signOutAll,
}: UsePaperLifecycleOptions) {
  const papersReqSeqRef = useRef(0);
  const papersAbortRef = useRef<AbortController | null>(null);

  const fetchLatestPapers = useCallback(async (): Promise<PaperItem[] | null> => {
    papersAbortRef.current?.abort();
    const controller = new AbortController();
    papersAbortRef.current = controller;
    const seq = ++papersReqSeqRef.current;

    try {
      const list = await listPapersApi(controller.signal);
      if (seq !== papersReqSeqRef.current) {
        return null;
      }
      setPapers(list);
      return list;
    } catch (err) {
      if (isAbortError(err)) {
        return null;
      }
      throw err;
    } finally {
      if (papersAbortRef.current === controller) {
        papersAbortRef.current = null;
      }
    }
  }, [setPapers]);

  const selectPaper = useCallback(
    async (paperId: string, syncUrl = true) => {
      abortChatStream();
      abortTranslationStreams();
      setBannerError(null);
      setPaperIngestStatus(null);
      // 同步写入 ref，确保紧随其后的 loadPaperNotes / 0ms 响应校验不会读到上一篇旧 ID
      activePaperIdRef.current = paperId;
      setActivePaperId(paperId);
      resetPaperNotes();
      resetConversation();
      resetReaderForPaper();
      resetTranslationForPaper();

      if (syncUrl) {
        navigate(`/reader/${encodeURIComponent(paperId)}`, { replace: true });
      }

      try {
        const loadedThreads = await loadPaperNotes(paperId);
        // 切回论文后若本地记忆的上次会话仍存在，则自动恢复加载（不强行展开折叠中的右栏）。
        const savedThreadId = readLastThreadForPaper(paperId);
        if (
          savedThreadId &&
          activePaperIdRef.current === paperId &&
          loadedThreads.some((t) => t.thread_id === savedThreadId)
        ) {
          await restoreThread(savedThreadId, paperId);
        }
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : '加载论文元数据失败');
      }
    },
    [
      navigate,
      activePaperIdRef,
      abortChatStream,
      abortTranslationStreams,
      setBannerError,
      setPaperIngestStatus,
      setActivePaperId,
      resetPaperNotes,
      resetConversation,
      resetReaderForPaper,
      resetTranslationForPaper,
      loadPaperNotes,
      restoreThread,
    ]
  );

  useEffect(() => {
    let cancelled = false;
    fetchLatestPapers()
      .then((list) => {
        if (cancelled || list === null) return;

        if (routePaperId) {
          const exists = list.some((p) => p.paper_id === routePaperId);
          if (exists) {
            void selectPaper(routePaperId, false);
          } else {
            navigate('/library', {
              replace: true,
              state: { notice: '未在你的书架中找到该论文' },
            });
          }
          return;
        }

        if (list.length > 0) {
          void selectPaper(list[0].paper_id, true);
        } else {
          navigate('/library', { replace: true });
        }
      })
      .catch((err) => {
        if (!cancelled && !isAbortError(err)) {
          setBannerError(err instanceof Error ? err.message : '加载论文列表失败');
        }
      });

    return () => {
      cancelled = true;
      papersReqSeqRef.current += 1;
      papersAbortRef.current?.abort();
      papersAbortRef.current = null;
      abortChatStream();
      abortTranslationStreams();
    };
    // Initial paper shelf fetch & route reconciliation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!routePaperId || !papers.length) return;
    if (routePaperId !== activePaperIdRef.current) {
      const exists = papers.some((p) => p.paper_id === routePaperId);
      if (exists) {
        void selectPaper(routePaperId, false);
      } else {
        navigate('/library', {
          replace: true,
          state: { notice: '未在你的书架中找到该论文' },
        });
      }
    }
  }, [routePaperId, papers, selectPaper, navigate, activePaperIdRef]);

  const handleRemovePaper = async (paperId: string) => {
    if (removingPaper || busy) return;
    setRemovingPaper(true);
    setBannerError(null);
    try {
      await removePaperApi(paperId);
      const updated = await fetchLatestPapers();
      if (updated === null) return;

      if (updated.length > 0) {
        await selectPaper(updated[0].paper_id, true);
      } else {
        abortChatStream();
        navigate('/library', { replace: true });
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '移除论文失败');
    } finally {
      setRemovingPaper(false);
    }
  };

  const handlePaperUploadedReady = async (paperId: string) => {
    const updated = await fetchLatestPapers();
    if (updated === null) return;
    await selectPaper(paperId, true);
  };

  const handleRefreshPapers = useCallback(async () => {
    await fetchLatestPapers();
  }, [fetchLatestPapers]);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    abortChatStream();
    try {
      await signOut();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  const handleLogoutAll = async () => {
    abortChatStream();
    await signOutAll();
    setSecurityOpen(false);
    navigate('/login', { replace: true });
  };

  return {
    selectPaper,
    handleRemovePaper,
    handlePaperUploadedReady,
    handleRefreshPapers,
    handleLogout,
    handleLogoutAll,
  };
}
