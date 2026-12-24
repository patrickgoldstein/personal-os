"""Living Directions & Strategic Planning inside Lab -> Direction (Phases 1-3).

Extends studio_lab_item (kind='direction') in daily-life.sqlite with:
- Backward-compatible additive columns for long-horizon strategy, tiered
  capabilities, principles, constraints/tradeoffs/change triggers, assumptions,
  flexible multi-year milestones, qualitative success indicators, and review cadence.
- Immutable direction_revision snapshots (engine-enforced append-only history).
- Immutable direction_review records with explicit proposal approval/rejection
  invariants (reviews never automatically mutate strategy).
- Read-only canonical cross-links (direction_link) to Courses, Continuous Learning
  paths, Lab Decisions, and Lab Experiments with graceful degradation on deletion.
- Schema-versioned portable JSON & paste-ready Markdown export plus validated
  non-mutating import preview & revision-preserving import apply.
"""
from __future__ import annotations

import argparse
import calendar
import copy
import json
import re
import sqlite3
import uuid
from datetime import date
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

import daily_life as life

router = APIRouter(prefix="/api/studio/directions", tags=["directions"])

EXPORT_SCHEMA_ID = "personal-os.living-direction.v1"
CURRENT_SCHEMA_VERSION = 1
BASELINE_DIRECTION_UID = "autonomous-systems-2027-2032"
REVIEW_REMINDER_WINDOW_DAYS = 14

ROOT = Path(__file__).resolve().parents[1]
BASELINE_TEMPLATE_PATH = ROOT / "docs" / "templates" / "autonomous-systems-direction.json"

DirectionStatus = Literal["active", "exploring", "decided", "paused", "shipped"]
MilestoneStatus = Literal["planned", "in_progress", "complete", "deferred", "canceled"]
AssumptionStatus = Literal["valid", "weakened", "disproven"]
ReviewOutcome = Literal[
    "continue",
    "adjust_priorities",
    "revise_milestones",
    "reconsider",
    "pause_or_conclude",
]
ProposalStatus = Literal["none", "pending", "approved", "rejected"]
RevisionProvenance = Literal["initial", "manual_edit", "approved_review", "import"]
LinkTargetType = Literal["course", "learning_path", "lab_decision", "lab_experiment"]

VALID_DIRECTION_STATUSES = frozenset({"active", "exploring", "decided", "paused", "shipped"})
VALID_MILESTONE_STATUSES = frozenset({"planned", "in_progress", "complete", "deferred", "canceled"})
VALID_ASSUMPTION_STATUSES = frozenset({"valid", "weakened", "disproven"})
VALID_REVIEW_OUTCOMES = frozenset(
    {"continue", "adjust_priorities", "revise_milestones", "reconsider", "pause_or_conclude"}
)
VALID_PROPOSAL_STATUSES = frozenset({"none", "pending", "approved", "rejected"})
VALID_REVISION_PROVENANCES = frozenset({"initial", "manual_edit", "approved_review", "import"})
VALID_LINK_TARGETS = frozenset({"course", "learning_path", "lab_decision", "lab_experiment"})

OUTCOME_LABELS: dict[str, str] = {
    "continue": "Continue current direction",
    "adjust_priorities": "Adjust capability priorities",
    "revise_milestones": "Revise milestones & timeline",
    "reconsider": "Reconsider strategic thesis",
    "pause_or_conclude": "Pause or conclude direction",
}

DIRECTIONS_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS direction_review(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    direction_id INTEGER NOT NULL REFERENCES studio_lab_item(id) ON DELETE CASCADE,
    review_uid TEXT NOT NULL,
    review_date TEXT NOT NULL,
    base_version INTEGER NOT NULL,
    progress TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '',
    changed_circumstances TEXT NOT NULL DEFAULT '',
    assumptions_assessment TEXT NOT NULL DEFAULT '',
    strategic_assessment TEXT NOT NULL DEFAULT '',
    proposed_revisions_json TEXT NOT NULL DEFAULT '{}',
    next_focus TEXT NOT NULL DEFAULT '',
    outcome TEXT NOT NULL CHECK(outcome IN (
        'continue',
        'adjust_priorities',
        'revise_milestones',
        'reconsider',
        'pause_or_conclude'
    )),
    proposal_status TEXT NOT NULL CHECK(proposal_status IN ('none', 'pending', 'approved', 'rejected')),
    resulting_version INTEGER,
    decided_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE(direction_id, review_uid)
);
CREATE INDEX IF NOT EXISTS idx_direction_review_lookup
    ON direction_review(direction_id, review_date DESC, id DESC);

CREATE TRIGGER IF NOT EXISTS direction_review_immutable_content
BEFORE UPDATE ON direction_review
WHEN OLD.proposal_status != 'pending'
   OR NEW.review_date != OLD.review_date
   OR NEW.base_version != OLD.base_version
   OR NEW.progress != OLD.progress
   OR NEW.evidence != OLD.evidence
   OR NEW.changed_circumstances != OLD.changed_circumstances
   OR NEW.assumptions_assessment != OLD.assumptions_assessment
   OR NEW.strategic_assessment != OLD.strategic_assessment
   OR NEW.proposed_revisions_json != OLD.proposed_revisions_json
   OR NEW.next_focus != OLD.next_focus
   OR NEW.outcome != OLD.outcome
BEGIN
    SELECT RAISE(ABORT, 'direction_review content is immutable');
END;

