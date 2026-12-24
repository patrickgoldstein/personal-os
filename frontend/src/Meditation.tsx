import React, { useEffect, useRef, useState } from 'react';
import { api, ConfirmDeleteButton, localToday } from './academicShared';
import {
  getMeditationBellOption,
  isMeditationBellId,
  MEDITATION_BELL_OPTIONS,
  playMeditationBell,
  readSavedMeditationBell,
  saveMeditationBell,
  stopMeditationBell,
  unlockMeditationAudio,
  type MeditationBellId,
} from './lib/meditationAudio';

type Entry = {
  id: number;
  day: string;
  seconds: number;
  technique: string;
  notes: string;
  tags: string;
  before: number | null;
  after: number | null;
};

type CalendarDay = {
  day: string;
  seconds: number;
};

type Practice = {
  today: string;
  timezone?: string;
  entries: Entry[];
  streak: number;
  longest: number;
  month_sessions: number;
  month_seconds: number;
  calendar: CalendarDay[];
};

type ResourceKind = 'Book' | 'Article' | 'Audio' | 'Video' | 'Other';

type Resource = {
  id: number;
  title: string;
  url: string;
  kind: ResourceKind;
  notes: string;
};

type BreathingCadenceId = 'free' | 'box' | 'calm' | 'relax';

type BreathPhase = {
  label: 'Inhale' | 'Hold' | 'Exhale';
  seconds: number;
  scale: 'expand' | 'hold-full' | 'contract' | 'hold-empty';
};

type BreathingCadence = {
  id: BreathingCadenceId;
  label: string;
  description: string;
  phases: BreathPhase[];
};

type PersistedTimer = {
  startedAt: number;
  targetMinutes: number;
  untimed: boolean;
  bell?: boolean;
  bellId: MeditationBellId;
  cadence: BreathingCadenceId;
};

const ACTIVE_TIMER_KEY = 'personal-os:meditation-active-v1';

const TECHNIQUES = [
  'Breath awareness',
  'Body scan',
  'Mindfulness',
  'Loving-kindness',
  'Guided',
  'Other',
];

const RESOURCE_KINDS: ResourceKind[] = ['Book', 'Article', 'Audio', 'Video', 'Other'];

const CADENCES: BreathingCadence[] = [
  {
    id: 'free',
    label: 'Free breath',
    description: 'Natural rhythm, no pacing cues',
    phases: [],
  },
  {
    id: 'box',
    label: 'Box 4-4-4-4',
    description: 'Balanced focus and steadiness',
    phases: [
      { label: 'Inhale', seconds: 4, scale: 'expand' },
      { label: 'Hold', seconds: 4, scale: 'hold-full' },
      { label: 'Exhale', seconds: 4, scale: 'contract' },
      { label: 'Hold', seconds: 4, scale: 'hold-empty' },
    ],
  },
  {
    id: 'calm',
    label: 'Calm 4-4-6',
    description: 'Longer exhale to soften tension',
    phases: [
      { label: 'Inhale', seconds: 4, scale: 'expand' },
      { label: 'Hold', seconds: 4, scale: 'hold-full' },
      { label: 'Exhale', seconds: 6, scale: 'contract' },
    ],
  },
  {
    id: 'relax',
    label: 'Relax 4-7-8',
    description: 'Deep unwinding cadence',
    phases: [
      { label: 'Inhale', seconds: 4, scale: 'expand' },
      { label: 'Hold', seconds: 7, scale: 'hold-full' },
      { label: 'Exhale', seconds: 8, scale: 'contract' },
    ],
  },
];

function formatDuration(totalSeconds: number): string {
  if (totalSeconds >= 60) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return secs ? `${mins} min ${secs} sec` : `${mins} min`;
  }
  return `${totalSeconds} sec`;
}

function formatDays(count: number): string {
  return `${count} ${count === 1 ? 'day' : 'days'}`;
}

