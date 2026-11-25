import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  FileUp,
  KeyRound,
  Loader2,
  LogOut,
  Moon,
  Search,
  Shield,
  Sun,
  SunMedium,
  X,
} from 'lucide-react';
import { fetchAiConfigApi } from '../api/aiConfig';
import {
  fetchPaperStatusApi,
  listPapersApi,
  removePaperApi,
  togglePaperCompletedApi,
} from '../api/papers';
import { AccountSecurityModal } from '../components/AccountSecurityModal';
import { AiSettingsModal } from '../components/AiSettingsModal';
import { PaperCard } from '../components/PaperCard';
import { RenamePaperModal } from '../components/RenamePaperModal';
import { UploadPaperModal } from '../components/UploadPaperModal';
import { UsageModal } from '../components/UsageModal';
import { useAuth } from '../context/AuthContext';
import type {
  AiConfigStatus,
  PaperItem,
  PaperStatusResponse,
  ReaderTheme,
} from '../types/workbench';
import {
  applyStoredTheme,
  nextReaderTheme,
  readStoredTheme,
  THEME_META,
} from '../utils/theme';

type ShelfFilter = 'all' | 'reading' | 'completed' | 'processing';
type ShelfSort = 'recent' | 'title' | 'annotations' | 'progress';

function getProgressPct(p: PaperItem): number {
  const total = p.total_pages ?? 0;
  if (total <= 0) return 0;
  const last = Math.max(1, p.last_page ?? 1);
  return Math.min(100, Math.round((last / total) * 100));
}

function isPaperProcessing(p: PaperItem): boolean {
  return p.parse_status === 'PROCESSING' || p.parse_status === 'PENDING';
}

function isPaperCompleted(p: PaperItem): boolean {
  return Boolean(p.is_completed);
}

function isPaperReading(p: PaperItem): boolean {
  const status = (p.parse_status ?? 'READY').toUpperCase();
  return (status === 'READY' || status === 'LOCAL_ONLY') && !p.is_completed;
}

