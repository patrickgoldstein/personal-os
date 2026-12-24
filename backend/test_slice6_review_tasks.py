"""Slice 6 tests: Closed-loop course_review_task auto-creation, dedup, Dojo re-verify auto-close, dismiss, and counts."""
from __future__ import annotations

from fastapi.testclient import TestClient
import pytest

import app as academic_app


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "slice6.sqlite"
    monkeypatch.setattr(academic_app, "DB", db_file)
    monkeypatch.setenv("PERSONAL_OS_BLOBS_DIR", str(tmp_path / "blobs"))
    with TestClient(academic_app.app) as c:
        yield c


def _seed_complex_course(client: TestClient):
    cid = client.post("/api/courses", json={"name": "Complex Analysis"}).json()["id"]
    m1 = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 1: Analyticity"}).json()["id"]
    m2 = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 2: Residues"}).json()["id"]

    s1 = client.post(f"/api/modules/{m1}/sections", json={"name": "Laurent Series"}).json()["id"]
    s2 = client.post(f"/api/modules/{m2}/sections", json={"name": "Residue Theorem"}).json()["id"]
    client.put(f"/api/sections/{s1}", json={"guide": "# Laurent Series\n\nExpand around isolated singularities."})
    client.put(f"/api/sections/{s2}", json={"guide": "# Residue Theorem\n\nCheck pole order before taking residue."})

    pre_concept = client.post(
        f"/api/courses/{cid}/concepts",
        json={
            "title": "Laurent Series",
            "module_id": m1,
            "guide_section_id": s1,
        },
    ).json()
    dep_concept = client.post(
        f"/api/courses/{cid}/concepts",
        json={
            "title": "Residue Theorem",
            "module_id": m2,
            "guide_section_id": s2,
            "prerequisites": [pre_concept["id"]],
        },
    ).json()

    d1 = client.post(
        f"/api/modules/{m2}/drills",
        json={
            "label": "Residue Drill 1",
            "group_name": "Residue Theorem",
            "statement": "Compute $\\operatorname{Res}(1/z^2, 0)$.",
            "solution": "0",
            "drill_tier": "apply",
            "scaffolding": "stripped",
            "concept_id": dep_concept["id"],
        },
    ).json()
    d2 = client.post(
        f"/api/modules/{m2}/drills",
        json={
            "label": "Residue Drill 2",
            "group_name": "Residue Theorem",
            "statement": "Compute $\\operatorname{Res}(e^z/z^2, 0)$.",
            "solution": "1",
            "drill_tier": "derive",
            "scaffolding": "stripped",
            "concept_id": dep_concept["id"],
        },
    ).json()
    d3 = client.post(
        f"/api/modules/{m2}/drills",
        json={
            "label": "Residue Drill 3",
            "group_name": "Residue Theorem",
            "statement": "Compute $\\operatorname{Res}(\\sin(z)/z^2, 0)$.",
            "solution": "1",
            "drill_tier": "recall",
            "scaffolding": "standard",
            "concept_id": dep_concept["id"],
        },
    ).json()
    return {
        "course_id": cid,
        "m1": m1,
        "m2": m2,
        "s1": s1,
        "s2": s2,
        "pre_concept": pre_concept,
        "dep_concept": dep_concept,
        "drills": [d1, d2, d3],
    }


