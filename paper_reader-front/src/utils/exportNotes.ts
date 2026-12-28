import { openAnnotationApi } from '../api/papers';
import type {
  AnnotationItem,
  OpenAnnotationResponse,
  PaperItem,
  PdfHighlightItem,
} from '../types/workbench';
import { getHighlightColorMeta } from './highlights';

export const EXPORT_NOTES_OPTIONS_KEY = 'pr_export_notes_options';

export interface ExportNotesOptions {
  /** 带 comment 的高亮、文字框 textbox、带手写 note 的 AI 标签（默认 true） */
  includeComments: boolean;
  /** 无 comment 的纯高亮原文摘录（默认 true） */
  includePlainHighlights: boolean;
  /** AI 选区标签的问答历史（默认 false；未勾选时不调 openAnnotationApi） */
  includeAiChats: boolean;
  /** 技术元数据：norm_1000_top_left 选区坐标与 #shortId（默认 false） */
  includeTechMeta: boolean;
}

export const DEFAULT_EXPORT_NOTES_OPTIONS: ExportNotesOptions = {
  includeComments: true,
  includePlainHighlights: true,
  includeAiChats: false,
  includeTechMeta: false,
};

/** 统一判定口径：文字框 */
export function isTextBoxHighlight(hl: PdfHighlightItem): boolean {
  return hl.kind === 'textbox';
}

/** 统一判定口径：有批注的高亮或文字框 */
export function isCommentedHighlight(hl: PdfHighlightItem): boolean {
  return hl.kind === 'textbox' || Boolean(hl.comment?.trim());
}

/** 统一判定口径：纯高亮摘录（非文字框且无文字评论） */
export function isPlainHighlight(hl: PdfHighlightItem): boolean {
  return hl.kind !== 'textbox' && !hl.comment?.trim();
}

/** 统一判定口径：带手写/沉淀备注的 AI 选区标签 */
export function isCommentedAnnotation(ann: AnnotationItem): boolean {
  return Boolean(ann.note?.trim());
}

/** 读取本地持久化的导出选项，逐字段校验类型并回退默认值。 */
export function readStoredExportNotesOptions(): ExportNotesOptions {
  try {
    const raw = localStorage.getItem(EXPORT_NOTES_OPTIONS_KEY);
    if (!raw) return { ...DEFAULT_EXPORT_NOTES_OPTIONS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_EXPORT_NOTES_OPTIONS };
    }
    const record = parsed as Record<string, unknown>;
    return {
      includeComments:
        typeof record.includeComments === 'boolean'
          ? record.includeComments
          : DEFAULT_EXPORT_NOTES_OPTIONS.includeComments,
      includePlainHighlights:
        typeof record.includePlainHighlights === 'boolean'
          ? record.includePlainHighlights
          : DEFAULT_EXPORT_NOTES_OPTIONS.includePlainHighlights,
      includeAiChats:
        typeof record.includeAiChats === 'boolean'
          ? record.includeAiChats
          : DEFAULT_EXPORT_NOTES_OPTIONS.includeAiChats,
      includeTechMeta:
        typeof record.includeTechMeta === 'boolean'
          ? record.includeTechMeta
          : DEFAULT_EXPORT_NOTES_OPTIONS.includeTechMeta,
    };
  } catch {
    return { ...DEFAULT_EXPORT_NOTES_OPTIONS };
  }
}

