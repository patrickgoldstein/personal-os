"""Tests for Feature 4: Exam Countdown, FSRS Exam-Day Capping, and Smart Daily Pacing."""
from datetime import date, datetime, timedelta, timezone

from fastapi.testclient import TestClient

import app
import command_center
import db as db_store
import dojo_service
import fsrs


def _make_client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "exam_pacing.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    db_store.init_db(db_file)
    return TestClient(app.app)


def test_exam_crud_validation_and_module_cascade(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    c1 = client.post("/api/courses", json={"name": "Complex Analysis"}).json()["id"]
    m1 = client.post(f"/api/courses/{c1}/modules", json={"name": "Mod 1 — Holomorphic"}).json()["id"]
    m2 = client.post(f"/api/courses/{c1}/modules", json={"name": "Mod 2 — Residues"}).json()["id"]

    c2 = client.post("/api/courses", json={"name": "Linear Algebra"}).json()["id"]
    m_other = client.post(f"/api/courses/{c2}/modules", json={"name": "Mod 1 — Eigenvalues"}).json()["id"]

    # Rejects invalid ISO date
    bad_date = client.post(
        f"/api/courses/{c1}/exams",
        json={"title": "Midterm 1", "exam_date": "2026-02-30", "module_ids": [m1]},
    )
    assert bad_date.status_code == 400

    bad_fmt = client.post(
        f"/api/courses/{c1}/exams",
        json={"title": "Midterm 1", "exam_date": "12/25/2026", "module_ids": [m1]},
    )
    assert bad_fmt.status_code in (400, 422)

    # Rejects module_ids from another course
    bad_mod = client.post(
        f"/api/courses/{c1}/exams",
        json={"title": "Midterm 1", "exam_date": "2027-01-20", "module_ids": [m_other]},
    )
    assert bad_mod.status_code == 400

    # Valid creation deduplicates module_ids
    created = client.post(
        f"/api/courses/{c1}/exams",
        json={"title": "Midterm 1", "exam_date": "2027-01-20", "module_ids": [m1, m2, m1]},
    )
    assert created.status_code == 200
    ex = created.json()
    assert ex["title"] == "Midterm 1"
    assert ex["exam_date"] == "2027-01-20"
    assert ex["module_ids"] == [m1, m2]

    # Empty module_ids = all modules in course
    final = client.post(
        f"/api/courses/{c1}/exams",
        json={"title": "Final Exam", "exam_date": "2027-03-01", "module_ids": []},
    )
    assert final.status_code == 200
    assert final.json()["module_ids"] == []

    # List returns ordered by exam_date ASC
    listed = client.get(f"/api/courses/{c1}/exams").json()
    assert [e["title"] for e in listed] == ["Midterm 1", "Final Exam"]

    # Patch validates foreign modules & updates fields
    bad_patch = client.patch(f"/api/exams/{ex['id']}", json={"module_ids": [m_other]})
    assert bad_patch.status_code == 400

    patched = client.patch(
        f"/api/exams/{ex['id']}",
        json={"title": "Midterm 1 (Updated)", "exam_date": "2027-01-25", "module_ids": [m1, m2]},
    )
    assert patched.status_code == 200
    assert patched.json()["title"] == "Midterm 1 (Updated)"
    assert patched.json()["exam_date"] == "2027-01-25"

    # Deleting m2 prunes it from exam.module_ids automatically
    del_mod = client.delete(f"/api/modules/{m2}")
    assert del_mod.status_code == 200
    listed_after_mod_del = client.get(f"/api/courses/{c1}/exams").json()
    updated_midterm = next(e for e in listed_after_mod_del if e["id"] == ex["id"])
    assert updated_midterm["module_ids"] == [m1]

    # Delete exam works cleanly
    del_ex = client.delete(f"/api/exams/{ex['id']}")
    assert del_ex.status_code == 200
    assert len(client.get(f"/api/courses/{c1}/exams").json()) == 1


def test_fsrs_exam_day_interval_capping_unit():
    now = datetime(2026, 12, 10, 12, 0, 0, tzinfo=timezone.utc)
    # Build a strong card whose natural next interval on Easy (4) is >> 10 days
    strong_card = fsrs.FSRSState(
        stability=20.0,
        difficulty=4.0,
        reps=4,
        lapses=0,
        state="review",
        last_review=fsrs.format_iso(now - timedelta(days=15)),
        next_review=fsrs.format_iso(now),
    )

    # Without exam_date: next_review is far in the future (> 20 days)
    uncapped, uncapped_days, _ = fsrs.review(strong_card, rating=4, now=now)
    assert uncapped_days > 20.0

    # Exam in 5 days (Dec 15): must clamp to exam_date - 1 day = Dec 14
    capped_5d, days_5d, _ = fsrs.review(strong_card, rating=4, now=now, exam_date=date(2026, 12, 15))
    assert capped_5d.next_review.startswith("2026-12-14")
    assert days_5d == 4.0

    # Exam tomorrow (Dec 11): max(today + 1, exam_date - 1) = Dec 11 (exam_date)
    capped_1d, days_1d, _ = fsrs.review(strong_card, rating=4, now=now, exam_date=date(2026, 12, 11))
    assert capped_1d.next_review.startswith("2026-12-11")
    assert days_1d == 1.0

    # Exam far in the future (100 days away): short interval on new Good card (~3 days) is NOT capped
    new_card = fsrs.FSRSState()
    uncapped_far, days_far, _ = fsrs.review(new_card, rating=3, now=now, exam_date=date(2027, 4, 1))
    baseline_new, days_base, _ = fsrs.review(new_card, rating=3, now=now)
    assert uncapped_far.next_review == baseline_new.next_review
    assert days_far == days_base

    # Exam today or in the past: no cap applied
    same_day, _, _ = fsrs.review(strong_card, rating=4, now=now, exam_date=date(2026, 12, 10))
    assert same_day.next_review == uncapped.next_review


def test_dojo_record_attempt_caps_scoped_module_but_not_unscoped_module(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    now = datetime(2026, 12, 10, 12, 0, 0, tzinfo=timezone.utc)
    exam_date = date(2026, 12, 15)  # 5 days after `now`

    c1 = client.post("/api/courses", json={"name": "Analysis"}).json()["id"]
    m_in = client.post(f"/api/courses/{c1}/modules", json={"name": "In-Scope Module"}).json()["id"]
    m_out = client.post(f"/api/courses/{c1}/modules", json={"name": "Out-of-Scope Module"}).json()["id"]

    # Create exam covering ONLY m_in
    client.post(
        f"/api/courses/{c1}/exams",
        json={"title": "Midterm", "exam_date": exam_date.isoformat(), "module_ids": [m_in]},
    )

    q_in = client.post(
        f"/api/modules/{m_in}/questions",
        json={"source": "Homework", "label": "Q-In", "group_name": "G1", "statement": "S1", "solution": "Sol1"},
    ).json()["id"]
    q_out = client.post(
        f"/api/modules/{m_out}/questions",
        json={"source": "Homework", "label": "Q-Out", "group_name": "G2", "statement": "S2", "solution": "Sol2"},
    ).json()["id"]

    # Seed strong prior stability so natural FSRS Easy review would jump > 15 days past Dec 15
    with app.db() as conn:
        old_review = fsrs.format_iso(now - timedelta(days=12))
        for qid in (q_in, q_out):
            conn.execute(
                "UPDATE question SET fsrs_stability=18.0, fsrs_difficulty=4.0, fsrs_reps=3, fsrs_state='review', fsrs_last_review=? WHERE id=?",
                (old_review, qid),
            )
            cid = conn.execute("SELECT concept_id FROM question WHERE id=?", (qid,)).fetchone()["concept_id"]
            if cid:
                conn.execute(
                    "UPDATE concept_node SET fsrs_stability=18.0, fsrs_difficulty=4.0, fsrs_reps=3, fsrs_state='review', fsrs_last_review=? WHERE id=?",
                    (old_review, cid),
                )

    s_in = client.post(f"/api/modules/{m_in}/sessions", json={"quota": 1, "mode": "cold_start_sparring"}).json()["id"]
    s_out = client.post(f"/api/modules/{m_out}/sessions", json={"quota": 1, "mode": "cold_start_sparring"}).json()["id"]

    with app.db() as conn:
        res_in = dojo_service.record_attempt_and_schedule(
            conn,
            session_id=s_in,
            question_id=q_in,
            result="Independent",
            confidence_pre=5,
            rubric_score=100.0,
            now=now,
        )
        res_out = dojo_service.record_attempt_and_schedule(
            conn,
            session_id=s_out,
            question_id=q_out,
            result="Independent",
            confidence_pre=5,
            rubric_score=100.0,
            now=now,
        )

    # In-scope question and concept are capped to exam_date - 1 = 2026-12-14
    assert res_in["fsrs"]["next_review"].startswith("2026-12-14")
    assert res_in["concept"]["next_review"].startswith("2026-12-14")

    # Out-of-scope question and concept exceed exam_date freely
    assert res_out["fsrs"]["next_review"][:10] > exam_date.isoformat()
    assert res_out["concept"]["next_review"][:10] > exam_date.isoformat()


def test_command_center_daily_pacing_and_quick_practice_exam_prioritization(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    now = datetime(2026, 12, 10, 12, 0, 0, tzinfo=timezone.utc)

    # Course A: NO exam, has 3 due items (normally would win Quick Practice!)
    c_no_exam = client.post("/api/courses", json={"name": "No-Exam Course"}).json()["id"]
    m_no_exam = client.post(f"/api/courses/{c_no_exam}/modules", json={"name": "General Mod"}).json()["id"]
    for i in range(3):
        qid = client.post(
            f"/api/modules/{m_no_exam}/questions",
            json={"source": "Homework", "label": f"NE Q{i+1}", "group_name": "General", "statement": f"S{i}", "solution": "Sol"},
        ).json()["id"]
        with app.db() as conn:
            conn.execute(
                "UPDATE question SET fsrs_reps=1, fsrs_stability=1.0, fsrs_next_review=? WHERE id=?",
                (fsrs.format_iso(now - timedelta(days=1)), qid),
            )

    # Course B: Upcoming exam in 10 days covering m_exam_1 (mastered) and m_exam_2 (unverified, 20 questions)
    c_exam = client.post("/api/courses", json={"name": "Exam Course"}).json()["id"]
    m_exam_1 = client.post(f"/api/courses/{c_exam}/modules", json={"name": "Exam Mod 1"}).json()["id"]
    m_exam_2 = client.post(f"/api/courses/{c_exam}/modules", json={"name": "Exam Mod 2"}).json()["id"]
    m_later = client.post(f"/api/courses/{c_exam}/modules", json={"name": "Later Mod 3"}).json()["id"]

    # Master m_exam_1 (concept mastery >= 4, stripped_passed = 1)
    c_m1 = client.post(
        f"/api/courses/{c_exam}/concepts",
        json={"title": "Mastered Topic", "module_id": m_exam_1},
    ).json()["id"]
    with app.db() as conn:
        conn.execute(
            "UPDATE concept_node SET mastery_score=4.5, stripped_passed=1 WHERE id=?",
            (c_m1,),
        )

    # Unverified m_exam_2 with 20 questions (2 due now)
    for i in range(20):
        qid = client.post(
            f"/api/modules/{m_exam_2}/questions",
            json={"source": "Homework", "label": f"EX Q{i+1}", "group_name": "Unmastered Topic", "statement": f"P{i}", "solution": "Sol"},
        ).json()["id"]
        if i < 2:
            with app.db() as conn:
                conn.execute(
                    "UPDATE question SET fsrs_reps=1, fsrs_stability=1.0, fsrs_next_review=? WHERE id=?",
                    (fsrs.format_iso(now - timedelta(hours=3)), qid),
                )

    # m_later has questions but is outside exam scope
    client.post(
        f"/api/modules/{m_later}/questions",
        json={"source": "Homework", "label": "L Q1", "group_name": "Later Topic", "statement": "L1", "solution": "Sol"},
    )

    # Exam 1: Midterm in 10 days covering [m_exam_1, m_exam_2] -> 20 work items / 10 days = 2 items/day (~6 min/day), on_track=True
    client.post(
        f"/api/courses/{c_exam}/exams",
        json={
            "title": "Midterm 2",
            "exam_date": (now.date() + timedelta(days=10)).isoformat(),
            "module_ids": [m_exam_1, m_exam_2],
        },
    )

    # Exam 2: Crunch Quiz in 1 day covering [m_exam_2] -> 20 work items / 1 day = 20 items/day (~60 min/day), on_track=False
    client.post(
        f"/api/courses/{c_exam}/exams",
        json={
            "title": "Pop Quiz",
            "exam_date": (now.date() + timedelta(days=1)).isoformat(),
            "module_ids": [m_exam_2],
        },
    )

    with app.db() as conn:
        cc = command_center.build_command_center(conn, now=now)

    upcoming = cc["upcoming_exams"]
    assert len(upcoming) == 2
    # Ordered by exam_date ASC -> Pop Quiz (1 day) first, Midterm 2 (10 days) second
    quiz, midterm = upcoming[0], upcoming[1]

    assert quiz["title"] == "Pop Quiz"
    assert quiz["days_remaining"] == 1
    assert quiz["scoped_modules_total"] == 1
    assert quiz["scoped_modules_mastered"] == 0
    assert quiz["due_items_in_scope"] == 2
    assert quiz["recommended_daily_items"] == 20
    assert quiz["recommended_daily_minutes"] == 60
    assert quiz["on_track"] is False

    assert midterm["title"] == "Midterm 2"
    assert midterm["days_remaining"] == 10
    assert midterm["scoped_modules_total"] == 2
    assert midterm["scoped_modules_mastered"] == 1
    assert midterm["due_items_in_scope"] == 2
    assert midterm["recommended_daily_items"] == 2
    assert midterm["recommended_daily_minutes"] == 6
    assert midterm["on_track"] is True

    # Quick Practice (micro_spar_target) prioritizes Exam Course over No-Exam Course even though No-Exam Course had more due items
    target = cc["fsrs_reviews"]["micro_spar_target"]
    assert target is not None
    assert target["course_id"] == c_exam
    assert target["module_ids"] == [m_exam_2]
    assert "Pop Quiz" in target["reason"]

    # Today's Session item chooser prioritizes m_exam_2 (exam in <= 21 days) ahead of m_later
    with app.db() as conn:
        all_cands = db_store.rows(
            conn,
            "SELECT * FROM question WHERE module_id IN (?, ?) ORDER BY id",
            (m_exam_2, m_later),
        )
        chosen = dojo_service.choose_cold_start_items(conn, all_cands, quota=3, now=now)
        chosen_mods = {
            conn.execute("SELECT module_id FROM question WHERE id=?", (qid,)).fetchone()["module_id"]
            for qid in chosen
        }
    assert chosen_mods == {m_exam_2}
