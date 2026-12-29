import type {
  AiConfigStatus,
  LlmProfile,
  ProviderQuota,
  QuotaWindowItem,
  SaveAiConfigPayload,
  TestAiConfigResponse,
  UpsertLlmProfilePayload,
} from '../types/workbench';
import { apiJson } from './client';

function normalizeCustomHeaders(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim()) {
      out[k.trim()] = v.trim();
    }
  }
  return out;
}

export function normalizeLlmProfile(raw: Record<string, unknown>): LlmProfile {
  const strOrNull = (snake: string, camel: string): string | null => {
    const v = raw[snake] ?? raw[camel];
    return typeof v === 'string' && v.trim() ? v : null;
  };
  const numOrNull = (snake: string, camel: string): number | null => {
    const v = raw[snake] ?? raw[camel];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  const boolOrNull = (snake: string, camel: string): boolean | null => {
    const v = raw[snake] ?? raw[camel];
    return typeof v === 'boolean' ? v : null;
  };

  return {
    id: Number(raw.id ?? 0),
    display_name: strOrNull('display_name', 'displayName') ?? '未命名供应商',
    provider_name: strOrNull('provider_name', 'providerName') ?? 'custom',
    base_url: strOrNull('base_url', 'baseUrl') ?? '',
    model_name: strOrNull('model_name', 'modelName') ?? '',
    api_key_masked: strOrNull('api_key_masked', 'apiKeyMasked'),
    context_window_tokens: numOrNull('context_window_tokens', 'contextWindowTokens'),
    context_window_source: strOrNull('context_window_source', 'contextWindowSource'),
    custom_headers: normalizeCustomHeaders(raw.custom_headers ?? raw.customHeaders),
    is_active: Boolean(raw.is_active ?? raw.active),
    quota_supported: Boolean(raw.quota_supported ?? raw.quotaSupported),
    last_verified_at: strOrNull('last_verified_at', 'lastVerifiedAt'),
    last_test_ok: boolOrNull('last_test_ok', 'lastTestOk'),
    last_test_latency_ms: numOrNull('last_test_latency_ms', 'lastTestLatencyMs'),
    last_test_message: strOrNull('last_test_message', 'lastTestMessage'),
    sort_order: numOrNull('sort_order', 'sortOrder') ?? 0,
    updated_at: strOrNull('updated_at', 'updatedAt'),
  };
}

export function normalizeAiConfigStatus(
  raw: Record<string, unknown> | AiConfigStatus
): AiConfigStatus {
  const rec = raw as Record<string, unknown>;
  const strOrNull = (snake: string, camel: string): string | null => {
    const v = rec[snake] ?? rec[camel];
    return typeof v === 'string' && v.trim() ? v : null;
  };
  const num = (snake: string, camel: string, fallback: number): number => {
    const v = rec[snake] ?? rec[camel];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const numOrNull = (snake: string, camel: string): number | null => {
    const v = rec[snake] ?? rec[camel];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  const bool = (snake: string, camel: string): boolean => {
    const v = rec[snake] ?? rec[camel];
    return Boolean(v);
  };
  const boolDefaultTrue = (snake: string, camel: string): boolean => {
    const v = rec[snake] ?? rec[camel];
    return typeof v === 'boolean' ? v : true;
  };

  const rawProfiles = rec.profiles;
  const profiles = Array.isArray(rawProfiles)
    ? rawProfiles
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map(normalizeLlmProfile)
    : [];

  return {
    llm_configured: bool('llm_configured', 'llmConfigured'),
    provider_name: strOrNull('provider_name', 'providerName'),
    base_url: strOrNull('base_url', 'baseUrl'),
    model_name: strOrNull('model_name', 'modelName'),
    api_key_masked: strOrNull('api_key_masked', 'apiKeyMasked'),
    mineru_configured: bool('mineru_configured', 'mineruConfigured'),
    mineru_token_masked: strOrNull('mineru_token_masked', 'mineruTokenMasked'),
    platform_mineru_used: num('platform_mineru_used', 'platformMineruUsed', 0),
    platform_mineru_limit: Math.max(1, num('platform_mineru_limit', 'platformMineruLimit', 3)),
    auto_enrich_on_shelf: boolDefaultTrue('auto_enrich_on_shelf', 'autoEnrichOnShelf'),
    context_window_tokens: (() => {
      const v = rec.context_window_tokens ?? rec.contextWindowTokens;
      return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
    })(),
    context_window_source: strOrNull('context_window_source', 'contextWindowSource'),
    custom_headers: normalizeCustomHeaders(rec.custom_headers ?? rec.customHeaders),
    active_profile_id: numOrNull('active_profile_id', 'activeProfileId'),
    active_profile_name: strOrNull('active_profile_name', 'activeProfileName'),
    profiles,
    last_verified_at: strOrNull('last_verified_at', 'lastVerifiedAt'),
  };
}

function normalizeTestResponse(res: Record<string, unknown>): TestAiConfigResponse {
  const ok = Boolean(res.ok);
  const rawLatency = res.latency_ms ?? res.latencyMs;
  const latency_ms =
    typeof rawLatency === 'number' && Number.isFinite(rawLatency) ? rawLatency : undefined;
  const message =
    typeof res.message === 'string' && res.message.trim()
      ? res.message
      : ok
        ? '连接测试成功'
        : '连接测试失败';
  const rawCtxWin = res.context_window_tokens ?? res.contextWindowTokens;
  const context_window_tokens =
    typeof rawCtxWin === 'number' && Number.isFinite(rawCtxWin) && rawCtxWin > 0
      ? rawCtxWin
      : null;
  const rawCtxSrc = res.context_window_source ?? res.contextWindowSource;
  const context_window_source =
    typeof rawCtxSrc === 'string' && rawCtxSrc.trim() ? rawCtxSrc : null;
  return { ok, latency_ms, message, context_window_tokens, context_window_source };
}

function normalizeQuotaResponse(raw: Record<string, unknown>): ProviderQuota {
  const statusRaw = String(raw.status ?? 'unsupported').toLowerCase();
  const status: ProviderQuota['status'] =
    statusRaw === 'ok' || statusRaw === 'error' ? statusRaw : 'unsupported';
  const kindRaw = String(raw.kind ?? 'none').toLowerCase();
  const kind: ProviderQuota['kind'] =
    kindRaw === 'money' || kindRaw === 'windows' ? kindRaw : 'none';
  const strOrNull = (snake: string, camel: string): string | null => {
    const v = raw[snake] ?? raw[camel];
    return typeof v === 'string' && v.trim() ? v : null;
  };
  const windows: QuotaWindowItem[] = Array.isArray(raw.windows)
    ? raw.windows
        .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === 'object'))
        .map((w) => ({
          label: typeof w.label === 'string' ? w.label : '',
          remaining_pct:
            typeof (w.remaining_pct ?? w.remainingPct) === 'number'
              ? Number(w.remaining_pct ?? w.remainingPct)
              : null,
          used: typeof w.used === 'string' ? w.used : null,
          cap: typeof w.cap === 'string' ? w.cap : null,
          reset_at:
            typeof (w.reset_at ?? w.resetAt) === 'string'
              ? String(w.reset_at ?? w.resetAt)
              : null,
        }))
    : [];

  return {
    profile_id:
      typeof (raw.profile_id ?? raw.profileId) === 'number'
        ? Number(raw.profile_id ?? raw.profileId)
        : null,
    provider_name: strOrNull('provider_name', 'providerName'),
    supported: Boolean(raw.supported),
    status,
    kind,
    currency: strOrNull('currency', 'currency'),
    total_balance: strOrNull('total_balance', 'totalBalance'),
    granted_balance: strOrNull('granted_balance', 'grantedBalance'),
    topped_up_balance: strOrNull('topped_up_balance', 'toppedUpBalance'),
    is_available:
      typeof (raw.is_available ?? raw.isAvailable) === 'boolean'
        ? Boolean(raw.is_available ?? raw.isAvailable)
        : null,
    windows,
    message: strOrNull('message', 'message'),
    queried_at: strOrNull('queried_at', 'queriedAt'),
    cached: Boolean(raw.cached),
  };
}

export async function fetchAiConfigApi(): Promise<AiConfigStatus> {
  const res = await apiJson<Record<string, unknown>>('/api/v1/ai-config');
  return normalizeAiConfigStatus(res);
}

export async function saveAiConfigApi(payload: SaveAiConfigPayload): Promise<AiConfigStatus> {
  const res = await apiJson<Record<string, unknown>>('/api/v1/ai-config', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return normalizeAiConfigStatus(res);
}

export async function testAiConfigApi(
  payload?: SaveAiConfigPayload
): Promise<TestAiConfigResponse> {
  const res = await apiJson<Record<string, unknown>>('/api/v1/ai-config/test', {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
  });
  return normalizeTestResponse(res);
}

export async function fetchProviderModelsApi(payload: {
  profile_id?: number;
  base_url?: string;
  api_key?: string;
  custom_headers?: Record<string, string>;
}): Promise<string[]> {
  const res = await apiJson<{ models?: string[]; count?: number }>('/api/v1/ai-config/models', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return Array.isArray(res?.models) ? res.models : [];
}

export async function deleteAiConfigApi(): Promise<AiConfigStatus> {
  const res = await apiJson<Record<string, unknown> | undefined>('/api/v1/ai-config', {
    method: 'DELETE',
  });
  if (res && typeof res === 'object') {
    return normalizeAiConfigStatus(res);
  }
  return {
    llm_configured: false,
    provider_name: null,
    base_url: null,
    model_name: null,
    api_key_masked: null,
    mineru_configured: false,
    mineru_token_masked: null,
    platform_mineru_used: 0,
    platform_mineru_limit: 3,
    auto_enrich_on_shelf: true,
    custom_headers: {},
    active_profile_id: null,
    active_profile_name: null,
    profiles: [],
    last_verified_at: null,
  };
}

export async function createLlmProfileApi(
  payload: UpsertLlmProfilePayload
): Promise<AiConfigStatus> {
  const res = await apiJson<Record<string, unknown>>('/api/v1/ai-config/profiles', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return normalizeAiConfigStatus(res);
}

export async function updateLlmProfileApi(
  profileId: number,
  payload: UpsertLlmProfilePayload
): Promise<AiConfigStatus> {
  const res = await apiJson<Record<string, unknown>>(
    `/api/v1/ai-config/profiles/${profileId}`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );
  return normalizeAiConfigStatus(res);
}

export async function activateLlmProfileApi(
  profileId: number,
  activePaperId?: string | null
): Promise<AiConfigStatus> {
  const res = await apiJson<Record<string, unknown>>(
    `/api/v1/ai-config/profiles/${profileId}/activate`,
    {
      method: 'POST',
      body: JSON.stringify(
        activePaperId && activePaperId.trim() ? { active_paper_id: activePaperId.trim() } : {}
      ),
    }
  );
  return normalizeAiConfigStatus(res);
}

export async function duplicateLlmProfileApi(profileId: number): Promise<AiConfigStatus> {
  const res = await apiJson<Record<string, unknown>>(
    `/api/v1/ai-config/profiles/${profileId}/duplicate`,
    { method: 'POST' }
  );
  return normalizeAiConfigStatus(res);
}

export async function testLlmProfileApi(
  profileId: number,
  payload?: SaveAiConfigPayload
): Promise<TestAiConfigResponse> {
  const res = await apiJson<Record<string, unknown>>(
    `/api/v1/ai-config/profiles/${profileId}/test`,
    {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }
  );
  return normalizeTestResponse(res);
}

export async function fetchLlmProfileQuotaApi(
  profileId: number,
  refresh = false
): Promise<ProviderQuota> {
  const qs = refresh ? '?refresh=true' : '';
  const res = await apiJson<Record<string, unknown>>(
    `/api/v1/ai-config/profiles/${profileId}/quota${qs}`
  );
  return normalizeQuotaResponse(res);
}

export async function deleteLlmProfileApi(profileId: number): Promise<AiConfigStatus> {
  const res = await apiJson<Record<string, unknown>>(
    `/api/v1/ai-config/profiles/${profileId}`,
    { method: 'DELETE' }
  );
  return normalizeAiConfigStatus(res);
}
