"""Independent self-study paths, saved locally beside the academic database."""
from __future__ import annotations

import re
import sqlite3
import threading
import unicodedata
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

import ai_gateway
import book_files
import daily_life

router = APIRouter(prefix="/api/learning")

_INIT_LOCK = threading.Lock()
_INITIALIZED_PATHS: set[Path] = set()

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS learning_path(
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    goal TEXT NOT NULL,
    daily_minutes INTEGER NOT NULL DEFAULT 60,
    seed_key TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS task(
    id INTEGER PRIMARY KEY,
    path_id INTEGER NOT NULL REFERENCES learning_path(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    kind TEXT NOT NULL,
    estimate INTEGER NOT NULL,
    position INTEGER NOT NULL,
    optional INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0,
    resume TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    playback_seconds INTEGER NOT NULL DEFAULT 0,
    linked_book_id TEXT,
    book_link_suppressed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dependency(
    task_id INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
    requires_id INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
    PRIMARY KEY(task_id, requires_id)
);
CREATE TABLE IF NOT EXISTS study_log(
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
    minutes INTEGER NOT NULL,
    created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_note(
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
    seconds INTEGER,
    text TEXT NOT NULL,
    created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_note_task_idx ON task_note(task_id, seconds, id);
CREATE TABLE IF NOT EXISTS setup(
    key TEXT PRIMARY KEY
);
"""

# Recovered sequence, with newly estimated study budgets (not measured runtime).
SEED = [
    ("Micrograd — neural networks and backpropagation", "https://www.youtube.com/watch?v=VMj-3S1tku0", "Video", 205, False, []),
    ("Makemore — language modeling and tensors", "https://www.youtube.com/watch?v=PaCmpygFfXo", "Video", 175, False, [0]),
    ("Makemore Part 2 — MLP", "https://youtu.be/TCH_1BHY58I", "Video", 115, False, [1]),
    ("Makemore Part 3 — activations, gradients and BatchNorm", "https://youtu.be/P6sfmUTpUmc", "Video", 175, False, [2]),
    ("Makemore Part 4 — Backprop Ninja", "https://youtu.be/q8SA3rM6ckI", "Video", 175, True, [3]),
    ("Makemore Part 5 — WaveNet", "https://youtu.be/t3YJ5hKiMQ0", "Video", 85, False, [3]),
    ("Build GPT from scratch", "https://www.youtube.com/watch?v=kCc8FmEb1nY", "Video", 180, False, [5]),
    ("Build the GPT Tokenizer", "https://www.youtube.com/watch?v=zduSFxRajkE", "Video", 195, False, [6]),
    ("Let's reproduce GPT-2 (124M)", "https://www.youtube.com/watch?v=l8pRSuU81PU", "Video", 360, False, [7]),
    ("The Ultra-Scale Playbook — selected overview", "https://huggingface.co/spaces/nanotron/ultrascale-playbook", "Article", 120, False, [8]),
    ("Build a Large Language Model (From Scratch)", "https://www.manning.com/books/build-a-large-language-model-from-scratch", "Book", 900, True, [7]),
    ("Hands-On Large Language Models", "https://www.llm-book.com/", "Book", 720, True, [7]),
    ("Understanding Deep Learning", "https://mitpress.mit.edu/9780262048644/understanding-deep-learning/", "Book", 900, True, []),
    ("Deep Learning with PyTorch, Second Edition", "https://www.manning.com/books/deep-learning-with-pytorch-second-edition", "Book", 900, True, []),
]


# App sets the location dynamically; tests can point at a temporary directory.
def database() -> Path:
    import app

    return Path(app.DB).with_name("continuous-learning.sqlite")


def _seed_if_needed(c: sqlite3.Connection) -> None:
    if c.execute("SELECT 1 FROM setup WHERE key='ai-foundations-v1'").fetchone():
        return
    if c.execute("SELECT id FROM learning_path WHERE seed_key='ai-foundations-v1'").fetchone():
        c.execute("INSERT OR IGNORE INTO setup VALUES('ai-foundations-v1')")
        return
    pid = c.execute(
        "INSERT INTO learning_path(title,goal,daily_minutes,seed_key) VALUES(?,?,?,?)",
        (
            "AI foundations & language models",
            "Build neural networks from scratch, then understand GPT training and infrastructure. Core sequence first; optional books are a longer-term reading shelf.",
            60,
            "ai-foundations-v1",
        ),
    ).lastrowid
    ids: list[int] = []
    for position, (title, url, kind, estimate, optional, deps) in enumerate(SEED):
        tid = c.execute(
            "INSERT INTO task(path_id,title,url,kind,estimate,position,optional) VALUES(?,?,?,?,?,?,?)",
            (pid, title, url, kind, estimate, position, int(optional)),
        ).lastrowid
        for dep in deps:
            c.execute("INSERT INTO dependency VALUES(?,?)", (tid, ids[dep]))
        ids.append(tid)
    c.execute("INSERT INTO setup VALUES('ai-foundations-v1')")


def init_db(db_path: Path | None = None, *, seed_defaults: bool = True) -> Path:
    """Create tables, enable WAL & foreign keys, run additive migrations, and seed once."""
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
            conn.execute("BEGIN IMMEDIATE")
            existing_cols = {r[1] for r in conn.execute("PRAGMA table_info(task)")}
            if "playback_seconds" not in existing_cols:
                conn.execute("ALTER TABLE task ADD COLUMN playback_seconds INTEGER NOT NULL DEFAULT 0")
            if "linked_book_id" not in existing_cols:
                conn.execute("ALTER TABLE task ADD COLUMN linked_book_id TEXT")
            if "book_link_suppressed" not in existing_cols:
                conn.execute(
                    "ALTER TABLE task ADD COLUMN book_link_suppressed INTEGER NOT NULL DEFAULT 0"
                )
            if seed_defaults:
                _seed_if_needed(conn)
            conn.commit()
        finally:
            conn.close()
        _INITIALIZED_PATHS.add(target)
    return target


def _ensure_initialized(target: Path) -> None:
    if target not in _INITIALIZED_PATHS or not target.exists():
        import demo_mode
        init_db(target, seed_defaults=demo_mode.read_mode() is None)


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


def _log_is_on_day(created: str | None, target_day: str, zone: ZoneInfo) -> bool:
    if not created:
        return False
    text = created.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return text[:10] == target_day
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(zone).date().isoformat() == target_day


def require_path(c: sqlite3.Connection, pid: int) -> None:
    if not c.execute("SELECT 1 FROM learning_path WHERE id=?", (pid,)).fetchone():
        raise HTTPException(404, "Learning path not found")


def task_row(c: sqlite3.Connection, tid: int) -> sqlite3.Row:
    row = c.execute("SELECT * FROM task WHERE id=?", (tid,)).fetchone()
    if not row:
        raise HTTPException(404, "Learning task not found")
    return row


_TITLE_PUNCT_RE = re.compile(r"[—–\-:()\[\],.;!?\"'“”‘’/]+")
_EDITION_SUFFIX_RE = re.compile(
    r"(?:\s+(?:revised|updated|expanded|first|second|third|fourth|fifth|sixth|\d+(?:st|nd|rd|th))?\s*(?:edition|ed))$",
    re.IGNORECASE,
)


def _normalize_book_title(title: str) -> str:
    decomposed = unicodedata.normalize("NFKD", title or "")
    stripped = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    lowered = stripped.lower()
    cleaned = _TITLE_PUNCT_RE.sub(" ", lowered)
    collapsed = re.sub(r"\s+", " ", cleaned).strip()
    for article in ("the ", "a ", "an "):
        if collapsed.startswith(article):
            collapsed = collapsed[len(article) :].strip()
            break
    return collapsed


def _strip_edition_suffix(norm_title: str) -> str:
    prev = norm_title
    while True:
        nxt = _EDITION_SUFFIX_RE.sub("", prev).strip()
        if nxt == prev or not nxt:
            return prev
        prev = nxt


def _format_library_book(summary: dict[str, Any], match_source: str) -> dict[str, Any]:
    return {
        "book_id": int(summary["book_id"]),
        "match_source": match_source,
        "title": summary["title"],
        "author": summary["author"],
        "status": summary["status"],
        "has_digital_copy": bool(summary["has_digital_copy"]),
        "file_format": summary["file_format"],
        "progress_pct": float(summary["progress_pct"]),
        "current_page": int(summary["current_page"]),
        "total_pages": int(summary["total_pages"]),
        "chapter_label": summary["chapter_label"],
    }


def _attach_library_books(task_rows: list[dict[str, Any]]) -> None:
    """Enrich Book (or explicitly linked) tasks with library_book in one cross-DB query."""
    needs_lookup = any(
        t.get("kind") == "Book" or bool(t.get("linked_book_id")) for t in task_rows
    )
    if not needs_lookup:
        for t in task_rows:
            t["library_book"] = None
            t["match_candidates"] = []
        return

    try:
        summaries = book_files.book_index_summary()
    except sqlite3.Error:
        summaries = []

    by_id: dict[str, dict[str, Any]] = {}
    by_exact: dict[str, list[dict[str, Any]]] = {}
    by_base: dict[str, list[dict[str, Any]]] = {}
    for b in summaries:
        by_id[str(b["book_id"])] = b
        norm = _normalize_book_title(b["title"])
        if norm:
            by_exact.setdefault(norm, []).append(b)
            base = _strip_edition_suffix(norm)
            if base:
                by_base.setdefault(base, []).append(b)

    for t in task_rows:
        t["library_book"] = None
        t["match_candidates"] = []
        linked_raw = (str(t.get("linked_book_id") or "")).strip()
        if linked_raw:
            matched = by_id.get(linked_raw)
            if matched:
                t["library_book"] = _format_library_book(matched, "explicit")
            # Orphan-safe: if book was deleted, leave library_book as None
            continue

        if t.get("kind") != "Book" or bool(t.get("book_link_suppressed")):
            continue

        task_norm = _normalize_book_title(t.get("title", ""))
        if not task_norm:
            continue

        exact_hits = by_exact.get(task_norm, [])
        if len(exact_hits) == 1:
            t["library_book"] = _format_library_book(exact_hits[0], "auto")
            continue
        if len(exact_hits) > 1:
            t["match_candidates"] = [_format_library_book(b, "candidate") for b in exact_hits]
            continue

        task_base = _strip_edition_suffix(task_norm)
        base_hits = by_base.get(task_base, []) if task_base else []
        if len(base_hits) == 1:
            t["library_book"] = _format_library_book(base_hits[0], "auto")
        elif len(base_hits) > 1:
            t["match_candidates"] = [_format_library_book(b, "candidate") for b in base_hits]


def tasks(c: sqlite3.Connection, pid: int, zone: ZoneInfo | None = None) -> list[dict[str, Any]]:
    active_zone = zone or daily_life.resolve_zone()
    today_str = daily_life.today(active_zone).isoformat()

    task_rows = [
        dict(r)
        for r in c.execute("SELECT * FROM task WHERE path_id=? ORDER BY position,id", (pid,))
    ]
    if not task_rows:
        return []

    task_ids = [t["id"] for t in task_rows]
    placeholders = ",".join("?" for _ in task_ids)

    deps_by_task: dict[int, list[int]] = {tid: [] for tid in task_ids}
    for r in c.execute(
        f"SELECT task_id, requires_id FROM dependency WHERE task_id IN ({placeholders}) ORDER BY requires_id",
        task_ids,
    ):
        deps_by_task[r["task_id"]].append(r["requires_id"])

    spent_by_task: dict[int, int] = {tid: 0 for tid in task_ids}
    today_by_task: dict[int, int] = {tid: 0 for tid in task_ids}
    for r in c.execute(
        f"SELECT task_id, minutes, created FROM study_log WHERE task_id IN ({placeholders})",
        task_ids,
    ):
        tid = r["task_id"]
        mins = int(r["minutes"] or 0)
        spent_by_task[tid] = spent_by_task.get(tid, 0) + mins
        if _log_is_on_day(r["created"], today_str, active_zone):
            today_by_task[tid] = today_by_task.get(tid, 0) + mins

    notes_by_task: dict[int, int] = {tid: 0 for tid in task_ids}
    for r in c.execute(
        f"SELECT task_id, count(*) AS cnt FROM task_note WHERE task_id IN ({placeholders}) GROUP BY task_id",
        task_ids,
    ):
        notes_by_task[r["task_id"]] = int(r["cnt"] or 0)

    result: list[dict[str, Any]] = []
    for t in task_rows:
        tid = t["id"]
        total_min = spent_by_task.get(tid, 0)
        t["dependencies"] = deps_by_task.get(tid, [])
        t["spent"] = total_min
        t["total_minutes"] = total_min
        t["today_minutes"] = today_by_task.get(tid, 0)
        t["notes_count"] = notes_by_task.get(tid, 0)
        result.append(t)

    _attach_library_books(result)
    return result


def today_summary(zone: ZoneInfo | None = None) -> dict[str, Any]:
    """Return a concise live summary for the unified Today front door."""
    active_zone = zone or daily_life.resolve_zone()
    with db() as c:
        paths = [dict(p) for p in c.execute("SELECT * FROM learning_path ORDER BY id")]
        if not paths:
            return {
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

        chosen_path = paths[0]
        chosen_tasks: list[dict[str, Any]] = []
        for p in paths:
            pt = tasks(c, p["id"], zone=active_zone)
            if any(not t["done"] for t in pt):
                chosen_path = p
                chosen_tasks = pt
                break
        if not chosen_tasks:
            chosen_tasks = tasks(c, chosen_path["id"], zone=active_zone)

        done_ids = {t["id"] for t in chosen_tasks if t["done"]}
        unlocked = [
            t
            for t in chosen_tasks
            if not t["done"] and all(dep in done_ids for dep in t["dependencies"])
        ]
        core_unlocked = [t for t in unlocked if not t["optional"]]
        nxt = (
            core_unlocked[0]
            if core_unlocked
            else (
                unlocked[0]
                if unlocked
                else next((t for t in chosen_tasks if not t["done"]), None)
            )
        )
        today_mins = sum(int(t["today_minutes"]) for t in chosen_tasks)
        return {
            "active_path_id": int(chosen_path["id"]),
            "active_path_title": chosen_path["title"],
            "next_task_id": int(nxt["id"]) if nxt else None,
            "next_task_title": nxt["title"] if nxt else None,
            "next_task_kind": nxt["kind"] if nxt else None,
            "playback_seconds": int(nxt["playback_seconds"] or 0) if nxt else 0,
            "resume": nxt["resume"] if nxt else "",
            "today_minutes": today_mins,
            "daily_minutes": int(chosen_path["daily_minutes"]),
        }


def search_task_rows() -> list[dict[str, Any]]:
    """Return tasks joined with path title and aggregated note text for global search."""
    with db() as c:
        rows = [
            dict(r)
            for r in c.execute(
                """SELECT t.id, t.path_id, t.title, t.kind, t.resume, t.notes,
                          p.title AS path_title
                   FROM task t
                   JOIN learning_path p ON p.id=t.path_id
                   ORDER BY p.id, t.position, t.id"""
            )
        ]
        note_map: dict[int, list[str]] = {}
        for nr in c.execute("SELECT task_id, text FROM task_note ORDER BY id"):
            note_map.setdefault(nr["task_id"], []).append(nr["text"])
        for row in rows:
            row["task_notes_text"] = " ".join(note_map.get(row["id"], []))
        return rows


class PathInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    goal: str = Field(default="", max_length=4000)
    daily_minutes: int = Field(default=60, ge=5, le=600)


class TaskInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    url: str = Field(default="", max_length=2000)
    kind: Literal["Video", "Book", "Article", "Project", "Other"] = "Other"
    estimate: int | None = Field(default=None, ge=1, le=100000)
    optional: bool = False
    dependencies: list[int] = Field(default_factory=list, max_length=100)
    linked_book_id: int | str | None = None
    book_link_suppressed: bool | None = None


class ProgressInput(BaseModel):
    done: bool
    resume: str = Field(default="", max_length=1000)
    notes: str = Field(default="", max_length=8000)
    minutes: int = Field(default=0, ge=0, le=1440)


class OrderInput(BaseModel):
    ids: list[int] = Field(max_length=10000)


class TaskNoteInput(BaseModel):
    seconds: int | None = Field(default=None, ge=0, le=604800)
    text: str = Field(min_length=1, max_length=8000)


class LearningTutorMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=8000)


class LearningTutorInput(BaseModel):
    prompt: str = Field(min_length=1, max_length=4000)
    tier: Literal["fast", "deep"] = "fast"
    allow_cloud: bool = True
    history: list[LearningTutorMessage] = Field(default_factory=list, max_length=12)
    current_seconds: int | None = Field(default=None, ge=0, le=604800)


def _format_clock(seconds: int | None) -> str:
    if seconds is None or seconds < 0:
        return ""
    total = int(seconds)
    hours = total // 3600
    minutes = (total % 3600) // 60
    secs = total % 60
    if hours > 0:
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"


def clean_title(title: str) -> str:
    if not title.strip():
        raise HTTPException(400, "Title cannot be blank")
    return title.strip()


def validate_task(c: sqlite3.Connection, pid: int, x: TaskInput, tid: int | None = None) -> list[int]:
    clean_title(x.title)
    if x.url:
        u = urlparse(x.url)
        if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
            raise HTTPException(400, "Use a public HTTP or HTTPS resource link")
    graph = {t["id"]: t["dependencies"] for t in tasks(c, pid)}
    deps = list(dict.fromkeys(x.dependencies))
    if any(d not in graph or d == tid for d in deps):
        raise HTTPException(400, "Prerequisites must be other tasks in this path")
    if tid is not None:
        graph[tid] = deps
        seen: set[int] = set()
        stack = list(deps)
        while stack:
            d = stack.pop()
            if d == tid:
                raise HTTPException(400, "Circular prerequisite")
            if d not in seen:
                seen.add(d)
                stack.extend(graph[d])
    return deps


@router.get("/paths")
def list_paths():
    with db() as c:
        return [dict(p) for p in c.execute("SELECT * FROM learning_path ORDER BY id")]


@router.post("/paths")
def add_path(x: PathInput):
    with db() as c:
        return {
            "id": c.execute(
                "INSERT INTO learning_path(title,goal,daily_minutes) VALUES(?,?,?)",
                (clean_title(x.title), x.goal, x.daily_minutes),
            ).lastrowid
        }


@router.put("/paths/{pid}")
def edit_path(pid: int, x: PathInput):
    with db() as c:
        require_path(c, pid)
        c.execute(
            "UPDATE learning_path SET title=?,goal=?,daily_minutes=? WHERE id=?",
            (clean_title(x.title), x.goal, x.daily_minutes, pid),
        )
        return {"ok": True}


@router.delete("/paths/{pid}")
def delete_path(pid: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require_path(c, pid)
        c.execute(
            "DELETE FROM task_note WHERE task_id IN (SELECT id FROM task WHERE path_id=?)",
            (pid,),
        )
        c.execute(
            "DELETE FROM study_log WHERE task_id IN (SELECT id FROM task WHERE path_id=?)",
            (pid,),
        )
        c.execute(
            """DELETE FROM dependency
               WHERE task_id IN (SELECT id FROM task WHERE path_id=?)
                  OR requires_id IN (SELECT id FROM task WHERE path_id=?)""",
            (pid, pid),
        )
        c.execute("DELETE FROM task WHERE path_id=?", (pid,))
        c.execute("DELETE FROM learning_path WHERE id=?", (pid,))
        return {"ok": True}


@router.get("/paths/{pid}")
def detail(pid: int, zone: ZoneInfo = Depends(daily_life.get_zone)):
    with db() as c:
        require_path(c, pid)
        p = dict(c.execute("SELECT * FROM learning_path WHERE id=?", (pid,)).fetchone())
        path_tasks = tasks(c, pid, zone=zone)
        p["tasks"] = path_tasks
        p["today_minutes"] = sum(int(t["today_minutes"]) for t in path_tasks)
        p["total_minutes"] = sum(int(t["total_minutes"]) for t in path_tasks)
        p["log"] = [
            dict(r)
            for r in c.execute(
                """SELECT l.id,l.task_id,l.minutes,l.created
                   FROM study_log l JOIN task t ON t.id=l.task_id
                   WHERE t.path_id=? ORDER BY l.id DESC""",
                (pid,),
            )
        ]
        return p


def _clean_linked_book_id(raw: int | str | None) -> str | None:
    if raw is None:
        return None
    text = str(raw).strip()
    return text[:64] if text else None


@router.post("/paths/{pid}/tasks")
def add_task(pid: int, x: TaskInput):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require_path(c, pid)
        deps = validate_task(c, pid, x)
        pos = c.execute(
            "SELECT coalesce(max(position),-1)+1 FROM task WHERE path_id=?", (pid,)
        ).fetchone()[0]
        linked_id = _clean_linked_book_id(x.linked_book_id) if x.kind == "Book" else None
        suppressed = int(bool(x.book_link_suppressed)) if (x.kind == "Book" and not linked_id) else 0
        tid = c.execute(
            """INSERT INTO task(path_id,title,url,kind,estimate,position,optional,linked_book_id,book_link_suppressed)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            (
                pid,
                clean_title(x.title),
                x.url,
                x.kind,
                x.estimate or 60,
                pos,
                int(x.optional),
                linked_id,
                suppressed,
            ),
        ).lastrowid
        c.executemany("INSERT INTO dependency VALUES(?,?)", [(tid, d) for d in deps])
        return {"id": tid}


@router.put("/tasks/{tid}")
def edit_task(tid: int, x: TaskInput):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = task_row(c, tid)
        deps = validate_task(c, row["path_id"], x, tid)
        if row["done"] and any(not task_row(c, d)["done"] for d in deps):
            raise HTTPException(409, "Reopen this task before adding unfinished prerequisites")

        fields_set = x.model_fields_set
        linked_id = row["linked_book_id"]
        suppressed = int(row["book_link_suppressed"] or 0)
        if x.kind != "Book":
            linked_id = None
            suppressed = 0
        else:
            if "linked_book_id" in fields_set:
                linked_id = _clean_linked_book_id(x.linked_book_id)
                if linked_id:
                    suppressed = 0
            if "book_link_suppressed" in fields_set and x.book_link_suppressed is not None:
                suppressed = 0 if linked_id else int(bool(x.book_link_suppressed))

        c.execute(
            """UPDATE task
               SET title=?,url=?,kind=?,estimate=?,optional=?,linked_book_id=?,book_link_suppressed=?
               WHERE id=?""",
            (
                clean_title(x.title),
                x.url,
                x.kind,
                x.estimate or row["estimate"],
                int(x.optional),
                linked_id,
                suppressed,
                tid,
            ),
        )
        if row["url"] != x.url or row["kind"] != x.kind:
            c.execute("UPDATE task SET playback_seconds=0 WHERE id=?", (tid,))
        c.execute("DELETE FROM dependency WHERE task_id=?", (tid,))
        c.executemany("INSERT INTO dependency VALUES(?,?)", [(tid, d) for d in deps])
        return {"ok": True}


@router.delete("/tasks/{tid}")
def delete_task(tid: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        task_row(c, tid)
        c.execute("DELETE FROM task_note WHERE task_id=?", (tid,))
        c.execute("DELETE FROM study_log WHERE task_id=?", (tid,))
        c.execute("DELETE FROM dependency WHERE task_id=? OR requires_id=?", (tid, tid))
        c.execute("DELETE FROM task WHERE id=?", (tid,))
        return {"ok": True}


@router.put("/paths/{pid}/order")
def order_tasks(pid: int, x: OrderInput):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require_path(c, pid)
        current = {t["id"] for t in tasks(c, pid)}
        if len(x.ids) != len(current) or set(x.ids) != current:
            raise HTTPException(400, "Order must contain each task exactly once")
        c.executemany(
            "UPDATE task SET position=? WHERE id=?",
            [(i, tid) for i, tid in enumerate(x.ids)],
        )
        return {"ok": True}


@router.post("/tasks/{tid}/progress")
def progress(tid: int, x: ProgressInput, zone: ZoneInfo = Depends(daily_life.get_zone)):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = task_row(c, tid)
        if (x.done or x.minutes) and c.execute(
            "SELECT 1 FROM dependency d JOIN task t ON t.id=d.requires_id WHERE d.task_id=? AND t.done=0",
            (tid,),
        ).fetchone():
            raise HTTPException(409, "Complete prerequisites first")
        if (
            not x.done
            and row["done"]
            and c.execute(
                "SELECT 1 FROM dependency d JOIN task t ON t.id=d.task_id WHERE d.requires_id=? AND t.done=1",
                (tid,),
            ).fetchone()
        ):
            raise HTTPException(409, "Reopen completed dependent tasks first")
        c.execute(
            "UPDATE task SET done=?,resume=?,notes=? WHERE id=?",
            (int(x.done), x.resume, x.notes, tid),
        )
        if x.minutes:
            c.execute(
                "INSERT INTO study_log(task_id,minutes,created) VALUES(?,?,?)",
                (tid, x.minutes, datetime.now(timezone.utc).isoformat()),
            )
        meaningful = (
            (x.done and not row["done"])
            or bool(x.minutes)
            or (bool(x.resume.strip()) and x.resume != row["resume"])
            or (bool(x.notes.strip()) and x.notes != row["notes"])
        )
    if meaningful:
        daily_life.signal(
            "learning",
            f"learning:{tid}:{datetime.now(timezone.utc).isoformat()}",
            tz=str(zone),
        )
    return {"ok": True}


class PlaybackInput(BaseModel):
    seconds: int = Field(ge=0, le=604800)
    url: str = Field(max_length=2000)


@router.put("/tasks/{tid}/playback")
def save_playback(tid: int, x: PlaybackInput, zone: ZoneInfo = Depends(daily_life.get_zone)):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = task_row(c, tid)
        if row["kind"] != "Video" or row["url"] != x.url:
            raise HTTPException(409, "Video resource has changed")
        if c.execute(
            "SELECT 1 FROM dependency d JOIN task t ON t.id=d.requires_id WHERE d.task_id=? AND t.done=0",
            (tid,),
        ).fetchone():
            raise HTTPException(409, "Complete prerequisites first")
        c.execute("UPDATE task SET playback_seconds=? WHERE id=?", (x.seconds, tid))
        advanced = x.seconds > row["playback_seconds"]
    if advanced:
        daily_life.signal(
            "learning",
            f"playback:{tid}:{datetime.now(timezone.utc).isoformat()}",
            tz=str(zone),
        )
    return {"seconds": x.seconds}


@router.get("/tasks/{tid}/notes")
def list_task_notes(tid: int):
    with db() as c:
        task_row(c, tid)
        return [
            dict(r)
            for r in c.execute(
                """SELECT id, task_id, seconds, text, created
                   FROM task_note
                   WHERE task_id=?
                   ORDER BY CASE WHEN seconds IS NULL THEN 1 ELSE 0 END, seconds ASC, id ASC""",
                (tid,),
            )
        ]


@router.post("/tasks/{tid}/notes")
def add_task_note(tid: int, x: TaskNoteInput, zone: ZoneInfo = Depends(daily_life.get_zone)):
    cleaned = x.text.strip()
    if not cleaned:
        raise HTTPException(400, "Note text cannot be blank")
    now_iso = datetime.now(timezone.utc).isoformat()
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        task_row(c, tid)
        nid = c.execute(
            "INSERT INTO task_note(task_id, seconds, text, created) VALUES(?,?,?,?)",
            (tid, x.seconds, cleaned, now_iso),
        ).lastrowid
        created = dict(
            c.execute(
                "SELECT id, task_id, seconds, text, created FROM task_note WHERE id=?",
                (nid,),
            ).fetchone()
        )
    daily_life.signal("learning", f"note:{tid}:{nid}", tz=str(zone))
    return created


@router.delete("/notes/{nid}")
def delete_task_note(nid: int):
    with db() as c:
        if not c.execute("DELETE FROM task_note WHERE id=?", (nid,)).rowcount:
            raise HTTPException(404, "Note not found")
        return {"ok": True}


@router.post("/tasks/{tid}/tutor")
async def task_tutor(tid: int, x: LearningTutorInput):
    import app

    cleaned_prompt = x.prompt.strip()
    if not cleaned_prompt:
        raise HTTPException(400, "Prompt cannot be blank")
    if not x.allow_cloud:
        raise HTTPException(400, "Explicit cloud permission required")

    with db() as c:
        row = dict(task_row(c, tid))
        path_row = dict(
            c.execute("SELECT * FROM learning_path WHERE id=?", (row["path_id"],)).fetchone()
        )
        prereqs = [
            dict(r)
            for r in c.execute(
                """SELECT t.title, t.done
                   FROM dependency d JOIN task t ON t.id=d.requires_id
                   WHERE d.task_id=? ORDER BY t.position, t.id""",
                (tid,),
            )
        ]
        note_rows = [
            dict(r)
            for r in c.execute(
                """SELECT seconds, text
                   FROM task_note
                   WHERE task_id=?
                   ORDER BY CASE WHEN seconds IS NULL THEN 1 ELSE 0 END, seconds ASC, id ASC""",
                (tid,),
            )
        ]

    provider = ai_gateway.get_provider()
    if not provider.is_configured():
        raise HTTPException(
            503,
            "AI provider is not configured. Set OPENAI_API_KEY and a model in the backend environment.",
        )

    with app.db() as ac:
        routing = ai_gateway.load_routing_settings(ac)

    model, resolved_tier = ai_gateway.resolve_model_for_task(
        routing,
        task="learning_tutor",
        tier_override=x.tier,
    )

    active_seconds = (
        x.current_seconds
        if x.current_seconds is not None
        else (int(row["playback_seconds"]) if row["playback_seconds"] else None)
    )
    clock_label = _format_clock(active_seconds) if active_seconds is not None else ""

    context_lines = [
        f"Learning path: {path_row['title']}",
        f"Path goal: {path_row['goal'] or '(none specified)'}",
        f"Active resource: {row['title']} ({row['kind']}, {'Optional' if row['optional'] else 'Core'})",
        f"Status: {'Completed' if row['done'] else 'In progress'}",
    ]
    if row["url"]:
        context_lines.append(f"Resource URL: {row['url']}")
    if clock_label:
        context_lines.append(f"Current playback timestamp: {clock_label}")
    if row["resume"]:
        context_lines.append(f"Saved resume position: {row['resume']}")
    if prereqs:
        prereq_summary = ", ".join(
            f"{p['title']} ({'done' if p['done'] else 'pending'})" for p in prereqs
        )
        context_lines.append(f"Prerequisites: {prereq_summary}")
    if row["notes"]:
        context_lines.append(f"General study notes:\n{row['notes']}")
    if note_rows:
        formatted_notes = "\n".join(
            f"- [{_format_clock(n['seconds'])}] {n['text']}"
            if n["seconds"] is not None
            else f"- [Note] {n['text']}"
            for n in note_rows[:30]
        )
        context_lines.append(f"Timestamped notes:\n{formatted_notes}")

    instructions = (
        "You are a focused, clear self-directed study tutor inside Personal OS Continuous Learning.\n"
        "Stay strictly scoped to the active learning path, resource metadata, resume position, and study notes below.\n"
        "Give concise, accurate explanations using Markdown and LaTeX ($...$ / $$...$$) where helpful.\n"
        "Do not claim to have directly watched or fetched external URLs, and do not invent timestamps not provided in the context.\n\n"
        "=== ACTIVE STUDY CONTEXT ===\n"
        + "\n".join(context_lines)
    )

    input_items: list[dict[str, Any]] = [
        {"role": msg.role, "content": msg.content.strip()}
        for msg in x.history[-10:]
        if msg.content.strip()
    ]
    input_items.append({"role": "user", "content": cleaned_prompt})

    gw_req = ai_gateway.GatewayRequest(
        task="learning_tutor",
        instructions=instructions,
        input_items=input_items,
        model=model,
        allow_cloud=True,
        max_output_tokens=2000,
        metadata={"learning_task_id": tid, "learning_path_id": int(path_row["id"])},
    )
    try:
        resp = await provider.complete(gw_req)
    except ai_gateway.GatewayError as err:
        raise HTTPException(err.status_code, str(err)) from None
    except ValueError as err:
        raise HTTPException(400, str(err)) from None

    with app.db() as ac:
        ac.execute("BEGIN IMMEDIATE")
        cost = ai_gateway.log_ai_event_and_cost(
            ac,
            module_id=None,
            task="learning_tutor",
            model=resp.model,
            usage=resp.usage,
        )

    return {
        "task_id": tid,
        "text": resp.text,
        "model": resp.model,
        "tier": resolved_tier,
        "usage": resp.usage,
        "estimated_cost": float(cost) if cost is not None else None,
        "seconds": active_seconds,
    }
