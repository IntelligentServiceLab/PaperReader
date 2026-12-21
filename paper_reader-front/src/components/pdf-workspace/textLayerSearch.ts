import type { TextContent } from 'pdfjs-dist/types/src/display/api';

export function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function extractPlainTextFromContent(tc: TextContent): string {
  let out = '';
  for (const item of tc.items) {
    if ('str' in item) {
      out += item.str;
    }
  }
  return out;
}

export function applySearchHighlightsToTextLayer(
  container: HTMLElement,
  query: string,
  activeMatchInPage: number | null
): void {
  const spans = Array.from(container.querySelectorAll<HTMLSpanElement>('span'));
  for (const span of spans) {
    if (span.dataset.rawText !== undefined) {
      span.textContent = span.dataset.rawText;
    } else {
      span.dataset.rawText = span.textContent ?? '';
    }
  }

  const trimmed = query.trim();
  if (!trimmed) return;

  const lowerQuery = trimmed.toLowerCase();
  const spanSlices: Array<{ span: HTMLSpanElement; raw: string; start: number; end: number }> = [];
  let cursor = 0;
  let fullText = '';

  for (const span of spans) {
    const raw = span.dataset.rawText ?? '';
    if (!raw) continue;
    spanSlices.push({ span, raw, start: cursor, end: cursor + raw.length });
    fullText += raw;
    cursor += raw.length;
  }

  const lowerFull = fullText.toLowerCase();
  const matches: Array<{ start: number; end: number; matchIdx: number }> = [];
  let searchFrom = 0;
  let matchIdx = 0;

  while (searchFrom <= lowerFull.length - lowerQuery.length) {
    const found = lowerFull.indexOf(lowerQuery, searchFrom);
    if (found === -1) break;
    matches.push({ start: found, end: found + lowerQuery.length, matchIdx });
    matchIdx += 1;
    searchFrom = found + Math.max(1, lowerQuery.length);
  }

  if (!matches.length) return;

  for (const slice of spanSlices) {
    const overlapping = matches.filter((m) => m.end > slice.start && m.start < slice.end);
    if (!overlapping.length) continue;

    let html = '';
    let localPos = 0;
    for (const m of overlapping) {
      const relStart = Math.max(0, m.start - slice.start);
      const relEnd = Math.min(slice.raw.length, m.end - slice.start);
      if (relStart > localPos) {
        html += escapeHtmlText(slice.raw.slice(localPos, relStart));
      }
      const isActive = activeMatchInPage !== null && m.matchIdx === activeMatchInPage;
      html += `<mark class="pdf-search-match${isActive ? ' active' : ''}">${escapeHtmlText(
        slice.raw.slice(relStart, relEnd)
      )}</mark>`;
      localPos = relEnd;
    }
    if (localPos < slice.raw.length) {
      html += escapeHtmlText(slice.raw.slice(localPos));
    }
    slice.span.innerHTML = html;
  }
}
