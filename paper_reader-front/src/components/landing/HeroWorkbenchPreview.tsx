import { useState } from 'react';
import {
  BookOpen,
  FileText,
  Layers,
  MessageSquare,
  Pin,
  Sparkles,
  StickyNote,
} from 'lucide-react';

type PreviewViewMode = 'original' | 'bilingual' | 'translation';
type EvidenceId = 'E1' | 'E2';
type TocId = '3.1' | '3.2' | '3.3';

const VIEW_MODES: Array<{ id: PreviewViewMode; label: string }> = [
  { id: 'original', label: '原文' },
  { id: 'bilingual', label: '中英对照' },
  { id: 'translation', label: '纯译文' },
];

const ZOOM_LEVELS = [100, 125, 150] as const;

const TOC_ITEMS: Array<{ id: TocId; code: string; label: string; page: string }> = [
  { id: '3.1', code: '3.1', label: 'Encoder & Decoder', page: 'p.2' },
  { id: '3.2', code: '3.2', label: 'Multi-Head Attention', page: 'p.3' },
  { id: '3.3', code: '3.3', label: 'Position-wise FFN', page: 'p.4' },
];

const SECTION_META: Record<
  TocId,
  {
    en: string;
    zh: string;
    headingZh: string;
    caption: string;
    formula: string;
  }
> = {
  '3.1': {
    en: 'The encoder is composed of a stack of N = 6 identical layers, each with a multi-head attention and a feed-forward sub-layer.',
    zh: '编码器由 6 层结构相同的模块堆叠而成，每层依次包含多头注意力与前馈网络两个子层。',
    headingZh: '3.1 编码器与解码器堆叠',
    caption: '残差连接与层归一化包裹每个子层，使深层信号稳定传递。',
    formula: 'LayerNorm(x + Sublayer(x))',
  },
  '3.2': {
    en: 'For large values of dₖ, the dot products grow large in magnitude, pushing the softmax function into regions with extremely small gradients.',
    zh: '当 dₖ 较大时，点积幅值随之放大，将 Softmax 推入梯度极小的饱和区域。',
    headingZh: '3.2 缩放点积注意力',
    caption: '进入 Softmax 前先乘 1/√dₖ，使内积方差回归平稳，梯度不再枯竭。',
    formula: 'Attention(Q, K, V) = softmax(QKᵀ / √dₖ) · V',
  },
  '3.3': {
    en: 'Each layer in our encoder and decoder contains a fully connected feed-forward network applied identically to each position.',
    zh: '每一层编码器与解码器都包含一个逐位置共享的全连接前馈网络。',
    headingZh: '3.3 逐位置前馈网络',
    caption: '两层线性变换间嵌入 ReLU 激活，赋予每个词元独立的非线性表达。',
    formula: 'FFN(x) = max(0, xW₁ + b₁)W₂ + b₂',
  },
};

/**
 * 几何对齐校验过的 Scaled Dot-Product Attention 简图：
 * - MatMul(QK): x=22..98, y=62..82
 * - Scale:      x=18..102, y=30..50
 * - Softmax:    x=120..170, y=30..50
 * - MatMul(Out):x=192..242, y=28..52
 * - V 竖线:     x=217, y=94..54（与左侧注释区保持 >30px 间距，零穿线）
 */
