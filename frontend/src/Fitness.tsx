import React, { useEffect, useRef, useState } from 'react';
import GarminRecovery from './GarminRecovery';
import { api } from './academicShared';
import './fitness.css';
import {
  ExerciseProgressionDrawer,
  LogWorkoutDrawer,
  TargetsDrawer,
  WorkoutDetailDrawer,
} from './FitnessDrawers';
import {
  accessibleWeekRange,
  CATEGORIES,
  classificationTotals,
  compactWeekRange,
  computeWeeklyTally,
  dateLabel,
  fmt,
  formatZoneSeconds,
  intensityLabel,
  metric,
  shiftDate,
  utcDate,
  weekLabel,
} from './fitnessTypes';
import type {
  Day,
  FitnessDashboardData,
  FitnessGoals,
  FitnessJumpCommand,
  HeatmapCell,
  Summary,
  Workout,
} from './fitnessTypes';

export type { FitnessJumpCommand };

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
type TrendMode = 'miles' | 'time' | 'zones' | 'sessions';

const EMPTY_GOALS: FitnessGoals = {
  weekly_run_miles_target: null,
  weekly_strength_sessions_target: null,
  weekly_active_days_target: null,
  races: [],
  upcoming_races: [],
};

function mondayOf(isoDate: string): string {
  const d = utcDate(isoDate);
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0..Sun=6
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

function primary(w: Workout): string {
  if (w.distance_mi != null) return metric(w.distance_mi, 'mi');
  if (w.duration_min != null) return metric(w.duration_min, 'min');
  if (w.exercises.length) {
    return `${w.exercises.length} ${w.exercises.length === 1 ? 'exercise' : 'exercises'}`;
  }
  return 'Session logged';
}

function SportIcon({ sport }: { sport: Workout['sport'] }) {
  const path = {
    run: (
      <>
        <circle cx="15" cy="4" r="2" />
        <path d="m11 21 3-7-4-3 2-4 4 4 4 1M4 17l4-2 2-4M10 7l-4 3" />
      </>
    ),
    bike: (
      <>
        <circle cx="5.5" cy="17" r="4" />
        <circle cx="18.5" cy="17" r="4" />
        <path d="m5.5 17 5-8 4 8h-9M10.5 9h5l3 8M8 7h4M15 5h3" />
      </>
    ),
    walk: (
      <>
        <circle cx="13" cy="4" r="2" />
        <path d="m10 22 3-8-3-4 2-4 4 4 3 1M5 21l4-6 1-5M10 7l-4 4" />
      </>
    ),
    strength: <path d="M3 9v6m4-9v12m10-12v12m4-9v6M7 12h10" />,
    other: <path d="M3 12h4l3-6 4 12 3-6h4" />,
  }[sport];

  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {path}
    </svg>
  );
}

function SessionCard({
  w,
  selected,
  onClick,
  onEdit,
}: {
  w: Workout;
  selected: boolean;
  onClick: () => void;
  onEdit: () => void;
}) {
  return (
    <div className={`fit-session fit-${w.intensity}${selected ? ' fit-selected' : ''}`}>
      <button
        type="button"
        className="fit-session-main"
        aria-pressed={selected}
        onClick={onClick}
      >
        <span className="fit-session-top">
          <SportIcon sport={w.sport} />
          <span>{w.intensity_basis === 'described' ? 'Est.' : ''}</span>
        </span>
        <strong>{w.title}</strong>
        <span className="fit-session-primary">{primary(w)}</span>
        {w.avg_hr != null && <span className="fit-session-small">♡ {w.avg_hr} bpm avg</span>}
        {w.avg_watts != null && <span className="fit-session-small">{fmt(w.avg_watts)} W avg</span>}
        {w.incline_percent != null && (
          <span className="fit-session-small">{fmt(w.incline_percent)}% incline</span>
        )}
        {w.zone_seconds?.some(v => v != null) && <span className="fit-session-small">{w.zone_seconds.map((v, i) => v == null ? null : `Z${i + 1} ${formatZoneSeconds(v)}`).filter(Boolean).join(" · ")}</span>}
        <span className="fit-session-intensity">{intensityLabel(w)}</span>
      </button>
      <button
        type="button"
        className="fit-session-edit"
        title={`Edit ${w.title}`}
        onClick={onEdit}
      >
        Edit
      </button>
    </div>
  );
}

