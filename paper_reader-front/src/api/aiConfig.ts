import type {
  AiConfigStatus,
  SaveAiConfigPayload,
  TestAiConfigResponse,
} from '../types/workbench';
import { apiJson } from './client';

export function normalizeAiConfigStatus(raw: Record<string, unknown> | AiConfigStatus): AiConfigStatus {
  const rec = raw as Record<string, unknown>;
  const strOrNull = (snake: string, camel: string): string | null => {
    const v = rec[snake] ?? rec[camel];
    return typeof v === 'string' && v.trim() ? v : null;
  };
  const num = (snake: string, camel: string, fallback: number): number => {
    const v = rec[snake] ?? rec[camel];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const bool = (snake: string, camel: string): boolean => {
    const v = rec[snake] ?? rec[camel];
    return Boolean(v);
  };

  const boolDefaultTrue = (snake: string, camel: string): boolean => {
    const v = rec[snake] ?? rec[camel];
    return typeof v === 'boolean' ? v : true;
  };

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
    last_verified_at: strOrNull('last_verified_at', 'lastVerifiedAt'),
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

export async function fetchProviderModelsApi(payload: {
  base_url?: string;
  api_key?: string;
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
    last_verified_at: null,
  };
}
