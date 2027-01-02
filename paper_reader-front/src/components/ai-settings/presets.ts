export interface ProviderPreset {
  id: string;
  label: string;
  shortBadge: string;
  badgeClass: string;
  baseUrl: string;
  defaultModel: string;
  modelPlaceholder: string;
  defaultHeaders?: Record<string, string>;
  supportsQuota: boolean;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'aliyun-bailian',
    label: '阿里云百炼',
    shortBadge: '百',
    badgeClass: 'bg-[#FFF7ED] border-[#FDBA74] text-[#C2410C]',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen3-vl-plus',
    modelPlaceholder: '例如 qwen3-vl-plus / qwen-vl-max-latest',
    supportsQuota: false,
  },
  {
    id: 'commandcode',
    label: 'Command Code',
    shortBadge: 'CC',
    badgeClass: 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]',
    baseUrl: 'https://api.commandcode.ai/provider/v1',
    defaultModel: 'claude-sonnet-4-5',
    modelPlaceholder: '例如 claude-sonnet-4-5 / gpt-4o',
    defaultHeaders: { 'CommandCode-Session-Id': '{{session_id}}' },
    supportsQuota: true,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    shortBadge: 'DS',
    badgeClass: 'bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    modelPlaceholder: '例如 deepseek-chat / deepseek-reasoner',
    supportsQuota: true,
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    shortBadge: 'SF',
    badgeClass: 'bg-[#F5F3FF] border-[#DDD6FE] text-[#6D28D9]',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen3-VL-32B-Instruct',
    modelPlaceholder: '例如 Qwen/Qwen3-VL-32B-Instruct',
    supportsQuota: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    shortBadge: 'OR',
    badgeClass: 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309]',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o',
    modelPlaceholder: '例如 openai/gpt-4o / google/gemini-2.5-flash',
    defaultHeaders: { 'X-Title': 'PaperReader' },
    supportsQuota: false,
  },
  {
    id: 'custom',
    label: '自定义',
    shortBadge: 'CU',
    badgeClass: 'bg-[#FAF9F6] border-[#E6E4DD] text-[#57534E]',
    baseUrl: '',
    defaultModel: '',
    modelPlaceholder: '输入兼容 OpenAI 的视觉/多模态模型名称',
    supportsQuota: false,
  },
] as const;

export const LEGACY_PRESET_MODELS = new Set([
  'qwen-vl-max',
  'Qwen/Qwen2.5-VL-72B-Instruct',
  'deepseek-flash',
  'deepseek-v4-pro',
  'gpt-6.2-sol',
  'gpt-6.2-astra',
]);

export const MULTIMODAL_KEYWORDS = [
  'vl',
  'vision',
  '4o',
  'omni',
  'qvq',
  'gemini',
  'glm-4v',
  'gpt-5',
  'claude-3',
  'claude-sonnet-4',
  'claude-opus-4',
];

export const THINKING_MODEL_KEYWORDS = ['thinking', 'reasoner', '-r1', 'qwq', 'qvq'];

export const MAX_CUSTOM_HEADERS = 8;
export const MAX_HEADER_KEY_LENGTH = 64;
export const MAX_HEADER_VALUE_LENGTH = 256;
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

export interface CustomHeaderRow {
  id: string;
  key: string;
  value: string;
}

export interface ProviderPresetFormDraft {
  displayName: string;
  baseUrl: string;
  modelName: string;
  customHeaderRows: CustomHeaderRow[];
}

export interface ApplyProviderPresetTransitionOptions {
  isEditing: boolean;
  nextHeaderId: () => string;
}

const KNOWN_PRESET_LABELS = new Set(
  PROVIDER_PRESETS.filter((p) => p.id !== 'custom').map((p) => p.label)
);
const KNOWN_PRESET_BASE_URLS = new Set(
  PROVIDER_PRESETS.filter((p) => p.baseUrl).map((p) => p.baseUrl)
);
const KNOWN_PRESET_MODELS = new Set([
  ...PROVIDER_PRESETS.filter((p) => p.defaultModel).map((p) => p.defaultModel),
  ...LEGACY_PRESET_MODELS,
]);

/**
 * 供应商预设切换纯函数状态迁移器（A49-1 / A49-2）。
 * 区分「预设注入的默认值」与「用户手填/手改值」，避免切至自定义时残留原预设，
 * 也避免连续切换供应商时残留上一个预设注入的专属请求头。
 */
