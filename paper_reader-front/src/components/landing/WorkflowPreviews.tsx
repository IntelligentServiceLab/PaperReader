import { useState } from 'react';
import {
  Check,
  Crop,
  FileDown,
  Folder,
  Languages,
  MessageSquare,
  Pin,
  Sparkles,
} from 'lucide-react';

/* -------------------------------------------------------------------------
 * Step 01: 在读书架 / 合集文件夹切换预览
 * ------------------------------------------------------------------------- */
type LibraryTab = 'shelf' | 'collection';

const SHELF_PAPERS = [
  {
    id: 'p1',
    title: 'Attention Is All You Need',
    meta: 'NeurIPS · 15 页',
    progress: 78,
    folder: '基础架构',
    tag: '精读中',
    tagClass: 'tag-pill-amber',
    dedup: true,
  },
  {
    id: 'p2',
    title: 'Deep Residual Learning',
    meta: 'CVPR · 12 页',
    progress: 45,
    folder: '视觉模型',
    tag: '待复盘',
    tagClass: 'tag-pill-slate',
    dedup: false,
  },
  {
    id: 'p3',
    title: 'An Image is Worth 16×16 Words',
    meta: 'ICLR · 22 页',
    progress: 92,
    folder: '视觉模型',
    tag: '核心参考',
    tagClass: 'tag-pill-green',
    dedup: true,
  },
  {
    id: 'p4',
    title: 'LoRA: Low-Rank Adaptation',
    meta: 'ICLR · 14 页',
    progress: 24,
    folder: '高效微调',
    tag: '微调',
    tagClass: 'tag-pill-slate',
    dedup: false,
  },
];

