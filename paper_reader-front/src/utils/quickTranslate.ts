export const MAX_QUICK_TRANSLATE_CHARS = 4000;
export const MIN_QUICK_TRANSLATE_WIDTH = 300;
export const MIN_QUICK_TRANSLATE_HEIGHT = 280;
export const DEFAULT_QUICK_TRANSLATE_HEIGHT = 420;
export const MAX_QUICK_TRANSLATE_WIDTH = 760;
export const MAX_QUICK_TRANSLATE_HEIGHT = 760;

export type QuickTranslateLang = 'zh-CN' | 'en';

export interface FloatingSize {
  width: number;
  height: number;
}

export interface QuickTranslatePrefs {
  appendMode: boolean;
  targetLang: QuickTranslateLang;
  windowSize: FloatingSize | null;
}

export interface FloatingPosition {
  x: number;
  y: number;
}

export interface FloatingAnchorPoint {
  left: number;
  top: number;
  placeBelow: boolean;
}

export const QUICK_TRANSLATE_STORAGE_KEYS = {
  appendMode: 'pr_quick_translate_append',
  targetLang: 'pr_quick_translate_lang',
  windowSize: 'pr_quick_translate_size',
} as const;

const DEFAULT_PREFS: QuickTranslatePrefs = {
  appendMode: false,
  targetLang: 'zh-CN',
  windowSize: null,
};

const LIGATURE_MAP: Record<string, string> = {
  '\uFB00': 'ff', // ﬀ
  '\uFB01': 'fi', // ﬁ
  '\uFB02': 'fl', // ﬂ
  '\uFB03': 'ffi', // ﬃ
  '\uFB04': 'ffl', // ﬄ
};

// 覆盖 CJK 统一表意文字及扩展 A、兼容汉字、日文假名与全角标点符号
const CJK_OR_FULLWIDTH_RE =
  /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

function isCjkOrFullwidth(ch: string | undefined): boolean {
  return ch !== undefined && CJK_OR_FULLWIDTH_RE.test(ch);
}

function joinSingleLineBreaks(paragraph: string): string {
  const lines = paragraph.split('\n');
  let result = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].replace(/[ \t]+/g, ' ').trim();
    if (!line) continue;
    if (!result) {
      result = line;
      continue;
    }
    const prevChar = result[result.length - 1];
    const nextChar = line[0];
    if (isCjkOrFullwidth(prevChar) && isCjkOrFullwidth(nextChar)) {
      result += line;
    } else {
      result += ` ${line}`;
    }
  }
  return result;
}

/**
 * 清洗从 PDF 划选提取的学术文本：
 * 1) 去除软连字符 `\u00AD`，规整 Unicode 连字符 `\u2010`/`\u2011`；
 * 2) 展开 LaTeX 常见连字 `ﬁ/ﬂ/ﬀ/ﬃ/ﬄ`；
 * 3) 合并跨行英文连字符断词（如 `fore-\ncasting` → `forecasting`）；
 * 4) 保留段落双换行；单换行时中文之间直接拼接，其余补单个空格。
 */
export function cleanSelectedTextForTranslate(raw: string): string {
  if (!raw) return '';

  let text = raw
    .replace(/\u00AD/g, '')
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/[\uFB00-\uFB04]/g, (ch) => LIGATURE_MAP[ch] ?? ch)
    .replace(/\r\n?/g, '\n');

  // 合并跨行连字符断词，兼容行尾/行首空白
  text = text.replace(/([A-Za-z])-[ \t]*\n[ \t]*([a-z])/g, '$1$2');

  // 规整连续空行为段落双换行
  text = text.replace(/\n[ \t]*\n(?:[ \t]*\n)*/g, '\n\n');

  const paragraphs = text
    .split('\n\n')
    .map((p) => joinSingleLineBreaks(p))
    .filter((p) => p.length > 0);

  return paragraphs.join('\n\n').trim();
}

/**
 * 将新划选文本智能拼接到已有原文末尾，支持跨栏/跨页行尾断词合并与上限保护。
 */
export function appendSelectedTextForTranslate(
  existing: string,
  incoming: string,
  maxLen: number = MAX_QUICK_TRANSLATE_CHARS
): { text: string; truncated: boolean } {
  const safeMax = Math.max(0, maxLen);
  const cleanedIncoming = cleanSelectedTextForTranslate(incoming);
  const trimmedExisting = existing.replace(/\r\n?/g, '\n').trimEnd();

  if (!trimmedExisting.trim()) {
    if (cleanedIncoming.length > safeMax) {
      return { text: cleanedIncoming.slice(0, safeMax), truncated: true };
    }
    return { text: cleanedIncoming, truncated: false };
  }

  if (!cleanedIncoming) {
    if (existing.length > safeMax) {
      return { text: existing.slice(0, safeMax), truncated: true };
    }
    return { text: existing, truncated: false };
  }

  let combined: string;
  if (/[A-Za-z]-$/.test(trimmedExisting) && /^[a-z]/.test(cleanedIncoming)) {
    // 跨栏/跨页英文连字符断词：剥离末尾连字符直接拼接
    combined = trimmedExisting.slice(0, -1) + cleanedIncoming;
  } else {
    const prevChar = trimmedExisting[trimmedExisting.length - 1];
    const nextChar = cleanedIncoming[0];
    if (isCjkOrFullwidth(prevChar) && isCjkOrFullwidth(nextChar)) {
      combined = trimmedExisting + cleanedIncoming;
    } else {
      combined = `${trimmedExisting} ${cleanedIncoming}`;
    }
  }

  if (combined.length > safeMax) {
    return { text: combined.slice(0, safeMax), truncated: true };
  }
  return { text: combined, truncated: false };
}

