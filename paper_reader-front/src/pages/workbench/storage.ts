import type { LeftTabKey } from '../../components/sidebar/types';
import type { AnnotationLayerVisibility, TranslationViewMode } from '../../types/workbench';
import {
  ANNOTATION_VISIBILITY_KEY,
  CHAT_FONT_SCALE_KEY,
  DEFAULT_CHAT_FONT_SCALE,
  DEFAULT_TRANS_FONT_SCALE,
  LEFT_COLLAPSED_KEY,
  LEFT_TAB_KEY,
  MAX_CHAT_FONT_SCALE,
  MAX_TRANS_FONT_SCALE,
  MIN_CHAT_FONT_SCALE,
  MIN_TRANS_FONT_SCALE,
  RIGHT_COLLAPSED_KEY,
  SHOW_ANNOTATIONS_KEY,
  TRANSLATION_FONT_SCALE_KEY,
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

export const ALL_ANNOTATIONS_VISIBLE: AnnotationLayerVisibility = {
  aiAnnotations: true,
  highlights: true,
  textBoxes: true,
};

export const ALL_ANNOTATIONS_HIDDEN: AnnotationLayerVisibility = {
  aiAnnotations: false,
  highlights: false,
  textBoxes: false,
};

export function readStoredAnnotationVisibility(): AnnotationLayerVisibility {
  try {
    const raw = localStorage.getItem(ANNOTATION_VISIBILITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AnnotationLayerVisibility> | null;
      if (parsed && typeof parsed === 'object') {
        return {
          aiAnnotations: parsed.aiAnnotations !== false,
          highlights: parsed.highlights !== false,
          textBoxes: parsed.textBoxes !== false,
        };
      }
    }
    if (localStorage.getItem(SHOW_ANNOTATIONS_KEY) === 'false') {
      return { ...ALL_ANNOTATIONS_HIDDEN };
    }
  } catch {
    // ignore storage errors
  }
  return { ...ALL_ANNOTATIONS_VISIBLE };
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

export function readStoredTransFontScale(): number {
  try {
    const raw = localStorage.getItem(TRANSLATION_FONT_SCALE_KEY);
    if (raw) {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed)) {
        return Math.min(MAX_TRANS_FONT_SCALE, Math.max(MIN_TRANS_FONT_SCALE, parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_TRANS_FONT_SCALE;
}

export function readStoredChatFontScale(): number {
  try {
    const raw = localStorage.getItem(CHAT_FONT_SCALE_KEY);
    if (raw) {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed)) {
        return Math.min(MAX_CHAT_FONT_SCALE, Math.max(MIN_CHAT_FONT_SCALE, parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_CHAT_FONT_SCALE;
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
