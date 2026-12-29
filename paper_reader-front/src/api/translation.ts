import type {
  BBox,
  PaperTranslationState,
  QuickTranslateResponse,
  SourceRegion,
  TranslationBlock,
  TranslationBlockStatus,
  TranslationPage,
  TranslationPageStatus,
  TranslationSseEvent,
} from '../types/workbench';
import {
  ApiError,
  apiJson,
  extractErrorMessage,
  fetchWithAuth,
  sanitizeErrorMessage,
} from './client';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStr(
  rec: Record<string, unknown>,
  snake: string,
  camel: string
): string | null {
  const val = rec[snake] ?? rec[camel];
  return typeof val === 'string' ? val : null;
}

function readNum(
  rec: Record<string, unknown>,
  snake: string,
  camel: string
): number | undefined {
  const val = rec[snake] ?? rec[camel];
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() && !Number.isNaN(Number(val))) {
    return Number(val);
  }
  return undefined;
}

function normalizeBBox(raw: unknown): BBox | null {
  if (!Array.isArray(raw) || raw.length < 4) return null;
  const nums = raw.slice(0, 4).map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function normalizeSourceRegions(raw: unknown): SourceRegion[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: SourceRegion[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const page = readNum(item, 'pdf_page', 'pdfPage');
    const bbox = normalizeBBox(item.bbox ?? item.rect);
    if (page !== undefined && page >= 1 && bbox) {
      out.push({ pdf_page: page, bbox });
    }
  }
  return out.length > 0 ? out : undefined;
}

export function normalizePageStatus(raw: unknown): TranslationPageStatus {
  const s = String(raw ?? '').toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'ready' || s === 'success') {
    return 'done';
  }
  if (s === 'translating' || s === 'running' || s === 'processing' || s === 'in_progress') {
    return 'translating';
  }
  if (s === 'error' || s === 'failed') {
    return 'error';
  }
  return 'idle';
}

export function normalizeBlockStatus(raw: unknown): TranslationBlockStatus {
  const s = String(raw ?? '').toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'ready' || s === 'success') {
    return 'done';
  }
  if (s === 'translating' || s === 'running' || s === 'processing' || s === 'in_progress') {
    return 'translating';
  }
  if (s === 'error' || s === 'failed') {
    return 'error';
  }
  if (s === 'skipped' || s === 'skip') {
    return 'skipped';
  }
  if (s === 'pending' || s === 'queued') {
    return 'pending';
  }
  return 'idle';
}

export function normalizeGlossary(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item)) continue;
      const key =
        readStr(item, 'term', 'source') ??
        readStr(item, 'source_term', 'sourceTerm') ??
        readStr(item, 'en', 'key');
      const val =
        readStr(item, 'translation', 'target') ??
        readStr(item, 'target_term', 'targetTerm') ??
        readStr(item, 'zh', 'value');
      if (key && key.trim() && val !== null) {
        out[key.trim()] = val;
      }
    }
    return out;
  }

  if (isRecord(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (k.trim() && typeof v === 'string') {
        out[k.trim()] = v;
      }
    }
  }
  return out;
}

export function normalizeTranslationBlock(
  raw: unknown,
  fallbackPage = 1
): TranslationBlock {
  const rec = isRecord(raw) ? raw : {};
  const pdfPage = readNum(rec, 'pdf_page', 'pdfPage') ?? fallbackPage;
  const blockId =
    readStr(rec, 'block_id', 'blockId') ??
    readStr(rec, 'id', 'id') ??
    `p${pdfPage}-${readNum(rec, 'order_idx', 'orderIdx') ?? Math.random().toString(36).slice(2, 8)}`;

  const blockType =
    readStr(rec, 'block_type', 'blockType') ??
    readStr(rec, 'type', 'kind') ??
    'text';

  const sourceRegions = normalizeSourceRegions(rec.source_regions ?? rec.sourceRegions);

  return {
    block_id: blockId,
    pdf_page: pdfPage,
    bbox: normalizeBBox(rec.bbox ?? rec.rect),
    ...(sourceRegions ? { source_regions: sourceRegions } : {}),
    block_type: blockType,
    text_level: readNum(rec, 'text_level', 'textLevel') ?? null,
    source_text:
      readStr(rec, 'source_text', 'sourceText') ??
      readStr(rec, 'original_text', 'originalText') ??
      readStr(rec, 'text', 'content'),
    translated_text:
      readStr(rec, 'translated_text', 'translatedText') ??
      readStr(rec, 'translation', 'zhText'),
    source_caption:
      readStr(rec, 'source_caption', 'sourceCaption') ??
      readStr(rec, 'caption', 'caption'),
    translated_caption: readStr(rec, 'translated_caption', 'translatedCaption'),
    html_body:
      readStr(rec, 'html_body', 'htmlBody') ??
      readStr(rec, 'table_html', 'tableHtml') ??
      readStr(rec, 'table_body', 'tableBody'),
    translated_html: readStr(rec, 'translated_html', 'translatedHtml'),
    img_url: readStr(rec, 'img_url', 'imgUrl'),
    status: rec.status !== undefined ? normalizeBlockStatus(rec.status) : undefined,
    error: readStr(rec, 'error', 'errorMessage') ?? readStr(rec, 'message', 'detail'),
    error_message: readStr(rec, 'error_message', 'errorMessage'),
    order_idx: readNum(rec, 'order_idx', 'orderIdx') ?? readNum(rec, 'block_index', 'blockIndex'),
  };
}

