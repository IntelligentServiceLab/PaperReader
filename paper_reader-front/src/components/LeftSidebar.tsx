/**
 * 左侧栏入口组件：编排 ./sidebar 下的目录大纲、页面缩略图、精读笔记/批注面板与统一对话面板。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TocItem, ViewportAnchor } from '../types/workbench';
import {
  isCommentedHighlight,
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
import type { AnnotationFilter, LeftSidebarProps, TocSubTab } from './sidebar/types';

export type { LeftTabKey } from './sidebar/types';

const LEFT_TOC_SUBTAB_KEY = 'pr_left_toc_subtab';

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

export function LeftSidebar({
  collapsed,
  width,
  currentPage,
  totalPages,
  pdfDoc,
  activeTab,
  onTabChange,
  toc,
  viewportAnchor = null,
  scrollIntentVersion = 0,
  noteTags,
  highlights,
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
  onDeleteNoteTag,
  onStartBindRegion,
  onUpdateHighlightContent,
  onChangeHighlightColor,
  onDeleteHighlight,
  onOpenThread,
  onNewThread,
  onRenameThread,
  onDeleteThread,
  onExportNotes,
}: LeftSidebarProps) {
  const [tocSubTab, setTocSubTab] = useState<TocSubTab>(() => readStoredTocSubTab());
  const updateTocSubTab = (next: TocSubTab) => {
    setTocSubTab(next);
    try {
      localStorage.setItem(LEFT_TOC_SUBTAB_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const [annFilter, setAnnFilter] = useState<AnnotationFilter>('commented');
  const [filterText, setFilterText] = useState('');
  const [editingState, setEditingState] = useState<{
    target: NoteEditorTarget;
    onSave: (target: NoteEditorTarget, payload: NoteEditorSavePayload) => Promise<void>;
  } | null>(null);

  const thumbScrollRef = useRef<HTMLDivElement | null>(null);

  const totalNotesCount = highlights.length + noteTags.length;

  const { commentedCount, plainHighlightsCount, visibleNotesCount } = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    let commented = 0;
    let plain = 0;
    let visible = 0;

    for (const hl of highlights) {
      const isCommented = isCommentedHighlight(hl);
      const isPlain = isPlainHighlight(hl);
      if (isCommented) commented += 1;
      if (isPlain) plain += 1;

      if (annFilter === 'note_tag') continue;
      if (annFilter === 'commented' && !isCommented) continue;
      if (annFilter === 'highlight_only' && !isPlain) continue;
      if (annFilter === 'textbox' && !isTextBoxHighlight(hl)) continue;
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
      visible += 1;
    }

    for (const tag of noteTags) {
      // 精读笔记始终计入「批注」总数
      commented += 1;

      if (annFilter !== 'all' && annFilter !== 'note_tag' && annFilter !== 'commented') continue;
      if (q) {
        const textMatch = (tag.selected_text ?? '').toLowerCase().includes(q);
        const noteMatch = (tag.content_md ?? '').toLowerCase().includes(q);
        const titleMatch = (tag.title ?? '').toLowerCase().includes(q);
        const pageMatch = tag.pdf_page
          ? `p.${tag.pdf_page} 第${tag.pdf_page}页`.toLowerCase().includes(q)
          : '全篇主题'.includes(q);
        if (!textMatch && !noteMatch && !titleMatch && !pageMatch) continue;
      }
      visible += 1;
    }

    return {
      commentedCount: commented,
      plainHighlightsCount: plain,
      visibleNotesCount: visible,
    };
  }, [highlights, noteTags, annFilter, filterText]);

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
      {/* iOS Segmented Top Tabs */}
      <SidebarTabs
        activeTab={activeTab}
        onTabChange={onTabChange}
        tocSubTab={tocSubTab}
        onTocSubTabChange={updateTocSubTab}
        totalNotesCount={totalNotesCount}
        freeThreadsCount={threads.length}
      />

      {/* Annotations Search + Color Filter + Export Bar */}
      {activeTab === 'annotations' && (
        <AnnotationsToolbar
          filterText={filterText}
          onFilterTextChange={setFilterText}
          annFilter={annFilter}
          onAnnFilterChange={setAnnFilter}
          noteTags={noteTags}
          highlights={highlights}
          threads={threads}
          commentedCount={commentedCount}
          plainHighlightsCount={plainHighlightsCount}
          noteTagsCount={noteTags.length}
          visibleCount={visibleNotesCount}
          totalNotesCount={totalNotesCount}
          exportingNotes={exportingNotes}
          exportDisabled={(!noteTags.length && !highlights.length && !threads.length) || exportingNotes}
          onCreateGlobalNote={handleOpenCreateGlobalNote}
          onExportNotes={onExportNotes}
        />
      )}

      {/* Scrollable Tab Content */}
      <div
        ref={thumbScrollRef}
        className="flex-1 overflow-y-auto p-2.5"
      >
        <div
          key={`${activeTab}-${activeTab === 'toc' ? tocSubTab : ''}`}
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
            noteTags={noteTags}
            highlights={highlights}
            threads={threads}
            totalNotesCount={totalNotesCount}
            plainHighlightsCount={plainHighlightsCount}
            activeNoteTagId={activeNoteTagId}
            activeHighlightId={activeHighlightId}
            busy={busy}
            annFilter={annFilter}
            onAnnFilterChange={setAnnFilter}
            filterText={filterText}
            onJumpToHighlightRect={onJumpToHighlightRect}
            onJumpToNoteTag={onJumpToNoteTag}
            onOpenEditor={(target, onSave) => setEditingState({ target, onSave })}
            onCreateGlobalNote={handleOpenCreateGlobalNote}
            onUpdateNoteTag={onUpdateNoteTag}
            onDeleteNoteTag={onDeleteNoteTag}
            onStartBindRegion={onStartBindRegion}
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