export function LibraryPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, signOut, signOutAll } = useAuth();

  const [theme, setTheme] = useState<ReaderTheme>(() => readStoredTheme());
  const [papers, setPapers] = useState<PaperItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<ShelfFilter>('all');
  const [sortBy, setSortBy] = useState<ShelfSort>('recent');
  const [searchQuery, setSearchQuery] = useState('');

  const [liveStatusMap, setLiveStatusMap] = useState<Record<string, PaperStatusResponse>>({});
  const [removingPaperId, setRemovingPaperId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<PaperItem | null>(null);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiConfigStatus | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [readyToast, setReadyToast] = useState<{ paperId: string; title: string } | null>(null);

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

  const loadPapers = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const list = await listPapersApi();
      setPapers(list);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '加载书架失败');
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPapers(true);
    fetchAiConfigApi()
      .then((cfg) => setAiConfig(cfg))
      .catch(() => {
        // Ignore silent fetch error on library load
      });
  }, [loadPapers]);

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
        await loadPapers(false);
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 2500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [papers, loadPapers]);

  const counts = useMemo(() => {
    let reading = 0;
    let completed = 0;
    let processing = 0;
    for (const p of papers) {
      if (isPaperProcessing(p)) processing += 1;
      else if (isPaperCompleted(p)) completed += 1;
      else if (isPaperReading(p)) reading += 1;
    }
    return {
      all: papers.length,
      reading,
      completed,
      processing,
    };
  }, [papers]);

  const visiblePapers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const filtered = papers.filter((p) => {
      if (filter === 'reading' && !isPaperReading(p)) return false;
      if (filter === 'completed' && !isPaperCompleted(p)) return false;
      if (filter === 'processing' && !isPaperProcessing(p)) return false;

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
    sorted.sort((a, b) => {
      if (sortBy === 'title') {
        const ta = (a.title || a.alias_title || a.original_title || a.paper_id).toLowerCase();
        const tb = (b.title || b.alias_title || b.original_title || b.paper_id).toLowerCase();
        return ta.localeCompare(tb, 'zh-CN');
      }
      if (sortBy === 'annotations') {
        return (b.annotation_count ?? 0) - (a.annotation_count ?? 0);
      }
      if (sortBy === 'progress') {
        return getProgressPct(b) - getProgressPct(a);
      }
      const tb = b.updated_at ? new Date(b.updated_at).getTime() : 0;
      const ta = a.updated_at ? new Date(a.updated_at).getTime() : 0;
      return tb - ta;
    });
    return sorted;
  }, [papers, filter, searchQuery, sortBy]);

  const handleOpenReader = (paperId: string) => {
    navigate(`/reader/${encodeURIComponent(paperId)}`);
  };

  const handleToggleCompleted = async (paperId: string, nextCompleted: boolean) => {
    const prevSnapshot = papers;
    setErrorBanner(null);
    setPapers((prev) =>
      prev.map((p) =>
        p.paper_id === paperId
          ? {
              ...p,
              is_completed: nextCompleted,
              completed_at: nextCompleted ? new Date().toISOString() : null,
            }
          : p
      )
    );
    try {
      const updated = await togglePaperCompletedApi(paperId, nextCompleted);
      setPapers((prev) =>
        prev.map((p) => (p.paper_id === paperId ? { ...p, ...updated } : p))
      );
    } catch (err) {
      setPapers(prevSnapshot);
      setErrorBanner(err instanceof Error ? err.message : '更新阅读完成状态失败');
    }
  };

  const handleRemovePaper = async (paperId: string) => {
    if (removingPaperId) return;
    setRemovingPaperId(paperId);
    setErrorBanner(null);
    try {
      await removePaperApi(paperId);
      setPapers((prev) => prev.filter((p) => p.paper_id !== paperId));
      if (readyToast?.paperId === paperId) {
        setReadyToast(null);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '移除论文失败');
    } finally {
      setRemovingPaperId(null);
    }
  };

  const handlePaperUploadedReady = async (paperId: string) => {
    setUploadOpen(false);
    navigate(`/reader/${encodeURIComponent(paperId)}`);
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await signOut();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  const handleLogoutAll = async () => {
    await signOutAll();
    setSecurityOpen(false);
    navigate('/login', { replace: true });
  };

  const userInitial = user?.username ? user.username.slice(0, 1).toUpperCase() : 'U';
  const themeMeta = THEME_META[theme];

  return (
    <div className="themed-shell min-h-screen bg-[#F8F7F4] text-[#1F2328] flex flex-col">
      {/* Frosted iOS Top Navbar */}
      <header className="ios-glass-bar h-14 px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0 shadow-2xs">
            <BookOpen className="w-4.5 h-4.5" />
          </div>
          <span className="text-[16px] font-semibold tracking-tight text-[#1F2328] shrink-0">
            Paper Reader
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            className="ios-press h-8.5 px-3.5 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>上传 PDF</span>
          </button>

          <button
            type="button"
            onClick={() => setTheme((prev) => nextReaderTheme(prev))}
            title={themeMeta.nextHint}
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
          >
            {theme === 'paper' ? (
              <Sun className="w-3.5 h-3.5 text-[#D97706]" />
            ) : theme === 'sepia' ? (
              <SunMedium className="w-3.5 h-3.5 text-[#B45309]" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-[#F59E0B]" />
            )}
            <span>{themeMeta.label}</span>
          </button>

          <button
            type="button"
            onClick={() => setAiSettingsOpen(true)}
            title="配置个人 LLM API Key 与 MinerU Token"
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5 text-[#D97706]" />
            <span>AI 配置</span>
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                aiConfig?.llm_configured ? 'bg-[#2E9E5B]' : 'bg-[#D97706]'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => setUsageOpen(true)}
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <BarChart3 className="w-3.5 h-3.5 text-[#D97706]" />
            <span>AI 用量</span>
          </button>

          <button
            type="button"
            onClick={() => setSecurityOpen(true)}
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Shield className="w-3.5 h-3.5 text-[#B45309]" />
            <span>账号安全</span>
          </button>

          {user?.username && (
            <div className="h-8.5 pl-1.5 pr-3 rounded-full bg-[#FAF9F6] border border-[#E6E4DD] inline-flex items-center gap-2 max-w-[140px]">
              <span className="w-5.5 h-5.5 rounded-full bg-[#D97706] text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
                {userInitial}
              </span>
              <span className="text-[12.5px] text-[#1F2328] truncate">{user.username}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={loggingOut}
            className="ios-press h-8.5 px-2.5 rounded-full border border-[#E6E4DD] bg-white hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#DC2626] disabled:opacity-50 text-[12px] text-[#57606A] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{loggingOut ? '退出中' : '退出'}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1280px] mx-auto px-6 py-7 space-y-6">
        {/* Apple Large Title Header */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[28px] font-bold tracking-tight text-[#1F2328] leading-tight">
              我的书架
            </h1>
            <p className="mt-1 text-[13px] text-[#57606A] font-mono tabular-nums">
              共 {counts.all} 篇论文 · {counts.reading} 篇阅读中 · {counts.completed} 篇已读完
              {counts.processing > 0 ? ` · ${counts.processing} 篇解析中` : ''}
            </p>
          </div>
        </div>

        {/* Filter / Search / Sort Bar */}
        {papers.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* iOS Segmented Filter */}
            <div className="ios-segment inline-flex items-center">
              {(
                [
                  { key: 'all', label: '全部', count: counts.all },
                  { key: 'reading', label: '阅读中', count: counts.reading },
                  { key: 'completed', label: '已读完', count: counts.completed },
                  { key: 'processing', label: '解析中', count: counts.processing },
                ] as const
              ).map((tab) => {
                const active = filter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setFilter(tab.key)}
                    className={`ios-press h-7.5 px-3 rounded-[9px] text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                      active
                        ? 'ios-segment-active'
                        : 'text-[#57606A] hover:text-[#1F2328]'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`px-1.5 rounded-full text-[10.5px] font-mono tabular-nums ${
                        active
                          ? 'bg-[#FEF3C7] text-[#B45309]'
                          : 'bg-black/5 text-[#8C959F]'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Search + Sort */}
            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索标题、原标题或文件名…"
                  className="ios-input w-68 h-9 pl-9 pr-7 text-[12.5px]"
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
                onChange={(e) => setSortBy(e.target.value as ShelfSort)}
                aria-label="排序方式"
                className="ios-input h-9 px-3 text-[12.5px] cursor-pointer"
              >
                <option value="recent">排序：最近阅读</option>
                <option value="title">排序：标题 A-Z</option>
                <option value="annotations">排序：标签最多</option>
                <option value="progress">排序：阅读进度</option>
              </select>
            </div>
          </div>
        )}

        {/* Loading / Empty / Grid */}
        {loading ? (
          <div className="py-24 flex items-center justify-center gap-2.5 text-[13px] text-[#57606A]">
            <Loader2 className="w-4.5 h-4.5 animate-spin text-[#D97706]" />
            <span>正在加载我的论文书架…</span>
          </div>
        ) : papers.length === 0 ? (
          <div className="ios-card mt-10 max-w-[460px] mx-auto p-8 text-center space-y-4">
            <div className="w-13 h-13 rounded-2xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] mx-auto">
              <BookOpen className="w-6.5 h-6.5" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-[17px] font-semibold text-[#1F2328]">
                你的书架还没有论文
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
          <div className="ios-card py-16 text-center space-y-2">
            <p className="text-[13.5px] text-[#57606A]">没有符合当前筛选条件的论文</p>
            <button
              type="button"
              onClick={() => {
                setFilter('all');
                setSearchQuery('');
              }}
              className="text-[12.5px] font-medium text-[#D97706] hover:underline cursor-pointer"
            >
              重置筛选条件
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4.5">
            {visiblePapers.map((paper) => (
              <PaperCard
                key={paper.paper_id}
                paper={paper}
                liveStatus={liveStatusMap[paper.paper_id]}
                removing={removingPaperId === paper.paper_id}
                onOpenReader={handleOpenReader}
                onRename={setRenameTarget}
                onRemove={handleRemovePaper}
                onToggleCompleted={handleToggleCompleted}
              />
            ))}
          </div>
        )}
      </main>

      {/* Modals */}
      <UploadPaperModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onPaperReady={handlePaperUploadedReady}
      />
      <RenamePaperModal
        paper={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSaved={(updated) => {
          setPapers((prev) =>
            prev.map((p) => (p.paper_id === updated.paper_id ? updated : p))
          );
        }}
      />
      <UsageModal open={usageOpen} onClose={() => setUsageOpen(false)} />
      <AiSettingsModal
        open={aiSettingsOpen}
        initialConfig={aiConfig}
        onClose={() => setAiSettingsOpen(false)}
        onSaved={(cfg) => setAiConfig(cfg)}
      />
      <AccountSecurityModal
        open={securityOpen}
        username={user?.username}
        onClose={() => setSecurityOpen(false)}
        onLogoutAll={handleLogoutAll}
      />

      {/* Top-Left Toasts */}
      {errorBanner && (
        <div
          role="status"
          aria-live="polite"
          className="ios-card fixed top-16 left-5 z-40 max-w-[380px] border-[#FECACA] px-3.5 py-3 flex items-start gap-2.5"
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

      {readyToast && (
        <div
          role="status"
          className="ios-card fixed top-16 left-5 z-40 max-w-[400px] border-[#A7F3D0] px-3.5 py-3 flex items-center gap-3"
        >
          <div className="w-7 h-7 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-center justify-center text-[#2E9E5B] shrink-0">
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-semibold text-[#1F2328] truncate">
              《{readyToast.title}》已就绪
            </div>
            <p className="text-[11.5px] text-[#57606A]">已添加到你的论文书架</p>
          </div>
          <button
            type="button"
            onClick={() => handleOpenReader(readyToast.paperId)}
            className="ios-press h-7.5 px-3 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <span>立即阅读</span>
            <ArrowRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setReadyToast(null)}
            aria-label="关闭通知"
            className="p-1 rounded-lg text-[#8C959F] hover:text-[#1F2328] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
