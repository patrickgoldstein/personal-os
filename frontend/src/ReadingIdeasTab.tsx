import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  FileText,
  Plus,
  Quote,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { BookReader } from './BookReader';
import {
  formatFileSize,
  type ReadingJumpCommand,
  type ReadingReturnTarget,
} from './bookReaderTypes';
import {
  BUNDLED_COVERS,
  resolveBookCoverSrc,
  type Book,
  type BookCategory,
  type BookDraft,
  type BookFormat,
  type BookStatus,
  type Highlight,
  type HighlightDraft,
  type LabItem,
} from './studioTypes';

interface ReadingIdeasTabProps {
  today: string;
  books: Book[];
  highlights: Highlight[];
  labItems: LabItem[];
  onCreateBook: (draft: BookDraft) => Promise<Book>;
  onUpdateBook: (book: Book, immediate?: boolean) => Promise<void>;
  onDeleteBook: (bookId: number) => Promise<void>;
  onUploadBookFile: (bookId: number, file: File) => Promise<Book>;
  onImportDigitalBook: (
    file: File,
    meta?: { title?: string; author?: string; category?: BookCategory; status?: BookStatus },
  ) => Promise<Book>;
  onDeleteBookFile: (bookId: number) => Promise<Book>;
  onSyncBookFromReader: (update: {
    bookId: number;
    status: BookStatus;
    currentPage: number;
    totalPages: number;
    progressPct: number;
    chapterLabel: string;
  }) => void;
  onCreateHighlight: (draft: HighlightDraft) => Promise<Highlight>;
  onRefreshHighlights: () => Promise<unknown>;
  onMarkHighlightReviewed: (highlightId: number) => Promise<void>;
  onDeleteHighlight: (highlightId: number) => Promise<void>;
  onPromoteSparkToLab: (highlightId: number) => Promise<void>;
  jumpTarget?: string | number;
  readingJumpCommand?: ReadingJumpCommand | null;
  onReturnToLearning?: (target: ReadingReturnTarget) => void;
  onFocusModeChange?: (active: boolean) => void;
}

type ReadingView = 'shelf' | 'sparks';

const STATUS_LABEL: Record<BookStatus, string> = {
  reading: 'Reading',
  finished: 'Finished',
  queued: 'Queued',
};

