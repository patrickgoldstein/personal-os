/// <reference types="vite/client" />
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import type { Highlight } from './studioTypes';
import type { ReaderSelection } from './bookReaderTypes';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  ReaderEngineHandle,
  ReaderPrefs,
  ReaderSearchResult,
  ReaderTocItem,
  ReadingLocationUpdate,
} from './bookReaderTypes';

interface PdfBookReaderProps {
  bookId: number;
  highlights: Highlight[];
  emphasizedId: number | null;
  onSelection: (selection: ReaderSelection | null) => void;
  onHighlightClick: (highlight: Highlight, x: number, y: number) => void;
  prefs: ReaderPrefs;
  initialLocator: string;
  initialCurrentPage: number;
  onTocChange: (items: ReaderTocItem[]) => void;
  onLocationChange: (loc: ReadingLocationUpdate) => void;
  onReady: () => void;
  onError: (message: string) => void;
}

interface OutlineEntry {
  title?: string;
  dest?: string | unknown[] | null;
  items?: OutlineEntry[];
}

interface PageBounds { x: number; y: number; width: number; height: number }

interface PdfPageCanvasProps {
  pdf: PDFDocumentProxy;
  pdfModule: typeof import('pdfjs-dist/legacy/build/pdf.mjs');
  pageNum: number;
  scale: number;
  crop: PageBounds | null;
  highlights: Highlight[];
  emphasizedId: number | null;
  onSelection: (selection: ReaderSelection | null) => void;
  onHighlightClick: (highlight: Highlight, x: number, y: number) => void;
  onPaint: (page: number) => void;
}

