/**
 * 将文本复制到系统剪贴板。
 * 在 HTTPS / localhost 下优先使用现代 Clipboard API；在纯 HTTP 域名/IP 等非安全上下文下，
 * 自动回退到临时 textarea + document.execCommand('copy') 方案。
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (
    typeof navigator !== 'undefined' &&
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    navigator.clipboard?.writeText
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 回退到传统选区复制方案
    }
  }

  if (typeof document === 'undefined') {
    throw new Error('Clipboard is unavailable');
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';

  const activeEl = document.activeElement as HTMLElement | null;
  document.body.appendChild(textarea);
  textarea.focus({ preventScroll: true });
  textarea.select();
  textarea.setSelectionRange(0, text.length);

  let copied = false;
  try {
    copied = document.execCommand('copy');
  } finally {
    document.body.removeChild(textarea);
    if (activeEl && typeof activeEl.focus === 'function') {
      activeEl.focus({ preventScroll: true });
    }
  }

  if (!copied) {
    throw new Error('Clipboard copy failed');
  }
}
