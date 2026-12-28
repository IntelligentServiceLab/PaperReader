/**
 * 左侧栏入口组件：编排 ./sidebar 下的目录大纲、页面缩略图、批注面板与全篇会话面板。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TocItem, ViewportAnchor } from '../types/workbench';
import {
  isCommentedAnnotation,
  isCommentedHighlight,
  isPlainHighlight,
  isTextBoxHighlight,
} from '../utils/exportNotes';
import { AnnotationsPanel } from './sidebar/AnnotationsPanel';
import { AnnotationsToolbar } from './sidebar/AnnotationsToolbar';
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
  annotations,
  highlights,
  threads,
  activeAnnotationId,
  activeHighlightId = null,
  activeThreadId,
  busy,
  exportingNotes,
  onJumpToPage,
  onJumpToTocItem,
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

  const [annFilter, setAnnFilter] = useState<AnnotationFilter>('commented');
  const [filterText, setFilterText] = useState('');

  const thumbScrollRef = useRef<HTMLDivElement | null>(null);

  const freeThreads = useMemo(
    () => threads.filter((t) => !t.annotation_id),
    [threads]
  );

  const totalNotesCount = highlights.length + annotations.length;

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

      if (annFilter === 'ai') continue;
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

    for (const ann of annotations) {
      const isCommented = isCommentedAnnotation(ann);
      if (isCommented) commented += 1;

      if (annFilter !== 'all' && annFilter !== 'ai' && annFilter !== 'commented') continue;
      if (annFilter === 'commented' && !isCommented) continue;
      if (q) {
        const textMatch = (ann.selected_text ?? '').toLowerCase().includes(q);
        const noteMatch = (ann.note ?? '').toLowerCase().includes(q);
        const titleMatch = (ann.title ?? '').toLowerCase().includes(q);
        const pageMatch = `p.${ann.pdf_page} 第${ann.pdf_page}页`.toLowerCase().includes(q);
        if (!textMatch && !noteMatch && !titleMatch && !pageMatch) continue;
      }
      visible += 1;
    }

    return {
      commentedCount: commented,
      plainHighlightsCount: plain,
      visibleNotesCount: visible,
    };
  }, [highlights, annotations, annFilter, filterText]);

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
        freeThreadsCount={freeThreads.length}
      />

      {/* Annotations Search + Color Filter + Export Bar */}
      {activeTab === 'annotations' && (
        <AnnotationsToolbar
          filterText={filterText}
          onFilterTextChange={setFilterText}
          annFilter={annFilter}
          onAnnFilterChange={setAnnFilter}
          annotations={annotations}
          highlights={highlights}
          commentedCount={commentedCount}
          plainHighlightsCount={plainHighlightsCount}
          visibleCount={visibleNotesCount}
          totalNotesCount={totalNotesCount}
          exportingNotes={exportingNotes}
          exportDisabled={(!annotations.length && !highlights.length) || exportingNotes}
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
            annotations={annotations}
            highlights={highlights}
            totalNotesCount={totalNotesCount}
            plainHighlightsCount={plainHighlightsCount}
            activeAnnotationId={activeAnnotationId}
            activeHighlightId={activeHighlightId}
            busy={busy}
            annFilter={annFilter}
            onAnnFilterChange={setAnnFilter}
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
      </div>
    </aside>
  );
}
