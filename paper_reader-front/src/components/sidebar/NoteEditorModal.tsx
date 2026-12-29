import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Bold,
  Check,
  Code,
  Columns2,
  Eye,
  FileCode2,
  Heading2,
  Italic,
  Link2,
  List,
  ListTodo,
  Loader2,
  NotebookPen,
  PenLine,
  Pin,
  PinOff,
  Quote,
  Sigma,
  SquareSigma,
  Table2,
  X,
} from 'lucide-react';
import { formatClientError } from '../../api/client';
import { MarkdownContent } from '../MarkdownContent';

export type NoteEditorViewMode = 'edit' | 'split' | 'preview';

export interface NoteEditorTarget {
  kind: 'annotation' | 'highlight' | 'note_tag';
  id: string | number;
  page?: number | null;
  modalTitle: string;
  badgeText: string;
  badgeBg?: string;
  badgeColor?: string;
  metaText?: string;
  /** 是否允许在编辑精读笔记时点击 × 解除区域绑定（转为全篇主题笔记）。 */
  allowClearRegion?: boolean;
  initialTitle: string;
  titlePlaceholder: string;
  titleRequired?: boolean;
  titleMaxLength?: number;
  titleHint?: string;
  initialValue: string;
  placeholder: string;
}

export interface NoteEditorSavePayload {
  title: string;
  note: string;
  titleChanged: boolean;
  noteChanged: boolean;
  clearRegion?: boolean;
}

interface NoteEditorModalProps {
  target: NoteEditorTarget | null;
  onClose: () => void;
  onSave: (target: NoteEditorTarget, payload: NoteEditorSavePayload) => Promise<void>;
}

interface ToolbarAction {
  key: string;
  label: string;
  icon: typeof Bold;
  kind: 'wrap' | 'line' | 'block';
  prefix: string;
  suffix?: string;
  placeholder: string;
}

const TOOLBAR_ACTIONS: ToolbarAction[] = [
  {
    key: 'bold',
    label: '加粗',
    icon: Bold,
    kind: 'wrap',
    prefix: '**',
    suffix: '**',
    placeholder: '加粗文本',
  },
  {
    key: 'italic',
    label: '斜体',
    icon: Italic,
    kind: 'wrap',
    prefix: '*',
    suffix: '*',
    placeholder: '斜体文本',
  },
  {
    key: 'heading',
    label: '二级标题',
    icon: Heading2,
    kind: 'line',
    prefix: '## ',
    placeholder: '小节标题',
  },
  {
    key: 'list',
    label: '无序列表',
    icon: List,
    kind: 'line',
    prefix: '- ',
    placeholder: '列表要点',
  },
  {
    key: 'todo',
    label: '待办清单',
    icon: ListTodo,
    kind: 'line',
    prefix: '- [ ] ',
    placeholder: '待办事项',
  },
  {
    key: 'quote',
    label: '引用',
    icon: Quote,
    kind: 'line',
    prefix: '> ',
    placeholder: '引用或核心观点',
  },
  {
    key: 'code',
    label: '行内代码',
    icon: Code,
    kind: 'wrap',
    prefix: '`',
    suffix: '`',
    placeholder: 'code',
  },
  {
    key: 'codeblock',
    label: '代码块',
    icon: FileCode2,
    kind: 'block',
    prefix: '```\n',
    suffix: '\n```',
    placeholder: '代码片段',
  },
  {
    key: 'math-inline',
    label: '行内公式',
    icon: Sigma,
    kind: 'wrap',
    prefix: '$',
    suffix: '$',
    placeholder: 'x_i',
  },
  {
    key: 'math-block',
    label: '块级公式',
    icon: SquareSigma,
    kind: 'block',
    prefix: '$$\n',
    suffix: '\n$$',
    placeholder: 'E = mc^2',
  },
  {
    key: 'table',
    label: '插入表格',
    icon: Table2,
    kind: 'block',
    prefix: '| 维度 | 说明 |\n| --- | --- |\n| ',
    suffix: ' | 内容 |',
    placeholder: '方法',
  },
  {
    key: 'link',
    label: '超链接',
    icon: Link2,
    kind: 'wrap',
    prefix: '[',
    suffix: '](https://)',
    placeholder: '链接文字',
  },
];

const VIEW_MODES: Array<{ key: NoteEditorViewMode; label: string; icon: typeof Eye }> = [
  { key: 'edit', label: '编辑', icon: PenLine },
  { key: 'split', label: '分屏', icon: Columns2 },
  { key: 'preview', label: '预览', icon: Eye },
];