CREATE TABLE IF NOT EXISTS direction_revision(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    direction_id INTEGER NOT NULL REFERENCES studio_lab_item(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL,
    snapshot_json TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    provenance TEXT NOT NULL CHECK(provenance IN ('initial', 'manual_edit', 'approved_review', 'import')),
    review_id INTEGER REFERENCES direction_review(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE(direction_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_direction_revision_lookup
    ON direction_revision(direction_id, version_number DESC);

CREATE TRIGGER IF NOT EXISTS direction_revision_no_update
BEFORE UPDATE ON direction_revision
BEGIN
    SELECT RAISE(ABORT, 'direction_revision is immutable');
END;

CREATE TABLE IF NOT EXISTS direction_link(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    direction_id INTEGER NOT NULL REFERENCES studio_lab_item(id) ON DELETE CASCADE,
    target_type TEXT NOT NULL CHECK(target_type IN (
        'course',
        'learning_path',
        'lab_decision',
        'lab_experiment'
    )),
    target_id TEXT NOT NULL,
    target_label_hint TEXT NOT NULL DEFAULT '',
    relation_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE(direction_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_direction_link_direction
    ON direction_link(direction_id, id ASC);
"""

STUDIO_LAB_ADDITIVE_COLUMNS: tuple[tuple[str, str], ...] = (
    ("direction_uid", "TEXT NOT NULL DEFAULT ''"),
    ("schema_version", "INTEGER NOT NULL DEFAULT 1"),
    ("horizon", "TEXT NOT NULL DEFAULT ''"),
    ("vision", "TEXT NOT NULL DEFAULT ''"),
    ("strategic_thesis", "TEXT NOT NULL DEFAULT ''"),
    ("primary_capabilities_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("secondary_capabilities_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("supporting_capabilities_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("principles_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("constraints_text", "TEXT NOT NULL DEFAULT ''"),
    ("tradeoffs_text", "TEXT NOT NULL DEFAULT ''"),
    ("change_triggers_text", "TEXT NOT NULL DEFAULT ''"),
    ("assumptions_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("success_indicators_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("review_cadence_months", "INTEGER NOT NULL DEFAULT 6"),
    ("last_reviewed_at", "TEXT NOT NULL DEFAULT ''"),
    ("next_review_date", "TEXT NOT NULL DEFAULT ''"),
    ("current_version", "INTEGER NOT NULL DEFAULT 1"),
)

SNAPSHOT_KEYS: tuple[str, ...] = (
    "title",
    "summary",
    "domain",
    "horizon",
    "status",
    "vision",
    "strategicThesis",
    "primaryCapabilities",
    "secondaryCapabilities",
    "supportingCapabilities",
    "principles",
    "constraints",
    "tradeoffs",
    "changeTriggers",
    "assumptions",
    "milestones",
    "successIndicators",
    "nextStep",
    "notes",
)

FIELD_LABELS: dict[str, str] = {
    "title": "Title",
    "summary": "Summary",
    "domain": "Domain",
    "horizon": "Planning Horizon",
    "status": "Status",
    "vision": "Vision",
    "strategicThesis": "Strategic Thesis",
    "primaryCapabilities": "Primary Capabilities",
    "secondaryCapabilities": "Secondary Capabilities",
    "supportingCapabilities": "Supporting Capabilities",
    "principles": "Strategic Principles",
    "constraints": "Constraints",
    "tradeoffs": "Tradeoffs",
    "changeTriggers": "What Would Change This Strategy",
    "assumptions": "Assumptions",
    "milestones": "Multi-Year Milestones",
    "successIndicators": "Qualitative Success Indicators",
    "nextStep": "Immediate Next Step",
    "notes": "Working Notes",
}


# ---------------------------------------------------------------------------
# Low-level helpers & date arithmetic
# ---------------------------------------------------------------------------


def _clamp(value: Any, max_len: int) -> str:
    if value is None:
        return ""
    return str(value).strip()[:max_len]


def _safe_json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except (TypeError, json.JSONDecodeError):
        return []


def _safe_json_dict(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except (TypeError, json.JSONDecodeError):
        return {}


def _validate_iso_date(raw: str | None, field_name: str, required: bool = False) -> str:
    val = (raw or "").strip()
    if not val:
        if required:
            raise HTTPException(422, f"{field_name} is required")
        return ""
    try:
        parsed = date.fromisoformat(val)
        if parsed.year < 1900 or parsed.year > 9998:
            raise ValueError()
    except ValueError as exc:
        raise HTTPException(422, f"Invalid {field_name}; expected YYYY-MM-DD") from exc
    return parsed.isoformat()


def add_months(base: date, months: int) -> date:
    """Advance an ISO date by N calendar months, clamping month-end safely."""
    total_months = (base.year * 12 + (base.month - 1)) + months
    year = total_months // 12
    month = (total_months % 12) + 1
    max_day = calendar.monthrange(year, month)[1]
    return date(year, month, min(base.day, max_day))


def _slugify_uid(title: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (title or "").lower()).strip("-")[:36]
    suffix = uuid.uuid4().hex[:8]
    return f"{slug}-{suffix}" if slug else f"dir-{suffix}"


def _validate_uid(raw: str | None, fallback_title: str = "") -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._\-]+", "-", (raw or "").strip()).strip("-")[:96]
    return cleaned if cleaned else _slugify_uid(fallback_title)


def normalize_milestone(raw: dict[str, Any], idx: int = 0) -> dict[str, Any]:
    """Normalize a milestone dict while remaining 100% backward-compatible with LabMilestone."""
    title = _clamp(raw.get("title"), 240)
    ms_id = _clamp(raw.get("id"), 128) or f"ms-{uuid.uuid4().hex[:10]}-{idx}"
    raw_date = _clamp(raw.get("date"), 64)
    period = _clamp(raw.get("period"), 80)

    # If a caller placed a non-ISO period label in `date` (e.g. "Spring 2027"), move it cleanly to `period`
    iso_date = ""
    if raw_date:
        try:
            parsed = date.fromisoformat(raw_date)
            if 1900 <= parsed.year <= 9998:
                iso_date = parsed.isoformat()
        except ValueError:
            if not period:
                period = raw_date

    raw_status = _clamp(raw.get("status"), 32).lower()
    raw_done = raw.get("done")

    status = raw_status if raw_status in VALID_MILESTONE_STATUSES else ("complete" if bool(raw_done) else "planned")

    done = status == "complete"
    purpose = _clamp(raw.get("purpose"), 1000)

    return {
        "id": ms_id,
        "title": title,
        "date": iso_date,
        "period": period,
        "purpose": purpose,
        "status": status,
        "done": done,
    }


def _normalize_string_list(items: list[Any] | None, max_items: int, max_len: int) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for item in (items or [])[: max_items * 2]:
        if isinstance(item, dict):
            text = _clamp(item.get("title") or item.get("label") or item.get("statement"), max_len)
        else:
            text = _clamp(item, max_len)
        if not text:
            continue
        key = text.lower()
        if key in seen:
            continue
        seen.add(key)
        result.append(text)
        if len(result) >= max_items:
            break
    return result


def _normalize_principles(items: list[Any] | None) -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    seen_ids: set[str] = set()
    for idx, raw in enumerate((items or [])[:30]):
        if isinstance(raw, str):
            title = _clamp(raw, 240)
            detail = ""
            pid = f"prin-{idx + 1}"
        elif isinstance(raw, dict):
            title = _clamp(raw.get("title"), 240)
            detail = _clamp(raw.get("detail"), 1200)
            pid = _clamp(raw.get("id"), 128) or f"prin-{uuid.uuid4().hex[:8]}"
        else:
            continue
        if not title:
            continue
        if pid in seen_ids:
            pid = f"{pid}-{idx + 1}"
        seen_ids.add(pid)
        result.append({"id": pid, "title": title, "detail": detail})
    return result


def _normalize_assumptions(items: list[Any] | None) -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    seen_ids: set[str] = set()
    for idx, raw in enumerate((items or [])[:30]):
        if isinstance(raw, str):
            statement = _clamp(raw, 500)
            status = "valid"
            note = ""
            aid = f"assump-{idx + 1}"
        elif isinstance(raw, dict):
            statement = _clamp(raw.get("statement"), 500)
            raw_st = _clamp(raw.get("status"), 32).lower()
            status = raw_st if raw_st in VALID_ASSUMPTION_STATUSES else "valid"
            note = _clamp(raw.get("note"), 1000)
            aid = _clamp(raw.get("id"), 128) or f"assump-{uuid.uuid4().hex[:8]}"
        else:
            continue
        if not statement:
            continue
        if aid in seen_ids:
            aid = f"{aid}-{idx + 1}"
        seen_ids.add(aid)
        result.append({"id": aid, "statement": statement, "status": status, "note": note})
    return result


def _normalize_milestones(items: list[Any] | None) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for idx, raw in enumerate((items or [])[:30]):
        if not isinstance(raw, dict):
            continue
        norm = normalize_milestone(raw, idx=idx)
        if not norm["title"]:
            continue
        if norm["id"] in seen_ids:
            norm["id"] = f"{norm['id']}-{idx + 1}"
        seen_ids.add(norm["id"])
        result.append(norm)
    return result


# ---------------------------------------------------------------------------
# Migrations & Legacy Direction Backfill
# ---------------------------------------------------------------------------


def run_migrations(conn: sqlite3.Connection) -> None:
    """Idempotently add Living Direction columns/tables and backfill legacy Directions."""
    existing_cols = {r[1] for r in conn.execute("PRAGMA table_info(studio_lab_item)")}
    for col_name, col_ddl in STUDIO_LAB_ADDITIVE_COLUMNS:
        if col_name not in existing_cols:
            conn.execute(f"ALTER TABLE studio_lab_item ADD COLUMN {col_name} {col_ddl}")

    conn.execute(
        """CREATE UNIQUE INDEX IF NOT EXISTS idx_studio_lab_direction_uid
           ON studio_lab_item(direction_uid)
           WHERE direction_uid IS NOT NULL AND direction_uid != ''"""
    )
    conn.executescript(DIRECTIONS_SCHEMA_SQL)

    # Backfill any existing `kind = 'direction'` rows so legacy Directions have UIDs & v1 snapshots
    rows = [
        dict(r)
        for r in conn.execute("SELECT * FROM studio_lab_item WHERE kind='direction' ORDER BY id ASC")
    ]
    for row in rows:
        ensure_direction_initialized(conn, int(row["id"]))


def ensure_direction_initialized(
    conn: sqlite3.Connection,
    direction_id: int,
    *,
    default_today: date | None = None,
) -> None:
    """Guarantee a studio_lab_item(kind='direction') has a stable UID, normalized milestones, and v1 revision."""
    row = conn.execute("SELECT * FROM studio_lab_item WHERE id=?", (direction_id,)).fetchone()
    if not row or row["kind"] != "direction":
        return

    # Initialization is a one-time migration, not a read-time rewrite.
    if row["direction_uid"] and conn.execute(
        "SELECT 1 FROM direction_revision WHERE direction_id=? LIMIT 1", (direction_id,)
    ).fetchone():
        return

    now = life.utcnow()
    uid = (row["direction_uid"] or "").strip()
    if not uid:
        candidate = f"dir-legacy-{direction_id}" if row["legacy_entry_id"] else _slugify_uid(row["title"])
        while conn.execute(
            "SELECT 1 FROM studio_lab_item WHERE direction_uid=? AND id!=?",
            (candidate, direction_id),
        ).fetchone():
            candidate = _slugify_uid(row["title"])
        uid = candidate

    milestones = _normalize_milestones(_safe_json_list(row["milestones"]))
    vision = row["vision"] or row["summary"] or ""
    cadence = int(row["review_cadence_months"] or 6)
    if cadence < 1 or cadence > 60:
        cadence = 6
    next_rev = (row["next_review_date"] or "").strip()
    if not next_rev and row["status"] in ("active", "exploring"):
        anchor = default_today or life.today()
        next_rev = add_months(anchor, cadence).isoformat()

    rev_row = conn.execute(
        "SELECT max(version_number) AS max_v FROM direction_revision WHERE direction_id=?",
        (direction_id,),
    ).fetchone()
    max_v = int(rev_row["max_v"]) if rev_row and rev_row["max_v"] is not None else 0
    cur_v = max(1, max_v if max_v > 0 else int(row["current_version"] or 1))

    conn.execute(
        """UPDATE studio_lab_item
           SET direction_uid=?,
               schema_version=?,
               vision=?,
               milestones=?,
               review_cadence_months=?,
               next_review_date=?,
               current_version=?
           WHERE id=?""",
        (
            uid,
            CURRENT_SCHEMA_VERSION,
            vision,
            json.dumps(milestones),
            cadence,
            next_rev,
            cur_v,
            direction_id,
        ),
    )

    if max_v == 0:
        updated_row = conn.execute(
            "SELECT * FROM studio_lab_item WHERE id=?", (direction_id,)
        ).fetchone()
        snap = extract_snapshot_from_row(updated_row)
        conn.execute(
            """INSERT INTO direction_revision(
                   direction_id, version_number, snapshot_json, summary,
                   provenance, review_id, created_at
               ) VALUES (?,?,?,?,?,?,?)""",
            (
                direction_id,
                1,
                json.dumps(snap),
                "Initial direction baseline",
                "initial",
                None,
                row["created_at"] or now,
            ),
        )


def sync_from_lab_item_update(conn: sqlite3.Connection, item_id: int) -> None:
    """Keep direction_revision synchronized when a Direction is edited via /api/studio/lab."""
    row = conn.execute("SELECT * FROM studio_lab_item WHERE id=?", (item_id,)).fetchone()
    if not row or row["kind"] != "direction":
        return
    ensure_direction_initialized(conn, item_id)
    row = conn.execute("SELECT * FROM studio_lab_item WHERE id=?", (item_id,)).fetchone()
    latest = conn.execute(
        """SELECT version_number, snapshot_json
           FROM direction_revision
           WHERE direction_id=?
           ORDER BY version_number DESC LIMIT 1""",
        (item_id,),
    ).fetchone()
    if not latest:
        return
    prev_snap = _safe_json_dict(latest["snapshot_json"])
    cur_snap = extract_snapshot_from_row(row)
    diff = compute_snapshot_diff(prev_snap, cur_snap)
    if diff:
        next_v = int(latest["version_number"]) + 1
        now = life.utcnow()
        conn.execute(
            """INSERT INTO direction_revision(
                   direction_id, version_number, snapshot_json, summary,
                   provenance, review_id, created_at
               ) VALUES (?,?,?,?,?,?,?)""",
            (
                item_id,
                next_v,
                json.dumps(cur_snap),
                summarize_diff(diff, fallback="Updated via Lab editor"),
                "manual_edit",
                None,
                now,
            ),
        )
        conn.execute(
            "UPDATE studio_lab_item SET current_version=?, updated_at=? WHERE id=?",
            (next_v, now, item_id),
        )


# ---------------------------------------------------------------------------
# Snapshots, Diffs & Serializers
# ---------------------------------------------------------------------------


def extract_snapshot_from_row(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    """Build a canonical, deterministic strategic snapshot dict from a studio_lab_item row."""
    return {
        "title": row["title"],
        "summary": row["summary"],
        "domain": row["domain"],
        "horizon": row["horizon"] or "",
        "status": row["status"],
        "vision": row["vision"] or "",
        "strategicThesis": row["strategic_thesis"] or "",
        "primaryCapabilities": _normalize_string_list(
            _safe_json_list(row["primary_capabilities_json"]), 25, 240
        ),
        "secondaryCapabilities": _normalize_string_list(
            _safe_json_list(row["secondary_capabilities_json"]), 25, 240
        ),
        "supportingCapabilities": _normalize_string_list(
            _safe_json_list(row["supporting_capabilities_json"]), 25, 240
        ),
        "principles": _normalize_principles(_safe_json_list(row["principles_json"])),
        "constraints": row["constraints_text"] or "",
        "tradeoffs": row["tradeoffs_text"] or "",
        "changeTriggers": row["change_triggers_text"] or "",
        "assumptions": _normalize_assumptions(_safe_json_list(row["assumptions_json"])),
        "milestones": _normalize_milestones(_safe_json_list(row["milestones"])),
        "successIndicators": _normalize_string_list(
            _safe_json_list(row["success_indicators_json"]), 25, 320
        ),
        "nextStep": row["next_step"] or "",
        "notes": row["notes"] or "",
    }


def normalize_snapshot_dict(raw: dict[str, Any], fallback_title: str = "Untitled Direction") -> dict[str, Any]:
    title = _clamp(raw.get("title"), 200) or fallback_title
    raw_status = _clamp(raw.get("status"), 32).lower()
    status = raw_status if raw_status in VALID_DIRECTION_STATUSES else "active"
    return {
        "title": title,
        "summary": _clamp(raw.get("summary"), 1500),
        "domain": _clamp(raw.get("domain"), 80) or "General",
        "horizon": _clamp(raw.get("horizon"), 80),
        "status": status,
        "vision": _clamp(raw.get("vision"), 8000),
        "strategicThesis": _clamp(raw.get("strategicThesis"), 8000),
        "primaryCapabilities": _normalize_string_list(raw.get("primaryCapabilities"), 25, 240),
        "secondaryCapabilities": _normalize_string_list(raw.get("secondaryCapabilities"), 25, 240),
        "supportingCapabilities": _normalize_string_list(raw.get("supportingCapabilities"), 25, 240),
        "principles": _normalize_principles(raw.get("principles")),
        "constraints": _clamp(raw.get("constraints"), 4000),
        "tradeoffs": _clamp(raw.get("tradeoffs"), 4000),
        "changeTriggers": _clamp(raw.get("changeTriggers"), 4000),
        "assumptions": _normalize_assumptions(raw.get("assumptions")),
        "milestones": _normalize_milestones(raw.get("milestones")),
        "successIndicators": _normalize_string_list(raw.get("successIndicators"), 25, 320),
        "nextStep": _clamp(raw.get("nextStep"), 500),
        "notes": _clamp(raw.get("notes"), 4000),
    }


def compute_snapshot_diff(
    before_raw: dict[str, Any] | None,
    after_raw: dict[str, Any],
) -> list[dict[str, Any]]:
    """Compute a readable, field-by-field strategic diff between two snapshots."""
    if not before_raw:
        return []
    before = normalize_snapshot_dict(before_raw)
    after = normalize_snapshot_dict(after_raw)
    diffs: list[dict[str, Any]] = []

    scalar_keys = (
        "title",
        "horizon",
        "domain",
        "status",
        "summary",
        "vision",
        "strategicThesis",
        "constraints",
        "tradeoffs",
        "changeTriggers",
        "nextStep",
        "notes",
    )
    for key in scalar_keys:
        b_val = before.get(key, "")
        a_val = after.get(key, "")
        if b_val != a_val:
            diffs.append(
                {
                    "field": key,
                    "label": FIELD_LABELS.get(key, key),
                    "kind": "scalar",
                    "before": b_val,
                    "after": a_val,
                    "added": [],
                    "removed": [],
                    "modified": [],
                    "reordered": False,
                }
            )

    list_keys = (
        "primaryCapabilities",
        "secondaryCapabilities",
        "supportingCapabilities",
        "successIndicators",
    )
    for key in list_keys:
        b_list: list[str] = before.get(key, [])
        a_list: list[str] = after.get(key, [])
        if b_list != a_list:
            b_set = set(b_list)
            a_set = set(a_list)
            added = [x for x in a_list if x not in b_set]
            removed = [x for x in b_list if x not in a_set]
            reordered = not added and not removed and b_list != a_list
            diffs.append(
                {
                    "field": key,
                    "label": FIELD_LABELS.get(key, key),
                    "kind": "list",
                    "before": b_list,
                    "after": a_list,
                    "added": added,
                    "removed": removed,
                    "modified": [],
                    "reordered": reordered,
                }
            )

    # Principles diff by id
    if before["principles"] != after["principles"]:
        b_map = {p["id"]: p for p in before["principles"]}
        a_map = {p["id"]: p for p in after["principles"]}
        added = [p["title"] for pid, p in a_map.items() if pid not in b_map]
        removed = [p["title"] for pid, p in b_map.items() if pid not in a_map]
        modified: list[str] = []
        for pid, a_p in a_map.items():
            if pid in b_map and b_map[pid] != a_p:
                b_p = b_map[pid]
                if b_p["title"] != a_p["title"]:
                    modified.append(f"{b_p['title']} → {a_p['title']}")
                else:
                    modified.append(f"{a_p['title']} (detail updated)")
        reordered = (
            not added
            and not removed
            and not modified
            and [p["id"] for p in before["principles"]] != [p["id"] for p in after["principles"]]
        )
        diffs.append(
            {
                "field": "principles",
                "label": FIELD_LABELS["principles"],
                "kind": "structured",
                "before": before["principles"],
                "after": after["principles"],
                "added": added,
                "removed": removed,
                "modified": modified,
                "reordered": reordered,
            }
        )

    # Assumptions diff by id
    if before["assumptions"] != after["assumptions"]:
        b_map = {a["id"]: a for a in before["assumptions"]}
        a_map = {a["id"]: a for a in after["assumptions"]}
        added = [f"[{a['status']}] {a['statement']}" for aid, a in a_map.items() if aid not in b_map]
        removed = [a["statement"] for aid, a in b_map.items() if aid not in a_map]
        modified = []
        for aid, a_item in a_map.items():
            if aid in b_map and b_map[aid] != a_item:
                b_item = b_map[aid]
                if b_item["status"] != a_item["status"]:
                    modified.append(
                        f"{a_item['statement']} ({b_item['status']} → {a_item['status']})"
                    )
                elif b_item["statement"] != a_item["statement"]:
                    modified.append(f"{b_item['statement']} → {a_item['statement']}")
                else:
                    modified.append(f"{a_item['statement']} (note updated)")
        diffs.append(
            {
                "field": "assumptions",
                "label": FIELD_LABELS["assumptions"],
                "kind": "structured",
                "before": before["assumptions"],
                "after": after["assumptions"],
                "added": added,
                "removed": removed,
                "modified": modified,
                "reordered": False,
            }
        )

    # Milestones diff by stable id
    if before["milestones"] != after["milestones"]:
        b_map = {m["id"]: m for m in before["milestones"]}
        a_map = {m["id"]: m for m in after["milestones"]}
        added = [
            f"{m['period'] or m['date'] or 'Undated'} — {m['title']}"
            for mid, m in a_map.items()
            if mid not in b_map
        ]
        removed = [m["title"] for mid, m in b_map.items() if mid not in a_map]
        modified = []
        for mid, a_m in a_map.items():
            if mid in b_map and b_map[mid] != a_m:
                b_m = b_map[mid]
                changes: list[str] = []
                if b_m["title"] != a_m["title"]:
                    changes.append(f"title: '{b_m['title']}' → '{a_m['title']}'")
                if (b_m["period"] or b_m["date"]) != (a_m["period"] or a_m["date"]):
                    changes.append(
                        f"timing: {b_m['period'] or b_m['date'] or 'Undated'} → {a_m['period'] or a_m['date'] or 'Undated'}"
                    )
                if b_m["status"] != a_m["status"]:
                    changes.append(f"status: {b_m['status']} → {a_m['status']}")
                if b_m["purpose"] != a_m["purpose"]:
                    changes.append("purpose updated")
                if changes:
                    modified.append(f"{a_m['title']} ({'; '.join(changes)})")
        reordered = (
            not added
            and not removed
            and not modified
            and [m["id"] for m in before["milestones"]] != [m["id"] for m in after["milestones"]]
        )
        diffs.append(
            {
                "field": "milestones",
                "label": FIELD_LABELS["milestones"],
                "kind": "structured",
                "before": before["milestones"],
                "after": after["milestones"],
                "added": added,
                "removed": removed,
                "modified": modified,
                "reordered": reordered,
            }
        )

    return diffs


def summarize_diff(diffs: list[dict[str, Any]], fallback: str = "Strategic revision") -> str:
    if not diffs:
        return fallback
    labels = [d["label"] for d in diffs[:4]]
    suffix = f" (+{len(diffs) - 4} more)" if len(diffs) > 4 else ""
    return f"Updated {', '.join(labels)}{suffix}"


def serialize_direction_row(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    snap = extract_snapshot_from_row(row)
    return {
        "id": int(row["id"]),
        "directionUid": row["direction_uid"] or "",
        "schemaVersion": int(row["schema_version"] or CURRENT_SCHEMA_VERSION),
        "kind": "direction",
        **snap,
        "reviewCadenceMonths": int(row["review_cadence_months"] or 6),
        "lastReviewedAt": row["last_reviewed_at"] or "",
        "nextReviewDate": row["next_review_date"] or "",
        "currentVersion": int(row["current_version"] or 1),
        "sourceHighlightId": (
            int(row["source_highlight_id"]) if row["source_highlight_id"] is not None else None
        ),
        "createdAt": row["created_at"] or "",
        "updatedAt": row["updated_at"] or "",
    }


# ---------------------------------------------------------------------------
# Canonical Linked Objects Resolver (Read-Only Hydration)
# ---------------------------------------------------------------------------


def _load_courses_map() -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    try:
        import app
        import db as db_store

        acad_path = Path(app.DB)
        if not acad_path.exists():
            return result
        with db_store.connect(acad_path) as ac:
            courses = [dict(r) for r in ac.execute("SELECT id, name, status FROM course ORDER BY id")]
            mod_stats: dict[int, tuple[int, int]] = {}
            for r in ac.execute(
                """SELECT course_id,
                          count(*) AS total,
                          coalesce(sum(status='Reviewed'), 0) AS reviewed
                   FROM module
                   GROUP BY course_id"""
            ):
                mod_stats[int(r["course_id"])] = (int(r["total"] or 0), int(r["reviewed"] or 0))
            open_tasks: dict[int, int] = {}
            for r in ac.execute(
                """SELECT course_id, count(*) AS cnt
                   FROM course_review_task
                   WHERE status='open'
                   GROUP BY course_id"""
            ):
                open_tasks[int(r["course_id"])] = int(r["cnt"] or 0)
            for c in courses:
                cid = int(c["id"])
                total_m, rev_m = mod_stats.get(cid, (0, 0))
                tasks_cnt = open_tasks.get(cid, 0)
                st_label = "Completed" if c["status"] == "completed" else "Current course"
                mod_part = (
                    f"{rev_m}/{total_m} modules reviewed"
                    if total_m > 0
                    else "No modules added yet"
                )
                task_part = (
                    f" · {tasks_cnt} open review {'task' if tasks_cnt == 1 else 'tasks'}"
                    if tasks_cnt > 0
                    else ""
                )
                result[str(cid)] = {
                    "targetId": str(cid),
                    "title": c["name"],
                    "status": c["status"],
                    "progressSummary": f"{st_label} · {mod_part}{task_part}",
                    "targetKey": c["name"].strip().lower(),
                    "detail": {
                        "courseId": cid,
                        "courseStatus": c["status"],
                        "moduleCount": total_m,
                        "reviewedModuleCount": rev_m,
                        "openReviewTasks": tasks_cnt,
                    },
                }
    except Exception:
        return result
    return result


def _load_learning_paths_map() -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    try:
        import continuous_learning

        cl_path = continuous_learning.database()
        if not cl_path.exists():
            return result
        with sqlite3.connect(f"file:{cl_path}?mode=ro", uri=True) as lc:
            lc.row_factory = sqlite3.Row
            paths = [dict(r) for r in lc.execute("SELECT * FROM learning_path ORDER BY id")]
            for p in paths:
                pid = int(p["id"])
                stats = lc.execute(
                    """SELECT count(*) AS total,
                              coalesce(sum(done=1), 0) AS done,
                              coalesce(sum(optional=0), 0) AS core_total,
                              coalesce(sum(optional=0 AND done=1), 0) AS core_done
                       FROM task
                       WHERE path_id=?""",
                    (pid,),
                ).fetchone()
                mins_row = lc.execute(
                    """SELECT coalesce(sum(l.minutes), 0) AS mins
                       FROM study_log l
                       JOIN task t ON t.id = l.task_id
                       WHERE t.path_id=?""",
                    (pid,),
                ).fetchone()
                total = int(stats["total"] or 0) if stats else 0
                done = int(stats["done"] or 0) if stats else 0
                core_total = int(stats["core_total"] or 0) if stats else 0
                core_done = int(stats["core_done"] or 0) if stats else 0
                mins = int(mins_row["mins"] or 0) if mins_row else 0
                if core_total > 0 and core_done == core_total:
                    st = "completed"
                elif done > 0 or mins > 0:
                    st = "in_progress"
                else:
                    st = "active"
                summary_parts = [
                    f"{core_done}/{core_total} core resources complete"
                    if core_total > 0
                    else f"{done}/{total} resources complete"
                ]
                if mins > 0:
                    summary_parts.append(f"{mins} min logged")
                result[str(pid)] = {
                    "targetId": str(pid),
                    "title": p["title"],
                    "status": st,
                    "progressSummary": " · ".join(summary_parts),
                    "targetKey": (p.get("seed_key") or p["title"]).strip().lower(),
                    "detail": {
                        "pathId": pid,
                        "goal": p["goal"],
                        "coreDone": core_done,
                        "coreTotal": core_total,
                        "totalDone": done,
                        "totalTasks": total,
                        "loggedMinutes": mins,
                        "seedKey": p.get("seed_key"),
                    },
                }
    except Exception:
        return result
    return result


def _load_lab_targets_map(
    conn: sqlite3.Connection,
    kind: Literal["decision", "experiment"],
) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for r in conn.execute(
        "SELECT * FROM studio_lab_item WHERE kind=? ORDER BY id DESC",
        (kind,),
    ):
        iid = int(r["id"])
        if kind == "decision":
            opts = _safe_json_list(r["options"])
            chosen_id = r["chosen_option_id"] or ""
            chosen = next((o for o in opts if isinstance(o, dict) and o.get("id") == chosen_id), None)
            if chosen:
                prog = f"{r['status'].capitalize()} · Chose {chosen.get('name', 'option')}"
            else:
                prog = f"{r['status'].capitalize()} · {len(opts)} {'option' if len(opts) == 1 else 'options'}"
            detail = {
                "labId": iid,
                "domain": r["domain"],
                "optionCount": len(opts),
                "chosenOptionName": chosen.get("name") if chosen else None,
                "decisionDate": r["decision_date"],
            }
        else:
            ms = _normalize_milestones(_safe_json_list(r["milestones"]))
            done_cnt = sum(1 for m in ms if m["done"])
            if ms:
                prog = f"{r['status'].capitalize()} · {done_cnt}/{len(ms)} milestones complete"
            elif (r["next_step"] or "").strip():
                prog = f"{r['status'].capitalize()} · Next: {r['next_step']}"
            else:
                prog = f"{r['status'].capitalize()} · {r['domain']}"
            detail = {
                "labId": iid,
                "domain": r["domain"],
                "milestonesDone": done_cnt,
                "milestonesTotal": len(ms),
                "nextStep": r["next_step"],
            }
        result[str(iid)] = {
            "targetId": str(iid),
            "title": r["title"],
            "status": r["status"],
            "progressSummary": prog,
            "targetKey": r["title"].strip().lower(),
            "detail": detail,
        }
    return result


def resolve_direction_links(conn: sqlite3.Connection, direction_id: int) -> list[dict[str, Any]]:
    """Hydrate canonical cross-links read-only without duplicating operational state."""
    link_rows = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM direction_link WHERE direction_id=? ORDER BY id ASC",
            (direction_id,),
        )
    ]
    if not link_rows:
        return []

    needed_types = {r["target_type"] for r in link_rows}
    courses_map = _load_courses_map() if "course" in needed_types else {}
    paths_map = _load_learning_paths_map() if "learning_path" in needed_types else {}
    decisions_map = (
        _load_lab_targets_map(conn, "decision") if "lab_decision" in needed_types else {}
    )
    experiments_map = (
        _load_lab_targets_map(conn, "experiment") if "lab_experiment" in needed_types else {}
    )

    maps_by_type: dict[str, dict[str, dict[str, Any]]] = {
        "course": courses_map,
        "learning_path": paths_map,
        "lab_decision": decisions_map,
        "lab_experiment": experiments_map,
    }
    missing_descriptions: dict[str, str] = {
        "course": "Linked record was removed from Courses",
        "learning_path": "Linked path was removed from Continuous Learning",
        "lab_decision": "Linked decision was removed from Lab",
        "lab_experiment": "Linked experiment was removed from Lab",
    }

    hydrated: list[dict[str, Any]] = []
    for row in link_rows:
        ttype = row["target_type"]
        tid = str(row["target_id"])
        resolved = maps_by_type.get(ttype, {}).get(tid)
        if resolved:
            hydrated.append(
                {
                    "id": int(row["id"]),
                    "directionId": direction_id,
                    "targetType": ttype,
                    "targetId": tid,
                    "title": resolved["title"],
                    "targetLabelHint": row["target_label_hint"] or resolved["title"],
                    "targetKey": resolved["targetKey"],
                    "relationNote": row["relation_note"] or "",
                    "missing": False,
                    "status": resolved["status"],
                    "progressSummary": resolved["progressSummary"],
                    "detail": resolved["detail"],
                    "createdAt": row["created_at"],
                }
            )
        else:
            fallback_title = row["target_label_hint"] or f"{ttype.replace('_', ' ').title()} #{tid}"
            hydrated.append(
                {
                    "id": int(row["id"]),
                    "directionId": direction_id,
                    "targetType": ttype,
                    "targetId": tid,
                    "title": fallback_title,
                    "targetLabelHint": row["target_label_hint"] or "",
                    "targetKey": (row["target_label_hint"] or "").strip().lower(),
                    "relationNote": row["relation_note"] or "",
                    "missing": True,
                    "status": "missing",
                    "progressSummary": missing_descriptions.get(ttype, "Linked record unavailable"),
                    "detail": {},
                    "createdAt": row["created_at"],
                }
            )
    return hydrated


# ---------------------------------------------------------------------------
# Restrained Today Reminders
# ---------------------------------------------------------------------------


def direction_review_reminders(conn: sqlite3.Connection, today_day: date) -> list[dict[str, Any]]:
    """Return upcoming (<=14 days) or overdue Direction reviews for local Today summary.

    Never emits reminders when next_review_date is more than 14 days away or when
    a Direction is paused, decided, or shipped.
    """
    reminders: list[dict[str, Any]] = []
    rows = conn.execute(
        """SELECT id, direction_uid, title, horizon, status, next_review_date, last_reviewed_at
           FROM studio_lab_item
           WHERE kind='direction' AND status IN ('active', 'exploring')
           ORDER BY next_review_date ASC, id ASC"""
    ).fetchall()
    for r in rows:
        raw_due = (r["next_review_date"] or "").strip()
        if not raw_due:
            continue
        try:
            due = date.fromisoformat(raw_due)
        except ValueError:
            continue
        days_until = (due - today_day).days
        if days_until > REVIEW_REMINDER_WINDOW_DAYS:
            continue
        if days_until < 0:
            rem_status = "overdue"
            msg = f"Strategic review overdue · {due.isoformat()}"
        elif days_until == 0:
            rem_status = "due_today"
            msg = "Strategic review due today"
        else:
            rem_status = "upcoming"
            msg = f"Strategic review due {due:%b %d} (in {days_until}d)"
        reminders.append(
            {
                "direction_id": int(r["id"]),
                "direction_uid": r["direction_uid"] or "",
                "title": r["title"],
                "horizon": r["horizon"] or "",
                "next_review_date": due.isoformat(),
                "last_reviewed_at": r["last_reviewed_at"] or "",
                "days_until": days_until,
                "status": rem_status,
                "message": msg,
            }
        )
    return reminders


def workspace_reminders(conn: sqlite3.Connection, today_day: date) -> list[dict[str, Any]]:
    """Format due/upcoming Direction reviews for the Today 'Worth a moment' strip."""
    return [
        {
            "id": item["direction_id"],
            "title": item["title"],
            "tab": "Lab",
            "message": item["message"],
        }
        for item in direction_review_reminders(conn, today_day)
    ]


# ---------------------------------------------------------------------------
# Full Detail Loader
# ---------------------------------------------------------------------------


def _require_direction_row(conn: sqlite3.Connection, direction_id: int) -> sqlite3.Row:
    row = conn.execute(
        "SELECT * FROM studio_lab_item WHERE id=? AND kind='direction'",
        (direction_id,),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Direction not found")
    ensure_direction_initialized(conn, direction_id)
    return conn.execute(
        "SELECT * FROM studio_lab_item WHERE id=? AND kind='direction'",
        (direction_id,),
    ).fetchone()


def get_direction_detail_from_conn(conn: sqlite3.Connection, direction_id: int) -> dict[str, Any]:
    row = _require_direction_row(conn, direction_id)
    direction = serialize_direction_row(row)

    rev_rows = [
        dict(r)
        for r in conn.execute(
            """SELECT r.*, rv.review_uid
               FROM direction_revision r
               LEFT JOIN direction_review rv ON rv.id = r.review_id
               WHERE r.direction_id=?
               ORDER BY r.version_number ASC""",
            (direction_id,),
        )
    ]
    snapshots_by_version: dict[int, dict[str, Any]] = {}
    revisions_asc: list[dict[str, Any]] = []
    for rr in rev_rows:
        vnum = int(rr["version_number"])
        snap = normalize_snapshot_dict(_safe_json_dict(rr["snapshot_json"]), direction["title"])
        snapshots_by_version[vnum] = snap
        prev_snap = snapshots_by_version.get(vnum - 1)
        diff = compute_snapshot_diff(prev_snap, snap) if prev_snap else []
        revisions_asc.append(
            {
                "id": int(rr["id"]),
                "directionId": direction_id,
                "versionNumber": vnum,
                "summary": rr["summary"] or "",
                "provenance": rr["provenance"],
                "reviewId": int(rr["review_id"]) if rr["review_id"] is not None else None,
                "reviewUid": rr.get("review_uid"),
                "createdAt": rr["created_at"],
                "snapshot": snap,
                "diffFromPrevious": diff,
            }
        )
    revisions = list(reversed(revisions_asc))

    review_rows = [
        dict(r)
        for r in conn.execute(
            """SELECT * FROM direction_review
               WHERE direction_id=?
               ORDER BY review_date DESC, id DESC""",
            (direction_id,),
        )
    ]
    reviews: list[dict[str, Any]] = []
    current_snap = extract_snapshot_from_row(row)
    for rvr in review_rows:
        base_v = int(rvr["base_version"])
        base_snap = snapshots_by_version.get(base_v) or current_snap
        proposed = _safe_json_dict(rvr["proposed_revisions_json"])
        if proposed:
            merged_candidate = normalize_snapshot_dict({**base_snap, **proposed}, direction["title"])
            proposal_diff = compute_snapshot_diff(base_snap, merged_candidate)
        else:
            proposal_diff = []
        reviews.append(
            {
                "id": int(rvr["id"]),
                "directionId": direction_id,
                "reviewUid": rvr["review_uid"],
                "reviewDate": rvr["review_date"],
                "baseVersion": base_v,
                "progress": rvr["progress"] or "",
                "evidence": rvr["evidence"] or "",
                "changedCircumstances": rvr["changed_circumstances"] or "",
                "assumptionsAssessment": rvr["assumptions_assessment"] or "",
                "strategicAssessment": rvr["strategic_assessment"] or "",
                "proposedRevisions": proposed,
                "proposalDiff": proposal_diff,
                "nextFocus": rvr["next_focus"] or "",
                "outcome": rvr["outcome"],
                "proposalStatus": rvr["proposal_status"],
                "resultingVersion": (
                    int(rvr["resulting_version"]) if rvr["resulting_version"] is not None else None
                ),
                "decidedAt": rvr["decided_at"] or "",
                "createdAt": rvr["created_at"],
            }
        )

    links = resolve_direction_links(conn, direction_id)

    return {
        "direction": direction,
        "links": links,
        "reviews": reviews,
        "revisions": revisions,
    }


# ---------------------------------------------------------------------------
# Pydantic Payloads
# ---------------------------------------------------------------------------


class PrincipleInput(BaseModel):
    id: str = Field(default="", max_length=128)
    title: str = Field(min_length=1, max_length=240)
    detail: str = Field(default="", max_length=1200)


class AssumptionInput(BaseModel):
    id: str = Field(default="", max_length=128)
    statement: str = Field(min_length=1, max_length=500)
    status: AssumptionStatus = "valid"
    note: str = Field(default="", max_length=1000)


class DirectionMilestoneInput(BaseModel):
    id: str = Field(default="", max_length=128)
    period: str = Field(default="", max_length=80)
    date: str = Field(default="", max_length=32)
    title: str = Field(min_length=1, max_length=240)
    purpose: str = Field(default="", max_length=1000)
    status: MilestoneStatus = "planned"
    done: bool | None = None


class DirectionUpsertInput(BaseModel):
    directionUid: str | None = Field(default=None, max_length=96)
    title: str = Field(min_length=1, max_length=200)
    summary: str = Field(default="", max_length=1500)
    domain: str = Field(default="Career / Engineering", max_length=80)
    horizon: str = Field(default="", max_length=80)
    status: DirectionStatus = "active"
    vision: str = Field(default="", max_length=8000)
    strategicThesis: str = Field(default="", max_length=8000)
    primaryCapabilities: list[str] = Field(default_factory=list, max_length=25)
    secondaryCapabilities: list[str] = Field(default_factory=list, max_length=25)
    supportingCapabilities: list[str] = Field(default_factory=list, max_length=25)
    principles: list[PrincipleInput] = Field(default_factory=list, max_length=30)
    constraints: str = Field(default="", max_length=4000)
    tradeoffs: str = Field(default="", max_length=4000)
    changeTriggers: str = Field(default="", max_length=4000)
    assumptions: list[AssumptionInput] = Field(default_factory=list, max_length=30)
    milestones: list[DirectionMilestoneInput] = Field(default_factory=list, max_length=30)
    successIndicators: list[str] = Field(default_factory=list, max_length=25)
    nextStep: str = Field(default="", max_length=500)
    notes: str = Field(default="", max_length=4000)
    reviewCadenceMonths: int = Field(default=6, ge=1, le=60)
    nextReviewDate: str = Field(default="", max_length=32)
    revisionSummary: str = Field(default="", max_length=300)


class MilestoneStatusPatch(BaseModel):
    status: MilestoneStatus


class ReviewCreateInput(BaseModel):
    reviewDate: str = Field(default="", max_length=32)
    progress: str = Field(default="", max_length=6000)
    evidence: str = Field(default="", max_length=6000)
    changedCircumstances: str = Field(default="", max_length=6000)
    assumptionsAssessment: str = Field(default="", max_length=6000)
    strategicAssessment: str = Field(default="", max_length=6000)
    nextFocus: str = Field(default="", max_length=4000)
    outcome: ReviewOutcome = "continue"
    proposedRevisions: dict[str, Any] | None = None
    nextReviewDate: str = Field(default="", max_length=32)


class ReviewDecisionInput(BaseModel):
    decision: Literal["approve", "reject"]
    summary: str = Field(default="", max_length=300)


class DirectionLinkInput(BaseModel):
    targetType: LinkTargetType
    targetId: str | int
    relationNote: str = Field(default="", max_length=400)


class DirectionImportPayload(BaseModel):
    rawJson: str | None = None
    bundle: dict[str, Any] | None = None


# ---------------------------------------------------------------------------
# Snapshot persistence helpers
# ---------------------------------------------------------------------------


def _write_snapshot_to_lab_item(
    conn: sqlite3.Connection,
    direction_id: int,
    snap: dict[str, Any],
    *,
    current_version: int,
    now: str,
    cadence_months: int | None = None,
    next_review_date: str | None = None,
    last_reviewed_at: str | None = None,
) -> None:
    row = conn.execute("SELECT * FROM studio_lab_item WHERE id=?", (direction_id,)).fetchone()
    eff_cadence = cadence_months if cadence_months is not None else int(row["review_cadence_months"] or 6)
    eff_next_rev = next_review_date if next_review_date is not None else (row["next_review_date"] or "")
    eff_last_rev = last_reviewed_at if last_reviewed_at is not None else (row["last_reviewed_at"] or "")
    conn.execute(
        """UPDATE studio_lab_item
           SET title=?,
               summary=?,
               domain=?,
               horizon=?,
               status=?,
               vision=?,
               strategic_thesis=?,
               primary_capabilities_json=?,
               secondary_capabilities_json=?,
               supporting_capabilities_json=?,
               principles_json=?,
               constraints_text=?,
               tradeoffs_text=?,
               change_triggers_text=?,
               assumptions_json=?,
               milestones=?,
               success_indicators_json=?,
               next_step=?,
               notes=?,
               review_cadence_months=?,
               last_reviewed_at=?,
               next_review_date=?,
               current_version=?,
               updated_at=?
           WHERE id=?""",
        (
            snap["title"],
            snap["summary"],
            snap["domain"],
            snap["horizon"],
            snap["status"],
            snap["vision"],
            snap["strategicThesis"],
            json.dumps(snap["primaryCapabilities"]),
            json.dumps(snap["secondaryCapabilities"]),
            json.dumps(snap["supportingCapabilities"]),
            json.dumps(snap["principles"]),
            snap["constraints"],
            snap["tradeoffs"],
            snap["changeTriggers"],
            json.dumps(snap["assumptions"]),
            json.dumps(snap["milestones"]),
            json.dumps(snap["successIndicators"]),
            snap["nextStep"],
            snap["notes"],
            eff_cadence,
            eff_last_rev,
            eff_next_rev,
            current_version,
            now,
            direction_id,
        ),
    )


def _payload_to_snapshot(payload: DirectionUpsertInput) -> dict[str, Any]:
    title = _clamp(payload.title, 200)
    if not title:
        raise HTTPException(422, "Direction title is required")
    for m in payload.milestones:
        if m.date:
            _validate_iso_date(m.date, "milestone.date")
    return normalize_snapshot_dict(
        {
            "title": title,
            "summary": payload.summary,
            "domain": payload.domain,
            "horizon": payload.horizon,
            "status": payload.status,
            "vision": payload.vision,
            "strategicThesis": payload.strategicThesis,
            "primaryCapabilities": payload.primaryCapabilities,
            "secondaryCapabilities": payload.secondaryCapabilities,
            "supportingCapabilities": payload.supportingCapabilities,
            "principles": [p.model_dump() for p in payload.principles],
            "constraints": payload.constraints,
            "tradeoffs": payload.tradeoffs,
            "changeTriggers": payload.changeTriggers,
            "assumptions": [a.model_dump() for a in payload.assumptions],
            "milestones": [m.model_dump(exclude_none=True) for m in payload.milestones],
            "successIndicators": payload.successIndicators,
            "nextStep": payload.nextStep,
            "notes": payload.notes,
        },
        fallback_title=title,
    )


# ---------------------------------------------------------------------------
# Portable Export (JSON & Markdown) and Validated Preview/Apply Import
# ---------------------------------------------------------------------------


def build_json_export(conn: sqlite3.Connection, direction_id: int) -> dict[str, Any]:
    detail = get_direction_detail_from_conn(conn, direction_id)
    d = detail["direction"]

    portable_links = [
        {
            "targetType": lnk["targetType"],
            "targetId": lnk["targetId"],
            "targetTitle": lnk["title"],
            "targetKey": lnk["targetKey"],
            "relationNote": lnk["relationNote"],
        }
        for lnk in detail["links"]
    ]

    portable_reviews = [
        {
            "reviewUid": rv["reviewUid"],
            "reviewDate": rv["reviewDate"],
            "baseVersion": rv["baseVersion"],
            "progress": rv["progress"],
            "evidence": rv["evidence"],
            "changedCircumstances": rv["changedCircumstances"],
            "assumptionsAssessment": rv["assumptionsAssessment"],
            "strategicAssessment": rv["strategicAssessment"],
            "proposedRevisions": rv["proposedRevisions"],
            "nextFocus": rv["nextFocus"],
            "outcome": rv["outcome"],
            "proposalStatus": rv["proposalStatus"],
            "resultingVersion": rv["resultingVersion"],
            "decidedAt": rv["decidedAt"],
            "createdAt": rv["createdAt"],
        }
        for rv in reversed(detail["reviews"])
    ]

    portable_revisions = [
        {
            "versionNumber": rev["versionNumber"],
            "summary": rev["summary"],
            "provenance": rev["provenance"],
            "reviewUid": rev["reviewUid"],
            "createdAt": rev["createdAt"],
            "snapshot": rev["snapshot"],
        }
        for rev in reversed(detail["revisions"])
    ]

    direction_export = {
        "directionUid": d["directionUid"],
        "schemaVersion": CURRENT_SCHEMA_VERSION,
        **{k: d[k] for k in SNAPSHOT_KEYS},
        "reviewCadenceMonths": d["reviewCadenceMonths"],
        "lastReviewedAt": d["lastReviewedAt"],
        "nextReviewDate": d["nextReviewDate"],
        "currentVersion": d["currentVersion"],
    }

    return {
        "exportSchema": EXPORT_SCHEMA_ID,
        "schemaVersion": CURRENT_SCHEMA_VERSION,
        "exportedAt": life.utcnow(),
        "directionUid": d["directionUid"],
        "direction": direction_export,
        "links": portable_links,
        "reviews": portable_reviews,
        "revisions": portable_revisions,
    }


def build_markdown_export(conn: sqlite3.Connection, direction_id: int) -> tuple[str, str]:
    detail = get_direction_detail_from_conn(conn, direction_id)
    d = detail["direction"]
    slug = re.sub(r"[^a-z0-9]+", "-", (d["directionUid"] or d["title"]).lower()).strip("-") or "direction"
    filename = f"{slug}-v{d['currentVersion']}.md"

    lines: list[str] = [
        f"# Living Direction: {d['title']}",
        "",
        "## 1. Approved Strategy Metadata",
        f"- **Direction UID:** `{d['directionUid']}`",
        f"- **Current Approved Version:** `v{d['currentVersion']}` (schema v{d['schemaVersion']})",
        f"- **Domain:** {d['domain']}",
        f"- **Planning Horizon:** {d['horizon'] or 'Unspecified'}",
        f"- **Status:** {d['status'].capitalize()}",
        f"- **Review Cadence:** Every {d['reviewCadenceMonths']} months",
        f"- **Last Reviewed:** {d['lastReviewedAt'] or 'Not yet reviewed'}",
        f"- **Next Scheduled Review:** {d['nextReviewDate'] or 'Unscheduled'}",
    ]
    if d["summary"]:
        lines.extend(["", f"> {d['summary']}"])

    lines.extend(
        [
            "",
            "## 2. Vision & Strategic Thesis",
            "### Vision",
            d["vision"] or "_No vision recorded._",
            "",
            "### Strategic Thesis (Why This Strategy)",
            d["strategicThesis"] or "_No strategic thesis recorded._",
            "",
            "## 3. Tiered Capability Priorities",
            "### Primary Capabilities (Deep professional expertise)",
        ]
    )
    if d["primaryCapabilities"]:
        lines.extend([f"{idx + 1}. {cap}" for idx, cap in enumerate(d["primaryCapabilities"])])
    else:
        lines.append("_None listed._")

    lines.extend(["", "### Secondary Capabilities (Substantial working expertise)"])
    if d["secondaryCapabilities"]:
        lines.extend([f"{idx + 1}. {cap}" for idx, cap in enumerate(d["secondaryCapabilities"])])
    else:
        lines.append("_None listed._")

    lines.extend(["", "### Supporting Capabilities (Practical fluency)"])
    if d["supportingCapabilities"]:
        lines.extend([f"{idx + 1}. {cap}" for idx, cap in enumerate(d["supportingCapabilities"])])
    else:
        lines.append("_None listed._")

    lines.extend(["", "## 4. Strategic Principles, Constraints & Change Triggers", "### Principles"])
    if d["principles"]:
        for idx, p in enumerate(d["principles"]):
            if p["detail"]:
                lines.append(f"{idx + 1}. **{p['title']}** — {p['detail']}")
            else:
                lines.append(f"{idx + 1}. **{p['title']}**")
    else:
        lines.append("_No principles defined._")

    lines.extend(
        [
            "",
            f"### Constraints\n{d['constraints'] or '_None specified._'}",
            "",
            f"### Tradeoffs\n{d['tradeoffs'] or '_None specified._'}",
            "",
            f"### What Would Justify Changing This Strategy\n{d['changeTriggers'] or '_None specified._'}",
            "",
            "## 5. Key Assumptions & Current Validity",
        ]
    )
    if d["assumptions"]:
        for a in d["assumptions"]:
            note_part = f" — _{a['note']}_" if a["note"] else ""
            lines.append(f"- **[{a['status'].upper()}]** {a['statement']}{note_part}")
    else:
        lines.append("_No explicit assumptions recorded._")

    lines.extend(["", "## 6. Multi-Year Milestone Roadmap"])
    if d["milestones"]:
        for m in d["milestones"]:
            timing = m["period"] or m["date"] or "Undated"
            lines.append(f"- **[{m['status']}] {timing} — {m['title']}**")
            if m["purpose"]:
                lines.append(f"  - Purpose: {m['purpose']}")
    else:
        lines.append("_No milestones defined._")

    lines.extend(["", "### Qualitative Success Indicators (No Artificial % Scores)"])
    if d["successIndicators"]:
        for ind in d["successIndicators"]:
            lines.append(f"- {ind}")
    else:
        lines.append("_No qualitative indicators defined._")

    if d["nextStep"]:
        lines.extend(["", f"**Immediate Next Step:** {d['nextStep']}"])
    if d["notes"]:
        lines.extend(["", f"**Working Notes:** {d['notes']}"])

    lines.extend(
        [
            "",
            "## 7. Verified Linked Operational Progress (Read-Only Canonical Sources)",
        ]
    )
    if detail["links"]:
        for lnk in detail["links"]:
            kind_label = {
                "course": "Course",
                "learning_path": "Continuous Learning Path",
                "lab_decision": "Lab Decision",
                "lab_experiment": "Lab Experiment",
            }.get(lnk["targetType"], lnk["targetType"])
            note_suffix = f" ({lnk['relationNote']})" if lnk["relationNote"] else ""
            missing_tag = " [MISSING IN LOCAL DB]" if lnk["missing"] else ""
            lines.append(
                f"- **{kind_label}: {lnk['title']}**{missing_tag} — {lnk['progressSummary']}{note_suffix}"
            )
    else:
        lines.append("_No linked Courses, Continuous Learning paths, Decisions, or Experiments._")

    lines.extend(["", "## 8. Strategic Review History"])
    if detail["reviews"]:
        for rv in detail["reviews"]:
            outcome_lbl = OUTCOME_LABELS.get(rv["outcome"], rv["outcome"])
            ver_info = (
                f" → produced `v{rv['resultingVersion']}`"
                if rv["resultingVersion"]
                else f" (proposal: `{rv['proposalStatus']}`)"
            )
            lines.extend(
                [
                    f"### Review {rv['reviewDate']} (Base `v{rv['baseVersion']}` · {outcome_lbl}{ver_info})",
                    f"- **Progress:** {rv['progress'] or '—'}",
                    f"- **Evidence:** {rv['evidence'] or '—'}",
                    f"- **Changed Circumstances:** {rv['changedCircumstances'] or '—'}",
                    f"- **Assumptions Assessment:** {rv['assumptionsAssessment'] or '—'}",
                    f"- **Strategic Assessment:** {rv['strategicAssessment'] or '—'}",
                    f"- **Next 6-Month Focus:** {rv['nextFocus'] or '—'}",
                    "",
                ]
            )
    else:
        lines.extend(["_No formal 6-month reviews recorded yet._", ""])

    lines.append("## 9. Immutable Revision Timeline")
    for rev in detail["revisions"]:
        lines.append(
            f"- **`v{rev['versionNumber']}`** ({rev['provenance']} · {rev['createdAt'][:10]}): {rev['summary']}"
        )

    lines.append("")
    return filename, "\n".join(lines)


def validate_and_parse_import_bundle(
    payload: DirectionImportPayload,
) -> tuple[dict[str, Any] | None, list[str], list[str]]:
    """Validate an incoming portable JSON bundle without touching SQLite."""
    errors: list[str] = []
    warnings: list[str] = []

    raw_obj: Any = None
    if payload.rawJson is not None:
        text = payload.rawJson.strip()
        if not text:
            return None, ["JSON input cannot be empty"], []
        try:
            raw_obj = json.loads(text)
        except json.JSONDecodeError as exc:
            return None, [f"Invalid JSON syntax: {exc.msg} (line {exc.lineno}, col {exc.colno})"], []
    elif payload.bundle is not None:
        raw_obj = payload.bundle
    else:
        return None, ["Provide either rawJson or bundle"], []

    if not isinstance(raw_obj, dict):
        return None, ["Root JSON value must be an object"], []

    export_schema = raw_obj.get("exportSchema")
    if export_schema != EXPORT_SCHEMA_ID:
        errors.append(
            f"Unsupported or missing exportSchema '{export_schema}'; expected '{EXPORT_SCHEMA_ID}'"
        )

    schema_ver = raw_obj.get("schemaVersion")
    if schema_ver != CURRENT_SCHEMA_VERSION:
        errors.append(
            f"Unsupported schemaVersion '{schema_ver}'; expected {CURRENT_SCHEMA_VERSION}"
        )

    dir_obj = raw_obj.get("direction")
    if not isinstance(dir_obj, dict):
        errors.append("'direction' object is required")
        return None, errors, warnings

    title = _clamp(dir_obj.get("title"), 200)
    if not title:
        errors.append("direction.title is required and must be non-empty")

    raw_uid = _clamp(raw_obj.get("directionUid") or dir_obj.get("directionUid"), 96)
    if not raw_uid:
        errors.append("directionUid is required for portable import")
    elif not re.fullmatch(r"[A-Za-z0-9._\-]{2,96}", raw_uid):
        errors.append(
            "directionUid must be 2-96 characters using letters, digits, hyphens, underscores, or dots"
        )

    raw_status = _clamp(dir_obj.get("status") or "active", 32).lower()
    if raw_status not in VALID_DIRECTION_STATUSES:
        errors.append(
            f"Invalid direction.status '{raw_status}'; expected one of {sorted(VALID_DIRECTION_STATUSES)}"
        )

    cadence_raw = dir_obj.get("reviewCadenceMonths", 6)
    if not isinstance(cadence_raw, int) or isinstance(cadence_raw, bool) or not (1 <= cadence_raw <= 60):
        errors.append("direction.reviewCadenceMonths must be an integer between 1 and 60")

    for date_field in ("lastReviewedAt", "nextReviewDate"):
        d_val = _clamp(dir_obj.get(date_field), 32)
        if d_val:
            try:
                parsed_d = date.fromisoformat(d_val)
                if parsed_d.year < 1900 or parsed_d.year > 9998:
                    raise ValueError()
            except ValueError:
                errors.append(f"direction.{date_field} must be YYYY-MM-DD or empty")

    for cap_field in ("primaryCapabilities", "secondaryCapabilities", "supportingCapabilities", "successIndicators"):
        if cap_field in dir_obj and not isinstance(dir_obj.get(cap_field), list):
            errors.append(f"direction.{cap_field} must be a list")

    if "principles" in dir_obj:
        if not isinstance(dir_obj["principles"], list):
            errors.append("direction.principles must be a list")
        else:
            for idx, p in enumerate(dir_obj["principles"]):
                if not isinstance(p, dict) or not _clamp(p.get("title"), 240):
                    errors.append(f"direction.principles[{idx}] must be an object with a non-empty title")

    if "assumptions" in dir_obj:
        if not isinstance(dir_obj["assumptions"], list):
            errors.append("direction.assumptions must be a list")
        else:
            for idx, a in enumerate(dir_obj["assumptions"]):
                if not isinstance(a, dict) or not _clamp(a.get("statement"), 500):
                    errors.append(
                        f"direction.assumptions[{idx}] must be an object with a non-empty statement"
                    )
                elif _clamp(a.get("status") or "valid", 32).lower() not in VALID_ASSUMPTION_STATUSES:
                    errors.append(
                        f"direction.assumptions[{idx}].status must be valid, weakened, or disproven"
                    )

    if "milestones" in dir_obj:
        if not isinstance(dir_obj["milestones"], list):
            errors.append("direction.milestones must be a list")
        else:
            for idx, m in enumerate(dir_obj["milestones"]):
                if not isinstance(m, dict) or not _clamp(m.get("title"), 240):
                    errors.append(f"direction.milestones[{idx}] must be an object with a non-empty title")
                else:
                    st = _clamp(m.get("status") or "planned", 32).lower()
                    if st not in VALID_MILESTONE_STATUSES:
                        errors.append(
                            f"direction.milestones[{idx}].status '{st}' is invalid"
                        )
                    m_date = _clamp(m.get("date"), 32)
                    if m_date:
                        try:
                            date.fromisoformat(m_date)
                        except ValueError:
                            errors.append(
                                f"direction.milestones[{idx}].date must be YYYY-MM-DD (use 'period' for labels like 'Spring 2027')"
                            )

    raw_links = raw_obj.get("links", [])
    if not isinstance(raw_links, list):
        errors.append("'links' must be a list")
        raw_links = []
    else:
        for idx, lnk in enumerate(raw_links):
            if not isinstance(lnk, dict):
                errors.append(f"links[{idx}] must be an object")
                continue
            ttype = _clamp(lnk.get("targetType"), 32)
            if ttype not in VALID_LINK_TARGETS:
                errors.append(f"links[{idx}].targetType '{ttype}' is invalid")
            if not _clamp(lnk.get("targetId"), 128) and not _clamp(lnk.get("targetTitle"), 240):
                errors.append(f"links[{idx}] requires targetId or targetTitle")

    raw_reviews = raw_obj.get("reviews", [])
    if not isinstance(raw_reviews, list):
        errors.append("'reviews' must be a list")
        raw_reviews = []
    else:
        seen_review_uids: set[str] = set()
        for idx, rv in enumerate(raw_reviews):
            if not isinstance(rv, dict):
                errors.append(f"reviews[{idx}] must be an object")
                continue
            review_uid = _clamp(rv.get('reviewUid'), 128)
            if review_uid and review_uid in seen_review_uids:
                errors.append(f"Duplicate reviewUid {review_uid}")
            seen_review_uids.add(review_uid)
            r_date = _clamp(rv.get("reviewDate"), 32)
            try:
                date.fromisoformat(r_date)
            except ValueError:
                errors.append(f"reviews[{idx}].reviewDate must be YYYY-MM-DD")
            if _clamp(rv.get("outcome"), 32) not in VALID_REVIEW_OUTCOMES:
                errors.append(f"reviews[{idx}].outcome is invalid")
            if _clamp(rv.get("proposalStatus") or "none", 32) not in VALID_PROPOSAL_STATUSES:
                errors.append(f"reviews[{idx}].proposalStatus is invalid")
            version = rv.get("baseVersion", 1)
            if not isinstance(version, int) or isinstance(version, bool) or version < 1:
                errors.append(f"reviews[{idx}].baseVersion must be a positive integer")

    raw_revisions = raw_obj.get("revisions", [])
    if not isinstance(raw_revisions, list):
        errors.append("'revisions' must be a list")
        raw_revisions = []
    else:
        seen_versions: set[int] = set()
        for idx, rev in enumerate(raw_revisions):
            if not isinstance(rev, dict):
                errors.append(f"revisions[{idx}] must be an object")
                continue
            vnum = rev.get("versionNumber")
            if not isinstance(vnum, int) or isinstance(vnum, bool) or vnum < 1:
                errors.append(f"revisions[{idx}].versionNumber must be a positive integer")
            elif vnum in seen_versions:
                errors.append(f"Duplicate revision versionNumber {vnum}")
            else:
                seen_versions.add(vnum)
            prov = _clamp(rev.get("provenance") or "import", 32)
            if prov not in VALID_REVISION_PROVENANCES:
                errors.append(f"revisions[{idx}].provenance '{prov}' is invalid")
            if not isinstance(rev.get("snapshot"), dict):
                errors.append(f"revisions[{idx}].snapshot must be an object")

    version = dir_obj.get("currentVersion", 1)
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        errors.append("direction.currentVersion must be a positive integer")
    if errors:
        return None, errors, warnings

    normalized_snap = normalize_snapshot_dict(dir_obj, fallback_title=title)
    normalized_revisions: list[dict[str, Any]] = []
    for rev in sorted(raw_revisions, key=lambda r: int(r["versionNumber"])):
        normalized_revisions.append(
            {
                "versionNumber": int(rev["versionNumber"]),
                "summary": _clamp(rev.get("summary"), 300) or f"Imported revision v{rev['versionNumber']}",
                "provenance": _clamp(rev.get("provenance") or "import", 32),
                "reviewUid": _clamp(rev.get("reviewUid"), 128) or None,
                "createdAt": _clamp(rev.get("createdAt"), 64) or life.utcnow(),
                "snapshot": normalize_snapshot_dict(rev["snapshot"], fallback_title=title),
            }
        )

    normalized_reviews: list[dict[str, Any]] = []
    for idx, rv in enumerate(raw_reviews):
        ruid = _clamp(rv.get("reviewUid"), 128) or f"rev-import-{idx + 1}-{uuid.uuid4().hex[:8]}"
        prop = rv.get("proposedRevisions")
        normalized_reviews.append(
            {
                "reviewUid": ruid,
                "reviewDate": date.fromisoformat(_clamp(rv["reviewDate"], 32)).isoformat(),
                "baseVersion": max(1, int(rv.get("baseVersion") or 1)),
                "progress": _clamp(rv.get("progress"), 6000),
                "evidence": _clamp(rv.get("evidence"), 6000),
                "changedCircumstances": _clamp(rv.get("changedCircumstances"), 6000),
                "assumptionsAssessment": _clamp(rv.get("assumptionsAssessment"), 6000),
                "strategicAssessment": _clamp(rv.get("strategicAssessment"), 6000),
                "proposedRevisions": prop if isinstance(prop, dict) else {},
                "nextFocus": _clamp(rv.get("nextFocus"), 4000),
                "outcome": _clamp(rv["outcome"], 32),
                "proposalStatus": _clamp(rv.get("proposalStatus") or "none", 32),
                "resultingVersion": (
                    int(rv["resultingVersion"])
                    if isinstance(rv.get("resultingVersion"), int)
                    and not isinstance(rv.get("resultingVersion"), bool)
                    else None
                ),
                "decidedAt": _clamp(rv.get("decidedAt"), 64),
                "createdAt": _clamp(rv.get("createdAt"), 64) or life.utcnow(),
            }
        )

    normalized_links: list[dict[str, str]] = []
    for lnk in raw_links:
        normalized_links.append(
            {
                "targetType": _clamp(lnk["targetType"], 32),
                "targetId": _clamp(lnk.get("targetId"), 128) or "0",
                "targetTitle": _clamp(lnk.get("targetTitle"), 240),
                "targetKey": _clamp(lnk.get("targetKey"), 240).lower(),
                "relationNote": _clamp(lnk.get("relationNote"), 400),
            }
        )

    incoming_version = max(
        int(dir_obj.get("currentVersion") or 1),
        normalized_revisions[-1]["versionNumber"] if normalized_revisions else 1,
    )

    parsed_bundle = {
        "directionUid": raw_uid,
        "snapshot": normalized_snap,
        "reviewCadenceMonths": int(cadence_raw),
        "lastReviewedAt": _clamp(dir_obj.get("lastReviewedAt"), 32),
        "nextReviewDate": _clamp(dir_obj.get("nextReviewDate"), 32),
        "incomingVersion": incoming_version,
        "links": normalized_links,
        "reviews": normalized_reviews,
        "revisions": normalized_revisions,
    }
    return parsed_bundle, [], warnings


def build_import_preview(
    conn: sqlite3.Connection,
    payload: DirectionImportPayload,
) -> dict[str, Any]:
    """Validate JSON bundle and build a non-mutating import preview against local DB."""
    parsed, errors, warnings = validate_and_parse_import_bundle(payload)
    if errors or not parsed:
        return {
            "valid": False,
            "errors": errors,
            "warnings": warnings,
            "mode": None,
            "existingDirectionId": None,
            "existingVersion": None,
            "directionUid": None,
            "title": None,
            "horizon": None,
            "domain": None,
            "status": None,
            "incomingVersion": None,
            "counts": None,
            "diffFromExisting": [],
        }

    existing = conn.execute(
        "SELECT * FROM studio_lab_item WHERE direction_uid=? AND kind='direction'",
        (parsed["directionUid"],),
    ).fetchone()

    mode: Literal["create", "update"] = "update" if existing else "create"
    existing_id = int(existing["id"]) if existing else None
    existing_version = int(existing["current_version"]) if existing else None
    diff_from_existing: list[dict[str, Any]] = []

    if existing:
        local_reviews = {r['reviewUid']: r for r in get_direction_detail_from_conn(conn, existing_id)['reviews']}
        review_fields = ('reviewDate', 'baseVersion', 'progress', 'evidence', 'changedCircumstances',
                         'assumptionsAssessment', 'strategicAssessment', 'proposedRevisions', 'nextFocus',
                         'outcome', 'proposalStatus', 'resultingVersion', 'decidedAt', 'createdAt')
        for review in parsed['reviews']:
            local = local_reviews.get(review['reviewUid'])
            if local and any(local[field] != review[field] for field in review_fields):
                return {"valid": False, "errors": [f"Review {review['reviewUid']} conflicts with local history"], "warnings": [], "mode": None, "counts": None, "diffFromExisting": []}
        local_revisions = {int(r["version_number"]): _safe_json_dict(r["snapshot_json"]) for r in conn.execute(
            "SELECT version_number, snapshot_json FROM direction_revision WHERE direction_id=?", (existing_id,)
        )}
        max_local = max(local_revisions, default=0)
        incoming_new = []
        for revision in parsed["revisions"]:
            version = revision["versionNumber"]
            if version in local_revisions and compute_snapshot_diff(local_revisions[version], revision["snapshot"]):
                return {"valid": False, "errors": [f"Revision v{version} conflicts with local history"], "warnings": [], "mode": None, "counts": None, "diffFromExisting": []}
            if version > max_local:
                incoming_new.append(version)
        if incoming_new and incoming_new != list(range(max_local + 1, max(incoming_new) + 1)):
            return {"valid": False, "errors": ["Incoming revision history has a gap"], "warnings": [], "mode": None, "counts": None, "diffFromExisting": []}
        existing_version = int(existing["current_version"])
        current_snap = extract_snapshot_from_row(existing)
        diff_from_existing = compute_snapshot_diff(current_snap, parsed["snapshot"])
        if not diff_from_existing:
            warnings.append(
                "Current strategic content matches existing local Direction; applying will only sync any new reviews or links."
            )

    snap = parsed["snapshot"]
    return {
        "valid": True,
        "errors": [],
        "warnings": warnings,
        "mode": mode,
        "existingDirectionId": existing_id,
        "existingVersion": existing_version,
        "directionUid": parsed["directionUid"],
        "title": snap["title"],
        "horizon": snap["horizon"],
        "domain": snap["domain"],
        "status": snap["status"],
        "incomingVersion": parsed["incomingVersion"],
        "counts": {
            "primaryCapabilities": len(snap["primaryCapabilities"]),
            "secondaryCapabilities": len(snap["secondaryCapabilities"]),
            "supportingCapabilities": len(snap["supportingCapabilities"]),
            "principles": len(snap["principles"]),
            "assumptions": len(snap["assumptions"]),
            "milestones": len(snap["milestones"]),
            "successIndicators": len(snap["successIndicators"]),
            "links": len(parsed["links"]),
            "reviews": len(parsed["reviews"]),
            "revisions": max(1, len(parsed["revisions"])),
        },
        "diffFromExisting": diff_from_existing,
    }


def _resolve_imported_link_target(
    conn: sqlite3.Connection,
    lnk: dict[str, str],
) -> tuple[str, str]:
    """Match an imported portable link against canonical local records by ID, seed_key, or title."""
    ttype = lnk["targetType"]
    raw_tid = lnk["targetId"]
    title_hint = lnk["targetTitle"]
    key_hint = lnk["targetKey"] or title_hint.strip().lower()

    if ttype == "course":
        cmap = _load_courses_map()
    elif ttype == "learning_path":
        cmap = _load_learning_paths_map()
    elif ttype == "lab_decision":
        cmap = _load_lab_targets_map(conn, "decision")
    else:
        cmap = _load_lab_targets_map(conn, "experiment")

    # 1. Exact ID + matching title/key (or no title hint given)
    if raw_tid in cmap:
        candidate = cmap[raw_tid]
        if not key_hint or candidate["targetKey"] == key_hint or candidate["title"].strip().lower() == title_hint.strip().lower():
            return raw_tid, candidate["title"]

    # 2. Match by portable targetKey or normalized title across DB instances
    if key_hint:
        for cid, candidate in cmap.items():
            if candidate["targetKey"] == key_hint or candidate["title"].strip().lower() == key_hint:
                return cid, candidate["title"]

    # 3. Preserve portable reference gracefully so missing targets surface `missing: true`
    return raw_tid if raw_tid.startswith("unresolved:") else f"unresolved:{raw_tid}", title_hint


def apply_import_bundle(
    conn: sqlite3.Connection,
    parsed: dict[str, Any],
) -> tuple[int, Literal["created", "updated"]]:
    """Atomically apply a validated portable bundle while preserving immutable revision history."""
    now = life.utcnow()
    uid = parsed["directionUid"]
    snap = parsed["snapshot"]

    existing = conn.execute(
        "SELECT * FROM studio_lab_item WHERE direction_uid=? AND kind='direction'",
        (uid,),
    ).fetchone()

    if not existing:
        direction_id = int(
            conn.execute(
                """INSERT INTO studio_lab_item(
                       kind, title, summary, domain, status, next_step, target_date,
                       decision_date, review_after_days, review_notes, milestones,
                       options, criteria, chosen_option_id, confidence, verdict,
                       pre_mortem, notes, source_highlight_id,
                       direction_uid, schema_version, horizon, vision, strategic_thesis,
                       primary_capabilities_json, secondary_capabilities_json,
                       supporting_capabilities_json, principles_json, constraints_text,
                       tradeoffs_text, change_triggers_text, assumptions_json,
                       success_indicators_json, review_cadence_months, last_reviewed_at,
                       next_review_date, current_version, created_at, updated_at
                   ) VALUES (
                       'direction', ?, ?, ?, ?, ?, '', '', NULL, '', ?, '[]', '[]', '',
                       'medium', '', '', ?, NULL,
                       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?
                   )""",
                (
                    snap["title"],
                    snap["summary"],
                    snap["domain"],
                    snap["status"],
                    snap["nextStep"],
                    json.dumps(snap["milestones"]),
                    snap["notes"],
                    uid,
                    CURRENT_SCHEMA_VERSION,
                    snap["horizon"],
                    snap["vision"],
                    snap["strategicThesis"],
                    json.dumps(snap["primaryCapabilities"]),
                    json.dumps(snap["secondaryCapabilities"]),
                    json.dumps(snap["supportingCapabilities"]),
                    json.dumps(snap["principles"]),
                    snap["constraints"],
                    snap["tradeoffs"],
                    snap["changeTriggers"],
                    json.dumps(snap["assumptions"]),
                    json.dumps(snap["successIndicators"]),
                    parsed["reviewCadenceMonths"],
                    parsed["lastReviewedAt"],
                    parsed["nextReviewDate"],
                    now,
                    now,
                ),
            ).lastrowid
        )

        # Insert imported reviews first so revision.review_id foreign keys resolve cleanly
        review_id_by_uid: dict[str, int] = {}
        for rv in parsed["reviews"]:
            rid = int(
                conn.execute(
                    """INSERT INTO direction_review(
                           direction_id, review_uid, review_date, base_version,
                           progress, evidence, changed_circumstances, assumptions_assessment,
                           strategic_assessment, proposed_revisions_json, next_focus,
                           outcome, proposal_status, resulting_version, decided_at, created_at
                       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        direction_id,
                        rv["reviewUid"],
                        rv["reviewDate"],
                        rv["baseVersion"],
                        rv["progress"],
                        rv["evidence"],
                        rv["changedCircumstances"],
                        rv["assumptionsAssessment"],
                        rv["strategicAssessment"],
                        json.dumps(rv["proposedRevisions"]),
                        rv["nextFocus"],
                        rv["outcome"],
                        rv["proposalStatus"],
                        rv["resultingVersion"],
                        rv["decidedAt"],
                        rv["createdAt"],
                    ),
                ).lastrowid
            )
            review_id_by_uid[rv["reviewUid"]] = rid

        revs = parsed["revisions"]
        if revs:
            for idx, rev in enumerate(revs, start=1):
                # Re-number sequentially if sparse, or keep exact versionNumber
                vnum = int(rev["versionNumber"])
                linked_rid = review_id_by_uid.get(rev["reviewUid"]) if rev["reviewUid"] else None
                conn.execute(
                    """INSERT INTO direction_revision(
                           direction_id, version_number, snapshot_json, summary,
                           provenance, review_id, created_at
                       ) VALUES (?,?,?,?,?,?,?)""",
                    (
                        direction_id,
                        vnum,
                        json.dumps(rev["snapshot"]),
                        rev["summary"],
                        rev["provenance"],
                        linked_rid,
                        rev["createdAt"],
                    ),
                )
            max_v = max(int(r["versionNumber"]) for r in revs)
            latest_rev_snap = next(
                r["snapshot"] for r in revs if int(r["versionNumber"]) == max_v
            )
            if compute_snapshot_diff(latest_rev_snap, snap):
                max_v += 1
                conn.execute(
                    """INSERT INTO direction_revision(
                           direction_id, version_number, snapshot_json, summary,
                           provenance, review_id, created_at
                       ) VALUES (?,?,?,?,?,?,?)""",
                    (
                        direction_id,
                        max_v,
                        json.dumps(snap),
                        "Imported current direction state",
                        "import",
                        None,
                        now,
                    ),
                )
        else:
            max_v = 1
            conn.execute(
                """INSERT INTO direction_revision(
                       direction_id, version_number, snapshot_json, summary,
                       provenance, review_id, created_at
                   ) VALUES (?,?,?,?,?,?,?)""",
                (
                    direction_id,
                    1,
                    json.dumps(snap),
                    "Imported direction baseline",
                    "import",
                    None,
                    now,
                ),
            )

        _write_snapshot_to_lab_item(
            conn,
            direction_id,
            snap,
            current_version=max_v,
            now=now,
            cadence_months=parsed["reviewCadenceMonths"],
            next_review_date=parsed["nextReviewDate"],
            last_reviewed_at=parsed["lastReviewedAt"],
        )

        for lnk in parsed["links"]:
            resolved_tid, label_hint = _resolve_imported_link_target(conn, lnk)
            conn.execute(
                """INSERT OR IGNORE INTO direction_link(
                       direction_id, target_type, target_id, target_label_hint,
                       relation_note, created_at
                   ) VALUES (?,?,?,?,?,?)""",
                (
                    direction_id,
                    lnk["targetType"],
                    resolved_tid,
                    label_hint,
                    lnk["relationNote"],
                    now,
                ),
            )

        return direction_id, "created"

    # Update existing Direction without overwriting prior local revisions!
    direction_id = int(existing["id"])
    ensure_direction_initialized(conn, direction_id)
    existing = conn.execute("SELECT * FROM studio_lab_item WHERE id=?", (direction_id,)).fetchone()

    existing_reviews = {
        r["review_uid"]: int(r["id"])
        for r in conn.execute(
            "SELECT id, review_uid FROM direction_review WHERE direction_id=?",
            (direction_id,),
        )
    }
    for rv in parsed["reviews"]:
        if rv["reviewUid"] in existing_reviews:
            continue
        rid = int(
            conn.execute(
                """INSERT INTO direction_review(
                       direction_id, review_uid, review_date, base_version,
                       progress, evidence, changed_circumstances, assumptions_assessment,
                       strategic_assessment, proposed_revisions_json, next_focus,
                       outcome, proposal_status, resulting_version, decided_at, created_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    direction_id,
                    rv["reviewUid"],
                    rv["reviewDate"],
                    rv["baseVersion"],
                    rv["progress"],
                    rv["evidence"],
                    rv["changedCircumstances"],
                    rv["assumptionsAssessment"],
                    rv["strategicAssessment"],
                    json.dumps(rv["proposedRevisions"]),
                    rv["nextFocus"],
                    rv["outcome"],
                    rv["proposalStatus"],
                    rv["resultingVersion"],
                    rv["decidedAt"],
                    rv["createdAt"],
                ),
            ).lastrowid
        )
        existing_reviews[rv["reviewUid"]] = rid

    max_local_v_row = conn.execute(
        "SELECT max(version_number) AS max_v FROM direction_revision WHERE direction_id=?",
        (direction_id,),
    ).fetchone()
    max_v = int(max_local_v_row["max_v"] or 1)
    for rev in parsed["revisions"]:
        if rev["versionNumber"] <= max_v:
            continue
        conn.execute(
            """INSERT INTO direction_revision(direction_id, version_number, snapshot_json, summary, provenance, review_id, created_at)
               VALUES (?,?,?,?,?,?,?)""",
            (direction_id, rev["versionNumber"], json.dumps(rev["snapshot"]), rev["summary"],
             rev["provenance"], existing_reviews.get(rev["reviewUid"]), rev["createdAt"]),
        )
        max_v = rev["versionNumber"]
    latest_local_snap = _safe_json_dict(
        conn.execute(
            "SELECT snapshot_json FROM direction_revision WHERE direction_id=? AND version_number=?",
            (direction_id, max_v),
        ).fetchone()["snapshot_json"]
    )

    diff = compute_snapshot_diff(latest_local_snap, snap)
    if diff:
        max_v += 1
        conn.execute(
            """INSERT INTO direction_revision(
                   direction_id, version_number, snapshot_json, summary,
                   provenance, review_id, created_at
               ) VALUES (?,?,?,?,?,?,?)""",
            (
                direction_id,
                max_v,
                json.dumps(snap),
                f"Imported strategic update ({summarize_diff(diff)})",
                "import",
                None,
                now,
            ),
        )

    eff_last_rev = parsed["lastReviewedAt"] or (existing["last_reviewed_at"] or "")
    eff_next_rev = parsed["nextReviewDate"] or (existing["next_review_date"] or "")
    _write_snapshot_to_lab_item(
        conn,
        direction_id,
        snap if diff else normalize_snapshot_dict(latest_local_snap, snap["title"]),
        current_version=max_v,
        now=now,
        cadence_months=parsed["reviewCadenceMonths"],
        next_review_date=eff_next_rev,
        last_reviewed_at=eff_last_rev,
    )

    for lnk in parsed["links"]:
        resolved_tid, label_hint = _resolve_imported_link_target(conn, lnk)
        conn.execute(
            """INSERT INTO direction_link(
                   direction_id, target_type, target_id, target_label_hint,
                   relation_note, created_at
               ) VALUES (?,?,?,?,?,?)
               ON CONFLICT(direction_id, target_type, target_id)
               DO UPDATE SET relation_note=excluded.relation_note""",
            (
                direction_id,
                lnk["targetType"],
                resolved_tid,
                label_hint,
                lnk["relationNote"],
                now,
            ),
        )

    return direction_id, "updated"


def load_baseline_template_bundle() -> dict[str, Any]:
    if not BASELINE_TEMPLATE_PATH.exists():
        raise HTTPException(500, f"Baseline template missing at {BASELINE_TEMPLATE_PATH}")
    return json.loads(BASELINE_TEMPLATE_PATH.read_text(encoding="utf-8"))


def seed_autonomous_systems_baseline(conn: sqlite3.Connection) -> tuple[dict[str, Any], bool]:
    """Idempotently load the owner's 2027-2032 Autonomous Systems baseline Direction."""
    existing = conn.execute(
        "SELECT id FROM studio_lab_item WHERE direction_uid=? AND kind='direction'",
        (BASELINE_DIRECTION_UID,),
    ).fetchone()
    if existing:
        return get_direction_detail_from_conn(conn, int(existing["id"])), False

    bundle = load_baseline_template_bundle()
    parsed, errors, _warnings = validate_and_parse_import_bundle(
        DirectionImportPayload(bundle=bundle)
    )
    if errors or not parsed:
        raise HTTPException(500, f"Invalid baseline template: {'; '.join(errors)}")
    direction_id, _action = apply_import_bundle(conn, parsed)
    return get_direction_detail_from_conn(conn, direction_id), True


# ---------------------------------------------------------------------------
# FastAPI Routes
# ---------------------------------------------------------------------------


@router.post("/seed-baseline")
def seed_baseline_endpoint():
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        detail, created = seed_autonomous_systems_baseline(c)
    return {"created": created, **detail}


@router.post("/import/preview")
def preview_direction_import(payload: DirectionImportPayload):
    with life.db() as c:
        return build_import_preview(c, payload)


@router.post("/import/apply")
def apply_direction_import(payload: DirectionImportPayload):
    parsed, errors, _warnings = validate_and_parse_import_bundle(payload)
    if errors or not parsed:
        raise HTTPException(422, f"Import validation failed: {'; '.join(errors)}")
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        preview = build_import_preview(c, payload)
        if not preview["valid"]:
            raise HTTPException(409, "; ".join(preview["errors"]))
        direction_id, action = apply_import_bundle(c, parsed)
        detail = get_direction_detail_from_conn(c, direction_id)
    return {"action": action, **detail}


@router.post("")
def create_direction(
    payload: DirectionUpsertInput,
    zone: ZoneInfo = Depends(life.get_zone),
):
    snap = _payload_to_snapshot(payload)
    next_rev = _validate_iso_date(payload.nextReviewDate, "nextReviewDate")
    if not next_rev and snap["status"] in ("active", "exploring"):
        next_rev = add_months(life.today(zone), payload.reviewCadenceMonths).isoformat()
    now = life.utcnow()

    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        uid = _validate_uid(payload.directionUid, snap["title"])
        while c.execute(
            "SELECT 1 FROM studio_lab_item WHERE direction_uid=?", (uid,)
        ).fetchone():
            uid = _slugify_uid(snap["title"])

        direction_id = int(
            c.execute(
                """INSERT INTO studio_lab_item(
                       kind, title, summary, domain, status, next_step, target_date,
                       decision_date, review_after_days, review_notes, milestones,
                       options, criteria, chosen_option_id, confidence, verdict,
                       pre_mortem, notes, source_highlight_id,
                       direction_uid, schema_version, horizon, vision, strategic_thesis,
                       primary_capabilities_json, secondary_capabilities_json,
                       supporting_capabilities_json, principles_json, constraints_text,
                       tradeoffs_text, change_triggers_text, assumptions_json,
                       success_indicators_json, review_cadence_months, last_reviewed_at,
                       next_review_date, current_version, created_at, updated_at
                   ) VALUES (
                       'direction', ?, ?, ?, ?, ?, '', '', NULL, '', ?, '[]', '[]', '',
                       'medium', '', '', ?, NULL,
                       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, 1, ?, ?
                   )""",
                (
                    snap["title"],
                    snap["summary"],
                    snap["domain"],
                    snap["status"],
                    snap["nextStep"],
                    json.dumps(snap["milestones"]),
                    snap["notes"],
                    uid,
                    CURRENT_SCHEMA_VERSION,
                    snap["horizon"],
                    snap["vision"],
                    snap["strategicThesis"],
                    json.dumps(snap["primaryCapabilities"]),
                    json.dumps(snap["secondaryCapabilities"]),
                    json.dumps(snap["supportingCapabilities"]),
                    json.dumps(snap["principles"]),
                    snap["constraints"],
                    snap["tradeoffs"],
                    snap["changeTriggers"],
                    json.dumps(snap["assumptions"]),
                    json.dumps(snap["successIndicators"]),
                    payload.reviewCadenceMonths,
                    next_rev,
                    now,
                    now,
                ),
            ).lastrowid
        )
        summary = _clamp(payload.revisionSummary, 300) or "Initial direction baseline"
        c.execute(
            """INSERT INTO direction_revision(
                   direction_id, version_number, snapshot_json, summary,
                   provenance, review_id, created_at
               ) VALUES (?,?,?,?,?,?,?)""",
            (direction_id, 1, json.dumps(snap), summary, "initial", None, now),
        )
        return get_direction_detail_from_conn(c, direction_id)


@router.get("/{direction_id}")
def get_direction_detail(direction_id: int):
    with life.db() as c:
        return get_direction_detail_from_conn(c, direction_id)


@router.put("/{direction_id}")
def update_direction(direction_id: int, payload: DirectionUpsertInput):
    snap = _payload_to_snapshot(payload)
    next_rev = _validate_iso_date(payload.nextReviewDate, "nextReviewDate")
    now = life.utcnow()

    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = _require_direction_row(c, direction_id)
        latest = c.execute(
            """SELECT version_number, snapshot_json
               FROM direction_revision
               WHERE direction_id=?
               ORDER BY version_number DESC LIMIT 1""",
            (direction_id,),
        ).fetchone()
        prev_v = int(latest["version_number"]) if latest else int(row["current_version"] or 1)
        prev_snap = _safe_json_dict(latest["snapshot_json"]) if latest else extract_snapshot_from_row(row)
        diff = compute_snapshot_diff(prev_snap, snap)

        if diff:
            next_v = prev_v + 1
            summary = _clamp(payload.revisionSummary, 300) or summarize_diff(diff)
            c.execute(
                """INSERT INTO direction_revision(
                       direction_id, version_number, snapshot_json, summary,
                       provenance, review_id, created_at
                   ) VALUES (?,?,?,?,?,?,?)""",
                (direction_id, next_v, json.dumps(snap), summary, "manual_edit", None, now),
            )
        else:
            next_v = prev_v

        _write_snapshot_to_lab_item(
            c,
            direction_id,
            snap,
            current_version=next_v,
            now=now,
            cadence_months=payload.reviewCadenceMonths,
            next_review_date=next_rev,
        )
        return get_direction_detail_from_conn(c, direction_id)


@router.patch("/{direction_id}/milestones/{milestone_id}")
def patch_direction_milestone_status(
    direction_id: int,
    milestone_id: str,
    payload: MilestoneStatusPatch,
):
    now = life.utcnow()
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = _require_direction_row(c, direction_id)
        snap = extract_snapshot_from_row(row)
        target_ms = None
        next_milestones: list[dict[str, Any]] = []
        for m in snap["milestones"]:
            if m["id"] == milestone_id:
                updated_m = {
                    **m,
                    "status": payload.status,
                    "done": payload.status == "complete",
                }
                target_ms = updated_m
                next_milestones.append(updated_m)
            else:
                next_milestones.append(m)

        if target_ms is None:
            raise HTTPException(404, "Milestone not found on Direction")

        updated_snap = {**snap, "milestones": next_milestones}
        diff = compute_snapshot_diff(snap, updated_snap)
        cur_v = int(row["current_version"] or 1)
        if diff:
            cur_v += 1
            c.execute(
                """INSERT INTO direction_revision(
                       direction_id, version_number, snapshot_json, summary,
                       provenance, review_id, created_at
                   ) VALUES (?,?,?,?,?,?,?)""",
                (
                    direction_id,
                    cur_v,
                    json.dumps(updated_snap),
                    f"Milestone '{target_ms['title'][:80]}' marked {payload.status}",
                    "manual_edit",
                    None,
                    now,
                ),
            )
            _write_snapshot_to_lab_item(
                c,
                direction_id,
                updated_snap,
                current_version=cur_v,
                now=now,
            )
        return get_direction_detail_from_conn(c, direction_id)


@router.post("/{direction_id}/reviews")
def create_direction_review(
    direction_id: int,
    payload: ReviewCreateInput,
    zone: ZoneInfo = Depends(life.get_zone),
):
    """Persist an immutable strategic review. NEVER automatically mutates strategy."""
    local_today = life.today(zone)
    rev_date_str = (
        _validate_iso_date(payload.reviewDate, "reviewDate")
        if payload.reviewDate.strip()
        else local_today.isoformat()
    )
    rev_date = date.fromisoformat(rev_date_str)
    custom_next_rev = (
        _validate_iso_date(payload.nextReviewDate, "nextReviewDate")
        if payload.nextReviewDate.strip()
        else ""
    )
    now = life.utcnow()

    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = _require_direction_row(c, direction_id)
        base_version = int(row["current_version"] or 1)
        base_snap = extract_snapshot_from_row(row)
        cadence = int(row["review_cadence_months"] or 6)

        cleaned_proposal: dict[str, Any] = {}
        if payload.proposedRevisions and isinstance(payload.proposedRevisions, dict):
            raw_prop = {
                k: v for k, v in payload.proposedRevisions.items() if k in SNAPSHOT_KEYS
            }
            if raw_prop:
                merged = normalize_snapshot_dict({**base_snap, **raw_prop}, base_snap["title"])
                diff = compute_snapshot_diff(base_snap, merged)
                if diff:
                    changed_fields = {d["field"] for d in diff}
                    cleaned_proposal = {k: merged[k] for k in SNAPSHOT_KEYS if k in changed_fields}

        proposal_status: ProposalStatus = "pending" if cleaned_proposal else "none"
        review_uid = f"rev-{rev_date_str}-{uuid.uuid4().hex[:8]}"
        next_review_iso = custom_next_rev or add_months(rev_date, cadence).isoformat()

        review_id = int(
            c.execute(
                """INSERT INTO direction_review(
                       direction_id, review_uid, review_date, base_version,
                       progress, evidence, changed_circumstances, assumptions_assessment,
                       strategic_assessment, proposed_revisions_json, next_focus,
                       outcome, proposal_status, resulting_version, decided_at, created_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    direction_id,
                    review_uid,
                    rev_date_str,
                    base_version,
                    _clamp(payload.progress, 6000),
                    _clamp(payload.evidence, 6000),
                    _clamp(payload.changedCircumstances, 6000),
                    _clamp(payload.assumptionsAssessment, 6000),
                    _clamp(payload.strategicAssessment, 6000),
                    json.dumps(cleaned_proposal),
                    _clamp(payload.nextFocus, 4000),
                    payload.outcome,
                    proposal_status,
                    None,
                    "",
                    now,
                ),
            ).lastrowid
        )

        # Advance review cadence dates ONLY; strategic columns & current_version remain untouched!
        prev_last = (row["last_reviewed_at"] or "").strip()
        eff_last = rev_date_str if (not prev_last or rev_date_str >= prev_last) else prev_last
        c.execute(
            """UPDATE studio_lab_item
               SET last_reviewed_at=?, next_review_date=?, updated_at=?
               WHERE id=?""",
            (eff_last, next_review_iso, now, direction_id),
        )
        detail = get_direction_detail_from_conn(c, direction_id)
    return {"reviewId": review_id, **detail}


@router.post("/{direction_id}/reviews/{review_id}/decide")
def decide_review_proposal(
    direction_id: int,
    review_id: int,
    payload: ReviewDecisionInput,
):
    """Explicitly approve or reject a pending review revision proposal."""
    now = life.utcnow()
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = _require_direction_row(c, direction_id)
        review = c.execute(
            "SELECT * FROM direction_review WHERE id=? AND direction_id=?",
            (review_id, direction_id),
        ).fetchone()
        if not review:
            raise HTTPException(404, "Strategic review not found")
        if review["proposal_status"] != "pending":
            raise HTTPException(
                409,
                f"Review proposal is '{review['proposal_status']}', not 'pending'",
            )

        if payload.decision == "reject":
            c.execute(
                """UPDATE direction_review
                   SET proposal_status='rejected', decided_at=?
                   WHERE id=?""",
                (now, review_id),
            )
            return get_direction_detail_from_conn(c, direction_id)

        if int(review["base_version"]) != int(row["current_version"]):
            raise HTTPException(409, "The direction has changed since this review; create a new review before approving")

        # Approve: apply proposed_revisions_json onto current live strategy and create v+1
        current_snap = extract_snapshot_from_row(row)
        proposed = _safe_json_dict(review["proposed_revisions_json"])
        next_snap = normalize_snapshot_dict({**current_snap, **proposed}, current_snap["title"])
        diff = compute_snapshot_diff(current_snap, next_snap)
        next_version = int(row["current_version"] or 1) + 1
        summary = (
            _clamp(payload.summary, 300)
            or f"Approved {review['review_date']} strategic review ({summarize_diff(diff)})"
        )

        c.execute(
            """INSERT INTO direction_revision(
                   direction_id, version_number, snapshot_json, summary,
                   provenance, review_id, created_at
               ) VALUES (?,?,?,?,?,?,?)""",
            (
                direction_id,
                next_version,
                json.dumps(next_snap),
                summary,
                "approved_review",
                review_id,
                now,
            ),
        )
        c.execute(
            """UPDATE direction_review
               SET proposal_status='approved', resulting_version=?, decided_at=?
               WHERE id=?""",
            (next_version, now, review_id),
        )
        _write_snapshot_to_lab_item(
            c,
            direction_id,
            next_snap,
            current_version=next_version,
            now=now,
        )
        return get_direction_detail_from_conn(c, direction_id)


@router.get("/{direction_id}/link-candidates")
def list_link_candidates(direction_id: int):
    with life.db() as c:
        _require_direction_row(c, direction_id)
        existing_pairs = {
            (r["target_type"], str(r["target_id"]))
            for r in c.execute(
                "SELECT target_type, target_id FROM direction_link WHERE direction_id=?",
                (direction_id,),
            )
        }
        courses = [
            {
                **item,
                "targetType": "course",
                "alreadyLinked": ("course", tid) in existing_pairs,
            }
            for tid, item in _load_courses_map().items()
        ]
        paths = [
            {
                **item,
                "targetType": "learning_path",
                "alreadyLinked": ("learning_path", tid) in existing_pairs,
            }
            for tid, item in _load_learning_paths_map().items()
        ]
        decisions = [
            {
                **item,
                "targetType": "lab_decision",
                "alreadyLinked": ("lab_decision", tid) in existing_pairs,
            }
            for tid, item in _load_lab_targets_map(c, "decision").items()
        ]
        experiments = [
            {
                **item,
                "targetType": "lab_experiment",
                "alreadyLinked": ("lab_experiment", tid) in existing_pairs,
            }
            for tid, item in _load_lab_targets_map(c, "experiment").items()
        ]
    return {
        "courses": courses,
        "learningPaths": paths,
        "labDecisions": decisions,
        "labExperiments": experiments,
    }


@router.post("/{direction_id}/links")
def add_direction_link(direction_id: int, payload: DirectionLinkInput):
    tid = str(payload.targetId).strip()
    if not tid:
        raise HTTPException(422, "targetId is required")
    note = _clamp(payload.relationNote, 400)
    now = life.utcnow()

    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        _require_direction_row(c, direction_id)
        if payload.targetType == "course":
            target = _load_courses_map().get(tid)
        elif payload.targetType == "learning_path":
            target = _load_learning_paths_map().get(tid)
        elif payload.targetType == "lab_decision":
            target = _load_lab_targets_map(c, "decision").get(tid)
        else:
            target = _load_lab_targets_map(c, "experiment").get(tid)

        if not target:
            raise HTTPException(404, f"Target {payload.targetType} '{tid}' not found")

        c.execute(
            """INSERT INTO direction_link(
                   direction_id, target_type, target_id, target_label_hint,
                   relation_note, created_at
               ) VALUES (?,?,?,?,?,?)
               ON CONFLICT(direction_id, target_type, target_id)
               DO UPDATE SET target_label_hint=excluded.target_label_hint,
                             relation_note=excluded.relation_note""",
            (direction_id, payload.targetType, tid, target["title"], note, now),
        )
        return {"links": resolve_direction_links(c, direction_id)}


@router.delete("/{direction_id}/links/{link_id}")
def remove_direction_link(direction_id: int, link_id: int):
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        _require_direction_row(c, direction_id)
        deleted = c.execute(
            "DELETE FROM direction_link WHERE id=? AND direction_id=?",
            (link_id, direction_id),
        ).rowcount
        if not deleted:
            raise HTTPException(404, "Link not found")
        return {"links": resolve_direction_links(c, direction_id)}


@router.get("/{direction_id}/export")
def export_direction(
    direction_id: int,
    format: Literal["json", "markdown"] = Query(default="json"),
    raw: bool = Query(default=False),
):
    with life.db() as c:
        if format == "markdown":
            filename, md = build_markdown_export(c, direction_id)
            if raw:
                return PlainTextResponse(
                    content=md,
                    media_type="text/markdown; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'},
                )
            return {"format": "markdown", "filename": filename, "content": md}
        bundle = build_json_export(c, direction_id)
    return copy.deepcopy(bundle)


def _cli() -> None:
    parser = argparse.ArgumentParser(description="Living Directions local helper")
    parser.add_argument(
        "--seed-baseline",
        action="store_true",
        help="Idempotently seed the Autonomous Systems 2027-2032 baseline Direction into local daily-life.sqlite",
    )
    args = parser.parse_args()
    if args.seed_baseline:
        import app

        app.init_db()
        with life.db() as c:
            c.execute("BEGIN IMMEDIATE")
            detail, created = seed_autonomous_systems_baseline(c)
        action = "Seeded" if created else "Already present"
        print(
            f"{action}: {detail['direction']['title']} "
            f"(id={detail['direction']['id']}, uid={detail['direction']['directionUid']}, v{detail['direction']['currentVersion']})"
        )


if __name__ == "__main__":
    _cli()
