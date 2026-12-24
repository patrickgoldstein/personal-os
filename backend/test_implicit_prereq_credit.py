"""Tests for Feature 2: Implicit Fractional Prerequisite Credit (FSRS DAG)."""
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

import app
import db as db_store
import dojo_service
import fsrs


def _make_client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "implicit_credit.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    db_store.init_db(db_file)
    return TestClient(app.app)


def test_apply_implicit_credit_attenuation_preserves_difficulty_lapses_and_never_shrinks_next_review():
    t0 = datetime(2026, 12, 1, 12, 0, 0, tzinfo=timezone.utc)
    # Start from a reviewed card 3 days after its last review
    base_state, _, _ = fsrs.review(fsrs.FSRSState(), rating=3, now=t0)
    t_now = t0 + timedelta(days=3)
    good_state, _, _ = fsrs.review(base_state, rating=3, now=t_now)

    d1 = fsrs.apply_implicit_credit(base_state, weight=0.35, now=t_now)
    d2 = fsrs.apply_implicit_credit(base_state, weight=0.15, now=t_now)
    d3 = fsrs.apply_implicit_credit(base_state, weight=0.07, now=t_now)

    # Strictly attenuated fractional stability growth: s_old < d3 < d2 < d1 < s_good
    assert base_state.stability < d3.stability < d2.stability < d1.stability < good_state.stability

    # Preserves difficulty, lapses, and reps
    for updated in (d1, d2, d3):
        assert updated.difficulty == base_state.difficulty
        assert updated.lapses == base_state.lapses
        assert updated.reps == base_state.reps
        assert updated.state == "review"
        assert updated.last_review == fsrs.format_iso(t_now)

    # Next review strictly advances with higher weight
    assert fsrs.parse_iso(d3.next_review) < fsrs.parse_iso(d2.next_review) < fsrs.parse_iso(d1.next_review)

    # Never pulls next_review earlier than an already far-future next_review
    far_future = fsrs.format_iso(t_now + timedelta(days=90))
    far_card = fsrs.FSRSState(
        stability=base_state.stability,
        difficulty=6.25,
        reps=4,
        lapses=2,
        state="review",
        last_review=base_state.last_review,
        next_review=far_future,
    )
    far_updated = fsrs.apply_implicit_credit(far_card, weight=0.35, now=t_now)
    assert far_updated.next_review == far_future
    assert far_updated.difficulty == 6.25
    assert far_updated.lapses == 2
    assert far_updated.stability >= far_card.stability

    # Zero weight is a no-op
    assert fsrs.apply_implicit_credit(base_state, weight=0.0, now=t_now) == base_state

    # Works cleanly on unseen ("new") cards too
    unseen = fsrs.FSRSState()
    unseen_credited = fsrs.apply_implicit_credit(unseen, weight=0.35, now=t_now)
    assert unseen_credited.stability > 0.0
    assert unseen_credited.state == "review"
    assert unseen_credited.difficulty == unseen.difficulty
    assert unseen_credited.lapses == 0
    assert fsrs.parse_iso(unseen_credited.next_review) > t_now