def test_review_task_auto_creation_dedup_escalation_and_upstream_prereq(client):
    env = _seed_complex_course(client)
    cid, m2, s2 = env["course_id"], env["m2"], env["s2"]
    pre_id = env["pre_concept"]["id"]
    dep_id = env["dep_concept"]["id"]
    d1, d2, _ = env["drills"]

    # Session 1: first low-confidence miss -> does NOT create a review task yet
    sess1 = client.post(
        f"/api/modules/{m2}/sessions",
        json={"quota": 2, "mode": "cold_start_sparring"},
    ).json()["id"]
    r1 = client.put(
        f"/api/sessions/{sess1}/items/{d1['id']}",
        json={
            "result": "Incorrect",
            "confidence_pre": 2,
            "error_tag": "theorem_condition_missed",
            "mistake_note": "Forgot pole order check once",
        },
    ).json()
    assert r1["review_task_id"] is None
    assert client.get(f"/api/courses/{cid}/review-tasks").json() == []

    # Second miss on same concept -> triggers P1 review task with decay_flag=1 & upstream prereq
    r2 = client.put(
        f"/api/sessions/{sess1}/items/{d2['id']}",
        json={
            "result": "Incorrect",
            "confidence_pre": 2,
            "error_tag": "theorem_condition_missed",
            "mistake_note": "Second miss on pole order condition",
        },
    ).json()
    assert r2["review_task_id"] is not None
    assert r2["concept"]["decay_flag"] is True

    tasks = client.get(f"/api/courses/{cid}/review-tasks", params={"module_id": m2}).json()
    assert len(tasks) == 1
    task = tasks[0]
    assert task["id"] == r2["review_task_id"]
    assert task["severity"] == "P1"
    assert task["status"] == "open"
    assert task["concept_id"] == dep_id
    assert task["guide_section_id"] == s2
    assert task["error_bank_entry_id"] == r2["error_bank_entry_id"]
    assert task["prerequisite_concept_id"] == pre_id
    assert task["prerequisite_concept_title"] == "Laurent Series"
    assert task["source_session_id"] == sess1

    # Finish session 1, then log a P0 high-confidence miss with SAME error_tag -> must deduplicate & escalate to P0
    client.post(f"/api/sessions/{sess1}/finish", json={"outcome": "Needs relearning"})
    sess2 = client.post(
        f"/api/modules/{m2}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring"},
    ).json()["id"]
    items2 = client.get(f"/api/sessions/{sess2}").json()["items"]
    r3 = client.put(
        f"/api/sessions/{sess2}/items/{items2[0]['question_id']}",
        json={
            "result": "Incorrect",
            "confidence_pre": 5,
            "error_tag": "theorem_condition_missed",
            "mistake_note": "High-confidence miss on double pole residue",
        },
    ).json()
    assert r3["calibration_verdict"] == "high_confidence_miss"
    assert r3["review_task_id"] == task["id"]  # deduplicated!

    tasks_after = client.get(f"/api/courses/{cid}/review-tasks").json()
    assert len(tasks_after) == 1
    assert tasks_after[0]["severity"] == "P0"  # escalated from P1 -> P0
    assert tasks_after[0]["reason"] == "High-confidence miss on double pole residue"
    assert tasks_after[0]["error_bank_entry_id"] == r3["error_bank_entry_id"]


