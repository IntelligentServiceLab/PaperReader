import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from 'react';
import DOMPurify from 'dompurify';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileUp,
  Image as ImageIcon,
  KeyRound,
  Languages,
  Link2,
  Loader2,
  RotateCcw,
  Sparkles,
  Square,
  Table2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  DEFAULT_TRANS_FONT_SCALE,
  MAX_TRANS_FONT_SCALE,
  MIN_TRANS_FONT_SCALE,
  TRANS_FONT_SCALE_STEPS,
} from '../pages/workbench/constants';
import type {
  AiConfigStatus,
  BBox,
  PaperStatusResponse,
  PaperTranslationState,
  PendingRegion,
  TranslationBlock,
  TranslationPage,
  TranslationViewMode,
  ViewportAnchor,
} from '../types/workbench';
import { copyTextToClipboard } from '../utils/clipboard';
import { renderLatexInHtmlElement } from '../utils/latex';
import {
  canRebuildTableFromSegments,
  escapeCellWithBreaks,
  parseCellInlineTokens,
  splitPipeSegments,
} from '../utils/translationTable';
import { AuthCropImage } from './AuthCropImage';
import { MarkdownContent } from './MarkdownContent';

export interface PaperTranslationPaneHandle {
  scrollToPage: (pdfPage: number, smooth?: boolean) => void;
  scrollToBlock: (
    pdfPage: number,
    blockId?: string | null,
    bbox?: BBox | null,
    smooth?: boolean
  ) => void;
}

interface PaperTranslationPaneProps {
  paperId: string | null;
  paperParseStatus: string;
  paperIngestStatus?: PaperStatusResponse | null;
  aiConfig?: AiConfigStatus | null;
  aiConfigLoaded?: boolean;
  enablingAi?: boolean;
  viewMode: Exclude<TranslationViewMode, 'off'>;
  isFitWidth?: boolean;
  scale?: number;
  transFontScale?: number;
  onSetTransFontScale?: (nextScale: number) => void;
  onTransFontZoomIn?: () => void;
  onTransFontZoomOut?: () => void;
  onResetTransFontScale?: () => void;
  layoutTransitionKey?: string;
  expectedTransWidth?: number;
  totalPages: number;
  currentPage: number;
  translation: PaperTranslationState | null;
  loadingInitial?: boolean;
  loadError?: string | null;
  isFullTranslating: boolean;
  retryingBlockIds: Set<string>;
  blockErrors?: Record<string, string>;
  rateLimitNotice?: string | null;
  onDismissBlockError?: (blockId: string) => void;
  activeBlockId: string | null;
  syncScroll: boolean;
  onToggleSyncScroll: () => void;
  onCurrentPageChange?: (page: number) => void;
  onViewportAnchorChange?: (anchor: ViewportAnchor) => void;
  onUserScrollIntent?: () => void;
  onTranslateFull: () => void;
  onStopFull: () => void;
  onRetryBlock: (blockId: string) => void;
  onSelectBlock: (block: TranslationBlock) => void;
  onClearActiveBlock?: () => void;
  onAskTextSelection?: (region: PendingRegion) => void;
  onEnablePaperAi: () => void;
  onOpenAiSettings: (notice?: string) => void;
  onReuploadPaper?: () => void;
  onPreviewImage: (blobUrl: string, caption: string) => void;
}

function looksLikeHtmlTable(text?: string | null): boolean {
  if (!text) return false;
  return /<\s*table[\s>]/i.test(text);
}

function stripLeadingHeadingHashes(text: string): string {
  return text.replace(/^\s{0,3}#{1,6}\s+/, '').trim();
}

function formatEquationMarkdown(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('$$') && trimmed.endsWith('$$')) ||
    (trimmed.startsWith('\\[') && trimmed.endsWith('\\]'))
  ) {
    return trimmed;
  }
  return `$$\n${trimmed}\n$$`;
}

function formatSanitizedTableHtml(rawHtml: string): string {
  const sanitized = DOMPurify.sanitize(rawHtml);
  if (typeof DOMParser === 'undefined' || !sanitized.trim()) {
    return sanitized;
  }
  const doc = new DOMParser().parseFromString(sanitized, 'text/html');
  const tableEl = doc.querySelector('table');
  if (!tableEl) {
    return sanitized;
  }
  renderLatexInHtmlElement(tableEl);
  return tableEl.outerHTML;
}

function isGfmSeparatorLine(line: string): boolean {
  return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*(?:\s*:?-+:?\s*\|?)?\s*$/.test(line);
}

function isPipeTableLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  return trimmed.includes(' | ') || (trimmed.match(/\|/g)?.length ?? 0) >= 2;
}

function appendMultilineText(container: Node, doc: Document, text: string): void {
  const tokens = parseCellInlineTokens(text);
  for (const tok of tokens) {
    if (tok.type === 'br') {
      container.appendChild(doc.createElement('br'));
    } else if (tok.type === 'sup') {
      const supEl = doc.createElement('sup');
      supEl.textContent = tok.value;
      container.appendChild(supEl);
    } else if (tok.type === 'sub') {
      const subEl = doc.createElement('sub');
      subEl.textContent = tok.value;
      container.appendChild(subEl);
    } else if (tok.value.length > 0) {
      container.appendChild(doc.createTextNode(tok.value));
    }
  }
}

function buildHtmlTableFromSegments(segments: string[], colCount: number, hasHeader: boolean): string {
  const cols = Math.max(2, colCount);
  const rows: string[][] = [];
  for (let i = 0; i < segments.length; i += cols) {
    const slice = segments.slice(i, i + cols);
    while (slice.length < cols) slice.push('');
    rows.push(slice);
  }
  if (!rows.length) return '';

  const renderCells = (cells: string[], tag: 'th' | 'td') =>
    `<tr>${cells.map((c) => `<${tag}>${escapeCellWithBreaks(c)}</${tag}>`).join('')}</tr>`;

  if (hasHeader && rows.length > 1) {
    const head = `<thead>${renderCells(rows[0], 'th')}</thead>`;
    const body = `<tbody>${rows.slice(1).map((r) => renderCells(r, 'td')).join('')}</tbody>`;
    return `<table>${head}${body}</table>`;
  }
  return `<table><tbody>${rows.map((r) => renderCells(r, 'td')).join('')}</tbody></table>`;
}

function injectTranslatedCellsIntoTableHtml(
  rawHtml: string,
  segments: string[]
): { html: string; matched: boolean } {
  const sanitized = DOMPurify.sanitize(rawHtml);
  if (typeof DOMParser === 'undefined' || !sanitized.trim()) {
    return { html: sanitized, matched: false };
  }

  const doc = new DOMParser().parseFromString(sanitized, 'text/html');
  const tableEl = doc.querySelector('table');
  if (!tableEl) {
    return { html: sanitized, matched: false };
  }

  // 1) 优先按非空单元格（th/td）1:1 注入，将 <br>/<sup>/<sub> 安全转为白名单 DOM 节点
  const allCells = Array.from(tableEl.querySelectorAll<HTMLElement>('th, td'));
  const nonEmptyCells = allCells.filter(
    (cell) => (cell.textContent ?? '').trim().length > 0
  );
  if (segments.length > 0 && nonEmptyCells.length === segments.length) {
    for (let i = 0; i < nonEmptyCells.length; i += 1) {
      const cell = nonEmptyCells[i];
      cell.textContent = '';
      appendMultilineText(cell, doc, segments[i]);
    }
    const clean = DOMPurify.sanitize(tableEl.outerHTML);
    return { html: formatSanitizedTableHtml(clean), matched: true };
  }

  // 2) 仅当原表无合并表头（colspan/rowspan > 1）且无空单元格时，才允许按 maxCols 重建；
  //    否则绝不毁表重排，直接回退展示完整保真的原表 HTML（避免拆列/串列）。
  if (segments.length > 0) {
    let maxCols = 0;
    let hasColspan = false;
    let hasRowspan = false;
    const hasEmptyCell = nonEmptyCells.length !== allCells.length;
    const trList = Array.from(tableEl.querySelectorAll('tr'));
    for (const tr of trList) {
      let rowCols = 0;
      for (const cell of Array.from(tr.children)) {
        const cspan = Number.parseInt(cell.getAttribute('colspan') ?? '1', 10);
        const rspan = Number.parseInt(cell.getAttribute('rowspan') ?? '1', 10);
        if (Number.isFinite(cspan) && cspan > 1) hasColspan = true;
        if (Number.isFinite(rspan) && rspan > 1) hasRowspan = true;
        rowCols += Number.isFinite(cspan) && cspan > 0 ? cspan : 1;
      }
      if (rowCols > maxCols) maxCols = rowCols;
    }
    const hasHeader =
      Boolean(tableEl.querySelector('thead')) ||
      Boolean(trList[0]?.querySelector('th'));
    if (
      maxCols >= 2 &&
      canRebuildTableFromSegments({ hasColspan, hasRowspan, hasEmptyCell })
    ) {
      const rebuilt = buildHtmlTableFromSegments(segments, maxCols, hasHeader);
      return { html: formatSanitizedTableHtml(rebuilt), matched: true };
    }
  }

  return { html: formatSanitizedTableHtml(sanitized), matched: false };
}

