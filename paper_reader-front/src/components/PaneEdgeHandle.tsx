import {
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react';

interface PaneEdgeHandleProps {
  side: 'left' | 'right';
  collapsed: boolean;
  /** 是否显示把手：展开态常驻可见，折叠态在收起后短暂锚定停留或悬停边缘时显示 */
  visible: boolean;
  onToggle: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  /** 展开动作的提示文案，如「展开左侧栏 (Ctrl+B)」 */
  expandLabel: string;
  /** 折叠动作的提示文案，如「折叠左侧栏 (Ctrl+B)」 */
  collapseLabel: string;
  ariaControlsId?: string;
}

/**
 * 贴在阅读区左右边缘的侧栏折叠把手：
 * 展开态常驻可见；折叠态在刚收起时短暂高亮停留以建立空间记忆，随后自动淡出，
 * 鼠标再次靠近边缘时立即浮现。
 */
export function PaneEdgeHandle({
  side,
  collapsed,
  visible,
  onToggle,
  onMouseEnter,
  onMouseLeave,
  expandLabel,
  collapseLabel,
  ariaControlsId,
}: PaneEdgeHandleProps) {
  const isLeft = side === 'left';
  const Icon = isLeft
    ? collapsed
      ? PanelLeftOpen
      : PanelLeftClose
    : collapsed
      ? PanelRightOpen
      : PanelRightClose;
  const label = collapsed ? expandLabel : collapseLabel;

  return (
    <button
      type="button"
      onClick={onToggle}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      title={label}
      aria-label={label}
      aria-expanded={!collapsed}
      aria-controls={ariaControlsId}
      className={`edge-handle ${isLeft ? 'edge-handle-left' : 'edge-handle-right'} ${
        collapsed ? 'edge-handle-collapsed' : ''
      } ${visible ? 'edge-handle-visible' : ''}`}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
    </button>
  );
}
