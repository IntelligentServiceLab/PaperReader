import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  FileSearch2,
  KeyRound,
  Loader2,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  activateLlmProfileApi,
  deleteLlmProfileApi,
  duplicateLlmProfileApi,
  fetchAiConfigApi,
  fetchLlmProfileQuotaApi,
  saveAiConfigApi,
  testLlmProfileApi,
} from '../api/aiConfig';
import { formatClientError } from '../api/client';
import type { AiConfigStatus, LlmProfile, ProviderQuota } from '../types/workbench';
import { ProviderProfileCard } from './ai-settings/ProviderProfileCard';
import { ProviderProfileForm } from './ai-settings/ProviderProfileForm';
import { PROVIDER_PRESETS } from './ai-settings/presets';

interface AiSettingsModalProps {
  open: boolean;
  initialConfig?: AiConfigStatus | null;
  notice?: string | null;
  activePaperId?: string | null;
  onClose: () => void;
  onSaved: (config: AiConfigStatus) => void;
}

export function AiSettingsModal({
  open,
  initialConfig,
  notice,
  activePaperId,
  onClose,
  onSaved,
}: AiSettingsModalProps) {
  const [config, setConfig] = useState<AiConfigStatus | null>(initialConfig ?? null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [activeTab, setActiveTab] = useState<'llm' | 'mineru'>('llm');

  // llm tab subview: 'list' (cc-switch cards) vs 'form' (add / edit)
  const [viewMode, setViewMode] = useState<'list' | 'form'>('list');
  const [editingProfile, setEditingProfile] = useState<LlmProfile | null>(null);
  const [initialPresetId, setInitialPresetId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // per-profile quota & action states
  const [quotaMap, setQuotaMap] = useState<Record<number, ProviderQuota>>({});
  const [quotaLoadingMap, setQuotaLoadingMap] = useState<Record<number, boolean>>({});
  const [activatingId, setActivatingId] = useState<number | null>(null);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // global preferences (shelf auto enrich + MinerU token)
  const [autoEnrichOnShelf, setAutoEnrichOnShelf] = useState(true);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [mineruToken, setMineruToken] = useState('');
  const [showMineruToken, setShowMineruToken] = useState(false);
  const [editingMineruToken, setEditingMineruToken] = useState(false);
  const [clearMineruToken, setClearMineruToken] = useState(false);
  const mineruTokenInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const loadQuotasForProfiles = useCallback(async (profiles: LlmProfile[], refresh = false) => {
    const targets = profiles.filter((p) => p.quota_supported);
    if (targets.length === 0) return;

    setQuotaLoadingMap((prev) => {
      const next = { ...prev };
      for (const p of targets) next[p.id] = true;
      return next;
    });

    await Promise.all(
      targets.map(async (p) => {
        try {
          const res = await fetchLlmProfileQuotaApi(p.id, refresh);
          setQuotaMap((prev) => ({ ...prev, [p.id]: res }));
        } catch (err) {
          setQuotaMap((prev) => ({
            ...prev,
            [p.id]: {
              profile_id: p.id,
              provider_name: p.provider_name,
              supported: true,
              status: 'error',
              kind: 'none',
              message: formatClientError(err, '额度查询失败'),
            },
          }));
        } finally {
          setQuotaLoadingMap((prev) => ({ ...prev, [p.id]: false }));
        }
      })
    );
  }, []);

  const hydrateConfig = useCallback(
    (cfg: AiConfigStatus | null, triggerQuota = false) => {
      setConfig(cfg);
      setAutoEnrichOnShelf(cfg?.auto_enrich_on_shelf ?? true);
      setMineruToken('');
      setShowMineruToken(false);
      setEditingMineruToken(false);
      setClearMineruToken(false);
      if (triggerQuota && cfg?.profiles?.length) {
        void loadQuotasForProfiles(cfg.profiles, false);
      }
    },
    [loadQuotasForProfiles]
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      return;
    }
    // 仅在弹窗从关闭变为打开时初始化并拉取最新配置，避免弹窗内操作调用 onSaved 更新 initialConfig 后重置视图、清空提示并闪烁重载
    if (wasOpenRef.current) {
      return;
    }
    wasOpenRef.current = true;

    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setError(null);
      setToast(null);
      setViewMode('list');
      setEditingProfile(null);
      setInitialPresetId(null);
      setSearchQuery('');
      hydrateConfig(initialConfig ?? null, false);
      setLoadingConfig(true);
    });

    fetchAiConfigApi()
      .then((fresh) => {
        if (!cancelled) {
          hydrateConfig(fresh, true);
        }
      })
      .catch(() => {
        // Keep initialConfig if fetch fails
      })
      .finally(() => {
        if (!cancelled) setLoadingConfig(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, initialConfig, hydrateConfig]);

  useEffect(() => {
    if (editingMineruToken) {
      mineruTokenInputRef.current?.focus();
    }
  }, [editingMineruToken]);

  useEffect(() => {
    if (!open) return;
    // 严格遵守仅点击右上角 X 关闭整个弹窗，防止误触 Esc 或点击空白区域造成“闪退”错觉
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !actionBusy && !savingGlobal && activeTab === 'llm' && viewMode === 'form') {
        setViewMode('list');
        setEditingProfile(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, activeTab, viewMode, actionBusy, savingGlobal]);

  if (!open) return null;

  const profiles = config?.profiles ?? [];
  const filteredProfiles = searchQuery.trim()
    ? profiles.filter((p) => {
        const q = searchQuery.trim().toLowerCase();
        return (
          p.display_name.toLowerCase().includes(q) ||
          p.model_name.toLowerCase().includes(q) ||
          p.base_url.toLowerCase().includes(q) ||
          p.provider_name.toLowerCase().includes(q)
        );
      })
    : profiles;

  const busy = actionBusy || savingGlobal || activatingId !== null;
  const mineruUsed = config?.platform_mineru_used ?? 0;
  const mineruLimit = Math.max(1, config?.platform_mineru_limit ?? 3);
  const mineruPct = Math.min(100, Math.round((mineruUsed / mineruLimit) * 100));
  const hasPersonalMineru = Boolean(config?.mineru_configured && !clearMineruToken);

  const showToastMsg = (msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
      toastTimerRef.current = null;
    }, 4000);
  };

  const openAddForm = (presetId?: string) => {
    setActiveTab('llm');
    setError(null);
    setEditingProfile(null);
    setInitialPresetId(presetId ?? null);
    setViewMode('form');
  };

  const openEditForm = (profile: LlmProfile) => {
    setError(null);
    setEditingProfile(profile);
    setInitialPresetId(null);
    setViewMode('form');
  };

  const handleProfileSaved = (updated: AiConfigStatus) => {
    setConfig(updated);
    onSaved(updated);
    setViewMode('list');
    setEditingProfile(null);
    setInitialPresetId(null);
    showToastMsg('供应商配置已保存');
    if (updated.profiles?.length) {
      void loadQuotasForProfiles(updated.profiles, true);
    }
  };

  const handleActivate = async (profile: LlmProfile) => {
    if (busy || profile.is_active) return;
    setError(null);
    setActivatingId(profile.id);
    try {
      const updated = await activateLlmProfileApi(profile.id, activePaperId);
      setConfig(updated);
      onSaved(updated);
      showToastMsg(`已切换至「${profile.display_name}」`);
    } catch (err) {
      setError(formatClientError(err, '切换供应商失败'));
    } finally {
      setActivatingId(null);
    }
  };

  const handleDuplicate = async (profile: LlmProfile) => {
    if (busy) return;
    setError(null);
    setActionBusy(true);
    try {
      const updated = await duplicateLlmProfileApi(profile.id);
      setConfig(updated);
      onSaved(updated);
      showToastMsg(`已复制「${profile.display_name}」`);
    } catch (err) {
      setError(formatClientError(err, '复制档案失败'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = async (profile: LlmProfile) => {
    if (busy) return;
    setError(null);
    setActionBusy(true);
    try {
      const updated = await deleteLlmProfileApi(profile.id);
      setConfig(updated);
      onSaved(updated);
      setQuotaMap((prev) => {
        const next = { ...prev };
        delete next[profile.id];
        return next;
      });
      showToastMsg(`已删除「${profile.display_name}」`);
    } catch (err) {
      setError(formatClientError(err, '删除档案失败'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleTestCard = async (profile: LlmProfile) => {
    if (busy || testingId !== null) return;
    setError(null);
    setToast(null);
    setTestingId(profile.id);
    try {
      const res = await testLlmProfileApi(profile.id);
      if (res.ok) {
        showToastMsg(
          `「${profile.display_name}」连接成功${
            typeof res.latency_ms === 'number' ? ` · ${Math.round(res.latency_ms)}ms` : ''
          }`
        );
      } else {
        setError(`「${profile.display_name}」测试失败：${res.message}`);
      }
      // 静默同步后端落库的最近测通状态，刷新失败不覆盖本次测试结论
      try {
        const fresh = await fetchAiConfigApi();
        setConfig(fresh);
        onSaved(fresh);
      } catch {
        // Keep current test toast/error visible even if metadata refresh fails
      }
    } catch (err) {
      setError(`「${profile.display_name}」测试失败：${formatClientError(err, '测试连接失败')}`);
    } finally {
      setTestingId(null);
    }
  };

  const handleRefreshSingleQuota = async (profile: LlmProfile) => {
    if (!profile.quota_supported) return;
    setQuotaLoadingMap((prev) => ({ ...prev, [profile.id]: true }));
    try {
      const res = await fetchLlmProfileQuotaApi(profile.id, true);
      setQuotaMap((prev) => ({ ...prev, [profile.id]: res }));
    } catch (err) {
      setQuotaMap((prev) => ({
        ...prev,
        [profile.id]: {
          profile_id: profile.id,
          provider_name: profile.provider_name,
          supported: true,
          status: 'error',
          kind: 'none',
          message: formatClientError(err, '额度查询失败'),
        },
      }));
    } finally {
      setQuotaLoadingMap((prev) => ({ ...prev, [profile.id]: false }));
    }
  };

  const handleToggleAutoEnrich = async () => {
    if (busy) return;
    const next = !autoEnrichOnShelf;
    setAutoEnrichOnShelf(next);
    setSavingGlobal(true);
    try {
      const updated = await saveAiConfigApi({ auto_enrich_on_shelf: next });
      setConfig(updated);
      onSaved(updated);
    } catch (err) {
      setAutoEnrichOnShelf(!next);
      setError(formatClientError(err, '保存偏好设置失败'));
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleSaveMineru = async () => {
    if (busy) return;
    setError(null);
    setSavingGlobal(true);
    try {
      const updated = await saveAiConfigApi({
        clear_mineru_token: clearMineruToken || undefined,
        mineru_token: !clearMineruToken && mineruToken.trim() ? mineruToken.trim() : undefined,
      });
      hydrateConfig(updated, false);
      onSaved(updated);
      showToastMsg(clearMineruToken ? '已移除个人 MinerU Token' : 'MinerU 设置已保存');
    } catch (err) {
      setError(formatClientError(err, '保存 MinerU 设置失败'));
    } finally {
      setSavingGlobal(false);
    }
  };

  return (
    <div className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="ios-modal-enter w-full max-w-[640px] max-h-[90vh] flex flex-col bg-white border border-black/10 rounded-[22px] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* cc-switch Style Header */}
        <div className="px-5 py-3.5 border-b border-[#ECEAE4] flex items-center justify-between gap-3 shrink-0 flex-wrap">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[10px] bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0">
              <KeyRound className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <h2 className="text-[15px] font-semibold text-[#1C1917] tracking-[-0.01em] whitespace-nowrap">
                AI 供应商配置
              </h2>
              {config?.llm_configured ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[11px] font-medium max-w-[180px]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#2E9E5B] shrink-0" />
                  <span className="truncate">
                    直连 · {config.active_profile_name || config.model_name}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#B45309] text-[11px] font-medium">
                  未配置
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeTab === 'llm' && viewMode === 'list' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => openAddForm()}
                className="ios-press h-8 px-3 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer shadow-xs whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加供应商</span>
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              title="关闭"
              aria-label="关闭"
              className="ios-press p-1.5 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Dual-Track Switcher */}
        <div className="px-5 pt-3 pb-2.5 shrink-0 border-b border-[#ECEAE4] bg-[#FAF9F6]">
          <div role="tablist" aria-label="配置类别" className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'llm'}
              onClick={() => setActiveTab('llm')}
              className={`ios-press px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                activeTab === 'llm'
                  ? 'bg-[#FFFBEB] border-[#D97706] ring-2 ring-[#D97706]/15 shadow-xs'
                  : 'bg-white border-[#E6E4DD] hover:border-[#FDE68A]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <Sparkles className="w-3.5 h-3.5 text-[#B45309] shrink-0" />
                  <span className="text-[12.5px] font-semibold text-[#1C1917] truncate">
                    1. 大模型供应商
                  </span>
                </span>
                {loadingConfig ? (
                  <Loader2 className="w-3 h-3 animate-spin text-[#8C959F] shrink-0" />
                ) : (
                  <span className="px-1.5 py-0.5 rounded-full bg-[#FEF3C7] text-[#B45309] text-[10px] font-mono tabular-nums font-medium shrink-0">
                    {profiles.length} 个
                  </span>
                )}
              </div>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'mineru'}
              onClick={() => setActiveTab('mineru')}
              className={`ios-press px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
                activeTab === 'mineru'
                  ? 'bg-[#EFF6FF] border-[#BFDBFE] ring-2 ring-[#2563EB]/20 shadow-xs'
                  : 'bg-white border-[#E6E4DD] hover:border-[#BFDBFE]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <FileSearch2 className="w-3.5 h-3.5 text-[#1E40AF] shrink-0" />
                  <span className="text-[12.5px] font-semibold text-[#1C1917] truncate">
                    2. MinerU 解析
                  </span>
                </span>
                {hasPersonalMineru ? (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[10px] font-medium shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#2E9E5B]" />
                    已配置
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#DBEAFE] border border-[#BFDBFE] text-[#1E40AF] text-[10px] font-mono tabular-nums font-medium shrink-0">
                    免费 {mineruUsed}/{mineruLimit}
                  </span>
                )}
              </div>
            </button>
          </div>
        </div>

        {/* Fixed Feedback Banners (stay visible even when list is scrolled) */}
        {(toast || error) && (
          <div className="px-5 pt-3 space-y-2 shrink-0">
            {toast && (
              <div
                role="status"
                aria-live="polite"
                className="px-3.5 py-2 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[12px] flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-[#2E9E5B] shrink-0" />
                  <span className="truncate">{toast}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setToast(null)}
                  aria-label="关闭提示"
                  className="p-0.5 rounded hover:bg-black/5 text-[#047857]/75 hover:text-[#047857] cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12px] flex items-start justify-between gap-2"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="break-words">{error}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  aria-label="关闭错误提示"
                  className="p-0.5 rounded hover:bg-black/5 text-[#B91C1C]/75 hover:text-[#B91C1C] cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Scrollable Body */}
        <div className="p-5 space-y-3.5 overflow-y-auto flex-1">
          {notice && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[12px] flex items-start gap-2">
              <Sparkles className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          {activeTab === 'llm' ? (
            viewMode === 'form' ? (
              <ProviderProfileForm
                profile={editingProfile}
                initialPresetId={initialPresetId}
                activePaperId={activePaperId}
                onBack={() => {
                  setViewMode('list');
                  setEditingProfile(null);
                  setInitialPresetId(null);
                }}
                onSaved={handleProfileSaved}
              />
            ) : (
              <div className="space-y-3">
                {/* Search bar when user has 3+ profiles */}
                {profiles.length >= 3 && (
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[#8C959F] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="搜索供应商名称、模型名或地址…"
                      className="ios-input w-full h-8.5 pl-8.5 pr-3 text-[12px] bg-[#FAF9F6]"
                    />
                  </div>
                )}

                {loadingConfig && profiles.length === 0 ? (
                  <div className="py-10 flex items-center justify-center gap-2 text-[12.5px] text-[#78716C]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#D97706]" />
                    <span>正在加载供应商配置…</span>
                  </div>
                ) : profiles.length === 0 ? (
                  <div className="p-5 rounded-2xl bg-[#FAF9F6] border border-dashed border-[#D6D3CD] text-center space-y-3">
                    <p className="text-[13px] font-medium text-[#1C1917]">
                      暂无供应商，选择预设快速添加
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      {PROVIDER_PRESETS.filter((p) => p.id !== 'custom').map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => openAddForm(preset.id)}
                          className={`ios-press h-8 px-3 rounded-xl border text-[12px] font-medium cursor-pointer inline-flex items-center gap-1.5 ${preset.badgeClass}`}
                        >
                          <Plus className="w-3 h-3" />
                          <span>{preset.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : filteredProfiles.length === 0 ? (
                  <div className="py-8 text-center text-[12px] text-[#8C959F]">
                    未找到匹配「{searchQuery}」的供应商档案
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredProfiles.map((profile) => (
                      <ProviderProfileCard
                        key={profile.id}
                        profile={profile}
                        quota={quotaMap[profile.id]}
                        quotaLoading={Boolean(quotaLoadingMap[profile.id])}
                        activating={activatingId === profile.id}
                        testing={testingId === profile.id}
                        busy={busy}
                        onActivate={(p) => void handleActivate(p)}
                        onEdit={openEditForm}
                        onDuplicate={(p) => void handleDuplicate(p)}
                        onTest={(p) => void handleTestCard(p)}
                        onRefreshQuota={(p) => void handleRefreshSingleQuota(p)}
                        onDelete={(p) => void handleDelete(p)}
                      />
                    ))}
                  </div>
                )}

                {/* Global auto-enrich toggle */}
                <div className="pt-3 border-t border-[#ECEAE4] flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-[#1C1917]">
                      在读书架自动预热图表增强
                    </div>
                    <p className="text-[11px] text-[#78716C] leading-snug mt-0.5">
                      {autoEnrichOnShelf
                        ? '已开启：后台自动为在读书架论文预热图表语义（不阻塞阅读，会消耗 API 额度）'
                        : '已关闭：仅打开论文阅读时按需增强，更省 API 费用'}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoEnrichOnShelf}
                    aria-label="在读书架自动预热图表增强"
                    disabled={busy}
                    onClick={() => void handleToggleAutoEnrich()}
                    className={`relative inline-flex h-5.5 w-10 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                      autoEnrichOnShelf ? 'bg-[#D97706]' : 'bg-[#D6D3CD]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                        autoEnrichOnShelf ? 'translate-x-5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>
            )
          ) : (
            /* Section 2: MinerU Token (Cool Blue Track) */
            <section className="ios-tab-enter p-4 rounded-2xl bg-[#EFF6FF] border border-[#BFDBFE] space-y-3.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-[#1C1917]">
                    MinerU 文档解析 Token
                  </span>
                  <span className="px-1.5 py-0.5 rounded-md bg-[#DBEAFE] border border-[#BFDBFE] text-[#1E40AF] text-[10.5px] font-medium">
                    选填 · 与大模型 Key 独立
                  </span>
                </div>

                {hasPersonalMineru ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[11px] font-medium">
                    <CheckCircle2 className="w-3 h-3 text-[#2E9E5B]" />
                    已配置个人 Token
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[11px] font-medium font-mono tabular-nums">
                    平台免费新解析额度：已用 {mineruUsed} / {mineruLimit} 篇
                  </span>
                )}
              </div>

              {!hasPersonalMineru && (
                <div className="h-1.5 w-full rounded-full bg-[#DBEAFE] overflow-hidden">
                  <div
                    style={{ width: `${mineruPct}%` }}
                    className={`h-full rounded-full transition-all duration-300 ${
                      mineruUsed >= mineruLimit ? 'bg-[#DC2626]' : 'bg-[#D97706]'
                    }`}
                  />
                </div>
              )}

              <div className="px-3 py-2.5 rounded-xl bg-white border border-[#BFDBFE] flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#57606A]">
                <span>未配置时消耗平台免费额度 · SHA-256 秒传不扣次</span>
                <a
                  href="https://mineru.net/apiManage"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#DBEAFE] border border-[#BFDBFE] text-[#1E40AF] text-[11px] font-medium hover:underline shrink-0"
                >
                  <span>官网申请 Token</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="mineruToken" className="block text-[12px] font-medium text-[#57534E]">
                    MinerU API Token
                  </label>
                  {config?.mineru_configured && (clearMineruToken || editingMineruToken) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (clearMineruToken) {
                          setClearMineruToken(false);
                        } else {
                          setEditingMineruToken(false);
                        }
                        setMineruToken('');
                        setShowMineruToken(false);
                      }}
                      className={`text-[11px] font-medium cursor-pointer ${
                        clearMineruToken
                          ? 'text-[#D97706] hover:underline'
                          : 'text-[#57534E] hover:text-[#1C1917] hover:underline'
                      }`}
                    >
                      {clearMineruToken ? '已标记清除（点击撤销）' : '取消更换'}
                    </button>
                  )}
                </div>

                {hasPersonalMineru && !editingMineruToken ? (
                  <div className="px-3 py-2 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full bg-[#2E9E5B] shrink-0" />
                      <span className="text-[12px] font-medium text-[#047857] shrink-0">
                        已加密保存
                      </span>
                      <span className="text-[12px] font-mono text-[#047857]/85 truncate">
                        {config?.mineru_token_masked ? `· ${config.mineru_token_masked}` : ''}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setEditingMineruToken(true);
                          setMineruToken('');
                        }}
                        className="ios-press h-7 px-2.5 rounded-lg bg-white border border-[#A7F3D0] hover:border-[#2E9E5B] text-[11.5px] font-medium text-[#047857] cursor-pointer disabled:opacity-50"
                      >
                        更换
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setClearMineruToken(true);
                          setEditingMineruToken(false);
                          setMineruToken('');
                        }}
                        className="ios-press h-7 px-2.5 rounded-lg bg-white border border-[#FECACA] hover:bg-[#FEF2F2] text-[11.5px] font-medium text-[#DC2626] cursor-pointer disabled:opacity-50"
                      >
                        清除
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="relative">
                    <input
                      ref={mineruTokenInputRef}
                      id="mineruToken"
                      type={showMineruToken ? 'text' : 'password'}
                      autoComplete="new-password"
                      disabled={busy || clearMineruToken}
                      value={mineruToken}
                      onChange={(e) => setMineruToken(e.target.value)}
                      placeholder={
                        clearMineruToken
                          ? '保存后将移除个人 MinerU Token'
                          : config?.mineru_configured
                            ? '输入新的 MinerU Token（留空保存将保留原 Token）'
                            : '可选，粘贴个人 MinerU API Token'
                      }
                      className="ios-input w-full h-9.5 pl-3 pr-9 text-[12.5px] font-mono bg-white disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowMineruToken((v) => !v)}
                      aria-label={showMineruToken ? '隐藏 MinerU Token' : '显示 MinerU Token'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                    >
                      {showMineruToken ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                )}
              </div>

              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveMineru()}
                  className="ios-press h-8.5 px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  {savingGlobal && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>保存 MinerU 设置</span>
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
