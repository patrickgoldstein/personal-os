"""SQLite schema initialization, per-request connections, blob storage, and cascading deletes."""
from __future__ import annotations

from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Iterable
import os
import re
import sqlite3
import tempfile

DIGEST_RE = re.compile(r"^[0-9a-f]{64}$")
BLOB_PATH_RE = re.compile(r"^blobs/([0-9a-f]{64})$")

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS course(
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS module(
    id INTEGER PRIMARY KEY,
    course_id INTEGER REFERENCES course(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'Not reviewed',
    due TEXT,
    instructions TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS section(
    id INTEGER PRIMARY KEY,
    module_id INTEGER REFERENCES module(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    guide TEXT DEFAULT '',
    assigned_problems TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS source_file(
    id INTEGER PRIMARY KEY,
    module_id INTEGER NOT NULL REFERENCES module(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    digest TEXT NOT NULL,
    raw BLOB NOT NULL DEFAULT x'',
    blob_path TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    page_count INTEGER,
    created TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(module_id, digest)
);
CREATE TABLE IF NOT EXISTS concept_node(
    id INTEGER PRIMARY KEY,
    course_id INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
    module_id INTEGER REFERENCES module(id) ON DELETE SET NULL,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    guide_section_id INTEGER REFERENCES section(id) ON DELETE SET NULL,
    mastery_score REAL NOT NULL DEFAULT 0,
    decay_flag INTEGER NOT NULL DEFAULT 0,
    fluency_followup INTEGER NOT NULL DEFAULT 0,
    calibration_bias REAL NOT NULL DEFAULT 0,
    stripped_passed INTEGER NOT NULL DEFAULT 0,
    fsrs_stability REAL NOT NULL DEFAULT 0,
    fsrs_difficulty REAL NOT NULL DEFAULT 5.0,
    fsrs_reps INTEGER NOT NULL DEFAULT 0,
    fsrs_lapses INTEGER NOT NULL DEFAULT 0,
    fsrs_state TEXT NOT NULL DEFAULT 'new',
    fsrs_last_review TEXT,
    fsrs_next_review TEXT,
    last_implicit_refresh TEXT,
    implicit_credit_count INTEGER NOT NULL DEFAULT 0,
    created TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(course_id, slug)
);
CREATE INDEX IF NOT EXISTS concept_node_course_module ON concept_node(course_id, module_id);
CREATE TABLE IF NOT EXISTS concept_edge(
    id INTEGER PRIMARY KEY,
    course_id INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
    prerequisite_concept_id INTEGER NOT NULL REFERENCES concept_node(id) ON DELETE CASCADE,
    dependent_concept_id INTEGER NOT NULL REFERENCES concept_node(id) ON DELETE CASCADE,
    created TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(prerequisite_concept_id, dependent_concept_id),
    CHECK(prerequisite_concept_id != dependent_concept_id)
);
CREATE TABLE IF NOT EXISTS question(
    id INTEGER PRIMARY KEY,
    module_id INTEGER REFERENCES module(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    label TEXT NOT NULL,
    group_name TEXT NOT NULL,
    statement TEXT NOT NULL,
    solution TEXT NOT NULL,
    solution_steps TEXT NOT NULL DEFAULT '[]',
    answer_summary TEXT NOT NULL DEFAULT '',
    common_trap TEXT NOT NULL DEFAULT '',
    source_id INTEGER REFERENCES source_file(id) ON DELETE SET NULL,
    is_original INTEGER NOT NULL DEFAULT 1,
    drill_tier TEXT NOT NULL DEFAULT 'apply',
    scaffolding TEXT NOT NULL DEFAULT 'standard',
    answer_type TEXT NOT NULL DEFAULT '',
    expected_answer TEXT NOT NULL DEFAULT '',
    tolerance REAL NOT NULL DEFAULT 0,
    rubric_checkpoints TEXT NOT NULL DEFAULT '[]',
    concept_id INTEGER REFERENCES concept_node(id) ON DELETE SET NULL,
    fsrs_stability REAL NOT NULL DEFAULT 0,
    fsrs_difficulty REAL NOT NULL DEFAULT 5.0,
    fsrs_reps INTEGER NOT NULL DEFAULT 0,
    fsrs_lapses INTEGER NOT NULL DEFAULT 0,
    fsrs_state TEXT NOT NULL DEFAULT 'new',
    fsrs_last_review TEXT,
    fsrs_next_review TEXT,
    decay_flag INTEGER NOT NULL DEFAULT 0,
    answer_provenance TEXT NOT NULL DEFAULT '',
    stable_id TEXT NOT NULL DEFAULT '',
    uncertainties TEXT NOT NULL DEFAULT '[]',
    section_id INTEGER REFERENCES section(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS exam_reference_card(
    id INTEGER PRIMARY KEY,
    module_id INTEGER NOT NULL REFERENCES module(id) ON DELETE CASCADE,
    concept_id INTEGER REFERENCES concept_node(id) ON DELETE SET NULL,
    problem_type TEXT NOT NULL,
    cue TEXT NOT NULL DEFAULT '',
    conditions TEXT NOT NULL DEFAULT '',
    annotated_steps TEXT NOT NULL DEFAULT '[]',
    when_you_see_it TEXT NOT NULL DEFAULT '',
    what_it_means TEXT NOT NULL DEFAULT '',
    key_formula TEXT NOT NULL DEFAULT '',
    do_this_in_order TEXT NOT NULL DEFAULT '[]',
    worked_example TEXT NOT NULL DEFAULT '',
    common_trap_check TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS exam_reference_card_module ON exam_reference_card(module_id, position, id);
CREATE TABLE IF NOT EXISTS session(
    id INTEGER PRIMARY KEY,
    module_id INTEGER REFERENCES module(id) ON DELETE CASCADE,
    course_id INTEGER REFERENCES course(id) ON DELETE CASCADE,
    created TEXT DEFAULT CURRENT_TIMESTAMP,
    outcome TEXT,
    notes TEXT DEFAULT '',
    cycle INTEGER NOT NULL DEFAULT 1,
    completed TEXT,
    strategy TEXT NOT NULL DEFAULT 'Smart',
    dojo_mode TEXT NOT NULL DEFAULT 'original_bank',
    is_interleaved INTEGER NOT NULL DEFAULT 0,
    hide_module_cues INTEGER NOT NULL DEFAULT 0,
    source_module_ids TEXT NOT NULL DEFAULT '[]',
    sparring_persona TEXT NOT NULL DEFAULT 'standard_tutor',
    verify_review_task_id INTEGER REFERENCES course_review_task(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS item(
    session_id INTEGER REFERENCES session(id) ON DELETE CASCADE,
    question_id INTEGER REFERENCES question(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    result TEXT DEFAULT 'Pending',
    revealed INTEGER DEFAULT 0,
    snapshot TEXT,
    confidence_pre INTEGER,
    duration_seconds INTEGER,
    rubric_score REAL,
    calibration_verdict TEXT,
    error_tag TEXT,
    mistake_note TEXT NOT NULL DEFAULT '',
    hints_used INTEGER NOT NULL DEFAULT 0,
    checked_answer TEXT,
    check_verdict TEXT,
    check_feedback TEXT,
    graded_at TEXT,
    sparring_persona TEXT NOT NULL DEFAULT 'standard_tutor',
    implicit_refreshes TEXT NOT NULL DEFAULT '[]',
    concept_review_opened INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(session_id, question_id)
);
CREATE TABLE IF NOT EXISTS error_bank_entry(
    id INTEGER PRIMARY KEY,
    course_id INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
    module_id INTEGER REFERENCES module(id) ON DELETE SET NULL,
    concept_id INTEGER REFERENCES concept_node(id) ON DELETE SET NULL,
    question_id INTEGER REFERENCES question(id) ON DELETE SET NULL,
    session_id INTEGER REFERENCES session(id) ON DELETE SET NULL,
    severity TEXT NOT NULL DEFAULT 'P1',
    error_tag TEXT NOT NULL DEFAULT 'other',
    calibration_verdict TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    guide_section_id INTEGER REFERENCES section(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created TEXT DEFAULT CURRENT_TIMESTAMP,
    updated TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS error_bank_course_status ON error_bank_entry(course_id, status, severity);
CREATE TABLE IF NOT EXISTS course_review_task(
    id INTEGER PRIMARY KEY,
    course_id INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
    module_id INTEGER NOT NULL REFERENCES module(id) ON DELETE CASCADE,
    concept_id INTEGER REFERENCES concept_node(id) ON DELETE SET NULL,
    guide_section_id INTEGER REFERENCES section(id) ON DELETE SET NULL,
    error_bank_entry_id INTEGER REFERENCES error_bank_entry(id) ON DELETE SET NULL,
    prerequisite_concept_id INTEGER REFERENCES concept_node(id) ON DELETE SET NULL,
    severity TEXT NOT NULL DEFAULT 'P1',
    error_tag TEXT NOT NULL DEFAULT 'other',
    reason TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    source_session_id INTEGER REFERENCES session(id) ON DELETE SET NULL,
    verify_session_id INTEGER REFERENCES session(id) ON DELETE SET NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS course_review_task_lookup ON course_review_task(course_id, module_id, status, severity);
CREATE TABLE IF NOT EXISTS textbook_exercise(
    id INTEGER PRIMARY KEY,
    section_id INTEGER NOT NULL REFERENCES section(id) ON DELETE CASCADE,
    source_id INTEGER NOT NULL REFERENCES source_file(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    statement TEXT NOT NULL,
    anchor TEXT NOT NULL DEFAULT '',
    hint TEXT NOT NULL DEFAULT '',
    expected TEXT NOT NULL DEFAULT '',
    solution TEXT NOT NULL DEFAULT '',
    solution_steps TEXT NOT NULL DEFAULT '[]',
    answer_summary TEXT NOT NULL DEFAULT '',
    common_trap TEXT NOT NULL DEFAULT '',
    answer_type TEXT NOT NULL DEFAULT 'Exact',
    tolerance REAL NOT NULL DEFAULT 0,
    UNIQUE(section_id, source_id, label)
);
CREATE TABLE IF NOT EXISTS exercise_attempt(
    id INTEGER PRIMARY KEY,
    exercise_id INTEGER NOT NULL REFERENCES textbook_exercise(id) ON DELETE CASCADE,
    answer TEXT NOT NULL,
    verdict TEXT NOT NULL,
    feedback TEXT NOT NULL,
    created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS learning_note(
    id INTEGER PRIMARY KEY,
    module_id INTEGER NOT NULL REFERENCES module(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS contextual_turn(
    id INTEGER PRIMARY KEY,
    module_id INTEGER NOT NULL REFERENCES module(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    mode TEXT NOT NULL,
    persona TEXT NOT NULL DEFAULT 'standard_tutor',
    hint_level INTEGER NOT NULL DEFAULT 0,
    tool_events TEXT NOT NULL DEFAULT '[]',
    citations TEXT NOT NULL DEFAULT '[]',
    created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS contextual_scope ON contextual_turn(module_id, scope, id);
CREATE TABLE IF NOT EXISTS tutor_turn(
    id INTEGER PRIMARY KEY,
    section_id INTEGER NOT NULL REFERENCES section(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS guide_revision(
    id INTEGER PRIMARY KEY,
    section_id INTEGER NOT NULL REFERENCES section(id) ON DELETE CASCADE,
    guide TEXT NOT NULL,
    created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS budget_settings(
    id INTEGER PRIMARY KEY CHECK(id=1),
    settings TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_event(
    id INTEGER PRIMARY KEY,
    module_id INTEGER REFERENCES module(id) ON DELETE SET NULL,
    task TEXT NOT NULL,
    model TEXT NOT NULL,
    usage TEXT NOT NULL,
    created TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS ai_routing_settings(
    id INTEGER PRIMARY KEY CHECK(id=1),
    settings TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tutor_proposal(
    id INTEGER PRIMARY KEY,
    course_id INTEGER REFERENCES course(id) ON DELETE CASCADE,
    module_id INTEGER REFERENCES module(id) ON DELETE CASCADE,
    section_id INTEGER REFERENCES section(id) ON DELETE CASCADE,
    concept_id INTEGER REFERENCES concept_node(id) ON DELETE SET NULL,
    session_id INTEGER REFERENCES session(id) ON DELETE SET NULL,
    scope TEXT NOT NULL DEFAULT '',
    tool_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    payload TEXT NOT NULL,
    applied_ref TEXT,
    created TEXT DEFAULT CURRENT_TIMESTAMP,
    resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS tutor_proposal_scope_status ON tutor_proposal(module_id, status, id);
CREATE TABLE IF NOT EXISTS course_exam(
    id INTEGER PRIMARY KEY,
    course_id INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    exam_date TEXT NOT NULL,
    module_ids TEXT NOT NULL DEFAULT '[]',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS course_exam_course_date ON course_exam(course_id, exam_date, id);
CREATE TABLE IF NOT EXISTS calendar_settings(
    id INTEGER PRIMARY KEY CHECK(id=1),
    settings TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS calendar_cache(
    id INTEGER PRIMARY KEY CHECK(id=1),
    payload TEXT NOT NULL,
    synced_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS investing_profile(
    id INTEGER PRIMARY KEY CHECK(id=1),
    primary_horizon TEXT NOT NULL DEFAULT '3-5 years',
    secular_horizon TEXT NOT NULL DEFAULT '5-10 years',
    baseline_dca_monthly REAL NOT NULL DEFAULT 0,
    dca_reported_by_user INTEGER NOT NULL DEFAULT 0,
    opportunistic_reserve_min REAL NOT NULL DEFAULT 0,
    opportunistic_reserve_max REAL NOT NULL DEFAULT 0,
    reserve_cash_verified INTEGER NOT NULL DEFAULT 0,
    principles_json TEXT NOT NULL DEFAULT '[]',
    scheduled_reviews_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS investing_instruments(
    id INTEGER PRIMARY KEY,
    symbol TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    asset_type TEXT NOT NULL,
    universe_group TEXT NOT NULL,
    research_priority TEXT NOT NULL DEFAULT 'medium',
    research_state TEXT NOT NULL DEFAULT 'WATCH ONLY',
    thesis TEXT NOT NULL DEFAULT '',
    entry_criteria TEXT NOT NULL DEFAULT '',
    invalidation_criteria TEXT NOT NULL DEFAULT '',
    risks TEXT NOT NULL DEFAULT '',
    asset_model_notes TEXT NOT NULL DEFAULT '',
    thesis_version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS investing_instruments_priority ON investing_instruments(research_priority, symbol);
CREATE TABLE IF NOT EXISTS investing_themes(
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    hypothesis TEXT NOT NULL DEFAULT '',
    key_drivers TEXT NOT NULL DEFAULT '',
    bottlenecks TEXT NOT NULL DEFAULT '',
    valuation_notes TEXT NOT NULL DEFAULT '',
    risks TEXT NOT NULL DEFAULT '',
    invalidation_criteria TEXT NOT NULL DEFAULT '',
    next_review_date TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS investing_instrument_themes(
    instrument_id INTEGER NOT NULL REFERENCES investing_instruments(id) ON DELETE CASCADE,
    theme_id INTEGER NOT NULL REFERENCES investing_themes(id) ON DELETE CASCADE,
    PRIMARY KEY(instrument_id, theme_id)
);
CREATE TABLE IF NOT EXISTS investing_research_snapshots(
    id INTEGER PRIMARY KEY,
    instrument_id INTEGER NOT NULL REFERENCES investing_instruments(id) ON DELETE CASCADE,
    snapshot_date TEXT NOT NULL,
    methodology_version TEXT NOT NULL DEFAULT 'v1.0',
    valuation_score REAL,
    fundamentals_score REAL,
    technicals_score REAL,
    macro_sector_score REAL,
    weighted_score REAL,
    bond_metrics_json TEXT,
    component_inputs_json TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT '',
    confidence TEXT NOT NULL DEFAULT 'unverified',
    notes TEXT NOT NULL DEFAULT '',
    event_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS investing_research_snap_inst ON investing_research_snapshots(instrument_id, snapshot_date DESC, id DESC);
CREATE TABLE IF NOT EXISTS investing_regime_snapshots(
    id INTEGER PRIMARY KEY,
    snapshot_date TEXT NOT NULL,
    regime_score INTEGER NOT NULL CHECK(regime_score BETWEEN -3 AND 3),
    regime_label TEXT NOT NULL,
    primary_trend TEXT NOT NULL DEFAULT '',
    short_term_momentum TEXT NOT NULL DEFAULT '',
    evidence_json TEXT NOT NULL DEFAULT '{}',
    summary TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    confidence TEXT NOT NULL DEFAULT 'unverified',
    event_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS investing_regime_date ON investing_regime_snapshots(snapshot_date DESC, id DESC);
CREATE TABLE IF NOT EXISTS investing_sector_snapshots(
    id INTEGER PRIMARY KEY, snapshot_date TEXT, sector_code TEXT NOT NULL CHECK(sector_code IN ('XLK', 'XLI', 'XLF', 'XLV', 'XLE', 'XLU', 'XLB', 'XLY', 'XLP', 'XLC', 'XLRE')),
    sector_name TEXT NOT NULL, relative_strength_score REAL CHECK(relative_strength_score BETWEEN 0 AND 10),
    trend_stage TEXT CHECK(trend_stage IN ('leading','improving','weakening','lagging','neutral')),
    valuation_note TEXT, flow_note TEXT, source TEXT, confidence TEXT, event_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS investing_sector_catalog ON investing_sector_snapshots(sector_code) WHERE snapshot_date IS NULL;
CREATE TRIGGER IF NOT EXISTS investing_sector_no_update BEFORE UPDATE ON investing_sector_snapshots
BEGIN SELECT RAISE(ABORT, 'Immutable research history'); END;
CREATE TRIGGER IF NOT EXISTS investing_sector_no_delete BEFORE DELETE ON investing_sector_snapshots WHEN investing_restore()=0
BEGIN SELECT RAISE(ABORT, 'Immutable research history'); END;
CREATE TABLE IF NOT EXISTS investing_reports(
    id INTEGER PRIMARY KEY,
    report_type TEXT NOT NULL,
    title TEXT NOT NULL,
    report_date TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    body_markdown TEXT NOT NULL DEFAULT '',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT '',
    confidence TEXT NOT NULL DEFAULT 'unverified',
    event_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS investing_reports_date ON investing_reports(report_date DESC, id DESC);
CREATE TABLE IF NOT EXISTS investing_decisions(
    id INTEGER PRIMARY KEY,
    decision_date TEXT NOT NULL,
    decision_type TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    rationale TEXT NOT NULL DEFAULT '',
    evidence_json TEXT NOT NULL DEFAULT '{}',
    alternatives_json TEXT NOT NULL DEFAULT '[]',
    invalidation_criteria TEXT NOT NULL DEFAULT '',
    follow_up_date TEXT,
    instruments_json TEXT NOT NULL DEFAULT '[]',
    confidence TEXT NOT NULL DEFAULT 'unverified',
    provenance TEXT NOT NULL DEFAULT '',
    uncertainty_note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    event_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS investing_decisions_date ON investing_decisions(decision_date DESC, id DESC);
CREATE TABLE IF NOT EXISTS investing_holdings(
    id INTEGER PRIMARY KEY,
    instrument_id INTEGER REFERENCES investing_instruments(id) ON DELETE SET NULL,
    symbol TEXT NOT NULL,
    account_label TEXT NOT NULL DEFAULT '',
    shares REAL,
    cost_basis REAL,
    market_value REAL,
    expense_ratio REAL,
    confirmed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    notes TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS investing_holdings_symbol ON investing_holdings(symbol);
CREATE TABLE IF NOT EXISTS investing_events(
    id INTEGER PRIMARY KEY,
    event_id TEXT NOT NULL UNIQUE,
    schema_version TEXT NOT NULL DEFAULT '1.0',
    source_adapter TEXT NOT NULL DEFAULT 'paste_json' CHECK(source_adapter IN ('paste_json','github_inbox','api')),
    source_ref TEXT NOT NULL DEFAULT '',
    source_timestamp TEXT NOT NULL DEFAULT '',
    provenance TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'staged' CHECK(status IN ('staged','approved','rejected')),
    payload_json TEXT NOT NULL,
    preview_summary_json TEXT NOT NULL DEFAULT '{}',
    diff_summary_json TEXT NOT NULL DEFAULT '{}',
    applied_summary_json TEXT NOT NULL DEFAULT '{}',
    error_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at TEXT
);
CREATE TRIGGER IF NOT EXISTS investing_research_snapshots_no_update
BEFORE UPDATE ON investing_research_snapshots
BEGIN SELECT RAISE(ABORT, 'Immutable research history'); END;
CREATE TRIGGER IF NOT EXISTS investing_research_snapshots_no_delete_v2
BEFORE DELETE ON investing_research_snapshots WHEN investing_restore()=0
BEGIN SELECT RAISE(ABORT, 'Immutable research history'); END;
DROP TRIGGER IF EXISTS investing_research_snapshots_no_delete;
CREATE TRIGGER IF NOT EXISTS investing_regime_snapshots_no_update
BEFORE UPDATE ON investing_regime_snapshots
BEGIN SELECT RAISE(ABORT, 'Immutable research history'); END;
CREATE TRIGGER IF NOT EXISTS investing_regime_snapshots_no_delete_v2
BEFORE DELETE ON investing_regime_snapshots WHEN investing_restore()=0
BEGIN SELECT RAISE(ABORT, 'Immutable research history'); END;
DROP TRIGGER IF EXISTS investing_regime_snapshots_no_delete;
CREATE INDEX IF NOT EXISTS investing_events_status ON investing_events(status, id DESC);
"""

MIGRATIONS: tuple[tuple[str, str, str], ...] = (
    ("course", "status", "TEXT NOT NULL DEFAULT 'current' CHECK(status IN ('current','completed'))"),
    ("session", "cycle", "INTEGER NOT NULL DEFAULT 1"),
    ("session", "completed", "TEXT"),
    ("session", "strategy", "TEXT NOT NULL DEFAULT 'Smart'"),
    ("session", "course_id", "INTEGER REFERENCES course(id) ON DELETE CASCADE"),
    ("session", "dojo_mode", "TEXT NOT NULL DEFAULT 'original_bank'"),
    ("session", "is_interleaved", "INTEGER NOT NULL DEFAULT 0"),
    ("session", "hide_module_cues", "INTEGER NOT NULL DEFAULT 0"),
    ("session", "source_module_ids", "TEXT NOT NULL DEFAULT '[]'"),
    ("question", "source_id", "INTEGER REFERENCES source_file(id) ON DELETE SET NULL"),
    ("question", "is_original", "INTEGER NOT NULL DEFAULT 1"),
    ("question", "drill_tier", "TEXT NOT NULL DEFAULT 'apply'"),
    ("question", "scaffolding", "TEXT NOT NULL DEFAULT 'standard'"),
    ("question", "answer_type", "TEXT NOT NULL DEFAULT ''"),
    ("question", "expected_answer", "TEXT NOT NULL DEFAULT ''"),
    ("question", "tolerance", "REAL NOT NULL DEFAULT 0"),
    ("question", "rubric_checkpoints", "TEXT NOT NULL DEFAULT '[]'"),
    ("question", "concept_id", "INTEGER REFERENCES concept_node(id) ON DELETE SET NULL"),
    ("question", "fsrs_stability", "REAL NOT NULL DEFAULT 0"),
    ("question", "fsrs_difficulty", "REAL NOT NULL DEFAULT 5.0"),
    ("question", "fsrs_reps", "INTEGER NOT NULL DEFAULT 0"),
    ("question", "fsrs_lapses", "INTEGER NOT NULL DEFAULT 0"),
    ("question", "fsrs_state", "TEXT NOT NULL DEFAULT 'new'"),
    ("question", "fsrs_last_review", "TEXT"),
    ("question", "fsrs_next_review", "TEXT"),
    ("question", "decay_flag", "INTEGER NOT NULL DEFAULT 0"),
    ("section", "assigned_problems", "TEXT NOT NULL DEFAULT '[]'"),
    ("item", "snapshot", "TEXT"),
    ("item", "confidence_pre", "INTEGER"),
    ("item", "duration_seconds", "INTEGER"),
    ("item", "rubric_score", "REAL"),
    ("item", "calibration_verdict", "TEXT"),
    ("item", "error_tag", "TEXT"),
    ("item", "mistake_note", "TEXT NOT NULL DEFAULT ''"),
    ("item", "hints_used", "INTEGER NOT NULL DEFAULT 0"),
    ("item", "checked_answer", "TEXT"),
    ("item", "check_verdict", "TEXT"),
    ("item", "check_feedback", "TEXT"),
    ("item", "graded_at", "TEXT"),
    ("textbook_exercise", "answer_type", "TEXT NOT NULL DEFAULT 'Exact'"),
    ("textbook_exercise", "tolerance", "REAL NOT NULL DEFAULT 0"),
    ("source_file", "blob_path", "TEXT"),
    ("source_file", "size", "INTEGER NOT NULL DEFAULT 0"),
    ("source_file", "page_count", "INTEGER"),
    ("concept_node", "fluency_followup", "INTEGER NOT NULL DEFAULT 0"),
    ("session", "sparring_persona", "TEXT NOT NULL DEFAULT 'standard_tutor'"),
    ("item", "sparring_persona", "TEXT NOT NULL DEFAULT 'standard_tutor'"),
    ("contextual_turn", "persona", "TEXT NOT NULL DEFAULT 'standard_tutor'"),
    ("contextual_turn", "hint_level", "INTEGER NOT NULL DEFAULT 0"),
    ("contextual_turn", "tool_events", "TEXT NOT NULL DEFAULT '[]'"),
    ("contextual_turn", "citations", "TEXT NOT NULL DEFAULT '[]'"),
    ("session", "verify_review_task_id", "INTEGER REFERENCES course_review_task(id) ON DELETE SET NULL"),
    ("question", "answer_provenance", "TEXT NOT NULL DEFAULT ''"),
    ("question", "stable_id", "TEXT NOT NULL DEFAULT ''"),
    ("question", "uncertainties", "TEXT NOT NULL DEFAULT '[]'"),
    ("question", "section_id", "INTEGER REFERENCES section(id) ON DELETE SET NULL"),
    ("module", "position", "INTEGER NOT NULL DEFAULT 0"),
    ("exam_reference_card", "cue", "TEXT NOT NULL DEFAULT ''"),
    ("exam_reference_card", "conditions", "TEXT NOT NULL DEFAULT ''"),
    ("exam_reference_card", "annotated_steps", "TEXT NOT NULL DEFAULT '[]'"),
    ("question", "solution_steps", "TEXT NOT NULL DEFAULT '[]'"),
    ("question", "answer_summary", "TEXT NOT NULL DEFAULT ''"),
    ("question", "common_trap", "TEXT NOT NULL DEFAULT ''"),
    ("textbook_exercise", "solution_steps", "TEXT NOT NULL DEFAULT '[]'"),
    ("textbook_exercise", "answer_summary", "TEXT NOT NULL DEFAULT ''"),
    ("textbook_exercise", "common_trap", "TEXT NOT NULL DEFAULT ''"),
    ("concept_node", "last_implicit_refresh", "TEXT"),
    ("concept_node", "implicit_credit_count", "INTEGER NOT NULL DEFAULT 0"),
    ("item", "implicit_refreshes", "TEXT NOT NULL DEFAULT '[]'"),
    ("item", "concept_review_opened", "INTEGER NOT NULL DEFAULT 0"),
)


def utc_today() -> date:
    """Return today's date in UTC to match SQLite CURRENT_TIMESTAMP."""
    return datetime.now(timezone.utc).date()


def init_db(db_path: Path, *, seed_defaults: bool = True) -> None:
    """Create tables, enable WAL mode and foreign keys, and run additive migrations once."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=5000")
        conn.executescript(SCHEMA_SQL)
        conn.execute("BEGIN IMMEDIATE")
        for table, column, declaration in MIGRATIONS:
            existing = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
            if column not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {declaration}")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS module_course_position ON module(course_id, position, id)"
        )
        courses_needing_positions = [
            row[0]
            for row in conn.execute(
                "SELECT DISTINCT course_id FROM module WHERE course_id IS NOT NULL AND position <= 0"
            )
        ]
        for cid in courses_needing_positions:
            mod_ids = [
                row[0]
                for row in conn.execute(
                    "SELECT id FROM module WHERE course_id=? ORDER BY position ASC, id ASC",
                    (cid,),
                )
            ]
            for pos, mid in enumerate(mod_ids, start=1):
                conn.execute("UPDATE module SET position=? WHERE id=?", (pos, mid))
        import investing

        if seed_defaults:
            investing.seed_defaults(conn)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


@contextmanager
def connect(db_path: Path):
    """Open a per-request SQLite connection without running DDL or schema migrations."""
    conn = sqlite3.connect(db_path)
    conn.create_function("investing_restore", 0, lambda: 0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=5000")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def rows(conn: sqlite3.Connection, sql: str, args: tuple = ()) -> list[dict]:
    return [dict(row) for row in conn.execute(sql, args)]


def blobs_dir(db_path: Path) -> Path:
    override = os.environ.get("PERSONAL_OS_BLOBS_DIR")
    if override:
        return Path(override)
    return db_path.parent / "blobs"


def relative_blob_path(digest: str) -> str:
    if not DIGEST_RE.fullmatch(digest):
        raise ValueError("Invalid SHA-256 digest")
    return f"blobs/{digest}"


def resolve_blob_path(db_path: Path, blob_path: str) -> Path:
    match = BLOB_PATH_RE.fullmatch(blob_path)
    if not match:
        raise ValueError("Invalid blob path")
    digest = match.group(1)
    root = blobs_dir(db_path).resolve()
    target = (root / digest).resolve()
    if target.parent != root:
        raise ValueError("Resolved blob path escapes blobs directory")
    return target


def write_blob(db_path: Path, digest: str, raw: bytes) -> str:
    """Persist content-addressed bytes under blobs/<sha256> and return its relative path."""
    rel = relative_blob_path(digest)
    target = resolve_blob_path(db_path, rel)
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=".tmp-blob-")
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(raw)
            os.replace(tmp_name, target)
        except Exception:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise
    return rel


def read_source_bytes(db_path: Path, row: sqlite3.Row | dict) -> bytes:
    """Read source binary from external blob storage, falling back to legacy inline BLOBs."""
    keys = row.keys()
    blob_path = row["blob_path"] if "blob_path" in keys else None
    if blob_path:
        target = resolve_blob_path(db_path, blob_path)
        if target.is_file():
            return target.read_bytes()
    for col in ("raw", "data"):
        if col in keys and row[col]:
            data = bytes(row[col])
            if data:
                return data
    raise FileNotFoundError("Source binary not found")


def find_unreferenced_blobs(conn: sqlite3.Connection, blob_paths: Iterable[str | None]) -> list[str]:
    """Return blob paths that are no longer referenced by any source_file row."""
    unreferenced: list[str] = []
    for rel in sorted({p for p in blob_paths if p}):
        still_used = conn.execute(
            "SELECT 1 FROM source_file WHERE blob_path=? LIMIT 1",
            (rel,),
        ).fetchone()
        if not still_used:
            unreferenced.append(rel)
    return unreferenced


def remove_blob_files(db_path: Path, blob_paths: Iterable[str]) -> list[str]:
    """Delete unreferenced blob files from disk after transaction commit."""
    removed: list[str] = []
    for rel in blob_paths:
        try:
            target = resolve_blob_path(db_path, rel)
        except ValueError:
            continue
        if target.is_file():
            target.unlink(missing_ok=True)
            removed.append(rel)
    return removed


def delete_exercise_records(conn: sqlite3.Connection, exercise_id: int) -> None:
    conn.execute("DELETE FROM exercise_attempt WHERE exercise_id=?", (exercise_id,))
    conn.execute("DELETE FROM textbook_exercise WHERE id=?", (exercise_id,))


def delete_question_records(conn: sqlite3.Connection, question_id: int) -> None:
    conn.execute("UPDATE error_bank_entry SET question_id=NULL WHERE question_id=?", (question_id,))
    conn.execute("DELETE FROM item WHERE question_id=?", (question_id,))
    conn.execute("DELETE FROM question WHERE id=?", (question_id,))


def delete_source_records(conn: sqlite3.Connection, source_id: int) -> list[str]:
    row = conn.execute("SELECT blob_path FROM source_file WHERE id=?", (source_id,)).fetchone()
    blob_paths = [row["blob_path"]] if row and row["blob_path"] else []
    conn.execute(
        "DELETE FROM exercise_attempt WHERE exercise_id IN "
        "(SELECT id FROM textbook_exercise WHERE source_id=?)",
        (source_id,),
    )
    conn.execute("DELETE FROM textbook_exercise WHERE source_id=?", (source_id,))
    conn.execute("UPDATE question SET source_id=NULL WHERE source_id=?", (source_id,))
    conn.execute("DELETE FROM source_file WHERE id=?", (source_id,))
    return blob_paths


def delete_section_records(conn: sqlite3.Connection, section_id: int) -> None:
    conn.execute("UPDATE question SET section_id=NULL WHERE section_id=?", (section_id,))
    conn.execute("UPDATE concept_node SET guide_section_id=NULL WHERE guide_section_id=?", (section_id,))
    conn.execute("UPDATE error_bank_entry SET guide_section_id=NULL WHERE guide_section_id=?", (section_id,))
    conn.execute("UPDATE course_review_task SET guide_section_id=NULL WHERE guide_section_id=?", (section_id,))
    conn.execute("DELETE FROM tutor_proposal WHERE section_id=?", (section_id,))
    conn.execute(
        "DELETE FROM exercise_attempt WHERE exercise_id IN "
        "(SELECT id FROM textbook_exercise WHERE section_id=?)",
        (section_id,),
    )
    conn.execute("DELETE FROM textbook_exercise WHERE section_id=?", (section_id,))
    conn.execute("DELETE FROM tutor_turn WHERE section_id=?", (section_id,))
    conn.execute("DELETE FROM guide_revision WHERE section_id=?", (section_id,))
    conn.execute("DELETE FROM section WHERE id=?", (section_id,))


def delete_concept_records(conn: sqlite3.Connection, concept_id: int) -> None:
    conn.execute(
        "DELETE FROM concept_edge WHERE prerequisite_concept_id=? OR dependent_concept_id=?",
        (concept_id, concept_id),
    )
    conn.execute("UPDATE question SET concept_id=NULL WHERE concept_id=?", (concept_id,))
    conn.execute("UPDATE error_bank_entry SET concept_id=NULL WHERE concept_id=?", (concept_id,))
    conn.execute("UPDATE course_review_task SET concept_id=NULL WHERE concept_id=?", (concept_id,))
    conn.execute(
        "UPDATE course_review_task SET prerequisite_concept_id=NULL WHERE prerequisite_concept_id=?",
        (concept_id,),
    )
    conn.execute("UPDATE tutor_proposal SET concept_id=NULL WHERE concept_id=?", (concept_id,))
    conn.execute("UPDATE exam_reference_card SET concept_id=NULL WHERE concept_id=?", (concept_id,))
    conn.execute("DELETE FROM concept_node WHERE id=?", (concept_id,))


def delete_module_records(conn: sqlite3.Connection, module_id: int) -> list[str]:
    blob_paths = [
        row["blob_path"]
        for row in conn.execute(
            "SELECT blob_path FROM source_file WHERE module_id=? AND blob_path IS NOT NULL",
            (module_id,),
        )
    ]
    conn.execute(
        "UPDATE session SET verify_review_task_id=NULL WHERE verify_review_task_id IN (SELECT id FROM course_review_task WHERE module_id=?)",
        (module_id,),
    )
    conn.execute(
        "UPDATE course_review_task SET guide_section_id=NULL WHERE guide_section_id IN (SELECT id FROM section WHERE module_id=?)",
        (module_id,),
    )
    conn.execute(
        "UPDATE course_review_task SET source_session_id=NULL WHERE source_session_id IN (SELECT id FROM session WHERE module_id=?)",
        (module_id,),
    )
    conn.execute(
        "UPDATE course_review_task SET verify_session_id=NULL WHERE verify_session_id IN (SELECT id FROM session WHERE module_id=?)",
        (module_id,),
    )
    conn.execute("DELETE FROM course_review_task WHERE module_id=?", (module_id,))
    conn.execute("UPDATE error_bank_entry SET module_id=NULL WHERE module_id=?", (module_id,))
    conn.execute(
        "UPDATE error_bank_entry SET question_id=NULL WHERE question_id IN (SELECT id FROM question WHERE module_id=?)",
        (module_id,),
    )
    conn.execute(
        "UPDATE error_bank_entry SET session_id=NULL WHERE session_id IN (SELECT id FROM session WHERE module_id=?)",
        (module_id,),
    )
    conn.execute(
        "UPDATE error_bank_entry SET guide_section_id=NULL WHERE guide_section_id IN (SELECT id FROM section WHERE module_id=?)",
        (module_id,),
    )
    conn.execute("UPDATE concept_node SET module_id=NULL WHERE module_id=?", (module_id,))
    conn.execute(
        "UPDATE concept_node SET guide_section_id=NULL WHERE guide_section_id IN (SELECT id FROM section WHERE module_id=?)",
        (module_id,),
    )
    conn.execute(
        "DELETE FROM item WHERE session_id IN (SELECT id FROM session WHERE module_id=?) "
        "OR question_id IN (SELECT id FROM question WHERE module_id=?)",
        (module_id, module_id),
    )
    conn.execute("DELETE FROM session WHERE module_id=?", (module_id,))
    conn.execute("DELETE FROM question WHERE module_id=?", (module_id,))
    conn.execute(
        "DELETE FROM exercise_attempt WHERE exercise_id IN ("
        "SELECT id FROM textbook_exercise WHERE section_id IN (SELECT id FROM section WHERE module_id=?) "
        "OR source_id IN (SELECT id FROM source_file WHERE module_id=?))",
        (module_id, module_id),
    )
    conn.execute(
        "DELETE FROM textbook_exercise WHERE section_id IN (SELECT id FROM section WHERE module_id=?) "
        "OR source_id IN (SELECT id FROM source_file WHERE module_id=?)",
        (module_id, module_id),
    )
    conn.execute(
        "DELETE FROM tutor_turn WHERE section_id IN (SELECT id FROM section WHERE module_id=?)",
        (module_id,),
    )
    conn.execute(
        "DELETE FROM guide_revision WHERE section_id IN (SELECT id FROM section WHERE module_id=?)",
        (module_id,),
    )
    conn.execute("DELETE FROM section WHERE module_id=?", (module_id,))
    conn.execute("DELETE FROM source_file WHERE module_id=?", (module_id,))
    conn.execute("DELETE FROM learning_note WHERE module_id=?", (module_id,))
    conn.execute("DELETE FROM contextual_turn WHERE module_id=?", (module_id,))
    conn.execute("DELETE FROM tutor_proposal WHERE module_id=?", (module_id,))
    conn.execute("DELETE FROM exam_reference_card WHERE module_id=?", (module_id,))
    conn.execute("UPDATE ai_event SET module_id=NULL WHERE module_id=?", (module_id,))
    # Prune deleted module_id from any course_exam.module_ids JSON arrays
    import json as _json

    for exam_row in conn.execute("SELECT id, module_ids FROM course_exam"):
        try:
            mids = _json.loads(exam_row["module_ids"] or "[]")
        except ValueError:
            continue
        if isinstance(mids, list) and module_id in mids:
            pruned = [mid for mid in mids if mid != module_id]
            conn.execute(
                "UPDATE course_exam SET module_ids=? WHERE id=?",
                (_json.dumps(pruned), exam_row["id"]),
            )
    conn.execute("DELETE FROM module WHERE id=?", (module_id,))
    return blob_paths


def delete_course_records(conn: sqlite3.Connection, course_id: int) -> list[str]:
    module_ids = [
        row["id"] for row in conn.execute("SELECT id FROM module WHERE course_id=?", (course_id,))
    ]
    blob_paths: list[str] = []
    for mid in module_ids:
        blob_paths.extend(delete_module_records(conn, mid))
    conn.execute(
        "DELETE FROM item WHERE session_id IN (SELECT id FROM session WHERE course_id=?)",
        (course_id,),
    )
    conn.execute(
        "UPDATE session SET verify_review_task_id=NULL WHERE course_id=?",
        (course_id,),
    )
    conn.execute("DELETE FROM course_review_task WHERE course_id=?", (course_id,))
    conn.execute("DELETE FROM error_bank_entry WHERE course_id=?", (course_id,))
    conn.execute("DELETE FROM tutor_proposal WHERE course_id=?", (course_id,))
    conn.execute("DELETE FROM concept_edge WHERE course_id=?", (course_id,))
    conn.execute("DELETE FROM concept_node WHERE course_id=?", (course_id,))
    conn.execute("DELETE FROM course_exam WHERE course_id=?", (course_id,))
    conn.execute("DELETE FROM session WHERE course_id=?", (course_id,))
    conn.execute("DELETE FROM course WHERE id=?", (course_id,))
    return blob_paths
