import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { TranslationViewMode } from '../types/workbench';

interface TranslationSplitHandlesProps {
  viewMode: TranslationViewMode;
  splitLeftPct: number;
  isResizingLayout: boolean;
  /** 未打开任何论文时隐藏视图折叠把手，与顶栏切换按钮禁用态保持一致 */
  enabled?: boolean;
  /** 右侧边缘把手显隐状态，与 AI 助手把手联动 */
  rightHandleVisible?: boolean;
  onRightHandleMouseEnter?: () => void;
  onRightHandleMouseLeave?: () => void;
  onChangeViewMode: (mode: TranslationViewMode) => void;
}

/**
 * 视图折叠把手（原文 / 中英对照 / 纯译文），与左右侧栏 .edge-handle 视觉完全统一：
 * - off（原文）：右侧 AI 助手把手下方提供 ← 把手，拉起中英对照
 * - split（中英对照）：译文窗口左缘提供竖排双胶囊（上 ← 纯译文，下 → 原文）；右侧同位置把手切换为 → 收起译文回到原文
 * - only（纯译文）：左侧目录栏把手下方提供 → 把手，恢复中英对照（与原文态左右镜像对称）
 */
export function TranslationSplitHandles({
  viewMode,
  splitLeftPct,
  isResizingLayout,
  enabled = true,
  rightHandleVisible = true,
  onRightHandleMouseEnter,
  onRightHandleMouseLeave,
  onChangeViewMode,
}: TranslationSplitHandlesProps) {
  const isOff = viewMode === 'off';
  const isSplit = viewMode === 'split';
  const isOnly = viewMode === 'only';
  const showLeftHandles = enabled && (isSplit || isOnly);
  const showRightHandle = enabled && (isOff || isSplit) && rightHandleVisible;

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

      {/* 右侧边缘复用把手：原文态 ← 拉起中英对照，中英对照态 → 收起译文回到原文，随右侧 AI 助手把手联动显隐 */}
      <button
        type="button"
        tabIndex={showRightHandle ? 0 : -1}
        aria-hidden={!showRightHandle}
        inert={!showRightHandle}
        onMouseEnter={onRightHandleMouseEnter}
        onMouseLeave={onRightHandleMouseLeave}
        onClick={(e) => {
          e.currentTarget.blur();
          onChangeViewMode(isSplit ? 'off' : 'split');
        }}
        title={isSplit ? '收起译文，回到原文' : '拉起中英对照'}
        aria-label={isSplit ? '向右收起译文，切换为原文' : '向左拉起中英对照'}
        className={`edge-handle edge-handle-right split-expand-right-handle ${
          showRightHandle ? 'edge-handle-visible' : ''
        }`}
      >
        {isSplit ? (
          <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        )}
      </button>
    </>
  );
}
