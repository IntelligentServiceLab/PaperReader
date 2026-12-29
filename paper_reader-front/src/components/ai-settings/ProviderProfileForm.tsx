import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Wifi,
} from 'lucide-react';
import {
  createLlmProfileApi,
  fetchProviderModelsApi,
  testAiConfigApi,
  testLlmProfileApi,
  updateLlmProfileApi,
} from '../../api/aiConfig';
import { formatClientError } from '../../api/client';
import type {
  AiConfigStatus,
  LlmProfile,
  TestAiConfigResponse,
  UpsertLlmProfilePayload,
} from '../../types/workbench';
import {
  type CustomHeaderRow,
  LEGACY_PRESET_MODELS,
  MAX_CUSTOM_HEADERS,
  PROVIDER_PRESETS,
  type ProviderPreset,
  formatContextWindowLabel,
  isMultimodalModel,
  isThinkingModel,
  matchPresetId,
  recordToHeaderRows,
  validateCustomHeaderRows,
} from './presets';

interface ProviderProfileFormProps {
  profile: LlmProfile | null;
  initialPresetId?: string | null;
  activePaperId?: string | null;
  onBack: () => void;
  onSaved: (config: AiConfigStatus) => void;
}

export function ProviderProfileForm({
  profile,
  initialPresetId,
  activePaperId,
  onBack,
  onSaved,
}: ProviderProfileFormProps) {
  const isEditing = Boolean(profile);
  const startPresetId = profile
    ? matchPresetId(profile.provider_name, profile.base_url)
    : initialPresetId && PROVIDER_PRESETS.some((p) => p.id === initialPresetId)
      ? initialPresetId
      : 'aliyun-bailian';
  const startPreset =
    PROVIDER_PRESETS.find((p) => p.id === startPresetId) ?? PROVIDER_PRESETS[0];

  const [displayName, setDisplayName] = useState(
    profile?.display_name ?? (startPreset.id === 'custom' ? '' : startPreset.label)
  );
  const [providerId, setProviderId] = useState<string>(startPresetId);
  const [baseUrl, setBaseUrl] = useState(profile?.base_url ?? startPreset.baseUrl);
  const [modelName, setModelName] = useState(profile?.model_name ?? startPreset.defaultModel);
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [editingApiKey, setEditingApiKey] = useState(false);
  const [activateImmediately, setActivateImmediately] = useState(true);

  const [contextWindowInput, setContextWindowInput] = useState(
    profile?.context_window_source === 'user' && profile?.context_window_tokens
      ? String(profile.context_window_tokens)
      : ''
  );
  const [customHeaderRows, setCustomHeaderRows] = useState<CustomHeaderRow[]>(() =>
    profile
      ? recordToHeaderRows(profile.custom_headers)
      : recordToHeaderRows(startPreset.defaultHeaders)
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestAiConfigResponse | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelsDropdownOpen, setModelsDropdownOpen] = useState(false);
  const [filterModelsByInput, setFilterModelsByInput] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const modelDropdownRef = useRef<HTMLDivElement | null>(null);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);
  const headerSeqRef = useRef(1);

  useEffect(() => {
    if (editingApiKey) {
      apiKeyInputRef.current?.focus();
    }
  }, [editingApiKey]);

  useEffect(() => {
    if (!modelsDropdownOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(ev.target as Node)) {
        setModelsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [modelsDropdownOpen]);

  const activePreset =
    PROVIDER_PRESETS.find((p) => p.id === providerId) ??
    PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1];
  const busy = saving || testing;
  const hasUsableKey = Boolean(apiKey.trim() || isEditing);
  const canFetchModels = Boolean(baseUrl.trim()) && hasUsableKey;
  const headerValidation = validateCustomHeaderRows(customHeaderRows);
  const validHeaderCount = Object.keys(headerValidation.map).length;
  const advancedConfiguredCount = (contextWindowInput.trim() ? 1 : 0) + validHeaderCount;
  const baseUrlChangedWhileKeyKept = Boolean(
    isEditing &&
      !editingApiKey &&
      baseUrl.trim() !== (profile?.base_url ?? '').trim()
  );

  const filteredModels =
    filterModelsByInput && modelName.trim()
      ? fetchedModels.filter((m) => m.toLowerCase().includes(modelName.trim().toLowerCase()))
      : fetchedModels;

  const clearFetchedModels = () => {
    setFetchedModels([]);
    setModelsDropdownOpen(false);
    setFilterModelsByInput(false);
    setModelsError(null);
  };

  const handleSelectPreset = (preset: ProviderPreset) => {
    const prevPresetLabel = activePreset.label;
    setProviderId(preset.id);
    setTestResult(null);
    clearFetchedModels();
    if (preset.id !== 'custom') {
      setBaseUrl(preset.baseUrl);
      const trimmedCurrent = modelName.trim();
      const isExistingDefault =
        !trimmedCurrent ||
        PROVIDER_PRESETS.some((p) => p.defaultModel === trimmedCurrent) ||
        LEGACY_PRESET_MODELS.has(trimmedCurrent);
      if (isExistingDefault) {
        setModelName(preset.defaultModel);
      }
      if (!isEditing && (!displayName.trim() || displayName.trim() === prevPresetLabel)) {
        setDisplayName(preset.label);
      }
    }
    if (preset.defaultHeaders) {
      setCustomHeaderRows((prev) => {
        const next = [...prev];
        for (const [key, value] of Object.entries(preset.defaultHeaders ?? {})) {
          const exists = next.some((r) => r.key.trim().toLowerCase() === key.toLowerCase());
          if (!exists && next.length < MAX_CUSTOM_HEADERS) {
            next.push({
              id: `hdr-${headerSeqRef.current}`,
              key,
              value,
            });
            headerSeqRef.current += 1;
          }
        }
        return next;
      });
    }
  };

  const addHeaderRow = (key = '', value = '') => {
    if (customHeaderRows.length >= MAX_CUSTOM_HEADERS) return;
    const nextId = `hdr-${headerSeqRef.current}`;
    headerSeqRef.current += 1;
    setCustomHeaderRows((prev) => [...prev, { id: nextId, key, value }]);
    setTestResult(null);
  };

  const applyHeaderTemplate = (key: string, value: string) => {
    setAdvancedOpen(true);
    setTestResult(null);
    setCustomHeaderRows((prev) => {
      const existingIdx = prev.findIndex(
        (row) => row.key.trim().toLowerCase() === key.toLowerCase()
      );
      if (existingIdx >= 0) {
        return prev.map((row, idx) => (idx === existingIdx ? { ...row, key, value } : row));
      }
      if (prev.length >= MAX_CUSTOM_HEADERS) return prev;
      const nextId = `hdr-${headerSeqRef.current}`;
      headerSeqRef.current += 1;
      return [...prev, { id: nextId, key, value }];
    });
  };

  const handleFetchModels = async () => {
    if (busy || fetchingModels) return;
    if (!baseUrl.trim()) {
      setModelsError('请先填写 Base URL');
      return;
    }
    if (!hasUsableKey) {
      setModelsError('请先填写 API Key');
      return;
    }
    if (headerValidation.firstError) {
      setAdvancedOpen(true);
      setModelsError(`自定义请求头有误：${headerValidation.firstError}`);
      return;
    }

    setFetchingModels(true);
    setModelsError(null);
    try {
      const models = await fetchProviderModelsApi({
        profile_id: profile?.id,
        base_url: baseUrl.trim(),
        api_key: apiKey.trim() || undefined,
        custom_headers: headerValidation.map,
      });
      setFetchedModels(models);
      setFilterModelsByInput(false);
      if (models.length === 0) {
        setModelsDropdownOpen(false);
        setModelsError('服务商未返回可用模型');
      } else {
        setModelsDropdownOpen(true);
      }
    } catch (err) {
      const rawMsg = formatClientError(err, '请求失败');
      const cleanedMsg = rawMsg.replace(/^拉取模型列表失败[:：]\s*/, '').trim() || rawMsg;
      setModelsError(cleanedMsg);
      setModelsDropdownOpen(false);
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTest = async () => {
    if (busy) return;
    setError(null);
    setTestResult(null);

    if (!baseUrl.trim() || !modelName.trim()) {
      setError('请先填写 Base URL 与模型名称后再测试连接。');
      return;
    }
    if (!apiKey.trim() && !isEditing) {
      setError('请填写 API Key 后再测试连接。');
      return;
    }
    if (headerValidation.firstError) {
      setAdvancedOpen(true);
      setError(`自定义请求头有误：${headerValidation.firstError}`);
      return;
    }

    setTesting(true);
    try {
      const testPayload = {
        profile_id: profile?.id,
        provider_name: providerId,
        base_url: baseUrl.trim(),
        model_name: modelName.trim(),
        api_key: apiKey.trim() || undefined,
        custom_headers: headerValidation.map,
      };
      const res = profile
        ? await testLlmProfileApi(profile.id, testPayload)
        : await testAiConfigApi(testPayload);
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        message: formatClientError(err, '连接测试失败'),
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
    if (!trimmedKey && !isEditing) {
      setError('新增供应商请填写 API Key。');
      return;
    }
    if (headerValidation.firstError) {
      setAdvancedOpen(true);
      setError(`自定义请求头有误：${headerValidation.firstError}`);
      return;
    }

    const payload: UpsertLlmProfilePayload = {
      display_name: displayName.trim() || undefined,
      provider_name: providerId,
      base_url: trimmedBase,
      model_name: trimmedModel,
      custom_headers: headerValidation.map,
    };
    const trimmedCtx = contextWindowInput.trim();
    if (trimmedCtx) {
      const parsedCtx = Number(trimmedCtx);
      if (Number.isFinite(parsedCtx) && parsedCtx >= 8192 && parsedCtx <= 2000000) {
        payload.context_window_tokens = Math.round(parsedCtx);
      }
    } else if (profile?.context_window_source === 'user') {
      payload.clear_context_window = true;
    }
    if (trimmedKey) {
      payload.api_key = trimmedKey;
    }
    if (!isEditing) {
      payload.activate_immediately = activateImmediately;
    }
    if (activePaperId && activePaperId.trim()) {
      payload.active_paper_id = activePaperId.trim();
    }

    setSaving(true);
    try {
      const updated = profile
        ? await updateLlmProfileApi(profile.id, payload)
        : await createLlmProfileApi(payload);
      onSaved(updated);
    } catch (err) {
      setError(formatClientError(err, '保存供应商配置失败'));
    } finally {
      setSaving(false);
    }
  };

  const ctxDisplayLabel = formatContextWindowLabel(profile?.context_window_tokens);

  return (
    <div className="ios-tab-enter space-y-3.5">
      {/* Sub-header */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onBack}
          className="ios-press inline-flex items-center gap-1.5 text-[12px] font-medium text-[#57534E] hover:text-[#1C1917] cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>返回供应商列表</span>
        </button>
        <span className="text-[11.5px] font-semibold text-[#1C1917]">
          {isEditing ? `编辑 · ${profile?.display_name}` : '添加新供应商'}
        </span>
      </div>

      {error && (
        <div className="px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12px] flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <section className="p-4 rounded-2xl bg-[#FAF9F6] border border-[#FDE68A] space-y-3.5">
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

        {/* Display Name */}
        <div className="space-y-1">
          <label htmlFor="profileDisplayName" className="block text-[12px] font-medium text-[#57534E]">
            展示名称
          </label>
          <input
            id="profileDisplayName"
            type="text"
            maxLength={64}
            disabled={busy}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="例如 Command Code 主力 / 百炼视觉"
            className="ios-input w-full h-9 px-3 text-[12.5px] bg-white"
          />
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
              clearFetchedModels();
            }}
            placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
            className="ios-input w-full h-9.5 px-3 text-[12.5px] font-mono bg-white"
          />
        </div>

        {/* Model Name + Fetch Models Dropdown */}
        <div className="space-y-1" ref={modelDropdownRef}>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="aiModelName" className="block text-[12px] font-medium text-[#57534E]">
              模型名称（需支持视觉 / 多模态）
            </label>
            {fetchedModels.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setFilterModelsByInput(false);
                  setModelsDropdownOpen((v) => !v);
                }}
                className="text-[11px] font-medium text-[#B45309] hover:underline cursor-pointer"
              >
                已拉取 {fetchedModels.length} 个模型{modelsDropdownOpen ? '（收起）' : '（展开）'}
              </button>
            ) : !hasUsableKey ? (
              <span className="text-[11px] text-[#8C959F]">请先填写 API Key 再获取列表</span>
            ) : null}
          </div>

          <div className="relative">
            <div className="flex items-center gap-2">
              <input
                id="aiModelName"
                type="text"
                disabled={busy}
                value={modelName}
                onFocus={() => {
                  if (fetchedModels.length > 0) {
                    setFilterModelsByInput(false);
                    setModelsDropdownOpen(true);
                  }
                }}
                onChange={(e) => {
                  setModelName(e.target.value);
                  setTestResult(null);
                  if (fetchedModels.length > 0) {
                    setFilterModelsByInput(true);
                    setModelsDropdownOpen(true);
                  }
                }}
                placeholder={activePreset.modelPlaceholder}
                className="ios-input flex-1 min-w-0 h-9.5 px-3 text-[12.5px] font-mono bg-white"
              />
              <button
                type="button"
                disabled={busy || fetchingModels || !canFetchModels}
                onClick={() => void handleFetchModels()}
                className="ios-press shrink-0 h-9.5 px-3 rounded-[10px] border border-[#F59E0B]/45 bg-[#FFFBEB] hover:bg-[#FEF3C7] hover:border-[#D97706] disabled:opacity-45 disabled:cursor-not-allowed text-[12px] font-medium text-[#B45309] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-[#D97706] ${fetchingModels ? 'animate-spin' : ''}`}
                />
                <span>{fetchingModels ? '获取中…' : '获取模型'}</span>
              </button>
            </div>

            {modelsDropdownOpen && fetchedModels.length > 0 && (
              <div
                role="listbox"
                aria-label="可用模型列表"
                className="absolute left-0 right-0 top-full mt-1.5 z-20 bg-white/96 backdrop-blur-md border border-black/10 rounded-xl shadow-[0_12px_32px_-8px_rgba(28,25,23,0.18)] max-h-[210px] overflow-y-auto py-1"
              >
                {filteredModels.length === 0 ? (
                  <div className="px-3 py-2.5 text-[12px] text-[#78716C] text-center">
                    无匹配模型，可直接使用「{modelName.trim()}」
                  </div>
                ) : (
                  filteredModels.map((item) => {
                    const selected = item === modelName.trim();
                    const multimodal = isMultimodalModel(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          setModelName(item);
                          setModelsDropdownOpen(false);
                          setFilterModelsByInput(false);
                          setTestResult(null);
                        }}
                        className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-[12px] transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[#FFFBEB] text-[#92400E] font-medium'
                            : 'text-[#1F2328] hover:bg-[#FAF8F4]'
                        }`}
                      >
                        <span className="font-mono truncate flex items-center gap-1.5 min-w-0">
                          {selected && <Check className="w-3.5 h-3.5 text-[#D97706] shrink-0" />}
                          <span className="truncate">{item}</span>
                        </span>
                        {multimodal && (
                          <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-[#FEF3C7] border border-[#FDE68A]/80 text-[#B45309] text-[10px] font-medium">
                            视觉
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {modelsError && (
            <p className="text-[11.5px] text-[#B45309] leading-relaxed">
              获取失败：{modelsError}，仍可手动输入模型名称
            </p>
          )}

          {isThinkingModel(modelName) && (
            <div className="px-2.5 py-2 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[11.5px] leading-relaxed">
              提示：思考/推理型模型首字响应偏慢，日常科研阅读推荐常规视觉模型（如{' '}
              <span className="font-mono">qwen3-vl-plus</span>、
              <span className="font-mono">gpt-4o</span>）。
            </div>
          )}
        </div>

        {/* API Key (A35 Read-only green status card vs edit mode) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="aiApiKey" className="block text-[12px] font-medium text-[#57534E]">
              API Key
            </label>
            {isEditing && editingApiKey && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditingApiKey(false);
                  setApiKey('');
                  setShowApiKey(false);
                  setTestResult(null);
                }}
                className="text-[11px] font-medium text-[#57534E] hover:text-[#1C1917] hover:underline cursor-pointer"
              >
                取消更换
              </button>
            )}
          </div>

          {isEditing && !editingApiKey ? (
            <div className="px-3 py-2 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-[#2E9E5B] shrink-0" />
                <span className="text-[12px] font-medium text-[#047857] shrink-0">
                  已加密保存
                </span>
                <span className="text-[12px] font-mono text-[#047857]/85 truncate">
                  {profile?.api_key_masked ? `· ${profile.api_key_masked}` : ''}
                </span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditingApiKey(true);
                  setApiKey('');
                  setTestResult(null);
                }}
                className="ios-press shrink-0 h-7 px-2.5 rounded-lg bg-white border border-[#A7F3D0] hover:border-[#2E9E5B] text-[11.5px] font-medium text-[#047857] cursor-pointer disabled:opacity-50"
              >
                更换 Key
              </button>
            </div>
          ) : (
            <div className="relative">
              <input
                ref={apiKeyInputRef}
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
                  isEditing ? '输入新的 API Key（留空保存将保留原密钥）' : 'sk-...'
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
          )}

          {baseUrlChangedWhileKeyKept && (
            <div className="px-2.5 py-2 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[11.5px] leading-relaxed flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 text-[#D97706] shrink-0 mt-0.5" />
              <span>检测到 Base URL 已变更，若切换了服务商请点击「更换 Key」同步更新密钥</span>
            </div>
          )}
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
              <span
                title={!testResult.ok ? testResult.message : undefined}
                className="truncate max-w-[260px]"
              >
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

        {/* Collapsible Advanced Settings (A35 + A39) */}
        <div className="pt-2 border-t border-[#ECEAE4]">
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            aria-expanded={advancedOpen}
            className="w-full py-1.5 flex items-center justify-between gap-2 text-left cursor-pointer group"
          >
            <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#57534E] group-hover:text-[#1C1917]">
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#78716C]" />
              <span>高级设置</span>
            </span>
            <span className="inline-flex items-center gap-1.5 shrink-0">
              {advancedConfiguredCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] text-[10.5px] font-medium tabular-nums">
                  已配 {advancedConfiguredCount} 项
                </span>
              )}
              {advancedOpen ? (
                <ChevronUp className="w-4 h-4 text-[#78716C]" />
              ) : (
                <ChevronDown className="w-4 h-4 text-[#78716C]" />
              )}
            </span>
          </button>

          {advancedOpen && (
            <div className="mt-2.5 p-3 rounded-xl bg-white border border-[#E6E4DD] space-y-3.5">
              {/* Context Window Override */}
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="aiContextWindow" className="text-[11.5px] font-medium text-[#57534E]">
                    上下文窗口上限（可选）
                  </label>
                  <span className="text-[11px] font-mono text-[#78716C]">
                    {ctxDisplayLabel ? `当前：${ctxDisplayLabel}` : '留空自动识别（默认 128k）'}
                  </span>
                </div>
                <input
                  id="aiContextWindow"
                  type="number"
                  min={8192}
                  max={2000000}
                  step={1024}
                  disabled={busy}
                  value={contextWindowInput}
                  onChange={(e) => setContextWindowInput(e.target.value)}
                  placeholder="留空自动识别，如 131072"
                  className="ios-input w-full h-9 px-3 text-[12px] font-mono bg-[#FAF9F6]"
                />
              </div>

              {/* Custom Request Headers Editor */}
              <div className="pt-2.5 border-t border-[#ECEAE4] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-[#57534E]">
                    自定义请求头（可选 · 最多 {MAX_CUSTOM_HEADERS} 条）
                  </span>
                  <button
                    type="button"
                    disabled={busy || customHeaderRows.length >= MAX_CUSTOM_HEADERS}
                    onClick={() => addHeaderRow()}
                    className="ios-press h-6.5 px-2 rounded-lg border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#FFFBEB] hover:border-[#FDE68A] disabled:opacity-45 text-[11px] font-medium text-[#57534E] hover:text-[#B45309] inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Plus className="w-3 h-3" />
                    <span>添加请求头</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busy || customHeaderRows.length >= MAX_CUSTOM_HEADERS}
                    onClick={() =>
                      applyHeaderTemplate('CommandCode-Session-Id', '{{session_id}}')
                    }
                    className="ios-press h-6 px-2 rounded-full border border-[#FDE68A] bg-[#FFFBEB] hover:bg-[#FEF3C7] disabled:opacity-45 text-[10.5px] font-medium text-[#92400E] cursor-pointer"
                  >
                    + Command Code 会话头
                  </button>
                  <button
                    type="button"
                    disabled={busy || customHeaderRows.length >= MAX_CUSTOM_HEADERS}
                    onClick={() => applyHeaderTemplate('X-Title', 'PaperReader')}
                    className="ios-press h-6 px-2 rounded-full border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#FFFBEB] hover:border-[#FDE68A] disabled:opacity-45 text-[10.5px] font-medium text-[#57534E] cursor-pointer"
                  >
                    + OpenRouter 标识头
                  </button>
                </div>

                {customHeaderRows.length === 0 ? (
                  <p className="text-[11px] text-[#8C959F] py-0.5">
                    暂无自定义请求头
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {customHeaderRows.map((row) => {
                      const rowError = headerValidation.rowErrors[row.id];
                      return (
                        <div key={row.id} className="space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              disabled={busy}
                              value={row.key}
                              onChange={(e) => {
                                const nextKey = e.target.value;
                                setCustomHeaderRows((prev) =>
                                  prev.map((item) =>
                                    item.id === row.id ? { ...item, key: nextKey } : item
                                  )
                                );
                                setTestResult(null);
                              }}
                              placeholder="Header 名称"
                              aria-label="自定义请求头名称"
                              className="ios-input w-[42%] min-w-0 h-8 px-2.5 text-[11.5px] font-mono bg-[#FAF9F6]"
                            />
                            <input
                              type="text"
                              disabled={busy}
                              value={row.value}
                              onChange={(e) => {
                                const nextVal = e.target.value;
                                setCustomHeaderRows((prev) =>
                                  prev.map((item) =>
                                    item.id === row.id ? { ...item, value: nextVal } : item
                                  )
                                );
                                setTestResult(null);
                              }}
                              placeholder="值或 {{session_id}}"
                              aria-label="自定义请求头值"
                              className="ios-input flex-1 min-w-0 h-8 px-2.5 text-[11.5px] font-mono bg-[#FAF9F6]"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setCustomHeaderRows((prev) =>
                                  prev.filter((item) => item.id !== row.id)
                                );
                                setTestResult(null);
                              }}
                              title="删除该请求头"
                              aria-label="删除该请求头"
                              className="ios-press h-8 w-8 shrink-0 rounded-lg border border-transparent hover:border-[#FECACA] hover:bg-[#FEF2F2] text-[#8C959F] hover:text-[#DC2626] inline-flex items-center justify-center cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          {rowError && (
                            <p className="text-[10.5px] text-[#DC2626] pl-0.5">{rowError}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <p className="text-[10.5px] text-[#8C959F]">
                  支持 <span className="font-mono">{'{{session_id}}'}</span> /{' '}
                  <span className="font-mono">{'{{request_id}}'}</span>
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Activate immediately toggle on create */}
        {!isEditing && (
          <label className="pt-1 flex items-center gap-2 text-[12px] text-[#57534E] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={activateImmediately}
              onChange={(e) => setActivateImmediately(e.target.checked)}
              className="rounded accent-[#D97706]"
            />
            <span>保存后立即设为当前生效供应商</span>
          </label>
        )}
      </section>

      {/* Form Footer Actions */}
      <div className="flex items-center justify-end gap-2 pt-1">
        <button
          type="button"
          disabled={busy}
          onClick={onBack}
          className="ios-press h-8.5 px-3.5 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] disabled:opacity-45 text-[12.5px] text-[#57606A] cursor-pointer"
        >
          返回列表
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleSave()}
          className="ios-press h-8.5 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
        >
          {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{isEditing ? '保存修改' : '添加供应商'}</span>
        </button>
      </div>
    </div>
  );
}
