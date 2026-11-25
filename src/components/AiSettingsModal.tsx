import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Sparkles,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import {
  deleteAiConfigApi,
  fetchAiConfigApi,
  saveAiConfigApi,
  testAiConfigApi,
} from '../api/aiConfig';
import type { AiConfigStatus, SaveAiConfigPayload, TestAiConfigResponse } from '../types/workbench';

interface AiSettingsModalProps {
  open: boolean;
  initialConfig?: AiConfigStatus | null;
  notice?: string | null;
  onClose: () => void;
  onSaved: (config: AiConfigStatus) => void;
}

interface ProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  modelPlaceholder: string;
}

const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'aliyun-bailian',
    label: '阿里云百炼',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-vl-max',
    modelPlaceholder: '例如 qwen-vl-max / qwen2.5-vl-72b-instruct',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    modelPlaceholder: '例如 deepseek-chat / deepseek-vl2',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    modelPlaceholder: '例如 gpt-4o / gpt-4.1',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
    modelPlaceholder: '例如 Qwen/Qwen2.5-VL-72B-Instruct',
  },
  {
    id: 'custom',
    label: '自定义',
    baseUrl: '',
    defaultModel: '',
    modelPlaceholder: '输入兼容 OpenAI 的视觉/多模态模型名称',
  },
] as const;

function matchPresetId(providerName?: string | null, baseUrl?: string | null): string {
  const byName = PROVIDER_PRESETS.find((p) => p.id === providerName);
  if (byName) return byName.id;
  if (baseUrl) {
    const lower = baseUrl.trim().toLowerCase();
    const byUrl = PROVIDER_PRESETS.find(
      (p) => p.baseUrl && lower.startsWith(p.baseUrl.toLowerCase())
    );
    if (byUrl) return byUrl.id;
  }
  return providerName || baseUrl ? 'custom' : 'aliyun-bailian';
}

