export const DEFAULT_AUTH_REDIRECT = '/library';

const UNSAFE_PREFIX_RE = /^\/(?:\/|\\|%2f|%5c)/i;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * 清洗登录后回跳路径，严防 Open Redirect 攻击与 /login 死循环。
 * 仅允许以单个 "/" 开头的站内相对路径，并拒绝控制字符、反斜杠、
 * 协议相对地址、编码斜杠绕过以及 "/" / "/login" 等二次跳转目标。
 */
export function sanitizeRedirectTarget(raw: string | null | undefined): string {
  if (typeof raw !== 'string') {
    return DEFAULT_AUTH_REDIRECT;
  }

  if (hasControlChar(raw)) {
    return DEFAULT_AUTH_REDIRECT;
  }

  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('/')) {
    return DEFAULT_AUTH_REDIRECT;
  }

  if (UNSAFE_PREFIX_RE.test(trimmed) || trimmed.includes('\\')) {
    return DEFAULT_AUTH_REDIRECT;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'https://paper-reader.invalid');
  } catch {
    return DEFAULT_AUTH_REDIRECT;
  }

  if (parsed.origin !== 'https://paper-reader.invalid') {
    return DEFAULT_AUTH_REDIRECT;
  }

  if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) {
    return DEFAULT_AUTH_REDIRECT;
  }

  // 防御经 URL 解码后变成 "//evil.com" 或 "/\evil.com" 的绕过载荷
  try {
    const decodedPath = decodeURIComponent(parsed.pathname);
    if (decodedPath.startsWith('//') || decodedPath.startsWith('/\\') || hasControlChar(decodedPath)) {
      return DEFAULT_AUTH_REDIRECT;
    }
  } catch {
    return DEFAULT_AUTH_REDIRECT;
  }

  // 避免登录后落回根路由再二次重定向，或落回 /login 造成死循环
  if (parsed.pathname === '/' || parsed.pathname === '/login' || parsed.pathname.startsWith('/login/')) {
    return DEFAULT_AUTH_REDIRECT;
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/**
 * 为未登录拦截或首页入口构造 /login 链接；
 * 若回跳目标为默认书架或非法值，则省略冗余的 redirect 参数。
 */
export function buildLoginUrl(options?: {
  redirect?: string | null;
  mode?: 'login' | 'register';
}): string {
  const params = new URLSearchParams();

  if (options?.mode === 'register') {
    params.set('mode', 'register');
  }

  if (options?.redirect) {
    const safeTarget = sanitizeRedirectTarget(options.redirect);
    if (safeTarget !== DEFAULT_AUTH_REDIRECT) {
      params.set('redirect', safeTarget);
    }
  }

  const query = params.toString();
  return query ? `/login?${query}` : '/login';
}
