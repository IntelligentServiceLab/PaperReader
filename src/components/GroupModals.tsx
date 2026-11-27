import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Crown,
  FileText,
  Loader2,
  Share2,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import {
  sharePaperToGroupApi,
  updateGroupPaperApi,
  type ShareGroupPaperPayload,
  type UpdateGroupPaperPayload,
} from '../api/groups';
import { listPapersApi } from '../api/papers';
import type {
  GroupDetail,
  GroupMemberItem,
  GroupPaperItem,
  GroupRecommendScope,
  PaperItem,
} from '../types/workbench';
import { formatRelativeTime } from '../utils/format';

interface GroupMembersModalProps {
  open: boolean;
  group: GroupDetail;
  onClose: () => void;
}

export function GroupMembersModal({ open, group, onClose }: GroupMembersModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const sortedMembers = [...group.members].sort((a, b) => {
    if (a.role === b.role) return a.username.localeCompare(b.username, 'zh-CN');
    return a.role === 'LEADER' ? -1 : 1;
  });

  return (
    <div
      className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="ios-modal-enter w-full max-w-[460px] max-h-[82vh] flex flex-col bg-white overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E6E4DD] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#1F2328]">小组成员</h2>
              <p className="text-[11.5px] text-[#57606A]">共 {sortedMembers.length} 位成员</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="p-1.5 rounded-lg text-[#57606A] hover:bg-[#F5F3EE] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-2 overflow-y-auto flex-1">
          {sortedMembers.map((member) => (
            <div
              key={member.user_id || member.username}
              className="px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E6E4DD] flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`w-8 h-8 rounded-full text-[12px] font-semibold flex items-center justify-center shrink-0 ${
                    member.role === 'LEADER'
                      ? 'bg-[#D97706] text-white'
                      : 'bg-[#FEF3C7] text-[#B45309] border border-[#FDE68A]'
                  }`}
                >
                  {member.username.slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] font-medium text-[#1F2328] truncate">
                      {member.username}
                    </span>
                    {member.role === 'LEADER' && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] text-[10px] font-semibold">
                        <Crown className="w-2.5 h-2.5" />
                        <span>组长</span>
                      </span>
                    )}
                  </div>
                  {member.joined_at && (
                    <div className="text-[11px] text-[#8C959F]">
                      加入于 {formatRelativeTime(member.joined_at)}
                    </div>
                  )}
                </div>
              </div>
              <span className="text-[11px] text-[#78716C] shrink-0">
                {member.role === 'LEADER' ? '组长' : '成员'}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

interface LeaderRecommendationFieldsProps {
  members: GroupMemberItem[];
  disabled: boolean;
  isRecommended: boolean;
  onIsRecommendedChange: (v: boolean) => void;
  recommendScope: GroupRecommendScope;
  onRecommendScopeChange: (v: GroupRecommendScope) => void;
  selectedUserIds: number[];
  onToggleUserId: (userId: number) => void;
  guideNote: string;
  onGuideNoteChange: (v: string) => void;
}

function LeaderRecommendationFields({
  members,
  disabled,
  isRecommended,
  onIsRecommendedChange,
  recommendScope,
  onRecommendScopeChange,
  selectedUserIds,
  onToggleUserId,
  guideNote,
  onGuideNoteChange,
}: LeaderRecommendationFieldsProps) {
  return (
    <div className="p-3.5 rounded-2xl bg-[#FAF9F6] border border-[#E6E4DD] space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#D97706]" />
          <div>
            <div className="text-[13px] font-semibold text-[#1F2328]">设为组长推荐</div>
            <div className="text-[11px] text-[#78716C]">
              在小组上方推荐区高亮展示，方便伙伴优先共读
            </div>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isRecommended}
          disabled={disabled}
          onClick={() => onIsRecommendedChange(!isRecommended)}
          className={`relative w-10.5 h-6 rounded-full transition-colors cursor-pointer disabled:opacity-50 shrink-0 ${
            isRecommended ? 'bg-[#D97706]' : 'bg-[#D6D3CD]'
          }`}
        >
          <span
            className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
              isRecommended ? 'translate-x-4.5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      {isRecommended && (
        <div className="space-y-3 pt-1 border-t border-[#E6E4DD]">
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#57534E]">推荐范围</div>
            <div className="ios-segment inline-flex items-center w-full">
              <button
                type="button"
                disabled={disabled}
                onClick={() => onRecommendScopeChange('ALL')}
                className={`ios-press flex-1 h-8 rounded-[9px] text-[12px] font-medium cursor-pointer ${
                  recommendScope === 'ALL'
                    ? 'ios-segment-active'
                    : 'text-[#57606A] hover:text-[#1F2328]'
                }`}
              >
                推荐给全组
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onRecommendScopeChange('SPECIFIC')}
                className={`ios-press flex-1 h-8 rounded-[9px] text-[12px] font-medium cursor-pointer ${
                  recommendScope === 'SPECIFIC'
                    ? 'ios-segment-active'
                    : 'text-[#57606A] hover:text-[#1F2328]'
                }`}
              >
                指定成员
              </button>
            </div>
          </div>

          {recommendScope === 'SPECIFIC' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-[#57534E]">选择推荐对象</span>
                <span className="text-[11px] text-[#8C959F]">
                  已选 {selectedUserIds.length} 人
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto p-1">
                {members.map((member) => {
                  const selected = selectedUserIds.includes(member.user_id);
                  return (
                    <button
                      key={member.user_id}
                      type="button"
                      disabled={disabled}
                      onClick={() => onToggleUserId(member.user_id)}
                      className={`ios-press h-7.5 px-2.5 rounded-full text-[12px] font-medium border inline-flex items-center gap-1.5 cursor-pointer ${
                        selected
                          ? 'bg-[#D97706] border-[#D97706] text-white shadow-2xs'
                          : 'bg-white border-[#E6E4DD] text-[#57606A] hover:border-[#D97706]/50 hover:text-[#1F2328]'
                      }`}
                    >
                      {selected && <Check className="w-3 h-3" />}
                      <span>{member.username}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="guideNoteInput" className="block text-[12px] font-medium text-[#57534E]">
              推荐语 / 导读笔记（选填）
            </label>
            <textarea
              id="guideNoteInput"
              rows={3}
              maxLength={500}
              disabled={disabled}
              value={guideNote}
              onChange={(e) => onGuideNoteChange(e.target.value)}
              placeholder="例如：重点关注第 3 节的实验对比框架与消融分析…"
              className="ios-input w-full px-3 py-2 text-[12.5px] bg-white resize-none"
            />
          </div>
        </div>
      )}
    </div>
  );
}

interface ShareGroupPaperModalProps {
  open: boolean;
  group: GroupDetail;
  existingPaperIds: Set<string>;
  onClose: () => void;
  onShared: (paper: GroupPaperItem) => void;
}

export function ShareGroupPaperModal({
  open,
  group,
  existingPaperIds,
  onClose,
  onShared,
}: ShareGroupPaperModalProps) {
  const [myPapers, setMyPapers] = useState<PaperItem[]>([]);
  const [loadingShelf, setLoadingShelf] = useState(false);
  const [selectedPaperId, setSelectedPaperId] = useState('');
  const [isRecommended, setIsRecommended] = useState(false);
  const [recommendScope, setRecommendScope] = useState<GroupRecommendScope>('ALL');
  const [selectedUserIds, setSelectedUserIds] = useState<number[]>([]);
  const [guideNote, setGuideNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isLeader = group.my_role === 'LEADER';

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSelectedPaperId('');
    setIsRecommended(false);
    setRecommendScope('ALL');
    setSelectedUserIds([]);
    setGuideNote('');

    let cancelled = false;
    setLoadingShelf(true);
    listPapersApi()
      .then((list) => {
        if (cancelled) return;
        const available = list.filter((p) => !existingPaperIds.has(p.paper_id));
        setMyPapers(available);
        if (available.length > 0) {
          setSelectedPaperId(available[0].paper_id);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '加载个人书架论文失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingShelf(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, existingPaperIds]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const toggleUserId = (uid: number) => {
    setSelectedUserIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (!selectedPaperId) {
      setError('请选择一篇需要共享的论文');
      return;
    }
    if (isLeader && isRecommended && recommendScope === 'SPECIFIC' && selectedUserIds.length === 0) {
      setError('请选择至少一位推荐成员');
      return;
    }

    const payload: ShareGroupPaperPayload = { paper_id: selectedPaperId };
    if (isLeader) {
      payload.is_recommended = isRecommended;
      if (isRecommended) {
        payload.recommended_user_ids =
          recommendScope === 'SPECIFIC' ? selectedUserIds : [];
        if (guideNote.trim()) {
          payload.guide_note = guideNote.trim();
        }
      }
    }

    setSubmitting(true);
    try {
      const created = await sharePaperToGroupApi(group.id, payload);
      onShared(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '共享论文失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="ios-modal-enter w-full max-w-[520px] max-h-[88vh] flex flex-col bg-white overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E6E4DD] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
              <Share2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#1F2328]">共享我的论文</h2>
              <p className="text-[11.5px] text-[#57606A]">
                将个人书架中的论文同步分享给「{group.name}」
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="关闭"
            className="p-1.5 rounded-lg text-[#57606A] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4 overflow-y-auto flex-1">
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12px]">
              {error}
            </div>
          )}

          <div className="space-y-2">
            <label className="block text-[12.5px] font-medium text-[#57534E]">
              选择尚未共享到本组的论文
            </label>

            {loadingShelf ? (
              <div className="py-8 flex items-center justify-center gap-2 text-[12.5px] text-[#57606A]">
                <Loader2 className="w-4 h-4 animate-spin text-[#D97706]" />
                <span>正在加载个人书架…</span>
              </div>
            ) : myPapers.length === 0 ? (
              <div className="p-4 rounded-2xl bg-[#FAF9F6] border border-[#E6E4DD] text-center space-y-1">
                <p className="text-[12.5px] text-[#57606A]">
                  个人书架中没有可新共享的论文（或已全部共享到本组）
                </p>
                <p className="text-[11.5px] text-[#8C959F]">
                  你可以先在「我的书架」上传新的 PDF 论文后再来分享
                </p>
              </div>
            ) : (
              <div className="max-h-52 overflow-y-auto space-y-1.5 pr-0.5">
                {myPapers.map((p) => {
                  const selected = selectedPaperId === p.paper_id;
                  const title = p.title || p.alias_title || p.original_title || p.file_name || p.paper_id;
                  return (
                    <button
                      key={p.paper_id}
                      type="button"
                      disabled={submitting}
                      onClick={() => setSelectedPaperId(p.paper_id)}
                      className={`w-full text-left px-3 py-2.5 rounded-xl border transition-colors flex items-start justify-between gap-2.5 cursor-pointer ${
                        selected
                          ? 'bg-[#FFFBEB] border-[#D97706] shadow-2xs'
                          : 'bg-[#FAF9F6] border-[#E6E4DD] hover:border-[#D97706]/50'
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <FileText
                          className={`w-4 h-4 shrink-0 mt-0.5 ${
                            selected ? 'text-[#D97706]' : 'text-[#8C959F]'
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[#1F2328] line-clamp-1">
                            {title}
                          </div>
                          <div className="text-[11px] text-[#8C959F] mt-0.5">
                            {p.total_pages ? `${p.total_pages} 页` : 'PDF 论文'}
                            {p.parse_status ? ` · ${p.parse_status === 'READY' ? 'AI 已就绪' : p.parse_status}` : ''}
                          </div>
                        </div>
                      </div>
                      {selected && <Check className="w-4 h-4 text-[#D97706] shrink-0 mt-0.5" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {isLeader && myPapers.length > 0 && (
            <LeaderRecommendationFields
              members={group.members}
              disabled={submitting}
              isRecommended={isRecommended}
              onIsRecommendedChange={setIsRecommended}
              recommendScope={recommendScope}
              onRecommendScopeChange={setRecommendScope}
              selectedUserIds={selectedUserIds}
              onToggleUserId={toggleUserId}
              guideNote={guideNote}
              onGuideNoteChange={setGuideNote}
            />
          )}

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="ios-press h-9 px-4 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[12.5px] text-[#57606A] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || !selectedPaperId}
              className="ios-press h-9 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>确认共享</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface EditGroupRecommendModalProps {
  paper: GroupPaperItem | null;
  group: GroupDetail;
  onClose: () => void;
  onSaved: (updated: GroupPaperItem) => void;
}

export function EditGroupRecommendModal({
  paper,
  group,
  onClose,
  onSaved,
}: EditGroupRecommendModalProps) {
  const [isRecommended, setIsRecommended] = useState(false);
  const [recommendScope, setRecommendScope] = useState<GroupRecommendScope>('ALL');
  const [selectedUserIds, setSelectedUserIds] = useState<number[]>([]);
  const [guideNote, setGuideNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!paper) return;
    setIsRecommended(paper.is_recommended);
    setRecommendScope(paper.recommend_scope === 'SPECIFIC' ? 'SPECIFIC' : 'ALL');
    setSelectedUserIds(paper.recommended_members.map((m) => m.user_id).filter((id) => id > 0));
    setGuideNote(paper.guide_note ?? '');
    setError(null);
  }, [paper]);

  useEffect(() => {
    if (!paper) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paper, saving, onClose]);

  if (!paper) return null;

  const toggleUserId = (uid: number) => {
    setSelectedUserIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);

    if (isRecommended && recommendScope === 'SPECIFIC' && selectedUserIds.length === 0) {
      setError('请选择至少一位推荐成员');
      return;
    }

    const payload: UpdateGroupPaperPayload = {
      is_recommended: isRecommended,
      recommended_user_ids:
        isRecommended && recommendScope === 'SPECIFIC' ? selectedUserIds : [],
      guide_note: isRecommended ? guideNote.trim() : '',
    };

    setSaving(true);
    try {
      const updated = await updateGroupPaperApi(group.id, paper.paper_id, payload);
      onSaved(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新推荐设置失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="ios-modal-enter w-full max-w-[500px] max-h-[88vh] flex flex-col bg-white overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E6E4DD] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[#1F2328]">编辑组长推荐</h2>
              <p className="text-[11.5px] text-[#57606A] truncate">{paper.title}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="关闭"
            className="p-1.5 rounded-lg text-[#57606A] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4 overflow-y-auto flex-1">
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12px]">
              {error}
            </div>
          )}

          <LeaderRecommendationFields
            members={group.members}
            disabled={saving}
            isRecommended={isRecommended}
            onIsRecommendedChange={setIsRecommended}
            recommendScope={recommendScope}
            onRecommendScopeChange={setRecommendScope}
            selectedUserIds={selectedUserIds}
            onToggleUserId={toggleUserId}
            guideNote={guideNote}
            onGuideNoteChange={setGuideNote}
          />

          <div className="pt-1 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="ios-press h-9 px-4 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[12.5px] text-[#57606A] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="ios-press h-9 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>保存设置</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
