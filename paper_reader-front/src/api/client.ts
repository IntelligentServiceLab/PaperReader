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

  if (/<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(text)) {
    return status && status >= 500
      ? '服务暂时不可用或网关异常，请稍后重试。'
      : '接口返回了非预期的网页响应，请稍后重试或检查服务配置。';
  }

  if (/^(?:TypeError:\s*)?(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource)\.?$/i.test(text)) {
    return '网络连接失败，请检查网络或确认服务是否已启动。';
  }
  if (/Unexpected token\s*['"]?<['"]?|is not valid JSON/i.test(text)) {
    return '服务返回了非预期的数据格式，请稍后重试。';
  }

  const hasStackOrCodeLeak =
    /Exception:|Throwable:|java\.|org\.springframework\.|at\s+[a-z0-9_$.]+\(/i.test(text);
  if (hasStackOrCodeLeak || (typeof status === 'number' && status >= 500)) {
    return '服务暂时不可用，请稍后重试。';
  }

  return text || '请求失败，请稍后重试。';
}

/** 判断异常是否为主动取消请求（AbortController.abort()）。 */
export function isAbortError(err: unknown): boolean {
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) {
    return err.name === 'AbortError';
  }
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

/** 将任意捕获的异常归一化为面向用户的直观中文提示（翻译网络/超时/中止/HTML 响应）。 */
export function formatClientError(err: unknown, fallback = '操作失败，请稍后重试。'): string {
  if (err instanceof ApiError) {
    return sanitizeErrorMessage(err.message) || fallback;
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') {
      return '请求已取消或超时，请稍后重试。';
    }
    const raw = (err.message || '').trim();
    if (!raw) return fallback;
    return sanitizeErrorMessage(raw);
  }
  if (typeof err === 'string' && err.trim()) {
    return sanitizeErrorMessage(err);
  }
  return fallback;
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
        // 携带 error_code 的响应来自 Python 统一错误归一化层，已脱敏且面向用户可读；
        // 仅做内网/堆栈防护，不因 HTTP 502 把具体原因（如非标准响应）压扁为通用文案。
        const isNormalized = typeof parsed.error_code === 'string' && parsed.error_code.trim().length > 0;
        const sanitizeStatus = isNormalized ? undefined : resp.status;
        if (typeof parsed.message === 'string' && parsed.message.trim()) {
          return sanitizeErrorMessage(parsed.message, sanitizeStatus);
        }
        if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
          return sanitizeErrorMessage(parsed.detail, sanitizeStatus);
        }
        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          return sanitizeErrorMessage(parsed.error, sanitizeStatus);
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
