import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  List,
  Maximize2,
  Minimize2,
  Search,
  Type,
  X,
} from 'lucide-react';
import { api } from './academicShared';
import {
  loadReaderPrefs,
  saveReaderPrefs,
  type BookReadingState,
  type ReaderColumnWidth,
  type ReaderEngineHandle,
  type ReaderFontFamily,
  type ReaderPrefs,
  type ReaderSearchResult,
  type ReaderTheme,
  type ReaderTocItem,
  type ReadingLocationUpdate,
  type ReadingReturnTarget,
} from './bookReaderTypes';
import type { Highlight, HighlightDraft } from './studioTypes';
import type { ReaderSelection } from './bookReaderTypes';
import { EpubReader } from './EpubReader';
import { PdfBookReader } from './PdfBookReader';
import { MarkdownBookReader } from './MarkdownBookReader';
import './bookReader.css';

interface BookReaderProps {
  bookId: number;
  highlights: Highlight[];
  initialHighlight?: Highlight | null;
  bookTheme?: string;
  onCreateHighlight: (draft: HighlightDraft) => Promise<Highlight>;
  onDeleteHighlight: (id: number) => Promise<void>;
  onRefreshHighlights: () => Promise<unknown>;
  onOpenSpark: (id: number) => void;
  initialTitle?: string;
  returnTo?: ReadingReturnTarget | null;
  onClose: () => void;
  onReturnToLearning?: (target: ReadingReturnTarget) => void;
  onFocusModeChange?: (active: boolean) => void;
  onProgressSynced?: (update: {
    bookId: number;
    status: 'reading' | 'finished' | 'queued';
    currentPage: number;
    totalPages: number;
    progressPct: number;
    chapterLabel: string;
  }) => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || element.nodeType !== 1) return false;
  return Boolean(element.isContentEditable || element.closest('input, textarea, select, button, a, [contenteditable], [role="button"], [role="slider"], [role="textbox"], [role="menuitem"]'));
}

