import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import ePub, {
  EpubCFI,
  type Book as EpubBook,
  type Contents,
  type Layout,
  type Location as EpubLocation,
  type NavItem,
  type Rendition,
} from 'epubjs';
import type { Highlight } from './studioTypes';
import type { ReaderSelection } from './bookReaderTypes';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  columnWidthToCh,
  type ReaderEngineHandle,
  type ReaderPrefs,
  type ReaderSearchResult,
  type ReaderTocItem,
  type ReadingLocationUpdate,
} from './bookReaderTypes';

interface EpubReaderProps {
  bookId: number;
  highlights: Highlight[];
  emphasizedId: number | null;
  onSelection: (selection: ReaderSelection | null) => void;
  onHighlightClick: (highlight: Highlight, x: number, y: number) => void;
  prefs: ReaderPrefs;
  initialLocator: string;
  initialLocationsJson: string | null;
  onTocChange: (items: ReaderTocItem[]) => void;
  onLocationChange: (loc: ReadingLocationUpdate) => void;
  onLocationsGenerated: (locationsJson: string) => void;
  onReady: () => void;
  onError: (message: string) => void;
  onIframeKeyDown?: (e: KeyboardEvent) => void;
}

const THEME_STYLES: Record<
  ReaderPrefs['theme'],
  { bg: string; fg: string; muted: string; link: string }
> = {
  paper: {
    bg: '#fffdf9',
    fg: '#1f2430',
    muted: '#5b6170',
    link: '#2d7a68',
  },
  sepia: {
    bg: '#f5efe2',
    fg: '#2e261c',
    muted: '#5e503d',
    link: '#286a5a',
  },
  night: {
    bg: '#181c23',
    fg: '#e8e6df',
    muted: '#b0b5bf',
    link: '#52b79e',
  },
};

function sanitizeEpubDocument(doc: Document | null | undefined): void {
  if (!doc) return;
  const forbidden = doc.querySelectorAll(
    'script, iframe, object, embed, base, meta[http-equiv="refresh" i]',
  );
  forbidden.forEach((el) => el.remove());

  const all = doc.querySelectorAll('*');
  all.forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (
        (name === 'href' ||
          name === 'src' ||
          name === 'xlink:href' ||
          name === 'action' ||
          name === 'formaction') &&
        (val.startsWith('javascript:') ||
          val.startsWith('vbscript:') ||
          val.startsWith('data:text/html'))
      ) {
        el.removeAttribute(attr.name);
      }
    }
  });

  if (doc.head && !doc.head.querySelector('meta[http-equiv="Content-Security-Policy"]')) {
    const meta = doc.createElement('meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    meta.setAttribute('content', "script-src 'none'; object-src 'none';");
    doc.head.prepend(meta);
  }
}

function flattenToc(items: NavItem[], level = 1, acc: ReaderTocItem[] = []): ReaderTocItem[] {
  for (const item of items) {
    const label = (item.label || '').trim() || 'Untitled section';
    const href = (item.href || '').trim();
    if (href) {
      acc.push({
        id: item.id || `epub-toc-${acc.length}`,
        label,
        target: href,
        level: Math.min(4, level),
      });
    }
    if (item.subitems?.length) {
      flattenToc(item.subitems, level + 1, acc);
    }
  }
  return acc;
}

