import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, MathText } from './academicShared';
import type { SearchResultItem, SearchResultKind } from './academicShared';
import { STUDIO_DOMAINS, STUDIO_VIEWS, type StudioDomainId } from './studioShell';
import type { Tab } from './Workspace';

export type QuickJumpAction =
  | Tab
  | 'today'
  | 'dashboard'
  | 'courses'
  | 'dojo'
  | 'learning'
  | 'fitness'
  | 'meditation'
  | 'investing'
  | 'resources'
  | 'weekly-review'
  | 'backup'
  | 'toggle-theme'
  | 'capture-spark'
  | 'add-task';

type QuickJumpOption = {
  id: QuickJumpAction;
  domain: StudioDomainId;
  domainLabel: string;
  title: string;
  subtitle: string;
  badge: string;
  keywords: string[];
};

const QUICK_JUMPS: QuickJumpOption[] = [
  { id: 'weekly-review', domain: 'today', domainLabel: 'Today', title: 'Start Weekly Review', subtitle: 'Review your week and set your intentions', badge: 'Action', keywords: ['weekly', 'review'] },
  { id: 'backup', domain: 'today', domainLabel: 'Today', title: 'Encrypted Backup & Restore', subtitle: 'Open the full-OS backup and restore dialog', badge: 'Action', keywords: ['backup', 'restore', 'encrypted'] },
  { id: 'toggle-theme', domain: 'today', domainLabel: 'Today', title: 'Toggle Dark / Light Mode', subtitle: 'Switch the appearance of Personal OS', badge: 'Action', keywords: ['theme', 'dark', 'light'] },
  { id: 'capture-spark', domain: 'library', domainLabel: 'Library', title: 'Quick Capture Spark', subtitle: 'Capture a quote or idea', badge: 'Action', keywords: ['spark', 'capture', 'quote'] },
  { id: 'add-task', domain: 'life', domainLabel: 'Life', title: 'Add Life Admin Task', subtitle: 'Create a task for an existing asset', badge: 'Action', keywords: ['task', 'add', 'life admin'] },
  {
    id: 'today',
    domain: 'today',
    domainLabel: 'Today',
    title: 'Today — Daily Rhythm',
    subtitle: 'Daily priorities, schedule, reminders, and habits',
    badge: 'Today',
    keywords: STUDIO_VIEWS.today.keywords,
  },
  {
    id: 'dashboard',
    domain: 'today',
    domainLabel: 'Today',
    title: "Today's Study Plan",
    subtitle: 'Course priorities, review queue, and upcoming exam pacing',
    badge: 'Today',
    keywords: ['today', 'study plan', 'dashboard', 'command center', 'budget', 'exam'],
  },
  {
    id: 'courses',
    domain: 'learn',
    domainLabel: 'Learn',
    title: 'Courses',
    subtitle: STUDIO_VIEWS.courses.subtitle,
    badge: 'Learn',
    keywords: STUDIO_VIEWS.courses.keywords,
  },
  {
    id: 'dojo',
    domain: 'learn',
    domainLabel: 'Learn',
    title: 'Practice Dojo',
    subtitle: STUDIO_VIEWS.dojo.subtitle,
    badge: 'Learn',
    keywords: STUDIO_VIEWS.dojo.keywords,
  },
  {
    id: 'learning',
    domain: 'learn',
    domainLabel: 'Learn',
    title: 'Continuous Learning',
    subtitle: STUDIO_VIEWS.learning.subtitle,
    badge: 'Learn',
    keywords: STUDIO_VIEWS.learning.keywords,
  },
  {
    id: 'Reading & Ideas',
    domain: 'library',
    domainLabel: 'Library',
    title: 'Reading & Ideas',
    subtitle: STUDIO_VIEWS['Reading & Ideas'].subtitle,
    badge: 'Library',
    keywords: STUDIO_VIEWS['Reading & Ideas'].keywords,
  },
  {
    id: 'resources',
    domain: 'library',
    domainLabel: 'Library',
    title: 'Resources',
    subtitle: STUDIO_VIEWS.resources.subtitle,
    badge: 'Library',
    keywords: STUDIO_VIEWS.resources.keywords,
  },
  {
    id: 'Lab',
    domain: 'strategy',
    domainLabel: 'Strategy',
    title: 'Lab',
    subtitle: STUDIO_VIEWS.Lab.subtitle,
    badge: 'Strategy',
    keywords: STUDIO_VIEWS.Lab.keywords,
  },
  {
    id: 'investing',
    domain: 'strategy',
    domainLabel: 'Strategy',
    title: 'Investing',
    subtitle: STUDIO_VIEWS.investing.subtitle,
    badge: 'Strategy',
    keywords: STUDIO_VIEWS.investing.keywords,
  },
  {
    id: 'People',
    domain: 'life',
    domainLabel: 'Life',
    title: 'People',
    subtitle: STUDIO_VIEWS.People.subtitle,
    badge: 'Life',
    keywords: STUDIO_VIEWS.People.keywords,
  },
  {
    id: 'Life Admin',
    domain: 'life',
    domainLabel: 'Life',
    title: 'Life Admin',
    subtitle: STUDIO_VIEWS['Life Admin'].subtitle,
    badge: 'Life',
    keywords: STUDIO_VIEWS['Life Admin'].keywords,
  },
  {
    id: 'fitness',
    domain: 'life',
    domainLabel: 'Life',
    title: 'Fitness',
    subtitle: STUDIO_VIEWS.fitness.subtitle,
    badge: 'Life',
    keywords: STUDIO_VIEWS.fitness.keywords,
  },
  {
    id: 'meditation',
    domain: 'life',
    domainLabel: 'Life',
    title: 'Meditation',
    subtitle: STUDIO_VIEWS.meditation.subtitle,
    badge: 'Life',
    keywords: STUDIO_VIEWS.meditation.keywords,
  },
];