/** 持久化导出选项至 localStorage。 */
export function saveStoredExportNotesOptions(options: ExportNotesOptions): void {
  try {
    localStorage.setItem(EXPORT_NOTES_OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // 忽略隐私模式或禁用存储时的异常
  }
}

export interface ExportNotesSummary {
  /** 全部可归入「手写批注与文字框」的条数（含带备注 AI 标签） */
  commentsCount: number;
  /** 全部纯高亮摘录条数 */
  plainHighlightsCount: number;
  /** 全部 AI 标签条数 */
  aiChatsCount: number;
  /** 当前勾选下将实际导出的去重总条数 */
  estimatedTotal: number;
  /** 当前勾选下实际纳入的高亮/文字框条数 */
  selectedHighlightsCount: number;
  /** 当前勾选下实际纳入的 AI 标签条数（同时勾选批注与对话时同一条只计一次） */
  selectedAnnotationsCount: number;
}

/** 基于当前勾选项计算实时分类计数与去重预计导出总数。 */
export function computeExportNotesSummary(
  annotations: AnnotationItem[],
  highlights: PdfHighlightItem[],
  options: ExportNotesOptions
): ExportNotesSummary {
  const commentedHighlightsCount = highlights.filter(isCommentedHighlight).length;
  const plainHighlightsCount = highlights.filter(isPlainHighlight).length;
  const commentedAnnotationsCount = annotations.filter(isCommentedAnnotation).length;

  const selectedHighlightsCount =
    (options.includeComments ? commentedHighlightsCount : 0) +
    (options.includePlainHighlights ? plainHighlightsCount : 0);

  const selectedAnnotationsCount = annotations.filter(
    (ann) => (options.includeComments && isCommentedAnnotation(ann)) || options.includeAiChats
  ).length;

  return {
    commentsCount: commentedHighlightsCount + commentedAnnotationsCount,
    plainHighlightsCount,
    aiChatsCount: annotations.length,
    estimatedTotal: selectedHighlightsCount + selectedAnnotationsCount,
    selectedHighlightsCount,
    selectedAnnotationsCount,
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]);
    }
  }

  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

type ExportEntry =
  | { kind: 'highlight'; page: number; yOrder: number; highlight: PdfHighlightItem }
  | {
      kind: 'annotation';
      page: number;
      yOrder: number;
      annotation: AnnotationItem;
      opened: OpenAnnotationResponse | null;
    };

function getHighlightYOrder(hl: PdfHighlightItem): number {
  if (!hl.rects?.length) return 0;
  return Math.min(...hl.rects.map((r) => Number(r[1]) || 0));
}

function formatBlockquote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
}

/** 纯函数：将已筛选的笔记与（可选的）AI 标签问答记录排版为按页分组的清爽 Markdown。 */
export function buildPaperNotesMarkdown(
  paper: PaperItem,
  entries: ExportEntry[],
  options: ExportNotesOptions,
  exportedAt: string = new Date().toLocaleString('zh-CN', { hour12: false })
): string {
  const paperTitle = paper.alias_title || paper.title || paper.paper_id;
  const sortedEntries = [...entries].sort((a, b) =>
    a.page !== b.page ? a.page - b.page : a.yOrder - b.yOrder
  );

  let commentedHlCount = 0;
  let plainHlCount = 0;
  let aiEntryCount = 0;
  for (const entry of sortedEntries) {
    if (entry.kind === 'highlight') {
      if (isCommentedHighlight(entry.highlight)) commentedHlCount += 1;
      else plainHlCount += 1;
    } else {
      aiEntryCount += 1;
    }
  }

  const breakdownParts: string[] = [];
  if (commentedHlCount > 0) breakdownParts.push(`批注与文字框 ${commentedHlCount}`);
  if (plainHlCount > 0) breakdownParts.push(`纯高亮 ${plainHlCount}`);
  if (aiEntryCount > 0) {
    breakdownParts.push(
      options.includeAiChats ? `AI 标签（含问答） ${aiEntryCount}` : `带备注标签 ${aiEntryCount}`
    );
  }

  const lines: string[] = [
    `# ${paperTitle} · 阅读笔记`,
    '',
    `- **导出时间**：${exportedAt}`,
    `- **导出内容**：共 ${sortedEntries.length} 条${
      breakdownParts.length > 0 ? `（${breakdownParts.join(' · ')}）` : ''
    }`,
  ];

  if (options.includeTechMeta) {
    lines.push(`- **论文标识**：\`${paper.paper_id}\``);
  }
  lines.push('');

  if (sortedEntries.length === 0) {
    lines.push('当前筛选条件下没有可导出的笔记条目。', '');
    return lines.join('\n');
  }

  // 按页分组（保持页码升序，页内按纵向坐标顺序输出）
  const pageGroups = new Map<number, ExportEntry[]>();
  for (const entry of sortedEntries) {
    const bucket = pageGroups.get(entry.page);
    if (bucket) {
      bucket.push(entry);
    } else {
      pageGroups.set(entry.page, [entry]);
    }
  }

  for (const [page, group] of pageGroups) {
    lines.push(`## 第 ${page} 页`, '');

    for (const entry of group) {
      if (entry.kind === 'highlight') {
        const hl = entry.highlight;
        const meta = getHighlightColorMeta(hl.color);

        if (isTextBoxHighlight(hl)) {
          lines.push(`### 页面文字笔记（${meta.label}）`, '');
          if (hl.selected_text?.trim()) {
            lines.push(hl.selected_text.trim(), '');
          }
          continue;
        }

        const hasComment = Boolean(hl.comment?.trim());
        lines.push(hasComment ? `### ${meta.label}高亮` : `### ${meta.label}高亮 · 摘录`, '');
        if (hl.selected_text?.trim()) {
          lines.push(formatBlockquote(hl.selected_text), '');
        }
        if (options.includeComments && hasComment) {
          lines.push(`**批注**：${hl.comment!.trim()}`, '');
        }
        continue;
      }

      const { annotation: ann, opened } = entry;
      const mergedAnn = opened?.annotation ?? ann;
      const shortId = mergedAnn.annotation_id.slice(-6);
      const headingTitle = mergedAnn.title?.trim() || `AI 选区标签`;
      const heading = options.includeTechMeta
        ? `### ${headingTitle}（#${shortId}）`
        : `### ${headingTitle}`;
      lines.push(heading, '');

      if (options.includeTechMeta) {
        const bboxText = mergedAnn.bbox.map((v) => Math.round(v)).join(', ');
        lines.push(`- **选区坐标**（\`norm_1000_top_left\`）：\`[${bboxText}]\``, '');
      }

      if (mergedAnn.selected_text?.trim()) {
        lines.push(formatBlockquote(mergedAnn.selected_text), '');
      }

      if (options.includeComments && mergedAnn.note?.trim()) {
        lines.push(`**笔记**：${mergedAnn.note.trim()}`, '');
      }

      if (options.includeAiChats) {
        const msgs = opened?.messages ?? [];
        if (msgs.length > 0) {
          lines.push('#### 问答记录', '');
          for (const msg of msgs) {
            if (msg.role === 'user') {
              lines.push(`**问：** ${msg.content.trim()}`, '');
            } else if (msg.role === 'assistant') {
              lines.push('**答：**', '', msg.content.trim(), '');
            }
          }
        }
      }
    }
  }

  return lines.join('\n');
}

