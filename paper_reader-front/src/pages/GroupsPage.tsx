import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  FileText,
  KeyRound,
  Loader2,
  Plus,
  Users,
  X,
} from 'lucide-react';
import { createGroupApi, joinGroupApi, listGroupsApi } from '../api/groups';
import { PortalHeader } from '../components/PortalHeader';
import type { GroupSummary, ReaderTheme } from '../types/workbench';
import { copyTextToClipboard } from '../utils/clipboard';
import { applyStoredTheme, readStoredTheme } from '../utils/theme';

export function GroupsPage() {
  const navigate = useNavigate();

  const [theme, setTheme] = useState<ReaderTheme>(() => readStoredTheme());
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [createdToast, setCreatedToast] = useState<GroupSummary | null>(null);
  const [copiedToastCode, setCopiedToastCode] = useState(false);

  // Create group modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createDesc, setCreateDesc] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Join group modal
  const [joinOpen, setJoinOpen] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  useEffect(() => {
    applyStoredTheme(theme);
  }, [theme]);

  const loadGroups = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const list = await listGroupsApi();
      setGroups(list);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : '加载科研小组失败');
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGroups(true);
  }, [loadGroups]);

  useEffect(() => {
    if (!createOpen && !joinOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (createOpen && !creating) setCreateOpen(false);
        if (joinOpen && !joining) setJoinOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [createOpen, joinOpen, creating, joining]);

  const handleCopyToastCode = async (code?: string | null) => {
    if (!code) return;
    try {
      await copyTextToClipboard(code);
      setCopiedToastCode(true);
      window.setTimeout(() => setCopiedToastCode(false), 1800);
    } catch {
      setErrorBanner('无法访问剪贴板，请进入小组后重试复制');
    }
  };

  const openCreateModal = () => {
    setCreateName('');
    setCreateDesc('');
    setCreateError(null);
    setCreateOpen(true);
  };

  const openJoinModal = () => {
    setJoinCode('');
    setJoinError(null);
    setJoinOpen(true);
  };

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreateError(null);

    const name = createName.trim();
    if (!name) {
      setCreateError('请输入科研小组名称');
      return;
    }

    setCreating(true);
    try {
      const created = await createGroupApi({
        name,
        description: createDesc.trim() || undefined,
      });
      setGroups((prev) => [created, ...prev.filter((g) => g.id !== created.id)]);
      setCreateOpen(false);
      setCopiedToastCode(false);
      setCreatedToast(created);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : '创建科研小组失败');
    } finally {
      setCreating(false);
    }
  };

  const handleJoinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (joining) return;
    setJoinError(null);

    const code = joinCode.trim();
    if (!code) {
      setJoinError('请输入小组邀请码');
      return;
    }

    setJoining(true);
    try {
      const joined = await joinGroupApi({
        group_code: code,
      });
      setJoinOpen(false);
      navigate(`/groups/${joined.id}`);
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : '加入科研小组失败，请检查邀请码');
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="themed-shell min-h-screen bg-[#F8F7F4] text-[#1F2328] flex flex-col">
      <PortalHeader activeSection="groups" theme={theme} onThemeChange={setTheme} />

      <main className="flex-1 w-full max-w-[1280px] mx-auto px-6 py-7 space-y-6">
        {/* Apple Large Title Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[28px] font-bold tracking-tight text-[#1F2328] leading-tight">
              科研小组
            </h1>
            <p className="mt-1 text-[13px] text-[#57606A]">
              与课题组伙伴共享论文解析结果，交流导读心得
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={openJoinModal}
              className="ios-press h-9.5 px-4 rounded-full border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] text-[13px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer shadow-2xs"
            >
              <KeyRound className="w-3.5 h-3.5 text-[#B45309]" />
              <span>加入小组</span>
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="ios-press h-9.5 px-4 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Plus className="w-4 h-4" />
              <span>创建小组</span>
            </button>
          </div>
        </div>

        {/* Loading / Empty / Group Cards */}
        {loading ? (
          <div className="py-24 flex items-center justify-center gap-2.5 text-[13px] text-[#57606A]">
            <Loader2 className="w-4.5 h-4.5 animate-spin text-[#D97706]" />
            <span>正在加载科研小组…</span>
          </div>
        ) : groups.length === 0 ? (
          <div className="ios-card mt-10 max-w-[500px] mx-auto p-8 text-center space-y-5">
            <div className="w-13 h-13 rounded-2xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] mx-auto">
              <Users className="w-6.5 h-6.5" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-[17px] font-semibold text-[#1F2328]">
                还没有加入任何科研小组
              </h2>
              <p className="text-[13px] text-[#57606A] leading-relaxed">
                创建一个课题组共读空间，或输入组长分享的邀请码加入小组
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={openCreateModal}
                className="ios-press h-10 px-5 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
              >
                <Plus className="w-4 h-4" />
                <span>创建我的科研小组</span>
              </button>
              <button
                type="button"
                onClick={openJoinModal}
                className="ios-press h-10 px-5 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[#1F2328] text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <KeyRound className="w-4 h-4 text-[#B45309]" />
                <span>使用邀请码加入</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4.5">
            {groups.map((group) => {
              const isLeader = group.my_role === 'LEADER';
              return (
                <article
                  key={group.id}
                  onClick={() => navigate(`/groups/${group.id}`)}
                  className="group ios-card ios-card-interactive p-5 flex flex-col justify-between gap-4 cursor-pointer"
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      {isLeader ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] text-[11px] font-semibold">
                          <Crown className="w-3 h-3" />
                          <span>组长</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] text-[11px] font-medium">
                          <Users className="w-3 h-3 text-[#8C959F]" />
                          <span>成员</span>
                        </span>
                      )}

                      {group.leader_username && (
                        <span className="text-[11.5px] text-[#8C959F] truncate max-w-[160px]">
                          组长：{group.leader_username}
                        </span>
                      )}
                    </div>

                    <div>
                      <h3 className="text-[16px] font-semibold text-[#1F2328] leading-snug line-clamp-1 group-hover:text-[#B45309] transition-colors">
                        {group.name}
                      </h3>
                      <p className="mt-1.5 text-[12.5px] text-[#57606A] leading-relaxed line-clamp-2 min-h-[38px]">
                        {group.description || '课题组文献共读与笔记交流空间'}
                      </p>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[#ECEAE4] flex items-center justify-between gap-2 text-[11.5px] text-[#57606A]">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <Users className="w-3.5 h-3.5 text-[#8C959F]" />
                        <span className="font-mono tabular-nums">{group.member_count}</span>
                        <span>人</span>
                      </span>
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <FileText className="w-3.5 h-3.5 text-[#8C959F]" />
                        <span className="font-mono tabular-nums">{group.paper_count}</span>
                        <span>篇论文</span>
                      </span>
                    </div>

                    <span className="inline-flex items-center gap-1 text-[#B45309] font-medium shrink-0">
                      <span>进入小组</span>
                      <ArrowRight className="w-3 h-3" />
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {/* Create Group Modal */}
      {createOpen && (
        <div
          className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          onClick={() => {
            if (!creating) setCreateOpen(false);
          }}
        >
          <div
            className="ios-modal-enter w-full max-w-[460px] bg-white overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#E6E4DD] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
                  <Plus className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-[15px] font-semibold text-[#1F2328]">创建科研小组</h2>
                  <p className="text-[11.5px] text-[#57606A]">创建后可一键复制邀请码发给课题组伙伴</p>
                </div>
              </div>
              <button
                type="button"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
                aria-label="关闭"
                className="p-1.5 rounded-lg text-[#57606A] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateSubmit(e)} className="p-5 space-y-4">
              {createError && (
                <div className="px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12px]">
                  {createError}
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="groupNameInput" className="block text-[12px] font-medium text-[#57534E]">
                  小组名称
                </label>
                <input
                  id="groupNameInput"
                  type="text"
                  autoFocus
                  maxLength={100}
                  disabled={creating}
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder="例如：多模态论文精读小组"
                  className="ios-input w-full h-10 px-3 text-[13px] bg-white"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="groupDescInput" className="block text-[12px] font-medium text-[#57534E]">
                  小组简介（选填）
                </label>
                <textarea
                  id="groupDescInput"
                  rows={3}
                  maxLength={500}
                  disabled={creating}
                  value={createDesc}
                  onChange={(e) => setCreateDesc(e.target.value)}
                  placeholder="描述研究方向或共读主题…"
                  className="ios-input w-full px-3 py-2 text-[12.5px] bg-white resize-none"
                />
              </div>

              <div className="pt-1 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => setCreateOpen(false)}
                  className="ios-press h-9 px-4 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[12.5px] text-[#57606A] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="ios-press h-9 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>创建小组</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Join Group Modal */}
      {joinOpen && (
        <div
          className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          onClick={() => {
            if (!joining) setJoinOpen(false);
          }}
        >
          <div
            className="ios-modal-enter w-full max-w-[440px] bg-white overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#E6E4DD] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-[15px] font-semibold text-[#1F2328]">加入小组</h2>
                  <p className="text-[11.5px] text-[#57606A]">输入组长分享的邀请码即可加入</p>
                </div>
              </div>
              <button
                type="button"
                disabled={joining}
                onClick={() => setJoinOpen(false)}
                aria-label="关闭"
                className="p-1.5 rounded-lg text-[#57606A] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleJoinSubmit(e)} className="p-5 space-y-4">
              {joinError && (
                <div className="px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12px]">
                  {joinError}
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="joinCodeInput" className="block text-[12px] font-medium text-[#57534E]">
                  邀请码
                </label>
                <input
                  id="joinCodeInput"
                  type="text"
                  autoFocus
                  maxLength={32}
                  disabled={joining}
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  placeholder="粘贴组长发来的小组邀请码"
                  className="ios-input w-full h-10 px-3 text-[13px] font-mono bg-white"
                />
              </div>

              <div className="pt-1 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={joining}
                  onClick={() => setJoinOpen(false)}
                  className="ios-press h-9 px-4 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[12.5px] text-[#57606A] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={joining}
                  className="ios-press h-9 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  {joining && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>加入小组</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Toasts */}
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

      {createdToast && (
        <div
          role="status"
          className="ios-card fixed top-16 left-5 z-40 max-w-[440px] border-[#A7F3D0] px-3.5 py-3 flex items-center gap-2.5"
        >
          <div className="w-7 h-7 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-center justify-center text-[#2E9E5B] shrink-0">
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-semibold text-[#1F2328] truncate">
              已创建「{createdToast.name}」
            </div>
            <p className="text-[11.5px] text-[#57606A]">
              可点击右侧按钮复制邀请码发给组员
            </p>
          </div>
          {createdToast.group_code && (
            <button
              type="button"
              onClick={() => void handleCopyToastCode(createdToast.group_code)}
              className={`ios-press h-7.5 px-2.5 rounded-full border text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 ${
                copiedToastCode
                  ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                  : 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309] hover:bg-[#FEF3C7]'
              }`}
            >
              {copiedToastCode ? (
                <>
                  <Check className="w-3 h-3 text-[#2E9E5B]" />
                  <span>已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>复制邀请码</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate(`/groups/${createdToast.id}`)}
            className="ios-press h-7.5 px-3 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <span>进入</span>
            <ArrowRight className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setCreatedToast(null)}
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
