import React, { useEffect, useState } from 'react';
import { api } from './academicShared';
import './weeklyReview.css';

type Pillar = 'Learn' | 'Library' | 'Strategy' | 'Life' | 'General';
type Priority = { id: string; text: string; pillar: Pillar; done: boolean };
type Review = { week_start: string; week_end: string; status: 'draft' | 'completed'; wins: string; lessons: string; adjustments: string; top_priorities: Priority[]; snapshot: Signals | null };
type Signals = {
  fitness: { workouts: number; strength: number; cardio: number; rest_days: number; zone_seconds: number[] | null; meditation_sessions: number; meditation_minutes: number; recovery?: { avg_sleep_hours: number | null; avg_sleep_score: number | null; avg_body_battery_wake: number | null; days_logged: number } };
  learning: { courses: { id: number; name: string }[]; dojo: { due_count: number }; progressed: { id: number; title: string; done: boolean }[]; active_books: { id: number; title: string; current_page: number; total_pages: number; progress_pct: number | null }[] };
  resources: { inbox: number; new_sparks: number };
  people: { overdue_followups: { id: number; name: string }[]; birthdays: { id: number; name: string; date: string }[] };
  life_admin: { tasks: { id: number; title: string; due: string }[]; overdue_count: number };
  strategy: { lab: { id: number; title: string; message: string }[]; investing_decisions: { id: number; title: string }[]; investing_theme_reviews: { id: number; name: string }[]; pending_events: number };
};
type Current = { week_start: string; week_end: string; review: Review | null; signals: Signals; nudge: { should_nudge: boolean; week_start: string | null; week_end: string | null } };
type Destination = 'fitness' | 'meditation' | 'courses' | 'learning' | 'resources' | 'Reading & Ideas' | 'People' | 'Life Admin' | 'Lab' | 'investing';
const range = (a: string, b: string) => `${new Date(`${a}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${new Date(`${b}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
let nextPriority = 0;
const emptyPriority = (): Priority => ({ id: globalThis.crypto?.randomUUID?.() || `priority-${Date.now()}-${++nextPriority}`, text: '', pillar: 'General', done: false });

function Pulse({ signals: s, open }: { signals: Signals; open: (target: Destination) => void }) {
  return <div className="weekly-grid">
    <article className="weekly-card"><h3>Fitness &amp; Meditation</h3><p>{s.fitness.workouts} workouts · {s.fitness.strength} strength · {s.fitness.cardio} cardio · {s.fitness.rest_days} rest days</p><p>{s.fitness.meditation_sessions} meditation sessions · {s.fitness.meditation_minutes} min</p>{s.fitness.recovery?.days_logged ? <p>Avg sleep {s.fitness.recovery.avg_sleep_hours == null ? '—' : `${s.fitness.recovery.avg_sleep_hours.toFixed(1)}h`} · Morning Body Battery {s.fitness.recovery.avg_body_battery_wake == null ? '—' : Math.round(s.fitness.recovery.avg_body_battery_wake)}</p> : null}<p>Heart rate zones: {s.fitness.zone_seconds ? s.fitness.zone_seconds.map((n, i) => `Z${i + 1} ${Math.round(n / 60)}m`).join(' · ') : 'No measured zones'}</p><button className="reader-quiet" onClick={() => open('fitness')}>Fitness →</button><button className="reader-quiet" onClick={() => open('meditation')}>Meditation →</button></article>
    <article className="weekly-card"><h3>Learn &amp; Library</h3><p>{s.learning.courses.length} active courses · {s.learning.dojo.due_count} Dojo reviews due</p><p>{s.learning.progressed.length} learning items progressed · {s.learning.active_books.length} active books</p>{s.learning.active_books.map(b => <p key={b.id}>{b.title} · {b.progress_pct !== null ? `${Math.round(b.progress_pct)}%` : `${b.current_page}/${b.total_pages} pages`}</p>)}<p>{s.resources.inbox} Resources inbox · {s.resources.new_sparks} new Sparks</p><button className="reader-quiet" onClick={() => open('courses')}>Courses →</button><button className="reader-quiet" onClick={() => open('learning')}>Learning →</button><button className="reader-quiet" onClick={() => open('resources')}>Resources →</button><button className="reader-quiet" onClick={() => open('Reading & Ideas')}>Library →</button></article>
    <article className="weekly-card"><h3>People &amp; Life Admin</h3><p>{s.people.overdue_followups.length} overdue follow-ups · {s.people.birthdays.length} birthdays in 14 days</p>{s.people.overdue_followups.map(p => <p key={`f${p.id}`}>{p.name} · catch up</p>)}{s.people.birthdays.map(p => <p key={`b${p.id}`}>{p.name} · birthday {p.date}</p>)}<p>{s.life_admin.tasks.length} tasks due or overdue · {s.life_admin.overdue_count} overdue</p>{s.life_admin.tasks.map(t => <p key={t.id}>{t.title} · {t.due}</p>)}<button className="reader-quiet" onClick={() => open('People')}>People →</button><button className="reader-quiet" onClick={() => open('Life Admin')}>Life Admin →</button></article>
    <article className="weekly-card"><h3>Strategy: Lab &amp; Investing</h3><p>{s.strategy.lab.length} Lab check-ins · {s.strategy.investing_decisions.length} investing decisions · {s.strategy.investing_theme_reviews.length} theme reviews · {s.strategy.pending_events} staged events</p>{s.strategy.lab.map((l, i) => <p key={`${l.id}-${i}`}>{l.title} · {l.message}</p>)}{s.strategy.investing_decisions.map(d => <p key={d.id}>{d.title}</p>)}<button className="reader-quiet" onClick={() => open('Lab')}>Lab →</button><button className="reader-quiet" onClick={() => open('investing')}>Investing →</button></article>
  </div>;
}

export function TodayWeekly({ visible, revision, onStart }: { visible: boolean; revision: number; onStart: (week?: string) => void }) {
  const [current, setCurrent] = useState<Current | null>(null);
  const [priorityReview, setPriorityReview] = useState<Review | null>(null);
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem('weekly-review-dismissed') || '');
  const [error, setError] = useState('');
  const [toggling, setToggling] = useState(false);
  const load = async () => {
    const [c, h] = await Promise.all([api<Current>('/weekly-review/current'), api<Review[]>('/weekly-review/history?limit=100')]);
    setCurrent(c);
    const previous = new Date(`${c.week_start}T00:00:00Z`); previous.setUTCDate(previous.getUTCDate() - 7);
    const previousWeek = previous.toISOString().slice(0, 10);
    setPriorityReview(c.review?.top_priorities.length ? c.review : h.find(r => r.status === 'completed' && r.week_start === previousWeek && r.top_priorities.length > 0) || null);
  };
  useEffect(() => { if (visible) void load().catch(e => setError(String(e))); }, [visible, revision]);
  const toggle = async (id: string) => {
    if (!priorityReview) return;
    const before = priorityReview;
    setToggling(true);
    setPriorityReview({ ...before, top_priorities: before.top_priorities.map(p => p.id === id ? { ...p, done: !p.done } : p) });
    try { setPriorityReview(await api<Review>(`/weekly-review/${before.week_start}/priorities/${encodeURIComponent(id)}`, 'PATCH')); } catch (e) { setPriorityReview(before); setError(String(e)); } finally { setToggling(false); }
  };
  return <div className="weekly-today">
    {error && <p className="error" role="alert">{error}</p>}
    {current?.nudge.should_nudge && current.nudge.week_start && current.nudge.week_end && dismissed !== current.nudge.week_start && <div className="weekly-banner"><span>Weekly Review ready for {range(current.nudge.week_start, current.nudge.week_end)} · ~10 min</span><button onClick={() => onStart(current.nudge.week_start || undefined)}>Start Review</button><button className="reader-quiet" aria-label="Dismiss weekly review reminder" onClick={() => { const key = current.nudge.week_start || ''; sessionStorage.setItem('weekly-review-dismissed', key); setDismissed(key); }}>×</button></div>}
    {priorityReview && <section className="panel weekly-priorities"><h2>This Week's Top 3</h2>{priorityReview.top_priorities.map(p => <label key={p.id}><input type="checkbox" disabled={toggling} checked={p.done} onChange={() => void toggle(p.id)} /> <span>{p.text}</span><small>{p.pillar}</small></label>)}</section>}
  </div>;
}

export default function WeeklyReview({ week, open, onChanged }: { week?: string; open: (target: Destination) => void; onChanged: () => void }) {
  const [current, setCurrent] = useState<Current | null>(null);
  const [history, setHistory] = useState<Review[]>([]);
  const [selected, setSelected] = useState<Review | null>(null);
  const [wins, setWins] = useState(''); const [lessons, setLessons] = useState(''); const [adjustments, setAdjustments] = useState('');
  const [priorities, setPriorities] = useState<Priority[]>([]); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  const load = async () => {
    const [data, rows] = await Promise.all([api<Current>(`/weekly-review/current${week ? `?week=${week}` : ''}`), api<Review[]>('/weekly-review/history?limit=100')]);
    setCurrent(data); setHistory(rows.filter(r => r.status === 'completed')); setSelected(null);
    setWins(data.review?.wins || ''); setLessons(data.review?.lessons || ''); setAdjustments(data.review?.adjustments || '');
    const ps = data.review?.top_priorities || []; setPriorities([...ps, ...Array.from({ length: 3 - ps.length }, emptyPriority)]);
  };
  useEffect(() => { void load().catch(e => setMessage(String(e))); }, [week]);
  const save = async (status: 'draft' | 'completed') => {
    if (!current) return;
    setBusy(true); setMessage('');
    try {
      await api(`/weekly-review/${current.week_start}`, 'PUT', { status, wins, lessons, adjustments, top_priorities: priorities.filter(p => p.text.trim()).map(p => ({ ...p, text: p.text.trim() })) });
      await load(); onChanged(); setMessage(status === 'completed' ? 'Weekly review complete.' : 'Draft saved.');
    } catch (e) { setMessage(String(e)); } finally { setBusy(false); }
  };
  if (!current) return <p role="status">{message || 'Loading weekly review…'}</p>;
  const shown = selected?.snapshot || current.signals;
  return <div className="weekly-review"><header><span className="eyebrow">A little space to reflect · ~10 min</span><h1>Weekly Review</h1><p>{range(selected?.week_start || current.week_start, selected?.week_end || current.week_end)}</p></header>
    <div className="weekly-history"><button className="secondary" onClick={() => setSelected(null)}>Current review</button><label>History <select aria-label="Review history" value={selected?.week_start || ''} onChange={e => setSelected(history.find(r => r.week_start === e.target.value) || null)}><option value="">Select a completed review</option>{history.map(r => <option value={r.week_start} key={r.week_start}>{range(r.week_start, r.week_end)}</option>)}</select></label></div>
    <div className={selected ? "weekly-history-layout" : ""}><section><h2>1. Cross-Pillar Pulse</h2><p className="muted">{selected ? 'A snapshot from when this review was completed.' : 'A live look across your week.'}</p><Pulse signals={shown} open={open} /></section>
    <section><h2>2. Reflection</h2>{selected ? <div className="weekly-reflection-history"><div><h3>Wins</h3><p>{selected.wins || '—'}</p></div><div><h3>Lessons</h3><p>{selected.lessons || '—'}</p></div><div><h3>Adjustment</h3><p>{selected.adjustments || '—'}</p></div></div> : <div className="weekly-fields"><label>What went well (Wins)<textarea value={wins} onChange={e => setWins(e.target.value)} /></label><label>What slipped / Lessons<textarea value={lessons} onChange={e => setLessons(e.target.value)} /></label><label>One adjustment for next week<textarea value={adjustments} onChange={e => setAdjustments(e.target.value)} /></label></div>}</section></div>
    <section><h2>3. Top 3 Priorities for Next Week</h2>{selected ? selected.top_priorities.map(p => <p key={p.id}>{p.done ? '✓' : '○'} {p.text} · {p.pillar}</p>) : <><div className="weekly-inputs">{priorities.map((p, i) => <div className="weekly-input" key={p.id}><label><span className="sr-only">Priority {i + 1}</span><input placeholder={`Priority ${i + 1}`} value={p.text} onChange={e => setPriorities(priorities.map((x, j) => j === i ? { ...x, text: e.target.value } : x))} /></label><select aria-label={`Priority ${i + 1} pillar`} value={p.pillar} onChange={e => setPriorities(priorities.map((x, j) => j === i ? { ...x, pillar: e.target.value as Pillar } : x))}>{['General', 'Learn', 'Library', 'Strategy', 'Life'].map(x => <option key={x}>{x}</option>)}</select></div>)}</div><div className="weekly-actions"><button className="secondary" disabled={busy || current.review?.status === 'completed'} onClick={() => void save('draft')}>Save Draft</button><button disabled={busy} onClick={() => void save('completed')}>{current.review?.status === 'completed' ? 'Save Completed Review' : 'Complete Weekly Review'}</button></div></>}{message && <p role="status">{message}</p>}</section>
  </div>;
}