/**
 * 将悬浮窗左上角像素坐标钳制在容器安全边距内，保证永不出现负坐标或越过右边/底边。
 */
export function clampFloatingPosition(params: {
  x: number;
  y: number;
  width: number;
  height: number;
  containerWidth: number;
  containerHeight: number;
  padding?: number;
}): FloatingPosition {
  const { x, y, width, height, containerWidth, containerHeight, padding = 12 } = params;
  const safePadding = Math.max(0, Number.isFinite(padding) ? padding : 12);
  const safeW = Number.isFinite(width) ? Math.max(0, width) : 0;
  const safeH = Number.isFinite(height) ? Math.max(0, height) : 0;
  const safeCW = Number.isFinite(containerWidth) ? Math.max(0, containerWidth) : 0;
  const safeCH = Number.isFinite(containerHeight) ? Math.max(0, containerHeight) : 0;

  const maxX = Math.max(safePadding, safeCW - safeW - safePadding);
  const maxY = Math.max(safePadding, safeCH - safeH - safePadding);

  const nextX = Number.isFinite(x) ? x : safePadding;
  const nextY = Number.isFinite(y) ? y : safePadding;

  return {
    x: Math.min(Math.max(safePadding, nextX), maxX),
    y: Math.min(Math.max(safePadding, nextY), maxY),
  };
}

/**
 * 根据划词锚点一次性计算精确左上角初始坐标 `(x, y)`，避免使用 CSS transform 造成拖动首帧跳变。
 */
export function computeInitialFloatingPosition(params: {
  anchor: FloatingAnchorPoint;
  width: number;
  estimatedHeight: number;
  containerWidth: number;
  containerHeight: number;
  padding?: number;
}): FloatingPosition {
  const { anchor, width, estimatedHeight, containerWidth, containerHeight, padding = 12 } = params;
  const rawX = anchor.left - width / 2;
  const rawY = anchor.placeBelow ? anchor.top + 10 : anchor.top - estimatedHeight - 10;

  return clampFloatingPosition({
    x: rawX,
    y: rawY,
    width,
    height: estimatedHeight,
    containerWidth,
    containerHeight,
    padding,
  });
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * 将悬浮窗宽高钳制在最小/最大尺寸与当前容器可视范围内，窄容器下自动收敛防溢出。
 */
export function clampFloatingSize(params: {
  width: number;
  height: number;
  containerWidth: number;
  containerHeight: number;
  padding?: number;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
}): FloatingSize {
  const {
    width,
    height,
    containerWidth,
    containerHeight,
    padding = 12,
    minWidth = MIN_QUICK_TRANSLATE_WIDTH,
    minHeight = MIN_QUICK_TRANSLATE_HEIGHT,
    maxWidth = MAX_QUICK_TRANSLATE_WIDTH,
    maxHeight = MAX_QUICK_TRANSLATE_HEIGHT,
  } = params;
  const safePadding = Math.max(0, Number.isFinite(padding) ? padding : 12);
  const safeCW = Number.isFinite(containerWidth) ? Math.max(0, containerWidth) : 0;
  const safeCH = Number.isFinite(containerHeight) ? Math.max(0, containerHeight) : 0;

  const availableW = Math.max(240, safeCW - safePadding * 2);
  const availableH = Math.max(220, safeCH - safePadding * 2);
  const effectiveMaxW = Math.min(maxWidth, availableW);
  const effectiveMaxH = Math.min(maxHeight, availableH);
  const effectiveMinW = Math.min(minWidth, effectiveMaxW);
  const effectiveMinH = Math.min(minHeight, effectiveMaxH);

  const safeW = Number.isFinite(width) ? width : effectiveMinW;
  const safeH = Number.isFinite(height) ? height : effectiveMinH;

  return {
    width: Math.round(Math.min(Math.max(effectiveMinW, safeW), effectiveMaxW)),
    height: Math.round(Math.min(Math.max(effectiveMinH, safeH), effectiveMaxH)),
  };
}

function parseStoredWindowSize(raw: string | null): FloatingSize | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const rec = parsed as Record<string, unknown>;
    const w = Number(rec.width);
    const h = Number(rec.height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
    return {
      width: Math.min(MAX_QUICK_TRANSLATE_WIDTH, Math.max(MIN_QUICK_TRANSLATE_WIDTH, Math.round(w))),
      height: Math.min(MAX_QUICK_TRANSLATE_HEIGHT, Math.max(MIN_QUICK_TRANSLATE_HEIGHT, Math.round(h))),
    };
  } catch {
    return null;
  }
}

