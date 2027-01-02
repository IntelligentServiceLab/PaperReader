import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  FileUp,
  Folder,
  LayoutGrid,
  List,
  Loader2,
  PanelLeft,
  Search,
  X,
} from 'lucide-react';
import { isAbortError } from '../api/client';
import {
  fetchPaperStatusApi,
  listPapersApi,
  removePaperApi,
  togglePaperCompletedApi,
  updatePaperReadingStatusApi,
} from '../api/papers';
import {
  batchOrganizePapersApi,
  createCollectionApi,
  createTagApi,
  deleteCollectionApi,
  deleteTagApi,
  listCollectionsApi,
  listTagsApi,
  setPaperCollectionsApi,
  setPaperTagsApi,
  updateCollectionApi,
  updateTagApi,
} from '../api/taxonomy';
import { PaperCard } from '../components/PaperCard';
import { PortalHeader } from '../components/PortalHeader';
import { RenamePaperModal } from '../components/RenamePaperModal';
import { UploadPaperModal } from '../components/UploadPaperModal';
import {
  type CoreLibraryView,
  LibrarySidebar,
} from '../components/library/LibrarySidebar';
import { PaperBulkActionBar } from '../components/library/PaperBulkActionBar';
import {
  type ClassifyModalMode,
  PaperClassifyPopover,
} from '../components/library/PaperClassifyPopover';
import { PaperContextMenu } from '../components/library/PaperContextMenu';
import { PaperFolderPopover } from '../components/library/PaperFolderPopover';
import { PaperTagPopover } from '../components/library/PaperTagPopover';
import {
  PaperTableView,
  type ShelfSort,
  type SortDir,
} from '../components/library/PaperTableView';
import type {
  CollectionItem,
  PaperItem,
  PaperStatusResponse,
  PaperTagItem,
  ReaderTheme,
  ReadingStatus,
  TagColor,
} from '../types/workbench';
import {
  collectCollectionSubtreeIds,
  getEffectiveReadingStatus,
  getProgressPct,
  getTagDotColor,
  isOnReadingShelf,
  READING_SHELF_LIMIT,
} from '../utils/taxonomy';
import { applyStoredTheme, readStoredTheme } from '../utils/theme';

type ViewMode = 'card' | 'list';

const VIEW_PREF_SHELF_KEY = 'pr_library_view_shelf';
const VIEW_PREF_LIST_KEY = 'pr_library_view_list';

