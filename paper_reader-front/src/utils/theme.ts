import type { ReaderTheme } from '../types/workbench';

const THEME_STORAGE_KEY = 'pr_theme';

export function readStoredTheme(): ReaderTheme {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'paper' || raw === 'sepia' || raw === 'night') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'paper';
}

export function applyStoredTheme(theme: ReaderTheme): void {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<ReaderTheme>('pr:theme-change', { detail: theme }));
  }
}

export function nextReaderTheme(current: ReaderTheme): ReaderTheme {
  return current === 'paper' ? 'sepia' : current === 'sepia' ? 'night' : 'paper';
}

export const THEME_META: Record<ReaderTheme, { label: string; nextHint: string }> = {
  paper: { label: '浅色', nextHint: '当前：纸感浅色（点击切换暖黄护眼）' },
  sepia: { label: '护眼', nextHint: '当前：暖黄护眼（点击切换夜间深色）' },
  night: { label: '夜间', nextHint: '当前：夜间深色（点击切换纸感浅色）' },
};
