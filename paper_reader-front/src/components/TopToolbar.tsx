import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  BookOpenText,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Eye,
  EyeOff,
  KeyRound,
  Languages,
  Loader2,
  LogOut,
  Maximize2,
  Moon,
  Presentation,
  Search,
  Shield,
  SquareDashedMousePointer,
  Sun,
  SunMedium,
  Trash2,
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
  UserProfile,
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
  activePaperCompleted?: boolean;
  onTogglePaperCompleted?: () => void;
  togglingCompleted?: boolean;
  onSelectPaper: (paperId: string) => void;
  onBackToLibrary: () => void;
  onRemovePaper: (paperId: string) => Promise<void>;
  removingPaper?: boolean;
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
  aiConfigured?: boolean;
  onOpenAiSettings: () => void;
  onOpenGuide?: () => void;
  onOpenUsage: () => void;
  onOpenPpt?: () => void;
  onOpenSecurity: () => void;
  user: UserProfile | null;
  onLogout: () => void;
  loggingOut?: boolean;
}

const THEME_META: Record<ReaderTheme, { label: string; nextHint: string }> = {
  paper: { label: '浅色', nextHint: '当前：纸感浅色（点击切换暖黄护眼）' },
  sepia: { label: '护眼', nextHint: '当前：暖黄护眼（点击切换夜间深色）' },
  night: { label: '夜间', nextHint: '当前：夜间深色（点击切换纸感浅色）' },
};

