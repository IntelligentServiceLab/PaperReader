import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { TranslationViewMode } from '../types/workbench';

interface TranslationSplitHandlesProps {
  viewMode: TranslationViewMode;
  splitLeftPct: number;
  isResizingLayout: boolean;
  /** 未打开任何论文时隐藏视图折叠把手，与顶栏切换按钮禁用态保持一致 */
  enabled?: boolean;
  onChangeViewMode: (mode: TranslationViewMode) => void;
}

/**
 * 视图折叠把手（原文 / 中英对照 / 纯译文），与左右侧栏 .edge-handle 视觉完全统一：
 * - off（原文）：右侧 AI 助手把手下方提供 ← 把手，拉起中英对照
 * - split（中英对照）：译文窗口左缘提供竖排双胶囊（上 ← 纯译文，下 → 原文）
 * - only（纯译文）：左侧目录栏把手下方提供 → 把手，恢复中英对照（与原文态左右镜像对称）
 */
export function TranslationSplitHandles({
  viewMode,
  splitLeftPct,
  isResizingLayout,
  enabled = true,
  onChangeViewMode,
}: TranslationSplitHandlesProps) {
  const isOff = viewMode === 'off';
  const isSplit = viewMode === 'split';
  const isOnly = viewMode === 'only';
  const showLeftHandles = enabled && (isSplit || isOnly);
  const showRightExpandHandle = enabled && isOff;

  // split 态紧贴译文左缘（PDF 占 splitLeftPct% - 4px，分隔条 8px，译文从 +4px 起）
  const leftExpr = isSplit ? `calc(${splitLeftPct}% + 4px)` : '0px';

  return (
    <>
      <div
        aria-hidden={!showLeftHandles}
        inert={!showLeftHandles}
        style={{ left: leftExpr }}
        className={`split-fold-handle ${isOnly ? 'split-fold-handle-only' : ''} ${
          showLeftHandles ? 'split-fold-handle-visible' : ''
        } ${isResizingLayout ? 'sidebar-shell-resizing' : ''}`}
      >
        {isSplit && (
          <>
            <button
              type="button"
              tabIndex={showLeftHandles ? 0 : -1}
              onClick={(e) => {
                e.currentTarget.blur();
                onChangeViewMode('only');
              }}
              title="展开纯译文"
              aria-label="向左展开为纯译文"
              className="split-fold-btn"
            >
              <ChevronLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            </button>
            <span className="split-fold-divider" aria-hidden="true" />
          </>
        )}

        <button
          type="button"
          tabIndex={showLeftHandles ? 0 : -1}
          onClick={(e) => {
            e.currentTarget.blur();
            onChangeViewMode(isOnly ? 'split' : 'off');
          }}
          title={isOnly ? '恢复中英对照' : '收起译文，回到原文'}
          aria-label={isOnly ? '向右恢复中英对照' : '向右收起译文，切换为原文'}
          className="split-fold-btn"
        >
          <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </button>
      </div>

      {/* 原文态右侧拉起中英对照把手：位于右侧 AI 助手把手下方，与纯译文态左侧恢复把手镜像对称 */}
      <button
        type="button"
        tabIndex={showRightExpandHandle ? 0 : -1}
        aria-hidden={!showRightExpandHandle}
        inert={!showRightExpandHandle}
        onClick={(e) => {
          e.currentTarget.blur();
          onChangeViewMode('split');
        }}
        title="拉起中英对照"
        aria-label="向左拉起中英对照"
        className={`edge-handle edge-handle-right split-expand-right-handle ${
          showRightExpandHandle ? 'edge-handle-visible' : ''
        }`}
      >
        <ChevronLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      </button>
    </>
  );
}
