import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ConfirmDeleteButton } from './academicShared';
import {
  CARDIO_SPORT_OPTIONS,
  CATEGORIES,
  classificationBadge,
  dateLabel,
  fmt,
  formatApiError,
  formatExercisePrescription,
  formatZoneSeconds,
  intensityLabel,
  metric,
  MUSCLE_PRESETS,
  parseZoneDuration,
  STRENGTH_FOCUS_OPTIONS,
  WORKOUT_CATEGORIES,
  workoutCategory,
} from './fitnessTypes';
import type {
  Day,
  Exercise,
  ExerciseProgressionItem,
  ExercisesResponse,
  FitnessGoals,
  ImportJsonResponse,
  Intensity,
  IntensityBasis,
  RaceGoal,
  Sport,
  StrengthFocus,
  Workout,
  WorkoutCategory,
  WorkoutNotes,
} from './fitnessTypes';

const NOTE_FIELDS = [
  ['goal', 'Goal'], ['rpe', 'RPE'], ['readiness', 'Readiness'],
  ['session_feedback', 'Session Feedback'], ['context', 'Context'],
] as const;

function normalizedNotes(notes: Workout['notes']): WorkoutNotes {
  return typeof notes === 'string'
    ? { goal: null, rpe: null, readiness: null, session_feedback: notes, context: null }
    : { goal: null, rpe: null, readiness: null, session_feedback: null, context: null, ...notes };
}

function SlideOverDrawer({
  open,
  ariaLabel,
  onClose,
  children,
}: {
  open: boolean;
  ariaLabel: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const drawerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    drawerRef.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fit-drawer-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className="fit-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
      >
        {children}
      </aside>
    </div>
  );
}

/* ==========================================================================
   1. Workout Detail Drawer (with inline Exercise Progression drill-in)
   ========================================================================== */