export const BookReader: React.FC<BookReaderProps> = ({
  bookId, highlights, initialHighlight, bookTheme, onCreateHighlight, onDeleteHighlight, onRefreshHighlights, onOpenSpark,
  initialTitle,
  returnTo,
  onClose,
  onReturnToLearning,
  onFocusModeChange,
  onProgressSynced,
}) => {
  const [state, setState] = useState<BookReadingState | null>(null);
  const [loadingState, setLoadingState] = useState(true);
  const [engineReady, setEngineReady] = useState(false);
  const [error, setError] = useState('');

  const [prefs, setPrefs] = useState<ReaderPrefs>(() => loadReaderPrefs());
  const [appDark, setAppDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  const [themeOverride, setThemeOverride] = useState<ReaderPrefs['theme'] | null>(null);
  const effectiveTheme = themeOverride ?? (appDark ? 'night' : prefs.theme);
  const effectivePrefs = { ...prefs, theme: effectiveTheme };
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setAppDark(document.documentElement.dataset.theme === 'dark');
      setThemeOverride(null);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const [focusMode, setFocusMode] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [selection, setSelection] = useState<ReaderSelection | null>(null);
  const [emphasizedId, setEmphasizedId] = useState<number | null>(initialHighlight?.id ?? null);
  useEffect(() => { if (emphasizedId === null) return; const timer = window.setTimeout(() => setEmphasizedId(null), 3000); return () => window.clearTimeout(timer); }, [emphasizedId]);
  const [activeHighlight, setActiveHighlight] = useState<Highlight | null>(null);
  const [color, setColor] = useState<'amber' | 'teal' | 'indigo'>('amber');
  const [expanded, setExpanded] = useState(false);
  const [note, setNote] = useState('');
  const [theme, setTheme] = useState(bookTheme || 'Reading');
  const [sparkError, setSparkError] = useState('');
  const popoverRef = useRef<HTMLDivElement>(null);
  const bookHighlights = useMemo(() => highlights.filter(h => h.bookId === bookId && h.locatorValue), [highlights, bookId]);
  const selectionCallback = useCallback((value: ReaderSelection | null) => { setSelection(value); setActiveHighlight(null); setExpanded(false); setNote(''); }, []);
  const highlightCallback = useCallback((h: Highlight, x: number, y: number) => { setSelection({ text: h.quote, locatorType: h.locatorType!, locatorValue: h.locatorValue!, label: h.locatorLabel || '', x, y }); setActiveHighlight(h); setNote(h.note); setExpanded(false); }, []);
  const targetFor = (h: Highlight) => {
    if (h.locatorType === 'pdf_page') { try { return String((JSON.parse(h.locatorValue || '') as { page: number }).page); } catch { return ''; } }
    return h.locatorValue || '';
  };
  useEffect(() => {
    if (!selection) return;
    const outside = (e: PointerEvent) => { if (!popoverRef.current?.contains(e.target as Node)) { setSelection(null); setActiveHighlight(null); } };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [selection]);
  const saveSpark = async () => {
    if (!selection) return;
    try {
      if (activeHighlight) { await api(`/studio/highlights/${activeHighlight.id}`, 'PATCH', { note }); await onRefreshHighlights(); }
      else await onCreateHighlight({ bookId, bookTitle: state?.title, bookAuthor: state?.author, sparkType: 'Quote', quote: selection.text, note, theme: theme || 'Reading', page: '', reviewCount: 0, lastReviewed: '', locatorType: selection.locatorType, locatorValue: selection.locatorValue, locatorLabel: selection.label === 'Passage' ? (location.chapterLabel || `Progress ${Math.round(location.progressPct)}%`) : selection.label, highlightColor: color });
      window.getSelection()?.removeAllRanges();
      document.querySelectorAll<HTMLIFrameElement>('.br-epub-viewport iframe').forEach(frame => frame.contentWindow?.getSelection()?.removeAllRanges());
      setSelection(null); setActiveHighlight(null); setSparkError('');
    } catch (e) { setSparkError(e instanceof Error ? e.message : 'Could not save Spark.'); }
  };
  const [searchOpen, setSearchOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);

  const [toc, setToc] = useState<ReaderTocItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchResults, setSearchResults] = useState<ReaderSearchResult[]>([]);
  const [searchExecuted, setSearchExecuted] = useState(false);

  const [location, setLocation] = useState<ReadingLocationUpdate>({
    locatorType: 'cfi',
    locatorValue: '',
    progressPct: 0,
    currentPage: 0,
    totalPages: 0,
    chapterLabel: '',
  });
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  const engineRef = useRef<ReaderEngineHandle | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const appearanceRef = useRef<HTMLDivElement | null>(null);

  const latestPayloadRef = useRef<{
    bookId: number;
    fileDigest: string;
    loc: ReadingLocationUpdate;
    epubLocationsJson: string | null;
    dirty: boolean;
  }>({
    bookId,
    fileDigest: '',
    loc: location,
    epubLocationsJson: null,
    dirty: false,
  });
  const debounceTimerRef = useRef<number | null>(null);

  // Persist appearance preferences locally
  const updatePrefs = useCallback((patch: Partial<ReaderPrefs>) => {
    if (patch.theme) setThemeOverride(patch.theme);
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveReaderPrefs(next);
      return next;
    });
  }, []);

  // Coordinate Focus Mode with app shell header
  useEffect(() => {
    onFocusModeChange?.(focusMode);
    return () => {
      onFocusModeChange?.(false);
    };
  }, [focusMode, onFocusModeChange]);

  // Dismiss Appearance popover on outside click
  useEffect(() => {
    if (!appearanceOpen) return;
    const onDown = (e: PointerEvent) => {
      if (appearanceRef.current && !appearanceRef.current.contains(e.target as Node)) {
        setAppearanceOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [appearanceOpen]);

  // Fetch initial reading state & file info
  useEffect(() => {
    let active = true;
    setLoadingState(true);
    setEngineReady(false);
    setError('');
    setToc([]);
    setSearchResults([]);
    setSearchExecuted(false);

    api<BookReadingState>(`/books/${bookId}/reading-state`)
      .then((res) => {
        if (!active) return;
        if (!res.has_file || !res.format) {
          setError('No digital copy is attached to this book yet.');
          setLoadingState(false);
          return;
        }
        setState(res);
        const initLoc: ReadingLocationUpdate = {
          locatorType: res.locator_type,
          locatorValue: res.locator_value,
          progressPct: res.progress_pct,
          currentPage: res.current_page,
          totalPages: res.total_pages,
          chapterLabel: res.chapter_label,
        };
        setLocation(initLoc);
        latestPayloadRef.current = {
          bookId,
          fileDigest: res.file_digest,
          loc: initLoc,
          epubLocationsJson: null,
          dirty: false,
        };
        setLoadingState(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to load book.');
        setLoadingState(false);
      });

    return () => {
      active = false;
    };
  }, [bookId]);

  const flushReadingState = useCallback(
    async (opts?: { keepalive?: boolean; force?: boolean }) => {
      const pending = latestPayloadRef.current;
      if (!pending.fileDigest) return;
      if (!pending.dirty && !opts?.force) return;

      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      const body: Record<string, unknown> = {
        locator_type: pending.loc.locatorType,
        locator_value: pending.loc.locatorValue,
        progress_pct: pending.loc.progressPct,
        current_page: pending.loc.currentPage,
        total_pages: pending.loc.totalPages,
        chapter_label: pending.loc.chapterLabel,
        file_digest: pending.fileDigest,
      };
      if (pending.epubLocationsJson !== null) {
        body.epub_locations_json = pending.epubLocationsJson;
      }

      pending.dirty = false;
      pending.epubLocationsJson = null;

      if (opts?.keepalive) {
        try {
          void fetch(`/api/books/${pending.bookId}/reading-state`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            keepalive: true,
          });
        } catch {
          // Best effort on pagehide/unmount
        }
        return;
      }

      setSaveStatus('saving');
      try {
        const res = await api<{
          book_status: 'reading' | 'finished' | 'queued';
          book_current_page: number;
          book_total_pages: number;
          progress_pct: number;
          chapter_label: string;
        }>(`/books/${pending.bookId}/reading-state`, 'PUT', body);
        setSaveStatus('saved');
        onProgressSynced?.({
          bookId: pending.bookId,
          status: res.book_status,
          currentPage: res.book_current_page,
          totalPages: res.book_total_pages,
          progressPct: res.progress_pct,
          chapterLabel: res.chapter_label,
        });
      } catch {
        setSaveStatus('idle');
      }
    },
    [onProgressSynced],
  );

  // Flush on pagehide / visibilitychange / unmount
  useEffect(() => {
    const onPageHide = () => {
      void flushReadingState({ keepalive: true });
    };
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') {
        void flushReadingState({ keepalive: true });
      }
    };
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisChange);
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void flushReadingState({ keepalive: true });
    };
  }, [flushReadingState]);

  const handleLocationChange = useCallback(
    (loc: ReadingLocationUpdate) => {
      setLocation(loc);
      latestPayloadRef.current.loc = loc;
      latestPayloadRef.current.dirty = true;

      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void flushReadingState();
      }, 2000);
    },
    [flushReadingState],
  );

  const handleLocationsGenerated = useCallback(
    (locationsJson: string) => {
      latestPayloadRef.current.epubLocationsJson = locationsJson;
      latestPayloadRef.current.dirty = true;
      void flushReadingState();
    },
    [flushReadingState],
  );

  const handleEngineReady = useCallback(() => {
    setEngineReady(true);
  }, []);

  const handleEngineError = useCallback((msg: string) => {
    setError(msg);
    setEngineReady(true);
  }, []);

  const handleBack = useCallback(async () => {
    await flushReadingState();
    setFocusMode(false);
    onFocusModeChange?.(false);
    if (returnTo && onReturnToLearning) {
      onReturnToLearning(returnTo);
    } else {
      onClose();
    }
  }, [flushReadingState, onFocusModeChange, returnTo, onReturnToLearning, onClose]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"][aria-label="Global search"]')) return;

      if (e.key === 'Escape') {
        if (selection) { e.preventDefault(); setSelection(null); setActiveHighlight(null); return; }
        if (highlightsOpen) { e.preventDefault(); setHighlightsOpen(false); return; }
        if (appearanceOpen) {
          e.preventDefault();
          setAppearanceOpen(false);
          return;
        }
        if (searchOpen) {
          e.preventDefault();
          setSearchOpen(false);
          return;
        }
        if (tocOpen) {
          e.preventDefault();
          setTocOpen(false);
          return;
        }
        if (focusMode) {
          e.preventDefault();
          setFocusMode(false);
          return;
        }
        return;
      }

      if (isEditableElement(e.target)) return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        engineRef.current?.prev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        engineRef.current?.next();
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        setAppearanceOpen(false);
        setSearchOpen(false);
        setTocOpen((v) => !v);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        setFocusMode((v) => !v);
      } else if (e.key === '/') {
        e.preventDefault();
        setAppearanceOpen(false);
        setTocOpen(false);
        setSearchOpen(true);
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
      }
    },
    [appearanceOpen, searchOpen, tocOpen, focusMode, selection, highlightsOpen],
  );

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q || !engineRef.current) return;
    setSearchBusy(true);
    setSearchExecuted(true);
    try {
      const results = await engineRef.current.search(q);
      setSearchResults(results);
    } finally {
      setSearchBusy(false);
    }
  };

  const displayTitle = state?.title || initialTitle || 'Book Reader';
  const format = state?.format || null;
  const isPdf = format === 'pdf';
  const isEpub = format === 'epub';
  const singlePage = isPdf ? prefs.pdfFlow === 'single' : prefs.flow === 'paginated';
  const roundedPct = Math.round(location.progressPct);

  return (
    <section
      className={`br-shell is-theme-${effectiveTheme}${focusMode ? ' is-focus' : ''}${
        appearanceOpen || tocOpen || searchOpen ? ' has-popover' : ''
      }`}
      aria-label={`Book reader: ${displayTitle}`}
      data-testid="book-reader-shell"
    >
      {selection && <div ref={popoverRef} className="br-spark-popover" style={{ left: `clamp(8px, ${selection.x}px, calc(100vw - 310px))`, top: `clamp(8px, ${selection.y - 70}px, calc(100vh - 180px))` }} role="dialog" aria-label={activeHighlight ? 'Saved highlight' : 'Save selection'}>
        {activeHighlight ? <><p>{activeHighlight.note || 'No note yet.'}</p><button type="button" onClick={() => setExpanded(true)}>Edit note</button><button type="button" onClick={() => onOpenSpark(activeHighlight.id)}>Open in Sparks</button><button type="button" onClick={() => { void onDeleteHighlight(activeHighlight.id).then(() => { setSelection(null); setActiveHighlight(null); }); }}>Remove highlight</button></> : <><div className="br-spark-colors">{(['amber', 'teal', 'indigo'] as const).map(c => <button key={c} type="button" className={`br-color-dot is-${c}`} aria-label={c} aria-pressed={color === c} onClick={() => setColor(c)} />)}</div><button type="button" onClick={() => void saveSpark()}>Save as Spark</button><button type="button" onClick={() => setExpanded(v => !v)}>+ Add note</button></>}
        {expanded && <div><input aria-label="Note" placeholder="Add a note" value={note} onChange={e => setNote(e.target.value)} />{!activeHighlight && <input aria-label="Theme" value={theme} onChange={e => setTheme(e.target.value)} />}{activeHighlight && <button type="button" onClick={() => void saveSpark()}>Save note</button>}</div>}{sparkError && <p role="alert">{sparkError}</p>}
      </div>}
      {/* Calm Top Bar */}
      <header className="br-topbar">
        <div className="br-topbar-left">
          <button
            type="button"
            onClick={() => void handleBack()}
            className={`br-back-btn${returnTo ? ' is-learning' : ''}`}
            data-testid="book-reader-back-btn"
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>{returnTo ? 'Back to Continuous Learning' : 'Bookshelf'}</span>
          </button>

          <div className="br-title-block">
            <h1 className="br-book-title" title={displayTitle}>
              {displayTitle}
            </h1>
            {(location.chapterLabel || state?.author) && (
              <span className="br-chapter-sub">
                {location.chapterLabel || state?.author}
              </span>
            )}
          </div>
        </div>

        <div className="br-topbar-actions" ref={appearanceRef}>
          {isEpub && (
            <button
              type="button"
              className="br-tool-btn br-flow-toggle"
              aria-label={prefs.flow === 'scroll' ? 'Switch to paginated reading' : 'Switch to scrolling reading'}
              title={prefs.flow === 'scroll' ? 'Switch to paginated reading' : 'Switch to scrolling reading'}
              onClick={() => updatePrefs({ flow: prefs.flow === 'scroll' ? 'paginated' : 'scroll' })}
            >
              {prefs.flow === 'scroll' ? 'Use pages' : 'Use scroll'}
            </button>
          )}
          <button
            type="button"
            className={`br-tool-btn${tocOpen ? ' is-active' : ''}`}
            aria-pressed={tocOpen}
            onClick={() => {
              setSearchOpen(false);
              setAppearanceOpen(false);
              setHighlightsOpen(false);
              setTocOpen((v) => !v);
            }}
            title="Table of contents (T)"
          >
            <List size={15} aria-hidden="true" />
            <span className="br-tool-label">Contents</span>
            <kbd className="br-kbd">T</kbd>
          </button>

          <button type="button" className={`br-tool-btn${highlightsOpen ? ' is-active' : ''}`} aria-pressed={highlightsOpen} onClick={() => { setTocOpen(false); setSearchOpen(false); setHighlightsOpen(v => !v); }}>Highlights ({bookHighlights.length})</button>
          <button
            type="button"
            className={`br-tool-btn${searchOpen ? ' is-active' : ''}`}
            aria-pressed={searchOpen}
            onClick={() => {
              setTocOpen(false);
              setHighlightsOpen(false);
              setAppearanceOpen(false);
              setSearchOpen((v) => {
                const next = !v;
                if (next) {
                  window.requestAnimationFrame(() => searchInputRef.current?.focus());
                }
                return next;
              });
            }}
            title="Search inside book (/)"
          >
            <Search size={15} aria-hidden="true" />
            <span className="br-tool-label">Search</span>
            <kbd className="br-kbd">/</kbd>
          </button>

          {isPdf && <button type="button" className={`br-tool-btn${prefs.pdfTrimMargins ? ' is-active' : ''}`} aria-pressed={prefs.pdfTrimMargins} onClick={() => updatePrefs({ pdfTrimMargins: !prefs.pdfTrimMargins })}>Trim Margins</button>}

          <button
            type="button"
            className={`br-tool-btn${appearanceOpen ? ' is-active' : ''}`}
            aria-expanded={appearanceOpen}
            aria-haspopup="dialog"
            onClick={() => {
              setTocOpen(false);
              setHighlightsOpen(false);
              setSearchOpen(false);
              setAppearanceOpen((v) => !v);
            }}
            title="Appearance settings"
          >
            <Type size={15} aria-hidden="true" />
            <span className="br-tool-label">Aa</span>
          </button>

          <button
            type="button"
            className={`br-tool-btn${focusMode ? ' is-active' : ''}`}
            aria-pressed={focusMode}
            onClick={() => setFocusMode((v) => !v)}
            title="Toggle Focus Mode (F)"
          >
            {focusMode ? (
              <Minimize2 size={15} aria-hidden="true" />
            ) : (
              <Maximize2 size={15} aria-hidden="true" />
            )}
            <span className="br-tool-label">Focus</span>
            <kbd className="br-kbd">F</kbd>
          </button>

          {/* Appearance Popover */}
          {appearanceOpen && (
            <div className="br-popover" role="dialog" aria-label="Reader appearance">
              <div className="br-pref-group">
                <span className="br-pref-label">Theme</span>
                <div className="br-seg" role="group" aria-label="Color theme">
                  {(
                    [
                      { id: 'paper', label: 'Warm Paper' },
                      { id: 'sepia', label: 'Sepia' },
                      { id: 'night', label: 'Night' },
                    ] as Array<{ id: ReaderTheme; label: string }>
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`br-seg-btn${effectiveTheme === t.id ? ' is-active' : ''}`}
                      aria-pressed={effectiveTheme === t.id}
                      onClick={() => updatePrefs({ theme: t.id })}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {(isPdf || isEpub) && (
                <div className="br-pref-group">
                  <span className="br-pref-label">Page Layout</span>
                  <div className="br-seg" role="group" aria-label="Page layout">
                    <button
                      type="button"
                      className={`br-seg-btn${singlePage ? ' is-active' : ''}`}
                      aria-pressed={singlePage}
                      onClick={() => updatePrefs(isPdf ? { pdfFlow: 'single' } : { flow: 'paginated' })}
                    >
                      Single Page
                    </button>
                    <button
                      type="button"
                      className={`br-seg-btn${!singlePage ? ' is-active' : ''}`}
                      aria-pressed={!singlePage}
                      onClick={() => updatePrefs(isPdf ? { pdfFlow: 'scroll' } : { flow: 'scroll' })}
                    >
                      Continuous Scroll
                    </button>
                  </div>
                </div>
              )}

              {isPdf ? (
                <>
                  <div className="br-pref-group">
                    <span className="br-pref-label">Zoom</span>
                    <div className="br-size-row">
                      <button type="button" className={`br-seg-btn${prefs.pdfZoom === 'fit-page' ? ' is-active' : ''}`} aria-pressed={prefs.pdfZoom === 'fit-page'} onClick={() => updatePrefs({ pdfZoom: 'fit-page' })}>Fit Page</button>
                      <button
                        type="button"
                        className={`br-seg-btn${prefs.pdfZoom === 'fit-width' ? ' is-active' : ''}`}
                        style={{
                          border: '1px solid var(--br-line)',
                          padding: '6px 10px',
                        }}
                        onClick={() => updatePrefs({ pdfZoom: 'fit-width' })}
                      >
                        Fit Width
                      </button>
                      <button
                        type="button"
                        className="br-size-btn"
                        aria-label="Zoom out"
                        onClick={() =>
                          updatePrefs({
                            pdfZoom:
                              typeof prefs.pdfZoom !== 'number'
                                ? 90
                                : Math.max(60, prefs.pdfZoom - 15),
                          })
                        }
                      >
                        −
                      </button>
                      <span className="br-progress-meta">
                        {typeof prefs.pdfZoom === 'number' ? `${prefs.pdfZoom}%` : 'Fit'}
                      </span>
                      <button
                        type="button"
                        className="br-size-btn"
                        aria-label="Zoom in"
                        onClick={() =>
                          updatePrefs({
                            pdfZoom:
                              typeof prefs.pdfZoom !== 'number'
                                ? 125
                                : Math.min(240, prefs.pdfZoom + 15),
                          })
                        }
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <label className="br-checkbox-row">
                    <input
                      type="checkbox"
                      checked={prefs.pdfOriginalColors}
                      onChange={(e) => updatePrefs({ pdfOriginalColors: e.target.checked })}
                    />
                    <span>Original colors (best for figures &amp; charts)</span>
                  </label>
                </>
              ) : (
                <>
                  <div className="br-pref-group">
                    <span className="br-pref-label">Typeface</span>
                    <div className="br-seg" role="group" aria-label="Font family">
                      {(
                        [
                          { id: 'serif', label: 'Serif' },
                          { id: 'sans', label: 'Sans' },
                        ] as Array<{ id: ReaderFontFamily; label: string }>
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className={`br-seg-btn${prefs.fontFamily === f.id ? ' is-active' : ''}`}
                          aria-pressed={prefs.fontFamily === f.id}
                          onClick={() => updatePrefs({ fontFamily: f.id })}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="br-pref-group">
                    <span className="br-pref-label">Text Size</span>
                    <div className="br-size-row">
                      <button
                        type="button"
                        className="br-size-btn"
                        aria-label="Decrease font size"
                        onClick={() => updatePrefs({ fontSize: Math.max(14, prefs.fontSize - 1) })}
                      >
                        A−
                      </button>
                      <span className="br-progress-meta">{prefs.fontSize}px</span>
                      <button
                        type="button"
                        className="br-size-btn"
                        aria-label="Increase font size"
                        onClick={() => updatePrefs({ fontSize: Math.min(24, prefs.fontSize + 1) })}
                      >
                        A+
                      </button>
                    </div>
                  </div>

                  <div className="br-pref-group">
                    <span className="br-pref-label">Line Height</span>
                    <div className="br-seg" role="group" aria-label="Line spacing">
                      {([1.5, 1.7, 1.85] as const).map((lh) => (
                        <button
                          key={lh}
                          type="button"
                          className={`br-seg-btn${prefs.lineHeight === lh ? ' is-active' : ''}`}
                          aria-pressed={prefs.lineHeight === lh}
                          onClick={() => updatePrefs({ lineHeight: lh })}
                        >
                          {lh}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="br-pref-group">
                    <span className="br-pref-label">Column Width</span>
                    <div className="br-seg" role="group" aria-label="Column width">
                      {(
                        [
                          { id: 'narrow', label: 'Narrow' },
                          { id: 'comfortable', label: 'Comfortable' },
                          { id: 'wide', label: 'Wide' },
                        ] as Array<{ id: ReaderColumnWidth; label: string }>
                      ).map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          className={`br-seg-btn${prefs.columnWidth === w.id ? ' is-active' : ''}`}
                          aria-pressed={prefs.columnWidth === w.id}
                          onClick={() => updatePrefs({ columnWidth: w.id })}
                        >
                          {w.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Main Reading Stage + Optional Slide-Over Drawers */}
      <div className="br-stage-wrap">
        {tocOpen && (
          <aside className="br-drawer is-left" aria-label="Table of contents">
            <div className="br-drawer-head">
              <h2>Contents</h2>
              <button
                type="button"
                className="br-tool-btn"
                aria-label="Close table of contents"
                onClick={() => setTocOpen(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="br-drawer-body">
              {toc.length === 0 ? (
                <p style={{ fontSize: 13.5, color: 'var(--br-ink-muted)' }}>
                  No table of contents entries found in this file.
                </p>
              ) : (
                <ul className="br-toc-list">
                  {toc.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={`br-toc-item${
                          location.chapterLabel === item.label ? ' is-active' : ''
                        }`}
                        style={{ paddingLeft: `${10 + (item.level - 1) * 14}px` }}
                        onClick={() => {
                          engineRef.current?.goTo(item.target);
                          setTocOpen(false);
                        }}
                      >
                        {item.label}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        )}

        {highlightsOpen && <aside className="br-drawer is-left" aria-label="Book highlights"><div className="br-drawer-head"><h2>Highlights</h2><button type="button" onClick={() => setHighlightsOpen(false)} aria-label="Close highlights"><X size={16} /></button></div><div className="br-drawer-body">{bookHighlights.length === 0 ? <p>No highlights saved for this book yet.</p> : bookHighlights.map(h => <button type="button" className="br-toc-item" key={h.id} onClick={() => { engineRef.current?.goTo(targetFor(h)); setEmphasizedId(h.id); setHighlightsOpen(false); }}><strong>{h.locatorLabel || 'Passage'}</strong><br />{h.quote}{h.note && <><br />{h.note}</>}</button>)}</div></aside>}
        <div className="br-stage">
          {(loadingState || (!engineReady && !error)) && (
            <div className="br-loading-banner" role="status">
              <span>Opening {displayTitle}…</span>
            </div>
          )}

          {error && (
            <div className="br-error-banner" role="alert">
              <strong>Could not open book</strong>
              <p>{error}</p>
              <button type="button" className="br-back-btn" onClick={() => void handleBack()}>
                <ArrowLeft size={14} aria-hidden="true" />
                <span>{returnTo ? 'Back to Continuous Learning' : 'Back to Bookshelf'}</span>
              </button>
            </div>
          )}

          {!loadingState && !error && state && state.format === 'epub' && (
            <EpubReader
              ref={engineRef}
              bookId={bookId}
              highlights={bookHighlights} emphasizedId={emphasizedId} onSelection={selectionCallback} onHighlightClick={highlightCallback}
              prefs={effectivePrefs}
              initialLocator={initialHighlight ? targetFor(initialHighlight) : state.locator_value}
              initialLocationsJson={state.epub_locations_json}
              onTocChange={setToc}
              onLocationChange={handleLocationChange}
              onLocationsGenerated={handleLocationsGenerated}
              onReady={handleEngineReady}
              onError={handleEngineError}
              onIframeKeyDown={handleKeyDown}
            />
          )}

          {!loadingState && !error && state && state.format === 'pdf' && (
            <PdfBookReader
              ref={engineRef}
              bookId={bookId}
              highlights={bookHighlights} emphasizedId={emphasizedId} onSelection={selectionCallback} onHighlightClick={highlightCallback}
              prefs={effectivePrefs}
              initialLocator={initialHighlight ? targetFor(initialHighlight) : state.locator_value}
              initialCurrentPage={state.current_page}
              onTocChange={setToc}
              onLocationChange={handleLocationChange}
              onReady={handleEngineReady}
              onError={handleEngineError}
            />
          )}

          {!loadingState &&
            !error &&
            state &&
            (state.format === 'md' || state.format === 'txt') && (
              <MarkdownBookReader
                ref={engineRef}
                bookId={bookId}
                format={state.format}
                prefs={effectivePrefs}
                initialLocator={state.locator_value}
                initialTotalPages={state.total_pages}
                onTocChange={setToc}
                onLocationChange={handleLocationChange}
                onReady={handleEngineReady}
                onError={handleEngineError}
              />
            )}
        </div>

        {searchOpen && (
          <aside className="br-drawer is-right" aria-label="Search inside book">
            <div className="br-drawer-head">
              <h2>Search in Book</h2>
              <button
                type="button"
                className="br-tool-btn"
                aria-label="Close search"
                onClick={() => setSearchOpen(false)}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <form className="br-search-form" onSubmit={(e) => void handleSearchSubmit(e)}>
              <input
                ref={searchInputRef}
                type="search"
                className="br-search-input"
                placeholder="Find phrase in this book…"
                aria-label="Search phrase in this book"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <button type="submit" className="br-search-submit" disabled={searchBusy}>
                {searchBusy ? '…' : 'Find'}
              </button>
            </form>
            <div className="br-drawer-body">
              {searchBusy ? (
                <p style={{ fontSize: 13.5, color: 'var(--br-ink-muted)' }}>Searching…</p>
              ) : searchResults.length > 0 ? (
                searchResults.map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    className="br-search-result"
                    onClick={() => {
                      engineRef.current?.goTo(hit.target);
                      setSearchOpen(false);
                    }}
                  >
                    <span className="br-search-result-label">{hit.label}</span>
                    <span className="br-search-result-excerpt">{hit.excerpt}</span>
                  </button>
                ))
              ) : searchExecuted ? (
                <p style={{ fontSize: 13.5, color: 'var(--br-ink-muted)' }}>
                  No matches found for “{searchQuery}”.
                </p>
              ) : (
                <p style={{ fontSize: 13.5, color: 'var(--br-ink-muted)' }}>
                  Search stays strictly local to this open book.
                </p>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Bottom Slim Progress & Chapter Scrubber */}
      <footer className="br-bottombar" aria-label="Reading progress">
        <div className="br-nav-pair">
          <button
            type="button"
            className="br-nav-btn"
            aria-label="Previous page"
            disabled={!engineReady}
            onClick={() => engineRef.current?.prev()}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>Prev</span>
          </button>
          <button
            type="button"
            className="br-nav-btn"
            aria-label="Next page"
            disabled={!engineReady}
            onClick={() => engineRef.current?.next()}
          >
            <span>Next</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>

        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={roundedPct}
          disabled={!engineReady}
          aria-label="Reading progress scrubber"
          className="br-scrubber"
          onChange={(e) => engineRef.current?.seekPercent(Number(e.target.value))}
        />

        <div className="br-progress-meta" data-testid="book-reader-progress">
          {location.totalPages > 0 && (
            <span>
              Page {Math.max(1, location.currentPage)} of {location.totalPages}
            </span>
          )}
          <span>{roundedPct}%</span>
          {saveStatus === 'saving' && <span className="br-save-pill">Saving…</span>}
          {saveStatus === 'saved' && <span className="br-save-pill">Saved</span>}
        </div>
      </footer>
    </section>
  );
};