def test_start_verify_fail_keeps_open_and_pass_auto_closes_remediates_clears_decay(client):
    env = _seed_complex_course(client)
    cid, m2 = env["course_id"], env["m2"]
    dep_id = env["dep_concept"]["id"]
    d1 = env["drills"][0]

    # Create P0 review task via high-confidence miss
    s_init = client.post(
        f"/api/modules/{m2}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring"},
    ).json()["id"]
    item0 = client.get(f"/api/sessions/{s_init}").json()["items"][0]
    res = client.put(
        f"/api/sessions/{s_init}/items/{item0['question_id']}",
        json={
            "result": "Incorrect",
            "confidence_pre": 5,
            "error_tag": "setup_blindness",
            "mistake_note": "Missed Laurent coefficient index",
        },
    ).json()
    task_id = res["review_task_id"]
    eb_id = res["error_bank_entry_id"]
    assert task_id is not None
    assert eb_id is not None
    client.post(f"/api/sessions/{s_init}/finish", json={"outcome": "Needs relearning"})

    # 1. Start verification drill (should pick 2 focused drills on this concept)
    v_fail = client.post(f"/api/review-tasks/{task_id}/start-verify")
    assert v_fail.status_code == 200
    vf_body = v_fail.json()
    assert vf_body["verify_review_task_id"] == task_id
    assert vf_body["item_count"] == 2
    vf_sid = vf_body["id"]

    vf_sess = client.get(f"/api/sessions/{vf_sid}").json()
    assert vf_sess["verify_review_task_id"] == task_id
    assert len(vf_sess["items"]) == 2

    # Fail one item in the verify drill -> task must stay OPEN, reason updated, no duplicate created
    client.put(
        f"/api/sessions/{vf_sid}/items/{vf_sess['items'][0]['question_id']}",
        json={"result": "Independent", "confidence_pre": 4},
    )
    client.put(
        f"/api/sessions/{vf_sid}/items/{vf_sess['items'][1]['question_id']}",
        json={"result": "Incorrect", "confidence_pre": 3, "error_tag": "algebraic_slip"},
    )
    finish_fail = client.post(
        f"/api/sessions/{vf_sid}/finish", json={"outcome": "Needs more review"}
    ).json()
    assert finish_fail["verification"]["passed"] is False
    assert finish_fail["verification"]["status"] == "open"
    assert finish_fail["summary"]["verification"]["passed"] is False

    tasks_mid = client.get(f"/api/courses/{cid}/review-tasks").json()
    assert len(tasks_mid) == 1
    assert tasks_mid[0]["status"] == "open"
    assert "Re-verify drill did not pass" in tasks_mid[0]["reason"]
    assert tasks_mid[0]["verify_session_id"] == vf_sid

    # Concept decay_flag is still True and Error Bank entry is still open
    concepts_mid = client.get(f"/api/courses/{cid}/concepts", params={"module_id": m2}).json()
    dep_mid = next(c for c in concepts_mid if c["id"] == dep_id)
    assert dep_mid["decay_flag"] is True
    eb_mid = client.get(f"/api/courses/{cid}/error-bank", params={"status": "all"}).json()
    linked_eb_mid = next(e for e in eb_mid if e["id"] == eb_id)
    assert linked_eb_mid["status"] == "open"
    assert linked_eb_mid["review_task_id"] == task_id
    assert linked_eb_mid["review_task_status"] == "open"

    # 2. Start a second verification drill and PASS both items -> auto-closes task, remediates EB, clears decay!
    v_pass = client.post(f"/api/review-tasks/{task_id}/start-verify").json()
    vp_sid = v_pass["id"]
    vp_sess = client.get(f"/api/sessions/{vp_sid}").json()
    for it in vp_sess["items"]:
        client.put(
            f"/api/sessions/{vp_sid}/items/{it['question_id']}",
            json={"result": "Independent", "confidence_pre": 4, "rubric_score": 95},
        )
    finish_pass = client.post(
        f"/api/sessions/{vp_sid}/finish", json={"outcome": "Reviewed"}
    ).json()
    assert finish_pass["verification"]["passed"] is True
    assert finish_pass["verification"]["status"] == "verified"
    assert "verified & closed" in finish_pass["verification"]["message"].lower()

    tasks_done = client.get(f"/api/courses/{cid}/review-tasks").json()
    assert len(tasks_done) == 1
    assert tasks_done[0]["status"] == "verified"
    assert tasks_done[0]["resolved_at"] is not None
    assert tasks_done[0]["verify_session_id"] == vp_sid

    eb_done = client.get(f"/api/courses/{cid}/error-bank", params={"status": "all"}).json()
    linked_eb_done = next(e for e in eb_done if e["id"] == eb_id)
    assert linked_eb_done["status"] == "remediated"
    assert linked_eb_done["review_task_status"] == "verified"

    concepts_done = client.get(f"/api/courses/{cid}/concepts", params={"module_id": m2}).json()
    dep_done = next(c for c in concepts_done if c["id"] == dep_id)
    assert dep_done["decay_flag"] is False

    # Starting verify on an already-verified task is rejected with 400
    retry_closed = client.post(f"/api/review-tasks/{task_id}/start-verify")
    assert retry_closed.status_code == 400