interface TableRenderData {
  captionLines: string[];
  footnoteLines: string[];
  safeTableHtml: string;
  markdownTable: string;
  originalTableHtml: string;
  fallbackPipeText: string;
}

function buildTableRenderData(block: TranslationBlock): TableRenderData {
  const originalTableHtml = (block.html_body ?? '').trim();
  const explicitTranslatedHtml = (
    block.translated_html ??
    (looksLikeHtmlTable(block.translated_text) ? block.translated_text : null) ??
    ''
  ).trim();

  if (explicitTranslatedHtml) {
    return {
      captionLines: (block.translated_caption ?? '').trim()
        ? [(block.translated_caption ?? '').trim()]
        : [],
      footnoteLines: [],
      safeTableHtml: formatSanitizedTableHtml(explicitTranslatedHtml),
      markdownTable: '',
      originalTableHtml: originalTableHtml ? formatSanitizedTableHtml(originalTableHtml) : '',
      fallbackPipeText: '',
    };
  }

  const rawText = (block.translated_text ?? '').trim();
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  // Detect GFM markdown table block if present
  const gfmSepIdx = lines.findIndex((l) => isGfmSeparatorLine(l));
  if (gfmSepIdx >= 1) {
    const startIdx = gfmSepIdx - 1;
    let endIdx = gfmSepIdx;
    while (endIdx + 1 < lines.length && lines[endIdx + 1].includes('|')) {
      endIdx += 1;
    }
    return {
      captionLines: lines.slice(0, startIdx),
      footnoteLines: lines.slice(endIdx + 1),
      safeTableHtml: '',
      markdownTable: lines.slice(startIdx, endIdx + 1).join('\n'),
      originalTableHtml: originalTableHtml ? formatSanitizedTableHtml(originalTableHtml) : '',
      fallbackPipeText: '',
    };
  }

  // Standard backend format: caption/notes lines + flat `" | "` delimited cell sequence
  const firstPipeIdx = lines.findIndex((l) => isPipeTableLine(l));
  let captionLines: string[] = [];
  let footnoteLines: string[] = [];
  let pipeLines: string[] = [];

  if (firstPipeIdx >= 0) {
    let lastPipeIdx = firstPipeIdx;
    while (lastPipeIdx + 1 < lines.length && isPipeTableLine(lines[lastPipeIdx + 1])) {
      lastPipeIdx += 1;
    }
    captionLines = lines.slice(0, firstPipeIdx);
    pipeLines = lines.slice(firstPipeIdx, lastPipeIdx + 1);
    footnoteLines = lines.slice(lastPipeIdx + 1);
  } else {
    captionLines = lines;
  }

  if (block.translated_caption?.trim() && !captionLines.length) {
    captionLines = [block.translated_caption.trim()];
  }

  const segments = pipeLines.flatMap(splitPipeSegments);
  let safeTableHtml = '';
  let fallbackPipeText = '';

  if (originalTableHtml) {
    const injected = injectTranslatedCellsIntoTableHtml(originalTableHtml, segments);
    safeTableHtml = injected.html;
  } else if (segments.length >= 2) {
    safeTableHtml = formatSanitizedTableHtml(buildHtmlTableFromSegments(segments, 2, true));
  } else if (pipeLines.length > 0) {
    fallbackPipeText = pipeLines.join('\n');
  }

  return {
    captionLines,
    footnoteLines,
    safeTableHtml,
    markdownTable: '',
    originalTableHtml: originalTableHtml ? formatSanitizedTableHtml(originalTableHtml) : '',
    fallbackPipeText,
  };
}

function getBlockCopyText(block: TranslationBlock): string {
  if (block.block_type === 'image') {
    return (
      block.translated_caption ||
      block.translated_text ||
      block.source_caption ||
      block.source_text ||
      ''
    ).trim();
  }
  if (block.block_type === 'table') {
    const parts = [
      block.translated_caption || block.source_caption || '',
      block.translated_html || block.translated_text || block.html_body || '',
    ].filter((s) => s.trim().length > 0);
    return parts.join('\n\n').trim();
  }
  return (block.translated_text || block.source_text || '').trim();
}

function getEffectivePageStatus(page?: TranslationPage): TranslationPage['status'] {
  if (!page) return 'idle';
  const blocks = page.blocks ?? [];
  if (page.status === 'idle') {
    if (blocks.length === 0) return 'idle';
    // 逐块局部翻译会直接写回块状态而不会更新页状态行；全部块完成时推导为已译
    const hasPending = blocks.some(
      (b) => b.status !== 'done' && b.status !== 'skipped'
    );
    return hasPending ? 'idle' : 'done';
  }
  if (page.status !== 'error') return page.status;
  if (blocks.length === 0) return 'error';
  const hasNonTableFailure = blocks.some(
    (b) => b.block_type !== 'table' && b.status === 'error'
  );
  const hasUntranslatedNonTable = blocks.some(
    (b) =>
      b.block_type !== 'table' &&
      (b.status === 'idle' || b.status === 'pending' || b.status === 'translating')
  );
  // 表格可能包含纯数字/公式无法翻译为中文：若本页仅表格标记 error，不视为整页翻译失败
  if (!hasNonTableFailure && !hasUntranslatedNonTable) {
    return 'done';
  }
  return 'error';
}

/** 判断块是否已有可展示译文（按块类型取对应译文字段） */
function blockHasTranslation(block: TranslationBlock): boolean {
  // 默认跳过的 code 块会保留 verbatim 原文在 translated_text，不能误判为“已译”
  if (block.block_type === 'code' && block.status === 'skipped') {
    return false;
  }
  if (block.block_type === 'image') {
    return Boolean(
      (block.translated_caption || block.translated_text || '').trim()
    );
  }
  if (block.block_type === 'table') {
    return Boolean(
      (
        block.translated_html ||
        block.translated_text ||
        block.translated_caption ||
        ''
      ).trim()
    );
  }
  return Boolean((block.translated_text || '').trim());
}

/** 后端对正文、标题、图表、脚注及算法伪代码块自动翻译；code 块默认保留原文，但提供按需「翻译」按钮由用户决定 */
function blockCanTranslate(block: TranslationBlock): boolean {
  if (
    block.block_type !== 'title' &&
    block.block_type !== 'text' &&
    block.block_type !== 'image' &&
    block.block_type !== 'table' &&
    block.block_type !== 'page_footnote' &&
    block.block_type !== 'algorithm' &&
    block.block_type !== 'code'
  ) {
    return false;
  }
  return Boolean(
    (block.source_text || block.source_caption || block.html_body || '').trim()
  );
}

function isRenderableBlock(block: TranslationBlock): boolean {
  const hasTrans = Boolean((block.translated_text || '').trim());
  const hasSrc = Boolean((block.source_text || '').trim());
  const hasImg = Boolean((block.img_url || '').trim());
  const hasHtml = Boolean((block.translated_html || block.html_body || '').trim());
  const hasCaption = Boolean((block.translated_caption || block.source_caption || '').trim());

  if (!hasTrans && !hasSrc && !hasImg && !hasHtml && !hasCaption) {
    return false;
  }

  if (block.status === 'skipped') {
    if (block.block_type === 'image') return hasImg || hasTrans || hasCaption;
    if (block.block_type === 'table') return hasHtml || hasImg || hasTrans;
    if (block.block_type === 'equation' || block.block_type === 'ref_text') {
      return hasTrans || hasSrc;
    }
    return hasTrans || hasSrc;
  }

  return true;
}

function hasActiveTextSelection(): boolean {
  const activeSel = window.getSelection();
  return Boolean(activeSel && !activeSel.isCollapsed && activeSel.toString().trim().length > 0);
}

interface TransSelectionState {
  scopeKey: string;
  text: string;
  block: TranslationBlock;
  left: number;
  top: number;
  placeBelow: boolean;
}

