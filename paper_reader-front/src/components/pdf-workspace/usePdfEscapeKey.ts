import { useEffect } from 'react';
import type { DraftTextBoxState } from '../PageTextBoxLayer';
import type { HighlightEditState, TextSelectionState } from './types';

interface UsePdfEscapeKeyOptions {
  hasOpenModal: boolean;
  searchOpen: boolean;
  draftTextBox: DraftTextBoxState | null;
  setDraftTextBox: (value: DraftTextBoxState | null) => void;
  editingTextBoxId: number | null;
  setEditingTextBoxId: (value: number | null) => void;
  selectedTextBoxId: number | null;
  setSelectedTextBoxId: (value: number | null) => void;
  editingHighlight: HighlightEditState | null;
  setEditingHighlight: (value: HighlightEditState | null) => void;
  activeHighlightId: number | null;
  onClearActiveHighlight?: () => void;
  activeAnnotationId: string | null;
  onClearActiveAnnotation?: () => void;
  textSelection: TextSelectionState | null;
  setTextSelection: (value: TextSelectionState | null) => void;
  panMode: boolean;
  selectMode: boolean;
  textBoxMode: boolean;
  activeCitationId: string | null;
  activeHighlightsLength: number;
  onClearCitation?: () => void;
  onExitPanMode: () => void;
  onExitSelectMode: () => void;
  onExitTextBoxMode: () => void;
}

/** 按 Esc 时逐层退出当前浮层/模式：草稿文字框 → 编辑文字框 → 选区 → 高亮编辑 → 抓手/框选/文字框模式 → 引用定位。 */
export function usePdfEscapeKey({
  hasOpenModal,
  searchOpen,
  draftTextBox,
  setDraftTextBox,
  editingTextBoxId,
  setEditingTextBoxId,
  selectedTextBoxId,
  setSelectedTextBoxId,
  editingHighlight,
  setEditingHighlight,
  activeHighlightId,
  onClearActiveHighlight,
  activeAnnotationId,
  onClearActiveAnnotation,
  textSelection,
  setTextSelection,
  panMode,
  selectMode,
  textBoxMode,
  activeCitationId,
  activeHighlightsLength,
  onClearCitation,
  onExitPanMode,
  onExitSelectMode,
  onExitTextBoxMode,
}: UsePdfEscapeKeyOptions) {
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (hasOpenModal || searchOpen) return;
        if (draftTextBox) {
          setDraftTextBox(null);
        } else if (editingTextBoxId !== null) {
          setEditingTextBoxId(null);
        } else if (selectedTextBoxId !== null) {
          setSelectedTextBoxId(null);
        } else if (editingHighlight) {
          setEditingHighlight(null);
          onClearActiveHighlight?.();
        } else if (activeHighlightId !== null && onClearActiveHighlight) {
          onClearActiveHighlight();
        } else if (activeAnnotationId !== null && onClearActiveAnnotation) {
          onClearActiveAnnotation();
        } else if (textSelection) {
          setTextSelection(null);
          window.getSelection()?.removeAllRanges();
        } else if (panMode) {
          onExitPanMode();
        } else if (selectMode) {
          onExitSelectMode();
        } else if (textBoxMode) {
          onExitTextBoxMode();
        } else if ((activeCitationId || activeHighlightsLength > 0) && onClearCitation) {
          onClearCitation();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    hasOpenModal,
    searchOpen,
    panMode,
    selectMode,
    textBoxMode,
    textSelection,
    editingHighlight,
    activeHighlightId,
    activeAnnotationId,
    draftTextBox,
    editingTextBoxId,
    selectedTextBoxId,
    activeCitationId,
    activeHighlightsLength,
    onExitPanMode,
    onExitSelectMode,
    onExitTextBoxMode,
    onClearCitation,
    onClearActiveHighlight,
    onClearActiveAnnotation,
    setDraftTextBox,
    setEditingTextBoxId,
    setSelectedTextBoxId,
    setEditingHighlight,
    setTextSelection,
  ]);
}