function readViewPref(key: string, fallback: ViewMode): ViewMode {
  try {
    const val = localStorage.getItem(key);
    if (val === 'card' || val === 'list') return val;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function writeViewPref(key: string, mode: ViewMode): void {
  try {
    localStorage.setItem(key, mode);
  } catch {
    // ignore storage errors
  }
}

function isPaperProcessing(p: PaperItem): boolean {
  return p.parse_status === 'PROCESSING' || p.parse_status === 'PENDING';
}

interface ClassifyDialogState {
  mode: ClassifyModalMode;
  paper?: PaperItem;
  nonce: number;
}

interface AnchoredPopoverState {
  kind: 'tag' | 'folder';
  paperId: string;
  anchorRect: DOMRect;
}

interface ContextMenuState {
  paperId: string;
  x: number;
  y: number;
}

const DRAG_MIME_TYPE = 'application/x-paper-reader-ids';

const VIEW_PARAM_TO_CORE: Record<string, CoreLibraryView> = {
  reading: 'READING',
  all: 'ALL',
  unclassified: 'UNCLASSIFIED',
  completed: 'COMPLETED',
};

const CORE_TO_VIEW_PARAM: Record<CoreLibraryView, string> = {
  READING: 'reading',
  ALL: 'all',
  UNCLASSIFIED: 'unclassified',
  COMPLETED: 'completed',
};

function parseCoreViewParam(raw: string | null): CoreLibraryView {
  if (!raw) return 'READING';
  return VIEW_PARAM_TO_CORE[raw.toLowerCase()] ?? 'READING';
}

function parseFolderParam(raw: string | null): number | null {
  if (!raw) return null;
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function parseTagsParam(raw: string | null): number[] {
  if (!raw) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const part of raw.split(',')) {
    const num = Number(part.trim());
    if (Number.isInteger(num) && num > 0 && !seen.has(num)) {
      seen.add(num);
      out.push(num);
    }
  }
  return out;
}

export function LibraryPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const [theme, setTheme] = useState<ReaderTheme>(() => readStoredTheme());
  const [papers, setPapers] = useState<PaperItem[]>([]);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [tags, setTags] = useState<PaperTagItem[]>([]);
  const [loading, setLoading] = useState(true);

  // 导航状态唯一事实源：URL Search Params（支持刷新保持、前进/后退与直观返回）
  const activeCoreView = useMemo(
    () => parseCoreViewParam(searchParams.get('view')),
    [searchParams]
  );
  const selectedCollectionId = useMemo(
    () => parseFolderParam(searchParams.get('folder')),
    [searchParams]
  );
  const selectedTagIds = useMemo(
    () => parseTagsParam(searchParams.get('tags')),
    [searchParams]
  );

  const updateNavParams = useCallback(
    (
      patch: {
        view?: CoreLibraryView;
        folder?: number | null;
        tags?: number[];
      },
      options?: { replace?: boolean }
    ) => {
      const next = new URLSearchParams(searchParams);
      if (patch.view !== undefined) {
        if (patch.view === 'READING') next.delete('view');
        else next.set('view', CORE_TO_VIEW_PARAM[patch.view]);
      }
      if (patch.folder !== undefined) {
        if (patch.folder === null) next.delete('folder');
        else next.set('folder', String(patch.folder));
      }
      if (patch.tags !== undefined) {
        if (patch.tags.length === 0) next.delete('tags');
        else next.set('tags', patch.tags.join(','));
      }
      setSearchParams(next, { replace: options?.replace ?? false });
    },
    [searchParams, setSearchParams]
  );

  const [sortBy, setSortBy] = useState<ShelfSort>('recent');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [searchQuery, setSearchQuery] = useState('');

  const [shelfViewMode, setShelfViewMode] = useState<ViewMode>(() =>
    readViewPref(VIEW_PREF_SHELF_KEY, 'card')
  );
  const [libraryViewMode, setLibraryViewMode] = useState<ViewMode>(() =>
    readViewPref(VIEW_PREF_LIST_KEY, 'list')
  );

  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [classifyDialog, setClassifyDialog] = useState<ClassifyDialogState | null>(null);
  const [anchoredPopover, setAnchoredPopover] = useState<AnchoredPopoverState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const draggedPaperIdsRef = useRef<string[]>([]);

  const [liveStatusMap, setLiveStatusMap] = useState<Record<string, PaperStatusResponse>>({});
  const [removingPaperId, setRemovingPaperId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<PaperItem | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoToast, setInfoToast] = useState<{
    message: string;
    action?: { label: string; onClick: () => void };
    secondaryAction?: { label: string; onClick: () => void };
  } | null>(null);
  const [completedDialog, setCompletedDialog] = useState<{
    title: string;
    description: string;
    onUndo?: () => void;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const papersReqSeqRef = useRef(0);
  const papersAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    applyStoredTheme(theme);
  }, [theme]);

  useEffect(() => {
    const state = location.state as { notice?: string } | null;
    if (state?.notice) {
      setErrorBanner(state.notice);
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.pathname, location.state, navigate]);

  useEffect(() => {
    if (!sidebarOpen && !completedDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (completedDialog) {
          setCompletedDialog(null);
          return;
        }
        if (!anchoredPopover && !contextMenu && !classifyDialog) {
          setSidebarOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen, completedDialog, anchoredPopover, contextMenu, classifyDialog]);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setInfoToast(null);
  }, []);

  const showNotice = useCallback(
    (
      message: string,
      options?: {
        action?: { label: string; onClick: () => void };
        secondaryAction?: { label: string; onClick: () => void };
        durationMs?: number;
      }
    ) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setInfoToast({
        message,
        action: options?.action,
        secondaryAction: options?.secondaryAction,
      });
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setInfoToast(null);
      }, options?.durationMs ?? 3600);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      papersReqSeqRef.current += 1;
      papersAbortRef.current?.abort();
      papersAbortRef.current = null;
    };
  }, []);

  const loadAll = useCallback(async (showSpinner = false) => {
    papersAbortRef.current?.abort();
    const controller = new AbortController();
    papersAbortRef.current = controller;
    const seq = ++papersReqSeqRef.current;

    if (showSpinner) setLoading(true);
    try {
      const [paperList, colList, tagList] = await Promise.all([
        listPapersApi(controller.signal),
        listCollectionsApi().catch(() => [] as CollectionItem[]),
        listTagsApi().catch(() => [] as PaperTagItem[]),
      ]);
      if (seq !== papersReqSeqRef.current) return;
      setPapers(paperList);
      setCollections(colList);
      setTags(tagList);
    } catch (err) {
      if (isAbortError(err) || seq !== papersReqSeqRef.current) return;
      setErrorBanner(err instanceof Error ? err.message : '加载论文库失败');
    } finally {
      if (papersAbortRef.current === controller) {
        papersAbortRef.current = null;
      }
      if (showSpinner && seq === papersReqSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const reloadPapersOnly = useCallback(async () => {
    papersAbortRef.current?.abort();
    const controller = new AbortController();
    papersAbortRef.current = controller;
    const seq = ++papersReqSeqRef.current;

    try {
      const list = await listPapersApi(controller.signal);
      if (seq !== papersReqSeqRef.current) return;
      setPapers(list);
    } catch (err) {
      if (isAbortError(err) || seq !== papersReqSeqRef.current) return;
      setErrorBanner(err instanceof Error ? err.message : '刷新论文列表失败');
    } finally {
      if (papersAbortRef.current === controller) {
        papersAbortRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    void loadAll(true);
  }, [loadAll]);

  // Background poll every 2.5s while any paper is PROCESSING / PENDING
  useEffect(() => {
    const processingPapers = papers.filter(isPaperProcessing);
    if (!processingPapers.length) return;

    let cancelled = false;
    const poll = async () => {
      let anyFinished = false;
      const updates: Record<string, PaperStatusResponse> = {};

      await Promise.all(
        processingPapers.map(async (p) => {
          try {
            const st = await fetchPaperStatusApi(p.paper_id);
            updates[p.paper_id] = st;
            if (st.parseStatus === 'READY' || st.parseStatus === 'FAILED') {
              anyFinished = true;
            }
          } catch {
            // Ignore transient poll errors
          }
        })
      );

      if (cancelled) return;
      if (Object.keys(updates).length > 0) {
        setLiveStatusMap((prev) => ({ ...prev, ...updates }));
      }
      if (anyFinished) {
        await reloadPapersOnly();
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 2500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [papers, reloadPapersOnly]);

  const collectionsById = useMemo(() => {
    const map = new Map<number, CollectionItem>();
    for (const c of collections) map.set(c.id, c);
    return map;
  }, [collections]);

  const tagsById = useMemo(() => {
    const map = new Map<number, PaperTagItem>();
    for (const t of tags) map.set(t.id, t);
    return map;
  }, [tags]);

  const counts = useMemo(() => {
    let reading = 0;
    let completed = 0;
    let unclassified = 0;
    for (const p of papers) {
      const status = getEffectiveReadingStatus(p);
      if (status === 'COMPLETED' || p.is_completed) completed += 1;
      else if (status === 'READING') reading += 1;
      if ((p.collection_ids ?? []).length === 0) unclassified += 1;
    }
    return {
      reading,
      all: papers.length,
      unclassified,
      completed,
    };
  }, [papers]);

  // 实时计算每个合集（含子孙合集去重）与每个标签的篇数
  const collectionPaperCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const col of collections) {
      const subtree = collectCollectionSubtreeIds(collections, col.id);
      let cnt = 0;
      for (const p of papers) {
        if ((p.collection_ids ?? []).some((cid) => subtree.has(cid))) {
          cnt += 1;
        }
      }
      map.set(col.id, cnt);
    }
    return map;
  }, [collections, papers]);

  const tagPaperCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const p of papers) {
      for (const tid of p.tag_ids ?? []) {
        map.set(tid, (map.get(tid) ?? 0) + 1);
      }
    }
    return map;
  }, [papers]);

  const activeCollectionSubtree = useMemo(() => {
    if (selectedCollectionId === null) return null;
    return collectCollectionSubtreeIds(collections, selectedCollectionId);
  }, [collections, selectedCollectionId]);

  const isShelfMode = selectedCollectionId === null && selectedTagIds.length === 0 && activeCoreView === 'READING';
  const viewMode: ViewMode = isShelfMode ? shelfViewMode : libraryViewMode;

  const handleSetViewMode = (mode: ViewMode) => {
    if (isShelfMode) {
      setShelfViewMode(mode);
      writeViewPref(VIEW_PREF_SHELF_KEY, mode);
    } else {
      setLibraryViewMode(mode);
      writeViewPref(VIEW_PREF_LIST_KEY, mode);
    }
  };

  const visiblePapers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const filtered = papers.filter((p) => {
      if (selectedCollectionId !== null && activeCollectionSubtree) {
        if (!(p.collection_ids ?? []).some((cid) => activeCollectionSubtree.has(cid))) {
          return false;
        }
      } else if (activeCoreView === 'READING') {
        if (!isOnReadingShelf(p)) return false;
      } else if (activeCoreView === 'UNCLASSIFIED') {
        if ((p.collection_ids ?? []).length > 0) return false;
      } else if (activeCoreView === 'COMPLETED') {
        const st = getEffectiveReadingStatus(p);
        if (st !== 'COMPLETED' && !p.is_completed) return false;
      }

      if (selectedTagIds.length > 0) {
        const paperTagSet = new Set(p.tag_ids ?? []);
        for (const tid of selectedTagIds) {
          if (!paperTagSet.has(tid)) return false;
        }
      }

      if (!q) return true;
      const haystacks = [
        p.title ?? '',
        p.alias_title ?? '',
        p.original_title ?? '',
        p.file_name ?? '',
        p.paper_id,
      ];
      return haystacks.some((h) => h.toLowerCase().includes(q));
    });

    const sorted = [...filtered];
    const dirFactor = sortDir === 'asc' ? 1 : -1;
    sorted.sort((a, b) => {
      if (sortBy === 'title') {
        const ta = (a.title || a.alias_title || a.original_title || a.paper_id).toLowerCase();
        const tb = (b.title || b.alias_title || b.original_title || b.paper_id).toLowerCase();
        return ta.localeCompare(tb, 'zh-CN') * dirFactor;
      }
      if (sortBy === 'annotations') {
        return ((a.annotation_count ?? 0) - (b.annotation_count ?? 0)) * dirFactor;
      }
      if (sortBy === 'progress') {
        return (getProgressPct(a) - getProgressPct(b)) * dirFactor;
      }
      const ta = a.last_opened_at
        ? new Date(a.last_opened_at).getTime()
        : a.updated_at
          ? new Date(a.updated_at).getTime()
          : 0;
      const tb = b.last_opened_at
        ? new Date(b.last_opened_at).getTime()
        : b.updated_at
          ? new Date(b.updated_at).getTime()
          : 0;
      return (ta - tb) * dirFactor;
    });
    return sorted;
  }, [
    papers,
    activeCoreView,
    selectedCollectionId,
    activeCollectionSubtree,
    selectedTagIds,
    searchQuery,
    sortBy,
    sortDir,
  ]);

  // 所见即所选（WYSIWYG Selection Scope）：统一以可见论文交集作为全链路唯一事实源
  const visiblePaperIdSet = useMemo(
    () => new Set(visiblePapers.map((p) => p.paper_id)),
    [visiblePapers]
  );

  const effectiveSelectedIds = useMemo(() => {
    if (selectedIds.size === 0 || visiblePaperIdSet.size === 0) {
      return new Set<string>();
    }
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (visiblePaperIdSet.has(id)) next.add(id);
    }
    return next;
  }, [selectedIds, visiblePaperIdSet]);

  // 过滤/视图变化或删除论文导致存在隐藏选中项时，同步裁剪底层 selectedIds（零幽灵复活、无 Effect 级联）
  if (selectedIds.size !== effectiveSelectedIds.size) {
    setSelectedIds(effectiveSelectedIds);
  }

  const handleSortHeaderClick = (col: ShelfSort) => {
    if (sortBy === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'title' ? 'asc' : 'desc');
    }
  };

  const handleToggleSelect = (paperId: string) => {
    if (!visiblePaperIdSet.has(paperId)) return;
    setSelectedIds((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        if (visiblePaperIdSet.has(id)) next.add(id);
      }
      if (next.has(paperId)) next.delete(paperId);
      else next.add(paperId);
      return next;
    });
  };

  const handleToggleSelectAllVisible = () => {
    const visibleIds = visiblePapers.map((p) => p.paper_id);
    const allSelected =
      visibleIds.length > 0 && visibleIds.every((id) => effectiveSelectedIds.has(id));
    setSelectedIds(allSelected ? new Set() : new Set(visibleIds));
  };

  const handleOpenReader = (paperId: string) => {
    navigate(`/reader/${encodeURIComponent(paperId)}`);
  };

  const handleToggleCompleted = async (paperId: string, nextCompleted: boolean) => {
    const prevSnapshot = papers;
    const prevPaper = prevSnapshot.find((p) => p.paper_id === paperId);
    setErrorBanner(null);
    setPapers((prev) =>
      prev.map((p) =>
        p.paper_id === paperId
          ? {
              ...p,
              is_completed: nextCompleted,
              reading_status: nextCompleted ? 'COMPLETED' : 'READING',
              completed_at: nextCompleted ? new Date().toISOString() : null,
            }
          : p
      )
    );
    try {
      await togglePaperCompletedApi(paperId, nextCompleted);
      await reloadPapersOnly();
      if (nextCompleted) {
        const displayTitle =
          prevPaper?.title || prevPaper?.alias_title || prevPaper?.original_title || '该论文';
        const prevStatus = prevPaper ? getEffectiveReadingStatus(prevPaper) : 'READING';
        setCompletedDialog({
          title: '已移入「已读完」',
          description: `「${displayTitle}」已从「在读书架」移出，你可以在左上角展开侧边栏 →「已读完」中随时查看或恢复。`,
          onUndo: () => {
            setCompletedDialog(null);
            void (prevStatus === 'LIBRARY'
              ? updatePaperReadingStatusApi(paperId, 'LIBRARY')
              : togglePaperCompletedApi(paperId, false)
            )
              .then(() => reloadPapersOnly())
              .catch((err) =>
                setErrorBanner(err instanceof Error ? err.message : '撤销失败')
              );
          },
        });
      } else {
        showNotice('已移回「在读书架」', {
          durationMs: 5000,
          action: {
            label: '去查看',
            onClick: () => {
              dismissToast();
              updateNavParams({ view: 'READING', folder: null });
            },
          },
        });
      }
    } catch (err) {
      setPapers(prevSnapshot);
      setErrorBanner(err instanceof Error ? err.message : '更新阅读完成状态失败');
    }
  };

  const handleChangeReadingStatus = async (paperId: string, next: ReadingStatus) => {
    const prevPaper = papers.find((p) => p.paper_id === paperId);
    const prevStatus = prevPaper ? getEffectiveReadingStatus(prevPaper) : 'LIBRARY';
    setErrorBanner(null);
    try {
      await updatePaperReadingStatusApi(paperId, next);
      await reloadPapersOnly();
      if (next === 'READING') {
        showNotice(
          counts.reading >= READING_SHELF_LIMIT
            ? '已移入在读书架（超额时最久未读篇已自动移回论文库）'
            : '已移入在读书架'
        );
      } else if (next === 'LIBRARY') {
        showNotice('已移回论文库');
      } else {
        const displayTitle =
          prevPaper?.title || prevPaper?.alias_title || prevPaper?.original_title || '该论文';
        setCompletedDialog({
          title: '已移入「已读完」',
          description: `「${displayTitle}」已归档至「已读完」，你可以在左上角展开侧边栏 →「已读完」中随时查看或恢复。`,
          onUndo: () => {
            setCompletedDialog(null);
            void updatePaperReadingStatusApi(paperId, prevStatus)
              .then(() => reloadPapersOnly())
              .catch((err) =>
                setErrorBanner(err instanceof Error ? err.message : '撤销失败')
              );
          },
        });
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '更新状态失败');
    }
  };

  const handleRemovePaper = async (paperId: string) => {
    if (removingPaperId) return;
    setRemovingPaperId(paperId);
    setErrorBanner(null);
    try {
      await removePaperApi(paperId);
      setPapers((prev) => prev.filter((p) => p.paper_id !== paperId));
      setSelectedIds((prev) => {
        if (!prev.has(paperId)) return prev;
        const next = new Set(prev);
        next.delete(paperId);
        return next;
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '移除论文失败');
    } finally {
      setRemovingPaperId(null);
    }
  };

  // ==================== Collections & Tags CRUD ====================

  const handleCreateCollection = async (name: string, parentId: number | null) => {
    setErrorBanner(null);
    try {
      const created = await createCollectionApi({ name, parent_id: parentId });
      setCollections((prev) => [...prev, created]);
      return created;
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '创建合集失败');
      throw err;
    }
  };

  const handleRenameCollection = async (id: number, name: string) => {
    setErrorBanner(null);
    try {
      const updated = await updateCollectionApi(id, { name });
      setCollections((prev) => prev.map((c) => (c.id === id ? { ...c, ...updated } : c)));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '重命名合集失败');
      throw err;
    }
  };

  const handleDeleteCollection = async (id: number) => {
    setErrorBanner(null);
    try {
      const res = await deleteCollectionApi(id);
      const removedSet = new Set(res.deleted_collection_ids ?? [id]);
      setCollections((prev) => prev.filter((c) => !removedSet.has(c.id)));
      setPapers((prev) =>
        prev.map((p) => ({
          ...p,
          collection_ids: (p.collection_ids ?? []).filter((cid) => !removedSet.has(cid)),
        }))
      );
      if (selectedCollectionId !== null && removedSet.has(selectedCollectionId)) {
        updateNavParams({ folder: null }, { replace: true });
      }
      showNotice('已删除合集（论文已保留在全部论文库）');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '删除合集失败');
    }
  };

  const handleCreateTag = async (name: string, color: TagColor) => {
    setErrorBanner(null);
    try {
      const created = await createTagApi({ name, color });
      setTags((prev) => [...prev, created]);
      return created;
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '创建标签失败');
      throw err;
    }
  };

  const handleUpdateTag = async (id: number, name: string, color: TagColor) => {
    setErrorBanner(null);
    try {
      const updated = await updateTagApi(id, { name, color });
      setTags((prev) => prev.map((t) => (t.id === id ? { ...t, ...updated } : t)));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '更新标签失败');
      throw err;
    }
  };

  const handleDeleteTag = async (id: number) => {
    setErrorBanner(null);
    try {
      await deleteTagApi(id);
      setTags((prev) => prev.filter((t) => t.id !== id));
      if (selectedTagIds.includes(id)) {
        updateNavParams(
          { tags: selectedTagIds.filter((tid) => tid !== id) },
          { replace: true }
        );
      }
      setPapers((prev) =>
        prev.map((p) => ({
          ...p,
          tag_ids: (p.tag_ids ?? []).filter((tid) => tid !== id),
        }))
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '删除标签失败');
    }
  };

  // ==================== Direct File-Style Tag / Folder / Drag Ops ====================

  const handleTogglePaperTag = async (paperId: string, tagId: number, attach: boolean) => {
    const target = papers.find((p) => p.paper_id === paperId);
    if (!target) return;
    const prevIds = target.tag_ids ?? [];
    const nextSet = new Set(prevIds);
    if (attach) nextSet.add(tagId);
    else nextSet.delete(tagId);
    const nextIds = Array.from(nextSet);

    setPapers((prev) =>
      prev.map((p) => (p.paper_id === paperId ? { ...p, tag_ids: nextIds } : p))
    );
    try {
      await setPaperTagsApi(paperId, nextIds);
    } catch (err) {
      setPapers((prev) =>
        prev.map((p) => (p.paper_id === paperId ? { ...p, tag_ids: prevIds } : p))
      );
      setErrorBanner(err instanceof Error ? err.message : '更新论文标签失败');
    }
  };

  const handleTogglePaperFolder = async (paperId: string, colId: number, attach: boolean) => {
    const target = papers.find((p) => p.paper_id === paperId);
    if (!target) return;
    const prevIds = target.collection_ids ?? [];
    const nextSet = new Set(prevIds);
    if (attach) nextSet.add(colId);
    else nextSet.delete(colId);
    const nextIds = Array.from(nextSet);

    setPapers((prev) =>
      prev.map((p) => (p.paper_id === paperId ? { ...p, collection_ids: nextIds } : p))
    );
    try {
      await setPaperCollectionsApi(paperId, nextIds);
      showNotice(attach ? '已加入合集' : '已移出合集');
    } catch (err) {
      setPapers((prev) =>
        prev.map((p) => (p.paper_id === paperId ? { ...p, collection_ids: prevIds } : p))
      );
      setErrorBanner(err instanceof Error ? err.message : '更新合集失败');
    }
  };

  const handleMovePaperToFolder = async (paperId: string, targetCollectionId: number | null) => {
    const target = papers.find((p) => p.paper_id === paperId);
    if (!target) return;
    const prevIds = target.collection_ids ?? [];
    const nextIds = targetCollectionId === null ? [] : [targetCollectionId];

    setPapers((prev) =>
      prev.map((p) => (p.paper_id === paperId ? { ...p, collection_ids: nextIds } : p))
    );
    try {
      await setPaperCollectionsApi(paperId, nextIds);
      const colName =
        targetCollectionId !== null ? collectionsById.get(targetCollectionId)?.name : null;
      showNotice(colName ? `已移至「${colName}」` : '已移回未分类');
    } catch (err) {
      setPapers((prev) =>
        prev.map((p) => (p.paper_id === paperId ? { ...p, collection_ids: prevIds } : p))
      );
      setErrorBanner(err instanceof Error ? err.message : '移动论文失败');
    }
  };

  const handleDragStartPapers = (paperId: string, e: DragEvent<HTMLElement>) => {
    const ids = effectiveSelectedIds.has(paperId)
      ? Array.from(effectiveSelectedIds)
      : [paperId];
    draggedPaperIdsRef.current = ids;
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData(DRAG_MIME_TYPE, JSON.stringify(ids));
    e.dataTransfer.setData('text/plain', ids.join(','));
  };

  const extractDraggedIds = (e: DragEvent<HTMLElement>): string[] => {
    const raw = e.dataTransfer.getData(DRAG_MIME_TYPE);
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((x): x is string => typeof x === 'string' && x.length > 0);
        }
      } catch {
        // fallback to ref
      }
    }
    return draggedPaperIdsRef.current;
  };

  const handleDropOnCore = async (view: CoreLibraryView, e: DragEvent<HTMLElement>) => {
    const ids = extractDraggedIds(e);
    if (!ids.length) return;
    draggedPaperIdsRef.current = [];
    setErrorBanner(null);

    try {
      if (view === 'UNCLASSIFIED') {
        const allColIds = collections.map((c) => c.id);
        if (allColIds.length > 0) {
          await batchOrganizePapersApi({
            paper_ids: ids,
            remove_collection_ids: allColIds,
          });
        }
        await reloadPapersOnly();
        showNotice(`已将 ${ids.length} 篇论文移回未分类`);
      } else if (view === 'READING' || view === 'COMPLETED') {
        const res = await batchOrganizePapersApi({
          paper_ids: ids,
          reading_status: view,
        });
        await reloadPapersOnly();
        if (view === 'READING' && res.demoted_paper_ids.length > 0) {
          showNotice(
            `已移入在读书架，${res.demoted_paper_ids.length} 篇最久未读论文已自动移回论文库`
          );
        } else if (view === 'COMPLETED') {
          setCompletedDialog({
            title: `已将 ${ids.length} 篇论文移入「已读完」`,
            description: '这些论文已归档，你可以在左上角展开侧边栏 →「已读完」中随时查看或恢复。',
          });
        } else {
          showNotice(`已将 ${ids.length} 篇论文移入在读书架`);
        }
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '拖拽操作失败');
    }
  };

  const handleDropOnCollection = async (targetColId: number, e: DragEvent<HTMLElement>) => {
    const ids = extractDraggedIds(e);
    if (!ids.length) return;
    draggedPaperIdsRef.current = [];
    setErrorBanner(null);

    const copyMode = e.ctrlKey || e.metaKey;
    const isMoveFromCurrentFolder =
      !copyMode && selectedCollectionId !== null && selectedCollectionId !== targetColId;

    try {
      await batchOrganizePapersApi({
        paper_ids: ids,
        add_collection_ids: [targetColId],
        ...(isMoveFromCurrentFolder ? { remove_collection_ids: [selectedCollectionId] } : {}),
      });
      await reloadPapersOnly();
      const colName = collectionsById.get(targetColId)?.name ?? '目标合集';
      showNotice(
        isMoveFromCurrentFolder
          ? `已将 ${ids.length} 篇论文移至「${colName}」`
          : `已将 ${ids.length} 篇论文放入「${colName}」`
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '拖拽归类失败');
    }
  };

  const handleToggleTagFilter = (tagId: number) => {
    const next = selectedTagIds.includes(tagId)
      ? selectedTagIds.filter((id) => id !== tagId)
      : [...selectedTagIds, tagId];
    updateNavParams({ tags: next });
  };

  // ==================== Batch Organize ====================

  const runBatchStatus = async (status: ReadingStatus) => {
    const ids = Array.from(effectiveSelectedIds);
    if (!ids.length || bulkBusy) return;
    setBulkBusy(true);
    setErrorBanner(null);
    try {
      const res = await batchOrganizePapersApi({
        paper_ids: ids,
        reading_status: status,
      });
      await reloadPapersOnly();
      setSelectedIds(new Set());
      if (status === 'READING' && res.demoted_paper_ids.length > 0) {
        showNotice(
          `已移入在读书架，${res.demoted_paper_ids.length} 篇最久未读论文已自动移回论文库`
        );
      } else if (status === 'COMPLETED') {
        setCompletedDialog({
          title: `已将 ${res.updated_count} 篇论文移入「已读完」`,
          description: '这些论文已归档，你可以在左上角展开侧边栏 →「已读完」中随时查看或恢复。',
        });
      } else {
        const label = status === 'READING' ? '移入在读书架' : '移回论文库';
        showNotice(`已将 ${res.updated_count} 篇论文${label}`);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '批量更新状态失败');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleConfirmClassify = async (collectionIds: number[], tagIds: number[]) => {
    if (!classifyDialog) return;
    setErrorBanner(null);
    try {
      if (classifyDialog.mode === 'single' && classifyDialog.paper) {
        const paperId = classifyDialog.paper.paper_id;
        await Promise.all([
          setPaperCollectionsApi(paperId, collectionIds),
          setPaperTagsApi(paperId, tagIds),
        ]);
        setPapers((prev) =>
          prev.map((p) =>
            p.paper_id === paperId
              ? { ...p, collection_ids: collectionIds, tag_ids: tagIds }
              : p
          )
        );
        showNotice('已更新论文分类与标签');
      } else {
        const ids = Array.from(effectiveSelectedIds);
        if (!ids.length) return;
        if (classifyDialog.mode === 'batch-collections') {
          if (collectionIds.length === 0) return;
          await batchOrganizePapersApi({
            paper_ids: ids,
            add_collection_ids: collectionIds,
          });
          showNotice(`已将 ${ids.length} 篇论文加入合集`);
        } else {
          if (tagIds.length === 0) return;
          await batchOrganizePapersApi({
            paper_ids: ids,
            add_tag_ids: tagIds,
          });
          showNotice(`已为 ${ids.length} 篇论文添加标签`);
        }
        await reloadPapersOnly();
        setSelectedIds(new Set());
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '保存分类失败');
      throw err;
    }
  };

  const selectedCollection =
    selectedCollectionId !== null ? collectionsById.get(selectedCollectionId) : undefined;

  // 当前合集的完整父级路径链 [根合集, ..., 父合集, 当前合集]，用于文件管理器式面包屑与返回上一级
  const collectionBreadcrumbs = useMemo(() => {
    if (selectedCollectionId === null) return [] as CollectionItem[];
    const chain: CollectionItem[] = [];
    const visited = new Set<number>();
    let cur = collectionsById.get(selectedCollectionId);
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      chain.unshift(cur);
      cur = cur.parent_id !== null ? collectionsById.get(cur.parent_id) : undefined;
    }
    return chain;
  }, [selectedCollectionId, collectionsById]);

  // 当前合集下的直属子合集（用于在主工作区像文件夹一样直接点击进入）
  const directChildCollections = useMemo(() => {
    if (selectedCollectionId === null) return [] as CollectionItem[];
    return collections
      .filter((c) => c.parent_id === selectedCollectionId)
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id);
  }, [collections, selectedCollectionId]);

  const handleEnterCollection = (colId: number | null) => {
    updateNavParams({ folder: colId });
  };

  const handleSelectCoreView = (view: CoreLibraryView) => {
    updateNavParams({ view, folder: null });
  };

  const handleNavigateBack = () => {
    if (selectedCollectionId !== null) {
      const current = collectionsById.get(selectedCollectionId);
      if (current?.parent_id != null && collectionsById.has(current.parent_id)) {
        updateNavParams({ folder: current.parent_id });
      } else {
        updateNavParams({ folder: null });
      }
      return;
    }
    if (selectedTagIds.length > 0) {
      updateNavParams({ tags: [] });
      return;
    }
    if (activeCoreView !== 'READING') {
      updateNavParams({ view: 'READING' });
    }
  };

  const returnRootLabel =
    activeCoreView === 'READING'
      ? '在读书架'
      : activeCoreView === 'UNCLASSIFIED'
        ? '未分类'
        : activeCoreView === 'COMPLETED'
          ? '已读完'
          : '全部论文库';

  const canGoBack =
    selectedCollectionId !== null ||
    selectedTagIds.length > 0 ||
    activeCoreView !== 'READING';

  const currentViewTitle = selectedCollection
    ? selectedCollection.name
    : activeCoreView === 'READING'
      ? '在读书架'
      : activeCoreView === 'UNCLASSIFIED'
        ? '未分类'
        : activeCoreView === 'COMPLETED'
          ? '已读完'
          : '全部论文库';

  const currentViewSubtitle = selectedCollection
    ? `当前视图 ${visiblePapers.length} 篇（含子合集）`
    : activeCoreView === 'READING'
      ? `精读工作桌 · ${counts.reading} / ${READING_SHELF_LIMIT} 篇`
      : activeCoreView === 'UNCLASSIFIED'
        ? `${visiblePapers.length} 篇尚未归入合集的文献`
        : activeCoreView === 'COMPLETED'
          ? `${visiblePapers.length} 篇已完成精读`
          : `全量文献库共 ${counts.all} 篇 · ${counts.reading} 篇在读 · ${counts.completed} 篇已读完`;

  const hasActiveFilters =
    selectedCollectionId !== null || selectedTagIds.length > 0 || searchQuery.trim().length > 0;

  return (
    <div className="themed-shell min-h-screen bg-[#F8F7F4] text-[#1F2328] flex flex-col">
      <PortalHeader
        activeSection="library"
        theme={theme}
        onThemeChange={setTheme}
        extraActions={
          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            title="上传 PDF"
            aria-label="上传 PDF"
            className="ios-press night-solid-amber h-8.5 w-8.5 min-[420px]:w-auto min-[420px]:px-3.5 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[12.5px] font-medium whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
          >
            <FileUp className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden min-[420px]:inline">上传 PDF</span>
          </button>
        }
      />

      <div className="flex-1 flex items-start min-w-0">
        <LibrarySidebar
          activeCoreView={activeCoreView}
          selectedCollectionId={selectedCollectionId}
          selectedTagIds={selectedTagIds}
          counts={counts}
          collections={collections}
          collectionPaperCounts={collectionPaperCounts}
          tags={tags}
          tagPaperCounts={tagPaperCounts}
          open={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          onSelectCoreView={handleSelectCoreView}
          onSelectCollection={handleEnterCollection}
          onToggleTag={handleToggleTagFilter}
          onCreateCollection={async (name, parentId) => {
            await handleCreateCollection(name, parentId);
          }}
          onRenameCollection={handleRenameCollection}
          onDeleteCollection={handleDeleteCollection}
          onCreateTag={async (name, color) => {
            await handleCreateTag(name, color);
          }}
          onUpdateTag={handleUpdateTag}
          onDeleteTag={handleDeleteTag}
          onDropPapersOnCore={(view, e) => void handleDropOnCore(view, e)}
          onDropPapersOnCollection={(colId, e) => void handleDropOnCollection(colId, e)}
        />

        {/* Main Content: Container Query (@container) picks 1/2/3 cols based on ACTUAL remaining space */}
        <main className="@container flex-1 min-w-0">
          <div
            className={`w-full mx-auto px-4 sm:px-6 py-7 pb-24 space-y-5 ${
              viewMode === 'card'
                ? 'max-w-[1280px] @[700px]:max-w-[864px] @[1200px]:max-w-[1280px]'
                : 'max-w-[1280px]'
            }`}
          >
          {/* Header Row */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                title={sidebarOpen ? '收起导航栏' : '打开合集与标签侧边栏'}
                aria-label="切换导航栏"
                aria-expanded={sidebarOpen}
                className={`ios-press mt-1 h-8.5 w-8.5 rounded-xl border inline-flex items-center justify-center cursor-pointer shrink-0 ${
                  sidebarOpen
                    ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309]'
                    : 'border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[#57606A] hover:text-[#1F2328]'
                }`}
              >
                <PanelLeft className="w-4 h-4" />
              </button>

              {canGoBack && (
                <button
                  type="button"
                  onClick={handleNavigateBack}
                  title={
                    selectedCollection
                      ? collectionBreadcrumbs.length > 1
                        ? `返回上一级「${collectionBreadcrumbs[collectionBreadcrumbs.length - 2].name}」`
                        : `返回「${returnRootLabel}」`
                      : '返回上一级'
                  }
                  aria-label="返回上一级"
                  className="ios-press mt-1 h-8.5 px-2.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[#1F2328] text-[12.5px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5 text-[#B45309]" />
                  <span className="hidden sm:inline">返回</span>
                </button>
              )}

              <div className="min-w-0">
                <h1 className="text-[24px] sm:text-[26px] font-bold tracking-tight text-[#1F2328] leading-tight truncate">
                  {currentViewTitle}
                </h1>
                <p className="mt-1 text-[12.5px] text-[#57606A] font-mono tabular-nums">
                  {currentViewSubtitle}
                </p>
              </div>
            </div>

            {/* Search + Sort + [List | Card] Toggle */}
            {papers.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative flex-1 sm:flex-none min-w-[160px]">
                  <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索标题、原标题或文件名…"
                    className="ios-input w-full sm:w-56 md:w-64 h-9 pl-8.5 pr-7 text-[12.5px]"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="清空搜索"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <select
                  value={sortBy}
                  onChange={(e) => {
                    const next = e.target.value as ShelfSort;
                    setSortBy(next);
                    setSortDir(next === 'title' ? 'asc' : 'desc');
                  }}
                  aria-label="排序方式"
                  className="ios-input h-9 px-2.5 text-[12.5px] cursor-pointer"
                >
                  <option value="recent">排序：最近阅读</option>
                  <option value="title">排序：标题 A-Z</option>
                  <option value="annotations">排序：笔记最多</option>
                  <option value="progress">排序：阅读进度</option>
                </select>

                <div className="ios-segment inline-flex items-center" role="group" aria-label="切换视图密度">
                  <button
                    type="button"
                    onClick={() => handleSetViewMode('list')}
                    title="列表视图"
                    aria-label="列表视图"
                    aria-pressed={viewMode === 'list'}
                    className={`ios-press h-7.5 px-2.5 rounded-[9px] text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                      viewMode === 'list'
                        ? 'ios-segment-active'
                        : 'text-[#57606A] hover:text-[#1F2328]'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">列表</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetViewMode('card')}
                    title="卡片视图"
                    aria-label="卡片视图"
                    aria-pressed={viewMode === 'card'}
                    className={`ios-press h-7.5 px-2.5 rounded-[9px] text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                      viewMode === 'card'
                        ? 'ios-segment-active'
                        : 'text-[#57606A] hover:text-[#1F2328]'
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">卡片</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* File-Explorer Path Breadcrumb & Active Filter Chips */}
          {hasActiveFilters && (
            <div className="flex items-center gap-1.5 flex-wrap text-[12px]">
              {selectedCollection && (
                <nav aria-label="文件夹路径" className="inline-flex items-center gap-1 flex-wrap mr-1">
                  <button
                    type="button"
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      void handleDropOnCore(activeCoreView, e);
                    }}
                    onClick={() => updateNavParams({ folder: null })}
                    className="h-6.5 px-2 rounded-lg text-[#57606A] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer"
                  >
                    {returnRootLabel}
                  </button>
                  {collectionBreadcrumbs.map((crumb, idx) => {
                    const isLast = idx === collectionBreadcrumbs.length - 1;
                    return (
                      <span key={crumb.id} className="inline-flex items-center gap-1">
                        <ChevronRight className="w-3.5 h-3.5 text-[#8C959F] shrink-0" />
                        <button
                          type="button"
                          onDragOver={(e) => {
                            if (isLast) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                          }}
                          onDrop={(e) => {
                            if (isLast) return;
                            e.preventDefault();
                            void handleDropOnCollection(crumb.id, e);
                          }}
                          onClick={() => {
                            if (!isLast) updateNavParams({ folder: crumb.id });
                          }}
                          className={`h-6.5 px-2 rounded-lg inline-flex items-center gap-1 ${
                            isLast
                              ? 'bg-[#FFFBEB] border border-[#FDE68A] text-[#B45309] font-medium cursor-default'
                              : 'text-[#57606A] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer'
                          }`}
                        >
                          <Folder className="w-3 h-3 text-[#D97706] shrink-0" />
                          <span>{crumb.name}</span>
                        </button>
                      </span>
                    );
                  })}
                </nav>
              )}
              {selectedTagIds.map((tid) => {
                const tag = tagsById.get(tid);
                if (!tag) return null;
                return (
                  <span
                    key={tid}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FAF9F6] border border-[#E6E4DD] text-[#1F2328]"
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: getTagDotColor(tag.color) }}
                    />
                    标签：#{tag.name}
                    <button
                      type="button"
                      onClick={() => handleToggleTagFilter(tid)}
                      aria-label={`移除标签筛选 ${tag.name}`}
                      className="text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
              {(selectedTagIds.length > 0 || searchQuery.trim().length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    updateNavParams({ tags: [] });
                    setSearchQuery('');
                  }}
                  className="text-[12px] text-[#B45309] hover:underline cursor-pointer ml-1"
                >
                  清空搜索/标签
                </button>
              )}
            </div>
          )}

          {/* Direct Child Sub-Folders (File Explorer Navigation inside current folder) */}
          {selectedCollection && directChildCollections.length > 0 && (
            <div className="flex items-center gap-2.5 flex-wrap">
              {directChildCollections.map((sub) => {
                const subCount = collectionPaperCounts.get(sub.id) ?? sub.paper_count ?? 0;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      void handleDropOnCollection(sub.id, e);
                    }}
                    onClick={() => handleEnterCollection(sub.id)}
                    className="ios-press h-10 px-3.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] hover:border-[#D97706]/60 hover:bg-[#FFFBEB] inline-flex items-center gap-2 text-[13px] text-[#1F2328] cursor-pointer"
                  >
                    <Folder className="w-4 h-4 text-[#D97706] shrink-0" />
                    <span className="font-medium truncate max-w-[180px]">{sub.name}</span>
                    <span className="text-[11px] font-mono tabular-nums text-[#8C959F]">
                      {subCount}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Main Content Area */}
          {loading ? (
            <div className="py-24 flex items-center justify-center gap-2.5 text-[13px] text-[#57606A]">
              <Loader2 className="w-4.5 h-4.5 animate-spin text-[#D97706]" />
              <span>正在加载我的论文库…</span>
            </div>
          ) : papers.length === 0 ? (
            <div className="ios-card mt-10 max-w-[460px] mx-auto p-8 text-center space-y-4">
              <div className="w-13 h-13 rounded-2xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] mx-auto">
                <BookOpen className="w-6.5 h-6.5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-[17px] font-semibold text-[#1F2328]">
                  你的论文库还没有文献
                </h2>
                <p className="text-[13px] text-[#57606A] leading-relaxed">
                  上传第一篇 PDF 论文，AI 将自动解析排版、图表与公式
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                className="ios-press h-10.5 px-5 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[13.5px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer shadow-xs"
              >
                <FileUp className="w-4 h-4" />
                <span>上传第一篇 PDF 论文</span>
              </button>
            </div>
          ) : visiblePapers.length === 0 ? (
            <div className="ios-card py-16 text-center space-y-2.5">
              <p className="text-[13.5px] text-[#57606A]">
                {activeCoreView === 'READING' && !hasActiveFilters
                  ? '在读书架暂时为空，可以从全部论文库挑选文献移入精读'
                  : '没有符合当前筛选条件的论文'}
              </p>
              {activeCoreView === 'READING' && !hasActiveFilters ? (
                <button
                  type="button"
                  onClick={() => handleSelectCoreView('ALL')}
                  className="text-[12.5px] font-medium text-[#D97706] hover:underline cursor-pointer"
                >
                  前往全部论文库 ({counts.all})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    updateNavParams({ view: 'ALL', folder: null, tags: [] });
                    setSearchQuery('');
                  }}
                  className="text-[12.5px] font-medium text-[#D97706] hover:underline cursor-pointer"
                >
                  查看全部论文库
                </button>
              )}
            </div>
          ) : viewMode === 'list' ? (
            <PaperTableView
              papers={visiblePapers}
              collectionsById={collectionsById}
              tagsById={tagsById}
              liveStatusMap={liveStatusMap}
              selectedIds={effectiveSelectedIds}
              removingPaperId={removingPaperId}
              sortBy={sortBy}
              sortDir={sortDir}
              onSortChange={handleSortHeaderClick}
              onToggleSelect={handleToggleSelect}
              onToggleSelectAll={handleToggleSelectAllVisible}
              onOpenReader={handleOpenReader}
              onChangeReadingStatus={handleChangeReadingStatus}
              onOpenFolderPopover={(paper, rect) =>
                setAnchoredPopover({ kind: 'folder', paperId: paper.paper_id, anchorRect: rect })
              }
              onOpenTagPopover={(paper, rect) =>
                setAnchoredPopover({ kind: 'tag', paperId: paper.paper_id, anchorRect: rect })
              }
              onDetachTag={(paperId, tagId) => handleTogglePaperTag(paperId, tagId, false)}
              onRename={setRenameTarget}
              onRemove={handleRemovePaper}
              onContextMenu={(paper, x, y) =>
                setContextMenu({ paperId: paper.paper_id, x, y })
              }
              onDragStartPapers={handleDragStartPapers}
            />
          ) : (
            <div className="grid grid-cols-1 @[700px]:grid-cols-2 @[1200px]:grid-cols-3 gap-4.5">
              {visiblePapers.map((paper) => {
                const paperCols = (paper.collection_ids ?? [])
                  .map((id) => collectionsById.get(id))
                  .filter((c): c is CollectionItem => Boolean(c));
                const paperTags = (paper.tag_ids ?? [])
                  .map((id) => tagsById.get(id))
                  .filter((t): t is PaperTagItem => Boolean(t));
                return (
                  <PaperCard
                    key={paper.paper_id}
                    paper={paper}
                    collections={paperCols}
                    tags={paperTags}
                    liveStatus={liveStatusMap[paper.paper_id]}
                    removing={removingPaperId === paper.paper_id}
                    selected={effectiveSelectedIds.has(paper.paper_id)}
                    selectionMode={effectiveSelectedIds.size > 0}
                    onToggleSelect={handleToggleSelect}
                    onOpenReader={handleOpenReader}
                    onRename={setRenameTarget}
                    onRemove={handleRemovePaper}
                    onToggleCompleted={handleToggleCompleted}
                    onOpenFolderPopover={(target, rect) =>
                      setAnchoredPopover({
                        kind: 'folder',
                        paperId: target.paper_id,
                        anchorRect: rect,
                      })
                    }
                    onOpenTagPopover={(target, rect) =>
                      setAnchoredPopover({
                        kind: 'tag',
                        paperId: target.paper_id,
                        anchorRect: rect,
                      })
                    }
                    onDetachTag={(paperId, tagId) => handleTogglePaperTag(paperId, tagId, false)}
                    onContextMenu={(target, x, y) =>
                      setContextMenu({ paperId: target.paper_id, x, y })
                    }
                    onDragStartPapers={handleDragStartPapers}
                  />
                );
              })}
            </div>
          )}
          </div>
        </main>
      </div>

      {/* Floating Bulk Action Bar */}
      {(() => {
        const selectedPapers = visiblePapers.filter((p) =>
          effectiveSelectedIds.has(p.paper_id)
        );
        const showMoveToReading = selectedPapers.some(
          (p) => getEffectiveReadingStatus(p) !== 'READING' || p.is_completed
        );
        const showMoveToLibrary = selectedPapers.some(
          (p) => getEffectiveReadingStatus(p) !== 'LIBRARY'
        );
        const showMarkCompleted = selectedPapers.some(
          (p) => getEffectiveReadingStatus(p) !== 'COMPLETED' && !p.is_completed
        );
        return (
          <PaperBulkActionBar
            selectedCount={effectiveSelectedIds.size}
            busy={bulkBusy}
            showMoveToReading={showMoveToReading}
            showMoveToLibrary={showMoveToLibrary}
            showMarkCompleted={showMarkCompleted}
            onMoveToReading={() => void runBatchStatus('READING')}
            onMoveToLibrary={() => void runBatchStatus('LIBRARY')}
            onMarkCompleted={() => void runBatchStatus('COMPLETED')}
            onOpenAddCollections={() =>
              setClassifyDialog({ mode: 'batch-collections', nonce: Date.now() })
            }
            onOpenAddTags={() =>
              setClassifyDialog({ mode: 'batch-tags', nonce: Date.now() })
            }
            onClearSelection={() => setSelectedIds(new Set())}
          />
        );
      })()}

      {/* Modals */}
      <UploadPaperModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onPaperReady={(paperId) => {
          setUploadOpen(false);
          navigate(`/reader/${encodeURIComponent(paperId)}`);
        }}
        onItemUploaded={() => {
          void reloadPapersOnly();
        }}
        onBatchComplete={async () => {
          await reloadPapersOnly();
        }}
      />

      <RenamePaperModal
        paper={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSaved={(updated) => {
          setPapers((prev) =>
            prev.map((p) => (p.paper_id === updated.paper_id ? { ...p, ...updated } : p))
          );
        }}
      />

      {classifyDialog && (
        <PaperClassifyPopover
          key={`${classifyDialog.mode}-${classifyDialog.paper?.paper_id ?? 'batch'}-${classifyDialog.nonce}`}
          open
          mode={classifyDialog.mode}
          title={
            classifyDialog.mode === 'single'
              ? `分类与标签 · ${classifyDialog.paper?.title ?? ''}`
              : classifyDialog.mode === 'batch-collections'
                ? `批量加入合集（已选 ${effectiveSelectedIds.size} 篇）`
                : `批量打标签（已选 ${effectiveSelectedIds.size} 篇）`
          }
          collections={collections}
          tags={tags}
          initialCollectionIds={
            classifyDialog.mode === 'single'
              ? (classifyDialog.paper?.collection_ids ?? [])
              : []
          }
          initialTagIds={
            classifyDialog.mode === 'single'
              ? (classifyDialog.paper?.tag_ids ?? [])
              : []
          }
          onClose={() => setClassifyDialog(null)}
          onCreateCollection={(name) => handleCreateCollection(name, null)}
          onCreateTag={(name, color) => handleCreateTag(name, color)}
          onConfirm={handleConfirmClassify}
        />
      )}

      {/* Anchored Direct Tag & Folder File-Style Popovers */}
      {anchoredPopover && (() => {
        const targetPaper = papers.find((p) => p.paper_id === anchoredPopover.paperId);
        if (!targetPaper) return null;
        const paperTitle =
          targetPaper.title || targetPaper.alias_title || targetPaper.original_title || targetPaper.paper_id;
        if (anchoredPopover.kind === 'tag') {
          return (
            <PaperTagPopover
              anchorRect={anchoredPopover.anchorRect}
              paperTitle={paperTitle}
              tags={tags}
              attachedTagIds={targetPaper.tag_ids ?? []}
              onClose={() => setAnchoredPopover(null)}
              onToggleTag={(tagId, attach) =>
                handleTogglePaperTag(targetPaper.paper_id, tagId, attach)
              }
              onCreateTag={handleCreateTag}
              onUpdateTag={handleUpdateTag}
              onDeleteTag={handleDeleteTag}
            />
          );
        }
        return (
          <PaperFolderPopover
            anchorRect={anchoredPopover.anchorRect}
            paperTitle={paperTitle}
            collections={collections}
            attachedCollectionIds={targetPaper.collection_ids ?? []}
            activeCollectionId={selectedCollectionId}
            onClose={() => setAnchoredPopover(null)}
            onMoveToFolder={(targetColId) =>
              handleMovePaperToFolder(targetPaper.paper_id, targetColId)
            }
            onToggleFolder={(colId, attach) =>
              handleTogglePaperFolder(targetPaper.paper_id, colId, attach)
            }
            onCreateCollection={handleCreateCollection}
            onRenameCollection={handleRenameCollection}
            onDeleteCollection={handleDeleteCollection}
          />
        );
      })()}

      {/* Right-Click File Context Menu */}
      {contextMenu && (() => {
        const targetPaper = papers.find((p) => p.paper_id === contextMenu.paperId);
        if (!targetPaper) return null;
        return (
          <PaperContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            paper={targetPaper}
            onClose={() => setContextMenu(null)}
            onOpenReader={() => handleOpenReader(targetPaper.paper_id)}
            onChangeReadingStatus={(next) =>
              void handleChangeReadingStatus(targetPaper.paper_id, next)
            }
            onOpenFolderPopover={(rect) =>
              setAnchoredPopover({ kind: 'folder', paperId: targetPaper.paper_id, anchorRect: rect })
            }
            onOpenTagPopover={(rect) =>
              setAnchoredPopover({ kind: 'tag', paperId: targetPaper.paper_id, anchorRect: rect })
            }
            onRename={() => setRenameTarget(targetPaper)}
            onRemove={() => void handleRemovePaper(targetPaper.paper_id)}
          />
        );
      })()}

      {/* Top-Left Toasts */}
      {errorBanner && (
        <div
          role="status"
          aria-live="polite"
          className="ios-card fixed top-16 left-5 z-50 max-w-[380px] border-[#FECACA] px-3.5 py-3 flex items-start gap-2.5"
        >
          <div className="w-7 h-7 rounded-xl bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-center text-[#DC2626] shrink-0 mt-0.5">
            <AlertCircle className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-semibold text-[#1F2328]">提示</div>
            <p className="mt-0.5 text-[12px] text-[#57606A] leading-relaxed break-words">
              {errorBanner}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label="关闭提示"
            className="p-1 rounded-lg text-[#8C959F] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Centered Prominent Notice Popup when moving papers to Completed */}
      {completedDialog && (
        <div
          className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          onClick={() => setCompletedDialog(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={completedDialog.title}
            onClick={(e) => e.stopPropagation()}
            className="ios-modal-enter ios-card w-full max-w-[400px] p-6 text-center space-y-4 shadow-2xl"
          >
            <div className="w-12 h-12 rounded-2xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-center justify-center text-[#2E9E5B] mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-[17px] font-semibold text-[#1F2328]">
                {completedDialog.title}
              </h2>
              <p className="text-[13px] text-[#57606A] leading-relaxed break-words">
                {completedDialog.description}
              </p>
            </div>
            <div className="pt-1 flex items-center justify-center gap-2 flex-wrap">
              {completedDialog.onUndo && (
                <button
                  type="button"
                  onClick={completedDialog.onUndo}
                  className="ios-press h-9 px-3.5 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[12.5px] font-medium text-[#57606A] hover:text-[#1F2328] cursor-pointer"
                >
                  撤销
                </button>
              )}
              <button
                type="button"
                onClick={() => setCompletedDialog(null)}
                className="ios-press h-9 px-4 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12.5px] font-medium text-[#1F2328] cursor-pointer"
              >
                我知道了
              </button>
              <button
                type="button"
                onClick={() => {
                  setCompletedDialog(null);
                  updateNavParams({ view: 'COMPLETED', folder: null });
                }}
                className="ios-press h-9 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[12.5px] font-medium cursor-pointer shadow-xs"
              >
                去查看已读完
              </button>
            </div>
          </div>
        </div>
      )}

      {infoToast && (
        <div
          role="status"
          aria-live="polite"
          className="ios-pill-enter ios-card fixed top-16 left-1/2 -translate-x-1/2 z-50 border-[#A7F3D0] px-4 py-2.5 flex items-center gap-2.5 max-w-[92vw]"
        >
          <CheckCircle2 className="w-4 h-4 text-[#2E9E5B] shrink-0" />
          <span className="text-[12.5px] text-[#1F2328] font-medium whitespace-nowrap truncate">
            {infoToast.message}
          </span>
          {infoToast.action && (
            <button
              type="button"
              onClick={infoToast.action.onClick}
              className="h-6.5 px-2.5 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] hover:bg-[#FDE68A]/70 text-[11.5px] font-medium whitespace-nowrap cursor-pointer shrink-0"
            >
              {infoToast.action.label}
            </button>
          )}
          {infoToast.secondaryAction && (
            <button
              type="button"
              onClick={infoToast.secondaryAction.onClick}
              className="h-6.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[#57606A] hover:text-[#1F2328] text-[11.5px] font-medium whitespace-nowrap cursor-pointer shrink-0"
            >
              {infoToast.secondaryAction.label}
            </button>
          )}
          <button
            type="button"
            onClick={dismissToast}
            aria-label="关闭通知"
            className="p-0.5 text-[#8C959F] hover:text-[#1F2328] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
