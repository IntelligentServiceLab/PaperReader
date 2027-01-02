import type {
  AnnotationItem,
  BBox,
  CompactThreadResponse,
  HighlightColor,
  HighlightKind,
  OpenAnnotationResponse,
  OpenThreadResponse,
  PaperItem,
  PaperStatusResponse,
  PaperUploadResponse,
  PdfHighlightItem,
  TextBoxStyle,
  ReadingStatus,
  ThreadItem,
  TocItem,
  UpdateAnnotationRequest,
  UpdateThreadPinPayload,
  UpdateThreadPinResponse,
  UsageSummary,
} from '../types/workbench';
import { apiArrayBuffer, apiJson } from './client';

export async function listPapersApi(signal?: AbortSignal): Promise<PaperItem[]> {
  const res = await apiJson<PaperItem[] | { papers?: PaperItem[] }>('/api/v1/papers', {
    signal,
  });
  if (Array.isArray(res)) return res;
  return res.papers ?? [];
}

export async function removePaperApi(paperId: string): Promise<void> {
  await apiJson<unknown>(`/api/v1/papers/${encodeURIComponent(paperId)}`, {
    method: 'DELETE',
  });
}

export async function renamePaperApi(
  paperId: string,
  aliasTitle: string
): Promise<PaperItem> {
  return apiJson<PaperItem>(`/api/v1/papers/${encodeURIComponent(paperId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ alias_title: aliasTitle }),
  });
}

export async function togglePaperCompletedApi(
  paperId: string,
  isCompleted: boolean
): Promise<PaperItem> {
  return apiJson<PaperItem>(`/api/v1/papers/${encodeURIComponent(paperId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ is_completed: isCompleted }),
  });
}

export async function updatePaperReadingStatusApi(
  paperId: string,
  readingStatus: ReadingStatus
): Promise<PaperItem> {
  return apiJson<PaperItem>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/reading-status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ reading_status: readingStatus }),
    }
  );
}

export async function fetchHighlightsApi(
  paperId: string,
  signal?: AbortSignal
): Promise<PdfHighlightItem[]> {
  const res = await apiJson<PdfHighlightItem[] | { highlights?: PdfHighlightItem[] }>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/highlights`,
    { signal }
  );
  if (Array.isArray(res)) return res;
  return res.highlights ?? [];
}

export async function createHighlightApi(
  paperId: string,
  payload: {
    kind?: HighlightKind;
    font_size?: number;
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
    comment?: string;
    style?: TextBoxStyle | null;
  }
): Promise<PdfHighlightItem> {
  return apiJson<PdfHighlightItem>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/highlights`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function updateHighlightApi(
  id: number,
  payload: {
    color?: HighlightColor;
    comment?: string;
    selected_text?: string;
    font_size?: number;
    rects?: BBox[];
    style?: TextBoxStyle | null;
  }
): Promise<PdfHighlightItem> {
  return apiJson<PdfHighlightItem>(`/api/v1/highlights/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteHighlightApi(id: number): Promise<void> {
  await apiJson<unknown>(`/api/v1/highlights/${id}`, {
    method: 'DELETE',
  });
}

export async function uploadPaperApi(
  file: File,
  title?: string
): Promise<PaperUploadResponse> {
  const formData = new FormData();
  formData.append('file', file);
  if (title && title.trim()) {
    formData.append('title', title.trim());
  }
  return apiJson<PaperUploadResponse>('/api/v1/papers/upload', {
    method: 'POST',
    body: formData,
  });
}

export async function fetchPaperStatusApi(
  paperId: string,
  signal?: AbortSignal
): Promise<PaperStatusResponse> {
  return apiJson<PaperStatusResponse>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/status`,
    { signal }
  );
}

export async function enablePaperAiApi(paperId: string): Promise<PaperStatusResponse> {
  return apiJson<PaperStatusResponse>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/enable-ai`,
    { method: 'POST' }
  );
}

export async function updatePaperProgressApi(
  paperId: string,
  lastPage: number,
  totalPages?: number
): Promise<void> {
  const body: { last_page: number; total_pages?: number } = { last_page: lastPage };
  if (typeof totalPages === 'number' && totalPages > 0) {
    body.total_pages = totalPages;
  }
  await apiJson<unknown>(`/api/v1/papers/${encodeURIComponent(paperId)}/progress`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export async function fetchPaperTocApi(
  paperId: string,
  signal?: AbortSignal
): Promise<TocItem[]> {
  const res = await apiJson<TocItem[] | { toc?: TocItem[] }>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/toc`,
    { signal }
  );
  if (Array.isArray(res)) return res;
  return res.toc ?? [];
}

export async function fetchPaperPdfBufferApi(
  paperId: string,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  return apiArrayBuffer(`/api/v1/papers/${encodeURIComponent(paperId)}/pdf`, signal);
}