/**
 * 判断当前原文相对已翻译基准文本的增量状态：
 * - `none`：空原文或与已翻译文本完全一致；
 * - `incremental`：严格在已翻译前缀后追加了新片段（未改动原单词边界），仅需翻译 `delta`；
 * - `full`：首次翻译、修改了已翻译前缀或单词边界，需要整段重翻。
 */
export function computeIncrementalTranslateDelta(
  translatedSource: string | null | undefined,
  currentDraft: string
): { mode: 'none' | 'incremental' | 'full'; delta: string; hasParagraphBreak: boolean } {
  const draftNorm = currentDraft.replace(/\r\n?/g, '\n').trim();
  if (!draftNorm) {
    return { mode: 'none', delta: '', hasParagraphBreak: false };
  }
  const baseNorm = (translatedSource ?? '').replace(/\r\n?/g, '\n').trim();
  if (!baseNorm) {
    return { mode: 'full', delta: draftNorm, hasParagraphBreak: false };
  }
  if (draftNorm === baseNorm) {
    return { mode: 'none', delta: '', hasParagraphBreak: false };
  }
  if (draftNorm.startsWith(baseNorm)) {
    const rest = draftNorm.slice(baseNorm.length);
    const delta = rest.trim();
    if (!delta) {
      return { mode: 'none', delta: '', hasParagraphBreak: false };
    }
    const prevChar = baseNorm[baseNorm.length - 1];
    const nextChar = rest[0];
    // 若紧接字母/数字且无空白分隔（如把 model 改为 models），视为词内修改而非追加新片段
    if (/[A-Za-z0-9]/.test(prevChar) && /[A-Za-z0-9]/.test(nextChar)) {
      return { mode: 'full', delta: draftNorm, hasParagraphBreak: false };
    }
    const hasParagraphBreak = /^\s*\n\s*\n/.test(rest);
    return { mode: 'incremental', delta, hasParagraphBreak };
  }
  return { mode: 'full', delta: draftNorm, hasParagraphBreak: false };
}

/**
 * 将补充翻译得到的译文片段无缝拼接到已有译文末尾，避免覆盖前文或插入多余空格。
 */
export function mergeIncrementalTranslation(
  existingTranslated: string,
  incomingTranslated: string,
  targetLang: QuickTranslateLang,
  hasParagraphBreak = false
): string {
  const base = existingTranslated.trimEnd();
  const next = incomingTranslated.trim();
  if (!base) return next;
  if (!next) return base;
  if (hasParagraphBreak) return `${base}\n\n${next}`;

  const prevChar = base[base.length - 1];
  const nextChar = next[0];
  if (
    isCjkOrFullwidth(prevChar) &&
    isCjkOrFullwidth(nextChar)
  ) {
    return `${base}${next}`;
  }
  if (
    targetLang === 'zh-CN' &&
    /[。？！；：，、）”》」』]$/.test(base)
  ) {
    return `${base}${next}`;
  }
  return `${base} ${next}`;
}

export function readQuickTranslatePrefs(): QuickTranslatePrefs {
  const storage = getSafeStorage();
  if (!storage) return { ...DEFAULT_PREFS };
  try {
    const appendRaw = storage.getItem(QUICK_TRANSLATE_STORAGE_KEYS.appendMode);
    const langRaw = storage.getItem(QUICK_TRANSLATE_STORAGE_KEYS.targetLang);
    const sizeRaw = storage.getItem(QUICK_TRANSLATE_STORAGE_KEYS.windowSize);

    const targetLang: QuickTranslateLang =
      langRaw === 'en' || langRaw === 'zh-CN' ? langRaw : DEFAULT_PREFS.targetLang;

    return {
      appendMode: appendRaw === '1' || appendRaw === 'true',
      targetLang,
      windowSize: parseStoredWindowSize(sizeRaw),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveQuickTranslatePrefs(partial: Partial<QuickTranslatePrefs>): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    if (typeof partial.appendMode === 'boolean') {
      storage.setItem(
        QUICK_TRANSLATE_STORAGE_KEYS.appendMode,
        partial.appendMode ? '1' : '0'
      );
    }
    if (partial.targetLang === 'zh-CN' || partial.targetLang === 'en') {
      storage.setItem(QUICK_TRANSLATE_STORAGE_KEYS.targetLang, partial.targetLang);
    }
    if (partial.windowSize === null) {
      storage.removeItem(QUICK_TRANSLATE_STORAGE_KEYS.windowSize);
    } else if (partial.windowSize) {
      storage.setItem(
        QUICK_TRANSLATE_STORAGE_KEYS.windowSize,
        JSON.stringify({
          width: Math.round(partial.windowSize.width),
          height: Math.round(partial.windowSize.height),
        })
      );
    }
  } catch {
    // 隐私模式或存储配额已满时静默降级
  }
}
