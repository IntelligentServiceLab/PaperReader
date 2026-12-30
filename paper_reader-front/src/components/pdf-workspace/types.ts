import type { RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import type {
  AnnotationItem,
  AnnotationLayerVisibility,
  BBox,
  CitationHighlight,
  HighlightColor,
  NoteTagItem,
  PdfHighlightItem,
  PendingRegion,
  TextBoxStyle,
  ThreadItem,
  TocHighlightTarget,
  TranslationBlock,
  ViewportAnchor,
} from '../../types/workbench';
import type { PinPlacementTarget } from '../../utils/notePin';
import type { DraftTextBoxState } from '../PageTextBoxLayer';
import type { HighlightDisplayStyle } from '../../utils/highlights';

export type ScrollAlign = 'center' | 'top';

export interface PdfWorkspaceHandle {
  scrollToPage: (pdfPage: number, smooth?: boolean) => void;
  scrollToHighlight: (pdfPage: number, bbox?: BBox, align?: ScrollAlign) => void;
  computeFitWidthScale: () => Promise<number | null>;
  resolveBlockHighlights: (block: TranslationBlock) => Promise<CitationHighlight[]>;
  clearHighlightInteraction: () => void;
  clearTextBoxInteraction: () => void;
  clearAnnotationInteraction: () => void;
  clearAllInteraction: () => void;
}

export interface PdfWorkspaceProps {
  paperId: string | null;
  hasPapers: boolean;
  onOpenUpload: () => void;
  initialPage?: number;
  currentPage?: number;
  /** 处于纯译文等 PDF 隐藏态时保留已光栅化位图，返回时免重载闪白 */
  isHidden?: boolean;
  scale: number;
  fitWidthMode?: boolean;
  isResizingLayout?: boolean;
  layoutTransitionKey?: string;
  expectedPdfWidth?: number;
  onAutoFitScale?: (nextScale: number) => void;
  panMode: boolean;
  selectMode: boolean;
  textBoxMode: boolean;
  annotationVisibility: AnnotationLayerVisibility;
  annotations?: AnnotationItem[];
  noteTags?: NoteTagItem[];
  threads?: ThreadItem[];
  highlights: PdfHighlightItem[];
  equationBBoxesByPage?: Record<number, BBox[]>;
  textBBoxesByPage?: Record<number, BBox[]>;
  visualBBoxesByPage?: Record<number, BBox[]>;
  activeHighlightId?: number | null;
  activeAnnotationId?: string | null;
  activeNoteTagId?: number | null;
  activeThreadId?: string | null;
  pinPlacementTarget?: PinPlacementTarget | null;
  pendingRegion: PendingRegion | null;
  visualBBoxes?: BBox[];
  textBBoxes?: BBox[];
  tocHighlight?: TocHighlightTarget | null;
  activeHighlights: CitationHighlight[];
  activeCitationId: string | null;
  highlightVersion: number;
  searchOpen: boolean;
  hasOpenModal?: boolean;
  searchFocusTrigger: number;
  onCloseSearch: () => void;
  onClearCitation?: () => void;
  onClearActiveHighlight?: () => void;
  onClearActiveAnnotation?: () => void;
  onFocusCitation?: () => void;
  onTotalPagesChange: (total: number) => void;
  onPdfDocChange?: (doc: PDFDocumentProxy | null) => void;
  onCurrentPageChange: (page: number) => void;
  onViewportAnchorChange?: (anchor: ViewportAnchor) => void;
  onUserScrollIntent?: () => void;
  onSaveProgress: (paperId: string, page: number) => void;
  onRegionSelected: (region: PendingRegion) => void;
  onCreateNoteFromRegion?: (region: PendingRegion) => void;
  onClickNoteTag?: (noteTagId: number) => void;
  onMoveNotePin?: (noteTagId: number, pdfPage: number, pinBBox: BBox) => void;
  onUnpinNoteTag?: (noteTagId: number) => void;
  onClickThreadPin?: (threadId: string) => void;
  onMoveThreadPin?: (threadId: string, pdfPage: number, pinBBox: BBox) => void;
  onUnpinThreadPin?: (threadId: string) => void;
  onCompletePlacePin?: (target: PinPlacementTarget, pdfPage: number, pinBBox: BBox) => void;
  onCancelPlacePin?: () => void;
  onAskTextSelection: (region: PendingRegion) => void;
  onBeforeQuickTranslate?: () => boolean;
  onPromoteQuickTranslate?: (
    region: PendingRegion,
    translatedText: string,
    openInNewThread?: boolean
  ) => void;
  paperTitle?: string;
  onCreateHighlight: (payload: {
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
  }) => Promise<void>;
  onCreateTextBox: (payload: {
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
    font_size: number;
    style?: TextBoxStyle | null;
  }) => Promise<PdfHighlightItem | null>;
  onUpdateHighlight: (
    id: number,
    payload: {
      color?: HighlightColor;
      comment?: string;
      selected_text?: string;
      font_size?: number;
      rects?: BBox[];
      style?: TextBoxStyle | null;
    }
  ) => Promise<void>;
  onDeleteHighlight: (id: number) => Promise<void>;
  onAskHighlight: (highlight: PdfHighlightItem) => void;
  onExitPanMode: () => void;
  onExitSelectMode: () => void;
  onExitTextBoxMode: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onSetScale?: (nextScale: number) => void;
}

export interface PageBoxProps {
  pdfDoc: PDFDocumentProxy;
  pageNum: number;
  scale: number;
  renderScale: number;
  devicePixelRatio: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  detailViewportVersion: number;
  isCurrentPage: boolean;
  isVisible: boolean;
  defaultBaseSize: PageSize;
  selectMode: boolean;
  textBoxMode: boolean;
  pinMode?: boolean;
  annotationVisibility: AnnotationLayerVisibility;
  annotations?: AnnotationItem[];
  noteTags?: NoteTagItem[];
  threads?: ThreadItem[];
  highlights: PdfHighlightItem[];
  highlightStyle: HighlightDisplayStyle;
  focusedHighlightId: number | null;
  activeAnnotationId?: string | null;
  activeNoteTagId?: number | null;
  activeThreadId?: string | null;
  pendingRegion: PendingRegion | null;
  draftRegionChoice?: PendingRegion | null;
  visualBBoxes?: BBox[];
  textBBoxes?: BBox[];
  tocHighlight?: TocHighlightTarget | null;
  activeHighlights: CitationHighlight[];
  activeCitationId: string | null;
  highlightVersion: number;
  onClearCitation?: () => void;
  searchQuery: string;
  activeMatchIndexInPage: number | null;
  selectedTextBoxId: number | null;
  editingTextBoxId: number | null;
  draftTextBox: DraftTextBoxState | null;
  getCachedTextContent: (pageNum: number) => Promise<TextContent>;
  onPageMeasured: (pageNum: number, node: HTMLDivElement | null) => void;
  onRegionSelected: (region: PendingRegion) => void;
  onClickNoteTag?: (noteTagId: number) => void;
  onMoveNotePin?: (noteTagId: number, pdfPage: number, pinBBox: BBox) => void;
  onUnpinNoteTag?: (noteTagId: number) => void;
  onClickThreadPin?: (threadId: string) => void;
  onMoveThreadPin?: (threadId: string, pdfPage: number, pinBBox: BBox) => void;
  onUnpinThreadPin?: (threadId: string) => void;
  onPlacePinAt?: (pdfPage: number, pinBBox: BBox) => void;
  onDropDraftTextBox: (
    pageNum: number,
    x0: number,
    y0: number,
    widthNorm?: number,
    minHeightNorm?: number
  ) => void;
  onSelectTextBox: (id: number) => void;
  onStartEditTextBox: (id: number) => void;
  onStopEditTextBox: () => void;
  onCommitDraftTextBox: (payload: {
    pdf_page: number;
    rects: BBox[];
    color: HighlightColor;
    selected_text: string;
    font_size: number;
    style?: TextBoxStyle | null;
  }) => Promise<void>;
  onCancelDraftTextBox: () => void;
  onUpdateTextBox: (
    id: number,
    payload: {
      color?: HighlightColor;
      selected_text?: string;
      font_size?: number;
      rects?: BBox[];
      style?: TextBoxStyle | null;
    }
  ) => Promise<void>;
  onDeleteTextBox: (id: number) => Promise<void>;
}

export interface DragRect {
  pageNum: number;
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
  bboxLabel: string;
}

export interface TextSelectionState {
  region: PendingRegion;
  rects: BBox[];
  /** 已剔除独立公式块 bbox 后的可高亮矩形；为空时表示纯公式选区。 */
  highlightRects: BBox[];
  left: number;
  top: number;
  placeBelow: boolean;
}

export interface HighlightEditState {
  highlightId: number;
  left: number;
  top: number;
  placeBelow: boolean;
}

export interface SearchMatch {
  pageNum: number;
  matchIndexInPage: number;
}

export interface PageSize {
  width: number;
  height: number;
}
