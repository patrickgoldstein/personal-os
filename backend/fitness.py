"""Fitness training journal, schema-validated write/import APIs, goals, and analytics."""
from __future__ import annotations

from collections import Counter
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import json
import logging
import os
import re

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from urllib.parse import parse_qs
import math
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

ROOT = Path(__file__).resolve().parents[1] / "data" / "fitness"
DEFAULT_TZ = "America/New_York"
# Aerobic / Zone 2 ceiling used ONLY for transparently labeled historical zone estimates
# when a cardio session has avg_hr (and duration or distance+pace) without measured zone splits.
ZONE_2_HR_CEILING_BPM = 145
_PACE_MIN_PER_MI_RE = re.compile(r"^\s*~?\s*(\d{1,2}):([0-5]\d)\s*/\s*mi(?:\b|$)")
router = APIRouter(prefix="/api/fitness", tags=["fitness"])
Bucket = Literal["z1-2", "z3-5", "mixed", "unknown", "strength"]
Sport = Literal["run", "bike", "walk", "strength", "other"]
Category = Literal["cardio", "strength", "other"]
StrengthFocus = Literal["upper", "lower", "both"]
CARDIO_SPORTS = ("run", "bike", "walk")
STRENGTH_FOCUS_ALIASES = {
    "upper": "upper",
    "lower": "lower",
    "both": "both",
    "full": "both",
    "full_body": "both",
    "fullbody": "both",
}
NUMBER = dict(ge=0, allow_inf_nan=False)
SLUG_PATTERN = r"^[a-z0-9][a-z0-9-]{0,79}$"


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Exercise(Contract):
    name: str = Field(min_length=1, max_length=100)
    sets: int | None = Field(default=None, ge=1, le=100)
    reps: int | None = Field(default=None, ge=1, le=1000)
    weight_lb: float | None = Field(default=None, **NUMBER)
    muscle_groups: list[str] = Field(default_factory=list, max_length=10)


class WorkoutNotes(Contract):
    goal: str | None = Field(default=None, max_length=2000)
    rpe: Annotated[str, Field(max_length=2000)] | Annotated[float, Field(allow_inf_nan=False)] | None = None
    readiness: str | None = Field(default=None, max_length=2000)
    session_feedback: str | None = Field(default=None, max_length=2000)
    context: str | None = Field(default=None, max_length=2000)


class Workout(Contract):
    id: str = Field(pattern=SLUG_PATTERN)
    source: Literal['chat', 'workbook', 'manual', 'garmin'] | None = None
    source_ref: str | None = Field(default=None, max_length=150)
    garmin_activity_id: str | None = Field(default=None, pattern=r'^\d{1,40}$')
    sport: Sport
    category: Category | None = None
    strength_focus: StrengthFocus | None = None
    title: str = Field(min_length=1, max_length=100)
    notes: WorkoutNotes | Annotated[str, Field(max_length=2000)] | None = None
    intensity: Bucket = "unknown"
    intensity_basis: Literal["reported", "described", "unknown", "not_applicable"] = "unknown"
    duration_min: float | None = Field(default=None, **NUMBER)
    distance_mi: float | None = Field(default=None, **NUMBER)
    pace: str | None = Field(default=None, max_length=80)
    avg_hr: int | None = Field(default=None, ge=25, le=250)
    max_hr: int | None = Field(default=None, ge=25, le=250)
    avg_watts: float | None = Field(default=None, **NUMBER)
    elevation_ft: float | None = Field(default=None, **NUMBER)
    incline_percent: float | None = Field(default=None, ge=0, le=100)
    zone_1_2_min: float | None = Field(default=None, **NUMBER)
    zone_3_5_min: float | None = Field(default=None, **NUMBER)
    zone_seconds: list[Annotated[int, Field(ge=0)] | None] | None = Field(default=None, min_length=5, max_length=5)
    exercises: list[Exercise] = Field(default_factory=list, max_length=100)

    def effective_category(self) -> Category:
        """Explicit category, else derived from sport (legacy files omit it)."""
        if self.category is not None:
            return self.category
        if self.sport in CARDIO_SPORTS:
            return "cardio"
        return "strength" if self.sport == "strength" else "other"

    @model_validator(mode="after")
    def coherent(self):
        if (self.sport == "strength") != (self.intensity == "strength"):
            raise ValueError("Strength sport and intensity must agree")
        if self.category == "strength" and self.sport != "strength":
            raise ValueError("Strength category requires sport strength")
        if self.sport == "strength" and self.category not in (None, "strength"):
            raise ValueError("Sport strength requires category strength")
        if self.category == "other" and self.sport in CARDIO_SPORTS:
            raise ValueError("Run, bike, and walk sessions cannot use category other")
        if self.strength_focus is not None and self.effective_category() != "strength":
            raise ValueError("strength_focus is only valid for strength workouts")
        if self.sport == "strength" and (self.zone_1_2_min is not None or self.zone_3_5_min is not None):
            raise ValueError("Do not assign aerobic zone minutes to strength sessions")
        if self.zone_seconds is not None:
            if all(value is None for value in self.zone_seconds) or any(value is not None and value < 0 for value in self.zone_seconds):
                raise ValueError("Zone durations must contain at least one nonnegative value")
            if self.duration_min is not None and sum(value or 0 for value in self.zone_seconds) > self.duration_min * 60 + 6:
                raise ValueError("Zone durations exceed workout duration")
        if self.avg_hr is not None and self.max_hr is not None and self.avg_hr > self.max_hr:
            raise ValueError("Average HR must not exceed maximum HR")
        if self.duration_min is not None and (self.zone_1_2_min or 0) + (self.zone_3_5_min or 0) > self.duration_min + 0.1:
            raise ValueError("Zone minutes exceed workout duration")
        if self.intensity in ("z1-2", "z3-5", "mixed") and self.intensity_basis not in ("reported", "described"):
            raise ValueError("Classified intensity requires an explicit basis")
        return self


class WorkoutInput(Workout):
    id: str | None = Field(default=None, pattern=SLUG_PATTERN)


class DayRecord(Contract):
    schema_version: Literal[1] = 1
    date: date
    status: Literal["workouts", "rest"]
    source: Literal["chat", "workbook", "manual", "garmin"]
    confidence: Literal["confirmed", "reconstructed"] = "confirmed"
    source_ref: str = Field(max_length=150)
    workouts: list[Workout] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def coherent(self):
        if (self.status == "workouts") != bool(self.workouts):
            raise ValueError("Workout day requires sessions; rest day requires none")
        if len({w.id for w in self.workouts}) != len(self.workouts):
            raise ValueError("Duplicate workout IDs")
        return self


class ArchiveWeek(Contract):
    start: date
    run_miles: float = Field(**NUMBER)


