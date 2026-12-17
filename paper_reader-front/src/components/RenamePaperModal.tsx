import { useEffect, useState, type FormEvent } from 'react';
import { Loader2, Pencil, RotateCcw, X } from 'lucide-react';
import { renamePaperApi } from '../api/papers';
import type { PaperItem } from '../types/workbench';

interface RenamePaperModalProps {
  paper: PaperItem | null;
  onClose: () => void;
  onSaved: (updated: PaperItem) => void;
}

export function RenamePaperModal({ paper, onClose, onSaved }: RenamePaperModalProps) {
  const [aliasTitle, setAliasTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!paper) return;
    setAliasTitle(paper.alias_title ?? paper.title ?? '');
    setError(null);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paper, saving, onClose]);

  if (!paper) return null;

  const originalTitle =
    paper.original_title || paper.file_name || paper.paper_id;

  const submitAlias = async (nextAlias: string) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await renamePaperApi(paper.paper_id, nextAlias);
      const merged: PaperItem = {
        ...paper,
        ...updated,
        alias_title: nextAlias ? nextAlias : null,
        title:
          updated?.title ||
          (nextAlias ? nextAlias : originalTitle),
      };
      onSaved(merged);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitAlias(aliasTitle.trim());
  };

  return (
    <div
      className="ios-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        className="ios-modal-enter w-full max-w-[440px] max-h-[calc(100dvh-2rem)] flex flex-col bg-white overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#E6E4DD] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7.5 h-7.5 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
              <Pencil className="w-3.5 h-3.5" />
            </div>
            <h2 className="text-[14.5px] font-semibold text-[#1F2328]">重命名论文别名</h2>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            title="关闭"
            className="p-1.5 rounded-md text-[#57606A] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-[12.5px]">
              {error}
            </div>
          )}

          <div className="px-3 py-2 rounded-lg bg-[#FAF9F6] border border-[#E6E4DD]">
            <div className="text-[11px] text-[#8C959F]">原标题 / 文件名</div>
            <div className="mt-0.5 text-[12.5px] text-[#57606A] break-all">
              {originalTitle}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="aliasInput" className="block text-[12px] font-medium text-[#57606A]">
              自定义显示标题（仅对你自己的书架生效）
            </label>
            <input
              id="aliasInput"
              type="text"
              autoFocus
              maxLength={255}
              disabled={saving}
              value={aliasTitle}
              onChange={(e) => setAliasTitle(e.target.value)}
              placeholder="输入论文别名，留空则恢复原标题"
              className="ios-input w-full h-10 px-3 text-[13.5px]"
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => void submitAlias('')}
              className="ios-press h-9 px-3 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] disabled:opacity-45 text-[12.5px] text-[#57606A] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>清空并恢复原标题</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="ios-press h-9 px-3 rounded-xl border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] disabled:opacity-45 text-[13px] text-[#57606A] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="ios-press h-9 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-45 text-white text-[13px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>保存</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
