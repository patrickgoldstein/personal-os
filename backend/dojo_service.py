"""Business logic for dual-mode Practice Dojo, FSRS persistence, concept DAG, Error Bank, and dojo_gate."""
from __future__ import annotations

from collections import deque
from datetime import date, datetime
import json
import random
import sqlite3
from typing import Any

import db as db_store
import fsrs


def _section_for_group(c: sqlite3.Connection, module_id: int | None, group_name: str) -> int | None:
    if not module_id:
        return None
    secs = db_store.rows(c, "SELECT id, name FROM section WHERE module_id=? ORDER BY id", (module_id,))
    if not secs:
        return None
    needle = group_name.strip().lower()
    for sec in secs:
        if sec["name"].strip().lower() == needle:
            return sec["id"]
    return secs[0]["id"]


def ensure_concept_for_group(
    c: sqlite3.Connection,
    course_id: int,
    module_id: int | None,
    group_name: str,
) -> int:
    """Find or create a concept_node for (course_id, group_name) and return its ID."""
    title = group_name.strip() or "General"
    base_slug = fsrs.slugify(title)
    existing = c.execute(
        "SELECT id, module_id, guide_section_id FROM concept_node WHERE course_id=? AND slug=?",
        (course_id, base_slug),
    ).fetchone()
    if existing:
        if existing["module_id"] is None and module_id is not None:
            guide_id = existing["guide_section_id"] or _section_for_group(c, module_id, title)
            c.execute(
                "UPDATE concept_node SET module_id=?, guide_section_id=? WHERE id=?",
                (module_id, guide_id, existing["id"]),
            )
        return existing["id"]
    guide_section_id = _section_for_group(c, module_id, title)
    return c.execute(
        "INSERT INTO concept_node(course_id, module_id, slug, title, guide_section_id) VALUES(?,?,?,?,?)",
        (course_id, module_id, base_slug, title, guide_section_id),
    ).lastrowid


def sync_course_concepts(c: sqlite3.Connection, course_id: int, module_id: int | None = None) -> int:
    """Link any questions/drills without concept_id to synced concept_node records."""
    if module_id is not None:
        unlinked = db_store.rows(
            c,
            "SELECT id, module_id, group_name FROM question WHERE module_id=? AND concept_id IS NULL ORDER BY id",
            (module_id,),
        )
    else:
        unlinked = db_store.rows(
            c,
            """SELECT q.id, q.module_id, q.group_name
            FROM question q JOIN module m ON m.id=q.module_id
            WHERE m.course_id=? AND q.concept_id IS NULL ORDER BY m.position ASC, m.id ASC, q.id ASC""",
            (course_id,),
        )
    linked = 0
    for q in unlinked:
        cid = ensure_concept_for_group(c, course_id, q["module_id"], q["group_name"])
        c.execute("UPDATE question SET concept_id=? WHERE id=?", (cid, q["id"]))
        linked += 1
    return linked


def would_create_cycle(
    c: sqlite3.Connection,
    course_id: int,
    prerequisite_id: int,
    dependent_id: int,
) -> bool:
    """Return True if adding edge (prerequisite_id -> dependent_id) introduces a cycle in the DAG."""
    if prerequisite_id == dependent_id:
        return True
    edges = db_store.rows(
        c,
        "SELECT prerequisite_concept_id, dependent_concept_id FROM concept_edge WHERE course_id=?",
        (course_id,),
    )
    adj: dict[int, list[int]] = {}
    for edge in edges:
        adj.setdefault(edge["prerequisite_concept_id"], []).append(edge["dependent_concept_id"])
    # Check if prerequisite_id is reachable from dependent_id
    queue: deque[int] = deque([dependent_id])
    visited: set[int] = {dependent_id}
    while queue:
        node = queue.popleft()
        for nxt in adj.get(node, ()):
            if nxt == prerequisite_id:
                return True
            if nxt not in visited:
                visited.add(nxt)
                queue.append(nxt)
    return False