const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({ pdf, pdfModule, pageNum, scale, crop, highlights, emphasizedId, onSelection, onHighlightClick, onPaint }) => {
  const [textVersion, setTextVersion] = useState(0);
  const [rects, setRects] = useState<Array<{ h: Highlight; left: number; top: number; width: number; height: number }>>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: 612,
    height: 792,
  });

  useEffect(() => {
    let active = true;
    let cancelRender: (() => void) | undefined;
    let cancelText: (() => void) | undefined;

    async function paint() {
      const page = await pdf.getPage(pageNum);
      if (!active) return;

      const dpr = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale });
      const renderViewport = page.getViewport({ scale: scale * dpr });

      const box = crop || { x: 0, y: 0, width: viewport.width / scale, height: viewport.height / scale };
      const width = box.width * scale, height = box.height * scale;
      setDimensions({ width, height });

      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = Math.ceil(width * dpr);
      canvas.height = Math.ceil(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const renderTask = page.render({ canvas, viewport: renderViewport, transform: [1, 0, 0, 1, -box.x * scale * dpr, -box.y * scale * dpr] });
      cancelRender = () => renderTask.cancel();
      await renderTask.promise;
      if (!active) return;

      const textContainer = textLayerRef.current;
      if (textContainer) {
        textContainer.replaceChildren();
        textContainer.style.left = `${-box.x * scale}px`;
        textContainer.style.top = `${-box.y * scale}px`;
        textContainer.style.width = `${viewport.width}px`;
        textContainer.style.height = `${viewport.height}px`;
        textContainer.style.setProperty('--total-scale-factor', String(scale));
        try {
          const textContent = await page.getTextContent();
          if (!active) return;
          const textLayer = new pdfModule.TextLayer({
            textContentSource: textContent,
            container: textContainer,
            viewport,
          });
          cancelText = () => textLayer.cancel();
          await textLayer.render();
          if (active) setTextVersion(v => v + 1);
        } catch {
          // Selectable text layer is best-effort
        }
        if (active) onPaint(pageNum);
      }
    }

    paint().catch(() => {
      // Ignore cancelled renders on rapid page navigation
    });

    return () => {
      active = false;
      cancelRender?.();
      cancelText?.();
    };
  }, [pdf, pdfModule, pageNum, scale, crop, onPaint]);

  useEffect(() => {
    const layer = textLayerRef.current;
    if (!layer) return;
    const base = layer.getBoundingClientRect();
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    const point = (offset: number): [Text, number] | null => {
      for (const node of nodes) { if (offset <= node.length) return [node, offset]; offset -= node.length; }
      return null;
    };
    const next: typeof rects = [];
    for (const h of highlights) {
      if (h.locatorType !== 'pdf_page' || !h.locatorValue) continue;
      try {
        const loc = JSON.parse(h.locatorValue) as { page: number; start: number; end: number };
        if (loc.page !== pageNum) continue;
        const start = point(loc.start), end = point(loc.end);
        if (!start || !end) continue;
        const range = document.createRange(); range.setStart(...start); range.setEnd(...end);
        for (const rect of Array.from(range.getClientRects())) next.push({ h, left: rect.left - base.left - (crop?.x || 0) * scale, top: rect.top - base.top - (crop?.y || 0) * scale, width: rect.width, height: rect.height });
      } catch { /* Ignore invalid stale locators. */ }
    }
    setRects(next);
  }, [highlights, pageNum, scale, crop, textVersion]);

  const capture = () => {
    const selection = window.getSelection(), layer = textLayerRef.current;
    if (!selection || !layer || selection.isCollapsed || !selection.toString().trim()) return;
    const range = selection.getRangeAt(0);
    if (!layer.contains(range.startContainer) || !layer.contains(range.endContainer)) return;
    const prefix = document.createRange(); prefix.selectNodeContents(layer); prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length, end = start + range.toString().length;
    const rect = range.getBoundingClientRect();
    onSelection({ text: selection.toString().trim(), locatorType: 'pdf_page', locatorValue: JSON.stringify({ page: pageNum, start, end }), label: `Page ${pageNum}`, x: rect.left + rect.width / 2, y: rect.top });
  };
  return (
    <div
      className="br-pdf-page-frame"
      data-pdf-page={pageNum}
      style={{ width: dimensions.width, height: dimensions.height }}
    >
      <canvas ref={canvasRef} aria-label={`PDF page ${pageNum}`} />
      <div ref={textLayerRef} className="br-pdf-text-layer" onMouseUp={capture} />
      {rects.map((r, i) => <button key={`${r.h.id}-${i}`} type="button" className={`br-pdf-highlight is-${r.h.highlightColor || 'amber'}${emphasizedId === r.h.id ? ' is-emphasized' : ''}`} aria-label="Open highlight" style={{ left: r.left, top: r.top, width: r.width, height: r.height }} onClick={e => onHighlightClick(r.h, e.clientX, e.clientY)} />)}
    </div>
  );
};

