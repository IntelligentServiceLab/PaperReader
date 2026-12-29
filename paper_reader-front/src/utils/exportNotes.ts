import { openThreadApi } from '../api/papers';
import type {
  NoteTagItem,
  OpenThreadResponse,
  PaperItem,
  PdfHighlightItem,
  ThreadItem,
} from '../types/workbench';
import { getHighlightColorMeta } from './highlights';

export const EXPORT_NOTES_OPTIONS_KEY = 'pr_export_notes_options';

export interface ExportNotesOptions {
  /** 精读笔记、带 comment 的高亮与文字框 textbox（默认 true） */
  includeComments: boolean;
  /** 无 comment 的纯高亮原文摘录（默认 true） */
  includePlainHighlights: boolean;
  /** 来源或本篇关联 AI 对话记录（默认 false；未勾选时不调 openThreadApi） */
  includeAiChats: boolean;
  /** 技术元数据：norm_1000_top_left 选区坐标与 #id（默认 false） */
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

/** 判定精读笔记是否为全篇主题笔记（无绑定页码/区域） */
export function isGlobalNoteTag(tag: NoteTagItem): boolean {
  return !(typeof tag.pdf_page === 'number' && tag.pdf_page >= 1);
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
  /** 全部可归入「精读笔记与批注」的条数 */
  commentsCount: number;
  /** 全部纯高亮摘录条数 */
  plainHighlightsCount: number;
  /** 关联或历史 AI 对话条数 */
  aiChatsCount: number;
  /** 当前勾选下将实际导出的去重总条数 */
  estimatedTotal: number;
  /** 当前勾选下实际纳入的高亮/文字框条数 */
  selectedHighlightsCount: number;
  /** 当前勾选下实际纳入的精读笔记条数 */
  selectedNoteTagsCount: number;
}

/** 收集与当前精读笔记关联且仍在列表中的对话 ID（若无任何弱引用则回退全部对话）。 */
function resolveCandidateThreadIds(
  noteTags: NoteTagItem[],
  threads: ThreadItem[]
): string[] {
  const existingSet = new Set(threads.map((t) => t.thread_id));
  const referenced = new Set<string>();
  for (const tag of noteTags) {
    for (const ref of tag.source_refs ?? []) {
      const tid = ref?.thread_id?.trim();
      if (tid && (existingSet.size === 0 || existingSet.has(tid))) {
        referenced.add(tid);
      }
    }
  }
  if (referenced.size > 0) {
    return Array.from(referenced);
  }
  return threads.map((t) => t.thread_id);
}

/** 基于当前勾选项计算实时分类计数与去重预计导出总数。 */
export function computeExportNotesSummary(
  noteTags: NoteTagItem[],
  highlights: PdfHighlightItem[],
  options: ExportNotesOptions,
  threads: ThreadItem[] = []
): ExportNotesSummary {
  const commentedHighlightsCount = highlights.filter(isCommentedHighlight).length;
  const plainHighlightsCount = highlights.filter(isPlainHighlight).length;
  const noteTagsCount = noteTags.length;
  const aiChatsCount = resolveCandidateThreadIds(noteTags, threads).length;

  const selectedHighlightsCount =
    (options.includeComments ? commentedHighlightsCount : 0) +
    (options.includePlainHighlights ? plainHighlightsCount : 0);

  const selectedNoteTagsCount = options.includeComments ? noteTagsCount : 0;
  const selectedThreadsCount = options.includeAiChats ? aiChatsCount : 0;

  return {
    commentsCount: commentedHighlightsCount + noteTagsCount,
    plainHighlightsCount,
    aiChatsCount,
    estimatedTotal: selectedHighlightsCount + selectedNoteTagsCount + selectedThreadsCount,
    selectedHighlightsCount,
    selectedNoteTagsCount,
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
  | { kind: 'note_tag'; page: number; yOrder: number; noteTag: NoteTagItem };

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

/** 纯函数：将精读笔记（全篇主题 + 按页分组）、高亮/文字框与可选来源 AI 对话排版为干净 Markdown。 */
export function buildPaperNotesMarkdown(
  paper: PaperItem,
  globalNoteTags: NoteTagItem[],
  entries: ExportEntry[],
  openedThreads: OpenThreadResponse[],
  options: ExportNotesOptions,
  exportedAt: string = new Date().toLocaleString('zh-CN', { hour12: false })
): string {
  const paperTitle = paper.alias_title || paper.title || paper.paper_id;
  const sortedEntries = [...entries].sort((a, b) =>
    a.page !== b.page ? a.page - b.page : a.yOrder - b.yOrder
  );

  let commentedHlCount = 0;
  let plainHlCount = 0;
  let pageNoteTagCount = 0;
  for (const entry of sortedEntries) {
    if (entry.kind === 'highlight') {
      if (isCommentedHighlight(entry.highlight)) commentedHlCount += 1;
      else plainHlCount += 1;
    } else {
      pageNoteTagCount += 1;
    }
  }

  const totalNoteTags = globalNoteTags.length + pageNoteTagCount;
  const validThreads = openedThreads.filter((t) => t?.messages?.length);
  const totalCount =
    globalNoteTags.length + sortedEntries.length + (options.includeAiChats ? validThreads.length : 0);

  const breakdownParts: string[] = [];
  if (totalNoteTags > 0) breakdownParts.push(`精读笔记 ${totalNoteTags}`);
  if (commentedHlCount > 0) breakdownParts.push(`批注与文字框 ${commentedHlCount}`);
  if (plainHlCount > 0) breakdownParts.push(`纯高亮 ${plainHlCount}`);
  if (options.includeAiChats && validThreads.length > 0) {
    breakdownParts.push(`来源 AI 对话 ${validThreads.length}`);
  }

  const lines: string[] = [
    `# ${paperTitle} · 精读笔记`,
    '',
    `- **导出时间**：${exportedAt}`,
    `- **导出内容**：共 ${totalCount} 条${
      breakdownParts.length > 0 ? `（${breakdownParts.join(' · ')}）` : ''
    }`,
  ];

  if (options.includeTechMeta) {
    lines.push(`- **论文标识**：\`${paper.paper_id}\``);
  }
  lines.push('');

  if (totalCount === 0) {
    lines.push('当前筛选条件下没有可导出的笔记条目。', '');
    return lines.join('\n');
  }

  // 1) 全篇主题精读笔记（无区域绑定）
  if (globalNoteTags.length > 0) {
    lines.push('## 全篇主题精读笔记', '');
    for (const tag of globalNoteTags) {
      const heading = options.includeTechMeta
        ? `### ${tag.title.trim() || '未命名精读笔记'}（#${tag.id}）`
        : `### ${tag.title.trim() || '未命名精读笔记'}`;
      lines.push(heading, '');
      if (tag.selected_text?.trim()) {
        lines.push(formatBlockquote(tag.selected_text), '');
      }
      if (tag.content_md?.trim()) {
        lines.push(tag.content_md.trim(), '');
      }
    }
  }

  // 2) 按页码升序组织区域精读笔记、高亮与文字框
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

      const tag = entry.noteTag;
      const heading = options.includeTechMeta
        ? `### ${tag.title.trim() || '精读笔记'}（#${tag.id}）`
        : `### ${tag.title.trim() || '精读笔记'}`;
      lines.push(heading, '');

      if (options.includeTechMeta && tag.bbox?.length === 4) {
        const bboxText = tag.bbox.map((v) => Math.round(v)).join(', ');
        lines.push(`- **选区坐标**（\`norm_1000_top_left\`）：\`[${bboxText}]\``, '');
      }

      if (tag.selected_text?.trim()) {
        lines.push(formatBlockquote(tag.selected_text), '');
      }

      if (tag.content_md?.trim()) {
        lines.push(tag.content_md.trim(), '');
      }
    }
  }

  // 3) 可选附带来源 AI 对话记录（仅用户显式勾选时导出）
  if (options.includeAiChats && validThreads.length > 0) {
    lines.push('## 附：来源 AI 对话记录', '');
    for (const opened of validThreads) {
      const threadTitle = opened.thread?.title?.trim() || opened.thread?.thread_id || 'AI 对话';
      lines.push(`### ${threadTitle}`, '');
      for (const msg of opened.messages ?? []) {
        if (msg.role === 'user') {
          lines.push(`**问：** ${msg.content.trim()}`, '');
        } else if (msg.role === 'assistant') {
          lines.push('**答：**', '', msg.content.trim(), '');
        }
      }
    }
  }

  return lines.join('\n');
}

export async function exportPaperNotesMarkdown(
  paper: PaperItem,
  noteTags: NoteTagItem[],
  highlights: PdfHighlightItem[] = [],
  options: ExportNotesOptions = DEFAULT_EXPORT_NOTES_OPTIONS,
  threads: ThreadItem[] = []
): Promise<string> {
  const selectedHighlights = highlights.filter((hl) =>
    isCommentedHighlight(hl) ? options.includeComments : options.includePlainHighlights
  );
  const selectedNoteTags = options.includeComments ? noteTags : [];

  const globalNoteTags = selectedNoteTags.filter(isGlobalNoteTag);
  const regionalNoteTags = selectedNoteTags.filter((tag) => !isGlobalNoteTag(tag));

  // 仅当用户显式勾选附带 AI 对话记录时才拉取线程详情，否则 0 网络请求秒导出
  const threadIdsToFetch = options.includeAiChats
    ? resolveCandidateThreadIds(noteTags, threads)
    : [];
  const openedThreads: OpenThreadResponse[] =
    threadIdsToFetch.length > 0
      ? (
          await mapWithConcurrency<string, OpenThreadResponse | null>(
            threadIdsToFetch,
            4,
            async (tid) => {
              try {
                return await openThreadApi(tid);
              } catch {
                return null;
              }
            }
          )
        ).filter((item): item is OpenThreadResponse => item !== null)
      : [];

  const entries: ExportEntry[] = [
    ...selectedHighlights.map((hl) => ({
      kind: 'highlight' as const,
      page: Number(hl.pdf_page) || 1,
      yOrder: getHighlightYOrder(hl),
      highlight: hl,
    })),
    ...regionalNoteTags.map((noteTag) => ({
      kind: 'note_tag' as const,
      page: Number(noteTag.pdf_page) || 1,
      yOrder: Number(noteTag.bbox?.[1]) || 0,
      noteTag,
    })),
  ];

  const markdown = buildPaperNotesMarkdown(
    paper,
    globalNoteTags,
    entries,
    openedThreads,
    options
  );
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
