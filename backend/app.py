from contextlib import asynccontextmanager
from datetime import date, timedelta
from pathlib import Path
from typing import Literal
import base64
import binascii
import hashlib
import json
import os
import random
import re
import shutil
import sqlite3
import subprocess

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
import httpx

import ai
import ai_gateway
import answer_check
import book_files
import budget
import bundle_import
import calendar_sync
import command_center
import continuous_learning
import daily_life
import demo_mode
import garmin_recovery
import weekly_review
import directions
import resources
import studio_tabs
import workspace
import life_admin
import fitness
import investing
import connected_accounts
import db as db_store
import dojo_service
import exports
import fsrs
import math_format
import pdf_utils
import sparring
import system_backup
import synthesis

_ORIGINAL_AI_INFER = ai.infer

ROOT = Path(__file__).resolve().parents[1]
DB = Path(os.environ.get("PERSONAL_OS_DB", ROOT / "local-data" / "academic.sqlite"))

TAILSCALE_ORIGIN_REGEX = r"^https://[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.ts\.net(?::\d+)?$"
_TAILSCALE_ORIGIN_RE = re.compile(TAILSCALE_ORIGIN_REGEX)
_TAILSCALE_HOSTNAME_RE = re.compile(r"^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.ts\.net$")
_MACOS_TAILSCALE_CLI = Path("/Applications/Tailscale.app/Contents/MacOS/Tailscale")

LOCALHOST_CORS_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
]


def is_allowed_cors_origin(origin: str) -> bool:
    """Validate localhost dev origins and private Tailscale HTTPS (*.ts.net) origins."""
    cleaned = (origin or "").strip()
    if not cleaned:
        return False
    return cleaned in LOCALHOST_CORS_ORIGINS or bool(_TAILSCALE_ORIGIN_RE.fullmatch(cleaned))


def detect_tailscale_status(timeout_seconds: float = 1.0) -> tuple[bool, str | None]:
    """Detect an active Tailscale MagicDNS hostname without blocking or failing offline."""
    cli = shutil.which("tailscale")
    if not cli:
        cli = str(_MACOS_TAILSCALE_CLI) if _MACOS_TAILSCALE_CLI.is_file() else "tailscale"
    try:
        proc = subprocess.run(
            [cli, "status", "--json"],
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
            check=False,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError, ValueError):
        return False, None

    if proc.returncode != 0 or not (proc.stdout or "").strip():
        return False, None

    try:
        payload = json.loads(proc.stdout)
    except (json.JSONDecodeError, TypeError, ValueError):
        return False, None

    if not isinstance(payload, dict):
        return False, None

    backend_state = str(payload.get("BackendState") or "Running").strip()
    if backend_state and backend_state != "Running":
        return False, None

    self_node = payload.get("Self")
    dns_name = ""
    if isinstance(self_node, dict):
        dns_name = str(self_node.get("DNSName") or "").strip().rstrip(".").lower()
        if not dns_name:
            host_label = str(self_node.get("HostName") or "").strip().strip(".").lower()
            suffix = str(payload.get("MagicDNSSuffix") or "").strip().strip(".").lower()
            if host_label and suffix:
                dns_name = f"{host_label}.{suffix}"

    if not dns_name or not _TAILSCALE_HOSTNAME_RE.fullmatch(dns_name):
        return False, None

    return True, dns_name


def init_db(*, seed_defaults: bool = True) -> None:
    """Initialize database schema, WAL mode, foreign keys, and additive migrations."""
    db_store.init_db(DB, seed_defaults=seed_defaults)
    daily_life.init_db()
    continuous_learning.init_db(seed_defaults=seed_defaults)


def db():
    """Per-request SQLite connection (does not run DDL or migrations)."""
    return db_store.connect(DB)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    state = demo_mode.read_mode()
    if state is None:
        personal = demo_mode.has_existing_data()
        auto_demo = not personal and os.environ.get("PERSONAL_OS_AUTO_SEED_DEMO") == "1"
        demo_mode.write_mode("personal" if personal else "empty")
        init_db(seed_defaults=False)
        if auto_demo:
            # Recheck after initialization in case another process wrote data.
            if demo_mode.has_existing_data(ignore_marker=True):
                demo_mode.write_mode("personal")
            else:
                import demo_seed
                try:
                    demo_seed.seed(DB)
                    demo_mode.write_mode("demo", system_backup.now())
                except Exception:
                    demo_mode.write_mode("personal")
                    raise
    else:
        init_db(seed_defaults=False)
    yield


app = FastAPI(title="Personal OS academic preview", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=LOCALHOST_CORS_ORIGINS,
    allow_origin_regex=TAILSCALE_ORIGIN_REGEX,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Accept", "Authorization", "X-Requested-With"],
)
app.include_router(continuous_learning.router)
app.include_router(daily_life.router)
app.include_router(garmin_recovery.router)
app.include_router(weekly_review.router)
app.include_router(resources.router)
app.include_router(directions.router)
app.include_router(studio_tabs.router)
app.include_router(book_files.router)
app.include_router(workspace.router)
app.include_router(life_admin.router)
app.include_router(fitness.router)
app.include_router(investing.router)
app.include_router(connected_accounts.router)
app.include_router(calendar_sync.router)
app.include_router(system_backup.router)
app.include_router(demo_mode.router)
app.include_router(synthesis.router)
rows = db_store.rows


def require(c, table: str, ident: int):
    # table names are internal constants only.
    if not c.execute(f"SELECT id FROM {table} WHERE id=?", (ident,)).fetchone():
        raise HTTPException(404, "Record not found")


def require_non_blank(value: str, label: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise HTTPException(400, f"{label} cannot be blank")
    return cleaned


def load_source_bytes(row) -> bytes:
    try:
        return db_store.read_source_bytes(DB, row)
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Source binary not found") from None


class Name(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class ModuleEdit(BaseModel):
    instructions: str = Field(max_length=100000)
    notes: str = Field(max_length=100000)


class ModulePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    instructions: str | None = Field(default=None, max_length=100000)
    notes: str | None = Field(default=None, max_length=100000)
    status: Literal["Not reviewed", "Reviewed", "Needs more review", "Needs relearning"] | None = None
    due: str | None = Field(default=None, max_length=32)


class ModuleReorder(BaseModel):
    module_ids: list[int]


class Guide(BaseModel):
    guide: str = Field(max_length=200000)


class SectionPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    guide: str | None = Field(default=None, max_length=200000)
    assigned_problems: list[str] | None = Field(default=None, max_length=200)


AnswerTypeOpt = Literal["", "Exact", "Numeric", "Complex", "Expression", "Vector", "Matrix"]
DrillTier = Literal["recall", "apply", "derive", "debug"]
Scaffolding = Literal["standard", "stripped"]
DojoMode = Literal["original_bank", "cold_start_sparring"]
ErrorTag = Literal[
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
]


class SolutionStepItem(BaseModel):
    math: str = Field(min_length=1, max_length=10000)
    why: str = Field(min_length=1, max_length=4000)


class Question(BaseModel):
    source: Literal["Homework", "Quiz"]
    label: str = Field(min_length=1, max_length=200)
    group_name: str = Field(min_length=1, max_length=200)
    statement: str = Field(min_length=1, max_length=100000)
    solution: str = Field(default="", max_length=100000)
    solution_steps: list[SolutionStepItem] = Field(default_factory=list, max_length=60)
    answer_summary: str = Field(default="", max_length=4000)
    common_trap: str = Field(default="", max_length=4000)
    source_id: int | None = None
    drill_tier: DrillTier = "apply"
    scaffolding: Scaffolding = "standard"
    answer_type: AnswerTypeOpt = ""
    expected_answer: str = Field(default="", max_length=160)
    tolerance: float = Field(default=0, ge=0, le=1)
    rubric_checkpoints: list[str | dict] = Field(default_factory=list, max_length=30)
    concept_id: int | None = None
    section_id: int | None = None


class BulkQuestionCreate(BaseModel):
    questions: list[Question] = Field(min_length=1, max_length=200)
    skip_duplicates: bool = False


class QuestionPatch(BaseModel):
    source: Literal["Homework", "Quiz", "Drill"] | None = None
    label: str | None = Field(default=None, min_length=1, max_length=200)
    group_name: str | None = Field(default=None, min_length=1, max_length=200)
    statement: str | None = Field(default=None, min_length=1, max_length=100000)
    solution: str | None = Field(default=None, max_length=100000)
    solution_steps: list[SolutionStepItem] | None = Field(default=None, max_length=60)
    answer_summary: str | None = Field(default=None, max_length=4000)
    common_trap: str | None = Field(default=None, max_length=4000)
    source_id: int | None = None
    drill_tier: DrillTier | None = None
    scaffolding: Scaffolding | None = None
    answer_type: AnswerTypeOpt | None = None
    expected_answer: str | None = Field(default=None, max_length=160)
    tolerance: float | None = Field(default=None, ge=0, le=1)
    rubric_checkpoints: list[str | dict] | None = Field(default=None, max_length=30)
    concept_id: int | None = None
    section_id: int | None = None


class DrillCreate(BaseModel):
    label: str = Field(min_length=1, max_length=200)
    group_name: str = Field(min_length=1, max_length=200)
    statement: str = Field(min_length=1, max_length=100000)
    solution: str = Field(default="", max_length=100000)
    solution_steps: list[SolutionStepItem] = Field(default_factory=list, max_length=60)
    answer_summary: str = Field(default="", max_length=4000)
    common_trap: str = Field(default="", max_length=4000)
    drill_tier: DrillTier = "apply"
    scaffolding: Scaffolding = "standard"
    answer_type: AnswerTypeOpt = ""
    expected_answer: str = Field(default="", max_length=160)
    tolerance: float = Field(default=0, ge=0, le=1)
    rubric_checkpoints: list[str | dict] = Field(default_factory=list, max_length=30)
    concept_id: int | None = None
    section_id: int | None = None
    source: Literal["Drill", "Homework", "Quiz"] = "Drill"


class DrillSeedRequest(BaseModel):
    allow_cloud: bool = True
    count: int = Field(default=6, ge=5, le=10)
    instructions: str = Field(default="", max_length=4000)


class Start(BaseModel):
    quota: int = Field(ge=1)  # total session questions, not per group
    replace_active: bool = False
    strategy: Literal["Smart", "Coverage", "Targeted", "Exam"] = "Smart"
    groups: list[str] = Field(default_factory=list, max_length=100)
    mode: DojoMode = "original_bank"
    concept_ids: list[int] = Field(default_factory=list, max_length=100)
    tiers: list[DrillTier] = Field(default_factory=list, max_length=4)
    scaffolding: Literal["all", "standard", "stripped"] = "all"
    sparring_persona: sparring.SparringPersona | None = None


class InterleavedSessionStart(BaseModel):
    module_ids: list[int] = Field(default_factory=list, max_length=100)
    quota: int = Field(default=6, ge=1, le=50)
    mode: DojoMode = "cold_start_sparring"
    strategy: Literal["Smart", "Coverage", "Targeted", "Exam"] = "Smart"
    concept_ids: list[int] = Field(default_factory=list, max_length=100)
    tiers: list[DrillTier] = Field(default_factory=list, max_length=4)
    scaffolding: Literal["all", "standard", "stripped"] = "all"
    hide_module_cues: bool = True
    replace_active: bool = True
    sparring_persona: sparring.SparringPersona | None = None


class ReviewTaskPatch(BaseModel):
    status: Literal["open", "dismissed", "verified"]


class Result(BaseModel):
    result: Literal["Independent", "Assisted", "Incorrect", "Unable", "Skipped"]
    confidence_pre: int | None = Field(default=None, ge=1, le=5)
    duration_seconds: int | None = Field(default=None, ge=0, le=86400)
    rubric_score: float | None = Field(default=None, ge=0, le=100)
    error_tag: ErrorTag | None = None
    mistake_note: str = Field(default="", max_length=4000)
    hints_used: int | None = Field(default=None, ge=0, le=100)


class DojoAnswerCheck(BaseModel):
    answer: str = Field(min_length=1, max_length=4000)


class Finish(BaseModel):
    outcome: Literal["Reviewed", "Needs more review", "Needs relearning", "Partial"]
    notes: str = Field(default="", max_length=10000)


class ConceptCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    slug: str | None = Field(default=None, max_length=120)
    description: str = Field(default="", max_length=4000)
    module_id: int | None = None
    guide_section_id: int | None = None
    prerequisites: list[int] = Field(default_factory=list, max_length=50)


class ConceptPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    module_id: int | None = None
    guide_section_id: int | None = None
    mastery_score: float | None = Field(default=None, ge=0, le=5)
    decay_flag: bool | None = None
    fluency_followup: bool | None = None
    stripped_passed: bool | None = None


class ConceptEdgeCreate(BaseModel):
    prerequisite_concept_id: int
    dependent_concept_id: int


class ConceptGraphImport(BaseModel):
    content: str | None = Field(default=None, max_length=200000)
    concepts: list[dict] | None = None
    edges: list[dict] | None = None
    default_module_id: int | None = None


class ErrorBankCreate(BaseModel):
    module_id: int | None = None
    concept_id: int | None = None
    question_id: int | None = None
    session_id: int | None = None
    severity: Literal["P0", "P1", "P2"] = "P1"
    error_tag: ErrorTag = "other"
    calibration_verdict: str = Field(default="", max_length=64)
    summary: str = Field(min_length=1, max_length=4000)
    guide_section_id: int | None = None


class ErrorBankPatch(BaseModel):
    status: Literal["open", "remediated"] | None = None
    severity: Literal["P0", "P1", "P2"] | None = None
    error_tag: ErrorTag | None = None
    summary: str | None = Field(default=None, min_length=1, max_length=4000)
    guide_section_id: int | None = None


@app.get("/api/health")
def health():
    return {"status": "ok", "ai": "configured" if ai.configured() else "disabled"}


@app.get("/api/mobile/setup-info")
def mobile_setup_info():
    local_origin_hint = (
        os.environ.get("PERSONAL_OS_LOCAL_ORIGIN") or "http://127.0.0.1:3000"
    ).strip() or "http://127.0.0.1:3000"
    tailscale_detected, tailscale_hostname = detect_tailscale_status()
    return {
        "local_origin_hint": local_origin_hint,
        "capture_endpoint": "/api/resources/quick-capture",
        "tailscale_detected": tailscale_detected,
        "tailscale_hostname": tailscale_hostname,
    }


@app.get("/api/courses")
def courses():
    with db() as c:
        course_list = rows(c, "SELECT * FROM course ORDER BY id")
        counts = dojo_service.review_task_counts_by_course(c)
        for co in course_list:
            open_cnt, p0_cnt = counts.get(co["id"], (0, 0))
            co["open_review_task_count"] = open_cnt
            co["open_p0_review_task_count"] = p0_cnt
        return course_list


@app.post("/api/courses")
def add_course(x: Name):
    name = require_non_blank(x.name, "Course name")
    with db() as c:
        return {"id": c.execute("INSERT INTO course(name) VALUES(?)", (name,)).lastrowid}


@app.patch("/api/courses/{cid}")
def patch_course(cid: int, x: Name):
    name = require_non_blank(x.name, "Course name")
    with db() as c:
        require(c, "course", cid)
        c.execute("UPDATE course SET name=? WHERE id=?", (name, cid))
        return rows(c, "SELECT * FROM course WHERE id=?", (cid,))[0]


class CourseStatus(BaseModel):
    status: Literal["current", "completed"]


@app.put("/api/courses/{cid}/status")
def set_course_status(cid: int, change: CourseStatus):
    with db() as c:
        require(c, "course", cid)
        c.execute("UPDATE course SET status=? WHERE id=?", (change.status, cid))
        return {"id": cid, "status": change.status}


@app.delete("/api/courses/{cid}")
def delete_course(cid: int):
    unreferenced: list[str] = []
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "course", cid)
        blob_paths = db_store.delete_course_records(c, cid)
        unreferenced = db_store.find_unreferenced_blobs(c, blob_paths)
    db_store.remove_blob_files(DB, unreferenced)
    return {"ok": True}


def _list_course_modules(c, cid: int) -> list[dict]:
    mod_list = rows(
        c,
        "SELECT * FROM module WHERE course_id=? ORDER BY position ASC, id ASC",
        (cid,),
    )
    counts = dojo_service.review_task_counts_by_module(c, course_id=cid)
    for m in mod_list:
        open_cnt, p0_cnt = counts.get(m["id"], (0, 0))
        m["open_review_task_count"] = open_cnt
        m["open_p0_review_task_count"] = p0_cnt
    return mod_list


@app.get("/api/courses/{cid}/modules")
def modules(cid: int):
    with db() as c:
        require(c, "course", cid)
        return _list_course_modules(c, cid)


@app.post("/api/courses/{cid}/modules")
def add_module(cid: int, x: Name):
    name = require_non_blank(x.name, "Module name")
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "course", cid)
        next_pos = c.execute(
            "SELECT coalesce(max(position), 0) + 1 FROM module WHERE course_id=?",
            (cid,),
        ).fetchone()[0]
        mod_id = c.execute(
            "INSERT INTO module(course_id,name,position) VALUES(?,?,?)",
            (cid, name, next_pos),
        ).lastrowid
        return {"id": mod_id, "position": next_pos}


@app.put("/api/courses/{cid}/modules/reorder")
def reorder_modules(cid: int, x: ModuleReorder):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "course", cid)
        existing_ids = {
            r["id"]
            for r in rows(c, "SELECT id FROM module WHERE course_id=?", (cid,))
        }
        if len(set(x.module_ids)) != len(x.module_ids):
            raise HTTPException(400, "Duplicate module IDs are not allowed")
        provided_ids = set(x.module_ids)
        if provided_ids != existing_ids:
            foreign = provided_ids - existing_ids
            missing = existing_ids - provided_ids
            if foreign:
                raise HTTPException(400, "Module IDs must all belong to this course")
            if missing:
                raise HTTPException(400, "Reorder request must include every module in this course")
            raise HTTPException(400, "Invalid module_ids for reorder")
        for pos, mid in enumerate(x.module_ids, start=1):
            c.execute(
                "UPDATE module SET position=? WHERE id=? AND course_id=?",
                (pos, mid, cid),
            )
        return _list_course_modules(c, cid)


def _validate_question_expected(answer_type: str, expected_answer: str) -> str:
    cleaned = expected_answer.strip()
    if not cleaned:
        return answer_type
    resolved_type = answer_type or "Exact"
    try:
        answer_check.validate_expected(cleaned, resolved_type)
    except (ValueError, SyntaxError, ArithmeticError, TypeError):
        raise HTTPException(
            400,
            "Use a supported expression in the selected answer format, or leave expected answer blank",
        ) from None
    return resolved_type


def _serialize_question_row(row: dict, now=None) -> dict:
    item = dict(row)
    item["is_original"] = int(item.get("is_original", 1))
    item["has_expected_answer"] = bool((item.pop("expected_answer", "") or "").strip())
    raw_rubric = item.get("rubric_checkpoints")
    if isinstance(raw_rubric, str):
        try:
            item["rubric_checkpoints"] = json.loads(raw_rubric)
        except ValueError:
            item["rubric_checkpoints"] = []
    item["retrievability"] = fsrs.retrievability(
        float(item.get("fsrs_stability") or 0.0),
        item.get("fsrs_last_review"),
        now,
    )
    item["next_review"] = item.get("fsrs_next_review")
    item["stability"] = float(item.get("fsrs_stability") or 0.0)
    item["difficulty"] = float(item.get("fsrs_difficulty") or 5.0)
    item["decay_flag"] = bool(item.get("decay_flag"))
    item["answer_provenance"] = item.get("answer_provenance") or ""
    item["stable_id"] = item.get("stable_id") or ""
    item["section_id"] = item.get("section_id")
    item["source_mime"] = item.get("source_mime") or ""
    item["source_filename"] = item.get("source_filename") or ""
    item["solution_steps"] = math_format.parse_solution_steps_json(item.get("solution_steps"))
    item["answer_summary"] = item.get("answer_summary") or ""
    item["common_trap"] = item.get("common_trap") or ""
    if item["solution_steps"]:
        item["has_solution"] = 1
    raw_unc = item.get("uncertainties")
    if isinstance(raw_unc, str):
        try:
            item["uncertainties"] = json.loads(raw_unc)
        except ValueError:
            item["uncertainties"] = []
    elif raw_unc is None:
        item["uncertainties"] = []
    return item


def _list_exam_reference_cards(c, mid: int) -> list[dict]:
    cards = rows(
        c,
        """SELECT er.*, cn.title AS concept_title, cn.slug AS concept_slug
        FROM exam_reference_card er
        LEFT JOIN concept_node cn ON cn.id=er.concept_id
        WHERE er.module_id=?
        ORDER BY er.position, er.id""",
        (mid,),
    )
    for card in cards:
        card["cue"] = card.get("cue") or ""
        card["conditions"] = card.get("conditions") or ""
        raw_steps = card.get("do_this_in_order")
        if isinstance(raw_steps, str):
            try:
                card["do_this_in_order"] = json.loads(raw_steps)
            except ValueError:
                card["do_this_in_order"] = []
        elif raw_steps is None:
            card["do_this_in_order"] = []
        raw_annotated = card.get("annotated_steps")
        parsed_annotated: list[dict[str, str]] = []
        if isinstance(raw_annotated, str):
            try:
                loaded = json.loads(raw_annotated)
                if isinstance(loaded, list):
                    for item in loaded:
                        if isinstance(item, dict):
                            parsed_annotated.append(
                                {
                                    "math": str(item.get("math") or ""),
                                    "why": str(item.get("why") or ""),
                                }
                            )
            except ValueError:
                parsed_annotated = []
        elif isinstance(raw_annotated, list):
            for item in raw_annotated:
                if isinstance(item, dict):
                    parsed_annotated.append(
                        {
                            "math": str(item.get("math") or ""),
                            "why": str(item.get("why") or ""),
                        }
                    )
        card["annotated_steps"] = parsed_annotated
    return cards