def test_depth_attenuation_depth_cap_and_api_summary_payload(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    course = client.post("/api/courses", json={"name": "Complex Analysis"}).json()["id"]
    mod = client.post(f"/api/courses/{course}/modules", json={"name": "Module 1"}).json()["id"]

    # Create 5-node linear chain: C0 -> C1 -> C2 -> C3 -> C4
    titles = [
        "Depth 4 Root",
        "Depth 3 Arithmetic",
        "Depth 2 Complex Modulus",
        "Depth 1 Ratio Test",
        "Target Laurent Series",
    ]
    cids = []
    for title in titles:
        cid = client.post(
            f"/api/courses/{course}/concepts",
            json={"title": title, "module_id": mod},
        ).json()["id"]
        cids.append(cid)

    for i in range(4):
        r = client.post(
            f"/api/courses/{course}/concept-edges",
            json={"prerequisite_concept_id": cids[i], "dependent_concept_id": cids[i + 1]},
        )
        assert r.status_code == 200

    # Give all 5 concepts identical baseline FSRS state (reviewed 2 days ago)
    t_past = fsrs.utc_now() - timedelta(days=2)
    t_next_old = t_past + timedelta(days=3)
    with db_store.connect(app.DB) as c:
        for cid in cids:
            c.execute(
                """UPDATE concept_node
                SET fsrs_stability=3.0, fsrs_difficulty=5.2, fsrs_reps=2, fsrs_lapses=1,
                    fsrs_state='review', fsrs_last_review=?, fsrs_next_review=?
                WHERE id=?""",
                (fsrs.format_iso(t_past), fsrs.format_iso(t_next_old), cid),
            )

    # Create a drill on target concept C4
    q_id = client.post(
        f"/api/modules/{mod}/drills",
        json={
            "label": "Laurent Drill 1",
            "group_name": "Target Laurent Series",
            "statement": "Find the Laurent expansion on the annulus.",
            "solution": "Expand via geometric series.",
            "concept_id": cids[4],
        },
    ).json()["id"]

    sess_id = client.post(
        f"/api/modules/{mod}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring", "concept_ids": [cids[4]]},
    ).json()["id"]

    # Pass C4 with calibrated_mastery
    grade = client.put(
        f"/api/sessions/{sess_id}/items/{q_id}",
        json={"result": "Independent", "confidence_pre": 4, "rubric_score": 90},
    )
    assert grade.status_code == 200
    payload = grade.json()

    refreshed = payload["refreshed_prerequisites"]
    assert [r["concept_id"] for r in refreshed] == [cids[3], cids[2], cids[1]]
    assert [r["depth"] for r in refreshed] == [1, 2, 3]
    assert [r["weight"] for r in refreshed] == [0.35, 0.15, 0.07]
    assert refreshed[0]["days_added"] > refreshed[1]["days_added"] > refreshed[2]["days_added"] > 0

    for entry in refreshed:
        assert set(entry.keys()) == {
            "concept_id",
            "title",
            "depth",
            "weight",
            "old_next_review",
            "new_next_review",
            "days_added",
        }
        assert fsrs.parse_iso(entry["new_next_review"]) > fsrs.parse_iso(entry["old_next_review"])

    # Verify DB state: C0 (depth 4) untouched; C1..C3 refreshed with preserved difficulty & lapses
    concepts = {cn["id"]: cn for cn in client.get(f"/api/courses/{course}/concepts").json()}
    assert concepts[cids[0]]["stability"] == 3.0
    assert concepts[cids[0]]["last_implicit_refresh"] is None
    assert concepts[cids[0]]["implicit_credit_count"] == 0

    assert concepts[cids[3]]["stability"] > concepts[cids[2]]["stability"] > concepts[cids[1]]["stability"] > 3.0
    for idx in (1, 2, 3):
        assert concepts[cids[idx]]["difficulty"] == 5.2
        assert concepts[cids[idx]]["lapses"] == 1
        assert concepts[cids[idx]]["last_implicit_refresh"] is not None
        assert concepts[cids[idx]]["implicit_credit_count"] == 1

    # Verify session summary aggregates refreshed_prerequisites cleanly
    sess = client.get(f"/api/sessions/{sess_id}").json()
    summary_refreshed = sess["summary"]["refreshed_prerequisites"]
    assert [r["concept_id"] for r in summary_refreshed] == [cids[3], cids[2], cids[1]]
    assert summary_refreshed[0]["title"] == "Depth 1 Ratio Test"


