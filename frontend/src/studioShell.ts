import type { Tab } from './Workspace';

export type AppPage =
  | 'today'
  | 'courses'
  | 'learning'
  | 'meditation'
  | 'fitness'
  | 'investing'
  | 'resources'
  | 'synthesis'
  | Tab;

export type StudioDomainId = 'today' | 'learn' | 'library' | 'strategy' | 'life';

export type StudioViewId = AppPage | 'dojo';

export type StudioViewMeta = {
  id: StudioViewId;
  page: AppPage;
  domain: StudioDomainId;
  label: string;
  subtitle: string;
  keywords: string[];
  workspaceMode?: 'coursework' | 'dojo';
};

export type StudioDomainMeta = {
  id: StudioDomainId;
  label: string;
  description: string;
  defaultView: StudioViewId;
  views: StudioViewId[];
};

export const MAX_PINNED_VIEWS = 3;

export const STUDIO_VIEWS: Record<StudioViewId, StudioViewMeta> = {
  today: {
    id: 'today',
    page: 'today',
    domain: 'today',
    label: 'Today',
    subtitle: 'Daily Rhythm, schedule, reminders, and study priorities',
    keywords: ['today', 'daily', 'rhythm', 'home', 'command center', 'calendar'],
  },
  courses: {
    id: 'courses',
    page: 'courses',
    domain: 'learn',
    label: 'Courses',
    subtitle: 'Browse courses, instructional guides, and module packages',
    keywords: ['learn', 'academic', 'coursework', 'guides', 'modules', 'lectures'],
    workspaceMode: 'coursework',
  },
  dojo: {
    id: 'dojo',
    page: 'courses',
    domain: 'learn',
    label: 'Dojo',
    subtitle: 'FSRS sparring drills, Error Bank, and Concept Mastery',
    keywords: ['learn', 'practice dojo', 'sparring', 'fsrs', 'drills', 'review', 'concepts'],
    workspaceMode: 'dojo',
  },
  learning: {
    id: 'learning',
    page: 'learning',
    domain: 'learn',
    label: 'Continuous Learning',
    subtitle: 'Self-directed study paths, theater video notes, and roadmap',
    keywords: ['learn', 'self-study', 'paths', 'videos', 'roadmap', 'watch'],
  },
  'Reading & Ideas': {
    id: 'Reading & Ideas',
    page: 'Reading & Ideas',
    domain: 'library',
    label: 'Reading & Ideas',
    subtitle: 'Bookshelf, in-app digital reader, and Sparks commonplace',
    keywords: ['library', 'books', 'book reader', 'epub', 'pdf', 'sparks', 'quotes', 'highlights'],
  },
  resources: {
    id: 'resources',
    page: 'resources',
    domain: 'library',
    label: 'Resources',
    subtitle: 'Saved web links, X posts & threads, GitHub repos, papers, and tools',
    keywords: ['library', 'bookmarks', 'links', 'x.com', 'repos', 'papers', 'clipper'],
  },
  synthesis: { id: 'synthesis', page: 'synthesis', domain: 'library', label: 'Synthesize', subtitle: 'Synthesize local library evidence', keywords: ['synthesis', 'brief', 'library'] },
  Lab: {
    id: 'Lab',
    page: 'Lab',
    domain: 'strategy',
    label: 'Lab',
    subtitle: 'Projects, decisions, scorecards, and living directions',
    keywords: ['strategy', 'projects', 'decisions', 'directions', 'milestones', 'experiments'],
  },
  investing: {
    id: 'investing',
    page: 'investing',
    domain: 'strategy',
    label: 'Investing',
    subtitle: 'Research ledger, market regimes, watchlist, and portfolio',
    keywords: ['strategy', 'stocks', 'bonds', 'portfolio', 'watchlist', 'themes', 'market'],
  },
  People: {
    id: 'People',
    page: 'People',
    domain: 'life',
    label: 'People',
    subtitle: 'Relationships, catch-up cadence, birthdays, and interaction notes',
    keywords: ['life', 'contacts', 'friends', 'mentors', 'crm', 'birthdays'],
  },
  'Life Admin': {
    id: 'Life Admin',
    page: 'Life Admin',
    domain: 'life',
    label: 'Life Admin',
    subtitle: 'House, Car, and Taxes tasks, service timelines, and originals',
    keywords: ['life', 'house', 'car', 'taxes', 'maintenance', 'admin', 'documents'],
  },
  fitness: {
    id: 'fitness',
    page: 'fitness',
    domain: 'life',
    label: 'Fitness',
    subtitle: 'Weekly training journal, mileage, strength coverage, and races',
    keywords: ['life', 'workouts', 'running', 'strength', 'marathon', 'training', 'cardio'],
  },
  meditation: {
    id: 'meditation',
    page: 'meditation',
    domain: 'life',
    label: 'Meditation',
    subtitle: 'Breathing cadence, timer bells, 28-day heatmap, and reflections',
    keywords: ['life', 'mindfulness', 'breathing', 'sanctuary', 'calm', 'timer'],
  },
};