def test_manual_dismiss_reopen_rejects_manual_verified_and_exposes_counts(client):
    env = _seed_complex_course(client)
    cid, m2 = env["course_id"], env["m2"]

    # Log a P0 miss to create an open review task
    sid = client.post(
        f"/api/modules/{m2}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring"},
    ).json()["id"]
    qid = client.get(f"/api/sessions/{sid}").json()["items"][0]["question_id"]
    task_id = client.put(
        f"/api/sessions/{sid}/items/{qid}",
        json={
            "result": "Incorrect",
            "confidence_pre": 5,
            "error_tag": "concept_confusion",
            "mistake_note": "Confused removable singularity with simple pole",
        },
    ).json()["review_task_id"]
    client.post(f"/api/sessions/{sid}/finish", json={"outcome": "Needs relearning"})

    # Check counts everywhere: /courses, /courses/{cid}/modules, /modules/{mid}, /courses/{cid}/dojo, command-center
    courses = client.get("/api/courses").json()
    c_row = next(c for c in courses if c["id"] == cid)
    assert c_row["open_review_task_count"] == 1
    assert c_row["open_p0_review_task_count"] == 1

    mods = client.get(f"/api/courses/{cid}/modules").json()
    m2_row = next(m for m in mods if m["id"] == m2)
    assert m2_row["open_review_task_count"] == 1
    assert m2_row["open_p0_review_task_count"] == 1

    detail = client.get(f"/api/modules/{m2}").json()
    assert detail["open_review_task_count"] == 1
    assert detail["open_p0_review_task_count"] == 1
    assert len(detail["review_tasks"]) == 1
    assert detail["review_tasks"][0]["id"] == task_id

    dojo_mods = client.get(f"/api/courses/{cid}/dojo").json()
    dm2 = next(m for m in dojo_mods if m["id"] == m2)
    assert dm2["open_review_task_count"] == 1
    assert dm2["open_p0_review_task_count"] == 1

    cc = client.get("/api/dashboard/command-center").json()
    assert cc["fix_in_course"]["open_count"] == 1
    assert cc["fix_in_course"]["open_p0_count"] == 1
    assert cc["fix_in_course"]["tasks"][0]["id"] == task_id
    assert cc["test_in_dojo"]["artifacts_ready_count"] >= 1
    pipe_m2 = next(m for m in cc["dojo_gate_pipeline"]["modules"] if m["module_id"] == m2)
    assert pipe_m2["open_review_task_count"] == 1
    assert pipe_m2["open_p0_review_task_count"] == 1

    # Direct manual PATCH to 'verified' MUST be rejected with 400
    bad_patch = client.patch(f"/api/review-tasks/{task_id}", json={"status": "verified"})
    assert bad_patch.status_code == 400

    # Manual dismiss works and drops open counts to 0
    dismissed = client.patch(f"/api/review-tasks/{task_id}", json={"status": "dismissed"})
    assert dismissed.status_code == 200
    assert dismissed.json()["status"] == "dismissed"
    assert dismissed.json()["resolved_at"] is not None

    c_after = next(c for c in client.get("/api/courses").json() if c["id"] == cid)
    assert c_after["open_review_task_count"] == 0
    assert c_after["open_p0_review_task_count"] == 0

    # Manual reopen restores status='open' and counts=1
    reopened = client.patch(f"/api/review-tasks/{task_id}", json={"status": "open"})
    assert reopened.status_code == 200
    assert reopened.json()["status"] == "open"
    assert reopened.json()["resolved_at"] is None

    c_reopened = next(c for c in client.get("/api/courses").json() if c["id"] == cid)
    assert c_reopened["open_review_task_count"] == 1


def test_interleaved_session_supports_exam_and_customize_filters(client):
    env = _seed_complex_course(client)
    cid = env["course_id"]
    dep_id = env["dep_concept"]["id"]

    res = client.post(
        f"/api/courses/{cid}/dojo/interleaved-sessions",
        json={
            "quota": 5,
            "mode": "cold_start_sparring",
            "strategy": "Exam",
            "concept_ids": [dep_id],
            "tiers": ["derive"],
            "scaffolding": "stripped",
            "hide_module_cues": True,
        },
    )
    assert res.status_code == 200
    sid = res.json()["id"]
    sess = client.get(f"/api/sessions/{sid}").json()
    assert sess["strategy"] == "Exam"
    assert sess["sparring_persona"] == "exam_grader"
    assert len(sess["items"]) == 1
    assert sess["items"][0]["drill_tier"] == "derive"
    assert sess["items"][0]["scaffolding"] == "stripped"