def test_diamond_deduplication_uses_max_weight_and_never_double_counts(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    course = client.post("/api/courses", json={"name": "Diamond DAG Course"}).json()["id"]
    mod = client.post(f"/api/courses/{course}/modules", json={"name": "Module 1"}).json()["id"]

    # Diamond + shortcut:
    # A -> B -> D
    # A -> C -> D
    # A -> D (direct depth 1 edge!)
    a = client.post(f"/api/courses/{course}/concepts", json={"title": "Base A", "module_id": mod}).json()["id"]
    b = client.post(f"/api/courses/{course}/concepts", json={"title": "Mid B", "module_id": mod}).json()["id"]
    c_id = client.post(f"/api/courses/{course}/concepts", json={"title": "Mid C", "module_id": mod}).json()["id"]
    d = client.post(f"/api/courses/{course}/concepts", json={"title": "Top D", "module_id": mod}).json()["id"]

    for pre, dep in [(a, b), (a, c_id), (b, d), (c_id, d), (a, d)]:
        assert client.post(
            f"/api/courses/{course}/concept-edges",
            json={"prerequisite_concept_id": pre, "dependent_concept_id": dep},
        ).status_code == 200

    q_id = client.post(
        f"/api/modules/{mod}/drills",
        json={
            "label": "Top D Drill",
            "group_name": "Top D",
            "statement": "Solve D.",
            "concept_id": d,
        },
    ).json()["id"]
    sess_id = client.post(
        f"/api/modules/{mod}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring", "concept_ids": [d]},
    ).json()["id"]

    res = client.put(
        f"/api/sessions/{sess_id}/items/{q_id}",
        json={"result": "Independent"},
    ).json()
    refreshed = res["refreshed_prerequisites"]
    refreshed_ids = [r["concept_id"] for r in refreshed]

    # Each prerequisite appears exactly once
    assert len(refreshed_ids) == len(set(refreshed_ids)) == 3
    by_id = {r["concept_id"]: r for r in refreshed}
    # Base A reachable at depth 1 (direct) AND depth 2 (via B, C) -> gets depth 1 (weight 0.35), NOT double-counted
    assert by_id[a]["depth"] == 1
    assert by_id[a]["weight"] == 0.35

    concepts = {cn["id"]: cn for cn in client.get(f"/api/courses/{course}/concepts").json()}
    assert concepts[a]["implicit_credit_count"] == 1
    assert concepts[b]["implicit_credit_count"] == 1
    assert concepts[c_id]["implicit_credit_count"] == 1


