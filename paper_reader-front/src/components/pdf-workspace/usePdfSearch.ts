import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import { findMatchesInTextContent } from './textLayerSearch';
import type { SearchMatch } from './types';

interface UsePdfSearchOptions {
  pdfDoc: PDFDocumentProxy | null;
  searchOpen: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  getCachedTextContent: (pageNum: number) => Promise<TextContent>;
  scrollToPage: (pdfPage: number, smooth?: boolean) => void;
}

/** 全 PDF 全量文本搜索（复用文字层缓存）与命中项跳转定位。 */
export function usePdfSearch({
  pdfDoc,
  searchOpen,
  scrollRef,
  getCachedTextContent,
  scrollToPage,
}: UsePdfSearchOptions) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [currentMatchIdx, setCurrentMatchIdx] = useState(0);
  const [searching, setSearching] = useState(false);

  // Full-text search across cached/lazy-loaded PDF pages
  useEffect(() => {
    if (!searchOpen || !pdfDoc) {
      setSearchMatches([]);
      setSearching(false);
      return;
    }

    if (!searchQuery.trim()) {
      setSearchMatches([]);
      setCurrentMatchIdx(0);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);

    const timer = window.setTimeout(async () => {
      try {
        const allMatches: SearchMatch[] = [];
        for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
          if (cancelled) return;
          const tc = await getCachedTextContent(pageNum);
          // 与 DOM 高亮层共享同一规范化与断词双态匹配引擎，确保计数/跳页/高亮 100% 一致
          const pageMatches = findMatchesInTextContent(tc, searchQuery);
          for (const m of pageMatches) {
            allMatches.push({ pageNum, matchIndexInPage: m.matchIdx });
          }
        }
        if (!cancelled) {
          setSearchMatches(allMatches);
          setCurrentMatchIdx(0);
          if (allMatches.length > 0) {
            scrollToPage(allMatches[0].pageNum, true);
          }
        }
      } finally {
        if (!cancelled) {
          setSearching(false);
        }
      }
    }, 160);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchOpen, searchQuery, pdfDoc, getCachedTextContent, scrollToPage]);

  const jumpToSearchMatch = useCallback(
    (nextIdx: number) => {
      if (!searchMatches.length) return;
      const wrapped = (nextIdx + searchMatches.length) % searchMatches.length;
      setCurrentMatchIdx(wrapped);
      const match = searchMatches[wrapped];
      scrollToPage(match.pageNum, true);
      window.setTimeout(() => {
        const activeMark = scrollRef.current?.querySelector('mark.pdf-search-match.active');
        if (activeMark instanceof HTMLElement) {
          activeMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 120);
    },
    [searchMatches, scrollRef, scrollToPage]
  );

  const resetSearch = useCallback(() => {
    setSearchQuery('');
    setSearchMatches([]);
  }, []);

  const activeMatch = searchMatches[currentMatchIdx] ?? null;

  return {
    searchQuery,
    setSearchQuery,
    searchMatches,
    setSearchMatches,
    currentMatchIdx,
    searching,
    activeMatch,
    jumpToSearchMatch,
    resetSearch,
  };
}
