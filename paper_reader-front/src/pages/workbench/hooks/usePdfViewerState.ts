import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { updatePaperProgressApi } from '../../../api/papers';
import type { PdfWorkspaceHandle } from '../../../components/PdfWorkspace';
import type {
  PaperItem,
  TocHighlightTarget,
  ViewportAnchor,
} from '../../../types/workbench';
import { SHOW_ANNOTATIONS_KEY } from '../constants';
import { stepZoomIn, stepZoomOut } from '../helpers';
import { readStoredShowAnnotations } from '../storage';

interface UsePdfViewerStateOptions {
  pdfRef: RefObject<PdfWorkspaceHandle | null>;
  papersRef: RefObject<PaperItem[]>;
  activePaperIdRef: RefObject<string | null>;
  setPapers: Dispatch<SetStateAction<PaperItem[]>>;
}

/** PDF 阅读视图状态：文档实例、缩放/适应宽度、页码与进度上报、交互模式开关。 */
export function usePdfViewerState({
  pdfRef,
  papersRef,
  activePaperIdRef,
  setPapers,
}: UsePdfViewerStateOptions) {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [scale, setScale] = useState(1.25);
  const [zoomMode, setZoomMode] = useState<'fit-width' | 'manual'>('fit-width');
  const [totalPages, setTotalPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [selectMode, setSelectMode] = useState(false);
  const [textBoxMode, setTextBoxMode] = useState(false);
  const [showAnnotations, setShowAnnotations] = useState<boolean>(() =>
    readStoredShowAnnotations()
  );

  useEffect(() => {
    try {
      localStorage.setItem(SHOW_ANNOTATIONS_KEY, String(showAnnotations));
    } catch {
      // ignore storage errors
    }
  }, [showAnnotations]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);
  const [viewportAnchor, setViewportAnchor] = useState<ViewportAnchor | null>(null);
  const [tocHighlight, setTocHighlight] = useState<TocHighlightTarget | null>(null);

  const totalPagesRef = useRef<number>(0);
  const currentPageRef = useRef<number>(1);

  const handleZoomIn = useCallback(() => {
    setZoomMode('manual');
    setScale((s) => stepZoomIn(s));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoomMode('manual');
    setScale((s) => stepZoomOut(s));
  }, []);

  const handleFitWidth = useCallback(async () => {
    setZoomMode('fit-width');
    const nextScale = await pdfRef.current?.computeFitWidthScale();
    if (nextScale !== null && nextScale !== undefined) {
      setScale(nextScale);
    }
  }, [pdfRef]);

  const handleTotalPagesChange = useCallback(
    (numPages: number) => {
      setTotalPages(numPages);
      totalPagesRef.current = numPages;
      const currentId = activePaperIdRef.current;
      if (!currentId || numPages <= 0) return;

      const existing = papersRef.current.find((p) => p.paper_id === currentId);
      if (existing && existing.total_pages !== numPages) {
        const pageToKeep = Math.max(1, existing.last_page ?? currentPageRef.current);
        setPapers((prev) =>
          prev.map((p) =>
            p.paper_id === currentId ? { ...p, total_pages: numPages } : p
          )
        );
        void updatePaperProgressApi(currentId, pageToKeep, numPages).catch(() => {
          // Silent background metadata sync
        });
      }
    },
    [activePaperIdRef, papersRef, setPapers]
  );

  const handleCurrentPageChange = useCallback((page: number) => {
    setCurrentPage(page);
    currentPageRef.current = page;
  }, []);

  const handleSaveProgress = useCallback(
    (paperId: string, page: number) => {
      const total = totalPagesRef.current > 0 ? totalPagesRef.current : undefined;
      setPapers((prev) =>
        prev.map((p) =>
          p.paper_id === paperId
            ? { ...p, last_page: page, ...(total ? { total_pages: total } : {}) }
            : p
        )
      );
      void updatePaperProgressApi(paperId, page, total).catch(() => {
        // Ignore silent background progress error
      });
    },
    [setPapers]
  );

  const resetReaderForPaper = useCallback(() => {
    setPdfDoc(null);
    setSearchOpen(false);
    setTotalPages(0);
    totalPagesRef.current = 0;
    setCurrentPage(1);
    currentPageRef.current = 1;
    setScale(1.25);
    setZoomMode('fit-width');
    setViewportAnchor(null);
    setTocHighlight(null);
  }, []);

  return {
    pdfDoc,
    setPdfDoc,
    scale,
    setScale: setScale as Dispatch<SetStateAction<number>>,
    zoomMode,
    setZoomMode: setZoomMode as Dispatch<SetStateAction<'fit-width' | 'manual'>>,
    totalPages,
    totalPagesRef,
    currentPage,
    setCurrentPage: setCurrentPage as Dispatch<SetStateAction<number>>,
    currentPageRef,
    selectMode,
    setSelectMode: setSelectMode as Dispatch<SetStateAction<boolean>>,
    textBoxMode,
    setTextBoxMode: setTextBoxMode as Dispatch<SetStateAction<boolean>>,
    showAnnotations,
    setShowAnnotations: setShowAnnotations as Dispatch<SetStateAction<boolean>>,
    searchOpen,
    setSearchOpen: setSearchOpen as Dispatch<SetStateAction<boolean>>,
    searchFocusTrigger,
    setSearchFocusTrigger: setSearchFocusTrigger as Dispatch<SetStateAction<number>>,
    viewportAnchor,
    setViewportAnchor,
    tocHighlight,
    setTocHighlight,
    handleZoomIn,
    handleZoomOut,
    handleFitWidth,
    handleTotalPagesChange,
    handleCurrentPageChange,
    handleSaveProgress,
    resetReaderForPaper,
  };
}