class ImportJsonRequest(Contract):
    raw_json: str = Field(min_length=1, max_length=250_000)
    mode: Literal["merge", "replace"] = "merge"
    preview: bool = True


class RaceGoal(Contract):
    id: str | None = Field(default=None, pattern=SLUG_PATTERN)
    title: str = Field(min_length=1, max_length=120)
    date: date
    distance_mi: float | None = Field(default=None, **NUMBER)
    notes: str = Field(default="", max_length=500)

    @model_validator(mode="after")
    def validate_title(self):
        if not self.title.strip():
            raise ValueError("Race title must not be blank")
        return self


class FitnessGoals(Contract):
    weekly_run_miles_target: float | None = Field(default=None, **NUMBER)
    weekly_strength_sessions_target: int | None = Field(default=None, ge=0, le=30)
    weekly_active_days_target: int | None = Field(default=None, ge=0, le=7)
    races: list[RaceGoal] = Field(default_factory=list, max_length=50)


def resolve_zone(tz: str | None = None) -> ZoneInfo:
    if tz and tz.strip():
        try:
            return ZoneInfo(tz.strip())
        except (ZoneInfoNotFoundError, KeyError, ValueError):
            pass
    try:
        return ZoneInfo(DEFAULT_TZ)
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        return ZoneInfo("UTC")


def get_zone(
    tz: str | None = Query(default=None, max_length=80),
    x_timezone: str | None = Header(default=None, alias="X-Timezone"),
) -> ZoneInfo:
    return resolve_zone(tz or x_timezone)


def today_in_zone(zone: ZoneInfo | None = None) -> date:
    return datetime.now(zone or resolve_zone()).date()


def data_root() -> Path:
    return Path(os.environ.get("PERSONAL_OS_FITNESS_DIR", str(ROOT)))


def goals_path() -> Path:
    override = os.environ.get("PERSONAL_OS_FITNESS_GOALS_PATH")
    if override:
        return Path(override)
    try:
        import app

        return Path(app.DB).with_name("fitness-goals.json")
    except Exception:
        return Path(__file__).resolve().parents[1] / "local-data" / "fitness-goals.json"


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def path_for(root: Path, day: date) -> Path:
    return root / "workouts" / f"{day.year:04d}" / f"{day.month:02d}" / f"{day.isoformat()}.json"


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, indent=2) + "\n"
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{uuid4().hex}.tmp")
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
    except Exception:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        raise


def _write_day_record(root: Path, record: DayRecord) -> Path:
    target = path_for(root, record.date)
    _atomic_write_json(target, record.model_dump(mode="json", exclude_none=True))
    return target


def _signal_fitness_day(day: date, zone: ZoneInfo) -> None:
    """Best-effort Daily Rhythm notification when today's workout is recorded."""
    if day != today_in_zone(zone):
        return
    try:
        import daily_life

        daily_life.signal("fitness", f"fitness:{day.isoformat()}", tz=str(zone))
    except Exception:
        logging.getLogger(__name__).debug("Fitness daily_life signal skipped", exc_info=True)


def _slugify_race_id(race: RaceGoal, used: set[str]) -> str:
    if race.id:
        if race.id in used:
            raise HTTPException(422, f"Duplicate race id: {race.id}")
        used.add(race.id)
        return race.id
    slug = re.sub(r"[^a-z0-9]+", "-", race.title.lower()).strip("-") or "race"
    base = f"{race.date.isoformat()}-{slug}"[:72].rstrip("-")
    candidate = base
    n = 2
    while candidate in used:
        suffix = f"-{n}"
        candidate = f"{base[: 80 - len(suffix)].rstrip('-')}{suffix}"
        n += 1
    used.add(candidate)
    return candidate


