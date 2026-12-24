"""Local-first Reading & Ideas, Projects & Decisions Lab, and People CRM API.

Backed by daily-life.sqlite with idempotent migration from legacy workspace_entry
rows so existing Personal OS user data carries forward without loss.
"""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import date, timedelta
from typing import Any, Literal
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AliasChoices, BaseModel, Field

import daily_life as life

router = APIRouter(prefix="/api/studio", tags=["studio"])

STUDIO_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS studio_book(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'nonfiction',
    format TEXT NOT NULL DEFAULT 'Book',
    status TEXT NOT NULL DEFAULT 'reading',
    current_page INTEGER NOT NULL DEFAULT 0,
    total_pages INTEGER NOT NULL DEFAULT 300,
    rating INTEGER NOT NULL DEFAULT 0,
    cover_url TEXT NOT NULL DEFAULT '',
    thesis TEXT NOT NULL DEFAULT '',
    takeaways TEXT NOT NULL DEFAULT '',
    themes TEXT NOT NULL DEFAULT '[]',
    started_date TEXT NOT NULL DEFAULT '',
    finished_date TEXT NOT NULL DEFAULT '',
    reader_source_ref TEXT NOT NULL DEFAULT '',
    legacy_entry_id INTEGER UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS studio_highlight(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER REFERENCES studio_book(id) ON DELETE CASCADE,
    spark_type TEXT NOT NULL DEFAULT 'Quote',
    quote TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    page TEXT NOT NULL DEFAULT '',
    theme TEXT NOT NULL DEFAULT 'General',
    review_count INTEGER NOT NULL DEFAULT 0,
    last_reviewed TEXT NOT NULL DEFAULT '',
    legacy_entry_id INTEGER UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_studio_highlight_book ON studio_highlight(book_id);
CREATE TABLE IF NOT EXISTS studio_lab_item(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL DEFAULT 'idea',
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    domain TEXT NOT NULL DEFAULT 'General',
    status TEXT NOT NULL DEFAULT 'active',
    next_step TEXT NOT NULL DEFAULT '',
    target_date TEXT NOT NULL DEFAULT '',
    decision_date TEXT NOT NULL DEFAULT '',
    review_after_days INTEGER,
    review_notes TEXT NOT NULL DEFAULT '',
    milestones TEXT NOT NULL DEFAULT '[]',
    options TEXT NOT NULL DEFAULT '[]',
    criteria TEXT NOT NULL DEFAULT '[]',
    chosen_option_id TEXT NOT NULL DEFAULT '',
    confidence TEXT NOT NULL DEFAULT 'medium',
    verdict TEXT NOT NULL DEFAULT '',
    pre_mortem TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    source_highlight_id INTEGER UNIQUE REFERENCES studio_highlight(id) ON DELETE SET NULL,
    legacy_entry_id INTEGER UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS studio_person(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    company TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    circle TEXT NOT NULL DEFAULT 'peers',
    cadence_days INTEGER NOT NULL DEFAULT 30,
    last_contacted TEXT NOT NULL DEFAULT '',
    birthday TEXT NOT NULL DEFAULT '',
    how_we_met TEXT NOT NULL DEFAULT '',
    ask_about_next TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    facts TEXT NOT NULL DEFAULT '[]',
    gifts TEXT NOT NULL DEFAULT '[]',
    milestones TEXT NOT NULL DEFAULT '[]',
    tasks TEXT NOT NULL DEFAULT '[]',
    legacy_entry_id INTEGER UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS studio_interaction(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id INTEGER NOT NULL REFERENCES studio_person(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'call',
    summary TEXT NOT NULL,
    follow_up TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_studio_interaction_person
    ON studio_interaction(person_id, date DESC, id DESC);
CREATE TABLE IF NOT EXISTS studio_people_event(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    date TEXT NOT NULL,
    time TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'other',
    person_id INTEGER REFERENCES studio_person(id) ON DELETE SET NULL,
    recurring_yearly INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_studio_people_event_date ON studio_people_event(date);
"""

BUNDLED_COVER_SLUGS = frozenset(
    {"living-jewish-life", "status-game", "ignition", "dancers-lament"}
)

MIGRATED_LEGACY_KINDS = frozenset(
    {
        "Fiction",
        "Nonfiction",
        "Sparks",
        "Directions",
        "Projects",
        "Experiments",
        "Decisions",
        "Contacts",
    }
)


def _clamp(value: str | None, max_len: int) -> str:
    return (value or "").strip()[:max_len]


def _validate_iso_date(raw: str, field_name: str, required: bool = False) -> str:
    val = (raw or "").strip()
    if not val:
        if required:
            raise HTTPException(422, f"{field_name} is required")
        return ""
    try:
        parsed = date.fromisoformat(val)
        if parsed.year > 9998 or parsed.year < 1900:
            raise ValueError()
    except ValueError as exc:
        raise HTTPException(422, f"Invalid {field_name}; expected YYYY-MM-DD") from exc
    return parsed.isoformat()


def _validate_birthday(raw: str) -> str:
    val = (raw or "").strip()
    if not val:
        return ""
    if re.fullmatch(r"\d{2}-\d{2}", val):
        month, day = map(int, val.split("-"))
        try:
            date(2024, month, day)  # leap-year safe validation
        except ValueError as exc:
            raise HTTPException(422, "Invalid birthday; expected MM-DD or YYYY-MM-DD") from exc
        return val
    return _validate_iso_date(val, "birthday", required=False)


def _validate_time(raw: str) -> str:
    val = (raw or "").strip()
    if not val:
        return ""
    if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", val):
        raise HTTPException(422, "Invalid time; expected HH:MM")
    return val


def _validate_cover_url(raw: str) -> str:
    val = (raw or "").strip()[:500]
    if not val:
        return ""
    if val.startswith("bundled:"):
        slug = val.split(":", 1)[1]
        if slug not in BUNDLED_COVER_SLUGS:
            raise HTTPException(422, "Unknown bundled cover preset")
        return val
    parsed = urlparse(val)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(422, "Cover URL must be an HTTP(S) URL or bundled cover")
    return val


def _safe_json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except json.JSONDecodeError:
        return []


def _extract_mmdd(raw: str) -> tuple[int, int] | None:
    val = (raw or "").strip()
    if re.fullmatch(r"\d{2}-\d{2}", val):
        m, d = map(int, val.split("-"))
        return (m, d)
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", val):
        try:
            parsed = date.fromisoformat(val)
            return (parsed.month, parsed.day)
        except ValueError:
            return None
    return None


def _date_for_year(year: int, month: int, day: int) -> date:
    # Handle Feb 29 safely in non-leap years
    for candidate_day in (day, 28):
        try:
            return date(year, month, candidate_day)
        except ValueError:
            continue
    return date(year, month, 1)


def _resolve_task_due(task: dict[str, Any], person_birthday: str, today: date) -> tuple[date | None, int, bool]:
    """Return (due_date, cycle_year, completed_this_cycle) matching PeopleTab logic."""
    recurrence = task.get("recurrence", "once")
    anchor = task.get("anchor", "custom_date")
    try:
        days_before = max(0, min(90, int(task.get("daysBefore", 0) or 0)))
    except (TypeError, ValueError):
        days_before = 0
    raw_due = str(task.get("dueDate") or "").strip()

    if recurrence == "once":
        completed = bool(task.get("completed", False))
        if anchor == "birthday":
            mmdd = _extract_mmdd(person_birthday)
            if mmdd:
                anchor_this_year = _date_for_year(today.year, mmdd[0], mmdd[1])
                cycle_year = today.year + 1 if (today - anchor_this_year).days > 30 else today.year
                anchor_day = _date_for_year(cycle_year, mmdd[0], mmdd[1])
                return anchor_day - timedelta(days=days_before), cycle_year, completed
        if raw_due:
            try:
                due_day = date.fromisoformat(raw_due)
                return due_day, due_day.year, completed
            except ValueError:
                return None, today.year, completed
        return None, today.year, completed

    # Yearly recurring task
    completed_years = {
        int(y)
        for y in (task.get("completedYears") or [])
        if isinstance(y, int) or (isinstance(y, str) and y.isdigit())
    }
    mmdd = (
        _extract_mmdd(person_birthday) or _extract_mmdd(raw_due)
        if anchor == "birthday"
        else _extract_mmdd(raw_due) or _extract_mmdd(person_birthday)
    )
    if not mmdd:
        return None, today.year, today.year in completed_years
    anchor_this_year = _date_for_year(today.year, mmdd[0], mmdd[1])
    cycle_year = today.year + 1 if (today - anchor_this_year).days > 30 else today.year
    anchor_day = _date_for_year(cycle_year, mmdd[0], mmdd[1])
    due_day = anchor_day - timedelta(days=days_before)
    return due_day, cycle_year, cycle_year in completed_years


# ---------------------------------------------------------------------------
# Schema init & backwards-compatible migration from legacy workspace_entry
# ---------------------------------------------------------------------------


def _parse_legacy_progress(raw: str) -> tuple[int, int]:
    text = (raw or "").strip()
    if not text:
        return 0, 300
    frac = re.search(r"(\d+)\s*/\s*(\d+)", text)
    if frac:
        cur, total = int(frac.group(1)), max(1, int(frac.group(2)))
        return min(cur, total), min(total, 10000)
    pct = re.search(r"(\d+)\s*%", text)
    if pct:
        p = max(0, min(100, int(pct.group(1))))
        return round(300 * p / 100), 300
    num = re.search(r"\d+", text)
    if num:
        cur = min(10000, int(num.group(0)))
        return cur, max(300, cur)
    return 0, 300


def _map_legacy_shelf(raw: str) -> str:
    val = (raw or "").strip().lower()
    if val == "finished":
        return "finished"
    if val in ("up next", "queued"):
        return "queued"
    return "reading"


def _map_legacy_circle(raw: str) -> str:
    val = (raw or "").strip().lower()
    if val == "family":
        return "family"
    if val == "mentor":
        return "mentors"
    if val == "friend":
        return "inner"
    return "peers"


def _map_legacy_lab_status(raw: str, default: str = "active") -> str:
    val = (raw or "").strip().lower()
    if val in ("active", "exploring", "decided", "paused", "shipped"):
        return val
    return default


def run_migrations(conn: sqlite3.Connection) -> None:
    """Run one-time idempotent migration from legacy workspace_entry inside a transaction."""
    existing = {row[1] for row in conn.execute("PRAGMA table_info(studio_highlight)")}
    for name in ("book_title", "book_author", "locator_type", "locator_value", "locator_label", "highlight_color"):
        if name not in existing:
            conn.execute(f"ALTER TABLE studio_highlight ADD COLUMN {name} TEXT")
    if not conn.execute("SELECT 1 FROM setup WHERE key='studio-tabs-v1-migrated'").fetchone():
        migrate_legacy_workspace_entries(conn)
        conn.execute("INSERT OR IGNORE INTO setup VALUES('studio-tabs-v1-migrated')")


def init_schema(conn: sqlite3.Connection) -> None:
    """Create studio_* tables and run one-time migration from legacy workspace_entry."""
    import book_files

    conn.executescript(STUDIO_SCHEMA_SQL)
    conn.executescript(book_files.BOOK_FILES_SCHEMA_SQL)
    run_migrations(conn)


def migrate_legacy_workspace_entries(conn: sqlite3.Connection) -> dict[str, int]:
    """Idempotently migrate existing workspace_entry rows into normalized studio_* tables.

    Leaves legacy workspace_entry rows intact (preserving Reflections and legacy
    endpoint compatibility). Never duplicates rows thanks to legacy_entry_id.
    """
    counts = {"books": 0, "highlights": 0, "lab_items": 0, "people": 0, "interactions": 0}
    now = life.utcnow()

    # Ensure workspace_entry exists
    exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_entry'"
    ).fetchone()
    if not exists:
        return counts

    legacy_rows = [
        dict(r)
        for r in conn.execute(
            "SELECT id, kind, title, fields, source FROM workspace_entry ORDER BY id ASC"
        )
    ]

    # Track legacy Spark ID -> migrated studio_highlight.id so promoted projects keep links
    spark_id_map: dict[int, int] = {
        int(r["legacy_entry_id"]): int(r["id"])
        for r in conn.execute(
            "SELECT id, legacy_entry_id FROM studio_highlight WHERE legacy_entry_id IS NOT NULL"
        )
    }

    # Pass 1: Books, Sparks, Contacts
    for row in legacy_rows:
        legacy_id = int(row["id"])
        kind = row["kind"]
        title = _clamp(row["title"], 200) or "Untitled"
        try:
            fields = json.loads(row["fields"]) if row["fields"] else {}
        except json.JSONDecodeError:
            fields = {}

        if kind in ("Fiction", "Nonfiction"):
            if conn.execute(
                "SELECT 1 FROM studio_book WHERE legacy_entry_id=?", (legacy_id,)
            ).fetchone():
                continue
            category = "fiction" if kind == "Fiction" else "nonfiction"
            status = _map_legacy_shelf(fields.get("Shelf", ""))
            fmt = _clamp(fields.get("Format") or "Book", 60)
            cur_page, total_pages = _parse_legacy_progress(fields.get("Progress", ""))
            if status == "finished" and cur_page == 0:
                cur_page = total_pages
            rating = 0
            thesis = ""
            takeaways = ""
            if kind == "Fiction":
                raw_rating = (fields.get("Rating or vibe") or "").strip()
                if raw_rating.isdigit() and 1 <= int(raw_rating) <= 5:
                    rating = int(raw_rating)
                elif raw_rating:
                    thesis = _clamp(raw_rating, 1200)
                takeaways = _clamp(fields.get("Favorite moments", ""), 2500)
            else:
                takeaways = _clamp(fields.get("Takeaways", ""), 2500)
                raw_prog = (fields.get("Progress") or "").strip()
                if raw_prog and not re.search(r"\d", raw_prog):
                    thesis = _clamp(raw_prog, 1200)

            book_id = conn.execute(
                """INSERT INTO studio_book(
                       title, author, category, format, status, current_page, total_pages,
                       rating, cover_url, thesis, takeaways, themes, started_date,
                       finished_date, reader_source_ref, legacy_entry_id, created_at, updated_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    title,
                    "",
                    category,
                    fmt,
                    status,
                    cur_page,
                    total_pages,
                    rating,
                    "",
                    thesis,
                    takeaways,
                    "[]",
                    "",
                    "",
                    "",
                    legacy_id,
                    now,
                    now,
                ),
            ).lastrowid
            counts["books"] += 1

            raw_quotes = (fields.get("Quotes or highlights") or "").strip()
            if raw_quotes:
                conn.execute(
                    """INSERT INTO studio_highlight(
                           book_id, spark_type, quote, note, page, theme,
                           review_count, last_reviewed, legacy_entry_id, created_at, updated_at
                       ) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        book_id,
                        "Quote",
                        _clamp(raw_quotes, 2000),
                        "",
                        "",
                        "Reading Notes",
                        0,
                        "",
                        None,
                        now,
                        now,
                    ),
                )
                counts["highlights"] += 1

        elif kind == "Sparks":
            if legacy_id in spark_id_map:
                continue
            spark_type = _clamp(fields.get("Type") or "Idea", 40)
            note = _clamp(fields.get("Notes", ""), 1500)
            hl_id = conn.execute(
                """INSERT INTO studio_highlight(
                       book_id, spark_type, quote, note, page, theme,
                       review_count, last_reviewed, legacy_entry_id, created_at, updated_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    None,
                    spark_type,
                    _clamp(title, 2000),
                    note,
                    "",
                    spark_type or "General",
                    0,
                    "",
                    legacy_id,
                    now,
                    now,
                ),
            ).lastrowid
            spark_id_map[legacy_id] = int(hl_id)
            counts["highlights"] += 1

        elif kind == "Contacts":
            if conn.execute(
                "SELECT 1 FROM studio_person WHERE legacy_entry_id=?", (legacy_id,)
            ).fetchone():
                continue
            circle = _map_legacy_circle(fields.get("Circle", ""))
            raw_cadence = str(fields.get("Cadence (days)") or "").strip()
            cadence_days = int(raw_cadence) if raw_cadence.isdigit() and 1 <= int(raw_cadence) <= 3650 else 30
            last_contacted = (fields.get("Last catch-up") or "").strip()
            birthday = (fields.get("Birthday") or "").strip()

            facts: list[str] = []
            raw_tags = (fields.get("Tags") or "").strip()
            if raw_tags:
                facts.append(_clamp(f"Tags: {raw_tags}", 160))
            for line in (fields.get("Life notes") or "").splitlines():
                cleaned = _clamp(line, 160)
                if cleaned and len(facts) < 15:
                    facts.append(cleaned)

            gifts: list[dict[str, str]] = []
            for idx, line in enumerate((fields.get("Gift ideas") or "").splitlines()):
                cleaned = _clamp(line, 160)
                if cleaned and len(gifts) < 15:
                    gifts.append(
                        {
                            "id": f"legacy-gift-{legacy_id}-{idx}",
                            "title": cleaned,
                            "occasion": "Gift idea",
                            "status": "idea",
                        }
                    )

            person_id = conn.execute(
                """INSERT INTO studio_person(
                       name, role, company, location, circle, cadence_days, last_contacted,
                       birthday, how_we_met, ask_about_next, email, facts, gifts,
                       milestones, tasks, legacy_entry_id, created_at, updated_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    _clamp(title, 140),
                    "",
                    "",
                    "",
                    circle,
                    min(365, max(1, cadence_days)),
                    last_contacted,
                    birthday,
                    "",
                    "",
                    "",
                    json.dumps(facts),
                    json.dumps(gifts),
                    "[]",
                    "[]",
                    legacy_id,
                    now,
                    now,
                ),
            ).lastrowid
            counts["people"] += 1

            raw_log = (fields.get("Interaction log") or "").strip()
            for line in raw_log.splitlines():
                line = line.strip()
                if not line:
                    continue
                m = re.match(r"^(\d{4}-\d{2}-\d{2})\s*[·\-–|:]\s*(.+)$", line)
                if m:
                    i_date, i_summary = m.group(1), _clamp(m.group(2), 1200)
                else:
                    i_date = last_contacted or date.today().isoformat()
                    i_summary = _clamp(line, 1200)
                conn.execute(
                    """INSERT INTO studio_interaction(
                           person_id, date, channel, summary, follow_up, created_at
                       ) VALUES (?,?,?,?,?,?)""",
                    (person_id, i_date, "call", i_summary, "", now),
                )
                counts["interactions"] += 1

    # Pass 2: Lab items (so source_highlight_id references migrated Sparks cleanly)
    for row in legacy_rows:
        legacy_id = int(row["id"])
        kind = row["kind"]
        if kind not in ("Directions", "Projects", "Experiments", "Decisions"):
            continue
        if conn.execute(
            "SELECT 1 FROM studio_lab_item WHERE legacy_entry_id=?", (legacy_id,)
        ).fetchone():
            continue

        title = _clamp(row["title"], 200) or "Untitled"
        try:
            fields = json.loads(row["fields"]) if row["fields"] else {}
        except json.JSONDecodeError:
            fields = {}

        source_hl_id = spark_id_map.get(int(row["source"])) if row["source"] else None
        milestones: list[dict[str, Any]] = []
        options: list[dict[str, Any]] = []
        target_date = ""
        decision_date = ""
        review_after_days: int | None = None
        review_notes = ""
        confidence = "medium"
        verdict = ""
        summary = ""
        notes = ""
        domain = "General"
        next_step = ""

        if kind == "Directions":
            lab_kind = "direction"
            lab_status = "active"
            domain = _clamp(fields.get("Theme") or "Long horizon", 80)
            next_step = _clamp(fields.get("Next step", ""), 500)
            raw_ms = (fields.get("Milestones") or "").strip()
            for idx, line in enumerate(raw_ms.splitlines()):
                cleaned = _clamp(line, 200)
                if cleaned and len(milestones) < 15:
                    milestones.append(
                        {"id": f"legacy-ms-{legacy_id}-{idx}", "title": cleaned, "date": "", "done": False}
                    )
        elif kind == "Projects":
            lab_kind = "idea"
            lab_status = _map_legacy_lab_status(fields.get("Status", ""), "active")
            next_step = _clamp(fields.get("Next step", ""), 500)
            notes = _clamp(fields.get("Lessons", ""), 3000)
            domain = "Projects"
        elif kind == "Experiments":
            lab_kind = "experiment"
            lab_status = _map_legacy_lab_status(fields.get("Status", ""), "active")
            next_step = _clamp(fields.get("Next step", ""), 500)
            notes = _clamp(fields.get("Lessons", ""), 3000)
            domain = "Experiments"
        else:  # Decisions
            lab_kind = "decision"
            domain = "Decisions"
            decision_date = (fields.get("Decision date") or "").strip()
            raw_after = (fields.get("Review after") or "").strip()
            m_days = re.match(r"^(\d+)", raw_after)
            if m_days:
                review_after_days = int(m_days.group(1))
                if decision_date:
                    try:
                        target_date = (
                            date.fromisoformat(decision_date) + timedelta(days=review_after_days)
                        ).isoformat()
                    except ValueError:
                        target_date = ""
            summary = _clamp(fields.get("Context", ""), 1500)
            verdict = _clamp(fields.get("Expected outcome", ""), 2000)
            review_notes = _clamp(fields.get("Review notes", ""), 2000)
            conf_raw = (fields.get("Confidence") or "medium").strip().lower()
            confidence = conf_raw if conf_raw in ("low", "medium", "high") else "medium"
            lab_status = "decided" if (review_notes or verdict) else "exploring"
            for idx, line in enumerate((fields.get("Options") or "").splitlines()):
                cleaned = _clamp(line, 160)
                if cleaned and len(options) < 6:
                    options.append(
                        {
                            "id": f"legacy-opt-{legacy_id}-{idx}",
                            "name": cleaned,
                            "subtitle": "",
                            "costSummary": "",
                            "pros": [],
                            "cons": [],
                        }
                    )

        conn.execute(
            """INSERT INTO studio_lab_item(
                   kind, title, summary, domain, status, next_step, target_date,
                   decision_date, review_after_days, review_notes, milestones, options,
                   criteria, chosen_option_id, confidence, verdict, pre_mortem, notes,
                   source_highlight_id, legacy_entry_id, created_at, updated_at
               ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                lab_kind,
                title,
                summary,
                domain,
                lab_status,
                next_step,
                target_date,
                decision_date,
                review_after_days,
                review_notes,
                json.dumps(milestones),
                json.dumps(options),
                "[]",
                "",
                confidence,
                verdict,
                "",
                notes,
                source_hl_id,
                legacy_id,
                now,
                now,
            ),
        )
        counts["lab_items"] += 1

    return counts


# ---------------------------------------------------------------------------
# Row serializers (snake_case DB -> camelCase API)
# ---------------------------------------------------------------------------


def _serialize_book(
    row: sqlite3.Row | dict[str, Any],
    digital_copy: dict[str, Any] | None = None,
) -> dict[str, Any]:
    import book_files

    bid = int(row["id"])
    return {
        "id": bid,
        "title": row["title"],
        "author": row["author"],
        "category": row["category"],
        "format": row["format"],
        "status": row["status"],
        "currentPage": int(row["current_page"]),
        "totalPages": int(row["total_pages"]),
        "rating": int(row["rating"]),
        "coverUrl": row["cover_url"],
        "thesis": row["thesis"],
        "takeaways": row["takeaways"],
        "themes": _safe_json_list(row["themes"]),
        "startedDate": row["started_date"],
        "finishedDate": row["finished_date"],
        "readerSourceRef": row["reader_source_ref"],
        "digital_copy": digital_copy
        if digital_copy is not None
        else book_files.serialize_digital_copy(bid, None, None),
    }


def _serialize_highlight(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "bookId": int(row["book_id"]) if row["book_id"] is not None else None,
        "bookTitle": row["book_title"],
        "bookAuthor": row["book_author"],
        "locatorType": row["locator_type"],
        "locatorValue": row["locator_value"],
        "locatorLabel": row["locator_label"],
        "highlightColor": row["highlight_color"],
        "sparkType": row["spark_type"],
        "quote": row["quote"],
        "note": row["note"],
        "page": row["page"],
        "theme": row["theme"],
        "reviewCount": int(row["review_count"]),
        "lastReviewed": row["last_reviewed"],
    }


def _serialize_lab_item(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "kind": row["kind"],
        "title": row["title"],
        "summary": row["summary"],
        "domain": row["domain"],
        "status": row["status"],
        "nextStep": row["next_step"],
        "targetDate": row["target_date"],
        "decisionDate": row["decision_date"],
        "reviewAfterDays": int(row["review_after_days"]) if row["review_after_days"] is not None else None,
        "reviewNotes": row["review_notes"],
        "milestones": _safe_json_list(row["milestones"]),
        "options": _safe_json_list(row["options"]),
        "criteria": _safe_json_list(row["criteria"]),
        "chosenOptionId": row["chosen_option_id"],
        "confidence": row["confidence"],
        "verdict": row["verdict"],
        "preMortem": row["pre_mortem"],
        "notes": row["notes"],
        "sourceHighlightId": int(row["source_highlight_id"]) if row["source_highlight_id"] is not None else None,
    }


def _serialize_person(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "name": row["name"],
        "role": row["role"],
        "company": row["company"],
        "location": row["location"],
        "circle": row["circle"],
        "cadenceDays": int(row["cadence_days"]),
        "lastContacted": row["last_contacted"],
        "birthday": row["birthday"],
        "howWeMet": row["how_we_met"],
        "askAboutNext": row["ask_about_next"],
        "email": row["email"],
        "facts": _safe_json_list(row["facts"]),
        "gifts": _safe_json_list(row["gifts"]),
        "milestones": _safe_json_list(row["milestones"]),
        "tasks": _safe_json_list(row["tasks"]),
    }


def _serialize_interaction(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "personId": int(row["person_id"]),
        "date": row["date"],
        "channel": row["channel"],
        "summary": row["summary"],
        "followUp": row["follow_up"],
    }


def _serialize_event(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "title": row["title"],
        "date": row["date"],
        "time": row["time"],
        "kind": row["kind"],
        "personId": int(row["person_id"]) if row["person_id"] is not None else None,
        "recurringYearly": bool(row["recurring_yearly"]),
        "notes": row["notes"],
    }


# ---------------------------------------------------------------------------
# Pydantic request payloads
# ---------------------------------------------------------------------------


class BookInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    author: str = Field(default="", max_length=160)
    category: Literal["nonfiction", "fiction"] = "nonfiction"
    format: Literal["Book", "Paper", "Long-form article"] = "Book"
    status: Literal["reading", "finished", "queued"] = "reading"
    currentPage: int = Field(default=0, ge=0, le=10000)
    totalPages: int = Field(default=300, ge=1, le=10000)
    rating: int = Field(default=0, ge=0, le=5)
    coverUrl: str = Field(default="", max_length=500)
    thesis: str = Field(default="", max_length=1200)
    takeaways: str = Field(default="", max_length=2500)
    themes: list[str] = Field(default_factory=list, max_length=8)
    startedDate: str = Field(default="", max_length=32)
    finishedDate: str = Field(default="", max_length=32)
    readerSourceRef: str = Field(default="", max_length=300)


class HighlightInput(BaseModel):
    bookId: int | None = Field(default=None, validation_alias=AliasChoices("bookId", "book_id"))
    bookTitle: str | None = Field(default=None, max_length=200, validation_alias=AliasChoices("bookTitle", "book_title"))
    bookAuthor: str | None = Field(default=None, max_length=160, validation_alias=AliasChoices("bookAuthor", "book_author"))
    locatorType: Literal["epub_cfi", "pdf_page"] | None = Field(default=None, validation_alias=AliasChoices("locatorType", "locator_type"))
    locatorValue: str | None = Field(default=None, max_length=10000, validation_alias=AliasChoices("locatorValue", "locator_value"))
    locatorLabel: str | None = Field(default=None, max_length=200, validation_alias=AliasChoices("locatorLabel", "locator_label"))
    highlightColor: Literal["amber", "teal", "indigo"] | None = Field(default=None, validation_alias=AliasChoices("highlightColor", "highlight_color"))
    sparkType: Literal["Idea", "Quote", "Curiosity"] = "Quote"
    quote: str = Field(min_length=1, max_length=2000)
    note: str = Field(default="", max_length=1500)
    page: str = Field(default="", max_length=32)
    theme: str = Field(default="General", max_length=80)
    reviewCount: int = Field(default=0, ge=0, le=10000)
    lastReviewed: str = Field(default="", max_length=32)


class LabMilestoneInput(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    title: str = Field(min_length=1, max_length=200)
    date: str = Field(default="", max_length=32)
    done: bool = False
    period: str = Field(default="", max_length=80)
    purpose: str = Field(default="", max_length=1000)
    status: Literal["planned", "in_progress", "complete", "deferred", "canceled"] | None = None


class LabOptionInput(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=160)
    subtitle: str = Field(default="", max_length=240)
    costSummary: str = Field(default="", max_length=160)
    pros: list[str] = Field(default_factory=list, max_length=15)
    cons: list[str] = Field(default_factory=list, max_length=15)


class LabCriterionInput(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=160)
    weight: int = Field(default=3, ge=1, le=5)
    scores: dict[str, int] = Field(default_factory=dict)


class LabItemInput(BaseModel):
    kind: Literal["direction", "decision", "idea", "experiment"] = "idea"
    title: str = Field(min_length=1, max_length=200)
    summary: str = Field(default="", max_length=1500)
    domain: str = Field(default="General", max_length=80)
    status: Literal["active", "exploring", "decided", "paused", "shipped"] = "active"
    nextStep: str = Field(default="", max_length=500)
    targetDate: str = Field(default="", max_length=32)
    decisionDate: str = Field(default="", max_length=32)
    reviewAfterDays: int | None = Field(default=None, ge=1, le=3650)
    reviewNotes: str = Field(default="", max_length=2000)
    milestones: list[LabMilestoneInput] = Field(default_factory=list, max_length=15)
    options: list[LabOptionInput] = Field(default_factory=list, max_length=6)
    criteria: list[LabCriterionInput] = Field(default_factory=list, max_length=12)
    chosenOptionId: str = Field(default="", max_length=128)
    confidence: Literal["low", "medium", "high"] = "medium"
    verdict: str = Field(default="", max_length=2000)
    preMortem: str = Field(default="", max_length=2000)
    notes: str = Field(default="", max_length=3000)
    sourceHighlightId: int | None = None


class GiftItemInput(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    title: str = Field(min_length=1, max_length=180)
    occasion: str = Field(default="", max_length=120)
    status: Literal["idea", "bought", "given"] = "idea"


class PersonMilestoneInput(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    title: str = Field(min_length=1, max_length=180)
    date: str = Field(min_length=1, max_length=32)


class PersonTaskInput(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    title: str = Field(min_length=1, max_length=180)
    recurrence: Literal["once", "yearly"] = "once"
    anchor: Literal["birthday", "custom_date"] = "custom_date"
    dueDate: str = Field(default="", max_length=32)
    daysBefore: int = Field(default=0, ge=0, le=90)
    completed: bool = False
    completedYears: list[int] = Field(default_factory=list, max_length=20)
    notes: str = Field(default="", max_length=400)


class PersonInput(BaseModel):
    name: str = Field(min_length=1, max_length=140)
    role: str = Field(default="", max_length=160)
    company: str = Field(default="", max_length=140)
    location: str = Field(default="", max_length=120)
    circle: Literal["inner", "mentors", "peers", "family"] = "peers"
    cadenceDays: int = Field(default=30, ge=1, le=3650)
    lastContacted: str = Field(default="", max_length=32)
    birthday: str = Field(default="", max_length=32)
    howWeMet: str = Field(default="", max_length=600)
    askAboutNext: str = Field(default="", max_length=800)
    email: str = Field(default="", max_length=160)
    facts: list[str] = Field(default_factory=list, max_length=15)
    gifts: list[GiftItemInput] = Field(default_factory=list, max_length=15)
    milestones: list[PersonMilestoneInput] = Field(default_factory=list, max_length=15)
    tasks: list[PersonTaskInput] = Field(default_factory=list, max_length=20)


class InteractionInput(BaseModel):
    date: str = Field(min_length=1, max_length=32)
    channel: Literal["coffee", "call", "dinner", "text", "email", "event"] = "call"
    summary: str = Field(min_length=1, max_length=1200)
    followUp: str = Field(default="", max_length=500)
    nextAskAbout: str | None = Field(default=None, max_length=800)


class PeopleEventInput(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    date: str = Field(min_length=1, max_length=32)
    time: str = Field(default="", max_length=32)
    kind: Literal["birthday", "anniversary", "dinner", "catchup", "milestone", "other"] = "other"
    personId: int | None = None
    recurringYearly: bool = False
    notes: str = Field(default="", max_length=600)


# ---------------------------------------------------------------------------
# Cross-domain hooks: Reminders (Today) & Global Search (Command Palette)
# ---------------------------------------------------------------------------


def migrated_legacy_ids(conn: sqlite3.Connection) -> set[int]:
    """Return legacy workspace_entry IDs already represented in studio_* tables."""
    ids: set[int] = set()
    for table in ("studio_book", "studio_highlight", "studio_lab_item", "studio_person"):
        for r in conn.execute(
            f"SELECT legacy_entry_id FROM {table} WHERE legacy_entry_id IS NOT NULL"
        ):
            ids.add(int(r[0]))
    return ids


def reminders(conn: sqlite3.Connection, today: date) -> list[dict[str, Any]]:
    """Surface actionable Lab decision reviews and People nudges on Today."""
    result: list[dict[str, Any]] = []

    # 1. Lab Decision Journal review reminders
    for row in conn.execute(
        "SELECT id, title, kind, status, target_date, decision_date, review_after_days, review_notes FROM studio_lab_item ORDER BY id DESC"
    ):
        if row["kind"] != "decision":
            continue
        if (row["review_notes"] or "").strip():
            continue
        due: date | None = None
        if row["decision_date"] and row["review_after_days"]:
            try:
                due = date.fromisoformat(row["decision_date"]) + timedelta(
                    days=int(row["review_after_days"])
                )
            except ValueError:
                due = None
        elif row["status"] == "decided" and row["target_date"]:
            try:
                due = date.fromisoformat(row["target_date"])
            except ValueError:
                due = None
        if due and due <= today:
            result.append(
                {
                    "id": int(row["id"]),
                    "title": row["title"],
                    "tab": "Lab",
                    "message": f"Review decision · {due.isoformat()}",
                }
            )

    # 2. People overdue catch-ups, upcoming birthdays (7d), and due/overdue tasks (7d)
    for row in conn.execute(
        "SELECT id, name, cadence_days, last_contacted, birthday, tasks FROM studio_person ORDER BY id DESC"
    ):
        pid = int(row["id"])
        name = row["name"]
        cadence = int(row["cadence_days"] or 0)
        last_str = (row["last_contacted"] or "").strip()
        if cadence > 0:
            is_overdue = not last_str
            if last_str:
                try:
                    is_overdue = (today - date.fromisoformat(last_str)).days >= cadence
                except ValueError:
                    is_overdue = False
            if is_overdue:
                result.append(
                    {
                        "id": pid,
                        "title": name,
                        "tab": "People",
                        "message": "Time to catch up",
                    }
                )

        mmdd = _extract_mmdd(row["birthday"] or "")
        if mmdd:
            for offset in range(8):
                day = today + timedelta(days=offset)
                if (day.month, day.day) == mmdd:
                    result.append(
                        {
                            "id": pid,
                            "title": name,
                            "tab": "People",
                            "message": "Birthday today" if offset == 0 else f"Birthday · {day:%b %d}",
                        }
                    )
                    break

        for task in _safe_json_list(row["tasks"]):
            if not isinstance(task, dict):
                continue
            due_day, _cycle, done = _resolve_task_due(task, row["birthday"] or "", today)
            if done or not due_day:
                continue
            delta = (due_day - today).days
            if delta <= 7:
                when = "today" if delta == 0 else f"{due_day:%b %d}" if delta > 0 else f"overdue {abs(delta)}d"
                task_title = _clamp(str(task.get("title") or "Task"), 80)
                result.append(
                    {
                        "id": pid,
                        "title": f"{name} — {task_title}",
                        "tab": "People",
                        "message": f"Person task ({when})",
                    }
                )

    import directions
    result.extend(directions.workspace_reminders(conn, today))
    return result


def search_records(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Return title-only searchable records for Global Search (/api/search)."""
    records: list[dict[str, Any]] = []
    for r in conn.execute("SELECT id, title, category FROM studio_book ORDER BY id DESC"):
        records.append(
            {
                "tab": "Reading & Ideas",
                "target": f"book:{int(r['id'])}",
                "sort_id": int(r["id"]),
                "title": r["title"],
                "kind": "Fiction" if r["category"] == "fiction" else "Nonfiction",
            }
        )
    for r in conn.execute("SELECT id, quote, theme FROM studio_highlight ORDER BY id DESC"):
        snippet_title = r["quote"][:120] + ("…" if len(r["quote"]) > 120 else "")
        records.append(
            {
                "tab": "Reading & Ideas",
                "target": f"spark:{int(r['id'])}",
                "sort_id": int(r["id"]),
                "title": snippet_title,
                "kind": f"Spark · {r['theme']}" if r["theme"] else "Spark",
            }
        )
    for r in conn.execute("SELECT id, title, kind FROM studio_lab_item ORDER BY id DESC"):
        records.append(
            {
                "tab": "Lab",
                "target": str(int(r["id"])),
                "sort_id": int(r["id"]),
                "title": r["title"],
                "kind": r["kind"].capitalize(),
            }
        )
    for r in conn.execute("SELECT id, name, circle FROM studio_person ORDER BY id DESC"):
        records.append(
            {
                "tab": "People",
                "target": str(int(r["id"])),
                "sort_id": int(r["id"]),
                "title": r["name"],
                "kind": "Contact",
            }
        )
    for r in conn.execute("SELECT id, title, kind FROM studio_people_event ORDER BY id DESC"):
        records.append(
            {
                "tab": "People",
                "target": f"event:{int(r['id'])}",
                "sort_id": int(r["id"]),
                "title": r["title"],
                "kind": f"Event · {r['kind']}",
            }
        )
    return records


# ---------------------------------------------------------------------------
# API Endpoints
# ---------------------------------------------------------------------------


@router.get("/state")
def get_studio_state(zone: ZoneInfo = Depends(life.get_zone)):
    import book_files

    today_iso = life.today(zone).isoformat()
    with life.db() as c:
        digital_copies = book_files.load_digital_copy_map(c)
        books = [
            _serialize_book(r, digital_copy=digital_copies.get(int(r["id"])))
            for r in c.execute("SELECT * FROM studio_book ORDER BY id DESC")
        ]
        highlights = [
            _serialize_highlight(r)
            for r in c.execute("SELECT * FROM studio_highlight ORDER BY id DESC")
        ]
        lab_items = [
            _serialize_lab_item(r)
            for r in c.execute("SELECT * FROM studio_lab_item ORDER BY id DESC")
        ]
        people = [
            _serialize_person(r)
            for r in c.execute("SELECT * FROM studio_person ORDER BY id DESC")
        ]
        interactions = [
            _serialize_interaction(r)
            for r in c.execute("SELECT * FROM studio_interaction ORDER BY date DESC, id DESC")
        ]
        events = [
            _serialize_event(r)
            for r in c.execute("SELECT * FROM studio_people_event ORDER BY date ASC, id ASC")
        ]
    return {
        "today": today_iso,
        "books": books,
        "highlights": highlights,
        "labItems": lab_items,
        "people": people,
        "interactions": interactions,
        "events": events,
    }


def _clean_book(payload: BookInput) -> dict[str, Any]:
    title = _clamp(payload.title, 200)
    if not title:
        raise HTTPException(422, "Book title is required")
    total_pages = max(1, min(10000, int(payload.totalPages)))
    current_page = max(0, min(total_pages, int(payload.currentPage)))
    themes = [_clamp(t, 80) for t in payload.themes if _clamp(t, 80)][:8]
    return {
        "title": title,
        "author": _clamp(payload.author, 160),
        "category": payload.category,
        "format": payload.format,
        "status": payload.status,
        "current_page": current_page,
        "total_pages": total_pages,
        "rating": max(0, min(5, int(payload.rating))),
        "cover_url": _validate_cover_url(payload.coverUrl),
        "thesis": _clamp(payload.thesis, 1200),
        "takeaways": _clamp(payload.takeaways, 2500),
        "themes": json.dumps(themes),
        "started_date": _validate_iso_date(payload.startedDate, "startedDate"),
        "finished_date": _validate_iso_date(payload.finishedDate, "finishedDate"),
        "reader_source_ref": _clamp(payload.readerSourceRef, 300),
    }


@router.post("/books")
def create_book(payload: BookInput):
    cleaned = _clean_book(payload)
    now = life.utcnow()
    with life.db() as c:
        book_id = c.execute(
            """INSERT INTO studio_book(
                   title, author, category, format, status, current_page, total_pages,
                   rating, cover_url, thesis, takeaways, themes, started_date,
                   finished_date, reader_source_ref, created_at, updated_at
               ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                cleaned["title"],
                cleaned["author"],
                cleaned["category"],
                cleaned["format"],
                cleaned["status"],
                cleaned["current_page"],
                cleaned["total_pages"],
                cleaned["rating"],
                cleaned["cover_url"],
                cleaned["thesis"],
                cleaned["takeaways"],
                cleaned["themes"],
                cleaned["started_date"],
                cleaned["finished_date"],
                cleaned["reader_source_ref"],
                now,
                now,
            ),
        ).lastrowid
        row = c.execute("SELECT * FROM studio_book WHERE id=?", (book_id,)).fetchone()
        import book_files

        dc = book_files.get_digital_copy_for_book(c, int(book_id))
    return _serialize_book(row, digital_copy=dc)


@router.put("/books/{book_id}")
def update_book(book_id: int, payload: BookInput):
    cleaned = _clean_book(payload)
    now = life.utcnow()
    with life.db() as c:
        updated = c.execute(
            """UPDATE studio_book
               SET title=?, author=?, category=?, format=?, status=?, current_page=?,
                   total_pages=?, rating=?, cover_url=?, thesis=?, takeaways=?, themes=?,
                   started_date=?, finished_date=?, reader_source_ref=?, updated_at=?
               WHERE id=?""",
            (
                cleaned["title"],
                cleaned["author"],
                cleaned["category"],
                cleaned["format"],
                cleaned["status"],
                cleaned["current_page"],
                cleaned["total_pages"],
                cleaned["rating"],
                cleaned["cover_url"],
                cleaned["thesis"],
                cleaned["takeaways"],
                cleaned["themes"],
                cleaned["started_date"],
                cleaned["finished_date"],
                cleaned["reader_source_ref"],
                now,
                book_id,
            ),
        ).rowcount
        if not updated:
            raise HTTPException(404, "Book not found")
        row = c.execute("SELECT * FROM studio_book WHERE id=?", (book_id,)).fetchone()
        import book_files

        dc = book_files.get_digital_copy_for_book(c, book_id)
    return _serialize_book(row, digital_copy=dc)


@router.delete("/books/{book_id}")
def delete_book(book_id: int):
    import book_files

    unreferenced: list[str] = []
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        existing = c.execute(
            "SELECT legacy_entry_id FROM studio_book WHERE id=?", (book_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(404, "Book not found")
        file_row = c.execute(
            "SELECT blob_path, cover_blob_path FROM book_file WHERE book_id=?",
            (book_id,),
        ).fetchone()
        c.execute("DELETE FROM studio_book WHERE id=?", (book_id,))
        if existing["legacy_entry_id"] is not None:
            c.execute("DELETE FROM workspace_entry WHERE id=?", (existing["legacy_entry_id"],))
        if file_row:
            unreferenced = book_files.find_unreferenced_book_blobs(
                c, [file_row["blob_path"], file_row["cover_blob_path"]]
            )
    if unreferenced:
        book_files.remove_book_blob_files(unreferenced)
    return {"ok": True}


def _clean_highlight(c: sqlite3.Connection, payload: HighlightInput) -> dict[str, Any]:
    quote = _clamp(payload.quote, 2000)
    if not quote:
        raise HTTPException(422, "Quote or spark text is required")
    book_id = payload.bookId
    if book_id is not None:
        if not c.execute("SELECT 1 FROM studio_book WHERE id=?", (book_id,)).fetchone():
            raise HTTPException(404, "Referenced book not found")
    return {
        "book_id": book_id,
        "book_title": payload.bookTitle,
        "book_author": payload.bookAuthor,
        "locator_type": payload.locatorType,
        "locator_value": payload.locatorValue,
        "locator_label": payload.locatorLabel,
        "highlight_color": payload.highlightColor,
        "spark_type": payload.sparkType,
        "quote": quote,
        "note": _clamp(payload.note, 1500),
        "page": _clamp(payload.page, 32),
        "theme": _clamp(payload.theme, 80) or "General",
        "review_count": max(0, min(10000, int(payload.reviewCount))),
        "last_reviewed": _validate_iso_date(payload.lastReviewed, "lastReviewed"),
    }


@router.post("/highlights")
def create_highlight(payload: HighlightInput):
    now = life.utcnow()
    with life.db() as c:
        cleaned = _clean_highlight(c, payload)
        hl_id = c.execute(
            """INSERT INTO studio_highlight(
                   book_id, spark_type, quote, note, page, theme,
                   review_count, last_reviewed, created_at, updated_at,
                   book_title, book_author, locator_type, locator_value, locator_label, highlight_color
               ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                cleaned["book_id"],
                cleaned["spark_type"],
                cleaned["quote"],
                cleaned["note"],
                cleaned["page"],
                cleaned["theme"],
                cleaned["review_count"],
                cleaned["last_reviewed"],
                now,
                now,
                cleaned["book_title"], cleaned["book_author"], cleaned["locator_type"],
                cleaned["locator_value"], cleaned["locator_label"],
                cleaned["highlight_color"] or ("amber" if cleaned["locator_type"] else None),
            ),
        ).lastrowid
        row = c.execute("SELECT * FROM studio_highlight WHERE id=?", (hl_id,)).fetchone()
    return _serialize_highlight(row)


@router.put("/highlights/{highlight_id}")
def update_highlight(highlight_id: int, payload: HighlightInput):
    now = life.utcnow()
    with life.db() as c:
        cleaned = _clean_highlight(c, payload)
        existing = c.execute("SELECT * FROM studio_highlight WHERE id=?", (highlight_id,)).fetchone()
        if existing is None:
            raise HTTPException(404, "Spark not found")
        for attr, column in (("bookTitle", "book_title"), ("bookAuthor", "book_author"),
                             ("locatorType", "locator_type"), ("locatorValue", "locator_value"),
                             ("locatorLabel", "locator_label"), ("highlightColor", "highlight_color")):
            if attr not in payload.model_fields_set:
                cleaned[column] = existing[column]
        updated = c.execute(
            """UPDATE studio_highlight
               SET book_id=?, spark_type=?, quote=?, note=?, page=?, theme=?,
                   review_count=?, last_reviewed=?, updated_at=?, book_title=?, book_author=?,
                   locator_type=?, locator_value=?, locator_label=?, highlight_color=?
               WHERE id=?""",
            (
                cleaned["book_id"],
                cleaned["spark_type"],
                cleaned["quote"],
                cleaned["note"],
                cleaned["page"],
                cleaned["theme"],
                cleaned["review_count"],
                cleaned["last_reviewed"],
                now,
                cleaned["book_title"], cleaned["book_author"], cleaned["locator_type"],
                cleaned["locator_value"], cleaned["locator_label"], cleaned["highlight_color"],
                highlight_id,
            ),
        ).rowcount
        if not updated:
            raise HTTPException(404, "Spark not found")
        row = c.execute("SELECT * FROM studio_highlight WHERE id=?", (highlight_id,)).fetchone()
    return _serialize_highlight(row)


@router.patch("/highlights/{highlight_id}")
def patch_highlight(highlight_id: int, payload: dict[str, Any]):
    with life.db() as c:
        row = c.execute("SELECT * FROM studio_highlight WHERE id=?", (highlight_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "Spark not found")
        existing = _serialize_highlight(row)
    # Normalize snake-case aliases before merging so a partial update can replace
    # an existing camel-case value without ambiguity.
    aliases = {"book_id": "bookId", "book_title": "bookTitle", "book_author": "bookAuthor",
               "locator_type": "locatorType", "locator_value": "locatorValue",
               "locator_label": "locatorLabel", "highlight_color": "highlightColor"}
    existing.update({aliases.get(key, key): value for key, value in payload.items()})
    from pydantic import ValidationError
    try:
        validated = HighlightInput.model_validate(existing)
    except ValidationError as exc:
        raise HTTPException(422, detail=exc.errors(include_url=False, include_context=False)) from exc
    return update_highlight(highlight_id, validated)


@router.post("/highlights/{highlight_id}/review")
def mark_highlight_reviewed(highlight_id: int, zone: ZoneInfo = Depends(life.get_zone)):
    today_iso = life.today(zone).isoformat()
    now = life.utcnow()
    with life.db() as c:
        updated = c.execute(
            """UPDATE studio_highlight
               SET review_count = review_count + 1, last_reviewed=?, updated_at=?
               WHERE id=?""",
            (today_iso, now, highlight_id),
        ).rowcount
        if not updated:
            raise HTTPException(404, "Spark not found")
        row = c.execute("SELECT * FROM studio_highlight WHERE id=?", (highlight_id,)).fetchone()
    return _serialize_highlight(row)


@router.post("/highlights/{highlight_id}/promote")
def promote_highlight_to_lab(highlight_id: int):
    now = life.utcnow()
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        hl = c.execute("SELECT * FROM studio_highlight WHERE id=?", (highlight_id,)).fetchone()
        if not hl:
            raise HTTPException(404, "Spark not found")

        existing = c.execute(
            "SELECT * FROM studio_lab_item WHERE source_highlight_id=?", (highlight_id,)
        ).fetchone()
        if existing:
            return {"item": _serialize_lab_item(existing), "created": False}

        book_title = ""
        if hl["book_id"] is not None:
            book_row = c.execute(
                "SELECT title FROM studio_book WHERE id=?", (hl["book_id"],)
            ).fetchone()
            if book_row:
                book_title = book_row["title"]

        quote = hl["quote"]
        title = f"{quote[:73].strip()}..." if len(quote) > 76 else quote
        summary = hl["note"] or quote
        domain = hl["theme"] or "Reading Spark"
        page_str = f" ({hl['page']})" if hl["page"] else ""
        notes = (
            f'Promoted from "{book_title}"{page_str}:\n“{quote}”'
            if book_title
            else f'Promoted from Reading Spark:\n“{quote}”'
        )
        lab_id = c.execute(
            """INSERT INTO studio_lab_item(
                   kind, title, summary, domain, status, next_step, target_date,
                   decision_date, review_after_days, review_notes, milestones, options,
                   criteria, chosen_option_id, confidence, verdict, pre_mortem, notes,
                   source_highlight_id, created_at, updated_at
               ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                "idea",
                _clamp(title, 200),
                _clamp(summary, 1500),
                _clamp(domain, 80),
                "active",
                "Shape into a concrete milestone or small experiment",
                "",
                "",
                None,
                "",
                "[]",
                "[]",
                "[]",
                "",
                "medium",
                "",
                "",
                _clamp(notes, 3000),
                highlight_id,
                now,
                now,
            ),
        ).lastrowid
        created_row = c.execute("SELECT * FROM studio_lab_item WHERE id=?", (lab_id,)).fetchone()
    return {"item": _serialize_lab_item(created_row), "created": True}


@router.delete("/highlights/{highlight_id}")
def delete_highlight(highlight_id: int):
    with life.db() as c:
        existing = c.execute(
            "SELECT legacy_entry_id FROM studio_highlight WHERE id=?", (highlight_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(404, "Spark not found")
        c.execute("DELETE FROM studio_highlight WHERE id=?", (highlight_id,))
        if existing["legacy_entry_id"] is not None:
            c.execute("DELETE FROM workspace_entry WHERE id=?", (existing["legacy_entry_id"],))
    return {"ok": True}


def _clean_lab_item(c: sqlite3.Connection, payload: LabItemInput) -> dict[str, Any]:
    title = _clamp(payload.title, 200)
    if not title:
        raise HTTPException(422, "Lab entry title is required")

    milestones = [
        {
            "id": _clamp(m.id, 128),
            "title": _clamp(m.title, 200),
            "date": _validate_iso_date(m.date, "milestone.date"),
            "done": bool(m.done),
            **({"period": m.period, "purpose": m.purpose, "status": m.status} if m.status is not None else {}),
        }
        for m in payload.milestones[:15]
        if _clamp(m.title, 200)
    ]
    options = [
        {
            "id": _clamp(o.id, 128),
            "name": _clamp(o.name, 160),
            "subtitle": _clamp(o.subtitle, 240),
            "costSummary": _clamp(o.costSummary, 160),
            "pros": [_clamp(p, 240) for p in o.pros if _clamp(p, 240)][:15],
            "cons": [_clamp(cn, 240) for cn in o.cons if _clamp(cn, 240)][:15],
        }
        for o in payload.options[:6]
        if _clamp(o.name, 160)
    ]
    criteria = [
        {
            "id": _clamp(cr.id, 128),
            "name": _clamp(cr.name, 160),
            "weight": max(1, min(5, int(cr.weight))),
            "scores": {
                _clamp(k, 128): max(1, min(5, int(v)))
                for k, v in cr.scores.items()
                if _clamp(k, 128)
            },
        }
        for cr in payload.criteria[:12]
        if _clamp(cr.name, 160)
    ]

    source_hl_id = payload.sourceHighlightId
    if source_hl_id is not None:
        if not c.execute("SELECT 1 FROM studio_highlight WHERE id=?", (source_hl_id,)).fetchone():
            source_hl_id = None

    return {
        "kind": payload.kind,
        "title": title,
        "summary": _clamp(payload.summary, 1500),
        "domain": _clamp(payload.domain, 80) or "General",
        "status": payload.status,
        "next_step": _clamp(payload.nextStep, 500),
        "target_date": _validate_iso_date(payload.targetDate, "targetDate"),
        "decision_date": _validate_iso_date(payload.decisionDate, "decisionDate"),
        "review_after_days": payload.reviewAfterDays,
        "review_notes": _clamp(payload.reviewNotes, 2000),
        "milestones": json.dumps(milestones),
        "options": json.dumps(options),
        "criteria": json.dumps(criteria),
        "chosen_option_id": _clamp(payload.chosenOptionId, 128),
        "confidence": payload.confidence,
        "verdict": _clamp(payload.verdict, 2000),
        "pre_mortem": _clamp(payload.preMortem, 2000),
        "notes": _clamp(payload.notes, 3000),
        "source_highlight_id": source_hl_id,
    }


@router.post("/lab")
def create_lab_item(payload: LabItemInput):
    now = life.utcnow()
    with life.db() as c:
        cleaned = _clean_lab_item(c, payload)
        item_id = c.execute(
            """INSERT INTO studio_lab_item(
                   kind, title, summary, domain, status, next_step, target_date,
                   decision_date, review_after_days, review_notes, milestones, options,
                   criteria, chosen_option_id, confidence, verdict, pre_mortem, notes,
                   source_highlight_id, created_at, updated_at
               ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                cleaned["kind"],
                cleaned["title"],
                cleaned["summary"],
                cleaned["domain"],
                cleaned["status"],
                cleaned["next_step"],
                cleaned["target_date"],
                cleaned["decision_date"],
                cleaned["review_after_days"],
                cleaned["review_notes"],
                cleaned["milestones"],
                cleaned["options"],
                cleaned["criteria"],
                cleaned["chosen_option_id"],
                cleaned["confidence"],
                cleaned["verdict"],
                cleaned["pre_mortem"],
                cleaned["notes"],
                cleaned["source_highlight_id"],
                now,
                now,
            ),
        ).lastrowid
        if cleaned["kind"] == "direction":
            import directions
            directions.ensure_direction_initialized(c, item_id)
        row = c.execute("SELECT * FROM studio_lab_item WHERE id=?", (item_id,)).fetchone()
    return _serialize_lab_item(row)


@router.put("/lab/{item_id}")
def update_lab_item(item_id: int, payload: LabItemInput):
    now = life.utcnow()
    with life.db() as c:
        import directions
        directions.ensure_direction_initialized(c, item_id)
        cleaned = _clean_lab_item(c, payload)
        updated = c.execute(
            """UPDATE studio_lab_item
               SET kind=?, title=?, summary=?, domain=?, status=?, next_step=?,
                   target_date=?, decision_date=?, review_after_days=?, review_notes=?,
                   milestones=?, options=?, criteria=?, chosen_option_id=?,
                   confidence=?, verdict=?, pre_mortem=?, notes=?, updated_at=?
               WHERE id=?""",
            (
                cleaned["kind"],
                cleaned["title"],
                cleaned["summary"],
                cleaned["domain"],
                cleaned["status"],
                cleaned["next_step"],
                cleaned["target_date"],
                cleaned["decision_date"],
                cleaned["review_after_days"],
                cleaned["review_notes"],
                cleaned["milestones"],
                cleaned["options"],
                cleaned["criteria"],
                cleaned["chosen_option_id"],
                cleaned["confidence"],
                cleaned["verdict"],
                cleaned["pre_mortem"],
                cleaned["notes"],
                now,
                item_id,
            ),
        ).rowcount
        if not updated:
            raise HTTPException(404, "Lab item not found")
        directions.sync_from_lab_item_update(c, item_id)
        row = c.execute("SELECT * FROM studio_lab_item WHERE id=?", (item_id,)).fetchone()
    return _serialize_lab_item(row)


@router.delete("/lab/{item_id}")
def delete_lab_item(item_id: int):
    with life.db() as c:
        existing = c.execute(
            "SELECT legacy_entry_id FROM studio_lab_item WHERE id=?", (item_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(404, "Lab item not found")
        c.execute("DELETE FROM studio_lab_item WHERE id=?", (item_id,))
        if existing["legacy_entry_id"] is not None:
            c.execute("DELETE FROM workspace_entry WHERE id=?", (existing["legacy_entry_id"],))
    return {"ok": True}


def _clean_person(payload: PersonInput) -> dict[str, Any]:
    name = _clamp(payload.name, 140)
    if not name:
        raise HTTPException(422, "Contact name is required")
    facts = [_clamp(f, 160) for f in payload.facts if _clamp(f, 160)][:15]
    gifts = [
        {
            "id": _clamp(g.id, 128),
            "title": _clamp(g.title, 180),
            "occasion": _clamp(g.occasion, 120),
            "status": g.status,
        }
        for g in payload.gifts[:15]
        if _clamp(g.title, 180)
    ]
    milestones = [
        {
            "id": _clamp(m.id, 128),
            "title": _clamp(m.title, 180),
            "date": _validate_iso_date(m.date, "milestone.date", required=True),
        }
        for m in payload.milestones[:15]
        if _clamp(m.title, 180)
    ]
    tasks = [
        {
            "id": _clamp(t.id, 128),
            "title": _clamp(t.title, 180),
            "recurrence": t.recurrence,
            "anchor": t.anchor,
            "dueDate": _validate_iso_date(t.dueDate, "task.dueDate") if t.dueDate else "",
            "daysBefore": max(0, min(90, int(t.daysBefore))),
            "completed": bool(t.completed),
            "completedYears": sorted({int(y) for y in t.completedYears if 2000 <= int(y) <= 2150})[-20:],
            "notes": _clamp(t.notes, 400),
        }
        for t in payload.tasks[:20]
        if _clamp(t.title, 180)
    ]
    return {
        "name": name,
        "role": _clamp(payload.role, 160),
        "company": _clamp(payload.company, 140),
        "location": _clamp(payload.location, 120),
        "circle": payload.circle,
        "cadence_days": max(1, min(3650, int(payload.cadenceDays))),
        "last_contacted": _validate_iso_date(payload.lastContacted, "lastContacted"),
        "birthday": _validate_birthday(payload.birthday),
        "how_we_met": _clamp(payload.howWeMet, 600),
        "ask_about_next": _clamp(payload.askAboutNext, 800),
        "email": _clamp(payload.email, 160),
        "facts": json.dumps(facts),
        "gifts": json.dumps(gifts),
        "milestones": json.dumps(milestones),
        "tasks": json.dumps(tasks),
    }


@router.post("/people")
def create_person(payload: PersonInput):
    cleaned = _clean_person(payload)
    now = life.utcnow()
    with life.db() as c:
        person_id = c.execute(
            """INSERT INTO studio_person(
                   name, role, company, location, circle, cadence_days, last_contacted,
                   birthday, how_we_met, ask_about_next, email, facts, gifts,
                   milestones, tasks, created_at, updated_at
               ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                cleaned["name"],
                cleaned["role"],
                cleaned["company"],
                cleaned["location"],
                cleaned["circle"],
                cleaned["cadence_days"],
                cleaned["last_contacted"],
                cleaned["birthday"],
                cleaned["how_we_met"],
                cleaned["ask_about_next"],
                cleaned["email"],
                cleaned["facts"],
                cleaned["gifts"],
                cleaned["milestones"],
                cleaned["tasks"],
                now,
                now,
            ),
        ).lastrowid
        row = c.execute("SELECT * FROM studio_person WHERE id=?", (person_id,)).fetchone()
    return _serialize_person(row)


@router.put("/people/{person_id}")
def update_person(person_id: int, payload: PersonInput):
    cleaned = _clean_person(payload)
    now = life.utcnow()
    with life.db() as c:
        updated = c.execute(
            """UPDATE studio_person
               SET name=?, role=?, company=?, location=?, circle=?, cadence_days=?,
                   last_contacted=?, birthday=?, how_we_met=?, ask_about_next=?, email=?,
                   facts=?, gifts=?, milestones=?, tasks=?, updated_at=?
               WHERE id=?""",
            (
                cleaned["name"],
                cleaned["role"],
                cleaned["company"],
                cleaned["location"],
                cleaned["circle"],
                cleaned["cadence_days"],
                cleaned["last_contacted"],
                cleaned["birthday"],
                cleaned["how_we_met"],
                cleaned["ask_about_next"],
                cleaned["email"],
                cleaned["facts"],
                cleaned["gifts"],
                cleaned["milestones"],
                cleaned["tasks"],
                now,
                person_id,
            ),
        ).rowcount
        if not updated:
            raise HTTPException(404, "Person not found")
        row = c.execute("SELECT * FROM studio_person WHERE id=?", (person_id,)).fetchone()
    return _serialize_person(row)


@router.delete("/people/{person_id}")
def delete_person(person_id: int):
    with life.db() as c:
        existing = c.execute(
            "SELECT legacy_entry_id FROM studio_person WHERE id=?", (person_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(404, "Person not found")
        c.execute("DELETE FROM studio_person WHERE id=?", (person_id,))
        if existing["legacy_entry_id"] is not None:
            c.execute("DELETE FROM workspace_entry WHERE id=?", (existing["legacy_entry_id"],))
    return {"ok": True}


@router.post("/people/{person_id}/interactions")
def log_interaction(person_id: int, payload: InteractionInput):
    inter_date = _validate_iso_date(payload.date, "date", required=True)
    summary = _clamp(payload.summary, 1200)
    if not summary:
        raise HTTPException(422, "Interaction summary is required")
    follow_up = _clamp(payload.followUp, 500)
    next_ask = _clamp(payload.nextAskAbout, 800) if payload.nextAskAbout else ""
    now = life.utcnow()

    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        person = c.execute("SELECT * FROM studio_person WHERE id=?", (person_id,)).fetchone()
        if not person:
            raise HTTPException(404, "Person not found")
        inter_id = c.execute(
            """INSERT INTO studio_interaction(person_id, date, channel, summary, follow_up, created_at)
               VALUES (?,?,?,?,?,?)""",
            (person_id, inter_date, payload.channel, summary, follow_up, now),
        ).lastrowid

        current_last = (person["last_contacted"] or "").strip()
        next_last = inter_date if (not current_last or inter_date > current_last) else current_last
        updated_ask = next_ask if next_ask else person["ask_about_next"]
        c.execute(
            "UPDATE studio_person SET last_contacted=?, ask_about_next=?, updated_at=? WHERE id=?",
            (next_last, updated_ask, now, person_id),
        )
        inter_row = c.execute(
            "SELECT * FROM studio_interaction WHERE id=?", (inter_id,)
        ).fetchone()
        person_row = c.execute("SELECT * FROM studio_person WHERE id=?", (person_id,)).fetchone()
    return {
        "interaction": _serialize_interaction(inter_row),
        "person": _serialize_person(person_row),
    }


@router.delete("/interactions/{interaction_id}")
def delete_interaction(interaction_id: int):
    with life.db() as c:
        if not c.execute("DELETE FROM studio_interaction WHERE id=?", (interaction_id,)).rowcount:
            raise HTTPException(404, "Interaction not found")
    return {"ok": True}


def _clean_event(c: sqlite3.Connection, payload: PeopleEventInput) -> dict[str, Any]:
    title = _clamp(payload.title, 180)
    if not title:
        raise HTTPException(422, "Event title is required")
    ev_date = _validate_iso_date(payload.date, "date", required=True)
    ev_time = _validate_time(payload.time)
    person_id = payload.personId
    if person_id is not None:
        if not c.execute("SELECT 1 FROM studio_person WHERE id=?", (person_id,)).fetchone():
            raise HTTPException(404, "Linked person not found")
    return {
        "title": title,
        "date": ev_date,
        "time": ev_time,
        "kind": payload.kind,
        "person_id": person_id,
        "recurring_yearly": 1 if payload.recurringYearly else 0,
        "notes": _clamp(payload.notes, 600),
    }


@router.post("/events")
def create_event(payload: PeopleEventInput):
    now = life.utcnow()
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        cleaned = _clean_event(c, payload)
        ev_id = c.execute(
            """INSERT INTO studio_people_event(
                   title, date, time, kind, person_id, recurring_yearly, notes,
                   created_at, updated_at
               ) VALUES (?,?,?,?,?,?,?,?,?)""",
            (
                cleaned["title"],
                cleaned["date"],
                cleaned["time"],
                cleaned["kind"],
                cleaned["person_id"],
                cleaned["recurring_yearly"],
                cleaned["notes"],
                now,
                now,
            ),
        ).lastrowid

        updated_person = None
        if cleaned["kind"] == "birthday" and cleaned["person_id"] is not None:
            p = c.execute(
                "SELECT * FROM studio_person WHERE id=?", (cleaned["person_id"],)
            ).fetchone()
            if p and not (p["birthday"] or "").strip():
                c.execute(
                    "UPDATE studio_person SET birthday=?, updated_at=? WHERE id=?",
                    (cleaned["date"][5:10], now, cleaned["person_id"]),
                )
                updated_person = _serialize_person(
                    c.execute(
                        "SELECT * FROM studio_person WHERE id=?", (cleaned["person_id"],)
                    ).fetchone()
                )

        ev_row = c.execute("SELECT * FROM studio_people_event WHERE id=?", (ev_id,)).fetchone()
    return {"event": _serialize_event(ev_row), "person": updated_person}


@router.put("/events/{event_id}")
def update_event(event_id: int, payload: PeopleEventInput):
    now = life.utcnow()
    with life.db() as c:
        cleaned = _clean_event(c, payload)
        updated = c.execute(
            """UPDATE studio_people_event
               SET title=?, date=?, time=?, kind=?, person_id=?,
                   recurring_yearly=?, notes=?, updated_at=?
               WHERE id=?""",
            (
                cleaned["title"],
                cleaned["date"],
                cleaned["time"],
                cleaned["kind"],
                cleaned["person_id"],
                cleaned["recurring_yearly"],
                cleaned["notes"],
                now,
                event_id,
            ),
        ).rowcount
        if not updated:
            raise HTTPException(404, "Event not found")
        ev_row = c.execute("SELECT * FROM studio_people_event WHERE id=?", (event_id,)).fetchone()
    return {"event": _serialize_event(ev_row), "person": None}


@router.delete("/events/{event_id}")
def delete_event(event_id: int):
    with life.db() as c:
        if not c.execute("DELETE FROM studio_people_event WHERE id=?", (event_id,)).rowcount:
            raise HTTPException(404, "Event not found")
    return {"ok": True}