export function normalizeTranslationPage(raw: unknown): TranslationPage {
  const rec = isRecord(raw) ? raw : {};
  const pdfPage = readNum(rec, 'pdf_page', 'pdfPage') ?? 1;
  const rawBlocks = Array.isArray(rec.blocks) ? rec.blocks : [];
  const blocks = rawBlocks.map((b) => normalizeTranslationBlock(b, pdfPage));
  return {
    pdf_page: pdfPage,
    status: normalizePageStatus(rec.status),
    error: readStr(rec, 'error', 'errorMessage') ?? readStr(rec, 'message', 'detail'),
    blocks,
  };
}

export function normalizePaperTranslationState(
  raw: unknown,
  paperId: string,
  lang: string
): PaperTranslationState {
  const rec = isRecord(raw) ? raw : {};
  const rawPages = Array.isArray(rec.pages) ? rec.pages : [];
  const pages = rawPages.map(normalizeTranslationPage).sort((a, b) => a.pdf_page - b.pdf_page);
  const totalPages =
    readNum(rec, 'total_pages', 'totalPages') ??
    (pages.length > 0 ? Math.max(...pages.map((p) => p.pdf_page)) : 0);

  return {
    paper_id: readStr(rec, 'paper_id', 'paperId') ?? paperId,
    lang: readStr(rec, 'lang', 'lang') ?? lang,
    total_pages: totalPages,
    translated_pages: readNum(rec, 'translated_pages', 'translatedPages'),
    status: readStr(rec, 'status', 'status') ?? undefined,
    glossary: normalizeGlossary(rec.glossary),
    pages,
  };
}

function parseSseFrame(frame: string): TranslationSseEvent | null {
  const lines = frame.split(/\r?\n/);
  let sseEventName = '';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      sseEventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (!dataLines.length) return null;
  const rawJson = dataLines.join('\n').trim();
  if (!rawJson || rawJson === '[DONE]') return null;

  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) return null;

  const eventType = String(parsed.type ?? sseEventName ?? '').trim().toLowerCase();
  const pdfPage = readNum(parsed, 'pdf_page', 'pdfPage') ?? 1;

  switch (eventType) {
    case 'glossary': {
      const glossarySource = parsed.glossary ?? parsed.terms ?? parsed.data ?? parsed;
      return {
        type: 'glossary',
        glossary: normalizeGlossary(glossarySource),
      };
    }
    case 'page_start':
      return {
        type: 'page_start',
        pdf_page: pdfPage,
        total_blocks: readNum(parsed, 'total_blocks', 'totalBlocks'),
      };
    case 'block_done': {
      const rawBlock = isRecord(parsed.block) ? parsed.block : parsed;
      const block = normalizeTranslationBlock(rawBlock, pdfPage);
      return {
        type: 'block_done',
        pdf_page: block.pdf_page || pdfPage,
        block,
      };
    }
    case 'page_done': {
      const page = isRecord(parsed.page)
        ? normalizeTranslationPage(parsed.page)
        : Array.isArray(parsed.blocks)
          ? normalizeTranslationPage({ ...parsed, pdf_page: pdfPage, status: 'done' })
          : undefined;
      return {
        type: 'page_done',
        pdf_page: page?.pdf_page ?? pdfPage,
        page,
      };
    }
    case 'page_error': {
      const msg =
        readStr(parsed, 'detail', 'message') ??
        readStr(parsed, 'error', 'errorMessage') ??
        '本页翻译失败';
      return {
        type: 'page_error',
        pdf_page: pdfPage,
        message: sanitizeErrorMessage(msg),
      };
    }
    case 'rate_limit_wait':
      return {
        type: 'rate_limit_wait',
        wait_sec: readNum(parsed, 'wait_sec', 'waitSec'),
        attempt: readNum(parsed, 'attempt', 'attempt'),
        detail:
          readStr(parsed, 'detail', 'message') ??
          '触发接口限流，正在退避重试中…',
      };
    case 'done':
      return {
        type: 'done',
        translated_pages: readNum(parsed, 'translated_pages', 'translatedPages'),
        total_pages: readNum(parsed, 'total_pages', 'totalPages'),
        status: readStr(parsed, 'status', 'status') ?? undefined,
        message: readStr(parsed, 'message', 'detail') ?? undefined,
      };
    case 'error': {
      const errMsg = sanitizeErrorMessage(
        readStr(parsed, 'detail', 'message') ??
          readStr(parsed, 'error', 'errorMessage') ??
          '全文翻译失败'
      );
      return {
        type: 'error',
        message: errMsg,
      };
    }
    default:
      return null;
  }
}

