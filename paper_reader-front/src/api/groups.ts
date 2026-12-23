import type {
  GroupCompletedReader,
  GroupDetail,
  GroupMemberItem,
  GroupPaperItem,
  GroupRecommendScope,
  GroupRecommendedMember,
  GroupRole,
  GroupSummary,
} from '../types/workbench';
import { apiJson } from './client';

export interface CreateGroupPayload {
  name: string;
  description?: string;
}

export interface JoinGroupPayload {
  group_code: string;
}

export interface ShareGroupPaperPayload {
  paper_id: string;
  is_recommended?: boolean;
  recommended_user_ids?: number[];
  guide_note?: string;
}

export interface BatchShareGroupPapersPayload {
  paper_ids: string[];
  is_recommended?: boolean;
  recommended_user_ids?: number[];
  guide_note?: string;
}

export interface UpdateGroupPaperPayload {
  is_recommended?: boolean;
  recommended_user_ids?: number[];
  guide_note?: string;
}

function asRec(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function readStr(rec: Record<string, unknown>, snake: string, camel: string, fallback = ''): string {
  const v = rec[snake] ?? rec[camel];
  return typeof v === 'string' ? v : fallback;
}

function readOptStr(rec: Record<string, unknown>, snake: string, camel: string): string | null {
  const v = rec[snake] ?? rec[camel];
  return typeof v === 'string' && v.trim() ? v : null;
}

function readNum(rec: Record<string, unknown>, snake: string, camel: string, fallback = 0): number {
  const v = rec[snake] ?? rec[camel];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && !Number.isNaN(Number(v))) return Number(v);
  return fallback;
}

function readBool(rec: Record<string, unknown>, snake: string, camel: string): boolean {
  return Boolean(rec[snake] ?? rec[camel]);
}

function normalizeRole(raw: unknown): GroupRole {
  return String(raw ?? '').toUpperCase() === 'LEADER' ? 'LEADER' : 'MEMBER';
}

function normalizeScope(raw: unknown): GroupRecommendScope | null {
  const upper = String(raw ?? '').toUpperCase();
  if (upper === 'ALL') return 'ALL';
  if (upper === 'SPECIFIC') return 'SPECIFIC';
  return null;
}

export function normalizeGroupSummary(raw: unknown): GroupSummary {
  const rec = asRec(raw);
  return {
    id: readNum(rec, 'id', 'groupId'),
    group_code: readOptStr(rec, 'group_code', 'groupCode'),
    name: readStr(rec, 'name', 'name'),
    description: readOptStr(rec, 'description', 'description'),
    my_role: normalizeRole(rec.my_role ?? rec.myRole),
    leader_username: readStr(rec, 'leader_username', 'leaderUsername'),
    member_count: readNum(rec, 'member_count', 'memberCount'),
    paper_count: readNum(rec, 'paper_count', 'paperCount'),
    created_at: readStr(rec, 'created_at', 'createdAt'),
  };
}

function normalizeMember(raw: unknown): GroupMemberItem {
  const rec = asRec(raw);
  return {
    user_id: readNum(rec, 'user_id', 'userId'),
    username: readStr(rec, 'username', 'username'),
    role: normalizeRole(rec.role),
    joined_at: readStr(rec, 'joined_at', 'joinedAt'),
  };
}

export function normalizeGroupDetail(raw: unknown): GroupDetail {
  const rec = asRec(raw);
  const rawMembers = Array.isArray(rec.members) ? rec.members : [];
  return {
    ...normalizeGroupSummary(rec),
    members: rawMembers.map(normalizeMember),
  };
}

export function normalizeGroupPaper(raw: unknown): GroupPaperItem {
  const rec = asRec(raw);
  const rawRecMembers = rec.recommended_members ?? rec.recommendedMembers;
  const recommended_members: GroupRecommendedMember[] = Array.isArray(rawRecMembers)
    ? rawRecMembers.map((m) => {
        const mr = asRec(m);
        return {
          user_id: readNum(mr, 'user_id', 'userId'),
          username: readStr(mr, 'username', 'username'),
        };
      })
    : [];

  const rawCompleted = rec.completed_readers ?? rec.completedReaders;
  const completed_readers: GroupCompletedReader[] = Array.isArray(rawCompleted)
    ? rawCompleted.map((r) => {
        const rr = asRec(r);
        return {
          user_id: readNum(rr, 'user_id', 'userId'),
          username: readStr(rr, 'username', 'username'),
          completed_at: readOptStr(rr, 'completed_at', 'completedAt'),
        };
      })
    : [];

  const fileSizeRaw = rec.file_size_bytes ?? rec.fileSizeBytes;
  const totalPagesRaw = rec.total_pages ?? rec.totalPages;

  const inShelfRaw = rec.in_my_shelf ?? rec.inMyShelf;

  return {
    paper_id: readStr(rec, 'paper_id', 'paperId'),
    title: readStr(rec, 'title', 'title'),
    original_title: readOptStr(rec, 'original_title', 'originalTitle'),
    file_name: readOptStr(rec, 'file_name', 'fileName'),
    file_size_bytes:
      typeof fileSizeRaw === 'number' && Number.isFinite(fileSizeRaw) ? fileSizeRaw : undefined,
    total_pages:
      typeof totalPagesRaw === 'number' && Number.isFinite(totalPagesRaw) ? totalPagesRaw : undefined,
    parse_status: readOptStr(rec, 'parse_status', 'parseStatus') ?? undefined,
    shared_by_user_id: readNum(rec, 'shared_by_user_id', 'sharedByUserId'),
    shared_by_username: readStr(rec, 'shared_by_username', 'sharedByUsername'),
    is_recommended: readBool(rec, 'is_recommended', 'isRecommended'),
    recommend_scope: normalizeScope(rec.recommend_scope ?? rec.recommendScope),
    recommended_members,
    recommended_to_me: readBool(rec, 'recommended_to_me', 'recommendedToMe'),
    guide_note: readOptStr(rec, 'guide_note', 'guideNote'),
    completed_readers,
    my_completed: readBool(rec, 'my_completed', 'myCompleted'),
    in_my_shelf: typeof inShelfRaw === 'boolean' ? inShelfRaw : undefined,
    created_at: readOptStr(rec, 'created_at', 'createdAt') ?? undefined,
    updated_at: readOptStr(rec, 'updated_at', 'updatedAt') ?? undefined,
  };
}