def diagnose_upstream_gaps(
    c: sqlite3.Connection,
    concept_id: int,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Traverse upstream prerequisites of concept_id and identify weakest upstream gaps + target guide section."""
    now_dt = now or fsrs.utc_now()
    target = c.execute(
        """SELECT cn.*, m.name AS module_name, s.name AS guide_section_name
        FROM concept_node cn
        LEFT JOIN module m ON m.id=cn.module_id
        LEFT JOIN section s ON s.id=cn.guide_section_id
        WHERE cn.id=?""",
        (concept_id,),
    ).fetchone()
    if not target:
        return {"concept_id": concept_id, "upstream_prerequisites": [], "weakest_prerequisite": None, "recommended_guide_section_id": None}

    course_id = target["course_id"]
    all_edges = db_store.rows(
        c,
        "SELECT prerequisite_concept_id, dependent_concept_id FROM concept_edge WHERE course_id=?",
        (course_id,),
    )
    prereqs_of: dict[int, list[int]] = {}
    for edge in all_edges:
        prereqs_of.setdefault(edge["dependent_concept_id"], []).append(edge["prerequisite_concept_id"])

    # BFS upstream
    depths: dict[int, int] = {}
    queue: deque[tuple[int, int]] = deque([(concept_id, 0)])
    while queue:
        curr, dist = queue.popleft()
        for pre in prereqs_of.get(curr, ()):
            if pre not in depths:
                depths[pre] = dist + 1
                queue.append((pre, dist + 1))

    if not depths:
        return {
            "concept_id": concept_id,
            "concept_title": target["title"],
            "decay_flag": bool(target["decay_flag"]),
            "upstream_prerequisites": [],
            "weakest_prerequisite": None,
            "recommended_guide_section_id": target["guide_section_id"],
            "recommended_guide_section_name": target["guide_section_name"],
        }

    placeholders = ",".join("?" for _ in depths)
    nodes = db_store.rows(
        c,
        f"""SELECT cn.*, m.name AS module_name, s.name AS guide_section_name
        FROM concept_node cn
        LEFT JOIN module m ON m.id=cn.module_id
        LEFT JOIN section s ON s.id=cn.guide_section_id
        WHERE cn.id IN ({placeholders})""",
        tuple(depths.keys()),
    )
    enriched = []
    for node in nodes:
        r_val = fsrs.retrievability(node["fsrs_stability"], node["fsrs_last_review"], now_dt)
        enriched.append(
            {
                "id": node["id"],
                "slug": node["slug"],
                "title": node["title"],
                "module_id": node["module_id"],
                "module_name": node["module_name"],
                "guide_section_id": node["guide_section_id"],
                "guide_section_name": node["guide_section_name"],
                "mastery_score": node["mastery_score"],
                "decay_flag": bool(node["decay_flag"]),
                "retrievability": r_val,
                "fsrs_lapses": node["fsrs_lapses"],
                "depth": depths[node["id"]],
            }
        )

    enriched.sort(
        key=lambda item: (
            not item["decay_flag"],
            item["mastery_score"],
            item["retrievability"],
            -item["fsrs_lapses"],
            item["depth"],
            item["id"],
        )
    )
    weakest = enriched[0] if enriched else None
    rec_section_id = next((item["guide_section_id"] for item in enriched if item["guide_section_id"]), target["guide_section_id"])
    rec_section_name = next(
        (item["guide_section_name"] for item in enriched if item["guide_section_id"] == rec_section_id),
        target["guide_section_name"],
    )
    return {
        "concept_id": concept_id,
        "concept_title": target["title"],
        "decay_flag": bool(target["decay_flag"]),
        "upstream_prerequisites": enriched,
        "weakest_prerequisite": weakest,
        "recommended_guide_section_id": rec_section_id,
        "recommended_guide_section_name": rec_section_name,
    }


def list_course_concepts(
    c: sqlite3.Connection,
    course_id: int,
    module_id: int | None = None,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    now_dt = now or fsrs.utc_now()
    sql = """SELECT cn.*, m.name AS module_name, s.name AS guide_section_name,
                    s.module_id AS guide_section_module_id
             FROM concept_node cn
             LEFT JOIN module m ON m.id=cn.module_id
             LEFT JOIN section s ON s.id=cn.guide_section_id
             WHERE cn.course_id=?"""
    args: list[Any] = [course_id]
    if module_id is not None:
        sql += " AND cn.module_id=?"
        args.append(module_id)
    sql += " ORDER BY coalesce(m.position, 0) ASC, coalesce(cn.module_id, 0) ASC, cn.id ASC"
    nodes = db_store.rows(c, sql, tuple(args))
    edges = db_store.rows(
        c,
        "SELECT id, prerequisite_concept_id, dependent_concept_id FROM concept_edge WHERE course_id=?",
        (course_id,),
    )
    prereqs: dict[int, list[int]] = {}
    deps: dict[int, list[int]] = {}
    for edge in edges:
        prereqs.setdefault(edge["dependent_concept_id"], []).append(edge["prerequisite_concept_id"])
        deps.setdefault(edge["prerequisite_concept_id"], []).append(edge["dependent_concept_id"])

    err_rows = db_store.rows(
        c,
        """SELECT concept_id,
           sum(CASE WHEN status='open' THEN 1 ELSE 0 END) AS open_errors,
           sum(CASE WHEN status='open' AND severity='P0' THEN 1 ELSE 0 END) AS open_p0
        FROM error_bank_entry WHERE course_id=? AND concept_id IS NOT NULL GROUP BY concept_id""",
        (course_id,),
    )
    err_map = {r["concept_id"]: (r["open_errors"] or 0, r["open_p0"] or 0) for r in err_rows}

    q_counts = db_store.rows(
        c,
        """SELECT concept_id, count(*) AS total,
           sum(CASE WHEN scaffolding='stripped' THEN 1 ELSE 0 END) AS stripped_total
        FROM question WHERE concept_id IS NOT NULL GROUP BY concept_id""",
    )
    q_map = {r["concept_id"]: (r["total"] or 0, r["stripped_total"] or 0) for r in q_counts}

    out: list[dict[str, Any]] = []
    for node in nodes:
        cid = node["id"]
        open_err, open_p0 = err_map.get(cid, (0, 0))
        q_total, stripped_total = q_map.get(cid, (0, 0))
        r_val = fsrs.retrievability(node["fsrs_stability"], node["fsrs_last_review"], now_dt)
        next_dt = fsrs.parse_iso(node["fsrs_next_review"])
        is_due = bool(next_dt and next_dt <= now_dt)
        entry = {
            "id": cid,
            "course_id": node["course_id"],
            "module_id": node["module_id"],
            "module_name": node["module_name"],
            "slug": node["slug"],
            "title": node["title"],
            "description": node["description"],
            "guide_section_id": node["guide_section_id"],
            "guide_section_name": node["guide_section_name"],
            "guide_section_module_id": node["guide_section_module_id"],
            "mastery_score": node["mastery_score"],
            "decay_flag": bool(node["decay_flag"]),
            "fluency_followup": bool(node["fluency_followup"]),
            "calibration_bias": node["calibration_bias"],
            "stripped_passed": bool(node["stripped_passed"]),
            "stability": node["fsrs_stability"],
            "difficulty": node["fsrs_difficulty"],
            "reps": node["fsrs_reps"],
            "lapses": node["fsrs_lapses"],
            "state": node["fsrs_state"],
            "last_review": node["fsrs_last_review"],
            "next_review": node["fsrs_next_review"],
            "last_implicit_refresh": node["last_implicit_refresh"],
            "implicit_credit_count": int(node["implicit_credit_count"] or 0),
            "retrievability": r_val,
            "is_due": is_due,
            "prerequisites": prereqs.get(cid, []),
            "dependents": deps.get(cid, []),
            "open_error_count": open_err,
            "open_p0_count": open_p0,
            "question_count": q_total,
            "stripped_drill_count": stripped_total,
        }
        if node["decay_flag"] or node["fsrs_lapses"] >= 2:
            entry["upstream_diagnosis"] = diagnose_upstream_gaps(c, cid, now_dt)
        else:
            entry["upstream_diagnosis"] = None
        out.append(entry)
    return out


def evaluate_dojo_gate(c: sqlite3.Connection, module_id: int, now: datetime | None = None) -> dict[str, Any]:
    """Evaluate module dojo_gate status: draft -> artifacts_ready -> dojo_verified."""
    mod = c.execute("SELECT id, course_id, name FROM module WHERE id=?", (module_id,)).fetchone()
    if not mod:
        raise KeyError("Module not found")
    course_id = mod["course_id"]

    guide_ready = bool(
        c.execute(
            "SELECT 1 FROM section WHERE module_id=? AND length(trim(guide))>0 LIMIT 1",
            (module_id,),
        ).fetchone()
    )
    question_count = c.execute("SELECT count(*) FROM question WHERE module_id=?", (module_id,)).fetchone()[0]
    concepts = db_store.rows(
        c,
        "SELECT id, slug, title, mastery_score, decay_flag, stripped_passed FROM concept_node WHERE module_id=? ORDER BY id",
        (module_id,),
    )
    concept_ids = [row["id"] for row in concepts]

    if concept_ids:
        placeholders = ",".join("?" for _ in concept_ids)
        open_p0_count = c.execute(
            f"""SELECT count(*) FROM error_bank_entry
            WHERE status='open' AND severity='P0'
            AND (module_id=? OR concept_id IN ({placeholders}))""",
            (module_id, *concept_ids),
        ).fetchone()[0]
    else:
        open_p0_count = c.execute(
            "SELECT count(*) FROM error_bank_entry WHERE status='open' AND severity='P0' AND module_id=?",
            (module_id,),
        ).fetchone()[0]

    stripped_item_passes = c.execute(
        """SELECT count(*) FROM item i
        JOIN question q ON q.id=i.question_id
        WHERE q.module_id=? AND q.scaffolding='stripped'
          AND coalesce(i.hints_used, 0)=0
          AND coalesce(i.concept_review_opened, 0)=0
          AND (i.result='Independent' OR (i.rubric_score IS NOT NULL AND i.rubric_score>=80))""",
        (module_id,),
    ).fetchone()[0]

    stripped_concept_passes = sum(1 for row in concepts if row["stripped_passed"])
    stripped_passed_count = max(stripped_concept_passes, stripped_item_passes)
    decayed_concepts = [row for row in concepts if row["decay_flag"]]
    mastered_concepts = [row for row in concepts if row["mastery_score"] >= 4.0]
    unmastered_concepts = [row for row in concepts if row["mastery_score"] < 4.0]

    checks = {
        "has_concepts": len(concepts) >= 1,
        "all_concepts_mastered": len(concepts) >= 1 and len(unmastered_concepts) == 0,
        "zero_open_p0": open_p0_count == 0,
        "zero_decay_flags": len(decayed_concepts) == 0,
        "stripped_drill_passed": stripped_passed_count >= 1,
    }

    if all(checks.values()):
        gate_status = "dojo_verified"
    elif guide_ready or question_count > 0 or len(concepts) > 0:
        gate_status = "artifacts_ready"
    else:
        gate_status = "draft"

    blocking_reasons: list[str] = []
    if not checks["has_concepts"]:
        blocking_reasons.append("Add at least one concept node or question to this module")
    if not checks["all_concepts_mastered"] and concepts:
        blocking_reasons.append(
            f"{len(unmastered_concepts)} of {len(concepts)} concepts are below mastery 4"
        )
    if not checks["zero_open_p0"]:
        blocking_reasons.append(f"{open_p0_count} open P0 Error Bank entries remain")
    if not checks["zero_decay_flags"]:
        blocking_reasons.append(f"{len(decayed_concepts)} concept(s) have active decay flags")
    if not checks["stripped_drill_passed"]:
        blocking_reasons.append("Pass at least 1 zero-hint stripped cold-start drill")

    return {
        "module_id": module_id,
        "course_id": course_id,
        "gate_status": gate_status,
        "checks": checks,
        "concepts_total": len(concepts),
        "concepts_at_mastery_4": len(mastered_concepts),
        "open_p0_count": open_p0_count,
        "decayed_count": len(decayed_concepts),
        "stripped_passed_count": stripped_passed_count,
        "blocking_concepts": [
            {
                "id": row["id"],
                "title": row["title"],
                "mastery_score": row["mastery_score"],
                "decay_flag": bool(row["decay_flag"]),
                "stripped_passed": bool(row["stripped_passed"]),
            }
            for row in concepts
            if row["mastery_score"] < 4.0 or row["decay_flag"]
        ],
        "blocking_reasons": blocking_reasons,
    }


def list_error_bank(
    c: sqlite3.Connection,
    course_id: int,
    *,
    status: str | None = None,
    severity: str | None = None,
    module_id: int | None = None,
    concept_id: int | None = None,
) -> list[dict[str, Any]]:
    sql = """SELECT e.*,
        m.name AS module_name,
        cn.title AS concept_title,
        cn.slug AS concept_slug,
        q.label AS question_label,
        s.name AS guide_section_name,
        (SELECT rt.id FROM course_review_task rt
         WHERE rt.error_bank_entry_id=e.id ORDER BY rt.id DESC LIMIT 1) AS review_task_id,
        (SELECT rt.status FROM course_review_task rt
         WHERE rt.error_bank_entry_id=e.id ORDER BY rt.id DESC LIMIT 1) AS review_task_status
    FROM error_bank_entry e
    LEFT JOIN module m ON m.id=e.module_id
    LEFT JOIN concept_node cn ON cn.id=e.concept_id
    LEFT JOIN question q ON q.id=e.question_id
    LEFT JOIN section s ON s.id=e.guide_section_id
    WHERE e.course_id=?"""
    args: list[Any] = [course_id]
    if status and status != "all":
        sql += " AND e.status=?"
        args.append(status)
    if severity:
        sql += " AND e.severity=?"
        args.append(severity)
    if module_id is not None:
        sql += " AND e.module_id=?"
        args.append(module_id)
    if concept_id is not None:
        sql += " AND e.concept_id=?"
        args.append(concept_id)
    sql += " ORDER BY CASE e.status WHEN 'open' THEN 0 ELSE 1 END, CASE e.severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, e.id DESC"
    return db_store.rows(c, sql, tuple(args))


def upsert_error_bank_from_attempt(
    c: sqlite3.Connection,
    *,
    course_id: int,
    module_id: int | None,
    concept_id: int | None,
    question_id: int,
    session_id: int,
    severity: str,
    error_tag: str,
    calibration_verdict: str,
    summary: str,
    guide_section_id: int | None,
) -> int:
    existing = c.execute(
        """SELECT id FROM error_bank_entry
        WHERE course_id=? AND session_id=? AND question_id=?""",
        (course_id, session_id, question_id),
    ).fetchone()
    if existing:
        c.execute(
            """UPDATE error_bank_entry
            SET severity=?, error_tag=?, calibration_verdict=?, summary=?, guide_section_id=?,
                concept_id=?, status='open', updated=CURRENT_TIMESTAMP
            WHERE id=?""",
            (severity, error_tag, calibration_verdict, summary, guide_section_id, concept_id, existing["id"]),
        )
        return existing["id"]
    return c.execute(
        """INSERT INTO error_bank_entry(
            course_id, module_id, concept_id, question_id, session_id,
            severity, error_tag, calibration_verdict, summary, guide_section_id, status
        ) VALUES(?,?,?,?,?,?,?,?,?,?,'open')""",
        (
            course_id,
            module_id,
            concept_id,
            question_id,
            session_id,
            severity,
            error_tag,
            calibration_verdict,
            summary,
            guide_section_id,
        ),
    ).lastrowid


def maybe_clear_concept_decay_on_remediation(c: sqlite3.Connection, concept_id: int | None) -> None:
    """Clear decay_flag if no open P0 entries remain and the latest attempt on this concept passed."""
    if not concept_id:
        return
    open_p0 = c.execute(
        "SELECT count(*) FROM error_bank_entry WHERE concept_id=? AND status='open' AND severity='P0'",
        (concept_id,),
    ).fetchone()[0]
    if open_p0 > 0:
        return
    latest = c.execute(
        """SELECT i.result, i.rubric_score, i.calibration_verdict
        FROM item i JOIN question q ON q.id=i.question_id
        WHERE q.concept_id=? AND i.result NOT IN ('Pending', 'Skipped')
        ORDER BY coalesce(i.graded_at, '') DESC, i.session_id DESC LIMIT 1""",
        (concept_id,),
    ).fetchone()
    if latest and (
        latest["calibration_verdict"] in ("calibrated_mastery", "underconfident_pass")
        or latest["result"] == "Independent"
        or (latest["rubric_score"] is not None and latest["rubric_score"] >= 80.0)
    ):
        c.execute("UPDATE concept_node SET decay_flag=0 WHERE id=?", (concept_id,))


SEVERITY_RANK = {"P0": 0, "P1": 1, "P2": 2}


def _review_task_select_sql() -> str:
    return """SELECT rt.*,
        co.name AS course_name,
        m.name AS module_name,
        cn.title AS concept_title,
        cn.slug AS concept_slug,
        s.name AS guide_section_name,
        pre.title AS prerequisite_concept_title,
        pre.module_id AS prerequisite_module_id,
        pre.guide_section_id AS prerequisite_guide_section_id,
        ps.name AS prerequisite_guide_section_name,
        eb.status AS error_bank_status
    FROM course_review_task rt
    JOIN course co ON co.id=rt.course_id
    JOIN module m ON m.id=rt.module_id
    LEFT JOIN concept_node cn ON cn.id=rt.concept_id
    LEFT JOIN section s ON s.id=rt.guide_section_id
    LEFT JOIN concept_node pre ON pre.id=rt.prerequisite_concept_id
    LEFT JOIN section ps ON ps.id=pre.guide_section_id
    LEFT JOIN error_bank_entry eb ON eb.id=rt.error_bank_entry_id"""


def get_review_task(c: sqlite3.Connection, task_id: int) -> dict[str, Any] | None:
    rows = db_store.rows(c, _review_task_select_sql() + " WHERE rt.id=?", (task_id,))
    return rows[0] if rows else None


def list_review_tasks(
    c: sqlite3.Connection,
    *,
    course_id: int | None = None,
    module_id: int | None = None,
    status: str | None = None,
) -> list[dict[str, Any]]:
    sql = _review_task_select_sql() + " WHERE 1=1"
    args: list[Any] = []
    if course_id is not None:
        sql += " AND rt.course_id=?"
        args.append(course_id)
    if module_id is not None:
        sql += " AND rt.module_id=?"
        args.append(module_id)
    if status and status != "all":
        sql += " AND rt.status=?"
        args.append(status)
    sql += (
        " ORDER BY CASE rt.status WHEN 'open' THEN 0 WHEN 'verified' THEN 1 ELSE 2 END, "
        "CASE rt.severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, rt.id DESC"
    )
    return db_store.rows(c, sql, tuple(args))


def review_task_counts_by_course(c: sqlite3.Connection) -> dict[int, tuple[int, int]]:
    rows = db_store.rows(
        c,
        """SELECT course_id,
           count(*) AS open_count,
           sum(CASE WHEN severity='P0' THEN 1 ELSE 0 END) AS open_p0_count
        FROM course_review_task
        WHERE status='open'
        GROUP BY course_id""",
    )
    return {r["course_id"]: (int(r["open_count"] or 0), int(r["open_p0_count"] or 0)) for r in rows}


def review_task_counts_by_module(
    c: sqlite3.Connection, course_id: int | None = None
) -> dict[int, tuple[int, int]]:
    if course_id is not None:
        rows = db_store.rows(
            c,
            """SELECT module_id,
               count(*) AS open_count,
               sum(CASE WHEN severity='P0' THEN 1 ELSE 0 END) AS open_p0_count
            FROM course_review_task
            WHERE status='open' AND course_id=?
            GROUP BY module_id""",
            (course_id,),
        )
    else:
        rows = db_store.rows(
            c,
            """SELECT module_id,
               count(*) AS open_count,
               sum(CASE WHEN severity='P0' THEN 1 ELSE 0 END) AS open_p0_count
            FROM course_review_task
            WHERE status='open'
            GROUP BY module_id""",
        )
    return {r["module_id"]: (int(r["open_count"] or 0), int(r["open_p0_count"] or 0)) for r in rows}


def upsert_course_review_task(
    c: sqlite3.Connection,
    *,
    course_id: int,
    module_id: int,
    concept_id: int | None,
    guide_section_id: int | None,
    error_bank_entry_id: int | None,
    prerequisite_concept_id: int | None,
    severity: str,
    error_tag: str,
    reason: str,
    source_session_id: int | None,
) -> int:
    """Create or escalate/update an open course_review_task for (course_id, module_id, concept_id, error_tag)."""
    existing = None
    # If this miss happened inside a verification drill for an open task on the same concept/module,
    # update that existing task rather than creating a duplicate.
    if source_session_id is not None:
        sess_row = c.execute(
            "SELECT verify_review_task_id FROM session WHERE id=?",
            (source_session_id,),
        ).fetchone()
        if sess_row and sess_row["verify_review_task_id"]:
            linked = c.execute(
                "SELECT * FROM course_review_task WHERE id=? AND status='open'",
                (sess_row["verify_review_task_id"],),
            ).fetchone()
            if linked and linked["module_id"] == module_id and (
                linked["concept_id"] == concept_id or linked["concept_id"] is None
            ):
                existing = linked

    if existing is None:
        if concept_id is not None:
            existing = c.execute(
                """SELECT * FROM course_review_task
                WHERE course_id=? AND module_id=? AND concept_id=? AND error_tag=? AND status='open'
                ORDER BY id DESC LIMIT 1""",
                (course_id, module_id, concept_id, error_tag),
            ).fetchone()
        else:
            existing = c.execute(
                """SELECT * FROM course_review_task
                WHERE course_id=? AND module_id=? AND concept_id IS NULL AND error_tag=? AND status='open'
                ORDER BY id DESC LIMIT 1""",
                (course_id, module_id, error_tag),
            ).fetchone()

    if existing is not None:
        old_sev = existing["severity"] or "P1"
        escalated = SEVERITY_RANK.get(severity, 1) < SEVERITY_RANK.get(old_sev, 1)
        merged_sev = severity if escalated else old_sev
        next_eb_id = (
            error_bank_entry_id
            if (error_bank_entry_id is not None and (existing["error_bank_entry_id"] is None or escalated))
            else existing["error_bank_entry_id"]
        )
        c.execute(
            """UPDATE course_review_task
            SET severity=?, reason=?,
                guide_section_id=coalesce(?, guide_section_id),
                error_bank_entry_id=?,
                prerequisite_concept_id=coalesce(?, prerequisite_concept_id),
                source_session_id=coalesce(?, source_session_id)
            WHERE id=?""",
            (
                merged_sev,
                reason,
                guide_section_id,
                next_eb_id,
                prerequisite_concept_id,
                source_session_id,
                existing["id"],
            ),
        )
        return int(existing["id"])

    return int(
        c.execute(
            """INSERT INTO course_review_task(
                course_id, module_id, concept_id, guide_section_id,
                error_bank_entry_id, prerequisite_concept_id,
                severity, error_tag, reason, status, source_session_id
            ) VALUES(?,?,?,?,?,?,?,?,?,'open',?)""",
            (
                course_id,
                module_id,
                concept_id,
                guide_section_id,
                error_bank_entry_id,
                prerequisite_concept_id,
                severity,
                error_tag,
                reason,
                source_session_id,
            ),
        ).lastrowid
    )


def evaluate_verify_session(
    c: sqlite3.Connection,
    session_id: int,
    *,
    now: datetime | None = None,
) -> dict[str, Any] | None:
    """Evaluate a completed verification session and auto-close or retain its linked course_review_task."""
    now_dt = now or fsrs.utc_now()
    sess = c.execute(
        "SELECT id, verify_review_task_id, outcome FROM session WHERE id=?",
        (session_id,),
    ).fetchone()
    if not sess or not sess["verify_review_task_id"]:
        return None
    task_id = int(sess["verify_review_task_id"])
    task = c.execute("SELECT * FROM course_review_task WHERE id=?", (task_id,)).fetchone()
    if not task:
        return None

    items = db_store.rows(
        c,
        "SELECT question_id, result, rubric_score, calibration_verdict FROM item WHERE session_id=?",
        (session_id,),
    )
    attempted = [it for it in items if it["result"] not in ("Pending", "Skipped")]
    has_failure = any(
        it["result"] in ("Incorrect", "Unable")
        or it["calibration_verdict"] == "high_confidence_miss"
        for it in items
    )
    has_strong_pass = any(
        it["result"] == "Independent"
        or (it["rubric_score"] is not None and float(it["rubric_score"]) >= 80.0)
        for it in items
    )
    passed = bool(attempted) and (not has_failure) and has_strong_pass

    if passed:
        resolved_iso = fsrs.format_iso(now_dt)
        c.execute(
            """UPDATE course_review_task
            SET status='verified', resolved_at=?, verify_session_id=?
            WHERE id=?""",
            (resolved_iso, session_id, task_id),
        )
        if task["error_bank_entry_id"]:
            c.execute(
                """UPDATE error_bank_entry
                SET status='remediated', updated=CURRENT_TIMESTAMP
                WHERE id=? AND status='open'""",
                (task["error_bank_entry_id"],),
            )
        if task["concept_id"]:
            remaining_p0_tasks = c.execute(
                """SELECT count(*) FROM course_review_task
                WHERE concept_id=? AND status='open' AND severity='P0'""",
                (task["concept_id"],),
            ).fetchone()[0]
            if remaining_p0_tasks == 0:
                c.execute(
                    "UPDATE concept_node SET decay_flag=0 WHERE id=?",
                    (task["concept_id"],),
                )
        return {
            "review_task_id": task_id,
            "passed": True,
            "status": "verified",
            "message": "Review task verified & closed!",
            "module_id": task["module_id"],
            "concept_id": task["concept_id"],
            "guide_section_id": task["guide_section_id"],
        }

    # Verification drill did not pass: keep open and update reason
    existing_reason = (task["reason"] or "").strip()
    prefix = "Re-verify drill did not pass — "
    if existing_reason.startswith(prefix):
        updated_reason = existing_reason
    elif existing_reason:
        updated_reason = f"{prefix}{existing_reason}"
    else:
        updated_reason = "Re-verify drill did not pass — review the guide section and retry."
    c.execute(
        """UPDATE course_review_task
        SET status='open', resolved_at=NULL, verify_session_id=?, reason=?
        WHERE id=?""",
        (session_id, updated_reason, task_id),
    )
    return {
        "review_task_id": task_id,
        "passed": False,
        "status": "open",
        "message": "Still needs work — review task remains open",
        "module_id": task["module_id"],
        "concept_id": task["concept_id"],
        "guide_section_id": task["guide_section_id"],
    }


def _parse_exam_module_ids(raw: Any) -> list[int]:
    if isinstance(raw, list):
        out: list[int] = []
        for item in raw:
            try:
                out.append(int(item))
            except (TypeError, ValueError):
                continue
        return out
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
        except ValueError:
            return []
        if isinstance(parsed, list):
            return _parse_exam_module_ids(parsed)
    return []


def earliest_upcoming_exam_date_for_module(
    c: sqlite3.Connection,
    course_id: int,
    module_id: int | None,
    *,
    today: date,
) -> date | None:
    """Return the earliest upcoming exam_date (> today) whose scope includes module_id."""
    today_str = today.isoformat()
    exam_rows = db_store.rows(
        c,
        """SELECT exam_date, module_ids
        FROM course_exam
        WHERE course_id=? AND exam_date > ?
        ORDER BY exam_date ASC, id ASC""",
        (course_id, today_str),
    )
    for row in exam_rows:
        exam_d = fsrs.parse_exam_date(row["exam_date"])
        if exam_d is None or exam_d <= today:
            continue
        mids = _parse_exam_module_ids(row["module_ids"])
        # Empty module_ids means all modules in the course
        if not mids or (module_id is not None and module_id in mids):
            return exam_d
    return None


def upcoming_exam_modules_within_days(
    c: sqlite3.Connection,
    *,
    today: date,
    window_days: int = 21,
    course_id: int | None = None,
) -> dict[int, int]:
    """Return {module_id: min_days_remaining} for modules covered by an exam within [0, window_days]."""
    today_str = today.isoformat()
    if course_id is not None:
        exam_rows = db_store.rows(
            c,
            "SELECT course_id, exam_date, module_ids FROM course_exam WHERE course_id=? AND exam_date >= ? ORDER BY exam_date ASC",
            (course_id, today_str),
        )
    else:
        exam_rows = db_store.rows(
            c,
            "SELECT course_id, exam_date, module_ids FROM course_exam WHERE exam_date >= ? ORDER BY exam_date ASC",
            (today_str,),
        )
    if not exam_rows:
        return {}

    course_mod_cache: dict[int, list[int]] = {}
    urgent: dict[int, int] = {}
    for row in exam_rows:
        exam_d = fsrs.parse_exam_date(row["exam_date"])
        if exam_d is None:
            continue
        days_rem = (exam_d - today).days
        if days_rem < 0 or days_rem > window_days:
            continue
        cid = int(row["course_id"])
        mids = _parse_exam_module_ids(row["module_ids"])
        if not mids:
            if cid not in course_mod_cache:
                course_mod_cache[cid] = [
                    int(r["id"])
                    for r in db_store.rows(c, "SELECT id FROM module WHERE course_id=?", (cid,))
                ]
            mids = course_mod_cache[cid]
        for mid in mids:
            if mid not in urgent or days_rem < urgent[mid]:
                urgent[mid] = days_rem
    return urgent


def _is_passing_attempt_for_implicit_credit(
    result: str,
    verdict: str | None,
    rubric_score: float | None,
) -> bool:
    """Return True if a Dojo attempt qualifies to propagate fractional credit upstream."""
    if result == "Skipped" or verdict == "high_confidence_miss":
        return False
    if verdict in ("calibrated_mastery", "underconfident_pass"):
        return True
    if result == "Independent":
        return True
    if rubric_score is not None and float(rubric_score) >= 80.0:
        return True
    return False


def award_implicit_prerequisite_credit(
    c: sqlite3.Connection,
    *,
    course_id: int,
    concept_id: int,
    now: datetime | None = None,
    max_depth: int = 3,
) -> list[dict[str, Any]]:
    """Run cycle-safe BFS upward through concept_edge up to max_depth and apply fractional FSRS credit.

    Skips any prerequisite with decay_flag=1 or an open P0 Error Bank entry. Deduplicates
    multi-path / diamond prerequisites by taking their shallowest depth (max weight).
    """
    now_dt = now or fsrs.utc_now()
    all_edges = db_store.rows(
        c,
        "SELECT prerequisite_concept_id, dependent_concept_id FROM concept_edge WHERE course_id=?",
        (course_id,),
    )
    prereqs_of: dict[int, list[int]] = {}
    for edge in all_edges:
        prereqs_of.setdefault(edge["dependent_concept_id"], []).append(
            edge["prerequisite_concept_id"]
        )

    # Cycle-safe BFS recording minimum depth (= maximum weight) for each reachable prerequisite
    best_depth: dict[int, int] = {}
    queue: deque[tuple[int, int]] = deque([(concept_id, 0)])
    while queue:
        curr, dist = queue.popleft()
        if dist >= max_depth:
            continue
        for pre in prereqs_of.get(curr, ()):
            if pre == concept_id:
                continue
            next_dist = dist + 1
            if next_dist not in fsrs.IMPLICIT_CREDIT_DEPTH_WEIGHTS:
                continue
            if pre not in best_depth or next_dist < best_depth[pre]:
                best_depth[pre] = next_dist
                queue.append((pre, next_dist))

    if not best_depth:
        return []

    candidate_ids = list(best_depth.keys())
    placeholders = ",".join("?" for _ in candidate_ids)
    nodes = db_store.rows(
        c,
        f"SELECT * FROM concept_node WHERE id IN ({placeholders})",
        tuple(candidate_ids),
    )
    open_p0_ids = {
        row["concept_id"]
        for row in db_store.rows(
            c,
            f"""SELECT DISTINCT concept_id FROM error_bank_entry
            WHERE status='open' AND severity='P0' AND concept_id IN ({placeholders})""",
            tuple(candidate_ids),
        )
    }

    nodes.sort(key=lambda n: (best_depth[n["id"]], n["id"]))
    refreshed: list[dict[str, Any]] = []
    now_iso = fsrs.format_iso(now_dt)

    for node in nodes:
        nid = node["id"]
        # Respect active weak spots: never implicitly refresh decayed or open-P0 prerequisites
        if bool(node["decay_flag"]) or nid in open_p0_ids:
            continue

        depth = best_depth[nid]
        weight = fsrs.IMPLICIT_CREDIT_DEPTH_WEIGHTS[depth]
        card = fsrs.FSRSState(
            stability=float(node["fsrs_stability"] or 0.0),
            difficulty=float(node["fsrs_difficulty"] or 5.0),
            reps=int(node["fsrs_reps"] or 0),
            lapses=int(node["fsrs_lapses"] or 0),
            state=node["fsrs_state"] or "new",
            last_review=node["fsrs_last_review"],
            next_review=node["fsrs_next_review"],
        )
        node_exam_date = earliest_upcoming_exam_date_for_module(
            c, course_id, node["module_id"], today=now_dt.date()
        )
        updated = fsrs.apply_implicit_credit(card, weight, now=now_dt, exam_date=node_exam_date)

        old_next_str = card.next_review
        new_next_str = updated.next_review
        old_next_dt = fsrs.parse_iso(old_next_str)
        new_next_dt = fsrs.parse_iso(new_next_str)
        if new_next_dt is not None:
            baseline_dt = max(old_next_dt, now_dt) if old_next_dt is not None else now_dt
            days_added = round(
                max(0.0, (new_next_dt - baseline_dt).total_seconds() / 86400.0), 2
            )
        else:
            days_added = 0.0

        c.execute(
            """UPDATE concept_node
            SET fsrs_stability=?, fsrs_state=?, fsrs_last_review=?, fsrs_next_review=?,
                last_implicit_refresh=?, implicit_credit_count=coalesce(implicit_credit_count, 0) + 1
            WHERE id=?""",
            (
                updated.stability,
                updated.state,
                updated.last_review,
                updated.next_review,
                now_iso,
                nid,
            ),
        )
        refreshed.append(
            {
                "concept_id": nid,
                "title": node["title"],
                "depth": depth,
                "weight": weight,
                "old_next_review": old_next_str,
                "new_next_review": new_next_str,
                "days_added": days_added,
            }
        )

    return refreshed


def record_attempt_and_schedule(
    c: sqlite3.Connection,
    *,
    session_id: int,
    question_id: int,
    result: str,
    confidence_pre: int | None = None,
    duration_seconds: int | None = None,
    rubric_score: float | None = None,
    error_tag: str | None = None,
    mistake_note: str = "",
    hints_used: int | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Persist attempt telemetry, compute calibration verdict, update question & concept FSRS, and log Error Bank."""
    now_dt = now or fsrs.utc_now()
    q = c.execute(
        """SELECT q.*, m.course_id AS mod_course_id
        FROM question q JOIN module m ON m.id=q.module_id
        WHERE q.id=?""",
        (question_id,),
    ).fetchone()
    if not q:
        raise KeyError("Question not found")
    course_id = q["mod_course_id"]
    module_id = q["module_id"]

    # Ensure question is linked to a concept_node
    concept_id = q["concept_id"]
    if concept_id is None:
        concept_id = ensure_concept_for_group(c, course_id, module_id, q["group_name"])
        c.execute("UPDATE question SET concept_id=? WHERE id=?", (concept_id, question_id))

    hint_row = c.execute(
        """SELECT count(*) FROM contextual_turn
        WHERE module_id=? AND scope=?
          AND (mode='hint' OR persona='socratic_interrogator')""",
        (module_id, f"dojo:{question_id}:{session_id}"),
    ).fetchone()
    turn_hints = int(hint_row[0]) if hint_row else 0
    existing_item = c.execute(
        "SELECT coalesce(hints_used, 0) AS hints_used, coalesce(concept_review_opened, 0) AS concept_review_opened FROM item WHERE session_id=? AND question_id=?",
        (session_id, question_id),
    ).fetchone()
    existing_item_hints = int(existing_item["hints_used"]) if existing_item else 0
    concept_review_opened = bool(existing_item["concept_review_opened"]) if existing_item else False
    if hints_used is None:
        resolved_hints = max(turn_hints, existing_item_hints)
    else:
        resolved_hints = max(turn_hints, hints_used)

    verdict = fsrs.compute_calibration_verdict(confidence_pre, result, rubric_score)
    score = fsrs.effective_score(result, rubric_score)

    c.execute(
        """UPDATE item
        SET result=?, confidence_pre=?, duration_seconds=?, rubric_score=?,
            calibration_verdict=?, error_tag=?, mistake_note=?, hints_used=?,
            graded_at=?
        WHERE session_id=? AND question_id=?""",
        (
            result,
            confidence_pre,
            duration_seconds,
            rubric_score,
            verdict,
            error_tag,
            mistake_note,
            resolved_hints,
            fsrs.format_iso(now_dt),
            session_id,
            question_id,
        ),
    )

    if result == "Skipped":
        c.execute(
            "UPDATE item SET implicit_refreshes='[]' WHERE session_id=? AND question_id=?",
            (session_id, question_id),
        )
        return {
            "ok": True,
            "calibration_verdict": None,
            "fsrs": None,
            "concept": None,
            "error_bank_entry_id": None,
            "refreshed_prerequisites": [],
        }

    rating = fsrs.rating_from_attempt(result, rubric_score, confidence_pre)
    is_hcm = verdict == "high_confidence_miss"

    # 1. Update Question FSRS state (capping interval before any upcoming exam covering this module)
    q_exam_date = earliest_upcoming_exam_date_for_module(
        c, course_id, module_id, today=now_dt.date()
    )
    q_current = fsrs.FSRSState(
        stability=float(q["fsrs_stability"] or 0.0),
        difficulty=float(q["fsrs_difficulty"] or 5.0),
        reps=int(q["fsrs_reps"] or 0),
        lapses=int(q["fsrs_lapses"] or 0),
        state=q["fsrs_state"] or "new",
        last_review=q["fsrs_last_review"],
        next_review=q["fsrs_next_review"],
    )
    q_next, q_interval, q_r_before = fsrs.review(
        q_current, rating, now=now_dt, high_confidence_miss=is_hcm, exam_date=q_exam_date
    )
    q_decay = 1 if is_hcm else (0 if rating >= 3 else int(q["decay_flag"] or 0))
    c.execute(
        """UPDATE question
        SET fsrs_stability=?, fsrs_difficulty=?, fsrs_reps=?, fsrs_lapses=?,
            fsrs_state=?, fsrs_last_review=?, fsrs_next_review=?, decay_flag=?
        WHERE id=?""",
        (
            q_next.stability,
            q_next.difficulty,
            q_next.reps,
            q_next.lapses,
            q_next.state,
            q_next.last_review,
            q_next.next_review,
            q_decay,
            question_id,
        ),
    )

    # 2. Log Error Bank entry before computing open_p0_count for concept
    concept_row = c.execute("SELECT * FROM concept_node WHERE id=?", (concept_id,)).fetchone()
    guide_section_id = (
        concept_row["guide_section_id"]
        if concept_row and concept_row["guide_section_id"]
        else _section_for_group(c, module_id, q["group_name"])
    )
    error_bank_entry_id: int | None = None
    if is_hcm:
        summary_text = (
            mistake_note.strip()
            or f"High-confidence miss on {q['label']} ({q['group_name']}); confidence {confidence_pre}/5, result {result}."
        )
        error_bank_entry_id = upsert_error_bank_from_attempt(
            c,
            course_id=course_id,
            module_id=module_id,
            concept_id=concept_id,
            question_id=question_id,
            session_id=session_id,
            severity="P0",
            error_tag=error_tag or "concept_confusion",
            calibration_verdict="high_confidence_miss",
            summary=summary_text,
            guide_section_id=guide_section_id,
        )
    elif (
        (verdict == "calibrated_gap" and score is not None and score < 75.0)
        or (result in ("Incorrect", "Unable") and (error_tag or mistake_note.strip()))
    ):
        summary_text = (
            mistake_note.strip()
            or f"Practice gap on {q['label']} ({q['group_name']}); result {result}."
        )
        error_bank_entry_id = upsert_error_bank_from_attempt(
            c,
            course_id=course_id,
            module_id=module_id,
            concept_id=concept_id,
            question_id=question_id,
            session_id=session_id,
            severity="P1",
            error_tag=error_tag or "other",
            calibration_verdict=verdict or "calibrated_gap",
            summary=summary_text,
            guide_section_id=guide_section_id,
        )

    # 3. Update Concept Node FSRS + Mastery + Calibration Bias
    c_mod_id = concept_row["module_id"] if concept_row and concept_row["module_id"] else module_id
    c_exam_date = earliest_upcoming_exam_date_for_module(
        c, course_id, c_mod_id, today=now_dt.date()
    )
    c_current = fsrs.FSRSState(
        stability=float(concept_row["fsrs_stability"] or 0.0),
        difficulty=float(concept_row["fsrs_difficulty"] or 5.0),
        reps=int(concept_row["fsrs_reps"] or 0),
        lapses=int(concept_row["fsrs_lapses"] or 0),
        state=concept_row["fsrs_state"] or "new",
        last_review=concept_row["fsrs_last_review"],
        next_review=concept_row["fsrs_next_review"],
    )
    c_next, c_interval, _ = fsrs.review(
        c_current, rating, now=now_dt, high_confidence_miss=is_hcm, exam_date=c_exam_date
    )
    new_bias = fsrs.update_calibration_bias(
        float(concept_row["calibration_bias"] or 0.0),
        int(concept_row["fsrs_reps"] or 0),
        confidence_pre,
        score,
    )
    open_p0 = c.execute(
        "SELECT count(*) FROM error_bank_entry WHERE concept_id=? AND status='open' AND severity='P0'",
        (concept_id,),
    ).fetchone()[0]

    is_stripped_zero_hint = (
        (q["scaffolding"] == "stripped")
        and (resolved_hints == 0)
        and (not concept_review_opened)
    )
    mastery_update = fsrs.update_concept_mastery(
        float(concept_row["mastery_score"] or 0.0),
        bool(concept_row["stripped_passed"]),
        verdict,
        result=result,
        is_stripped_zero_hint=is_stripped_zero_hint,
        open_p0_count=open_p0,
        lapses_after=c_next.lapses,
    )
    new_decay = (
        int(mastery_update["decay_flag"])
        if mastery_update["decay_flag"] is not None
        else int(concept_row["decay_flag"] or 0)
    )
    new_fluency = (
        int(mastery_update["fluency_followup"])
        if mastery_update["fluency_followup"] is not None
        else int(concept_row["fluency_followup"] or 0)
    )

    c.execute(
        """UPDATE concept_node
        SET mastery_score=?, decay_flag=?, fluency_followup=?, calibration_bias=?, stripped_passed=?,
            fsrs_stability=?, fsrs_difficulty=?, fsrs_reps=?, fsrs_lapses=?,
            fsrs_state=?, fsrs_last_review=?, fsrs_next_review=?
        WHERE id=?""",
        (
            mastery_update["mastery_score"],
            new_decay,
            new_fluency,
            new_bias,
            int(mastery_update["stripped_passed"]),
            c_next.stability,
            c_next.difficulty,
            c_next.reps,
            c_next.lapses,
            c_next.state,
            c_next.last_review,
            c_next.next_review,
            concept_id,
        ),
    )

    # 3b. Implicit fractional credit for upstream prerequisites on passing attempts
    refreshed_prerequisites: list[dict[str, Any]] = []
    if _is_passing_attempt_for_implicit_credit(result, verdict, rubric_score):
        refreshed_prerequisites = award_implicit_prerequisite_credit(
            c,
            course_id=course_id,
            concept_id=concept_id,
            now=now_dt,
        )
    c.execute(
        "UPDATE item SET implicit_refreshes=? WHERE session_id=? AND question_id=?",
        (json.dumps(refreshed_prerequisites), session_id, question_id),
    )

    # 4. Closed-Loop Dojo -> Course Review Task auto-creation & deduplication
    concept_miss_count = c.execute(
        """SELECT count(*) FROM item i
        JOIN question q ON q.id=i.question_id
        WHERE q.concept_id=? AND i.result IN ('Incorrect', 'Unable')""",
        (concept_id,),
    ).fetchone()[0]
    decay_triggered = mastery_update["decay_flag"] is True
    second_miss_triggered = result in ("Incorrect", "Unable") and concept_miss_count >= 2
    review_task_id: int | None = None
    if is_hcm or decay_triggered or second_miss_triggered:
        task_severity = "P0" if is_hcm else "P1"
        task_tag = error_tag or ("concept_confusion" if is_hcm else "other")
        if mistake_note.strip():
            task_reason = mistake_note.strip()
        elif is_hcm:
            task_reason = (
                f"High-confidence miss on {q['label']} ({q['group_name']}); "
                f"confidence {confidence_pre}/5, result {result}."
            )
        elif second_miss_triggered:
            task_reason = (
                f"Repeated miss ({concept_miss_count} misses) on {q['group_name']} "
                f"({q['label']}); revisit guide section and re-verify."
            )
        else:
            task_reason = (
                f"Decay flagged on {q['group_name']} ({q['label']}); "
                "revisit guide section and re-verify."
            )
        upstream_diag = diagnose_upstream_gaps(c, concept_id, now_dt)
        weakest_pre = upstream_diag.get("weakest_prerequisite")
        prereq_id = weakest_pre["id"] if weakest_pre else None
        review_task_id = upsert_course_review_task(
            c,
            course_id=course_id,
            module_id=module_id,
            concept_id=concept_id,
            guide_section_id=guide_section_id,
            error_bank_entry_id=error_bank_entry_id,
            prerequisite_concept_id=prereq_id,
            severity=task_severity,
            error_tag=task_tag,
            reason=task_reason,
            source_session_id=session_id,
        )

    return {
        "ok": True,
        "calibration_verdict": verdict,
        "fsrs": {
            "stability": q_next.stability,
            "difficulty": q_next.difficulty,
            "reps": q_next.reps,
            "lapses": q_next.lapses,
            "state": q_next.state,
            "last_review": q_next.last_review,
            "next_review": q_next.next_review,
            "interval_days": q_interval,
            "retrievability": fsrs.retrievability(q_next.stability, q_next.last_review, now_dt),
            "retrievability_before": q_r_before,
            "decay_flag": bool(q_decay),
        },
        "concept": {
            "id": concept_id,
            "title": concept_row["title"],
            "mastery_score": mastery_update["mastery_score"],
            "decay_flag": bool(new_decay),
            "fluency_followup": bool(new_fluency),
            "calibration_bias": new_bias,
            "stripped_passed": bool(mastery_update["stripped_passed"]),
            "next_review": c_next.next_review,
            "stability": c_next.stability,
            "difficulty": c_next.difficulty,
            "interval_days": c_interval,
            "retrievability": fsrs.retrievability(c_next.stability, c_next.last_review, now_dt),
        },
        "error_bank_entry_id": error_bank_entry_id,
        "review_task_id": review_task_id,
        "refreshed_prerequisites": refreshed_prerequisites,
    }


def choose_cold_start_items(
    c: sqlite3.Connection,
    candidates: list[dict[str, Any]],
    quota: int,
    *,
    now: datetime | None = None,
    interleave_modules: bool = False,
) -> list[int]:
    """Select up to `quota` items for Cold-Start FSRS Sparring:
    Priority 1: decay_flag or open P0 Error Bank concepts.
    Priority 2: overdue FSRS items/concepts.
    Priority 3: artifacts_ready / unverified concepts across tiers (favoring stripped & unseen drills).
    Priority 4: remaining items ordered by lowest retrievability.
    """
    if not candidates or quota <= 0:
        return []
    now_dt = now or fsrs.utc_now()
    limit = min(quota, len(candidates))

    concept_ids = {q["concept_id"] for q in candidates if q.get("concept_id")}
    concept_map: dict[int, dict[str, Any]] = {}
    p0_concepts: set[int] = set()
    if concept_ids:
        placeholders = ",".join("?" for _ in concept_ids)
        for row in db_store.rows(
            c,
            f"SELECT * FROM concept_node WHERE id IN ({placeholders})",
            tuple(concept_ids),
        ):
            concept_map[row["id"]] = row
        for row in db_store.rows(
            c,
            f"SELECT DISTINCT concept_id FROM error_bank_entry WHERE status='open' AND severity='P0' AND concept_id IN ({placeholders})",
            tuple(concept_ids),
        ):
            p0_concepts.add(row["concept_id"])

    urgent_exam_modules = upcoming_exam_modules_within_days(
        c, today=now_dt.date(), window_days=21
    )

    tier_order = {"derive": 0, "debug": 1, "apply": 2, "recall": 3}

    def priority_key(q: dict[str, Any]) -> tuple:
        cn = concept_map.get(q.get("concept_id") or -1)
        is_decayed = bool(q.get("decay_flag")) or bool(cn and cn["decay_flag"]) or (
            (q.get("concept_id") in p0_concepts)
        )
        q_next = fsrs.parse_iso(q.get("fsrs_next_review"))
        c_next = fsrs.parse_iso(cn["fsrs_next_review"]) if cn else None
        is_overdue = bool((q_next and q_next <= now_dt) or (c_next and c_next <= now_dt))
        is_unverified = bool(
            (cn and (cn["mastery_score"] < 4.0 or not cn["stripped_passed"]))
            or (q.get("fsrs_reps", 0) == 0)
        )
        exam_days = urgent_exam_modules.get(q.get("module_id"), 999)
        in_upcoming_exam = exam_days <= 21

        if is_decayed:
            bucket = 0
        elif in_upcoming_exam and (is_overdue or is_unverified):
            bucket = 1
        elif is_overdue:
            bucket = 2
        elif is_unverified:
            bucket = 3
        else:
            bucket = 4

        r_val = fsrs.retrievability(
            float(q.get("fsrs_stability") or 0.0),
            q.get("fsrs_last_review"),
            now_dt,
        )
        prefer_stripped = 0 if q.get("scaffolding") == "stripped" else 1
        prefer_drill = 0 if q.get("is_original", 1) == 0 else 1
        return (
            bucket,
            exam_days,
            r_val,
            prefer_stripped,
            prefer_drill,
            tier_order.get(q.get("drill_tier", "apply"), 2),
            q["id"],
        )

    ranked = sorted(candidates, key=priority_key)
    if not interleave_modules:
        return [q["id"] for q in ranked[:limit]]

    # Interleave across modules while preserving priority buckets
    by_module: dict[int, list[dict[str, Any]]] = {}
    for q in ranked:
        by_module.setdefault(q["module_id"], []).append(q)
    mod_keys = sorted(
        by_module.keys(),
        key=lambda mid: priority_key(by_module[mid][0]),
    )
    selected: list[int] = []
    while len(selected) < limit and any(by_module.values()):
        for mid in mod_keys:
            if by_module[mid] and len(selected) < limit:
                selected.append(by_module[mid].pop(0)["id"])
    # Shuffle within priority-interleaved selection so module order isn't predictable
    if len(selected) > 2:
        # Keep top priority decayed/P0 item near start, shuffle remainder slightly or full SystemRandom if same bucket
        rng = random.SystemRandom()
        buckets_of = {q["id"]: priority_key(q)[0] for q in ranked}
        if len({buckets_of[qid] for qid in selected}) == 1:
            rng.shuffle(selected)
    return selected


def build_session_summary(c: sqlite3.Connection, session_row: dict[str, Any], items: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute calibration breakdown, updated FSRS schedule, logged Error Bank entries, and dojo_gate."""
    verdict_counts = {
        "calibrated_mastery": 0,
        "high_confidence_miss": 0,
        "calibrated_gap": 0,
        "underconfident_pass": 0,
    }
    for it in items:
        v = it.get("calibration_verdict")
        if v in verdict_counts:
            verdict_counts[v] += 1

    error_entries = db_store.rows(
        c,
        """SELECT e.id, e.severity, e.error_tag, e.calibration_verdict, e.summary,
           e.status, e.concept_id, e.guide_section_id, cn.title AS concept_title
        FROM error_bank_entry e
        LEFT JOIN concept_node cn ON cn.id=e.concept_id
        WHERE e.session_id=? ORDER BY e.id DESC""",
        (session_row["id"],),
    )

    next_reviews = [
        {
            "question_id": it["question_id"],
            "label": it["label"],
            "result": it["result"],
            "calibration_verdict": it.get("calibration_verdict"),
            "next_review": it.get("fsrs_next_review"),
            "stability": it.get("fsrs_stability"),
            "difficulty": it.get("fsrs_difficulty"),
            "retrievability": it.get("retrievability"),
            "decay_flag": bool(it.get("decay_flag")),
        }
        for it in items
        if it["result"] not in ("Pending", "Skipped")
    ]

    gate = None
    if session_row.get("module_id"):
        gate = evaluate_dojo_gate(c, session_row["module_id"])

    verification = None
    verify_task_id = session_row.get("verify_review_task_id")
    if verify_task_id:
        task = get_review_task(c, int(verify_task_id))
        if task:
            attempted = [it for it in items if it["result"] not in ("Pending", "Skipped")]
            has_failure = any(
                it["result"] in ("Incorrect", "Unable")
                or it.get("calibration_verdict") == "high_confidence_miss"
                for it in items
            )
            has_strong_pass = any(
                it["result"] == "Independent"
                or (it.get("rubric_score") is not None and float(it["rubric_score"]) >= 80.0)
                for it in items
            )
            passed = bool(attempted) and (not has_failure) and has_strong_pass
            verification = {
                "review_task_id": task["id"],
                "passed": passed if session_row.get("outcome") else None,
                "status": task["status"],
                "message": (
                    "Review task verified & closed!"
                    if task["status"] == "verified"
                    else (
                        "Still needs work — review task remains open"
                        if session_row.get("outcome")
                        else "Verification micro-drill in progress"
                    )
                ),
                "course_id": task["course_id"],
                "module_id": task["module_id"],
                "concept_id": task["concept_id"],
                "concept_title": task.get("concept_title"),
                "guide_section_id": task["guide_section_id"],
                "guide_section_name": task.get("guide_section_name"),
                "reason": task["reason"],
            }

    # Aggregate implicitly refreshed prerequisites across all graded items in this session
    agg_refreshes: dict[int, dict[str, Any]] = {}
    for it in items:
        raw_list = it.get("refreshed_prerequisites")
        if raw_list is None:
            raw_json = it.get("implicit_refreshes")
            if isinstance(raw_json, str) and raw_json.strip():
                try:
                    raw_list = json.loads(raw_json)
                except ValueError:
                    raw_list = []
            elif isinstance(raw_json, list):
                raw_list = raw_json
            else:
                raw_list = []
        if not isinstance(raw_list, list):
            continue
        for entry in raw_list:
            if not isinstance(entry, dict) or "concept_id" not in entry:
                continue
            cid = int(entry["concept_id"])
            if cid not in agg_refreshes:
                agg_refreshes[cid] = {
                    "concept_id": cid,
                    "title": entry.get("title") or "",
                    "depth": int(entry.get("depth") or 1),
                    "weight": float(entry.get("weight") or 0.0),
                    "old_next_review": entry.get("old_next_review"),
                    "new_next_review": entry.get("new_next_review"),
                    "days_added": round(float(entry.get("days_added") or 0.0), 2),
                }
            else:
                existing = agg_refreshes[cid]
                existing["depth"] = min(existing["depth"], int(entry.get("depth") or existing["depth"]))
                existing["weight"] = max(existing["weight"], float(entry.get("weight") or existing["weight"]))
                if entry.get("new_next_review"):
                    existing["new_next_review"] = entry["new_next_review"]
                existing["days_added"] = round(
                    existing["days_added"] + float(entry.get("days_added") or 0.0), 2
                )

    refreshed_prerequisites = sorted(
        agg_refreshes.values(),
        key=lambda row: (row["depth"], -row["days_added"], row["concept_id"]),
    )

    return {
        "calibration_counts": verdict_counts,
        "error_bank_entries": error_entries,
        "next_reviews": next_reviews,
        "dojo_gate": gate,
        "verification": verification,
        "refreshed_prerequisites": refreshed_prerequisites,
    }


class ConceptReviewError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def hydrate_exam_reference_card(card: dict[str, Any]) -> dict[str, Any]:
    """Normalize JSON fields (do_this_in_order, annotated_steps) on an exam_reference_card row."""
    out = dict(card)
    out["cue"] = out.get("cue") or ""
    out["conditions"] = out.get("conditions") or ""
    raw_steps = out.get("do_this_in_order")
    if isinstance(raw_steps, str):
        try:
            loaded_steps = json.loads(raw_steps)
            out["do_this_in_order"] = loaded_steps if isinstance(loaded_steps, list) else []
        except ValueError:
            out["do_this_in_order"] = []
    elif raw_steps is None:
        out["do_this_in_order"] = []

    raw_annotated = out.get("annotated_steps")
    parsed_annotated: list[dict[str, str]] = []
    if isinstance(raw_annotated, str):
        try:
            loaded = json.loads(raw_annotated)
            if isinstance(loaded, list):
                for entry in loaded:
                    if isinstance(entry, dict):
                        parsed_annotated.append(
                            {
                                "math": str(entry.get("math") or ""),
                                "why": str(entry.get("why") or ""),
                            }
                        )
        except ValueError:
            parsed_annotated = []
    elif isinstance(raw_annotated, list):
        for entry in raw_annotated:
            if isinstance(entry, dict):
                parsed_annotated.append(
                    {
                        "math": str(entry.get("math") or ""),
                        "why": str(entry.get("why") or ""),
                    }
                )
    out["annotated_steps"] = parsed_annotated
    return out


def _serialize_concept_brief(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "course_id": int(row["course_id"]),
        "module_id": row["module_id"],
        "module_name": row["module_name"],
        "slug": row["slug"],
        "title": row["title"],
        "description": row["description"] or "",
        "guide_section_id": row["guide_section_id"],
        "guide_section_name": row["guide_section_name"],
        "mastery_score": float(row["mastery_score"] or 0.0),
        "decay_flag": bool(row["decay_flag"]),
        "stripped_passed": bool(row["stripped_passed"]),
    }


def _fetch_concept_brief(c: sqlite3.Connection, concept_id: int) -> dict[str, Any] | None:
    row = c.execute(
        """SELECT cn.*, m.name AS module_name, s.name AS guide_section_name
        FROM concept_node cn
        LEFT JOIN module m ON m.id=cn.module_id
        LEFT JOIN section s ON s.id=cn.guide_section_id
        WHERE cn.id=?""",
        (concept_id,),
    ).fetchone()
    return _serialize_concept_brief(row) if row else None


def _resolve_primary_concept(
    c: sqlite3.Connection,
    *,
    course_id: int,
    module_id: int | None,
    concept_id: int | None,
    group_name: str,
    section_id: int | None,
) -> dict[str, Any] | None:
    if concept_id is not None:
        found = _fetch_concept_brief(c, int(concept_id))
        if found:
            return found

    clean_group = (group_name or "").strip()
    if clean_group:
        slug = fsrs.slugify(clean_group)
        row = c.execute(
            """SELECT cn.*, m.name AS module_name, s.name AS guide_section_name
            FROM concept_node cn
            LEFT JOIN module m ON m.id=cn.module_id
            LEFT JOIN section s ON s.id=cn.guide_section_id
            WHERE cn.course_id=? AND (cn.slug=? OR lower(trim(cn.title))=lower(?))
            ORDER BY CASE WHEN cn.module_id=? THEN 0 ELSE 1 END, cn.id ASC
            LIMIT 1""",
            (course_id, slug, clean_group, module_id),
        ).fetchone()
        if row:
            return _serialize_concept_brief(row)

    if section_id is not None:
        row = c.execute(
            """SELECT cn.*, m.name AS module_name, s.name AS guide_section_name
            FROM concept_node cn
            LEFT JOIN module m ON m.id=cn.module_id
            LEFT JOIN section s ON s.id=cn.guide_section_id
            WHERE cn.course_id=? AND cn.guide_section_id=?
            ORDER BY cn.id ASC
            LIMIT 1""",
            (course_id, int(section_id)),
        ).fetchone()
        if row:
            return _serialize_concept_brief(row)

    return None


def _list_upstream_prerequisites(
    c: sqlite3.Connection,
    course_id: int,
    concept_id: int,
) -> list[dict[str, Any]]:
    edges = db_store.rows(
        c,
        "SELECT prerequisite_concept_id, dependent_concept_id FROM concept_edge WHERE course_id=?",
        (course_id,),
    )
    prereqs_of: dict[int, list[int]] = {}
    for edge in edges:
        prereqs_of.setdefault(int(edge["dependent_concept_id"]), []).append(
            int(edge["prerequisite_concept_id"])
        )

    depths: dict[int, int] = {}
    queue: deque[tuple[int, int]] = deque([(concept_id, 0)])
    while queue:
        curr, dist = queue.popleft()
        for pre in prereqs_of.get(curr, ()):
            if pre == concept_id:
                continue
            if pre not in depths:
                depths[pre] = dist + 1
                queue.append((pre, dist + 1))

    if not depths:
        return []

    placeholders = ",".join("?" for _ in depths)
    nodes = db_store.rows(
        c,
        f"""SELECT cn.*, m.name AS module_name, s.name AS guide_section_name
        FROM concept_node cn
        LEFT JOIN module m ON m.id=cn.module_id
        LEFT JOIN section s ON s.id=cn.guide_section_id
        WHERE cn.id IN ({placeholders})""",
        tuple(depths.keys()),
    )
    result = [
        {
            "id": int(node["id"]),
            "slug": node["slug"],
            "title": node["title"],
            "mastery_score": float(node["mastery_score"] or 0.0),
            "decay_flag": bool(node["decay_flag"]),
            "module_id": node["module_id"],
            "module_name": node["module_name"],
            "guide_section_id": node["guide_section_id"],
            "guide_section_name": node["guide_section_name"],
            "depth": depths[int(node["id"])],
        }
        for node in nodes
    ]
    result.sort(key=lambda item: (item["depth"], item["id"]))
    return result


def get_item_concept_review(
    c: sqlite3.Connection,
    *,
    session_id: int,
    question_id: int,
    concept_id: int | None = None,
) -> dict[str, Any]:
    """Return structured in-Dojo concept review payload with Exam lock and pre-reveal tracking."""
    row = c.execute(
        """SELECT i.session_id, i.question_id, i.result, i.revealed,
                  coalesce(i.concept_review_opened, 0) AS concept_review_opened,
                  s.strategy, s.outcome, s.course_id AS sess_course_id,
                  q.module_id AS q_module_id, q.concept_id AS q_concept_id,
                  q.group_name AS q_group_name, q.section_id AS q_section_id,
                  m.course_id AS q_course_id, m.name AS q_module_name
           FROM item i
           JOIN session s ON s.id=i.session_id
           JOIN question q ON q.id=i.question_id
           JOIN module m ON m.id=q.module_id
           WHERE i.session_id=? AND i.question_id=?""",
        (session_id, question_id),
    ).fetchone()
    if not row:
        raise ConceptReviewError(404, "Question not in session")

    if row["strategy"] == "Exam" and row["outcome"] is None:
        raise ConceptReviewError(409, "Concept review is locked during an active Exam session")

    opened_pre_reveal = bool(row["concept_review_opened"])
    is_pre_reveal_attempt = (
        (row["outcome"] is None)
        and (row["result"] == "Pending")
        and (not bool(row["revealed"]))
    )
    if is_pre_reveal_attempt and not opened_pre_reveal:
        c.execute(
            "UPDATE item SET concept_review_opened=1 WHERE session_id=? AND question_id=?",
            (session_id, question_id),
        )
        opened_pre_reveal = True

    course_id = int(row["q_course_id"] or row["sess_course_id"])
    q_module_id = int(row["q_module_id"])

    primary_concept = _resolve_primary_concept(
        c,
        course_id=course_id,
        module_id=q_module_id,
        concept_id=row["q_concept_id"],
        group_name=row["q_group_name"] or "",
        section_id=row["q_section_id"],
    )

    if concept_id is not None:
        selected = _fetch_concept_brief(c, int(concept_id))
        if not selected:
            raise ConceptReviewError(404, "Concept not found")
        if int(selected["course_id"]) != course_id:
            raise ConceptReviewError(400, "Concept does not belong to this course")
        active_concept = selected
    else:
        active_concept = primary_concept

    prerequisites = (
        _list_upstream_prerequisites(c, course_id, active_concept["id"])
        if active_concept is not None
        else []
    )

    exam_reference_cards: list[dict[str, Any]] = []
    if active_concept is not None:
        direct_cards = db_store.rows(
            c,
            """SELECT er.*, cn.title AS concept_title, cn.slug AS concept_slug
            FROM exam_reference_card er
            LEFT JOIN concept_node cn ON cn.id=er.concept_id
            WHERE er.concept_id=?
            ORDER BY er.position, er.id""",
            (active_concept["id"],),
        )
        for card in direct_cards:
            hydrated = hydrate_exam_reference_card(card)
            hydrated["scope"] = "concept"
            exam_reference_cards.append(hydrated)

    if not exam_reference_cards:
        fallback_module_id = (
            active_concept["module_id"]
            if (active_concept is not None and active_concept.get("module_id") is not None)
            else q_module_id
        )
        if fallback_module_id is not None:
            fallback_cards = db_store.rows(
                c,
                """SELECT er.*, cn.title AS concept_title, cn.slug AS concept_slug
                FROM exam_reference_card er
                LEFT JOIN concept_node cn ON cn.id=er.concept_id
                WHERE er.module_id=?
                ORDER BY er.position, er.id""",
                (fallback_module_id,),
            )
            for card in fallback_cards:
                hydrated = hydrate_exam_reference_card(card)
                hydrated["scope"] = "module_fallback"
                exam_reference_cards.append(hydrated)

    target_section_id: int | None = None
    if active_concept is not None and active_concept.get("guide_section_id"):
        target_section_id = int(active_concept["guide_section_id"])
    elif active_concept is None or (
        primary_concept is not None and active_concept["id"] == primary_concept["id"]
    ):
        target_section_id = (
            int(row["q_section_id"])
            if row["q_section_id"] is not None
            else _section_for_group(c, q_module_id, row["q_group_name"] or "")
        )
    elif active_concept.get("module_id") is not None:
        target_section_id = _section_for_group(
            c, int(active_concept["module_id"]), active_concept["title"]
        )

    guide_section: dict[str, Any] | None = None
    if target_section_id is not None:
        sec_row = c.execute(
            """SELECT s.id, s.module_id, m.name AS module_name, s.name, s.guide
            FROM section s
            JOIN module m ON m.id=s.module_id
            WHERE s.id=?""",
            (target_section_id,),
        ).fetchone()
        if sec_row:
            guide_section = {
                "id": int(sec_row["id"]),
                "module_id": int(sec_row["module_id"]),
                "module_name": sec_row["module_name"],
                "name": sec_row["name"],
                "guide": sec_row["guide"] or "",
            }

    error_bank_entries: list[dict[str, Any]] = []
    if active_concept is not None:
        error_bank_entries = db_store.rows(
            c,
            """SELECT id, severity, error_tag, summary, calibration_verdict,
                      question_id, guide_section_id, created
            FROM error_bank_entry
            WHERE course_id=? AND concept_id=? AND status='open'
            ORDER BY CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, id DESC""",
            (course_id, active_concept["id"]),
        )

    return {
        "session_id": session_id,
        "question_id": question_id,
        "opened_pre_reveal": opened_pre_reveal,
        "primary_concept": primary_concept,
        "active_concept": active_concept,
        "prerequisites": prerequisites,
        "exam_reference_cards": exam_reference_cards,
        "guide_section": guide_section,
        "error_bank_entries": error_bank_entries,
    }
