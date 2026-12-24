export type WorkoutNotes = {
  goal: string | null;
  rpe: string | number | null;
  readiness: string | null;
  session_feedback: string | null;
  context: string | null;
};

export type Intensity = 'z1-2' | 'z3-5' | 'mixed' | 'strength' | 'unknown';
export type Sport = 'run' | 'bike' | 'walk' | 'strength' | 'other';
export type IntensityBasis = 'reported' | 'described' | 'unknown' | 'not_applicable';
export type WorkoutCategory = 'cardio' | 'strength' | 'other';
export type StrengthFocus = 'upper' | 'lower' | 'both';

export type Exercise = {
  name: string;
  sets: number | null;
  reps: number | null;
  weight_lb: number | null;
  muscle_groups: string[];
};

export type Workout = {
  id: string;
  sport: Sport;
  category?: WorkoutCategory | null;
  strength_focus?: StrengthFocus | null;
  title: string;
  notes?: WorkoutNotes | string | null;
  intensity: Intensity;
  intensity_basis: IntensityBasis;
  duration_min: number | null;
  distance_mi: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  avg_watts: number | null;
  elevation_ft: number | null;
  incline_percent: number | null;
  pace: string | null;
  zone_seconds?: (number | null)[] | null;
  zone_1_2_min: number | null;
  zone_3_5_min: number | null;
  exercises: Exercise[];
};

export type DayRecord = {
  schema_version?: number;
  date?: string;
  status: 'rest' | 'workouts';
  source?: 'chat' | 'workbook' | 'manual';
  confidence: 'confirmed' | 'reconstructed' | string;
  source_ref: string;
  workouts: Workout[];
};

export type Day = {
  date: string;
  record: DayRecord | null;
};

const CARDIO_SPORTS: Sport[] = ['run', 'bike', 'walk'];

/** Explicit category, else derived from sport (legacy logs omit it). Mirrors backend Workout.effective_category. */
export function workoutCategory(w: Pick<Workout, 'sport' | 'category'>): WorkoutCategory {
  if (w.category) return w.category;
  if (CARDIO_SPORTS.includes(w.sport)) return 'cardio';
  return w.sport === 'strength' ? 'strength' : 'other';
}

const SPORT_LABEL: Record<Sport, string> = {
  run: 'Run',
  bike: 'Bike',
  walk: 'Walk',
  strength: 'Strength',
  other: 'Other',
};

const FOCUS_LABEL: Record<StrengthFocus, string> = { upper: 'Upper', lower: 'Lower', both: 'Both' };

/** Subtle classification badge text such as `Cardio · Bike` or `Strength · Upper`. */
export function classificationBadge(w: Pick<Workout, 'sport' | 'category' | 'strength_focus'>): string {
  const category = workoutCategory(w);
  if (category === 'cardio') {
    return w.sport === 'other' ? 'Cardio · Other' : `Cardio · ${SPORT_LABEL[w.sport]}`;
  }
  if (category === 'strength') {
    return w.strength_focus ? `Strength · ${FOCUS_LABEL[w.strength_focus]}` : 'Strength';
  }
  return 'Other';
}

export type CardioBreakdown = { run: number; bike: number; walk: number; other: number };
export type StrengthBreakdown = { upper: number; lower: number; both: number };

export type WeeklyTally = {
  strength: number;
  cardio: number;
  rest: number;
};

export function computeWeeklyTally(days: Day[]): WeeklyTally {
  let strength = 0;
  let cardio = 0;
  let rest = 0;

  for (const day of days) {
    // Only explicitly confirmed rest days count; unlogged (including future) days are never assumed to be rest.
    if (day.record?.status === 'rest') rest += 1;
    const workouts = day.record?.status === 'rest' ? [] : day.record?.workouts || [];
    for (const w of workouts) {
      const category = workoutCategory(w);
      if (category === 'strength') strength += 1;
      else if (category === 'cardio') cardio += 1;
    }
  }

  return { strength, cardio, rest };
}

export type Summary = {
  start: string;
  sessions: number;
  active_days: number;
  rest_days: number;
  recorded_days: number;
  categories: Record<Intensity, number>;
  cardio_count?: number;
  cardio_breakdown?: CardioBreakdown;
  strength_count?: number;
  strength_breakdown?: StrengthBreakdown;
  duration_min: number | null;
  timed_sessions: number;
  zone_seconds?: number[] | null;
  zone_1_2_min: number | null;
  zone_3_5_min: number | null;
  estimated_zone_1_2_min?: number | null;
  estimated_zone_3_5_min?: number | null;
  zones_estimated?: boolean;
  avg_hr?: number | null;
  hr_sessions_count?: number;
  run_miles: number | null;
  longest_run_mi: number | null;
  bike_min: number | null;
  walk_min: number | null;
  muscle_groups: Record<string, number>;
  archive_run_miles: number | null;
};

