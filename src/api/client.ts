import type { AuthResponse } from '../types/workbench';

const TOKEN_STORAGE_KEY = 'paper_workbench_token';

type UnauthorizedHandler = () => void;
type TokenUpdatedHandler = (token: string) => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;
let tokenUpdatedHandler: TokenUpdatedHandler | null = null;
let refreshPromise: Promise<string | null> | null = null;

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

export function setTokenUpdatedHandler(handler: TokenUpdatedHandler | null): void {
  tokenUpdatedHandler = handler;
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_STORAGE_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export function notifyUnauthorized(): void {
  clearToken();
  if (unauthorizedHandler) {
    unauthorizedHandler();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sanitizeErrorMessage(raw: string, status?: number): string {
  const text = (raw || '').trim();
  const hasInternalNetworkLeak =
    /127\.0\.0\.1|localhost:\d+|\b\d{1,3}(?:\.\d{1,3}){3}:\d+\b|ECONNREFUSED|Connection refused|io\.netty|nested exception|下游\s*Python\s*AI\s*服务不可达/i.test(
      text
    );

  if (hasInternalNetworkLeak || status === 502 || status === 503 || status === 504) {
    return 'AI 分析服务暂未就绪，请稍后重试。';
  }

  const hasStackOrCodeLeak =
    /Exception:|Throwable:|java\.|org\.springframework\.|at\s+[a-z0-9_$.]+\(/i.test(text);
  if (hasStackOrCodeLeak || (typeof status === 'number' && status >= 500)) {
    return '服务暂时不可用，请稍后重试。';
  }

  return text || '请求失败，请稍后重试。';
}

export function unwrapApiResult<T>(payload: unknown): T {
  if (isRecord(payload) && 'data' in payload && ('code' in payload || 'success' in payload)) {
    const code = payload.code;
    const success = payload.success;
    const statusCode = typeof code === 'number' ? code : 400;
    if (typeof success === 'boolean' && !success) {
      const msg = typeof payload.message === 'string' ? payload.message : '请求失败';
      throw new ApiError(sanitizeErrorMessage(msg, statusCode), statusCode);
    }
    if (typeof code === 'number' && code !== 0 && code !== 200) {
      const msg = typeof payload.message === 'string' ? payload.message : '请求失败';
      throw new ApiError(sanitizeErrorMessage(msg, code), code);
    }
    return payload.data as T;
  }
  return payload as T;
}

export async function extractErrorMessage(resp: Response): Promise<string> {
  const fallback = `HTTP ${resp.status}`;
  try {
    const text = await resp.text();
    if (!text) return sanitizeErrorMessage(fallback, resp.status);
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) {
        if (typeof parsed.message === 'string' && parsed.message.trim()) {
          return sanitizeErrorMessage(parsed.message, resp.status);
        }
        if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
          return sanitizeErrorMessage(parsed.detail, resp.status);
        }
        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          return sanitizeErrorMessage(parsed.error, resp.status);
        }
      }
    } catch {
      // plain text error body
    }
    return sanitizeErrorMessage(text, resp.status);
  } catch {
    return sanitizeErrorMessage(fallback, resp.status);
  }
}

function shouldSkipAutoRefresh(url: string): boolean {
  return (
    url.startsWith('/api/v1/auth/login') ||
    url.startsWith('/api/v1/auth/register') ||
    url.startsWith('/api/v1/auth/captcha') ||
    url.startsWith('/api/v1/auth/refresh') ||
    url.startsWith('/api/v1/auth/forgot-password/')
  );
}

export function refreshAccessTokenSingleFlight(): Promise<string | null> {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    try {
      const resp = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      if (!resp.ok) {
        return null;
      }
      const text = await resp.text();
      if (!text) return null;
      const parsed: unknown = JSON.parse(text);
      const data = unwrapApiResult<AuthResponse>(parsed);
      const nextToken = data?.token ?? data?.accessToken ?? data?.jwt ?? null;
      if (nextToken) {
        setToken(nextToken);
        tokenUpdatedHandler?.(nextToken);
        return nextToken;
      }
      return null;
    } catch {
      return null;
    }
  })().finally(() => {
    refreshPromise = null;
  });

  return refreshPromise;
}

export async function fetchWithAuth(input: string, init: RequestInit = {}): Promise<Response> {
  const buildHeaders = (overrideToken?: string): Headers => {
    const headers = new Headers(init.headers);
    const activeToken = overrideToken ?? getToken();
    if (activeToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${activeToken}`);
    } else if (overrideToken) {
      headers.set('Authorization', `Bearer ${overrideToken}`);
    }
    return headers;
  };

  let resp = await fetch(input, {
    ...init,
    credentials: 'include',
    headers: buildHeaders(),
  });

  if (resp.status === 401 && !shouldSkipAutoRefresh(input)) {
    const refreshedToken = await refreshAccessTokenSingleFlight();
    if (refreshedToken) {
      resp = await fetch(input, {
        ...init,
        credentials: 'include',
        headers: buildHeaders(refreshedToken),
      });
    }
  }

  if (resp.status === 401 && !shouldSkipAutoRefresh(input)) {
    notifyUnauthorized();
    throw new ApiError('登录状态已过期，请重新登录', 401);
  }

  return resp;
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const resp = await fetchWithAuth(input, init);
  if (!resp.ok) {
    const message = await extractErrorMessage(resp);
    throw new ApiError(message, resp.status);
  }
  return resp;
}

export async function apiJson<T>(input: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await apiFetch(input, { ...init, headers });
  const text = await resp.text();
  if (!text) {
    return undefined as T;
  }
  const parsed: unknown = JSON.parse(text);
  return unwrapApiResult<T>(parsed);
}

export async function apiArrayBuffer(input: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const resp = await apiFetch(input, { signal });
  return resp.arrayBuffer();
}

export async function apiBlob(input: string, signal?: AbortSignal): Promise<Blob> {
  const resp = await apiFetch(input, { signal });
  return resp.blob();
}

export function normalizeApiUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  if (rawUrl.startsWith('/api/v1/')) return rawUrl;
  if (rawUrl.startsWith('/api/')) {
    return `/api/v1/${rawUrl.slice('/api/'.length)}`;
  }
  return rawUrl;
}
