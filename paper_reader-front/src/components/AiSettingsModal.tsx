import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  FileSearch2,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import {
  deleteAiConfigApi,
  fetchAiConfigApi,
  fetchProviderModelsApi,
  saveAiConfigApi,
  testAiConfigApi,
} from '../api/aiConfig';
import { formatClientError } from '../api/client';
import type { AiConfigStatus, SaveAiConfigPayload, TestAiConfigResponse } from '../types/workbench';

interface AiSettingsModalProps {
  open: boolean;
  initialConfig?: AiConfigStatus | null;
  notice?: string | null;
  activePaperId?: string | null;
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
    defaultModel: 'qwen3-vl-plus',
    modelPlaceholder: '例如 qwen3-vl-plus / qwen-vl-max-latest',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    modelPlaceholder: '例如 deepseek-chat / deepseek-reasoner',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    modelPlaceholder: '例如 gpt-4o / gpt-4o-mini',
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen3-VL-32B-Instruct',
    modelPlaceholder: '例如 Qwen/Qwen3-VL-32B-Instruct',
  },
  {
    id: 'custom',
    label: '自定义',
    baseUrl: '',
    defaultModel: '',
    modelPlaceholder: '输入兼容 OpenAI 的视觉/多模态模型名称',
  },
] as const;

const LEGACY_PRESET_MODELS = new Set([
  'qwen-vl-max',
  'Qwen/Qwen2.5-VL-72B-Instruct',
  'deepseek-flash',
  'deepseek-v4-pro',
  'gpt-6.2-sol',
  'gpt-6.2-astra',
]);

const MULTIMODAL_KEYWORDS = [
  'vl',
  'vision',
  '4o',
  'omni',
  'qvq',
  'gemini',
  'glm-4v',
  'gpt-5',
];

const THINKING_MODEL_KEYWORDS = ['thinking', 'reasoner', '-r1', 'qwq', 'qvq'];

const MAX_CUSTOM_HEADERS = 8;
const MAX_HEADER_KEY_LENGTH = 64;
const MAX_HEADER_VALUE_LENGTH = 256;
const HEADER_KEY_REGEX = /^[A-Za-z0-9-]+$/;

const FORBIDDEN_HEADER_EXACT = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'host',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'upgrade',
  'accept-encoding',
  'x-real-ip',
]);

const FORBIDDEN_HEADER_PREFIXES = [
  'x-forwarded-',
  'x-user-llm-',
  'x-user-mineru-',
  'x-internal-',
];

interface CustomHeaderRow {
  id: string;
  key: string;
  value: string;
}

function isForbiddenHeaderKey(key: string): boolean {
  const lower = key.trim().toLowerCase();
  if (!lower) return true;
  if (FORBIDDEN_HEADER_EXACT.has(lower)) return true;
  return FORBIDDEN_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isVisibleAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function validateCustomHeaderRows(rows: CustomHeaderRow[]): {
  map: Record<string, string>;
  rowErrors: Record<string, string>;
  firstError: string | null;
} {
  const map: Record<string, string> = {};
  const rowErrors: Record<string, string> = {};
  const seenLower = new Set<string>();
  let firstError: string | null = null;
  let validCount = 0;

  for (const row of rows) {
    const k = row.key.trim();
    const v = row.value.trim();
    if (!k && !v) continue;

    let msg: string | null = null;
    if (!k) {
      msg = '请填写请求头名称';
    } else if (k.length > MAX_HEADER_KEY_LENGTH) {
      msg = `名称长度不能超过 ${MAX_HEADER_KEY_LENGTH}`;
    } else if (!HEADER_KEY_REGEX.test(k)) {
      msg = '仅允许英文字母、数字和连字符(-)';
    } else if (isForbiddenHeaderKey(k)) {
      msg = `不允许覆盖受保护的系统请求头「${k}」`;
    } else if (seenLower.has(k.toLowerCase())) {
      msg = `请求头「${k}」重复（忽略大小写）`;
    } else if (!v) {
      msg = '请填写请求头值';
    } else if (v.length > MAX_HEADER_VALUE_LENGTH) {
      msg = `值长度不能超过 ${MAX_HEADER_VALUE_LENGTH}`;
    } else if (!isVisibleAscii(v)) {
      msg = '值仅允许可见 ASCII 字符且禁止换行/控制字符';
    } else if (validCount >= MAX_CUSTOM_HEADERS) {
      msg = `最多支持 ${MAX_CUSTOM_HEADERS} 条自定义请求头`;
    }

    if (msg) {
      rowErrors[row.id] = msg;
      if (!firstError) firstError = msg;
    } else {
      seenLower.add(k.toLowerCase());
      map[k] = v;
      validCount += 1;
    }
  }

  return { map, rowErrors, firstError };
}

function recordToHeaderRows(headers?: Record<string, string> | null): CustomHeaderRow[] {
  if (!headers) return [];
  return Object.entries(headers)
    .filter(([k, v]) => k.trim() && v.trim())
    .map(([key, value], idx) => ({
      id: `hdr-init-${idx}-${key.trim().toLowerCase()}`,
      key: key.trim(),
      value: value.trim(),
    }));
}

function isMultimodalModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return MULTIMODAL_KEYWORDS.some((kw) => lower.includes(kw));
}

