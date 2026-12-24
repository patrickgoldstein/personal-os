"""Pure-Python FSRS-5 spaced-repetition scheduler, confidence calibration, and concept graph helpers."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import json
import math
import re
from typing import Any

# Standard FSRS-5 default 19 parameters
FSRS5_WEIGHTS: tuple[float, ...] = (
    0.40255,
    1.18385,
    3.173,
    15.69105,
    7.1949,
    0.5345,
    1.4604,
    0.0046,
    1.54575,
    0.1192,
    1.01925,
    1.9395,
    0.11,
    0.29605,
    2.2698,
    0.2315,
    2.9898,
    0.51655,
    0.6621,
)

DECAY = -0.5
FACTOR = 19.0 / 81.0
MIN_STABILITY = 0.1
MAX_INTERVAL_DAYS = 36500.0
DEFAULT_DESIRED_RETENTION = 0.9

VALID_ERROR_TAGS = (
    "setup_blindness",
    "algebraic_slip",
    "theorem_condition_missed",
    "concept_confusion",
    "incomplete_derivation",
    "boundary_or_edge_case",
    "notation_confusion",
    "conceptual_inversion",
    "time_pressure_stall",
    "other",
)


@dataclass(frozen=True)
class FSRSState:
    stability: float = 0.0
    difficulty: float = 5.0
    reps: int = 0
    lapses: int = 0
    state: str = "new"  # 'new' | 'learning' | 'review' | 'relearning'
    last_review: str | None = None
    next_review: str | None = None


FSRSCard = FSRSState

IMPLICIT_CREDIT_DEPTH_WEIGHTS: dict[int, float] = {
    1: 0.35,
    2: 0.15,
    3: 0.07,
}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def format_iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError:
        try:
            dt = datetime.strptime(cleaned, "%Y-%m-%d %H:%M:%S")
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def retrievability(
    stability: float,
    last_review: str | datetime | None,
    now: datetime | None = None,
) -> float:
    """Compute FSRS-4.5/5 recall probability R(t, S) in [0, 1]."""
    if stability <= 0 or last_review is None:
        return 0.0
    now_dt = now or utc_now()
    last_dt = parse_iso(last_review) if isinstance(last_review, str) else last_review
    if last_dt is None:
        return 0.0
    if last_dt.tzinfo is None:
        last_dt = last_dt.replace(tzinfo=timezone.utc)
    elapsed_days = max(0.0, (now_dt - last_dt).total_seconds() / 86400.0)
    r = (1.0 + FACTOR * (elapsed_days / stability)) ** DECAY
    return round(clamp(r, 0.0, 1.0), 4)


def next_interval(stability: float, desired_retention: float = DEFAULT_DESIRED_RETENTION) -> float:
    """Target interval in days for desired retention r."""
    r = clamp(desired_retention, 0.7, 0.99)
    raw = (max(MIN_STABILITY, stability) / FACTOR) * (r ** (1.0 / DECAY) - 1.0)
    return clamp(raw, 1.0, MAX_INTERVAL_DAYS)


def _init_stability(rating: int, w: tuple[float, ...] = FSRS5_WEIGHTS) -> float:
    return max(MIN_STABILITY, w[rating - 1])


def _init_difficulty(rating: int, w: tuple[float, ...] = FSRS5_WEIGHTS) -> float:
    d0 = w[4] - math.exp(w[5] * (rating - 1)) + 1.0
    return clamp(d0, 1.0, 10.0)


def _next_difficulty(d: float, rating: int, w: tuple[float, ...] = FSRS5_WEIGHTS) -> float:
    delta = -w[6] * (rating - 3)
    d_damped = d + delta * ((10.0 - d) / 9.0)
    d0_easy = _init_difficulty(4, w)
    d_next = w[7] * d0_easy + (1.0 - w[7]) * d_damped
    return round(clamp(d_next, 1.0, 10.0), 4)


def _short_term_stability(s: float, rating: int, w: tuple[float, ...] = FSRS5_WEIGHTS) -> float:
    return max(MIN_STABILITY, s * math.exp(w[17] * (rating - 3 + w[18])))


def _next_recall_stability(
    d: float,
    s: float,
    r: float,
    rating: int,
    w: tuple[float, ...] = FSRS5_WEIGHTS,
) -> float:
    hard_penalty = w[15] if rating == 2 else 1.0
    easy_bonus = w[16] if rating == 4 else 1.0
    growth = (
        math.exp(w[8])
        * (11.0 - d)
        * (s ** -w[9])
        * (math.exp(w[10] * (1.0 - r)) - 1.0)
        * hard_penalty
        * easy_bonus
        + 1.0
    )
    return max(MIN_STABILITY, s * growth)


def _next_forget_stability(
    d: float,
    s: float,
    r: float,
    w: tuple[float, ...] = FSRS5_WEIGHTS,
) -> float:
    sf = (
        w[11]
        * (d ** -w[12])
        * (((s + 1.0) ** w[13]) - 1.0)
        * math.exp(w[14] * (1.0 - r))
    )
    return max(MIN_STABILITY, min(s, sf))


def effective_score(result: str, rubric_score: float | None = None) -> float | None:
    """Resolve attempt score in 0..100 from explicit rubric_score or self-reported result."""
    if result == "Skipped":
        return None
    if rubric_score is not None:
        return round(clamp(float(rubric_score), 0.0, 100.0), 2)
    mapping = {
        "Independent": 90.0,
        "Assisted": 70.0,
        "Incorrect": 30.0,
        "Unable": 10.0,
    }
    return mapping.get(result)


def rating_from_attempt(
    result: str,
    rubric_score: float | None = None,
    confidence_pre: int | None = None,
) -> int:
    """Map Dojo outcome/rubric score to FSRS rating: 1=Again, 2=Hard, 3=Good, 4=Easy."""
    score = effective_score(result, rubric_score)
    if result in ("Incorrect", "Unable") or (score is not None and score < 60.0):
        return 1
    if result == "Assisted" or (score is not None and score < 80.0):
        return 2
    if (score is not None and score >= 95.0) and (confidence_pre is None or confidence_pre >= 4):
        return 4
    return 3


def compute_calibration_verdict(
    confidence_pre: int | None,
    result: str,
    rubric_score: float | None = None,
) -> str | None:
    """Compute server-side learner calibration verdict per calibration-rubric.md."""
    if confidence_pre is None or result == "Skipped":
        return None
    score = effective_score(result, rubric_score)
    if score is None:
        return None
    passed = (score >= 80.0) if rubric_score is not None else (result == "Independent")
    if passed:
        return "calibrated_mastery" if confidence_pre >= 3 else "underconfident_pass"
    if confidence_pre >= 4 and (score < 70.0 or result in ("Incorrect", "Unable")):
        return "high_confidence_miss"
    return "calibrated_gap"


def parse_exam_date(value: str | date | None) -> date | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    cleaned = value.strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", cleaned):
        return None
    try:
        return date.fromisoformat(cleaned)
    except ValueError:
        return None


def cap_next_review_for_exam(
    next_review: str | datetime | None,
    exam_date: str | date | None,
    *,
    now: datetime | None = None,
) -> tuple[str | None, bool]:
    """Clamp next_review so it never overshoots an upcoming exam_date (> today).

    When exam_date > today and next_review falls on or after exam_date, clamp to
    max(today + 1 day, exam_date - 1 day) (which equals exam_date when the exam is tomorrow).
    """
    if next_review is None:
        return None, False
    next_dt = parse_iso(next_review) if isinstance(next_review, str) else next_review
    if next_dt is None:
        return None, False
    if next_dt.tzinfo is None:
        next_dt = next_dt.replace(tzinfo=timezone.utc)
    else:
        next_dt = next_dt.astimezone(timezone.utc)

    exam_d = parse_exam_date(exam_date)
    if exam_d is None:
        return format_iso(next_dt), False

    now_dt = now or utc_now()
    if now_dt.tzinfo is None:
        now_dt = now_dt.replace(tzinfo=timezone.utc)
    else:
        now_dt = now_dt.astimezone(timezone.utc)
    today = now_dt.date()

    if exam_d <= today:
        return format_iso(next_dt), False

    if next_dt.date() < exam_d:
        return format_iso(next_dt), False

    cap_date = max(today + timedelta(days=1), exam_d - timedelta(days=1))
    cap_dt = datetime(
        cap_date.year,
        cap_date.month,
        cap_date.day,
        now_dt.hour,
        now_dt.minute,
        now_dt.second,
        tzinfo=timezone.utc,
    )
    if next_dt <= cap_dt:
        return format_iso(next_dt), False
    return format_iso(cap_dt), True


def review(
    current: FSRSState,
    rating: int,
    now: datetime | None = None,
    high_confidence_miss: bool = False,
    desired_retention: float = DEFAULT_DESIRED_RETENTION,
    weights: tuple[float, ...] = FSRS5_WEIGHTS,
    exam_date: str | date | None = None,
) -> tuple[FSRSState, float, float]:
    """Advance an FSRSState for rating in {1, 2, 3, 4} and return (next_state, interval_days, r_now)."""
    if rating not in (1, 2, 3, 4):
        raise ValueError("FSRS rating must be 1, 2, 3, or 4")
    now_dt = now or utc_now()
    if now_dt.tzinfo is None:
        now_dt = now_dt.replace(tzinfo=timezone.utc)

    is_first = current.reps == 0 or current.stability <= 0 or current.state == "new"
    if is_first:
        r_now = 0.0
        new_s = _init_stability(rating, weights)
        new_d = _init_difficulty(rating, weights)
        new_reps = 1
        new_lapses = current.lapses + (1 if rating == 1 else 0)
        new_state = "learning" if rating == 1 else "review"
    else:
        last_dt = parse_iso(current.last_review) or now_dt
        elapsed_days = max(0.0, (now_dt - last_dt).total_seconds() / 86400.0)
        r_now = retrievability(current.stability, last_dt, now_dt)
        new_d = _next_difficulty(current.difficulty, rating, weights)
        new_reps = current.reps + 1
        if rating == 1:
            new_s = _next_forget_stability(current.difficulty, current.stability, r_now, weights)
            new_lapses = current.lapses + 1
            new_state = "relearning"
        else:
            if elapsed_days < 1.0:
                new_s = _short_term_stability(current.stability, rating, weights)
            else:
                new_s = _next_recall_stability(
                    current.difficulty, current.stability, r_now, rating, weights
                )
            new_lapses = current.lapses
            new_state = "review"

    if high_confidence_miss:
        # Calibration rubric: reset interval to <= 24 hours and force relearning.
        new_s = min(new_s, 1.0)
        interval_days = min(1.0, max(0.25, new_s))
        new_state = "relearning"
        if rating != 1:
            new_lapses = current.lapses + 1
    elif rating == 1:
        interval_days = min(1.0, max(0.25, new_s))
    else:
        interval_days = next_interval(new_s, desired_retention)

    next_dt = now_dt + timedelta(seconds=int(round(interval_days * 86400)))
    next_iso, capped = cap_next_review_for_exam(next_dt, exam_date, now=now_dt)
    if capped and next_iso is not None:
        capped_dt = parse_iso(next_iso)
        if capped_dt is not None:
            interval_days = max(0.0, (capped_dt - now_dt).total_seconds() / 86400.0)
    updated = FSRSState(
        stability=round(new_s, 4),
        difficulty=round(new_d, 4),
        reps=new_reps,
        lapses=new_lapses,
        state=new_state,
        last_review=format_iso(now_dt),
        next_review=next_iso or format_iso(next_dt),
    )
    return updated, round(interval_days, 4), r_now


def apply_implicit_credit(
    card: FSRSCard,
    weight: float,
    now: datetime | None = None,
    *,
    desired_retention: float = DEFAULT_DESIRED_RETENTION,
    weights: tuple[float, ...] = FSRS5_WEIGHTS,
    exam_date: str | date | None = None,
) -> FSRSCard:
    """Award depth-attenuated fractional FSRS credit to an upstream prerequisite card.

    Computes what a normal Good (3) review would yield and interpolates stability growth
    fractionally: s_new = s_old + weight * max(0, s_good - s_old). Updates next_review
    accordingly without ever pulling next_review earlier than it already was, and preserves
    difficulty and lapses.
    """
    now_dt = now or utc_now()
    if now_dt.tzinfo is None:
        now_dt = now_dt.replace(tzinfo=timezone.utc)

    w = clamp(float(weight), 0.0, 1.0)
    if w <= 0.0:
        return card

    good_state, _, _ = review(
        card,
        3,
        now=now_dt,
        high_confidence_miss=False,
        desired_retention=desired_retention,
        weights=weights,
    )
    s_old = max(0.0, float(card.stability))
    s_good = float(good_state.stability)
    s_new = max(MIN_STABILITY, s_old + w * max(0.0, s_good - s_old))
    interval_days = next_interval(s_new, desired_retention)
    candidate_next_dt = now_dt + timedelta(seconds=int(round(interval_days * 86400)))

    old_next_dt = parse_iso(card.next_review)
    if old_next_dt is not None and candidate_next_dt < old_next_dt:
        final_next_dt = old_next_dt
    else:
        final_next_dt = candidate_next_dt

    final_next_iso, _ = cap_next_review_for_exam(final_next_dt, exam_date, now=now_dt)

    next_state_name = card.state if card.state and card.state != "new" else "review"
    return FSRSState(
        stability=round(s_new, 4),
        difficulty=round(float(card.difficulty), 4),
        reps=int(card.reps),
        lapses=int(card.lapses),
        state=next_state_name,
        last_review=format_iso(now_dt),
        next_review=final_next_iso or format_iso(final_next_dt),
    )


def update_calibration_bias(
    current_bias: float,
    prior_samples: int,
    confidence_pre: int | None,
    score: float | None,
) -> float:
    """Rolling average of (confidence_pre - accuracy_scaled_1_to_5). Positive = overconfident."""
    if confidence_pre is None or score is None:
        return round(clamp(current_bias, -4.0, 4.0), 3)
    accuracy_scaled = 1.0 + 4.0 * clamp(score / 100.0, 0.0, 1.0)
    sample = clamp(float(confidence_pre) - accuracy_scaled, -4.0, 4.0)
    if prior_samples <= 0:
        return round(sample, 3)
    blended = 0.7 * current_bias + 0.3 * sample
    return round(clamp(blended, -4.0, 4.0), 3)


def update_concept_mastery(
    mastery_score: float,
    stripped_passed: bool,
    verdict: str | None,
    *,
    result: str,
    is_stripped_zero_hint: bool = False,
    open_p0_count: int = 0,
    lapses_after: int = 0,
) -> dict[str, Any]:
    """Compute updated concept mastery_score, stripped_passed, decay_flag, and fluency_followup."""
    new_stripped = bool(stripped_passed)
    new_mastery = float(mastery_score)
    decay_delta: bool | None = None
    fluency_delta: bool | None = None

    effective_pass = verdict in ("calibrated_mastery", "underconfident_pass") or (
        verdict is None and result == "Independent"
    )

    if effective_pass and is_stripped_zero_hint:
        new_stripped = True

    if verdict == "high_confidence_miss":
        decay_delta = True
        if new_mastery > 1.0:
            new_mastery = max(1.0, new_mastery - 1.0)
    elif verdict == "underconfident_pass":
        # Do not penalize mastery; flag for timed cold-start fluency follow-up.
        fluency_delta = True
        if new_mastery < 1.0:
            new_mastery = 1.0
    elif verdict == "calibrated_mastery" or (verdict is None and result == "Independent"):
        cap = 5.0 if new_stripped else 3.0
        if new_mastery < cap:
            new_mastery = min(cap, new_mastery + 1.0)
        if open_p0_count == 0:
            decay_delta = False
        if is_stripped_zero_hint:
            fluency_delta = False
    else:
        # calibrated_gap or non-independent without confidence
        if result in ("Incorrect", "Unable") and lapses_after >= 2:
            decay_delta = True

    return {
        "mastery_score": round(clamp(new_mastery, 0.0, 5.0), 2),
        "stripped_passed": new_stripped,
        "decay_flag": decay_delta,
        "fluency_followup": fluency_delta,
    }


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.strip().lower()).strip("-")
    return slug or "concept"


def _strip_quotes(val: str) -> str:
    val = val.strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
        return val[1:-1]
    return val


def parse_concept_graph_yaml(text: str) -> dict[str, Any]:
    """Dependency-free parser for JSON or concept-graph.yaml structures."""
    cleaned = text.strip()
    if not cleaned:
        raise ValueError("Concept graph payload cannot be empty")
    if cleaned.startswith("{") or cleaned.startswith("["):
        parsed = json.loads(cleaned)
        if isinstance(parsed, list):
            return {"concepts": parsed, "edges": []}
        if isinstance(parsed, dict):
            return parsed
        raise ValueError("Invalid JSON concept graph")

    concepts: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    section: str | None = None
    current: dict[str, Any] | None = None
    current_list_key: str | None = None

    for raw_line in cleaned.splitlines():
        line = raw_line.rstrip()
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))

        if indent == 0:
            current = None
            current_list_key = None
            if stripped.startswith("concepts:"):
                section = "concepts"
            elif stripped.startswith("edges:"):
                section = "edges"
            else:
                section = None
            continue

        if section not in ("concepts", "edges"):
            continue

        if stripped.startswith("- ") and indent <= 4 and (":" in stripped[2:]):
            item: dict[str, Any] = {}
            rest = stripped[2:].strip()
            key, _, val = rest.partition(":")
            key = key.strip()
            val = val.strip()
            if val == "[]":
                item[key] = []
                current_list_key = None
            elif val:
                item[key] = _strip_quotes(val)
                current_list_key = None
            else:
                item[key] = []
                current_list_key = key
            if section == "concepts":
                concepts.append(item)
            else:
                edges.append(item)
            current = item
            continue

        if current is None:
            continue

        if stripped.startswith("- ") and current_list_key:
            current.setdefault(current_list_key, []).append(_strip_quotes(stripped[2:].strip()))
            continue

        if ":" in stripped:
            key, _, val = stripped.partition(":")
            key = key.strip()
            val = val.strip()
            if val == "[]":
                current[key] = []
                current_list_key = None
            elif val.startswith("[") and val.endswith("]"):
                inner = val[1:-1].strip()
                current[key] = [_strip_quotes(p) for p in inner.split(",") if p.strip()] if inner else []
                current_list_key = None
            elif val == "":
                current[key] = []
                current_list_key = key
            else:
                current[key] = _strip_quotes(val)
                current_list_key = None

    return {"concepts": concepts, "edges": edges}