export type RaceGoal = {
  id?: string | null;
  title: string;
  date: string;
  distance_mi: number | null;
  notes: string;
  days_remaining?: number;
};

export type FitnessGoals = {
  weekly_run_miles_target: number | null;
  weekly_strength_sessions_target: number | null;
  weekly_active_days_target: number | null;
  races: RaceGoal[];
  upcoming_races: RaceGoal[];
};

export type MuscleRecencyItem = {
  muscle_group: string;
  sessions_30d: number;
  sessions_total: number;
  last_date: string;
  days_since: number;
};

export type HeatmapCell = {
  date: string;
  week_start: string;
  status: 'unlogged' | 'rest' | 'workouts';
  sessions: number;
  duration_min: number | null;
  run_miles: number | null;
  primary_intensity: Intensity | null;
};

export type FitnessDashboardData = {
  today: string;
  week: string;
  days: Day[];
  summary: Summary;
  trends: Summary[];
  all_trends?: Summary[];
  zone_2_hr_ceiling_bpm?: number;
  earliest: string;
  latest: string;
  warnings: string[];
  goals?: FitnessGoals;
  muscle_recency?: MuscleRecencyItem[];
  heatmap_84d?: HeatmapCell[];
};

export type ExerciseHistoryEntry = {
  date: string;
  workout_id: string;
  workout_title: string;
  sets: number | null;
  reps: number | null;
  weight_lb: number | null;
  muscle_groups: string[];
};

export type ExerciseProgressionItem = {
  name: string;
  count: number;
  last_date: string;
  days_since: number;
  muscle_groups: string[];
  latest_sets: number | null;
  latest_reps: number | null;
  latest_weight_lb: number | null;
  history: ExerciseHistoryEntry[];
};

export type ExercisesResponse = {
  today: string;
  exercises: ExerciseProgressionItem[];
  muscle_recency: MuscleRecencyItem[];
};

export type ImportJsonResponse = {
  date: string;
  mode: 'merge' | 'replace';
  preview: boolean;
  written: boolean;
  has_existing: boolean;
  existing_status: 'workouts' | 'rest' | null;
  existing_workout_count: number;
  incoming_status: 'workouts' | 'rest';
  incoming_workout_count: number;
  added_ids: string[];
  updated_ids: string[];
  preserved_ids: string[];
  removed_ids: string[];
  incoming: DayRecord;
  existing: DayRecord | null;
  result: DayRecord;
};

export type FitnessJumpCommand = {
  seq: number;
  week?: string | null;
  workoutId?: string | null;
  date?: string | null;
};

export const CATEGORIES: { id: Intensity; label: string }[] = [
  { id: 'z1-2', label: 'Zone 1–2' },
  { id: 'z3-5', label: 'Zone 3–5' },
  { id: 'strength', label: 'Strength / PT' },
  { id: 'mixed', label: 'Mixed' },
  { id: 'unknown', label: 'Unclassified' },
];

export const SPORTS: { id: Sport; label: string }[] = [
  { id: 'run', label: 'Run' },
  { id: 'bike', label: 'Bike' },
  { id: 'walk', label: 'Walk' },
  { id: 'strength', label: 'Strength' },
  { id: 'other', label: 'Other' },
];

export const WORKOUT_CATEGORIES: { id: WorkoutCategory; label: string }[] = [
  { id: 'cardio', label: 'Cardio' },
  { id: 'strength', label: 'Strength' },
  { id: 'other', label: 'Other' },
];

export const CARDIO_SPORT_OPTIONS: { id: Sport; label: string }[] = [
  { id: 'run', label: 'Run' },
  { id: 'bike', label: 'Bike' },
  { id: 'walk', label: 'Walk' },
  { id: 'other', label: 'Other' },
];

export const STRENGTH_FOCUS_OPTIONS: { id: StrengthFocus | null; label: string }[] = [
  { id: 'upper', label: 'Upper' },
  { id: 'lower', label: 'Lower' },
  { id: 'both', label: 'Both' },
  { id: null, label: 'Unspecified' },
];

const ZERO_CARDIO: CardioBreakdown = { run: 0, bike: 0, walk: 0, other: 0 };
const ZERO_STRENGTH: StrengthBreakdown = { upper: 0, lower: 0, both: 0 };

/** Weekly classification totals with safe fallbacks for summaries from older payloads. */
export function classificationTotals(s: Summary) {
  return {
    cardio: s.cardio_count ?? 0,
    cardioBreakdown: s.cardio_breakdown ?? ZERO_CARDIO,
    strength: s.strength_count ?? s.categories.strength,
    strengthBreakdown: s.strength_breakdown ?? ZERO_STRENGTH,
  };
}