function TargetsStrip({
  goals,
  summary,
  onEditTargets,
}: {
  goals: FitnessGoals;
  summary: Summary;
  onEditTargets: () => void;
}) {
  const upcoming = goals.upcoming_races || [];
  const hasTargets =
    goals.weekly_run_miles_target != null ||
    goals.weekly_strength_sessions_target != null ||
    goals.weekly_active_days_target != null;

  const targetBars: {
    label: string;
    valueText: string;
    pct: number;
    tone: 'default' | 'strength';
    complete: boolean;
  }[] = [];

  if (goals.weekly_run_miles_target != null && goals.weekly_run_miles_target > 0) {
    const actual = summary.run_miles;
    const pct = actual != null ? Math.min(100, (actual / goals.weekly_run_miles_target) * 100) : 0;
    targetBars.push({
      label: 'Weekly run miles',
      valueText: `${actual != null ? fmt(actual) : '—'} / ${fmt(goals.weekly_run_miles_target)} mi`,
      pct,
      tone: 'default',
      complete: actual != null && actual >= goals.weekly_run_miles_target,
    });
  }

  if (goals.weekly_strength_sessions_target != null && goals.weekly_strength_sessions_target > 0) {
    const actual = classificationTotals(summary).strength;
    const pct = Math.min(100, (actual / goals.weekly_strength_sessions_target) * 100);
    targetBars.push({
      label: 'Strength sessions',
      valueText: `${actual} / ${goals.weekly_strength_sessions_target}`,
      pct,
      tone: 'strength',
      complete: actual >= goals.weekly_strength_sessions_target,
    });
  }

  if (goals.weekly_active_days_target != null && goals.weekly_active_days_target > 0) {
    const actual = summary.active_days;
    const pct = Math.min(100, (actual / goals.weekly_active_days_target) * 100);
    targetBars.push({
      label: 'Active days',
      valueText: `${actual} / ${goals.weekly_active_days_target} days`,
      pct,
      tone: 'default',
      complete: actual >= goals.weekly_active_days_target,
    });
  }

  return (
    <section
      className="fit-panel fit-goals-strip"
      aria-label="Race countdown and weekly targets"
    >
      <div className="fit-goals-top">
        <div className="fit-goals-races">
          {upcoming.length > 0 ? (
            upcoming.map((r) => {
              const days = r.days_remaining ?? 0;
              const countdown =
                days <= 0 ? 'Race today' : days === 1 ? '1 day' : `${days} days`;
              return (
                <span className="fit-race-pill" key={r.id || `${r.date}-${r.title}`}>
                  <span className="fit-race-pill-flag" aria-hidden="true">
                    ⚑
                  </span>
                  <span>{r.title}</span>
                  <span className="fit-race-pill-days">{countdown}</span>
                  {r.distance_mi != null && (
                    <span className="fit-race-pill-dist">{fmt(r.distance_mi)} mi</span>
                  )}
                </span>
              );
            })
          ) : (
            <span className="fit-goals-empty">
              {hasTargets
                ? 'Weekly training targets active · add an upcoming race to see your countdown.'
                : 'Set weekly mileage, strength, or active-day targets and upcoming race countdowns.'}
            </span>
          )}
        </div>

        <button type="button" className="fit-quiet" onClick={onEditTargets}>
          Edit targets
        </button>
      </div>

      {targetBars.length > 0 && (
        <div className="fit-target-bars">
          {targetBars.map((bar) => (
            <div className="fit-target-bar" key={bar.label}>
              <div className="fit-target-bar-head">
                <span>{bar.label}</span>
                <strong>{bar.valueText}</strong>
              </div>
              <div className="fit-target-track" aria-hidden="true">
                <span
                  className={`fit-target-fill${
                    bar.tone === 'strength' ? ' is-strength' : ''
                  }${bar.complete ? ' is-complete' : ''}`}
                  style={{ width: `${bar.pct}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

const TREND_WINDOW_SIZE = 8;

function formatTrendWindowRange(firstStart?: string, lastStart?: string): string {
  if (!firstStart || !lastStart) return '';
  const firstYear = firstStart.slice(0, 4);
  const lastYear = lastStart.slice(0, 4);
  if (firstYear !== lastYear) {
    return `${dateLabel(firstStart)}, ${firstYear} – ${dateLabel(lastStart)}, ${lastYear}`;
  }
  return `${dateLabel(firstStart)} – ${dateLabel(lastStart)}`;
}

function TrendPanel({
  data,
  mode,
  onMode,
  onWeek,
}: {
  data: FitnessDashboardData;
  mode: TrendMode;
  onMode: (mode: TrendMode) => void;
  onWeek: (d: string) => void;
}) {
  const series = data.all_trends && data.all_trends.length > 0 ? data.all_trends : data.trends;
  const hrCeiling = data.zone_2_hr_ceiling_bpm ?? 145;
  const maxEndIndex = Math.max(0, series.length - 1);
  const minEndIndex = Math.min(TREND_WINDOW_SIZE - 1, maxEndIndex);

  const [windowEndWeek, setWindowEndWeek] = useState<string | null>(null);
  const [inspectedWeek, setInspectedWeek] = useState<string | null>(null);
  const prevSelectedWeekRef = useRef<string>(data.week);
  const barRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const resolveEndIndex = (endWeek: string | null): number => {
    if (!endWeek) return maxEndIndex;
    const idx = series.findIndex((s) => s.start === endWeek);
    if (idx === -1) return maxEndIndex;
    return Math.min(maxEndIndex, Math.max(minEndIndex, idx));
  };

  const endIndex = resolveEndIndex(windowEndWeek);
  const startIndex = Math.max(0, endIndex - TREND_WINDOW_SIZE + 1);
  const visibleWeeks = series.slice(startIndex, endIndex + 1);

  useEffect(() => {
    if (prevSelectedWeekRef.current === data.week) return;
    prevSelectedWeekRef.current = data.week;
    const selectedIdx = series.findIndex((s) => s.start === data.week);
    if (selectedIdx === -1) return;
    const curEnd = resolveEndIndex(windowEndWeek);
    const curStart = Math.max(0, curEnd - TREND_WINDOW_SIZE + 1);
    if (selectedIdx < curStart || selectedIdx > curEnd) {
      if (selectedIdx >= maxEndIndex - TREND_WINDOW_SIZE + 1) {
        setWindowEndWeek(null);
      } else {
        const targetEnd = Math.min(maxEndIndex, Math.max(minEndIndex, selectedIdx));
        setWindowEndWeek(series[targetEnd]?.start ?? null);
      }
    }
  }, [data.week, series, maxEndIndex, minEndIndex, windowEndWeek]);

  const canPrev = endIndex > minEndIndex;
  const canNext = endIndex < maxEndIndex;

  const shiftPrev = () => {
    if (!canPrev) return;
    const nextEnd = Math.max(minEndIndex, endIndex - 1);
    setWindowEndWeek(series[nextEnd]?.start ?? null);
  };

  const shiftNext = () => {
    if (!canNext) return;
    const nextEnd = Math.min(maxEndIndex, endIndex + 1);
    setWindowEndWeek(nextEnd >= maxEndIndex ? null : (series[nextEnd]?.start ?? null));
  };

  const jumpLatest = () => {
    setWindowEndWeek(null);
  };

  const modeButtons: { id: TrendMode; label: string }[] = [
    { id: 'miles', label: 'Mileage' },
    { id: 'time', label: 'Time' },
    { id: 'zones', label: 'Zones' },
    { id: 'sessions', label: 'Sessions' },
  ];

  const zoneInfo = visibleWeeks.map((s) => {
    const exact = (s.zone_seconds ?? [0, 0, 0, 0, 0]).map(v => v / 60);
    const measZ12 = (s.zone_1_2_min ?? 0) + exact[0] + exact[1];
    const measZ35 = (s.zone_3_5_min ?? 0) + exact[2] + exact[3] + exact[4];
    const estZ12 = s.estimated_zone_1_2_min ?? 0;
    const estZ35 = s.estimated_zone_3_5_min ?? 0;
    const hasMeasured = s.zone_seconds != null || s.zone_1_2_min != null || s.zone_3_5_min != null;
    const hasEstimated = Boolean(s.zones_estimated) && (estZ12 > 0 || estZ35 > 0);
    const totalZone = measZ12 + measZ35 + estZ12 + estZ35;
    return {
      exact,
      measZ12,
      measZ35,
      estZ12,
      estZ35,
      hasMeasured,
      hasEstimated,
      totalZ12: measZ12 + estZ12,
      totalZ35: measZ35 + estZ35,
      totalZone,
      val: hasMeasured || hasEstimated ? Number(totalZone.toFixed(1)) : null,
    };
  });

  const sessionInfo = visibleWeeks.map((s) => {
    const t = classificationTotals(s);
    const other = Math.max(0, s.sessions - t.cardio - t.strength);
    return {
      cardio: t.cardio,
      cardioBreakdown: t.cardioBreakdown,
      strength: t.strength,
      strengthBreakdown: t.strengthBreakdown,
      other,
      total: s.sessions,
    };
  });
  const hasOtherSessions = sessionInfo.some((x) => x.other > 0);

  const values = visibleWeeks.map((s, idx) => {
    if (mode === 'miles') return s.archive_run_miles ?? s.run_miles;
    if (mode === 'time') return s.duration_min;
    if (mode === 'zones') return zoneInfo[idx].val;
    return s.recorded_days ? s.sessions : null;
  });

  const max = Math.max(1, ...values.map((v) => v ?? 0));

  const ariaLabel = {
    miles: 'Weekly running miles',
    time: 'Weekly training time in minutes',
    zones: 'Weekly heart-rate zone minutes',
    sessions: 'Weekly session counts',
  }[mode];

  const footnote = {
    miles:
      '* Archived workbook weekly total, shown instead of incomplete daily mileage. — means unavailable.',
    time: 'Total logged session duration in minutes; untimed sessions are omitted. — means unavailable.',
    zones: `Solid = measured zones · Striped (~) = estimated from avg HR (≤${hrCeiling} bpm Z1–2, >${hrCeiling} bpm Z3–5).`,
    sessions: 'Stacked by workout category (Cardio, Strength, Other); — means no daily records.',
  }[mode];

  const rangeLabel = formatTrendWindowRange(
    visibleWeeks[0]?.start,
    visibleWeeks[visibleWeeks.length - 1]?.start,
  );

  const inspectedIdx = (() => {
    if (inspectedWeek) {
      const idx = visibleWeeks.findIndex((s) => s.start === inspectedWeek);
      if (idx !== -1) return idx;
    }
    const selIdx = visibleWeeks.findIndex((s) => s.start === data.week);
    if (selIdx !== -1) return selIdx;
    return visibleWeeks.length - 1;
  })();
  const inspectedSummary = visibleWeeks[inspectedIdx];
  const inspectedZone = zoneInfo[inspectedIdx];
  const inspectedSessions = sessionInfo[inspectedIdx];

  const handleBarKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (idx > 0) {
        barRefs.current[idx - 1]?.focus();
      } else if (canPrev) {
        shiftPrev();
      }
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (idx < visibleWeeks.length - 1) {
        barRefs.current[idx + 1]?.focus();
      } else if (canNext) {
        shiftNext();
      }
    }
  };

  return (
    <section className="fit-panel fit-trend" aria-label="Training trends">
      <div className="fit-section-head fit-trend-head">
        <div>
          <h2>Training trends</h2>
          <p>8-week window · click any week to inspect</p>
        </div>
        <div className="fit-toggle" role="group" aria-label="Trend metric">
          {modeButtons.map((b) => (
            <button
              type="button"
              key={b.id}
              aria-pressed={mode === b.id}
              onClick={() => onMode(b.id)}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>

      <div className="fit-trend-nav-row">
        <div className="fit-trend-nav" role="group" aria-label="Training trends week navigation">
          <button
            type="button"
            onClick={shiftPrev}
            disabled={!canPrev}
            aria-label="Previous trend week"
          >
            ‹ Prev
          </button>
          <span className="fit-trend-range" aria-live="polite">
            {rangeLabel}
          </span>
          <button
            type="button"
            onClick={shiftNext}
            disabled={!canNext}
            aria-label="Next trend week"
          >
            Next ›
          </button>
          {canNext && (
            <button
              type="button"
              className="fit-trend-latest"
              onClick={jumpLatest}
              aria-label="Jump to latest trend weeks"
            >
              Latest
            </button>
          )}
        </div>
      </div>

      {mode === 'zones' && (
        <div className="fit-zones-legend">
          {[1, 2, 3, 4, 5].map(n => <span key={n}><i className={`fit-dot fit-bar-zone-${n}`} />Z{n} measured</span>)}
          <span>
            <i className="fit-dot fit-z1-2" />
            Z1–2 measured
          </span>
          <span>
            <i className="fit-dot fit-z3-5" />
            Z3–5 measured
          </span>
          <span>
            <i className="fit-swatch-est fit-z1-2" />
            Z1–2 est. (≤{hrCeiling} bpm)
          </span>
          <span>
            <i className="fit-swatch-est fit-z3-5" />
            Z3–5 est. (&gt;{hrCeiling} bpm)
          </span>
        </div>
      )}

      {mode === 'sessions' && (
        <div className="fit-zones-legend" aria-label="Session category legend">
          <span>
            <i className="fit-dot fit-cat-cardio" />
            Cardio
          </span>
          <span>
            <i className="fit-dot fit-cat-strength" />
            Strength
          </span>
          {hasOtherSessions && (
            <span>
              <i className="fit-dot fit-cat-other" />
              Other
            </span>
          )}
        </div>
      )}

      <div
        className="fit-bars"
        aria-label={ariaLabel}
        onMouseLeave={() => setInspectedWeek(null)}
      >
        {visibleWeeks.map((s, i) => {
          const val = values[i];
          const z = zoneInfo[i];
          const sess = sessionInfo[i];
          const hrPart = s.avg_hr != null ? ` · Avg HR ${Math.round(s.avg_hr)} bpm` : '';
          let tooltip: string;
          if (mode === 'zones') {
            if (val == null) {
              tooltip = `${weekLabel(s.start)}: no zone or HR duration data${hrPart}`;
            } else if (z.hasMeasured && z.hasEstimated) {
              tooltip = `${weekLabel(s.start)}: Measured ${fmt(z.measZ12 + z.measZ35)} min + Est. ${fmt(z.estZ12 + z.estZ35)} min (Z1–2 ${fmt(z.totalZ12)}m · Z3–5 ${fmt(z.totalZ35)}m)${hrPart}`;
            } else if (z.hasEstimated) {
              tooltip = `${weekLabel(s.start)}: Est. from avg HR — Z1–2 ${fmt(z.estZ12)} min · Z3–5 ${fmt(z.estZ35)} min${hrPart}`;
            } else {
              tooltip = `${weekLabel(s.start)}: Measured Z1–2 ${fmt(z.measZ12)} min · Z3–5 ${fmt(z.measZ35)} min${s.zone_seconds ? ` · ${s.zone_seconds.map((v, j) => v ? `Z${j + 1} ${formatZoneSeconds(v)}` : null).filter(Boolean).join(" · ")}` : ""}${hrPart}`;
            }
          } else if (mode === 'sessions') {
            tooltip =
              val == null
                ? `${weekLabel(s.start)}: no recorded sessions`
                : `${weekLabel(s.start)}: ${val} ${val === 1 ? 'session' : 'sessions'} — Cardio ${sess.cardio} · Strength ${sess.strength}${sess.other > 0 ? ` · Other ${sess.other}` : ''}${s.rest_days > 0 ? ` · Rest ${s.rest_days}` : ''}`;
          } else {
            tooltip = `${weekLabel(s.start)}: ${val == null ? 'no data' : fmt(val)}${hrPart}`;
          }

          return (
            <button
              type="button"
              ref={(el) => {
                barRefs.current[i] = el;
              }}
              className={`fit-bar-column${s.start === data.week ? ' fit-bar-current' : ''}${
                mode === 'zones' && z.hasEstimated ? ' is-estimated-week' : ''
              }`}
              key={s.start}
              data-week-start={s.start}
              data-zones-estimated={mode === 'zones' && z.hasEstimated ? 'true' : 'false'}
              onClick={() => onWeek(s.start)}
              onMouseEnter={() => setInspectedWeek(s.start)}
              onFocus={() => setInspectedWeek(s.start)}
              onKeyDown={(e) => handleBarKeyDown(e, i)}
              title={tooltip}
              aria-label={tooltip}
            >
              <span
                className={`fit-bar-label${mode === 'zones' && z.hasEstimated ? ' is-estimated' : ''}`}
              >
                {val == null
                  ? '—'
                  : mode === 'zones'
                    ? `${z.hasEstimated ? '~' : ''}${fmt(val, 0)}m`
                    : mode === 'time'
                      ? `${fmt(val, 0)}m`
                      : `${fmt(val)}${mode === 'miles' && s.archive_run_miles != null ? '*' : ''}`}
              </span>
              <span className="fit-bar-track">
                {val != null ? (
                  mode === 'zones' ? (
                    <span
                      key="zones-stack"
                      className="fit-bar-stack"
                      style={{ height: `${Math.max((val / max) * 100, 4)}%` }}
                    >
                      {z.exact.map((minutes, index) => minutes > 0 && <span key={index} className={`fit-bar-seg-zone fit-bar-zone-${index + 1}`} style={{ height: `${minutes / Math.max(z.totalZone, 0.01) * 100}%` }} />)}
                      {z.measZ12 - z.exact[0] - z.exact[1] > 0 && (
                        <span
                          className="fit-bar-seg-z12"
                          style={{ height: `${((z.measZ12 - z.exact[0] - z.exact[1]) / Math.max(z.totalZone, 0.01)) * 100}%` }}
                        />
                      )}
                      {z.estZ12 > 0 && (
                        <span
                          className="fit-bar-seg-z12 is-estimated"
                          style={{ height: `${(z.estZ12 / Math.max(z.totalZone, 0.01)) * 100}%` }}
                        />
                      )}
                      {z.measZ35 - z.exact[2] - z.exact[3] - z.exact[4] > 0 && (
                        <span
                          className="fit-bar-seg-z35"
                          style={{ height: `${((z.measZ35 - z.exact[2] - z.exact[3] - z.exact[4]) / Math.max(z.totalZone, 0.01)) * 100}%` }}
                        />
                      )}
                      {z.estZ35 > 0 && (
                        <span
                          className="fit-bar-seg-z35 is-estimated"
                          style={{ height: `${(z.estZ35 / Math.max(z.totalZone, 0.01)) * 100}%` }}
                        />
                      )}
                    </span>
                  ) : mode === 'sessions' && val > 0 ? (
                    <span
                      key="sessions-stack"
                      className="fit-bar-stack"
                      style={{ height: `${Math.max((val / max) * 100, 4)}%` }}
                    >
                      {sess.cardio > 0 && (
                        <span
                          className="fit-bar-seg-cardio"
                          style={{ height: `${(sess.cardio / Math.max(sess.total, 1)) * 100}%` }}
                        />
                      )}
                      {sess.strength > 0 && (
                        <span
                          className="fit-bar-seg-strength"
                          style={{ height: `${(sess.strength / Math.max(sess.total, 1)) * 100}%` }}
                        />
                      )}
                      {sess.other > 0 && (
                        <span
                          className="fit-bar-seg-other"
                          style={{ height: `${(sess.other / Math.max(sess.total, 1)) * 100}%` }}
                        />
                      )}
                    </span>
                  ) : (
                    <span
                      key="bar-fill"
                      className="fit-bar-fill"
                      style={{ height: `${Math.max((val / max) * 100, 3)}%` }}
                    />
                  )
                ) : (
                  <span key="bar-empty" className="fit-bar-empty" />
                )}
              </span>
              <span className="fit-bar-date">{dateLabel(s.start)}</span>
            </button>
          );
        })}
      </div>

      {mode === 'zones' && inspectedSummary && inspectedZone && (
        <div className="fit-zones-detail" role="status" aria-live="polite">
          <strong>{weekLabel(inspectedSummary.start)}</strong>
          {inspectedZone.val != null ? (
            <>
              <span
                className={`fit-zones-badge${inspectedZone.hasEstimated ? ' is-estimated' : ''}`}
              >
                {inspectedZone.hasMeasured && inspectedZone.hasEstimated
                  ? 'Measured + Est.'
                  : inspectedZone.hasEstimated
                    ? 'Est.'
                    : 'Measured'}
              </span>
              {inspectedSummary.zone_seconds && <span>{inspectedSummary.zone_seconds.map((v, i) => v ? `Z${i + 1} ${formatZoneSeconds(v)}` : null).filter(Boolean).join(" · ")}</span>}
              <span>
                Z1–2 {fmt(inspectedZone.totalZ12, 0)}m · Z3–5 {fmt(inspectedZone.totalZ35, 0)}m
              </span>
            </>
          ) : (
            <span>No zone or HR duration data</span>
          )}
          {inspectedSummary.avg_hr != null && (
            <span className="fit-zones-hr">Avg HR {Math.round(inspectedSummary.avg_hr)} bpm</span>
          )}
        </div>
      )}

      {mode === 'sessions' && inspectedSummary && inspectedSessions && (
        <div className="fit-zones-detail" role="status" aria-live="polite">
          <strong>{weekLabel(inspectedSummary.start)}</strong>
          {inspectedSummary.recorded_days > 0 ? (
            <>
              <span>
                Cardio {inspectedSessions.cardio}
                {inspectedSessions.cardio > 0
                  ? ` (Run ${inspectedSessions.cardioBreakdown.run} · Bike ${inspectedSessions.cardioBreakdown.bike} · Walk ${inspectedSessions.cardioBreakdown.walk}${inspectedSessions.cardioBreakdown.other > 0 ? ` · Other ${inspectedSessions.cardioBreakdown.other}` : ''})`
                  : ''}
              </span>
              <span>
                Strength {inspectedSessions.strength}
                {inspectedSessions.strengthBreakdown.upper +
                  inspectedSessions.strengthBreakdown.lower +
                  inspectedSessions.strengthBreakdown.both >
                0
                  ? ` (Upper ${inspectedSessions.strengthBreakdown.upper} · Lower ${inspectedSessions.strengthBreakdown.lower} · Both ${inspectedSessions.strengthBreakdown.both})`
                  : ''}
              </span>
              {inspectedSessions.other > 0 && <span>Other {inspectedSessions.other}</span>}
              {inspectedSummary.rest_days > 0 && (
                <span className="fit-zones-hr">Rest {inspectedSummary.rest_days}d</span>
              )}
            </>
          ) : (
            <span>No recorded sessions</span>
          )}
        </div>
      )}

      <p className="fit-muted">{footnote}</p>
    </section>
  );
}

function ConsistencyHeatmap({
  cells,
  selectedWeek,
  today,
  onSelectWeek,
}: {
  cells: HeatmapCell[];
  selectedWeek: string;
  today: string;
  onSelectWeek: (weekStart: string) => void;
}) {
  if (!cells.length) return null;

  const weeks: HeatmapCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }

  const currentWeekStart = mondayOf(today);

  return (
    <section className="fit-panel fit-heatmap-panel" aria-label="12-week consistency heatmap">
      <div className="fit-section-head">
        <div>
          <h2>12-week consistency</h2>
          <p>84 days ending with the selected week · click any week or tile to jump to that week</p>
        </div>
        <div className="fit-heatmap-legend">
          {[
            ['is-unlogged', 'Unlogged'],
            ['is-rest', 'Rest'],
            ['is-z1-2', 'Z1–2'],
            ['is-z3-5', 'Z3–5'],
            ['is-strength', 'Strength'],
            ['is-mixed', 'Mixed'],
          ].map(([cls, label]) => (
            <span className="fit-heatmap-legend-item" key={cls}>
              <i className={`fit-heat-swatch ${cls}`} />
              {label}
            </span>
          ))}
        </div>
      </div>

      <div className="fit-heatmap-wrap">
        <div className="fit-heatmap-weekdays" aria-hidden="true">
          <span />
          {DAYS.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>

        <div className="fit-heatmap-weeks">
          {weeks.map((wk) => {
            const first = wk[0];
            const last = wk[wk.length - 1];
            const shortRange = compactWeekRange(first.date, last.date);
            const fullRange = accessibleWeekRange(first.date, last.date);
            const isSelectedWeek = first.week_start === selectedWeek;
            const isCurrentWeek = first.week_start === currentWeekStart;

            return (
              <div
                key={first.week_start}
                className={`fit-heatmap-week-col${isSelectedWeek ? ' is-selected-week' : ''}${
                  isCurrentWeek ? ' is-current-week' : ''
                }`}
              >
                <button
                  type="button"
                  className="fit-heatmap-week-label"
                  title={fullRange}
                  aria-label={fullRange}
                  aria-current={isSelectedWeek ? 'true' : undefined}
                  onClick={() => onSelectWeek(first.week_start)}
                >
                  {shortRange}
                </button>
                {wk.map((cell) => {
                  const statusClass =
                    cell.status === 'workouts'
                      ? `is-${cell.primary_intensity || 'unknown'}${
                          cell.sessions >= 2 || (cell.duration_min ?? 0) >= 60 ? ' is-high' : ''
                        }`
                      : `is-${cell.status}`;
                  const detailParts: string[] = [];
                  if (cell.status === 'rest') {
                    detailParts.push('Confirmed rest day');
                  } else if (cell.status === 'workouts') {
                    detailParts.push(
                      `${cell.sessions} ${cell.sessions === 1 ? 'session' : 'sessions'}`,
                    );
                    if (cell.run_miles != null) detailParts.push(`${fmt(cell.run_miles)} mi`);
                    if (cell.duration_min != null) detailParts.push(`${fmt(cell.duration_min)} min`);
                  } else {
                    detailParts.push('No log');
                  }
                  const label = `${dateLabel(cell.date, 'long')}, ${cell.date.slice(0, 4)} · ${detailParts.join(' · ')}`;

                  return (
                    <button
                      type="button"
                      key={cell.date}
                      className={`fit-heat-tile ${statusClass}${cell.date === today ? ' is-today' : ''}`}
                      title={label}
                      aria-label={label}
                      onClick={() => onSelectWeek(cell.week_start)}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export default function Fitness({
  visible,
  jumpCommand,
  onChanged,
  recoveryRequest = 0,
}: {
  visible: boolean;
  jumpCommand?: FitnessJumpCommand | null;
  onChanged?: () => void;
  recoveryRequest?: number;
}) {
  const [view, setView] = useState<'training' | 'recovery'>('training');
  useEffect(() => { if (recoveryRequest) setView('recovery'); }, [recoveryRequest]);
  const [week, setWeek] = useState<string | null>(null);
  const [data, setData] = useState<FitnessDashboardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [selectedWorkoutId, setSelectedWorkoutId] = useState<string | null>(null);
  const [mode, setMode] = useState<TrendMode>('miles');

  // Slide-over drawer states
  const [logDrawer, setLogDrawer] = useState<{
    open: boolean;
    date: string;
    tab: 'form' | 'json';
    editing: { date: string; workout: Workout } | null;
  }>({ open: false, date: '', tab: 'form', editing: null });
  const [exerciseDrawer, setExerciseDrawer] = useState<{
    open: boolean;
    name?: string;
    muscle?: string;
  }>({ open: false });
  const [targetsOpen, setTargetsOpen] = useState(false);
  const [shortcutOpen, setShortcutOpen] = useState(false);
  const [shortcutEndpoint, setShortcutEndpoint] = useState(`${window.location.origin}/api/fitness/quick-capture`);
  const [shortcutPrompt, setShortcutPrompt] = useState('');
  const [shortcutNotice, setShortcutNotice] = useState('');

  useEffect(() => {
    if (!shortcutOpen) return;
    let active = true;
    api<{ tailscale_detected: boolean; tailscale_hostname: string | null; local_origin_hint: string }>('/mobile/setup-info').then(info => {
      if (active) setShortcutEndpoint(`${info.tailscale_detected && info.tailscale_hostname ? `https://${info.tailscale_hostname}` : info.local_origin_hint || window.location.origin}/api/fitness/quick-capture`);
    }).catch(() => {});
    api<{ shortcut_prompt: string }>('/fitness/prompt').then(info => { if (active) setShortcutPrompt(info.shortcut_prompt); }).catch(() => { if (active) setShortcutNotice('Could not load the prompt.'); });
    return () => { active = false; };
  }, [shortcutOpen]);

  const copyShortcut = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); setShortcutNotice(`${label} copied.`); }
    catch { setShortcutNotice(`Could not copy ${label.toLowerCase()}; select the text below.`); }
  };

  const handledJumpSeqRef = useRef(0);
  const pendingWorkoutIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!jumpCommand || jumpCommand.seq === handledJumpSeqRef.current) return;
    handledJumpSeqRef.current = jumpCommand.seq;
    const targetWeek = jumpCommand.week || (jumpCommand.date ? mondayOf(jumpCommand.date) : null);
    pendingWorkoutIdRef.current = jumpCommand.workoutId || null;

    if (targetWeek && targetWeek !== week) {
      setWeek(targetWeek);
    } else if (jumpCommand.workoutId) {
      setSelectedWorkoutId(jumpCommand.workoutId);
      setRevision((n) => n + 1);
    }
  }, [jumpCommand, week]);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    setLoading(true);
    setError('');
    api<FitnessDashboardData>('/fitness/week' + (week ? `?week=${week}` : ''))
      .then((result) => {
        if (!alive) return;
        setData(result);
        if (pendingWorkoutIdRef.current) {
          const targetId = pendingWorkoutIdRef.current;
          pendingWorkoutIdRef.current = null;
          const exists = result.days.some((d) =>
            d.record?.workouts.some((w) => w.id === targetId),
          );
          setSelectedWorkoutId(exists ? targetId : null);
        } else {
          setSelectedWorkoutId((prev) => {
            if (!prev) return null;
            const stillExists = result.days.some((d) =>
              d.record?.workouts.some((w) => w.id === prev),
            );
            return stillExists ? prev : null;
          });
        }
      })
      .catch((e) => {
        if (alive) setError(String(e.message || e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [visible, week, revision]);

  const navigate = (d: string | null) => {
    pendingWorkoutIdRef.current = null;
    setWeek(d);
    setSelectedWorkoutId(null);
  };

  const openLogForDate = (isoDate: string, tab: 'form' | 'json' = 'form') => {
    setSelectedWorkoutId(null);
    setLogDrawer({ open: true, date: isoDate, tab, editing: null });
  };

  const openEditWorkout = (day: Day, workout: Workout) => {
    setSelectedWorkoutId(null);
    setLogDrawer({ open: true, date: day.date, tab: 'form', editing: { date: day.date, workout } });
  };

  const summary = data?.summary;
  const balanceTotals = summary ? classificationTotals(summary) : null;
  const otherCategoryCount =
    summary && balanceTotals
      ? Math.max(0, summary.sessions - balanceTotals.cardio - balanceTotals.strength)
      : 0;
  const goals = data?.goals || EMPTY_GOALS;
  const muscleRecency = data?.muscle_recency || [];
  const heatmapCells = data?.heatmap_84d || [];
  const chosen = data?.days
    .flatMap((day) => (day.record?.workouts || []).map((workout) => ({ day, workout })))
    .find((x) => x.workout.id === selectedWorkoutId);

  const defaultLogDate = data?.today || new Date().toISOString().slice(0, 10);
  const isCurrentWeek = Boolean(
    data && data.today >= data.week && data.today <= shiftDate(data.week, 6),
  );
  const archiveAddDate = data ? (isCurrentWeek ? data.today : data.week) : defaultLogDate;
  const weeklyTally = data ? computeWeeklyTally(data.days) : null;

  if (view === 'recovery') return <GarminRecovery onTraining={() => setView('training')} />;
  return (
    <main className="fitness-page" aria-label="Fitness">
      <nav className="garmin-nav"><button aria-current="page">Training</button><button onClick={() => setView('recovery')}>Recovery</button></nav>
      <header className="fit-hero">
        <div>
          <p className="fit-kicker">Training journal</p>
          <h1>Fitness</h1>
          <p>Build enduring strength and aerobic fitness, one week at a time.</p>
        </div>
        <div className="fit-hero-actions">
          <button
            type="button"
            className="fit-primary-btn"
            onClick={() => openLogForDate(defaultLogDate, 'form')}
          >
            + Log Workout
          </button>
          <button
            type="button"
            className="fit-quiet"
            onClick={() => setExerciseDrawer({ open: true })}
          >
            Exercise History
          </button>
          <button type="button" className="fit-quiet" onClick={() => setShortcutOpen(true)}>
            iPhone Shortcut &amp; ChatGPT Setup
          </button>
          <button
            type="button"
            className="fit-quiet fit-refresh"
            onClick={() => setRevision((x) => x + 1)}
            disabled={loading}
          >
            ↻ Refresh
          </button>
        </div>
      </header>

      {shortcutOpen && (
        <section className="fit-shortcut-setup" aria-label="iPhone Shortcut and ChatGPT Setup">
          <div className="fit-shortcut-heading"><h2>iPhone Shortcut &amp; ChatGPT Setup</h2><button className="fit-quiet" onClick={() => setShortcutOpen(false)}>Close</button></div>
          <p>Give ChatGPT the prompt, then describe a workout or share a screenshot. Copy its JSON block.</p>
          <button className="fit-quiet" disabled={!shortcutPrompt} onClick={() => copyShortcut(shortcutPrompt, 'ChatGPT prompt')}>Copy ChatGPT Prompt</button>
          <details><summary>View ChatGPT prompt</summary><pre>{shortcutPrompt}</pre></details>
          <h3>Apple Shortcuts</h3>
          <ol><li>Create a shortcut named <strong>Log Fitness to Personal OS</strong>. Enable Show in Share Sheet and accept Text.</li><li>Use Shortcut Input; if it is empty, use Get Clipboard instead.</li><li>Add Get Contents of URL. Set method to POST, request body to JSON, and add the text field with the selected input.</li><li>Get the summary from the response and show it in a notification.</li></ol>
          <code>{'{"text": "<Shortcut Input or Clipboard>"}'}</code>
          <p>Endpoint: <code>{shortcutEndpoint}</code></p>
          <button className="fit-quiet" onClick={() => copyShortcut(shortcutEndpoint, 'Endpoint')}>Copy Endpoint URL</button>
          <p role="status">{shortcutNotice}</p>
        </section>
      )}
      {error && (
        <div role="alert" className="fit-warning">
          <span>Could not read the workout journal. {error}</span>
          <button type="button" className="fit-quiet" onClick={() => setRevision((x) => x + 1)}>
            Retry
          </button>
        </div>
      )}
      {loading && !data && (
        <p role="status" className="fit-muted">
          Loading training journal…
        </p>
      )}

      {data && summary && !error && (
        <>
          <TargetsStrip
            goals={goals}
            summary={summary}
            onEditTargets={() => setTargetsOpen(true)}
          />

          <section className="fit-panel fit-week" aria-label="Weekly training calendar">
            <div className="fit-section-head fit-week-head">
              <div className="fit-week-title-group">
                <div className="fit-week-title">
                  <p className="fit-kicker">
                    {isCurrentWeek ? 'Current week' : 'Training archive'}
                  </p>
                  <h2>{weekLabel(data.week)}</h2>
                  <p>
                    {summary.active_days} active {summary.active_days === 1 ? 'day' : 'days'} ·{' '}
                    {summary.sessions} recorded {summary.sessions === 1 ? 'session' : 'sessions'} ·{' '}
                    {summary.recorded_days}/7 days logged
                  </p>
                </div>
                {weeklyTally && (
                  <div
                    className="fit-week-tally"
                    aria-label="Weekly training tally"
                    data-testid="weekly-tally"
                  >
                    <span className="fit-week-tally-row">
                      <i className="fit-dot fit-strength" aria-hidden="true" />
                      <span className="fit-week-tally-label">Strength:</span>{' '}
                      <strong className="fit-week-tally-value">{weeklyTally.strength}</strong>
                    </span>
                    <span className="fit-week-tally-row">
                      <i className="fit-dot fit-z1-2" aria-hidden="true" />
                      <span className="fit-week-tally-label">Cardio:</span>{' '}
                      <strong className="fit-week-tally-value">{weeklyTally.cardio}</strong>
                    </span>
                    <span className="fit-week-tally-row">
                      <i className="fit-dot fit-tally-rest" aria-hidden="true" />
                      <span className="fit-week-tally-label">Rest:</span>{' '}
                      <strong className="fit-week-tally-value">{weeklyTally.rest}</strong>
                    </span>
                  </div>
                )}
              </div>
              <div className="fit-week-controls">
                <button
                  type="button"
                  className="fit-week-add-btn"
                  onClick={() => openLogForDate(archiveAddDate, 'form')}
                >
                  + Add workout
                </button>
                <div className="fit-week-nav">
                  <button
                    type="button"
                    aria-label="Previous week"
                    onClick={() => navigate(shiftDate(data.week, -7))}
                    disabled={
                      loading ||
                      (data.week <= data.earliest && shiftDate(data.week, 6) >= data.earliest)
                    }
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      navigate(null);
                      setRevision((x) => x + 1);
                    }}
                    disabled={loading}
                  >
                    This week
                  </button>
                  <button
                    type="button"
                    aria-label="Next week"
                    onClick={() => navigate(shiftDate(data.week, 7))}
                    disabled={loading || shiftDate(data.week, 7) > data.today}
                  >
                    ›
                  </button>
                  <input
                    type="date"
                    aria-label="Jump to a week"
                    value={data.week}
                    min={shiftDate(data.earliest, -6)}
                    max={data.today}
                    onChange={(e) => e.target.value && navigate(e.target.value)}
                  />
                </div>
              </div>
            </div>

            <div className="fit-legend">
              {CATEGORIES.map((c) => (
                <span key={c.id}>
                  <i className={`fit-dot fit-${c.id}`} />
                  {c.label}
                </span>
              ))}
            </div>

            <div className="fit-calendar">
              {data.days.map((day, i) => {
                const isRest = day.record?.status === 'rest';
                const workouts = isRest ? [] : day.record?.workouts || [];
                const hasWorkouts = workouts.length > 0;
                return (
                  <div
                    key={day.date}
                    className={`fit-day${day.date === data.today ? ' fit-today' : ''}${
                      hasWorkouts ? ' has-workouts' : ''
                    }`}
                  >
                    <div className="fit-day-header">
                      <span>{DAYS[i]}</span>
                      <strong>{Number(day.date.slice(-2))}</strong>
                      {day.date === data.today && <small>Today</small>}
                      <button
                        type="button"
                        className="fit-day-add"
                        aria-label={`Quick log for ${day.date}`}
                        title={
                          hasWorkouts
                            ? `Add another workout for ${dateLabel(day.date, 'long')}`
                            : `Log workout or rest day for ${dateLabel(day.date, 'long')}`
                        }
                        onClick={() => openLogForDate(day.date, 'form')}
                      >
                        +
                      </button>
                    </div>
                    <div className={`fit-day-sessions${!hasWorkouts ? ' is-empty' : ''}`}>
                      {isRest ? (
                        <button
                          type="button"
                          className="fit-empty fit-rest fit-empty-btn"
                          data-empty-day-date={day.date}
                          aria-label={`Log workout for ${day.date} (Rest day)`}
                          onClick={() => openLogForDate(day.date, 'form')}
                        >
                          <span className="fit-empty-label">Rest day</span>
                          <span className="fit-empty-hint">+ Log</span>
                        </button>
                      ) : hasWorkouts ? (
                        workouts.map((w) => (
                          <SessionCard
                            key={w.id}
                            w={w}
                            selected={selectedWorkoutId === w.id}
                            onClick={() =>
                              setSelectedWorkoutId(selectedWorkoutId === w.id ? null : w.id)
                            }
                            onEdit={() => openEditWorkout(day, w)}
                          />
                        ))
                      ) : (
                        <button
                          type="button"
                          className="fit-empty fit-empty-btn"
                          data-empty-day-date={day.date}
                          aria-label={`Log workout for ${day.date}`}
                          onClick={() => openLogForDate(day.date, 'form')}
                        >
                          <span className="fit-empty-label">
                            {day.date > data.today ? 'Upcoming' : 'No log'}
                          </span>
                          <span className="fit-empty-hint">+ Log</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="fit-week-footer">
              <span>
                Log directly with <strong>+ Log Workout</strong> or paste a Marathon Training Plan
                JSON summary.
              </span>
              <span>
                {summary.recorded_days === 7
                  ? 'All days recorded'
                  : 'Unlogged days are not assumed to be rest days.'}
              </span>
            </div>
          </section>

          <section className="fit-panel fit-balance" aria-label="Weekly training balance">
            <div className="fit-section-head">
              <div>
                <h2>Weekly training balance</h2>
                <p>Heart-rate zone time and session mix</p>
              </div>
            </div>
            <div className="fit-balance-zones" role="group" aria-label="Weekly measured HR zones">
              {[0, 1, 2, 3, 4].map((i) => (
                <div className={`fit-balance-zone fit-balance-zone-${i + 1}`} key={i}>
                  <span className="fit-balance-zone-label">
                    <i className={`fit-dot fit-bar-zone-${i + 1}`} aria-hidden="true" />
                    Z{i + 1}
                  </span>
                  <strong>{summary.zone_seconds ? formatZoneSeconds(summary.zone_seconds[i] ?? 0) : '—'}</strong>
                </div>
              ))}
            </div>
            {balanceTotals && (
              <div className="fit-balance-tally fit-balance-cards" role="group" aria-label="Weekly session tally">
                <div className="fit-balance-card fit-balance-cardio" data-testid="balance-cardio">
                  <span className="fit-balance-card-head">
                    <i className="fit-dot fit-cat-cardio" aria-hidden="true" />
                    Cardio
                  </span>
                  <strong>{balanceTotals.cardio}</strong>
                  <small className="fit-balance-sub">
                    Run {balanceTotals.cardioBreakdown.run} · Bike {balanceTotals.cardioBreakdown.bike} · Walk{' '}
                    {balanceTotals.cardioBreakdown.walk}
                    {balanceTotals.cardioBreakdown.other > 0
                      ? ` · Other ${balanceTotals.cardioBreakdown.other}`
                      : ''}
                  </small>
                </div>
                <div className="fit-balance-card fit-balance-strength" data-testid="balance-strength">
                  <span className="fit-balance-card-head">
                    <i className="fit-dot fit-cat-strength" aria-hidden="true" />
                    Strength
                  </span>
                  <strong>{balanceTotals.strength}</strong>
                  <small className="fit-balance-sub">
                    Upper {balanceTotals.strengthBreakdown.upper} · Lower {balanceTotals.strengthBreakdown.lower} ·
                    Both {balanceTotals.strengthBreakdown.both}
                  </small>
                </div>
                <div className="fit-balance-card fit-balance-rest" data-testid="balance-rest">
                  <span className="fit-balance-card-head">
                    <i className="fit-dot fit-tally-rest" aria-hidden="true" />
                    Rest
                  </span>
                  <strong>{summary.rest_days}</strong>
                  <small className="fit-balance-sub">
                    Confirmed rest {summary.rest_days === 1 ? 'day' : 'days'}
                  </small>
                </div>
              </div>
            )}
            <p className="fit-muted">
              Exact HR zone time from logged Z1–Z5 splits. Unlogged days are not assumed to be rest days.
              {otherCategoryCount > 0
                ? ` · ${otherCategoryCount} other ${otherCategoryCount === 1 ? 'session' : 'sessions'} logged.`
                : ''}
            </p>
          </section>

          <div className="fit-metrics">
            {[
              [
                'Running',
                metric(summary.run_miles, 'mi'),
                summary.archive_run_miles != null
                  ? `Archive total: ${fmt(summary.archive_run_miles)} mi`
                  : 'Logged distance',
              ],
              ['Cycling', metric(summary.bike_min, 'min'), 'Logged duration'],
              ['Walking', metric(summary.walk_min, 'min'), 'Logged duration'],
              ['Longest run', metric(summary.longest_run_mi, 'mi'), 'Logged this week'],
              [
                'Training time',
                metric(summary.duration_min, 'min'),
                `${summary.timed_sessions}/${summary.sessions} sessions timed`,
              ],
              ['Rest', String(summary.rest_days), 'Confirmed rest days'],
            ].map(([label, value, note]) => (
              <div className="fit-panel fit-metric" key={label}>
                <span>{label}</span>
                <strong>{value}</strong>
                <small>{note}</small>
              </div>
            ))}
          </div>

          <div className="fit-bottom">
            <TrendPanel data={data} mode={mode} onMode={setMode} onWeek={navigate} />

            <section className="fit-panel fit-coverage" aria-label="Strength coverage and recency">
              <div className="fit-section-head">
                <div>
                  <h2>Strength coverage</h2>
                  <p>Click any muscle group to inspect exercise progression</p>
                </div>
                <button
                  type="button"
                  className="fit-quiet"
                  onClick={() => setExerciseDrawer({ open: true })}
                >
                  All exercises
                </button>
              </div>

              <div className="fit-coverage-block">
                <p className="fit-coverage-subhead">Logged this week</p>
                {Object.keys(summary.muscle_groups).length > 0 ? (
                  <div className="fit-muscles">
                    {Object.entries(summary.muscle_groups)
                      .sort(([a], [b]) => a.localeCompare(b))
                      .map(([name, count]) => (
                        <button
                          type="button"
                          className="fit-muscle-btn"
                          key={name}
                          onClick={() => setExerciseDrawer({ open: true, muscle: name })}
                        >
                          <span>{name}</span>
                          <span className="fit-muscle-track">
                            <span
                              style={{
                                width: `${Math.min(
                                  (count / Math.max(balanceTotals?.strength ?? summary.categories.strength, 1)) * 100,
                                  100,
                                )}%`,
                              }}
                            />
                          </span>
                          <strong>{count}</strong>
                        </button>
                      ))}
                  </div>
                ) : (
                  <p className="fit-muted">No muscle-group details logged for this week.</p>
                )}
              </div>

              {muscleRecency.length > 0 && (
                <div className="fit-coverage-block">
                  <p className="fit-coverage-subhead">Muscle recency (days since last trained)</p>
                  <div className="fit-recency-grid">
                    {muscleRecency.map((m) => {
                      const stale = m.days_since >= 10;
                      const recencyText =
                        m.days_since <= 0
                          ? 'Today'
                          : m.days_since === 1
                            ? '1d ago'
                            : `${m.days_since}d ago`;
                      return (
                        <button
                          type="button"
                          key={m.muscle_group}
                          className={`fit-recency-chip${stale ? ' is-stale' : ''}`}
                          title={`${m.muscle_group}: last trained ${m.last_date} (${m.sessions_30d}× in last 30d)`}
                          onClick={() =>
                            setExerciseDrawer({ open: true, muscle: m.muscle_group })
                          }
                        >
                          <span>{m.muscle_group}</span>
                          <small>{recencyText}</small>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          </div>

          <ConsistencyHeatmap
            cells={heatmapCells}
            selectedWeek={data.week}
            today={data.today}
            onSelectWeek={(weekStart) => navigate(weekStart)}
          />

          {data.warnings.length > 0 && (
            <p role="alert" className="fit-warning">
              {data.warnings.length} invalid journal file(s) were excluded:{' '}
              {data.warnings.join(', ')}.
            </p>
          )}

          <footer className="fit-footer">
            Last recorded day: {dateLabel(data.latest, 'long')}, {data.latest.slice(0, 4)}.
            Historical data is incomplete; all totals reflect the records available.
          </footer>
        </>
      )}

      <WorkoutDetailDrawer
        day={chosen?.day || null}
        workout={chosen?.workout || null}
        onClose={() => setSelectedWorkoutId(null)}
        onEdit={openEditWorkout}
        onDeleted={() => {
          setSelectedWorkoutId(null);
          setRevision((n) => n + 1);
          onChanged?.();
        }}
        onJumpToDate={(iso) => navigate(mondayOf(iso))}
      />

      <LogWorkoutDrawer
        open={logDrawer.open}
        initialDate={logDrawer.date || defaultLogDate}
        initialTab={logDrawer.tab}
        editing={logDrawer.editing}
        onClose={() => setLogDrawer((prev) => ({ ...prev, open: false, editing: null }))}
        onSaved={(targetDate) => {
          setLogDrawer((prev) => ({ ...prev, open: false, editing: null }));
          const targetWeek = mondayOf(targetDate);
          setWeek(targetWeek);
          setRevision((n) => n + 1);
          onChanged?.();
        }}
      />

      <ExerciseProgressionDrawer
        open={exerciseDrawer.open}
        initialName={exerciseDrawer.name}
        initialMuscle={exerciseDrawer.muscle}
        onClose={() => setExerciseDrawer({ open: false })}
        onJumpToDate={(iso) => navigate(mondayOf(iso))}
      />

      <TargetsDrawer
        open={targetsOpen}
        goals={goals}
        today={defaultLogDate}
        onClose={() => setTargetsOpen(false)}
        onSaved={() => {
          setTargetsOpen(false);
          setRevision((n) => n + 1);
          onChanged?.();
        }}
      />
    </main>
  );
}
