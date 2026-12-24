import coverLivingJewishLife from './assets/book-covers/living-jewish-life.jpg';
import coverStatusGame from './assets/book-covers/status-game.jpg';
import coverIgnition from './assets/book-covers/ignition.jpg';
import coverDancersLament from './assets/book-covers/dancers-lament.jpg';
import type { DigitalCopy } from './bookReaderTypes';

export type BookCategory = 'nonfiction' | 'fiction';
export type BookFormat = 'Book' | 'Paper' | 'Long-form article';
export type BookStatus = 'reading' | 'finished' | 'queued';

export interface Book {
  id: number;
  title: string;
  author: string;
  category: BookCategory;
  format: BookFormat;
  status: BookStatus;
  currentPage: number;
  totalPages: number;
  rating: number;
  coverUrl: string;
  thesis: string;
  takeaways: string;
  themes: string[];
  startedDate: string;
  finishedDate: string;
  readerSourceRef: string;
  digital_copy?: DigitalCopy | null;
}

export type BookDraft = Omit<Book, 'id' | 'digital_copy'>;

export type SparkType = 'Idea' | 'Quote' | 'Curiosity';

export interface Highlight {
  id: number;
  bookId: number | null;
  bookTitle?: string | null;
  bookAuthor?: string | null;
  locatorType?: 'epub_cfi' | 'pdf_page' | null;
  locatorValue?: string | null;
  locatorLabel?: string | null;
  highlightColor?: 'amber' | 'teal' | 'indigo' | null;
  sparkType: SparkType;
  quote: string;
  note: string;
  page: string;
  theme: string;
  reviewCount: number;
  lastReviewed: string;
}

export type HighlightDraft = Omit<Highlight, 'id'>;

export type LabItemKind = 'direction' | 'decision' | 'idea' | 'experiment';
export type LabItemStatus = 'active' | 'exploring' | 'decided' | 'paused' | 'shipped';
export type ConfidenceLevel = 'low' | 'medium' | 'high';

export interface LabMilestone {
  id: string;
  title: string;
  date: string; // YYYY-MM-DD or ''
  done: boolean;
}

export interface LabOption {
  id: string;
  name: string;
  subtitle: string;
  costSummary: string;
  pros: string[];
  cons: string[];
}

export interface LabCriterion {
  id: string;
  name: string;
  weight: number; // 1..5
  scores: Record<string, number>; // optionId -> 1..5
}

export interface LabItem {
  id: number;
  kind: LabItemKind;
  title: string;
  summary: string;
  domain: string;
  status: LabItemStatus;
  nextStep: string;
  targetDate: string;
  decisionDate: string;
  reviewAfterDays: number | null;
  reviewNotes: string;
  milestones: LabMilestone[];
  options: LabOption[];
  criteria: LabCriterion[];
  chosenOptionId: string;
  confidence: ConfidenceLevel;
  verdict: string;
  preMortem: string;
  notes: string;
  sourceHighlightId: number | null;
}

export type LabItemDraft = Omit<LabItem, 'id'>;

export type PersonCircle = 'inner' | 'mentors' | 'peers' | 'family';
export type GiftStatus = 'idea' | 'bought' | 'given';
export type InteractionChannel = 'coffee' | 'call' | 'dinner' | 'text' | 'email' | 'event';
export type PeopleEventKind =
  | 'birthday'
  | 'anniversary'
  | 'dinner'
  | 'catchup'
  | 'milestone'
  | 'other';

export interface GiftItem {
  id: string;
  title: string;
  occasion: string;
  status: GiftStatus;
}

export interface MilestoneItem {
  id: string;
  title: string;
  date: string;
}

export type TaskRecurrence = 'once' | 'yearly';
export type TaskAnchor = 'birthday' | 'custom_date';

export interface PersonTask {
  id: string;
  title: string;
  recurrence: TaskRecurrence;
  anchor: TaskAnchor;
  dueDate: string;
  daysBefore: number;
  completed: boolean;
  completedYears: number[];
  notes: string;
}

export interface Person {
  id: number;
  name: string;
  role: string;
  company: string;
  location: string;
  circle: PersonCircle;
  cadenceDays: number;
  lastContacted: string;
  birthday: string;
  howWeMet: string;
  askAboutNext: string;
  email: string;
  facts: string[];
  gifts: GiftItem[];
  milestones: MilestoneItem[];
  tasks: PersonTask[];
}

export type PersonDraft = Omit<Person, 'id'>;

export interface Interaction {
  id: number;
  personId: number;
  date: string;
  channel: InteractionChannel;
  summary: string;
  followUp: string;
}

export interface PeopleEvent {
  id: number;
  title: string;
  date: string;
  time: string;
  kind: PeopleEventKind;
  personId: number | null;
  recurringYearly: boolean;
  notes: string;
}

export type PeopleEventDraft = Omit<PeopleEvent, 'id'>;

export interface StudioState {
  today: string;
  books: Book[];
  highlights: Highlight[];
  labItems: LabItem[];
  people: Person[];
  interactions: Interaction[];
  events: PeopleEvent[];
}

export const FIELD_LIMITS = {
  bookTitle: 200,
  bookAuthor: 160,
  bookThesis: 1200,
  bookTakeaways: 2500,
  bookThemesMax: 8,
  highlightQuote: 2000,
  highlightNote: 1500,
  highlightTheme: 80,
  labTitle: 200,
  labSummary: 1500,
  labDomain: 80,
  labNextStep: 500,
  labMilestonesMax: 15,
  labOptionsMax: 6,
  labCriteriaMax: 12,
  personName: 140,
  personFactsMax: 15,
  personGiftsMax: 15,
  personMilestonesMax: 15,
  personTasksMax: 20,
  interactionSummary: 1200,
  interactionFollowUp: 500,
  eventTitle: 180,
  eventNotes: 600,
} as const;

export interface BundledCoverOption {
  value: string;
  label: string;
  src: string;
  titleMatch: string;
}

export const BUNDLED_COVERS: BundledCoverOption[] = [
  {
    value: 'bundled:living-jewish-life',
    label: 'Living a Jewish Life',
    src: coverLivingJewishLife,
    titleMatch: 'living a jewish life',
  },
  {
    value: 'bundled:status-game',
    label: 'The Status Game',
    src: coverStatusGame,
    titleMatch: 'the status game',
  },
  {
    value: 'bundled:ignition',
    label: 'Ignition!',
    src: coverIgnition,
    titleMatch: 'ignition',
  },
  {
    value: 'bundled:dancers-lament',
    label: "Dancer's Lament",
    src: coverDancersLament,
    titleMatch: "dancer's lament",
  },
];

const BUNDLED_MAP: Record<string, string> = Object.fromEntries(
  BUNDLED_COVERS.map((c) => [c.value, c.src]),
);

export function resolveBookCoverSrc(
  coverUrl: string,
  title?: string,
  digitalCopy?: DigitalCopy | null,
): string {
  if (coverUrl && BUNDLED_MAP[coverUrl]) {
    return BUNDLED_MAP[coverUrl];
  }
  if (coverUrl && /^https?:\/\//i.test(coverUrl)) {
    return coverUrl;
  }
  if (digitalCopy?.has_cover && digitalCopy.cover_url) {
    return digitalCopy.cover_url;
  }
  if (title) {
    const normalized = title.trim().toLowerCase().replace(/’/g, "'");
    const matched = BUNDLED_COVERS.find(
      (c) => normalized === c.titleMatch || normalized.startsWith(`${c.titleMatch}!`),
    );
    if (matched) return matched.src;
  }
  return '';
}