const KIND_META: Record<SearchResultKind, { badge: string; groupLabel: string }> = {
  exam_ref: { badge: 'Formula', groupLabel: 'Formulas & Exam Reference' },
  concept: { badge: 'Concept', groupLabel: 'Concepts' },
  section: { badge: 'Guide', groupLabel: 'Instructional Guides' },
  question: { badge: 'HW/Quiz', groupLabel: 'HW / Quiz Questions' },
  module: { badge: 'Module', groupLabel: 'Modules' },
  learning_task: { badge: 'Learning', groupLabel: 'Continuous Learning' },
  resource: { badge: 'Resource', groupLabel: 'Resources' },
  investing: { badge: 'Investing', groupLabel: 'Investing' },
  workspace: { badge: 'Local', groupLabel: 'Workspaces' },
  fitness_workout: { badge: 'Fitness', groupLabel: 'Fitness Workouts' },
  calendar_event: { badge: 'Schedule', groupLabel: 'Calendar & Schedule' },
};

type SearchResponse = {
  query: string;
  items: SearchResultItem[];
  groups: UniversalGroup[];
};

export type UniversalResult = {
  id: string | number;
  type: string;
  title: string;
  subtitle: string;
  snippet: string;
  pillar: string;
  target: { kind: string; id: string | number; book_id?: number | null; locator_type?: string | null; locator_value?: string | null; course_id?: number; module_id?: number; path_id?: number; section?: string; week?: string; date?: string };
};
type UniversalGroup = { type: string; label: string; items: UniversalResult[] };

type FlatEntry =
  | { entryType: 'quick'; option: QuickJumpOption }
  | { entryType: 'universal'; item: UniversalResult }
  | { entryType: 'result'; item: SearchResultItem };

type GroupedSection = {
  key: string;
  label: string;
  entries: { flatIndex: number; entry: FlatEntry }[];
};