export async function exportPaperNotesMarkdown(
  paper: PaperItem,
  annotations: AnnotationItem[],
  highlights: PdfHighlightItem[] = [],
  options: ExportNotesOptions = DEFAULT_EXPORT_NOTES_OPTIONS
): Promise<string> {
  const selectedHighlights = highlights.filter((hl) =>
    isCommentedHighlight(hl) ? options.includeComments : options.includePlainHighlights
  );

  // 单次筛选保证每条 AI 标签最多出现一次，绝不因同时勾选批注与对话而双份导出
  const selectedAnnotations = annotations.filter(
    (ann) => (options.includeComments && isCommentedAnnotation(ann)) || options.includeAiChats
  );

  // 仅当用户显式勾选 AI 问答记录时才请求详情接口，否则 0 网络请求秒导出
  const openedList: Array<OpenAnnotationResponse | null> =
    options.includeAiChats && selectedAnnotations.length > 0
      ? await mapWithConcurrency<AnnotationItem, OpenAnnotationResponse | null>(
          selectedAnnotations,
          4,
          async (ann) => {
            try {
              return await openAnnotationApi(ann.annotation_id);
            } catch {
              return null;
            }
          }
        )
      : selectedAnnotations.map(() => null);

  const entries: ExportEntry[] = [
    ...selectedHighlights.map((hl) => ({
      kind: 'highlight' as const,
      page: Number(hl.pdf_page) || 1,
      yOrder: getHighlightYOrder(hl),
      highlight: hl,
    })),
    ...selectedAnnotations.map((ann, idx) => ({
      kind: 'annotation' as const,
      page: Number(ann.pdf_page) || 1,
      yOrder: Number(ann.bbox?.[1]) || 0,
      annotation: ann,
      opened: openedList[idx] ?? null,
    })),
  ];

  const markdown = buildPaperNotesMarkdown(paper, entries, options);
  const paperTitle = paper.alias_title || paper.title || paper.paper_id;
  const safeName = paperTitle.replace(/[\\/:*?"<>|]+/g, '_').trim() || paper.paper_id;
  const filename = `${safeName}_阅读笔记.md`;

  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  return filename;
}