export function StepLibraryPreview() {
  const [tab, setTab] = useState<LibraryTab>('shelf');

  const items =
    tab === 'shelf'
      ? SHELF_PAPERS
      : SHELF_PAPERS.filter((item) => item.folder === '视觉模型');

  return (
    <div className="ios-card p-4 sm:p-5 space-y-3.5 min-h-[270px] flex flex-col">
      <div className="flex items-center justify-between gap-2">
        <div className="ios-segment inline-flex items-center" role="tablist" aria-label="书架预览视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'shelf'}
            onClick={() => setTab('shelf')}
            className={`ios-press px-2.5 py-1 rounded-[9px] text-[11.5px] font-medium cursor-pointer ${
              tab === 'shelf'
                ? 'ios-segment-active'
                : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
            }`}
          >
            在读书架 (4/9)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'collection'}
            onClick={() => setTab('collection')}
            className={`ios-press px-2.5 py-1 rounded-[9px] text-[11.5px] font-medium cursor-pointer inline-flex items-center gap-1 ${
              tab === 'collection'
                ? 'ios-segment-active'
                : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
            }`}
          >
            <Folder className="w-3 h-3 text-[var(--amber-accent)]" />
            <span>视觉模型</span>
          </button>
        </div>
      </div>

      {tab === 'collection' && (
        <div className="text-[11px] text-[var(--text-faint)] flex items-center gap-1.5 px-1 ios-tab-enter">
          <span>论文库</span>
          <span>/</span>
          <span className="text-[var(--text-main)] font-medium">视觉模型</span>
          <span className="ml-auto tabular-nums">{items.length} 篇</span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 ios-tab-enter" key={tab}>
        {items.map((paper) => (
          <div
            key={paper.id}
            className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2 hover:border-[var(--amber-tint-border)] transition-colors"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-[var(--text-main)] leading-snug line-clamp-1">
                  {paper.title}
                </div>
                <div className="text-[10.5px] text-[var(--text-faint)] mt-0.5">{paper.meta}</div>
              </div>
              {paper.dedup && (
                <span className="shrink-0 text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-sub)] font-mono">
                  秒传
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-sub)]">
                <Folder className="w-2.5 h-2.5 text-[var(--amber-accent)]" />
                {paper.folder}
              </span>
              <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-medium ${paper.tagClass}`}>
                {paper.tag}
              </span>
            </div>

            <div className="h-1.5 rounded-full bg-[var(--bg-muted)] overflow-hidden">
              <div
                className="h-full rounded-full bg-[#D97706] transition-all duration-300"
                style={{ width: `${paper.progress}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------
 * Step 02: 划词快译气泡 / 多选区联合问答预览
 * ------------------------------------------------------------------------- */
type ReadingTab = 'translate' | 'multiregion';

export function StepReadingPreview() {
  const [tab, setTab] = useState<ReadingTab>('translate');
  const [appendMode, setAppendMode] = useState(false);
  const [selectedChip, setSelectedChip] = useState<'#1' | '#2'>('#1');

  return (
    <div className="ios-card p-4 sm:p-5 space-y-3.5 min-h-[270px] flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="ios-segment inline-flex items-center" role="tablist" aria-label="精读互动预览">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'translate'}
            onClick={() => setTab('translate')}
            className={`ios-press px-2.5 py-1 rounded-[9px] text-[11.5px] font-medium cursor-pointer inline-flex items-center gap-1 ${
              tab === 'translate'
                ? 'ios-segment-active'
                : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
            }`}
          >
            <Languages className="w-3 h-3 text-[var(--amber-accent)]" />
            <span>划词快译</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'multiregion'}
            onClick={() => setTab('multiregion')}
            className={`ios-press px-2.5 py-1 rounded-[9px] text-[11.5px] font-medium cursor-pointer inline-flex items-center gap-1 ${
              tab === 'multiregion'
                ? 'ios-segment-active'
                : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
            }`}
          >
            <Crop className="w-3 h-3 text-[var(--amber-accent)]" />
            <span>多选区问答</span>
          </button>
        </div>
      </div>

      {tab === 'translate' ? (
        <div className="space-y-3 ios-tab-enter" key="reading-translate">
          <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[12px] leading-[1.85] text-[var(--text-sub)]">
            CNNs encode strong{' '}
            <mark className="px-1 rounded bg-[var(--amber-tint-bg-hover)] text-[var(--amber-ink)] border border-[var(--amber-tint-border)] font-medium">
              inductive bias
            </mark>
            , while deeper nets rely on{' '}
            <button
              type="button"
              onClick={() => setAppendMode((v) => !v)}
              className={`px-1 rounded transition-colors cursor-pointer ${
                appendMode
                  ? 'bg-[var(--amber-tint-bg-hover)] text-[var(--amber-ink)] font-medium underline decoration-[var(--amber-accent)]'
                  : 'underline decoration-dashed decoration-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-main)]'
              }`}
              title="点击演示拼接连翻"
            >
              residual connection
            </button>{' '}
            across blocks.
          </div>

          <div className="p-3.5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--amber-tint-border)] shadow-[0_10px_28px_rgba(28,25,23,0.07)] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--amber-ink)] inline-flex items-center gap-1">
                <Languages className="w-3 h-3" />
                临时译窗
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setAppendMode(false)}
                  className={`ios-press px-2 py-0.5 rounded-md text-[10.5px] font-medium cursor-pointer ${
                    !appendMode
                      ? 'bg-[var(--amber-tint-bg-hover)] text-[var(--amber-ink)]'
                      : 'text-[var(--text-faint)] hover:text-[var(--text-main)]'
                  }`}
                >
                  单选
                </button>
                <button
                  type="button"
                  onClick={() => setAppendMode(true)}
                  className={`ios-press px-2 py-0.5 rounded-md text-[10.5px] font-medium cursor-pointer ${
                    appendMode
                      ? 'bg-[var(--amber-tint-bg-hover)] text-[var(--amber-ink)]'
                      : 'text-[var(--text-faint)] hover:text-[var(--text-main)]'
                  }`}
                >
                  连翻
                </button>
              </div>
            </div>

            <div className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] text-[11px] font-mono text-[var(--text-sub)]">
              {appendMode ? 'inductive bias + residual connection' : 'inductive bias'}
            </div>
            <p className="text-[12px] leading-relaxed text-[var(--text-main)]">
              {appendMode
                ? '归纳偏置 + 残差连接：前者是结构先验，后者借跨层直连缓解梯度退化。'
                : '归纳偏置：模型在未见样本上泛化所依赖的结构先验。'}
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-3 ios-tab-enter" key="reading-multi">
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setSelectedChip('#1')}
              className={`ios-press p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                selectedChip === '#1'
                  ? 'border-[var(--amber-accent)] bg-[var(--amber-tint-bg)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)]'
              }`}
            >
              <div className="text-[10px] font-mono font-semibold text-[var(--amber-ink)] mb-1">
                #1 p.3 架构图
              </div>
              <div className="h-14 rounded-lg bg-[var(--bg-surface)] border border-dashed border-[var(--border-strong)] flex items-center justify-center text-[10.5px] text-[var(--text-sub)]">
                高清局部裁图
              </div>
            </button>
            <button
              type="button"
              onClick={() => setSelectedChip('#2')}
              className={`ios-press p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                selectedChip === '#2'
                  ? 'border-[var(--amber-accent)] bg-[var(--amber-tint-bg)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)]'
              }`}
            >
              <div className="text-[10px] font-mono font-semibold text-[var(--amber-ink)] mb-1">
                #2 p.4 公式
              </div>
              <div className="h-14 rounded-lg bg-[var(--bg-surface)] border border-dashed border-[var(--border-strong)] flex items-center justify-center font-serif italic text-[11px] text-[var(--text-main)]">
                L = −Σ yᵢ log(pᵢ)
              </div>
            </button>
          </div>

          <div className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
              <span className="px-1.5 py-0.5 rounded bg-[var(--amber-tint-bg)] border border-[var(--amber-tint-border)] text-[var(--amber-ink)] font-mono">
                #1 p.3
              </span>
              <span className="px-1.5 py-0.5 rounded bg-[var(--amber-tint-bg)] border border-[var(--amber-tint-border)] text-[var(--amber-ink)] font-mono">
                #2 p.4
              </span>
              <span className="text-[var(--text-faint)]">联合提问</span>
            </div>
            <p className="text-[11.5px] leading-relaxed text-[var(--text-main)] flex items-start gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[var(--amber-accent)] shrink-0 mt-0.5" />
              <span>
                {selectedChip === '#1'
                  ? '直读架构图连线，再顺着 #2 损失函数追踪梯度回传。'
                  : '把公式符号逐一对应回 #1 输出头，不脱离图示臆测。'}
              </span>
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------
 * Step 03: 双色图钉（微型论文段落 + 边栏图钉联动）& Markdown 导出预览
 * ------------------------------------------------------------------------- */
type NotesTab = 'pins' | 'markdown';

export function StepNotesPreview() {
  const [tab, setTab] = useState<NotesTab>('pins');
  const [activePin, setActivePin] = useState<'note' | 'chat'>('note');
  const [includeNotes, setIncludeNotes] = useState(true);
  const [includeHighlights, setIncludeHighlights] = useState(true);
  const [includeChat, setIncludeChat] = useState(false);

  const mdLines = [
    '# Attention Is All You Need',
    '',
    ...(includeNotes
      ? ['## 精读笔记', '- **[p.3]** 除以 √dₖ 稳住点积方差。', '']
      : []),
    ...(includeHighlights
      ? ['## 划线高亮', '> "jointly attend to information from different subspaces"', '']
      : []),
    ...(includeChat
      ? ['## AI 对话', '- 相比 RNN，取消时间步递推实现并行 [E1]。', '']
      : []),
  ];

  return (
    <div className="ios-card p-4 sm:p-5 space-y-3.5 min-h-[270px] flex flex-col">
      <div className="flex items-center justify-between gap-2">
        <div className="ios-segment inline-flex items-center" role="tablist" aria-label="笔记与导出预览">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'pins'}
            onClick={() => setTab('pins')}
            className={`ios-press px-2.5 py-1 rounded-[9px] text-[11.5px] font-medium cursor-pointer inline-flex items-center gap-1 ${
              tab === 'pins'
                ? 'ios-segment-active'
                : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
            }`}
          >
            <Pin className="w-3 h-3 text-[var(--amber-accent)]" />
            <span>双色图钉</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'markdown'}
            onClick={() => setTab('markdown')}
            className={`ios-press px-2.5 py-1 rounded-[9px] text-[11.5px] font-medium cursor-pointer inline-flex items-center gap-1 ${
              tab === 'markdown'
                ? 'ios-segment-active'
                : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
            }`}
          >
            <FileDown className="w-3 h-3 text-[var(--amber-accent)]" />
            <span>导出预览</span>
          </button>
        </div>
      </div>

      {tab === 'pins' ? (
        <div className="space-y-2.5 ios-tab-enter flex-1 flex flex-col justify-between" key="notes-pins">
          {/* 微型纸面 + 边栏双色图钉与原文句高亮联动 */}
          <div className="rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] p-3 space-y-2.5">
            <div className="flex items-start gap-2.5">
              <button
                type="button"
                onClick={() => setActivePin('note')}
                title="点击查看琥珀笔记图钉"
                className={`ios-press mt-0.5 w-6 h-6 rounded-full border flex items-center justify-center shrink-0 cursor-pointer transition-all ${
                  activePin === 'note'
                    ? 'bg-[var(--amber-tint-bg-hover)] border-[var(--amber-accent)] text-[var(--amber-ink)] scale-105'
                    : 'bg-[var(--amber-tint-bg)] border-[var(--amber-tint-border)] text-[var(--amber-ink)] opacity-75'
                }`}
              >
                <Pin className="w-3 h-3" />
              </button>
              <p
                onClick={() => setActivePin('note')}
                className={`text-[11.5px] leading-relaxed rounded-lg px-2 py-1 cursor-pointer transition-colors ${
                  activePin === 'note'
                    ? 'bg-[var(--amber-tint-bg)] text-[var(--text-main)] ring-1 ring-[var(--amber-tint-border)]'
                    : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                We scale the dot products by{' '}
                <span className="font-mono text-[11px] font-medium">1/√dₖ</span> to keep gradients well-behaved.
              </p>
            </div>

            <div className="flex items-start gap-2.5">
              <button
                type="button"
                onClick={() => setActivePin('chat')}
                title="点击查看青绿对话图钉"
                className={`ios-press mt-0.5 w-6 h-6 rounded-full border flex items-center justify-center shrink-0 cursor-pointer transition-all ${
                  activePin === 'chat'
                    ? 'bg-[var(--info-tint-bg-strong)] border-[var(--info-accent)] text-[var(--info-tint-text)] scale-105'
                    : 'bg-[var(--info-tint-bg)] border-[var(--info-tint-border)] text-[var(--info-tint-text)] opacity-75'
                }`}
              >
                <MessageSquare className="w-3 h-3" />
              </button>
              <p
                onClick={() => setActivePin('chat')}
                className={`text-[11.5px] leading-relaxed rounded-lg px-2 py-1 cursor-pointer transition-colors ${
                  activePin === 'chat'
                    ? 'bg-[var(--info-tint-bg)] text-[var(--text-main)] ring-1 ring-[var(--info-tint-border)]'
                    : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                Multi-head attention projects queries and keys into{' '}
                <span className="underline decoration-dotted">h parallel subspaces</span>.
              </p>
            </div>
          </div>

          <div
            className={`p-3 rounded-xl border bg-[var(--bg-surface)] space-y-1 transition-colors ${
              activePin === 'note'
                ? 'border-[var(--amber-tint-border)]'
                : 'border-[var(--info-tint-border)]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span
                className={`font-semibold ${
                  activePin === 'note' ? 'text-[var(--amber-ink)]' : 'text-[var(--info-tint-text)]'
                }`}
              >
                {activePin === 'note' ? '琥珀图钉 · 精读笔记' : '青绿图钉 · 全局对话'}
              </span>
              <span className="text-[10px] text-[var(--text-faint)] font-mono">彼此解耦</span>
            </div>
            <p className="text-[11.5px] leading-relaxed text-[var(--text-main)]">
              {activePin === 'note'
                ? '删对话不损笔记；AI 梳理先给对比预览，确认后落盘。'
                : '原位锚定历史追问，轻点图钉即可回看当时语境。'}
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5 ios-tab-enter" key="notes-md">
          <div className="flex flex-wrap gap-2">
            {[
              { label: '精读笔记', checked: includeNotes, toggle: () => setIncludeNotes((v) => !v) },
              {
                label: '划线高亮',
                checked: includeHighlights,
                toggle: () => setIncludeHighlights((v) => !v),
              },
              { label: 'AI 对话', checked: includeChat, toggle: () => setIncludeChat((v) => !v) },
            ].map((opt) => (
              <button
                key={opt.label}
                type="button"
                onClick={opt.toggle}
                aria-pressed={opt.checked}
                className={`ios-press px-2 py-1 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                  opt.checked
                    ? 'bg-[var(--amber-tint-bg)] border-[var(--amber-tint-border)] text-[var(--amber-ink)]'
                    : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-faint)]'
                }`}
              >
                <span
                  className={`w-3.5 h-3.5 rounded flex items-center justify-center border ${
                    opt.checked
                      ? 'bg-[var(--amber-tint-bg-hover)] border-[var(--amber-accent)] text-[var(--amber-ink)]'
                      : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
                  }`}
                >
                  {opt.checked && <Check className="w-2.5 h-2.5" />}
                </span>
                {opt.label}
              </button>
            ))}
          </div>
          <pre className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] leading-[1.7] font-mono text-[var(--text-main)] overflow-x-auto m-0">
            {mdLines.length <= 2 ? '# 请至少勾选一项内容导出' : mdLines.join('\n').trim()}
          </pre>
        </div>
      )}
    </div>
  );
}