@app.get("/api/modules/{mid}")
def detail(mid: int):
    with db() as c:
        require(c, "module", mid)
        m = rows(c, "SELECT * FROM module WHERE id=?", (mid,))[0]
        m["sections"] = rows(c, "SELECT * FROM section WHERE module_id=? ORDER BY id", (mid,))
        for section in m["sections"]:
            section["assigned_problems"] = json.loads(section["assigned_problems"])
        now_dt = fsrs.utc_now()
        raw_questions = rows(
            c,
            """SELECT q.id,q.module_id,q.source,q.label,q.group_name,q.statement,q.source_id,
              q.is_original,q.drill_tier,q.scaffolding,q.answer_type,q.expected_answer,q.tolerance,
              q.rubric_checkpoints,q.concept_id,q.fsrs_stability,q.fsrs_difficulty,q.fsrs_reps,
              q.fsrs_lapses,q.fsrs_state,q.fsrs_last_review,q.fsrs_next_review,q.decay_flag,
              q.answer_provenance,q.stable_id,q.uncertainties,
              q.solution_steps,q.answer_summary,q.common_trap,
              COALESCE(
                q.section_id,
                CASE
                  WHEN cn.guide_section_id IN (SELECT id FROM section WHERE module_id=q.module_id)
                  THEN cn.guide_section_id
                  ELSE NULL
                END
              ) AS section_id,
              sf.mime AS source_mime,
              sf.filename AS source_filename,
              CASE WHEN length(trim(q.solution))>0 OR length(trim(q.solution_steps))>2 THEN 1 ELSE 0 END has_solution
              FROM question q
              LEFT JOIN concept_node cn ON cn.id=q.concept_id
              LEFT JOIN source_file sf ON sf.id=q.source_id
              WHERE q.module_id=? ORDER BY q.id""",
            (mid,),
        )
        m["questions"] = [_serialize_question_row(q, now_dt) for q in raw_questions]
        m["original_count"] = sum(1 for q in m["questions"] if q["is_original"] == 1)
        m["drill_count"] = sum(1 for q in m["questions"] if q["is_original"] == 0)
        m["sessions"] = rows(c, "SELECT * FROM session WHERE module_id=? ORDER BY id DESC", (mid,))
        m["coverage"] = rows(
            c,
            """SELECT q.group_name, count(*) total,
              sum(CASE WHEN EXISTS(
                SELECT 1 FROM item i WHERE i.question_id=q.id AND i.result NOT IN ('Pending','Skipped')
              ) THEN 1 ELSE 0 END) covered
              FROM question q WHERE module_id=? GROUP BY group_name ORDER BY group_name""",
            (mid,),
        )
        cycle = c.execute("SELECT coalesce(max(cycle),1) FROM session WHERE module_id=?", (mid,)).fetchone()[0]
        m["cycle"] = cycle
        m["cycle_coverage"] = rows(
            c,
            """SELECT q.group_name,count(*) total,
              sum(CASE WHEN EXISTS(
                SELECT 1 FROM item i JOIN session s ON s.id=i.session_id
                WHERE i.question_id=q.id AND s.cycle=? AND i.result NOT IN ('Pending','Skipped')
              ) THEN 1 ELSE 0 END) covered
              FROM question q WHERE module_id=? GROUP BY group_name ORDER BY group_name""",
            (cycle, mid),
        )
        m["concepts"] = concept_summary(c, mid)
        m["concept_nodes"] = dojo_service.list_course_concepts(c, m["course_id"], module_id=mid, now=now_dt)
        m["dojo_gate"] = dojo_service.evaluate_dojo_gate(c, mid, now=now_dt)
        open_tasks = dojo_service.list_review_tasks(c, course_id=m["course_id"], module_id=mid, status="open")
        m["review_tasks"] = open_tasks
        m["open_review_task_count"] = len(open_tasks)
        m["open_p0_review_task_count"] = sum(1 for t in open_tasks if t["severity"] == "P0")
        m["exam_reference"] = _list_exam_reference_cards(c, mid)
        return m


def question_due(c, mid: int, today: date | None = None) -> set[int]:
    """Return IDs of previously attempted questions due on or before UTC today."""
    reference_day = today or db_store.utc_today()
    latest = rows(
        c,
        """SELECT i.question_id, i.result, date(coalesce(s.completed, s.created)) AS attempted
        FROM item i JOIN session s ON s.id=i.session_id JOIN question q ON q.id=i.question_id
        WHERE q.module_id=? AND i.result NOT IN ('Pending','Skipped')
        AND i.session_id=(
            SELECT max(i2.session_id) FROM item i2
            WHERE i2.question_id=i.question_id AND i2.result NOT IN ('Pending','Skipped')
        )""",
        (mid,),
    )
    intervals = {"Independent": 7, "Assisted": 2, "Incorrect": 1, "Unable": 1}
    return {
        r["question_id"]
        for r in latest
        if date.fromisoformat(r["attempted"]) + timedelta(days=intervals[r["result"]]) <= reference_day
    }


def concept_summary(c, mid: int):
    return rows(
        c,
        """SELECT q.group_name,count(*) total,
          sum(CASE WHEN i.result='Independent' THEN 1 ELSE 0 END) independent,
          sum(CASE WHEN i.result='Assisted' THEN 1 ELSE 0 END) assisted,
          sum(CASE WHEN i.result IN ('Incorrect','Unable') THEN 1 ELSE 0 END) needs_practice,
          sum(CASE WHEN i.result IS NULL THEN 1 ELSE 0 END) unseen
          FROM question q LEFT JOIN item i ON i.question_id=q.id AND i.session_id=(
            SELECT max(i2.session_id) FROM item i2 WHERE i2.question_id=q.id
            AND i2.result NOT IN ('Pending','Skipped'))
          WHERE q.module_id=? GROUP BY q.group_name ORDER BY q.group_name""",
        (mid,),
    )


@app.put("/api/modules/{mid}")
def edit_module(mid: int, x: ModuleEdit):
    with db() as c:
        require(c, "module", mid)
        c.execute("UPDATE module SET instructions=?,notes=? WHERE id=?", (x.instructions, x.notes, mid))
        return {"ok": True}


@app.patch("/api/modules/{mid}")
def patch_module(mid: int, x: ModulePatch):
    fields = x.model_fields_set
    with db() as c:
        require(c, "module", mid)
        updates: list[str] = []
        values: list = []
        if "name" in fields:
            if x.name is None:
                raise HTTPException(400, "Module name cannot be null")
            updates.append("name=?")
            values.append(require_non_blank(x.name, "Module name"))
        if "instructions" in fields:
            if x.instructions is None:
                raise HTTPException(400, "Instructions cannot be null")
            updates.append("instructions=?")
            values.append(x.instructions)
        if "notes" in fields:
            if x.notes is None:
                raise HTTPException(400, "Notes cannot be null")
            updates.append("notes=?")
            values.append(x.notes)
        if "status" in fields:
            if x.status is None:
                raise HTTPException(400, "Status cannot be null")
            updates.append("status=?")
            values.append(x.status)
        if "due" in fields:
            if x.due is not None:
                try:
                    date.fromisoformat(x.due)
                except ValueError:
                    raise HTTPException(400, "Due date must be YYYY-MM-DD") from None
            updates.append("due=?")
            values.append(x.due)
        if updates:
            values.append(mid)
            c.execute(f"UPDATE module SET {', '.join(updates)} WHERE id=?", tuple(values))
        return rows(c, "SELECT * FROM module WHERE id=?", (mid,))[0]


@app.delete("/api/modules/{mid}")
def delete_module(mid: int):
    unreferenced: list[str] = []
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "module", mid)
        blob_paths = db_store.delete_module_records(c, mid)
        unreferenced = db_store.find_unreferenced_blobs(c, blob_paths)
    db_store.remove_blob_files(DB, unreferenced)
    return {"ok": True}


@app.post("/api/modules/{mid}/sections")
def add_section(mid: int, x: Name):
    name = require_non_blank(x.name, "Section name")
    with db() as c:
        require(c, "module", mid)
        return {"id": c.execute("INSERT INTO section(module_id,name) VALUES(?,?)", (mid, name)).lastrowid}


@app.put("/api/sections/{sid}")
def save_guide(sid: int, x: Guide):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "section", sid)
        old = c.execute("SELECT guide FROM section WHERE id=?", (sid,)).fetchone()[0]
        if old != x.guide:
            c.execute("INSERT INTO guide_revision(section_id,guide) VALUES(?,?)", (sid, old))
            c.execute("UPDATE section SET guide=? WHERE id=?", (x.guide, sid))
        return {"ok": True}


@app.patch("/api/sections/{sid}")
def patch_section(sid: int, x: SectionPatch):
    fields = x.model_fields_set
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "section", sid)
        current = c.execute("SELECT * FROM section WHERE id=?", (sid,)).fetchone()
        updates: list[str] = []
        values: list = []
        if "name" in fields:
            if x.name is None:
                raise HTTPException(400, "Section name cannot be null")
            updates.append("name=?")
            values.append(require_non_blank(x.name, "Section name"))
        if "guide" in fields:
            if x.guide is None:
                raise HTTPException(400, "Guide cannot be null")
            if current["guide"] != x.guide:
                c.execute("INSERT INTO guide_revision(section_id,guide) VALUES(?,?)", (sid, current["guide"]))
                updates.append("guide=?")
                values.append(x.guide)
        if "assigned_problems" in fields:
            if x.assigned_problems is None:
                raise HTTPException(400, "Assigned problems cannot be null")
            updates.append("assigned_problems=?")
            values.append(json.dumps(x.assigned_problems))
        if updates:
            values.append(sid)
            c.execute(f"UPDATE section SET {', '.join(updates)} WHERE id=?", tuple(values))
        updated = rows(c, "SELECT * FROM section WHERE id=?", (sid,))[0]
        updated["assigned_problems"] = json.loads(updated["assigned_problems"])
        return updated


@app.delete("/api/sections/{sid}")
def delete_section(sid: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "section", sid)
        db_store.delete_section_records(c, sid)
    return {"ok": True}


