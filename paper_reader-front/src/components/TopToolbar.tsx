import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  Hand,
  Maximize2,
  Moon,
  Presentation,
  Search,
  SquareDashedMousePointer,
  Sun,
  SunMedium,
  Type,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  DEFAULT_TRANS_FONT_SCALE,
  MAX_TRANS_FONT_SCALE,
  MAX_ZOOM_SCALE,
  MIN_TRANS_FONT_SCALE,
  TRANS_FONT_SCALE_STEPS,
} from '../pages/workbench/constants';
import type {
  AnnotationLayerVisibility,
  PaperItem,
  ReaderTheme,
  TranslationViewMode,
} from '../types/workbench';

const ZOOM_PRESETS = [0.75, 1.0, 1.25, 1.5, 2.0, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0] as const;

const TRANSLATION_VIEW_OPTIONS: ReadonlyArray<{
  key: TranslationViewMode;
  label: string;
  compactLabel: string;
  hint: string;
}> = [
  { key: 'off', label: '原文', compactLabel: '原文', hint: '仅显示 PDF 原文' },
  { key: 'split', label: '中英对照', compactLabel: '对照', hint: '左侧原文 + 右侧逐块中文翻译' },
  { key: 'only', label: '纯译文', compactLabel: '译文', hint: '仅阅读中文全文译文' },
];

interface TopToolbarProps {
  papers: PaperItem[];
  activePaperId: string | null;
  onSelectPaper: (paperId: string) => void;
  onBackToLibrary: () => void;
  currentPage: number;
  totalPages: number;
  onJumpToPage: (page: number) => void;
  scale: number;
  isFitWidth?: boolean;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onSetScale: (nextScale: number) => void;
  onFitWidth: () => void;
  transFontScale: number;
  onTransFontZoomOut: () => void;
  onTransFontZoomIn: () => void;
  onSetTransFontScale: (nextScale: number) => void;
  panMode: boolean;
  onTogglePanMode: () => void;
  selectMode: boolean;
  onToggleSelectMode: () => void;
  textBoxMode: boolean;
  onToggleTextBoxMode: () => void;
  annotationVisibility: AnnotationLayerVisibility;
  onChangeAnnotationVisibility: (next: AnnotationLayerVisibility) => void;
  onToggleCleanReading: () => void;
  onOpenSearch: () => void;
  translationViewMode: TranslationViewMode;
  onChangeTranslationViewMode: (mode: TranslationViewMode) => void;
  theme: ReaderTheme;
  onCycleTheme: () => void;
  onOpenPpt?: () => void;
}

const THEME_META: Record<ReaderTheme, { label: string; nextHint: string }> = {
  paper: { label: '浅色', nextHint: '当前：纸感浅色（点击切换暖黄护眼）' },
  sepia: { label: '护眼', nextHint: '当前：暖黄护眼（点击切换夜间深色）' },
  night: { label: '夜间', nextHint: '当前：夜间深色（点击切换纸感浅色）' },
};

const GHOST_BTN_BASE =
  'ios-press h-7 rounded-[7px] inline-flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-default transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--amber-accent)]/55';

const GHOST_BTN_IDLE =
  'text-[var(--text-sub)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]';

function ToolbarDivider({ className = '' }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`h-4 w-px bg-[var(--border-subtle)] shrink-0 ${className}`}
    />
  );
}