function TranslationSelectionPopover({
  selection,
  onAskAi,
  onDismiss,
}: {
  selection: TransSelectionState;
  onAskAi: () => void;
  onDismiss: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(selection.text);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        onDismiss();
      }, 650);
    } catch {
      onDismiss();
    }
  };

  return (
    <div
      data-trans-selection-popover
      style={{
        left: selection.left,
        top: selection.top,
        transform: selection.placeBelow
          ? 'translate(-50%, 8px)'
          : 'translate(-50%, calc(-100% - 8px))',
      }}
      onMouseDown={(e) => e.preventDefault()}
      className="absolute z-30 select-none"
    >
      <div className="ios-popover-enter inline-flex items-center gap-1 px-2 py-1.5 rounded-2xl bg-[#1C1917]/95 backdrop-blur-md text-white shadow-[0_10px_28px_rgba(0,0,0,0.28)] border border-white/15">
        <button
          type="button"
          onClick={onAskAi}
          className="ios-press h-7 px-2.5 rounded-xl hover:bg-white/15 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
        >
          <Sparkles className="w-3.5 h-3.5 text-[#FBBF24]" />
          <span>问 AI</span>
        </button>

        <div className="w-px h-4 bg-white/15" />

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="ios-press h-7 px-2.5 rounded-xl hover:bg-white/15 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-[#34D399]" />
              <span className="text-[#34D399]">已复制</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5 text-[#D6D3CD]" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}

function splitNormalizedError(message: string): { main: string; detail: string | null } {
  const trimmed = (message || '').trim();
  const match = trimmed.match(/^(.*?)（([\s\S]+)）$/);
  if (match && match[1].trim() && match[2].trim()) {
    return { main: match[1].trim(), detail: match[2].trim() };
  }
  return { main: trimmed, detail: null };
}

const TranslationBlockCard = memo(function TranslationBlockCard({
  block,
  isActive,
  isRetrying,
  isOnlyMode,
  inlineError,
  onDismissError,
  onSelect,
  onRetryBlock,
  onPreviewImage,
}: {
  block: TranslationBlock;
  isActive: boolean;
  isRetrying: boolean;
  isOnlyMode: boolean;
  inlineError?: string | null;
  onDismissError?: (blockId: string) => void;
  onSelect: (block: TranslationBlock) => void;
  onRetryBlock: (blockId: string) => void;
  onPreviewImage: (blobUrl: string, caption: string) => void;
}) {
  const [showOriginal, setShowOriginal] = useState(false);
  const [showTableImage, setShowTableImage] = useState(false);
  const [refExpanded, setRefExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [errorDetailExpanded, setErrorDetailExpanded] = useState(false);

  const parsedInlineError = useMemo(
    () => (inlineError ? splitNormalizedError(inlineError) : null),
    [inlineError]
  );

  const tableData = useMemo(
    () => (block.block_type === 'table' ? buildTableRenderData(block) : null),
    [block]
  );
  const hasTranslation = blockHasTranslation(block);
  const canTranslate = blockCanTranslate(block);
  const isBlockFailed = block.status === 'error';
  const isRetranslate = hasTranslation || isBlockFailed;

  const handleCopy = async (e: MouseEvent) => {
    e.stopPropagation();
    const text = getBlockCopyText(block);
    if (!text) return;
    try {
      await copyTextToClipboard(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // Ignore clipboard failure
    }
  };

  if (block.block_type === 'ref_text') {
    const refText = (block.source_text || block.translated_text || '').trim();
    if (!refText) return null;
    return (
      <div
        data-trans-block={block.block_id}
        data-trans-block-page={block.pdf_page}
        data-trans-block-y0={block.bbox ? block.bbox[1] : undefined}
        data-trans-block-active={isActive ? 'true' : undefined}
        onClick={() => {
        if (hasActiveTextSelection()) return;
        onSelect(block);
      }}
        className={`group/block rounded-xl border transition-colors cursor-pointer ${
          isActive
            ? 'border-[#D97706] bg-[#FFFBEB]/60 ring-2 ring-[#D97706]/15'
            : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[#D97706]/40'
        }`}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setRefExpanded((v) => !v);
            onSelect(block);
          }}
          className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-[12px] text-[var(--text-sub)] hover:text-[var(--text-main)] cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            {refExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-[#D97706]" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-[var(--text-faint)]" />
            )}
            <span>参考文献（原文保留，点击{refExpanded ? '收起' : '展开'}）</span>
          </span>
          {block.bbox && (
            <span className="text-[10.5px] font-mono text-[var(--text-faint)] opacity-0 group-hover/block:opacity-100 transition-opacity">
              定位原文
            </span>
          )}
        </button>
        {refExpanded && (
          <div className="px-3.5 pb-3 pt-1 border-t border-[var(--border-subtle)] text-[12px] leading-relaxed text-[var(--text-sub)] whitespace-pre-wrap break-words">
            {refText}
          </div>
        )}
      </div>
    );
  }

  const hasOriginalSource = Boolean(
    (block.source_text || block.source_caption || block.html_body || '').trim()
  );

  const renderTranslatedHeading = (content: string, dimmed: boolean) => {
    const level = Math.min(3, Math.max(1, block.text_level ?? 2));
    const headingClass =
      level === 1
        ? 'text-[19px] font-bold tracking-tight leading-snug text-[var(--text-main)]'
        : level === 2
          ? 'text-[16px] font-semibold tracking-tight leading-snug text-[var(--text-main)]'
          : 'text-[14.5px] font-semibold leading-snug text-[var(--text-main)]';
    const inner = (
      <MarkdownContent
        content={content}
        className="[&_p]:m-0 [&_h1]:m-0 [&_h2]:m-0 [&_h3]:m-0 [&_p]:text-inherit [&_p]:font-inherit [&_p]:leading-inherit"
      />
    );
    const cls = dimmed ? `${headingClass} opacity-75` : headingClass;
    if (level === 1) return <h1 className={cls}>{inner}</h1>;
    if (level === 2) return <h2 className={cls}>{inner}</h2>;
    return <h3 className={cls}>{inner}</h3>;
  };

  const renderTitle = () => {
    const translatedTitle = (block.translated_text || '').trim();

    if (!translatedTitle) {
      const sourceTitle = (block.source_text || '').trim();
      if (!sourceTitle) return null;
      return renderTranslatedHeading(stripLeadingHeadingHashes(sourceTitle), true);
    }

    return renderTranslatedHeading(stripLeadingHeadingHashes(translatedTitle), false);
  };

  const renderBody = () => {
    switch (block.block_type) {
      case 'title':
        return renderTitle();

      case 'equation': {
        const eq = formatEquationMarkdown(block.translated_text || block.source_text || '');
        return eq ? (
          <MarkdownContent content={eq} className="py-1" />
        ) : null;
      }

      case 'algorithm': {
        const translatedAlgo = (block.translated_text || '').trim();
        const algoContent = translatedAlgo || (block.source_text || '').trim();
        if (!algoContent) return null;
        return (
          <div className="my-1 border-y-[1.5px] border-[var(--border-strong)] bg-[var(--bg-subtle)]/55 px-4 py-3 rounded-sm overflow-x-auto">
            <MarkdownContent
              content={algoContent}
              className={`text-[13px] leading-[1.68] [&_p]:my-1.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 ${
                translatedAlgo ? 'text-[var(--text-main)]' : 'text-[var(--text-sub)] opacity-80'
              }`}
            />
          </div>
        );
      }

      case 'image': {
        const translatedCaption = (
          block.translated_caption ||
          block.translated_text ||
          ''
        ).trim();
        const hasSourceCaption = Boolean((block.source_caption || block.source_text || '').trim());
        return (
          <div className="space-y-2.5">
            {block.img_url && (
              <AuthCropImage
                variant="block"
                url={block.img_url}
                alt={translatedCaption || block.source_caption || `第 ${block.pdf_page} 页插图`}
                caption={translatedCaption || block.source_caption || `第 ${block.pdf_page} 页插图`}
                onPreview={onPreviewImage}
              />
            )}
            {translatedCaption ? (
              <MarkdownContent
                content={translatedCaption}
                className="text-[12.5px] text-[var(--text-sub)] leading-relaxed text-center"
              />
            ) : hasSourceCaption ? (
              <MarkdownContent
                content={(block.source_caption || block.source_text || '').trim()}
                className="text-[12.5px] text-[var(--text-sub)] leading-relaxed text-center opacity-80"
              />
            ) : null}
          </div>
        );
      }

      case 'table': {
        if (!tableData) return null;
        const captionStr = tableData.captionLines.join('\n').trim();
        const footnoteStr = tableData.footnoteLines.join('\n').trim();
        const hasAnyTableVisual = Boolean(
          tableData.safeTableHtml ||
            tableData.markdownTable ||
            tableData.fallbackPipeText ||
            block.img_url
        );

        return (
          <div className="space-y-2.5 pt-1">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                {captionStr ? (
                  <MarkdownContent
                    content={captionStr}
                    className="text-[12.5px] font-medium text-[var(--text-main)] leading-relaxed"
                  />
                ) : !hasTranslation && (block.source_caption || '').trim() ? (
                  <MarkdownContent
                    content={(block.source_caption || '').trim()}
                    className="text-[12.5px] font-medium text-[var(--text-sub)] leading-relaxed opacity-85"
                  />
                ) : !hasTranslation ? (
                  <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-sub)]">
                    <Table2 className="w-3.5 h-3.5 text-[#D97706]" />
                    <span>原文表格</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-sub)]">
                    <Table2 className="w-3.5 h-3.5 text-[#D97706]" />
                    <span>{block.translated_text?.trim() ? '表格译文' : '表格'}</span>
                  </span>
                )}
              </div>

              {block.img_url && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowTableImage((v) => !v);
                  }}
                  className={`ios-press h-6.5 px-2 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors ${
                    showTableImage
                      ? 'bg-[#FEF3C7] border-[#F59E0B] text-[#92400E]'
                      : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-sub)] hover:text-[var(--text-main)]'
                  }`}
                >
                  <ImageIcon className="w-3 h-3" />
                  <span>{showTableImage ? '看译文表' : '看原表图'}</span>
                </button>
              )}
            </div>

            {showTableImage && block.img_url ? (
              <AuthCropImage
                variant="block"
                url={block.img_url}
                alt={captionStr || block.source_caption || `第 ${block.pdf_page} 页表格原图`}
                caption={captionStr || block.source_caption || `第 ${block.pdf_page} 页表格原图`}
                onPreview={onPreviewImage}
              />
            ) : tableData.safeTableHtml ? (
              <div
                className="translation-table-wrap"
                dangerouslySetInnerHTML={{ __html: tableData.safeTableHtml }}
              />
            ) : tableData.markdownTable ? (
              <MarkdownContent content={tableData.markdownTable} />
            ) : tableData.fallbackPipeText ? (
              <div className="px-3 py-2 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[12.5px] text-[var(--text-main)] leading-relaxed whitespace-pre-line">
                {tableData.fallbackPipeText}
              </div>
            ) : tableData.originalTableHtml ? (
              <div
                className="translation-table-wrap"
                dangerouslySetInnerHTML={{ __html: tableData.originalTableHtml }}
              />
            ) : block.img_url ? (
              <AuthCropImage
                variant="block"
                url={block.img_url}
                alt={captionStr || block.source_caption || `第 ${block.pdf_page} 页表格`}
                caption={captionStr || block.source_caption || `第 ${block.pdf_page} 页表格`}
                onPreview={onPreviewImage}
              />
            ) : !hasTranslation && (block.source_text || '').trim() ? (
              <MarkdownContent
                content={(block.source_text || '').trim()}
                className="px-3 py-2 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[12.5px] text-[var(--text-sub)] leading-relaxed opacity-85"
              />
            ) : !hasAnyTableVisual ? null : null}

            {footnoteStr && !showTableImage && (
              <MarkdownContent
                content={footnoteStr}
                className="text-[11.5px] text-[var(--text-sub)] leading-relaxed"
              />
            )}
          </div>
        );
      }

      case 'page_footnote': {
        const translatedNote = (block.translated_text || '').trim();
        const noteText = translatedNote || (block.source_text || '').trim();
        if (!noteText) return null;
        return (
          <div className="mt-1 pt-2 border-t border-[var(--border-subtle)] flex items-start gap-2">
            <span className="mt-0.5 px-1.5 py-0.2 rounded bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-faint)] shrink-0 leading-4">
              脚注
            </span>
            <MarkdownContent
              content={noteText}
              className={`min-w-0 flex-1 text-[12px] leading-[1.6] text-[var(--text-sub)] [&_p]:m-0 ${
                translatedNote ? '' : 'opacity-80'
              }`}
            />
          </div>
        );
      }

      default: {
        const translatedBody = (block.translated_text || '').trim();
        if (!translatedBody) {
          const sourceBody = (block.source_text || '').trim();
          if (!sourceBody) return null;
          return (
            <MarkdownContent
              content={sourceBody}
              className="text-[13.5px] leading-[1.72] text-[var(--text-sub)] opacity-85"
            />
          );
        }
        return (
          <MarkdownContent
            content={translatedBody}
            className="text-[14px] leading-[1.72]"
          />
        );
      }
    }
  };

  const originalComparisonText = (
    block.source_text ||
    block.source_caption ||
    block.html_body ||
    ''
  ).trim();
  const originalTableCompareHtml =
    block.block_type === 'table' && block.html_body?.trim()
      ? formatSanitizedTableHtml(block.html_body)
      : looksLikeHtmlTable(originalComparisonText)
        ? formatSanitizedTableHtml(originalComparisonText)
        : '';

  return (
    <div
      data-trans-block={block.block_id}
      data-trans-block-page={block.pdf_page}
      data-trans-block-y0={block.bbox ? block.bbox[1] : undefined}
      data-trans-block-active={isActive ? 'true' : undefined}
      onClick={() => {
        if (hasActiveTextSelection()) return;
        onSelect(block);
      }}
      className={`group/block relative rounded-xl px-3 -mx-3 transition-all cursor-pointer ${
        isOnlyMode ? 'py-1.5' : 'py-2'
      } ${
        isActive
          ? 'bg-[#FFFBEB]/75 ring-1 ring-[#D97706]/55 shadow-[0_2px_10px_rgba(217,119,6,0.08)]'
          : isOnlyMode
            ? 'hover:bg-[var(--bg-subtle)]/55'
            : 'hover:bg-[var(--bg-subtle)]/85'
      }`}
    >
      {/* Floating Hover Action Toolbar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute -top-3.5 right-2 z-10 flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-xs transition-opacity duration-150 ${
          isRetrying || showOriginal || isActive || isBlockFailed
            ? 'opacity-100'
            : 'opacity-0 group-hover/block:opacity-100 focus-within:opacity-100'
        }`}
      >
        {hasTranslation && hasOriginalSource && (
          <button
            type="button"
            onClick={() => setShowOriginal((v) => !v)}
            title={showOriginal ? '收起原文对比' : '展开原文对比'}
            className={`h-5.5 px-1.5 rounded-full text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
              showOriginal
                ? 'bg-[#FEF3C7] text-[#92400E]'
                : 'text-[var(--text-sub)] hover:text-[var(--text-main)] hover:bg-[var(--bg-muted)]'
            }`}
          >
            <Languages className="w-3 h-3" />
            <span>{showOriginal ? '收起原文' : '原文对比'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={(e) => void handleCopy(e)}
          title={hasTranslation ? '复制本段译文' : '复制原文'}
          className="h-5.5 px-1.5 rounded-full text-[10.5px] font-medium text-[var(--text-sub)] hover:text-[var(--text-main)] hover:bg-[var(--bg-muted)] inline-flex items-center gap-1 cursor-pointer transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-[#2E9E5B]" />
              <span className="text-[#2E9E5B]">已复制</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>复制</span>
            </>
          )}
        </button>

        {canTranslate && (
          <button
            type="button"
            disabled={isRetrying}
            onClick={() => onRetryBlock(block.block_id)}
            aria-label={isRetranslate ? '重新翻译本块' : '翻译本段'}
            title={isRetranslate ? '重新翻译本块' : '翻译本段'}
            className="h-5.5 px-1.5 rounded-full text-[10.5px] font-medium text-[var(--text-sub)] hover:text-[#B45309] hover:bg-[#FFFBEB] disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed transition-colors"
          >
            {isRetranslate ? (
              <RotateCcw
                className={`w-3 h-3 ${isRetrying ? 'animate-spin text-[#D97706]' : ''}`}
              />
            ) : (
              <Sparkles
                className={`w-3 h-3 ${isRetrying ? 'animate-pulse text-[#D97706]' : 'text-[#D97706]'}`}
              />
            )}
            <span>
              {isRetrying
                ? isRetranslate
                  ? '重译中'
                  : '翻译中'
                : isRetranslate
                  ? '重译'
                  : '翻译'}
            </span>
          </button>
        )}
      </div>

      {/* Block main content */}
      {renderBody()}

      {/* Expandable original comparison */}
      {showOriginal && originalComparisonText && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-2.5 px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[12.5px] leading-relaxed text-[var(--text-sub)] cursor-text space-y-2"
        >
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
            原文对照
          </div>
          {originalTableCompareHtml ? (
            <div
              className="translation-table-wrap opacity-90"
              dangerouslySetInnerHTML={{ __html: originalTableCompareHtml }}
            />
          ) : block.block_type === 'equation' ? (
            <MarkdownContent
              content={formatEquationMarkdown(originalComparisonText)}
              className="text-[12.5px] leading-relaxed text-[var(--text-sub)] overflow-x-auto"
            />
          ) : (
            <MarkdownContent
              content={originalComparisonText}
              className="text-[12.5px] leading-relaxed text-[var(--text-sub)]"
            />
          )}
        </div>
      )}

      {parsedInlineError ? (
        <div
          role="alert"
          onClick={(e) => e.stopPropagation()}
          className="mt-2 rounded-xl border border-[var(--danger-tint-border)] bg-[var(--danger-tint-bg)] px-3 py-2 text-[12px] text-[var(--danger-tint-text)] cursor-default"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 text-[var(--danger-accent)] shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 leading-snug">
                <span>{parsedInlineError.main}</span>
                {parsedInlineError.detail && (
                  <button
                    type="button"
                    onClick={() => setErrorDetailExpanded((v) => !v)}
                    className="text-[11px] font-medium underline decoration-dotted underline-offset-2 opacity-85 hover:opacity-100 cursor-pointer"
                  >
                    {errorDetailExpanded ? '收起详情' : '查看详情'}
                  </button>
                )}
              </div>
              {errorDetailExpanded && parsedInlineError.detail && (
                <div className="rounded-lg border border-[var(--danger-tint-border)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-mono leading-relaxed text-[var(--text-sub)] break-all">
                  {parsedInlineError.detail}
                </div>
              )}
            </div>
            {onDismissError && (
              <button
                type="button"
                aria-label="关闭错误提示"
                onClick={() => {
                  setErrorDetailExpanded(false);
                  onDismissError(block.block_id);
                }}
                className="p-0.5 rounded-md opacity-70 hover:opacity-100 hover:bg-[var(--danger-tint-bg-strong)] cursor-pointer transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      ) : (
        block.error &&
        block.block_type !== 'table' && (
          <div className="mt-1.5 text-[11.5px] text-[var(--danger-tint-text)] flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5 text-[var(--danger-accent)] shrink-0" />
            <span>{block.error}</span>
          </div>
        )
      )}
    </div>
  );
});

