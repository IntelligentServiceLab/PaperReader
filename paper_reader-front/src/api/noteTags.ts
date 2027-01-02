import type {
  AppendNoteTagPayload,
  CreateNoteTagPayload,
  NoteTagItem,
  OrganizeNotePreviewPayload,
  OrganizeNotePreviewResponse,
  UpdateNoteTagPayload,
} from '../types/workbench';
import { apiJson } from './client';

export async function fetchNoteTagsApi(
  paperId: string,
  signal?: AbortSignal
): Promise<NoteTagItem[]> {
  const res = await apiJson<NoteTagItem[] | { note_tags?: NoteTagItem[] }>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/note-tags`,
    { signal }
  );
  if (Array.isArray(res)) return res;
  return res.note_tags ?? [];
}

export async function createNoteTagApi(
  paperId: string,
  payload: CreateNoteTagPayload
): Promise<NoteTagItem> {
  return apiJson<NoteTagItem>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/note-tags`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function updateNoteTagApi(
  id: number,
  payload: UpdateNoteTagPayload
): Promise<NoteTagItem> {
  return apiJson<NoteTagItem>(`/api/v1/note-tags/${encodeURIComponent(String(id))}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function appendNoteTagApi(
  id: number,
  payload: AppendNoteTagPayload
): Promise<NoteTagItem> {
  return apiJson<NoteTagItem>(
    `/api/v1/note-tags/${encodeURIComponent(String(id))}/append`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function deleteNoteTagApi(id: number): Promise<void> {
  await apiJson<unknown>(`/api/v1/note-tags/${encodeURIComponent(String(id))}`, {
    method: 'DELETE',
  });
}

export async function organizeNotePreviewApi(
  paperId: string,
  payload: OrganizeNotePreviewPayload,
  signal?: AbortSignal
): Promise<OrganizeNotePreviewResponse> {
  return apiJson<OrganizeNotePreviewResponse>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/note-tags/organize-preview`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    }
  );
}
