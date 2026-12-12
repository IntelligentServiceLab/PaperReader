import type { AskStreamRequest, SseEvent } from '../types/workbench';
import { ApiError, extractErrorMessage, fetchWithAuth, sanitizeErrorMessage } from './client';

export interface StreamHandlers {
  onStatus?: (stage: string, message: string, runId?: string) => void;
  onToken?: (content: string, runId?: string) => void;
  onDone?: (result: Extract<SseEvent, { type: 'done' }>['result']) => void;
  onError?: (message: string) => void;
}

function processSseFrame(frame: string, handlers: StreamHandlers): boolean {
  const lines = frame.split(/\r?\n/);
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (!dataLines.length) return false;

  const rawJson = dataLines.join('\n').trim();
  if (!rawJson || rawJson === '[DONE]') return false;

  const event = JSON.parse(rawJson) as SseEvent;
  if (event.type === 'status') {
    handlers.onStatus?.(event.stage ?? '', event.message ?? '处理中…', event.run_id);
  } else if (event.type === 'token') {
    handlers.onToken?.(event.content ?? '', event.run_id);
  } else if (event.type === 'done') {
    handlers.onDone?.(event.result);
    return true;
  } else if (event.type === 'error') {
    const errMsg = sanitizeErrorMessage(event.detail ?? event.message ?? '流式生成失败');
    handlers.onError?.(errMsg);
    throw new Error(errMsg);
  }
  return false;
}

export async function streamAskPaperApi(
  paperId: string,
  payload: AskStreamRequest,
  handlers: StreamHandlers,
  signal?: AbortSignal
): Promise<Extract<SseEvent, { type: 'done' }>['result'] | null> {
  const resp = await fetchWithAuth(
    `/api/v1/papers/${encodeURIComponent(paperId)}/ask/stream`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal,
    }
  );

  if (!resp.ok || !resp.body) {
    const message = await extractErrorMessage(resp);
    throw new ApiError(message || `HTTP ${resp.status}`, resp.status);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finalResult: Extract<SseEvent, { type: 'done' }>['result'] | null = null;

  const wrappedHandlers: StreamHandlers = {
    ...handlers,
    onDone: (res) => {
      finalResult = res;
      handlers.onDone?.(res);
    },
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      if (frame.trim()) {
        processSseFrame(frame, wrappedHandlers);
      }
    }
  }

  const trailing = buffer.trim();
  if (trailing) {
    processSseFrame(trailing, wrappedHandlers);
  }

  return finalResult;
}