export async function fetchAnnotationsApi(
  paperId: string,
  signal?: AbortSignal
): Promise<AnnotationItem[]> {
  const res = await apiJson<AnnotationItem[] | { annotations?: AnnotationItem[] }>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/annotations`,
    { signal }
  );
  if (Array.isArray(res)) return res;
  return res.annotations ?? [];
}

export async function openAnnotationApi(annotationId: string): Promise<OpenAnnotationResponse> {
  return apiJson<OpenAnnotationResponse>(
    `/api/v1/annotations/${encodeURIComponent(annotationId)}`
  );
}

export async function deleteAnnotationApi(annotationId: string): Promise<void> {
  await apiJson<unknown>(`/api/v1/annotations/${encodeURIComponent(annotationId)}`, {
    method: 'DELETE',
  });
}

export async function updateAnnotationApi(
  annotationId: string,
  payload: UpdateAnnotationRequest
): Promise<Partial<AnnotationItem>> {
  return apiJson<Partial<AnnotationItem>>(
    `/api/v1/annotations/${encodeURIComponent(annotationId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchThreadsApi(
  paperId: string,
  signal?: AbortSignal
): Promise<ThreadItem[]> {
  const res = await apiJson<ThreadItem[] | { threads?: ThreadItem[] }>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/threads`,
    { signal }
  );
  if (Array.isArray(res)) return res;
  return res.threads ?? [];
}

export async function openThreadApi(threadId: string): Promise<OpenThreadResponse> {
  return apiJson<OpenThreadResponse>(`/api/v1/threads/${encodeURIComponent(threadId)}`);
}

export async function renameThreadApi(
  threadId: string,
  title: string
): Promise<ThreadItem> {
  return apiJson<ThreadItem>(`/api/v1/threads/${encodeURIComponent(threadId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  });
}

export async function updateThreadPinApi(
  threadId: string,
  payload: UpdateThreadPinPayload
): Promise<UpdateThreadPinResponse> {
  return apiJson<UpdateThreadPinResponse>(
    `/api/v1/threads/${encodeURIComponent(threadId)}/pin`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }
  );
}

export async function deleteThreadApi(threadId: string): Promise<void> {
  await apiJson<unknown>(`/api/v1/threads/${encodeURIComponent(threadId)}`, {
    method: 'DELETE',
  });
}

export async function compactThreadApi(threadId: string): Promise<CompactThreadResponse> {
  return apiJson<CompactThreadResponse>(
    `/api/v1/threads/${encodeURIComponent(threadId)}/compact`,
    { method: 'POST' }
  );
}

export async function interruptRunApi(runId: string, error?: string): Promise<void> {
  await apiJson<unknown>(`/api/v1/runs/${encodeURIComponent(runId)}/interrupt`, {
    method: 'POST',
    body: JSON.stringify(error ? { error } : {}),
  });
}

export async function fetchUsageSummaryApi(): Promise<UsageSummary> {
  const raw = await apiJson<Record<string, unknown>>('/api/v1/usage/summary');
  const num = (...keys: string[]): number => {
    for (const k of keys) {
      const val = raw[k];
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      if (typeof val === 'string' && val.trim() !== '') {
        const parsed = Number(val);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return 0;
  };
  const promptTokens = num('total_prompt_tokens', 'totalPromptTokens', 'prompt_tokens', 'promptTokens');
  const completionTokens = num(
    'total_completion_tokens',
    'totalCompletionTokens',
    'completion_tokens',
    'completionTokens'
  );
  const cachedTokens = num('total_cached_tokens', 'totalCachedTokens', 'cached_tokens', 'cachedTokens');
  const rawHitRate =
    raw.avg_cache_hit_rate ??
    raw.avgCacheHitRate ??
    raw.cache_hit_rate ??
    raw.cacheHitRate;
  const computedRate =
    typeof rawHitRate === 'number'
      ? rawHitRate
      : promptTokens > 0
        ? Math.round((cachedTokens / promptTokens) * 1000) / 10
        : 0;

  const rawRoutes = Array.isArray(raw.by_route ?? raw.byRoute)
    ? ((raw.by_route ?? raw.byRoute) as Record<string, unknown>[])
    : [];
  const by_route = rawRoutes.map((item) => {
    const rNum = (...keys: string[]): number => {
      for (const k of keys) {
        const v = item[k];
        if (typeof v === 'number' && Number.isFinite(v)) return v;
      }
      return 0;
    };
    return {
      route: String(item.route ?? 'other'),
      calls: rNum('calls'),
      llm_calls: rNum('llm_calls', 'llmCalls'),
      prompt_tokens: rNum('prompt_tokens', 'promptTokens'),
      completion_tokens: rNum('completion_tokens', 'completionTokens'),
      total_tokens: rNum('total_tokens', 'totalTokens'),
      cached_tokens: rNum('cached_tokens', 'cachedTokens'),
      sent_images: rNum('sent_images', 'sentImages'),
    };
  });

  return {
    total_calls: num('total_calls', 'totalCalls', 'call_count'),
    total_llm_calls: num('total_llm_calls', 'totalLlmCalls'),
    total_tokens: num('total_tokens', 'totalTokens'),
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    cached_tokens: cachedTokens,
    avg_cache_hit_rate: computedRate,
    avg_duration_ms: num('avg_duration_ms', 'avgDurationMs'),
    total_sent_images: num('total_sent_images', 'totalSentImages'),
    by_route,
  };
}
