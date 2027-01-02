/**
 * 左侧栏入口组件：编排 ./sidebar 下的目录大纲、页面缩略图、批注（高亮/文字框）、精读笔记与统一对话面板。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TocItem, ViewportAnchor } from '../types/workbench';
import {
  isCommentedHighlight,
  isGlobalNoteTag,
  isPlainHighlight,
  isTextBoxHighlight,
} from '../utils/exportNotes';
import { AnnotationsPanel } from './sidebar/AnnotationsPanel';
import { AnnotationsToolbar } from './sidebar/AnnotationsToolbar';
import {
  NoteEditorModal,
  type NoteEditorSavePayload,
  type NoteEditorTarget,
} from './sidebar/NoteEditorModal';
import { OutlinePanel } from './sidebar/OutlinePanel';
import { SidebarTabs } from './sidebar/SidebarTabs';
import { ThumbnailsPanel } from './sidebar/ThumbnailsPanel';
import { ThreadsPanel } from './sidebar/ThreadsPanel';
import type {
  AnnotationSubFilter,
  LeftSidebarProps,
  NotesSubTab,
  NoteTagSubFilter,
  TocSubTab,
} from './sidebar/types';

export type { LeftTabKey, NotesSubTab } from './sidebar/types';

const LEFT_TOC_SUBTAB_KEY = 'pr_left_toc_subtab';
const LEFT_NOTES_SUBTAB_KEY = 'pr_left_notes_subtab';

function sameAnchor(
  a: ViewportAnchor | null | undefined,
  b: ViewportAnchor | null | undefined
): boolean {
  if (!a || !b) return !a && !b;
  return a.page === b.page && a.yNorm === b.yNorm;
}

interface TocLock {
  index: number;
  intentVersion: number;
  settled: boolean;
  baseline: ViewportAnchor | null;
  toc: TocItem[];
}

function readStoredTocSubTab(): TocSubTab {
  try {
    const raw = localStorage.getItem(LEFT_TOC_SUBTAB_KEY);
    if (raw === 'outline' || raw === 'thumbnails') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'outline';
}

function readStoredNotesSubTab(): NotesSubTab {
  try {
    const raw = localStorage.getItem(LEFT_NOTES_SUBTAB_KEY);
    if (raw === 'annotations' || raw === 'notes') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'notes';
}

export function LeftSidebar({
  collapsed,
  width,
  currentPage,
  totalPages,
  pdfDoc,
  activeTab,
  onTabChange,
  notesSubTab: controlledNotesSubTab,
  onNotesSubTabChange,
  toc,
  viewportAnchor = null,
  scrollIntentVersion = 0,
  noteTags,
  noteTagsLoading = false,
  noteTagsError = null,
  onReloadNoteTags,
  highlights,
  highlightsLoading = false,
  highlightsError = null,
  onReloadHighlights,
  threads,
  activeNoteTagId,
  activeHighlightId = null,
  activeThreadId,
  busy,
  exportingNotes,
  onJumpToPage,
  onJumpToTocItem,
  onJumpToHighlightRect,
  onJumpToNoteTag,
  onCreateNoteTag,
  onUpdateNoteTag,
  onUnpinNoteTag,
  onDeleteNoteTag,
  onStartPlaceNotePin,
  onUpdateHighlightContent,
  onChangeHighlightColor,
  onDeleteHighlight,
  onOpenThread,
  onNewThread,
  onRenameThread,
  onDeleteThread,
  onStartPlaceThreadPin,
  onUnpinThread,
  onJumpToThreadPin,
  onExportNotes,
}: LeftSidebarProps) {
  const [tocSubTab, setTocSubTab] = useState<TocSubTab>(() => readStoredTocSubTab());
  const [localNotesSubTab, setLocalNotesSubTab] = useState<NotesSubTab>(() =>
    readStoredNotesSubTab()
  );
  const notesSubTab = controlledNotesSubTab ?? localNotesSubTab;

  const updateTocSubTab = (next: TocSubTab) => {
    setTocSubTab(next);
    try {
      localStorage.setItem(LEFT_TOC_SUBTAB_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const updateNotesSubTab = (next: NotesSubTab) => {
    if (onNotesSubTabChange) {
      onNotesSubTabChange(next);
    } else {
      setLocalNotesSubTab(next);
    }
    try {
      localStorage.setItem(LEFT_NOTES_SUBTAB_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const [annFilter, setAnnFilter] = useState<AnnotationSubFilter>('all');
  const [noteFilter, setNoteFilter] = useState<NoteTagSubFilter>('all');
  const [filterText, setFilterText] = useState('');
  const [editingState, setEditingState] = useState<{
    target: NoteEditorTarget;
    onSave: (target: NoteEditorTarget, payload: NoteEditorSavePayload) => Promise<void>;
  } | null>(null);

  const thumbScrollRef = useRef<HTMLDivElement | null>(null);

  const totalNotesCount = highlights.length + noteTags.length;

  const counts = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    let commentedHighlights = 0;
    let plainHighlights = 0;
    let textboxes = 0;
    let visibleHighlights = 0;

    for (const hl of highlights) {
      const isCommented = isCommentedHighlight(hl);
      const isPlain = isPlainHighlight(hl);
      const isBox = isTextBoxHighlight(hl);
      if (isCommented) commentedHighlights += 1;
      if (isPlain) plainHighlights += 1;
      if (isBox) textboxes += 1;

      if (annFilter === 'commented' && !isCommented) continue;
      if (annFilter === 'highlight_only' && !isPlain) continue;
      if (annFilter === 'textbox' && !isBox) continue;
      if (
        annFilter !== 'all' &&
        annFilter !== 'commented' &&
        annFilter !== 'highlight_only' &&
        annFilter !== 'textbox' &&
        hl.color !== annFilter
      ) {
        continue;
      }
      if (q) {
        const textMatch = (hl.selected_text ?? '').toLowerCase().includes(q);
        const commentMatch = (hl.comment ?? '').toLowerCase().includes(q);
        const pageMatch = `p.${hl.pdf_page} 第${hl.pdf_page}页`.toLowerCase().includes(q);
        if (!textMatch && !commentMatch && !pageMatch) continue;
      }
      visibleHighlights += 1;
    }

    let pinnedNotes = 0;
    let globalNotes = 0;
    let fromChatNotes = 0;
    let visibleNotes = 0;

    for (const tag of noteTags) {
      const isGlobal = isGlobalNoteTag(tag);
      const hasChatSource = (tag.source_refs ?? []).some((r) => Boolean(r?.thread_id));
      if (isGlobal) globalNotes += 1;
      else pinnedNotes += 1;
      if (hasChatSource) fromChatNotes += 1;

      if (noteFilter === 'pinned' && isGlobal) continue;
      if (noteFilter === 'global' && !isGlobal) continue;
      if (noteFilter === 'from_chat' && !hasChatSource) continue;
      if (q) {
        const textMatch = (tag.selected_text ?? '').toLowerCase().includes(q);
        const noteMatch = (tag.content_md ?? '').toLowerCase().includes(q);
        const titleMatch = (tag.title ?? '').toLowerCase().includes(q);
        const pageMatch = tag.pdf_page
          ? `p.${tag.pdf_page} 第${tag.pdf_page}页`.toLowerCase().includes(q)
          : '全篇主题'.includes(q);
        if (!textMatch && !noteMatch && !titleMatch && !pageMatch) continue;
      }
      visibleNotes += 1;
    }

    return {
      commentedHighlights,
      plainHighlights,
      textboxes,
      visibleHighlights,
      pinnedNotes,
      globalNotes,
      fromChatNotes,
      visibleNotes,
    };
  }, [highlights, noteTags, annFilter, noteFilter, filterText]);

  const handleOpenCreateGlobalNote = () => {
    setEditingState({
      target: {
        kind: 'note_tag',
        id: 'new-global',
        page: null,
        modalTitle: '新建全篇主题精读笔记',
        badgeText: '精读笔记',
        initialTitle: '',
        titlePlaceholder: '例如：本文核心方法与实验局限总结',
        titleRequired: true,
        titleMaxLength: 255,
        initialValue: '',
        placeholder: '记录全篇主旨、推导或跨章节关联（支持 Markdown 与 $LaTeX$ 公式）…',
      },
      onSave: async (_target, payload) => {
        await onCreateNoteTag({
          title: payload.title,
          content_md: payload.note,
          pdf_page: null,
          bbox: null,
        });
      },
    });
  };

  const [tocLock, setTocLock] = useState<TocLock | null>(null);
  const latestAnchorRef = useRef<ViewportAnchor | null>(null);

  useEffect(() => {
    latestAnchorRef.current = viewportAnchor ?? null;
  }, [viewportAnchor]);

  useEffect(() => {
    if (!tocLock || tocLock.settled || tocLock.toc !== toc) return;
    const { index, intentVersion } = tocLock;
    const timer = window.setTimeout(() => {
      setTocLock((prev) => {
        if (
          !prev ||
          prev.index !== index ||
          prev.intentVersion !== intentVersion ||
          prev.settled
        ) {
          return prev;
        }
        return { ...prev, settled: true, baseline: latestAnchorRef.current };
      });
    }, 240);
    return () => window.clearTimeout(timer);
  }, [tocLock, toc, viewportAnchor]);

  const lockActive =
    tocLock !== null &&
    tocLock.toc === toc &&
    tocLock.intentVersion === scrollIntentVersion &&
    (!tocLock.settled || sameAnchor(tocLock.baseline, viewportAnchor));

  const activeTocIndex = useMemo(() => {
    if (lockActive && tocLock && tocLock.index >= 0 && tocLock.index < toc.length) {
      return tocLock.index;
    }
    if (viewportAnchor && toc.length > 0) {
      let anchoredIdx = -1;
      for (let i = 0; i < toc.length; i += 1) {
        const item = toc[i];
        const y0 = item.bbox?.[1] ?? 0;
        if (
          item.pdf_page < viewportAnchor.page ||
          (item.pdf_page === viewportAnchor.page && y0 <= viewportAnchor.yNorm + 20)
        ) {
          anchoredIdx = i;
        }
      }
      return anchoredIdx;
    }
    let bestIdx = -1;
    for (let i = 0; i < toc.length; i += 1) {
      if (toc[i].pdf_page <= currentPage) {
        bestIdx = i;
      }
    }
    return bestIdx;
  }, [lockActive, tocLock, viewportAnchor, currentPage, toc]);

  const handleJumpToToc = (item: TocItem, index: number) => {
    setTocLock({
      index,
      intentVersion: scrollIntentVersion,
      settled: false,
      baseline: null,
      toc,
    });
    onJumpToTocItem(item);
  };

  if (collapsed) {
    return null;
  }

  const pageNumbers =
    pdfDoc && totalPages > 0
      ? Array.from({ length: totalPages }, (_, idx) => idx + 1)
      : pdfDoc
        ? Array.from({ length: pdfDoc.numPages }, (_, idx) => idx + 1)
        : [];

  return (
    <aside
      id="workbench-left-sidebar"
      style={{ width }}
      className="shrink-0 bg-white border-r border-[#E6E4DD] flex flex-col min-h-0"
    >
      {/* iOS Segmented Top Tabs + Sub-tabs */}
      <SidebarTabs
        activeTab={activeTab}
        onTabChange={onTabChange}
        tocSubTab={tocSubTab}
        onTocSubTabChange={updateTocSubTab}
        notesSubTab={notesSubTab}
        onNotesSubTabChange={updateNotesSubTab}
        highlightsCount={highlights.length}
        noteTagsCount={noteTags.length}
        totalNotesCount={totalNotesCount}
        freeThreadsCount={threads.length}
      />

      {/* Separated Annotations / Notes Toolbar */}
      {activeTab === 'annotations' && (
        <AnnotationsToolbar
          notesSubTab={notesSubTab}
          filterText={filterText}
          onFilterTextChange={setFilterText}
          annFilter={annFilter}
          onAnnFilterChange={setAnnFilter}
          noteFilter={noteFilter}
          onNoteFilterChange={setNoteFilter}
          noteTags={noteTags}
          highlights={highlights}
          threads={threads}
          commentedHighlightsCount={counts.commentedHighlights}
          plainHighlightsCount={counts.plainHighlights}
          textboxCount={counts.textboxes}
          pinnedNotesCount={counts.pinnedNotes}
          globalNotesCount={counts.globalNotes}
          fromChatNotesCount={counts.fromChatNotes}
          visibleCount={
            notesSubTab === 'annotations' ? counts.visibleHighlights : counts.visibleNotes
          }
          totalInSubTab={notesSubTab === 'annotations' ? highlights.length : noteTags.length}
          exportingNotes={exportingNotes}
          exportDisabled={
            (!noteTags.length && !highlights.length && !threads.length) || exportingNotes
          }
          onCreateGlobalNote={handleOpenCreateGlobalNote}
          onExportNotes={onExportNotes}
        />
      )}

      {/* Scrollable Tab Content */}
      <div ref={thumbScrollRef} className="flex-1 overflow-y-auto p-2.5">
        <div
          key={`${activeTab}-${activeTab === 'toc' ? tocSubTab : activeTab === 'annotations' ? notesSubTab : ''}`}
          className="ios-tab-enter space-y-1.5"
        >
          {activeTab === 'toc' && tocSubTab === 'outline' && (
            <OutlinePanel
              toc={toc}
              activeTocIndex={activeTocIndex}
              onJumpToTocItem={handleJumpToToc}
            />
          )}

          {activeTab === 'toc' && tocSubTab === 'thumbnails' && (
            <ThumbnailsPanel
              pdfDoc={pdfDoc}
              pageNumbers={pageNumbers}
              currentPage={currentPage}
              scrollContainerRef={thumbScrollRef}
              onJumpToPage={onJumpToPage}
            />
          )}

          {activeTab === 'annotations' && (
            <AnnotationsPanel
              notesSubTab={notesSubTab}
              noteTags={noteTags}
              noteTagsLoading={noteTagsLoading}
              noteTagsError={noteTagsError}
              onReloadNoteTags={onReloadNoteTags}
              highlights={highlights}
              highlightsLoading={highlightsLoading}
              highlightsError={highlightsError}
              onReloadHighlights={onReloadHighlights}
              threads={threads}
              plainHighlightsCount={counts.plainHighlights}
              activeNoteTagId={activeNoteTagId}
              activeHighlightId={activeHighlightId}
              busy={busy}
              annFilter={annFilter}
              onAnnFilterChange={setAnnFilter}
              noteFilter={noteFilter}
              onNoteFilterChange={setNoteFilter}
              filterText={filterText}
              onJumpToHighlightRect={onJumpToHighlightRect}
              onJumpToNoteTag={onJumpToNoteTag}
              onOpenEditor={(target, onSave) => setEditingState({ target, onSave })}
              onCreateGlobalNote={handleOpenCreateGlobalNote}
              onUpdateNoteTag={onUpdateNoteTag}
              onUnpinNoteTag={onUnpinNoteTag}
              onDeleteNoteTag={onDeleteNoteTag}
              onStartPlaceNotePin={onStartPlaceNotePin}
              onOpenSourceThread={onOpenThread}
              onUpdateHighlightContent={onUpdateHighlightContent}
              onChangeHighlightColor={onChangeHighlightColor}
              onDeleteHighlight={onDeleteHighlight}
            />
          )}

          {activeTab === 'threads' && (
            <ThreadsPanel
              threads={threads}
              activeThreadId={activeThreadId}
              busy={busy}
              onOpenThread={onOpenThread}
              onNewThread={onNewThread}
              onRenameThread={onRenameThread}
              onDeleteThread={onDeleteThread}
              onStartPlaceThreadPin={onStartPlaceThreadPin}
              onUnpinThread={onUnpinThread}
              onJumpToThreadPin={onJumpToThreadPin}
            />
          )}
        </div>
      </div>

      <NoteEditorModal
        target={editingState?.target ?? null}
        onClose={() => setEditingState(null)}
        onSave={async (target, payload) => {
          if (editingState) {
            await editingState.onSave(target, payload);
          }
        }}
      />
    </aside>
  );
}
