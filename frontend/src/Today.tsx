import React, { useEffect, useState } from 'react';
import { api, ConfirmDeleteButton } from './academicShared';
import TodayCalendarCard from './TodayCalendarCard';
import { MorningReadiness } from './GarminRecovery';
import type { RecoveryDay } from './GarminRecovery';

export type DailyDomain = 'meditation' | 'learning' | 'coursework' | 'dojo' | 'fitness';

export type DailyItem = {
  routine_id: number;
  title: string;
  domain: DailyDomain | null;
  status: 'pending' | 'done' | 'skipped';
  position?: number;
};

export type MeditationSummary = {
  streak: number;
  month_sessions: number;
  last_seconds: number;
  suggested_minutes: number;
};

export type CourseworkSummary = {
  open_review_tasks: number;
  open_p0_tasks: number;
  active_course_id: number | null;
  active_course_name: string | null;
  active_module_id: number | null;
  active_module_name: string | null;
  active_section_id: number | null;
};

export type DojoSummary = {
  due_count: number;
  overdue_count: number;
  next_exam_title: string | null;
  next_exam_days: number | null;
  micro_spar_course_id: number | null;
  micro_spar_module_ids: number[];
  micro_spar_quota: number;
};

export type LearningSummary = {
  active_path_id: number | null;
  active_path_title: string | null;
  next_task_id: number | null;
  next_task_title: string | null;
  next_task_kind: string | null;
  playback_seconds: number;
  resume: string;
  today_minutes: number;
  daily_minutes: number;
};

export type FitnessSummary = {
  sessions_this_week: number;
  active_days_this_week: number;
  run_miles_this_week: number | null;
  strength_sessions_this_week: number;
  logged_today: boolean;
  last_workout_title: string | null;
  last_workout_date: string | null;
  next_race_title: string | null;
  next_race_days: number | null;
  weekly_run_miles_target: number | null;
  weekly_strength_sessions_target: number | null;
};

export type RecentDaySummary = {
  day: string;
  done: number;
  total: number;
  skipped: number;
};

export type TodaySummary = {
  day: string;
  timezone: string;
  items: DailyItem[];
  reflection: string;
  meditation: MeditationSummary;
  coursework: CourseworkSummary;
  dojo: DojoSummary;
  learning: LearningSummary;
  fitness?: FitnessSummary;
  recovery?: RecoveryDay | null;
  recent_days: RecentDaySummary[];
};

type Routine = {
  id: number;
  title: string;
  domain: DailyDomain | null;
  weekdays: string;
  enabled: number;
};

type HistoryRow = {
  day: string;
  total: number;
  done: number;
  skipped: number;
  reflection: string;
};

const FALLBACK_DESCRIPTIONS: Record<DailyDomain, string> = {
  meditation: 'Make space for stillness.',
  learning: 'Take another step in your own learning journey.',
  coursework: 'Build understanding, one concept at a time.',
  dojo: 'Keep what you have learned fresh.',
  fitness: 'Build enduring strength and aerobic fitness.',
};

const SYMBOLS: Record<DailyDomain, string> = {
  meditation: '◎',
  learning: '✦',
  coursework: '▤',
  dojo: '◈',
  fitness: '▲',
};

const REFLECTION_PROMPTS = [
  'What would you like to remember about today?',
  'What felt clearest or most rewarding today?',
  'Which small moment gave you energy today?',
  'What is one idea you understand better than yesterday?',
  'Where did you feel most present today?',
  'What can you set down gently before tomorrow?',
  'What deserves a quiet thank-you from today?',
];

const WEEKDAY_INITIALS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const WEEKDAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

function formatPlaybackClock(seconds: number): string {
  if (seconds <= 0) return '';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function getReflectionPrompt(isoDay: string): string {
  const parts = isoDay.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return REFLECTION_PROMPTS[0];
  }
  const daySeed = parts[0] * 366 + parts[1] * 31 + parts[2];
  return REFLECTION_PROMPTS[daySeed % REFLECTION_PROMPTS.length];
}

