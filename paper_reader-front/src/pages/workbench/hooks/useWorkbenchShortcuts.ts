import { useEffect, type Dispatch, type SetStateAction } from 'react';
import type { TranslationViewMode } from '../../../types/workbench';
import { isEditableElement } from '../helpers';

interface UseWorkbenchShortcutsOptions {
  activePaperId: string | null;
  translationViewMode?: TranslationViewMode;
  searchOpen: boolean;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  setSearchFocusTrigger: Dispatch<SetStateAction<number>>;
  anyModalOpen: boolean;
  updateLeftCollapsed: (next: boolean | ((prev: boolean) => boolean)) => void;
  updateRightCollapsed: (next: boolean | ((prev: boolean) => boolean)) => void;
  focusChatInput: () => void;
  handleZoomIn: () => void;
  handleZoomOut: () => void;
  handleFitWidth: () => void;
  onTogglePanMode?: () => void;
}

/** 桌面端全局快捷键：Ctrl/Cmd+F 搜索、Ctrl/Cmd+B 左侧栏、Alt/Option+J 右侧 AI 助手、Ctrl/Cmd+/ 聚焦提问、缩放、P 抓手平移与 Esc 关闭搜索。 */
export function useWorkbenchShortcuts({
  activePaperId,
  translationViewMode,
  searchOpen,
  setSearchOpen,
  setSearchFocusTrigger,
  anyModalOpen,
  updateLeftCollapsed,
  updateRightCollapsed,
  focusChatInput,
  handleZoomIn,
  handleZoomOut,
  handleFitWidth,
  onTogglePanMode,
}: UseWorkbenchShortcutsOptions) {
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const hasModifier = ev.ctrlKey || ev.metaKey;

      if (ev.key === 'Escape') {
        if (searchOpen && !anyModalOpen) {
          setSearchOpen(false);
        }
        return;
      }

      if (anyModalOpen) return;

      if (hasModifier && ev.key.toLowerCase() === 'f' && activePaperId) {
        ev.preventDefault();
        setSearchOpen(true);
        setSearchFocusTrigger((v) => v + 1);
        return;
      }

      // Alt/Option + J 提前至 isEditableElement 之前处理：避免与浏览器下载快捷键冲突，
      // 并在 AI 对话输入框聚焦时也能一键收起右侧栏（兼容 macOS Option+J 输出 ∆ 字符）。
      if (
        ev.altKey &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.shiftKey &&
        (ev.code === 'KeyJ' || ev.key.toLowerCase() === 'j')
      ) {
        ev.preventDefault();
        updateRightCollapsed((v) => !v);
        return;
      }

      if (isEditableElement(ev.target)) return;

      if (hasModifier && ev.key.toLowerCase() === 'b') {
        ev.preventDefault();
        updateLeftCollapsed((v) => !v);
      } else if (hasModifier && ev.key === '/') {
        ev.preventDefault();
        updateRightCollapsed(false);
        focusChatInput();
      } else if (hasModifier && (ev.key === '=' || ev.key === '+')) {
        ev.preventDefault();
        handleZoomIn();
      } else if (hasModifier && (ev.key === '-' || ev.key === '_')) {
        ev.preventDefault();
        handleZoomOut();
      } else if (hasModifier && ev.key === '0') {
        ev.preventDefault();
        void handleFitWidth();
      } else if (
        !hasModifier &&
        !ev.altKey &&
        !ev.shiftKey &&
        ev.key.toLowerCase() === 'p' &&
        activePaperId &&
        translationViewMode !== 'only' &&
        onTogglePanMode
      ) {
        ev.preventDefault();
        onTogglePanMode();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activePaperId,
    translationViewMode,
    searchOpen,
    anyModalOpen,
    updateLeftCollapsed,
    updateRightCollapsed,
    handleZoomIn,
    handleZoomOut,
    handleFitWidth,
    onTogglePanMode,
    setSearchOpen,
    setSearchFocusTrigger,
    focusChatInput,
  ]);
}
