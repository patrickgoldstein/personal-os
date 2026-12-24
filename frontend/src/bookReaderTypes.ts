export type BookFileFormat = 'epub' | 'pdf' | 'md' | 'txt';
export type LocatorType = 'cfi' | 'page' | 'scroll';

export interface DigitalCopy {
  has_file: boolean;
  format: BookFileFormat | null;
  filename: string;
  size_bytes: number;
  page_count: number | null;
  progress_pct: number;
  chapter_label: string;
  has_cover: boolean;
  cover_url: string;
}

export interface BookReadingState {
  book_id: number;
  title: string;
  author: string;
  status: 'reading' | 'finished' | 'queued';
  has_file: boolean;
  format: BookFileFormat | null;
  filename: string;
  size_bytes: number;
  page_count: number | null;
  file_digest: string;
  locator_type: LocatorType;
  locator_value: string;
  progress_pct: number;
  current_page: number;
  total_pages: number;
  chapter_label: string;
  epub_locations_json: string | null;
  updated_at: string;
}

export interface ReadingLocationUpdate {
  locatorType: LocatorType;
  locatorValue: string;
  progressPct: number;
  currentPage: number;
  totalPages: number;
  chapterLabel: string;
}

export interface ReaderTocItem {
  id: string;
  label: string;
  target: string;
  level: number;
}

export interface ReaderSearchResult {
  id: string;
  label: string;
  excerpt: string;
  target: string;
}

export interface ReaderEngineHandle {
  prev: () => void;
  next: () => void;
  goTo: (target: string) => void;
  seekPercent: (pct: number) => void;
  search: (query: string) => Promise<ReaderSearchResult[]>;
}

export type ReaderTheme = 'paper' | 'sepia' | 'night';
export type ReaderFontFamily = 'serif' | 'sans';
export type ReaderColumnWidth = 'narrow' | 'comfortable' | 'wide';
export type ReaderFlow = 'paginated' | 'scroll';
export type PdfFlow = 'single' | 'scroll';

export interface ReaderPrefs {
  theme: ReaderTheme;
  fontFamily: ReaderFontFamily;
  fontSize: number; // 14..24
  lineHeight: 1.5 | 1.7 | 1.85;
  columnWidth: ReaderColumnWidth;
  flow: ReaderFlow;
  pdfFlow: PdfFlow;
  pdfZoom: 'fit-page' | 'fit-width' | number; // percentage e.g. 100, 125, 150
  pdfOriginalColors: boolean;
  pdfTrimMargins: boolean;
}

export interface ReadingReturnTarget {
  page: 'learning';
  pathId: number;
  taskId: number;
  label: string;
}

export interface ReadingJumpCommand {
  seq: number;
  bookId: number;
  mode: 'reader' | 'dossier';
  returnTo?: ReadingReturnTarget;
}

export const READER_PREFS_STORAGE_KEY = 'personal-os:reader-prefs';

export const DEFAULT_READER_PREFS: ReaderPrefs = {
  theme: 'paper',
  fontFamily: 'serif',
  fontSize: 18,
  lineHeight: 1.7,
  columnWidth: 'comfortable',
  flow: 'paginated',
  pdfFlow: 'single',
  pdfZoom: 'fit-page',
  pdfTrimMargins: true,
  pdfOriginalColors: false,
};

export function loadReaderPrefs(): ReaderPrefs {
  if (typeof window === 'undefined') return DEFAULT_READER_PREFS;
  try {
    const raw = window.localStorage.getItem(READER_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_READER_PREFS;
    const parsed = JSON.parse(raw) as Partial<ReaderPrefs>;
    return {
      theme:
        parsed.theme === 'paper' || parsed.theme === 'sepia' || parsed.theme === 'night'
          ? parsed.theme
          : DEFAULT_READER_PREFS.theme,
      fontFamily:
        parsed.fontFamily === 'serif' || parsed.fontFamily === 'sans'
          ? parsed.fontFamily
          : DEFAULT_READER_PREFS.fontFamily,
      fontSize:
        typeof parsed.fontSize === 'number' && parsed.fontSize >= 14 && parsed.fontSize <= 24
          ? Math.round(parsed.fontSize)
          : DEFAULT_READER_PREFS.fontSize,
      lineHeight:
        parsed.lineHeight === 1.5 || parsed.lineHeight === 1.7 || parsed.lineHeight === 1.85
          ? parsed.lineHeight
          : DEFAULT_READER_PREFS.lineHeight,
      columnWidth:
        parsed.columnWidth === 'narrow' ||
        parsed.columnWidth === 'comfortable' ||
        parsed.columnWidth === 'wide'
          ? parsed.columnWidth
          : DEFAULT_READER_PREFS.columnWidth,
      flow:
        parsed.flow === 'paginated' || parsed.flow === 'scroll'
          ? parsed.flow
          : DEFAULT_READER_PREFS.flow,
      pdfFlow:
        parsed.pdfFlow === 'single' || parsed.pdfFlow === 'scroll'
          ? parsed.pdfFlow
          : DEFAULT_READER_PREFS.pdfFlow,
      pdfZoom:
        parsed.pdfZoom === 'fit-page' || parsed.pdfZoom === 'fit-width' ||
        (typeof parsed.pdfZoom === 'number' && parsed.pdfZoom >= 60 && parsed.pdfZoom <= 250)
          ? parsed.pdfZoom
          : DEFAULT_READER_PREFS.pdfZoom,
      pdfOriginalColors: Boolean(parsed.pdfOriginalColors),
      pdfTrimMargins: typeof parsed.pdfTrimMargins === 'boolean' ? parsed.pdfTrimMargins : true,
    };
  } catch {
    return DEFAULT_READER_PREFS;
  }
}

export function saveReaderPrefs(prefs: ReaderPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(READER_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function columnWidthToCh(width: ReaderColumnWidth): string {
  if (width === 'narrow') return '58ch';
  if (width === 'wide') return '80ch';
  return '68ch';
}

export interface ReaderSelection {
  text: string;
  locatorType: 'epub_cfi' | 'pdf_page';
  locatorValue: string;
  label: string;
  x: number;
  y: number;
}
