export const DEFAULT_LEFT_WIDTH = 272;
export const DEFAULT_RIGHT_WIDTH = 420;
export const LEFT_WIDTH_KEY = 'pr_left_width';
export const RIGHT_WIDTH_KEY = 'pr_right_width';
export const LEFT_COLLAPSED_KEY = 'pr_left_collapsed';
export const RIGHT_COLLAPSED_KEY = 'pr_right_collapsed';
export const LEFT_TAB_KEY = 'pr_left_tab';
export const SHOW_ANNOTATIONS_KEY = 'pr_show_annotations';
export const ANNOTATION_VISIBILITY_KEY = 'pr_annotation_visibility';
export const TRANSLATION_VIEW_KEY = 'pr_translation_view_mode';
export const TRANSLATION_SPLIT_KEY = 'pr_translation_split_pct';
export const TRANSLATION_FONT_SCALE_KEY = 'pr_translation_font_scale';
export const DEFAULT_TRANS_FONT_SCALE = 1.1;
export const MIN_TRANS_FONT_SCALE = 0.85;
export const MAX_TRANS_FONT_SCALE = 1.6;
export const TRANS_FONT_SCALE_STEPS = [
  0.85, 0.95, 1.0, 1.1, 1.2, 1.35, 1.5, 1.6,
] as const;
export const CHAT_FONT_SCALE_KEY = 'pr_chat_font_scale';
export const DEFAULT_CHAT_FONT_SCALE = 1.0;
export const MIN_CHAT_FONT_SCALE = 0.85;
export const MAX_CHAT_FONT_SCALE = 1.45;
export const CHAT_FONT_SCALE_STEPS = [
  0.85, 0.95, 1.0, 1.1, 1.2, 1.35, 1.45,
] as const;
// 鼠标靠近阅读区左右边缘该距离内时浮现折叠把手
export const EDGE_HOVER_PX = 32;
export const TRANSLATION_LANG = 'zh-CN';
export const MIN_ZOOM_SCALE = 0.5;
export const MAX_ZOOM_SCALE = 10.0;
export const ZOOM_STEPS = [
  0.5, 0.65, 0.75, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 3.5, 4.0, 5.0, 6.0, 8.0, 10.0,
];
export const ENABLE_PPT_STUDIO = false;