function isThinkingModel(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase();
  if (!lower) return false;
  return THINKING_MODEL_KEYWORDS.some((kw) => lower.includes(kw));
}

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
  activePaperId,
  onClose,
  onSaved,
}: AiSettingsModalProps) {
  const [config, setConfig] = useState<AiConfigStatus | null>(initialConfig ?? null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [activeTab, setActiveTab] = useState<'llm' | 'mineru'>('llm');

  const [providerId, setProviderId] = useState<string>('aliyun-bailian');
  const [baseUrl, setBaseUrl] = useState(PROVIDER_PRESETS[0].baseUrl);
  const [modelName, setModelName] = useState(PROVIDER_PRESETS[0].defaultModel);
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [editingApiKey, setEditingApiKey] = useState(false);
  const [autoEnrichOnShelf, setAutoEnrichOnShelf] = useState(true);
  const [contextWindowInput, setContextWindowInput] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [customHeaderRows, setCustomHeaderRows] = useState<CustomHeaderRow[]>([]);

  const [mineruToken, setMineruToken] = useState('');
  const [showMineruToken, setShowMineruToken] = useState(false);
  const [editingMineruToken, setEditingMineruToken] = useState(false);
  const [clearMineruToken, setClearMineruToken] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestAiConfigResponse | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelsDropdownOpen, setModelsDropdownOpen] = useState(false);
  const [filterModelsByInput, setFilterModelsByInput] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [deletingAll, setDeletingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const modelDropdownRef = useRef<HTMLDivElement | null>(null);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);
  const mineruTokenInputRef = useRef<HTMLInputElement | null>(null);
  const headerSeqRef = useRef(1);

  const clearFetchedModels = () => {
    setFetchedModels([]);
    setModelsDropdownOpen(false);
    setFilterModelsByInput(false);
    setModelsError(null);
  };

  const hydrateForm = (cfg: AiConfigStatus | null) => {
    setConfig(cfg);
    const hasCustomSaved = Boolean(cfg?.llm_configured || cfg?.base_url || cfg?.model_name);
    const matched = hasCustomSaved
      ? matchPresetId(cfg?.provider_name, cfg?.base_url)
      : 'aliyun-bailian';
    const preset = PROVIDER_PRESETS.find((p) => p.id === matched) ?? PROVIDER_PRESETS[0];
    setProviderId(matched);
    setBaseUrl(cfg?.base_url ?? preset.baseUrl);
    setModelName(cfg?.model_name ?? preset.defaultModel);
    setApiKey('');
    setShowApiKey(false);
    setEditingApiKey(false);
    setAutoEnrichOnShelf(cfg?.auto_enrich_on_shelf ?? true);
    setContextWindowInput(
      cfg?.context_window_source === 'user' && cfg?.context_window_tokens
        ? String(cfg.context_window_tokens)
        : ''
    );
    setCustomHeaderRows(recordToHeaderRows(cfg?.custom_headers));
    setAdvancedOpen(false);
    setMineruToken('');
    setShowMineruToken(false);
    setEditingMineruToken(false);
    setClearMineruToken(false);
    setTestResult(null);
    clearFetchedModels();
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
      if (ev.key === 'Escape') {
        if (modelsDropdownOpen) {
          setModelsDropdownOpen(false);
          return;
        }
        if (!saving && !testing && !deletingAll) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, modelsDropdownOpen, saving, testing, deletingAll, onClose]);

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

  useEffect(() => {
    if (editingApiKey) {
      apiKeyInputRef.current?.focus();
    }
  }, [editingApiKey]);

  useEffect(() => {
    if (editingMineruToken) {
      mineruTokenInputRef.current?.focus();
    }
  }, [editingMineruToken]);

  if (!open) return null;

  const activePreset =
    PROVIDER_PRESETS.find((p) => p.id === providerId) ?? PROVIDER_PRESETS[4];
  const busy = saving || testing || deletingAll;
  const hasUsableKey = Boolean(apiKey.trim() || config?.llm_configured);
  const canFetchModels = Boolean(baseUrl.trim()) && hasUsableKey;
  const headerValidation = validateCustomHeaderRows(customHeaderRows);
  const validHeaderCount = Object.keys(headerValidation.map).length;
  const advancedConfiguredCount =
    (contextWindowInput.trim() ? 1 : 0) + validHeaderCount;
  const baseUrlChangedWhileKeyKept = Boolean(
    config?.llm_configured &&
      !editingApiKey &&
      baseUrl.trim() !== (config.base_url ?? '').trim()
  );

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
      if (prev.length >= MAX_CUSTOM_HEADERS) {
        return prev;
      }
      const nextId = `hdr-${headerSeqRef.current}`;
      headerSeqRef.current += 1;
      return [...prev, { id: nextId, key, value }];
    });
  };

  const filteredModels =
    filterModelsByInput && modelName.trim()
      ? fetchedModels.filter((m) => m.toLowerCase().includes(modelName.trim().toLowerCase()))
      : fetchedModels;

  const handleSelectPreset = (preset: ProviderPreset) => {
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
    }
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

  const buildPayload = (): SaveAiConfigPayload => {
    const payload: SaveAiConfigPayload = {
      provider_name: providerId,
      base_url: baseUrl.trim(),
      model_name: modelName.trim(),
      auto_enrich_on_shelf: autoEnrichOnShelf,
      custom_headers: headerValidation.map,
    };
    const trimmedCtx = contextWindowInput.trim();
    if (trimmedCtx) {
      const parsedCtx = Number(trimmedCtx);
      if (Number.isFinite(parsedCtx) && parsedCtx >= 8192 && parsedCtx <= 2000000) {
        payload.context_window_tokens = Math.round(parsedCtx);
      }
    } else if (config?.context_window_source === 'user') {
      payload.clear_context_window = true;
    }
    if (apiKey.trim()) {
      payload.api_key = apiKey.trim();
    }
    if (clearMineruToken) {
      payload.clear_mineru_token = true;
    } else if (mineruToken.trim()) {
      payload.mineru_token = mineruToken.trim();
    }
    if (activePaperId && activePaperId.trim()) {
      payload.active_paper_id = activePaperId.trim();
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
    if (headerValidation.firstError) {
      setAdvancedOpen(true);
      setError(`自定义请求头有误：${headerValidation.firstError}`);
      return;
    }

    setTesting(true);
    try {
      const testPayload: SaveAiConfigPayload = {
        provider_name: providerId,
        base_url: baseUrl.trim(),
        model_name: modelName.trim(),
        custom_headers: headerValidation.map,
      };
      if (apiKey.trim()) {
        testPayload.api_key = apiKey.trim();
      }
      const res = await testAiConfigApi(testPayload);
      setTestResult(res);
      if (res.ok && res.context_window_tokens) {
        setConfig((prev) =>
          prev
            ? {
                ...prev,
                context_window_tokens: res.context_window_tokens,
                context_window_source: res.context_window_source,
              }
            : prev
        );
      }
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
      setActiveTab('llm');
      setError('请填写 Base URL 与多模态模型名称。');
      return;
    }
    if (!trimmedKey && !config?.llm_configured) {
      setActiveTab('llm');
      setError('首次配置请填写 LLM API Key。');
      return;
    }
    if (headerValidation.firstError) {
      setActiveTab('llm');
      setAdvancedOpen(true);
      setError(`自定义请求头有误：${headerValidation.firstError}`);
      return;
    }

    setSaving(true);
    try {
      const updated = await saveAiConfigApi(buildPayload());
      onSaved(updated);
      onClose();
    } catch (err) {
      setError(formatClientError(err, '保存配置失败，请检查输入'));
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
      setError(formatClientError(err, '移除配置失败'));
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
                两套密钥相互独立、分开计费 · 个人私有加密存储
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

        {/* Dual-Track Switcher (Always visible above fold so MinerU is never overlooked) */}
        <div className="px-5 pt-4 pb-2 shrink-0 border-b border-[#ECEAE4] bg-[#FAF9F6]">
          <div
            role="tablist"
            aria-label="配置类别"
            className="grid grid-cols-2 gap-2.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'llm'}
              onClick={() => setActiveTab('llm')}
              className={`ios-press p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                activeTab === 'llm'
                  ? 'bg-[#FFFBEB] border-[#D97706] ring-2 ring-[#D97706]/15 shadow-xs'
                  : 'bg-white border-[#E6E4DD] hover:border-[#FDE68A]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span className="w-5.5 h-5.5 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] inline-flex items-center justify-center shrink-0">
                    <Sparkles className="w-3 h-3" />
                  </span>
                  <span className="text-[12.5px] font-semibold text-[#1C1917] truncate">
                    1. 大模型 Key
                  </span>
                </span>
                {loadingConfig ? (
                  <Loader2 className="w-3 h-3 animate-spin text-[#8C959F] shrink-0" />
                ) : config?.llm_configured ? (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[#047857] text-[10px] font-medium shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#2E9E5B]" />
                    已配置
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#FEF3C7] text-[#B45309] text-[10px] font-medium shrink-0">
                    未配置
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-[11px] text-[#57606A] truncate">
                必填 · AI 问答与全文翻译
              </p>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'mineru'}
              onClick={() => setActiveTab('mineru')}
              className={`ios-press p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                activeTab === 'mineru'
                  ? 'bg-[#EFF6FF] border-[#BFDBFE] ring-2 ring-[#2563EB]/20 shadow-xs'
                  : 'bg-white border-[#E6E4DD] hover:border-[#BFDBFE]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span className="w-5.5 h-5.5 rounded-lg bg-[#DBEAFE] border border-[#BFDBFE] text-[#1E40AF] inline-flex items-center justify-center shrink-0">
                    <FileSearch2 className="w-3 h-3" />
                  </span>
                  <span className="text-[12.5px] font-semibold text-[#1C1917] truncate">
                    2. MinerU 解析
                  </span>
                </span>
                {loadingConfig ? (
                  <Loader2 className="w-3 h-3 animate-spin text-[#8C959F] shrink-0" />
                ) : hasPersonalMineru ? (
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
              <p className="mt-1.5 text-[11px] text-[#57606A] truncate">
                选填 · PDF 公式与图表提取
              </p>
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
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

          {/* Section 1: LLM / VLM Configuration (Warm Amber Track) */}
          {activeTab === 'llm' && (
          <section className="ios-tab-enter p-4 rounded-2xl bg-[#FAF9F6] border border-[#FDE68A] space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[13px] font-semibold text-[#1C1917] truncate">
                  大模型（LLM / VLM）配置
                </span>
                <span className="px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#B45309] text-[10.5px] font-medium shrink-0">
                  必填 · 问答与翻译
                </span>
              </div>
              {config?.llm_configured ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2E9E5B] shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#2E9E5B]" />
                  已配置
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#D97706] shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />
                  未配置
                </span>
              )}
            </div>

            <p className="text-[11.5px] text-[#57606A] leading-relaxed">
              仅直连你的服务商用于 AI 问答与全文翻译，不经过平台计费，也<strong className="font-medium text-[#1C1917]">不包含 PDF 版面解析额度</strong>（解析请在上方「2. MinerU 解析」单独配置）。
            </p>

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
                    title={
                      !baseUrl.trim()
                        ? '请先填写 Base URL'
                        : !hasUsableKey
                          ? '请先填写 API Key'
                          : '从服务商拉取可用模型列表'
                    }
                    className="ios-press shrink-0 h-9.5 px-3 rounded-[10px] border border-[#F59E0B]/45 bg-[#FFFBEB] hover:bg-[#FEF3C7] hover:border-[#D97706] disabled:opacity-45 disabled:hover:bg-[#FFFBEB] disabled:cursor-not-allowed text-[12px] font-medium text-[#B45309] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 text-[#D97706] ${
                        fetchingModels ? 'animate-spin' : ''
                      }`}
                    />
                    <span>{fetchingModels ? '获取中…' : '获取模型'}</span>
                  </button>
                </div>

                {modelsDropdownOpen && fetchedModels.length > 0 && (
                  <div
                    role="listbox"
                    aria-label="可用模型列表"
                    className="absolute left-0 right-0 top-full mt-1.5 z-20 bg-white/96 backdrop-blur-md border border-black/10 rounded-xl shadow-[0_12px_32px_-8px_rgba(28,25,23,0.18)] max-h-[220px] overflow-y-auto py-1"
                  >
                    {filteredModels.length === 0 ? (
                      <div className="px-3 py-2.5 text-[12px] text-[#78716C] text-center">
                        无匹配模型，可直接回车或保存使用「{modelName.trim()}」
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
                  <span className="font-mono">Qwen/Qwen3-VL-32B-Instruct</span>、
                  <span className="font-mono">gpt-4o</span>），仍可正常保存使用。
                </div>
              )}
            </div>

            {/* API Key (A35: Read-only green status card vs edit mode) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="aiApiKey" className="block text-[12px] font-medium text-[#57534E]">
                  API Key
                </label>
                {config?.llm_configured && editingApiKey && (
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

              {config?.llm_configured && !editingApiKey ? (
                <div className="px-3 py-2 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2 h-2 rounded-full bg-[#2E9E5B] shrink-0" />
                    <span className="text-[12px] font-medium text-[#047857] shrink-0">
                      已加密保存
                    </span>
                    <span className="text-[12px] font-mono text-[#047857]/85 truncate">
                      {config.api_key_masked ? `· ${config.api_key_masked}` : ''}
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
                      config?.llm_configured
                        ? '输入新的 API Key（留空保存将保留原密钥）'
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

            {/* Auto-enrich on reading shelf toggle */}
            <div className="pt-2.5 border-t border-[#ECEAE4] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[#1C1917]">
                  在读书架自动预热图表增强
                </div>
                <p className="text-[11px] text-[#78716C] leading-snug mt-0.5">
                  关闭后仅在打开论文阅读时按需增强，更省 API 费用
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoEnrichOnShelf}
                aria-label="在读书架自动预热图表增强"
                disabled={busy}
                onClick={() => setAutoEnrichOnShelf((v) => !v)}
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
                  <span className="text-[11px] font-normal text-[#8C959F]">
                    上下文窗口 · 自定义请求头
                  </span>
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
                        {config?.context_window_tokens
                          ? `当前：${
                              config.context_window_tokens % 1024 === 0
                                ? `${config.context_window_tokens / 1024}k`
                                : `${Math.round(config.context_window_tokens / 1000)}k`
                            }（${
                              config.context_window_source === 'user'
                                ? '手动设置'
                                : config.context_window_source === 'api'
                                  ? '接口探测'
                                  : config.context_window_source === 'registry'
                                    ? '内置目录'
                                    : '默认 128k'
                            }）`
                          : '留空自动识别（默认 128k）'}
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
                      placeholder="留空自动探测 / 匹配目录，或手动填入如 131072 / 262144"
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

                    {/* Quick Template Chips */}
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
                      <p className="text-[11px] text-[#8C959F] py-1">
                        暂无自定义请求头。若使用 Command Code、OpenRouter 或中转网关要求附加请求头，可点击上方快捷模板或「添加请求头」。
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

                    <p className="text-[10.5px] text-[#78716C] leading-relaxed">
                      支持模板变量 <span className="font-mono">{'{{session_id}}'}</span>（同一对话保持稳定 ID）与{' '}
                      <span className="font-mono">{'{{request_id}}'}</span>（每次请求生成唯一 ID）。请勿在此填写主 API Key 或覆盖 Authorization / Cookie / Host 等受保护头。测试连接与获取模型将实时携带未保存草稿。
                    </p>
                  </div>
                </div>
              )}
            </div>
          </section>
          )}

          {/* Section 2: MinerU Token (Cool Blue Track) */}
          {activeTab === 'mineru' && (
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

            <div className="p-3 rounded-xl bg-white border border-[#BFDBFE] space-y-1.5 text-[11.5px] text-[#57606A] leading-relaxed">
              <p>
                上传新论文提取公式、图表与排版需调用 MinerU 解析引擎。
                <strong className="font-medium text-[#1C1917]">
                  即使已配置大模型 API Key，未配置个人 MinerU Token 时，新解析论文仍会消耗平台赠送的免费解析额度。
                </strong>
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[#1E40AF]">
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <span>• 全站 SHA-256 秒传论文不扣次</span>
                  <span>• 每日免费 5000 页</span>
                </div>
                <a
                  href="https://mineru.net/apiManage"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#DBEAFE] border border-[#BFDBFE] text-[#1E40AF] font-medium hover:underline shrink-0"
                >
                  <span>前往官网申请 Token</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              </div>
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
          </section>
          )}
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
