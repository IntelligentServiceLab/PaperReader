import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  AnnotationItem,
  BBox,
  HighlightColor,
  PdfHighlightItem,
  ThreadItem,
  TocItem,
  ViewportAnchor,
} from '../../types/workbench';
import type { ExportNotesOptions } from '../../utils/exportNotes';

export type LeftTabKey = 'toc' | 'annotations' | 'threads';
export type TocSubTab = 'outline' | 'thumbnails';
export type AnnotationFilter =
  | 'all'
  | 'commented'
  | 'highlight_only'
  | 'ai'
  | 'textbox'
  | HighlightColor;

export type MergedNoteItem =
  | { kind: 'highlight'; page: number; item: PdfHighlightItem }
  | { kind: 'annotation'; page: number; item: AnnotationItem };

export interface LeftSidebarProps {
  collapsed: boolean;
  width: number;
  currentPage: number;
  totalPages: number;
  pdfDoc: PDFDocumentProxy | null;
  activeTab: LeftTabKey;
  onTabChange: (tab: LeftTabKey) => void;
  toc: TocItem[];
  viewportAnchor?: ViewportAnchor | null;
  scrollIntentVersion?: number;
  annotations: AnnotationItem[];
  highlights: PdfHighlightItem[];
  threads: ThreadItem[];
  activeAnnotationId: string | null;
  activeHighlightId?: number | null;
  activeThreadId: string | null;
  busy: boolean;
  exportingNotes: boolean;
  onJumpToPage: (pdfPage: number) => void;
  onJumpToTocItem: (item: TocItem) => void;
  onJumpToHighlightRect: (pdfPage: number, bbox: BBox, highlightId: number) => void;
  onOpenAnnotation: (annotationId: string) => void;
  onUpdateAnnotation: (
    annotationId: string,
    patch: { title?: string; note?: string }
  ) => Promise<void>;
  onDeleteAnnotation: (annotationId: string) => void;
  onUpdateHighlightContent: (
    id: number,
    patch: { selected_text?: string; comment?: string }
  ) => Promise<void>;
  onChangeHighlightColor: (id: number, color: HighlightColor) => Promise<void>;
  onDeleteHighlight: (id: number) => Promise<void>;
  onOpenThread: (threadId: string) => void;
  onExportNotes: (options: ExportNotesOptions) => void;
}
