import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  AnnotationItem,
  BBox,
  CreateNoteTagPayload,
  HighlightColor,
  NoteTagItem,
  PdfHighlightItem,
  ThreadItem,
  TocItem,
  UpdateNoteTagPayload,
  ViewportAnchor,
} from '../../types/workbench';
import type { ExportNotesOptions } from '../../utils/exportNotes';

export type LeftTabKey = 'toc' | 'annotations' | 'threads';
export type TocSubTab = 'outline' | 'thumbnails';
export type AnnotationFilter =
  | 'all'
  | 'commented'
  | 'highlight_only'
  | 'note_tag'
  | 'textbox'
  | HighlightColor;

export type MergedNoteItem =
  | { kind: 'highlight'; page: number; item: PdfHighlightItem }
  | { kind: 'note_tag'; page: number; item: NoteTagItem };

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
  annotations?: AnnotationItem[];
  noteTags: NoteTagItem[];
  highlights: PdfHighlightItem[];
  threads: ThreadItem[];
  activeAnnotationId?: string | null;
  activeNoteTagId: number | null;
  activeHighlightId?: number | null;
  activeThreadId: string | null;
  busy: boolean;
  exportingNotes: boolean;
  onJumpToPage: (pdfPage: number) => void;
  onJumpToTocItem: (item: TocItem) => void;
  onJumpToHighlightRect: (pdfPage: number, bbox: BBox, highlightId: number) => void;
  onJumpToNoteTag: (noteTag: NoteTagItem) => void;
  onCreateNoteTag: (payload: CreateNoteTagPayload) => Promise<NoteTagItem>;
  onUpdateNoteTag: (id: number, payload: UpdateNoteTagPayload) => Promise<NoteTagItem>;
  onDeleteNoteTag: (id: number) => Promise<void>;
  onStartBindRegion: (noteTagId: number) => void;
  onUpdateHighlightContent: (
    id: number,
    patch: { selected_text?: string; comment?: string }
  ) => Promise<void>;
  onChangeHighlightColor: (id: number, color: HighlightColor) => Promise<void>;
  onDeleteHighlight: (id: number) => Promise<void>;
  onOpenThread: (threadId: string) => void;
  onNewThread: () => void;
  onRenameThread: (threadId: string, title: string) => Promise<void>;
  onDeleteThread: (threadId: string) => Promise<void>;
  onExportNotes: (options: ExportNotesOptions) => void;
}