function formatClock(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatTooltipDay(isoDay: string, seconds: number): string {
  const parsed = new Date(`${isoDay}T12:00:00`);
  const label = Number.isNaN(parsed.getTime())
    ? isoDay
    : parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (seconds <= 0) return `${label} · Rest day`;
  const mins = Math.max(1, Math.round(seconds / 60));
  return `${label} · ${mins} min`;
}

function heatmapLevel(seconds: number): number {
  if (seconds <= 0) return 0;
  const mins = seconds / 60;
  if (mins < 10) return 1;
  if (mins < 20) return 2;
  if (mins < 30) return 3;
  return 4;
}

function getBreathState(
  cadenceId: BreathingCadenceId,
  elapsedMs: number,
): { label: string; secondsLeft: number; scale: BreathPhase['scale'] | 'idle' } {
  const cadence = CADENCES.find((c) => c.id === cadenceId);
  if (!cadence || cadence.phases.length === 0) {
    return { label: '', secondsLeft: 0, scale: 'idle' };
  }
  const cycleSec = cadence.phases.reduce((sum, p) => sum + p.seconds, 0);
  const pos = (elapsedMs / 1000) % cycleSec;
  let acc = 0;
  for (const phase of cadence.phases) {
    if (pos < acc + phase.seconds) {
      const remaining = Math.max(1, Math.ceil(acc + phase.seconds - pos));
      return { label: phase.label, secondsLeft: remaining, scale: phase.scale };
    }
    acc += phase.seconds;
  }
  const first = cadence.phases[0];
  return { label: first.label, secondsLeft: first.seconds, scale: first.scale };
}

function readPersistedTimer(): PersistedTimer | null {
  try {
    const raw = window.localStorage.getItem(ACTIVE_TIMER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedTimer>;
    if (
      typeof parsed.startedAt === 'number' &&
      Number.isFinite(parsed.startedAt) &&
      typeof parsed.targetMinutes === 'number' &&
      typeof parsed.untimed === 'boolean'
    ) {
      const cadence: BreathingCadenceId =
        parsed.cadence === 'box' ||
        parsed.cadence === 'calm' ||
        parsed.cadence === 'relax' ||
        parsed.cadence === 'free'
          ? parsed.cadence
          : 'free';
      const bellId: MeditationBellId = isMeditationBellId(parsed.bellId)
        ? parsed.bellId
        : parsed.bell === false
          ? 'silent'
          : readSavedMeditationBell();
      return {
        startedAt: parsed.startedAt,
        targetMinutes: parsed.targetMinutes,
        untimed: parsed.untimed,
        bell: bellId !== 'silent',
        bellId,
        cadence,
      };
    }
  } catch {
    // ignore invalid storage
  }
  return null;
}

function writePersistedTimer(timer: PersistedTimer | null): void {
  try {
    if (!timer) {
      window.localStorage.removeItem(ACTIVE_TIMER_KEY);
    } else {
      window.localStorage.setItem(ACTIVE_TIMER_KEY, JSON.stringify(timer));
    }
  } catch {
    // ignore storage quota errors
  }
}

function Lotus() {
  return (
    <svg viewBox="0 0 320 150" aria-hidden="true" className="meditation-lotus">
      <circle cx="160" cy="61" r="51" fill="#dce6d7" />
      <circle cx="160" cy="61" r="36" fill="#c9d9c4" />
      <circle cx="160" cy="61" r="22" fill="#b5cbb1" />
      <g stroke="#648570" strokeWidth="1.4" fill="none">
        <path d="M160 106 Q123 69 160 35 Q197 69 160 106Z" />
        <path d="M160 106 Q109 96 116 58 Q156 63 160 106Z" />
        <path d="M160 106 Q211 96 204 58 Q164 63 160 106Z" />
        <path d="M160 106 Q110 118 96 86 Q130 78 160 106Z" />
        <path d="M160 106 Q210 118 224 86 Q190 78 160 106Z" />
        <path d="M108 119 Q160 129 212 119" />
      </g>
      <path d="M0 145 Q80 122 150 139 T320 140" stroke="#a3b69f" fill="none" />
    </svg>
  );
}

type EntryEditDraft = {
  id: number;
  day: string;
  minutes: string;
  technique: string;
  notes: string;
  tags: string;
  before: number | null;
  after: number | null;
};

type ResourceEditDraft = {
  id: number;
  title: string;
  url: string;
  kind: ResourceKind;
  notes: string;
};

export default function Meditation({
  visible,
  onToday,
}: {
  visible: boolean;
  onToday: () => void;
}) {
  const [data, setData] = useState<Practice | null>(null);
  const [resources, setResources] = useState<Resource[]>([]);
  const [screen, setScreen] = useState<'home' | 'timer' | 'reflect'>('home');
  const [tab, setTab] = useState<'practice' | 'journal' | 'library'>('practice');

  // Timer configuration & active session state
  const [target, setTarget] = useState(15);
  const [untimed, setUntimed] = useState(false);
  const [bellId, setBellId] = useState<MeditationBellId>(() => readSavedMeditationBell());
  const [cadence, setCadence] = useState<BreathingCadenceId>('calm');
  const [started, setStarted] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [bellPreviewStatus, setBellPreviewStatus] = useState('');

  // New reflection form state
  const [day, setDay] = useState('');
  const [seconds, setSeconds] = useState(900);
  const [technique, setTechnique] = useState(TECHNIQUES[0]);
  const [notes, setNotes] = useState('');
  const [tags, setTags] = useState('');
  const [before, setBefore] = useState<number | null>(null);
  const [after, setAfter] = useState<number | null>(null);

  // Journal search & editing
  const [query, setQuery] = useState('');
  const [editingEntry, setEditingEntry] = useState<EntryEditDraft | null>(null);

  // Resource creation & editing
  const [resourceDraft, setResourceDraft] = useState<{
    title: string;
    url: string;
    kind: ResourceKind;
    notes: string;
  }>({ title: '', url: '', kind: 'Book', notes: '' });
  const [editingResource, setEditingResource] = useState<ResourceEditDraft | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  const previewTimerRef = useRef<number | null>(null);
  const finishedRef = useRef(false);

  const showBellStatus = (message: string) => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
    }
    setBellPreviewStatus(message);
    previewTimerRef.current = window.setTimeout(() => {
      setBellPreviewStatus('');
      previewTimerRef.current = null;
    }, 2600);
  };

  const handleSelectBell = (nextId: MeditationBellId) => {
    setBellId(nextId);
    saveMeditationBell(nextId);
    const option = getMeditationBellOption(nextId);
    if (nextId === 'silent') {
      stopMeditationBell();
      showBellStatus('Silent · visual completion only');
      return;
    }
    unlockMeditationAudio();
    playMeditationBell(nextId);
    showBellStatus(`Previewing ${option.label}`);
  };

  const handlePreviewBell = () => {
    const option = getMeditationBellOption(bellId);
    if (bellId === 'silent') {
      stopMeditationBell();
      showBellStatus('Silent · visual completion only');
      return;
    }
    unlockMeditationAudio();
    playMeditationBell(bellId);
    showBellStatus(`Previewing ${option.label}`);
  };

  useEffect(() => {
    return () => {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
      }
      stopMeditationBell();
    };
  }, []);

  const load = async () => {
    const [practiceData, resourceList] = await Promise.all([
      api<Practice>('/life/meditation'),
      api<Resource[]>('/life/mindfulness-resources'),
    ]);
    setData(practiceData);
    setResources(resourceList);
  };

  useEffect(() => {
    if (visible) {
      load().catch((e) => setError(String(e)));
    }
  }, [visible]);

  // Restore any in-progress meditation session persisted in localStorage
  useEffect(() => {
    const persisted = readPersistedTimer();
    if (!persisted) return;
    setTarget(persisted.targetMinutes);
    setUntimed(persisted.untimed);
    setBellId(persisted.bellId);
    setCadence(persisted.cadence);
    const elapsedSec = Math.max(0, Math.floor((Date.now() - persisted.startedAt) / 1000));
    if (!persisted.untimed && elapsedSec >= persisted.targetMinutes * 60) {
      writePersistedTimer(null);
      resetReflection(persisted.targetMinutes * 60);
    } else {
      finishedRef.current = false;
      setStarted(persisted.startedAt);
      setElapsedMs(Math.max(0, Date.now() - persisted.startedAt));
      setScreen('timer');
    }
  }, []);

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

  function resetReflection(durationSec: number) {
    setSeconds(Math.max(1, durationSec));
    setDay(localToday());
    setTechnique(TECHNIQUES[0]);
    setNotes('');
    setTags('');
    setBefore(null);
    setAfter(null);
    setSavedNotice(false);
    setScreen('reflect');
  }

  function finishSession(durationSec: number, ring = false) {
    if (finishedRef.current) return;
    finishedRef.current = true;
    setStarted(null);
    writePersistedTimer(null);
    if (ring && bellId !== 'silent') {
      playMeditationBell(bellId);
    }
    resetReflection(durationSec);
  }

  function startSession() {
    finishedRef.current = false;
    stopMeditationBell();
    if (bellId !== 'silent') {
      unlockMeditationAudio();
    }
    const now = Date.now();
    setElapsedMs(0);
    setStarted(now);
    writePersistedTimer({
      startedAt: now,
      targetMinutes: target,
      untimed,
      bell: bellId !== 'silent',
      bellId,
      cadence,
    });
    setSavedNotice(false);
    setScreen('timer');
  }

  useEffect(() => {
    if (started === null) return;
    const tick = () => {
      const ms = Math.max(0, Date.now() - started);
      setElapsedMs(ms);
      const elapsedSec = Math.floor(ms / 1000);
      if (!untimed && elapsedSec >= target * 60) {
        finishSession(target * 60, true);
      }
    };
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [started, target, untimed, bellId]);

  async function saveNewSession() {
    await api('/life/meditation', 'POST', {
      day,
      seconds,
      technique,
      notes,
      tags,
      before,
      after,
    });
    setScreen('home');
    setTab('practice');
    setSavedNotice(true);
    await load();
  }

  async function saveEditedEntry(e: React.FormEvent) {
    e.preventDefault();
    if (!editingEntry) return;
    const parsedMinutes = Number(editingEntry.minutes);
    const updatedSeconds = Math.max(1, Math.round(parsedMinutes * 60));
    await runAction(async () => {
      await api(`/life/meditation/${editingEntry.id}`, 'PATCH', {
        day: editingEntry.day,
        seconds: updatedSeconds,
        technique: editingEntry.technique,
        notes: editingEntry.notes,
        tags: editingEntry.tags,
        before: editingEntry.before,
        after: editingEntry.after,
      });
      setEditingEntry(null);
      await load();
    });
  }

  async function deleteEntry(id: number) {
    await runAction(async () => {
      await api(`/life/meditation/${id}`, 'DELETE');
      if (editingEntry?.id === id) setEditingEntry(null);
      await load();
    });
  }

  async function saveEditedResource(e: React.FormEvent) {
    e.preventDefault();
    if (!editingResource) return;
    await runAction(async () => {
      await api(`/life/mindfulness-resources/${editingResource.id}`, 'PATCH', {
        title: editingResource.title,
        url: editingResource.url,
        kind: editingResource.kind,
        notes: editingResource.notes,
      });
      setEditingResource(null);
      await load();
    });
  }

  async function deleteResource(id: number) {
    await runAction(async () => {
      await api(`/life/mindfulness-resources/${id}`, 'DELETE');
      if (editingResource?.id === id) setEditingResource(null);
      await load();
    });
  }

  const entries = data?.entries || [];
  const filteredEntries = entries.filter((e) =>
    `${e.notes} ${e.tags} ${e.technique} ${e.day}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const tagCounts = new Map<string, number>();
  entries.forEach((e) => {
    const uniqueTags = new Set(
      e.tags
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    );
    uniqueTags.forEach((t) => tagCounts.set(t, (tagCounts.get(t) || 0) + 1));
  });
  const pairedEntries = entries.filter((e) => e.before !== null && e.after !== null);
  const weeks = Array.from({ length: 4 }, (_, i) => ({
    days: (data?.calendar || []).slice(i * 7, i * 7 + 7),
  })).map((w) => ({
    label: w.days[0]?.day.slice(5) || '',
    minutes: w.days.reduce((sum, d) => sum + d.seconds, 0) / 60,
  }));

  if (screen === 'timer') {
    const elapsedSec = Math.floor(elapsedMs / 1000);
    const displayClock = formatClock(untimed ? elapsedSec : Math.max(0, target * 60 - elapsedSec));
    const breathState = getBreathState(cadence, elapsedMs);
    const activeCadence = CADENCES.find((c) => c.id === cadence);

    return (
      <main className="meditation-page meditation-focus">
        <div className="meditation-focus-inner">
          <span className="eyebrow">
            {activeCadence && cadence !== 'free' ? `GUIDED · ${activeCadence.label.toUpperCase()}` : 'YOUR TIME'}
          </span>

          <div className="meditation-halo-stage">
            <div
              className={`meditation-halo halo-${breathState.scale}`}
              aria-hidden="true"
            />
            <div className={`meditation-orb halo-orb-${breathState.scale}`}>
              <span>{displayClock}</span>
            </div>
          </div>

          {breathState.label ? (
            <p className="meditation-breath-cue" role="status" aria-live="polite">
              <strong>{breathState.label}</strong>
              <span> · {breathState.secondsLeft}s</span>
            </p>
          ) : (
            <h1>Be present.</h1>
          )}

          <p className="muted">
            {untimed ? 'Untimed practice' : 'There is nothing else to do right now.'}
          </p>

          <div className="action-row meditation-focus-actions">
            <button
              onClick={() =>
                finishSession(
                  Math.max(1, Math.floor((Date.now() - (started || Date.now())) / 1000)),
                )
              }
            >
              Finish session
            </button>
            <button
              className="reader-quiet"
              onClick={() => {
                if (window.confirm('End this session without logging it?')) {
                  setStarted(null);
                  writePersistedTimer(null);
                  setScreen('home');
                }
              }}
            >
              Discard session
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="meditation-page">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {screen === 'reflect' ? (
        <section className="meditation-reflection panel">
          <span className="eyebrow">AFTER YOUR PRACTICE</span>
          <h1>Reflect on your practice.</h1>
          <p className="muted">
            Just the duration and date are required. Everything else is optional.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runAction(saveNewSession);
            }}
          >
            <label>
              Date
              <input
                type="date"
                max={localToday()}
                value={day}
                required
                onChange={(e) => setDay(e.target.value)}
              />
            </label>
            <label>
              Duration in minutes
              <input
                type="number"
                min={1 / 60}
                max={1440}
                step="any"
                required
                value={Number((seconds / 60).toFixed(2))}
                onChange={(e) => setSeconds(Math.round(Number(e.target.value) * 60))}
              />
            </label>
            <label>
              Technique
              <select value={technique} onChange={(e) => setTechnique(e.target.value)}>
                {TECHNIQUES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            {(
              [
                { label: 'Before practice', v: before, set: setBefore },
                { label: 'After practice', v: after, set: setAfter },
              ] as const
            ).map((x) => (
              <fieldset key={x.label}>
                <legend>{x.label} — optional calmness rating</legend>
                <div className="meditation-ratings">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      type="button"
                      key={n}
                      aria-pressed={x.v === n}
                      className={x.v === n ? '' : 'secondary'}
                      onClick={() => x.set(x.v === n ? null : n)}
                    >
                      {n}
                    </button>
                  ))}
                </div>
                <small>1 = restless · 5 = calm</small>
              </fieldset>
            ))}
            <label>
              What came up during your practice?
              <textarea
                rows={5}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Thoughts, observations, distractions, or simply silence…"
              />
            </label>
            <label>
              Tags (optional, comma-separated)
              <input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="e.g. focus, gratitude, work"
              />
            </label>
            <div className="action-row">
              <button disabled={busy || !seconds}>Save session</button>
              <button
                type="button"
                className="secondary"
                onClick={() => setScreen('home')}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      ) : (
        <>
          <section className="meditation-hero">
            <Lotus />
            <span className="eyebrow">A MOMENT OF STILLNESS</span>
            <h1>Meditation</h1>
            <p>Make a little space for yourself.</p>

            <div className="meditation-presets" role="group" aria-label="Session duration">
              {[5, 10, 15, 20, 30].map((n) => (
                <button
                  type="button"
                  key={n}
                  aria-pressed={!untimed && target === n}
                  className={!untimed && target === n ? '' : 'secondary'}
                  onClick={() => {
                    setTarget(n);
                    setUntimed(false);
                  }}
                >
                  {n} min
                </button>
              ))}
              <button
                type="button"
                aria-pressed={untimed}
                className={untimed ? '' : 'secondary'}
                onClick={() => setUntimed(true)}
              >
                Untimed
              </button>
            </div>

            <div className="meditation-cadence-picker" role="group" aria-label="Breathing cadence">
              {CADENCES.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  aria-pressed={cadence === c.id}
                  className={cadence === c.id ? '' : 'secondary'}
                  title={c.description}
                  onClick={() => setCadence(c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="meditation-bell-section">
              <div className="meditation-bell-header">
                <span className="meditation-bell-label">Ending bell</span>
                <span className="meditation-bell-desc">
                  {getMeditationBellOption(bellId).description}
                </span>
                <button
                  type="button"
                  className="reader-quiet meditation-bell-preview"
                  disabled={bellId === 'silent'}
                  onClick={handlePreviewBell}
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="13"
                    height="13"
                    aria-hidden="true"
                    className="meditation-bell-icon"
                  >
                    <path
                      d="M2.5 6.2h2.4l3.1-2.7v9L4.9 9.8H2.5V6.2zm8.2-.7a3.6 3.6 0 0 1 0 5m1.9-6.8a6 6 0 0 1 0 8.6"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.35"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  Preview bell
                </button>
              </div>

              <div className="meditation-bell-picker" role="group" aria-label="Ending bell">
                {MEDITATION_BELL_OPTIONS.map((option) => (
                  <button
                    type="button"
                    key={option.id}
                    aria-pressed={bellId === option.id}
                    className={bellId === option.id ? '' : 'secondary'}
                    title={option.description}
                    onClick={() => handleSelectBell(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <div className="meditation-bell-status-slot" role="status" aria-live="polite">
                {bellPreviewStatus && <span className="muted">{bellPreviewStatus}</span>}
              </div>
            </div>

            <button className="meditation-begin" onClick={startSession}>
              Begin meditation →
            </button>
            <button
              type="button"
              className="reader-quiet"
              onClick={() => resetReflection(target * 60)}
            >
              Log a completed session
            </button>
          </section>

          {savedNotice && (
            <section className="meditation-saved">
              <span role="status">Your practice is recorded.</span>
              <button onClick={onToday}>Return to Today →</button>
            </section>
          )}

          <nav className="meditation-tabs" aria-label="Meditation workspace">
            {(['practice', 'journal', 'library'] as const).map((t) => (
              <button
                type="button"
                key={t}
                aria-current={tab === t ? 'page' : undefined}
                className={tab === t ? '' : 'secondary'}
                onClick={() => setTab(t)}
              >
                {t === 'practice'
                  ? 'Your practice'
                  : t === 'journal'
                    ? 'Reflections'
                    : 'Mindfulness library'}
              </button>
            ))}
          </nav>

          {tab === 'practice' && (
            <>
              <div className="meditation-stats">
                {[
                  { label: 'Current streak', value: formatDays(data?.streak || 0) },
                  { label: 'Sessions this month', value: data?.month_sessions || 0 },
                  { label: 'This month', value: formatDuration(data?.month_seconds || 0) },
                ].map((s) => (
                  <div className="panel" key={s.label}>
                    <span className="muted">{s.label}</span>
                    <strong>{s.value}</strong>
                  </div>
                ))}
              </div>

              <section className="panel">
                <div className="meditation-heatmap-head">
                  <div>
                    <h2>Consistency</h2>
                    <p className="muted">
                      Last 28 days · each sage tile marks time made for stillness.
                    </p>
                  </div>
                  <div className="meditation-heatmap-legend" aria-hidden="true">
                    <small>Less</small>
                    {[0, 1, 2, 3, 4].map((lvl) => (
                      <span key={lvl} className={`meditation-tile level-${lvl}`} />
                    ))}
                    <small>More</small>
                  </div>
                </div>

                <div className="meditation-heatmap" aria-label="28-day meditation heatmap">
                  {(data?.calendar || []).map((d) => {
                    const lvl = heatmapLevel(d.seconds);
                    const tooltip = formatTooltipDay(d.day, d.seconds);
                    return (
                      <div
                        key={d.day}
                        title={tooltip}
                        aria-label={tooltip}
                        data-level={lvl}
                        className={`meditation-tile level-${lvl}${d.seconds ? ' has-session' : ''}`}
                      />
                    );
                  })}
                </div>
                <small className="muted">
                  Hover any day for minutes · Longest streak: {formatDays(data?.longest || 0)}
                </small>
              </section>

              <section className="panel">
                <h2>Weekly practice</h2>
                {weeks.map((w, i) => (
                  <div className="meditation-week" key={i}>
                    <small>{w.label}</small>
                    <div>
                      <span
                        style={{
                          width: `${(100 * w.minutes) / Math.max(1, ...weeks.map((x) => x.minutes))}%`,
                        }}
                      />
                    </div>
                    <strong>{Math.round(w.minutes)} min</strong>
                  </div>
                ))}
                {pairedEntries.length > 0 && (
                  <p className="muted">
                    Average self-reported calmness change:{' '}
                    {(
                      pairedEntries.reduce((sum, e) => sum + (e.after! - e.before!), 0) /
                      pairedEntries.length
                    ).toFixed(1)}{' '}
                    points across {pairedEntries.length} paired ratings. This is a reflection, not a
                    health assessment.
                  </p>
                )}
              </section>
            </>
          )}

          {tab === 'journal' && (
            <section className="panel">
              <h2>Reflections</h2>
              <p className="muted">
                Your private journal. Search your own words, not AI interpretations.
              </p>
              <input
                aria-label="Search reflections"
                placeholder="Search thoughts, tags or techniques"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {tagCounts.size > 0 && (
                <div className="action-row meditation-tag-row">
                  {[...tagCounts]
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 10)
                    .map(([tag, count]) => (
                      <button
                        type="button"
                        key={tag}
                        className="secondary"
                        onClick={() => setQuery(tag)}
                      >
                        {tag} · {count}
                      </button>
                    ))}
                </div>
              )}

              {filteredEntries.length ? (
                filteredEntries.map((entry) => {
                  const isEditing = editingEntry?.id === entry.id;
                  return (
                    <article className="meditation-entry" key={entry.id}>
                      {isEditing && editingEntry ? (
                        <form className="meditation-inline-form" onSubmit={saveEditedEntry}>
                          <div className="meditation-inline-grid">
                            <label>
                              Date
                              <input
                                type="date"
                                max={localToday()}
                                required
                                value={editingEntry.day}
                                onChange={(e) =>
                                  setEditingEntry({ ...editingEntry, day: e.target.value })
                                }
                              />
                            </label>
                            <label>
                              Duration (min)
                              <input
                                type="number"
                                min={1 / 60}
                                max={1440}
                                step="any"
                                required
                                value={editingEntry.minutes}
                                onChange={(e) =>
                                  setEditingEntry({ ...editingEntry, minutes: e.target.value })
                                }
                              />
                            </label>
                            <label>
                              Technique
                              <select
                                value={editingEntry.technique}
                                onChange={(e) =>
                                  setEditingEntry({ ...editingEntry, technique: e.target.value })
                                }
                              >
                                {TECHNIQUES.map((t) => (
                                  <option key={t}>{t}</option>
                                ))}
                              </select>
                            </label>
                          </div>
                          <div className="meditation-inline-ratings">
                            {(
                              [
                                { label: 'Before', key: 'before' as const },
                                { label: 'After', key: 'after' as const },
                              ]
                            ).map((field) => (
                              <div key={field.key}>
                                <small>{field.label} calmness</small>
                                <div className="meditation-ratings">
                                  {[1, 2, 3, 4, 5].map((n) => (
                                    <button
                                      type="button"
                                      key={n}
                                      aria-pressed={editingEntry[field.key] === n}
                                      className={editingEntry[field.key] === n ? '' : 'secondary'}
                                      onClick={() =>
                                        setEditingEntry({
                                          ...editingEntry,
                                          [field.key]: editingEntry[field.key] === n ? null : n,
                                        })
                                      }
                                    >
                                      {n}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                          <label>
                            Reflection notes
                            <textarea
                              rows={4}
                              value={editingEntry.notes}
                              onChange={(e) =>
                                setEditingEntry({ ...editingEntry, notes: e.target.value })
                              }
                            />
                          </label>
                          <label>
                            Tags
                            <input
                              value={editingEntry.tags}
                              onChange={(e) =>
                                setEditingEntry({ ...editingEntry, tags: e.target.value })
                              }
                            />
                          </label>
                          <div className="action-row">
                            <button disabled={busy}>Save changes</button>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => setEditingEntry(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <div className="meditation-entry-header">
                            <div>
                              <span className="eyebrow">
                                {entry.day} · {formatDuration(entry.seconds)}
                              </span>
                              <h3>{entry.technique}</h3>
                            </div>
                            <div className="action-row">
                              <button
                                type="button"
                                className="secondary"
                                disabled={busy}
                                onClick={() =>
                                  setEditingEntry({
                                    id: entry.id,
                                    day: entry.day,
                                    minutes: String(Number((entry.seconds / 60).toFixed(2))),
                                    technique: entry.technique,
                                    notes: entry.notes,
                                    tags: entry.tags,
                                    before: entry.before,
                                    after: entry.after,
                                  })
                                }
                              >
                                Edit
                              </button>
                              <ConfirmDeleteButton
                                label="Delete"
                                confirmLabel="Confirm delete"
                                disabled={busy}
                                onConfirm={() => void deleteEntry(entry.id)}
                              />
                            </div>
                          </div>
                          {entry.notes && <p className="meditation-notes">{entry.notes}</p>}
                          {entry.tags && <small className="muted">{entry.tags}</small>}
                          {(entry.before !== null || entry.after !== null) && (
                            <p className="muted">
                              Calmness: {entry.before ?? '–'} → {entry.after ?? '–'}
                            </p>
                          )}
                        </>
                      )}
                    </article>
                  );
                })
              ) : (
                <p className="muted">No matching reflections yet.</p>
              )}
            </section>
          )}

          {tab === 'library' && (
            <section className="panel">
              <h2>Mindfulness library</h2>
              <p className="muted">Keep books, audio, articles and discoveries in one place.</p>
              {resources.map((r) => {
                const isEditing = editingResource?.id === r.id;
                return (
                  <article className="meditation-entry" key={r.id}>
                    {isEditing && editingResource ? (
                      <form className="meditation-inline-form" onSubmit={saveEditedResource}>
                        <label>
                          Title
                          <input
                            required
                            value={editingResource.title}
                            onChange={(e) =>
                              setEditingResource({ ...editingResource, title: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          Link (optional)
                          <input
                            type="url"
                            value={editingResource.url}
                            onChange={(e) =>
                              setEditingResource({ ...editingResource, url: e.target.value })
                            }
                          />
                        </label>
                        <label>
                          Type
                          <select
                            value={editingResource.kind}
                            onChange={(e) =>
                              setEditingResource({
                                ...editingResource,
                                kind: e.target.value as ResourceKind,
                              })
                            }
                          >
                            {RESOURCE_KINDS.map((k) => (
                              <option key={k}>{k}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Notes
                          <textarea
                            rows={3}
                            value={editingResource.notes}
                            onChange={(e) =>
                              setEditingResource({ ...editingResource, notes: e.target.value })
                            }
                          />
                        </label>
                        <div className="action-row">
                          <button disabled={busy}>Save changes</button>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setEditingResource(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="meditation-entry-header">
                          <div>
                            <span className="eyebrow">{r.kind}</span>
                            <h3>{r.title}</h3>
                          </div>
                          <div className="action-row">
                            <button
                              type="button"
                              className="secondary"
                              disabled={busy}
                              onClick={() =>
                                setEditingResource({
                                  id: r.id,
                                  title: r.title,
                                  url: r.url,
                                  kind: r.kind,
                                  notes: r.notes,
                                })
                              }
                            >
                              Edit
                            </button>
                            <ConfirmDeleteButton
                              label="Delete"
                              confirmLabel="Confirm delete"
                              disabled={busy}
                              onConfirm={() => void deleteResource(r.id)}
                            />
                          </div>
                        </div>
                        {r.url && (
                          <a href={r.url} target="_blank" rel="noreferrer">
                            Open resource ↗
                          </a>
                        )}
                        {r.notes && <p>{r.notes}</p>}
                      </>
                    )}
                  </article>
                );
              })}

              <details className="meditation-add-resource">
                <summary>Add a resource</summary>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runAction(async () => {
                      await api('/life/mindfulness-resources', 'POST', resourceDraft);
                      setResourceDraft({ title: '', url: '', kind: 'Book', notes: '' });
                      await load();
                    });
                  }}
                >
                  <label>
                    Title
                    <input
                      required
                      value={resourceDraft.title}
                      onChange={(e) =>
                        setResourceDraft({ ...resourceDraft, title: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Link (optional)
                    <input
                      type="url"
                      value={resourceDraft.url}
                      onChange={(e) =>
                        setResourceDraft({ ...resourceDraft, url: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Type
                    <select
                      value={resourceDraft.kind}
                      onChange={(e) =>
                        setResourceDraft({
                          ...resourceDraft,
                          kind: e.target.value as ResourceKind,
                        })
                      }
                    >
                      {RESOURCE_KINDS.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Notes
                    <textarea
                      value={resourceDraft.notes}
                      onChange={(e) =>
                        setResourceDraft({ ...resourceDraft, notes: e.target.value })
                      }
                    />
                  </label>
                  <button disabled={busy}>Save resource</button>
                </form>
              </details>
            </section>
          )}
        </>
      )}
    </main>
  );
}