function constrainReflowablePages(rendition: Rendition): void {
  // epub.js formats the document just before measuring its columns. Its type
  // declarations omit the layout getter and the last two format parameters.
  const layout = rendition.layout(undefined) as Omit<Layout, 'format'> & {
    format(contents: Contents, section?: unknown, axis?: string): void | Promise<void>;
  };
  if (layout.name !== 'reflowable') return;

  const format = layout.format.bind(layout);
  const preparedDocuments = new WeakSet<Document>();
  layout.format = (contents, section, axis) => {
    const result = format(contents, section, axis);
    const { document: doc, window: frameWindow } = contents;
    if (!doc.body || frameWindow.getComputedStyle(doc.body).writingMode !== 'horizontal-tb') return result;

    const { width, height, columnWidth, gap } = layout.props;
    const setLayout = (element: HTMLElement, declarations: Record<string, string>) => {
      for (const [property, value] of Object.entries(declarations)) {
        element.style.setProperty(property, value, 'important');
      }
    };

    // Publisher styles can leave the body unbounded or make it a flex
    // container. Both prevent the text from fragmenting into page columns.
    setLayout(doc.body, {
      display: 'block',
      width: `${width}px`,
      height: `${height}px`,
      'min-width': '0',
      'max-width': 'none',
      'min-height': '0',
      'max-height': 'none',
      'box-sizing': 'border-box',
      overflow: 'visible',
      'column-count': 'auto',
      'column-width': `${columnWidth}px`,
      'column-gap': `${gap}px`,
      'column-fill': 'auto',
    });

    if (!preparedDocuments.has(doc)) {
      preparedDocuments.add(doc);
      setLayout(doc.documentElement, { overflow: 'hidden', 'overscroll-behavior': 'none' });

      // Give text in a publisher's vertically scrolling wrapper to the same
      // column flow as the surrounding chapter.
      for (const element of doc.body.querySelectorAll<HTMLElement>('main, article, section, div')) {
        const { overflowY } = frameWindow.getComputedStyle(element);
        if ((overflowY === 'auto' || overflowY === 'scroll') && element.scrollHeight > element.clientHeight) {
          setLayout(element, {
            display: 'block',
            height: 'auto',
            'min-height': '0',
            'max-height': 'none',
            overflow: 'visible',
          });
        }
      }
    }
    return result;
  };
}

function applyThemeToRendition(rendition: Rendition, prefs: ReaderPrefs): void {
  const colors = THEME_STYLES[prefs.theme];
  const fontStack =
    prefs.fontFamily === 'serif'
      ? "'Newsreader Variable', Georgia, 'Times New Roman', serif"
      : "'Inter Variable', system-ui, -apple-system, sans-serif";
  const maxWidth = columnWidthToCh(prefs.columnWidth);

  // epub.js appends rules on every update; remove its previous generated sheet
  // so switching back to paper also removes the night-only text overrides.
  const contents = rendition.getContents() as unknown as Array<{ document: Document }>;
  contents.forEach((content) => content.document?.getElementById('epubjs-inserted-css-default')?.remove());
  rendition.themes.default({
    html: {
      background: `${colors.bg} !important`,
      color: `${colors.fg} !important`,
    },
    body: {
      background: `${colors.bg} !important`,
      color: `${colors.fg} !important`,
      'font-family': `${fontStack} !important`,
      'font-size': `${prefs.fontSize}px !important`,
      'line-height': `${prefs.lineHeight} !important`,
      'max-width': prefs.flow === 'scroll' ? `${maxWidth} !important` : 'none',
      margin: prefs.flow === 'scroll' ? '0 auto !important' : '0 !important',
      padding: prefs.flow === 'scroll' ? '28px 24px 48px !important' : '0 !important',
    },
    'p, li, div, span, blockquote': {
      'line-height': `${prefs.lineHeight} !important`,
      ...(prefs.theme === 'night' ? { color: `${colors.fg} !important`, background: 'transparent !important' } : {}),
    },
    'h1, h2, h3, h4, h5, h6': prefs.theme === 'night'
      ? { color: `${colors.fg} !important`, background: 'transparent !important' }
      : {},
    'a, a:visited': {
      color: `${colors.link} !important`,
    },
    img: {
      'max-width': '100% !important',
      height: 'auto !important',
    },
  });
  rendition.themes.fontSize(`${prefs.fontSize}px`);
}