export const PdfBookReader = forwardRef<ReaderEngineHandle, PdfBookReaderProps>(
  function PdfBookReader(
    {
      bookId, highlights, emphasizedId, onSelection, onHighlightClick,
      prefs,
      initialLocator,
      initialCurrentPage,
      onTocChange,
      onLocationChange,
      onReady,
      onError,
    },
    ref,
  ) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const pendingPageRef = useRef<number | null>(null);
    const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
    const [pdfModule, setPdfModule] = useState<typeof import('pdfjs-dist/legacy/build/pdf.mjs') | null>(null);
    const [pageNum, setPageNum] = useState<number>(1);
    const [totalPages, setTotalPages] = useState<number>(1);
    const [basePageWidth, setBasePageWidth] = useState<number>(612);
    const [stage, setStage] = useState({ width: 840, height: 600 });
    const [bounds, setBounds] = useState<{ page: number; full: PageBounds; trim: PageBounds } | null>(null);
    const [outlineChapters, setOutlineChapters] = useState<Array<{ page: number; label: string }>>(
      [],
    );

    const resolveChapterForPage = useCallback(
      (p: number) => {
        let label = '';
        for (const item of outlineChapters) {
          if (item.page <= p) label = item.label;
        }
        return label;
      },
      [outlineChapters],
    );

    // Measure stage width for fit-width scaling
    useEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      const update = () => {
        setStage({ width: Math.max(1, el.clientWidth - 16), height: Math.max(1, el.clientHeight - 16) });
      };
      update();
      const observer = new ResizeObserver(update);
      observer.observe(el);
      return () => observer.disconnect();
    }, []);

    // Load PDF via hardened pdfjs-dist streaming URL (Range requests supported by FileResponse)
    useEffect(() => {
      let active = true;
      let destroyDoc: (() => void) | undefined;

      async function load() {
        const [viewer, worker] = await Promise.all([
          import('pdfjs-dist/legacy/build/pdf.mjs'),
          import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
        ]);
        if (!active) return;
        viewer.GlobalWorkerOptions.workerSrc = worker.default;

        const loadingTask = viewer.getDocument({
          url: `/api/books/${bookId}/file`,
          enableXfa: false,
          useWasm: false,
          useWorkerFetch: false,
          maxImageSize: 32000000,
          rangeChunkSize: 65536,
        });
        destroyDoc = () => {
          void loadingTask.destroy().catch(() => {});
        };

        const doc = await loadingTask.promise;
        if (!active) {
          void loadingTask.destroy().catch(() => {});
          return;
        }

        const firstPage = await doc.getPage(1);
        const vp = firstPage.getViewport({ scale: 1 });
        if (!active) return;

        const numPages = doc.numPages;
        const parsedInitial = Number.parseInt(initialLocator, 10) || initialCurrentPage || 1;
        const startPage = Math.max(1, Math.min(numPages, parsedInitial));

        pendingPageRef.current = startPage;
        setBasePageWidth(vp.width || 612);
        setTotalPages(numPages);
        setPageNum(startPage);
        setPdfModule(viewer);
        setPdf(doc);
        onReady();

        // Load PDF outline TOC (best-effort)
        try {
          const outline = (await doc.getOutline()) as OutlineEntry[] | null;
          if (!active) return;
          const toc: ReaderTocItem[] = [];
          const chapterMap: Array<{ page: number; label: string }> = [];
          let idx = 0;

          const walk = async (entries: OutlineEntry[], level: number) => {
            for (const entry of entries) {
              let destPage = 1;
              try {
                let dest = entry.dest;
                if (typeof dest === 'string') {
                  dest = await doc.getDestination(dest);
                }
                if (Array.isArray(dest) && dest[0]) {
                  const refObj = dest[0] as Parameters<PDFDocumentProxy['getPageIndex']>[0];
                  const pageIdx = await doc.getPageIndex(refObj);
                  destPage = pageIdx + 1;
                }
              } catch {
                // Keep fallback page 1
              }
              const label = (entry.title || `Section ${idx + 1}`).trim();
              toc.push({
                id: `pdf-toc-${idx++}`,
                label,
                target: String(destPage),
                level,
              });
              chapterMap.push({ page: destPage, label });
              if (entry.items?.length) {
                await walk(entry.items, Math.min(4, level + 1));
              }
            }
          };

          if (outline?.length) {
            await walk(outline, 1);
            chapterMap.sort((a, b) => a.page - b.page);
          }
          if (active) {
            setOutlineChapters(chapterMap);
            onTocChange(toc);
          }
        } catch {
          if (active) onTocChange([]);
        }
      }

      load().catch((err) => {
        if (!active) return;
        onError(
          err instanceof Error
            ? `Could not open PDF: ${err.message}`
            : 'Could not open PDF document.',
        );
      });

      return () => {
        active = false;
        destroyDoc?.();
      };
    }, [bookId, initialLocator, initialCurrentPage, onTocChange, onReady, onError]);

    // Include text, figures and image-only pages in the crop calculation.
    useEffect(() => {
      if (!pdf) return;
      let active = true;
      let cancel: (() => void) | undefined;
      setBounds(null);
      void (async () => {
        const page = await pdf.getPage(pageNum);
        const viewport = page.getViewport({ scale: 1 });
        const full = { x: 0, y: 0, width: viewport.width, height: viewport.height };
        let trim = full;
        try {
          const factor = Math.min(1, 800 / Math.max(viewport.width, viewport.height));
          const scanViewport = page.getViewport({ scale: factor });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(scanViewport.width); canvas.height = Math.ceil(scanViewport.height);
          const task = page.render({ canvas, viewport: scanViewport });
          cancel = () => task.cancel();
          await task.promise;
          const data = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height).data;
          let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;
          for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
            const i = (y * canvas.width + x) * 4;
            if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
              minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
            }
          }
          if (maxX >= 0) {
            const x = Math.max(0, minX / factor - 16), y = Math.max(0, minY / factor - 16);
            const right = Math.min(full.width, (maxX + 1) / factor + 16), bottom = Math.min(full.height, (maxY + 1) / factor + 16);
            trim = { x, y, width: right - x, height: bottom - y };
          }
        } catch { /* Use the full page if scanning fails. */ }
        if (active) setBounds({ page: pageNum, full, trim });
      })().catch(() => { /* Retain the full-page fallback. */ });
      return () => { active = false; cancel?.(); };
    }, [pdf, pageNum]);

    // Emit reading location whenever page changes
    useEffect(() => {
      if (!pdf) return;
      const pct =
        totalPages <= 1
          ? 100
          : Math.round(((pageNum - 1) / Math.max(1, totalPages - 1)) * 1000) / 10;
      onLocationChange({
        locatorType: 'page',
        locatorValue: String(pageNum),
        progressPct: totalPages === 1 ? 100 : pct,
        currentPage: pageNum,
        totalPages,
        chapterLabel: resolveChapterForPage(pageNum) || `Page ${pageNum}`,
      });
    }, [pdf, pageNum, totalPages, resolveChapterForPage, onLocationChange]);

    const goToPage = useCallback(
      (targetPage: number) => {
        const clamped = Math.max(1, Math.min(totalPages, Math.round(targetPage)));
        pendingPageRef.current = prefs.pdfFlow === 'scroll' ? clamped : null;
        setPageNum(clamped);
        if (prefs.pdfFlow === 'scroll' && scrollRef.current) {
          const frame = scrollRef.current.querySelector<HTMLElement>(
            `[data-pdf-page="${clamped}"]`,
          );
          if (frame) { frame.scrollIntoView({ block: 'start' }); pendingPageRef.current = null; }
        } else if (scrollRef.current) {
          scrollRef.current.scrollTop = 0;
        }
      },
      [totalPages, prefs.pdfFlow],
    );

    const handlePaint = useCallback((page: number) => {
      if (pendingPageRef.current !== page) return;
      if (prefs.pdfFlow !== 'scroll') { pendingPageRef.current = null; return; }
      requestAnimationFrame(() => {
        if (pendingPageRef.current !== page) return;
        const frame = scrollRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${page}"]`);
        if (frame) { frame.scrollIntoView({ block: 'start' }); pendingPageRef.current = null; }
      });
    }, [prefs.pdfFlow]);

    // Track visible page in continuous scroll mode
    const handleScroll = useCallback(() => {
      if (prefs.pdfFlow !== 'scroll' || !scrollRef.current) return;
      const containerTop = scrollRef.current.getBoundingClientRect().top;
      const frames = scrollRef.current.querySelectorAll<HTMLElement>('[data-pdf-page]');
      let bestPage = pageNum;
      let bestDist = Infinity;
      for (const frame of Array.from(frames)) {
        const dist = Math.abs(frame.getBoundingClientRect().top - containerTop - 24);
        if (dist < bestDist) {
          bestDist = dist;
          const p = Number(frame.dataset.pdfPage);
          if (p > 0) bestPage = p;
        }
      }
      if (bestPage !== pageNum) {
        setPageNum(bestPage);
      }
    }, [prefs.pdfFlow, pageNum]);

    useImperativeHandle(
      ref,
      () => ({
        prev: () => goToPage(pageNum - 1),
        next: () => goToPage(pageNum + 1),
        goTo: (target: string) => {
          const parsed = Number.parseInt(target, 10);
          if (!Number.isNaN(parsed)) goToPage(parsed);
        },
        seekPercent: (pct: number) => {
          const clamped = Math.max(0, Math.min(100, pct));
          const target = Math.round((clamped / 100) * Math.max(0, totalPages - 1)) + 1;
          goToPage(target);
        },
        search: async (query: string): Promise<ReaderSearchResult[]> => {
          const q = query.trim().toLowerCase();
          if (!q || !pdf) return [];
          const results: ReaderSearchResult[] = [];
          const maxScan = Math.min(totalPages, 250);
          for (let p = 1; p <= maxScan; p++) {
            try {
              const page = await pdf.getPage(p);
              const content = await page.getTextContent();
              const joined = content.items
                .map((item) => ('str' in item ? item.str : ''))
                .join(' ');
              const pos = joined.toLowerCase().indexOf(q);
              if (pos !== -1) {
                const start = Math.max(0, pos - 40);
                const end = Math.min(joined.length, pos + q.length + 80);
                results.push({
                  id: `pdf-sr-${p}`,
                  label: `Page ${p}`,
                  excerpt:
                    (start > 0 ? '…' : '') +
                    joined.slice(start, end).trim() +
                    (end < joined.length ? '…' : ''),
                  target: String(p),
                });
                if (results.length >= 40) break;
              }
            } catch {
              // Skip unreadable page during search
            }
          }
          return results;
        },
      }),
      [goToPage, pageNum, pdf, totalPages],
    );

    const currentBounds = bounds?.page === pageNum ? bounds : null;
    const crop = prefs.pdfFlow === 'single' && prefs.pdfTrimMargins ? currentBounds?.trim || null : null;
    const pageBox = crop || currentBounds?.full || { x: 0, y: 0, width: basePageWidth, height: 792 };
    const fitPage = Math.min(stage.width / pageBox.width, stage.height / pageBox.height);
    const scale = prefs.pdfZoom === 'fit-page' ? fitPage : prefs.pdfZoom === 'fit-width' ? stage.width / pageBox.width : fitPage * prefs.pdfZoom / 100;

    // In scroll mode, render a sensible window around currentPage so huge 500-page PDFs stay snappy
    const pagesToRender =
      prefs.pdfFlow === 'single'
        ? [pageNum]
        : Array.from(
            { length: Math.min(totalPages, 40) },
            (_, i) => Math.max(1, Math.min(totalPages - Math.min(totalPages, 40) + 1, pageNum - 10)) + i,
          );

    const tintClass = prefs.pdfOriginalColors ? '' : `is-tint-${prefs.theme}`;

    return (
      <div className={`br-pdf-shell ${tintClass}${prefs.pdfFlow === 'single' ? ' is-single' : ''}`} data-testid="book-reader-pdf" data-bounds-ready={Boolean(currentBounds)}>
        <div ref={scrollRef} className="br-pdf-scroll" onScroll={handleScroll}>
          {pdf &&
            pdfModule &&
            (prefs.pdfFlow !== 'single' || currentBounds) &&
            pagesToRender.map((p) => (
              <PdfPageCanvas key={p} pdf={pdf} pdfModule={pdfModule} pageNum={p} scale={scale} crop={crop} highlights={highlights} emphasizedId={emphasizedId} onSelection={onSelection} onHighlightClick={onHighlightClick} onPaint={handlePaint} />
            ))}
        </div>
      </div>
    );
  },
);
