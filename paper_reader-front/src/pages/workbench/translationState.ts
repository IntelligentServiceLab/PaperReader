import type {
  PaperTranslationState,
  TranslationBlock,
  TranslationPage,
  TranslationSseEvent,
} from '../../types/workbench';
import { TRANSLATION_LANG } from './constants';

export function ensureTranslationPagesMap(pages: TranslationPage[]): Map<number, TranslationPage> {
  const map = new Map<number, TranslationPage>();
  for (const p of pages) {
    map.set(p.pdf_page, p);
  }
  return map;
}

export function upsertBlockInList(blocks: TranslationBlock[], incoming: TranslationBlock): TranslationBlock[] {
  const idx = blocks.findIndex((b) => b.block_id === incoming.block_id);
  if (idx >= 0) {
    const next = [...blocks];
    const prev = next[idx];
    const mergedRegions =
      incoming.source_regions && incoming.source_regions.length > 0
        ? incoming.source_regions
        : prev.source_regions;
    next[idx] = {
      ...prev,
      ...incoming,
      ...(mergedRegions ? { source_regions: mergedRegions } : {}),
    };
    return next;
  }
  const next = [...blocks, incoming];
  if (next.some((b) => b.order_idx !== undefined)) {
    next.sort((a, b) => (a.order_idx ?? Number.MAX_SAFE_INTEGER) - (b.order_idx ?? Number.MAX_SAFE_INTEGER));
  }
  return next;
}

export function reduceTranslationEvent(
  prev: PaperTranslationState | null,
  event: TranslationSseEvent,
  paperId: string,
  fallbackTotalPages: number
): PaperTranslationState {
  const base: PaperTranslationState = prev ?? {
    paper_id: paperId,
    lang: TRANSLATION_LANG,
    total_pages: fallbackTotalPages,
    glossary: {},
    pages: [],
  };

  const pageMap = ensureTranslationPagesMap(base.pages);

  switch (event.type) {
    case 'glossary':
      return {
        ...base,
        glossary: { ...base.glossary, ...event.glossary },
      };

    case 'page_start': {
      const existing = pageMap.get(event.pdf_page);
      pageMap.set(event.pdf_page, {
        pdf_page: event.pdf_page,
        status: 'translating',
        error: null,
        blocks: existing?.blocks ?? [],
      });
      break;
    }

    case 'block_done': {
      const pageNum = event.block.pdf_page || event.pdf_page;
      const existing = pageMap.get(pageNum);
      const nextBlocks = upsertBlockInList(existing?.blocks ?? [], event.block);
      pageMap.set(pageNum, {
        pdf_page: pageNum,
        status: existing?.status === 'done' ? 'done' : 'translating',
        error: existing?.error ?? null,
        blocks: nextBlocks,
      });
      break;
    }

    case 'page_done': {
      const existing = pageMap.get(event.pdf_page);
      const blocks =
        event.page?.blocks && event.page.blocks.length > 0
          ? event.page.blocks
          : existing?.blocks ?? [];
      pageMap.set(event.pdf_page, {
        pdf_page: event.pdf_page,
        status: 'done',
        error: null,
        blocks,
      });
      break;
    }

    case 'page_error': {
      const existing = pageMap.get(event.pdf_page);
      pageMap.set(event.pdf_page, {
        pdf_page: event.pdf_page,
        status: 'error',
        error: event.message,
        blocks: existing?.blocks ?? [],
      });
      break;
    }

    case 'done': {
      const sorted = Array.from(pageMap.values()).sort((a, b) => a.pdf_page - b.pdf_page);
      const doneCount = sorted.filter((p) => p.status === 'done').length;
      return {
        ...base,
        total_pages: Math.max(base.total_pages, event.total_pages ?? 0, fallbackTotalPages),
        translated_pages: event.translated_pages ?? doneCount,
        status: event.status ?? 'done',
        pages: sorted,
      };
    }

    default:
      return base;
  }

  const nextPages = Array.from(pageMap.values()).sort((a, b) => a.pdf_page - b.pdf_page);
  const doneCount = nextPages.filter((p) => p.status === 'done').length;
  return {
    ...base,
    total_pages: Math.max(base.total_pages, fallbackTotalPages),
    translated_pages: doneCount,
    pages: nextPages,
  };
}