function shortWeekday(isoDay: string): string {
  const d = new Date(`${isoDay}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { weekday: 'narrow' });
}

function shortDate(isoDay: string): string {
  const d = new Date(`${isoDay}T12:00:00`);
  if (Number.isNaN(d.getTime())) return isoDay;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatDomainContext(domain: DailyDomain, summary: TodaySummary): string {
  if (domain === 'meditation') {
    const m = summary.meditation;
    const parts: string[] = [];
    if (m.streak > 0) {
      parts.push(`${m.streak}-day streak`);
    } else if (m.month_sessions > 0) {
      parts.push(`${m.month_sessions} ${m.month_sessions === 1 ? 'session' : 'sessions'} this month`);
    }
    parts.push(`${m.suggested_minutes} min ready`);
    return parts.join(' · ');
  }

  if (domain === 'coursework') {
    const cw = summary.coursework;
    if (!cw.active_course_id) return 'No active course. Start or reopen one in Courses.';
    const parts: string[] = [];
    if (cw.open_review_tasks > 0) {
      parts.push(
        `${cw.open_review_tasks} review ${cw.open_review_tasks === 1 ? 'task' : 'tasks'}`,
      );
    }
    if (cw.active_course_name && cw.active_module_name) {
      parts.push(`${cw.active_course_name} · ${cw.active_module_name}`);
    } else if (cw.active_course_name) {
      parts.push(cw.active_course_name);
    }
    return parts.length > 0 ? parts.join(' · ') : FALLBACK_DESCRIPTIONS.coursework;
  }

  if (domain === 'dojo') {
    if (!summary.coursework.active_course_id) return 'No active Dojo queue';
    const dj = summary.dojo;
    const parts: string[] = [];
    if (dj.overdue_count > 0) {
      parts.push(`${dj.overdue_count} overdue`);
    } else if (dj.due_count > 0) {
      parts.push(`${dj.due_count} due`);
    }
    if (dj.next_exam_title && dj.next_exam_days !== null) {
      if (dj.next_exam_days <= 0) {
        parts.push(`${dj.next_exam_title} today`);
      } else if (dj.next_exam_days === 1) {
        parts.push(`1 day to ${dj.next_exam_title}`);
      } else {
        parts.push(`${dj.next_exam_days} days to ${dj.next_exam_title}`);
      }
    }
    return parts.length > 0 ? parts.join(' · ') : FALLBACK_DESCRIPTIONS.dojo;
  }

  if (domain === 'fitness') {
    const ft = summary.fitness;
    if (!ft) return FALLBACK_DESCRIPTIONS.fitness;
    const parts: string[] = [];
    if (ft.logged_today && ft.last_workout_title && ft.last_workout_date === summary.day) {
      parts.push(`Logged today: ${ft.last_workout_title}`);
    }
    if (ft.sessions_this_week > 0) {
      parts.push(
        `${ft.sessions_this_week} ${ft.sessions_this_week === 1 ? 'session' : 'sessions'} this week`,
      );
    }
    if (ft.run_miles_this_week !== null) {
      const mi = Number(ft.run_miles_this_week.toFixed(1));
      parts.push(
        ft.weekly_run_miles_target !== null
          ? `${mi}/${Number(ft.weekly_run_miles_target.toFixed(1))} mi`
          : `${mi} mi`,
      );
    }
    if (ft.next_race_title && ft.next_race_days !== null) {
      parts.push(
        ft.next_race_days <= 0
          ? `Next race: ${ft.next_race_title} today`
          : `Next race: ${ft.next_race_title} in ${ft.next_race_days}d`,
      );
    } else if (ft.last_workout_title && parts.length === 0) {
      parts.push(`Last: ${ft.last_workout_title}`);
    }
    return parts.length > 0 ? parts.join(' · ') : FALLBACK_DESCRIPTIONS.fitness;
  }

  // learning
  const lr = summary.learning;
  if (lr.next_task_title) {
    const resumeHint =
      lr.playback_seconds > 0
        ? ` (resume ${formatPlaybackClock(lr.playback_seconds)})`
        : lr.resume
          ? ` (${lr.resume})`
          : '';
    return `Up next: ${lr.next_task_title}${resumeHint} · ${lr.today_minutes}/${lr.daily_minutes} min today`;
  }
  if (lr.active_path_title) {
    return `${lr.active_path_title} · ${lr.today_minutes}/${lr.daily_minutes} min today`;
  }
  return FALLBACK_DESCRIPTIONS.learning;
}

function getDomainCtaLabel(domain: DailyDomain, summary: TodaySummary): string {
  if (domain === 'meditation') return 'Begin →';
  if ((domain === 'dojo' || domain === 'coursework') && !summary.coursework.active_course_id)
    return 'Open Courses →';
  if (domain === 'coursework') return 'Open →';
  if (domain === 'dojo') {
    return summary.dojo.micro_spar_course_id && summary.dojo.micro_spar_quota > 0
      ? 'Quick Practice →'
      : 'Open →';
  }
  if (domain === 'fitness') {
    return 'Open Fitness →';
  }
  const hasResume = summary.learning.playback_seconds > 0 || Boolean(summary.learning.resume);
  return hasResume ? 'Resume →' : 'Continue →';
}

export type TodayProps = {
  visible: boolean;
  revision?: number;
  onOpenDomain: (domain: DailyDomain, summary: TodaySummary) => void;
  onOpenRecovery: () => void;
};

export default function Today({ visible, revision = 0, onOpenDomain, onOpenRecovery }: TodayProps) {
  const [summary, setSummary] = useState<TodaySummary | null>(null);
  const [reflection, setReflection] = useState('');
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [savedReflection, setSavedReflection] = useState(false);

  const loadSummary = async (): Promise<TodaySummary> => {
    const v = await api<TodaySummary>('/life/today-summary');
    setSummary(v);
    return v;
  };

  useEffect(() => {
    if (!visible) return;
    let active = true;
    let previousDay = '';

    const refresh = async () => {
      try {
        const v = await api<TodaySummary>('/life/today-summary');
        if (!active) return;
        setSummary(v);
        if (previousDay !== v.day) {
          setReflection(v.reflection);
          setSavedReflection(false);
          previousDay = v.day;
        }
      } catch (e) {
        if (active) setError(String(e));
      }
    };

    void refresh();
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [visible, revision]);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const updateItemStatus = (item: DailyItem, nextStatus: DailyItem['status']) => {
    if (!summary) return;
    void runAction(async () => {
      await api(`/life/today/${item.routine_id}`, 'PUT', {
        day: summary.day,
        status: nextStatus,
      });
      await loadSummary();
    });
  };

  const saveRoutine = async (r: Routine) => {
    await api(`/life/routines/${r.id}`, 'PUT', {
      title: r.title,
      weekdays: [...r.weekdays].map(Number),
      enabled: Boolean(r.enabled),
    });
    setRoutines(await api<Routine[]>('/life/routines'));
  };

  const deleteCustomRoutine = async (rid: number) => {
    await api(`/life/routines/${rid}`, 'DELETE');
    const [updatedRoutines, updatedSummary] = await Promise.all([
      api<Routine[]>('/life/routines'),
      api<TodaySummary>('/life/today-summary'),
    ]);
    setRoutines(updatedRoutines);
    setSummary(updatedSummary);
  };

  const moveRoutine = async (index: number, delta: number) => {
    const ids = routines.map((x) => x.id);
    [ids[index], ids[index + delta]] = [ids[index + delta], ids[index]];
    await api('/life/routine-order', 'PUT', { ids });
    setRoutines(await api<Routine[]>('/life/routines'));
  };

  const pending = summary?.items.filter((i) => i.status === 'pending') || [];
  const nextItem = pending.find((item) =>
    summary?.coursework.active_course_id || (item.domain !== 'coursework' && item.domain !== 'dojo')
  );
  const doneCount = summary?.items.filter((i) => i.status === 'done').length || 0;
  const skippedCount = summary?.items.filter((i) => i.status === 'skipped').length || 0;
  const dateLabel = summary
    ? new Date(`${summary.day}T12:00:00`).toLocaleDateString(undefined, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      })
    : 'Today';
  const reflectionPrompt = summary ? getReflectionPrompt(summary.day) : REFLECTION_PROMPTS[0];

  return (
    <div className="today-workspace">
      {summary?.recovery && <MorningReadiness day={summary.recovery} onOpen={onOpenRecovery} onSynced={() => { void loadSummary(); }} />}
      <section className="today-hero">
        <div>
          <span className="eyebrow">{dateLabel}</span>
          <h1>Make today meaningful.</h1>
          <p>A little progress, every day. Choose what feels right for today.</p>
        </div>
        <svg viewBox="0 0 320 125" aria-hidden="true">
          <circle cx="245" cy="37" r="28" fill="#d8bd83" />
          <path d="M0 107 Q70 15 150 83 T320 65 V125 H0Z" fill="#b5c5ad" />
          <path d="M0 113 Q65 60 150 95 T320 85 V125 H0Z" fill="#88a18a" />
          <path d="M0 125 Q70 95 150 114 T320 108 V125Z" fill="#587965" />
        </svg>
      </section>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {!summary ? (
        <p className="muted">Loading your day…</p>
      ) : (
        <>
          <TodayCalendarCard visible={visible} revision={revision} />

          <div className="today-heading">
            <div>
              <h2>Today's rhythm</h2>
              <span className="muted">
                {doneCount} completed · {skippedCount} skipped
              </span>
            </div>

            {summary.recent_days.length > 0 && (
              <div className="today-rhythm-strip" aria-label="Last 7 days rhythm">
                {summary.recent_days.map((d) => {
                  const isToday = d.day === summary.day;
                  const ratio = d.total > 0 ? d.done / d.total : 0;
                  const level =
                    d.done === 0
                      ? 'empty'
                      : ratio >= 0.75
                        ? 'full'
                        : ratio >= 0.4
                          ? 'mid'
                          : 'light';
                  const tooltip = `${shortDate(d.day)} · ${d.done}/${d.total} completed${
                    d.skipped ? ` · ${d.skipped} skipped` : ''
                  }`;
                  return (
                    <div
                      key={d.day}
                      className={`today-rhythm-day${isToday ? ' is-today' : ''}`}
                      title={tooltip}
                    >
                      <span className={`today-rhythm-dot level-${level}`} aria-hidden="true" />
                      <small>{shortWeekday(d.day)}</small>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {nextItem && (
            <section className="panel today-next">
              <div>
                <span className="eyebrow">SUGGESTED NEXT STEP</span>
                <h2>{nextItem.title}</h2>
                <p className="muted today-next-context">
                  {nextItem.domain
                    ? formatDomainContext(nextItem.domain, summary)
                    : 'Your personal routine.'}
                </p>
              </div>
              {nextItem.domain ? (
                <button
                  disabled={busy}
                  onClick={() => onOpenDomain(nextItem.domain!, summary)}
                >
                  {getDomainCtaLabel(nextItem.domain, summary)}
                </button>
              ) : (
                <button disabled={busy} onClick={() => updateItemStatus(nextItem, 'done')}>
                  Mark complete
                </button>
              )}
            </section>
          )}

          <div className="today-list">
            {summary.items.map((item) => {
              const contextLine = item.domain
                ? formatDomainContext(item.domain, summary)
                : 'Your personal routine.';
              const ctaLabel = item.domain ? getDomainCtaLabel(item.domain, summary) : null;
              return (
                <article
                  className={`panel today-item ${item.status}`}
                  key={item.routine_id}
                  data-domain={item.domain || 'custom'}
                >
                  <span className={`today-symbol ${item.domain || 'custom'}`} aria-hidden="true">
                    {item.domain ? SYMBOLS[item.domain] : '◇'}
                  </span>
                  <div className="today-item-copy">
                    <h3>{item.title}</h3>
                    <p className="muted">{contextLine}</p>
                  </div>
                  {item.status === 'pending' ? (
                    <div className="today-actions">
                      {item.domain && ctaLabel && (
                        <button
                          disabled={busy}
                          onClick={() => onOpenDomain(item.domain!, summary)}
                        >
                          {ctaLabel}
                        </button>
                      )}
                      <button
                        className="secondary"
                        disabled={busy}
                        onClick={() => updateItemStatus(item, 'done')}
                      >
                        Complete
                      </button>
                      <button
                        className="reader-quiet"
                        disabled={busy}
                        onClick={() => updateItemStatus(item, 'skipped')}
                      >
                        Skip today
                      </button>
                    </div>
                  ) : (
                    <div className="today-actions">
                      <span className="today-status-label">
                        {item.status === 'done' ? '✓ Complete' : 'Skipped today'}
                      </span>
                      {item.domain && (
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() => onOpenDomain(item.domain!, summary)}
                        >
                          Open →
                        </button>
                      )}
                      <button
                        className="reader-quiet"
                        disabled={busy}
                        onClick={() => updateItemStatus(item, 'pending')}
                      >
                        Undo
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          {pending.length === 0 && (
            <section className="today-close">
              <h2>Your day has room to breathe.</h2>
              <p>You've made your choices for today. Tomorrow is a fresh opportunity.</p>
            </section>
          )}

          <details className="panel">
            <summary>Evening reflection (optional)</summary>
            <label>
              {reflectionPrompt}
              <textarea
                rows={3}
                value={reflection}
                onChange={(e) => {
                  setReflection(e.target.value);
                  setSavedReflection(false);
                }}
              />
            </label>
            <div className="action-row">
              <button
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    await api('/life/reflection', 'PUT', {
                      day: summary.day,
                      text: reflection,
                    });
                    setSavedReflection(true);
                  })
                }
              >
                Save reflection
              </button>
              {savedReflection && <span role="status">Saved</span>}
            </div>
          </details>

          <details
            className="panel"
            onToggle={(e) => {
              if (e.currentTarget.open) {
                api<Routine[]>('/life/routines')
                  .then(setRoutines)
                  .catch((err) => setError(err instanceof Error ? err.message : String(err)));
              }
            }}
          >
            <summary>Customize your rhythm</summary>
            <p className="muted">
              Changes apply to future daily checklists; today's choices are preserved.
            </p>
            {routines.map((r, i) => (
              <div className="routine-editor" key={r.id}>
                <div className="routine-editor-top">
                  <input
                    aria-label="Routine title"
                    value={r.title}
                    onChange={(e) =>
                      setRoutines((old) =>
                        old.map((x) => (x.id === r.id ? { ...x, title: e.target.value } : x)),
                      )
                    }
                  />
                  <label className="tutor-consent">
                    <input
                      type="checkbox"
                      checked={Boolean(r.enabled)}
                      onChange={(e) =>
                        setRoutines((old) =>
                          old.map((x) =>
                            x.id === r.id ? { ...x, enabled: Number(e.target.checked) } : x,
                          ),
                        )
                      }
                    />{' '}
                    Enabled
                  </label>
                  {r.domain && <span className="pill neutral">Built-in</span>}
                </div>

                <div className="routine-weekdays">
                  {WEEKDAY_INITIALS.map((label, j) => {
                    const active = r.weekdays.includes(String(j));
                    return (
                      <button
                        type="button"
                        key={j}
                        aria-label={WEEKDAY_NAMES[j]}
                        aria-pressed={active}
                        className={active ? '' : 'secondary'}
                        onClick={() =>
                          setRoutines((old) =>
                            old.map((x) =>
                              x.id === r.id
                                ? {
                                    ...x,
                                    weekdays: x.weekdays.includes(String(j))
                                      ? x.weekdays.replace(String(j), '')
                                      : x.weekdays + String(j),
                                  }
                                : x,
                            ),
                          )
                        }
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="action-row">
                  <button disabled={busy} onClick={() => void runAction(() => saveRoutine(r))}>
                    Save
                  </button>
                  {[-1, 1].map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      className="secondary"
                      aria-label={delta < 0 ? `Move ${r.title} up` : `Move ${r.title} down`}
                      disabled={busy || i + delta < 0 || i + delta >= routines.length}
                      onClick={() => void runAction(() => moveRoutine(i, delta))}
                    >
                      {delta < 0 ? '↑' : '↓'}
                    </button>
                  ))}
                  {r.domain === null && (
                    <ConfirmDeleteButton
                      label="Delete"
                      confirmLabel="Confirm delete"
                      disabled={busy}
                      onConfirm={() => void runAction(() => deleteCustomRoutine(r.id))}
                    />
                  )}
                </div>
              </div>
            ))}

            <form
              className="routine-add-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newTitle.trim()) return;
                void runAction(async () => {
                  await api('/life/routines', 'POST', { title: newTitle.trim() });
                  setNewTitle('');
                  setRoutines(await api<Routine[]>('/life/routines'));
                });
              }}
            >
              <input
                placeholder="Add a personal routine"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <button disabled={busy || !newTitle.trim()}>Add routine</button>
            </form>
          </details>

          <details
            className="panel"
            onToggle={(e) => {
              if (e.currentTarget.open) {
                api<HistoryRow[]>('/life/history')
                  .then(setHistory)
                  .catch((err) => setError(err instanceof Error ? err.message : String(err)));
              }
            }}
          >
            <summary>Previous days</summary>
            {history.length === 0 ? (
              <p className="muted">No previous days recorded yet.</p>
            ) : (
              history.map((h) => (
                <div className="entry" key={h.day}>
                  <strong>{h.day}</strong>
                  <p>
                    {h.done} completed · {h.skipped} skipped · {Math.max(0, h.total - h.done - h.skipped)} open
                  </p>
                  {h.reflection && <p>{h.reflection}</p>}
                </div>
              ))
            )}
          </details>
        </>
      )}
    </div>
  );
}
