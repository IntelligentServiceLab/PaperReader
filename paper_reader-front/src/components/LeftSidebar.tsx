/**
 * 左侧栏入口组件：编排 ./sidebar 下的目录大纲、页面缩略图、批注面板与全篇会话面板。
 */
import { useMemo, useRef, useState } from 'react';
import { AnnotationsPanel } from './sidebar/AnnotationsPanel';
import { AnnotationsToolbar } from './sidebar/AnnotationsToolbar';
import { OutlinePanel } from './sidebar/OutlinePanel';
import { SidebarTabs } from './sidebar/SidebarTabs';
import { ThumbnailsPanel } from './sidebar/ThumbnailsPanel';
import { ThreadsPanel } from './sidebar/ThreadsPanel';
import type { AnnotationFilter, LeftSidebarProps, TocSubTab } from './sidebar/types';

export type { LeftTabKey } from './sidebar/types';

const LEFT_TOC_SUBTAB_KEY = 'pr_left_toc_subtab';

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
  annotations,
  highlights,
  threads,
  activeAnnotationId,
  activeHighlightId = null,
  activeThreadId,
  busy,
  exportingNotes,
  onJumpToPage,
  onJumpToHighlightRect,
  onOpenAnnotation,
  onUpdateAnnotationNote,
  onDeleteAnnotation,
  onUpdateHighlightComment,
  onChangeHighlightColor,
  onDeleteHighlight,
  onOpenThread,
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

  const [annFilter, setAnnFilter] = useState<AnnotationFilter>('all');
  const [filterText, setFilterText] = useState('');

  const thumbScrollRef = useRef<HTMLDivElement | null>(null);

  const freeThreads = useMemo(
    () => threads.filter((t) => !t.annotation_id),
    [threads]
  );

  const totalNotesCount = highlights.length + annotations.length;

  const activeTocIndex = useMemo(() => {
    let bestIdx = -1;
    for (let i = 0; i < toc.length; i += 1) {
      if (toc[i].pdf_page <= currentPage) {
        bestIdx = i;
      }
    }
    return bestIdx;
  }, [toc, currentPage]);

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
        freeThreadsCount={freeThreads.length}
      />

      {/* Annotations Search + Color Filter + Export Bar */}
      {activeTab === 'annotations' && (
        <AnnotationsToolbar
          filterText={filterText}
          onFilterTextChange={setFilterText}
          annFilter={annFilter}
          onAnnFilterChange={setAnnFilter}
          exportingNotes={exportingNotes}
          exportDisabled={(!annotations.length && !highlights.length) || exportingNotes}
          onExportNotes={onExportNotes}
        />
      )}

      {/* Scrollable Tab Content */}
      <div
        ref={thumbScrollRef}
        className="flex-1 overflow-y-auto p-2.5 space-y-1.5"
      >
        {activeTab === 'toc' && tocSubTab === 'outline' && (
          <OutlinePanel
            toc={toc}
            activeTocIndex={activeTocIndex}
            onJumpToPage={onJumpToPage}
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
            annotations={annotations}
            highlights={highlights}
            totalNotesCount={totalNotesCount}
            activeAnnotationId={activeAnnotationId}
            activeHighlightId={activeHighlightId}
            busy={busy}
            annFilter={annFilter}
            filterText={filterText}
            onJumpToHighlightRect={onJumpToHighlightRect}
            onOpenAnnotation={onOpenAnnotation}
            onUpdateAnnotationNote={onUpdateAnnotationNote}
            onDeleteAnnotation={onDeleteAnnotation}
            onUpdateHighlightComment={onUpdateHighlightComment}
            onChangeHighlightColor={onChangeHighlightColor}
            onDeleteHighlight={onDeleteHighlight}
          />
        )}

        {activeTab === 'threads' && (
          <ThreadsPanel
            freeThreads={freeThreads}
            activeThreadId={activeThreadId}
            activeAnnotationId={activeAnnotationId}
            onOpenThread={onOpenThread}
          />
        )}
      </div>
    </aside>
  );
}