def _resolve_concept_for_module(
    c,
    course_id: int,
    module_id: int,
    group_name: str,
    concept_id: int | None,
) -> int:
    if concept_id is not None:
        row = c.execute(
            "SELECT id FROM concept_node WHERE id=? AND course_id=?",
            (concept_id, course_id),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Concept not found in course")
        return concept_id
    return dojo_service.ensure_concept_for_group(c, course_id, module_id, group_name)


@app.post("/api/modules/{mid}/questions")
def add_question(mid: int, x: Question):
    label = require_non_blank(x.label, "Question label")
    group_name = require_non_blank(x.group_name, "Problem group")
    statement = require_non_blank(x.statement, "Question statement")
    answer_type = _validate_question_expected(x.answer_type, x.expected_answer)
    with db() as c:
        mod = c.execute("SELECT id, course_id FROM module WHERE id=?", (mid,)).fetchone()
        if not mod:
            raise HTTPException(404, "Record not found")
        c.execute("BEGIN IMMEDIATE")
        if x.source_id is not None:
            source_row(c, mid, x.source_id)
            duplicate = c.execute(
                "SELECT id FROM question WHERE module_id=? AND source_id=? AND source=? AND label=?",
                (mid, x.source_id, x.source, label),
            ).fetchone()
            if duplicate:
                raise HTTPException(409, "This source/question reference already exists")
        concept_id = _resolve_concept_for_module(c, mod["course_id"], mid, group_name, x.concept_id)
        if x.section_id is not None:
            section_record(c, mid, x.section_id)
        qid = c.execute(
            """INSERT INTO question(
                module_id,source,label,group_name,statement,solution,solution_steps,answer_summary,common_trap,source_id,
                is_original,drill_tier,scaffolding,answer_type,expected_answer,
                tolerance,rubric_checkpoints,concept_id,section_id
            ) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?)""",
            (
                mid,
                x.source,
                label,
                group_name,
                statement,
                x.solution,
                json.dumps([s.model_dump() for s in x.solution_steps]),
                x.answer_summary,
                x.common_trap,
                x.source_id,
                x.drill_tier,
                x.scaffolding,
                answer_type,
                x.expected_answer.strip(),
                x.tolerance,
                json.dumps(x.rubric_checkpoints),
                concept_id,
                x.section_id,
            ),
        ).lastrowid
        return {"id": qid, "concept_id": concept_id}


@app.post("/api/modules/{mid}/questions/bulk")
def add_questions_bulk(mid: int, payload: BulkQuestionCreate):
    """Atomically batch-approve/create selected extracted questions with inline edits."""
    prepared: list[tuple[Question, str, str, str, str]] = []
    for item in payload.questions:
        label = require_non_blank(item.label, "Question label")
        group_name = require_non_blank(item.group_name, "Problem group")
        statement = require_non_blank(item.statement, "Question statement")
        answer_type = _validate_question_expected(item.answer_type, item.expected_answer)
        prepared.append((item, label, group_name, statement, answer_type))

    created_ids: list[int] = []
    skipped: list[dict] = []
    with db() as c:
        mod = c.execute("SELECT id, course_id FROM module WHERE id=?", (mid,)).fetchone()
        if not mod:
            raise HTTPException(404, "Record not found")
        c.execute("BEGIN IMMEDIATE")
        seen_source_refs: set[tuple[int, str, str]] = set()
        for item, label, group_name, statement, answer_type in prepared:
            if item.source_id is not None:
                source_row(c, mid, item.source_id)
                ref_key = (item.source_id, item.source, label)
                duplicate = (
                    ref_key in seen_source_refs
                    or c.execute(
                        "SELECT id FROM question WHERE module_id=? AND source_id=? AND source=? AND label=?",
                        (mid, item.source_id, item.source, label),
                    ).fetchone()
                    is not None
                )
                if duplicate:
                    if payload.skip_duplicates:
                        skipped.append({"label": label, "source": item.source, "source_id": item.source_id})
                        continue
                    raise HTTPException(409, f"Duplicate source/question reference: {label}")
                seen_source_refs.add(ref_key)
            concept_id = _resolve_concept_for_module(c, mod["course_id"], mid, group_name, item.concept_id)
            qid = c.execute(
                """INSERT INTO question(
                    module_id,source,label,group_name,statement,solution,solution_steps,answer_summary,common_trap,source_id,
                    is_original,drill_tier,scaffolding,answer_type,expected_answer,
                    tolerance,rubric_checkpoints,concept_id
                ) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?)""",
                (
                    mid,
                    item.source,
                    label,
                    group_name,
                    statement,
                    item.solution,
                    json.dumps([s.model_dump() for s in item.solution_steps]),
                    item.answer_summary,
                    item.common_trap,
                    item.source_id,
                    item.drill_tier,
                    item.scaffolding,
                    answer_type,
                    item.expected_answer.strip(),
                    item.tolerance,
                    json.dumps(item.rubric_checkpoints),
                    concept_id,
                ),
            ).lastrowid
            created_ids.append(qid)

        created_rows = []
        if created_ids:
            placeholders = ",".join("?" for _ in created_ids)
            raw_rows = rows(
                c,
                f"""SELECT id,module_id,source,label,group_name,statement,source_id,
                  is_original,drill_tier,scaffolding,answer_type,expected_answer,tolerance,
                  rubric_checkpoints,concept_id,fsrs_stability,fsrs_difficulty,fsrs_reps,
                  fsrs_lapses,fsrs_state,fsrs_last_review,fsrs_next_review,decay_flag,
                  solution_steps,answer_summary,common_trap,
                  CASE WHEN length(trim(solution))>0 OR length(trim(solution_steps))>2 THEN 1 ELSE 0 END has_solution
                  FROM question WHERE id IN ({placeholders}) ORDER BY id""",
                tuple(created_ids),
            )
            created_rows = [_serialize_question_row(r) for r in raw_rows]

    return {
        "created_ids": created_ids,
        "count": len(created_ids),
        "skipped": skipped,
        "questions": created_rows,
    }


@app.post("/api/modules/{mid}/drills")
def add_drill(mid: int, x: DrillCreate):
    """Create a non-original Cold-Start FSRS Sparring drill (offline/manual)."""
    label = require_non_blank(x.label, "Drill label")
    group_name = require_non_blank(x.group_name, "Problem group")
    statement = require_non_blank(x.statement, "Drill statement")
    answer_type = _validate_question_expected(x.answer_type, x.expected_answer)
    with db() as c:
        mod = c.execute("SELECT id, course_id FROM module WHERE id=?", (mid,)).fetchone()
        if not mod:
            raise HTTPException(404, "Record not found")
        c.execute("BEGIN IMMEDIATE")
        concept_id = _resolve_concept_for_module(c, mod["course_id"], mid, group_name, x.concept_id)
        qid = c.execute(
            """INSERT INTO question(
                module_id,source,label,group_name,statement,solution,solution_steps,answer_summary,common_trap,source_id,
                is_original,drill_tier,scaffolding,answer_type,expected_answer,
                tolerance,rubric_checkpoints,concept_id
            ) VALUES(?,?,?,?,?,?,?,?,?,NULL,0,?,?,?,?,?,?,?)""",
            (
                mid,
                x.source,
                label,
                group_name,
                statement,
                x.solution,
                json.dumps([s.model_dump() for s in x.solution_steps]),
                x.answer_summary,
                x.common_trap,
                x.drill_tier,
                x.scaffolding,
                answer_type,
                x.expected_answer.strip(),
                x.tolerance,
                json.dumps(x.rubric_checkpoints),
                concept_id,
            ),
        ).lastrowid
        row = rows(
            c,
            """SELECT id,module_id,source,label,group_name,statement,source_id,
              is_original,drill_tier,scaffolding,answer_type,expected_answer,tolerance,
              rubric_checkpoints,concept_id,fsrs_stability,fsrs_difficulty,fsrs_reps,
              fsrs_lapses,fsrs_state,fsrs_last_review,fsrs_next_review,decay_flag,
              solution_steps,answer_summary,common_trap,
              CASE WHEN length(trim(solution))>0 OR length(trim(solution_steps))>2 THEN 1 ELSE 0 END has_solution
              FROM question WHERE id=?""",
            (qid,),
        )[0]
        return _serialize_question_row(row)


@app.post("/api/modules/{mid}/drills/seed")
def seed_drills(mid: int, x: DrillSeedRequest):
    """Cloud-consent-gated seeding of 5-10 tiered sparring drills including >=2 stripped variants."""
    if not x.allow_cloud:
        raise HTTPException(400, "Explicit cloud permission required")
    with db() as c:
        mod = c.execute("SELECT id, course_id, name, instructions FROM module WHERE id=?", (mid,)).fetchone()
        if not mod:
            raise HTTPException(404, "Record not found")
        sections = rows(c, "SELECT id, name, guide FROM section WHERE module_id=? ORDER BY id", (mid,))
        concepts = dojo_service.list_course_concepts(c, mod["course_id"], module_id=mid)
        context = json.dumps(
            {
                "module": mod["name"],
                "target_count": x.count,
                "concepts": [{"title": cn["title"], "slug": cn["slug"]} for cn in concepts],
                "sections": [{"name": s["name"], "guide_excerpt": s["guide"][:4000]} for s in sections[:6]],
            },
            ensure_ascii=False,
        )
    prompt = (
        f"Generate {x.count} tiered Cold-Start FSRS Sparring drills covering the concepts in this module, "
        f"with at least 2 stripped cold-start variants (method/module cues hidden). {x.instructions}".strip()
    )
    req = ai.AIRequest(task="drill_seed", text=prompt, allow_cloud=True)
    res = metered_infer(mid, req, context)
    seed_plan = res.get("drills") or {}
    raw_drills = seed_plan.get("drills") or []
    if not raw_drills:
        raise HTTPException(400, "Provider returned no drills")
    created_ids: list[int] = []
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        mod = c.execute("SELECT id, course_id FROM module WHERE id=?", (mid,)).fetchone()
        stripped_count = sum(1 for d in raw_drills if d.get("scaffolding") == "stripped")
        for idx, d in enumerate(raw_drills[:10]):
            scaffolding = d.get("scaffolding", "standard")
            if stripped_count < 2 and idx >= len(raw_drills) - (2 - stripped_count):
                scaffolding = "stripped"
            group_name = (d.get("group_name") or "General").strip() or "General"
            label = (d.get("label") or f"Drill {idx + 1}").strip()
            statement = (d.get("statement") or "").strip()
            if not statement:
                continue
            ans_type = d.get("answer_type", "") or ""
            expected = (d.get("expected_answer") or "").strip()
            if expected:
                try:
                    ans_type = _validate_question_expected(ans_type, expected)
                except HTTPException:
                    ans_type = ""
                    expected = ""
            concept_id = _resolve_concept_for_module(c, mod["course_id"], mid, group_name, None)
            qid = c.execute(
                """INSERT INTO question(
                    module_id,source,label,group_name,statement,solution,source_id,
                    is_original,drill_tier,scaffolding,answer_type,expected_answer,
                    tolerance,rubric_checkpoints,concept_id
                ) VALUES(?,?,?,?,?,?,NULL,0,?,?,?,?,0,?,?)""",
                (
                    mid,
                    "Drill",
                    label[:200],
                    group_name[:200],
                    statement,
                    d.get("solution", ""),
                    d.get("drill_tier", "apply"),
                    scaffolding,
                    ans_type,
                    expected,
                    json.dumps(d.get("rubric_checkpoints", [])),
                    concept_id,
                ),
            ).lastrowid
            created_ids.append(qid)
    return {"created_ids": created_ids, "count": len(created_ids), "uncertainties": seed_plan.get("uncertainties", [])}


@app.patch("/api/questions/{qid}")
def patch_question(qid: int, x: QuestionPatch):
    fields = x.model_fields_set
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        current = c.execute(
            "SELECT q.*, m.course_id FROM question q JOIN module m ON m.id=q.module_id WHERE q.id=?",
            (qid,),
        ).fetchone()
        if not current:
            raise HTTPException(404, "Record not found")
        mid = current["module_id"]
        new_source = x.source if "source" in fields else current["source"]
        new_label = require_non_blank(x.label, "Question label") if "label" in fields and x.label is not None else current["label"]
        new_group = require_non_blank(x.group_name, "Problem group") if "group_name" in fields and x.group_name is not None else current["group_name"]
        new_statement = require_non_blank(x.statement, "Question statement") if "statement" in fields and x.statement is not None else current["statement"]
        new_solution = x.solution if "solution" in fields else current["solution"]
        if "solution_steps" in fields and x.solution_steps is not None:
            new_solution_steps = json.dumps([s.model_dump() for s in x.solution_steps])
        elif "solution" in fields and x.solution != current["solution"]:
            new_solution_steps = "[]"
        else:
            new_solution_steps = current["solution_steps"]
        new_answer_summary = (
            x.answer_summary
            if "answer_summary" in fields and x.answer_summary is not None
            else current["answer_summary"]
        )
        new_common_trap = (
            x.common_trap
            if "common_trap" in fields and x.common_trap is not None
            else current["common_trap"]
        )
        new_source_id = x.source_id if "source_id" in fields else current["source_id"]
        new_tier = x.drill_tier if "drill_tier" in fields and x.drill_tier is not None else current["drill_tier"]
        new_scaffolding = x.scaffolding if "scaffolding" in fields and x.scaffolding is not None else current["scaffolding"]
        new_answer_type = x.answer_type if "answer_type" in fields and x.answer_type is not None else current["answer_type"]
        new_expected = x.expected_answer if "expected_answer" in fields and x.expected_answer is not None else current["expected_answer"]
        new_tolerance = x.tolerance if "tolerance" in fields and x.tolerance is not None else current["tolerance"]
        new_rubric = json.dumps(x.rubric_checkpoints) if "rubric_checkpoints" in fields and x.rubric_checkpoints is not None else current["rubric_checkpoints"]
        new_concept_id = x.concept_id if "concept_id" in fields else current["concept_id"]
        new_section_id = x.section_id if "section_id" in fields else current["section_id"]

        if any(val is None for val in (new_source, new_label, new_group, new_statement, new_solution)):
            raise HTTPException(400, "Required question fields cannot be null")
        new_answer_type = _validate_question_expected(new_answer_type, new_expected)
        if new_section_id is not None:
            section_record(c, mid, new_section_id)
        if new_concept_id is not None:
            if not c.execute(
                "SELECT id FROM concept_node WHERE id=? AND course_id=?",
                (new_concept_id, current["course_id"]),
            ).fetchone():
                raise HTTPException(404, "Concept not found in course")
        if new_source_id is not None:
            source_row(c, mid, new_source_id)
            duplicate = c.execute(
                "SELECT id FROM question WHERE module_id=? AND source_id=? AND source=? AND label=? AND id!=?",
                (mid, new_source_id, new_source, new_label, qid),
            ).fetchone()
            if duplicate:
                raise HTTPException(409, "This source/question reference already exists")

        c.execute(
            """UPDATE question
            SET source=?,label=?,group_name=?,statement=?,solution=?,solution_steps=?,answer_summary=?,common_trap=?,source_id=?,
                drill_tier=?,scaffolding=?,answer_type=?,expected_answer=?,tolerance=?,
                rubric_checkpoints=?,concept_id=?,section_id=?
            WHERE id=?""",
            (
                new_source,
                new_label,
                new_group,
                new_statement,
                new_solution,
                new_solution_steps,
                new_answer_summary,
                new_common_trap,
                new_source_id,
                new_tier,
                new_scaffolding,
                new_answer_type,
                new_expected.strip(),
                new_tolerance,
                new_rubric,
                new_concept_id,
                new_section_id,
                qid,
            ),
        )
        updated = rows(
            c,
            """SELECT q.id,q.module_id,q.source,q.label,q.group_name,q.statement,q.source_id,
              q.is_original,q.drill_tier,q.scaffolding,q.answer_type,q.expected_answer,q.tolerance,
              q.rubric_checkpoints,q.concept_id,q.fsrs_stability,q.fsrs_difficulty,q.fsrs_reps,
              q.fsrs_lapses,q.fsrs_state,q.fsrs_last_review,q.fsrs_next_review,q.decay_flag,
              q.answer_provenance,q.stable_id,q.uncertainties,
              q.solution_steps,q.answer_summary,q.common_trap,
              COALESCE(
                q.section_id,
                CASE
                  WHEN cn.guide_section_id IN (SELECT id FROM section WHERE module_id=q.module_id)
                  THEN cn.guide_section_id
                  ELSE NULL
                END
              ) AS section_id,
              sf.mime AS source_mime,
              sf.filename AS source_filename,
              CASE WHEN length(trim(q.solution))>0 OR length(trim(q.solution_steps))>2 THEN 1 ELSE 0 END has_solution
              FROM question q
              LEFT JOIN concept_node cn ON cn.id=q.concept_id
              LEFT JOIN source_file sf ON sf.id=q.source_id
              WHERE q.id=?""",
            (qid,),
        )[0]
        return _serialize_question_row(updated)


@app.delete("/api/questions/{qid}")
def delete_question(qid: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "question", qid)
        db_store.delete_question_records(c, qid)
    return {"ok": True}


def _weakness_rank(result: str) -> int:
    return {"Incorrect": 0, "Unable": 0, "Assisted": 1, "": 2, "Independent": 3}.get(result, 2)


def _round_robin_by_group(
    questions: list[dict],
    history: dict[int, tuple[str, int]],
    quota: int,
    item_key,
    group_key,
) -> list[int]:
    queues: dict[str, list[int]] = {}
    for q in questions:
        queues.setdefault(q["group_name"], []).append(q["id"])
    for ids in queues.values():
        ids.sort(key=item_key)
    names = sorted(queues, key=lambda name: group_key(name, queues[name]))
    ordered: list[int] = []
    while any(queues.values()) and len(ordered) < quota:
        for name in names:
            if queues[name] and len(ordered) < quota:
                ordered.append(queues[name].pop(0))
    return ordered


def choose_questions(
    questions: list[dict],
    history: dict[int, tuple[str, int]],
    quota: int,
    covered=None,
    strategy: str = "Smart",
    due_questions=None,
) -> list[int]:
    """Select up to `quota` unique question IDs according to the requested strategy.

    Strategies:
    - Smart: 6-tier priority (due weak -> uncovered in cycle -> due assisted ->
      due independent -> recent weak/assisted -> independent), rotating
      round-robin across concept groups within each tier (least-recently
      practiced groups first; oldest/lowest-ID questions first).
    - Targeted: weakest questions first (Incorrect/Unable -> Assisted -> unseen
      -> Independent), breaking ties by uncovered status, recency, and ID.
    - Coverage: uncovered questions in the current cycle first, then weakness,
      recency, and ID.
    - Exam: balanced round-robin sample across concept groups (favoring
      uncovered questions and remediation within each group), then shuffled
      with SystemRandom so exam questions appear mixed without group cues.
    """
    covered_set = set(history) if covered is None else set(covered)
    due_set = set(due_questions or ())
    limit = min(quota, len(questions))
    if limit <= 0:
        return []

    if strategy in ("Coverage", "Targeted"):
        def priority(q: dict):
            qid = q["id"]
            res, recency = history.get(qid, ("", 0))
            weakness = _weakness_rank(res)
            if strategy == "Coverage":
                return (qid in covered_set, weakness, recency, qid)
            return (weakness, qid in covered_set, recency, qid)

        return [q["id"] for q in sorted(questions, key=priority)[:limit]]

    if strategy == "Smart":
        def smart_tier(qid: int) -> int:
            status = history.get(qid, ("", 0))[0]
            if qid in due_set and status in ("Incorrect", "Unable"):
                return 0
            if qid not in covered_set:
                return 1
            if qid in due_set and status == "Assisted":
                return 2
            if qid in due_set:
                return 3
            if status in ("Incorrect", "Unable", "Assisted"):
                return 4
            return 5

        ordered: list[int] = []
        for tier_level in range(6):
            tier_questions = [q for q in questions if smart_tier(q["id"]) == tier_level]
            if not tier_questions:
                continue
            remaining = limit - len(ordered)
            ordered.extend(
                _round_robin_by_group(
                    tier_questions,
                    history,
                    remaining,
                    item_key=lambda qid: (history.get(qid, ("", 0))[1], qid),
                    group_key=lambda name, ids: (
                        max((history.get(qid, ("", 0))[1] for qid in ids), default=0),
                        name,
                    ),
                )
            )
            if len(ordered) >= limit:
                break
        return ordered

    if strategy == "Exam":
        selected = _round_robin_by_group(
            questions,
            history,
            limit,
            item_key=lambda qid: (
                qid in covered_set,
                _weakness_rank(history.get(qid, ("", 0))[0]),
                history.get(qid, ("", 0))[1],
                qid,
            ),
            group_key=lambda name, ids: (
                all(qid in covered_set for qid in ids),
                max((history[qid][1] for qid in ids if qid in history), default=0),
                name,
            ),
        )
        random.SystemRandom().shuffle(selected)
        return selected

    raise ValueError(f"Unsupported strategy: {strategy}")


def _build_question_snapshots(c, question_ids: list[int]) -> dict[int, str]:
    if not question_ids:
        return {}
    placeholders = ",".join("?" for _ in question_ids)
    q_rows = rows(
        c,
        f"""SELECT q.id,q.module_id,m.name AS module_name,q.source,q.label,q.group_name,
          q.statement,q.source_id,q.solution,q.solution_steps,q.answer_summary,q.common_trap,
          q.is_original,q.drill_tier,q.scaffolding,
          q.answer_type,q.expected_answer,q.tolerance,q.rubric_checkpoints,q.concept_id,
          cn.title AS concept_title
        FROM question q
        JOIN module m ON m.id=q.module_id
        LEFT JOIN concept_node cn ON cn.id=q.concept_id
        WHERE q.id IN ({placeholders})""",
        tuple(question_ids),
    )
    return {q["id"]: json.dumps(q) for q in q_rows}


def _hydrate_session(c, sid: int) -> dict:
    s = rows(c, "SELECT * FROM session WHERE id=?", (sid,))[0]
    s["is_interleaved"] = bool(s.get("is_interleaved"))
    s["hide_module_cues"] = bool(s.get("hide_module_cues"))
    try:
        s["source_module_ids"] = json.loads(s.get("source_module_ids") or "[]")
    except ValueError:
        s["source_module_ids"] = []
    now_dt = fsrs.utc_now()
    s["items"] = rows(
        c,
        """SELECT i.*,q.module_id AS q_module_id,m.name AS q_module_name,
          q.source,q.label,q.group_name,q.statement,q.source_id,
          q.is_original,q.drill_tier,q.scaffolding,q.answer_type,q.expected_answer,
          q.tolerance,q.rubric_checkpoints,q.concept_id,cn.title AS concept_title,
          q.fsrs_stability,q.fsrs_difficulty,q.fsrs_reps,q.fsrs_lapses,
          q.fsrs_state,q.fsrs_last_review,q.fsrs_next_review,q.decay_flag,
          q.answer_provenance,q.stable_id,q.uncertainties,
          CASE WHEN i.revealed=1 THEN q.solution ELSE NULL END solution,
          CASE WHEN i.revealed=1 THEN q.solution_steps ELSE '[]' END solution_steps,
          CASE WHEN i.revealed=1 THEN q.answer_summary ELSE '' END answer_summary,
          CASE WHEN i.revealed=1 THEN q.common_trap ELSE '' END common_trap
          FROM item i
          JOIN question q ON q.id=i.question_id
          JOIN module m ON m.id=q.module_id
          LEFT JOIN concept_node cn ON cn.id=q.concept_id
          WHERE session_id=? ORDER BY position""",
        (sid,),
    )
    for item in s["items"]:
        snapshot = item.pop("snapshot", None)
        q_mod_id = item.pop("q_module_id", None)
        q_mod_name = item.pop("q_module_name", None)
        item["module_id"] = q_mod_id
        item["module_name"] = q_mod_name
        if snapshot:
            saved = json.loads(snapshot)
            for k, v in saved.items():
                if k not in ("id", "solution", "solution_steps", "answer_summary", "common_trap", "expected_answer"):
                    item[k] = v
            saved_steps = math_format.parse_solution_steps_json(saved.get("solution_steps"))
            item["has_solution"] = bool((saved.get("solution") or "").strip() or saved_steps)
            item["solution"] = saved["solution"] if item["revealed"] else None
            item["solution_steps"] = saved_steps if item["revealed"] else []
            item["answer_summary"] = (saved.get("answer_summary") or "") if item["revealed"] else ""
            item["common_trap"] = (saved.get("common_trap") or "") if item["revealed"] else ""
            item["has_expected_answer"] = bool((saved.get("expected_answer") or "").strip())
        else:
            q_sol_row = c.execute(
                "SELECT solution, solution_steps FROM question WHERE id=?", (item["question_id"],)
            ).fetchone()
            item["has_solution"] = bool(
                q_sol_row
                and (
                    (q_sol_row["solution"] or "").strip()
                    or math_format.parse_solution_steps_json(q_sol_row["solution_steps"])
                )
            )
            item["solution_steps"] = (
                math_format.parse_solution_steps_json(item.get("solution_steps"))
                if item["revealed"]
                else []
            )
            item["answer_summary"] = (item.get("answer_summary") or "") if item["revealed"] else ""
            item["common_trap"] = (item.get("common_trap") or "") if item["revealed"] else ""
            item["has_expected_answer"] = bool((item.get("expected_answer") or "").strip())
        item.pop("expected_answer", None)
        raw_rubric = item.get("rubric_checkpoints")
        if isinstance(raw_rubric, str):
            try:
                item["rubric_checkpoints"] = json.loads(raw_rubric)
            except ValueError:
                item["rubric_checkpoints"] = []
        item["retrievability"] = fsrs.retrievability(
            float(item.get("fsrs_stability") or 0.0),
            item.get("fsrs_last_review"),
            now_dt,
        )
        raw_implicit = item.pop("implicit_refreshes", "[]")
        if isinstance(raw_implicit, str):
            try:
                parsed_implicit = json.loads(raw_implicit or "[]")
                item["refreshed_prerequisites"] = parsed_implicit if isinstance(parsed_implicit, list) else []
            except ValueError:
                item["refreshed_prerequisites"] = []
        elif isinstance(raw_implicit, list):
            item["refreshed_prerequisites"] = raw_implicit
        else:
            item["refreshed_prerequisites"] = []
        item["next_review"] = item.get("fsrs_next_review")
        item["stability"] = float(item.get("fsrs_stability") or 0.0)
        item["difficulty"] = float(item.get("fsrs_difficulty") or 5.0)
        item["decay_flag"] = bool(item.get("decay_flag"))
        item["concept_review_opened"] = bool(item.get("concept_review_opened"))

        # Mask module/topic cues during active interleaved cold-start practice until revealed/graded.
        should_hide_cues = (
            s["hide_module_cues"]
            and not s["outcome"]
            and item["result"] == "Pending"
            and not item["revealed"]
        )
        if should_hide_cues:
            item["cues_hidden"] = True
            item["module_name"] = None
            item["module_id"] = None
            item["group_name"] = "Hidden until revealed"
            item["concept_title"] = None
        else:
            item["cues_hidden"] = False

    s["summary"] = dojo_service.build_session_summary(c, s, s["items"])
    return s


@app.post("/api/modules/{mid}/sessions")
def start_session(mid: int, x: Start):
    with db() as c:
        mod = c.execute("SELECT id, course_id FROM module WHERE id=?", (mid,)).fetchone()
        if not mod:
            raise HTTPException(404, "Record not found")
        c.execute("BEGIN IMMEDIATE")
        old = c.execute(
            "SELECT id FROM session WHERE module_id=? AND is_interleaved=0 AND outcome IS NULL ORDER BY id DESC",
            (mid,),
        ).fetchone()
        if old and not x.replace_active:
            return {"id": old["id"]}
        if old:
            # Preserve recorded attempts and reveals; do not assess the module.
            c.execute("UPDATE session SET outcome='Ended early',completed=CURRENT_TIMESTAMP WHERE id=?", (old["id"],))

        if x.mode == "original_bank":
            questions = rows(
                c,
                "SELECT id,group_name,module_id,concept_id FROM question WHERE module_id=? AND is_original=1 ORDER BY group_name,id",
                (mid,),
            )
            if not questions:
                raise HTTPException(400, "Add homework or quiz questions first")
        else:
            questions = rows(
                c,
                """SELECT id,module_id,group_name,is_original,drill_tier,scaffolding,concept_id,
                  fsrs_stability,fsrs_difficulty,fsrs_reps,fsrs_lapses,fsrs_state,
                  fsrs_last_review,fsrs_next_review,decay_flag
                FROM question WHERE module_id=? ORDER BY id""",
                (mid,),
            )
            if not questions:
                raise HTTPException(400, "Add drills or questions to this module first")

        available = questions
        if x.groups:
            known = {q["group_name"] for q in questions}
            if not set(x.groups) <= known:
                raise HTTPException(400, "Unknown concept group")
            available = [q for q in available if q["group_name"] in x.groups]
        if x.concept_ids:
            cid_set = set(x.concept_ids)
            available = [q for q in available if q.get("concept_id") in cid_set]
        if x.tiers:
            tier_set = set(x.tiers)
            available = [q for q in available if q.get("drill_tier") in tier_set]
        if x.scaffolding != "all":
            available = [q for q in available if q.get("scaffolding") == x.scaffolding]
        if not available:
            raise HTTPException(400, "No questions or drills match the selected filters")

        cycle = c.execute("SELECT coalesce(max(cycle),1) FROM session WHERE module_id=?", (mid,)).fetchone()[0]
        if x.mode == "original_bank":
            history = {}
            for i in rows(
                c,
                "SELECT i.question_id,i.result,i.session_id FROM item i JOIN session s ON s.id=i.session_id "
                "WHERE s.module_id=? AND i.result NOT IN ('Pending','Skipped') ORDER BY i.session_id",
                (mid,),
            ):
                history[i["question_id"]] = (i["result"], i["session_id"])
            covered = {
                row[0]
                for row in c.execute(
                    """SELECT DISTINCT i.question_id FROM item i JOIN session s ON s.id=i.session_id
                    WHERE s.module_id=? AND s.cycle=? AND i.result NOT IN ('Pending','Skipped')""",
                    (mid, cycle),
                )
            }
            if all(q["id"] in covered for q in questions):
                cycle += 1
                covered = set()
            due_questions = question_due(c, mid)
            selected = choose_questions(available, history, x.quota, covered, x.strategy, due_questions)
        else:
            selected = dojo_service.choose_cold_start_items(c, available, x.quota)

        default_persona: sparring.SparringPersona = (
            x.sparring_persona
            or (
                "exam_grader"
                if x.strategy == "Exam"
                else ("cold_start_derivation" if x.mode == "cold_start_sparring" else "standard_tutor")
            )
        )
        sid = c.execute(
            """INSERT INTO session(module_id,course_id,cycle,strategy,dojo_mode,is_interleaved,hide_module_cues,source_module_ids,sparring_persona)
            VALUES(?,?,?,?,?,0,0,?,?)""",
            (mid, mod["course_id"], cycle, x.strategy, x.mode, json.dumps([mid]), default_persona),
        ).lastrowid
        snapshots = _build_question_snapshots(c, selected)
        c.executemany(
            "INSERT INTO item(session_id,question_id,position,snapshot,sparring_persona) VALUES(?,?,?,?,?)",
            [(sid, q, n, snapshots[q], default_persona) for n, q in enumerate(selected)],
        )
        return {"id": sid, "mode": x.mode, "sparring_persona": default_persona}


@app.post("/api/courses/{cid}/dojo/interleaved-sessions")
def start_interleaved_session(cid: int, x: InterleavedSessionStart):
    """Create a persisted cross-module interleaved session with optional hidden module/topic cues."""
    with db() as c:
        require(c, "course", cid)
        c.execute("BEGIN IMMEDIATE")
        old = c.execute(
            "SELECT id FROM session WHERE course_id=? AND is_interleaved=1 AND outcome IS NULL ORDER BY id DESC",
            (cid,),
        ).fetchone()
        if old and not x.replace_active:
            return {"id": old["id"], "is_interleaved": True, "mode": x.mode}
        if old:
            c.execute("UPDATE session SET outcome='Ended early',completed=CURRENT_TIMESTAMP WHERE id=?", (old["id"],))

        course_mods = rows(c, "SELECT id FROM module WHERE course_id=? ORDER BY position ASC, id ASC", (cid,))
        valid_mod_ids = {m["id"] for m in course_mods}
        if x.module_ids:
            if not set(x.module_ids) <= valid_mod_ids:
                raise HTTPException(400, "Module does not belong to this course")
            target_mod_ids = x.module_ids
        else:
            target_mod_ids = [m["id"] for m in course_mods]
        if not target_mod_ids:
            raise HTTPException(400, "Create at least one module first")

        placeholders = ",".join("?" for _ in target_mod_ids)
        orig_filter = " AND q.is_original=1" if x.mode == "original_bank" else ""
        candidates = rows(
            c,
            f"""SELECT q.id,q.module_id,q.group_name,q.is_original,q.drill_tier,q.scaffolding,
              q.concept_id,q.fsrs_stability,q.fsrs_difficulty,q.fsrs_reps,q.fsrs_lapses,
              q.fsrs_state,q.fsrs_last_review,q.fsrs_next_review,q.decay_flag
            FROM question q
            WHERE q.module_id IN ({placeholders}){orig_filter}
            ORDER BY q.module_id, q.id""",
            tuple(target_mod_ids),
        )
        if not candidates:
            raise HTTPException(
                400,
                "No original HW/Quiz questions found in selected modules"
                if x.mode == "original_bank"
                else "No drills or questions found in selected modules",
            )

        if x.concept_ids:
            cid_set = set(x.concept_ids)
            candidates = [q for q in candidates if q.get("concept_id") in cid_set]
        if x.tiers and x.mode == "cold_start_sparring":
            tier_set = set(x.tiers)
            candidates = [q for q in candidates if q.get("drill_tier") in tier_set]
        if x.scaffolding != "all" and x.mode == "cold_start_sparring":
            candidates = [q for q in candidates if q.get("scaffolding") == x.scaffolding]
        if not candidates:
            raise HTTPException(400, "No questions or drills match the selected filters")

        if x.mode == "original_bank":
            # Round-robin across modules, then shuffle with SystemRandom for true interleaving.
            by_mod: dict[int, list[int]] = {}
            for q in candidates:
                by_mod.setdefault(q["module_id"], []).append(q["id"])
            selected: list[int] = []
            limit = min(x.quota, len(candidates))
            while len(selected) < limit and any(by_mod.values()):
                for mid in target_mod_ids:
                    if by_mod.get(mid) and len(selected) < limit:
                        selected.append(by_mod[mid].pop(0))
            random.SystemRandom().shuffle(selected)
        else:
            selected = dojo_service.choose_cold_start_items(
                c, candidates, x.quota, interleave_modules=True
            )

        used_modules = sorted({q["module_id"] for q in candidates if q["id"] in set(selected)})
        default_persona: sparring.SparringPersona = (
            x.sparring_persona
            or (
                "exam_grader"
                if x.strategy == "Exam"
                else ("cold_start_derivation" if x.mode == "cold_start_sparring" else "standard_tutor")
            )
        )
        sid = c.execute(
            """INSERT INTO session(
                module_id,course_id,cycle,strategy,dojo_mode,is_interleaved,hide_module_cues,source_module_ids,sparring_persona
            ) VALUES(NULL,?,1,?,?,1,?,?,?)""",
            (cid, x.strategy, x.mode, int(x.hide_module_cues), json.dumps(used_modules), default_persona),
        ).lastrowid
        snapshots = _build_question_snapshots(c, selected)
        c.executemany(
            "INSERT INTO item(session_id,question_id,position,snapshot,sparring_persona) VALUES(?,?,?,?,?)",
            [(sid, q, n, snapshots[q], default_persona) for n, q in enumerate(selected)],
        )
        return {
            "id": sid,
            "is_interleaved": True,
            "mode": x.mode,
            "hide_module_cues": x.hide_module_cues,
            "sparring_persona": default_persona,
        }


@app.get("/api/courses/{cid}/dojo/interleaved-sessions")
def list_interleaved_sessions(cid: int):
    with db() as c:
        require(c, "course", cid)
        sessions = rows(
            c,
            "SELECT * FROM session WHERE course_id=? AND is_interleaved=1 ORDER BY id DESC LIMIT 30",
            (cid,),
        )
        for s in sessions:
            s["is_interleaved"] = bool(s["is_interleaved"])
            s["hide_module_cues"] = bool(s["hide_module_cues"])
            try:
                s["source_module_ids"] = json.loads(s.get("source_module_ids") or "[]")
            except ValueError:
                s["source_module_ids"] = []
        return sessions


@app.get("/api/courses/{cid}/dojo/interleaved-sessions/active")
def active_interleaved_session(cid: int):
    with db() as c:
        require(c, "course", cid)
        row = c.execute(
            "SELECT id FROM session WHERE course_id=? AND is_interleaved=1 AND outcome IS NULL ORDER BY id DESC LIMIT 1",
            (cid,),
        ).fetchone()
        if not row:
            return {"session": None}
        return {"session": _hydrate_session(c, row["id"])}


@app.get("/api/sessions/{sid}")
def session(sid: int):
    with db() as c:
        require(c, "session", sid)
        return _hydrate_session(c, sid)


def active(c, sid: int, qid: int):
    row = c.execute(
        "SELECT i.*,s.outcome,s.strategy FROM item i JOIN session s ON s.id=i.session_id WHERE session_id=? AND question_id=?",
        (sid, qid),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Question not in session")
    if row["outcome"]:
        raise HTTPException(409, "Session finished")
    return row


@app.post("/api/sessions/{sid}/items/{qid}/check")
def check_session_item(sid: int, qid: int, x: DojoAnswerCheck):
    """Deterministic in-Dojo SymPy/arithmetic answer check when expected_answer is configured."""
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        item = active(c, sid, qid)
        if item["strategy"] == "Exam":
            raise HTTPException(409, "Answer verification is unavailable during exam practice")
        expected = ""
        ans_type = "Exact"
        tolerance = 0.0
        if item["snapshot"]:
            saved = json.loads(item["snapshot"])
            expected = saved.get("expected_answer") or ""
            ans_type = saved.get("answer_type") or "Exact"
            tolerance = float(saved.get("tolerance") or 0.0)
        if not expected:
            q = c.execute(
                "SELECT expected_answer, answer_type, tolerance FROM question WHERE id=?",
                (qid,),
            ).fetchone()
            if q:
                expected = q["expected_answer"] or ""
                ans_type = q["answer_type"] or "Exact"
                tolerance = float(q["tolerance"] or 0.0)
        verdict, feedback = answer_check.check(x.answer, expected, ans_type, tolerance)
        c.execute(
            "UPDATE item SET checked_answer=?, check_verdict=?, check_feedback=? WHERE session_id=? AND question_id=?",
            (x.answer, verdict, feedback, sid, qid),
        )
        return {"verdict": verdict, "feedback": feedback, "answer_type": ans_type}


@app.get("/api/sessions/{sid}/items/{qid}/concept-review")
def item_concept_review(sid: int, qid: int, concept_id: int | None = None):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        try:
            return dojo_service.get_item_concept_review(
                c,
                session_id=sid,
                question_id=qid,
                concept_id=concept_id,
            )
        except dojo_service.ConceptReviewError as exc:
            raise HTTPException(exc.status_code, exc.detail) from None


@app.post("/api/sessions/{sid}/items/{qid}/reveal")
def reveal(sid: int, qid: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        item = c.execute(
            "SELECT i.*,s.strategy,s.outcome FROM item i JOIN session s ON s.id=i.session_id "
            "WHERE i.session_id=? AND i.question_id=?",
            (sid, qid),
        ).fetchone()
        if not item:
            raise HTTPException(404, "Question not in session")
        if item["strategy"] == "Exam":
            if not item["outcome"] or item["outcome"] == "Ended early":
                raise HTTPException(409, "Solutions are unavailable during exam practice")
        elif item["outcome"]:
            raise HTTPException(409, "Session finished")
        if item["snapshot"]:
            snap = json.loads(item["snapshot"])
            solution = snap.get("solution") or ""
            solution_steps = math_format.parse_solution_steps_json(snap.get("solution_steps"))
            answer_summary = snap.get("answer_summary") or ""
            common_trap = snap.get("common_trap") or ""
        else:
            q_row = c.execute(
                "SELECT solution, solution_steps, answer_summary, common_trap FROM question WHERE id=?",
                (qid,),
            ).fetchone()
            solution = q_row["solution"] or ""
            solution_steps = math_format.parse_solution_steps_json(q_row["solution_steps"])
            answer_summary = q_row["answer_summary"] or ""
            common_trap = q_row["common_trap"] or ""
        if not solution.strip() and not solution_steps:
            raise HTTPException(409, "No saved solution")
        if not solution.strip() and solution_steps:
            solution = math_format.render_solution_markdown(
                "",
                solution_steps=solution_steps,
                answer_summary=answer_summary,
                common_trap=common_trap,
            )
        c.execute("UPDATE item SET revealed=1 WHERE session_id=? AND question_id=?", (sid, qid))
        return {
            "solution": solution,
            "solution_steps": solution_steps,
            "answer_summary": answer_summary,
            "common_trap": common_trap,
        }


@app.put("/api/sessions/{sid}/items/{qid}")
def result(sid: int, qid: int, x: Result):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        active(c, sid, qid)
        # Paper-first self-report; viewing answer for checking is not automatically a hint.
        return dojo_service.record_attempt_and_schedule(
            c,
            session_id=sid,
            question_id=qid,
            result=x.result,
            confidence_pre=x.confidence_pre,
            duration_seconds=x.duration_seconds,
            rubric_score=x.rubric_score,
            error_tag=x.error_tag,
            mistake_note=x.mistake_note,
            hints_used=x.hints_used,
        )


@app.post("/api/sessions/{sid}/finish")
def finish(sid: int, x: Finish):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "session", sid)
        s = c.execute("SELECT * FROM session WHERE id=?", (sid,)).fetchone()
        if s["outcome"]:
            raise HTTPException(409, "Session finished")
        if x.outcome != "Partial" and c.execute(
            "SELECT 1 FROM item WHERE session_id=? AND result='Pending'", (sid,)
        ).fetchone():
            raise HTTPException(400, "Record results or skips first")
        if x.outcome == "Partial":
            c.execute("UPDATE session SET notes=? WHERE id=?", (x.notes, sid))
            return {"ok": True, "resumable": True}
        if x.outcome == "Reviewed" and not c.execute(
            "SELECT 1 FROM item WHERE session_id=? AND result NOT IN ('Pending','Skipped')", (sid,)
        ).fetchone():
            raise HTTPException(400, "Attempt at least one question")
        days = {"Reviewed": 7, "Needs more review": 2, "Needs relearning": 1}[x.outcome]
        due_date = (db_store.utc_today() + timedelta(days=days)).isoformat()
        c.execute("UPDATE session SET outcome=?,notes=?,completed=CURRENT_TIMESTAMP WHERE id=?", (x.outcome, x.notes, sid))
        if s["module_id"] is not None:
            c.execute("UPDATE module SET status=?,due=? WHERE id=?", (x.outcome, due_date, s["module_id"]))
        verification = dojo_service.evaluate_verify_session(c, sid)
        hydrated = _hydrate_session(c, sid)
        result = {"ok": True, "summary": hydrated["summary"], "verification": verification}
    daily_life.signal("dojo", f"dojo:{sid}")
    return result


@app.post("/api/modules/{mid}/ai")
def ai_task(mid: int, x: ai.AIRequest, section_id: int | None = None):
    with db() as c:
        require(c, "module", mid)
        context = ""
        if x.task == "tutor":
            row = c.execute("SELECT guide FROM section WHERE id=? AND module_id=?", (section_id, mid)).fetchone()
            if not row:
                raise HTTPException(404, "Select a section in this module")
            turns = rows(c, "SELECT question,answer FROM tutor_turn WHERE section_id=? ORDER BY id DESC LIMIT 4", (section_id,))
            context = json.dumps({"guide": row[0], "recent_turns": list(reversed(turns))}, ensure_ascii=False)
            if len(context) > 40000:
                context = json.dumps(
                    {"guide": row[0][:30000], "recent_turns": [], "notice": "Guide truncated; earlier turns omitted."},
                    ensure_ascii=False,
                )
    try:
        res = ai.infer(x, context)
    except (ValueError, httpx.HTTPError) as e:
        raise HTTPException(
            400,
            str(e) if isinstance(e, ValueError) else "Provider request failed; check configuration and usage dashboard",
        ) from None
    with db() as c:
        c.execute(
            "INSERT INTO ai_event(module_id,task,model,usage) VALUES(?,?,?,?)",
            (mid, x.task, res["model"], json.dumps(res["usage"])),
        )
        if x.task == "tutor":
            c.execute("INSERT INTO tutor_turn(section_id,question,answer) VALUES(?,?,?)", (section_id, x.text, res["text"]))
    return res


@app.get("/api/sections/{sid}/tutor")
def tutor_history(sid: int):
    with db() as c:
        require(c, "section", sid)
        return rows(c, "SELECT * FROM tutor_turn WHERE section_id=? ORDER BY id", (sid,))


@app.get("/api/modules/{mid}/ai-usage")
def ai_usage(mid: int):
    with db() as c:
        require(c, "module", mid)
        events = rows(c, "SELECT * FROM ai_event WHERE module_id=? ORDER BY id DESC", (mid,))
        for event in events:
            event["usage"] = json.loads(event["usage"])
        return events


def load_budget(c):
    row = c.execute("SELECT settings FROM budget_settings WHERE id=1").fetchone()
    return budget.BudgetSettings.model_validate_json(row[0]) if row else budget.BudgetSettings()


@app.get("/api/budget")
def budget_summary():
    # SQLite timestamps are UTC; calendar month uses the same convention.
    with db() as c:
        month = c.execute("SELECT strftime('%Y-%m','now')").fetchone()[0]
        events = rows(c, "SELECT model,task,usage FROM ai_event WHERE substr(created,1,7)=? ORDER BY id", (month,))
        for event in events:
            event["usage"] = json.loads(event["usage"])
        return budget.summarize(events, load_budget(c), month)


@app.put("/api/budget")
def save_budget(x: budget.BudgetSettings):
    with db() as c:
        c.execute(
            "INSERT INTO budget_settings(id,settings) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET settings=excluded.settings",
            (x.model_dump_json(),),
        )
        return {"ok": True}


@app.get("/api/ai/routing")
def get_ai_routing():
    with db() as c:
        return ai_gateway.load_routing_settings(c).model_dump()


@app.put("/api/ai/routing")
def update_ai_routing(x: ai_gateway.RoutingSettings):
    with db() as c:
        saved = ai_gateway.save_routing_settings(c, x)
        return saved.model_dump()


MAX_SOURCE_BYTES = 15 * 1024 * 1024


def source_row(c, mid: int, sid: int):
    row = c.execute("SELECT * FROM source_file WHERE module_id=? AND id=?", (mid, sid)).fetchone()
    if not row:
        raise HTTPException(404, "Source not found in module")
    return row


SAFE_SOURCE_MIMES = bundle_import.SAFE_SOURCE_MIMES


def _safe_inline_filename(name: str) -> str:
    cleaned = "".join(ch if 32 <= ord(ch) < 127 and ch not in {'"', "\\", "\r", "\n"} else "_" for ch in (name or "source"))
    return cleaned[:200] or "source"


class SourceAIRequest(ai.AIRequest):
    page_start: int | None = None
    page_end: int | None = None


def _prepare_source_attachment(
    row,
    page_start: int | None,
    page_end: int | None,
) -> tuple[tuple[str, str, bytes], str]:
    raw = load_source_bytes(row)
    filename = row["filename"]
    mime = row["mime"]
    if page_start is None and page_end is None:
        return (filename, mime, raw), ""
    if mime != "application/pdf":
        raise HTTPException(400, "Page range slicing is only supported for PDF sources")
    try:
        sliced, total, (resolved_start, resolved_end) = pdf_utils.slice_pdf_pages(raw, page_start, page_end)
    except ValueError as err:
        raise HTTPException(400, str(err)) from None
    note = f" (sliced to pages {resolved_start}-{resolved_end} of {total})"
    return (filename, mime, sliced), note


@app.get("/api/modules/{mid}/sources")
def sources(mid: int):
    with db() as c:
        require(c, "module", mid)
        items = rows(
            c,
            "SELECT id,filename,mime,digest,"
            "CASE WHEN size>0 THEN size ELSE length(raw) END AS size,"
            "blob_path,page_count,created FROM source_file WHERE module_id=? ORDER BY id",
            (mid,),
        )
        for item in items:
            if item["mime"] == "application/pdf" and item["page_count"] is None:
                full_row = c.execute("SELECT * FROM source_file WHERE id=?", (item["id"],)).fetchone()
                try:
                    raw_bytes = db_store.read_source_bytes(DB, full_row)
                    detected = pdf_utils.detect_page_count(raw_bytes, item["mime"])
                except (FileNotFoundError, ValueError):
                    detected = None
                if detected is not None:
                    c.execute("UPDATE source_file SET page_count=? WHERE id=?", (detected, item["id"]))
                    item["page_count"] = detected
        return items


@app.post("/api/modules/{mid}/sources")
def upload_source(mid: int, file: UploadFile = File(...)):
    raw = file.file.read(MAX_SOURCE_BYTES + 1)
    if len(raw) > MAX_SOURCE_BYTES:
        raise HTTPException(413, "Source exceeds 15 MiB")
    filename = Path(file.filename or "source").name[:200]
    if raw.startswith(b"%PDF-"):
        mime = "application/pdf"
    elif raw.startswith(b"\x89PNG\r\n\x1a\n"):
        mime = "image/png"
    elif raw.startswith(b"\xff\xd8\xff"):
        mime = "image/jpeg"
    elif len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        mime = "image/webp"
    elif filename.lower().endswith(".svg"):
        try:
            raw = bundle_import.sanitize_svg(raw)
        except bundle_import.BundleValidationError as err:
            raise HTTPException(415, err.message) from None
        mime = "image/svg+xml"
    else:
        raise HTTPException(415, "Only PDF, PNG, JPEG, WEBP, and SVG supported")
    # Display name only; binary stored content-addressed under local-data/blobs/<sha256>.
    digest = hashlib.sha256(raw).hexdigest()
    page_count = pdf_utils.detect_page_count(raw, mime)
    with db() as c:
        require(c, "module", mid)
        blob_path = db_store.write_blob(DB, digest, raw)
        c.execute(
            "INSERT OR IGNORE INTO source_file(module_id,filename,mime,digest,raw,blob_path,size,page_count) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (mid, filename, mime, digest, b"", blob_path, len(raw), page_count),
        )
        row = c.execute(
            "SELECT id, page_count FROM source_file WHERE module_id=? AND digest=?",
            (mid, digest),
        ).fetchone()
        if row["page_count"] is None and page_count is not None:
            c.execute("UPDATE source_file SET page_count=? WHERE id=?", (page_count, row["id"]))
            resolved_pages = page_count
        else:
            resolved_pages = row["page_count"]
        return {"id": row["id"], "page_count": resolved_pages}


@app.get("/api/sources/{sid}/file")
def source_file_stream(sid: int):
    """Serve source binary/text inline for embedded split-pane PDF/image/text viewing."""
    with db() as c:
        row = c.execute("SELECT * FROM source_file WHERE id=?", (sid,)).fetchone()
        if not row:
            raise HTTPException(404, "Source not found")
        mime = row["mime"]
        if mime not in SAFE_SOURCE_MIMES:
            raise HTTPException(415, "Unsupported source media type")
        data = load_source_bytes(row)
        safe_name = _safe_inline_filename(row["filename"])
        headers = {
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
            "Content-Disposition": f'inline; filename="{safe_name}"',
        }
        if mime == "image/svg+xml":
            headers["Content-Security-Policy"] = "sandbox"
        media_type = f"{mime}; charset=utf-8" if mime in ("text/plain", "text/markdown") else mime
        return Response(
            data,
            media_type=media_type,
            headers=headers,
        )


@app.delete("/api/sources/{sid}")
def delete_source(sid: int):
    unreferenced: list[str] = []
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "source_file", sid)
        blob_paths = db_store.delete_source_records(c, sid)
        unreferenced = db_store.find_unreferenced_blobs(c, blob_paths)
    db_store.remove_blob_files(DB, unreferenced)
    return {"ok": True}


@app.get("/api/modules/{mid}/sources/{sid}/content")
def source_content(mid: int, sid: int):
    with db() as c:
        row = source_row(c, mid, sid)
        mime = row["mime"]
        if mime not in SAFE_SOURCE_MIMES:
            raise HTTPException(415, "Unsupported source media type")
        data = load_source_bytes(row)
        safe_name = _safe_inline_filename(row["filename"])
        headers = {
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
            "Content-Disposition": f'inline; filename="{safe_name}"',
        }
        if mime == "image/svg+xml":
            headers["Content-Security-Policy"] = "sandbox"
        media_type = f"{mime}; charset=utf-8" if mime in ("text/plain", "text/markdown") else mime
        return Response(
            data,
            media_type=media_type,
            headers=headers,
        )


@app.post("/api/modules/{mid}/sources/{sid}/ai")
def source_ai(mid: int, sid: int, x: SourceAIRequest):
    if not x.allow_cloud:
        raise HTTPException(400, "Explicit cloud permission required")
    if x.task not in ("plan", "guide", "questions"):
        raise HTTPException(400, "Unsupported source operation")
    with db() as c:
        row = source_row(c, mid, sid)
        attachment, range_note = _prepare_source_attachment(row, x.page_start, x.page_end)
    try:
        res = ai.infer(
            x,
            f"Use only the attached source{range_note}; identify missing information.",
            attachment,
        )
    except (ValueError, httpx.HTTPError) as e:
        raise HTTPException(
            400,
            str(e) if isinstance(e, ValueError) else "Provider request failed; check model capabilities and usage dashboard",
        ) from None
    with db() as c:
        c.execute(
            "INSERT INTO ai_event(module_id,task,model,usage) VALUES(?,?,?,?)",
            (mid, x.task, res["model"], json.dumps(res["usage"])),
        )
    return res


class ApprovedSection(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    assigned_problems: list[str] = Field(default_factory=list, max_length=200)


class ApprovedPlan(BaseModel):
    sections: list[ApprovedSection] = Field(min_length=1, max_length=100)


@app.post("/api/modules/{mid}/approve-plan")
def approve_plan(mid: int, x: ApprovedPlan):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "module", mid)
        added = 0
        for section in x.sections:
            name = section.name.strip()
            if not name:
                raise HTTPException(400, "Blank section name")
            old = c.execute("SELECT id FROM section WHERE module_id=? AND name=?", (mid, name)).fetchone()
            if old:
                continue  # never overwrite existing approved records
            c.execute(
                "INSERT INTO section(module_id,name,assigned_problems) VALUES(?,?,?)",
                (mid, name, json.dumps(section.assigned_problems)),
            )
            added += 1
        return {"added": added}


@app.get("/api/sections/{sid}/revisions")
def revisions(sid: int):
    with db() as c:
        require(c, "section", sid)
        return rows(c, "SELECT * FROM guide_revision WHERE section_id=? ORDER BY id DESC", (sid,))


class SolutionEdit(BaseModel):
    solution: str = Field(default="", max_length=100000)
    solution_steps: list[SolutionStepItem] | None = Field(default=None, max_length=60)
    answer_summary: str | None = Field(default=None, max_length=4000)
    common_trap: str | None = Field(default=None, max_length=4000)


@app.put("/api/modules/{mid}/questions/{qid}/solution")
def save_solution(mid: int, qid: int, x: SolutionEdit):
    if not x.solution.strip() and not (x.solution_steps and len(x.solution_steps) > 0):
        raise HTTPException(422, "Solution text or solution_steps required")
    with db() as c:
        row = c.execute(
            "SELECT id, solution, solution_steps, answer_summary, common_trap FROM question WHERE module_id=? AND id=?",
            (mid, qid),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Question not found")
        fields = x.model_fields_set
        if "solution_steps" in fields and x.solution_steps is not None:
            new_steps = json.dumps([s.model_dump() for s in x.solution_steps])
        elif x.solution != row["solution"]:
            new_steps = "[]"
        else:
            new_steps = row["solution_steps"]
        new_ans = x.answer_summary if "answer_summary" in fields and x.answer_summary is not None else row["answer_summary"]
        new_trap = x.common_trap if "common_trap" in fields and x.common_trap is not None else row["common_trap"]
        c.execute(
            "UPDATE question SET solution=?, solution_steps=?, answer_summary=?, common_trap=? WHERE id=?",
            (x.solution, new_steps, new_ans, new_trap, qid),
        )
        return {"ok": True}


@app.post("/api/modules/{mid}/questions/{qid}/draft-solution")
def draft_solution(mid: int, qid: int, x: ai.AIRequest):
    if not x.allow_cloud or x.task != "solution":
        raise HTTPException(400, "Explicit permission and solution task required")
    with db() as c:
        row = c.execute("SELECT statement,source_id FROM question WHERE module_id=? AND id=?", (mid, qid)).fetchone()
        if not row:
            raise HTTPException(404, "Question not found")
        context = row["statement"]
        attachment = None
        if row["source_id"]:
            src = source_row(c, mid, row["source_id"])
            attachment = (src["filename"], src["mime"], load_source_bytes(src))
    try:
        res = ai.infer(x, context, attachment)
    except (ValueError, httpx.HTTPError) as e:
        raise HTTPException(400, str(e) if isinstance(e, ValueError) else "Provider request failed") from None
    with db() as c:
        c.execute(
            "INSERT INTO ai_event(module_id,task,model,usage) VALUES(?,?,?,?)",
            (mid, x.task, res["model"], json.dumps(res["usage"])),
        )
    return res


@app.get("/api/modules/{mid}/questions/{qid}/solution")
def get_solution(mid: int, qid: int):
    """Assignment review only; Dojo continues to use its recorded reveal endpoint."""
    with db() as c:
        row = c.execute(
            "SELECT solution, solution_steps, answer_summary, common_trap, expected_answer "
            "FROM question WHERE module_id=? AND id=?",
            (mid, qid),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Question not found")
        return {
            "solution": row["solution"] or "",
            "solution_steps": math_format.parse_solution_steps_json(row["solution_steps"]),
            "answer_summary": row["answer_summary"] or "",
            "common_trap": row["common_trap"] or "",
            "expected_answer": row["expected_answer"] or "",
        }


@app.get("/api/courses/{cid}/dojo")
def dojo_overview(cid: int):
    """Course-wide review summaries without loading question text or solutions."""
    with db() as c:
        require(c, "course", cid)
        now_dt = fsrs.utc_now()
        now_iso = fsrs.format_iso(now_dt)
        mod_list = rows(c, "SELECT id,name,status,due,position FROM module WHERE course_id=? ORDER BY position ASC, id ASC", (cid,))
        task_counts = dojo_service.review_task_counts_by_module(c, course_id=cid)
        for m in mod_list:
            mid = m["id"]
            open_rt, open_p0_rt = task_counts.get(mid, (0, 0))
            m["open_review_task_count"] = open_rt
            m["open_p0_review_task_count"] = open_p0_rt
            history = rows(
                c,
                "SELECT id,created,completed,outcome,cycle,strategy,dojo_mode FROM session WHERE module_id=? AND is_interleaved=0 ORDER BY id DESC",
                (mid,),
            )
            cycle = max((s["cycle"] for s in history), default=1)
            m["cycle"] = cycle
            m["history"] = history
            m["active_session"] = next((s["id"] for s in history if s["outcome"] is None), None)
            m["last_review"] = next(
                (s["completed"] or s["created"] for s in history if s["outcome"] in ("Reviewed", "Needs more review", "Needs relearning")),
                None,
            )
            m["concepts"] = concept_summary(c, mid)
            m["questions_due"] = len(question_due(c, mid))
            m["question_count"] = c.execute("SELECT count(*) FROM question WHERE module_id=?", (mid,)).fetchone()[0]
            m["original_count"] = c.execute("SELECT count(*) FROM question WHERE module_id=? AND is_original=1", (mid,)).fetchone()[0]
            m["drill_count"] = c.execute("SELECT count(*) FROM question WHERE module_id=? AND is_original=0", (mid,)).fetchone()[0]
            m["fsrs_due_count"] = c.execute(
                "SELECT count(*) FROM question WHERE module_id=? AND fsrs_next_review IS NOT NULL AND fsrs_next_review<=?",
                (mid, now_iso),
            ).fetchone()[0]
            gate = dojo_service.evaluate_dojo_gate(c, mid, now=now_dt)
            m["dojo_gate_status"] = gate["gate_status"]
            m["decayed_concept_count"] = gate["decayed_count"]
            m["open_p0_count"] = gate["open_p0_count"]
            m["covered"] = c.execute(
                """SELECT count(DISTINCT i.question_id) FROM item i JOIN session s ON s.id=i.session_id
                JOIN question q ON q.id=i.question_id
                WHERE s.module_id=? AND q.module_id=? AND i.result NOT IN ('Pending','Skipped')""",
                (mid, mid),
            ).fetchone()[0]
            m["cycle_covered"] = c.execute(
                """SELECT count(DISTINCT i.question_id) FROM item i JOIN session s ON s.id=i.session_id
                JOIN question q ON q.id=i.question_id
                WHERE s.module_id=? AND q.module_id=? AND s.cycle=? AND i.result NOT IN ('Pending','Skipped')""",
                (mid, mid, cycle),
            ).fetchone()[0]
        return mod_list


@app.get("/api/modules/{mid}/dojo-gate")
def module_dojo_gate(mid: int):
    with db() as c:
        require(c, "module", mid)
        return dojo_service.evaluate_dojo_gate(c, mid)


@app.get("/api/courses/{cid}/concepts")
def list_concepts(cid: int, module_id: int | None = None):
    with db() as c:
        require(c, "course", cid)
        return dojo_service.list_course_concepts(c, cid, module_id=module_id)


@app.post("/api/courses/{cid}/concepts")
def create_concept(cid: int, x: ConceptCreate):
    title = require_non_blank(x.title, "Concept title")
    slug = fsrs.slugify(x.slug) if x.slug and x.slug.strip() else fsrs.slugify(title)
    with db() as c:
        require(c, "course", cid)
        c.execute("BEGIN IMMEDIATE")
        if x.module_id is not None:
            if not c.execute("SELECT id FROM module WHERE id=? AND course_id=?", (x.module_id, cid)).fetchone():
                raise HTTPException(404, "Module not found in course")
        if x.guide_section_id is not None:
            if not c.execute(
                "SELECT s.id FROM section s JOIN module m ON m.id=s.module_id WHERE s.id=? AND m.course_id=?",
                (x.guide_section_id, cid),
            ).fetchone():
                raise HTTPException(404, "Guide section not found in course")
        if c.execute("SELECT id FROM concept_node WHERE course_id=? AND slug=?", (cid, slug)).fetchone():
            raise HTTPException(409, "Concept with this slug already exists in course")
        concept_id = c.execute(
            """INSERT INTO concept_node(course_id, module_id, slug, title, description, guide_section_id)
            VALUES(?,?,?,?,?,?)""",
            (cid, x.module_id, slug, title, x.description, x.guide_section_id),
        ).lastrowid
        for pre_id in x.prerequisites:
            if not c.execute("SELECT id FROM concept_node WHERE id=? AND course_id=?", (pre_id, cid)).fetchone():
                raise HTTPException(404, f"Prerequisite concept {pre_id} not found in course")
            if dojo_service.would_create_cycle(c, cid, pre_id, concept_id):
                raise HTTPException(400, "Adding this prerequisite would create a cycle")
            c.execute(
                "INSERT OR IGNORE INTO concept_edge(course_id, prerequisite_concept_id, dependent_concept_id) VALUES(?,?,?)",
                (cid, pre_id, concept_id),
            )
        concepts = dojo_service.list_course_concepts(c, cid)
        return next(item for item in concepts if item["id"] == concept_id)


@app.post("/api/courses/{cid}/concepts/sync")
def sync_concepts_endpoint(cid: int, module_id: int | None = None):
    with db() as c:
        require(c, "course", cid)
        c.execute("BEGIN IMMEDIATE")
        linked = dojo_service.sync_course_concepts(c, cid, module_id=module_id)
        return {"linked": linked, "concepts": dojo_service.list_course_concepts(c, cid, module_id=module_id)}


@app.post("/api/courses/{cid}/concepts/import")
def import_concept_graph(cid: int, x: ConceptGraphImport):
    """Import concepts and prerequisite edges from JSON or concept-graph.yaml structure."""
    if x.content is not None:
        try:
            payload = fsrs.parse_concept_graph_yaml(x.content)
        except ValueError as err:
            raise HTTPException(400, str(err)) from None
    else:
        payload = {"concepts": x.concepts or [], "edges": x.edges or []}

    raw_concepts = payload.get("concepts") or []
    raw_edges = payload.get("edges") or []
    if not raw_concepts and not raw_edges:
        raise HTTPException(400, "Provide at least one concept or edge to import")

    with db() as c:
        require(c, "course", cid)
        c.execute("BEGIN IMMEDIATE")
        mods = rows(c, "SELECT id, name FROM module WHERE course_id=? ORDER BY position ASC, id ASC", (cid,))
        mod_by_id = {m["id"]: m["id"] for m in mods}
        mod_by_name = {m["name"].strip().lower(): m["id"] for m in mods}
        if x.default_module_id is not None and x.default_module_id not in mod_by_id:
            raise HTTPException(404, "Default module not found in course")

        slug_to_id: dict[str, int] = {
            r["slug"]: r["id"]
            for r in rows(c, "SELECT id, slug FROM concept_node WHERE course_id=?", (cid,))
        }
        created_concepts = 0
        pending_edges: list[tuple[str, str]] = []

        for item in raw_concepts:
            raw_slug = str(item.get("slug") or item.get("id") or "").strip()
            title = str(item.get("title") or raw_slug).strip()
            if not title:
                raise HTTPException(400, "Imported concept missing title")
            slug = fsrs.slugify(raw_slug or title)
            mod_ref = item.get("module_id")
            resolved_mod = x.default_module_id
            if isinstance(mod_ref, int) and mod_ref in mod_by_id:
                resolved_mod = mod_ref
            elif isinstance(mod_ref, str) and mod_ref.strip().lower() in mod_by_name:
                resolved_mod = mod_by_name[mod_ref.strip().lower()]
            desc = str(item.get("description") or "")
            if slug not in slug_to_id:
                new_id = c.execute(
                    "INSERT INTO concept_node(course_id, module_id, slug, title, description) VALUES(?,?,?,?,?)",
                    (cid, resolved_mod, slug, title, desc),
                ).lastrowid
                slug_to_id[slug] = new_id
                created_concepts += 1
            for pre in item.get("prerequisites") or []:
                pending_edges.append((fsrs.slugify(str(pre)), slug))

        for edge in raw_edges:
            pre = edge.get("prerequisite") or edge.get("prerequisite_slug") or edge.get("from")
            dep = edge.get("dependent") or edge.get("dependent_slug") or edge.get("to")
            if pre and dep:
                pending_edges.append((fsrs.slugify(str(pre)), fsrs.slugify(str(dep))))

        created_edges = 0
        for pre_slug, dep_slug in pending_edges:
            if pre_slug not in slug_to_id or dep_slug not in slug_to_id:
                raise HTTPException(400, f"Unknown concept slug in edge: {pre_slug} -> {dep_slug}")
            pre_id = slug_to_id[pre_slug]
            dep_id = slug_to_id[dep_slug]
            if dojo_service.would_create_cycle(c, cid, pre_id, dep_id):
                raise HTTPException(400, f"Concept graph contains a cycle involving {pre_slug} -> {dep_slug}")
            cur = c.execute(
                "INSERT OR IGNORE INTO concept_edge(course_id, prerequisite_concept_id, dependent_concept_id) VALUES(?,?,?)",
                (cid, pre_id, dep_id),
            )
            if cur.rowcount:
                created_edges += 1

        return {
            "created_concepts": created_concepts,
            "created_edges": created_edges,
            "concepts": dojo_service.list_course_concepts(c, cid),
        }


@app.patch("/api/concepts/{concept_id}")
def patch_concept(concept_id: int, x: ConceptPatch):
    fields = x.model_fields_set
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        current = c.execute("SELECT * FROM concept_node WHERE id=?", (concept_id,)).fetchone()
        if not current:
            raise HTTPException(404, "Record not found")
        cid = current["course_id"]
        updates: list[str] = []
        values: list = []
        if "title" in fields:
            if x.title is None:
                raise HTTPException(400, "Concept title cannot be null")
            updates.append("title=?")
            values.append(require_non_blank(x.title, "Concept title"))
        if "description" in fields:
            if x.description is None:
                raise HTTPException(400, "Description cannot be null")
            updates.append("description=?")
            values.append(x.description)
        if "module_id" in fields:
            if x.module_id is not None and not c.execute(
                "SELECT id FROM module WHERE id=? AND course_id=?", (x.module_id, cid)
            ).fetchone():
                raise HTTPException(404, "Module not found in course")
            updates.append("module_id=?")
            values.append(x.module_id)
        if "guide_section_id" in fields:
            if x.guide_section_id is not None and not c.execute(
                "SELECT s.id FROM section s JOIN module m ON m.id=s.module_id WHERE s.id=? AND m.course_id=?",
                (x.guide_section_id, cid),
            ).fetchone():
                raise HTTPException(404, "Guide section not found in course")
            updates.append("guide_section_id=?")
            values.append(x.guide_section_id)
        if "mastery_score" in fields:
            if x.mastery_score is None:
                raise HTTPException(400, "mastery_score cannot be null")
            updates.append("mastery_score=?")
            values.append(x.mastery_score)
        if "decay_flag" in fields:
            if x.decay_flag is None:
                raise HTTPException(400, "decay_flag cannot be null")
            updates.append("decay_flag=?")
            values.append(int(x.decay_flag))
        if "fluency_followup" in fields:
            if x.fluency_followup is None:
                raise HTTPException(400, "fluency_followup cannot be null")
            updates.append("fluency_followup=?")
            values.append(int(x.fluency_followup))
        if "stripped_passed" in fields:
            if x.stripped_passed is None:
                raise HTTPException(400, "stripped_passed cannot be null")
            updates.append("stripped_passed=?")
            values.append(int(x.stripped_passed))
        if updates:
            values.append(concept_id)
            c.execute(f"UPDATE concept_node SET {', '.join(updates)} WHERE id=?", tuple(values))
        concepts = dojo_service.list_course_concepts(c, cid)
        return next(item for item in concepts if item["id"] == concept_id)


@app.delete("/api/concepts/{concept_id}")
def delete_concept(concept_id: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "concept_node", concept_id)
        db_store.delete_concept_records(c, concept_id)
    return {"ok": True}


@app.get("/api/concepts/{concept_id}/diagnosis")
def concept_diagnosis(concept_id: int):
    with db() as c:
        require(c, "concept_node", concept_id)
        return dojo_service.diagnose_upstream_gaps(c, concept_id)


@app.get("/api/courses/{cid}/concept-edges")
def list_concept_edges(cid: int):
    with db() as c:
        require(c, "course", cid)
        return rows(
            c,
            """SELECT e.id, e.course_id, e.prerequisite_concept_id, e.dependent_concept_id,
               p.title AS prerequisite_title, d.title AS dependent_title
            FROM concept_edge e
            JOIN concept_node p ON p.id=e.prerequisite_concept_id
            JOIN concept_node d ON d.id=e.dependent_concept_id
            WHERE e.course_id=? ORDER BY e.id""",
            (cid,),
        )


@app.post("/api/courses/{cid}/concept-edges")
def add_concept_edge(cid: int, x: ConceptEdgeCreate):
    with db() as c:
        require(c, "course", cid)
        c.execute("BEGIN IMMEDIATE")
        for node_id in (x.prerequisite_concept_id, x.dependent_concept_id):
            if not c.execute("SELECT id FROM concept_node WHERE id=? AND course_id=?", (node_id, cid)).fetchone():
                raise HTTPException(404, "Concept not found in course")
        if dojo_service.would_create_cycle(c, cid, x.prerequisite_concept_id, x.dependent_concept_id):
            raise HTTPException(400, "Adding this prerequisite would create a cycle")
        existing = c.execute(
            "SELECT id FROM concept_edge WHERE prerequisite_concept_id=? AND dependent_concept_id=?",
            (x.prerequisite_concept_id, x.dependent_concept_id),
        ).fetchone()
        if existing:
            return rows(c, "SELECT * FROM concept_edge WHERE id=?", (existing["id"],))[0]
        edge_id = c.execute(
            "INSERT INTO concept_edge(course_id, prerequisite_concept_id, dependent_concept_id) VALUES(?,?,?)",
            (cid, x.prerequisite_concept_id, x.dependent_concept_id),
        ).lastrowid
        return rows(c, "SELECT * FROM concept_edge WHERE id=?", (edge_id,))[0]


@app.delete("/api/courses/{cid}/concept-edges/{edge_id}")
def delete_concept_edge_by_id(cid: int, edge_id: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute("SELECT id FROM concept_edge WHERE id=? AND course_id=?", (edge_id, cid)).fetchone()
        if not row:
            raise HTTPException(404, "Edge not found")
        c.execute("DELETE FROM concept_edge WHERE id=?", (edge_id,))
    return {"ok": True}


@app.delete("/api/courses/{cid}/concept-edges")
def delete_concept_edge_by_pair(cid: int, prerequisite_concept_id: int, dependent_concept_id: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        cur = c.execute(
            "DELETE FROM concept_edge WHERE course_id=? AND prerequisite_concept_id=? AND dependent_concept_id=?",
            (cid, prerequisite_concept_id, dependent_concept_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(404, "Edge not found")
    return {"ok": True}


@app.get("/api/courses/{cid}/error-bank")
def get_error_bank(
    cid: int,
    status: Literal["open", "remediated", "all"] = "all",
    severity: Literal["P0", "P1", "P2"] | None = None,
    module_id: int | None = None,
    concept_id: int | None = None,
):
    with db() as c:
        require(c, "course", cid)
        return dojo_service.list_error_bank(
            c,
            cid,
            status=status,
            severity=severity,
            module_id=module_id,
            concept_id=concept_id,
        )


@app.post("/api/courses/{cid}/error-bank")
def create_error_bank_entry(cid: int, x: ErrorBankCreate):
    summary = require_non_blank(x.summary, "Error summary")
    with db() as c:
        require(c, "course", cid)
        c.execute("BEGIN IMMEDIATE")
        if x.module_id is not None and not c.execute(
            "SELECT id FROM module WHERE id=? AND course_id=?", (x.module_id, cid)
        ).fetchone():
            raise HTTPException(404, "Module not found in course")
        if x.concept_id is not None and not c.execute(
            "SELECT id FROM concept_node WHERE id=? AND course_id=?", (x.concept_id, cid)
        ).fetchone():
            raise HTTPException(404, "Concept not found in course")
        if x.guide_section_id is not None and not c.execute(
            "SELECT s.id FROM section s JOIN module m ON m.id=s.module_id WHERE s.id=? AND m.course_id=?",
            (x.guide_section_id, cid),
        ).fetchone():
            raise HTTPException(404, "Guide section not found in course")
        eid = c.execute(
            """INSERT INTO error_bank_entry(
                course_id, module_id, concept_id, question_id, session_id,
                severity, error_tag, calibration_verdict, summary, guide_section_id, status
            ) VALUES(?,?,?,?,?,?,?,?,?,?,'open')""",
            (
                cid,
                x.module_id,
                x.concept_id,
                x.question_id,
                x.session_id,
                x.severity,
                x.error_tag,
                x.calibration_verdict,
                summary,
                x.guide_section_id,
            ),
        ).lastrowid
        if x.severity == "P0" and x.concept_id is not None:
            c.execute("UPDATE concept_node SET decay_flag=1 WHERE id=?", (x.concept_id,))
        entries = dojo_service.list_error_bank(c, cid)
        return next(e for e in entries if e["id"] == eid)


@app.patch("/api/error-bank/{entry_id}")
def patch_error_bank_entry(entry_id: int, x: ErrorBankPatch):
    fields = x.model_fields_set
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        current = c.execute("SELECT * FROM error_bank_entry WHERE id=?", (entry_id,)).fetchone()
        if not current:
            raise HTTPException(404, "Record not found")
        cid = current["course_id"]
        updates: list[str] = ["updated=CURRENT_TIMESTAMP"]
        values: list = []
        if "status" in fields:
            if x.status is None:
                raise HTTPException(400, "status cannot be null")
            updates.append("status=?")
            values.append(x.status)
        if "severity" in fields:
            if x.severity is None:
                raise HTTPException(400, "severity cannot be null")
            updates.append("severity=?")
            values.append(x.severity)
        if "error_tag" in fields:
            if x.error_tag is None:
                raise HTTPException(400, "error_tag cannot be null")
            updates.append("error_tag=?")
            values.append(x.error_tag)
        if "summary" in fields:
            if x.summary is None:
                raise HTTPException(400, "summary cannot be null")
            updates.append("summary=?")
            values.append(require_non_blank(x.summary, "Error summary"))
        if "guide_section_id" in fields:
            if x.guide_section_id is not None and not c.execute(
                "SELECT s.id FROM section s JOIN module m ON m.id=s.module_id WHERE s.id=? AND m.course_id=?",
                (x.guide_section_id, cid),
            ).fetchone():
                raise HTTPException(404, "Guide section not found in course")
            updates.append("guide_section_id=?")
            values.append(x.guide_section_id)
        values.append(entry_id)
        c.execute(f"UPDATE error_bank_entry SET {', '.join(updates)} WHERE id=?", tuple(values))
        if x.status == "remediated" and current["concept_id"] is not None:
            dojo_service.maybe_clear_concept_decay_on_remediation(c, current["concept_id"])
        entries = dojo_service.list_error_bank(c, cid)
        return next(e for e in entries if e["id"] == entry_id)


@app.delete("/api/error-bank/{entry_id}")
def delete_error_bank_entry(entry_id: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "error_bank_entry", entry_id)
        c.execute("UPDATE course_review_task SET error_bank_entry_id=NULL WHERE error_bank_entry_id=?", (entry_id,))
        c.execute("DELETE FROM error_bank_entry WHERE id=?", (entry_id,))
    return {"ok": True}


@app.get("/api/courses/{cid}/review-tasks")
def list_course_review_tasks(
    cid: int,
    module_id: int | None = None,
    status: str | None = None,
):
    with db() as c:
        require(c, "course", cid)
        return dojo_service.list_review_tasks(
            c,
            course_id=cid,
            module_id=module_id,
            status=status,
        )


@app.post("/api/review-tasks/{task_id}/start-verify")
def start_review_task_verify(task_id: int):
    """Launch a focused 2-question (or up to 2 available) verification micro-drill session for a review task."""
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        task = c.execute("SELECT * FROM course_review_task WHERE id=?", (task_id,)).fetchone()
        if not task:
            raise HTTPException(404, "Review task not found")
        if task["status"] != "open":
            raise HTTPException(400, "Only open review tasks can start a verification drill")

        course_id = int(task["course_id"])
        module_id = int(task["module_id"])
        concept_id = task["concept_id"]

        # End any unfinished single-module session on this module so the verification drill takes focus
        c.execute(
            """UPDATE session SET outcome='Ended early', completed=CURRENT_TIMESTAMP
            WHERE module_id=? AND is_interleaved=0 AND outcome IS NULL""",
            (module_id,),
        )

        q_select = """SELECT id,module_id,group_name,is_original,drill_tier,scaffolding,concept_id,
              fsrs_stability,fsrs_difficulty,fsrs_reps,fsrs_lapses,fsrs_state,
              fsrs_last_review,fsrs_next_review,decay_flag
            FROM question WHERE module_id=?"""
        candidates: list[dict] = []
        if concept_id is not None:
            candidates = rows(c, q_select + " AND concept_id=? ORDER BY id", (module_id, concept_id))
        if not candidates:
            candidates = rows(c, q_select + " ORDER BY id", (module_id,))
        if not candidates:
            raise HTTPException(
                400,
                "Add at least one drill or question to this module before verifying this review task",
            )

        selected = dojo_service.choose_cold_start_items(c, candidates, 2)
        cycle = c.execute(
            "SELECT coalesce(max(cycle),1) FROM session WHERE module_id=?",
            (module_id,),
        ).fetchone()[0]
        persona: sparring.SparringPersona = "cold_start_derivation"
        sid = c.execute(
            """INSERT INTO session(
                module_id,course_id,cycle,strategy,dojo_mode,is_interleaved,
                hide_module_cues,source_module_ids,sparring_persona,verify_review_task_id
            ) VALUES(?,?,?,'Targeted','cold_start_sparring',0,0,?,?,?)""",
            (module_id, course_id, cycle, json.dumps([module_id]), persona, task_id),
        ).lastrowid
        snapshots = _build_question_snapshots(c, selected)
        c.executemany(
            "INSERT INTO item(session_id,question_id,position,snapshot,sparring_persona) VALUES(?,?,?,?,?)",
            [(sid, q, n, snapshots[q], persona) for n, q in enumerate(selected)],
        )
        c.execute(
            "UPDATE course_review_task SET verify_session_id=? WHERE id=?",
            (sid, task_id),
        )
        return {
            "id": sid,
            "session_id": sid,
            "verify_review_task_id": task_id,
            "course_id": course_id,
            "module_id": module_id,
            "item_count": len(selected),
            "mode": "cold_start_sparring",
            "sparring_persona": persona,
        }


@app.patch("/api/review-tasks/{task_id}")
def patch_review_task(task_id: int, x: ReviewTaskPatch):
    """Manually dismiss or reopen a review task; verified status is exclusively earned via Dojo re-verify."""
    if x.status == "verified":
        raise HTTPException(
            400,
            "Review tasks can only be verified by passing a Dojo re-verify session",
        )
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        task = c.execute("SELECT id, status FROM course_review_task WHERE id=?", (task_id,)).fetchone()
        if not task:
            raise HTTPException(404, "Review task not found")
        if x.status == "dismissed":
            resolved_at = fsrs.format_iso(fsrs.utc_now())
            c.execute(
                "UPDATE course_review_task SET status='dismissed', resolved_at=? WHERE id=?",
                (resolved_at, task_id),
            )
        else:
            c.execute(
                "UPDATE course_review_task SET status='open', resolved_at=NULL WHERE id=?",
                (task_id,),
            )
        return dojo_service.get_review_task(c, task_id)


class ExerciseInput(BaseModel):
    source_id: int
    label: str = Field(min_length=1, max_length=200)
    statement: str = Field(min_length=1, max_length=30000)
    anchor: str = Field(default="", max_length=500)
    hint: str = Field(default="", max_length=10000)
    expected: str = Field(default="", max_length=160)
    answer_type: Literal["Exact", "Numeric", "Complex", "Expression", "Vector", "Matrix"] = "Exact"
    tolerance: float = Field(default=0, ge=0, le=1)
    solution: str = Field(default="", max_length=30000)
    solution_steps: list[SolutionStepItem] = Field(default_factory=list, max_length=60)
    answer_summary: str = Field(default="", max_length=4000)
    common_trap: str = Field(default="", max_length=4000)


class ExercisePatch(BaseModel):
    source_id: int | None = None
    label: str | None = Field(default=None, min_length=1, max_length=200)
    statement: str | None = Field(default=None, min_length=1, max_length=30000)
    anchor: str | None = Field(default=None, max_length=500)
    hint: str | None = Field(default=None, max_length=10000)
    expected: str | None = Field(default=None, max_length=160)
    answer_type: Literal["Exact", "Numeric", "Complex", "Expression", "Vector", "Matrix"] | None = None
    tolerance: float | None = Field(default=None, ge=0, le=1)
    solution: str | None = Field(default=None, max_length=30000)
    solution_steps: list[SolutionStepItem] | None = Field(default=None, max_length=60)
    answer_summary: str | None = Field(default=None, max_length=4000)
    common_trap: str | None = Field(default=None, max_length=4000)


def section_record(c, mid: int, sid: int):
    row = c.execute("SELECT * FROM section WHERE id=? AND module_id=?", (sid, mid)).fetchone()
    if not row:
        raise HTTPException(404, "Section not found in module")
    return row


def exercise_record(c, mid: int, eid: int):
    row = c.execute(
        "SELECT e.*,s.guide,s.name section_name FROM textbook_exercise e "
        "JOIN section s ON s.id=e.section_id WHERE e.id=? AND s.module_id=?",
        (eid, mid),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Exercise not found in module")
    return row


def validate_exercise(c, mid: int, sid: int, x: ExerciseInput):
    section_record(c, mid, sid)
    source_row(c, mid, x.source_id)
    if not x.label.strip() or not x.statement.strip():
        raise HTTPException(400, "Reference and exact statement required")
    if x.expected.strip():
        try:
            answer_check.validate_expected(x.expected, x.answer_type)
        except (ValueError, SyntaxError, ArithmeticError, TypeError):
            raise HTTPException(
                400, "Use a supported expression in the selected answer format, or leave expected answer blank"
            ) from None


@app.get("/api/modules/{mid}/sections/{sid}/exercises")
def exercises(mid: int, sid: int):
    with db() as c:
        section_record(c, mid, sid)
        ex_rows = rows(
            c,
            """SELECT e.id,e.label,e.statement,e.anchor,e.source_id,e.answer_type,
            e.solution_steps,e.answer_summary,e.common_trap,
            CASE WHEN length(e.hint)>0 THEN 1 ELSE 0 END has_hint,
            CASE WHEN length(trim(e.solution))>0 OR length(trim(e.solution_steps))>2 THEN 1 ELSE 0 END has_solution,
            (SELECT count(*) FROM exercise_attempt a WHERE a.exercise_id=e.id) attempts,
            (SELECT verdict FROM exercise_attempt a WHERE a.exercise_id=e.id
             AND verdict IN ('Correct','Incorrect','Unverified') ORDER BY id DESC LIMIT 1) last_verdict
            FROM textbook_exercise e WHERE e.section_id=? ORDER BY e.id""",
            (sid,),
        )
        for ex in ex_rows:
            ex["solution_steps"] = math_format.parse_solution_steps_json(ex.get("solution_steps"))
            ex["answer_summary"] = ex.get("answer_summary") or ""
            ex["common_trap"] = ex.get("common_trap") or ""
            if ex["solution_steps"]:
                ex["has_solution"] = 1
        return ex_rows


@app.post("/api/modules/{mid}/sections/{sid}/exercises")
def add_exercise(mid: int, sid: int, x: ExerciseInput):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        validate_exercise(c, mid, sid, x)
        if c.execute(
            "SELECT id FROM textbook_exercise WHERE section_id=? AND source_id=? AND label=?",
            (sid, x.source_id, x.label.strip()),
        ).fetchone():
            raise HTTPException(409, "Exercise reference already exists in this section and source")
        eid = c.execute(
            "INSERT INTO textbook_exercise(section_id,source_id,label,statement,anchor,hint,expected,solution,solution_steps,answer_summary,common_trap,answer_type,tolerance) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                sid,
                x.source_id,
                x.label.strip(),
                x.statement,
                x.anchor,
                x.hint,
                x.expected,
                x.solution,
                json.dumps([s.model_dump() for s in x.solution_steps]),
                x.answer_summary,
                x.common_trap,
                x.answer_type,
                x.tolerance,
            ),
        ).lastrowid
        return {"id": eid}


@app.get("/api/modules/{mid}/exercises/{eid}/edit")
def edit_exercise_data(mid: int, eid: int):
    with db() as c:
        row = exercise_record(c, mid, eid)
        out = {key: row[key] for key in ExerciseInput.model_fields}
        out["solution_steps"] = math_format.parse_solution_steps_json(out.get("solution_steps"))
        return out


@app.put("/api/modules/{mid}/exercises/{eid}")
def edit_exercise(mid: int, eid: int, x: ExerciseInput):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = exercise_record(c, mid, eid)
        validate_exercise(c, mid, row["section_id"], x)
        if c.execute(
            "SELECT id FROM textbook_exercise WHERE section_id=? AND source_id=? AND label=? AND id!=?",
            (row["section_id"], x.source_id, x.label.strip(), eid),
        ).fetchone():
            raise HTTPException(409, "Duplicate exercise reference")
        c.execute(
            "UPDATE textbook_exercise SET source_id=?,label=?,statement=?,anchor=?,hint=?,expected=?,solution=?,solution_steps=?,answer_summary=?,common_trap=?,answer_type=?,tolerance=? WHERE id=?",
            (
                x.source_id,
                x.label.strip(),
                x.statement,
                x.anchor,
                x.hint,
                x.expected,
                x.solution,
                json.dumps([s.model_dump() for s in x.solution_steps]),
                x.answer_summary,
                x.common_trap,
                x.answer_type,
                x.tolerance,
                eid,
            ),
        )
        return {"ok": True}


@app.patch("/api/exercises/{eid}")
def patch_exercise(eid: int, x: ExercisePatch):
    fields = x.model_fields_set
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute(
            "SELECT e.*, s.module_id FROM textbook_exercise e JOIN section s ON s.id=e.section_id WHERE e.id=?",
            (eid,),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Record not found")
        merged_data = {key: row[key] for key in ExerciseInput.model_fields}
        merged_data["solution_steps"] = math_format.parse_solution_steps_json(merged_data.get("solution_steps"))
        for key in fields:
            val = getattr(x, key)
            if val is None:
                raise HTTPException(400, f"Field {key} cannot be null")
            merged_data[key] = val
        merged = ExerciseInput(**merged_data)
        validate_exercise(c, row["module_id"], row["section_id"], merged)
        if c.execute(
            "SELECT id FROM textbook_exercise WHERE section_id=? AND source_id=? AND label=? AND id!=?",
            (row["section_id"], merged.source_id, merged.label.strip(), eid),
        ).fetchone():
            raise HTTPException(409, "Duplicate exercise reference")
        c.execute(
            "UPDATE textbook_exercise SET source_id=?,label=?,statement=?,anchor=?,hint=?,expected=?,solution=?,solution_steps=?,answer_summary=?,common_trap=?,answer_type=?,tolerance=? WHERE id=?",
            (
                merged.source_id,
                merged.label.strip(),
                merged.statement,
                merged.anchor,
                merged.hint,
                merged.expected,
                merged.solution,
                json.dumps([s.model_dump() for s in merged.solution_steps]),
                merged.answer_summary,
                merged.common_trap,
                merged.answer_type,
                merged.tolerance,
                eid,
            ),
        )
        updated = c.execute("SELECT * FROM textbook_exercise WHERE id=?", (eid,)).fetchone()
        res = {key: updated[key] for key in ("id", "section_id", *ExerciseInput.model_fields)}
        res["solution_steps"] = math_format.parse_solution_steps_json(res.get("solution_steps"))
        return res


@app.delete("/api/exercises/{eid}")
def delete_exercise(eid: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "textbook_exercise", eid)
        db_store.delete_exercise_records(c, eid)
    return {"ok": True}


class ExerciseAnswer(BaseModel):
    answer: str = Field(min_length=1, max_length=4000)


@app.post("/api/modules/{mid}/exercises/{eid}/check")
def check_exercise(mid: int, eid: int, x: ExerciseAnswer):
    with db() as c:
        row = exercise_record(c, mid, eid)
        verdict, feedback = answer_check.check(x.answer, row["expected"], row["answer_type"], row["tolerance"])
        c.execute(
            "INSERT INTO exercise_attempt(exercise_id,answer,verdict,feedback) VALUES(?,?,?,?)",
            (eid, x.answer, verdict, feedback),
        )
        attempt_id = c.execute("SELECT last_insert_rowid()").fetchone()[0]
    daily_life.signal("coursework", f"exercise:{eid}:{attempt_id}")
    return {"verdict": verdict, "feedback": feedback}


@app.get("/api/modules/{mid}/exercises/{eid}/attempts")
def exercise_attempts(mid: int, eid: int):
    with db() as c:
        exercise_record(c, mid, eid)
        return rows(c, "SELECT * FROM exercise_attempt WHERE exercise_id=? ORDER BY id DESC LIMIT 100", (eid,))


@app.get("/api/modules/{mid}/exercises/{eid}/reveal")
def exercise_reveal(mid: int, eid: int, kind: Literal["hint", "solution"]):
    with db() as c:
        row = exercise_record(c, mid, eid)
        if kind == "solution":
            return {
                "text": row["solution"] or "",
                "solution_steps": math_format.parse_solution_steps_json(row["solution_steps"]),
                "answer_summary": row["answer_summary"] or "",
                "common_trap": row["common_trap"] or "",
                "expected": row["expected"] or "",
            }
        return {"text": row[kind]}


class ExtractTextbook(BaseModel):
    allow_cloud: bool = True
    source_id: int
    references: str = Field(min_length=1, max_length=1000)
    page_start: int | None = None
    page_end: int | None = None


@app.post("/api/modules/{mid}/sections/{sid}/extract-exercises")
def extract_textbook(mid: int, sid: int, x: ExtractTextbook):
    if not x.allow_cloud:
        raise HTTPException(400, "Explicit cloud permission required")
    with db() as c:
        sec = section_record(c, mid, sid)
        src = source_row(c, mid, x.source_id)
        attachment, range_note = _prepare_source_attachment(src, x.page_start, x.page_end)
        context = json.dumps(
            {
                "section": sec["name"],
                "requested_references": x.references,
                "guide_excerpt": sec["guide"][:12000],
                "page_range_note": range_note.strip(),
            },
            ensure_ascii=False,
        )
    req = ai.AIRequest(
        task="textbook_extract",
        text="Extract only the specified textbook exercises visible in the attached source; do not invent questions or answers.",
        allow_cloud=True,
    )
    return metered_infer(mid, req, context, attachment)


def metered_infer(mid: int, req: ai.AIRequest, context: str, attachment=None):
    try:
        res = ai.infer(req, context, attachment) if attachment else ai.infer(req, context)
    except (ValueError, httpx.HTTPError) as e:
        raise HTTPException(
            400,
            str(e) if isinstance(e, ValueError) else "Provider request failed; verify configuration and billing",
        ) from None
    with db() as c:
        c.execute(
            "INSERT INTO ai_event(module_id,task,model,usage) VALUES(?,?,?,?)",
            (mid, req.task, res["model"], json.dumps(res["usage"])),
        )
    return res


class TutorContext(BaseModel):
    kind: Literal["module", "section", "assignment", "dojo", "exercise"]
    target_id: int
    session_id: int | None = None


class TutorRequest(TutorContext):
    text: str = Field(min_length=1, max_length=8000)
    excerpt: str = Field(default="", max_length=4000)
    answer: str = Field(default="", max_length=4000)
    mode: Literal["explain", "hint", "feedback"] = "explain"
    persona: sparring.SparringPersona = "standard_tutor"
    tier_override: ai_gateway.Tier | None = None
    allow_cloud: bool = True
    image_data: str | None = Field(default=None, max_length=8 * 1024 * 1024)


class StreamTutorRequest(TutorRequest):
    module_id: int


class ProposalResolve(BaseModel):
    decision: Literal["accept", "reject"]


def _decode_tutor_image(image_data: str | None):
    if not image_data:
        return None
    try:
        raw = base64.b64decode(image_data, validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(400, "Invalid photo encoding") from None
    if len(raw) > 5 * 1024 * 1024:
        raise HTTPException(413, "Photo exceeds 5 MiB")
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        mime = "image/png"
    elif raw.startswith(b"\xff\xd8\xff"):
        mime = "image/jpeg"
    else:
        raise HTTPException(415, "Use a PNG or JPEG photo")
    return ("work", mime, raw)


def tutor_scope(c, mid: int, x: TutorContext):
    require(c, "module", mid)
    key = f"{x.kind}:{x.target_id}"
    context: dict = {"kind": x.kind}
    if x.kind == "module":
        if x.target_id != mid:
            raise HTTPException(404, "Module context mismatch")
        row = c.execute("SELECT name,instructions FROM module WHERE id=?", (mid,)).fetchone()
        context.update(name=row["name"], instructions=row["instructions"][:12000])
    elif x.kind == "section":
        row = section_record(c, mid, x.target_id)
        context.update(name=row["name"], guide=row["guide"][:24000])
    elif x.kind == "exercise":
        row = exercise_record(c, mid, x.target_id)
        context.update(
            label=row["label"],
            statement=row["statement"][:16000],
            section=row["section_name"],
            anchor=row["anchor"],
            guide=row["guide"][:8000],
        )
        if getattr(x, "mode", None) == "feedback":
            context.update(approved_expected=row["expected"], approved_solution=row["solution"][:6000])
    else:
        row = c.execute("SELECT * FROM question WHERE id=? AND module_id=?", (x.target_id, mid)).fetchone()
        if not row:
            raise HTTPException(404, "Question not found in module")
        context.update(label=row["label"], statement=row["statement"][:24000], group=row["group_name"])
        if x.kind == "dojo":
            item = c.execute(
                "SELECT i.revealed,i.snapshot,s.strategy,s.outcome,s.module_id,s.course_id "
                "FROM item i JOIN session s ON s.id=i.session_id "
                "WHERE i.question_id=? AND i.session_id=? AND (s.module_id=? OR s.module_id IS NULL)",
                (x.target_id, x.session_id, mid),
            ).fetchone()
            if not item:
                raise HTTPException(404, "Question not in this Dojo session")
            if item["strategy"] == "Exam" and not item["outcome"] and getattr(x, "mode", None):
                raise HTTPException(409, "Tutor unavailable during exam practice")
            if item["snapshot"]:
                saved = json.loads(item["snapshot"])
                context.update(label=saved["label"], statement=saved["statement"][:24000], group=saved["group_name"])
            key += f":{x.session_id}"
            context["solution_revealed"] = bool(item["revealed"])
        elif getattr(x, "mode", None) == "feedback":
            context["approved_solution"] = row["solution"][:6000]
    return key, context


def tutor_history_rows(c, mid: int, x: TutorContext, key: str):
    history = rows(
        c,
        "SELECT id,question,answer,mode,persona,hint_level,tool_events,citations,created FROM contextual_turn WHERE module_id=? AND scope=? ORDER BY id DESC LIMIT 100",
        (mid, key),
    )
    history.reverse()
    for row in history:
        for col in ("tool_events", "citations"):
            raw_val = row.get(col)
            if isinstance(raw_val, str):
                try:
                    row[col] = json.loads(raw_val)
                except ValueError:
                    row[col] = []
            elif raw_val is None:
                row[col] = []
    if x.kind == "section":
        old = rows(
            c,
            "SELECT -id id,question,answer,'explain' mode,'standard_tutor' persona,0 hint_level,'[]' tool_events,'[]' citations,created FROM tutor_turn WHERE section_id=? ORDER BY id DESC LIMIT 100",
            (x.target_id,),
        )
        for row in old:
            row["tool_events"] = []
            row["citations"] = []
        history = list(reversed(old)) + history
    return history[-100:]


@app.get("/api/modules/{mid}/context-tutor")
def contextual_history(
    mid: int,
    kind: Literal["module", "section", "assignment", "dojo", "exercise"],
    target_id: int,
    session_id: int | None = None,
):
    x = TutorContext(kind=kind, target_id=target_id, session_id=session_id)
    with db() as c:
        key, _ = tutor_scope(c, mid, x)
        return tutor_history_rows(c, mid, x, key)


@app.post("/api/modules/{mid}/context-tutor")
async def contextual_ask(mid: int, x: TutorRequest):
    if not x.allow_cloud:
        raise HTTPException(400, "Explicit cloud permission required")
    attachment = _decode_tutor_image(x.image_data)
    with db() as c:
        try:
            prepared = sparring.prepare_tutor_turn(
                c,
                module_id=mid,
                kind=x.kind,
                target_id=x.target_id,
                session_id=x.session_id,
                text=x.text,
                mode=x.mode,
                persona=x.persona,
                excerpt=x.excerpt,
                answer=x.answer,
                attachment=attachment,
                tier_override=x.tier_override,
            )
        except sparring.SparringPolicyError as e:
            raise HTTPException(e.status_code, e.detail) from None

    # Preserve compatibility for unit tests that monkeypatch app.ai.infer directly
    if ai.infer is not _ORIGINAL_AI_INFER and ai_gateway._ACTIVE_PROVIDER is None:
        req = ai.AIRequest(task="context_tutor", text=x.text, allow_cloud=True)
        res = metered_infer(mid, req, json.dumps(prepared.context, ensure_ascii=False), attachment)
        with db() as c:
            citations = sparring.build_turn_citations(c, prepared, [], [])
            question_log = (
                x.text
                + ("\n[Photo submitted]" if attachment else "")
                + ("\n[Selected excerpt]\n" + x.excerpt if x.excerpt else "")
                + ("\n[Submitted answer]\n" + x.answer if x.answer else "")
            )
            ident = c.execute(
                "INSERT INTO contextual_turn(module_id,scope,question,answer,mode,persona,hint_level,tool_events,citations) VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    mid,
                    prepared.scope_key,
                    question_log,
                    res["text"],
                    x.mode,
                    x.persona,
                    prepared.hint_level,
                    "[]",
                    json.dumps(citations, ensure_ascii=False),
                ),
            ).lastrowid
            if x.kind == "dojo" and x.session_id is not None and (x.mode == "hint" or x.persona == "socratic_interrogator"):
                c.execute(
                    "UPDATE item SET hints_used=coalesce(hints_used,0)+1, sparring_persona=? WHERE session_id=? AND question_id=?",
                    (x.persona, x.session_id, x.target_id),
                )
            if x.kind == "exercise" and x.mode == "feedback" and (x.answer.strip() or attachment):
                c.execute(
                    "INSERT INTO exercise_attempt(exercise_id,answer,verdict,feedback) VALUES(?,?,?,?)",
                    (x.target_id, x.answer or "[Photo submitted]", "AI feedback (unverified)", res["text"]),
                )
            return {
                "id": ident,
                "text": res["text"],
                "mode": x.mode,
                "persona": x.persona,
                "hint_level": prepared.hint_level,
                "citations": citations,
                "grounded": any(bool(item.get("grounded")) for item in citations),
            }

    try:
        return await sparring.run_tutor_turn(db, prepared)
    except ai_gateway.GatewayError as e:
        raise HTTPException(e.status_code, str(e)) from None


@app.post("/api/tutor")
async def tutor_complete(x: StreamTutorRequest):
    if not x.allow_cloud:
        raise HTTPException(400, "Explicit cloud permission required")
    attachment = _decode_tutor_image(x.image_data)
    with db() as c:
        try:
            prepared = sparring.prepare_tutor_turn(
                c,
                module_id=x.module_id,
                kind=x.kind,
                target_id=x.target_id,
                session_id=x.session_id,
                text=x.text,
                mode=x.mode,
                persona=x.persona,
                excerpt=x.excerpt,
                answer=x.answer,
                attachment=attachment,
                tier_override=x.tier_override,
            )
        except sparring.SparringPolicyError as e:
            raise HTTPException(e.status_code, e.detail) from None
    try:
        return await sparring.run_tutor_turn(db, prepared)
    except ai_gateway.GatewayError as e:
        raise HTTPException(e.status_code, str(e)) from None


@app.post("/api/tutor/stream")
async def tutor_stream(x: StreamTutorRequest):
    if not x.allow_cloud:
        raise HTTPException(400, "Explicit cloud permission required")
    attachment = _decode_tutor_image(x.image_data)
    with db() as c:
        try:
            prepared = sparring.prepare_tutor_turn(
                c,
                module_id=x.module_id,
                kind=x.kind,
                target_id=x.target_id,
                session_id=x.session_id,
                text=x.text,
                mode=x.mode,
                persona=x.persona,
                excerpt=x.excerpt,
                answer=x.answer,
                attachment=attachment,
                tier_override=x.tier_override,
            )
        except sparring.SparringPolicyError as e:
            raise HTTPException(e.status_code, e.detail) from None

    async def event_generator():
        async for ev in sparring.stream_tutor_turn(db, prepared):
            yield ev.to_sse()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/tutor/proposals")
def get_tutor_proposals(
    module_id: int | None = None,
    course_id: int | None = None,
    scope: str | None = None,
    status: Literal["pending", "accepted", "rejected", "all"] = "pending",
):
    with db() as c:
        return sparring.list_proposals(
            c,
            module_id=module_id,
            course_id=course_id,
            scope=scope,
            status=status,
        )


@app.post("/api/tutor/proposals/{proposal_id}/resolve")
def resolve_tutor_proposal(proposal_id: int, x: ProposalResolve):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        try:
            return sparring.resolve_proposal(c, proposal_id, x.decision)
        except sparring.SparringPolicyError as e:
            raise HTTPException(e.status_code, e.detail) from None


@app.get("/api/sessions/{sid}/tutor-help")
def session_tutor_help(sid: int):
    with db() as c:
        require(c, "session", sid)
        return rows(
            c,
            """SELECT i.question_id,count(t.id) help_count,
            sum(CASE WHEN t.mode='hint' OR t.persona='socratic_interrogator' THEN 1 ELSE 0 END) hint_count
            FROM item i
            JOIN session s ON s.id=i.session_id
            JOIN question q ON q.id=i.question_id
            LEFT JOIN contextual_turn t ON t.module_id=coalesce(s.module_id, q.module_id)
              AND t.scope=('dojo:'||i.question_id||':'||i.session_id)
            WHERE i.session_id=? GROUP BY i.question_id""",
            (sid,),
        )


@app.get("/api/modules/{mid}/textbook-export")
def textbook_export(mid: int):
    with db() as c:
        require(c, "module", mid)
        return rows(
            c,
            """SELECT e.section_id,e.label,e.statement,e.anchor,e.solution,e.source_id,f.filename
            FROM textbook_exercise e JOIN section s ON s.id=e.section_id JOIN source_file f ON f.id=e.source_id
            WHERE s.module_id=? ORDER BY s.id,e.id""",
            (mid,),
        )


@app.get("/api/modules/{mid}/export/package.zip")
def export_module_package_zip(mid: int, include_solutions: bool = True):
    with db() as c:
        require(c, "module", mid)
        filename, payload = exports.build_package_zip(c, mid, include_solutions=include_solutions)
    return Response(
        payload,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{_safe_inline_filename(filename)}"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@app.get("/api/modules/{mid}/export/{doc_type}")
def export_module_document(
    mid: int,
    doc_type: exports.ExportDocType,
    include_solutions: bool = True,
    download: bool = False,
):
    with db() as c:
        require(c, "module", mid)
        filename, content = exports.render_document(
            c, mid, doc_type, include_solutions=include_solutions
        )
    disposition = "attachment" if download else "inline"
    return Response(
        content.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": f'{disposition}; filename="{filename}"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@app.get("/api/dashboard/command-center")
def dashboard_command_center():
    with db() as c:
        return command_center.build_command_center(c)


class BundleCommitRequest(BaseModel):
    preview_id: str = Field(min_length=32, max_length=64)
    merge_policy: Literal["safe_merge", "overwrite_guides"] = "safe_merge"
    include_sections: bool = True
    include_concepts: bool = True
    include_original_questions: bool = True
    include_sparring_drills: bool = True
    include_exam_reference: bool = True
    question_overrides: dict[str, dict] = Field(default_factory=dict)


@app.get("/api/prompts/chatgpt-bundle")
def get_chatgpt_bundle_prompt(course_id: int | None = None, module_id: int | None = None):
    course_name: str | None = None
    module_name: str | None = None
    existing_concepts: list[dict] = []
    with db() as c:
        resolved_course_id = course_id
        if module_id is not None:
            mod_row = c.execute(
                "SELECT m.id, m.name, m.course_id, co.name AS course_name "
                "FROM module m JOIN course co ON co.id=m.course_id WHERE m.id=?",
                (module_id,),
            ).fetchone()
            if not mod_row:
                raise HTTPException(404, "Module not found")
            module_name = mod_row["name"]
            course_name = mod_row["course_name"]
            resolved_course_id = int(mod_row["course_id"])
        elif resolved_course_id is not None:
            co_row = c.execute("SELECT id, name FROM course WHERE id=?", (resolved_course_id,)).fetchone()
            if not co_row:
                raise HTTPException(404, "Course not found")
            course_name = co_row["name"]

        if resolved_course_id is not None:
            existing_concepts = rows(
                c,
                """SELECT cn.slug, cn.title, m.name AS module_name
                FROM concept_node cn
                LEFT JOIN module m ON m.id=cn.module_id
                WHERE cn.course_id=?
                ORDER BY coalesce(m.position, 0) ASC, coalesce(cn.module_id, 0) ASC, cn.id ASC""",
                (resolved_course_id,),
            )

    return bundle_import.render_chatgpt_prompt(
        course_name=course_name,
        module_name=module_name,
        existing_concepts=existing_concepts,
    )


@app.get("/api/modules/{mid}/exam-reference")
def module_exam_reference(mid: int):
    with db() as c:
        require(c, "module", mid)
        return _list_exam_reference_cards(c, mid)


@app.get("/api/modules/{mid}/worked-problems")
def module_worked_problems(mid: int, include_solutions: bool = True):
    """Structured worked-problems payload for the math-first Review → Worked Problems view."""
    with db() as c:
        require(c, "module", mid)
        bundle = exports._load_module_bundle(c, mid)
        source_map = bundle["source_map"]

        def _serialize_wp_question(q: dict) -> dict:
            src = source_map.get(q.get("source_id"))
            steps = q.get("solution_steps") or []
            sol = (q.get("solution") or "").strip()
            has_sol = bool(sol or steps)
            return {
                "id": q["id"],
                "label": q["label"],
                "source": q["source"],
                "group_name": q["group_name"],
                "concept_title": q.get("concept_title") or "",
                "concept_slug": q.get("concept_slug") or "",
                "stable_id": q.get("stable_id") or "",
                "answer_provenance": q.get("answer_provenance") or "",
                "source_id": q.get("source_id"),
                "source_filename": src["filename"] if src else "",
                "source_mime": src["mime"] if src else "",
                "drill_tier": q.get("drill_tier") or "apply",
                "scaffolding": q.get("scaffolding") or "standard",
                "statement": q["statement"],
                "has_solution": has_sol,
                "solution": q["solution"] if include_solutions else "",
                "solution_steps": steps if include_solutions else [],
                "answer_summary": (q.get("answer_summary") or "") if include_solutions else "",
                "common_trap": (q.get("common_trap") or "") if include_solutions else "",
                "expected_answer": (q.get("expected_answer") or "") if include_solutions else "",
                "uncertainties": q.get("uncertainties") or [],
            }

        originals = [
            _serialize_wp_question(q)
            for q in bundle["questions"]
            if int(q.get("is_original", 1)) == 1
        ]
        drills = [
            _serialize_wp_question(q)
            for q in bundle["questions"]
            if int(q.get("is_original", 1)) == 0
        ]
        exercises_out = []
        for ex in bundle["exercises"]:
            steps = ex.get("solution_steps") or []
            sol = (ex.get("solution") or "").strip()
            has_sol = bool(sol or steps)
            src = source_map.get(ex.get("source_id"))
            exercises_out.append(
                {
                    "id": ex["id"],
                    "section_id": ex["section_id"],
                    "section_name": ex.get("section_name") or "",
                    "label": ex["label"],
                    "source_id": ex.get("source_id"),
                    "source_filename": ex.get("source_filename") or (src["filename"] if src else ""),
                    "source_mime": src["mime"] if src else "",
                    "statement": ex["statement"],
                    "hint": ex.get("hint") or "",
                    "has_solution": has_sol,
                    "solution": ex["solution"] if include_solutions else "",
                    "solution_steps": steps if include_solutions else [],
                    "answer_summary": (ex.get("answer_summary") or "") if include_solutions else "",
                    "common_trap": (ex.get("common_trap") or "") if include_solutions else "",
                    "expected_answer": (ex.get("expected") or "") if include_solutions else "",
                }
            )
        return {
            "module_id": mid,
            "module_name": bundle["module"]["name"],
            "course_name": bundle["module"]["course_name"],
            "include_solutions": include_solutions,
            "originals": originals,
            "exercises": exercises_out,
            "drills": drills,
        }


class SectionReformatRequest(BaseModel):
    apply: bool = False
    proposed_guide: str | None = Field(default=None, max_length=200000)
    allow_cloud: bool = True


class QuestionReformatRequest(BaseModel):
    apply: bool = False
    proposed_solution_steps: list[SolutionStepItem] | None = Field(default=None, max_length=60)
    proposed_solution: str | None = Field(default=None, max_length=100000)
    answer_summary: str | None = Field(default=None, max_length=4000)
    common_trap: str | None = Field(default=None, max_length=4000)
    allow_cloud: bool = True


_QUESTION_REFORMAT_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "solution_steps": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "math": {"type": "string"},
                    "why": {"type": "string"},
                },
                "required": ["math", "why"],
                "additionalProperties": False,
            },
        },
        "answer_summary": {"type": "string"},
        "common_trap": {"type": "string"},
    },
    "required": ["solution_steps", "answer_summary", "common_trap"],
    "additionalProperties": False,
}


def _strip_code_fence(text: str) -> str:
    stripped = (text or "").strip()
    m = re.match(r"^```(?:[a-zA-Z0-9_-]+)?\n([\s\S]*?)\n```$", stripped)
    return m.group(1).strip() if m else stripped


@app.post("/api/sections/{sid}/reformat-math-first")
async def reformat_section_math_first(sid: int, x: SectionReformatRequest):
    """Preview or apply an AI math-first (Math | Why) reformat for an existing guide section."""
    with db() as c:
        sec = c.execute(
            "SELECT s.id, s.module_id, s.name, s.guide, m.name AS module_name "
            "FROM section s JOIN module m ON m.id=s.module_id WHERE s.id=?",
            (sid,),
        ).fetchone()
        if not sec:
            raise HTTPException(404, "Section not found")
        before_guide = sec["guide"] or ""
        module_id = int(sec["module_id"])
        section_name = sec["name"]
        routing = ai_gateway.load_routing_settings(c)

    if x.apply and x.proposed_guide is not None:
        after_guide = x.proposed_guide.strip()
        if not after_guide:
            raise HTTPException(400, "Proposed guide cannot be blank")
        with db() as c:
            c.execute("BEGIN IMMEDIATE")
            current_row = c.execute("SELECT guide FROM section WHERE id=?", (sid,)).fetchone()
            if not current_row:
                raise HTTPException(404, "Section not found")
            current_guide = current_row["guide"] or ""
            rev_id = c.execute(
                "INSERT INTO guide_revision(section_id, guide) VALUES(?, ?)",
                (sid, current_guide),
            ).lastrowid
            c.execute("UPDATE section SET guide=? WHERE id=?", (after_guide, sid))
        return {
            "section_id": sid,
            "before_guide": current_guide,
            "after_guide": after_guide,
            "applied": True,
            "revision_id": rev_id,
            "model": None,
            "usage": {},
        }

    if not x.allow_cloud:
        raise HTTPException(400, "Explicit cloud permission required")
    if not before_guide.strip():
        raise HTTPException(400, "Section guide is empty; add content before reformatting")

    provider = ai_gateway.get_provider()
    if not provider.is_configured():
        raise HTTPException(
            503,
            "AI provider is not configured. Set OPENAI_API_KEY and a model in the backend environment.",
        )

    model, _tier = ai_gateway.resolve_model_for_task(
        routing,
        task="reformat_math_first",
        tier_override="deep",
    )
    instructions = (
        "You are an expert mathematics textbook editor converting an existing dense-prose instructional guide "
        "section into a crisp, math-first format.\n"
        "STRICT RULES:\n"
        "1. NEVER skip an intermediate mathematical step and NEVER drop any formula, theorem, condition, or numerical result.\n"
        "2. Preserve all existing image/source links (e.g. ![...](/api/sources/...)) and section structure.\n"
        "3. Convert every worked example, derivation, and calculation template into a clean 2-column GFM table with exact headers:\n"
        "   | Math | Why |\n"
        "   | --- | --- |\n"
        "   Put the actual LaTeX/algebra step on the left and a concise <= 12-word inline rationale on the right.\n"
        "4. Escape any literal pipe `|` inside LaTeX table cells as `\\|` (e.g. `\\|x\\|`) and put every table row on its own line with a blank line before and after the table.\n"
        "5. Replace long narrative walls of prose with short bulleted prerequisites, key formulas in `$$...$$`, and 1-line traps/checks.\n"
        "6. Output ONLY the reformatted Markdown/LaTeX guide (no preamble or code fences around the entire document)."
    )
    gw_req = ai_gateway.GatewayRequest(
        task="reformat_math_first",
        instructions=instructions,
        input_items=[
            {
                "role": "user",
                "content": (
                    f"Reformat the following guide section ({section_name}) into math-first Markdown "
                    f"with `| Math | Why |` tables:\n\n{before_guide}"
                ),
            }
        ],
        model=model,
        allow_cloud=True,
        max_output_tokens=6000,
    )
    try:
        resp = await provider.complete(gw_req)
    except ai_gateway.GatewayError as err:
        raise HTTPException(err.status_code, str(err)) from None
    except ValueError as err:
        raise HTTPException(400, str(err)) from None

    after_guide = _strip_code_fence(resp.text)
    if not after_guide:
        raise HTTPException(502, "AI provider returned an empty reformatted guide")

    revision_id: int | None = None
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        ai_gateway.log_ai_event_and_cost(
            c,
            module_id=module_id,
            task="reformat_math_first",
            model=resp.model,
            usage=resp.usage,
        )
        if x.apply:
            revision_id = c.execute(
                "INSERT INTO guide_revision(section_id, guide) VALUES(?, ?)",
                (sid, before_guide),
            ).lastrowid
            c.execute("UPDATE section SET guide=? WHERE id=?", (after_guide, sid))

    return {
        "section_id": sid,
        "before_guide": before_guide,
        "after_guide": after_guide,
        "applied": bool(x.apply),
        "revision_id": revision_id,
        "model": resp.model,
        "usage": resp.usage,
    }


@app.post("/api/questions/{qid}/reformat-math-first")
async def reformat_question_math_first(qid: int, x: QuestionReformatRequest):
    """Preview or apply an AI math-first (solution_steps Math | Why) reformat for an existing question."""
    with db() as c:
        q = c.execute(
            "SELECT id, module_id, label, statement, solution, solution_steps, answer_summary, common_trap, expected_answer "
            "FROM question WHERE id=?",
            (qid,),
        ).fetchone()
        if not q:
            raise HTTPException(404, "Question not found")
        module_id = int(q["module_id"])
        before_solution = q["solution"] or ""
        before_steps = math_format.parse_solution_steps_json(q["solution_steps"])
        routing = ai_gateway.load_routing_settings(c)

    if x.apply and (x.proposed_solution_steps is not None or x.proposed_solution is not None):
        steps_list = [
            {"math": s.math.strip(), "why": s.why.strip()}
            for s in (x.proposed_solution_steps or [])
            if s.math.strip() or s.why.strip()
        ]
        ans = (x.answer_summary if x.answer_summary is not None else (q["answer_summary"] or "")).strip()
        trap = (x.common_trap if x.common_trap is not None else (q["common_trap"] or "")).strip()
        after_solution = (
            x.proposed_solution.strip()
            if x.proposed_solution is not None and x.proposed_solution.strip()
            else math_format.render_solution_markdown(
                before_solution if not steps_list else "",
                solution_steps=steps_list,
                answer_summary=ans,
                common_trap=trap,
                expected_answer=q["expected_answer"] or "",
            )
        )
        with db() as c:
            c.execute("BEGIN IMMEDIATE")
            c.execute(
                "UPDATE question SET solution=?, solution_steps=?, answer_summary=?, common_trap=? WHERE id=?",
                (after_solution, json.dumps(steps_list), ans, trap, qid),
            )
        return {
            "question_id": qid,
            "before_solution": before_solution,
            "after_solution": after_solution,
            "before_solution_steps": before_steps,
            "after_solution_steps": steps_list,
            "answer_summary": ans,
            "common_trap": trap,
            "applied": True,
            "model": None,
            "usage": {},
        }

    if not x.allow_cloud:
        raise HTTPException(400, "Explicit cloud permission required")
    if not before_solution.strip() and not before_steps:
        raise HTTPException(400, "Question has no saved solution to reformat")

    provider = ai_gateway.get_provider()
    if not provider.is_configured():
        raise HTTPException(
            503,
            "AI provider is not configured. Set OPENAI_API_KEY and a model in the backend environment.",
        )

    model, _tier = ai_gateway.resolve_model_for_task(
        routing,
        task="reformat_math_first",
        tier_override="deep",
    )
    instructions = (
        "You convert an existing worked math solution into structured math-first `Math | Why` steps.\n"
        "STRICT RULES:\n"
        "1. NEVER skip an intermediate mathematical step or change the final mathematical answer.\n"
        "2. Return valid JSON matching the schema: "
        '{"solution_steps": [{"math": "<LaTeX step>", "why": "<=12-word inline rationale>"}], '
        '"answer_summary": "<concise final answer in LaTeX>", "common_trap": "<1-line trap or check>"}.\n'
        "3. Put real dollar-delimited LaTeX equations/algebra in `math` and ultra-concise reasons in `why`.\n"
        "4. Preserve any markdown image/source links present in the original solution."
    )
    existing_payload = before_solution
    if not existing_payload.strip() and before_steps:
        existing_payload = math_format.render_solution_markdown(
            "",
            solution_steps=before_steps,
            answer_summary=q["answer_summary"] or "",
            common_trap=q["common_trap"] or "",
        )
    gw_req = ai_gateway.GatewayRequest(
        task="reformat_math_first",
        instructions=instructions,
        input_items=[
            {
                "role": "user",
                "content": (
                    f"Problem ({q['label']}):\n{q['statement']}\n\n"
                    f"Existing worked solution to convert:\n{existing_payload}"
                ),
            }
        ],
        model=model,
        allow_cloud=True,
        json_schema=("worked_solution_math_first", _QUESTION_REFORMAT_SCHEMA),
        max_output_tokens=4000,
    )
    try:
        resp = await provider.complete(gw_req)
    except ai_gateway.GatewayError as err:
        raise HTTPException(err.status_code, str(err)) from None
    except ValueError as err:
        raise HTTPException(400, str(err)) from None

    raw_text = _strip_code_fence(resp.text)
    steps_list: list[dict[str, str]] = []
    ans = ""
    trap = ""
    try:
        parsed_json = json.loads(raw_text)
        if isinstance(parsed_json, dict):
            steps_list = math_format.parse_solution_steps_json(parsed_json.get("solution_steps"))
            ans = str(parsed_json.get("answer_summary") or "").strip()
            trap = str(parsed_json.get("common_trap") or "").strip()
    except ValueError:
        # Graceful fallback if provider returned plain Markdown | Math | Why | table
        parsed_md = math_format.parse_worked_solution(raw_text)
        steps_list = [{"math": s.math, "why": s.why} for s in parsed_md.steps]
        ans = parsed_md.answer
        trap = parsed_md.trap

    if not steps_list:
        raise HTTPException(502, "AI provider did not return valid Math | Why solution steps")

    after_solution = math_format.render_solution_markdown(
        "",
        solution_steps=steps_list,
        answer_summary=ans,
        common_trap=trap,
        expected_answer=q["expected_answer"] or "",
    )

    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        ai_gateway.log_ai_event_and_cost(
            c,
            module_id=module_id,
            task="reformat_math_first",
            model=resp.model,
            usage=resp.usage,
        )
        if x.apply:
            c.execute(
                "UPDATE question SET solution=?, solution_steps=?, answer_summary=?, common_trap=? WHERE id=?",
                (after_solution, json.dumps(steps_list), ans, trap, qid),
            )

    return {
        "question_id": qid,
        "before_solution": before_solution,
        "after_solution": after_solution,
        "before_solution_steps": before_steps,
        "after_solution_steps": steps_list,
        "answer_summary": ans,
        "common_trap": trap,
        "applied": bool(x.apply),
        "model": resp.model,
        "usage": resp.usage,
    }


@app.post("/api/modules/{mid}/bundle/preview")
def preview_module_bundle(
    mid: int,
    file: UploadFile | None = File(default=None),
    manifest_json: str | None = Form(default=None),
    sidecars: list[UploadFile] | None = File(default=None),
):
    zip_bytes: bytes | None = None
    manifest_raw: str | None = None
    sidecar_payloads: list[tuple[str, bytes]] = []

    if file is not None:
        raw = file.file.read(bundle_import.MAX_ZIP_TOTAL_BYTES + 1)
        if len(raw) > bundle_import.MAX_ZIP_TOTAL_BYTES:
            raise HTTPException(413, "Uploaded bundle exceeds maximum size limit")
        fname = (file.filename or "").lower()
        if fname.endswith(".zip") or raw.startswith(b"PK\x03\x04"):
            zip_bytes = raw
        else:
            try:
                manifest_raw = raw.decode("utf-8-sig")
            except UnicodeDecodeError:
                raise HTTPException(400, "Uploaded manifest file must be valid UTF-8 JSON or a .zip bundle") from None
    elif manifest_json is not None and manifest_json.strip():
        manifest_raw = manifest_json
    else:
        raise HTTPException(400, "Upload a module-bundle.zip, a manifest.json file, or paste manifest JSON")

    for sc in sidecars or []:
        sc_bytes = sc.file.read(bundle_import.MAX_FILE_BYTES + 1)
        if len(sc_bytes) > bundle_import.MAX_FILE_BYTES:
            raise HTTPException(413, f"Sidecar file {sc.filename!r} exceeds 15 MiB limit")
        sidecar_payloads.append((sc.filename or "asset", sc_bytes))

    with db() as c:
        require(c, "module", mid)
        try:
            return bundle_import.stage_and_preview_bundle(
                c,
                DB,
                mid,
                zip_bytes=zip_bytes,
                manifest_raw=manifest_raw,
                sidecar_files=sidecar_payloads,
            )
        except KeyError:
            raise HTTPException(404, "Module not found") from None
        except bundle_import.BundleValidationError as err:
            raise HTTPException(
                400,
                {"message": err.message, "errors": err.errors},
            ) from None


@app.post("/api/modules/{mid}/bundle/import")
def commit_module_bundle(mid: int, x: BundleCommitRequest):
    stage_dir_to_clean: str | None = None
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(c, "module", mid)
        try:
            receipt = bundle_import.commit_staged_bundle(
                c,
                DB,
                mid,
                preview_id=x.preview_id,
                merge_policy=x.merge_policy,
                include_sections=x.include_sections,
                include_concepts=x.include_concepts,
                include_original_questions=x.include_original_questions,
                include_sparring_drills=x.include_sparring_drills,
                include_exam_reference=x.include_exam_reference,
                question_overrides=x.question_overrides,
            )
            stage_dir_to_clean = receipt.pop("_stage_dir", None)
        except KeyError:
            raise HTTPException(404, "Module not found") from None
        except FileNotFoundError as err:
            raise HTTPException(404, str(err)) from None
        except bundle_import.BundleValidationError as err:
            raise HTTPException(400, err.message) from None

    if stage_dir_to_clean:
        bundle_import.remove_stage_dir(stage_dir_to_clean)
    return receipt


class LearningNote(BaseModel):
    scope: str = Field(max_length=200)
    kind: Literal["Explanation", "Note", "Misconception"]
    text: str = Field(min_length=1, max_length=30000)


class LearningNotePatch(BaseModel):
    scope: str | None = Field(default=None, max_length=200)
    kind: Literal["Explanation", "Note", "Misconception"] | None = None
    text: str | None = Field(default=None, min_length=1, max_length=30000)


@app.get("/api/modules/{mid}/learning-notes")
def learning_notes(mid: int, q: str = ""):
    with db() as c:
        require(c, "module", mid)
        needle = "%" + q[:200] + "%"
        notes = rows(
            c,
            "SELECT id,scope,kind,text,created FROM learning_note WHERE module_id=? AND text LIKE ? ORDER BY id DESC LIMIT 100",
            (mid, needle),
        )
        turns = (
            rows(
                c,
                "SELECT id,scope,question,answer,mode,created FROM contextual_turn "
                "WHERE module_id=? AND (question LIKE ? OR answer LIKE ?) ORDER BY id DESC LIMIT 50",
                (mid, needle, needle),
            )
            if q.strip()
            else []
        )
        return {"notes": notes, "turns": turns}


@app.post("/api/modules/{mid}/learning-notes")
def add_learning_note(mid: int, x: LearningNote):
    text = require_non_blank(x.text, "Note text")
    with db() as c:
        require(c, "module", mid)
        return {
            "id": c.execute(
                "INSERT INTO learning_note(module_id,scope,kind,text) VALUES(?,?,?,?)",
                (mid, x.scope, x.kind, text),
            ).lastrowid
        }


@app.patch("/api/notes/{nid}")
def patch_learning_note(nid: int, x: LearningNotePatch):
    fields = x.model_fields_set
    with db() as c:
        require(c, "learning_note", nid)
        updates: list[str] = []
        values: list = []
        if "scope" in fields:
            if x.scope is None:
                raise HTTPException(400, "Scope cannot be null")
            updates.append("scope=?")
            values.append(x.scope)
        if "kind" in fields:
            if x.kind is None:
                raise HTTPException(400, "Kind cannot be null")
            updates.append("kind=?")
            values.append(x.kind)
        if "text" in fields:
            if x.text is None:
                raise HTTPException(400, "Note text cannot be null")
            updates.append("text=?")
            values.append(require_non_blank(x.text, "Note text"))
        if updates:
            values.append(nid)
            c.execute(f"UPDATE learning_note SET {', '.join(updates)} WHERE id=?", tuple(values))
        return rows(c, "SELECT id,module_id,scope,kind,text,created FROM learning_note WHERE id=?", (nid,))[0]


@app.delete("/api/notes/{nid}")
def delete_learning_note(nid: int):
    with db() as c:
        require(c, "learning_note", nid)
        c.execute("DELETE FROM learning_note WHERE id=?", (nid,))
    return {"ok": True}


_SEARCH_KIND_ORDER: dict[str, int] = {
    "exam_ref": 9,
    "concept": 8,
    "section": 7,
    "question": 6,
    "module": 5,
    "learning_task": 4,
    "resource": 3,
    "fitness_workout": 2,
    "calendar_event": 1,
}


def _clean_search_text(text: str | None) -> str:
    if not text:
        return ""
    # Strip markdown heading markers without disturbing LaTeX math
    cleaned = re.sub(r"(?m)^\s*#{1,6}\s+", "", text)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def _extract_search_snippet(
    text: str | None,
    q_lower: str,
    tokens: list[str],
    max_len: int = 160,
) -> str:
    cleaned = _clean_search_text(text)
    if not cleaned:
        return ""
    if len(cleaned) <= max_len:
        return cleaned
    lowered = cleaned.lower()
    pos = lowered.find(q_lower)
    if pos < 0:
        positions = [lowered.find(tok) for tok in tokens if lowered.find(tok) >= 0]
        pos = min(positions) if positions else 0
    start = max(0, pos - 48)
    end = min(len(cleaned), start + max_len)
    if end - start < max_len and start > 0:
        start = max(0, end - max_len)
    if start > 0:
        space_idx = cleaned.find(" ", start)
        if 0 <= space_idx < pos:
            start = space_idx + 1
    if end < len(cleaned):
        rspace_idx = cleaned.rfind(" ", start, end)
        if rspace_idx > pos + len(q_lower) // 2:
            end = rspace_idx
    snippet = cleaned[start:end].strip()
    if start > 0:
        snippet = "…" + snippet
    if end < len(cleaned):
        snippet = snippet + "…"
    return snippet


def _score_search_match(
    fields: list[tuple[str, int]],
    q_lower: str,
    tokens: list[str],
) -> tuple[int, str]:
    combined = " ".join((val or "").lower() for val, _ in fields)
    if not all(tok in combined for tok in tokens):
        return 0, ""
    best_score = 0
    best_snippet_source = ""
    matched_fields = 0
    for raw_val, weight in fields:
        val = (raw_val or "").strip()
        if not val:
            continue
        low = val.lower()
        field_score = 0
        if low == q_lower:
            field_score = weight * 120
        elif low.startswith(q_lower):
            field_score = weight * 85
        elif q_lower in low:
            field_score = weight * 55
        else:
            hits = sum(1 for tok in tokens if tok in low)
            if hits:
                field_score = weight * 15 * hits
        if field_score > 0:
            matched_fields += 1
            if field_score > best_score:
                best_score = field_score
                best_snippet_source = val
    if best_score <= 0:
        return 0, ""
    return best_score + min(matched_fields, 3) * 4, best_snippet_source


def legacy_global_search(
    q: str = "",
    course_id: int | None = None,
    limit: int = 24,
):
    """Ranked cross-course search across formulas, concepts, guide sections, questions, and modules."""
    cleaned_q = " ".join((q or "").strip().split())
    clamped_limit = max(1, min(limit, 100))
    if not cleaned_q:
        return {"query": "", "items": []}

    q_lower = cleaned_q.lower()
    tokens = [tok for tok in q_lower.split(" ") if tok]
    if not tokens:
        return {"query": "", "items": []}

    scored_results: list[tuple[tuple[int, int, int, int], dict]] = []

    with db() as c:
        course_clause = " AND co.id=?" if course_id is not None else ""
        course_args: tuple = (course_id,) if course_id is not None else ()

        # 1. Exam Reference Cards (formulas, cues, conditions, traps)
        exam_rows = rows(
            c,
            f"""SELECT er.id, er.module_id, er.problem_type, er.cue, er.key_formula,
                       er.conditions, er.common_trap_check,
                       m.name AS module_name, co.id AS course_id, co.name AS course_name
                FROM exam_reference_card er
                JOIN module m ON m.id=er.module_id
                JOIN course co ON co.id=m.course_id
                WHERE 1=1{course_clause}""",
            course_args,
        )
        for row in exam_rows:
            score, best_src = _score_search_match(
                [
                    (row["problem_type"], 10),
                    (row["key_formula"], 9),
                    (row["cue"], 7),
                    (row["conditions"], 5),
                    (row["common_trap_check"], 5),
                ],
                q_lower,
                tokens,
            )
            if score <= 0:
                continue
            snippet_src = best_src
            if snippet_src == (row["problem_type"] or "").strip():
                snippet_src = (
                    (row["key_formula"] or "").strip()
                    or (row["cue"] or "").strip()
                    or (row["conditions"] or "").strip()
                    or (row["common_trap_check"] or "").strip()
                )
            scored_results.append(
                (
                    (score, 0, _SEARCH_KIND_ORDER["exam_ref"], -int(row["id"])),
                    {
                        "kind": "exam_ref",
                        "id": int(row["id"]),
                        "title": row["problem_type"],
                        "subtitle": f"{row['course_name']} · {row['module_name']}",
                        "snippet": _extract_search_snippet(snippet_src, q_lower, tokens),
                        "course_id": int(row["course_id"]),
                        "course_name": row["course_name"],
                        "module_id": int(row["module_id"]),
                        "module_name": row["module_name"],
                        "section_id": None,
                    },
                )
            )

        # 2. Concept Nodes (title, description, slug)
        concept_rows = rows(
            c,
            f"""SELECT cn.id, cn.course_id, cn.module_id, cn.guide_section_id,
                       cn.title, cn.description, cn.slug,
                       co.name AS course_name, coalesce(m.name, '') AS module_name
                FROM concept_node cn
                JOIN course co ON co.id=cn.course_id
                LEFT JOIN module m ON m.id=cn.module_id
                WHERE 1=1{course_clause}""",
            course_args,
        )
        for row in concept_rows:
            score, best_src = _score_search_match(
                [
                    (row["title"], 10),
                    (row["slug"], 7),
                    (row["description"], 5),
                ],
                q_lower,
                tokens,
            )
            if score <= 0:
                continue
            snippet_src = best_src
            if snippet_src == (row["title"] or "").strip():
                snippet_src = (row["description"] or "").strip() or (row["slug"] or "").strip()
            subtitle = (
                f"{row['course_name']} · {row['module_name']}"
                if row["module_name"]
                else row["course_name"]
            )
            scored_results.append(
                (
                    (score, 0, _SEARCH_KIND_ORDER["concept"], -int(row["id"])),
                    {
                        "kind": "concept",
                        "id": int(row["id"]),
                        "title": row["title"],
                        "subtitle": subtitle,
                        "snippet": _extract_search_snippet(snippet_src, q_lower, tokens),
                        "course_id": int(row["course_id"]),
                        "course_name": row["course_name"],
                        "module_id": int(row["module_id"]) if row["module_id"] is not None else None,
                        "module_name": row["module_name"],
                        "section_id": (
                            int(row["guide_section_id"])
                            if row["guide_section_id"] is not None
                            else None
                        ),
                    },
                )
            )

        # 3. Sections (name, guide)
        section_rows = rows(
            c,
            f"""SELECT s.id, s.module_id, s.name, s.guide,
                       m.name AS module_name, co.id AS course_id, co.name AS course_name
                FROM section s
                JOIN module m ON m.id=s.module_id
                JOIN course co ON co.id=m.course_id
                WHERE 1=1{course_clause}""",
            course_args,
        )
        for row in section_rows:
            score, best_src = _score_search_match(
                [
                    (row["name"], 10),
                    (row["guide"], 5),
                ],
                q_lower,
                tokens,
            )
            if score <= 0:
                continue
            snippet_src = (
                row["guide"]
                if (row["guide"] or "").strip()
                and (best_src != (row["name"] or "").strip() or (row["guide"] or "").strip())
                else ""
            )
            scored_results.append(
                (
                    (score, 0, _SEARCH_KIND_ORDER["section"], -int(row["id"])),
                    {
                        "kind": "section",
                        "id": int(row["id"]),
                        "title": row["name"],
                        "subtitle": f"{row['course_name']} · {row['module_name']}",
                        "snippet": _extract_search_snippet(snippet_src, q_lower, tokens),
                        "course_id": int(row["course_id"]),
                        "course_name": row["course_name"],
                        "module_id": int(row["module_id"]),
                        "module_name": row["module_name"],
                        "section_id": int(row["id"]),
                    },
                )
            )

        # 4. Questions (label, stable_id, statement, group_name; prefer is_original=1 first)
        question_rows = rows(
            c,
            f"""SELECT q.id, q.module_id, q.section_id, q.source, q.label, q.stable_id,
                       q.group_name, q.statement, q.is_original,
                       m.name AS module_name, co.id AS course_id, co.name AS course_name
                FROM question q
                JOIN module m ON m.id=q.module_id
                JOIN course co ON co.id=m.course_id
                WHERE 1=1{course_clause}""",
            course_args,
        )
        for row in question_rows:
            score, best_src = _score_search_match(
                [
                    (row["label"], 10),
                    (row["stable_id"], 9),
                    (row["group_name"], 7),
                    (row["statement"], 5),
                ],
                q_lower,
                tokens,
            )
            if score <= 0:
                continue
            is_orig = int(row["is_original"] or 0) == 1
            if is_orig:
                score += 25
            snippet_src = best_src
            if snippet_src == (row["label"] or "").strip():
                snippet_src = (
                    (row["statement"] or "").strip()
                    or (row["group_name"] or "").strip()
                    or (row["stable_id"] or "").strip()
                )
            src_label = row["source"] if is_orig else f"{row['source']} (Drill)"
            scored_results.append(
                (
                    (score, 1 if is_orig else 0, _SEARCH_KIND_ORDER["question"], -int(row["id"])),
                    {
                        "kind": "question",
                        "id": int(row["id"]),
                        "title": row["label"],
                        "subtitle": f"{row['course_name']} · {row['module_name']} · {src_label}",
                        "snippet": _extract_search_snippet(snippet_src, q_lower, tokens),
                        "course_id": int(row["course_id"]),
                        "course_name": row["course_name"],
                        "module_id": int(row["module_id"]),
                        "module_name": row["module_name"],
                        "section_id": int(row["section_id"]) if row["section_id"] is not None else None,
                        "is_original": is_orig,
                    },
                )
            )

        # 5. Modules (name)
        module_rows = rows(
            c,
            f"""SELECT m.id, m.name, m.status, co.id AS course_id, co.name AS course_name
                FROM module m
                JOIN course co ON co.id=m.course_id
                WHERE 1=1{course_clause}""",
            course_args,
        )
        for row in module_rows:
            score, _ = _score_search_match([(row["name"], 10)], q_lower, tokens)
            if score <= 0:
                continue
            scored_results.append(
                (
                    (score, 0, _SEARCH_KIND_ORDER["module"], -int(row["id"])),
                    {
                        "kind": "module",
                        "id": int(row["id"]),
                        "title": row["name"],
                        "subtitle": row["course_name"],
                        "snippet": f"Status: {row['status']}" if row["status"] else "",
                        "course_id": int(row["course_id"]),
                        "course_name": row["course_name"],
                        "module_id": int(row["id"]),
                        "module_name": row["name"],
                        "section_id": None,
                    },
                )
            )

    # 6. Continuous Learning tasks (unscoped to academic course_id)
    if course_id is None:
        for row in continuous_learning.search_task_rows():
            score, best_src = _score_search_match(
                [
                    (row["title"], 10),
                    (row["path_title"], 6),
                    (row["notes"], 5),
                    (row["task_notes_text"], 5),
                    (row["resume"], 4),
                    (row["kind"], 3),
                ],
                q_lower,
                tokens,
            )
            if score <= 0:
                continue
            snippet_src = best_src
            if snippet_src == (row["title"] or "").strip():
                snippet_src = (
                    (row["notes"] or "").strip()
                    or (row["task_notes_text"] or "").strip()
                    or (row["resume"] or "").strip()
                )
            scored_results.append(
                (
                    (score, 0, _SEARCH_KIND_ORDER["learning_task"], -int(row["id"])),
                    {
                        "kind": "learning_task",
                        "id": int(row["id"]),
                        "title": row["title"],
                        "subtitle": f"{row['path_title']} · {row['kind']}",
                        "snippet": _extract_search_snippet(snippet_src, q_lower, tokens),
                        "path_id": int(row["path_id"]),
                        "course_id": None,
                        "course_name": "",
                        "module_id": None,
                        "module_name": "",
                        "section_id": None,
                    },
                )
            )

        for hit in investing.search_rows():
            score, _ = _score_search_match([(hit["title"], 10), (hit["detail"], 5)], q_lower, tokens)
            if score > 0:
                scored_results.append(((score, 0, 2, 0), {
                    "kind": "investing", "id": hit["id"], "title": hit["title"],
                    "subtitle": hit["section"], "snippet": hit["detail"][:160],
                    "course_id": None, "course_name": "", "module_id": None,
                    "module_name": "", "section_id": None,
                }))

        # 7. Fitness workouts (unscoped to academic course_id)
        for row in fitness.search_workout_rows():
            score, best_src = _score_search_match(
                [
                    (row["title"], 10),
                    (row["exercise_names"], 8),
                    (row["muscle_groups"], 7),
                    (row["sport"], 6),
                    (row["category"], 6),
                    (row["strength_focus"], 6),
                    (row["notes"], 5),
                    (row["date"], 6),
                    (row["pace"], 4),
                ],
                q_lower,
                tokens,
            )
            if score <= 0:
                continue
            combined_strength = (
                f"{row['exercise_names']} · {row['muscle_groups']}"
                if row["exercise_names"] and row["muscle_groups"]
                else (row["exercise_names"] or row["muscle_groups"])
            )
            snippet_src = best_src
            if snippet_src in (
                (row["title"] or "").strip(),
                (row["sport"] or "").strip(),
                (row["date"] or "").strip(),
            ):
                snippet_src = combined_strength or row["pace"]
            elif snippet_src in (row["exercise_names"], row["muscle_groups"]) and combined_strength:
                snippet_src = combined_strength
            date_rank = int(row["date"].replace("-", ""))
            scored_results.append(
                (
                    (score, 0, _SEARCH_KIND_ORDER["fitness_workout"], date_rank),
                    {
                        "kind": "fitness_workout",
                        "id": row["id"],
                        "title": row["title"],
                        "subtitle": f"{row['date']} · {row['sport']} · {row['primary_metric']}",
                        "snippet": _extract_search_snippet(snippet_src, q_lower, tokens) if snippet_src else "",
                        "date": row["date"],
                        "week": row["week"],
                        "course_id": None,
                        "course_name": "",
                        "module_id": None,
                        "module_name": "",
                        "section_id": None,
                    },
                )
            )

        # 8. Cached calendar events (today + next 7 days; read-only SQLite cache)
        for row in calendar_sync.search_cached_events():
            score, best_src = _score_search_match(
                [
                    (row["title"], 10),
                    (row["calendar"], 6),
                    (row["location"], 5),
                    (row["date"], 5),
                ],
                q_lower,
                tokens,
            )
            if score <= 0:
                continue
            snippet_src = best_src
            if snippet_src in (
                (row["title"] or "").strip(),
                (row["date"] or "").strip(),
            ):
                snippet_src = row["location"] or row["calendar"]
            date_rank = int(row["date"].replace("-", ""))
            scored_results.append(
                (
                    (score, 0, _SEARCH_KIND_ORDER["calendar_event"], -date_rank),
                    {
                        "kind": "calendar_event",
                        "id": row["id"],
                        "title": row["title"],
                        "subtitle": f"{row['date']} · {row['time_label']} · {row['calendar']}",
                        "snippet": _extract_search_snippet(snippet_src, q_lower, tokens) if snippet_src else "",
                        "date": row["date"],
                        "course_id": None,
                        "course_name": "",
                        "module_id": None,
                        "module_name": "",
                        "section_id": None,
                    },
                )
            )

    with daily_life.db() as local:
        records = workspace.rows(local)
        studio_records = studio_tabs.search_records(local)
        migrated_ids = studio_tabs.migrated_legacy_ids(local)
        resource_rows = resources.search_resource_rows(local) if course_id is None else []

    if course_id is None:
        for row in resource_rows:
            score, best_src = _score_search_match(
                [
                    (row["title"], 10),
                    (row["author"], 8),
                    (row["tags_text"], 8),
                    (row["category_name"], 6),
                    (row["domain"], 6),
                    (row["note"], 6),
                    (row["snapshot_text"], 5),
                ],
                q_lower,
                tokens,
            )
            if score <= 0:
                continue
            snippet_src = best_src
            if snippet_src == (row["title"] or "").strip():
                snippet_src = (
                    (row["note"] or "").strip()
                    or (row["snapshot_text"] or "").strip()
                    or (row["tags_text"] or "").strip()
                    or (row["author"] or "").strip()
                )
            sub_parts = [p for p in [row["category_name"], row["author"] or row["domain"]] if p]
            scored_results.append(
                (
                    (score, 0, _SEARCH_KIND_ORDER["resource"], -int(row["id"])),
                    {
                        "kind": "resource",
                        "id": int(row["id"]),
                        "title": row["title"],
                        "subtitle": " · ".join(sub_parts),
                        "snippet": _extract_search_snippet(snippet_src, q_lower, tokens),
                        "course_id": None,
                        "course_name": "",
                        "module_id": None,
                        "module_name": "",
                        "section_id": None,
                    },
                )
            )
    for tab, kinds in workspace.sections.items():
        legacy_unmigrated = [
            r for r in records if r["kind"] in kinds and r["id"] not in migrated_ids
        ]
        for entry in [dict(id=0, title=tab, kind=tab), *legacy_unmigrated]:
            score, _ = _score_search_match([(entry["title"], 10)], q_lower, tokens)
            if score > 0:
                scored_results.append(((score, 0, 1, entry["id"]), dict(
                    kind="workspace", id=f'{tab}/{entry["id"]}', title=entry["title"],
                    subtitle=tab, snippet=entry["kind"], course_id=None, course_name="",
                    module_id=None, module_name="", section_id=None)))
    for entry in studio_records:
        score, _ = _score_search_match([(entry["title"], 10)], q_lower, tokens)
        if score > 0:
            scored_results.append(((score, 0, 1, entry["sort_id"]), dict(
                kind="workspace", id=f'{entry["tab"]}/{entry["target"]}', title=entry["title"],
                subtitle=entry["tab"], snippet=entry["kind"], course_id=None, course_name="",
                module_id=None, module_name="", section_id=None)))

    scored_results.sort(key=lambda pair: pair[0], reverse=True)
    return {
        "query": cleaned_q,
        "items": [item for _, item in scored_results[:clamped_limit]],
    }


@app.get("/api/search")
def global_search(response: Response, q: str = "", course_id: int | None = None, limit: int = 24, types: str | None = None):
    """Return grouped results alongside the original search response for older clients."""
    import time
    import universal_search

    started = time.perf_counter()
    response.headers["Cache-Control"] = "no-store"
    result = universal_search.search(q, limit, types, DB)
    if types is None and Path(DB).is_file():
        try:
            result["items"] = legacy_global_search(q, course_id, limit)["items"]
        except (OSError, sqlite3.Error, ValueError):
            result["items"] = []
    else:
        result["items"] = []
    result["took_ms"] = round((time.perf_counter() - started) * 1000, 2)
    return result


class CourseExamCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    exam_date: str = Field(min_length=10, max_length=10)
    module_ids: list[int] = Field(default_factory=list, max_length=200)


class CourseExamPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    exam_date: str | None = Field(default=None, min_length=10, max_length=10)
    module_ids: list[int] | None = Field(default=None, max_length=200)


def _validate_iso_exam_date(raw: str) -> str:
    parsed = fsrs.parse_exam_date(raw)
    if parsed is None:
        raise HTTPException(400, "Exam date must be a valid ISO YYYY-MM-DD date")
    return parsed.isoformat()


def _validate_course_module_ids(c, course_id: int, module_ids: list[int]) -> list[int]:
    deduped: list[int] = []
    seen: set[int] = set()
    for mid in module_ids:
        if mid not in seen:
            seen.add(mid)
            deduped.append(int(mid))
    if not deduped:
        return []
    valid_ids = {
        int(row["id"])
        for row in rows(c, "SELECT id FROM module WHERE course_id=?", (course_id,))
    }
    if not set(deduped) <= valid_ids:
        raise HTTPException(400, "One or more module_ids do not belong to this course")
    return deduped


def _serialize_course_exam(row: dict) -> dict:
    return {
        "id": int(row["id"]),
        "course_id": int(row["course_id"]),
        "title": row["title"],
        "exam_date": row["exam_date"],
        "module_ids": dojo_service._parse_exam_module_ids(row["module_ids"]),
        "created_at": row["created_at"],
    }


@app.get("/api/courses/{cid}/exams")
def list_course_exams(cid: int):
    with db() as c:
        require(c, "course", cid)
        exam_rows = rows(
            c,
            """SELECT id, course_id, title, exam_date, module_ids, created_at
            FROM course_exam
            WHERE course_id=?
            ORDER BY exam_date ASC, id ASC""",
            (cid,),
        )
        return [_serialize_course_exam(r) for r in exam_rows]


@app.post("/api/courses/{cid}/exams")
def create_course_exam(cid: int, x: CourseExamCreate):
    title = require_non_blank(x.title, "Exam title")
    exam_date = _validate_iso_exam_date(x.exam_date)
    with db() as c:
        require(c, "course", cid)
        validated_mids = _validate_course_module_ids(c, cid, x.module_ids)
        exam_id = c.execute(
            "INSERT INTO course_exam(course_id, title, exam_date, module_ids) VALUES(?,?,?,?)",
            (cid, title, exam_date, json.dumps(validated_mids)),
        ).lastrowid
        created = rows(
            c,
            "SELECT id, course_id, title, exam_date, module_ids, created_at FROM course_exam WHERE id=?",
            (exam_id,),
        )[0]
        return _serialize_course_exam(created)


@app.patch("/api/exams/{exam_id}")
def patch_course_exam(exam_id: int, x: CourseExamPatch):
    fields = x.model_fields_set
    with db() as c:
        existing = c.execute(
            "SELECT id, course_id, title, exam_date, module_ids, created_at FROM course_exam WHERE id=?",
            (exam_id,),
        ).fetchone()
        if not existing:
            raise HTTPException(404, "Exam not found")
        updates: list[str] = []
        values: list = []
        if "title" in fields:
            if x.title is None:
                raise HTTPException(400, "Exam title cannot be null")
            updates.append("title=?")
            values.append(require_non_blank(x.title, "Exam title"))
        if "exam_date" in fields:
            if x.exam_date is None:
                raise HTTPException(400, "Exam date cannot be null")
            updates.append("exam_date=?")
            values.append(_validate_iso_exam_date(x.exam_date))
        if "module_ids" in fields:
            if x.module_ids is None:
                raise HTTPException(400, "module_ids cannot be null")
            validated_mids = _validate_course_module_ids(c, int(existing["course_id"]), x.module_ids)
            updates.append("module_ids=?")
            values.append(json.dumps(validated_mids))
        if updates:
            values.append(exam_id)
            c.execute(f"UPDATE course_exam SET {', '.join(updates)} WHERE id=?", tuple(values))
        updated = rows(
            c,
            "SELECT id, course_id, title, exam_date, module_ids, created_at FROM course_exam WHERE id=?",
            (exam_id,),
        )[0]
        return _serialize_course_exam(updated)


@app.delete("/api/exams/{exam_id}")
def delete_course_exam(exam_id: int):
    with db() as c:
        require(c, "course_exam", exam_id)
        c.execute("DELETE FROM course_exam WHERE id=?", (exam_id,))
    return {"ok": True}