function PageSkeleton({ translating }: { translating: boolean }) {
  return (
    <div className="space-y-3 py-2">
      <div className="flex items-center gap-2 text-[12px] text-[var(--text-sub)]">
        {translating ? (
          <>
            <Loader2 className="w-3.5 h-3.5 text-[#D97706] animate-spin shrink-0" />
            <span>正在结合术语表翻译本页结构化内容…</span>
          </>
        ) : (
          <span className="text-[var(--text-faint)]">暂无可展示内容</span>
        )}
      </div>
      <div className="space-y-2.5 animate-pulse">
        <div className="h-4 w-2/5 rounded-md bg-[var(--bg-muted)]" />
        <div className="h-3 w-full rounded bg-[var(--bg-muted)]" />
        <div className="h-3 w-11/12 rounded bg-[var(--bg-muted)]" />
        <div className="h-3 w-4/5 rounded bg-[var(--bg-muted)]" />
      </div>
    </div>
  );
}

const PANE_TOP_MARGIN_RATIO = 0.12;

function scrollPaneToPage(container: HTMLElement, pdfPage: number, smooth = true) {
  const target = container.querySelector<HTMLElement>(
    `[data-trans-page="${Number(pdfPage)}"]`
  );
  if (!target) return;
  const offsetTop = target.offsetTop - 16;
  container.scrollTo({
    top: Math.max(0, offsetTop),
    behavior: smooth ? 'smooth' : 'auto',
  });
}