def load_goals() -> FitnessGoals:
    path = goals_path()
    if not path.exists():
        return FitnessGoals()
    try:
        return FitnessGoals.model_validate_json(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return FitnessGoals()


def save_goals(goals: FitnessGoals) -> FitnessGoals:
    used_ids: set[str] = set()
    normalized_races: list[RaceGoal] = []
    for race in sorted(goals.races, key=lambda r: (r.date, r.title.lower())):
        rid = _slugify_race_id(race, used_ids)
        normalized_races.append(
            RaceGoal(
                id=rid,
                title=race.title.strip(),
                date=race.date,
                distance_mi=race.distance_mi,
                notes=race.notes.strip(),
            )
        )
    normalized = FitnessGoals(
        weekly_run_miles_target=goals.weekly_run_miles_target,
        weekly_strength_sessions_target=goals.weekly_strength_sessions_target,
        weekly_active_days_target=goals.weekly_active_days_target,
        races=normalized_races,
    )
    _atomic_write_json(goals_path(), normalized.model_dump(mode="json"))
    return normalized


def serialize_goals(goals: FitnessGoals, today: date) -> dict[str, Any]:
    races_out = [
        {
            **r.model_dump(mode="json"),
            "days_remaining": (r.date - today).days,
        }
        for r in sorted(goals.races, key=lambda r: (r.date, r.title.lower()))
    ]
    return {
        "weekly_run_miles_target": goals.weekly_run_miles_target,
        "weekly_strength_sessions_target": goals.weekly_strength_sessions_target,
        "weekly_active_days_target": goals.weekly_active_days_target,
        "races": races_out,
        "upcoming_races": [r for r in races_out if r["days_remaining"] >= 0],
    }


def read_days(root: Path) -> tuple[dict[date, DayRecord], list[str]]:
    days: dict[date, DayRecord] = {}
    errors: list[str] = []
    workouts_dir = root / "workouts"
    if not workouts_dir.exists():
        return days, errors
    for path in sorted(workouts_dir.glob("*/*/*.json")):
        try:
            record = DayRecord.model_validate_json(path.read_text(encoding="utf-8"))
            if path != path_for(root, record.date):
                raise ValueError("date/path mismatch")
            if record.date in days:
                raise ValueError("duplicate day")
            days[record.date] = record
        except (OSError, ValueError):
            errors.append(path.name)  # Never leak raw contents in errors.
    return days, errors


@router.get('/readiness-load')
def readiness_load(days: int = Query(default=30), zone=Depends(get_zone)):
    """Align recorded training with recovery without treating missing days as rest."""
    if days not in (14, 30, 90):
        raise HTTPException(422, 'Days must be 14, 30, or 90')
    import daily_life

    end = daily_life.today(zone)
    start = end - timedelta(days=days - 1)
    records, errors = read_days(data_root())
    if errors:
        raise HTTPException(422, 'Invalid fitness records; correct the journal before viewing trends')
    with daily_life.db() as c:
        recovery = {row['day']: dict(row) for row in c.execute(
            'SELECT day,sleep_seconds,sleep_score,body_battery_wake,resting_hr,hrv_overnight_ms '
            'FROM garmin_daily_recovery WHERE day BETWEEN ? AND ?',
            (start.isoformat(), end.isoformat()))}
    series = []
    for offset in range(days):
        day = start + timedelta(days=offset)
        record = records.get(day)
        workouts = record.workouts if record else []
        zones = [sum(w.zone_seconds[i] for w in workouts if w.zone_seconds and w.zone_seconds[i] is not None)
                 if any(w.zone_seconds and w.zone_seconds[i] is not None for w in workouts) else None for i in range(5)]
        zones_complete = bool(workouts) and all(w.zone_seconds and all(value is not None for value in w.zone_seconds) for w in workouts)
        series.append({'day': day.isoformat(), 'recovery': recovery.get(day.isoformat()),
                       'training': None if record is None else {
                           'status': record.status, 'total_minutes': total(workouts, 'duration_min'),
                           'cardio_count': sum(w.effective_category() == 'cardio' for w in workouts),
                           'strength_count': sum(w.effective_category() == 'strength' for w in workouts),
                           'zone_seconds': zones, 'zones_complete': zones_complete,
                           'high_intensity_minutes': sum(x for x in zones[2:] if x is not None) / 60 if any(x is not None for x in zones[2:]) else None,
                           'workouts': [{'title': w.title, 'sport': w.sport} for w in workouts]}})
    weeks = {}
    for row in series:
        key = monday(date.fromisoformat(row['day'])).isoformat()
        week = weeks.setdefault(key, {'week_start': key, 'total_minutes': None, 'cardio_count': 0, 'strength_count': 0, 'recorded_days': 0, 'zone_seconds': [None] * 5, 'high_intensity_minutes': None, 'days_with_minutes': 0, 'days_with_zone_data': 0, '_recovery': []})
        if row['recovery']:
            week['_recovery'].append(row['recovery'])
        training = row['training']
        if training is not None:
            week['recorded_days'] += 1
            if training['total_minutes'] is not None:
                week['total_minutes'] = (week['total_minutes'] or 0) + training['total_minutes']
                week['days_with_minutes'] += 1
            week['cardio_count'] += training['cardio_count']
            week['strength_count'] += training['strength_count']
            for i, value in enumerate(training['zone_seconds']):
                if value is not None:
                    week['zone_seconds'][i] = (week['zone_seconds'][i] or 0) + value
            if any(value is not None for value in training['zone_seconds']):
                week['days_with_zone_data'] += 1
            if training['high_intensity_minutes'] is not None:
                week['high_intensity_minutes'] = (week['high_intensity_minutes'] or 0) + training['high_intensity_minutes']
    for week in weeks.values():
        recovery_rows = week.pop('_recovery')
        for field in ('sleep_seconds', 'sleep_score', 'body_battery_wake', 'resting_hr', 'hrv_overnight_ms'):
            values = [row[field] for row in recovery_rows if row[field] is not None]
            week[f'avg_{field}'] = sum(values) / len(values) if values else None
            week[f'{field}_samples'] = len(values)
    high, low = [], []
    for previous, current in zip(series, series[1:]):
        training, recovery_day = previous['training'], current['recovery']
        if not training or not recovery_day or recovery_day['body_battery_wake'] is None:
            continue
        if training['high_intensity_minutes'] is not None and training['high_intensity_minutes'] > 0:
            high.append(recovery_day['body_battery_wake'])
        elif training['status'] == 'rest' or (training['zones_complete'] and training['high_intensity_minutes'] == 0 and any(x is not None for x in training['zone_seconds'][:2])):
            low.append(recovery_day['body_battery_wake'])
    insights = []
    if len(high) >= 3 and len(low) >= 3:
        insights.append({'kind': 'next_day_body_battery', 'after_high_avg': sum(high) / len(high),
                         'after_low_or_rest_avg': sum(low) / len(low), 'after_high_samples': len(high),
                         'after_low_or_rest_samples': len(low)})
    return {'days': series, 'weeks': list(weeks.values()), 'insights': insights}


def total(workouts, attr):
    values = [getattr(w, attr) for w in workouts if getattr(w, attr) is not None]
    return round(sum(values), 2) if values else None


def _pace_min_per_mi(pace: str | None) -> float | None:
    """Parse a single running/walking pace like '9:32/mi' or '~9:17/mi moving' into min/mi."""
    if not pace or "+" in pace:
        return None
    match = _PACE_MIN_PER_MI_RE.match(pace)
    if not match:
        return None
    minutes = int(match.group(1))
    seconds = int(match.group(2))
    value = minutes + seconds / 60.0
    return value if value > 0 else None


def _effective_cardio_duration_min(w: Workout) -> float | None:
    """Return explicit duration_min, or derive approximate duration from distance_mi + pace."""
    if w.duration_min is not None and w.duration_min > 0:
        return float(w.duration_min)
    if w.distance_mi is not None and w.distance_mi > 0 and w.pace:
        pace_min = _pace_min_per_mi(w.pace)
        if pace_min is not None:
            return float(w.distance_mi) * pace_min
    return None


def summarize(days: dict[date, DayRecord], start: date) -> dict[str, Any]:
    records = [days[start + timedelta(days=i)] for i in range(7) if start + timedelta(days=i) in days]
    workouts = [w for d in records for w in d.workouts]
    runs = [w for w in workouts if w.sport == "run"]
    categories = Counter(w.intensity for w in workouts)
    cardio_workouts = [w for w in workouts if w.effective_category() == "cardio"]
    strength_workouts = [w for w in workouts if w.effective_category() == "strength"]
    cardio_sports = Counter(w.sport if w.sport in CARDIO_SPORTS else "other" for w in cardio_workouts)
    strength_focus = Counter(w.strength_focus for w in strength_workouts if w.strength_focus)
    muscle_groups = Counter(g for w in workouts for g in {g for e in w.exercises for g in e.muscle_groups})

    est_z12: list[float] = []
    est_z35: list[float] = []
    hr_entries: list[tuple[int, float | None]] = []
    exact_zones = [0] * 5
    has_exact_zones = False
    for w in workouts:
        eff_dur = _effective_cardio_duration_min(w) if w.sport != "strength" else w.duration_min
        if w.avg_hr is not None and w.avg_hr > 0:
            hr_entries.append((w.avg_hr, eff_dur))

        if w.zone_seconds is not None:
            has_exact_zones = True
            exact_zones = [a + (b or 0) for a, b in zip(exact_zones, w.zone_seconds)]
        has_measured_zones = w.zone_seconds is not None or w.zone_1_2_min is not None or w.zone_3_5_min is not None
        if has_measured_zones or w.sport == "strength":
            continue
        if w.avg_hr is not None and w.avg_hr > 0 and eff_dur is not None and eff_dur > 0:
            if w.avg_hr <= ZONE_2_HR_CEILING_BPM:
                est_z12.append(eff_dur)
            else:
                est_z35.append(eff_dur)

    avg_hr: float | None = None
    if hr_entries:
        if all(dur is not None and dur > 0 for _, dur in hr_entries):
            total_weight = sum(dur for _, dur in hr_entries if dur is not None)
            avg_hr = round(
                sum(hr * dur for hr, dur in hr_entries if dur is not None) / total_weight,
                1,
            )
        else:
            avg_hr = round(sum(hr for hr, _ in hr_entries) / len(hr_entries), 1)

    return {
        "start": start.isoformat(),
        "sessions": len(workouts),
        "active_days": sum(d.status == "workouts" for d in records),
        "rest_days": sum(d.status == "rest" for d in records),
        "recorded_days": len(records),
        "categories": {k: categories[k] for k in ("z1-2", "z3-5", "mixed", "strength", "unknown")},
        "cardio_count": len(cardio_workouts),
        "cardio_breakdown": {k: cardio_sports[k] for k in ("run", "bike", "walk", "other")},
        "strength_count": len(strength_workouts),
        "strength_breakdown": {k: strength_focus[k] for k in ("upper", "lower", "both")},
        "duration_min": total(workouts, "duration_min"),
        "timed_sessions": sum(w.duration_min is not None for w in workouts),
        "zone_seconds": exact_zones if has_exact_zones else None,
        "zone_1_2_min": total([w for w in workouts if w.zone_seconds is None], "zone_1_2_min"),
        "zone_3_5_min": total([w for w in workouts if w.zone_seconds is None], "zone_3_5_min"),
        "estimated_zone_1_2_min": round(sum(est_z12), 2) if est_z12 else None,
        "estimated_zone_3_5_min": round(sum(est_z35), 2) if est_z35 else None,
        "zones_estimated": bool(est_z12 or est_z35),
        "avg_hr": avg_hr,
        "hr_sessions_count": len(hr_entries),
        "run_miles": total(runs, "distance_mi"),
        "longest_run_mi": max((w.distance_mi for w in runs if w.distance_mi is not None), default=None),
        "bike_min": total([w for w in workouts if w.sport == "bike"], "duration_min"),
        "walk_min": total([w for w in workouts if w.sport == "walk"], "duration_min"),
        "muscle_groups": dict(muscle_groups),
    }


def _primary_intensity(workouts: list[Workout]) -> str | None:
    if not workouts:
        return None
    intensities = [w.intensity for w in workouts]
    for key in ("z3-5", "mixed", "z1-2", "strength", "unknown"):
        if key in intensities:
            return key
    return intensities[0]


def _compute_heatmap_84d(days: dict[date, DayRecord], selected_week_start: date) -> list[dict[str, Any]]:
    """84 days (12 full Mon–Sun weeks) ending on the selected week's Sunday."""
    grid_start = selected_week_start - timedelta(weeks=11)
    cells: list[dict[str, Any]] = []
    for offset in range(84):
        d = grid_start + timedelta(days=offset)
        rec = days.get(d)
        if rec is None:
            cells.append(
                {
                    "date": d.isoformat(),
                    "week_start": monday(d).isoformat(),
                    "status": "unlogged",
                    "sessions": 0,
                    "duration_min": None,
                    "run_miles": None,
                    "primary_intensity": None,
                }
            )
        else:
            runs = [w for w in rec.workouts if w.sport == "run"]
            cells.append(
                {
                    "date": d.isoformat(),
                    "week_start": monday(d).isoformat(),
                    "status": rec.status,
                    "sessions": len(rec.workouts),
                    "duration_min": total(rec.workouts, "duration_min"),
                    "run_miles": total(runs, "distance_mi"),
                    "primary_intensity": _primary_intensity(rec.workouts),
                }
            )
    return cells


def _compute_muscle_recency(days: dict[date, DayRecord], today: date) -> list[dict[str, Any]]:
    stats: dict[str, dict[str, Any]] = {}
    for d, rec in days.items():
        if rec.status != "workouts":
            continue
        delta = (today - d).days
        in_30d = 0 <= delta <= 30
        for w in rec.workouts:
            groups_in_workout: dict[str, str] = {}
            for ex in w.exercises:
                for raw_g in ex.muscle_groups:
                    g = raw_g.strip()
                    if g:
                        groups_in_workout[g.lower()] = g
            for key, label in groups_in_workout.items():
                entry = stats.get(key)
                if entry is None:
                    entry = {
                        "muscle_group": label,
                        "sessions_30d": 0,
                        "sessions_total": 0,
                        "last_date": d,
                    }
                    stats[key] = entry
                entry["sessions_total"] += 1
                if in_30d:
                    entry["sessions_30d"] += 1
                if d >= entry["last_date"]:
                    entry["last_date"] = d
                    entry["muscle_group"] = label

    result = [
        {
            "muscle_group": entry["muscle_group"],
            "sessions_30d": entry["sessions_30d"],
            "sessions_total": entry["sessions_total"],
            "last_date": entry["last_date"].isoformat(),
            "days_since": (today - entry["last_date"]).days,
        }
        for entry in stats.values()
    ]
    result.sort(key=lambda m: (m["days_since"], -m["sessions_30d"], m["muscle_group"].lower()))
    return result


def compute_exercises(
    root: Path,
    today: date,
    name_filter: str | None = None,
    muscle_filter: str | None = None,
) -> dict[str, Any]:
    days, _ = read_days(root)
    grouped: dict[str, list[dict[str, Any]]] = {}
    display_names: dict[str, tuple[date, str]] = {}

    for d, rec in sorted(days.items()):
        if rec.status != "workouts":
            continue
        for w in rec.workouts:
            for ex in w.exercises:
                clean_name = ex.name.strip()
                if not clean_name:
                    continue
                key = clean_name.lower()
                prev = display_names.get(key)
                if prev is None or d >= prev[0]:
                    display_names[key] = (d, clean_name)
                grouped.setdefault(key, []).append(
                    {
                        "date": d.isoformat(),
                        "workout_id": w.id,
                        "workout_title": w.title,
                        "sets": ex.sets,
                        "reps": ex.reps,
                        "weight_lb": ex.weight_lb,
                        "muscle_groups": [g.strip() for g in ex.muscle_groups if g.strip()],
                    }
                )

    name_q = (name_filter or "").strip().lower()
    muscle_q = (muscle_filter or "").strip().lower()

    exercises_out: list[dict[str, Any]] = []
    for key, hist in grouped.items():
        hist.sort(key=lambda item: (item["date"], item["workout_id"]), reverse=True)
        latest = hist[0]
        last_d = date.fromisoformat(latest["date"])
        muscles_ordered: list[str] = []
        seen_muscles: set[str] = set()
        for h in hist:
            for g in h["muscle_groups"]:
                gl = g.lower()
                if gl not in seen_muscles:
                    seen_muscles.add(gl)
                    muscles_ordered.append(g)

        ex_name = display_names[key][1]
        if name_q and name_q not in ex_name.lower():
            continue
        if muscle_q and not any(muscle_q in g.lower() for g in muscles_ordered):
            continue

        exercises_out.append(
            {
                "name": ex_name,
                "count": len(hist),
                "last_date": latest["date"],
                "days_since": (today - last_d).days,
                "muscle_groups": muscles_ordered,
                "latest_sets": latest["sets"],
                "latest_reps": latest["reps"],
                "latest_weight_lb": latest["weight_lb"],
                "history": hist,
            }
        )

    exercises_out.sort(key=lambda item: (item["last_date"], item["count"]), reverse=True)
    return {
        "today": today.isoformat(),
        "exercises": exercises_out,
        "muscle_recency": _compute_muscle_recency(days, today),
    }


def dashboard(root: Path, selected: date, today: date) -> dict[str, Any]:
    days, warnings = read_days(root)
    start = monday(selected)
    archive: dict[date, float] = {}
    archive_path = root / "archive_weekly.json"
    if archive_path.exists():
        try:
            entries = [ArchiveWeek.model_validate(v) for v in json.loads(archive_path.read_text())["weeks"]]
            if any(v.start.weekday() != 0 for v in entries) or len({v.start for v in entries}) != len(entries):
                raise ValueError("invalid archive week")
            archive = {v.start: v.run_miles for v in entries}
        except (OSError, ValueError, KeyError, TypeError):
            warnings.append(archive_path.name)

    def summary(d: date):
        return {**summarize(days, d), "archive_run_miles": archive.get(d)}

    earliest_day = min([*days, *archive], default=today)
    latest_day = max(days, default=today)
    series_end = monday(max(latest_day, today, start))
    series_start = min(
        monday(earliest_day),
        start - timedelta(weeks=7),
        series_end - timedelta(weeks=7),
    )
    all_week_starts: list[date] = []
    cursor = series_start
    while cursor <= series_end:
        all_week_starts.append(cursor)
        cursor += timedelta(weeks=1)

    return {
        "today": today.isoformat(),
        "week": start.isoformat(),
        "days": [
            {"date": d.isoformat(), "record": days[d].model_dump(mode="json") if d in days else None}
            for d in (start + timedelta(days=i) for i in range(7))
        ],
        "summary": summary(start),
        "trends": [summary(start - timedelta(weeks=i)) for i in reversed(range(8))],
        "all_trends": [summary(d) for d in all_week_starts],
        "zone_2_hr_ceiling_bpm": ZONE_2_HR_CEILING_BPM,
        "earliest": earliest_day.isoformat(),
        "latest": latest_day.isoformat(),
        "warnings": warnings,
        "goals": serialize_goals(load_goals(), today),
        "muscle_recency": _compute_muscle_recency(days, today),
        "heatmap_84d": _compute_heatmap_84d(days, start),
    }


def today_summary(zone: ZoneInfo | None = None) -> dict[str, Any]:
    """Live Fitness summary for Today's Daily Rhythm card + auto-checkoff."""
    now_day = today_in_zone(zone)
    days, _ = read_days(data_root())
    wk = monday(now_day)
    s = summarize(days, wk)
    logged_today = now_day in days and days[now_day].status == "workouts"

    workout_days = sorted(
        (d for d, rec in days.items() if rec.status == "workouts" and rec.workouts),
        reverse=True,
    )
    past_or_today = [d for d in workout_days if d <= now_day]
    last_day = past_or_today[0] if past_or_today else (workout_days[0] if workout_days else None)
    last_workout_title = days[last_day].workouts[-1].title if last_day else None
    last_workout_date = last_day.isoformat() if last_day else None

    g = load_goals()
    upcoming = [r for r in sorted(g.races, key=lambda r: (r.date, r.title.lower())) if r.date >= now_day]
    next_race = upcoming[0] if upcoming else None

    return {
        "sessions_this_week": s["sessions"],
        "active_days_this_week": s["active_days"],
        "run_miles_this_week": s["run_miles"],
        "strength_sessions_this_week": s["strength_count"],
        "logged_today": logged_today,
        "last_workout_title": last_workout_title,
        "last_workout_date": last_workout_date,
        "next_race_title": next_race.title if next_race else None,
        "next_race_days": (next_race.date - now_day).days if next_race else None,
        "weekly_run_miles_target": g.weekly_run_miles_target,
        "weekly_strength_sessions_target": g.weekly_strength_sessions_target,
    }


def _workout_primary_metric(w: Workout) -> str:
    if w.distance_mi is not None:
        return f"{w.distance_mi:g} mi"
    if w.duration_min is not None:
        return f"{w.duration_min:g} min"
    if w.exercises:
        return f"{len(w.exercises)} {'exercise' if len(w.exercises) == 1 else 'exercises'}"
    return "logged"


def search_workout_rows() -> list[dict[str, Any]]:
    """Return searchable workout rows across all valid workout JSON files."""
    days, _ = read_days(data_root())
    results: list[dict[str, Any]] = []
    for d, rec in sorted(days.items(), reverse=True):
        if rec.status != "workouts":
            continue
        week_start = monday(d).isoformat()
        iso_day = d.isoformat()
        for w in rec.workouts:
            exercise_names = ", ".join(ex.name.strip() for ex in w.exercises if ex.name.strip())
            if isinstance(w.notes, WorkoutNotes):
                notes = " ".join(str(value) for value in (w.notes.goal, w.notes.rpe, w.notes.readiness, w.notes.session_feedback, w.notes.context) if value is not None)
            else:
                notes = w.notes or ""
            muscle_groups = ", ".join(
                dict.fromkeys(g.strip() for ex in w.exercises for g in ex.muscle_groups if g.strip())
            )
            results.append(
                {
                    "id": w.id,
                    "title": w.title,
                    "sport": w.sport,
                    "category": w.effective_category(),
                    "strength_focus": w.strength_focus or "",
                    "notes": notes,
                    "date": iso_day,
                    "week": week_start,
                    "primary_metric": _workout_primary_metric(w),
                    "exercise_names": exercise_names,
                    "muscle_groups": muscle_groups,
                    "pace": w.pace or "",
                }
            )
    return results


def _strip_code_fences(raw: str) -> str:
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


def _extract_prompt_from_readme(root: Path) -> str:
    candidates = [root / "README.md", ROOT / "README.md"]
    readme_text = None
    for candidate in candidates:
        if candidate.exists():
            readme_text = candidate.read_text(encoding="utf-8")
            break
    if not readme_text:
        raise HTTPException(404, "Fitness README not found")

    match = re.search(
        r"##\s+Copy into Marathon Training Plan\s*\n+(.*?)(?:\n##\s+|\Z)",
        readme_text,
        flags=re.DOTALL,
    )
    if not match:
        raise HTTPException(404, "Marathon Training Plan prompt section not found")

    quote_lines: list[str] = []
    for line in match.group(1).splitlines():
        stripped = line.strip()
        if stripped.startswith(">"):
            quote_lines.append(stripped.lstrip(">").strip())
        elif quote_lines:
            break
    prompt = " ".join(part for part in quote_lines if part).strip()
    if not prompt:
        raise HTTPException(404, "Marathon Training Plan prompt is empty")
    return prompt


def _load_existing_day(root: Path, day: date) -> DayRecord | None:
    path = path_for(root, day)
    if not path.exists():
        return None
    try:
        record = DayRecord.model_validate_json(path.read_text(encoding="utf-8"))
        if record.date != day:
            raise ValueError("date/path mismatch")
        return record
    except (OSError, ValueError):
        raise HTTPException(409, f"Existing journal file for {day.isoformat()} is invalid")


@router.get("/week")
def week(week: date | None = Query(default=None), zone: ZoneInfo = Depends(get_zone)):
    today = today_in_zone(zone)
    return dashboard(data_root(), week or today, today)


SHORTCUT_PROMPT = """Convert my workout description or screenshot into one clean ```json code block and no prose. Never invent metrics; use null for unreported metrics and individual unreported zones. Use the actual workout date and a stable lowercase slug id so corrections reuse the same id. Output a day object with schema_version: 1, date: YYYY-MM-DD, status: workouts, source: chat, confidence: confirmed, source_ref: ChatGPT workout summary, and workouts: an array. Each workout has id, category (cardio, strength, or other), sport (run, bike, walk, strength, or other), strength_focus (upper, lower, both, or null), title, duration_min, distance_mi, avg_hr, max_hr, avg_watts, elevation_ft, zone_seconds, notes, and exercises (an array). Always output notes as an object with exactly these five keys: goal, rpe, readiness, session_feedback, context; use null for every unreported field. RPE may be a number or string. For cardio workouts set category to cardio and sport to run, bike, walk, or other (rowing, swimming, stair machine, and similar are cardio with sport other), and set strength_focus to null. For strength workouts set category to strength, sport to strength, and strength_focus to upper, lower, or both (use both for full-body sessions, or null if unknown). Use category other only for activities that are neither cardio nor strength. Set intensity to strength for strength workouts; otherwise use unknown unless explicitly classified. Exercises have name, sets, reps, weight_lb and muscle_groups. Only include schema fields; exclude injury, symptom, and medical details.
zone_seconds is the canonical array of exactly five integer seconds or null values in Zone 1–5 order. Convert mm:ss to seconds: 12:33 = 753, 28:50 = 1730, 2:00 = 120; if the remaining two zones were explicitly zero, use [753, 1730, 120, 0, 0]. If no zone durations are reported, use null for zone_seconds. Preserve uncertainty; do not assume an unreported zone is zero."""

@router.get("/prompt")
def get_prompt():
    return {"prompt": _extract_prompt_from_readme(data_root()), "shortcut_prompt": SHORTCUT_PROMPT}


@router.get("/goals")
def get_goals(zone: ZoneInfo = Depends(get_zone)):
    return serialize_goals(load_goals(), today_in_zone(zone))


@router.put("/goals")
def put_goals(goals: FitnessGoals, zone: ZoneInfo = Depends(get_zone)):
    saved = save_goals(goals)
    return serialize_goals(saved, today_in_zone(zone))


@router.get("/exercises")
def get_exercises(
    name: str | None = Query(default=None, max_length=100),
    muscle: str | None = Query(default=None, max_length=60),
    zone: ZoneInfo = Depends(get_zone),
):
    return compute_exercises(data_root(), today_in_zone(zone), name_filter=name, muscle_filter=muscle)


@router.put("/day/{day}")
def put_day(day: date, record: DayRecord, zone: ZoneInfo = Depends(get_zone)):
    if record.date != day:
        raise HTTPException(400, "Record date must match the path date")
    _write_day_record(data_root(), record)
    if record.status == "workouts":
        _signal_fitness_day(day, zone)
    return {
        "ok": True,
        "date": day.isoformat(),
        "record": record.model_dump(mode="json"),
    }


@router.post("/day/{day}/workouts")
def upsert_workout(day: date, payload: WorkoutInput, zone: ZoneInfo = Depends(get_zone)):
    root = data_root()
    existing = _load_existing_day(root, day)
    existing_workouts = list(existing.workouts) if (existing and existing.status == "workouts") else []
    existing_ids = {w.id for w in existing_workouts}

    workout_id = payload.id
    if not workout_id:
        n = 1
        while f"{day.isoformat()}-{payload.sport}-{n}" in existing_ids:
            n += 1
        workout_id = f"{day.isoformat()}-{payload.sport}-{n}"

    try:
        workout = Workout.model_validate({**payload.model_dump(), "id": workout_id})
    except ValidationError as exc:
        raise HTTPException(422, detail=exc.errors())

    replaced = False
    next_workouts: list[Workout] = []
    for w in existing_workouts:
        if w.id == workout.id:
            next_workouts.append(workout)
            replaced = True
        else:
            next_workouts.append(w)
    if not replaced:
        next_workouts.append(workout)

    try:
        record = DayRecord(
            schema_version=1,
            date=day,
            status="workouts",
            source=existing.source if existing else "manual",
            confidence=existing.confidence if existing else "confirmed",
            source_ref=existing.source_ref if existing else "Manual entry",
            workouts=next_workouts,
        )
    except ValidationError as exc:
        raise HTTPException(422, detail=exc.errors())

    _write_day_record(root, record)
    _signal_fitness_day(day, zone)
    return {
        "ok": True,
        "date": day.isoformat(),
        "workout": workout.model_dump(mode="json"),
        "record": record.model_dump(mode="json"),
    }


@router.delete("/day/{day}/workouts/{workout_id}")
def delete_workout(
    day: date,
    workout_id: str,
    mark_rest: bool = Query(default=False),
):
    root = data_root()
    path = path_for(root, day)
    if not path.exists():
        raise HTTPException(404, "Day record not found")
    existing = _load_existing_day(root, day)
    assert existing is not None
    if not any(w.id == workout_id for w in existing.workouts):
        raise HTTPException(404, "Workout not found")

    remaining = [w for w in existing.workouts if w.id != workout_id]
    if remaining:
        updated = DayRecord(
            schema_version=1,
            date=day,
            status="workouts",
            source=existing.source,
            confidence=existing.confidence,
            source_ref=existing.source_ref,
            workouts=remaining,
        )
        _write_day_record(root, updated)
        return {
            "ok": True,
            "date": day.isoformat(),
            "deleted_day": False,
            "record": updated.model_dump(mode="json"),
        }

    if mark_rest:
        rest_record = DayRecord(
            schema_version=1,
            date=day,
            status="rest",
            source=existing.source,
            confidence=existing.confidence,
            source_ref=existing.source_ref,
            workouts=[],
        )
        _write_day_record(root, rest_record)
        return {
            "ok": True,
            "date": day.isoformat(),
            "deleted_day": False,
            "record": rest_record.model_dump(mode="json"),
        }

    path.unlink()
    return {
        "ok": True,
        "date": day.isoformat(),
        "deleted_day": True,
        "record": None,
    }


@router.delete("/day/{day}")
def delete_day(day: date):
    path = path_for(data_root(), day)
    if not path.exists():
        raise HTTPException(404, "Day record not found")
    path.unlink()
    return {"ok": True, "date": day.isoformat()}


@router.post("/import-json")
def import_json(req: ImportJsonRequest, zone: ZoneInfo = Depends(get_zone)):
    cleaned = _strip_code_fences(req.raw_json)
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            422,
            detail={
                "message": f"Invalid JSON: {exc.msg} (line {exc.lineno}, column {exc.colno})",
                "errors": [{"loc": ["raw_json"], "msg": exc.msg, "type": "json_invalid"}],
            },
        )
    if not isinstance(parsed, dict):
        raise HTTPException(
            422,
            detail={
                "message": "Expected a JSON object representing a DayRecord",
                "errors": [{"loc": ["raw_json"], "msg": "Must be a JSON object", "type": "dict_type"}],
            },
        )
    if isinstance(parsed.get("workouts"), list):
        parsed = {
            **parsed,
            "workouts": [
                _normalize_workout_classification(w) if isinstance(w, dict) else w for w in parsed["workouts"]
            ],
        }
    try:
        incoming = DayRecord.model_validate(parsed)
    except ValidationError as exc:
        raise HTTPException(
            422,
            detail={
                "message": "DayRecord schema validation failed",
                "errors": [
                    {
                        "loc": [str(part) for part in err["loc"]],
                        "msg": err["msg"],
                        "type": err["type"],
                    }
                    for err in exc.errors()
                ],
            },
        )

    root = data_root()
    existing_path = path_for(root, incoming.date)
    existing: DayRecord | None = None
    existing_corrupt = False
    if existing_path.exists():
        try:
            existing = DayRecord.model_validate_json(existing_path.read_text(encoding="utf-8"))
            if existing.date != incoming.date:
                raise ValueError("date/path mismatch")
        except (OSError, ValueError):
            existing_corrupt = True
            if req.mode == "merge":
                raise HTTPException(
                    409,
                    detail={
                        "message": f"Existing file for {incoming.date.isoformat()} is invalid; switch to replace mode to overwrite.",
                        "errors": [{"loc": ["mode"], "msg": "Existing day file is invalid", "type": "conflict"}],
                    },
                )

    added_ids: list[str] = []
    updated_ids: list[str] = []
    preserved_ids: list[str] = []
    removed_ids: list[str] = []

    if req.mode == "replace" or existing is None:
        final_record = incoming
        existing_id_set = {w.id for w in existing.workouts} if existing else set()
        incoming_id_set = {w.id for w in incoming.workouts}
        added_ids = [w.id for w in incoming.workouts if w.id not in existing_id_set]
        updated_ids = [w.id for w in incoming.workouts if w.id in existing_id_set]
        removed_ids = [w.id for w in existing.workouts if w.id not in incoming_id_set] if existing else []
    else:
        if incoming.status == "rest":
            final_record = incoming
            removed_ids = [w.id for w in existing.workouts]
        else:
            existing_by_id = {w.id: w for w in existing.workouts}
            incoming_by_id = {w.id: w for w in incoming.workouts}
            merged: list[Workout] = []
            for w in existing.workouts:
                if w.id in incoming_by_id:
                    merged.append(incoming_by_id[w.id])
                    updated_ids.append(w.id)
                else:
                    merged.append(w)
                    preserved_ids.append(w.id)
            for w in incoming.workouts:
                if w.id not in existing_by_id:
                    merged.append(w)
                    added_ids.append(w.id)
            try:
                final_record = DayRecord(
                    schema_version=1,
                    date=incoming.date,
                    status="workouts",
                    source=incoming.source,
                    confidence=incoming.confidence,
                    source_ref=incoming.source_ref,
                    workouts=merged,
                )
            except ValidationError as exc:
                raise HTTPException(
                    422,
                    detail={
                        "message": "Merged DayRecord schema validation failed",
                        "errors": [
                            {
                                "loc": [str(part) for part in err["loc"]],
                                "msg": err["msg"],
                                "type": err["type"],
                            }
                            for err in exc.errors()
                        ],
                    },
                )

    written = False
    if not req.preview:
        _write_day_record(root, final_record)
        written = True
        if final_record.status == "workouts":
            _signal_fitness_day(final_record.date, zone)

    return {
        "date": final_record.date.isoformat(),
        "mode": req.mode,
        "preview": req.preview,
        "written": written,
        "has_existing": existing is not None or existing_corrupt,
        "existing_status": existing.status if existing else None,
        "existing_workout_count": len(existing.workouts) if existing else 0,
        "incoming_status": incoming.status,
        "incoming_workout_count": len(incoming.workouts),
        "added_ids": added_ids,
        "updated_ids": updated_ids,
        "preserved_ids": preserved_ids,
        "removed_ids": removed_ids,
        "incoming": incoming.model_dump(mode="json"),
        "existing": existing.model_dump(mode="json") if existing else None,
        "result": final_record.model_dump(mode="json"),
    }