export const ReadingIdeasTab: React.FC<ReadingIdeasTabProps> = ({
  today,
  books,
  highlights,
  labItems,
  onCreateBook,
  onUpdateBook,
  onDeleteBook,
  onUploadBookFile,
  onImportDigitalBook,
  onDeleteBookFile,
  onSyncBookFromReader,
  onCreateHighlight,
  onRefreshHighlights,
  onMarkHighlightReviewed,
  onDeleteHighlight,
  onPromoteSparkToLab,
  jumpTarget,
  readingJumpCommand,
  onReturnToLearning,
  onFocusModeChange,
}) => {
  const [view, setView] = useState<ReadingView>('shelf');
  const [readerHighlight, setReaderHighlight] = useState<Highlight | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'all' | BookCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | BookStatus>('all');
  const [search, setSearch] = useState('');
  const [themeFilter, setThemeFilter] = useState<string>('all');

  const [selectedBookId, setSelectedBookId] = useState<number | null>(() =>
    readingJumpCommand?.mode === 'dossier' ? readingJumpCommand.bookId : null,
  );
  const [activeReaderBookId, setActiveReaderBookId] = useState<number | null>(() =>
    readingJumpCommand?.mode === 'reader' ? readingJumpCommand.bookId : null,
  );
  const [readerReturnTo, setReaderReturnTo] = useState<ReadingReturnTarget | null>(() =>
    readingJumpCommand?.mode === 'reader' ? readingJumpCommand.returnTo ?? null : null,
  );
  const [resurfaceIndex, setResurfaceIndex] = useState(0);

  // Digital copy upload & quick import state
  const [fileBusy, setFileBusy] = useState(false);
  const [fileError, setFileError] = useState('');
  const [dragOverDossier, setDragOverDossier] = useState(false);
  const dossierFileInputRef = useRef<HTMLInputElement | null>(null);

  const [showImportModal, setShowImportModal] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importTitle, setImportTitle] = useState('');
  const [importAuthor, setImportAuthor] = useState('');
  const [importCategory, setImportCategory] = useState<BookCategory>('nonfiction');
  const [importStatus, setImportStatus] = useState<BookStatus>('reading');
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [dragOverImport, setDragOverImport] = useState(false);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  // Add Book modal
  const [showAddBookModal, setShowAddBookModal] = useState(false);
  const [nbTitle, setNbTitle] = useState('');
  const [nbAuthor, setNbAuthor] = useState('');
  const [nbCategory, setNbCategory] = useState<BookCategory>('nonfiction');
  const [nbFormat, setNbFormat] = useState<BookFormat>('Book');
  const [nbStatus, setNbStatus] = useState<BookStatus>('reading');
  const [nbTotalPages, setNbTotalPages] = useState('320');
  const [nbCoverUrl, setNbCoverUrl] = useState('');
  const [nbThesis, setNbThesis] = useState('');
  const [nbThemes, setNbThemes] = useState('');

  // Add Spark / Highlight modal
  const [showAddSparkModal, setShowAddSparkModal] = useState(false);
  const [nsBookId, setNsBookId] = useState<string>('');
  const [nsQuote, setNsQuote] = useState('');
  const [nsNote, setNsNote] = useState('');
  const [nsPage, setNsPage] = useState('');
  const [nsTheme, setNsTheme] = useState('');

  const handledJumpRef = useRef<string | number | undefined>(undefined);
  const handledReadingCmdSeqRef = useRef<number>(readingJumpCommand?.seq ?? 0);

  // Handle cross-domain ReadingJumpCommand (e.g., Continuous Learning -> Read / Attach copy)
  useEffect(() => {
    if (!readingJumpCommand || readingJumpCommand.seq === handledReadingCmdSeqRef.current) return;
    handledReadingCmdSeqRef.current = readingJumpCommand.seq;
    setView('shelf');
    setReaderHighlight(null);
    setFileError('');
    if (readingJumpCommand.mode === 'reader') {
      setSelectedBookId(null);
      setReaderReturnTo(readingJumpCommand.returnTo ?? null);
      setActiveReaderBookId(readingJumpCommand.bookId);
    } else {
      setActiveReaderBookId(null);
      setReaderReturnTo(null);
      setSelectedBookId(readingJumpCommand.bookId);
    }
  }, [readingJumpCommand]);

  // Reset file error when switching dossier book
  useEffect(() => {
    setFileError('');
    setDragOverDossier(false);
  }, [selectedBookId]);

  // Handle jump target from Global Search or Lab's "Source Spark" link (once per jump)
  useEffect(() => {
    if (!jumpTarget || handledJumpRef.current === jumpTarget) return;
    const raw = String(jumpTarget);
    if (raw === 'capture-spark') {
      handledJumpRef.current = jumpTarget;
      setView('sparks');
      setShowAddSparkModal(true);
    } else if (raw.startsWith('passage:')) {
      const highlight = highlights.find(h => h.id === Number(raw.slice(8)));
      if (!highlight) return;
      const linkedBook = highlight.bookId !== null ? books.find((b) => b.id === highlight.bookId) : undefined;
      if (highlight.bookId !== null && !linkedBook && books.length === 0) return;
      handledJumpRef.current = jumpTarget;
      if (highlight.bookId && highlight.locatorValue && linkedBook?.digital_copy?.has_file) {
        setReaderHighlight(highlight);
        setActiveReaderBookId(highlight.bookId);
      } else {
        setView('sparks');
        window.setTimeout(() => document.getElementById(`spark-${highlight.id}`)?.scrollIntoView({ block: 'center' }), 0);
      }
    } else if (raw.startsWith('book:')) {
      const id = Number(raw.slice(5));
      const book = books.find((item) => item.id === id);
      if (book) {
        handledJumpRef.current = jumpTarget;
        setView('shelf');
        if (book.digital_copy?.has_file) setActiveReaderBookId(id);
        else setSelectedBookId(id);
      }
    } else if (raw.startsWith('spark:')) {
      handledJumpRef.current = jumpTarget;
      setSelectedBookId(null);
      setView('sparks');
      window.setTimeout(() => document.getElementById(`spark-${raw.slice(6)}`)?.scrollIntoView({ block: 'center' }), 0);
    } else if (/^\d+$/.test(raw) && Number(raw) > 0) {
      const id = Number(raw);
      if (books.some((b) => b.id === id)) {
        handledJumpRef.current = jumpTarget;
        setView('shelf');
        setSelectedBookId(id);
      } else if (highlights.some((h) => h.id === id)) {
        handledJumpRef.current = jumpTarget;
        setView('sparks');
      }
    }
  }, [jumpTarget, books, highlights]);

  // Escape closes modals / drawer (disabled while BookReader owns Escape)
  useEffect(() => {
    if (activeReaderBookId !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showImportModal) setShowImportModal(false);
      else if (showAddSparkModal) setShowAddSparkModal(false);
      else if (showAddBookModal) setShowAddBookModal(false);
      else if (selectedBookId !== null) setSelectedBookId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeReaderBookId, showImportModal, showAddSparkModal, showAddBookModal, selectedBookId]);

  const booksById = useMemo(
    () => Object.fromEntries(books.map((b) => [b.id, b])) as Record<number, Book>,
    [books],
  );

  const promotedByHighlightId = useMemo(
    () =>
      Object.fromEntries(
        labItems
          .filter((i) => i.sourceHighlightId !== null)
          .map((i) => [i.sourceHighlightId as number, i]),
      ) as Record<number, LabItem>,
    [labItems],
  );

  const selectedBook = useMemo(
    () => (selectedBookId !== null ? books.find((b) => b.id === selectedBookId) ?? null : null),
    [books, selectedBookId],
  );

  const filteredBooks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return books.filter((b) => {
      if (categoryFilter !== 'all' && b.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && b.status !== statusFilter) return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        b.themes.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [books, categoryFilter, statusFilter, search]);

  const allThemes = useMemo(() => {
    const set = new Set<string>();
    for (const h of highlights) {
      if (h.theme) set.add(h.theme);
    }
    return Array.from(set).sort();
  }, [highlights]);

  const filteredHighlights = useMemo(() => {
    const q = search.trim().toLowerCase();
    return highlights.filter((h) => {
      if (themeFilter !== 'all' && h.theme !== themeFilter) return false;
      if (!q) return true;
      const bTitle = h.bookId !== null ? (booksById[h.bookId]?.title.toLowerCase() ?? '') : '';
      return (
        h.quote.toLowerCase().includes(q) ||
        h.note.toLowerCase().includes(q) ||
        h.theme.toLowerCase().includes(q) ||
        bTitle.includes(q)
      );
    });
  }, [highlights, themeFilter, search, booksById]);

  const resurfaceHighlight = useMemo(() => {
    if (highlights.length === 0) return null;
    const sorted = [...highlights].sort((a, b) => a.reviewCount - b.reviewCount || a.id - b.id);
    return sorted[resurfaceIndex % sorted.length];
  }, [highlights, resurfaceIndex]);

  const selectedBookHighlights = useMemo(() => {
    if (!selectedBook) return [];
    return highlights.filter((h) => h.bookId === selectedBook.id);
  }, [highlights, selectedBook]);

  const handleBumpPages = async (book: Book, delta: number) => {
    const nextPage = Math.max(0, Math.min(book.totalPages, book.currentPage + delta));
    const finished = nextPage >= book.totalPages;
    await onUpdateBook(
      {
        ...book,
        currentPage: nextPage,
        status: finished ? 'finished' : book.status === 'queued' ? 'reading' : book.status,
        finishedDate: finished && !book.finishedDate ? today : book.finishedDate,
      },
      true,
    );
  };

  const handleCreateBook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nbTitle.trim()) return;
    const totalPages = Math.max(1, Number(nbTotalPages) || 300);
    await onCreateBook({
      title: nbTitle.trim(),
      author: nbAuthor.trim(),
      category: nbCategory,
      format: nbFormat,
      status: nbStatus,
      currentPage: nbStatus === 'finished' ? totalPages : 0,
      totalPages,
      rating: 0,
      coverUrl: nbCoverUrl.trim(),
      thesis: nbThesis.trim(),
      takeaways: '',
      themes: nbThemes
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      startedDate: nbStatus === 'reading' ? today : '',
      finishedDate: nbStatus === 'finished' ? today : '',
      readerSourceRef: '',
    });
    setShowAddBookModal(false);
    setNbTitle('');
    setNbAuthor('');
    setNbCoverUrl('');
    setNbThesis('');
    setNbThemes('');
  };

  const handleCreateSpark = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nsQuote.trim()) return;
    await onCreateHighlight({
      bookId: nsBookId ? Number(nsBookId) : null,
      sparkType: nsBookId ? 'Quote' : 'Idea',
      quote: nsQuote.trim(),
      note: nsNote.trim(),
      page: nsPage.trim(),
      theme: nsTheme.trim() || 'General',
      reviewCount: 0,
      lastReviewed: '',
    });
    setShowAddSparkModal(false);
    setNsQuote('');
    setNsNote('');
    setNsPage('');
    setNsTheme('');
  };

  const readingNowCount = books.filter((b) => b.status === 'reading').length;
  const finishedCount = books.filter((b) => b.status === 'finished').length;

  const handleAttachFileToSelected = async (file: File | null | undefined) => {
    if (!file || !selectedBook) return;
    setFileBusy(true);
    setFileError('');
    try {
      await onUploadBookFile(selectedBook.id, file);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Could not attach book file.');
    } finally {
      setFileBusy(false);
      if (dossierFileInputRef.current) dossierFileInputRef.current.value = '';
    }
  };

  const handleRemoveFileFromSelected = async () => {
    if (!selectedBook) return;
    setFileBusy(true);
    setFileError('');
    try {
      await onDeleteBookFile(selectedBook.id);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Could not remove digital copy.');
    } finally {
      setFileBusy(false);
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importFile) {
      setImportError('Choose a DRM-free .epub, .pdf, .md, or .txt file first.');
      return;
    }
    setImportBusy(true);
    setImportError('');
    try {
      const created = await onImportDigitalBook(importFile, {
        title: importTitle.trim() || undefined,
        author: importAuthor.trim() || undefined,
        category: importCategory,
        status: importStatus,
      });
      setShowImportModal(false);
      setImportFile(null);
      setImportTitle('');
      setImportAuthor('');
      setSelectedBookId(created.id);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Could not import book file.');
    } finally {
      setImportBusy(false);
    }
  };

  const openBookReader = (bookId: number, highlight: Highlight | null = null) => {
    setReaderHighlight(highlight);
    setSelectedBookId(null);
    setReaderReturnTo(null);
    setActiveReaderBookId(bookId);
  };

  // Full-viewport In-App Book Reader (no bookshelf flash when deep-linked!)
  if (activeReaderBookId !== null) {
    const activeBook = booksById[activeReaderBookId];
    return (
      <BookReader
        bookId={activeReaderBookId}
        highlights={highlights}
        initialHighlight={readerHighlight}
        bookTheme={activeBook?.themes[0] || 'Reading'}
        onCreateHighlight={onCreateHighlight}
        onDeleteHighlight={onDeleteHighlight}
        onRefreshHighlights={onRefreshHighlights}
        onOpenSpark={(id) => { setActiveReaderBookId(null); setReaderHighlight(null); setSearch(''); setThemeFilter('all'); setView('sparks'); window.setTimeout(() => document.getElementById(`spark-${id}`)?.scrollIntoView({ block: 'center' }), 0); }}
        initialTitle={activeBook?.title}
        returnTo={readerReturnTo}
        onClose={() => {
          setActiveReaderBookId(null);
          setReaderReturnTo(null);
        }}
        onReturnToLearning={(target) => {
          setActiveReaderBookId(null);
          setReaderReturnTo(null);
          onReturnToLearning?.(target);
        }}
        onFocusModeChange={onFocusModeChange}
        onProgressSynced={onSyncBookFromReader}
      />
    );
  }

  return (
    <div className="st-stack">
      {/* Studio Header */}
      <div className="st-header">
        <div>
          <h1 className="st-title">Reading &amp; Ideas</h1>
          <p className="st-subtitle">
            {readingNowCount} active · {finishedCount} finished · {highlights.length} sparks captured.
          </p>
        </div>

        <div className="st-actions">
          <button
            type="button"
            onClick={() => {
              setImportError('');
              setImportFile(null);
              setImportTitle('');
              setImportAuthor('');
              setShowImportModal(true);
            }}
            className="st-btn st-btn-surface"
          >
            <Upload size={15} style={{ color: 'var(--studio-sage)' }} aria-hidden="true" />
            <span>Import Digital Book</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setNsBookId(selectedBook ? String(selectedBook.id) : '');
              setShowAddSparkModal(true);
            }}
            className="st-btn st-btn-surface"
          >
            <Sparkles size={15} style={{ color: 'var(--studio-amber)' }} aria-hidden="true" />
            <span>Capture Spark</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddBookModal(true)}
            className="st-btn st-btn-primary"
          >
            <Plus size={15} aria-hidden="true" />
            <span>Add Book</span>
          </button>
        </div>
      </div>

      {/* Sub-navigation & Search */}
      <div className="st-toolbar">
        <div className="st-subtabs" role="tablist" aria-label="Reading sections">
          {(
            [
              { id: 'shelf', label: 'Bookshelf', count: books.length },
              { id: 'sparks', label: 'Sparks & Commonplace', count: highlights.length },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={view === tab.id}
              onClick={() => setView(tab.id)}
              className={`st-subtab${view === tab.id ? ' is-active' : ''}`}
            >
              <span>{tab.label}</span>
              <span className="st-subtab-count">{tab.count}</span>
            </button>
          ))}
        </div>

        <div className="st-filter-row">
          <div className="st-search-wrap">
            <Search size={14} className="st-search-icon" aria-hidden="true" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label={view === 'shelf' ? 'Search books' : 'Search sparks and notes'}
              placeholder={view === 'shelf' ? 'Search books...' : 'Search sparks & notes...'}
              className="st-input is-paper is-search"
            />
          </div>

          {view === 'shelf' ? (
            <>
              <div className="st-segmented" role="group" aria-label="Filter by category">
                {(['all', 'nonfiction', 'fiction'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={categoryFilter === cat}
                    onClick={() => setCategoryFilter(cat)}
                    className={`st-seg-btn${categoryFilter === cat ? ' is-active' : ''}`}
                    style={{ textTransform: 'capitalize' }}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              <select
                value={statusFilter}
                aria-label="Filter by reading status"
                onChange={(e) => setStatusFilter(e.target.value as 'all' | BookStatus)}
                className="st-select is-paper is-compact"
              >
                <option value="all">All Statuses</option>
                <option value="reading">Reading</option>
                <option value="finished">Finished</option>
                <option value="queued">Queued</option>
              </select>
            </>
          ) : (
            <select
              value={themeFilter}
              aria-label="Filter by theme"
              onChange={(e) => setThemeFilter(e.target.value)}
              className="st-select is-paper is-compact"
            >
              <option value="all">All Themes</option>
              {allThemes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* VIEW 1: BOOKSHELF */}
      {view === 'shelf' && (
        <div className="st-grid-2">
          {filteredBooks.length === 0 ? (
            <div className="st-empty" style={{ gridColumn: '1 / -1' }}>
              <p>
                {books.length === 0
                  ? 'Your bookshelf is ready. Add a book, paper, or article to start tracking progress and study notes.'
                  : 'No books match that filter.'}
              </p>
              {books.length === 0 && (
                <button
                  type="button"
                  onClick={() => setShowAddBookModal(true)}
                  className="st-btn st-btn-primary st-btn-sm"
                  style={{ marginTop: 14 }}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>Add First Book</span>
                </button>
              )}
            </div>
          ) : (
            filteredBooks.map((book) => {
              const pct = Math.min(
                100,
                Math.round((book.currentPage / Math.max(1, book.totalPages)) * 100),
              );
              const hlCount = highlights.filter((h) => h.bookId === book.id).length;
              const coverSrc = resolveBookCoverSrc(book.coverUrl, book.title, book.digital_copy);
              const digitalCopy = book.digital_copy;
              const hasDigitalFile = Boolean(digitalCopy?.has_file && digitalCopy.format);

              return (
                <div
                  key={book.id}
                  onClick={() => setSelectedBookId(book.id)}
                  role="button"
                  tabIndex={0}
                  aria-label={`Open ${book.title} study dossier`}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedBookId(book.id);
                    }
                  }}
                  className="st-book-card"
                >
                  <div className="st-book-cover-wrap">
                    {coverSrc ? (
                      <img src={coverSrc} alt={book.title} className="st-book-cover" />
                    ) : (
                      <div className="st-book-cover-fallback">
                        <BookOpen size={18} aria-hidden="true" />
                        <span className="st-book-cover-fallback-title">{book.title}</span>
                      </div>
                    )}
                  </div>

                  <div className="st-book-body">
                    <div>
                      <div className="st-book-meta">
                        <span style={{ textTransform: 'capitalize', display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span>
                            {book.category} · {STATUS_LABEL[book.status]}
                            {book.format !== 'Book' ? ` · ${book.format}` : ''}
                          </span>
                          {hasDigitalFile && digitalCopy?.format && (
                            <span className="st-format-badge">
                              {digitalCopy.format.toUpperCase()}
                            </span>
                          )}
                        </span>
                        {book.rating > 0 && (
                          <span
                            className="st-mono"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              color: 'var(--studio-amber)',
                              fontWeight: 600,
                            }}
                          >
                            <Star size={12} fill="currentColor" aria-hidden="true" />
                            {book.rating}
                          </span>
                        )}
                      </div>

                      <h2 className="st-book-title">{book.title}</h2>
                      {book.author && <p className="st-book-author">{book.author}</p>}

                      {book.thesis && (
                        <p
                          className="st-clamp-2"
                          style={{
                            marginTop: 8,
                            fontSize: 13.5,
                            lineHeight: 1.45,
                            color: '#474d5c',
                          }}
                        >
                          {book.thesis}
                        </p>
                      )}
                    </div>

                    <div className="st-book-progress">
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          fontSize: 12,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span className="st-mono" style={{ color: 'var(--studio-ink-secondary)' }}>
                          p. {book.currentPage} / {book.totalPages} ({pct}%)
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ color: 'var(--studio-ink-muted)' }}>
                            {hlCount} {hlCount === 1 ? 'spark' : 'sparks'}
                          </span>
                          {hasDigitalFile && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openBookReader(book.id);
                              }}
                              className="st-read-btn"
                              aria-label={`Read ${book.title}`}
                            >
                              <BookOpen size={12} aria-hidden="true" />
                              <span>Read</span>
                            </button>
                          )}
                          {book.status !== 'finished' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleBumpPages(book, 15);
                              }}
                              className="st-bump-btn"
                              aria-label={`Add 15 pages to ${book.title}`}
                            >
                              +15p
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="st-progress-track">
                        <div
                          className={`st-progress-fill${book.status === 'finished' ? ' is-sage' : ''}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* VIEW 2: SPARKS & COMMONPLACE */}
      {view === 'sparks' && (
        <div className="st-stack">
          {resurfaceHighlight && (
            <section className="st-card-cream" aria-label="Daily resurface">
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 12,
                  color: 'var(--studio-ink-secondary)',
                }}
              >
                <span
                  className="st-eyebrow is-forest"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <Quote size={14} aria-hidden="true" />
                  Daily Resurface
                </span>
                <span className="st-mono">
                  {resurfaceHighlight.theme} · Reviewed {resurfaceHighlight.reviewCount}x
                </span>
              </div>

              <blockquote className="st-resurface-quote">
                “{resurfaceHighlight.quote}”
              </blockquote>

              {resurfaceHighlight.note && (
                <p style={{ marginTop: 10, fontSize: 14, color: '#474d5c' }}>
                  {resurfaceHighlight.note}
                </p>
              )}

              <div className="st-card-footer" style={{ borderTopColor: '#e0d8c8' }}>
                <span style={{ fontSize: 12.5, color: 'var(--studio-ink-secondary)' }}>
                  {resurfaceHighlight.bookId !== null && booksById[resurfaceHighlight.bookId]
                    ? `${booksById[resurfaceHighlight.bookId].title}${
                        resurfaceHighlight.page ? ` · ${resurfaceHighlight.page}` : ''
                      }`
                    : 'Standalone Spark'}
                </span>

                <div className="st-actions">
                  <button
                    type="button"
                    onClick={() => setResurfaceIndex((i) => i + 1)}
                    className="st-btn st-btn-surface st-btn-xs"
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    <span>Next</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void onMarkHighlightReviewed(resurfaceHighlight.id)}
                    className="st-btn st-btn-forest st-btn-xs"
                  >
                    <Check size={13} aria-hidden="true" />
                    <span>Mark Reviewed</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void onPromoteSparkToLab(resurfaceHighlight.id)}
                    className="st-btn st-btn-primary st-btn-xs"
                  >
                    <span>
                      {promotedByHighlightId[resurfaceHighlight.id]
                        ? 'Open in Lab'
                        : 'Promote to Lab'}
                    </span>
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </section>
          )}

          {filteredHighlights.length === 0 ? (
            <div className="st-empty">
              <p>
                {highlights.length === 0
                  ? 'No sparks or highlights captured yet. Save quotes from your reading or standalone ideas worth resurfacing.'
                  : 'No sparks match that filter.'}
              </p>
              {highlights.length === 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setNsBookId('');
                    setShowAddSparkModal(true);
                  }}
                  className="st-btn st-btn-forest st-btn-sm"
                  style={{ marginTop: 14 }}
                >
                  <Sparkles size={14} aria-hidden="true" />
                  <span>Capture First Spark</span>
                </button>
              )}
            </div>
          ) : (
            <div className="st-grid-2">
              {filteredHighlights.map((hl) => {
                const sourceBook = hl.bookId !== null ? booksById[hl.bookId] : undefined;
                const linkedLab = promotedByHighlightId[hl.id];
                return (
                  <article
                    key={hl.id}
                    id={`spark-${hl.id}`}
                    className="st-card"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: 14,
                    }}
                  >
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          fontSize: 12,
                          color: 'var(--studio-ink-muted)',
                        }}
                      >
                        <span style={{ fontWeight: 600, color: 'var(--studio-forest)' }}>
                          {hl.theme || 'General'}
                        </span>
                        <span className="st-mono">
                          {sourceBook?.title || hl.bookTitle || 'Standalone'}
                          {hl.locatorLabel ? ` · ${hl.locatorLabel}` : hl.page ? ` · ${hl.page}` : ''}
                        </span>
                      </div>

                      <p className="st-spark-quote">“{hl.quote}”</p>

                      {hl.note && (
                        <p
                          style={{
                            marginTop: 8,
                            fontSize: 13.5,
                            color: 'var(--studio-ink-secondary)',
                          }}
                        >
                          {hl.note}
                        </p>
                      )}
                    </div>

                    <div className="st-card-footer" style={{ marginTop: 0 }}>
                      {hl.bookId !== null && hl.locatorValue && Boolean(sourceBook?.digital_copy?.has_file) && <button type="button" className="st-link-btn" onClick={() => openBookReader(hl.bookId!, hl)}>Jump to passage</button>}
                      <button
                        type="button"
                        onClick={() => void onPromoteSparkToLab(hl.id)}
                        className="st-link-btn"
                      >
                        <span>{linkedLab ? 'Open in Lab' : 'Promote to Lab'}</span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <button
                          type="button"
                          onClick={() => void onMarkHighlightReviewed(hl.id)}
                          className="st-link-btn is-sage"
                          style={{ fontSize: 12.5 }}
                        >
                          Reviewed ({hl.reviewCount})
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteHighlight(hl.id)}
                          aria-label="Delete spark"
                          className="st-icon-btn is-danger"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* BOOK STUDY DOSSIER DRAWER */}
      {selectedBook && (
        <div
          className="st-backdrop is-drawer"
          onClick={() => setSelectedBookId(null)}
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${selectedBook.title} study dossier`}
            onClick={(e) => e.stopPropagation()}
            className="st-drawer"
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 14,
                paddingBottom: 16,
                borderBottom: '1px solid var(--studio-divider)',
              }}
            >
              <div style={{ display: 'flex', gap: 16, minWidth: 0 }}>
                {resolveBookCoverSrc(
                  selectedBook.coverUrl,
                  selectedBook.title,
                  selectedBook.digital_copy,
                ) && (
                  <img
                    src={resolveBookCoverSrc(
                      selectedBook.coverUrl,
                      selectedBook.title,
                      selectedBook.digital_copy,
                    )}
                    alt={selectedBook.title}
                    className="st-book-cover"
                    style={{ width: 78, flexShrink: 0 }}
                  />
                )}
                <div style={{ minWidth: 0 }}>
                  <p
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      textTransform: 'capitalize',
                      color: 'var(--studio-forest)',
                    }}
                  >
                    {selectedBook.category} · {selectedBook.format}
                  </p>
                  <h2 style={{ fontSize: 25, fontWeight: 600, marginTop: 3 }}>
                    {selectedBook.title}
                  </h2>
                  {selectedBook.author && (
                    <p
                      style={{
                        marginTop: 2,
                        fontSize: 14,
                        color: 'var(--studio-ink-secondary)',
                      }}
                    >
                      {selectedBook.author}
                    </p>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={async () => {
                    await onDeleteBook(selectedBook.id);
                    setSelectedBookId(null);
                  }}
                  aria-label="Delete book"
                  className="st-icon-btn is-danger"
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedBookId(null)}
                  aria-label="Close book dossier"
                  className="st-icon-btn"
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Status, Progress, Rating */}
            <div className="st-card-soft st-form-row-3">
              <div>
                <label htmlFor="dossier-book-status" className="st-field-label">
                  Status
                </label>
                <select
                  id="dossier-book-status"
                  value={selectedBook.status}
                  onChange={(e) => {
                    const nextStatus = e.target.value as BookStatus;
                    void onUpdateBook(
                      {
                        ...selectedBook,
                        status: nextStatus,
                        currentPage:
                          nextStatus === 'finished'
                            ? selectedBook.totalPages
                            : selectedBook.currentPage,
                        finishedDate:
                          nextStatus === 'finished' && !selectedBook.finishedDate
                            ? today
                            : selectedBook.finishedDate,
                      },
                      true,
                    );
                  }}
                  className="st-select is-paper"
                >
                  <option value="reading">Reading</option>
                  <option value="finished">Finished</option>
                  <option value="queued">Queued</option>
                </select>
              </div>

              <div>
                <label htmlFor="dossier-book-page" className="st-field-label">
                  Page (of {selectedBook.totalPages})
                </label>
                <input
                  id="dossier-book-page"
                  type="number"
                  min={0}
                  max={selectedBook.totalPages}
                  value={selectedBook.currentPage}
                  onChange={(e) =>
                    void onUpdateBook(
                      {
                        ...selectedBook,
                        currentPage: Math.max(
                          0,
                          Math.min(selectedBook.totalPages, Number(e.target.value) || 0),
                        ),
                      },
                      true,
                    )
                  }
                  className="st-input is-paper st-mono"
                />
              </div>

              <div>
                <span className="st-field-label">Rating</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, paddingTop: 6 }}>
                  {[1, 2, 3, 4, 5].map((r) => (
                    <button
                      key={r}
                      type="button"
                      aria-label={`Rate ${r} out of 5`}
                      aria-pressed={selectedBook.rating === r}
                      onClick={() => void onUpdateBook({ ...selectedBook, rating: r }, true)}
                    >
                      <Star
                        size={17}
                        fill={r <= selectedBook.rating ? 'var(--studio-amber)' : 'none'}
                        color={r <= selectedBook.rating ? 'var(--studio-amber)' : '#cfc5b1'}
                      />
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Digital Copy & In-App Reader */}
            <div className="st-digital-box" aria-label="Digital copy">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span className="st-eyebrow is-forest">Digital Copy (Local DRM-Free)</span>
                {selectedBook.digital_copy?.has_file && selectedBook.digital_copy.format && (
                  <span className="st-format-badge">
                    {selectedBook.digital_copy.format.toUpperCase()} ·{' '}
                    {formatFileSize(selectedBook.digital_copy.size_bytes)}
                  </span>
                )}
              </div>

              <input
                ref={dossierFileInputRef}
                type="file"
                accept=".epub,.pdf,.md,.txt"
                aria-label="Attach DRM-free book file"
                style={{ display: 'none' }}
                onChange={(e) => void handleAttachFileToSelected(e.target.files?.[0])}
              />

              {selectedBook.digital_copy?.has_file ? (
                <>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 13,
                      color: 'var(--studio-ink-secondary)',
                    }}
                  >
                    <FileText size={15} aria-hidden="true" />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {selectedBook.digital_copy.filename}
                    </span>
                  </div>
                  {selectedBook.digital_copy.chapter_label && (
                    <p style={{ fontSize: 12.5, color: 'var(--studio-ink-muted)' }}>
                      Last read: {selectedBook.digital_copy.chapter_label} (
                      {Math.round(selectedBook.digital_copy.progress_pct)}%)
                    </p>
                  )}
                  <div className="st-actions" style={{ marginTop: 2 }}>
                    <button
                      type="button"
                      className="st-btn st-btn-forest st-btn-sm"
                      disabled={fileBusy}
                      onClick={() => openBookReader(selectedBook.id)}
                    >
                      <BookOpen size={14} aria-hidden="true" />
                      <span>Open Reader</span>
                    </button>
                    <button
                      type="button"
                      className="st-btn st-btn-surface st-btn-sm"
                      disabled={fileBusy}
                      onClick={() => dossierFileInputRef.current?.click()}
                    >
                      <Upload size={14} aria-hidden="true" />
                      <span>{fileBusy ? 'Uploading…' : 'Replace file'}</span>
                    </button>
                    <button
                      type="button"
                      className="st-btn st-btn-danger-outline st-btn-sm"
                      disabled={fileBusy}
                      onClick={() => void handleRemoveFileFromSelected()}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>Remove digital copy</span>
                    </button>
                  </div>
                </>
              ) : (
                <div
                  role="button"
                  tabIndex={0}
                  className={`st-dropzone${dragOverDossier ? ' is-dragover' : ''}`}
                  onClick={() => !fileBusy && dossierFileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !fileBusy) {
                      e.preventDefault();
                      dossierFileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverDossier(true);
                  }}
                  onDragLeave={() => setDragOverDossier(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverDossier(false);
                    void handleAttachFileToSelected(e.dataTransfer.files?.[0]);
                  }}
                >
                  <Upload size={18} style={{ color: 'var(--studio-sage)' }} aria-hidden="true" />
                  <strong style={{ fontSize: 13.5, color: 'var(--studio-ink)' }}>
                    {fileBusy
                      ? 'Validating & copying file…'
                      : 'Attach owned DRM-free copy · EPUB, PDF, MD, TXT'}
                  </strong>
                  <span style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
                    Drop a file here or click to browse. Saved locally inside Personal OS.
                  </span>
                </div>
              )}

              {fileError && (
                <div role="alert" className="st-alert" style={{ margin: 0, fontSize: 13 }}>
                  {fileError}
                </div>
              )}
            </div>

            {/* Cover Selector */}
            <div>
              <span className="st-eyebrow">Cover Artwork</span>
              <div className="st-cover-picker">
                <button
                  type="button"
                  onClick={() => void onUpdateBook({ ...selectedBook, coverUrl: '' }, true)}
                  className={`st-cover-chip${!selectedBook.coverUrl ? ' is-selected' : ''}`}
                >
                  <span>Auto / Typography</span>
                </button>
                {BUNDLED_COVERS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => void onUpdateBook({ ...selectedBook, coverUrl: c.value }, true)}
                    className={`st-cover-chip${selectedBook.coverUrl === c.value ? ' is-selected' : ''}`}
                  >
                    <img src={c.src} alt="" className="st-cover-thumb" />
                    <span>{c.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Thesis & Takeaways */}
            <div className="st-stack" style={{ gap: 16 }}>
              <div>
                <label htmlFor="dossier-book-thesis" className="st-eyebrow is-forest">
                  Core Thesis
                </label>
                <textarea
                  id="dossier-book-thesis"
                  rows={3}
                  value={selectedBook.thesis}
                  onChange={(e) =>
                    void onUpdateBook({ ...selectedBook, thesis: e.target.value }, false)
                  }
                  placeholder="What is the central argument or reason you picked this up?"
                  className="st-textarea"
                  style={{ marginTop: 6 }}
                />
              </div>

              <div>
                <label htmlFor="dossier-book-takeaways" className="st-eyebrow">
                  Personal Takeaways
                </label>
                <textarea
                  id="dossier-book-takeaways"
                  rows={4}
                  value={selectedBook.takeaways}
                  onChange={(e) =>
                    void onUpdateBook({ ...selectedBook, takeaways: e.target.value }, false)
                  }
                  placeholder="Key insights, favorite scenes, or habits you want to apply..."
                  className="st-textarea"
                  style={{ marginTop: 6 }}
                />
              </div>
            </div>

            {/* Book Highlights */}
            <div
              style={{
                paddingTop: 16,
                borderTop: '1px solid var(--studio-divider)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <h3 style={{ fontSize: 19, fontWeight: 600 }}>
                  Sparks from this Book ({selectedBookHighlights.length})
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setNsBookId(String(selectedBook.id));
                    setShowAddSparkModal(true);
                  }}
                  className="st-link-btn"
                >
                  + Add Spark
                </button>
              </div>

              {selectedBookHighlights.length === 0 ? (
                <p style={{ fontSize: 13.5, color: 'var(--studio-ink-muted)' }}>
                  No highlights saved for this book yet.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {selectedBookHighlights.map((hl) => (
                    <div key={hl.id} className="st-card-soft">
                      <p className="st-display" style={{ fontSize: 15, lineHeight: 1.45 }}>
                        “{hl.quote}”
                      </p>
                      {hl.note && (
                        <p
                          style={{
                            marginTop: 6,
                            fontSize: 12.5,
                            color: 'var(--studio-ink-secondary)',
                          }}
                        >
                          {hl.note}
                        </p>
                      )}
                      <div
                        style={{
                          marginTop: 10,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          fontSize: 12,
                        }}
                      >
                        <span className="st-mono" style={{ color: 'var(--studio-ink-muted)' }}>
                          {hl.page || hl.theme}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedBookId(null);
                            void onPromoteSparkToLab(hl.id);
                          }}
                          className="st-link-btn"
                          style={{ fontSize: 12 }}
                        >
                          <span>
                            {promotedByHighlightId[hl.id] ? 'Open in Lab' : 'Promote to Lab'}
                          </span>
                          <ArrowUpRight size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* IMPORT DIGITAL BOOK MODAL */}
      {showImportModal && (
        <div
          className="st-backdrop"
          onClick={() => !importBusy && setShowImportModal(false)}
          role="presentation"
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Import Digital Book"
            onSubmit={(e) => void handleImportSubmit(e)}
            onClick={(e) => e.stopPropagation()}
            className="st-modal"
          >
            <div className="st-modal-header">
              <h2 className="st-modal-title">Import Digital Book</h2>
              <button
                type="button"
                aria-label="Close Import Digital Book dialog"
                disabled={importBusy}
                onClick={() => setShowImportModal(false)}
                className="st-icon-btn"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <input
              ref={importFileInputRef}
              type="file"
              accept=".epub,.pdf,.md,.txt"
              aria-label="Choose DRM-free book file to import"
              style={{ display: 'none' }}
              onChange={(e) => {
                const picked = e.target.files?.[0] || null;
                setImportFile(picked);
                setImportError('');
              }}
            />

            <div
              role="button"
              tabIndex={0}
              className={`st-dropzone${dragOverImport ? ' is-dragover' : ''}`}
              onClick={() => !importBusy && importFileInputRef.current?.click()}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !importBusy) {
                  e.preventDefault();
                  importFileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverImport(true);
              }}
              onDragLeave={() => setDragOverImport(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverImport(false);
                const dropped = e.dataTransfer.files?.[0] || null;
                if (dropped) {
                  setImportFile(dropped);
                  setImportError('');
                }
              }}
            >
              <Upload size={20} style={{ color: 'var(--studio-sage)' }} aria-hidden="true" />
              <strong style={{ fontSize: 13.5 }}>
                {importFile
                  ? `${importFile.name} (${formatFileSize(importFile.size)})`
                  : 'Drop DRM-free EPUB, PDF, Markdown, or TXT'}
              </strong>
              <span style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
                Title, author, page count, and EPUB cover are auto-extracted when blank.
              </span>
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="imp-title" className="st-field-label">
                  Title (optional override)
                </label>
                <input
                  id="imp-title"
                  type="text"
                  value={importTitle}
                  onChange={(e) => setImportTitle(e.target.value)}
                  placeholder="Auto-filled from metadata"
                  className="st-input"
                />
              </div>
              <div>
                <label htmlFor="imp-author" className="st-field-label">
                  Author (optional override)
                </label>
                <input
                  id="imp-author"
                  type="text"
                  value={importAuthor}
                  onChange={(e) => setImportAuthor(e.target.value)}
                  placeholder="Auto-filled from metadata"
                  className="st-input"
                />
              </div>
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="imp-category" className="st-field-label">
                  Category
                </label>
                <select
                  id="imp-category"
                  value={importCategory}
                  onChange={(e) => setImportCategory(e.target.value as BookCategory)}
                  className="st-select"
                >
                  <option value="nonfiction">Nonfiction</option>
                  <option value="fiction">Fiction</option>
                </select>
              </div>
              <div>
                <label htmlFor="imp-status" className="st-field-label">
                  Shelf Status
                </label>
                <select
                  id="imp-status"
                  value={importStatus}
                  onChange={(e) => setImportStatus(e.target.value as BookStatus)}
                  className="st-select"
                >
                  <option value="reading">Reading</option>
                  <option value="queued">Queued</option>
                  <option value="finished">Finished</option>
                </select>
              </div>
            </div>

            {importError && (
              <div role="alert" className="st-alert" style={{ margin: 0, fontSize: 13 }}>
                {importError}
              </div>
            )}

            <div className="st-modal-footer">
              <button
                type="button"
                disabled={importBusy}
                onClick={() => setShowImportModal(false)}
                className="st-btn st-btn-ghost"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={importBusy || !importFile}
                className="st-btn st-btn-forest"
              >
                {importBusy ? 'Importing…' : 'Import to Bookshelf'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADD BOOK MODAL */}
      {showAddBookModal && (
        <div
          className="st-backdrop"
          onClick={() => setShowAddBookModal(false)}
          role="presentation"
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Add Book"
            onSubmit={handleCreateBook}
            onClick={(e) => e.stopPropagation()}
            className="st-modal"
          >
            <div className="st-modal-header">
              <h2 className="st-modal-title">Add Book</h2>
              <button
                type="button"
                aria-label="Close Add Book dialog"
                onClick={() => setShowAddBookModal(false)}
                className="st-icon-btn"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="nb-title" className="st-field-label">
                  Title *
                </label>
                <input
                  id="nb-title"
                  type="text"
                  required
                  value={nbTitle}
                  onChange={(e) => setNbTitle(e.target.value)}
                  className="st-input"
                />
              </div>
              <div>
                <label htmlFor="nb-author" className="st-field-label">
                  Author
                </label>
                <input
                  id="nb-author"
                  type="text"
                  value={nbAuthor}
                  onChange={(e) => setNbAuthor(e.target.value)}
                  className="st-input"
                />
              </div>
            </div>

            <div className="st-form-row-3">
              <div>
                <label htmlFor="nb-category" className="st-field-label">
                  Category
                </label>
                <select
                  id="nb-category"
                  value={nbCategory}
                  onChange={(e) => setNbCategory(e.target.value as BookCategory)}
                  className="st-select"
                >
                  <option value="nonfiction">Nonfiction</option>
                  <option value="fiction">Fiction</option>
                </select>
              </div>
              <div>
                <label htmlFor="nb-status" className="st-field-label">
                  Status
                </label>
                <select
                  id="nb-status"
                  value={nbStatus}
                  onChange={(e) => setNbStatus(e.target.value as BookStatus)}
                  className="st-select"
                >
                  <option value="reading">Reading</option>
                  <option value="queued">Queued</option>
                  <option value="finished">Finished</option>
                </select>
              </div>
              <div>
                <label htmlFor="nb-pages" className="st-field-label">
                  Pages
                </label>
                <input
                  id="nb-pages"
                  type="number"
                  min={1}
                  max={10000}
                  value={nbTotalPages}
                  onChange={(e) => setNbTotalPages(e.target.value)}
                  className="st-input st-mono"
                />
              </div>
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="nb-format" className="st-field-label">
                  Format
                </label>
                <select
                  id="nb-format"
                  value={nbFormat}
                  onChange={(e) => setNbFormat(e.target.value as BookFormat)}
                  className="st-select"
                >
                  <option value="Book">Book</option>
                  <option value="Paper">Paper</option>
                  <option value="Long-form article">Long-form article</option>
                </select>
              </div>
              <div>
                <label htmlFor="nb-themes" className="st-field-label">
                  Themes (comma-separated)
                </label>
                <input
                  id="nb-themes"
                  type="text"
                  value={nbThemes}
                  onChange={(e) => setNbThemes(e.target.value)}
                  placeholder="Engineering, History, Systems"
                  className="st-input"
                />
              </div>
            </div>

            <div>
              <span className="st-field-label">Cover Preset (optional)</span>
              <div className="st-cover-picker">
                <button
                  type="button"
                  onClick={() => setNbCoverUrl('')}
                  className={`st-cover-chip${!nbCoverUrl ? ' is-selected' : ''}`}
                >
                  <span>Auto / Typography</span>
                </button>
                {BUNDLED_COVERS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setNbCoverUrl(c.value)}
                    className={`st-cover-chip${nbCoverUrl === c.value ? ' is-selected' : ''}`}
                  >
                    <img src={c.src} alt="" className="st-cover-thumb" />
                    <span>{c.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="nb-thesis" className="st-field-label">
                Core Thesis / Why Read
              </label>
              <textarea
                id="nb-thesis"
                rows={2}
                value={nbThesis}
                onChange={(e) => setNbThesis(e.target.value)}
                className="st-textarea"
              />
            </div>

            <div className="st-modal-footer">
              <button
                type="button"
                onClick={() => setShowAddBookModal(false)}
                className="st-btn st-btn-ghost"
              >
                Cancel
              </button>
              <button type="submit" className="st-btn st-btn-primary">
                Add to Shelf
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CAPTURE SPARK MODAL */}
      {showAddSparkModal && (
        <div
          className="st-backdrop"
          onClick={() => setShowAddSparkModal(false)}
          role="presentation"
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Capture Spark or Quote"
            onSubmit={handleCreateSpark}
            onClick={(e) => e.stopPropagation()}
            className="st-modal"
          >
            <div className="st-modal-header">
              <h2 className="st-modal-title">Capture Spark or Quote</h2>
              <button
                type="button"
                aria-label="Close Capture Spark dialog"
                onClick={() => setShowAddSparkModal(false)}
                className="st-icon-btn"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="ns-book" className="st-field-label">
                  Source Book (optional)
                </label>
                <select
                  id="ns-book"
                  value={nsBookId}
                  onChange={(e) => setNsBookId(e.target.value)}
                  className="st-select"
                >
                  <option value="">Standalone Spark</option>
                  {books.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="st-form-row-2">
                <div>
                  <label htmlFor="ns-theme" className="st-field-label">
                    Theme
                  </label>
                  <input
                    id="ns-theme"
                    type="text"
                    value={nsTheme}
                    onChange={(e) => setNsTheme(e.target.value)}
                    placeholder="Ritual, Systems..."
                    className="st-input"
                  />
                </div>
                <div>
                  <label htmlFor="ns-page" className="st-field-label">
                    Page
                  </label>
                  <input
                    id="ns-page"
                    type="text"
                    value={nsPage}
                    onChange={(e) => setNsPage(e.target.value)}
                    placeholder="p. 42"
                    className="st-input st-mono"
                  />
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="ns-quote" className="st-field-label">
                Quote or Spark *
              </label>
              <textarea
                id="ns-quote"
                autoFocus
                rows={3}
                required
                value={nsQuote}
                onChange={(e) => setNsQuote(e.target.value)}
                placeholder="Paste a passage or jot down an idea worth resurfacing..."
                className="st-textarea"
              />
            </div>

            <div>
              <label htmlFor="ns-note" className="st-field-label">
                Why it matters to you
              </label>
              <textarea
                id="ns-note"
                rows={2}
                value={nsNote}
                onChange={(e) => setNsNote(e.target.value)}
                className="st-textarea"
              />
            </div>

            <div className="st-modal-footer">
              <button
                type="button"
                onClick={() => setShowAddSparkModal(false)}
                className="st-btn st-btn-ghost"
              >
                Cancel
              </button>
              <button type="submit" className="st-btn st-btn-forest">
                Save Spark
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