function TransformerDiagramSvg({ highlighted }: { highlighted: boolean }) {
  return (
    <svg
      viewBox="0 0 288 106"
      className="w-full h-auto block max-h-[118px]"
      role="img"
      aria-label="Scaled Dot-Product Attention 简图"
    >
      <defs>
        <marker
          id="landing-arrow"
          viewBox="0 0 10 10"
          refX="8.5"
          refY="5"
          markerWidth="4.8"
          markerHeight="4.8"
          orient="auto"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--text-faint)" />
        </marker>
      </defs>

      <g stroke="var(--text-faint)" strokeWidth="1.2" fill="none">
        {/* Q & K straight into bottom of MatMul(QK) */}
        <path d="M 40 91 L 40 84" markerEnd="url(#landing-arrow)" />
        <path d="M 80 91 L 80 84" markerEnd="url(#landing-arrow)" />
        {/* MatMul(QK) -> Scale */}
        <path d="M 60 62 L 60 52" markerEnd="url(#landing-arrow)" />
        {/* Scale -> Softmax */}
        <path d="M 102 40 L 118 40" markerEnd="url(#landing-arrow)" />
        {/* Softmax -> MatMul(Out) */}
        <path d="M 170 40 L 190 40" markerEnd="url(#landing-arrow)" />
        {/* V -> bottom of MatMul(Out) */}
        <path d="M 217 91 L 217 54" markerEnd="url(#landing-arrow)" />
        {/* MatMul(Out) -> Out */}
        <path d="M 242 40 L 260 40" markerEnd="url(#landing-arrow)" />
      </g>

      {/* Input / Output labels */}
      <text x="40" y="102" textAnchor="middle" fill="var(--text-sub)" fontSize="9.5" fontFamily="ui-monospace, SFMono-Regular, monospace">
        Q
      </text>
      <text x="80" y="102" textAnchor="middle" fill="var(--text-sub)" fontSize="9.5" fontFamily="ui-monospace, SFMono-Regular, monospace">
        K
      </text>
      <text x="217" y="102" textAnchor="middle" fill="var(--text-sub)" fontSize="9.5" fontFamily="ui-monospace, SFMono-Regular, monospace">
        V
      </text>
      <text x="274" y="43" textAnchor="middle" fill="var(--text-sub)" fontSize="8.5" fontFamily="ui-monospace, SFMono-Regular, monospace">
        Out
      </text>

      {/* MatMul(QK) */}
      <rect
        x="22"
        y="62"
        width="76"
        height="20"
        rx="5"
        fill="var(--bg-surface)"
        stroke="var(--border-strong)"
        strokeWidth="1"
      />
      <text x="60" y="75" textAnchor="middle" fill="var(--text-main)" fontSize="8.5" fontWeight="500">
        MatMul
      </text>

      {/* Scale */}
      <rect
        x="18"
        y="30"
        width="84"
        height="20"
        rx="5"
        fill={highlighted ? 'var(--amber-tint-bg-hover)' : 'var(--amber-tint-bg)'}
        stroke="var(--amber-accent)"
        strokeWidth={highlighted ? '1.6' : '1.1'}
      />
      <text x="60" y="43" textAnchor="middle" fill="var(--amber-ink)" fontSize="8.5" fontWeight="600">
        Scale (1/√dₖ)
      </text>

      {/* Softmax */}
      <rect
        x="120"
        y="30"
        width="50"
        height="20"
        rx="5"
        fill="var(--bg-surface)"
        stroke="var(--border-strong)"
        strokeWidth="1"
      />
      <text x="145" y="43" textAnchor="middle" fill="var(--text-main)" fontSize="8.2" fontWeight="500">
        Softmax
      </text>

      {/* MatMul(Out) */}
      <rect
        x="192"
        y="28"
        width="50"
        height="24"
        rx="5"
        fill="var(--bg-surface)"
        stroke="var(--border-strong)"
        strokeWidth="1"
      />
      <text x="217" y="43" textAnchor="middle" fill="var(--text-main)" fontSize="8.5" fontWeight="500">
        MatMul
      </text>

      {/* Clean note parked safely between x=112..200, clear of all paths */}
      <text x="156" y="70" textAnchor="middle" fill="var(--text-faint)" fontSize="7.4">
        维持点积单位方差
      </text>
      <text x="156" y="81" textAnchor="middle" fill="var(--text-faint)" fontSize="7.4">
        避免 Softmax 饱和
      </text>
    </svg>
  );
}