function scrollPaneToBlock(
  container: HTMLElement,
  pdfPage: number,
  blockId?: string | null,
  bbox?: BBox | null,
  smooth = true
) {
  const pageEl = container.querySelector<HTMLElement>(
    `[data-trans-page="${Number(pdfPage)}"]`
  );
  const containerRect = container.getBoundingClientRect();
  const margin = Math.max(24, Math.round(container.clientHeight * PANE_TOP_MARGIN_RATIO));

  if (blockId) {
    const scope = pageEl ?? container;
    const blocks = scope.querySelectorAll<HTMLElement>('[data-trans-block]');
    for (const el of Array.from(blocks)) {
      if (el.getAttribute('data-trans-block') !== blockId) continue;
      const rect = el.getBoundingClientRect();
      const top = container.scrollTop + (rect.top - containerRect.top) - margin;
      container.scrollTo({
        top: Math.max(0, top),
        behavior: smooth ? 'smooth' : 'auto',
      });
      return;
    }
  }

  if (pageEl && bbox && bbox.length === 4) {
    const pageRect = pageEl.getBoundingClientRect();
    const pageTop = container.scrollTop + (pageRect.top - containerRect.top);
    const top = pageTop + pageEl.offsetHeight * (bbox[1] / 1000) - margin;
    container.scrollTo({
      top: Math.max(0, top),
      behavior: smooth ? 'smooth' : 'auto',
    });
    return;
  }

  scrollPaneToPage(container, pdfPage, smooth);
}

export const PaperTranslationPane = forwardRef<
  PaperTranslationPaneHandle,
  PaperTranslationPaneProps
