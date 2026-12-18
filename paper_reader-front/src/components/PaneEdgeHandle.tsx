import {
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react';

interface PaneEdgeHandleProps {
  side: 'left' | 'right';
  collapsed: boolean;
  /** 鼠标靠近对应侧边时显示，离开后隐藏（不拦截阅读区点击） */
  visible: boolean;
  onToggle: () => void;
  /** 展开动作的提示文案，如「展开左侧栏 (Ctrl+B)」 */
  expandLabel: string;
  /** 折叠动作的提示文案，如「折叠左侧栏 (Ctrl+B)」 */
  collapseLabel: string;
  ariaControlsId?: string;
}

/**
 * 贴在阅读区左右边缘的侧栏折叠把手：默认隐藏，鼠标悬停对应侧边时浮现，
 * 折叠态以琥珀色高亮提示可展开。
 */
export function PaneEdgeHandle({
  side,
  collapsed,
  visible,
  onToggle,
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