def test_cycle_safety_in_concept_edge_bfs(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    course = client.post("/api/courses", json={"name": "Cycle Safety Course"}).json()["id"]
    mod = client.post(f"/api/courses/{course}/modules", json={"name": "Module 1"}).json()["id"]

    x = client.post(f"/api/courses/{course}/concepts", json={"title": "Concept X", "module_id": mod}).json()["id"]
    y = client.post(f"/api/courses/{course}/concepts", json={"title": "Concept Y", "module_id": mod}).json()["id"]
    z = client.post(f"/api/courses/{course}/concepts", json={"title": "Concept Z", "module_id": mod}).json()["id"]

    # Force a cycle directly in SQLite (bypassing API cycle validation) to test defensive BFS safety:
    # X -> Y -> Z -> X
    with db_store.connect(app.DB) as c:
        c.execute(
            "INSERT INTO concept_edge(course_id, prerequisite_concept_id, dependent_concept_id) VALUES(?,?,?)",
            (course, x, y),
        )
        c.execute(
            "INSERT INTO concept_edge(course_id, prerequisite_concept_id, dependent_concept_id) VALUES(?,?,?)",
            (course, y, z),
        )
        c.execute(
            "INSERT INTO concept_edge(course_id, prerequisite_concept_id, dependent_concept_id) VALUES(?,?,?)",
            (course, z, x),
        )
        refreshed = dojo_service.award_implicit_prerequisite_credit(
            c,
            course_id=course,
            concept_id=z,
            now=datetime(2026, 12, 16, 12, 0, 0, tzinfo=timezone.utc),
        )

    # Terminates cleanly; Z itself is never refreshed, Y gets depth 1, X gets depth 2
    assert [(r["concept_id"], r["depth"]) for r in refreshed] == [(y, 1), (x, 2)]


def test_skips_decayed_and_open_p0_prerequisites_and_respects_passing_gate(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    course = client.post("/api/courses", json={"name": "Guardrails Course"}).json()["id"]
    mod = client.post(f"/api/courses/{course}/modules", json={"name": "Module 1"}).json()["id"]

    healthy = client.post(f"/api/courses/{course}/concepts", json={"title": "Healthy Prereq", "module_id": mod}).json()["id"]
    decayed = client.post(f"/api/courses/{course}/concepts", json={"title": "Decayed Prereq", "module_id": mod}).json()["id"]
    p0_open = client.post(f"/api/courses/{course}/concepts", json={"title": "Open P0 Prereq", "module_id": mod}).json()["id"]
    p0_fixed = client.post(f"/api/courses/{course}/concepts", json={"title": "Remediated P0 Prereq", "module_id": mod}).json()["id"]
    target = client.post(f"/api/courses/{course}/concepts", json={"title": "Advanced Target", "module_id": mod}).json()["id"]

    for pre in (healthy, decayed, p0_open, p0_fixed):
        assert client.post(
            f"/api/courses/{course}/concept-edges",
            json={"prerequisite_concept_id": pre, "dependent_concept_id": target},
        ).status_code == 200

    with db_store.connect(app.DB) as c:
        c.execute("UPDATE concept_node SET decay_flag=1 WHERE id=?", (decayed,))
        c.execute(
            """INSERT INTO error_bank_entry(course_id, module_id, concept_id, severity, error_tag, summary, status)
            VALUES(?,?,?,'P0','concept_confusion','Active P0 miss','open')""",
            (course, mod, p0_open),
        )
        c.execute(
            """INSERT INTO error_bank_entry(course_id, module_id, concept_id, severity, error_tag, summary, status)
            VALUES(?,?,?,'P0','concept_confusion','Old remediated P0','remediated')""",
            (course, mod, p0_fixed),
        )

    q_id = client.post(
        f"/api/modules/{mod}/drills",
        json={
            "label": "Advanced Drill",
            "group_name": "Advanced Target",
            "statement": "Prove the advanced theorem.",
            "concept_id": target,
        },
    ).json()["id"]

    # 1. Failing / high_confidence_miss attempt must NOT award any implicit credit
    sess_fail = client.post(
        f"/api/modules/{mod}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring", "concept_ids": [target]},
    ).json()["id"]
    hcm_res = client.put(
        f"/api/sessions/{sess_fail}/items/{q_id}",
        json={"result": "Incorrect", "confidence_pre": 5, "rubric_score": 25},
    ).json()
    assert hcm_res["calibration_verdict"] == "high_confidence_miss"
    assert hcm_res["refreshed_prerequisites"] == []

    # 2. Assisted with rubric_score < 80 must NOT award credit
    sess_assisted = client.post(
        f"/api/modules/{mod}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring", "concept_ids": [target], "replace_active": True},
    ).json()["id"]
    assisted_res = client.put(
        f"/api/sessions/{sess_assisted}/items/{q_id}",
        json={"result": "Assisted", "confidence_pre": 2, "rubric_score": 65},
    ).json()
    assert assisted_res["refreshed_prerequisites"] == []

    # 3. Underconfident pass / rubric_score >= 80 DOES award credit, skipping decayed & open P0
    sess_pass = client.post(
        f"/api/modules/{mod}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring", "concept_ids": [target], "replace_active": True},
    ).json()["id"]
    pass_res = client.put(
        f"/api/sessions/{sess_pass}/items/{q_id}",
        json={"result": "Assisted", "confidence_pre": 2, "rubric_score": 85},
    ).json()
    assert pass_res["calibration_verdict"] == "underconfident_pass"
    refreshed_ids = {r["concept_id"] for r in pass_res["refreshed_prerequisites"]}
    assert refreshed_ids == {healthy, p0_fixed}
    assert decayed not in refreshed_ids
    assert p0_open not in refreshed_ids

    concepts = {cn["id"]: cn for cn in client.get(f"/api/courses/{course}/concepts").json()}
    assert concepts[decayed]["implicit_credit_count"] == 0
    assert concepts[decayed]["next_review"] is None
    assert concepts[p0_open]["implicit_credit_count"] == 0
    assert concepts[p0_open]["next_review"] is None
    assert concepts[healthy]["implicit_credit_count"] == 1
    assert concepts[p0_fixed]["implicit_credit_count"] == 1