export default function CommandPalette({
  open,
  onClose,
  onQuickJump,
  onSelectResult,
  onSelectUniversal,
}: {
  open: boolean;
  onClose: () => void;
  onQuickJump: (action: QuickJumpAction) => void;
  onSelectResult: (item: SearchResultItem) => void;
  onSelectUniversal: (item: UniversalResult) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [resultQuery, setResultQuery] = useState('');
  const [universalGroups, setUniversalGroups] = useState<UniversalGroup[]>([]);
  const [pillar, setPillar] = useState('All');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setResults([]);
    setResultQuery('');
    setUniversalGroups([]);
    setPillar('All');
    setError('');
    setLoading(false);
    setActiveIndex(0);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      reqSeqRef.current += 1;
      setResults([]);
      setLoading(false);
      setError('');
      setActiveIndex(0);
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(() => {
      api<SearchResponse>(`/search?q=${encodeURIComponent(trimmed)}&limit=24`)
        .then((res) => {
          if (reqSeqRef.current !== seq) return;
          setResults(res.items || []);
          setUniversalGroups(res.groups || []);
          setResultQuery(trimmed);
          setActiveIndex(0);
        })
        .catch((err) => {
          if (reqSeqRef.current !== seq) return;
          setError(err instanceof Error ? err.message : String(err));
          setResults([]);
        })
        .finally(() => {
          if (reqSeqRef.current === seq) {
            setLoading(false);
          }
        });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [open, query]);

  const { groups, flatEntries } = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      const builtFlat: FlatEntry[] = [];
      const builtGroups: GroupedSection[] = [];
      for (const domain of STUDIO_DOMAINS) {
        if (pillar !== 'All' && domain.label !== pillar) continue;
        const domainJumps = QUICK_JUMPS.filter((option) => option.domain === domain.id);
        if (!domainJumps.length) continue;
        builtGroups.push({
          key: `domain-${domain.id}`,
          label: domain.label,
          entries: domainJumps.map((option) => {
            const entry: FlatEntry = { entryType: 'quick', option };
            return { flatIndex: builtFlat.push(entry) - 1, entry };
          }),
        });
      }
      for (const group of resultQuery === '' ? universalGroups : []) {
        if (group.type === 'action') continue;
        const entries = group.items.filter(item => pillar === 'All' || item.pillar === pillar).map(item => {
          const entry: FlatEntry = { entryType: 'universal', item };
          return { flatIndex: builtFlat.push(entry) - 1, entry };
        });
        if (entries.length) builtGroups.push({ key: `recent-${group.type}`, label: `Recent ${group.label}`, entries });
      }
      return { groups: builtGroups, flatEntries: builtFlat };
    }

    // Group by kind in order of highest-ranked hit so overall #1 match is always index 0
    const kindOrder: SearchResultKind[] = [];
    const byKind = new Map<SearchResultKind, SearchResultItem[]>();
    for (const item of resultQuery === trimmed ? results : []) {
      if (!byKind.has(item.kind)) {
        kindOrder.push(item.kind);
        byKind.set(item.kind, []);
      }
      byKind.get(item.kind)!.push(item);
    }

    const builtFlat: FlatEntry[] = [];
    const builtGroups: GroupedSection[] = [];
    if (resultQuery === trimmed) {
      for (const group of universalGroups) {
        const entries = group.items.filter(item => pillar === 'All' || item.pillar === pillar).map((item) => {
          const entry: FlatEntry = { entryType: 'universal', item };
          return { flatIndex: builtFlat.push(entry) - 1, entry };
        });
        if (entries.length) builtGroups.push({ key: `universal-${group.type}`, label: group.label, entries });
      }
    }
    for (const kind of kindOrder) {
      if (!['exam_ref', 'section', 'question', 'calendar_event'].includes(kind) || (pillar !== 'All' && (pillar !== 'Learn' || kind === 'calendar_event'))) continue;
      const list = byKind.get(kind) || [];
      const groupEntries: { flatIndex: number; entry: FlatEntry }[] = [];
      for (const item of list) {
        const entry: FlatEntry = { entryType: 'result', item };
        const flatIndex = builtFlat.length;
        builtFlat.push(entry);
        groupEntries.push({ flatIndex, entry });
      }
      builtGroups.push({
        key: kind,
        label: KIND_META[kind].groupLabel,
        entries: groupEntries,
      });
    }
    const needle = trimmed.toLowerCase();
    const jumps = QUICK_JUMPS.filter(
      (option) => (pillar === 'All' || option.domainLabel === pillar) && (
        option.title.toLowerCase().includes(needle) ||
        option.domainLabel.toLowerCase().includes(needle) ||
        option.subtitle.toLowerCase().includes(needle) ||
        option.keywords.some((kw) => kw.toLowerCase().includes(needle))),
    );
    if (jumps.length) {
      builtGroups.push({
        key: 'quick-jumps',
        label: 'Views & domains',
        entries: jumps.map((option) => {
          const entry: FlatEntry = { entryType: 'quick', option };
          return { flatIndex: builtFlat.push(entry) - 1, entry };
        }),
      });
    }
    return { groups: builtGroups, flatEntries: builtFlat };
  }, [query, results, resultQuery, universalGroups, pillar]);

  useEffect(() => {
    if (!open) return;
    if (activeIndex >= flatEntries.length && flatEntries.length > 0) {
      setActiveIndex(0);
    }
  }, [open, activeIndex, flatEntries.length]);

  useEffect(() => {
    if (!open) return;
    const el = optionRefs.current[activeIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  if (!open) return null;

  function executeEntry(entry: FlatEntry) {
    onClose();
    if (entry.entryType === 'quick') {
      onQuickJump(entry.option.id);
    } else if (entry.entryType === 'universal') {
      onSelectUniversal(entry.item);
    } else {
      onSelectResult(entry.item);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (flatEntries.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatEntries.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (flatEntries.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatEntries.length) % flatEntries.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const current = flatEntries[activeIndex];
      if (current) {
        executeEntry(current);
      }
    }
  }

  return (
    <div
      className="command-palette-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="command-palette-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Global search"
        onKeyDown={handleKeyDown}
      >
        <div className="command-palette-input-row">
          <span className="command-palette-icon" aria-hidden="true">
            ⌕
          </span>
          <input
            ref={inputRef}
            type="search"
            className="command-palette-input"
            aria-label="Search formulas, concepts, guides, questions, modules, learning, books, resources, workouts, or views"
            placeholder="Search formulas, concepts, guides, books, resources, workouts, or views…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="command-palette-clear"
              aria-label="Clear search"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
            >
              Clear
            </button>
          )}
          <kbd className="command-palette-esc" onClick={onClose} title="Close (Esc)">
            Esc
          </kbd>
        </div>

        <div className="command-palette-filters" aria-label="Filter search by pillar">
          {['All', 'Library', 'Learn', 'Strategy', 'Life'].map(value => (
            <button key={value} type="button" aria-pressed={pillar === value} onClick={() => { setPillar(value); setActiveIndex(0); }}>{value}</button>
          ))}
        </div>

        <div className="command-palette-body" role="listbox" aria-label="Search results">
          {error && <p className="error command-palette-status">{error}</p>}
          {loading && query.trim() && (
            <p className="muted command-palette-status">Searching across your studio…</p>
          )}
          {!loading && !error && query.trim() && flatEntries.length === 0 && (
            <p className="muted command-palette-status">
              No matches for “{query.trim()}”. Try a formula name, concept, book, resource, workout, or view.
            </p>
          )}

          {groups.map((group) => (
            <div key={group.key} className="command-palette-group">
              <div className="command-palette-group-label">{group.label}</div>
              {group.entries.map(({ flatIndex, entry }) => {
                const isActive = flatIndex === activeIndex;
                if (entry.entryType === 'quick') {
                  return (
                    <button
                      key={`quick-${entry.option.id}`}
                      ref={(el) => {
                        optionRefs.current[flatIndex] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-jump-id={entry.option.id}
                      data-jump-domain={entry.option.domain}
                      className={`command-palette-item${isActive ? ' is-active' : ''}`}
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      onClick={() => executeEntry(entry)}
                    >
                      <div className="command-palette-item-top">
                        <span className={`cmd-badge kind-quick kind-domain-${entry.option.domain}`}>
                          {entry.option.badge}
                        </span>
                        <span className="command-palette-title">{entry.option.title}</span>
                      </div>
                      <div className="command-palette-subtitle">{entry.option.subtitle}</div>
                    </button>
                  );
                }

                if (entry.entryType === 'universal') {
                  const { item } = entry;
                  const legacyKind = item.type === 'workout' ? 'fitness_workout' : ['concept', 'learning_task'].includes(item.target.kind) ? item.target.kind : item.type;
                  return <button key={`${item.type}-${item.id}-${item.target.kind}`} ref={(el) => { optionRefs.current[flatIndex] = el; }} type="button" role="option" aria-selected={isActive} data-result-kind={legacyKind} data-result-id={item.id} className={`command-palette-item${isActive ? ' is-active' : ''}`} onMouseEnter={() => setActiveIndex(flatIndex)} onClick={() => executeEntry(entry)}>
                    <div className="command-palette-item-top"><span className="cmd-badge kind-quick">{item.pillar}</span><span className="command-palette-title">{item.title}</span><span className="command-palette-subtitle-inline">{item.subtitle}</span></div>
                    {item.snippet && <div className="command-palette-snippet">{item.snippet}</div>}
                  </button>;
                }

                const { item } = entry;
                const meta = KIND_META[item.kind];
                return (
                  <button
                    key={`${item.kind}-${item.id}`}
                    ref={(el) => {
                      optionRefs.current[flatIndex] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-result-kind={item.kind}
                    data-result-id={item.id}
                    className={`command-palette-item${isActive ? ' is-active' : ''}`}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => executeEntry(entry)}
                  >
                    <div className="command-palette-item-top">
                      <span className={`cmd-badge kind-${item.kind}`}>{meta.badge}</span>
                      <span className="command-palette-title">{item.title}</span>
                      <span className="command-palette-subtitle-inline">{item.subtitle}</span>
                    </div>
                    {item.snippet && (
                      <div className="command-palette-snippet">
                        {item.kind === 'exam_ref' ? (
                          <MathText>{item.snippet}</MathText>
                        ) : (
                          item.snippet
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <div className="command-palette-footer">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> Navigate
          </span>
          <span>
            <kbd>Enter</kbd> Open
          </span>
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </div>
      </div>
    </div>
  );
}