export function WorkoutDetailDrawer({
  day,
  workout,
  onClose,
  onEdit,
  onDeleted,
  onJumpToDate,
}: {
  day: Day | null;
  workout: Workout | null;
  onClose: () => void;
  onEdit: (day: Day, workout: Workout) => void;
  onDeleted: () => void;
  onJumpToDate: (isoDate: string) => void;
}) {
  const open = Boolean(day && workout);
  const [inspectExercise, setInspectExercise] = useState<string | null>(null);
  const [exercisePayload, setExercisePayload] = useState<ExercisesResponse | null>(null);
  const [exerciseLoading, setExerciseLoading] = useState(false);
  const [exerciseError, setExerciseError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    setInspectExercise(null);
    setExercisePayload(null);
    setExerciseError('');
    setDeleteError('');
  }, [workout?.id, day?.date]);

  useEffect(() => {
    if (!open || !inspectExercise) return;
    let alive = true;
    setExerciseLoading(true);
    setExerciseError('');
    api<ExercisesResponse>(`/fitness/exercises?name=${encodeURIComponent(inspectExercise)}`)
      .then((res) => {
        if (alive) setExercisePayload(res);
      })
      .catch((err) => {
        if (alive) setExerciseError(formatApiError(err));
      })
      .finally(() => {
        if (alive) setExerciseLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, inspectExercise]);

  if (!day || !workout) return null;

  const rawFields: [string, string][] = [
    ['Duration', metric(workout.duration_min, 'min')],
    ['Distance', metric(workout.distance_mi, 'mi')],
    ['Pace / result', workout.pace || '—'],
    ['Average HR', metric(workout.avg_hr, 'bpm')],
    ['Maximum HR', metric(workout.max_hr, 'bpm')],
    ['Average power', metric(workout.avg_watts, 'W')],
    ['Elevation gain', metric(workout.elevation_ft, 'ft')],
    ['Incline', metric(workout.incline_percent, '%')],
    ...(workout.zone_seconds ?? []).flatMap((v, i): [string, string][] => v == null ? [] : [[`Zone ${i + 1}`, formatZoneSeconds(v)]]),
    ['Reported Z1–2 time', metric(workout.zone_1_2_min, 'min')],
    ['Reported Z3–5 time', metric(workout.zone_3_5_min, 'min')],
  ];
  const fields = rawFields.filter(([, val]) => val !== '—');

  const handleDelete = async () => {
    setDeleting(true);
    setDeleteError('');
    try {
      await api(`/fitness/day/${day.date}/workouts/${encodeURIComponent(workout.id)}`, 'DELETE');
      onDeleted();
    } catch (err) {
      setDeleteError(formatApiError(err));
    } finally {
      setDeleting(false);
    }
  };

  const matchedExercises = exercisePayload?.exercises || [];

  return (
    <SlideOverDrawer open={open} ariaLabel="Workout details" onClose={onClose}>
      <header className="fit-drawer-head">
        <div className="fit-drawer-head-top">
          <span className="fit-kicker">
            {dateLabel(day.date, 'long')}, {day.date.slice(0, 4)} · {intensityLabel(workout)}
          </span>
          <button
            type="button"
            className="fit-drawer-close"
            onClick={onClose}
            aria-label="Close workout details"
          >
            ✕
          </button>
        </div>

        {inspectExercise ? (
          <>
            <button
              type="button"
              className="fit-drawer-back"
              onClick={() => setInspectExercise(null)}
            >
              ← Back to {workout.title}
            </button>
            <h2>{inspectExercise}</h2>
          </>
        ) : (
          <div className="fit-drawer-title-row">
            <h2>{workout.title}</h2>
            <span
              className={`fit-class-badge is-${workoutCategory(workout)}`}
              data-testid="workout-classification-badge"
            >
              {classificationBadge(workout)}
            </span>
          </div>
        )}
      </header>

      <div className="fit-drawer-body">
        {inspectExercise ? (
          <div className="fit-progression-list" aria-label="Exercise progression">
            {exerciseLoading && <p className="fit-muted">Loading exercise history…</p>}
            {exerciseError && (
              <div role="alert" className="fit-warning">
                {exerciseError}
              </div>
            )}
            {!exerciseLoading && !exerciseError && matchedExercises.length === 0 && (
              <p className="fit-muted">No logged history found for {inspectExercise}.</p>
            )}
            {matchedExercises.map((item) => (
              <ExerciseProgressionCard
                key={item.name}
                item={item}
                onJumpToDate={(iso) => {
                  onClose();
                  onJumpToDate(iso);
                }}
              />
            ))}
          </div>
        ) : (
          <>
            {deleteError && (
              <div role="alert" className="fit-warning">
                {deleteError}
              </div>
            )}

            {fields.length > 0 ? (
              <dl className="fit-detail-grid">
                {fields.map(([label, val]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{val}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="fit-muted">No numeric metrics recorded for this session.</p>
            )}

            {workout.exercises.length > 0 && (
              <div>
                <p className="fit-coverage-subhead">
                  Exercises ({workout.exercises.length}) — click to view progression
                </p>
                <div className="fit-exercise-list">
                  {workout.exercises.map((ex, idx) => {
                    const rx = formatExercisePrescription(ex);
                    return (
                      <button
                        type="button"
                        key={`${ex.name}-${idx}`}
                        className="fit-exercise-card"
                        onClick={() => setInspectExercise(ex.name)}
                      >
                        <div className="fit-exercise-card-main">
                          <strong>{ex.name}</strong>
                          <span>{rx || 'Logged'}</span>
                          {ex.muscle_groups.length > 0 && (
                            <div className="fit-tag-row">
                              {ex.muscle_groups.map((mg) => (
                                <span key={mg} className="fit-tag">
                                  {mg}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <span className="fit-exercise-card-arrow">History →</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <section className="fit-workout-notes" aria-label="Workout notes">
              <h3>Notes</h3>
              {NOTE_FIELDS.map(([key, label]) => {
                const value = normalizedNotes(workout.notes)[key];
                const text = value == null ? '' : String(value).trim();
                return <div className="fit-workout-note-row" key={key}><strong>{label}</strong><p className={text ? '' : 'fit-muted'}>{text || 'No entry'}</p></div>;
              })}
            </section>
            <div className="fit-provenance-box">
              <strong>Provenance:</strong> {day.record?.source_ref || 'Workout log'} ·{' '}
              {day.record?.confidence === 'reconstructed'
                ? 'Reconstructed entry'
                : 'Confirmed entry'}
              . Unavailable metrics are omitted rather than assumed zero.
            </div>
          </>
        )}
      </div>

      {!inspectExercise && (
        <footer className="fit-drawer-footer">
          <button
            type="button"
            className="fit-primary-btn"
            onClick={() => onEdit(day, workout)}
            disabled={deleting}
          >
            Edit workout
          </button>
          <div className="fit-drawer-footer-actions">
            <ConfirmDeleteButton
              label="Delete workout"
              confirmLabel="Confirm delete"
              itemName={workout.title}
              className="fit-danger-btn"
              disabled={deleting}
              onConfirm={handleDelete}
            />
          </div>
        </footer>
      )}
    </SlideOverDrawer>
  );
}

/* ==========================================================================
   2. Quick Log Workout / Rest Day + Paste JSON Slide-Over Drawer
   ========================================================================== */

type ExerciseDraft = {
  name: string;
  sets: string;
  reps: string;
  weight_lb: string;
  muscle_groups: string;
};

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : Math.round(parsed);
}

function parseMuscles(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function LogWorkoutDrawer({
  open,
  initialDate,
  initialTab = 'form',
  editing,
  onClose,
  onSaved,
}: {
  open: boolean;
  initialDate: string;
  initialTab?: 'form' | 'json';
  editing: { date: string; workout: Workout } | null;
  onClose: () => void;
  onSaved: (targetDate: string) => void;
}) {
  const [tab, setTab] = useState<'form' | 'json'>(initialTab);
  const [entryType, setEntryType] = useState<'workout' | 'rest'>('workout');
  const [date, setDate] = useState(initialDate);
  const [sourceRef, setSourceRef] = useState('Manual entry');

  // Workout fields
  const [category, setCategory] = useState<WorkoutCategory>('cardio');
  const [sport, setSport] = useState<Sport>('run');
  const [strengthFocus, setStrengthFocus] = useState<StrengthFocus | null>(null);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState<WorkoutNotes>(() => normalizedNotes(null));
  const [intensity, setIntensity] = useState<Intensity>('z1-2');
  const [intensityBasis, setIntensityBasis] = useState<IntensityBasis>('reported');
  const [durationMin, setDurationMin] = useState('');
  const [distanceMi, setDistanceMi] = useState('');
  const [pace, setPace] = useState('');
  const [avgHr, setAvgHr] = useState('');
  const [maxHr, setMaxHr] = useState('');
  const [avgWatts, setAvgWatts] = useState('');
  const [elevationFt, setElevationFt] = useState('');
  const [inclinePct, setInclinePct] = useState('');
  const [zoneDurations, setZoneDurations] = useState<string[]>(['', '', '', '', '']);
  const [zone12Min, setZone12Min] = useState('');
  const [zone35Min, setZone35Min] = useState('');
  const [exercises, setExercises] = useState<ExerciseDraft[]>([]);
  const [showExerciseSection, setShowExerciseSection] = useState(false);

  // JSON import state
  const [rawJson, setRawJson] = useState('');
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [importPreview, setImportPreview] = useState<ImportJsonResponse | null>(null);
  const [promptText, setPromptText] = useState('');
  const [promptNotice, setPromptNotice] = useState('');
  const [showPromptText, setShowPromptText] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    if (!open) return;
    setError('');
    setImportPreview(null);
    setPromptNotice('');
    if (editing) {
      const w = editing.workout;
      const effectiveCategory = workoutCategory(w);
      setTab('form');
      setEntryType('workout');
      setDate(editing.date);
      setCategory(effectiveCategory);
      setSport(w.sport);
      setStrengthFocus(effectiveCategory === 'strength' ? (w.strength_focus ?? null) : null);
      setTitle(w.title);
      setNotes(normalizedNotes(w.notes));
      setIntensity(effectiveCategory === 'strength' ? 'strength' : w.intensity);
      setIntensityBasis(effectiveCategory === 'strength' ? 'not_applicable' : w.intensity_basis);
      setDurationMin(w.duration_min != null ? String(w.duration_min) : '');
      setDistanceMi(w.distance_mi != null ? String(w.distance_mi) : '');
      setPace(w.pace || '');
      setAvgHr(w.avg_hr != null ? String(w.avg_hr) : '');
      setMaxHr(w.max_hr != null ? String(w.max_hr) : '');
      setAvgWatts(w.avg_watts != null ? String(w.avg_watts) : '');
      setElevationFt(w.elevation_ft != null ? String(w.elevation_ft) : '');
      setInclinePct(w.incline_percent != null ? String(w.incline_percent) : '');
      setZoneDurations(w.zone_seconds?.map(v => v == null ? '' : formatZoneSeconds(v)) ?? ['', '', '', '', '']);
      setZone12Min(w.zone_1_2_min != null ? String(w.zone_1_2_min) : '');
      setZone35Min(w.zone_3_5_min != null ? String(w.zone_3_5_min) : '');
      setExercises(
        w.exercises.map((e) => ({
          name: e.name,
          sets: e.sets != null ? String(e.sets) : '',
          reps: e.reps != null ? String(e.reps) : '',
          weight_lb: e.weight_lb != null ? String(e.weight_lb) : '',
          muscle_groups: e.muscle_groups.join(', '),
        })),
      );
      setShowExerciseSection(w.sport === 'strength' || w.exercises.length > 0);
    } else {
      setTab(initialTab);
      setEntryType('workout');
      setDate(initialDate);
      setSourceRef('Manual entry');
      setCategory('cardio');
      setSport('run');
      setStrengthFocus(null);
      setTitle('');
      setNotes(normalizedNotes(null));
      setIntensity('z1-2');
      setIntensityBasis('reported');
      setDurationMin('');
      setDistanceMi('');
      setPace('');
      setAvgHr('');
      setMaxHr('');
      setAvgWatts('');
      setElevationFt('');
      setInclinePct('');
      setZone12Min('');
      setZone35Min('');
      setZoneDurations(['', '', '', '', '']);
      setExercises([]);
      setShowExerciseSection(false);
    }
  }, [open, editing, initialDate, initialTab]);

  const handleCategoryChange = (nextCategory: WorkoutCategory) => {
    setCategory(nextCategory);
    if (nextCategory === 'strength') {
      setSport('strength');
      setIntensity('strength');
      setIntensityBasis('not_applicable');
      setZone12Min('');
      setZone35Min('');
      setShowExerciseSection(true);
      if (exercises.length === 0) {
        setExercises([{ name: '', sets: '', reps: '', weight_lb: '', muscle_groups: '' }]);
      }
      return;
    }
    setStrengthFocus(null);
    if (nextCategory === 'cardio') {
      if (sport === 'strength') {
        setSport('run');
      }
    } else {
      setSport('other');
    }
    if (intensity === 'strength') {
      setIntensity('unknown');
      setIntensityBasis('unknown');
    }
  };

  const handleCardioSportChange = (nextSport: Sport) => {
    setCategory('cardio');
    setSport(nextSport);
    setStrengthFocus(null);
    if (intensity === 'strength') {
      setIntensity('unknown');
      setIntensityBasis('unknown');
    }
  };

  const handleIntensityChange = (next: Intensity) => {
    setIntensity(next);
    if (next === 'unknown') {
      setIntensityBasis('unknown');
    } else if (next === 'strength') {
      setIntensityBasis('not_applicable');
    } else if (intensityBasis !== 'reported' && intensityBasis !== 'described') {
      setIntensityBasis('reported');
    }
  };

  const toggleMusclePreset = (rowIdx: number, preset: string) => {
    setExercises((prev) =>
      prev.map((row, idx) => {
        if (idx !== rowIdx) return row;
        const current = parseMuscles(row.muscle_groups);
        const exists = current.some((g) => g.toLowerCase() === preset.toLowerCase());
        const next = exists
          ? current.filter((g) => g.toLowerCase() !== preset.toLowerCase())
          : [...current, preset];
        return { ...row, muscle_groups: next.join(', ') };
      }),
    );
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!date) {
      setError('Please choose a date.');
      return;
    }

    setBusy(true);
    try {
      if (entryType === 'rest' && !editing) {
        await api(`/fitness/day/${date}`, 'PUT', {
          schema_version: 1,
          date,
          status: 'rest',
          source: 'manual',
          confidence: 'confirmed',
          source_ref: sourceRef.trim() || 'Manual entry',
          workouts: [],
        });
        onSaved(date);
        return;
      }

      if (!title.trim()) {
        setError('Please enter a workout title.');
        setBusy(false);
        return;
      }

      const cleanedExercises: Exercise[] = exercises
        .filter((row) => row.name.trim().length > 0)
        .map((row) => ({
          name: row.name.trim(),
          sets: parseOptionalInt(row.sets),
          reps: parseOptionalInt(row.reps),
          weight_lb: parseOptionalNumber(row.weight_lb),
          muscle_groups: parseMuscles(row.muscle_groups),
        }));

      const resolvedSport: Sport =
        category === 'strength' ? 'strength' : category === 'other' ? 'other' : sport;
      const effectiveIntensity: Intensity = category === 'strength' ? 'strength' : intensity;
      const effectiveBasis: IntensityBasis =
        category === 'strength'
          ? 'not_applicable'
          : effectiveIntensity === 'unknown'
            ? 'unknown'
            : intensityBasis === 'described'
              ? 'described'
              : 'reported';

      const parsedZones = zoneDurations.map(parseZoneDuration);
      const payload: Record<string, unknown> = {
        zone_seconds: parsedZones.some(v => v !== null) ? parsedZones : null,
        category,
        sport: resolvedSport,
        strength_focus: category === 'strength' ? strengthFocus : null,
        title: title.trim(),
        notes: Object.fromEntries(NOTE_FIELDS.map(([key]) => [key, typeof notes[key] === 'number' ? notes[key] : String(notes[key] ?? '').trim() || null])),
        intensity: effectiveIntensity,
        intensity_basis: effectiveBasis,
        duration_min: parseOptionalNumber(durationMin),
        distance_mi: parseOptionalNumber(distanceMi),
        pace: pace.trim() || null,
        avg_hr: parseOptionalInt(avgHr),
        max_hr: parseOptionalInt(maxHr),
        avg_watts: parseOptionalNumber(avgWatts),
        elevation_ft: parseOptionalNumber(elevationFt),
        incline_percent: parseOptionalNumber(inclinePct),
        zone_1_2_min: category === 'strength' ? null : parseOptionalNumber(zone12Min),
        zone_3_5_min: category === 'strength' ? null : parseOptionalNumber(zone35Min),
        exercises: cleanedExercises,
      };
      if (editing) {
        payload.id = editing.workout.id;
      }

      await api(`/fitness/day/${date}/workouts`, 'POST', payload);
      onSaved(date);
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyPrompt = async () => {
    setError('');
    setPromptNotice('');
    setBusy(true);
    try {
      const res = await api<{ prompt: string }>('/fitness/prompt');
      setPromptText(res.prompt);
      let copied = false;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(res.prompt);
          copied = true;
        }
      } catch {
        copied = false;
      }
      setPromptNotice(copied ? 'Copied prompt to clipboard!' : 'Prompt loaded below.');
      if (!copied) setShowPromptText(true);
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportJson = async (preview: boolean) => {
    setError('');
    if (!rawJson.trim()) {
      setError('Paste a DayRecord JSON payload first.');
      return;
    }
    setBusy(true);
    try {
      const res = await api<ImportJsonResponse>('/fitness/import-json', 'POST', {
        raw_json: rawJson,
        mode: importMode,
        preview,
      });
      setImportPreview(res);
      if (!preview && res.written) {
        onSaved(res.date);
      }
    } catch (err) {
      setImportPreview(null);
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const isStrength = category === 'strength';

  return (
    <SlideOverDrawer
      open={open}
      ariaLabel={editing ? 'Edit workout' : 'Log workout'}
      onClose={onClose}
    >
      <header className="fit-drawer-head">
        <div className="fit-drawer-head-top">
          <span className="fit-kicker">
            {editing ? 'Update training entry' : 'Training journal'}
          </span>
          <button
            type="button"
            className="fit-drawer-close"
            onClick={onClose}
            aria-label="Close log workout drawer"
          >
            ✕
          </button>
        </div>
        <h2>{editing ? `Edit ${editing.workout.title}` : 'Log workout or rest day'}</h2>
        {!editing && (
          <div className="fit-drawer-tabs" role="tablist" aria-label="Logging mode">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'form'}
              className={`fit-drawer-tab${tab === 'form' ? ' is-active' : ''}`}
              onClick={() => {
                setTab('form');
                setError('');
              }}
            >
              Log Workout / Rest Day
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'json'}
              className={`fit-drawer-tab${tab === 'json' ? ' is-active' : ''}`}
              onClick={() => {
                setTab('json');
                setError('');
              }}
            >
              Paste JSON / ChatGPT Prompt
            </button>
          </div>
        )}
      </header>

      <div className="fit-drawer-body">
        {error && (
          <div role="alert" className="fit-warning">
            {error}
          </div>
        )}

        {tab === 'form' ? (
          <form id="fit-log-form" className="fit-form" onSubmit={handleSubmitForm}>
            {!editing && (
              <div className="fit-segmented" role="group" aria-label="Day entry type">
                <button
                  type="button"
                  aria-pressed={entryType === 'workout'}
                  onClick={() => setEntryType('workout')}
                >
                  Workout
                </button>
                <button
                  type="button"
                  aria-pressed={entryType === 'rest'}
                  onClick={() => setEntryType('rest')}
                >
                  Confirmed Rest Day
                </button>
              </div>
            )}

            <div className="fit-form-grid">
              <label className="fit-field">
                Date
                <input
                  type="date"
                  value={date}
                  disabled={Boolean(editing)}
                  onChange={(e) => setDate(e.target.value)}
                  required
                />
              </label>

              {entryType === 'rest' && !editing ? (
                <label className="fit-field">
                  Source note
                  <input
                    type="text"
                    value={sourceRef}
                    onChange={(e) => setSourceRef(e.target.value)}
                    placeholder="Manual entry"
                  />
                </label>
              ) : (
                <label className="fit-field">
                  Workout title
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={isStrength ? 'Lower-body strength / PT' : 'Easy aerobic run'}
                    required
                  />
                </label>
              )}
            </div>

            {entryType === 'rest' && !editing ? (
              <div className="fit-provenance-box">
                Records an explicitly confirmed rest day with zero workouts. Unlogged dates are
                never assumed to be rest days.
              </div>
            ) : (
              <>
                <div className="fit-classification-fields">
                  <div className="fit-field">
                    <span>Category</span>
                    <div className="fit-sport-pills" role="group" aria-label="Category">
                      {WORKOUT_CATEGORIES.map((c) => (
                        <button
                          type="button"
                          key={c.id}
                          className={`fit-sport-pill fit-cat-pill-${c.id}`}
                          aria-pressed={category === c.id}
                          onClick={() => handleCategoryChange(c.id)}
                        >
                          {c.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {category === 'cardio' && (
                    <div className="fit-field">
                      <span>Sport</span>
                      <div className="fit-sport-pills" role="group" aria-label="Sport">
                        {CARDIO_SPORT_OPTIONS.map((s) => (
                          <button
                            type="button"
                            key={s.id}
                            className="fit-sport-pill"
                            aria-pressed={sport === s.id}
                            onClick={() => handleCardioSportChange(s.id)}
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                      {sport === 'other' && (
                        <small>Counts as Cardio · Other (e.g., rowing, swim, stairmaster).</small>
                      )}
                    </div>
                  )}

                  {category === 'strength' && (
                    <div className="fit-field">
                      <span>Strength focus</span>
                      <div className="fit-sport-pills" role="group" aria-label="Strength focus">
                        {STRENGTH_FOCUS_OPTIONS.map((opt) => (
                          <button
                            type="button"
                            key={opt.id ?? 'unspecified'}
                            className="fit-sport-pill fit-focus-pill"
                            aria-pressed={strengthFocus === opt.id}
                            onClick={() => setStrengthFocus(opt.id)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {category === 'other' && (
                    <p className="fit-muted" style={{ marginTop: 0 }}>
                      Non-cardio, non-strength activity (e.g., mobility, stretching).
                    </p>
                  )}
                </div>

                {NOTE_FIELDS.map(([key, label]) => (
                  <label className="fit-field" key={key}>{label}
                    <textarea value={notes[key] ?? ''} onChange={(e) => setNotes(prev => ({ ...prev, [key]: e.target.value }))} maxLength={2000} />
                  </label>
                ))}

                <div className="fit-form-grid">
                  <label className="fit-field">
                    Intensity
                    {isStrength ? (
                      <input
                        type="text"
                        value="Strength / PT"
                        readOnly
                        disabled
                        aria-label="Intensity (locked to Strength / PT)"
                      />
                    ) : (
                      <select
                        value={intensity}
                        onChange={(e) => handleIntensityChange(e.target.value as Intensity)}
                      >
                        {CATEGORIES.filter((c) => c.id !== 'strength').map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    )}
                    {isStrength && <small>Auto-locked to Strength / PT for strength sessions.</small>}
                  </label>

                  {!isStrength && intensity !== 'unknown' && (
                    <label className="fit-field">
                      Intensity basis
                      <select
                        value={intensityBasis}
                        onChange={(e) => setIntensityBasis(e.target.value as IntensityBasis)}
                      >
                        <option value="reported">Measured / reported</option>
                        <option value="described">Described / estimated</option>
                      </select>
                      <small>Never infer HR zones from average HR alone.</small>
                    </label>
                  )}
                </div>

                <div className="fit-form-grid-3">
                  <label className="fit-field">
                    Duration (min)
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={durationMin}
                      onChange={(e) => setDurationMin(e.target.value)}
                      placeholder="—"
                    />
                  </label>
                  <label className="fit-field">
                    Distance (mi)
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={distanceMi}
                      onChange={(e) => setDistanceMi(e.target.value)}
                      placeholder="—"
                    />
                  </label>
                  <label className="fit-field">
                    Pace / result
                    <input
                      type="text"
                      value={pace}
                      onChange={(e) => setPace(e.target.value)}
                      placeholder="e.g. 8:45 /mi"
                    />
                  </label>
                  <label className="fit-field">
                    Average HR (bpm)
                    <input
                      type="number"
                      min="25"
                      max="250"
                      value={avgHr}
                      onChange={(e) => setAvgHr(e.target.value)}
                      placeholder="—"
                    />
                  </label>
                  <label className="fit-field">
                    Maximum HR (bpm)
                    <input
                      type="number"
                      min="25"
                      max="250"
                      value={maxHr}
                      onChange={(e) => setMaxHr(e.target.value)}
                      placeholder="—"
                    />
                  </label>
                  <label className="fit-field">
                    Average power (W)
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={avgWatts}
                      onChange={(e) => setAvgWatts(e.target.value)}
                      placeholder="—"
                    />
                  </label>
                  <label className="fit-field">
                    Elevation gain (ft)
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={elevationFt}
                      onChange={(e) => setElevationFt(e.target.value)}
                      placeholder="—"
                    />
                  </label>
                  <label className="fit-field">
                    Incline (%)
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      value={inclinePct}
                      onChange={(e) => setInclinePct(e.target.value)}
                      placeholder="—"
                    />
                  </label>
                </div>

                <p className="fit-muted">Heart rate zones · enter mm:ss, hh:mm:ss, or minutes. Individual zones take precedence over combined totals.</p>
                <div className="fit-zone-inputs" role="group" aria-label="Heart rate zone durations">
                  {zoneDurations.map((value, i) => <label className="fit-field" key={i}>Z{i + 1}<input type="text" inputMode="decimal" placeholder="mm:ss or min" aria-label={`Zone ${i + 1} duration`} value={value} onChange={e => setZoneDurations(prev => prev.map((v, j) => j === i ? e.target.value : v))} /></label>)}
                </div>
                {!isStrength && (
                  <div className="fit-form-grid">
                    <label className="fit-field">
                      Reported Z1–2 (min)
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={zone12Min}
                        onChange={(e) => setZone12Min(e.target.value)}
                        placeholder="Only if measured"
                      />
                    </label>
                    <label className="fit-field">
                      Reported Z3–5 (min)
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={zone35Min}
                        onChange={(e) => setZone35Min(e.target.value)}
                        placeholder="Only if measured"
                      />
                    </label>
                  </div>
                )}

                {showExerciseSection ? (
                  <div className="fit-exercise-builder" aria-label="Exercise builder">
                    <div className="fit-section-head">
                      <div>
                        <span className="fit-coverage-subhead">Exercises</span>
                      </div>
                      <button
                        type="button"
                        className="fit-quiet"
                        onClick={() =>
                          setExercises((prev) => [
                            ...prev,
                            { name: '', sets: '', reps: '', weight_lb: '', muscle_groups: '' },
                          ])
                        }
                      >
                        + Add exercise
                      </button>
                    </div>

                    {exercises.length === 0 && (
                      <p className="fit-muted">
                        Add strength or PT movements with optional sets, reps, weight, and muscle
                        groups.
                      </p>
                    )}

                    {exercises.map((row, idx) => {
                      const activeMuscles = new Set(
                        parseMuscles(row.muscle_groups).map((m) => m.toLowerCase()),
                      );
                      return (
                        <div className="fit-exercise-row" key={idx}>
                          <div className="fit-exercise-row-head">
                            <input
                              type="text"
                              aria-label={`Exercise ${idx + 1} name`}
                              placeholder="Exercise name (e.g. Bulgarian split squats)"
                              value={row.name}
                              onChange={(e) =>
                                setExercises((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, name: e.target.value } : r,
                                  ),
                                )
                              }
                            />
                            <button
                              type="button"
                              className="fit-quiet"
                              aria-label={`Remove exercise ${idx + 1}`}
                              onClick={() =>
                                setExercises((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              ✕
                            </button>
                          </div>

                          <div className="fit-form-grid-3">
                            <label className="fit-field">
                              Sets
                              <input
                                type="number"
                                min="1"
                                max="100"
                                aria-label={`Exercise ${idx + 1} sets`}
                                value={row.sets}
                                onChange={(e) =>
                                  setExercises((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, sets: e.target.value } : r,
                                    ),
                                  )
                                }
                                placeholder="—"
                              />
                            </label>
                            <label className="fit-field">
                              Reps
                              <input
                                type="number"
                                min="1"
                                max="1000"
                                aria-label={`Exercise ${idx + 1} reps`}
                                value={row.reps}
                                onChange={(e) =>
                                  setExercises((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, reps: e.target.value } : r,
                                    ),
                                  )
                                }
                                placeholder="—"
                              />
                            </label>
                            <label className="fit-field">
                              Weight (lb)
                              <input
                                type="number"
                                step="any"
                                min="0"
                                aria-label={`Exercise ${idx + 1} weight`}
                                value={row.weight_lb}
                                onChange={(e) =>
                                  setExercises((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, weight_lb: e.target.value } : r,
                                    ),
                                  )
                                }
                                placeholder="—"
                              />
                            </label>
                          </div>

                          <label className="fit-field">
                            Muscle groups (comma-separated)
                            <input
                              type="text"
                              aria-label={`Exercise ${idx + 1} muscle groups`}
                              value={row.muscle_groups}
                              onChange={(e) =>
                                setExercises((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, muscle_groups: e.target.value } : r,
                                  ),
                                )
                              }
                              placeholder="Quads, Glutes"
                            />
                          </label>

                          <div className="fit-preset-chips">
                            {MUSCLE_PRESETS.map((preset) => (
                              <button
                                type="button"
                                key={preset}
                                className={`fit-preset-chip${
                                  activeMuscles.has(preset.toLowerCase()) ? ' is-selected' : ''
                                }`}
                                onClick={() => toggleMusclePreset(idx, preset)}
                              >
                                {preset}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div>
                    <button
                      type="button"
                      className="fit-quiet"
                      onClick={() => {
                        setShowExerciseSection(true);
                        if (exercises.length === 0) {
                          setExercises([
                            { name: '', sets: '', reps: '', weight_lb: '', muscle_groups: '' },
                          ]);
                        }
                      }}
                    >
                      + Add exercises (optional)
                    </button>
                  </div>
                )}
              </>
            )}
          </form>
        ) : (
          <div className="fit-form">
            <div className="fit-prompt-box">
              <div className="fit-prompt-actions">
                <button
                  type="button"
                  className="fit-quiet"
                  disabled={busy}
                  onClick={handleCopyPrompt}
                >
                  Copy ChatGPT Logging Prompt
                </button>
                {promptText && (
                  <button
                    type="button"
                    className="fit-quiet"
                    onClick={() => setShowPromptText((v) => !v)}
                  >
                    {showPromptText ? 'Hide prompt' : 'Show prompt'}
                  </button>
                )}
                {promptNotice && (
                  <span role="status" className="fit-kicker">
                    {promptNotice}
                  </span>
                )}
              </div>
              {showPromptText && promptText && <div className="fit-prompt-text">{promptText}</div>}
            </div>

            <label className="fit-field">
              Paste DayRecord JSON
              <textarea
                rows={10}
                aria-label="Paste DayRecord JSON"
                placeholder='{"schema_version": 1, "date": "2026-12-20", "status": "workouts", ...}'
                value={rawJson}
                onChange={(e) => {
                  setRawJson(e.target.value);
                  setImportPreview(null);
                }}
              />
              <small>Supports raw JSON or fenced ```json blocks. Validated against day.schema.json.</small>
            </label>

            <div className="fit-field">
              <span>Import mode</span>
              <div className="fit-segmented" role="group" aria-label="Import mode">
                <button
                  type="button"
                  aria-pressed={importMode === 'merge'}
                  onClick={() => {
                    setImportMode('merge');
                    setImportPreview(null);
                  }}
                >
                  Merge with existing day
                </button>
                <button
                  type="button"
                  aria-pressed={importMode === 'replace'}
                  onClick={() => {
                    setImportMode('replace');
                    setImportPreview(null);
                  }}
                >
                  Replace day
                </button>
              </div>
            </div>

            <div className="fit-drawer-footer-actions">
              <button
                type="button"
                className="fit-quiet"
                disabled={busy || !rawJson.trim()}
                onClick={() => void handleImportJson(true)}
              >
                Validate &amp; Preview
              </button>
              <button
                type="button"
                className="fit-primary-btn"
                disabled={busy || !rawJson.trim()}
                onClick={() => void handleImportJson(false)}
              >
                Save to Journal
              </button>
            </div>

            {importPreview && (
              <div className="fit-import-preview" aria-label="Import validation preview">
                <div>
                  <span className="fit-kicker">Validated preview</span>
                  <h3>
                    {dateLabel(importPreview.date, 'long')}, {importPreview.date.slice(0, 4)} ·{' '}
                    {importPreview.result.status === 'rest'
                      ? 'Confirmed rest day'
                      : `${importPreview.result.workouts.length} ${
                          importPreview.result.workouts.length === 1 ? 'workout' : 'workouts'
                        }`}
                  </h3>
                </div>
                <div className="fit-import-badges">
                  {importPreview.added_ids.length > 0 && (
                    <span className="fit-badge is-added">
                      +{importPreview.added_ids.length} added
                    </span>
                  )}
                  {importPreview.updated_ids.length > 0 && (
                    <span className="fit-badge is-updated">
                      {importPreview.updated_ids.length} updated
                    </span>
                  )}
                  {importPreview.preserved_ids.length > 0 && (
                    <span className="fit-badge is-preserved">
                      {importPreview.preserved_ids.length} preserved
                    </span>
                  )}
                  {importPreview.removed_ids.length > 0 && (
                    <span className="fit-badge is-removed">
                      -{importPreview.removed_ids.length} removed
                    </span>
                  )}
                </div>
                {importPreview.result.workouts.length > 0 && (
                  <div className="fit-import-workout-list">
                    {importPreview.result.workouts.map((w) => (
                      <div className="fit-import-workout-item" key={w.id}>
                        <strong>{w.title}</strong>
                        <span>
                          {classificationBadge(w)} · {intensityLabel(w)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {tab === 'form' && (
        <footer className="fit-drawer-footer">
          <button type="button" className="fit-quiet" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="fit-log-form" className="fit-primary-btn" disabled={busy}>
            {busy
              ? 'Saving…'
              : editing
                ? 'Save changes'
                : entryType === 'rest'
                  ? 'Mark Rest Day'
                  : 'Save workout'}
          </button>
        </footer>
      )}
    </SlideOverDrawer>
  );
}

/* ==========================================================================
   3. Exercise Progression History Drawer
   ========================================================================== */

function ExerciseProgressionCard({
  item,
  onJumpToDate,
}: {
  item: ExerciseProgressionItem;
  onJumpToDate: (isoDate: string) => void;
}) {
  const weights = item.history
    .map((h) => h.weight_lb)
    .filter((w): w is number => w != null);
  const weightDelta =
    weights.length >= 2 ? Number((weights[0] - weights[weights.length - 1]).toFixed(1)) : null;

  return (
    <article className="fit-progression-card">
      <div className="fit-progression-head">
        <div>
          <h3>{item.name}</h3>
          <p className="fit-progression-meta">
            {item.count} {item.count === 1 ? 'session' : 'sessions'} logged · last trained{' '}
            {item.days_since === 0
              ? 'today'
              : item.days_since === 1
                ? '1 day ago'
                : `${item.days_since} days ago`}
            {weightDelta != null && weightDelta !== 0
              ? ` · ${weightDelta > 0 ? '+' : ''}${weightDelta} lb trend`
              : ''}
          </p>
          {item.muscle_groups.length > 0 && (
            <div className="fit-tag-row">
              {item.muscle_groups.map((mg) => (
                <span className="fit-tag" key={mg}>
                  {mg}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="fit-history-rows">
        {item.history.slice(0, 12).map((h, idx) => {
          const rx = formatExercisePrescription(h);
          return (
            <div className="fit-history-row" key={`${h.date}-${h.workout_id}-${idx}`}>
              <div>
                <button
                  type="button"
                  className="fit-history-date-btn"
                  onClick={() => onJumpToDate(h.date)}
                >
                  {dateLabel(h.date, 'short')}, {h.date.slice(0, 4)}
                </button>{' '}
                <span className="fit-muted">· {h.workout_title}</span>
              </div>
              <span className="fit-history-prescription">{rx || 'Logged'}</span>
            </div>
          );
        })}
      </div>
    </article>
  );
}

export function ExerciseProgressionDrawer({
  open,
  initialName,
  initialMuscle,
  onClose,
  onJumpToDate,
}: {
  open: boolean;
  initialName?: string;
  initialMuscle?: string;
  onClose: () => void;
  onJumpToDate: (isoDate: string) => void;
}) {
  const [nameQuery, setNameQuery] = useState(initialName || '');
  const [muscleFilter, setMuscleFilter] = useState(initialMuscle || '');
  const [payload, setPayload] = useState<ExercisesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setNameQuery(initialName || '');
    setMuscleFilter(initialMuscle || '');
  }, [open, initialName, initialMuscle]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError('');
    const params = new URLSearchParams();
    if (nameQuery.trim()) params.set('name', nameQuery.trim());
    if (muscleFilter.trim()) params.set('muscle', muscleFilter.trim());
    const qs = params.toString();
    api<ExercisesResponse>(`/fitness/exercises${qs ? `?${qs}` : ''}`)
      .then((res) => {
        if (alive) setPayload(res);
      })
      .catch((err) => {
        if (alive) setError(formatApiError(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, nameQuery, muscleFilter]);

  const exercises = payload?.exercises || [];
  const muscles = payload?.muscle_recency || [];

  return (
    <SlideOverDrawer open={open} ariaLabel="Exercise progression history" onClose={onClose}>
      <header className="fit-drawer-head">
        <div className="fit-drawer-head-top">
          <span className="fit-kicker">Strength &amp; PT progression</span>
          <button
            type="button"
            className="fit-drawer-close"
            onClick={onClose}
            aria-label="Close exercise history"
          >
            ✕
          </button>
        </div>
        <h2>{muscleFilter ? `${muscleFilter} exercises` : 'Exercise History'}</h2>
      </header>

      <div className="fit-drawer-body">
        <label className="fit-field">
          Search exercises
          <input
            type="search"
            value={nameQuery}
            onChange={(e) => setNameQuery(e.target.value)}
            placeholder="e.g. Single-leg RDL, Calf raises, Push-ups…"
          />
        </label>

        {muscles.length > 0 && (
          <div className="fit-preset-chips" role="group" aria-label="Filter by muscle group">
            <button
              type="button"
              className={`fit-preset-chip${!muscleFilter ? ' is-selected' : ''}`}
              onClick={() => setMuscleFilter('')}
            >
              All muscles
            </button>
            {muscles.map((m) => (
              <button
                type="button"
                key={m.muscle_group}
                className={`fit-preset-chip${
                  muscleFilter.toLowerCase() === m.muscle_group.toLowerCase() ? ' is-selected' : ''
                }`}
                onClick={() =>
                  setMuscleFilter(
                    muscleFilter.toLowerCase() === m.muscle_group.toLowerCase()
                      ? ''
                      : m.muscle_group,
                  )
                }
              >
                {m.muscle_group}
              </button>
            ))}
          </div>
        )}

        {loading && <p className="fit-muted">Loading exercise progression…</p>}
        {error && (
          <div role="alert" className="fit-warning">
            {error}
          </div>
        )}
        {!loading && !error && exercises.length === 0 && (
          <p className="fit-muted">No logged exercises match the current filter.</p>
        )}

        <div className="fit-progression-list">
          {exercises.map((item) => (
            <ExerciseProgressionCard
              key={item.name}
              item={item}
              onJumpToDate={(iso) => {
                onClose();
                onJumpToDate(iso);
              }}
            />
          ))}
        </div>
      </div>
    </SlideOverDrawer>
  );
}

/* ==========================================================================
   4. Race Countdown & Weekly Targets Editor Drawer
   ========================================================================== */

export function TargetsDrawer({
  open,
  goals,
  today,
  onClose,
  onSaved,
}: {
  open: boolean;
  goals: FitnessGoals;
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [runTarget, setRunTarget] = useState('');
  const [strengthTarget, setStrengthTarget] = useState('');
  const [activeDaysTarget, setActiveDaysTarget] = useState('');
  const [races, setRaces] = useState<RaceGoal[]>([]);

  const [newRaceTitle, setNewRaceTitle] = useState('');
  const [newRaceDate, setNewRaceDate] = useState('');
  const [newRaceDist, setNewRaceDist] = useState('');
  const [newRaceNotes, setNewRaceNotes] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setRunTarget(goals.weekly_run_miles_target != null ? String(goals.weekly_run_miles_target) : '');
    setStrengthTarget(
      goals.weekly_strength_sessions_target != null
        ? String(goals.weekly_strength_sessions_target)
        : '',
    );
    setActiveDaysTarget(
      goals.weekly_active_days_target != null ? String(goals.weekly_active_days_target) : '',
    );
    setRaces(goals.races || []);
    setNewRaceTitle('');
    setNewRaceDate('');
    setNewRaceDist('');
    setNewRaceNotes('');
    setError('');
  }, [open, goals]);

  const handleAddRace = () => {
    if (!newRaceTitle.trim() || !newRaceDate) {
      setError('Enter both a race title and race date to add a race.');
      return;
    }
    setError('');
    setRaces((prev) => [
      ...prev,
      {
        title: newRaceTitle.trim(),
        date: newRaceDate,
        distance_mi: parseOptionalNumber(newRaceDist),
        notes: newRaceNotes.trim(),
      },
    ]);
    setNewRaceTitle('');
    setNewRaceDate('');
    setNewRaceDist('');
    setNewRaceNotes('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);

    const finalRaces = [...races];
    if (newRaceTitle.trim() && newRaceDate) {
      finalRaces.push({
        title: newRaceTitle.trim(),
        date: newRaceDate,
        distance_mi: parseOptionalNumber(newRaceDist),
        notes: newRaceNotes.trim(),
      });
    }

    try {
      await api('/fitness/goals', 'PUT', {
        weekly_run_miles_target: parseOptionalNumber(runTarget),
        weekly_strength_sessions_target: parseOptionalInt(strengthTarget),
        weekly_active_days_target: parseOptionalInt(activeDaysTarget),
        races: finalRaces.map((r) => ({
          id: r.id || null,
          title: r.title,
          date: r.date,
          distance_mi: r.distance_mi ?? null,
          notes: r.notes || '',
        })),
      });
      onSaved();
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SlideOverDrawer open={open} ariaLabel="Edit training targets and races" onClose={onClose}>
      <header className="fit-drawer-head">
        <div className="fit-drawer-head-top">
          <span className="fit-kicker">Goals &amp; race calendar</span>
          <button
            type="button"
            className="fit-drawer-close"
            onClick={onClose}
            aria-label="Close targets editor"
          >
            ✕
          </button>
        </div>
        <h2>Training targets &amp; races</h2>
      </header>

      <div className="fit-drawer-body">
        {error && (
          <div role="alert" className="fit-warning">
            {error}
          </div>
        )}

        <form id="fit-targets-form" className="fit-form" onSubmit={handleSave}>
          <p className="fit-coverage-subhead">Weekly training targets (leave blank to clear)</p>
          <div className="fit-form-grid-3">
            <label className="fit-field">
              Run miles / wk
              <input
                type="number"
                step="any"
                min="0"
                value={runTarget}
                onChange={(e) => setRunTarget(e.target.value)}
                placeholder="e.g. 30"
              />
            </label>
            <label className="fit-field">
              Strength / wk
              <input
                type="number"
                min="0"
                max="30"
                value={strengthTarget}
                onChange={(e) => setStrengthTarget(e.target.value)}
                placeholder="e.g. 2"
              />
            </label>
            <label className="fit-field">
              Active days / wk
              <input
                type="number"
                min="0"
                max="7"
                value={activeDaysTarget}
                onChange={(e) => setActiveDaysTarget(e.target.value)}
                placeholder="e.g. 5"
              />
            </label>
          </div>

          <p className="fit-coverage-subhead">Upcoming races</p>
          {races.length > 0 ? (
            <div className="fit-race-edit-list">
              {races.map((r, idx) => (
                <div className="fit-race-edit-item" key={r.id || `${r.title}-${idx}`}>
                  <div>
                    <strong>{r.title}</strong>
                    <div className="fit-progression-meta">
                      {dateLabel(r.date, 'long')}, {r.date.slice(0, 4)}
                      {r.distance_mi != null ? ` · ${fmt(r.distance_mi)} mi` : ''}
                      {r.notes ? ` · ${r.notes}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="fit-danger-btn"
                    aria-label={`Remove race ${r.title}`}
                    onClick={() => setRaces((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="fit-muted">No races configured yet.</p>
          )}

          <div className="fit-race-add-box">
            <span className="fit-coverage-subhead">Add race</span>
            <div className="fit-form-grid">
              <label className="fit-field">
                Race title
                <input
                  type="text"
                  value={newRaceTitle}
                  onChange={(e) => setNewRaceTitle(e.target.value)}
                  placeholder="e.g. Fall Marathon"
                />
              </label>
              <label className="fit-field">
                Race date
                <input
                  type="date"
                  min={today}
                  value={newRaceDate}
                  onChange={(e) => setNewRaceDate(e.target.value)}
                />
              </label>
              <label className="fit-field">
                Distance (mi, optional)
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={newRaceDist}
                  onChange={(e) => setNewRaceDist(e.target.value)}
                  placeholder="26.2"
                />
              </label>
              <label className="fit-field">
                Notes (optional)
                <input
                  type="text"
                  value={newRaceNotes}
                  onChange={(e) => setNewRaceNotes(e.target.value)}
                  placeholder="A-race goal"
                />
              </label>
            </div>
            <div>
              <button type="button" className="fit-quiet" onClick={handleAddRace}>
                + Add race
              </button>
            </div>
          </div>
        </form>
      </div>

      <footer className="fit-drawer-footer">
        <button type="button" className="fit-quiet" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" form="fit-targets-form" className="fit-primary-btn" disabled={busy}>
          {busy ? 'Saving…' : 'Save targets'}
        </button>
      </footer>
    </SlideOverDrawer>
  );
}