export const MUSCLE_PRESETS = [
  'Quads',
  'Glutes',
  'Hamstrings',
  'Calves',
  'Core',
  'Hips',
  'Back',
  'Chest',
  'Shoulders',
  'Biceps',
  'Triceps',
];

export function fmt(n: number | null | undefined, digits = 1): string {
  return n == null ? '—' : Number(n.toFixed(digits)).toLocaleString();
}

export function metric(n: number | null | undefined, unit: string): string {
  return n == null ? '—' : `${fmt(n)} ${unit}`;
}

export function utcDate(s: string): Date {
  return new Date(`${s}T12:00:00Z`);
}

export function shiftDate(s: string, days: number): string {
  const d = utcDate(s);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function dateLabel(s: string, style: 'short' | 'long' = 'short'): string {
  return utcDate(s).toLocaleDateString('en-US', {
    month: style,
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function weekLabel(s: string): string {
  const end = shiftDate(s, 6);
  return `${dateLabel(s)} – ${dateLabel(end)}, ${end.slice(0, 4)}`;
}

export function compactWeekRange(startIso: string, endIso: string): string {
  const start = utcDate(startIso);
  const end = utcDate(endIso);
  const startMonth = start.toLocaleDateString('en-US', {
    month: 'short',
    timeZone: 'UTC',
  });
  const endMonth = end.toLocaleDateString('en-US', {
    month: 'short',
    timeZone: 'UTC',
  });
  const startDay = start.getUTCDate();
  const endDay = end.getUTCDate();
  if (
    start.getUTCMonth() === end.getUTCMonth() &&
    start.getUTCFullYear() === end.getUTCFullYear()
  ) {
    return `${startMonth} ${startDay}–${endDay}`;
  }
  return `${startMonth} ${startDay}–${endMonth} ${endDay}`;
}

export function accessibleWeekRange(startIso: string, endIso: string): string {
  const startYear = startIso.slice(0, 4);
  const endYear = endIso.slice(0, 4);
  if (startYear === endYear) {
    return `Week of ${dateLabel(startIso)} – ${dateLabel(endIso)}, ${endYear}`;
  }
  return `Week of ${dateLabel(startIso)}, ${startYear} – ${dateLabel(endIso)}, ${endYear}`;
}

export function intensityLabel(w: Pick<Workout, 'intensity' | 'intensity_basis'>): string {
  const label = CATEGORIES.find((c) => c.id === w.intensity)?.label || 'Unclassified';
  return w.intensity_basis === 'described' ? `${label} · estimated` : label;
}

export function formatExercisePrescription(e: {
  sets: number | null;
  reps: number | null;
  weight_lb: number | null;
}): string {
  const parts: string[] = [];
  if (e.sets != null && e.reps != null) {
    parts.push(`${e.sets} × ${e.reps}`);
  } else {
    if (e.sets != null) parts.push(`${e.sets} sets`);
    if (e.reps != null) parts.push(`${e.reps} reps`);
  }
  if (e.weight_lb != null) {
    parts.push(`${fmt(e.weight_lb)} lb`);
  }
  return parts.join(' · ');
}

export function formatApiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.message === 'string') {
        const errs = Array.isArray(parsed.errors)
          ? parsed.errors
              .map((e: { loc?: string[]; msg?: string }) => {
                const loc = Array.isArray(e.loc) && e.loc.length ? `${e.loc.join('.')}: ` : '';
                return `${loc}${e.msg || ''}`.trim();
              })
              .filter(Boolean)
          : [];
        return errs.length ? `${parsed.message} (${errs.join('; ')})` : parsed.message;
      }
      if (Array.isArray(parsed)) {
        const lines = parsed
          .map((e: { loc?: (string | number)[]; msg?: string }) => {
            const loc = Array.isArray(e.loc) && e.loc.length ? `${e.loc.join('.')}: ` : '';
            return `${loc}${e.msg || ''}`.trim();
          })
          .filter(Boolean);
        if (lines.length) return lines.join('; ');
      }
    }
  } catch {
    // Plain text message
  }
  return raw;
}

export function formatZoneSeconds(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function parseZoneDuration(input: string): number | null {
  const value = input.trim();
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.round(Number(value) * 60);
  const parts = value.split(':');
  if ((parts.length !== 2 && parts.length !== 3) || !/^\d+$/.test(parts[0]) || parts.slice(1).some(p => !/^[0-5]\d$/.test(p))) throw new Error('Use mm:ss, hh:mm:ss, or minutes for each zone.');
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}