export function NoteEditorModal({ target, onClose, onSave }: NoteEditorModalProps) {
  const [titleDraft, setTitleDraft] = useState('');
  const [draft, setDraft] = useState('');
  const [viewMode, setViewMode] = useState<NoteEditorViewMode>('split');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [regionCleared, setRegionCleared] = useState(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // 目标切换时重置标题、草稿与 UI 状态，保证不会串稿
  const targetKey = target ? `${target.kind}:${target.id}` : null;
  const [prevTargetKey, setPrevTargetKey] = useState<string | null>(null);
  if (targetKey !== prevTargetKey) {
    setPrevTargetKey(targetKey);
    if (target) {
      setTitleDraft(target.initialTitle);
      setDraft(target.initialValue);
      setViewMode('split');
      setSaving(false);
      setErrorMsg(null);
      setConfirmDiscard(false);
      setRegionCleared(false);
    }
  }

  const titleChanged = target ? titleDraft !== target.initialTitle : false;
  const noteChanged = target ? draft !== target.initialValue : false;
  const isDirty = titleChanged || noteChanged || regionCleared;

  useEffect(() => {
    if (!target) return;
    if (viewMode === 'preview') return;
    const raf = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [targetKey, target, viewMode]);

  useEffect(() => {
    if (!target) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [target]);

  const requestClose = () => {
    if (saving) return;
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        if (saving) return;
        if (isDirty && !confirmDiscard) {
          setConfirmDiscard(true);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, saving, isDirty, confirmDiscard, onClose]);

  if (!target) return null;

  const handleSave = async () => {
    if (saving) return;
    const trimmedTitle = titleDraft.trim();
    if (target.titleRequired && titleChanged && !trimmedTitle) {
      setErrorMsg('标题不能为空');
      titleInputRef.current?.focus();
      return;
    }
    if (target.titleMaxLength && trimmedTitle.length > target.titleMaxLength) {
      setErrorMsg(`标题不能超过 ${target.titleMaxLength} 个字符`);
      titleInputRef.current?.focus();
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    setConfirmDiscard(false);
    try {
      await onSave(target, {
        title: trimmedTitle,
        note: draft,
        titleChanged,
        noteChanged,
        clearRegion: regionCleared || undefined,
      });
      onClose();
    } catch (err) {
      setErrorMsg(formatClientError(err, '保存失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  const handleTitleKeyDown = (ev: ReactKeyboardEvent<HTMLInputElement>) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      ev.preventDefault();
      void handleSave();
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      if (viewMode === 'preview') {
        setViewMode('split');
      }
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  const handleTextareaKeyDown = (ev: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      ev.preventDefault();
      void handleSave();
      return;
    }
    // 编辑区内按 Tab 插入 2 个空格，避免焦点跳出到工具按钮
    if (ev.key === 'Tab' && !ev.shiftKey) {
      ev.preventDefault();
      const el = ev.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = `${draft.slice(0, start)}  ${draft.slice(end)}`;
      setDraft(next);
      setConfirmDiscard(false);
      window.requestAnimationFrame(() => {
        el.selectionStart = start + 2;
        el.selectionEnd = start + 2;
      });
    }
  };

  const applyToolbarAction = (action: ToolbarAction) => {
    if (viewMode === 'preview') {
      setViewMode('split');
    }
    const el = textareaRef.current;
    const start = el ? el.selectionStart : draft.length;
    const end = el ? el.selectionEnd : draft.length;
    const selected = draft.slice(start, end);
    const body = selected || action.placeholder;

    let insertion = '';
    let selStart = start;
    let selEnd = start;

    if (action.kind === 'wrap') {
      const suffix = action.suffix ?? '';
      insertion = `${action.prefix}${body}${suffix}`;
      selStart = start + action.prefix.length;
      selEnd = selStart + body.length;
    } else if (action.kind === 'line') {
      const needLeadingNewline = start > 0 && draft[start - 1] !== '\n';
      const lead = needLeadingNewline ? '\n' : '';
      const lines = body
        .split('\n')
        .map((line) => `${action.prefix}${line}`)
        .join('\n');
      insertion = `${lead}${lines}`;
      selStart = start + lead.length + action.prefix.length;
      selEnd = start + insertion.length;
    } else {
      const needLeadingNewline = start > 0 && draft[start - 1] !== '\n';
      const lead = needLeadingNewline ? '\n\n' : '';
      const suffix = action.suffix ?? '';
      const tail = end < draft.length && draft[end] !== '\n' ? '\n' : '';
      insertion = `${lead}${action.prefix}${body}${suffix}${tail}`;
      selStart = start + lead.length + action.prefix.length;
      selEnd = selStart + body.length;
    }

    const next = `${draft.slice(0, start)}${insertion}${draft.slice(end)}`;
    setDraft(next);
    setConfirmDiscard(false);
    setErrorMsg(null);

    window.requestAnimationFrame(() => {
      const targetEl = textareaRef.current;
      if (!targetEl) return;
      targetEl.focus();
      targetEl.setSelectionRange(selStart, selEnd);
    });
  };

  // 通过 Portal 逃逸 LeftSidebar 内 .ios-tab-enter 的 transform 层叠限制，
  // 并在遮罩节点显式挂 themed-shell，完整继承 paper / sepia / night 三套主题覆写。
  return createPortal(
    <div
      className="themed-shell fixed inset-0 z-50 ios-modal-backdrop flex items-center justify-center p-4"
      onClick={requestClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={target.modalTitle}
        className="ios-modal-enter w-full max-w-[960px] h-[min(700px,86vh)] bg-white border border-black/10 rounded-[22px] shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#ECEAE4] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[10px] bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309] shrink-0">
              <NotebookPen className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[15px] font-semibold text-[#1C1917] tracking-[-0.01em]">
                  {target.modalTitle}
                </h2>
                {target.page && target.page >= 1 && !regionCleared ? (
                  <>
                    <span
                      style={
                        target.badgeBg || target.badgeColor
                          ? { backgroundColor: target.badgeBg, color: target.badgeColor }
                          : undefined
                      }
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#FEF3C7] text-[#92400E] text-[10.5px] font-semibold font-mono tabular-nums"
                    >
                      <Pin className="w-2.5 h-2.5 shrink-0" />
                      <span>P.{target.page}</span>
                    </span>
                    {target.allowClearRegion && (
                      <button
                        type="button"
                        onClick={() => setRegionCleared(true)}
                        title="取下图钉，转为全篇主题笔记"
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#FEF2F2] hover:border-[#FECACA] text-[10.5px] text-[#57606A] hover:text-[#DC2626] cursor-pointer transition-colors"
                      >
                        <PinOff className="w-2.5 h-2.5" />
                        <span>取下图钉</span>
                      </button>
                    )}
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] text-[10.5px] font-medium">
                    <span>全篇主题</span>
                    {regionCleared && target.page && (
                      <button
                        type="button"
                        onClick={() => setRegionCleared(false)}
                        className="text-[#B45309] hover:underline cursor-pointer"
                      >
                        撤销取下
                      </button>
                    )}
                  </span>
                )}
                <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#F5F3EE] border border-[#E6E4DD] text-[#57606A] text-[10.5px] font-medium">
                  {target.badgeText}
                </span>
                {target.metaText && (
                  <span className="text-[11px] font-mono text-[#8C959F]">
                    {target.metaText}
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-[#78716C] mt-0.5">
                支持 Markdown 排版、表格、代码块与 LaTeX 公式（行内 $...$ / 块级 $$...$$）
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={requestClose}
            title="关闭 (Esc)"
            aria-label="关闭"
            className="ios-press p-1.5 rounded-lg text-[#57534E] hover:bg-[#F5F3EE] disabled:opacity-40 cursor-pointer transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Editable Title Row */}
        <div className="px-5 py-2.5 bg-[#FAF9F6] border-b border-[#ECEAE4] shrink-0 flex items-center gap-2.5">
          <label
            htmlFor="note-editor-title-input"
            className="text-[11.5px] font-medium text-[#78716C] shrink-0"
          >
            标题
          </label>
          <input
            ref={titleInputRef}
            id="note-editor-title-input"
            type="text"
            value={titleDraft}
            maxLength={target.titleMaxLength}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            onChange={(e) => {
              setTitleDraft(e.target.value);
              if (confirmDiscard) setConfirmDiscard(false);
              if (errorMsg) setErrorMsg(null);
            }}
            onKeyDown={handleTitleKeyDown}
            placeholder={target.titlePlaceholder}
            className="ios-input flex-1 min-w-0 h-8 px-2.5 rounded-lg text-[13px] font-medium text-[#1F2328] placeholder:text-[#8C959F] bg-white"
          />
          {target.titleHint && (
            <span className="hidden lg:inline text-[10.5px] text-[#8C959F] shrink-0">
              {target.titleHint}
            </span>
          )}
        </div>

        {/* Markdown Toolbar + View Mode Switcher */}
        <div className="px-4 py-2 bg-white border-b border-[#ECEAE4] flex items-center justify-between gap-3 shrink-0 flex-wrap">
          <div className="flex items-center gap-0.5 flex-wrap">
            {TOOLBAR_ACTIONS.map((action) => {
              const Icon = action.icon;
              return (
                <button
                  key={action.key}
                  type="button"
                  title={action.label}
                  aria-label={action.label}
                  onClick={() => applyToolbarAction(action)}
                  className="ios-press p-1.5 rounded-lg text-[#57606A] hover:text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer transition-colors"
                >
                  <Icon className="w-3.5 h-3.5" />
                </button>
              );
            })}
          </div>

          <div
            role="tablist"
            aria-label="编辑视图切换"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#F5F3EE] border border-[#E6E4DD] shrink-0"
          >
            {VIEW_MODES.map((mode) => {
              const Icon = mode.icon;
              const active = viewMode === mode.key;
              return (
                <button
                  key={mode.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setViewMode(mode.key)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium cursor-pointer transition-all ${
                    active
                      ? 'bg-white text-[#1C1917] shadow-xs'
                      : 'text-[#57606A] hover:text-[#1C1917]'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{mode.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Workspace: Edit / Split / Preview */}
        <div
          className={`flex-1 min-h-0 overflow-hidden grid ${
            viewMode === 'split'
              ? 'grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[#ECEAE4]'
              : 'grid-cols-1'
          }`}
        >
          {viewMode !== 'preview' && (
            <div className="flex flex-col min-h-0 bg-white">
              <textarea
                ref={textareaRef}
                value={draft}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (confirmDiscard) setConfirmDiscard(false);
                  if (errorMsg) setErrorMsg(null);
                }}
                onKeyDown={handleTextareaKeyDown}
                placeholder={target.placeholder}
                className="flex-1 w-full min-h-0 p-4 resize-none bg-transparent text-[#1F2328] placeholder:text-[#8C959F] font-mono text-[13.5px] leading-relaxed focus:outline-none overflow-y-auto"
              />
            </div>
          )}

          {viewMode !== 'edit' && (
            <div className="flex flex-col min-h-0 bg-white overflow-y-auto p-4">
              {draft.trim() ? (
                <MarkdownContent
                  content={draft}
                  className="markdown-note-preview"
                />
              ) : (
                <div className="h-full flex items-center justify-center text-[12.5px] text-[#8C959F] text-center leading-relaxed">
                  这里将实时预览 Markdown 排版效果
                  <br />
                  支持标题、列表、表格、代码块与 LaTeX 公式
                </div>
              )}
            </div>
          )}
        </div>

        {/* Inline Error or Unsaved Changes Bar */}
        {errorMsg && (
          <div className="px-5 py-2 bg-[#FEF2F2] border-t border-[#FECACA] flex items-center gap-2 text-[12px] text-[#B91C1C] shrink-0">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{errorMsg}</span>
          </div>
        )}

        {confirmDiscard && (
          <div className="px-5 py-2 bg-[#FFFBEB] border-t border-[#FDE68A] flex items-center justify-between gap-3 text-[12px] text-[#92400E] shrink-0">
            <span>你有尚未保存的修改，确定放弃并关闭吗？</span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="h-7 px-2.5 rounded-lg border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] text-[11.5px] text-[#1F2328] cursor-pointer"
              >
                继续编辑
              </button>
              <button
                type="button"
                onClick={onClose}
                className="h-7 px-2.5 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[11.5px] font-medium cursor-pointer"
              >
                放弃修改
              </button>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="px-5 py-3 bg-[#FAF9F6] border-t border-[#ECEAE4] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 text-[11.5px] text-[#78716C] flex-wrap">
            <span className="font-mono tabular-nums">{draft.length} 字</span>
            {isDirty && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] text-[10.5px] font-medium">
                未保存
              </span>
            )}
            <span className="hidden sm:inline text-[#8C959F]">
              · Ctrl/Cmd + Enter 保存 · Esc 关闭
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={saving}
              onClick={requestClose}
              className="ios-press h-8 px-3.5 rounded-xl border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] disabled:opacity-50 text-[12.5px] font-medium text-[#57606A] cursor-pointer transition-colors"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="ios-press h-8 px-4 rounded-xl bg-[#D97706] hover:bg-[#B45309] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>{saving ? '保存中…' : '保存'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