export const STUDIO_DOMAINS: StudioDomainMeta[] = [
  {
    id: 'today',
    label: 'Today',
    description: 'Daily Command Center',
    defaultView: 'today',
    views: ['today'],
  },
  {
    id: 'learn',
    label: 'Learn',
    description: 'Courses, Practice Dojo & Continuous Learning',
    defaultView: 'courses',
    views: ['courses', 'dojo', 'learning'],
  },
  {
    id: 'library',
    label: 'Library',
    description: 'Books, In-App Reader, Sparks & Resources',
    defaultView: 'Reading & Ideas',
    views: ['Reading & Ideas', 'resources', 'synthesis'],
  },
  {
    id: 'strategy',
    label: 'Strategy',
    description: 'Lab & Investing',
    defaultView: 'Lab',
    views: ['Lab', 'investing'],
  },
  {
    id: 'life',
    label: 'Life',
    description: 'People, Life Admin, Fitness & Meditation',
    defaultView: 'People',
    views: ['People', 'Life Admin', 'fitness', 'meditation'],
  },
];

export const DEFAULT_LAST_VIEWS: Record<StudioDomainId, StudioViewId> = {
  today: 'today',
  learn: 'courses',
  library: 'Reading & Ideas',
  strategy: 'Lab',
  life: 'People',
};

export function getDomainForPage(page: AppPage): StudioDomainId {
  return STUDIO_VIEWS[page]?.domain ?? 'today';
}

export function getActiveViewId(
  page: AppPage,
  coursesWorkspace: 'coursework' | 'dojo',
): StudioViewId {
  if (page === 'courses' && coursesWorkspace === 'dojo') {
    return 'dojo';
  }
  return page;
}

export function getDomainMeta(domainId: StudioDomainId): StudioDomainMeta {
  return STUDIO_DOMAINS.find((d) => d.id === domainId) ?? STUDIO_DOMAINS[0];
}

export function getViewMeta(viewId: StudioViewId): StudioViewMeta {
  return STUDIO_VIEWS[viewId] ?? STUDIO_VIEWS.today;
}

export function isMultiViewDomain(domainId: StudioDomainId): boolean {
  return getDomainMeta(domainId).views.length > 1;
}

export function sanitizeLastViews(raw: unknown): Record<StudioDomainId, StudioViewId> {
  const next: Record<StudioDomainId, StudioViewId> = { ...DEFAULT_LAST_VIEWS };
  if (!raw || typeof raw !== 'object') return next;
  const record = raw as Record<string, unknown>;
  for (const domain of STUDIO_DOMAINS) {
    const candidate = record[domain.id];
    if (
      typeof candidate === 'string' &&
      domain.views.includes(candidate as StudioViewId)
    ) {
      next[domain.id] = candidate as StudioViewId;
    }
  }
  return next;
}

export function sanitizePinnedViews(raw: unknown): StudioViewId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<StudioViewId>();
  const out: StudioViewId[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    if (item === 'today') continue;
    if (!Object.prototype.hasOwnProperty.call(STUDIO_VIEWS, item)) continue;
    const id = item as StudioViewId;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_PINNED_VIEWS) break;
  }
  return out;
}
