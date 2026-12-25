import type {
  BatchOrganizePayload,
  BatchOrganizeResponse,
  CollectionItem,
  PaperTagItem,
  TagColor,
} from '../types/workbench';
import { apiJson } from './client';

export async function listCollectionsApi(): Promise<CollectionItem[]> {
  const res = await apiJson<CollectionItem[]>('/api/v1/collections');
  return Array.isArray(res) ? res : [];
}

export async function createCollectionApi(payload: {
  name: string;
  parent_id?: number | null;
  sort_order?: number;
}): Promise<CollectionItem> {
  return apiJson<CollectionItem>('/api/v1/collections', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateCollectionApi(
  id: number,
  payload: {
    name?: string;
    parent_id?: number | null;
    move_to_root?: boolean;
    sort_order?: number;
  }
): Promise<CollectionItem> {
  return apiJson<CollectionItem>(`/api/v1/collections/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteCollectionApi(id: number): Promise<{
  deleted: boolean;
  deleted_collection_ids: number[];
}> {
  return apiJson<{ deleted: boolean; deleted_collection_ids: number[] }>(
    `/api/v1/collections/${id}`,
    { method: 'DELETE' }
  );
}

export async function listTagsApi(): Promise<PaperTagItem[]> {
  const res = await apiJson<PaperTagItem[]>('/api/v1/tags');
  return Array.isArray(res) ? res : [];
}

export async function createTagApi(payload: {
  name: string;
  color: TagColor;
}): Promise<PaperTagItem> {
  return apiJson<PaperTagItem>('/api/v1/tags', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateTagApi(
  id: number,
  payload: {
    name?: string;
    color?: TagColor;
  }
): Promise<PaperTagItem> {
  return apiJson<PaperTagItem>(`/api/v1/tags/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteTagApi(id: number): Promise<void> {
  await apiJson<unknown>(`/api/v1/tags/${id}`, { method: 'DELETE' });
}

export async function setPaperCollectionsApi(
  paperId: string,
  collectionIds: number[]
): Promise<{ paper_id: string; collection_ids: number[] }> {
  return apiJson<{ paper_id: string; collection_ids: number[] }>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/collections`,
    {
      method: 'PUT',
      body: JSON.stringify({ collection_ids: collectionIds }),
    }
  );
}

export async function setPaperTagsApi(
  paperId: string,
  tagIds: number[]
): Promise<{ paper_id: string; tag_ids: number[] }> {
  return apiJson<{ paper_id: string; tag_ids: number[] }>(
    `/api/v1/papers/${encodeURIComponent(paperId)}/tags`,
    {
      method: 'PUT',
      body: JSON.stringify({ tag_ids: tagIds }),
    }
  );
}

export async function batchOrganizePapersApi(
  payload: BatchOrganizePayload
): Promise<BatchOrganizeResponse> {
  return apiJson<BatchOrganizeResponse>('/api/v1/papers/batch-organize', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
