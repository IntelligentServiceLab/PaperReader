import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  FileText,
  Loader2,
  LogOut,
  RefreshCw,
  Share2,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  deleteGroupApi,
  fetchGroupDetailApi,
  leaveGroupApi,
  listGroupPapersApi,
  openGroupPaperApi,
  removeGroupPaperApi,
  resetGroupCodeApi,
  saveGroupPaperToShelfApi,
} from '../api/groups';
import {
  EditGroupRecommendModal,
  GroupMembersModal,
  ShareGroupPaperModal,
} from '../components/GroupModals';
import { GroupPaperCard } from '../components/GroupPaperCard';
import { PortalHeader } from '../components/PortalHeader';
import { useAuth } from '../context/AuthContext';
import type { GroupDetail, GroupPaperItem, ReaderTheme } from '../types/workbench';
import { copyTextToClipboard } from '../utils/clipboard';
import { applyStoredTheme, readStoredTheme } from '../utils/theme';

type GroupPaperFilter = 'all' | 'recommended' | 'to_me';

export function GroupDetailPage() {
  const { groupId } = useParams<{ groupId: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [theme, setTheme] = useState<ReaderTheme>(() => readStoredTheme());
  const [group, setGroup] = useState<GroupDetail | null>(null);
  const [papers, setPapers] = useState<GroupPaperItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);

  const [copiedCode, setCopiedCode] = useState(false);
  const [confirmResetCode, setConfirmResetCode] = useState(false);
  const [resettingCode, setResettingCode] = useState(false);

  const [filter, setFilter] = useState<GroupPaperFilter>('all');
  const [membersOpen, setMembersOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<GroupPaperItem | null>(null);
  const [openingPaperId, setOpeningPaperId] = useState<string | null>(null);
  const [savingPaperId, setSavingPaperId] = useState<string | null>(null);
  const [removingPaperId, setRemovingPaperId] = useState<string | null>(null);

  const [confirmGroupAction, setConfirmGroupAction] = useState<'leave' | 'delete' | null>(null);
  const [processingGroupAction, setProcessingGroupAction] = useState(false);

  useEffect(() => {
    applyStoredTheme(theme);
  }, [theme]);

  const showSuccessToast = useCallback((msg: string) => {
    setSuccessToast(msg);
    window.setTimeout(() => {
      setSuccessToast((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  const loadData = useCallback(async () => {
    if (!groupId) return;
    setLoading(true);
    setErrorBanner(null);
    try {
      const [detail, paperList] = await Promise.all([
        fetchGroupDetailApi(groupId),
        listGroupPapersApi(groupId),
      ]);
      setGroup(detail);
      setPapers(paperList);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '加载科研小组详情失败');
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const existingPaperIds = useMemo(
    () => new Set(papers.map((p) => p.paper_id)),
    [papers]
  );

  const recommendedPapers = useMemo(
    () => papers.filter((p) => p.is_recommended),
    [papers]
  );

  const regularPapers = useMemo(
    () => papers.filter((p) => !p.is_recommended),
    [papers]
  );

  const recommendedToMePapers = useMemo(
    () => papers.filter((p) => p.is_recommended && p.recommended_to_me),
    [papers]
  );

  const handleCopyCode = async () => {
    if (!group?.group_code) {
      setErrorBanner('暂未获取到小组邀请码，请尝试重置邀请码');
      return;
    }
    try {
      await copyTextToClipboard(group.group_code);
      setCopiedCode(true);
      showSuccessToast('已复制邀请码');
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      setErrorBanner('无法访问剪贴板，请检查浏览器权限');
    }
  };

  const handleConfirmResetCode = async () => {
    if (!group || resettingCode) return;
    setResettingCode(true);
    setErrorBanner(null);
    try {
      const res = await resetGroupCodeApi(group.id);
      const nextCode = res.group_code;
      setGroup((prev) => (prev ? { ...prev, group_code: nextCode } : prev));
      setConfirmResetCode(false);
      if (nextCode) {
        try {
          await copyTextToClipboard(nextCode);
          setCopiedCode(true);
          window.setTimeout(() => setCopiedCode(false), 1800);
          showSuccessToast('已重置并复制新邀请码');
        } catch {
          showSuccessToast('已重置邀请码，请点击「复制邀请码」');
        }
      } else {
        showSuccessToast('已重置邀请码');
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '重置邀请码失败');
    } finally {
      setResettingCode(false);
    }
  };

  const handleSaveToShelf = async (paper: GroupPaperItem) => {
    if (!groupId || savingPaperId || paper.in_my_shelf) return;
    setSavingPaperId(paper.paper_id);
    setErrorBanner(null);
    try {
      await saveGroupPaperToShelfApi(groupId, paper.paper_id);
      setPapers((prev) =>
        prev.map((item) =>
          item.paper_id === paper.paper_id ? { ...item, in_my_shelf: true } : item
        )
      );
      showSuccessToast('已加入我的书架');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '加入我的书架失败');
    } finally {
      setSavingPaperId(null);
    }
  };

  const handleOpenPaper = async (paper: GroupPaperItem) => {
    if (!groupId || openingPaperId) return;
    setOpeningPaperId(paper.paper_id);
    setErrorBanner(null);
    try {
      await openGroupPaperApi(groupId, paper.paper_id);
      navigate(`/reader/${encodeURIComponent(paper.paper_id)}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '打开共享论文失败');
      setOpeningPaperId(null);
    }
  };

  const handleRemovePaper = async (paperId: string) => {
    if (!groupId || removingPaperId) return;
    setRemovingPaperId(paperId);
    setErrorBanner(null);
    try {
      await removeGroupPaperApi(groupId, paperId);
      setPapers((prev) => prev.filter((p) => p.paper_id !== paperId));
      setGroup((prev) =>
        prev ? { ...prev, paper_count: Math.max(0, prev.paper_count - 1) } : prev
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '移出论文失败');
    } finally {
      setRemovingPaperId(null);
    }
  };

  const handleConfirmGroupAction = async () => {
    if (!group || !confirmGroupAction || processingGroupAction) return;
    setProcessingGroupAction(true);
    setErrorBanner(null);
    try {
      if (confirmGroupAction === 'delete') {
        await deleteGroupApi(group.id);
      } else {
        await leaveGroupApi(group.id);
      }
      navigate('/groups', { replace: true });
    } catch (err) {
      setErrorBanner(
        err instanceof Error
          ? err.message
          : confirmGroupAction === 'delete'
            ? '解散小组失败'
            : '退出小组失败'
      );
      setProcessingGroupAction(false);
    }
  };

  const isLeader = group?.my_role === 'LEADER';
  const canRemovePaper = (paper: GroupPaperItem) => {
    if (isLeader) return true;
    if (user?.id !== undefined && String(user.id) === String(paper.shared_by_user_id)) {
      return true;
    }
    return Boolean(user?.username && user.username === paper.shared_by_username);
  };

  const renderPaperCardsGrid = (list: GroupPaperItem[]) => (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4.5">
      {list.map((paper) => (
        <GroupPaperCard
          key={paper.paper_id}
          paper={paper}
          isLeader={Boolean(isLeader)}
          canRemove={canRemovePaper(paper)}
          opening={openingPaperId === paper.paper_id}
          savingToShelf={savingPaperId === paper.paper_id}
          removing={removingPaperId === paper.paper_id}
          onOpen={(p) => void handleOpenPaper(p)}
          onSaveToShelf={(p) => void handleSaveToShelf(p)}
          onEditRecommend={setEditTarget}
          onRemove={handleRemovePaper}
        />
      ))}
    </div>
  );

  return (
    <div className="themed-shell min-h-screen bg-[#F8F7F4] text-[#1F2328] flex flex-col">
      <PortalHeader activeSection="groups" theme={theme} onThemeChange={setTheme} />

      <main className="flex-1 w-full max-w-[1280px] mx-auto px-6 py-7 space-y-6">
        {/* Top Back Link */}
        <div>
          <button
            type="button"
            onClick={() => navigate('/groups')}
            className="ios-press inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#57606A] hover:text-[#B45309] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回科研小组</span>
          </button>
        </div>

        {loading ? (
          <div className="py-24 flex items-center justify-center gap-2.5 text-[13px] text-[#57606A]">
            <Loader2 className="w-4.5 h-4.5 animate-spin text-[#D97706]" />
            <span>正在加载小组共享论文库…</span>
          </div>
        ) : !group ? (
          <div className="ios-card p-8 text-center space-y-3 max-w-[460px] mx-auto">
            <p className="text-[14px] font-medium text-[#1F2328]">未能找到该科研小组</p>
            <p className="text-[12.5px] text-[#57606A]">小组可能已被解散或你尚未加入该小组</p>
            <button
              type="button"
              onClick={() => navigate('/groups')}
              className="ios-press h-9 px-4 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[12.5px] font-medium cursor-pointer"
            >
              返回科研小组列表
            </button>
          </div>
        ) : (
          <>
            {/* Top Group Overview Card */}
            <section className="ios-card p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-2 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="text-[24px] font-bold tracking-tight text-[#1F2328] leading-tight">
                      {group.name}
                    </h1>
                    {isLeader ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] text-[11.5px] font-semibold">
                        <Crown className="w-3 h-3" />
                        <span>组长</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] text-[11.5px] font-medium">
                        <span>成员</span>
                      </span>
                    )}
                  </div>

                  <p className="text-[13px] text-[#57606A] leading-relaxed">
                    {group.description || '课题组共享论文解析与导读交流空间'}
                  </p>

                  <div className="pt-1 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setMembersOpen(true)}
                      className="ios-press h-8 px-3 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5 text-[#D97706]" />
                      <span>
                        成员列表（{group.members.length || group.member_count}）
                      </span>
                    </button>

                    <span className="h-8 px-3 rounded-full bg-[#FAF9F6] border border-[#E6E4DD] text-[12px] text-[#57606A] inline-flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-[#8C959F]" />
                      <span>共 {papers.length} 篇共享论文</span>
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {/* Leader-only Invite Code Actions (never renders plaintext code) */}
                  {isLeader && (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleCopyCode()}
                        title="复制小组邀请码（界面不显示明文）"
                        className={`ios-press h-9.5 px-3.5 rounded-full border text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                          copiedCode
                            ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                            : 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309] hover:bg-[#FEF3C7]'
                        }`}
                      >
                        {copiedCode ? (
                          <Check className="w-3.5 h-3.5 text-[#2E9E5B]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedCode ? '已复制邀请码' : '复制邀请码'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={resettingCode}
                        onClick={() => setConfirmResetCode((v) => !v)}
                        title="重置邀请码"
                        aria-label="重置邀请码"
                        className="ios-press h-9.5 w-9.5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#FFFBEB] hover:border-[#FDE68A] text-[#57606A] hover:text-[#B45309] disabled:opacity-50 inline-flex items-center justify-center cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${resettingCode ? 'animate-spin' : ''}`} />
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setShareOpen(true)}
                    className="ios-press h-9.5 px-4 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>共享我的论文</span>
                  </button>

                  {isLeader ? (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmResetCode(false);
                        setConfirmGroupAction('delete');
                      }}
                      className="ios-press h-9.5 px-3.5 rounded-full border border-[#FECACA] bg-white hover:bg-[#FEF2F2] text-[#DC2626] text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>解散小组</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmGroupAction('leave')}
                      className="ios-press h-9.5 px-3.5 rounded-full border border-[#E6E4DD] bg-white hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#DC2626] text-[#57606A] text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>退出小组</span>
                    </button>
                  )}
                </div>
              </div>

              {confirmResetCode && isLeader && (
                <div className="p-3.5 rounded-2xl bg-[#FFFBEB] border border-[#FDE68A] flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[12.5px] text-[#92400E]">
                    重置后旧邀请码将立即失效，确认生成新的邀请码并自动复制到剪贴板吗？
                  </p>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={resettingCode}
                      onClick={() => setConfirmResetCode(false)}
                      className="ios-press h-8 px-3 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[12px] text-[#57606A] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={resettingCode}
                      onClick={() => void handleConfirmResetCode()}
                      className="ios-press h-8 px-3.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {resettingCode && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>确认重置</span>
                    </button>
                  </div>
                </div>
              )}

              {confirmGroupAction && (
                <div className="p-3.5 rounded-2xl bg-[#FEF2F2] border border-[#FECACA] flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[12.5px] text-[#B91C1C]">
                    {confirmGroupAction === 'delete'
                      ? '确定要解散该科研小组吗？小组共享记录将被清空，但不会影响各成员个人书架中的原论文。'
                      : '确定要退出该科研小组吗？退出后你个人书架中已收藏或打开过的论文仍会保留。'}
                  </p>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={processingGroupAction}
                      onClick={() => setConfirmGroupAction(null)}
                      className="ios-press h-8 px-3 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[12px] text-[#57606A] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={processingGroupAction}
                      onClick={() => void handleConfirmGroupAction()}
                      className="ios-press h-8 px-3.5 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {processingGroupAction && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>{confirmGroupAction === 'delete' ? '确认解散' : '确认退出'}</span>
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Quick Light Filter Tabs */}
            {papers.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="ios-segment inline-flex items-center">
                  {(
                    [
                      { key: 'all', label: '全部', count: papers.length },
                      { key: 'recommended', label: '组长推荐', count: recommendedPapers.length },
                      { key: 'to_me', label: '推荐给我', count: recommendedToMePapers.length },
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
              </div>
            )}

            {/* Shared Papers Area */}
            {papers.length === 0 ? (
              <div className="ios-card mt-4 max-w-[480px] mx-auto p-8 text-center space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] mx-auto">
                  <Share2 className="w-5.5 h-5.5" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-[16.5px] font-semibold text-[#1F2328]">
                    小组论文库还是空的
                  </h2>
                  <p className="text-[12.5px] text-[#57606A] leading-relaxed">
                    将你个人书架里已经解析好的论文共享到小组，伙伴可加入书架或直接共读提问
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShareOpen(true)}
                  className="ios-press h-9.5 px-5 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>共享第一篇论文</span>
                </button>
              </div>
            ) : filter === 'recommended' ? (
              recommendedPapers.length === 0 ? (
                <div className="ios-card py-14 text-center text-[13px] text-[#57606A]">
                  组长暂未设置推荐论文
                </div>
              ) : (
                <section className="space-y-3">
                  <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#1F2328]">
                    <Sparkles className="w-4 h-4 text-[#D97706]" />
                    <span>组长推荐（{recommendedPapers.length}）</span>
                  </div>
                  {renderPaperCardsGrid(recommendedPapers)}
                </section>
              )
            ) : filter === 'to_me' ? (
              recommendedToMePapers.length === 0 ? (
                <div className="ios-card py-14 text-center text-[13px] text-[#57606A]">
                  暂无定向推荐给你的论文
                </div>
              ) : (
                <section className="space-y-3">
                  <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#1F2328]">
                    <Sparkles className="w-4 h-4 text-[#D97706]" />
                    <span>推荐给我（{recommendedToMePapers.length}）</span>
                  </div>
                  {renderPaperCardsGrid(recommendedToMePapers)}
                </section>
              )
            ) : (
              <div className="space-y-6">
                {recommendedPapers.length > 0 && (
                  <section className="space-y-3">
                    <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#1F2328]">
                      <Sparkles className="w-4 h-4 text-[#D97706]" />
                      <span>组长推荐（{recommendedPapers.length}）</span>
                    </div>
                    {renderPaperCardsGrid(recommendedPapers)}
                  </section>
                )}

                {(regularPapers.length > 0 || recommendedPapers.length === 0) && (
                  <section className="space-y-3">
                    <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#1F2328]">
                      <FileText className="w-4 h-4 text-[#8C959F]" />
                      <span>
                        {recommendedPapers.length > 0
                          ? `全部共享论文 · 其余共读（${regularPapers.length}）`
                          : `全部共享论文（${papers.length}）`}
                      </span>
                    </div>
                    {renderPaperCardsGrid(recommendedPapers.length > 0 ? regularPapers : papers)}
                  </section>
                )}
              </div>
            )}
          </>
        )}
      </main>

      {group && (
        <>
          <GroupMembersModal
            open={membersOpen}
            group={group}
            onClose={() => setMembersOpen(false)}
          />
          <ShareGroupPaperModal
            open={shareOpen}
            group={group}
            existingPaperIds={existingPaperIds}
            onClose={() => setShareOpen(false)}
            onShared={(createdList) => {
              if (createdList.length === 0) return;
              const existingIds = new Set(papers.map((p) => p.paper_id));
              const addedCount = createdList.filter(
                (item) => !existingIds.has(item.paper_id)
              ).length;
              const createdMap = new Map(createdList.map((item) => [item.paper_id, item]));
              const merged = [
                ...createdList,
                ...papers.filter((p) => !createdMap.has(p.paper_id)),
              ];
              setPapers(merged);
              setGroup((prev) => (prev ? { ...prev, paper_count: merged.length } : prev));
              showSuccessToast(
                addedCount > 0 ? `已共享 ${addedCount} 篇论文到本组` : '所选论文已在小组共享库中'
              );
            }}
          />
          <EditGroupRecommendModal
            paper={editTarget}
            group={group}
            onClose={() => setEditTarget(null)}
            onSaved={(updated) => {
              setPapers((prev) =>
                prev.map((p) => (p.paper_id === updated.paper_id ? updated : p))
              );
            }}
          />
        </>
      )}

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

      {successToast && (
        <div
          role="status"
          aria-live="polite"
          className="ios-card fixed top-16 left-5 z-40 max-w-[340px] border-[#A7F3D0] px-3.5 py-2.5 flex items-center gap-2.5"
        >
          <div className="w-6.5 h-6.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-center justify-center text-[#2E9E5B] shrink-0">
            <CheckCircle2 className="w-3.5 h-3.5" />
          </div>
          <span className="text-[12.5px] font-medium text-[#1F2328]">{successToast}</span>
          <button
            type="button"
            onClick={() => setSuccessToast(null)}
            aria-label="关闭提示"
            className="p-1 rounded-lg text-[#8C959F] hover:text-[#1F2328] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
