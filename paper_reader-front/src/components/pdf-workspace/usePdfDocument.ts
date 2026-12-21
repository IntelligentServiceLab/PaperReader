import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import { fetchPaperPdfBufferApi } from '../../api/papers';
import { pdfjsLib } from './pdfjs';
import type { PageSize } from './types';

interface UsePdfDocumentOptions {
  paperId: string | null;
  initialPage: number;
  onPdfDocChange?: (doc: PDFDocumentProxy | null) => void;
  onTotalPagesChange: (total: number) => void;
  onCurrentPageChange: (page: number) => void;
}

/** 负责按 paperId 加载 PDF 文档、缓存文字层文本内容并维护页数/首页尺寸。 */
export function usePdfDocument({
  paperId,
  initialPage,
  onPdfDocChange,
  onTotalPagesChange,
  onCurrentPageChange,
}: UsePdfDocumentOptions) {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [defaultBaseSize, setDefaultBaseSize] = useState<PageSize>({ width: 595, height: 842 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const textContentCacheRef = useRef<Map<number, TextContent>>(new Map());
  const textContentInflightRef = useRef<Map<number, Promise<TextContent>>>(new Map());

  const getCachedTextContent = useCallback(
    async (pageNum: number): Promise<TextContent> => {
      const cached = textContentCacheRef.current.get(pageNum);
      if (cached) return cached;

      const inflight = textContentInflightRef.current.get(pageNum);
      if (inflight) return inflight;

      if (!pdfDoc) {
        return { items: [], styles: {}, lang: null };
      }

      const promise = pdfDoc
        .getPage(pageNum)
        .then((p) => p.getTextContent())
        .then((tc) => {
          textContentCacheRef.current.set(pageNum, tc);
          textContentInflightRef.current.delete(pageNum);
          return tc;
        })
        .catch((err) => {
          textContentInflightRef.current.delete(pageNum);
          throw err;
        });

      textContentInflightRef.current.set(pageNum, promise);
      return promise;
    },
    [pdfDoc]
  );

  useEffect(() => {
    const controller = new AbortController();
    let loadingTask: PDFDocumentLoadingTask | null = null;
    textContentCacheRef.current.clear();
    textContentInflightRef.current.clear();

    if (!paperId) {
      setPdfDoc(null);
      onPdfDocChange?.(null);
      setError(null);
      onTotalPagesChange(0);
      return;
    }

    setLoading(true);
    setError(null);
    setPdfDoc(null);
    onPdfDocChange?.(null);

    fetchPaperPdfBufferApi(paperId, controller.signal)
      .then((buffer) => {
        if (controller.signal.aborted) return null;
        const pdfAssetBase = `${window.location.origin}${import.meta.env.BASE_URL}pdfjs/`;
        loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(buffer),
          cMapUrl: `${pdfAssetBase}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${pdfAssetBase}standard_fonts/`,
          wasmUrl: `${pdfAssetBase}wasm/`,
          iccUrl: `${pdfAssetBase}iccs/`,
          useSystemFonts: true,
        });
        return loadingTask.promise;
      })
      .then(async (doc) => {
        if (!doc || controller.signal.aborted) {
          void doc?.cleanup();
          return;
        }
        try {
          const p1 = await doc.getPage(1);
          const vp1 = p1.getViewport({ scale: 1.0 });
          if (!controller.signal.aborted) {
            setDefaultBaseSize({ width: vp1.width, height: vp1.height });
          }
        } catch {
          // Keep default A4 fallback
        }
        if (controller.signal.aborted) return;
        setPdfDoc(doc);
        onPdfDocChange?.(doc);
        onTotalPagesChange(doc.numPages);
        onCurrentPageChange(Math.min(Math.max(1, initialPage), doc.numPages));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'PDF 加载失败');
        onTotalPagesChange(0);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
    // Only reload PDF binary when paperId changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paperId]);

  return { pdfDoc, loading, error, defaultBaseSize, getCachedTextContent };
}