export async function listGroupsApi(): Promise<GroupSummary[]> {
  const res = await apiJson<unknown[] | { groups?: unknown[] }>('/api/v1/groups');
  const rawList = Array.isArray(res) ? res : Array.isArray(res?.groups) ? res.groups : [];
  return rawList.map(normalizeGroupSummary);
}

export async function createGroupApi(payload: CreateGroupPayload): Promise<GroupSummary> {
  const res = await apiJson<unknown>('/api/v1/groups', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return normalizeGroupSummary(res);
}

export async function joinGroupApi(payload: JoinGroupPayload): Promise<GroupSummary> {
  const res = await apiJson<unknown>('/api/v1/groups/join', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return normalizeGroupSummary(res);
}

export async function fetchGroupDetailApi(groupId: number | string): Promise<GroupDetail> {
  const res = await apiJson<unknown>(`/api/v1/groups/${encodeURIComponent(String(groupId))}`);
  return normalizeGroupDetail(res);
}

export async function leaveGroupApi(groupId: number | string): Promise<void> {
  await apiJson<unknown>(`/api/v1/groups/${encodeURIComponent(String(groupId))}/leave`, {
    method: 'DELETE',
  });
}

export async function deleteGroupApi(groupId: number | string): Promise<void> {
  await apiJson<unknown>(`/api/v1/groups/${encodeURIComponent(String(groupId))}`, {
    method: 'DELETE',
  });
}

export async function listGroupPapersApi(groupId: number | string): Promise<GroupPaperItem[]> {
  const res = await apiJson<unknown[] | { papers?: unknown[] }>(
    `/api/v1/groups/${encodeURIComponent(String(groupId))}/papers`
  );
  const rawList = Array.isArray(res) ? res : Array.isArray(res?.papers) ? res.papers : [];
  return rawList.map(normalizeGroupPaper);
}

export async function sharePaperToGroupApi(
  groupId: number | string,
  payload: ShareGroupPaperPayload
): Promise<GroupPaperItem> {
  const res = await apiJson<unknown>(
    `/api/v1/groups/${encodeURIComponent(String(groupId))}/papers`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  return normalizeGroupPaper(res);
}

export async function sharePapersToGroupBatchApi(
  groupId: number | string,
  payload: BatchShareGroupPapersPayload
): Promise<GroupPaperItem[]> {
  const res = await apiJson<unknown[] | { papers?: unknown[] }>(
    `/api/v1/groups/${encodeURIComponent(String(groupId))}/papers/batch`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  const rawList = Array.isArray(res) ? res : Array.isArray(res?.papers) ? res.papers : [];
  return rawList.map(normalizeGroupPaper);
}

export async function updateGroupPaperApi(
  groupId: number | string,
  paperId: string,
  payload: UpdateGroupPaperPayload
): Promise<GroupPaperItem> {
  const res = await apiJson<unknown>(
    `/api/v1/groups/${encodeURIComponent(String(groupId))}/papers/${encodeURIComponent(paperId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }
  );
  return normalizeGroupPaper(res);
}

export async function removeGroupPaperApi(
  groupId: number | string,
  paperId: string
): Promise<void> {
  await apiJson<unknown>(
    `/api/v1/groups/${encodeURIComponent(String(groupId))}/papers/${encodeURIComponent(paperId)}`,
    {
      method: 'DELETE',
    }
  );
}

export async function openGroupPaperApi(
  groupId: number | string,
  paperId: string
): Promise<{ paper_id?: string } | void> {
  return apiJson<{ paper_id?: string } | undefined>(
    `/api/v1/groups/${encodeURIComponent(String(groupId))}/papers/${encodeURIComponent(paperId)}/open`,
    {
      method: 'POST',
    }
  );
}

export async function saveGroupPaperToShelfApi(
  groupId: number | string,
  paperId: string
): Promise<{ paper_id?: string; in_my_shelf?: boolean } | void> {
  return apiJson<{ paper_id?: string; in_my_shelf?: boolean } | undefined>(
    `/api/v1/groups/${encodeURIComponent(String(groupId))}/papers/${encodeURIComponent(paperId)}/save`,
    {
      method: 'POST',
    }
  );
}

export async function resetGroupCodeApi(
  groupId: number | string
): Promise<{ group_code: string | null }> {
  const res = await apiJson<unknown>(
    `/api/v1/groups/${encodeURIComponent(String(groupId))}/reset-code`,
    {
      method: 'POST',
    }
  );
  return {
    group_code: readOptStr(asRec(res), 'group_code', 'groupCode'),
  };
}