export function TopToolbar({
  papers,
  activePaperId,
  activePaperCompleted = false,
  onTogglePaperCompleted,
  togglingCompleted = false,
  onSelectPaper,
  onBackToLibrary,
  onRemovePaper,
  removingPaper = false,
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
  aiConfigured = false,
  onOpenAiSettings,
  onOpenGuide,
  onOpenUsage,
  onOpenPpt,
  onOpenSecurity,
  user,
  onLogout,
  loggingOut = false,
}: TopToolbarProps) {
  const [editingPage, setEditingPage] = useState(false);
  const [pageInput, setPageInput] = useState('');
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const removeAnchorRef = useRef<HTMLDivElement | null>(null);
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
    setConfirmRemoveOpen(false);
  }, [activePaperId]);

  useEffect(() => {
    if (!confirmRemoveOpen && !zoomMenuOpen && !filterMenuOpen) return;
    const onDocClick = (ev: MouseEvent) => {
      if (
        confirmRemoveOpen &&
        removeAnchorRef.current &&
        ev.target instanceof Node &&
        !removeAnchorRef.current.contains(ev.target)
      ) {
        setConfirmRemoveOpen(false);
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
        setConfirmRemoveOpen(false);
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
  }, [confirmRemoveOpen, zoomMenuOpen, filterMenuOpen]);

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

  const userInitial = user?.username ? user.username.slice(0, 1).toUpperCase() : 'U';
  const themeMeta = THEME_META[theme];

  return (
    <header className="ios-glass-bar h-12 px-2.5 xl:px-3 flex items-center justify-between gap-2 shrink-0 select-none z-20 max-lg:overflow-x-auto no-scrollbar">
      {/* Left: Back + Brand + Paper switcher + Completed toggle + Remove */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onBackToLibrary}
          title="返回我的论文书架"
          className="ios-press h-8 px-2 xl:px-2.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#57606A] hover:text-[#1F2328] inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">书架</span>
        </button>

        <div className="hidden min-[1880px]:flex items-center gap-2 pr-2 border-r border-[#E6E4DD] shrink-0">
          <div className="w-6.5 h-6.5 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] flex items-center justify-center text-[#B45309]">
            <BookOpen className="w-3.5 h-3.5" />
          </div>
          <span className="text-[13.5px] font-semibold tracking-tight text-[#1F2328]">
            Paper Reader
          </span>
        </div>

        <select
          value={activePaperId ?? ''}
          onChange={(e) => {
            if (e.target.value) onSelectPaper(e.target.value);
          }}
          disabled={!papers.length}
          aria-label="选择论文"
          className="ios-input h-8 w-[88px] sm:w-[96px] xl:w-[148px] 2xl:w-[180px] shrink-0 px-2.5 text-[12.5px] rounded-xl text-[#1F2328] truncate"
        >
          {!papers.length ? (
            <option value="">暂无论文</option>
          ) : (
            papers.map((paper) => {
              const displayName = paper.alias_title || paper.title || paper.paper_id;
              const annCount = paper.annotation_count ?? 0;
              return (
                <option key={paper.paper_id} value={paper.paper_id}>
                  {displayName} ({annCount} 标签)
                </option>
              );
            })
          )}
        </select>

        {activePaperId && onTogglePaperCompleted && (
          <button
            type="button"
            disabled={togglingCompleted}
            onClick={onTogglePaperCompleted}
            aria-pressed={activePaperCompleted}
            aria-label={activePaperCompleted ? '取消已读完标记' : '标记为已读完'}
            title={activePaperCompleted ? '点击取消“已读完”标记' : '手动标记为已读完'}
            className={`ios-press h-8 px-2 2xl:px-2.5 rounded-full border text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 transition-all disabled:opacity-50 ${
              activePaperCompleted
                ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                : 'bg-[#FAF9F6] border-[#E6E4DD] text-[#57606A] hover:border-[#2E9E5B]/50 hover:text-[#2E9E5B]'
            }`}
          >
            {activePaperCompleted ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-[#2E9E5B]" />
            ) : (
              <Circle className="w-3.5 h-3.5" />
            )}
            <span className="hidden 2xl:inline">{activePaperCompleted ? '已读完' : '标已读'}</span>
          </button>
        )}

        <div ref={removeAnchorRef} className="relative flex items-center shrink-0">
          <button
            type="button"
            disabled={!activePaperId || removingPaper}
            onClick={() => setConfirmRemoveOpen((v) => !v)}
            aria-expanded={confirmRemoveOpen}
            aria-label="从我的书架移除当前论文"
            title="从我的书架移除当前论文"
            className="ios-press h-8 w-8 rounded-xl border border-[#E6E4DD] bg-white hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#B91C1C] disabled:opacity-40 text-[#57606A] inline-flex items-center justify-center cursor-pointer disabled:cursor-not-allowed transition-colors"
          >
            {removingPaper ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trash2 className="w-3.5 h-3.5" />
            )}
          </button>

          {confirmRemoveOpen && activePaperId && (
            <div className="ios-modal-enter absolute left-0 top-9.5 z-40 w-[290px] p-3.5 rounded-[18px] bg-white border border-[#E6E4DD] shadow-[0_14px_34px_rgba(31,35,40,0.14)] space-y-2.5 whitespace-normal">
              <div className="text-[12.5px] font-semibold text-[#1F2328]">
                从书架移除当前论文？
              </div>
              <p className="text-[12px] text-[#57606A] leading-relaxed">
                仅从你的书架移除，不影响其他用户，重新上传同一 PDF 可秒传。
              </p>
              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                <button
                  type="button"
                  disabled={removingPaper}
                  onClick={() => setConfirmRemoveOpen(false)}
                  className="ios-press h-7.5 px-2.5 rounded-lg border border-[#D1D5DB] bg-white hover:bg-[#F5F3EE] text-[12px] text-[#57606A] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={removingPaper}
                  onClick={() => {
                    const targetId = activePaperId;
                    setConfirmRemoveOpen(false);
                    void onRemovePaper(targetId);
                  }}
                  className="ios-press h-7.5 px-2.5 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-50 text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  {removingPaper && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>确认移除</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Center: Segmented Page + Zoom + Select mode + Search */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div className="ios-segment flex items-center h-8 px-1 gap-0.5">
          {editingPage ? (
            <form onSubmit={commitPageJump} className="inline-flex items-center px-1.5 gap-1">
              <span className="text-[11.5px] text-[#57606A]">第</span>
              <input
                type="text"
                autoFocus
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={() => commitPageJump()}
                className="w-10 h-5.5 px-1 text-center text-[12px] font-mono tabular-nums bg-white border border-[#D97706] rounded-md focus:outline-none"
              />
              <span className="text-[11.5px] font-mono tabular-nums text-[#57606A]">
                / {totalPages} 页
              </span>
            </form>
          ) : (
            <button
              type="button"
              onClick={startEditPage}
              disabled={totalPages <= 0}
              title="点击输入页码快速跳转"
              aria-label={`当前第 ${currentPage} 页，共 ${totalPages} 页，点击输入页码跳转`}
              className="h-6.5 px-2 rounded-lg hover:bg-white text-[12px] font-mono tabular-nums text-[#57606A] hover:text-[#1F2328] cursor-pointer disabled:cursor-default transition-colors"
            >
              第 {totalPages > 0 ? currentPage : '-'} / {totalPages > 0 ? totalPages : '-'} 页
            </button>
          )}

          <div className="h-3.5 w-px bg-[#E6E4DD] mx-0.5" />

          {translationViewMode === 'only' ? (
            <>
              <button
                type="button"
                onClick={onTransFontZoomOut}
                disabled={transFontScale <= MIN_TRANS_FONT_SCALE + 0.005}
                title="缩小阅读字号 (Ctrl+-)"
                aria-label="缩小阅读字号"
                className="h-6.5 w-6.5 rounded-lg hover:bg-white disabled:opacity-35 text-[#1F2328] inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>

              <div ref={zoomMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setZoomMenuOpen((v) => !v)}
                  title={`当前阅读字号 ${Math.round(transFontScale * 100)}%，点击选择字号（不影响铺满/居中宽度）`}
                  aria-label={`当前阅读字号 ${Math.round(transFontScale * 100)}%，选择字号`}
                  aria-haspopup="menu"
                  aria-expanded={zoomMenuOpen}
                  className="h-6.5 px-1.5 rounded-lg hover:bg-white text-[12px] font-mono tabular-nums text-[#57606A] hover:text-[#1F2328] min-w-[66px] inline-flex items-center justify-center gap-0.5 cursor-pointer transition-colors"
                >
                  <span>{Math.round(transFontScale * 100)}%</span>
                  <ChevronDown className="w-3 h-3 opacity-60" />
                </button>

                {zoomMenuOpen && (
                  <div className="ios-popover-enter absolute left-1/2 -translate-x-1/2 top-8.5 z-40 w-[132px] p-1.5 rounded-2xl bg-white border border-[#E6E4DD] shadow-[0_12px_30px_rgba(31,35,40,0.14)] space-y-0.5">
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
                          className={`w-full px-2.5 py-1.5 rounded-xl text-[12px] font-mono tabular-nums text-left flex items-center justify-between cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#FFFBEB] text-[#B45309] font-semibold'
                              : 'text-[#1F2328] hover:bg-[#F5F3EE]'
                          }`}
                        >
                          <span>{Math.round(preset * 100)}%</span>
                          {active && <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />}
                        </button>
                      );
                    })}
                    <div className="my-1 h-px bg-[#ECEAE4]" />
                    <button
                      type="button"
                      onClick={() => {
                        setZoomMenuOpen(false);
                        onSetTransFontScale(DEFAULT_TRANS_FONT_SCALE);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-xl text-[12px] text-left inline-flex items-center justify-between text-[#1F2328] hover:bg-[#F5F3EE] cursor-pointer transition-colors"
                    >
                      <span>默认 ({Math.round(DEFAULT_TRANS_FONT_SCALE * 100)}%)</span>
                      {Math.abs(transFontScale - DEFAULT_TRANS_FONT_SCALE) < 0.02 && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />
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
                className="h-6.5 w-6.5 rounded-lg hover:bg-white disabled:opacity-35 text-[#1F2328] inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <ZoomIn className="w-3.5 h-3.5" />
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
                className="h-6.5 w-6.5 rounded-lg hover:bg-white disabled:opacity-35 text-[#1F2328] inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>

              <div ref={zoomMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setZoomMenuOpen((v) => !v)}
                  title="点击选择预设缩放比例（Ctrl+0 重置为 125%）"
                  aria-label={`当前缩放 ${Math.round(scale * 100)}%，选择缩放比例`}
                  aria-haspopup="menu"
                  aria-expanded={zoomMenuOpen}
                  className="h-6.5 px-1.5 rounded-lg hover:bg-white text-[12px] font-mono tabular-nums text-[#57606A] hover:text-[#1F2328] min-w-[66px] inline-flex items-center justify-center gap-0.5 cursor-pointer transition-colors"
                >
                  <span>{Math.round(scale * 100)}%</span>
                  <ChevronDown className="w-3 h-3 opacity-60" />
                </button>

                {zoomMenuOpen && (
                  <div className="ios-popover-enter absolute left-1/2 -translate-x-1/2 top-8.5 z-40 w-[124px] p-1.5 rounded-2xl bg-white border border-[#E6E4DD] shadow-[0_12px_30px_rgba(31,35,40,0.14)] space-y-0.5">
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
                          className={`w-full px-2.5 py-1.5 rounded-xl text-[12px] font-mono tabular-nums text-left flex items-center justify-between cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#FFFBEB] text-[#B45309] font-semibold'
                              : 'text-[#1F2328] hover:bg-[#F5F3EE]'
                          }`}
                        >
                          <span>{Math.round(preset * 100)}%</span>
                          {active && <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />}
                        </button>
                      );
                    })}
                    <div className="my-1 h-px bg-[#ECEAE4]" />
                    <button
                      type="button"
                      onClick={() => {
                        setZoomMenuOpen(false);
                        onFitWidth();
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-xl text-[12px] text-left inline-flex items-center justify-between cursor-pointer transition-colors ${
                        isFitWidth
                          ? 'bg-[#FFFBEB] text-[#B45309] font-semibold'
                          : 'text-[#1F2328] hover:bg-[#F5F3EE]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <Maximize2 className="w-3 h-3 text-[#D97706]" />
                        <span>自动适配宽度</span>
                      </span>
                      {isFitWidth && <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />}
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
                className="h-6.5 w-6.5 rounded-lg hover:bg-white disabled:opacity-35 text-[#1F2328] inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          <div className="h-3.5 w-px bg-[#E6E4DD] mx-0.5" />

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
                  ? '当前已铺满阅读区（点击切换为居中舒适宽度，Ctrl+0）'
                  : '当前为居中舒适宽度（点击铺满阅读区，Ctrl+0）'
                : isFitWidth
                  ? '当前已开启自动适配宽度（窗口或侧栏变化时自动贴合）'
                  : '点击开启自动适配画布宽度 (Ctrl+0)'
            }
            className={`h-6.5 px-1.5 2xl:px-2 rounded-lg text-[12px] inline-flex items-center gap-1 cursor-pointer transition-colors ${
              isFitWidth
                ? 'ios-segment-active text-[#B45309] font-semibold'
                : 'hover:bg-white text-[#1F2328]'
            }`}
          >
            <Maximize2
              className={`w-3 h-3 ${isFitWidth ? 'text-[#D97706]' : 'text-[#57606A]'}`}
            />
            <span className="hidden 2xl:inline">适配</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleSelectMode}
          aria-pressed={selectMode}
          aria-label="框选提问"
          title="开启后可在 PDF 页面上拖拽框选图表、公式或段落进行提问"
          className={`ios-press h-8 px-2 xl:px-2.5 rounded-xl border text-[12px] inline-flex items-center gap-1.5 cursor-pointer transition-all ${
            selectMode
              ? 'bg-[#FEF3C7] border-[#D97706] text-[#92400E] font-semibold shadow-xs'
              : 'bg-white border-[#D1D5DB] text-[#1F2328] hover:bg-[#F5F3EE]'
          }`}
        >
          {selectMode ? (
            <span className="w-2 h-2 rounded-full bg-[#D97706] animate-pulse" />
          ) : (
            <SquareDashedMousePointer className="w-3.5 h-3.5" />
          )}
          <span className="hidden xl:inline">{selectMode ? '框选提问中' : '框选提问'}</span>
        </button>

        <button
          type="button"
          disabled={!activePaperId}
          onClick={onToggleTextBoxMode}
          aria-pressed={textBoxMode}
          aria-label="添加文字批注"
          title="开启后点击 PDF 页面任意空白处即可添加自由文字框批注 (Esc 退出)"
          className={`ios-press h-8 px-2 xl:px-2.5 rounded-xl border text-[12px] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-default transition-all ${
            textBoxMode
              ? 'bg-[#FEF3C7] border-[#D97706] text-[#92400E] font-semibold shadow-xs'
              : 'bg-white border-[#D1D5DB] text-[#1F2328] hover:bg-[#F5F3EE]'
          }`}
        >
          <Type className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">{textBoxMode ? '添加文字中' : '添加文字'}</span>
        </button>

        {(() => {
          const hiddenCount =
            (annotationVisibility.aiAnnotations ? 0 : 1) +
            (annotationVisibility.highlights ? 0 : 1) +
            (annotationVisibility.textBoxes ? 0 : 1);
          const allHidden = hiddenCount === 3;
          const partialHidden = hiddenCount > 0 && hiddenCount < 3;
          const filterOptions: ReadonlyArray<{
            key: keyof AnnotationLayerVisibility;
            label: string;
          }> = [
            { key: 'aiAnnotations', label: 'AI 标签' },
            { key: 'highlights', label: '高亮 / 下划线' },
            { key: 'textBoxes', label: '文字框' },
          ];

          return (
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
                aria-label="纯净阅读"
                className={`ios-press h-8 w-8 2xl:w-auto 2xl:px-2.5 rounded-xl border text-[12px] inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 transition-all ${
                  allHidden
                    ? 'bg-[#FEF3C7] border-[#D97706] text-[#92400E] font-semibold shadow-xs'
                    : partialHidden
                      ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309] font-medium'
                      : 'bg-white border-[#E6E4DD] text-[#57606A] hover:bg-[#F5F3EE] hover:text-[#1F2328]'
                }`}
              >
                {allHidden ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
                <span className="hidden 2xl:inline">纯净阅读</span>
                {partialHidden && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D97706] shrink-0" />
                )}
              </button>

              {filterMenuOpen && (
                <div
                  role="menu"
                  aria-label="过滤批注图层"
                  className="ios-popover-enter absolute left-1/2 -translate-x-1/2 top-9.5 z-40 w-[176px] p-1.5 rounded-2xl bg-white border border-[#E6E4DD] shadow-[0_12px_30px_rgba(31,35,40,0.14)] space-y-0.5"
                >
                  <div className="px-2 py-1 flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#8C959F]">
                      隐藏图层
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onChangeAnnotationVisibility(
                          allHidden
                            ? { aiAnnotations: true, highlights: true, textBoxes: true }
                            : { aiAnnotations: false, highlights: false, textBoxes: false }
                        )
                      }
                      className="text-[11px] font-medium text-[#B45309] hover:underline cursor-pointer"
                    >
                      {allHidden ? '全部显示' : '全部隐藏'}
                    </button>
                  </div>
                  <div className="h-px bg-[#ECEAE4] mx-1 my-0.5" />
                  {filterOptions.map((opt) => {
                    const isHidden = !annotationVisibility[opt.key];
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={isHidden}
                        onClick={() =>
                          onChangeAnnotationVisibility({
                            ...annotationVisibility,
                            [opt.key]: !annotationVisibility[opt.key],
                          })
                        }
                        className={`w-full px-2 py-1.5 rounded-xl text-[12px] flex items-center gap-2 cursor-pointer transition-colors ${
                          isHidden
                            ? 'bg-[#FFFBEB] text-[#92400E] font-medium'
                            : 'text-[#1F2328] hover:bg-[#F5F3EE]'
                        }`}
                      >
                        <span
                          className={`w-3.5 h-3.5 rounded-[4px] border inline-flex items-center justify-center shrink-0 transition-colors ${
                            isHidden
                              ? 'bg-[#D97706] border-[#D97706] text-white'
                              : 'bg-white border-[#D1D5DB]'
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
          );
        })()}

        <button
          type="button"
          disabled={!activePaperId}
          onClick={onOpenSearch}
          aria-label="页内全文搜索"
          title="页内全文搜索 (Ctrl+F)"
          className="ios-press h-8 w-8 rounded-xl border border-[#E6E4DD] bg-white hover:bg-[#F5F3EE] disabled:opacity-40 text-[#57606A] hover:text-[#1F2328] inline-flex items-center justify-center cursor-pointer disabled:cursor-default transition-colors"
        >
          <Search className="w-3.5 h-3.5" />
        </button>

        {/* Full-Paper Translation View Switcher */}
        <div
          role="group"
          aria-label="全文翻译视图"
          className="ios-segment h-8 inline-flex items-center gap-0.5 shrink-0"
        >
          <span
            title="全文翻译视图"
            className="hidden 2xl:inline-flex items-center pl-1.5 pr-0.5 text-[#D97706]"
          >
            <Languages className="w-3.5 h-3.5" />
          </span>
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
                className={`h-6.5 px-1.5 2xl:px-2 rounded-[9px] text-[11.5px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-default transition-all ${
                  active
                    ? 'ios-segment-active text-[#B45309] font-semibold'
                    : 'text-[#57606A] hover:text-[#1F2328]'
                }`}
              >
                <span className="2xl:hidden">{opt.compactLabel}</span>
                <span className="hidden 2xl:inline">{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Theme + AI + Usage + Security + User + Logout */}
      <div className="flex items-center justify-end gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onCycleTheme}
          title={themeMeta.nextHint}
          aria-label={`切换阅读主题，当前${themeMeta.label}`}
          className="ios-press h-8 w-8 min-[1720px]:w-auto min-[1720px]:px-2.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center justify-center gap-1 cursor-pointer shrink-0 transition-colors"
        >
          {theme === 'paper' ? (
            <Sun className="w-3.5 h-3.5 text-[#D97706]" />
          ) : theme === 'sepia' ? (
            <SunMedium className="w-3.5 h-3.5 text-[#B45309]" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-[#FBBF24]" />
          )}
          <span className="hidden min-[1720px]:inline">{themeMeta.label}</span>
        </button>

        <button
          type="button"
          onClick={onOpenAiSettings}
          title="配置个人 LLM API Key 与 MinerU Token"
          aria-label="AI 配置"
          className="ios-press h-8 px-2 xl:px-2.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
        >
          <KeyRound className="w-3.5 h-3.5 text-[#D97706]" />
          <span className="hidden xl:inline">AI 配置</span>
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              aiConfigured ? 'bg-[#2E9E5B]' : 'bg-[#D97706]'
            }`}
          />
        </button>

        {onOpenPpt && (
          <button
            type="button"
            onClick={onOpenPpt}
            disabled={!activePaperId}
            title="基于当前论文生成汇报 PPT，并管理自进化规则库"
            aria-label="PPT 工作室"
            className="ios-press h-8 w-8 2xl:w-auto 2xl:px-2.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] disabled:opacity-50 disabled:cursor-not-allowed text-[12px] font-medium text-[#1F2328] inline-flex items-center justify-center gap-1 cursor-pointer shrink-0 transition-colors"
          >
            <Presentation className="w-3.5 h-3.5 text-[#D97706]" />
            <span className="hidden 2xl:inline">PPT</span>
          </button>
        )}

        {onOpenGuide && (
          <button
            type="button"
            onClick={onOpenGuide}
            title="查看使用文档与用户反馈 QQ 群"
            aria-label="使用文档"
            className="ios-press h-8 w-8 min-[1720px]:w-auto min-[1720px]:px-2.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center justify-center gap-1 cursor-pointer shrink-0 transition-colors"
          >
            <BookOpenText className="w-3.5 h-3.5 text-[#D97706]" />
            <span className="hidden min-[1720px]:inline">文档</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenUsage}
          title="查看个人 AI 用量与 KV-Cache 命中率统计"
          aria-label="AI 用量统计"
          className="ios-press h-8 w-8 min-[1720px]:w-auto min-[1720px]:px-2.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center justify-center gap-1 cursor-pointer shrink-0 transition-colors"
        >
          <BarChart3 className="w-3.5 h-3.5 text-[#D97706]" />
          <span className="hidden min-[1720px]:inline">用量</span>
        </button>

        <button
          type="button"
          onClick={onOpenSecurity}
          title="修改密码与退出全部设备"
          aria-label="账号安全"
          className="ios-press h-8 w-8 min-[1720px]:w-auto min-[1720px]:px-2.5 rounded-xl border border-[#E6E4DD] bg-[#FAF9F6] hover:bg-[#F1EFEA] text-[12px] font-medium text-[#1F2328] inline-flex items-center justify-center gap-1 cursor-pointer shrink-0 transition-colors"
        >
          <Shield className="w-3.5 h-3.5 text-[#D97706]" />
          <span className="hidden min-[1720px]:inline">安全</span>
        </button>

        {user?.username && (
          <div className="hidden min-[1880px]:inline-flex h-8 pl-1 pr-2.5 rounded-full bg-[#FAF9F6] border border-[#E6E4DD] items-center gap-1.5 max-w-[115px] shrink-0">
            <span className="w-5.5 h-5.5 rounded-full bg-[#D97706] text-white text-[10.5px] font-semibold flex items-center justify-center shrink-0">
              {userInitial}
            </span>
            <span className="text-[12px] text-[#1F2328] truncate">{user.username}</span>
          </div>
        )}

        <button
          type="button"
          onClick={onLogout}
          disabled={loggingOut}
          title="退出登录"
          aria-label="退出登录"
          className="ios-press h-8 w-8 min-[1720px]:w-auto min-[1720px]:px-2.5 rounded-xl border border-[#E6E4DD] bg-white hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#B91C1C] disabled:opacity-50 text-[12px] text-[#57606A] inline-flex items-center justify-center gap-1 cursor-pointer shrink-0 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span className="hidden min-[1720px]:inline">{loggingOut ? '退出中' : '退出'}</span>
        </button>
      </div>
    </header>
  );
}