export function AiSettingsModal({
  open,
  initialConfig,
  notice,
  onClose,
  onSaved,
}: AiSettingsModalProps) {
  const [config, setConfig] = useState<AiConfigStatus | null>(initialConfig ?? null);
  const [loadingConfig, setLoadingConfig] = useState(false);

  const [providerId, setProviderId] = useState<string>('aliyun-bailian');
  const [baseUrl, setBaseUrl] = useState(PROVIDER_PRESETS[0].baseUrl);
  const [modelName, setModelName] = useState(PROVIDER_PRESETS[0].defaultModel);
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);

  const [mineruToken, setMineruToken] = useState('');
  const [showMineruToken, setShowMineruToken] = useState(false);
  const [clearMineruToken, setClearMineruToken] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestAiConfigResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [deletingAll, setDeletingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hydrateForm = (cfg: AiConfigStatus | null) => {
    setConfig(cfg);
    const matched = matchPresetId(cfg?.provider_name, cfg?.base_url);
    const preset = PROVIDER_PRESETS.find((p) => p.id === matched) ?? PROVIDER_PRESETS[0];
    setProviderId(matched);
    setBaseUrl(cfg?.base_url ?? preset.baseUrl);
    setModelName(cfg?.model_name ?? preset.defaultModel);
    setApiKey('');
    setMineruToken('');
    setClearMineruToken(false);
    setTestResult(null);
    setConfirmClearAll(false);
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    hydrateForm(initialConfig ?? null);

    let cancelled = false;
    setLoadingConfig(true);
    fetchAiConfigApi()
      .then((fresh) => {
        if (!cancelled) {
          hydrateForm(fresh);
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
  }, [open, initialConfig]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !saving && !testing && !deletingAll) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, testing, deletingAll, onClose]);

  if (!open) return null;

  const activePreset =
    PROVIDER_PRESETS.find((p) => p.id === providerId) ?? PROVIDER_PRESETS[4];
  const busy = saving || testing || deletingAll;

  const handleSelectPreset = (preset: ProviderPreset) => {
    setProviderId(preset.id);
    setTestResult(null);
    if (preset.id !== 'custom') {
      setBaseUrl(preset.baseUrl);
      const isExistingDefault =
        !modelName.trim() || PROVIDER_PRESETS.some((p) => p.defaultModel === modelName.trim());
      if (isExistingDefault) {
        setModelName(preset.defaultModel);
      }
    }
  };

  const buildPayload = (): SaveAiConfigPayload => {
    const payload: SaveAiConfigPayload = {
      provider_name: providerId,
      base_url: baseUrl.trim(),
      model_name: modelName.trim(),
    };
    if (apiKey.trim()) {
      payload.api_key = apiKey.trim();
    }
    if (clearMineruToken) {
      payload.clear_mineru_token = true;
    } else if (mineruToken.trim()) {
      payload.mineru_token = mineruToken.trim();
    }
    return payload;
  };

  const handleTest = async () => {
    if (busy) return;
    setError(null);
    setTestResult(null);

    if (!baseUrl.trim() || !modelName.trim()) {
      setError('请先填写 Base URL 与模型名称后再测试连接。');
      return;
    }
    if (!apiKey.trim() && !config?.llm_configured) {
      setError('请填写 API Key 后再测试连接。');
      return;
    }

    setTesting(true);
    try {
      const res = await testAiConfigApi(buildPayload());
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : '连接测试失败',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (busy) return;
    setError(null);

    const trimmedBase = baseUrl.trim();
    const trimmedModel = modelName.trim();
    const trimmedKey = apiKey.trim();

    if (!trimmedBase || !trimmedModel) {
      setError('请填写 Base URL 与多模态模型名称。');
      return;
    }
    if (!trimmedKey && !config?.llm_configured) {
      setError('首次配置请填写 LLM API Key。');
      return;
    }

    setSaving(true);
    try {
      const updated = await saveAiConfigApi(buildPayload());
      onSaved(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存配置失败，请检查输入');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAll = async () => {
    if (busy) return;
    setDeletingAll(true);
    setError(null);
    try {
      const cleared = await deleteAiConfigApi();
      onSaved(cleared);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除配置失败');
    } finally {
      setDeletingAll(false);
    }
  };

  const mineruUsed = config?.platform_mineru_used ?? 0;
  const mineruLimit = Math.max(1, config?.platform_mineru_limit ?? 3);
  const mineruPct = Math.min(100, Math.round((mineruUsed / mineruLimit) * 100));
  const hasPersonalMineru = Boolean(config?.mineru_configured && !clearMineruToken);

  return (
    <div
      className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="ios-modal-enter w-full max-w-[540px] max-h-[90vh] flex flex-col bg-white border border-black/10 rounded-[22px] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-[#ECEAE4] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-[10px] bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
              <KeyRound className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#1C1917] tracking-[-0.01em]">
                AI 模型与解析密钥配置
              </h2>
              <p className="text-[11.5px] text-[#78716C]">
                BYOK 个人私有加密存储 · 不消耗公共额度
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            title="关闭 (Esc)"
            className="ios-press p-1.5 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 space-y-5 overflow-y-auto flex-1">
          {notice && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[12px] flex items-start gap-2">
              <Sparkles className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12px] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Section 1: LLM / VLM Configuration */}
          <section className="p-4 rounded-2xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold text-[#1C1917]">
                  大模型（LLM / VLM）配置
                </span>
                <span className="px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#B45309] text-[10.5px] font-medium">
                  必填 · 解锁 AI 问答
                </span>
              </div>
              {loadingConfig ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#8C959F]" />
              ) : config?.llm_configured ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2E9E5B]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#2E9E5B]" />
                  已配置
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#D97706]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />
                  未配置
                </span>
              )}
            </div>

            {/* Provider Presets */}
            <div className="flex flex-wrap gap-1.5">
              {PROVIDER_PRESETS.map((preset) => {
                const active = providerId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={busy}
                    onClick={() => handleSelectPreset(preset)}
                    className={`ios-press h-7 px-2.5 rounded-full text-[11.5px] font-medium border cursor-pointer transition-colors ${
                      active
                        ? 'bg-[#D97706] border-[#D97706] text-white shadow-2xs'
                        : 'bg-white border-[#E6E4DD] text-[#57606A] hover:border-[#D97706]/50 hover:text-[#1F2328]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            {/* Base URL */}
            <div className="space-y-1">
              <label htmlFor="aiBaseUrl" className="block text-[12px] font-medium text-[#57534E]">
                Base URL（OpenAI 兼容接口地址）
              </label>
              <input
                id="aiBaseUrl"
                type="url"
                disabled={busy}
                value={baseUrl}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setTestResult(null);
                }}
                placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
                className="ios-input w-full h-9.5 px-3 text-[12.5px] font-mono bg-white"
              />
            </div>

            {/* Model Name */}
            <div className="space-y-1">
              <label htmlFor="aiModelName" className="block text-[12px] font-medium text-[#57534E]">
                模型名称（需支持视觉 / 多模态）
              </label>
              <input
                id="aiModelName"
                type="text"
                disabled={busy}
                value={modelName}
                onChange={(e) => {
                  setModelName(e.target.value);
                  setTestResult(null);
                }}
                placeholder={activePreset.modelPlaceholder}
                className="ios-input w-full h-9.5 px-3 text-[12.5px] font-mono bg-white"
              />
            </div>

            {/* API Key */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label htmlFor="aiApiKey" className="block text-[12px] font-medium text-[#57534E]">
                  API Key
                </label>
                {config?.llm_configured && (
                  <span className="text-[11px] text-[#78716C]">留空则保持原密钥不变</span>
                )}
              </div>
              <div className="relative">
                <input
                  id="aiApiKey"
                  type={showApiKey ? 'text' : 'password'}
                  autoComplete="new-password"
                  disabled={busy}
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    setTestResult(null);
                  }}
                  placeholder={
                    config?.api_key_masked
                      ? `${config.api_key_masked}（留空则保持原密钥不变）`
                      : 'sk-...'
                  }
                  className="ios-input w-full h-9.5 pl-3 pr-9 text-[12.5px] font-mono bg-white"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((v) => !v)}
                  aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8C959F] hover:text-[#1F2328] cursor-pointer"
                >
                  {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {/* Test Connection Row */}
            <div className="pt-0.5 flex items-center justify-between gap-2 flex-wrap">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleTest()}
                className="ios-press h-8 px-3 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#FFFBEB] hover:border-[#D97706] disabled:opacity-50 text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer"
              >
                {testing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97706]" />
                ) : (
                  <Wifi className="w-3.5 h-3.5 text-[#D97706]" />
                )}
                <span>{testing ? '测试中…' : '测试连接'}</span>
              </button>

              {testResult && (
                <div
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium border ${
                    testResult.ok
                      ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                      : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#2E9E5B]" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5 text-[#DC2626]" />
                  )}
                  <span className="truncate max-w-[260px]">
                    {testResult.ok
                      ? `${testResult.message || '连接成功'}${
                          typeof testResult.latency_ms === 'number'
                            ? ` · ${Math.round(testResult.latency_ms)}ms`
                            : ''
                        }`
                      : testResult.message}
                  </span>
                </div>
              )}
            </div>
          </section>

          {/* Section 2: MinerU Token (Optional) */}
          <section className="p-4 rounded-2xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold text-[#1C1917]">
                  MinerU 文档解析 Token
                </span>
                <span className="px-1.5 py-0.5 rounded-md bg-[#EFECE5] text-[#57606A] text-[10.5px] font-medium">
                  选填 · 解锁无限篇解析
                </span>
              </div>

              {hasPersonalMineru ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[11px] font-medium">
                  <CheckCircle2 className="w-3 h-3 text-[#2E9E5B]" />
                  已配置个人 Token · 不限篇数
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[11px] font-medium font-mono tabular-nums">
                  平台免费新解析额度：已用 {mineruUsed} / {mineruLimit} 篇
                </span>
              )}
            </div>

            {!hasPersonalMineru && (
              <div className="h-1.5 w-full rounded-full bg-[#E6E4DD] overflow-hidden">
                <div
                  style={{ width: `${mineruPct}%` }}
                  className={`h-full rounded-full transition-all duration-300 ${
                    mineruUsed >= mineruLimit ? 'bg-[#DC2626]' : 'bg-[#D97706]'
                  }`}
                />
              </div>
            )}

            <p className="text-[11.5px] text-[#57606A] leading-relaxed">
              MinerU 官网每日免费 5000 页；全站已有论文秒传不消耗额度。
            </p>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="mineruToken" className="block text-[12px] font-medium text-[#57534E]">
                  MinerU API Token
                </label>
                {config?.mineru_configured && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setClearMineruToken((v) => !v);
                      setMineruToken('');
                    }}
                    className={`text-[11px] font-medium cursor-pointer ${
                      clearMineruToken
                        ? 'text-[#D97706] hover:underline'
                        : 'text-[#DC2626] hover:underline'
                    }`}
                  >
                    {clearMineruToken ? '已标记清除（点击撤销）' : '清除 Token'}
                  </button>
                )}
              </div>

              <div className="relative">
                <input
                  id="mineruToken"
                  type={showMineruToken ? 'text' : 'password'}
                  autoComplete="new-password"
                  disabled={busy || clearMineruToken}
                  value={mineruToken}
                  onChange={(e) => setMineruToken(e.target.value)}
                  placeholder={
                    clearMineruToken
                      ? '保存后将移除个人 MinerU Token'
                      : config?.mineru_token_masked
                        ? `${config.mineru_token_masked}（留空则保持不变）`
                        : '可选，粘贴 MinerU API Token 解锁无限篇新解析'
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
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#ECEAE4] bg-[#FAF9F6] flex items-center justify-between gap-2 shrink-0 flex-wrap">
          <div>
            {confirmClearAll ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDeleteAll()}
                  className="ios-press h-8 px-2.5 rounded-xl bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  {deletingAll && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>确认移除</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmClearAll(false)}
                  className="ios-press h-8 px-2.5 rounded-xl border border-[#D1D5DB] bg-white text-[12px] text-[#57606A] cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy || (!config?.llm_configured && !config?.mineru_configured)}
                onClick={() => setConfirmClearAll(true)}
                className="ios-press h-8 px-2.5 rounded-xl border border-[#FECACA] bg-white hover:bg-[#FEF2F2] text-[#B91C1C] disabled:opacity-40 text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>移除全部密钥</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="ios-press h-8.5 px-3.5 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] disabled:opacity-45 text-[12.5px] text-[#57606A] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSave()}
              className="ios-press h-8.5 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>保存配置</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