export function applyProviderPresetTransition(
  current: ProviderPresetFormDraft,
  prevPreset: ProviderPreset,
  nextPreset: ProviderPreset,
  options: ApplyProviderPresetTransitionOptions
): ProviderPresetFormDraft {
  const trimmedDisplayName = current.displayName.trim();
  const trimmedBaseUrl = current.baseUrl.trim();
  const trimmedModelName = current.modelName.trim();

  const isPresetDisplayName =
    !trimmedDisplayName ||
    (prevPreset.id !== 'custom' && trimmedDisplayName === prevPreset.label) ||
    KNOWN_PRESET_LABELS.has(trimmedDisplayName);
  const isPresetBaseUrl =
    (Boolean(prevPreset.baseUrl) && trimmedBaseUrl === prevPreset.baseUrl) ||
    KNOWN_PRESET_BASE_URLS.has(trimmedBaseUrl);
  const isPresetModel = KNOWN_PRESET_MODELS.has(trimmedModelName);

  let nextDisplayName = current.displayName;
  let nextBaseUrl = current.baseUrl;
  let nextModelName = current.modelName;

  if (nextPreset.id === 'custom') {
    if (!options.isEditing && isPresetDisplayName) {
      nextDisplayName = '';
    }
    if (isPresetBaseUrl) {
      nextBaseUrl = '';
    }
    if (isPresetModel) {
      nextModelName = '';
    }
  } else {
    nextBaseUrl = nextPreset.baseUrl;
    if (!trimmedModelName || isPresetModel) {
      nextModelName = nextPreset.defaultModel;
    }
    if (!options.isEditing && isPresetDisplayName) {
      nextDisplayName = nextPreset.label;
    }
  }

  // 收集所有非目标预设且与目标预设不完全相同的默认请求头（key 小写 + value trim）
  const nextDefaultHeaders = nextPreset.defaultHeaders ?? {};
  const nextDefaultEntries = Object.entries(nextDefaultHeaders);
  const nextDefaultPairs = new Set(
    nextDefaultEntries.map(([k, v]) => `${k.trim().toLowerCase()}\0${v.trim()}`)
  );
  const otherPresetDefaultHeaders = new Set<string>();
  for (const preset of PROVIDER_PRESETS) {
    if (preset.id === nextPreset.id || !preset.defaultHeaders) continue;
    for (const [k, v] of Object.entries(preset.defaultHeaders)) {
      const sig = `${k.trim().toLowerCase()}\0${v.trim()}`;
      if (!nextDefaultPairs.has(sig)) {
        otherPresetDefaultHeaders.add(sig);
      }
    }
  }

  // 移除其他预设注入且未被用户改动过的默认头；用户手加头或已改值头全部保留
  const nextHeaderRows = current.customHeaderRows.filter((row) => {
    const sig = `${row.key.trim().toLowerCase()}\0${row.value.trim()}`;
    return !otherPresetDefaultHeaders.has(sig);
  });

  // 补充目标预设必需的默认头（同名已存在时不覆盖用户手改值，且受数量上限约束）
  for (const [key, value] of nextDefaultEntries) {
    const keyLower = key.trim().toLowerCase();
    const exists = nextHeaderRows.some((r) => r.key.trim().toLowerCase() === keyLower);
    if (!exists && nextHeaderRows.length < MAX_CUSTOM_HEADERS) {
      nextHeaderRows.push({
        id: options.nextHeaderId(),
        key,
        value,
      });
    }
  }

  return {
    displayName: nextDisplayName,
    baseUrl: nextBaseUrl,
    modelName: nextModelName,
    customHeaderRows: nextHeaderRows,
  };
}

export function getPresetById(providerName?: string | null): ProviderPreset {
  return (
    PROVIDER_PRESETS.find((p) => p.id === providerName) ??
    PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1]
  );
}

export function matchPresetId(providerName?: string | null, baseUrl?: string | null): string {
  const cleanedName = providerName?.trim().toLowerCase() ?? '';
  // 当 provider_name 非 custom 且命中预设时直接返回；否则继续按 Base URL 域名智能识别（避免历史 custom 遮蔽官方预设）
  if (cleanedName && cleanedName !== 'custom') {
    const byName = PROVIDER_PRESETS.find((p) => p.id === cleanedName);
    if (byName) return byName.id;
  }
  if (baseUrl) {
    const lower = baseUrl.trim().toLowerCase();
    const byUrl = PROVIDER_PRESETS.find(
      (p) => p.baseUrl && lower.startsWith(p.baseUrl.toLowerCase())
    );
    if (byUrl) return byUrl.id;
    if (lower.includes('api.commandcode.ai')) return 'commandcode';
    if (lower.includes('dashscope.aliyuncs.com')) return 'aliyun-bailian';
    if (lower.includes('api.deepseek.com')) return 'deepseek';
    if (lower.includes('api.siliconflow.cn') || lower.includes('api.siliconflow.com')) {
      return 'siliconflow';
    }
    if (lower.includes('openrouter.ai')) return 'openrouter';
  }
  return cleanedName || baseUrl ? 'custom' : 'aliyun-bailian';
}

export function isMultimodalModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return MULTIMODAL_KEYWORDS.some((kw) => lower.includes(kw));
}

export function isThinkingModel(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase();
  if (!lower) return false;
  return THINKING_MODEL_KEYWORDS.some((kw) => lower.includes(kw));
}

export function isForbiddenHeaderKey(key: string): boolean {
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

export function validateCustomHeaderRows(rows: CustomHeaderRow[]): {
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

export function recordToHeaderRows(headers?: Record<string, string> | null): CustomHeaderRow[] {
  if (!headers) return [];
  return Object.entries(headers)
    .filter(([k, v]) => k.trim() && v.trim())
    .map(([key, value], idx) => ({
      id: `hdr-init-${idx}-${key.trim().toLowerCase()}`,
      key: key.trim(),
      value: value.trim(),
    }));
}

export function formatContextWindowLabel(tokens?: number | null): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens % 1024 === 0) return `${tokens / 1024}k`;
  return `${Math.round(tokens / 1000)}k`;
}
