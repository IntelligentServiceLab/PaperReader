import { useMemo, type MouseEvent } from 'react';
import DOMPurify from 'dompurify';
import katex from 'katex';
import { marked } from 'marked';
import type { CitationTarget } from '../types/workbench';

interface MarkdownContentProps {
  content: string;
  citationTargets?: Record<string, CitationTarget>;
  onCitationClick?: (target: CitationTarget, citationId: string) => void;
  className?: string;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatCitationTooltip(target: CitationTarget): string {
  const pages =
    target.pdf_pages && target.pdf_pages.length > 0
      ? target.pdf_pages
      : Array.from(new Set((target.highlights ?? []).map((h) => h.pdf_page))).filter(Boolean);
  const rawKind = target.kind ?? target.highlights?.[0]?.kind ?? '';
  const kindMap: Record<string, string> = {
    figure: '图表',
    image: '图表',
    table: '表格',
    formula: '公式',
    equation: '公式',
    text: '正文段落',
    parent: '上下文段落',
  };
  const kindLabel = kindMap[rawKind.toLowerCase()] ?? (rawKind || '原文证据');
  const pageLabel = pages.length > 0 ? `第 ${pages.join(', ')} 页` : '相关页';
  return `来源：${pageLabel} · ${kindLabel}（点击定位高亮）`;
}

function renderLatexMatch(rawMatch: string): string {
  let displayMode = false;
  let expr = rawMatch;

  if (rawMatch.startsWith('$$') && rawMatch.endsWith('$$')) {
    displayMode = true;
    expr = rawMatch.slice(2, -2);
  } else if (rawMatch.startsWith('\\[') && rawMatch.endsWith('\\]')) {
    displayMode = true;
    expr = rawMatch.slice(2, -2);
  } else if (rawMatch.startsWith('\\(') && rawMatch.endsWith('\\)')) {
    displayMode = false;
    expr = rawMatch.slice(2, -2);
  } else if (rawMatch.startsWith('$') && rawMatch.endsWith('$')) {
    displayMode = false;
    expr = rawMatch.slice(1, -1);
  }

  try {
    return katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return `<code>${escapeHtml(rawMatch)}</code>`;
  }
}

export function MarkdownContent({
  content,
  citationTargets,
  onCitationClick,
  className,
}: MarkdownContentProps) {
  const html = useMemo(() => {
    const raw = content || '';
    const mathBlocks: string[] = [];

    let protectedText = raw.replace(
      /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?:\\.|[^$\n])+?\$)/g,
      (match) => {
        const idx = mathBlocks.length;
        mathBlocks.push(match);
        return `@@MATHBLOCK${idx}@@`;
      }
    );

    protectedText = protectedText.replace(/\[([ER]\d+)\]/g, (full, cid: string) => {
      if (citationTargets && citationTargets[cid]) {
        return `@@CITECHIP${cid}@@`;
      }
      return full;
    });

    const parsed = marked.parse(protectedText, {
      breaks: true,
      gfm: true,
      async: false,
    });

    let safeHtml = DOMPurify.sanitize(typeof parsed === 'string' ? parsed : '');

    safeHtml = safeHtml.replace(/@@MATHBLOCK(\d+)@@/g, (_, idx: string) => {
      const match = mathBlocks[Number(idx)] ?? '';
      return renderLatexMatch(match);
    });

    safeHtml = safeHtml.replace(/@@CITECHIP([ER]\d+)@@/g, (_, cid: string) => {
      const safeCid = escapeHtml(cid);
      const target = citationTargets?.[cid];
      const tooltip = target ? escapeHtml(formatCitationTooltip(target)) : '点击定位并高亮原文/图表';
      return `<button type="button" class="cite-chip" data-cid="${safeCid}" title="${tooltip}">[${safeCid}]</button>`;
    });

    return safeHtml;
  }, [content, citationTargets]);

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const chip = target.closest<HTMLButtonElement>('button.cite-chip');
    if (!chip) return;
    const cid = chip.getAttribute('data-cid');
    if (cid && citationTargets && citationTargets[cid] && onCitationClick) {
      onCitationClick(citationTargets[cid], cid);
    }
  };

  return (
    <div
      className={className ? `markdown-body ${className}` : 'markdown-body'}
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
