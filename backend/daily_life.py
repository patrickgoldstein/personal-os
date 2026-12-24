"""Local daily rhythm and meditation records. No AI or external services."""
from __future__ import annotations

import logging
import sqlite3
import threading
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/life")

DEFAULT_TZ = "America/New_York"
DOMAINS = ("meditation", "learning", "coursework", "dojo", "fitness")
DEFAULTS = [
    ("meditation", "Meditation"),
    ("learning", "Continuous Learning"),
    ("coursework", "Coursework"),
    ("dojo", "Practice Dojo"),
    ("fitness", "Fitness"),
]

_INIT_LOCK = threading.Lock()
_INITIALIZED_PATHS: set[Path] = set()

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS admin_item(
 id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
 parent INTEGER REFERENCES admin_item(id) ON DELETE CASCADE,
 title TEXT NOT NULL, fields TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_activity(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 event INTEGER NOT NULL REFERENCES admin_item(id) ON DELETE CASCADE,
 day TEXT NOT NULL, note TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_order ON admin_activity(event,day,id);
CREATE TABLE IF NOT EXISTS admin_file(
 id INTEGER PRIMARY KEY AUTOINCREMENT, target INTEGER NOT NULL REFERENCES admin_item(id) ON DELETE CASCADE,
 label TEXT NOT NULL, filename TEXT NOT NULL, digest TEXT NOT NULL, content BLOB NOT NULL,
 UNIQUE(target,digest)
);
CREATE TABLE IF NOT EXISTS workspace_entry(
 id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, fields TEXT NOT NULL,
 source INTEGER UNIQUE REFERENCES workspace_entry(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS routine(
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    domain TEXT UNIQUE,
    position INTEGER NOT NULL,
    weekdays TEXT NOT NULL DEFAULT '0123456',
    enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS daily_item(
    day TEXT NOT NULL,
    routine_id INTEGER NOT NULL REFERENCES routine(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    domain TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    position INTEGER NOT NULL,
    PRIMARY KEY(day, routine_id)
);
CREATE TABLE IF NOT EXISTS day_snapshot(
    day TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS reflection(
    day TEXT PRIMARY KEY,
    text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meditation(
    id INTEGER PRIMARY KEY,
    day TEXT NOT NULL,
    seconds INTEGER NOT NULL,
    technique TEXT NOT NULL,
    notes TEXT NOT NULL,
    tags TEXT NOT NULL,
    before INTEGER,
    after INTEGER,
    created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mindfulness_resource(
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    kind TEXT NOT NULL,
    notes TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activity_event(
    event_key TEXT PRIMARY KEY,
    domain TEXT NOT NULL,
    day TEXT NOT NULL,
    created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS setup(
    key TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS garmin_daily_recovery(
    day TEXT PRIMARY KEY,
    sleep_seconds INTEGER, sleep_score INTEGER,
    sleep_deep_sec INTEGER, sleep_light_sec INTEGER, sleep_rem_sec INTEGER, sleep_awake_sec INTEGER,
    sleep_start_iso TEXT, sleep_end_iso TEXT,
    body_battery_wake INTEGER, body_battery_high INTEGER, body_battery_low INTEGER,
    body_battery_charged INTEGER, body_battery_drained INTEGER,
    resting_hr INTEGER, hrv_overnight_ms REAL, hrv_status TEXT, stress_avg INTEGER,
    source TEXT NOT NULL DEFAULT 'garmin' CHECK(source IN ('garmin','manual')),
    raw_summary_json TEXT, synced_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS garmin_sync_state(
    id INTEGER PRIMARY KEY CHECK(id=1), connected INTEGER NOT NULL DEFAULT 0,
    display_name TEXT, last_sync_at TEXT, last_sync_status TEXT, last_sync_error TEXT,
    auto_sync_enabled INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO garmin_sync_state(id) VALUES(1);
"""


def resolve_zone(tz: str | None = None) -> ZoneInfo:
    """Safely resolve an IANA timezone name, falling back to DEFAULT_TZ."""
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


def today(zone: ZoneInfo | None = None) -> date:
    return datetime.now(zone or resolve_zone()).date()


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


def database() -> Path:
    import app

    return Path(app.DB).with_name("daily-life.sqlite")


def init_db(db_path: Path | None = None) -> Path:
    """Create tables, enable WAL & foreign keys, and seed defaults once per DB path."""
    target = (db_path or database()).resolve()
    with _INIT_LOCK:
        target.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(target, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA busy_timeout=5000")
            conn.executescript(SCHEMA_SQL)
            import studio_tabs
            import directions
            import book_files
            import resources
            import weekly_review

            conn.executescript(studio_tabs.STUDIO_SCHEMA_SQL)
            conn.executescript(book_files.BOOK_FILES_SCHEMA_SQL)
            conn.executescript(resources.RESOURCES_SCHEMA_SQL)
            conn.executescript(weekly_review.SCHEMA_SQL)
            conn.execute("BEGIN IMMEDIATE")
            if not conn.execute("SELECT 1 FROM setup WHERE key='defaults-v1'").fetchone():
                conn.executemany(
                    "INSERT OR IGNORE INTO routine(domain,title,position) VALUES(?,?,?)",
                    [(d, t, i) for i, (d, t) in enumerate(DEFAULTS)],
                )
                conn.execute("INSERT INTO setup VALUES('defaults-v1')")
                conn.execute("INSERT OR IGNORE INTO setup VALUES('fitness-default-v1')")
            if not conn.execute("SELECT 1 FROM setup WHERE key='fitness-default-v1'").fetchone():
                next_pos = conn.execute(
                    "SELECT coalesce(max(position), -1) + 1 FROM routine"
                ).fetchone()[0]
                conn.execute(
                    "INSERT OR IGNORE INTO routine(domain,title,position) VALUES(?,?,?)",
                    ("fitness", "Fitness", next_pos),
                )
                conn.execute("INSERT INTO setup VALUES('fitness-default-v1')")
            studio_tabs.run_migrations(conn)
            directions.run_migrations(conn)
            resources.run_migrations(conn)
            conn.commit()
        finally:
            conn.close()
        _INITIALIZED_PATHS.add(target)
    return target


def _ensure_initialized(target: Path) -> None:
    if target not in _INITIALIZED_PATHS or not target.exists():
        init_db(target)


@contextmanager
def db():
    """Per-request SQLite connection (runs zero DDL/migrations after path init)."""
    path = database().resolve()
    _ensure_initialized(path)
    conn = sqlite3.connect(path, timeout=10)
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


def ensure_day(c: sqlite3.Connection, day: date) -> None:
    if c.execute("INSERT OR IGNORE INTO day_snapshot VALUES(?)", (day.isoformat(),)).rowcount:
        c.execute(
            """INSERT INTO daily_item(day,routine_id,title,domain,position)
               SELECT ?,id,title,domain,position FROM routine
               WHERE enabled=1 AND instr(weekdays,?)>0""",
            (day.isoformat(), str(day.weekday())),
        )


def record(c: sqlite3.Connection, domain: str, key: str, day: date) -> None:
    ensure_day(c, day)
    if c.execute(
        "INSERT OR IGNORE INTO activity_event VALUES(?,?,?,?)",
        (key, domain, day.isoformat(), utcnow()),
    ).rowcount:
        # Explicit skip remains respected until owner changes it.
        c.execute(
            "UPDATE daily_item SET status='done' WHERE day=? AND domain=? AND status='pending'",
            (day.isoformat(), domain),
        )


def signal(domain: str, key: str, tz: str | None = None) -> None:
    """Best-effort cross-domain notification after the domain transaction commits."""
    zone = resolve_zone(tz)
    try:
        with db() as c:
            c.execute("BEGIN IMMEDIATE")
            record(c, domain, key, today(zone))
    except sqlite3.Error:
        # Domain activity is still saved; manual checkoff remains available.
        logging.getLogger(__name__).exception("Daily routine notification failed")


def snapshot(c: sqlite3.Connection, day: date, zone: ZoneInfo | None = None) -> dict[str, Any]:
    ensure_day(c, day)
    key = day.isoformat()
    row = c.execute("SELECT text FROM reflection WHERE day=?", (key,)).fetchone()
    return {
        "day": key,
        "timezone": str(zone or resolve_zone()),
        "items": [
            dict(r)
            for r in c.execute(
                "SELECT * FROM daily_item WHERE day=? ORDER BY position,routine_id", (key,)
            )
        ],
        "reflection": row[0] if row else "",
    }


def _meditation_stats(entries: list[dict[str, Any]], now: date) -> dict[str, Any]:
    days = {date.fromisoformat(r["day"]) for r in entries}
    end = now if now in days else now - timedelta(days=1)
    streak = 0
    while end in days:
        streak += 1
        end -= timedelta(days=1)
    longest = run = 0
    previous: date | None = None
    for day in sorted(days):
        run = run + 1 if previous and day == previous + timedelta(days=1) else 1
        longest = max(longest, run)
        previous = day
    month = [r for r in entries if r["day"][:7] == now.isoformat()[:7]]
    calendar = []
    for i in range(27, -1, -1):
        day_str = (now - timedelta(days=i)).isoformat()
        calendar.append(
            {
                "day": day_str,
                "seconds": sum(r["seconds"] for r in entries if r["day"] == day_str),
            }
        )
    return {
        "today": now.isoformat(),
        "entries": entries,
        "streak": streak,
        "longest": longest,
        "month_sessions": len(month),
        "month_seconds": sum(r["seconds"] for r in month),
        "calendar": calendar,
    }


def _academic_summaries() -> tuple[dict[str, Any], dict[str, Any]]:
    default_coursework = {
        "open_review_tasks": 0,
        "open_p0_tasks": 0,
        "active_course_id": None,
        "active_course_name": None,
        "active_module_id": None,
        "active_module_name": None,
        "active_section_id": None,
    }
    default_dojo = {
        "due_count": 0,
        "overdue_count": 0,
        "next_exam_title": None,
        "next_exam_days": None,
        "micro_spar_course_id": None,
        "micro_spar_module_ids": [],
        "micro_spar_quota": 0,
    }
    try:
        import app
        import command_center
        import db as db_store

        acad_path = Path(app.DB)
        if not acad_path.exists():
            return default_coursework, default_dojo
        with db_store.connect(acad_path) as ac:
            cc = command_center.build_command_center(ac)
    except Exception:
        logging.getLogger(__name__).debug("Academic summary unavailable", exc_info=True)
        return default_coursework, default_dojo

    review_tasks = cc.get("review_tasks") or {}
    open_tasks = review_tasks.get("items") or []
    resume = cc.get("resume")
    pipeline_mods = (cc.get("dojo_gate_pipeline") or {}).get("modules") or []

    active_course_id = None
    active_course_name = None
    active_module_id = None
    active_module_name = None
    active_section_id = None

    if open_tasks:
        top = open_tasks[0]
        active_course_id = top.get("course_id")
        active_course_name = top.get("course_name")
        active_module_id = top.get("module_id")
        active_module_name = top.get("module_name")
        active_section_id = top.get("guide_section_id")
    elif resume:
        active_course_id = resume.get("course_id")
        active_course_name = resume.get("course_name")
        active_module_id = resume.get("module_id")
        active_module_name = resume.get("module_name")
        active_section_id = resume.get("first_section_id")
    elif pipeline_mods:
        target_mod = next(
            (m for m in pipeline_mods if m.get("gate_status") != "dojo_verified"),
            pipeline_mods[0],
        )
        active_course_id = target_mod.get("course_id")
        active_course_name = target_mod.get("course_name")
        active_module_id = target_mod.get("module_id")
        active_module_name = target_mod.get("module_name")
        active_section_id = target_mod.get("first_section_id")

    elif cc["current_courses"]:
        newest = cc["current_courses"][0]
        active_course_id = newest["id"]
        active_course_name = newest["name"]

    coursework = {
        "open_review_tasks": int(review_tasks.get("open_count") or 0),
        "open_p0_tasks": int(review_tasks.get("open_p0_count") or 0),
        "active_course_id": active_course_id,
        "active_course_name": active_course_name,
        "active_module_id": active_module_id,
        "active_module_name": active_module_name,
        "active_section_id": active_section_id,
    }

    fsrs_reviews = cc.get("fsrs_reviews") or {}
    upcoming_exams = cc.get("upcoming_exams") or []
    next_exam = upcoming_exams[0] if upcoming_exams else None
    ms = fsrs_reviews.get("micro_spar_target")
    dojo = {
        "due_count": int(fsrs_reviews.get("due_items_count") or 0),
        "overdue_count": int(fsrs_reviews.get("overdue_items_count") or 0),
        "next_exam_title": next_exam.get("title") if next_exam else None,
        "next_exam_days": int(next_exam["days_remaining"]) if next_exam else None,
        "micro_spar_course_id": ms.get("course_id") if ms else None,
        "micro_spar_module_ids": list(ms.get("module_ids") or []) if ms else [],
        "micro_spar_quota": int(ms.get("recommended_quota") or 0) if ms else 0,
    }
    return coursework, dojo


@router.get("/today")
def get_today(zone: ZoneInfo = Depends(get_zone)):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        return snapshot(c, today(zone), zone)


@router.get("/today-summary")
def get_today_summary(zone: ZoneInfo = Depends(get_zone)):
    """Unified Today snapshot + live 1-line domain summaries + 7-day rhythm strip."""
    now_day = today(zone)
    import garmin_recovery
    garmin_recovery.maybe_auto_sync(zone)
    try:
        import fitness

        fitness_summary = fitness.today_summary(zone=zone)
    except Exception:
        logging.getLogger(__name__).debug("Fitness summary unavailable", exc_info=True)
        fitness_summary = {
            "sessions_this_week": 0,
            "active_days_this_week": 0,
            "run_miles_this_week": None,
            "strength_sessions_this_week": 0,
            "logged_today": False,
            "last_workout_title": None,
            "last_workout_date": None,
            "next_race_title": None,
            "next_race_days": None,
            "weekly_run_miles_target": None,
            "weekly_strength_sessions_target": None,
        }

    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        ensure_day(c, now_day)
        if fitness_summary.get("logged_today"):
            record(c, "fitness", f"fitness:{now_day.isoformat()}", now_day)
        snap = snapshot(c, now_day, zone)
        med_entries = [
            dict(r) for r in c.execute("SELECT * FROM meditation ORDER BY day DESC, id DESC")
        ]
        import directions

        direction_reviews = directions.direction_review_reminders(c, now_day)
        recovery_row = c.execute('SELECT * FROM garmin_daily_recovery WHERE day BETWEEN ? AND ? ORDER BY day DESC LIMIT 1', ((now_day - timedelta(days=1)).isoformat(), now_day.isoformat())).fetchone()
        seven_days = [(now_day - timedelta(days=offset)).isoformat() for offset in range(6, -1, -1)]
        placeholders = ",".join("?" for _ in seven_days)
        rows_by_day = {
            r["day"]: dict(r)
            for r in c.execute(
                f"""SELECT s.day,
                           count(i.routine_id) AS total,
                           coalesce(sum(i.status='done'), 0) AS done,
                           coalesce(sum(i.status='skipped'), 0) AS skipped
                    FROM day_snapshot s
                    LEFT JOIN daily_item i ON i.day=s.day
                    WHERE s.day IN ({placeholders})
                    GROUP BY s.day""",
                seven_days,
            )
        }

    med_stats = _meditation_stats(med_entries, now_day)
    last_seconds = int(med_entries[0]["seconds"]) if med_entries else 0
    suggested_minutes = max(5, round(last_seconds / 60)) if last_seconds > 0 else 15
    meditation_summary = {
        "streak": med_stats["streak"],
        "month_sessions": med_stats["month_sessions"],
        "last_seconds": last_seconds,
        "suggested_minutes": suggested_minutes,
    }

    coursework_summary, dojo_summary = _academic_summaries()

    try:
        import continuous_learning

        learning_summary = continuous_learning.today_summary(zone=zone)
    except Exception:
        logging.getLogger(__name__).debug("Continuous learning summary unavailable", exc_info=True)
        learning_summary = {
            "active_path_id": None,
            "active_path_title": None,
            "next_task_id": None,
            "next_task_title": None,
            "next_task_kind": None,
            "playback_seconds": 0,
            "resume": "",
            "today_minutes": 0,
            "daily_minutes": 60,
        }

    recent_days = [
        {
            "day": d,
            "done": int(rows_by_day[d]["done"]) if d in rows_by_day else 0,
            "total": int(rows_by_day[d]["total"]) if d in rows_by_day else 0,
            "skipped": int(rows_by_day[d]["skipped"]) if d in rows_by_day else 0,
        }
        for d in seven_days
    ]

    return {
        **snap,
        "meditation": meditation_summary,
        "coursework": coursework_summary,
        "dojo": dojo_summary,
        "learning": learning_summary,
        "fitness": fitness_summary,
        "recovery": dict(recovery_row) if recovery_row else None,
        "direction_reviews": direction_reviews,
        "recent_days": recent_days,
    }


class StatusInput(BaseModel):
    day: date
    status: Literal["pending", "done", "skipped"]


@router.put("/today/{rid}")
def status(rid: int, x: StatusInput, zone: ZoneInfo = Depends(get_zone)):
    if x.day != today(zone):
        raise HTTPException(409, "The day has changed; refresh Today")
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        ensure_day(c, x.day)
        if not c.execute(
            "UPDATE daily_item SET status=? WHERE day=? AND routine_id=?",
            (x.status, x.day.isoformat(), rid),
        ).rowcount:
            raise HTTPException(404, "Routine not scheduled today")
        return snapshot(c, x.day, zone)


class Reflection(BaseModel):
    day: date
    text: str = Field(max_length=10000)


@router.put("/reflection")
def save_reflection(x: Reflection, zone: ZoneInfo = Depends(get_zone)):
    if x.day != today(zone):
        raise HTTPException(409, "The day has changed; refresh Today")
    with db() as c:
        c.execute(
            "INSERT INTO reflection VALUES(?,?) ON CONFLICT(day) DO UPDATE SET text=excluded.text",
            (x.day.isoformat(), x.text),
        )
        return {"ok": True}


@router.get("/history")
def history():
    with db() as c:
        return [
            dict(r)
            for r in c.execute(
                """SELECT s.day, count(i.routine_id) total,
                          coalesce(sum(i.status='done'),0) done,
                          coalesce(sum(i.status='skipped'),0) skipped,
                          coalesce(r.text,'') reflection
                   FROM day_snapshot s
                   LEFT JOIN daily_item i ON i.day=s.day
                   LEFT JOIN reflection r ON r.day=s.day
                   GROUP BY s.day ORDER BY s.day DESC LIMIT 90"""
            )
        ]


class RoutineInput(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    weekdays: list[int] = Field(default_factory=lambda: list(range(7)), max_length=7)
    enabled: bool = True


def validate_routine(x: RoutineInput) -> str:
    if not x.title.strip() or any(d not in range(7) for d in x.weekdays):
        raise HTTPException(400, "Provide a title and valid weekdays")
    return "".join(map(str, sorted(set(x.weekdays))))


@router.get("/routines")
def routines():
    with db() as c:
        return [dict(r) for r in c.execute("SELECT * FROM routine ORDER BY position,id")]


@router.post("/routines")
def add_routine(x: RoutineInput):
    days = validate_routine(x)
    with db() as c:
        pos = c.execute("SELECT coalesce(max(position),-1)+1 FROM routine").fetchone()[0]
        return {
            "id": c.execute(
                "INSERT INTO routine(title,weekdays,enabled,position) VALUES(?,?,?,?)",
                (x.title.strip(), days, int(x.enabled), pos),
            ).lastrowid
        }


@router.put("/routines/{rid}")
def update_routine(rid: int, x: RoutineInput):
    days = validate_routine(x)
    with db() as c:
        if not c.execute(
            "UPDATE routine SET title=?,weekdays=?,enabled=? WHERE id=?",
            (x.title.strip(), days, int(x.enabled), rid),
        ).rowcount:
            raise HTTPException(404, "Routine not found")
        return {"ok": True}


@router.delete("/routines/{rid}")
def delete_routine(rid: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute("SELECT id, domain FROM routine WHERE id=?", (rid,)).fetchone()
        if not row:
            raise HTTPException(404, "Routine not found")
        if row["domain"] is not None:
            raise HTTPException(
                400, "Built-in domain routines cannot be deleted; disable them instead"
            )
        c.execute("DELETE FROM daily_item WHERE routine_id=?", (rid,))
        c.execute("DELETE FROM routine WHERE id=?", (rid,))
        return {"ok": True}


class Order(BaseModel):
    ids: list[int] = Field(max_length=500)


@router.put("/routine-order")
def order(x: Order):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        ids = {r[0] for r in c.execute("SELECT id FROM routine")}
        if len(x.ids) != len(ids) or set(x.ids) != ids:
            raise HTTPException(400, "Include every routine exactly once")
        c.executemany(
            "UPDATE routine SET position=? WHERE id=?",
            [(i, rid) for i, rid in enumerate(x.ids)],
        )
        return {"ok": True}


class SessionInput(BaseModel):
    day: date
    seconds: int = Field(ge=1, le=86400)
    technique: str = Field(default="Breath awareness", max_length=120)
    notes: str = Field(default="", max_length=20000)
    tags: str = Field(default="", max_length=1000)
    before: int | None = Field(default=None, ge=1, le=5)
    after: int | None = Field(default=None, ge=1, le=5)


class SessionPatch(BaseModel):
    day: date | None = None
    seconds: int | None = Field(default=None, ge=1, le=86400)
    technique: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=20000)
    tags: str | None = Field(default=None, max_length=1000)
    before: int | None = Field(default=None, ge=1, le=5)
    after: int | None = Field(default=None, ge=1, le=5)


@router.post("/meditation")
def add_session(x: SessionInput, zone: ZoneInfo = Depends(get_zone)):
    now_day = today(zone)
    if x.day > now_day:
        raise HTTPException(400, "Session date cannot be in the future")
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        ident = c.execute(
            """INSERT INTO meditation(day,seconds,technique,notes,tags,before,after,created)
               VALUES(?,?,?,?,?,?,?,?)""",
            (
                x.day.isoformat(),
                x.seconds,
                x.technique.strip() or "Breath awareness",
                x.notes,
                x.tags,
                x.before,
                x.after,
                utcnow(),
            ),
        ).lastrowid
        if x.day == now_day:
            record(c, "meditation", f"meditation:{ident}", x.day)
        return {"id": ident}


@router.get("/meditation")
def meditation(zone: ZoneInfo = Depends(get_zone)):
    with db() as c:
        entries = [
            dict(r) for r in c.execute("SELECT * FROM meditation ORDER BY day DESC,id DESC")
        ]
    stats = _meditation_stats(entries, today(zone))
    stats["timezone"] = str(zone)
    return stats


@router.patch("/meditation/{mid}")
def patch_session(mid: int, x: SessionPatch, zone: ZoneInfo = Depends(get_zone)):
    fields = x.model_fields_set
    now_day = today(zone)
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        existing = c.execute("SELECT * FROM meditation WHERE id=?", (mid,)).fetchone()
        if not existing:
            raise HTTPException(404, "Meditation session not found")
        updates: list[str] = []
        values: list[Any] = []
        if "day" in fields:
            if x.day is None:
                raise HTTPException(400, "Session date cannot be null")
            if x.day > now_day:
                raise HTTPException(400, "Session date cannot be in the future")
            updates.append("day=?")
            values.append(x.day.isoformat())
        if "seconds" in fields:
            if x.seconds is None:
                raise HTTPException(400, "Duration cannot be null")
            updates.append("seconds=?")
            values.append(x.seconds)
        if "technique" in fields:
            if x.technique is None or not x.technique.strip():
                raise HTTPException(400, "Technique cannot be blank")
            updates.append("technique=?")
            values.append(x.technique.strip())
        if "notes" in fields:
            updates.append("notes=?")
            values.append(x.notes or "")
        if "tags" in fields:
            updates.append("tags=?")
            values.append(x.tags or "")
        if "before" in fields:
            updates.append("before=?")
            values.append(x.before)
        if "after" in fields:
            updates.append("after=?")
            values.append(x.after)
        if updates:
            values.append(mid)
            c.execute(f"UPDATE meditation SET {', '.join(updates)} WHERE id=?", tuple(values))
        return dict(c.execute("SELECT * FROM meditation WHERE id=?", (mid,)).fetchone())


@router.delete("/meditation/{mid}")
def delete_session(mid: int):
    with db() as c:
        if not c.execute("DELETE FROM meditation WHERE id=?", (mid,)).rowcount:
            raise HTTPException(404, "Meditation session not found")
        return {"ok": True}


class Resource(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    url: str = Field(default="", max_length=2000)
    kind: Literal["Book", "Article", "Audio", "Video", "Other"] = "Book"
    notes: str = Field(default="", max_length=8000)


class ResourcePatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    url: str | None = Field(default=None, max_length=2000)
    kind: Literal["Book", "Article", "Audio", "Video", "Other"] | None = None
    notes: str | None = Field(default=None, max_length=8000)


def _validate_resource_url(url: str) -> None:
    if not url:
        return
    u = urlparse(url)
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
        raise HTTPException(400, "Provide a valid HTTP(S) link")


@router.get("/mindfulness-resources")
def resources():
    with db() as c:
        return [
            dict(r) for r in c.execute("SELECT * FROM mindfulness_resource ORDER BY id DESC")
        ]


@router.post("/mindfulness-resources")
def add_resource(x: Resource):
    if not x.title.strip():
        raise HTTPException(400, "Provide a title and a valid HTTP(S) link")
    _validate_resource_url(x.url)
    with db() as c:
        return {
            "id": c.execute(
                "INSERT INTO mindfulness_resource(title,url,kind,notes) VALUES(?,?,?,?)",
                (x.title.strip(), x.url, x.kind, x.notes),
            ).lastrowid
        }


@router.patch("/mindfulness-resources/{rid}")
def patch_resource(rid: int, x: ResourcePatch):
    fields = x.model_fields_set
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        existing = c.execute(
            "SELECT * FROM mindfulness_resource WHERE id=?", (rid,)
        ).fetchone()
        if not existing:
            raise HTTPException(404, "Resource not found")
        updates: list[str] = []
        values: list[Any] = []
        if "title" in fields:
            if x.title is None or not x.title.strip():
                raise HTTPException(400, "Title cannot be blank")
            updates.append("title=?")
            values.append(x.title.strip())
        if "url" in fields:
            cleaned_url = x.url or ""
            _validate_resource_url(cleaned_url)
            updates.append("url=?")
            values.append(cleaned_url)
        if "kind" in fields:
            if x.kind is None:
                raise HTTPException(400, "Kind cannot be null")
            updates.append("kind=?")
            values.append(x.kind)
        if "notes" in fields:
            updates.append("notes=?")
            values.append(x.notes or "")
        if updates:
            values.append(rid)
            c.execute(
                f"UPDATE mindfulness_resource SET {', '.join(updates)} WHERE id=?",
                tuple(values),
            )
        return dict(
            c.execute("SELECT * FROM mindfulness_resource WHERE id=?", (rid,)).fetchone()
        )


@router.delete("/mindfulness-resources/{rid}")
def delete_resource(rid: int):
    with db() as c:
        if not c.execute("DELETE FROM mindfulness_resource WHERE id=?", (rid,)).rowcount:
            raise HTTPException(404, "Resource not found")
        return {"ok": True}