export function TopToolbar({
  papers,
  activePaperId,
  onSelectPaper,
  onBackToLibrary,
  currentPage,
  totalPages,
  onJumpToPage,
  scale,
  isFitWidth = false,
  onZoomOut,
  onZoomIn,
  onSetScale,
  onFitWidth,
  transFontScale,
  onTransFontZoomOut,
  onTransFontZoomIn,
  onSetTransFontScale,
  panMode,
  onTogglePanMode,
  selectMode,
  onToggleSelectMode,
  textBoxMode,
  onToggleTextBoxMode,
  annotationVisibility,
  onChangeAnnotationVisibility,
  onToggleCleanReading,
  onOpenSearch,
  translationViewMode,
  onChangeTranslationViewMode,
  theme,
  onCycleTheme,
  onOpenPpt,
}: TopToolbarProps) {
  const [editingPage, setEditingPage] = useState(false);
  const [pageInput, setPageInput] = useState('');
  const [paperMenuOpen, setPaperMenuOpen] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const paperMenuRef = useRef<HTMLDivElement | null>(null);
  const zoomMenuRef = useRef<HTMLDivElement | null>(null);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const filterCloseTimerRef = useRef<number | null>(null);

  const openFilterMenu = () => {
    if (filterCloseTimerRef.current !== null) {
      window.clearTimeout(filterCloseTimerRef.current);
      filterCloseTimerRef.current = null;
    }
    setFilterMenuOpen(true);
  };

  const scheduleCloseFilterMenu = () => {
    if (filterCloseTimerRef.current !== null) {
      window.clearTimeout(filterCloseTimerRef.current);
    }
    filterCloseTimerRef.current = window.setTimeout(() => {
      filterCloseTimerRef.current = null;
      setFilterMenuOpen(false);
    }, 150);
  };

  useEffect(() => {
    return () => {
      if (filterCloseTimerRef.current !== null) {
        window.clearTimeout(filterCloseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!paperMenuOpen && !zoomMenuOpen && !filterMenuOpen) return;
    const onDocClick = (ev: MouseEvent) => {
      if (
        paperMenuOpen &&
        paperMenuRef.current &&
        ev.target instanceof Node &&
        !paperMenuRef.current.contains(ev.target)
      ) {
        setPaperMenuOpen(false);
      }
      if (
        zoomMenuOpen &&
        zoomMenuRef.current &&
        ev.target instanceof Node &&
        !zoomMenuRef.current.contains(ev.target)
      ) {
        setZoomMenuOpen(false);
      }
      if (
        filterMenuOpen &&
        filterMenuRef.current &&
        ev.target instanceof Node &&
        !filterMenuRef.current.contains(ev.target)
      ) {
        setFilterMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setPaperMenuOpen(false);
        setZoomMenuOpen(false);
        setFilterMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [paperMenuOpen, zoomMenuOpen, filterMenuOpen]);

  const startEditPage = () => {
    if (totalPages <= 0) return;
    setPageInput(String(currentPage));
    setEditingPage(true);
  };

  const commitPageJump = (e?: FormEvent) => {
    e?.preventDefault();
    setEditingPage(false);
    const parsed = Number.parseInt(pageInput.trim(), 10);
    if (!Number.isNaN(parsed) && totalPages > 0) {
      const clamped = Math.min(Math.max(1, parsed), totalPages);
      onJumpToPage(clamped);
    }
  };

  const themeMeta = THEME_META[theme];
  const activePaper = papers.find((p) => p.paper_id === activePaperId) ?? null;
  const activePaperTitle = activePaper
    ? activePaper.alias_title || activePaper.title || activePaper.paper_id
    : '暂无论文';
  const activePaperTooltip = activePaper
    ? `${activePaperTitle}（${activePaper.annotation_count ?? 0} 条标签，点击切换论文）`
    : '暂无论文';

  const hiddenCount =
    (annotationVisibility.aiAnnotations ? 0 : 1) +
    (annotationVisibility.threadPins === false ? 1 : 0) +
    (annotationVisibility.highlights ? 0 : 1) +
    (annotationVisibility.textBoxes ? 0 : 1);
  const allHidden = hiddenCount === 4;
  const partialHidden = hiddenCount > 0 && hiddenCount < 4;
  const filterOptions: ReadonlyArray<{
    key: keyof AnnotationLayerVisibility;
    label: string;
  }> = [
    { key: 'aiAnnotations', label: '笔记图钉' },
    { key: 'threadPins', label: '对话图钉' },
    { key: 'highlights', label: '高亮 / 下划线' },
    { key: 'textBoxes', label: '文字框' },
  ];

  // 夜间模式下弱化激活态陶土底色浓度，避免与右侧杏花青视图分段控件产生色彩竞争
  const activeGhostBtnClass =
    theme === 'night'
      ? 'bg-[var(--amber-tint-bg)] text-[var(--amber-ink)] ring-1 ring-inset ring-[var(--amber-tint-border)] font-medium'
      : 'bg-[var(--amber-tint-bg-hover)] text-[var(--amber-ink)] ring-1 ring-inset ring-[var(--amber-tint-border)] font-medium';

  return (
    <header className="ios-glass-bar h-11 px-3 xl:px-4 flex items-center justify-between lg:grid lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-2 lg:gap-3 shrink-0 select-none z-20 max-lg:overflow-x-auto no-scrollbar">
      {/* Left zone: Back + borderless document switcher */}
      <div className="flex items-center gap-1.5 min-w-0 shrink-0 lg:shrink">
        <button
          type="button"
          onClick={onBackToLibrary}
          title="返回我的论文书架（AI 配置、文档、用量、账号管理与删除论文均在书架页）"
          aria-label="返回书架"
          className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} px-2 gap-1 text-[12px] font-medium shrink-0`}
        >
          <ArrowLeft className="w-[15px] h-[15px]" />
          <span className="hidden sm:inline">书架</span>
        </button>

        <ToolbarDivider className="mx-0.5" />

        {/* 自定义无边框论文切换浮层：避免原生 <select> 双箭头与暗色弹层割裂 */}
        <div
          ref={paperMenuRef}
          className="relative inline-flex items-center min-w-0 max-w-[160px] sm:max-w-[200px] lg:max-w-[260px] xl:max-w-[320px] 2xl:max-w-[380px]"
        >
          <button
            type="button"
            disabled={!papers.length}
            onClick={() => setPaperMenuOpen((v) => !v)}
            title={activePaperTooltip}
            aria-label={`选择论文，当前：${activePaperTitle}`}
            aria-haspopup="listbox"
            aria-expanded={paperMenuOpen}
            className="ios-press h-7 max-w-full min-w-0 px-2 rounded-[7px] bg-transparent hover:bg-[var(--bg-hover)] disabled:opacity-50 text-[13px] font-semibold tracking-[-0.01em] text-[var(--text-main)] inline-flex items-center gap-1 cursor-pointer disabled:cursor-default transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--amber-accent)]/55"
          >
            <span className="truncate">{activePaperTitle}</span>
            <ChevronDown
              aria-hidden="true"
              className={`w-3.5 h-3.5 text-[var(--text-faint)] shrink-0 transition-transform duration-150 ${
                paperMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {paperMenuOpen && papers.length > 0 && (
            <div
              role="listbox"
              aria-label="切换论文"
              className="ios-popover-enter absolute left-0 top-full mt-1.5 z-40 w-[300px] max-h-[360px] overflow-y-auto p-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[0_12px_30px_rgba(31,35,40,0.16)] space-y-0.5"
            >
              {papers.map((paper) => {
                const displayName = paper.alias_title || paper.title || paper.paper_id;
                const annCount = paper.annotation_count ?? 0;
                const selected = paper.paper_id === activePaperId;
                return (
                  <button
                    key={paper.paper_id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      setPaperMenuOpen(false);
                      if (!selected) onSelectPaper(paper.paper_id);
                    }}
                    className={`w-full px-2.5 py-2 rounded-lg text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      selected
                        ? 'bg-[var(--amber-tint-bg)] text-[var(--amber-ink)] font-medium'
                        : 'text-[var(--text-main)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate text-[12.5px]">{displayName}</span>
                    <span className="shrink-0 inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-[var(--text-faint)]">
                      <span>{annCount} 笔记</span>
                      {selected && <Check className="w-3.5 h-3.5 text-[var(--amber-accent)]" />}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Center zone: Grouped borderless reading tools separated by hairline dividers */}
      <div
        role="toolbar"
        aria-label="阅读与交互工具"
        className="flex items-center justify-center gap-0.5 shrink-0"
      >
        {/* Group 1: Page jump */}
        {editingPage ? (
          <form onSubmit={commitPageJump} className="inline-flex items-center px-1 gap-1">
            <input
              type="text"
              autoFocus
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => commitPageJump()}
              aria-label="输入页码"
              className="w-10 h-6 px-1 text-center text-[12px] font-mono tabular-nums bg-[var(--bg-surface)] text-[var(--text-main)] border border-[var(--amber-accent)] rounded-[6px] focus:outline-none"
            />
            <span className="text-[12px] font-mono tabular-nums text-[var(--text-faint)]">
              / {totalPages}
            </span>
          </form>
        ) : (
          <button
            type="button"
            onClick={startEditPage}
            disabled={totalPages <= 0}
            title="点击输入页码快速跳转"
            aria-label={`当前第 ${currentPage} 页，共 ${totalPages} 页，点击输入页码跳转`}
            className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} px-2 text-[12px] font-mono tabular-nums whitespace-nowrap`}
          >
            <span className="text-[var(--text-main)] font-medium">
              {totalPages > 0 ? currentPage : '-'}
            </span>
            <span className="mx-1 text-[var(--text-faint)]">/</span>
            <span className="text-[var(--text-faint)]">{totalPages > 0 ? totalPages : '-'}</span>
          </button>
        )}

        <ToolbarDivider className="mx-1.5" />

        {/* Group 2: Zoom / font scale + de-emphasized fit width */}
        {translationViewMode === 'only' ? (
          <>
            <button
              type="button"
              onClick={onTransFontZoomOut}
              disabled={transFontScale <= MIN_TRANS_FONT_SCALE + 0.005}
              title="缩小阅读字号 (Ctrl+-)"
              aria-label="缩小阅读字号"
              className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} w-7`}
            >
              <ZoomOut className="w-[15px] h-[15px]" />
            </button>

            <div ref={zoomMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setZoomMenuOpen((v) => !v)}
                title={`当前阅读字号 ${Math.round(transFontScale * 100)}%，点击选择字号`}
                aria-label={`当前阅读字号 ${Math.round(transFontScale * 100)}%，选择字号`}
                aria-haspopup="menu"
                aria-expanded={zoomMenuOpen}
                className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} min-w-[60px] px-1.5 text-[12px] font-mono tabular-nums text-[var(--text-main)] gap-0.5`}
              >
                <span>{Math.round(transFontScale * 100)}%</span>
                <ChevronDown className="w-3 h-3 text-[var(--text-faint)]" />
              </button>

              {zoomMenuOpen && (
                <div className="ios-popover-enter absolute left-1/2 -translate-x-1/2 top-full mt-1.5 z-40 w-[132px] p-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[0_12px_30px_rgba(31,35,40,0.14)] space-y-0.5">
                  {TRANS_FONT_SCALE_STEPS.map((preset) => {
                    const active = Math.abs(transFontScale - preset) < 0.02;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          setZoomMenuOpen(false);
                          onSetTransFontScale(preset);
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-lg text-[12px] font-mono tabular-nums text-left flex items-center justify-between cursor-pointer transition-colors ${
                          active
                            ? 'bg-[var(--amber-tint-bg-hover)] text-[var(--amber-ink)] font-semibold'
                            : 'text-[var(--text-main)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        <span>{Math.round(preset * 100)}%</span>
                        {active && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--amber-accent)]" />
                        )}
                      </button>
                    );
                  })}
                  <div className="my-1 h-px bg-[var(--border-subtle)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setZoomMenuOpen(false);
                      onSetTransFontScale(DEFAULT_TRANS_FONT_SCALE);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg text-[12px] text-left inline-flex items-center justify-between text-[var(--text-main)] hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                  >
                    <span>默认 ({Math.round(DEFAULT_TRANS_FONT_SCALE * 100)}%)</span>
                    {Math.abs(transFontScale - DEFAULT_TRANS_FONT_SCALE) < 0.02 && (
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--amber-accent)]" />
                    )}
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onTransFontZoomIn}
              disabled={transFontScale >= MAX_TRANS_FONT_SCALE - 0.005}
              title="放大阅读字号 (Ctrl+=)"
              aria-label="放大阅读字号"
              className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} w-7`}
            >
              <ZoomIn className="w-[15px] h-[15px]" />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onZoomOut}
              disabled={scale <= 0.5}
              title="缩小 (Ctrl+-)"
              aria-label="缩小页面"
              className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} w-7`}
            >
              <ZoomOut className="w-[15px] h-[15px]" />
            </button>

            <div ref={zoomMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setZoomMenuOpen((v) => !v)}
                title="点击选择预设缩放比例（Ctrl+0 重置）"
                aria-label={`当前缩放 ${Math.round(scale * 100)}%，选择缩放比例`}
                aria-haspopup="menu"
                aria-expanded={zoomMenuOpen}
                className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} min-w-[60px] px-1.5 text-[12px] font-mono tabular-nums text-[var(--text-main)] gap-0.5`}
              >
                <span>{Math.round(scale * 100)}%</span>
                <ChevronDown className="w-3 h-3 text-[var(--text-faint)]" />
              </button>

              {zoomMenuOpen && (
                <div className="ios-popover-enter absolute left-1/2 -translate-x-1/2 top-full mt-1.5 z-40 w-[132px] p-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[0_12px_30px_rgba(31,35,40,0.14)] space-y-0.5">
                  {ZOOM_PRESETS.map((preset) => {
                    const active = Math.abs(scale - preset) < 0.02;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          setZoomMenuOpen(false);
                          onSetScale(preset);
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-lg text-[12px] font-mono tabular-nums text-left flex items-center justify-between cursor-pointer transition-colors ${
                          active
                            ? 'bg-[var(--amber-tint-bg-hover)] text-[var(--amber-ink)] font-semibold'
                            : 'text-[var(--text-main)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        <span>{Math.round(preset * 100)}%</span>
                        {active && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--amber-accent)]" />
                        )}
                      </button>
                    );
                  })}
                  <div className="my-1 h-px bg-[var(--border-subtle)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setZoomMenuOpen(false);
                      onFitWidth();
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-[12px] text-left inline-flex items-center justify-between cursor-pointer transition-colors ${
                      isFitWidth
                        ? 'bg-[var(--amber-tint-bg-hover)] text-[var(--amber-ink)] font-semibold'
                        : 'text-[var(--text-main)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Maximize2 className="w-3 h-3 text-[var(--amber-accent)]" />
                      <span>自动适配宽度</span>
                    </span>
                    {isFitWidth && (
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--amber-accent)]" />
                    )}
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onZoomIn}
              disabled={scale >= MAX_ZOOM_SCALE}
              title="放大 (Ctrl+=)"
              aria-label="放大页面"
              className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} w-7`}
            >
              <ZoomIn className="w-[15px] h-[15px]" />
            </button>
          </>
        )}

        <button
          type="button"
          onClick={onFitWidth}
          aria-pressed={isFitWidth}
          aria-label={
            translationViewMode === 'only'
              ? isFitWidth
                ? '切换纯译文为居中阅读宽度'
                : '切换纯译文为铺满阅读区'
              : '自动适配画布宽度'
          }
          title={
            translationViewMode === 'only'
              ? isFitWidth
                ? '当前已铺满阅读区（点击切换居中舒适宽度，Ctrl+0）'
                : '当前为居中舒适宽度（点击铺满阅读区，Ctrl+0）'
              : isFitWidth
                ? '已开启自动适配宽度（Ctrl+0）'
                : '自动适配画布宽度 (Ctrl+0)'
          }
          className={`${GHOST_BTN_BASE} px-2 ml-0.5 gap-1 text-[12px] ${
            isFitWidth ? activeGhostBtnClass : GHOST_BTN_IDLE
          }`}
        >
          <Maximize2 className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">适配</span>
        </button>

        <ToolbarDivider className="mx-1.5" />

        {/* Group 3: Interactive tool group (纯图标 + Tooltip，仅激活态亮柔和底色) */}
        <div role="group" aria-label="PDF 交互工具" className="inline-flex items-center gap-0.5">
          <button
            type="button"
            disabled={!activePaperId || translationViewMode === 'only'}
            onClick={onTogglePanMode}
            aria-pressed={panMode}
            aria-label="移动抓手 (P)"
            title={
              panMode
                ? '移动模式已开启：按住左键拖拽页面 · 按 P 或 Esc 退出'
                : '移动 (P)：拖拽平移 PDF 页面（也可按住 Space 或鼠标中键临时拖动）'
            }
            className={`${GHOST_BTN_BASE} w-7 ${panMode ? activeGhostBtnClass : GHOST_BTN_IDLE}`}
          >
            <Hand className={`w-[15px] h-[15px] ${panMode ? 'stroke-[2.2]' : ''}`} />
          </button>

          <button
            type="button"
            onClick={onToggleSelectMode}
            aria-pressed={selectMode}
            aria-label="框选提问"
            title={
              selectMode
                ? '框选提问中：在页面上拖拽框选区域提问 · 再次点击或按 Esc 退出'
                : '框选提问：拖拽框选图表、公式或段落向 AI 提问'
            }
            className={`${GHOST_BTN_BASE} w-7 ${selectMode ? activeGhostBtnClass : GHOST_BTN_IDLE}`}
          >
            <SquareDashedMousePointer
              className={`w-[15px] h-[15px] ${selectMode ? 'stroke-[2.2]' : ''}`}
            />
          </button>

          <button
            type="button"
            disabled={!activePaperId}
            onClick={onToggleTextBoxMode}
            aria-pressed={textBoxMode}
            aria-label="添加文字批注"
            title={
              textBoxMode
                ? '添加文字模式已开启：点击页面空白处放置文本框 · Esc 退出'
                : '添加文字：点击 PDF 页面空白处创建自由文字批注'
            }
            className={`${GHOST_BTN_BASE} w-7 ${textBoxMode ? activeGhostBtnClass : GHOST_BTN_IDLE}`}
          >
            <Type className={`w-[15px] h-[15px] ${textBoxMode ? 'stroke-[2.2]' : ''}`} />
          </button>
        </div>

        <ToolbarDivider className="mx-1.5" />

        {/* Group 4: Utilities (Layer visibility + In-page search) */}
        <div
          ref={filterMenuRef}
          onMouseEnter={openFilterMenu}
          onMouseLeave={scheduleCloseFilterMenu}
          onFocus={openFilterMenu}
          onBlur={(e) => {
            if (
              e.relatedTarget instanceof Node &&
              !filterMenuRef.current?.contains(e.relatedTarget)
            ) {
              setFilterMenuOpen(false);
            }
          }}
          className="relative shrink-0"
        >
          <button
            type="button"
            onClick={onToggleCleanReading}
            aria-pressed={hiddenCount > 0}
            aria-haspopup="menu"
            aria-expanded={filterMenuOpen}
            aria-label="纯净阅读（过滤批注图层）"
            title={
              allHidden
                ? '当前已隐藏全部批注图层（点击恢复显示）'
                : partialHidden
                  ? `已隐藏 ${hiddenCount} 类批注图层（点击切换纯净阅读，悬停细选）`
                  : '纯净阅读：点击隐藏全部批注图层（悬停可按图层勾选）'
            }
            className={`${GHOST_BTN_BASE} w-7 relative ${
              allHidden
                ? activeGhostBtnClass
                : partialHidden
                  ? 'bg-[var(--amber-tint-bg)] text-[var(--amber-ink)]'
                  : GHOST_BTN_IDLE
            }`}
          >
            {allHidden ? (
              <EyeOff className="w-[15px] h-[15px]" />
            ) : (
              <Eye className="w-[15px] h-[15px]" />
            )}
            {partialHidden && (
              <span
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full bg-[var(--amber-accent)] absolute top-1 right-1"
              />
            )}
          </button>

          {filterMenuOpen && (
            <div
              role="menu"
              aria-label="过滤批注图层"
              className="ios-popover-enter absolute left-1/2 -translate-x-1/2 top-full mt-1.5 z-40 w-[176px] p-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-[0_12px_30px_rgba(31,35,40,0.14)] space-y-0.5"
            >
              <div className="px-2 py-1 flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-faint)]">隐藏图层</span>
                <button
                  type="button"
                  onClick={() =>
                    onChangeAnnotationVisibility(
                      allHidden
                        ? { aiAnnotations: true, threadPins: true, highlights: true, textBoxes: true }
                        : { aiAnnotations: false, threadPins: false, highlights: false, textBoxes: false }
                    )
                  }
                  className="text-[11px] font-medium text-[var(--amber-ink)] hover:underline cursor-pointer"
                >
                  {allHidden ? '全部显示' : '全部隐藏'}
                </button>
              </div>
              <div className="h-px bg-[var(--border-subtle)] mx-1 my-0.5" />
              {filterOptions.map((opt) => {
                const isHidden = annotationVisibility[opt.key] === false;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={isHidden}
                    onClick={() =>
                      onChangeAnnotationVisibility({
                        ...annotationVisibility,
                        [opt.key]: annotationVisibility[opt.key] === false,
                      })
                    }
                    className={`w-full px-2 py-1.5 rounded-lg text-[12px] flex items-center gap-2 cursor-pointer transition-colors ${
                      isHidden
                        ? 'bg-[var(--amber-tint-bg)] text-[var(--amber-ink)] font-medium'
                        : 'text-[var(--text-main)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span
                      className={`w-3.5 h-3.5 rounded-[4px] border inline-flex items-center justify-center shrink-0 transition-colors ${
                        isHidden
                          ? 'bg-[var(--amber-accent)] border-[var(--amber-accent)] text-white'
                          : 'bg-[var(--bg-surface)] border-[var(--border-strong)]'
                      }`}
                    >
                      {isHidden && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                    </span>
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={!activePaperId}
          onClick={onOpenSearch}
          aria-label="页内全文搜索"
          title="页内全文搜索 (Ctrl+F)"
          className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} w-7`}
        >
          <Search className="w-[15px] h-[15px]" />
        </button>
      </div>

      {/* Right zone: Translation view switcher + optional PPT + theme */}
      <div className="flex items-center justify-end gap-1.5 shrink-0">
        <div
          role="group"
          aria-label="全文翻译视图"
          className="h-7 p-[2px] rounded-[8px] bg-[var(--segment-bg)] inline-flex items-center gap-0.5 shrink-0"
        >
          {TRANSLATION_VIEW_OPTIONS.map((opt) => {
            const active = translationViewMode === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                disabled={!activePaperId}
                onClick={() => onChangeTranslationViewMode(opt.key)}
                aria-pressed={active}
                aria-label={`${opt.label}（${opt.hint}）`}
                title={opt.hint}
                className={`h-6 px-2 2xl:px-2.5 rounded-[6px] text-[12px] whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-default transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--amber-accent)]/45 ${
                  active
                    ? 'ios-segment-active text-[var(--text-main)] font-medium'
                    : 'text-[var(--text-sub)] hover:text-[var(--text-main)]'
                }`}
              >
                <span className="2xl:hidden">{opt.compactLabel}</span>
                <span className="hidden 2xl:inline">{opt.label}</span>
              </button>
            );
          })}
        </div>

        <ToolbarDivider className="mx-0.5" />

        {onOpenPpt && (
          <button
            type="button"
            onClick={onOpenPpt}
            disabled={!activePaperId}
            title="基于当前论文生成汇报 PPT，并管理自进化规则库"
            aria-label="PPT 工作室"
            className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} w-7 xl:w-auto xl:px-2 text-[12px] font-medium gap-1 shrink-0`}
          >
            <Presentation className="w-[15px] h-[15px] text-[var(--amber-accent)]" />
            <span className="hidden xl:inline">PPT</span>
          </button>
        )}

        <button
          type="button"
          onClick={onCycleTheme}
          title={themeMeta.nextHint}
          aria-label={`切换阅读主题，当前${themeMeta.label}`}
          className={`${GHOST_BTN_BASE} ${GHOST_BTN_IDLE} w-7 xl:w-auto xl:px-2 text-[12px] font-medium gap-1.5 shrink-0`}
        >
          {theme === 'paper' ? (
            <Sun className="w-[15px] h-[15px] text-[#D97706]" />
          ) : theme === 'sepia' ? (
            <SunMedium className="w-[15px] h-[15px] text-[#B45309]" />
          ) : (
            <Moon className="w-[15px] h-[15px] text-[#FBBF24]" />
          )}
          <span className="hidden xl:inline">{themeMeta.label}</span>
        </button>
      </div>
    </header>
  );
}