export const EpubReader = forwardRef<ReaderEngineHandle, EpubReaderProps>(function EpubReader(
  {
    bookId, highlights, emphasizedId, onSelection, onHighlightClick,
    prefs,
    initialLocator,
    initialLocationsJson,
    onTocChange,
    onLocationChange,
    onLocationsGenerated,
    onReady,
    onError,
    onIframeKeyDown,
  },
  ref,
) {
  const highlightsRef = useRef(highlights); highlightsRef.current = highlights;
  const selectionRef = useRef(onSelection); selectionRef.current = onSelection;
  const emphasizedRef = useRef(emphasizedId); emphasizedRef.current = emphasizedId;
  const clickRef = useRef(onHighlightClick); clickRef.current = onHighlightClick;
  const appliedRef = useRef<string[]>([]);
  const syncHighlights = useCallback(() => {
    const rendition = renditionRef.current;
    if (!rendition) return;
    appliedRef.current.forEach(cfi => rendition.annotations.remove(cfi, 'highlight'));
    appliedRef.current = [];
    for (const h of highlightsRef.current) {
      if (h.locatorType !== 'epub_cfi' || !h.locatorValue) continue;
      try {
        rendition.annotations.highlight(h.locatorValue, {}, undefined, emphasizedRef.current === h.id ? 'spark-highlight-emphasized' : 'spark-highlight', { fill: h.highlightColor === 'teal' ? '#41b6a0' : h.highlightColor === 'indigo' ? '#8580df' : '#e5b347', 'fill-opacity': '0.35', 'mix-blend-mode': 'normal' });
        appliedRef.current.push(h.locatorValue);
      } catch { /* Ignore invalid stale locators. */ }
    }
  }, []);
  const viewportRef = useRef<HTMLDivElement>(null);
  const bookRef = useRef<EpubBook | null>(null);
  const renditionRef = useRef<Rendition | null>(null);
  const tocRef = useRef<ReaderTocItem[]>([]);
  const currentCfiRef = useRef<string>(initialLocator);
  const prefsRef = useRef<ReaderPrefs>(prefs);
  prefsRef.current = prefs;
  const styledPrefsRef = useRef(prefs);
  const keyHandlerRef = useRef(onIframeKeyDown);
  keyHandlerRef.current = onIframeKeyDown;

  const findChapterLabel = useCallback((href: string | undefined): string => {
    if (!href) return '';
    const clean = href.split('#', 1)[0];
    const hit = tocRef.current.find((item) => {
      const targetClean = item.target.split('#', 1)[0];
      return (
        item.target === href ||
        targetClean === clean ||
        clean.endsWith(targetClean) ||
        targetClean.endsWith(clean)
      );
    });
    return hit?.label || '';
  }, []);

  // Load EPUB archive & mount rendition (re-mounts cleanly when flow changes)
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let book: EpubBook | null = null;
    // epub.js accepts a CFI to restore on resize, though its declaration omits it.
    let rendition: (Rendition & {
      resize(width: number, height: number, cfi?: string): void;
    }) | null = null;
    let observer: ResizeObserver | null = null;

    async function mount() {
      const res = await fetch(`/api/books/${bookId}/file`, {
        signal: controller.signal,
        mode: 'same-origin',
        cache: 'no-store',
      });
      if (!res.ok) throw new Error('Could not load EPUB file.');
      const buffer = await res.arrayBuffer();
      if (!active || !viewportRef.current) return;

      viewportRef.current.replaceChildren();
      book = ePub(buffer);
      bookRef.current = book;

      const isScroll = prefs.flow === 'scroll';
      rendition = book.renderTo(viewportRef.current, {
        width: viewportRef.current.clientWidth,
        height: viewportRef.current.clientHeight,
        resizeOnOrientationChange: false,
        flow: isScroll ? 'scrolled-doc' : 'paginated',
        manager: isScroll ? 'continuous' : 'default',
        spread: 'none',
        // epub.js can re-enable spreads from the book's metadata during startup.
        minSpreadWidth: Number.POSITIVE_INFINITY,
        allowScriptedContent: false,
      });
      renditionRef.current = rendition;

      // XSS defense-in-depth sanitizer + CSP injection for every rendered chapter
      rendition.hooks.content.register((contents: Contents) => {
        sanitizeEpubDocument(contents?.document);
        contents.document.addEventListener('click', (event: MouseEvent) => {
          if (!contents.window.getSelection()?.isCollapsed) return;
          for (const h of highlightsRef.current) {
            if (h.locatorType !== 'epub_cfi' || !h.locatorValue) continue;
            try {
              if (new EpubCFI(h.locatorValue).spinePos !== contents.sectionIndex) continue;
              const range = contents.range(h.locatorValue);
              if (Array.from(range.getClientRects()).some(r => event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom)) {
                const frame = (contents.window.frameElement as HTMLElement | null)?.getBoundingClientRect();
                clickRef.current(h, (frame?.left || 0) + event.clientX, (frame?.top || 0) + event.clientY);
                break;
              }
            } catch { /* Locator belongs to another chapter. */ }
          }
        });
      });

      applyThemeToRendition(rendition, prefsRef.current);
      styledPrefsRef.current = prefsRef.current;

      rendition.on('mousedown', () => selectionRef.current(null));
      rendition.on('selected', (cfi: string, contents: Contents) => {
        const selection = contents.window.getSelection();
        if (!selection || selection.isCollapsed || !selection.toString().trim()) return;
        const range = selection.getRangeAt(0).cloneRange();
        // epub.js expects text offsets; selections of entire elements use child offsets.
        const normalize = (node: Node, offset: number, end: boolean): [Node, number] => {
          if (node.nodeType === Node.TEXT_NODE) return [node, offset];
          const children = node.childNodes;
          let child = children[end ? Math.max(0, offset - 1) : Math.min(offset, children.length - 1)];
          if (!child) return [node, offset];
          while (child.nodeType !== Node.TEXT_NODE && child.childNodes.length) child = end ? child.lastChild! : child.firstChild!;
          return [child, end ? (child.textContent?.length || 0) : 0];
        };
        const start = normalize(range.startContainer, range.startOffset, false);
        const end = normalize(range.endContainer, range.endOffset, true);
        range.setStart(...start); range.setEnd(...end);
        cfi = contents.cfiFromRange(range);
        const rect = range.getBoundingClientRect();
        const frame = (contents.window.frameElement as HTMLElement | null)?.getBoundingClientRect();
        selectionRef.current({ text: selection.toString().trim(), locatorType: 'epub_cfi', locatorValue: cfi,
          label: findChapterLabel((contents as unknown as { section?: { href?: string } }).section?.href) || 'Passage',
          x: (frame?.left || 0) + rect.left + rect.width / 2, y: (frame?.top || 0) + rect.top });
      });
      rendition.on('keydown', (evt: KeyboardEvent) => {
        keyHandlerRef.current?.(evt);
      });

      const cfiComparator = new EpubCFI();
      const emitRelocated = (location: Partial<EpubLocation>) => {
        if (!active || !book) return;
        const start = location.start?.cfi;
        if (!start) return;
        const end = location.end?.cfi;
        const anchor = currentCfiRef.current;
        // Keep the saved passage visible through successive changes to page size.
        const anchorOnPage = !isScroll && end && cfiComparator.isCfiString(anchor)
          && cfiComparator.compare(start, anchor) <= 0 && cfiComparator.compare(anchor, end) <= 0;
        const cfi = anchorOnPage ? anchor : start;
        currentCfiRef.current = cfi;

        let pct = 0;
        let currentPage = 0;
        let totalPages = 0;

        const locs = book.locations as unknown as {
          length?: () => number;
          percentageFromCfi?: (c: string) => number;
          locationFromCfi?: (c: string) => number;
        };

        const locLen = typeof locs?.length === 'function' ? locs.length() : 0;
        if (locLen > 0 && cfi) {
          const frac = locs.percentageFromCfi ? locs.percentageFromCfi(cfi) : 0;
          pct = Math.max(0, Math.min(100, Math.round(frac * 1000) / 10));
          const locIdx = locs.locationFromCfi ? locs.locationFromCfi(cfi) : 0;
          totalPages = Math.max(1, locLen);
          currentPage = Math.max(1, Math.min(totalPages, Number(locIdx) + 1));
        } else if (typeof location?.start?.percentage === 'number') {
          pct = Math.max(0, Math.min(100, Math.round(location.start.percentage * 1000) / 10));
          const spineLen =
            ((book.spine as unknown as { spineItems?: unknown[] })?.spineItems?.length || 1);
          totalPages = spineLen;
          currentPage = Math.max(1, Math.round((pct / 100) * spineLen) || 1);
        }

        const chapterLabel = findChapterLabel(location?.start?.href);
        onLocationChange({
          locatorType: 'cfi',
          locatorValue: cfi,
          progressPct: pct,
          currentPage,
          totalPages,
          chapterLabel,
        });
      };

      rendition.on('relocated', emitRelocated);

      await Promise.all([book.ready, rendition.started]);
      if (!active) return;
      if (!isScroll) constrainReflowablePages(rendition);

      // Load TOC
      try {
        const nav = await book.loaded.navigation;
        if (active) {
          const flattened = flattenToc(nav?.toc || []);
          tocRef.current = flattened;
          onTocChange(flattened);
        }
      } catch {
        if (active) {
          tocRef.current = [];
          onTocChange([]);
        }
      }

      // Restore cached locations or generate in background
      if (initialLocationsJson) {
        try {
          book.locations.load(initialLocationsJson);
        } catch {
          // Will regenerate below
        }
      }

      const startTarget = currentCfiRef.current || undefined;
      try {
        await rendition.display(startTarget);
      } catch {
        // Fallback if stored CFI is invalid
        currentCfiRef.current = '';
        await rendition.display();
      }
      if (!active) return;
      syncHighlights();
      onReady();

      // Follow the reading area so window changes and Focus Mode use the same anchor.
      observer = new ResizeObserver(() => {
        const view = rendition;
        // Let pending page turns finish before resizing clears the current view.
        void view?.q.enqueue(() => {
          if (!active || !viewportRef.current) return;
          const { clientWidth, clientHeight } = viewportRef.current;
          if (!clientWidth || !clientHeight ||
              (clientWidth === view.settings.width && clientHeight === view.settings.height)) return;

          const current = view.currentLocation() as unknown as Partial<EpubLocation> | undefined;
          if (current?.start) emitRelocated(current);
          view.resize(clientWidth, clientHeight, currentCfiRef.current || undefined);
        });
      });
      observer.observe(viewportRef.current!);

      const locLen =
        typeof (book.locations as unknown as { length?: () => number }).length === 'function'
          ? (book.locations as unknown as { length: () => number }).length()
          : 0;
      if (locLen === 0) {
        void book.locations
          .generate(1600)
          .then(() => {
            if (!active || !book) return;
            try {
              const serialized = book.locations.save();
              if (serialized) onLocationsGenerated(serialized);
            } catch {
              // Non-fatal
            }
            const cur = rendition?.currentLocation() as unknown as Partial<EpubLocation> | undefined;
            if (cur?.start) emitRelocated(cur);
          })
          .catch(() => {
            // Non-fatal if locations generation fails on minimal EPUB
          });
      }
    }

    mount().catch((err) => {
      if (controller.signal.aborted || !active) return;
      onError(err instanceof Error ? err.message : 'Failed to open EPUB book.');
    });

    return () => {
      active = false;
      observer?.disconnect();
      controller.abort();
      try {
        rendition?.destroy();
      } catch {
        // ignore
      }
      try {
        book?.destroy();
      } catch {
        // ignore
      }
      renditionRef.current = null;
      bookRef.current = null;
    };
  }, [
    bookId,
    prefs.flow,
    initialLocationsJson,
    findChapterLabel,
    syncHighlights,
    onTocChange,
    onLocationChange,
    onLocationsGenerated,
    onReady,
    onError,
  ]);

  useEffect(() => { syncHighlights(); }, [highlights, emphasizedId, syncHighlights]);

  // Repaginate at the saved CFI when typography changes the text flow.
  useEffect(() => {
    const view = renditionRef.current;
    void view?.q.enqueue(() => {
      if (renditionRef.current !== view) return;
      const previous = styledPrefsRef.current;
      const next = prefsRef.current;
      if (next === previous) return;
      const repaginate = next.flow === 'paginated' && view.location?.start && (
        next.fontSize !== previous.fontSize || next.fontFamily !== previous.fontFamily || next.lineHeight !== previous.lineHeight
      );
      if (repaginate) view.clear();
      applyThemeToRendition(view, next);
      styledPrefsRef.current = next;
      if (repaginate) void view.display(currentCfiRef.current || undefined);
    });
  }, [prefs.theme, prefs.fontFamily, prefs.fontSize, prefs.lineHeight, prefs.columnWidth]);

  useImperativeHandle(
    ref,
    () => ({
      prev: () => {
        void renditionRef.current?.prev();
      },
      next: () => {
        void renditionRef.current?.next();
      },
      goTo: (target: string) => {
        void renditionRef.current?.display(target);
      },
      seekPercent: (pct: number) => {
        const book = bookRef.current;
        const rendition = renditionRef.current;
        if (!book || !rendition) return;
        const clamped = Math.max(0, Math.min(100, pct)) / 100;
        const cfi = book.locations.cfiFromPercentage(clamped);
        if (cfi) {
          void rendition.display(cfi);
        }
      },
      search: async (query: string): Promise<ReaderSearchResult[]> => {
        const q = query.trim();
        const book = bookRef.current;
        if (!q || !book) return [];

        const results: ReaderSearchResult[] = [];
        const spineItems =
          ((book.spine as unknown as {
            spineItems?: Array<{
              href?: string;
              load: (req: unknown) => Promise<unknown>;
              find: (term: string) => Array<{ cfi: string; excerpt: string }>;
              unload: () => void;
            }>;
          })?.spineItems) || [];

        const requester = book.load.bind(book);
        let idx = 0;
        for (const item of spineItems) {
          try {
            await item.load(requester);
            const matches = item.find(q) || [];
            const chapter = findChapterLabel(item.href) || `Section ${idx + 1}`;
            for (const match of matches) {
              results.push({
                id: `epub-sr-${results.length}`,
                label: chapter,
                excerpt: (match.excerpt || '').trim(),
                target: match.cfi,
              });
              if (results.length >= 40) break;
            }
          } catch {
            // Skip unreadable spine section
          } finally {
            try {
              item.unload();
            } catch {
              // ignore
            }
          }
          idx++;
          if (results.length >= 40) break;
        }
        return results;
      },
    }),
    [findChapterLabel],
  );

  return (
    <div className="br-epub-host" data-testid="book-reader-epub">
      {prefs.flow === 'paginated' && (
        <>
          <button
            type="button"
            className="br-page-edge-btn is-prev"
            aria-label="Previous page"
            onClick={() => void renditionRef.current?.prev()}
          >
            <ChevronLeft size={24} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="br-page-edge-btn is-next"
            aria-label="Next page"
            onClick={() => void renditionRef.current?.next()}
          >
            <ChevronRight size={24} aria-hidden="true" />
          </button>
        </>
      )}
      <div ref={viewportRef} className={`br-epub-viewport${prefs.flow === 'paginated' ? ' is-paginated' : ''}`} />
    </div>
  );
});