def _extract_fitness_json(text: str) -> Any:
    if len(text) > 250_000:
        raise HTTPException(422, "Fitness input is too large")
    decoder = json.JSONDecoder()
    for match in re.finditer(r"[\[{]", text):
        try:
            value, _ = decoder.raw_decode(text, match.start())
        except (json.JSONDecodeError, RecursionError):
            continue
        if isinstance(value, dict) and "date" in value and "workouts" in value:
            return value
        if isinstance(value, list) and value and all(isinstance(day, dict) and "date" in day and "workouts" in day for day in value):
            return value
    raise HTTPException(422, "No valid Fitness day JSON found in input")


def _norm_token(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    token = re.sub(r"[\s\-]+", "_", value.strip().lower())
    return token or None


def _normalize_workout_classification(workout: dict) -> dict:
    """Accept friendly category/strength_focus aliases so chat-generated JSON never trips validation."""
    workout = dict(workout)
    subtype = _norm_token(workout.pop("subtype", None))
    focus_alias = _norm_token(workout.pop("focus", None))

    for key in ("category", "sport"):
        if isinstance(workout.get(key), str):
            token = _norm_token(workout.get(key))
            if token is not None:
                workout[key] = token
            elif key == "category":
                workout[key] = None
    category = workout.get("category")
    sport = workout.get("sport")
    is_strength = category == "strength" or (category is None and sport == "strength")

    # strength_focus: friendly aliases (full / full body -> both); subtype or focus fill it for strength.
    raw_focus = workout.get("strength_focus")
    focus = _norm_token(raw_focus)
    if focus is None and isinstance(raw_focus, str):
        workout["strength_focus"] = None
    if focus is None and is_strength:
        focus = focus_alias or subtype
    if focus is not None:
        workout["strength_focus"] = STRENGTH_FOCUS_ALIASES.get(focus, focus)

    # cardio: subtype run/bike/walk maps to sport when sport is omitted or "other".
    if category == "cardio" and sport in (None, "other"):
        workout["sport"] = subtype if subtype in CARDIO_SPORTS else "other"
    if category == "strength" and sport is None:
        workout["sport"] = "strength"
    if workout.get("sport") == "strength":
        if workout.get("intensity") in (None, "unknown"):
            workout["intensity"] = "strength"
        if workout.get("intensity_basis") in (None, "unknown"):
            workout["intensity_basis"] = "not_applicable"
    return workout


def _normalize_capture_day(day: dict) -> dict:
    day = dict(day)
    day.setdefault("status", "workouts")
    day.setdefault("source", "chat")
    day.setdefault("source_ref", "ChatGPT workout summary")
    workouts = day.get("workouts")
    if isinstance(workouts, list):
        normalized = []
        for workout in workouts:
            if not isinstance(workout, dict):
                normalized.append(workout)
                continue
            workout = _normalize_workout_classification(workout)
            if "description" in workout:
                description = workout.pop("description")
                if "notes" in workout and workout["notes"] is not None and workout["notes"] != description:
                    raise HTTPException(422, "Use either notes or description, not conflicting values")
                workout["notes"] = description
            zones = workout.pop("zones", None)
            if zones is not None:
                if "zone_seconds" in workout and workout["zone_seconds"] is not None:
                    raise HTTPException(422, "Use either zones or zone_seconds, not both")
                if not isinstance(zones, dict):
                    raise HTTPException(422, "zones must be an object")
                values = [None] * 5
                for key, value in zones.items():
                    match = re.fullmatch(r"(?:z|zone)_?([1-5])", str(key).lower())
                    if not match:
                        raise HTTPException(422, f"Invalid zone name: {key}")
                    index = int(match.group(1)) - 1
                    if values[index] is not None:
                        raise HTTPException(422, "Duplicate zone name")
                    if value is None:
                        continue
                    if isinstance(value, bool):
                        raise HTTPException(422, "Invalid zone duration")
                    if isinstance(value, (int, float)):
                        seconds = value * 60
                        if not math.isfinite(seconds) or seconds < 0 or not float(seconds).is_integer():
                            raise HTTPException(422, "Zone minutes must convert to nonnegative whole seconds")
                        values[index] = int(seconds)
                    elif isinstance(value, str) and re.fullmatch(r"\d+:[0-5]\d(?::[0-5]\d)?", value):
                        parts = [int(part) for part in value.split(":")]
                        values[index] = parts[0] * (3600 if len(parts) == 3 else 60) + parts[-2] * (60 if len(parts) == 3 else 0) + parts[-1]
                    else:
                        raise HTTPException(422, "Zone durations must be numeric minutes or mm:ss / hh:mm:ss")
                workout["zone_seconds"] = values if any(v is not None for v in values) else None
            normalized.append(workout)
        day["workouts"] = normalized
    return day


@router.post("/quick-capture")
async def quick_capture(request: Request, zone: ZoneInfo = Depends(get_zone)):
    body = await request.body()
    if len(body) > 250_000:
        raise HTTPException(422, "Fitness input is too large")
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        raise HTTPException(422, "Fitness input must be UTF-8") from None
    content_type = request.headers.get("content-type", "").split(";", 1)[0].lower()
    if content_type == "application/x-www-form-urlencoded":
        form = parse_qs(text)
        text = next((form[k][0] for k in ("raw_json", "text", "payload", "content") if form.get(k)), "")
    elif content_type == "application/json":
        try:
            value = json.loads(text)
        except (ValueError, RecursionError):
            raise HTTPException(422, "Invalid JSON request") from None
        if isinstance(value, dict) and not ("date" in value and "workouts" in value):
            value = next((value[k] for k in ("raw_json", "text", "payload", "content") if isinstance(value.get(k), str)), "")
        text = value if isinstance(value, str) else json.dumps(value)
    parsed = _extract_fitness_json(text)
    days = parsed if isinstance(parsed, list) else [parsed]
    normalized = [_normalize_capture_day(day) for day in days]
    if len({str(day.get("date")) for day in normalized}) != len(normalized):
        raise HTTPException(422, "Each date may appear only once per capture")
    requests = [ImportJsonRequest(raw_json=json.dumps(day), mode="merge", preview=True) for day in normalized]
    # Validate the entire batch before writing any day.
    for req in requests:
        import_json(req, zone)
    results = [import_json(req.model_copy(update={"preview": False}), zone) for req in requests]
    descriptions = []
    for result in results:
        items = []
        for workout in result["incoming"]["workouts"]:
            details = []
            if workout["duration_min"] is not None:
                details.append(f"{workout['duration_min']:g}m")
            if workout["zone_seconds"]:
                zones = [f"Z{i} {v // 60}:{v % 60:02d}" for i, v in enumerate(workout["zone_seconds"], 1) if v is not None]
                if zones:
                    details.append(", ".join(zones))
            items.append(workout["title"] + (f" ({' · '.join(details)})" if details else ""))
        descriptions.append(result["date"] + ": " + (", ".join(items) or "Rest day"))
    return {"ok": True, "saved_days": [r["date"] for r in results], "workout_count": sum(r["incoming_workout_count"] for r in results), "summary": "Saved " + "; ".join(descriptions), "results": results}


if __name__ == "__main__":
    days, problems = read_days(data_root())
    print(f"Validated {len(days)} workout/rest days.")
    if problems:
        print("Invalid files:", ", ".join(problems))
        raise SystemExit(1)
