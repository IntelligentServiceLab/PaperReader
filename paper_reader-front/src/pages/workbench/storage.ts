import type { LeftTabKey } from '../../components/sidebar/types';
import type { TranslationViewMode } from '../../types/workbench';
import {
  LEFT_COLLAPSED_KEY,
  LEFT_TAB_KEY,
  RIGHT_COLLAPSED_KEY,
  SHOW_ANNOTATIONS_KEY,
  TRANSLATION_SPLIT_KEY,
  TRANSLATION_VIEW_KEY,
} from './constants';

export function readStoredLeftCollapsed(): boolean {
  try {
    const raw = localStorage.getItem(LEFT_COLLAPSED_KEY);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return typeof window !== 'undefined' ? window.innerWidth < 1024 : false;
}

export function readStoredLeftTab(): LeftTabKey {
  try {
    const raw = localStorage.getItem(LEFT_TAB_KEY);
    if (raw === 'toc' || raw === 'annotations' || raw === 'threads') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'toc';
}

export function readStoredRightCollapsed(): boolean {
  try {
    return localStorage.getItem(RIGHT_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function readStoredShowAnnotations(): boolean {
  try {
    const raw = localStorage.getItem(SHOW_ANNOTATIONS_KEY);
    if (raw === 'false') return false;
    if (raw === 'true') return true;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function readStoredTranslationViewMode(): TranslationViewMode {
  try {
    const raw = localStorage.getItem(TRANSLATION_VIEW_KEY);
    if (raw === 'split' || raw === 'only' || raw === 'off') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'off';
}

export function readStoredSplitPct(): number {
  try {
    const raw = localStorage.getItem(TRANSLATION_SPLIT_KEY);
    if (raw) {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed)) {
        return Math.min(70, Math.max(30, parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
  return 50;
}

export function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) {
      return Math.min(max, Math.max(min, parsed));
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}
