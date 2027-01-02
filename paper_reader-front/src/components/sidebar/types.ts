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
export type NotesSubTab = 'annotations' | 'notes';
export type AnnotationSubFilter =
  | 'all'
  | 'commented'
  | 'highlight_only'
  | 'textbox'
  | HighlightColor;
export type NoteTagSubFilter = 'all' | 'pinned' | 'global' | 'from_chat';

export interface LeftSidebarProps {
  collapsed: boolean;
  width: number;
  currentPage: number;
  totalPages: number;
  pdfDoc: PDFDocumentProxy | null;
  activeTab: LeftTabKey;
  onTabChange: (tab: LeftTabKey) => void;
  notesSubTab?: NotesSubTab;
  onNotesSubTabChange?: (subTab: NotesSubTab) => void;
  toc: TocItem[];
  viewportAnchor?: ViewportAnchor | null;
  scrollIntentVersion?: number;
  annotations?: AnnotationItem[];
  noteTags: NoteTagItem[];
  noteTagsLoading?: boolean;
  noteTagsError?: string | null;
  onReloadNoteTags?: () => void;
  highlights: PdfHighlightItem[];
  highlightsLoading?: boolean;
  highlightsError?: string | null;
  onReloadHighlights?: () => void;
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
  onUnpinNoteTag: (id: number) => Promise<void>;
  onDeleteNoteTag: (id: number) => Promise<void>;
  onStartPlaceNotePin: (noteTag: NoteTagItem) => void;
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
  onStartPlaceThreadPin: (thread: ThreadItem) => void;
  onUnpinThread: (threadId: string) => Promise<void>;
  onJumpToThreadPin?: (thread: ThreadItem) => void;
  onExportNotes: (options: ExportNotesOptions) => void;
}
