import { useCallback, useEffect, type Dispatch, type SetStateAction } from 'react';
import type { NavigateFunction } from 'react-router-dom';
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
  const selectPaper = useCallback(
    async (paperId: string, syncUrl = true) => {
      abortChatStream();
      abortTranslationStreams();
      setBannerError(null);
      setPaperIngestStatus(null);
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
    listPapersApi()
      .then((list) => {
        if (cancelled) return;
        setPapers(list);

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
        if (!cancelled) {
          setBannerError(err instanceof Error ? err.message : '加载论文列表失败');
        }
      });

    return () => {
      cancelled = true;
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
      const updated = await listPapersApi();
      setPapers(updated);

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
    const updated = await listPapersApi();
    setPapers(updated);
    await selectPaper(paperId, true);
  };

  const handleRefreshPapers = useCallback(async () => {
    const updated = await listPapersApi();
    setPapers(updated);
  }, [setPapers]);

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