export function HeroWorkbenchPreview() {
  const [viewMode, setViewMode] = useState<PreviewViewMode>('bilingual');
  const [activeEvidence, setActiveEvidence] = useState<EvidenceId | null>(null);
  const [pulseCount, setPulseCount] = useState(0);
  const [activeToc, setActiveToc] = useState<TocId>('3.2');
  const [zoomIdx, setZoomIdx] = useState(1);

  const zoom = ZOOM_LEVELS[zoomIdx];
  const section = SECTION_META[activeToc];

  const handleEvidenceClick = (id: EvidenceId) => {
    setActiveToc('3.2');
    setActiveEvidence((prev) => {
      if (prev === id) return null;
      setPulseCount((c) => c + 1);
      return id;
    });
  };

  const handleTocClick = (id: TocId) => {
    setActiveToc(id);
    if (id !== '3.2') {
      setActiveEvidence(null);
    }
  };

  const cycleZoom = () => {
    setZoomIdx((prev) => (prev + 1) % ZOOM_LEVELS.length);
  };

  const e1Active = activeEvidence === 'E1' && activeToc === '3.2';
  const e2Active = activeEvidence === 'E2' && activeToc === '3.2';

  const evidenceBoxClass = (isActive: boolean) =>
    `relative rounded-xl border p-2.5 transition-all duration-200 ${
      isActive
        ? 'cite-highlight-pulse border-[var(--amber-accent)] bg-[var(--amber-tint-bg)] ring-2 ring-[var(--amber-accent)]/35 shadow-sm'
        : 'border-dashed border-[var(--amber-accent)]/50 bg-[var(--bg-subtle)]'
    }`;

  const textScaleStyle =
    zoom === 100
      ? undefined
      : { fontSize: zoom === 125 ? '1em' : '1.06em' };

  return (
    <div className="ios-card overflow-hidden border border-[var(--border-strong)] shadow-[0_18px_50px_rgba(28,25,23,0.08)] text-left">
      {/* Mock Desktop Window Chrome + Interactive Mode Switch */}
      <div className="px-3 sm:px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-1.5 shrink-0" aria-hidden="true">
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--control-track-bg)]" />
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--control-track-bg)]" />
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--control-track-bg)]" />
          </div>
          <div className="flex items-center gap-1.5 min-w-0 text-[12px] text-[var(--text-sub)]">
            <BookOpen className="w-3.5 h-3.5 text-[var(--amber-accent)] shrink-0" />
            <span className="font-medium text-[var(--text-main)] truncate">
              Attention Is All You Need
            </span>
            <span className="hidden sm:inline text-[var(--text-faint)]">· NeurIPS</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            className="ios-segment inline-flex items-center"
            role="tablist"
            aria-label="演示阅读视图切换"
          >
            {VIEW_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={viewMode === m.id}
                onClick={() => setViewMode(m.id)}
                className={`ios-press px-2.5 py-1 rounded-[9px] text-[11.5px] font-medium cursor-pointer whitespace-nowrap ${
                  viewMode === m.id
                    ? 'ios-segment-active'
                    : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={cycleZoom}
            title="点击切换预览阅读倍率（真实工作台支持 50%–1000%）"
            className="ios-press hidden sm:inline-flex items-center px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--amber-tint-border)] text-[11px] font-mono tabular-nums text-[var(--text-sub)] hover:text-[var(--amber-ink)] cursor-pointer transition-colors"
          >
            {zoom}%
          </button>
        </div>
      </div>

      {/* Three-Pane Interactive Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 lg:min-h-[380px] bg-[var(--bg-surface)]">
        {/* Left Sidebar: Mini TOC & Pins */}
        <aside className="hidden lg:flex lg:col-span-3 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-3 gap-3">
          <div>
            <div className="flex items-center gap-1.5 px-2 mb-1.5 text-[11px] font-semibold text-[var(--text-faint)]">
              <Layers className="w-3 h-3" />
              <span>目录</span>
            </div>
            <div className="space-y-1">
              {TOC_ITEMS.map((item) => {
                const active = activeToc === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleTocClick(item.id)}
                    className={`ios-press w-full px-2 py-1.5 rounded-lg text-left text-[11.5px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      active
                        ? 'bg-[var(--amber-tint-bg)] text-[var(--amber-ink)] border border-[var(--amber-tint-border)] font-medium'
                        : 'text-[var(--text-sub)] hover:bg-[var(--bg-hover)] border border-transparent'
                    }`}
                  >
                    <span className="truncate">
                      {item.code} {item.label}
                    </span>
                    <span className="text-[10px] font-mono text-[var(--text-faint)] shrink-0">
                      {item.page}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="h-px bg-[var(--border-subtle)]" />

          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 px-2 text-[11px] font-semibold text-[var(--text-faint)]">
              <StickyNote className="w-3 h-3" />
              <span>页边图钉</span>
            </div>
            <button
              type="button"
              onClick={() => handleEvidenceClick('E2')}
              className="w-full p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--amber-tint-border)] text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-[var(--amber-ink)] mb-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--amber-accent)]" />
                <span>笔记 · p.4</span>
              </div>
              <p className="text-[11px] text-[var(--text-sub)] line-clamp-2 leading-snug">
                除以 √dₖ 让点积维持单位方差，防止 Softmax 饱和。
              </p>
            </button>
            <button
              type="button"
              onClick={() => handleEvidenceClick('E1')}
              className="w-full p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--info-tint-border)] text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-[var(--info-tint-text)] mb-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--info-accent)]" />
                <span>对话 · p.3</span>
              </div>
              <p className="text-[11px] text-[var(--text-sub)] line-clamp-2 leading-snug">
                对比点积注意力与加性注意力的复杂度差异。
              </p>
            </button>
          </div>
        </aside>

        {/* Center Pane: Interactive Reading Surface */}
        <section
          aria-label="论文纸面微缩预览"
          style={textScaleStyle}
          className="lg:col-span-5 p-3.5 sm:p-4 border-b lg:border-b-0 lg:border-r border-[var(--border-subtle)] flex flex-col gap-3 min-w-0 min-h-[340px]"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-faint)]">
            <span className="inline-flex items-center gap-1 font-medium text-[var(--text-sub)]">
              <FileText className="w-3 h-3 text-[var(--amber-accent)]" />
              <span>
                {viewMode === 'original'
                  ? `原文 · ${activeToc} 节`
                  : viewMode === 'bilingual'
                    ? `中英对照 · ${activeToc} 节`
                    : `纯译文 · ${activeToc} 节`}
              </span>
            </span>
            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--bg-muted)] font-mono">
              {TOC_ITEMS.find((t) => t.id === activeToc)?.page}
            </span>
          </div>

          {viewMode === 'original' && (
            <div className="space-y-3 ios-tab-enter" key={`view-original-${activeToc}`}>
              {activeToc === '3.2' && (
                <div
                  key={e1Active ? `e1-${pulseCount}` : 'e1-idle'}
                  className={evidenceBoxClass(e1Active)}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--amber-tint-bg-hover)] border border-[var(--amber-tint-border)] text-[var(--amber-ink)] text-[10px] font-mono font-semibold">
                      #1 架构图
                    </span>
                    <div className="flex items-center gap-1">
                      <span
                        title="精读笔记图钉"
                        className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-[var(--amber-tint-bg)] border border-[var(--amber-tint-border)] text-[var(--amber-ink)]"
                      >
                        <Pin className="w-2.5 h-2.5" />
                      </span>
                      <span
                        title="全局对话图钉"
                        className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-[var(--info-tint-bg)] border border-[var(--info-tint-border)] text-[var(--info-tint-text)]"
                      >
                        <MessageSquare className="w-2.5 h-2.5" />
                      </span>
                    </div>
                  </div>
                  <TransformerDiagramSvg highlighted={e1Active} />
                  {e1Active && (
                    <div className="mt-1 text-[10.5px] font-medium text-[var(--amber-ink)]">
                      已定位 [E1] · 缩放模块
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2.5 text-[11.5px] leading-relaxed text-[var(--text-main)]">
                <p>{section.en}</p>
                <div
                  key={e2Active ? `e2-orig-${pulseCount}` : 'e2-orig-idle'}
                  className={evidenceBoxClass(e2Active)}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[10px] font-mono text-[var(--text-sub)]">
                      {activeToc === '3.2' ? '#2 公式' : '关键公式'}
                    </span>
                    {e2Active && (
                      <span className="text-[10px] font-medium text-[var(--amber-ink)]">
                        已定位 [E2]
                      </span>
                    )}
                  </div>
                  <div className="py-1.5 text-center font-serif italic text-[12px] text-[var(--text-main)]">
                    {section.formula}
                  </div>
                </div>
              </div>
            </div>
          )}

          {viewMode === 'bilingual' && (
            <div className="space-y-2.5 ios-tab-enter" key={`view-bilingual-${activeToc}`}>
              {activeToc === '3.2' && (
                <div
                  key={e1Active ? `e1-bi-${pulseCount}` : 'e1-bi-idle'}
                  className={evidenceBoxClass(e1Active)}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--amber-tint-bg-hover)] border border-[var(--amber-tint-border)] text-[var(--amber-ink)] text-[10px] font-mono font-semibold">
                      #1 架构图
                    </span>
                    <span className="text-[10px] text-[var(--amber-ink)] font-medium">
                      {e1Active ? '已定位 [E1]' : ''}
                    </span>
                  </div>
                  <TransformerDiagramSvg highlighted={e1Active} />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] leading-relaxed">
                <div className="p-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-sub)]">
                  <div className="text-[10px] font-semibold text-[var(--text-faint)] mb-1">
                    EN
                  </div>
                  {section.en}
                </div>
                <div className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-main)]">
                  <div className="text-[10px] font-semibold text-[var(--amber-ink)] mb-1">
                    ZH
                  </div>
                  {section.zh}
                </div>
              </div>

              <div
                key={e2Active ? `e2-bi-${pulseCount}` : 'e2-bi-idle'}
                className={evidenceBoxClass(e2Active)}
              >
                <div className="flex items-center justify-between gap-2 mb-0.5">
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[10px] font-mono text-[var(--text-sub)]">
                    {activeToc === '3.2' ? '#2 公式' : '关键公式'}
                  </span>
                  <span className="text-[10px] text-[var(--amber-ink)] font-medium">
                    {e2Active ? '已定位 [E2]' : ''}
                  </span>
                </div>
                <div className="py-1 text-center font-serif italic text-[12px] text-[var(--text-main)]">
                  {section.formula}
                </div>
              </div>
            </div>
          )}

          {viewMode === 'translation' && (
            <div
              className="space-y-3 ios-tab-enter max-w-[420px] mx-auto w-full"
              key={`view-trans-${activeToc}`}
            >
              <div className="space-y-1.5">
                <h4 className="text-[13.5px] font-semibold text-[var(--text-main)]">
                  {section.headingZh}
                </h4>
                <p className="text-[12px] leading-[1.85] text-[var(--text-main)]">{section.zh}</p>
              </div>
              <div
                key={e2Active ? `e2-tr-${pulseCount}` : 'e2-tr-idle'}
                className={evidenceBoxClass(e2Active)}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-mono text-[var(--text-faint)]">
                    {activeToc === '3.2' ? '#2 公式' : '公式'}
                  </span>
                  {e2Active && (
                    <span className="text-[10px] font-medium text-[var(--amber-ink)]">
                      已定位 [E2]
                    </span>
                  )}
                </div>
                <div className="py-1.5 text-center font-serif italic text-[12px] text-[var(--text-main)]">
                  {section.formula}
                </div>
              </div>
              <div
                key={e1Active ? `e1-tr-${pulseCount}` : 'e1-tr-idle'}
                className={evidenceBoxClass(e1Active)}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-mono text-[var(--amber-ink)]">
                    {activeToc === '3.2' ? '#1 图示解读' : '要点摘记'}
                  </span>
                  {e1Active && (
                    <span className="text-[10px] font-medium text-[var(--amber-ink)]">
                      已定位 [E1]
                    </span>
                  )}
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--text-sub)]">
                  {section.caption}
                </p>
              </div>
            </div>
          )}
        </section>

        {/* Right Pane: Multimodal AI Assistant */}
        <aside className="lg:col-span-4 p-3.5 sm:p-4 flex flex-col gap-3 bg-[var(--bg-subtle)]/40 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-main)]">
              <Sparkles className="w-3.5 h-3.5 text-[var(--amber-accent)]" />
              <span>AI 助手</span>
            </div>
            <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-faint)]">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--forest-green)]" />
              溯源
            </span>
          </div>

          <div className="ml-4 p-2.5 rounded-2xl rounded-tr-sm bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2 shadow-2xs">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => handleEvidenceClick('E1')}
                className={`ios-press inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-mono cursor-pointer border transition-colors ${
                  e1Active
                    ? 'bg-[var(--amber-tint-bg-hover)] border-[var(--amber-accent)] text-[var(--amber-ink)]'
                    : 'bg-[var(--amber-tint-bg)] border-[var(--amber-tint-border)] text-[var(--amber-ink)]'
                }`}
              >
                #1 架构图
              </button>
              <button
                type="button"
                onClick={() => handleEvidenceClick('E2')}
                className={`ios-press inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-mono cursor-pointer border transition-colors ${
                  e2Active
                    ? 'bg-[var(--amber-tint-bg-hover)] border-[var(--amber-accent)] text-[var(--amber-ink)]'
                    : 'bg-[var(--bg-muted)] border-[var(--border-subtle)] text-[var(--text-sub)]'
                }`}
              >
                #2 公式
              </button>
            </div>
            <p className="text-[11.5px] leading-relaxed text-[var(--text-main)]">
              为什么要除以 √dₖ？结合图中缩放层说明。
            </p>
          </div>

          <div className="mr-2 p-3 rounded-2xl rounded-tl-sm bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2 shadow-2xs flex-1">
            <p className="text-[11.5px] leading-[1.72] text-[var(--text-main)]">
              <strong>Scale</strong> 层位于 <strong>MatMul</strong> 之后，将内积乘以{' '}
              <code>1/√dₖ</code>
              <button
                type="button"
                onClick={() => handleEvidenceClick('E1')}
                aria-pressed={e1Active}
                title="点击定位 [E1] 架构图"
                className="cite-chip"
              >
                [E1]
              </button>
              。若不缩放，方差会随维度放大至 dₖ，把 Softmax 推入梯度饱和区
              <button
                type="button"
                onClick={() => handleEvidenceClick('E2')}
                aria-pressed={e2Active}
                title="点击定位 [E2] 公式"
                className="cite-chip"
              >
                [E2]
              </button>
              。
            </p>
            <div className="pt-1.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[10.5px]">
              <span className="text-[var(--amber-ink)] font-medium">
                {activeEvidence && activeToc === '3.2'
                  ? `已高亮 [${activeEvidence}]，再点取消`
                  : '轻点 [E1] 或 [E2] 定位原文'}
              </span>
              {activeEvidence && (
                <button
                  type="button"
                  onClick={() => setActiveEvidence(null)}
                  className="text-[var(--text-faint)] hover:text-[var(--text-main)] cursor-pointer shrink-0"
                >
                  清除
                </button>
              )}
            </div>
          </div>

          <div className="px-3 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--text-faint)]">
            <span className="truncate">支持粘贴截图与多选区提问…</span>
          </div>
        </aside>
      </div>
    </div>
  );
}
