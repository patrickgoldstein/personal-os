"""Unified Daily Command Center aggregation across all courses, modules, FSRS, Error Bank, WAMT, and AI cost."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
import math
import sqlite3
from typing import Any

import budget
import db as db_store
import dojo_service
import fsrs


def _parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    text = value.strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _load_budget_settings(c: sqlite3.Connection) -> budget.BudgetSettings:
    row = c.execute("SELECT settings FROM budget_settings WHERE id=1").fetchone()
    return budget.BudgetSettings.model_validate_json(row[0]) if row else budget.BudgetSettings()


def build_command_center(
    c: sqlite3.Connection,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Aggregate cross-course telemetry for the Daily Command Center."""
    now_dt = (now or fsrs.utc_now()).astimezone(timezone.utc)
    now_iso = fsrs.format_iso(now_dt)
    today_start = now_dt.replace(hour=0, minute=0, second=0, microsecond=0)
    seven_days_ago = now_dt - timedelta(days=7)

    # 1. P0 & Open Error Bank queue across all courses
    open_error_rows = db_store.rows(
        c,
        """SELECT e.id, e.course_id, co.name AS course_name,
                  e.module_id, m.name AS module_name,
                  e.concept_id, cn.title AS concept_title, cn.slug AS concept_slug,
                  e.guide_section_id, s.name AS guide_section_name,
                  e.question_id, q.label AS question_label,
                  e.severity, e.error_tag, e.calibration_verdict, e.summary, e.status, e.created
        FROM error_bank_entry e
        JOIN course co ON co.id=e.course_id AND co.status='current'
        LEFT JOIN module m ON m.id=e.module_id
        LEFT JOIN concept_node cn ON cn.id=e.concept_id
        LEFT JOIN section s ON s.id=e.guide_section_id
        LEFT JOIN question q ON q.id=e.question_id
        WHERE e.status='open'
        ORDER BY CASE e.severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END,
                 CASE WHEN e.calibration_verdict='high_confidence_miss' THEN 0 ELSE 1 END,
                 e.id DESC""",
    )
    p0_open_count = sum(
        1
        for row in open_error_rows
        if row["severity"] == "P0" or row["calibration_verdict"] == "high_confidence_miss"
    )

    # 1b. Open Course Review Tasks across all courses ("Fix in Course")
    current_courses = db_store.rows(c, "SELECT id, name FROM course WHERE status='current' ORDER BY id DESC")
    current_ids = {course["id"] for course in current_courses}
    open_review_tasks = [
        task for task in dojo_service.list_review_tasks(c, status="open")
        if task["course_id"] in current_ids
    ]
    open_p0_review_tasks = sum(1 for t in open_review_tasks if t["severity"] == "P0")
    verified_review_tasks_count = c.execute(
        "SELECT count(*) FROM course_review_task WHERE status='verified'"
    ).fetchone()[0]
    mod_task_counts = dojo_service.review_task_counts_by_module(c)

    # 2. Overdue & Due FSRS Reviews across all courses
    all_questions = db_store.rows(
        c,
        """SELECT q.id, q.module_id, m.course_id, co.name AS course_name, m.name AS module_name,
                  q.label, q.group_name, q.concept_id, cn.title AS concept_title,
                  q.fsrs_stability, q.fsrs_reps, q.fsrs_last_review, q.fsrs_next_review, q.decay_flag
        FROM question q
        JOIN module m ON m.id=q.module_id
        JOIN course co ON co.id=m.course_id AND co.status='current'
        LEFT JOIN concept_node cn ON cn.id=q.concept_id""",
    )
    due_items: list[dict[str, Any]] = []
    overdue_items_count = 0
    for q in all_questions:
        next_dt = _parse_ts(q["fsrs_next_review"])
        is_due = bool(next_dt and next_dt <= now_dt)
        is_overdue = bool(next_dt and next_dt < today_start)
        if is_due or q["decay_flag"]:
            if is_overdue:
                overdue_items_count += 1
            r_val = fsrs.retrievability(float(q["fsrs_stability"] or 0.0), q["fsrs_last_review"], now_dt)
            due_items.append(
                {
                    "question_id": q["id"],
                    "label": q["label"],
                    "group_name": q["group_name"],
                    "course_id": q["course_id"],
                    "course_name": q["course_name"],
                    "module_id": q["module_id"],
                    "module_name": q["module_name"],
                    "concept_id": q["concept_id"],
                    "concept_title": q["concept_title"],
                    "next_review": q["fsrs_next_review"],
                    "retrievability": round(r_val, 3),
                    "decay_flag": bool(q["decay_flag"]),
                    "is_overdue": is_overdue,
                }
            )
    due_items.sort(
        key=lambda x: (
            not x["decay_flag"],
            not x["is_overdue"],
            x["next_review"] or "9999",
            x["retrievability"],
            x["question_id"],
        )
    )

    all_concepts = db_store.rows(
        c,
        """SELECT cn.*, co.name AS course_name, m.name AS module_name, s.name AS guide_section_name
        FROM concept_node cn
        JOIN course co ON co.id=cn.course_id AND co.status='current'
        LEFT JOIN module m ON m.id=cn.module_id
        LEFT JOIN section s ON s.id=cn.guide_section_id""",
    )
    due_concepts: list[dict[str, Any]] = []
    overdue_concepts_count = 0
    active_decay_flag_count = 0
    concepts_mastered = 0
    for cn in all_concepts:
        if cn["decay_flag"]:
            active_decay_flag_count += 1
        if float(cn["mastery_score"] or 0.0) >= 4.0:
            concepts_mastered += 1
        next_dt = _parse_ts(cn["fsrs_next_review"])
        is_due = bool(next_dt and next_dt <= now_dt)
        is_overdue = bool(next_dt and next_dt < today_start)
        if is_due or cn["decay_flag"]:
            if is_overdue:
                overdue_concepts_count += 1
            r_val = fsrs.retrievability(float(cn["fsrs_stability"] or 0.0), cn["fsrs_last_review"], now_dt)
            due_concepts.append(
                {
                    "concept_id": cn["id"],
                    "slug": cn["slug"],
                    "title": cn["title"],
                    "course_id": cn["course_id"],
                    "course_name": cn["course_name"],
                    "module_id": cn["module_id"],
                    "module_name": cn["module_name"],
                    "guide_section_id": cn["guide_section_id"],
                    "guide_section_name": cn["guide_section_name"],
                    "mastery_score": float(cn["mastery_score"] or 0.0),
                    "retrievability": round(r_val, 3),
                    "next_review": cn["fsrs_next_review"],
                    "decay_flag": bool(cn["decay_flag"]),
                    "is_overdue": is_overdue,
                }
            )
    due_concepts.sort(
        key=lambda x: (
            not x["decay_flag"],
            not x["is_overdue"],
            x["next_review"] or "9999",
            x["retrievability"],
            x["concept_id"],
        )
    )

    # 3. Module dojo_gate pipeline across all courses
    all_modules = db_store.rows(
        c,
        """SELECT m.id, m.course_id, co.name AS course_name, m.name, m.status, m.due, m.position,
                  (SELECT count(*) FROM question q WHERE q.module_id=m.id) AS question_count,
                  (SELECT s.id FROM section s WHERE s.module_id=m.id ORDER BY s.id LIMIT 1) AS first_section_id
        FROM module m
        JOIN course co ON co.id=m.course_id AND co.status='current'
        ORDER BY m.course_id, m.position ASC, m.id ASC""",
    )
    pipeline_modules: list[dict[str, Any]] = []
    pipeline_counts = {"draft": 0, "artifacts_ready": 0, "dojo_verified": 0}
    completed_modules_count = 0

    for m in all_modules:
        gate = dojo_service.evaluate_dojo_gate(c, m["id"], now=now_dt)
        status = gate["gate_status"]
        pipeline_counts[status] = pipeline_counts.get(status, 0) + 1
        if status == "dojo_verified" or m["status"] == "Reviewed":
            completed_modules_count += 1
        mod_open_tasks, mod_open_p0_tasks = mod_task_counts.get(m["id"], (0, 0))
        pipeline_modules.append(
            {
                "course_id": m["course_id"],
                "course_name": m["course_name"],
                "module_id": m["id"],
                "module_name": m["name"],
                "position": m["position"],
                "review_status": m["status"],
                "due": m["due"],
                "gate_status": status,
                "concepts_total": gate["concepts_total"],
                "concepts_at_mastery_4": gate["concepts_at_mastery_4"],
                "stripped_drill_passed": gate["checks"]["stripped_drill_passed"],
                "stripped_passed_count": gate["stripped_passed_count"],
                "open_p0_count": gate["open_p0_count"],
                "decayed_count": gate["decayed_count"],
                "open_review_task_count": mod_open_tasks,
                "open_p0_review_task_count": mod_open_p0_tasks,
                "blocking_reasons": gate["blocking_reasons"],
                "question_count": m["question_count"],
                "first_section_id": m["first_section_id"],
            }
        )

    # 3b. Upcoming exams & daily pacing across all courses
    today_date = now_dt.date()
    today_str = today_date.isoformat()
    pipeline_by_course: dict[int, list[dict[str, Any]]] = {}
    pipeline_by_mod_id: dict[int, dict[str, Any]] = {}
    for mod in pipeline_modules:
        pipeline_by_course.setdefault(mod["course_id"], []).append(mod)
        pipeline_by_mod_id[mod["module_id"]] = mod

    concept_by_id = {cn["id"]: cn for cn in all_concepts}
    due_q_id_set = {it["question_id"] for it in due_items}
    due_count_by_mod: dict[int, int] = {}
    for it in due_items:
        due_count_by_mod[it["module_id"]] = due_count_by_mod.get(it["module_id"], 0) + 1

    exam_rows = db_store.rows(
        c,
        """SELECT ex.id, ex.course_id, co.name AS course_name, ex.title, ex.exam_date, ex.module_ids, ex.created_at
        FROM course_exam ex
        JOIN course co ON co.id=ex.course_id AND co.status='current'
        WHERE ex.exam_date >= ?
        ORDER BY ex.exam_date ASC, ex.id ASC""",
        (today_str,),
    )
    upcoming_exams: list[dict[str, Any]] = []
    # Track modules belonging to exams within 21 days for Quick Practice priority boost
    exam_urgent_by_course: dict[int, dict[str, Any]] = {}

    for ex in exam_rows:
        exam_d = fsrs.parse_exam_date(ex["exam_date"])
        if exam_d is None:
            continue
        days_remaining = (exam_d - today_date).days
        if days_remaining < 0:
            continue
        cid = int(ex["course_id"])
        configured_mids = dojo_service._parse_exam_module_ids(ex["module_ids"])
        course_mods = pipeline_by_course.get(cid, [])
        if configured_mids:
            cfg_set = set(configured_mids)
            scoped_mods = [m for m in course_mods if m["module_id"] in cfg_set]
        else:
            scoped_mods = list(course_mods)

        scoped_mod_ids = [m["module_id"] for m in scoped_mods]
        scoped_mod_set = set(scoped_mod_ids)
        scoped_modules_total = len(scoped_mods)
        scoped_modules_mastered = sum(
            1 for m in scoped_mods if m["gate_status"] == "dojo_verified"
        )
        due_items_in_scope = sum(due_count_by_mod.get(mid, 0) for mid in scoped_mod_ids)
        open_p0_in_scope = sum(
            1
            for err in open_error_rows
            if err["course_id"] == cid
            and (err["severity"] == "P0" or err["calibration_verdict"] == "high_confidence_miss")
            and (
                err["module_id"] in scoped_mod_set
                or (err["module_id"] is None and not configured_mids)
            )
        )
        scoped_questions = [q for q in all_questions if q["module_id"] in scoped_mod_set]
        total_questions_in_scope = len(scoped_questions)

        if (
            scoped_modules_total > 0
            and scoped_modules_mastered == scoped_modules_total
            and due_items_in_scope == 0
            and open_p0_in_scope == 0
        ):
            remaining_work = 0
        else:
            work_q_ids: set[int] = set()
            for q in scoped_questions:
                cn = concept_by_id.get(q["concept_id"]) if q["concept_id"] else None
                if (
                    q["id"] in due_q_id_set
                    or int(q.get("fsrs_reps") or 0) == 0
                    or (
                        cn is not None
                        and (float(cn.get("mastery_score") or 0.0) < 4.0 or bool(cn.get("decay_flag")))
                    )
                ):
                    work_q_ids.add(q["id"])
            remaining_work = max(len(work_q_ids), due_items_in_scope + open_p0_in_scope)

        effective_days = max(1, days_remaining)
        recommended_daily_items = math.ceil(remaining_work / effective_days) if remaining_work > 0 else 0
        recommended_daily_minutes = recommended_daily_items * 3

        if remaining_work == 0:
            on_track = True
        elif open_p0_in_scope > 0 and days_remaining <= 3:
            on_track = False
        elif recommended_daily_items > 10:
            on_track = False
        elif days_remaining <= 2 and scoped_modules_mastered < scoped_modules_total:
            on_track = False
        else:
            on_track = True

        upcoming_exams.append(
            {
                "id": int(ex["id"]),
                "course_id": cid,
                "course_name": ex["course_name"],
                "title": ex["title"],
                "exam_date": ex["exam_date"],
                "module_ids": configured_mids,
                "scoped_module_ids": scoped_mod_ids,
                "scoped_module_names": [m["module_name"] for m in scoped_mods],
                "days_remaining": days_remaining,
                "scoped_modules_total": scoped_modules_total,
                "scoped_modules_mastered": scoped_modules_mastered,
                "due_items_in_scope": due_items_in_scope,
                "open_p0_in_scope": open_p0_in_scope,
                "total_questions_in_scope": total_questions_in_scope,
                "recommended_daily_items": recommended_daily_items,
                "recommended_daily_minutes": recommended_daily_minutes,
                "on_track": on_track,
            }
        )

        if days_remaining <= 21:
            urgent_mids = [
                m["module_id"]
                for m in scoped_mods
                if m["question_count"] > 0
                and (
                    m["gate_status"] != "dojo_verified"
                    or due_count_by_mod.get(m["module_id"], 0) > 0
                    or m["open_p0_count"] > 0
                )
            ]
            if urgent_mids:
                existing_urg = exam_urgent_by_course.get(cid)
                if existing_urg is None or days_remaining < existing_urg["days_remaining"]:
                    exam_urgent_by_course[cid] = {
                        "days_remaining": days_remaining,
                        "title": ex["title"],
                        "module_ids": urgent_mids,
                        "open_p0": open_p0_in_scope,
                        "due_count": due_items_in_scope,
                        "question_count": sum(
                            pipeline_by_mod_id[mid]["question_count"] for mid in urgent_mids
                        ),
                    }
                else:
                    # Merge additional urgent modules from same course's other near-term exams
                    seen = set(existing_urg["module_ids"])
                    for mid in urgent_mids:
                        if mid not in seen:
                            existing_urg["module_ids"].append(mid)
                            seen.add(mid)
                    existing_urg["open_p0"] = max(existing_urg["open_p0"], open_p0_in_scope)
                    existing_urg["question_count"] = sum(
                        pipeline_by_mod_id[mid]["question_count"] for mid in existing_urg["module_ids"]
                    )

    # Ready-to-launch Daily Micro-Spar target (boost due/unverified modules under an upcoming exam within 21 days)
    course_stats: dict[int, dict[str, Any]] = {}
    for m in all_modules:
        if m["question_count"] > 0:
            entry = course_stats.setdefault(
                m["course_id"],
                {
                    "course_id": m["course_id"],
                    "course_name": m["course_name"],
                    "module_ids": [],
                    "question_count": 0,
                    "due_count": 0,
                    "p0_count": 0,
                    "exam_urgent": exam_urgent_by_course.get(m["course_id"]),
                },
            )
            entry["module_ids"].append(m["id"])
            entry["question_count"] += m["question_count"]
    for item in due_items:
        if item["course_id"] in course_stats:
            course_stats[item["course_id"]]["due_count"] += 1
    for err in open_error_rows:
        if (
            err["course_id"] in course_stats
            and (err["severity"] == "P0" or err["calibration_verdict"] == "high_confidence_miss")
        ):
            course_stats[err["course_id"]]["p0_count"] += 1

    micro_spar_target: dict[str, Any] | None = None
    if course_stats:
        def _target_sort_key(cs: dict[str, Any]) -> tuple:
            urg = cs.get("exam_urgent")
            has_exam_urg = 1 if urg else 0
            exam_p0 = urg["open_p0"] if urg else 0
            exam_days = urg["days_remaining"] if urg else 999
            return (
                -exam_p0,
                -has_exam_urg,
                exam_days,
                -cs["p0_count"],
                -cs["due_count"],
                -cs["question_count"],
                cs["course_id"],
            )

        ranked = sorted(course_stats.values(), key=_target_sort_key)
        best = ranked[0]
        urg = best.get("exam_urgent")
        target_module_ids = urg["module_ids"] if urg else best["module_ids"]
        target_q_count = urg["question_count"] if urg else best["question_count"]
        rec_quota = min(5, max(1, target_q_count))
        reason_parts = []
        if urg:
            day_text = (
                "today"
                if urg["days_remaining"] == 0
                else ("tomorrow" if urg["days_remaining"] == 1 else f"in {urg['days_remaining']} days")
            )
            reason_parts.append(f"{urg['title']} {day_text}")
        if best["p0_count"] > 0:
            count = best["p0_count"]
            reason_parts.append(f"{count} urgent {'review' if count == 1 else 'reviews'}")
        if best["due_count"] > 0:
            count = best["due_count"]
            reason_parts.append(f"{count} {'item' if count == 1 else 'items'} due for practice")
        reason = " · ".join(reason_parts) if reason_parts else "Mixed topic practice"
        micro_spar_target = {
            "course_id": best["course_id"],
            "course_name": best["course_name"],
            "module_ids": target_module_ids,
            "recommended_quota": rec_quota,
            "due_count": best["due_count"],
            "p0_count": best["p0_count"],
            "reason": reason,
        }

    # 4. Calibration & Mastery Health
    calibrated_rows = db_store.rows(
        c,
        """SELECT i.session_id, i.calibration_verdict, i.graded_at,
                  s.created AS session_created, s.completed AS session_completed,
                  co.name AS course_name
        FROM item i
        JOIN session s ON s.id=i.session_id
        LEFT JOIN module m ON m.id=s.module_id
        LEFT JOIN course co ON co.id=coalesce(s.course_id, m.course_id)
        WHERE i.calibration_verdict IS NOT NULL AND i.result NOT IN ('Pending', 'Skipped')
        ORDER BY i.session_id ASC""",
    )
    verdict_counts = {
        "calibrated_mastery": 0,
        "high_confidence_miss": 0,
        "calibrated_gap": 0,
        "underconfident_pass": 0,
    }
    by_session: dict[int, dict[str, Any]] = {}
    for r in calibrated_rows:
        v = r["calibration_verdict"]
        if v in verdict_counts:
            verdict_counts[v] += 1
        sess = by_session.setdefault(
            r["session_id"],
            {
                "session_id": r["session_id"],
                "date": (r["session_completed"] or r["session_created"] or "")[:10],
                "course_name": r["course_name"] or "Course",
                "attempts": 0,
                "calibrated": 0,
                "high_confidence_miss_count": 0,
            },
        )
        sess["attempts"] += 1
        if v in ("calibrated_mastery", "calibrated_gap"):
            sess["calibrated"] += 1
        if v == "high_confidence_miss":
            sess["high_confidence_miss_count"] += 1

    total_calibrated = sum(verdict_counts.values())
    calibrated_good = verdict_counts["calibrated_mastery"] + verdict_counts["calibrated_gap"]
    calibration_accuracy_pct = (
        round(100.0 * calibrated_good / total_calibrated, 1) if total_calibrated > 0 else None
    )
    overconfidence_rate_pct = (
        round(100.0 * verdict_counts["high_confidence_miss"] / total_calibrated, 1)
        if total_calibrated > 0
        else None
    )
    recent_session_trend = []
    for sess in list(by_session.values())[-7:]:
        acc = round(100.0 * sess["calibrated"] / sess["attempts"], 1) if sess["attempts"] else 0.0
        recent_session_trend.append(
            {
                "session_id": sess["session_id"],
                "date": sess["date"],
                "course_name": sess["course_name"],
                "attempts": sess["attempts"],
                "calibration_accuracy_pct": acc,
                "high_confidence_miss_count": sess["high_confidence_miss_count"],
            }
        )

    # 5. Weekly Academic Maintenance Time (WAMT) over last 7 days
    item_duration_rows = db_store.rows(
        c,
        """SELECT i.session_id, i.duration_seconds, i.graded_at,
                  s.created AS session_created, s.completed AS session_completed
        FROM item i
        JOIN session s ON s.id=i.session_id
        WHERE i.result NOT IN ('Pending', 'Skipped')""",
    )
    total_wamt_seconds = 0
    sessions_with_item_durations: set[int] = set()
    sessions_in_window: set[int] = set()
    attempts_in_window = 0
    daily_seconds: dict[str, int] = {}
    for offset in range(6, -1, -1):
        day_str = (now_dt - timedelta(days=offset)).date().isoformat()
        daily_seconds[day_str] = 0

    for row in item_duration_rows:
        ts = _parse_ts(row["graded_at"]) or _parse_ts(row["session_completed"]) or _parse_ts(row["session_created"])
        if ts is None or ts < seven_days_ago:
            continue
        sessions_in_window.add(row["session_id"])
        attempts_in_window += 1
        dur = row["duration_seconds"]
        if dur is not None and dur > 0:
            sessions_with_item_durations.add(row["session_id"])
            total_wamt_seconds += int(dur)
            day_key = ts.date().isoformat()
            if day_key in daily_seconds:
                daily_seconds[day_key] += int(dur)

    # Fallback for completed sessions in the 7-day window without per-item duration_seconds
    recent_sessions = db_store.rows(
        c,
        "SELECT id, created, completed FROM session WHERE completed IS NOT NULL",
    )
    for s in recent_sessions:
        if s["id"] in sessions_with_item_durations:
            continue
        start_dt = _parse_ts(s["created"])
        end_dt = _parse_ts(s["completed"])
        if start_dt and end_dt and end_dt >= seven_days_ago and end_dt > start_dt:
            elapsed = min(int((end_dt - start_dt).total_seconds()), 4 * 3600)
            if elapsed > 0:
                total_wamt_seconds += elapsed
                sessions_in_window.add(s["id"])
                day_key = end_dt.date().isoformat()
                if day_key in daily_seconds:
                    daily_seconds[day_key] += elapsed

    wamt_minutes = round(total_wamt_seconds / 60.0, 1)
    daily_breakdown = [
        {"date": day, "minutes": round(secs / 60.0, 1)}
        for day, secs in daily_seconds.items()
    ]

    # 6. AI Cost Efficiency (using Decimal from budget.py)
    budget_settings = _load_budget_settings(c)
    current_month = now_dt.strftime("%Y-%m")
    all_ai_events = db_store.rows(
        c, "SELECT id, module_id, task, model, usage, created FROM ai_event ORDER BY id"
    )
    monthly_events = []
    all_time_spend = Decimal(0)
    all_time_unpriced = 0
    for ev in all_ai_events:
        try:
            usage = json.loads(ev["usage"])
        except ValueError:
            usage = {}
        cost = budget.estimate(usage, budget_settings.prices.get(ev["model"]))
        if cost is None:
            all_time_unpriced += 1
        else:
            all_time_spend += cost
        if (ev.get("created") or "")[:7] == current_month:
            monthly_events.append({"model": ev["model"], "task": ev["task"], "usage": usage})

    monthly_summary = budget.summarize(monthly_events, budget_settings, current_month)
    dojo_verified_count = pipeline_counts["dojo_verified"]
    avg_cost_per_verified = (
        float((all_time_spend / Decimal(dojo_verified_count)).quantize(Decimal("0.0001")))
        if dojo_verified_count > 0
        else None
    )
    avg_cost_per_completed = (
        float((all_time_spend / Decimal(completed_modules_count)).quantize(Decimal("0.0001")))
        if completed_modules_count > 0
        else None
    )

    # 7. Resume Card: active Dojo session first, otherwise most recent module
    resume_card: dict[str, Any] | None = None
    active_sess = c.execute(
        """SELECT s.id, s.course_id, s.module_id, s.dojo_mode, s.is_interleaved, s.created,
                  co.name AS course_name, m.name AS module_name,
                  (SELECT count(*) FROM item i WHERE i.session_id=s.id) AS total_items,
                  (SELECT count(*) FROM item i WHERE i.session_id=s.id AND i.result='Pending') AS pending_items
        FROM session s
        LEFT JOIN module m ON m.id=s.module_id
        LEFT JOIN course co ON co.id=coalesce(s.course_id, m.course_id)
        WHERE s.outcome IS NULL AND co.status='current'
        ORDER BY s.id DESC LIMIT 1"""
    ).fetchone()
    if active_sess:
        resolved_course_id = active_sess["course_id"]
        if resolved_course_id is None and active_sess["module_id"] is not None:
            mod_row = c.execute("SELECT course_id FROM module WHERE id=?", (active_sess["module_id"],)).fetchone()
            resolved_course_id = mod_row["course_id"] if mod_row else None
        resume_card = {
            "kind": "active_session",
            "session_id": active_sess["id"],
            "course_id": resolved_course_id,
            "course_name": active_sess["course_name"] or "Course",
            "module_id": active_sess["module_id"],
            "module_name": active_sess["module_name"] or "Mixed Practice Session",
            "dojo_mode": active_sess["dojo_mode"],
            "is_interleaved": bool(active_sess["is_interleaved"]),
            "total_items": active_sess["total_items"],
            "pending_items": active_sess["pending_items"],
            "created": active_sess["created"],
        }
    elif all_modules:
        latest_mod = max(all_modules, key=lambda m: m["id"])
        resume_card = {
            "kind": "module",
            "course_id": latest_mod["course_id"],
            "course_name": latest_mod["course_name"],
            "module_id": latest_mod["id"],
            "module_name": latest_mod["name"],
            "first_section_id": latest_mod["first_section_id"],
            "review_status": latest_mod["status"],
        }

    artifacts_ready_modules = [
        mod for mod in pipeline_modules if mod["gate_status"] == "artifacts_ready"
    ]

    return {
        "generated_at": now_iso,
        "current_courses": current_courses,
        "upcoming_exams": upcoming_exams,
        "review_tasks": {
            "open_count": len(open_review_tasks),
            "open_p0_count": open_p0_review_tasks,
            "verified_count": int(verified_review_tasks_count or 0),
            "items": open_review_tasks,
        },
        "fix_in_course": {
            "open_count": len(open_review_tasks),
            "open_p0_count": open_p0_review_tasks,
            "tasks": open_review_tasks,
        },
        "test_in_dojo": {
            "due_items_count": len(due_items),
            "overdue_items_count": overdue_items_count,
            "due_concepts_count": len(due_concepts),
            "overdue_concepts_count": overdue_concepts_count,
            "artifacts_ready_count": len(artifacts_ready_modules),
            "artifacts_ready_modules": artifacts_ready_modules,
            "top_due_concepts": due_concepts[:10],
            "micro_spar_target": micro_spar_target,
        },
        "error_bank": {
            "p0_open_count": p0_open_count,
            "total_open_count": len(open_error_rows),
            "items": open_error_rows,
        },
        "fsrs_reviews": {
            "due_items_count": len(due_items),
            "overdue_items_count": overdue_items_count,
            "due_concepts_count": len(due_concepts),
            "overdue_concepts_count": overdue_concepts_count,
            "top_due_concepts": due_concepts[:10],
            "top_due_items": due_items[:10],
            "micro_spar_target": micro_spar_target,
        },
        "dojo_gate_pipeline": {
            "counts": {
                "draft": pipeline_counts["draft"],
                "artifacts_ready": pipeline_counts["artifacts_ready"],
                "dojo_verified": pipeline_counts["dojo_verified"],
                "total": len(pipeline_modules),
            },
            "modules": pipeline_modules,
        },
        "calibration_health": {
            "total_calibrated_attempts": total_calibrated,
            "calibration_accuracy_pct": calibration_accuracy_pct,
            "overconfidence_rate_pct": overconfidence_rate_pct,
            "high_confidence_miss_count": verdict_counts["high_confidence_miss"],
            "verdict_counts": verdict_counts,
            "active_decay_flag_count": active_decay_flag_count,
            "concepts_total": len(all_concepts),
            "concepts_mastered": concepts_mastered,
            "recent_session_trend": recent_session_trend,
        },
        "maintenance_and_cost": {
            "wamt_minutes_7d": wamt_minutes,
            "wamt_seconds_7d": total_wamt_seconds,
            "sessions_7d": len(sessions_in_window),
            "attempts_7d": attempts_in_window,
            "daily_minutes_7d": daily_breakdown,
            "month": current_month,
            "monthly_ai_spend_usd": monthly_summary["estimated_cost"],
            "monthly_budget_usd": monthly_summary["monthly_budget"],
            "monthly_requests": monthly_summary["requests"],
            "monthly_unpriced": monthly_summary["unpriced"],
            "total_ai_spend_usd": float(all_time_spend),
            "total_ai_unpriced": all_time_unpriced,
            "dojo_verified_modules": dojo_verified_count,
            "completed_modules": completed_modules_count,
            "avg_cost_per_verified_module_usd": avg_cost_per_verified,
            "avg_cost_per_completed_module_usd": avg_cost_per_completed,
        },
        "resume": resume_card,
    }