async function consumeTranslationSseStream(
  url: string,
  body: Record<string, unknown>,
  onEvent: (event: TranslationSseEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const resp = await fetchWithAuth(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!resp.ok || !resp.body) {
    const message = await extractErrorMessage(resp);
    throw new ApiError(message || `HTTP ${resp.status}`, resp.status);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatchFrame = (frame: string) => {
    const evt = parseSseFrame(frame);
    if (!evt) return;
    onEvent(evt);
    if (evt.type === 'error') {
      throw new Error(evt.message);
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      if (frame.trim()) {
        dispatchFrame(frame);
      }
    }
  }

  const trailing = buffer.trim();
  if (trailing) {
    dispatchFrame(trailing);
  }
}

export async function fetchPaperTranslationApi(
  paperId: string,
  lang = 'zh-CN',
  signal?: AbortSignal
): Promise<PaperTranslationState> {
  const res = await apiJson<unknown>(
    `/api/papers/${encodeURIComponent(paperId)}/translation?lang=${encodeURIComponent(lang)}`,
    { signal }
  );
  return normalizePaperTranslationState(res, paperId, lang);
}

export async function streamTranslatePagesApi(
  paperId: string,
  pages: number[],
  lang = 'zh-CN',
  onEvent: (event: TranslationSseEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  await consumeTranslationSseStream(
    `/api/papers/${encodeURIComponent(paperId)}/translation/pages`,
    { pages, lang },
    onEvent,
    signal
  );
}

export async function streamTranslateFullApi(
  paperId: string,
  lang = 'zh-CN',
  onEvent: (event: TranslationSseEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  await consumeTranslationSseStream(
    `/api/papers/${encodeURIComponent(paperId)}/translation/full`,
    { lang },
    onEvent,
    signal
  );
}

export async function cancelTranslationApi(
  paperId: string,
  lang = 'zh-CN'
): Promise<void> {
  await apiJson<unknown>(
    `/api/papers/${encodeURIComponent(paperId)}/translation/cancel`,
    {
      method: 'POST',
      body: JSON.stringify({ lang }),
    }
  );
}

export async function retryTranslationBlockApi(
  paperId: string,
  blockId: string,
  lang = 'zh-CN',
  force = false
): Promise<TranslationBlock> {
  const payload: { lang: string; force?: boolean } = { lang };
  if (force) {
    payload.force = true;
  }
  const res = await apiJson<unknown>(
    `/api/papers/${encodeURIComponent(paperId)}/translation/blocks/${encodeURIComponent(blockId)}/retry`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  const rawBlock = isRecord(res) && isRecord(res.block) ? res.block : res;
  return normalizeTranslationBlock(rawBlock);
}

/** 调用无状态轻量划词快译接口（不清空当前对话、不新建标签）。 */
export async function quickTranslateApi(
  paperId: string,
  payload: { text: string; target_lang?: string; context_hint?: string },
  signal?: AbortSignal
): Promise<QuickTranslateResponse> {
  return apiJson<QuickTranslateResponse>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/quick-translate`,
    {
      method: 'POST',
      body: JSON.stringify({
        text: payload.text,
        target_lang: payload.target_lang ?? 'zh-CN',
        ...(payload.context_hint ? { context_hint: payload.context_hint } : {}),
      }),
      signal,
    }
  );
}
