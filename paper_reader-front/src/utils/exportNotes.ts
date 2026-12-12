import { openAnnotationApi } from '../api/papers';
import type {
  AnnotationItem,
  OpenAnnotationResponse,
  PaperItem,
  PdfHighlightItem,
} from '../types/workbench';
import { getHighlightColorMeta } from './highlights';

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
  | { kind: 'highlight'; page: number; highlight: PdfHighlightItem }
  | {
      kind: 'annotation';
      page: number;
      annotation: AnnotationItem;
      opened: OpenAnnotationResponse | null;
    };

export async function exportPaperNotesMarkdown(
  paper: PaperItem,
  annotations: AnnotationItem[],
  highlights: PdfHighlightItem[] = []
): Promise<string> {
  const openedList = await mapWithConcurrency<AnnotationItem, OpenAnnotationResponse | null>(
    annotations,
    4,
    async (ann) => {
      try {
        return await openAnnotationApi(ann.annotation_id);
      } catch {
        return null;
      }
    }
  );

  const entries: ExportEntry[] = [
    ...highlights.map((hl) => ({
      kind: 'highlight' as const,
      page: Number(hl.pdf_page) || 1,
      highlight: hl,
    })),
    ...annotations.map((ann, idx) => ({
      kind: 'annotation' as const,
      page: Number(ann.pdf_page) || 1,
      annotation: ann,
      opened: openedList[idx] ?? null,
    })),
  ].sort((a, b) => a.page - b.page);

  const paperTitle = paper.alias_title || paper.title || paper.paper_id;
  const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });

  const lines: string[] = [
    `# ${paperTitle} · 阅读笔记`,
    '',
    `- **论文标识**：\`${paper.paper_id}\``,
    `- **导出时间**：${nowStr}`,
    `- **文档高亮批注数**：${highlights.length}`,
    `- **AI 选区标签数**：${annotations.length}`,
    '',
    '---',
    '',
  ];

  if (entries.length === 0) {
    lines.push('暂未记录高亮批注或文档标签。', '');
  } else {
    entries.forEach((entry, idx) => {
      if (entry.kind === 'highlight') {
        const hl = entry.highlight;
        const meta = getHighlightColorMeta(hl.color);
        if (hl.kind === 'textbox') {
          lines.push(`## ${idx + 1}. 【页面文字笔记】第 ${hl.pdf_page} 页`);
          lines.push('');
          lines.push(`- **定位页码**：第 ${hl.pdf_page} 页`);
          lines.push(`- **文字颜色**：${meta.label}`);
          lines.push('');
          if (hl.selected_text?.trim()) {
            lines.push(hl.selected_text.trim(), '');
          }
          lines.push('---', '');
          return;
        }
        lines.push(`## ${idx + 1}. 【${meta.label}高亮】第 ${hl.pdf_page} 页`);
        lines.push('');
        lines.push(`- **定位页码**：第 ${hl.pdf_page} 页`);
        lines.push(`- **高亮颜色**：${meta.label}`);
        if (hl.comment?.trim()) {
          lines.push(`- **批注笔记**：${hl.comment.trim()}`);
        }
        lines.push('');
        if (hl.selected_text?.trim()) {
          const quoted = hl.selected_text
            .trim()
            .split(/\r?\n/)
            .map((line) => `> ${line}`)
            .join('\n');
          lines.push('**原文摘录：**', '', quoted, '');
        }
        lines.push('---', '');
        return;
      }

      const { annotation: ann, opened } = entry;
      const mergedAnn = opened?.annotation ?? ann;
      const shortId = mergedAnn.annotation_id.slice(-6);
      const headingTitle = mergedAnn.title?.trim() || `第 ${mergedAnn.pdf_page} 页标签`;
      const bboxText = mergedAnn.bbox.map((v) => Math.round(v)).join(', ');

      lines.push(`## ${idx + 1}. ${headingTitle}（#${shortId} · p.${mergedAnn.pdf_page}）`);
      lines.push('');
      lines.push(`- **定位页码**：第 ${mergedAnn.pdf_page} 页`);
      lines.push(`- **选区坐标**（\`norm_1000_top_left\`）：\`[${bboxText}]\``);

      if (mergedAnn.note?.trim()) {
        lines.push(`- **笔记备注**：${mergedAnn.note.trim()}`);
      }
      lines.push('');

      if (mergedAnn.selected_text?.trim()) {
        const quoted = mergedAnn.selected_text
          .trim()
          .split(/\r?\n/)
          .map((line) => `> ${line}`)
          .join('\n');
        lines.push('**原文摘录：**', '', quoted, '');
      }

      const msgs = opened?.messages ?? [];
      if (msgs.length > 0) {
        lines.push('### 问答历史', '');
        for (const msg of msgs) {
          if (msg.role === 'user') {
            lines.push(`**问：** ${msg.content.trim()}`, '');
          } else if (msg.role === 'assistant') {
            lines.push('**答：**', '', msg.content.trim(), '');
          }
        }
      }

      lines.push('---', '');
    });
  }

  const markdown = lines.join('\n');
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