>(function PaperTranslationPane(
  {
    paperId,
    paperParseStatus,
    paperIngestStatus,
    aiConfig,
    aiConfigLoaded = false,
    enablingAi = false,
    viewMode,
    isFitWidth = true,
    scale = 1.25,
    transFontScale: customTransFontScale,
    onSetTransFontScale,
    onTransFontZoomIn,
    onTransFontZoomOut,
    onResetTransFontScale,
    totalPages,
    currentPage,
    translation,
    loadingInitial = false,
    loadError = null,
    isFullTranslating,
    retryingBlockIds,
    blockErrors,
    rateLimitNotice,
    onDismissBlockError,
    activeBlockId,
    syncScroll,
    onToggleSyncScroll,
    onCurrentPageChange,
    onViewportAnchorChange,
    onUserScrollIntent,
    onTranslateFull,
    onStopFull,
    onRetryBlock,
    onSelectBlock,
    onClearActiveBlock,
    onAskTextSelection,
    onEnablePaperAi,
    onOpenAiSettings,
    onReuploadPaper,
    onPreviewImage,
  },
  ref
) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentInnerRef = useRef<HTMLDivElement | null>(null);
  const lastReportedAnchorRef = useRef<ViewportAnchor | null>(null);
  const fontMenuRef = useRef<HTMLDivElement | null>(null);
  const lastWheelZoomTsRef = useRef<number>(0);
  const [fontMenuOpen, setFontMenuOpen] = useState(false);
  const [transSelection, setTransSelection] = useState<TransSelectionState | null>(null);
  const selectionScopeKey = `${paperId ?? ''}:${viewMode}`;
  const activeTransSelection =
    transSelection && transSelection.scopeKey === selectionScopeKey ? transSelection : null;
  const onSelectBlockRef = useRef(onSelectBlock);
  const onRetryBlockRef = useRef(onRetryBlock);
  const onPreviewImageRef = useRef(onPreviewImage);
  const onDismissBlockErrorRef = useRef(onDismissBlockError);
  onSelectBlockRef.current = onSelectBlock;
  onRetryBlockRef.current = onRetryBlock;
  onPreviewImageRef.current = onPreviewImage;
  useEffect(() => {
    onDismissBlockErrorRef.current = onDismissBlockError;
  }, [onDismissBlockError]);

  const clearTransSelection = useCallback((clearNative = false) => {
    setTransSelection(null);
    if (clearNative) {
      window.getSelection()?.removeAllRanges();
    }
  }, []);

  useEffect(() => {
    lastReportedAnchorRef.current = null;
  }, [paperId]);

  useEffect(() => {
    if (!fontMenuOpen) return;
    const onMouseDown = (ev: globalThis.MouseEvent) => {
      if (fontMenuRef.current && ev.target instanceof Node && !fontMenuRef.current.contains(ev.target)) {
        setFontMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setFontMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [fontMenuOpen]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !onTransFontZoomIn || !onTransFontZoomOut) return;
    // 原生非被动监听，避免浏览器把右栏内 Ctrl/Cmd+滚轮（及触控板捏合）当作整页缩放
    const onWheelZoom = (ev: WheelEvent) => {
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      if (Math.abs(ev.deltaY) < 4) return;
      const now = performance.now();
      if (now - lastWheelZoomTsRef.current < 120) return;
      lastWheelZoomTsRef.current = now;
      if (ev.deltaY < 0) {
        onTransFontZoomIn();
      } else {
        onTransFontZoomOut();
      }
    };
    container.addEventListener('wheel', onWheelZoom, { passive: false });
    return () => container.removeEventListener('wheel', onWheelZoom);
  }, [onTransFontZoomIn, onTransFontZoomOut]);

  useEffect(() => {
    if (!activeTransSelection) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setTransSelection(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTransSelection]);

  const stableSelectBlock = useCallback(
    (block: TranslationBlock) => onSelectBlockRef.current(block),
    []
  );
  const stableRetryBlock = useCallback(
    (blockId: string) => onRetryBlockRef.current(blockId),
    []
  );
  const stablePreviewImage = useCallback(
    (blobUrl: string, caption: string) => onPreviewImageRef.current(blobUrl, caption),
    []
  );
  const stableDismissBlockError = useCallback(
    (blockId: string) => onDismissBlockErrorRef.current?.(blockId),
    []
  );

  useImperativeHandle(
    ref,
    () => ({
      scrollToPage: (pdfPage: number, smooth = true) => {
        const container = scrollRef.current;
        if (!container) return;
        scrollPaneToPage(container, pdfPage, smooth);
      },
      scrollToBlock: (
        pdfPage: number,
        blockId?: string | null,
        bbox?: BBox | null,
        smooth = true
      ) => {
        const container = scrollRef.current;
        if (!container) return;
        scrollPaneToBlock(container, pdfPage, blockId, bbox, smooth);
      },
    }),
    []
  );

  const blockByIdMap = useMemo(() => {
    const map = new Map<string, TranslationBlock>();
    for (const p of translation?.pages ?? []) {
      for (const b of p.blocks ?? []) {
        map.set(b.block_id, b);
      }
    }
    return map;
  }, [translation?.pages]);

  // 记录内容被 MinerU 合并进上一页跨页段落的续页，避免误显示“暂无可展示内容”
  const mergedFromPrevPageMap = useMemo(() => {
    const map = new Map<number, TranslationBlock>();
    for (const p of translation?.pages ?? []) {
      for (const b of p.blocks ?? []) {
        for (const r of b.source_regions ?? []) {
          if (r.pdf_page > b.pdf_page && !map.has(r.pdf_page)) {
            map.set(r.pdf_page, b);
          }
        }
      }
    }
    return map;
  }, [translation?.pages]);

  const handlePaneMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setTransSelection(null);
      return;
    }
    const text = sel.toString().trim();
    if (!text) {
      setTransSelection(null);
      return;
    }
    const sectionEl = sectionRef.current;
    if (!sectionEl) return;

    const toElement = (node: Node): Element | null =>
      node instanceof Element ? node : node.parentElement;

    const range = sel.getRangeAt(0);
    const startEl = toElement(range.startContainer);
    const endEl = toElement(range.endContainer);
    if (!startEl || !endEl) {
      setTransSelection(null);
      return;
    }
    if (
      startEl.closest('button, input, textarea, [data-trans-selection-popover]') ||
      endEl.closest('button, input, textarea, [data-trans-selection-popover]')
    ) {
      setTransSelection(null);
      return;
    }

    const startBlockEl = startEl.closest<HTMLElement>('[data-trans-block]');
    const endBlockEl = endEl.closest<HTMLElement>('[data-trans-block]');
    if (!startBlockEl || !endBlockEl || !sectionEl.contains(startBlockEl)) {
      setTransSelection(null);
      return;
    }

    const blockId = startBlockEl.getAttribute('data-trans-block');
    const block = blockId ? blockByIdMap.get(blockId) : undefined;
    if (!block) {
      setTransSelection(null);
      return;
    }

    const rangeRect = range.getBoundingClientRect();
    if (rangeRect.width <= 0 && rangeRect.height <= 0) {
      setTransSelection(null);
      return;
    }

    const sectionRect = sectionEl.getBoundingClientRect();
    const halfPopoverPad = 96;
    const rawCenterX = rangeRect.left + rangeRect.width / 2 - sectionRect.left;
    const left = Math.min(
      Math.max(halfPopoverPad, rawCenterX),
      Math.max(halfPopoverPad, sectionRect.width - halfPopoverPad)
    );
    const relTop = rangeRect.top - sectionRect.top;
    const placeBelow = relTop < 56;
    const top = placeBelow ? rangeRect.bottom - sectionRect.top : relTop;

    setTransSelection({ scopeKey: selectionScopeKey, text, block, left, top, placeBelow });
  };

  const handlePaneClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!activeBlockId || !onClearActiveBlock) return;
    if (hasActiveTextSelection()) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (
      target.closest(
        '[data-trans-block], [data-trans-selection-popover], button, a, input, textarea, select, [role="button"]'
      )
    ) {
      return;
    }
    onClearActiveBlock();
  };

  const handlePaneScroll = () => {
    if (activeTransSelection) {
      setTransSelection(null);
    }
    if (viewMode !== 'only') return;
    const container = scrollRef.current;
    if (!container) return;
    const cards = container.querySelectorAll<HTMLElement>('[data-trans-page]');
    if (!cards.length) return;

    const containerRect = container.getBoundingClientRect();
    const viewTop = containerRect.top;
    const viewBottom = viewTop + container.clientHeight;
    let bestPage = 1;
    let bestOverlap = -1;
    let bestCard: HTMLElement | null = null;

    for (const card of Array.from(cards)) {
      const pageNum = Number(card.getAttribute('data-trans-page'));
      if (!Number.isFinite(pageNum)) continue;
      const rect = card.getBoundingClientRect();
      const top = rect.top;
      const bottom = rect.bottom;
      const overlap = Math.min(viewBottom, bottom) - Math.max(viewTop, top);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestPage = pageNum;
        bestCard = card;
      }
    }

    if (bestOverlap > 0) {
      onCurrentPageChange?.(bestPage);
    }

    if (!onViewportAnchorChange) return;

    const probeY = viewTop + container.clientHeight * 0.18;
    const blockEls = container.querySelectorAll<HTMLElement>('[data-trans-block]');
    let anchorBlock: HTMLElement | null = null;
    for (const el of Array.from(blockEls)) {
      const rect = el.getBoundingClientRect();
      if (rect.top <= probeY) {
        anchorBlock = el;
      } else {
        break;
      }
    }

    let anchorPage = bestPage;
    let yNorm = 0;
    if (anchorBlock) {
      const pageAttr = Number(anchorBlock.getAttribute('data-trans-block-page'));
      if (Number.isFinite(pageAttr) && pageAttr > 0) {
        anchorPage = pageAttr;
      }
      const y0Attr = anchorBlock.getAttribute('data-trans-block-y0');
      const y0 = y0Attr !== null && y0Attr !== '' ? Number(y0Attr) : NaN;
      if (Number.isFinite(y0)) {
        yNorm = Math.min(1000, Math.max(0, y0));
      } else {
        const blockPage = anchorBlock.closest<HTMLElement>('[data-trans-page]');
        if (blockPage) {
          const pageRect = blockPage.getBoundingClientRect();
          yNorm =
            pageRect.height > 0
              ? ((probeY - pageRect.top) / pageRect.height) * 1000
              : 0;
        }
      }
    } else if (bestCard) {
      const pageRect = bestCard.getBoundingClientRect();
      yNorm =
        pageRect.height > 0
          ? ((probeY - pageRect.top) / pageRect.height) * 1000
          : 0;
    }

    const nextAnchor: ViewportAnchor = {
      page: anchorPage,
      yNorm: Math.round(Math.min(1000, Math.max(0, yNorm))),
    };
    const lastAnchor = lastReportedAnchorRef.current;
    if (
      !lastAnchor ||
      lastAnchor.page !== nextAnchor.page ||
      Math.abs(lastAnchor.yNorm - nextAnchor.yNorm) >= 15
    ) {
      lastReportedAnchorRef.current = nextAnchor;
      onViewportAnchorChange(nextAnchor);
    }
  };

  const normalizedParseStatus = (
    paperIngestStatus?.parseStatus ??
    paperParseStatus ??
    'READY'
  ).toUpperCase();
  const isReady = normalizedParseStatus === 'READY';
  const isIngesting =
    normalizedParseStatus === 'PROCESSING' || normalizedParseStatus === 'PENDING';
  const isFailed = normalizedParseStatus === 'FAILED';
  const ingestPct = Math.min(100, Math.max(0, Math.round(paperIngestStatus?.progress ?? 8)));
  const llmConfigured = aiConfigLoaded ? Boolean(aiConfig?.llm_configured) : true;

  const pageMap = useMemo(() => {
    const map = new Map<number, TranslationPage>();
    for (const p of translation?.pages ?? []) {
      map.set(p.pdf_page, p);
    }
    return map;
  }, [translation?.pages]);

  const maxKnownPage = useMemo(() => {
    let maxP = Math.max(totalPages, translation?.total_pages ?? 0);
    for (const p of pageMap.keys()) {
      if (p > maxP) maxP = p;
    }
    return maxP;
  }, [totalPages, translation?.total_pages, pageMap]);

  const pageNumbers = useMemo(
    () => (maxKnownPage > 0 ? Array.from({ length: maxKnownPage }, (_, idx) => idx + 1) : []),
    [maxKnownPage]
  );

  const translatedPageCount = useMemo(() => {
    let count = 0;
    for (const p of pageMap.values()) {
      if (getEffectivePageStatus(p) === 'done') count += 1;
    }
    return Math.max(count, translation?.translated_pages ?? 0);
  }, [pageMap, translation?.translated_pages]);

  const effectiveTotalPages = Math.max(maxKnownPage, translatedPageCount);
  const progressPct =
    effectiveTotalPages > 0
      ? Math.min(100, Math.round((translatedPageCount / effectiveTotalPages) * 100))
      : 0;
  const allPagesDone =
    effectiveTotalPages > 0 &&
    translatedPageCount >= effectiveTotalPages &&
    Array.from(pageMap.values()).every((p) => getEffectivePageStatus(p) !== 'error');

  // 中英对照与纯译文统一使用独立字号缩放（与左侧 PDF scale / 适配宽度彻底解耦）
  const transFontScale =
    customTransFontScale !== undefined
      ? customTransFontScale
      : Math.max(0.86, Math.min(1.38, Number((scale / 1.25).toFixed(2))));

  return (
    <section
      ref={sectionRef}
      aria-label="全文译文阅读区"
      onMouseDown={(e) => {
        if (
          activeTransSelection &&
          !(e.target instanceof HTMLElement && e.target.closest('[data-trans-selection-popover]'))
        ) {
          setTransSelection(null);
        }
      }}
      className={`relative flex-1 min-w-0 flex flex-col min-h-0 bg-[var(--bg-paper)] overflow-hidden ${
        viewMode === 'split' ? 'border-l border-[var(--border-subtle)]' : ''
      }`}
    >
      {/* Lightweight Translation Text Selection Popover (A14) */}
      {activeTransSelection && (
        <TranslationSelectionPopover
          selection={activeTransSelection}
          onAskAi={() => {
            const { block, text } = activeTransSelection;
            clearTransSelection(true);
            onAskTextSelection?.({
              pdf_page: block.pdf_page,
              bbox: block.bbox ?? [0, 0, 1000, 1000],
              selected_text: text,
            });
          }}
          onDismiss={() => clearTransSelection(true)}
        />
      )}

      {/* Main Scrollable Container (Top Bar scrolls naturally with content) */}
      <div
        ref={scrollRef}
        onScroll={handlePaneScroll}
        onClick={handlePaneClick}
        onMouseUp={handlePaneMouseUp}
        onWheel={onUserScrollIntent}
        onTouchStart={onUserScrollIntent}
        onPointerDown={onUserScrollIntent}
        onKeyDown={(e) => {
          if (
            e.key === 'ArrowUp' ||
            e.key === 'ArrowDown' ||
            e.key === 'PageUp' ||
            e.key === 'PageDown' ||
            e.key === 'Home' ||
            e.key === 'End' ||
            e.key === ' '
          ) {
            onUserScrollIntent?.();
          }
        }}
        style={{ '--trans-font-scale': String(transFontScale) } as CSSProperties}
        className="translation-reading-body flex-1 overflow-y-auto overflow-x-hidden bg-[var(--bg-canvas)]"
      >
        {/* Translation Pane Top Bar (non-sticky) */}
        <div className="min-h-11 py-1.5 px-3 sm:px-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-main)] shrink-0">
            <Languages className="w-4 h-4 text-[#D97706]" />
            <span>{viewMode === 'only' ? '全文中文阅读' : '中文对照译文'}</span>
          </div>

          {isReady && effectiveTotalPages > 0 && (
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[11.5px] font-mono tabular-nums text-[var(--text-sub)] whitespace-nowrap">
                已译 {translatedPageCount} / {effectiveTotalPages} 页
              </span>
              <div
                className="hidden sm:block w-20 h-1.5 rounded-full bg-[var(--segment-bg)] overflow-hidden shrink-0"
                title={`翻译进度 ${progressPct}%`}
              >
                <div
                  style={{ width: `${progressPct}%` }}
                  className="h-full rounded-full bg-gradient-to-r from-[#D97706] to-[#F59E0B] transition-all duration-300"
                />
              </div>
              {rateLimitNotice && (
                <span
                  role="status"
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-[var(--amber-tint-border)] bg-[var(--amber-tint-bg)] text-[11px] font-medium text-[var(--amber-ink)] whitespace-nowrap"
                >
                  <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  <span>{rateLimitNotice}</span>
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
          {/* Split-mode Independent Font Zoom Control */}
          {viewMode === 'split' && onSetTransFontScale && onTransFontZoomIn && onTransFontZoomOut && (
            <div
              className="inline-flex items-center h-7.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-0.5 shrink-0"
              role="group"
              aria-label="右侧译文字号缩放"
            >
              <button
                type="button"
                onClick={onTransFontZoomOut}
                disabled={transFontScale <= MIN_TRANS_FONT_SCALE + 0.005}
                title="缩小译文字号（支持在右栏内 Ctrl+滚轮）"
                aria-label="缩小译文字号"
                className="h-6.5 w-6.5 rounded-lg hover:bg-[var(--bg-surface)] disabled:opacity-35 text-[var(--text-main)] inline-flex items-center justify-center cursor-pointer disabled:cursor-default transition-colors"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>

              <div ref={fontMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setFontMenuOpen((v) => !v)}
                  title={`当前译文字号 ${Math.round(transFontScale * 100)}%，点击选择预设或恢复默认`}
                  aria-label={`当前译文字号 ${Math.round(transFontScale * 100)}%，选择字号`}
                  aria-haspopup="menu"
                  aria-expanded={fontMenuOpen}
                  className="h-6.5 px-1.5 rounded-lg hover:bg-[var(--bg-surface)] text-[11.5px] font-mono tabular-nums text-[var(--text-sub)] hover:text-[var(--text-main)] min-w-[52px] inline-flex items-center justify-center gap-0.5 cursor-pointer transition-colors"
                >
                  <span>{Math.round(transFontScale * 100)}%</span>
                  <ChevronDown className="w-3 h-3 opacity-60" />
                </button>

                {fontMenuOpen && (
                  <div
                    role="menu"
                    className="ios-popover-enter absolute right-0 top-8.5 z-40 w-[132px] p-1.5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[0_12px_30px_rgba(31,35,40,0.14)] space-y-0.5"
                  >
                    {TRANS_FONT_SCALE_STEPS.map((preset) => {
                      const active = Math.abs(transFontScale - preset) < 0.02;
                      return (
                        <button
                          key={preset}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setFontMenuOpen(false);
                            onSetTransFontScale(preset);
                          }}
                          className={`w-full px-2.5 py-1.5 rounded-xl text-[12px] font-mono tabular-nums text-left flex items-center justify-between cursor-pointer transition-colors ${
                            active
                              ? 'bg-[var(--amber-tint-bg)] text-[var(--amber-ink)] font-semibold'
                              : 'text-[var(--text-main)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span>{Math.round(preset * 100)}%</span>
                          {active && <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />}
                        </button>
                      );
                    })}
                    <div className="my-1 h-px bg-[var(--border-subtle)]" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setFontMenuOpen(false);
                        if (onResetTransFontScale) {
                          onResetTransFontScale();
                        } else {
                          onSetTransFontScale(DEFAULT_TRANS_FONT_SCALE);
                        }
                      }}
                      className="w-full px-2.5 py-1.5 rounded-xl text-[12px] text-left inline-flex items-center justify-between text-[var(--text-main)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                    >
                      <span>默认 ({Math.round(DEFAULT_TRANS_FONT_SCALE * 100)}%)</span>
                      {Math.abs(transFontScale - DEFAULT_TRANS_FONT_SCALE) < 0.02 && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />
                      )}
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={onTransFontZoomIn}
                disabled={transFontScale >= MAX_TRANS_FONT_SCALE - 0.005}
                title="放大译文字号（支持在右栏内 Ctrl+滚轮）"
                aria-label="放大译文字号"
                className="h-6.5 w-6.5 rounded-lg hover:bg-[var(--bg-surface)] disabled:opacity-35 text-[var(--text-main)] inline-flex items-center justify-center cursor-pointer disabled:cursor-default transition-colors"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Sync Scroll Switch */}
          {viewMode === 'split' && (
            <button
              type="button"
              role="switch"
              aria-checked={syncScroll}
              onClick={onToggleSyncScroll}
              title={syncScroll ? '点击关闭左右同步滚动' : '点击开启左右同步滚动'}
              className={`ios-press h-7.5 px-2.5 rounded-xl border text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                syncScroll
                  ? 'bg-[#FFFBEB] border-[#F59E0B]/60 text-[#B45309]'
                  : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-sub)] hover:text-[var(--text-main)]'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">同步滚动</span>
              <span
                className={`w-6 h-3.5 rounded-full p-0.5 transition-colors inline-flex items-center ${
                  syncScroll ? 'bg-[#D97706]' : 'bg-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`w-2.5 h-2.5 rounded-full bg-white shadow-xs transition-transform ${
                    syncScroll ? 'translate-x-2.5' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          )}

          {/* Full Translate / Stop Button */}
          {isReady && (
            isFullTranslating ? (
              <button
                type="button"
                onClick={onStopFull}
                className="ios-press h-7.5 px-2.5 rounded-xl border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!paperId || allPagesDone}
                onClick={onTranslateFull}
                title={allPagesDone ? '全篇已翻译完成' : '一键按页顺序翻译整篇论文'}
                className={`ios-press h-7.5 px-2.5 rounded-xl text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:cursor-default transition-colors ${
                  allPagesDone
                    ? 'border border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
                    : 'bg-[#D97706] hover:bg-[#B45309] text-white shadow-xs disabled:opacity-50'
                }`}
              >
                {allPagesDone ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>全篇已译</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>一键翻全篇</span>
                  </>
                )}
              </button>
            )
          )}
        </div>
      </div>

      {/* Main Content Body */}
      <div
        className={
          viewMode === 'only' ? 'px-4 sm:px-7 py-6' : 'px-2.5 sm:px-3.5 py-4'
        }
      >
        {!paperId ? (
          <div className="max-w-[520px] mx-auto mt-10 ios-card p-6 text-center text-[13px] text-[var(--text-sub)]">
            请先从书架选择一篇论文以开启全文翻译。
          </div>
        ) : !isReady ? (
          <div className="max-w-[460px] mx-auto mt-10 ios-card p-6 space-y-4 border-[#FDE68A]">
            {isIngesting ? (
              <>
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#D97706] shrink-0">
                    <Loader2 className="w-4.5 h-4.5 animate-spin" />
                  </div>
                  <div className="space-y-1 flex-1 min-w-0">
                    <h3 className="text-[14px] font-semibold text-[var(--text-main)]">
                      正在进行 AI 版面解析…
                    </h3>
                    <p className="text-[12.5px] text-[var(--text-sub)] leading-relaxed">
                      MinerU 正在提取正文段落、公式与图表位置，解析完成后即可直接开启全文对照翻译。
                    </p>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px] font-mono tabular-nums text-[var(--text-sub)]">
                    <span>解析进度</span>
                    <span className="text-[#B45309] font-semibold">{ingestPct}%</span>
                  </div>
                  <div className="h-2 rounded-full bg-[var(--segment-bg)] overflow-hidden">
                    <div
                      style={{ width: `${ingestPct}%` }}
                      className="h-full rounded-full bg-gradient-to-r from-[#D97706] to-[#F59E0B] transition-all duration-300"
                    />
                  </div>
                </div>
              </>
            ) : isFailed ? (
              <>
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[#FEF2F2] border border-[#FECACA] flex items-center justify-center text-[#DC2626] shrink-0">
                    <AlertCircle className="w-4.5 h-4.5" />
                  </div>
                  <div className="space-y-1 flex-1 min-w-0">
                    <h3 className="text-[14px] font-semibold text-[var(--text-main)]">
                      AI 解析失败，暂无法进行结构化翻译
                    </h3>
                    <p className="text-[12.5px] text-[var(--text-sub)] leading-relaxed">
                      {paperIngestStatus?.errorMessage || '请重试开启 AI 解析或重新上传该论文。'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={enablingAi}
                    onClick={onEnablePaperAi}
                    className="ios-press flex-1 h-9 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-55 text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {enablingAi ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>重试 AI 解析</span>
                  </button>
                  {onReuploadPaper && (
                    <button
                      type="button"
                      onClick={onReuploadPaper}
                      className="ios-press h-9 px-3.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-main)] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileUp className="w-3.5 h-3.5" />
                      <span>重新上传</span>
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#D97706] shrink-0">
                    <Sparkles className="w-4.5 h-4.5" />
                  </div>
                  <div className="space-y-1 flex-1 min-w-0">
                    <h3 className="text-[14px] font-semibold text-[var(--text-main)]">
                      请先开启 AI 解析以使用全文翻译
                    </h3>
                    <p className="text-[12.5px] text-[var(--text-sub)] leading-relaxed">
                      基于 MinerU 结构化块识别正文、公式、图表与参考文献，自动生成高保真中英对照排版并支持双向点击定位。
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={enablingAi}
                  onClick={onEnablePaperAi}
                  className="ios-press w-full h-9.5 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-55 text-white text-[13px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                >
                  {enablingAi ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>{enablingAi ? '正在启动 AI 解析…' : '开启 AI 解析'}</span>
                </button>
              </>
            )}
          </div>
        ) : (
          <div
            ref={contentInnerRef}
            style={
              viewMode === 'only'
                ? { maxWidth: isFitWidth ? '100%' : '820px' }
                : undefined
            }
            className={
              viewMode === 'only'
                ? 'translation-content-inner w-full mx-auto space-y-4 transition-[max-width] duration-[260ms] ease-[var(--ease-smooth)] motion-reduce:transition-none'
                : 'translation-content-inner w-full space-y-4'
            }
          >
            {!llmConfigured && (
              <div className="ios-card p-3.5 border-[#FDE68A] bg-[#FFFBEB] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-[12.5px] text-[#92400E]">
                  <KeyRound className="w-4 h-4 text-[#D97706] shrink-0" />
                  <span>尚未配置个人 LLM API Key，配置后即可使用全文翻译与单段翻译。</span>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenAiSettings('请先配置个人 LLM API Key 以使用全文翻译与单段翻译。')}
                  className="ios-press h-7.5 px-3 rounded-xl bg-[#D97706] hover:bg-[#B45309] text-white text-[12px] font-medium shrink-0 cursor-pointer"
                >
                  去配置
                </button>
              </div>
            )}

            {loadError && (
              <div className="ios-card p-3.5 border-[#FECACA] bg-[#FEF2F2] flex items-center gap-2.5 text-[12.5px] text-[#B91C1C]">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{loadError}</span>
              </div>
            )}

            {loadingInitial && pageNumbers.length === 0 ? (
              <div className="ios-card p-6 bg-[var(--pdf-page-bg)]">
                <PageSkeleton translating />
              </div>
            ) : pageNumbers.length === 0 ? (
              <div className="ios-card p-8 text-center text-[13px] text-[var(--text-sub)]">
                暂无可翻译页信息，等待 PDF 页面加载完成…
              </div>
            ) : (
              // 统一 split 与 only 的 DOM 层级，切换时 React 原地复用所有页/块/KaTeX/图片节点，零卸载重建卡顿
              <div
                style={viewMode === 'only' ? { backgroundColor: 'var(--pdf-page-bg)' } : undefined}
                className={
                  viewMode === 'only'
                    ? 'rounded-[20px] border border-[var(--border-subtle)] shadow-[var(--card-shadow)] px-7 sm:px-12 py-7 sm:py-9'
                    : 'space-y-4'
                }
              >
                {pageNumbers.map((pageNum) => {
                  const page = pageMap.get(pageNum);
                  const status = getEffectivePageStatus(page);
                  const rawBlocks = page?.blocks ?? [];
                  const visibleBlocks = rawBlocks.filter(isRenderableBlock);
                  // 公式/参考文献等原文保留块的 translated_text 等同 source_text，不计入“已译”判断
                  const hasTranslatedContent = visibleBlocks.some(
                    (b) => blockCanTranslate(b) && blockHasTranslation(b)
                  );
                  const isCurrent = pageNum === currentPage;
                  const isOnlyMode = viewMode === 'only';

                  return (
                    <article
                      key={pageNum}
                      data-trans-page={pageNum}
                      style={isOnlyMode ? undefined : { backgroundColor: 'var(--pdf-page-bg)' }}
                      className={
                        isOnlyMode
                          ? 'bg-transparent'
                          : `rounded-[18px] border shadow-[var(--card-shadow)] transition-colors px-4 sm:px-6 py-4.5 ${
                              isCurrent
                                ? 'border-[#D97706]/45'
                                : 'border-[var(--border-subtle)]'
                            }`
                      }
                    >
                      {/* Page Header / Divider Slot */}
                      {isOnlyMode ? (
                        pageNum === 1 ? (
                          status === 'translating' && visibleBlocks.length > 0 ? (
                            <div className="mb-3 flex justify-end">
                              <span className="inline-flex items-center gap-1.5 text-[11px] text-[#B45309] font-medium">
                                <span className="w-1.5 h-1.5 rounded-full bg-[#D97706] animate-pulse" />
                                <span>翻译中…</span>
                              </span>
                            </div>
                          ) : null
                        ) : (
                          <div
                            className="my-7 flex items-center gap-3 select-none"
                            aria-label={`第 ${pageNum} 页`}
                          >
                            <div className="flex-1 border-t border-dashed border-[var(--border-subtle)]" />
                            <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums tracking-wide text-[var(--text-faint)] shrink-0">
                              <span>第 {pageNum} 页</span>
                              {status === 'translating' && (
                                <span className="inline-flex items-center gap-1 text-[#B45309]">
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#D97706] animate-pulse" />
                                  <span>翻译中</span>
                                </span>
                              )}
                            </span>
                            <div className="flex-1 border-t border-dashed border-[var(--border-subtle)]" />
                          </div>
                        )
                      ) : (
                        <div className="pb-3 mb-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border-subtle)] font-mono text-[11px] font-semibold tabular-nums text-[var(--text-sub)]">
                              第 {pageNum} 页
                            </span>
                            {status === 'translating' && (
                              <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[#B45309] font-medium">
                                <span className="w-1.5 h-1.5 rounded-full bg-[#D97706] animate-pulse" />
                                <span>翻译中…</span>
                              </span>
                            )}
                            {status === 'done' && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-[#2E9E5B]">
                                <CheckCircle2 className="w-3 h-3" />
                                <span>已译</span>
                              </span>
                            )}
                            {status === 'idle' && (
                              <span
                                className={`text-[11px] ${
                                  hasTranslatedContent
                                    ? 'text-[#B45309]'
                                    : 'text-[var(--text-faint)]'
                                }`}
                              >
                                {hasTranslatedContent ? '部分已译' : '待翻译'}
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Page Content */}
                      {visibleBlocks.length === 0 ? (
                        status !== 'translating' && mergedFromPrevPageMap.has(pageNum) ? (
                          <button
                            type="button"
                            onClick={() => {
                              const owner = mergedFromPrevPageMap.get(pageNum);
                              if (owner) stableSelectBlock(owner);
                            }}
                            className="w-full py-3 px-3 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 hover:border-[#D97706]/50 hover:bg-[#FFFBEB]/40 text-left text-[12px] text-[var(--text-sub)] transition-colors cursor-pointer"
                          >
                            {mergedFromPrevPageMap.get(pageNum)?.block_type === 'table'
                              ? `本页表格已合并至第 ${mergedFromPrevPageMap.get(pageNum)?.pdf_page} 页跨页表格，点击可高亮对照各页原文`
                              : `本页正文已合并至第 ${mergedFromPrevPageMap.get(pageNum)?.pdf_page} 页跨页段落，点击可高亮对照各页原文`}
                          </button>
                        ) : (
                          <PageSkeleton translating={status === 'translating'} />
                        )
                      ) : (
                        <div className={isOnlyMode ? 'space-y-3' : 'space-y-4'}>
                          {visibleBlocks.map((block) => (
                            <TranslationBlockCard
                              key={block.block_id}
                              block={block}
                              isActive={activeBlockId === block.block_id}
                              isRetrying={retryingBlockIds.has(block.block_id)}
                              isOnlyMode={isOnlyMode}
                              inlineError={blockErrors?.[block.block_id] ?? null}
                              onDismissError={onDismissBlockError ? stableDismissBlockError : undefined}
                              onSelect={stableSelectBlock}
                              onRetryBlock={stableRetryBlock}
                              onPreviewImage={stablePreviewImage}
                            />
                          ))}
                          {status === 'translating' && (
                            <div className="pt-2 border-t border-dashed border-[var(--border-subtle)]">
                              <PageSkeleton translating />
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
        </div>
      </div>
    </section>
  );
});
