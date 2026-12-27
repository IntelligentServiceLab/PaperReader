import type { BBox, HighlightColor, TextBoxBgStyle, TextBoxStyle } from '../types/workbench';

/** 高亮渲染风格：荧光色块 / 彩色下划线（纯前端偏好，存 localStorage）。 */
export type HighlightDisplayStyle = 'fill' | 'underline';

/** 单条高亮组容器统一透明度，配合 mix-blend-mode: multiply 杜绝内部二次叠加。 */
export const HIGHLIGHT_GROUP_OPACITY = 0.38;
/** 高亮被选中聚焦时的组容器透明度（略微提亮，视觉层次更克制）。 */
export const HIGHLIGHT_FOCUS_GROUP_OPACITY = 0.5;

const HIGHLIGHT_STYLE_STORAGE_KEY = 'pr_highlight_display_style';

export function readStoredHighlightStyle(): HighlightDisplayStyle {
  try {
    const raw = localStorage.getItem(HIGHLIGHT_STYLE_STORAGE_KEY);
    if (raw === 'fill' || raw === 'underline') {
      return raw;
    }
  } catch {
    // 忽略隐私模式或禁用存储时的异常
  }
  return 'fill';
}

export function saveStoredHighlightStyle(style: HighlightDisplayStyle): void {
  try {
    localStorage.setItem(HIGHLIGHT_STYLE_STORAGE_KEY, style);
  } catch {
    // 忽略隐私模式或禁用存储时的异常
  }
}

export interface HighlightColorMeta {
  key: HighlightColor;
  label: string;
  dot: string;
  fillLight: string;
  /** 不透明纯色，供组容器统一 opacity 渲染使用。 */
  solidFill: string;
  stripe: string;
  ring: string;
  textLight: string;
}

const INK_COLOR_META: HighlightColorMeta = {
  key: 'ink',
  label: '墨黑',
  dot: '#1C1917',
  fillLight: 'rgba(28, 25, 23, 0.08)',
  solidFill: '#1C1917',
  stripe: '#44403C',
  ring: 'rgba(28, 25, 23, 0.45)',
  textLight: '#1C1917',
};

export const HIGHLIGHT_COLORS: readonly HighlightColorMeta[] = [
  {
    key: 'yellow',
    label: '琥珀黄',
    dot: '#FDE047',
    fillLight: 'rgba(253, 224, 71, 0.45)',
    solidFill: '#FDE047',
    stripe: '#EAB308',
    ring: 'rgba(234, 179, 8, 0.55)',
    textLight: '#92400E',
  },
  {
    key: 'green',
    label: '森野绿',
    dot: '#86EFAC',
    fillLight: 'rgba(134, 239, 172, 0.42)',
    solidFill: '#86EFAC',
    stripe: '#2E9E5B',
    ring: 'rgba(46, 158, 91, 0.55)',
    textLight: '#047857',
  },
  {
    key: 'blue',
    label: '晴空蓝',
    dot: '#93C5FD',
    fillLight: 'rgba(147, 197, 253, 0.44)',
    solidFill: '#93C5FD',
    stripe: '#3B82F6',
    ring: 'rgba(59, 130, 246, 0.55)',
    textLight: '#1D4ED8',
  },
  {
    key: 'pink',
    label: '珊瑚粉',
    dot: '#F9A8D4',
    fillLight: 'rgba(249, 168, 212, 0.44)',
    solidFill: '#F9A8D4',
    stripe: '#EC4899',
    ring: 'rgba(236, 72, 153, 0.55)',
    textLight: '#BE185D',
  },
  {
    key: 'purple',
    label: '丁香紫',
    dot: '#D8B4FE',
    fillLight: 'rgba(216, 180, 254, 0.44)',
    solidFill: '#D8B4FE',
    stripe: '#A855F7',
    ring: 'rgba(168, 85, 247, 0.55)',
    textLight: '#6D28D9',
  },
] as const;

export const TEXTBOX_COLORS: readonly HighlightColorMeta[] = [
  INK_COLOR_META,
  ...HIGHLIGHT_COLORS,
] as const;

export function getHighlightColorMeta(color: HighlightColor): HighlightColorMeta {
  return (
    TEXTBOX_COLORS.find((item) => item.key === color) ?? HIGHLIGHT_COLORS[0]
  );
}

export const DEFAULT_NEW_TEXTBOX_STYLE: Required<TextBoxStyle> = {
  bg: 'white',
  border: true,
};

export const LEGACY_TEXTBOX_STYLE: Required<TextBoxStyle> = {
  bg: 'transparent',
  border: false,
};

export const TEXTBOX_BG_OPTIONS: readonly { key: TextBoxBgStyle; label: string }[] = [
  { key: 'transparent', label: '透明' },
  { key: 'white', label: '白底' },
  { key: 'tinted', label: '便签' },
] as const;

/** 将后端可空 style_json 归一化为完整的展示样式对象（兼容历史老数据）。 */
export function resolveTextBoxStyle(
  raw?: TextBoxStyle | null,
  fallback: Required<TextBoxStyle> = LEGACY_TEXTBOX_STYLE
): Required<TextBoxStyle> {
  const bg: TextBoxBgStyle =
    raw?.bg === 'transparent' || raw?.bg === 'white' || raw?.bg === 'tinted'
      ? raw.bg
      : fallback.bg;
  const border = typeof raw?.border === 'boolean' ? raw.border : fallback.border;
  return { bg, border };
}

const TINTED_BG_BY_COLOR: Record<HighlightColor, string> = {
  ink: 'rgba(245, 244, 240, 0.94)',
  yellow: 'rgba(254, 249, 195, 0.92)',
  green: 'rgba(220, 252, 231, 0.92)',
  blue: 'rgba(219, 234, 254, 0.92)',
  pink: 'rgba(252, 231, 243, 0.92)',
  purple: 'rgba(243, 232, 255, 0.92)',
};

export function getTextBoxSurfaceStyle(
  color: HighlightColor,
  style: Required<TextBoxStyle>
): {
  backgroundColor: string;
  borderColor?: string;
  boxShadow?: string;
  textColor: string;
} {
  const meta = getHighlightColorMeta(color);
  if (style.bg === 'white') {
    return {
      backgroundColor: 'rgba(255, 255, 255, 0.94)',
      borderColor: style.border ? 'rgba(28, 25, 23, 0.22)' : undefined,
      boxShadow: '0 2px 10px rgba(28, 25, 23, 0.08)',
      textColor: meta.textLight,
    };
  }
  if (style.bg === 'tinted') {
    return {
      backgroundColor: TINTED_BG_BY_COLOR[color] ?? TINTED_BG_BY_COLOR.yellow,
      borderColor: style.border ? meta.ring : undefined,
      boxShadow: '0 2px 10px rgba(28, 25, 23, 0.07)',
      textColor: meta.textLight,
    };
  }
  return {
    backgroundColor: 'transparent',
    borderColor: style.border ? meta.stripe : undefined,
    textColor: meta.textLight,
  };
}

export function mergeBBoxes(rects: BBox[]): BBox {
  if (!rects.length) return [0, 0, 0, 0];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r[0]);
    y0 = Math.min(y0, r[1]);
    x1 = Math.max(x1, r[2]);
    y1 = Math.max(y1, r[3]);
  }
  return [
    Math.round(x0 * 10) / 10,
    Math.round(y0 * 10) / 10,
    Math.round(x1 * 10) / 10,
    Math.round(y1 * 10) / 10,
  ];
}
