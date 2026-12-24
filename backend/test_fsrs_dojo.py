"""Slice 3 tests: FSRS scheduler, calibration rubric, concept DAG, Error Bank, dojo_gate, dual-mode Dojo, SymPy check, and interleaved sessions."""
from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient

import app
import fsrs


def test_fsrs_math_calibration_and_high_confidence_miss_reset():
    t0 = datetime(2026, 12, 1, 12, 0, 0, tzinfo=timezone.utc)
    initial = fsrs.FSRSState()

    # First Good review
    s1, interval1, r0 = fsrs.review(initial, rating=3, now=t0)
    assert r0 == 0.0
    assert s1.reps == 1
    assert s1.lapses == 0
    assert s1.state == "review"
    assert s1.stability > 1.0
    assert 1.0 <= s1.difficulty <= 10.0
    assert interval1 >= 1.0

    # Retrievability decays monotonically with elapsed time and ~0.9 at t = S
    r_at_0 = fsrs.retrievability(s1.stability, s1.last_review, now=t0)
    r_at_s = fsrs.retrievability(s1.stability, s1.last_review, now=t0 + timedelta(days=s1.stability))
    r_later = fsrs.retrievability(s1.stability, s1.last_review, now=t0 + timedelta(days=s1.stability * 3))
    assert r_at_0 == 1.0
    assert 0.89 <= r_at_s <= 0.91
    assert r_later < r_at_s

    # Spaced Good review expands stability significantly
    t1 = t0 + timedelta(days=interval1)
    s2, interval2, r_before = fsrs.review(s1, rating=3, now=t1)
    assert s2.stability > s1.stability
    assert interval2 > interval1
    assert 0.85 <= r_before <= 0.95

    # High-confidence miss resets interval to <= 24 hours and sets relearning
    t2 = t1 + timedelta(days=2)
    s_hcm, interval_hcm, _ = fsrs.review(s2, rating=1, now=t2, high_confidence_miss=True)
    assert s_hcm.state == "relearning"
    assert s_hcm.stability <= 1.0
    assert interval_hcm <= 1.0
    assert s_hcm.lapses == 1
    next_dt = fsrs.parse_iso(s_hcm.next_review)
    assert next_dt is not None and (next_dt - t2) <= timedelta(hours=24)

    # Calibration verdict matrix
    assert fsrs.compute_calibration_verdict(5, "Incorrect") == "high_confidence_miss"
    assert fsrs.compute_calibration_verdict(4, "Assisted", rubric_score=65) == "high_confidence_miss"
    assert fsrs.compute_calibration_verdict(1, "Independent") == "underconfident_pass"
    assert fsrs.compute_calibration_verdict(2, "Independent", rubric_score=85) == "underconfident_pass"
    assert fsrs.compute_calibration_verdict(4, "Independent", rubric_score=92) == "calibrated_mastery"
    assert fsrs.compute_calibration_verdict(3, "Independent") == "calibrated_mastery"
    assert fsrs.compute_calibration_verdict(3, "Incorrect") == "calibrated_gap"
    assert fsrs.compute_calibration_verdict(2, "Assisted", rubric_score=65) == "calibrated_gap"
    assert fsrs.compute_calibration_verdict(5, "Skipped") is None


def test_high_confidence_miss_error_bank_underconfident_and_mastery_cap(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "calibration.sqlite")
    app.init_db()
    c = TestClient(app.app)

    cid = c.post("/api/courses", json={"name": "Applied Math"}).json()["id"]
    mid = c.post(f"/api/courses/{cid}/modules", json={"name": "Module 1"}).json()["id"]
    sec_id = c.post(f"/api/modules/{mid}/sections", json={"name": "Eigenvalues"}).json()["id"]
    c.put(f"/api/sections/{sec_id}", json={"guide": "# Eigenvalues\n\nDefinition and characteristic polynomial."})

    # Standard drill and stripped drill on the same concept
    std_drill = c.post(
        f"/api/modules/{mid}/drills",
        json={
            "label": "Standard Drill 1",
            "group_name": "Eigenvalues",
            "statement": "Compute eigenvalues of A.",
            "solution": "Solve det(A - lambda I) = 0",
            "drill_tier": "apply",
            "scaffolding": "standard",
        },
    ).json()
    stripped_drill = c.post(
        f"/api/modules/{mid}/drills",
        json={
            "label": "Cold-Start Stripped 1",
            "group_name": "Eigenvalues",
            "statement": "Determine long-term stability of x' = Ax.",
            "solution": "Check eigenvalue real parts.",
            "drill_tier": "derive",
            "scaffolding": "stripped",
        },
    ).json()
    concept_id = std_drill["concept_id"]
    assert concept_id == stripped_drill["concept_id"]

    # 1. Start sparring session and trigger a high-confidence miss
    sid = c.post(
        f"/api/modules/{mid}/sessions",
        json={"quota": 2, "mode": "cold_start_sparring"},
    ).json()["id"]
    res_hcm = c.put(
        f"/api/sessions/{sid}/items/{std_drill['id']}",
        json={
            "result": "Incorrect",
            "confidence_pre": 5,
            "duration_seconds": 95,
            "error_tag": "theorem_condition_missed",
            "mistake_note": "Assumed symmetric matrix without checking A = A^T",
        },
    ).json()
    assert res_hcm["calibration_verdict"] == "high_confidence_miss"
    assert res_hcm["fsrs"]["interval_days"] <= 1.0
    assert res_hcm["fsrs"]["decay_flag"] is True
    assert res_hcm["concept"]["decay_flag"] is True
    assert res_hcm["concept"]["calibration_bias"] > 0
    assert res_hcm["error_bank_entry_id"] is not None

    # Verify P0 Error Bank entry linked to concept & guide section
    eb = c.get(f"/api/courses/{cid}/error-bank?status=open&severity=P0").json()
    assert len(eb) == 1
    assert eb[0]["concept_id"] == concept_id
    assert eb[0]["guide_section_id"] == sec_id
    assert eb[0]["error_tag"] == "theorem_condition_missed"
    assert eb[0]["calibration_verdict"] == "high_confidence_miss"

    # 2. Underconfident pass on stripped drill -> does not penalize mastery, flags fluency_followup
    res_ucp = c.put(
        f"/api/sessions/{sid}/items/{stripped_drill['id']}",
        json={"result": "Independent", "confidence_pre": 1, "duration_seconds": 60, "hints_used": 0},
    ).json()
    assert res_ucp["calibration_verdict"] == "underconfident_pass"
    assert res_ucp["concept"]["fluency_followup"] is True
    assert res_ucp["concept"]["stripped_passed"] is True
    assert res_ucp["concept"]["mastery_score"] >= 1.0

    # 3. Verify mastery cap at 3 on a separate concept without stripped pass
    std_only = c.post(
        f"/api/modules/{mid}/drills",
        json={
            "label": "SVD Standard",
            "group_name": "SVD",
            "statement": "Compute singular values",
            "solution": "sqrt(eigenvalues of A^T A)",
            "drill_tier": "apply",
            "scaffolding": "standard",
        },
    ).json()
    svd_cid = std_only["concept_id"]
    for _ in range(5):
        s_loop = c.post(
            f"/api/modules/{mid}/sessions",
            json={"quota": 1, "mode": "cold_start_sparring", "concept_ids": [svd_cid], "replace_active": True},
        ).json()["id"]
        out = c.put(
            f"/api/sessions/{s_loop}/items/{std_only['id']}",
            json={"result": "Independent", "confidence_pre": 4, "rubric_score": 95},
        ).json()
    assert out["concept"]["mastery_score"] == 3.0
    assert out["concept"]["stripped_passed"] is False


def test_concept_graph_crud_cycles_yaml_diagnosis_and_dojo_gate(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "graph.sqlite")
    app.init_db()
    c = TestClient(app.app)

    cid = c.post("/api/courses", json={"name": "Linear Algebra"}).json()["id"]
    m1 = c.post(f"/api/courses/{cid}/modules", json={"name": "Module 1"}).json()["id"]
    m2 = c.post(f"/api/courses/{cid}/modules", json={"name": "Module 2"}).json()["id"]

    # Empty module gate is 'draft'
    assert c.get(f"/api/modules/{m2}/dojo-gate").json()["gate_status"] == "draft"

    sec1 = c.post(f"/api/modules/{m1}/sections", json={"name": "Vector Spaces"}).json()["id"]
    c.put(f"/api/sections/{sec1}", json={"guide": "# Vector Spaces\n\nBasis and span."})
    sec2 = c.post(f"/api/modules/{m2}/sections", json={"name": "Diagonalization"}).json()["id"]
    c.put(f"/api/sections/{sec2}", json={"guide": "# Diagonalization\n\nEigenbasis."})

    # Concept CRUD
    a = c.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Vector Spaces", "module_id": m1, "guide_section_id": sec1},
    ).json()
    b = c.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Linear Maps", "module_id": m1, "prerequisites": [a["id"]]},
    ).json()
    d = c.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Diagonalization", "module_id": m2, "guide_section_id": sec2, "prerequisites": [b["id"]]},
    ).json()

    # Cycle rejection: self-loop and C -> A cycle
    assert (
        c.post(
            f"/api/courses/{cid}/concept-edges",
            json={"prerequisite_concept_id": a["id"], "dependent_concept_id": a["id"]},
        ).status_code
        == 400
    )
    assert (
        c.post(
            f"/api/courses/{cid}/concept-edges",
            json={"prerequisite_concept_id": d["id"], "dependent_concept_id": a["id"]},
        ).status_code
        == 400
    )

    # Set A as decayed & weak, B stronger, D decayed -> diagnosis on D points to A + sec1
    c.patch(f"/api/concepts/{a['id']}", json={"mastery_score": 1.0, "decay_flag": True})
    c.patch(f"/api/concepts/{b['id']}", json={"mastery_score": 3.5, "decay_flag": False})
    c.patch(f"/api/concepts/{d['id']}", json={"mastery_score": 2.0, "decay_flag": True})

    diag = c.get(f"/api/concepts/{d['id']}/diagnosis").json()
    assert diag["weakest_prerequisite"]["id"] == a["id"]
    assert diag["recommended_guide_section_id"] == sec1
    assert len(diag["upstream_prerequisites"]) == 2

    # YAML import test (matching concept-graph.yaml structure)
    yaml_graph = """
course_id: "linear-algebra"
concepts:
  - id: "la.orthogonality"
    title: "Orthogonality"
    prerequisites:
      - "vector-spaces"
  - id: "la.svd"
    title: "Singular Value Decomposition"
    prerequisites:
      - "la.orthogonality"
"""
    imported = c.post(
        f"/api/courses/{cid}/concepts/import",
        json={"content": yaml_graph, "default_module_id": m1},
    )
    assert imported.status_code == 200
    assert imported.json()["created_concepts"] == 2
    assert imported.json()["created_edges"] == 2

    # Cyclic YAML import rejected
    cyclic_yaml = """
concepts:
  - id: "cyc.one"
    title: "Cycle One"
    prerequisites: ["cyc.two"]
  - id: "cyc.two"
    title: "Cycle Two"
    prerequisites: ["cyc.one"]
"""
    assert c.post(f"/api/courses/{cid}/concepts/import", json={"content": cyclic_yaml}).status_code == 400

    # dojo_gate lifecycle on Module 2 (has concept 'd')
    gate_before = c.get(f"/api/modules/{m2}/dojo-gate").json()
    assert gate_before["gate_status"] == "artifacts_ready"
    assert gate_before["checks"]["zero_decay_flags"] is False
    assert gate_before["checks"]["stripped_drill_passed"] is False

    # Add stripped drill on Module 2 linked to concept 'd'
    drill = c.post(
        f"/api/modules/{m2}/drills",
        json={
            "label": "Diag Stripped",
            "group_name": "Diagonalization",
            "statement": "Diagonalize M or explain why not.",
            "solution": "Check geometric vs algebraic multiplicity.",
            "drill_tier": "derive",
            "scaffolding": "stripped",
            "concept_id": d["id"],
        },
    ).json()

    # Log a P0 error bank entry on concept 'd' -> blocks gate
    eb_entry = c.post(
        f"/api/courses/{cid}/error-bank",
        json={
            "module_id": m2,
            "concept_id": d["id"],
            "severity": "P0",
            "error_tag": "setup_blindness",
            "summary": "Missed defective matrix check",
        },
    ).json()
    assert c.get(f"/api/modules/{m2}/dojo-gate").json()["checks"]["zero_open_p0"] is False

    # Remediate the P0 entry and pass the stripped drill twice to reach mastery >= 4 with zero hints
    assert c.patch(f"/api/error-bank/{eb_entry['id']}", json={"status": "remediated"}).status_code == 200
    for _ in range(3):
        s_pass = c.post(
            f"/api/modules/{m2}/sessions",
            json={"quota": 1, "mode": "cold_start_sparring", "replace_active": True},
        ).json()["id"]
        c.put(
            f"/api/sessions/{s_pass}/items/{drill['id']}",
            json={"result": "Independent", "confidence_pre": 4, "rubric_score": 92, "hints_used": 0},
        )
        c.post(f"/api/sessions/{s_pass}/finish", json={"outcome": "Reviewed"})

    gate_after = c.get(f"/api/modules/{m2}/dojo-gate").json()
    assert gate_after["gate_status"] == "dojo_verified"
    assert all(gate_after["checks"].values())

    # Edge & concept deletion
    edges = c.get(f"/api/courses/{cid}/concept-edges").json()
    assert len(edges) >= 2
    assert c.delete(f"/api/courses/{cid}/concept-edges/{edges[0]['id']}").status_code == 200
    assert c.delete(f"/api/concepts/{b['id']}").status_code == 200


def test_dual_mode_isolation_priority_and_seed_consent(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "dual_mode.sqlite")
    app.init_db()
    c = TestClient(app.app)

    cid = c.post("/api/courses", json={"name": "Complex Analysis"}).json()["id"]
    mid = c.post(f"/api/courses/{cid}/modules", json={"name": "Residues"}).json()["id"]

    # Create 2 original HW/Quiz questions
    orig1 = c.post(
        f"/api/modules/{mid}/questions",
        json={
            "source": "Homework",
            "label": "HW 1",
            "group_name": "Laurent Series",
            "statement": "Original HW 1",
            "solution": "Sol 1",
        },
    ).json()["id"]
    orig2 = c.post(
        f"/api/modules/{mid}/questions",
        json={
            "source": "Quiz",
            "label": "Quiz 1",
            "group_name": "Residue Theorem",
            "statement": "Original Quiz 1",
            "solution": "Sol 2",
        },
    ).json()["id"]

    # Create 3 non-original sparring drills on distinct concepts
    d_unverified = c.post(
        f"/api/modules/{mid}/drills",
        json={
            "label": "Drill Unverified",
            "group_name": "Conformal Maps",
            "statement": "Unverified concept drill",
            "drill_tier": "apply",
            "scaffolding": "standard",
        },
    ).json()
    d_overdue = c.post(
        f"/api/modules/{mid}/drills",
        json={
            "label": "Drill Overdue",
            "group_name": "Cauchy Integral",
            "statement": "Overdue FSRS drill",
            "drill_tier": "recall",
            "scaffolding": "standard",
        },
    ).json()
    d_decayed = c.post(
        f"/api/modules/{mid}/drills",
        json={
            "label": "Drill Decayed",
            "group_name": "Branch Cuts",
            "statement": "Decayed P0 drill",
            "drill_tier": "derive",
            "scaffolding": "stripped",
        },
    ).json()

    # Original HW/Quiz Bank mode MUST strictly exclude all non-original drills even with quota=10
    s_orig = c.post(
        f"/api/modules/{mid}/sessions",
        json={"quota": 10, "mode": "original_bank", "replace_active": True},
    ).json()["id"]
    orig_items = c.get(f"/api/sessions/{s_orig}").json()["items"]
    assert {it["question_id"] for it in orig_items} == {orig1, orig2}
    assert all(it["is_original"] == 1 for it in orig_items)

    # Set up Cold-Start FSRS priority states:
    # - d_decayed: decay_flag=1
    # - d_overdue: past fsrs_next_review
    # - d_unverified: mastery_score=0, unseen
    past = fsrs.format_iso(fsrs.utc_now() - timedelta(days=3))
    future = fsrs.format_iso(fsrs.utc_now() + timedelta(days=10))
    with app.db() as conn:
        conn.execute("UPDATE question SET decay_flag=1 WHERE id=?", (d_decayed["id"],))
        conn.execute(
            "UPDATE question SET fsrs_reps=2, fsrs_stability=2.0, fsrs_last_review=?, fsrs_next_review=? WHERE id=?",
            (past, past, d_overdue["id"]),
        )
        # Mark originals as mastered and future-scheduled so priority ordering is clear
        conn.execute(
            "UPDATE question SET fsrs_reps=4, fsrs_stability=15.0, fsrs_last_review=?, fsrs_next_review=? WHERE id IN (?,?)",
            (fsrs.format_iso(fsrs.utc_now()), future, orig1, orig2),
        )
        conn.execute(
            "UPDATE concept_node SET mastery_score=5.0, stripped_passed=1, fsrs_next_review=? WHERE id IN (SELECT concept_id FROM question WHERE id IN (?,?))",
            (future, orig1, orig2),
        )

    s_spar = c.post(
        f"/api/modules/{mid}/sessions",
        json={"quota": 3, "mode": "cold_start_sparring", "replace_active": True},
    ).json()["id"]
    spar_ids = [it["question_id"] for it in c.get(f"/api/sessions/{s_spar}").json()["items"]]
    assert spar_ids[0] == d_decayed["id"]
    assert spar_ids[1] == d_overdue["id"]
    assert spar_ids[2] == d_unverified["id"]

    # Explicit allow_cloud=False still rejected; default allow_cloud=True succeeds on /drills/seed
    assert c.post(f"/api/modules/{mid}/drills/seed", json={"allow_cloud": False}).status_code == 400
    mock_drills = {
        "drills": [
            {
                "label": f"Seeded {i}",
                "group_name": "Residue Theorem",
                "drill_tier": ["recall", "apply", "derive", "debug", "apply", "derive"][i],
                "scaffolding": "stripped" if i >= 4 else "standard",
                "statement": f"Seeded cold-start drill {i}",
                "solution": "Worked steps",
            }
            for i in range(6)
        ],
        "uncertainties": [],
    }
    monkeypatch.setattr(
        app.ai,
        "infer",
        lambda req, ctx: {"text": "{}", "drills": mock_drills, "model": "mock", "usage": {"input_tokens": 50, "output_tokens": 80}},
    )
    seeded = c.post(f"/api/modules/{mid}/drills/seed", json={"count": 6})
    assert seeded.status_code == 200
    assert seeded.json()["count"] == 6
    mod_detail = c.get(f"/api/modules/{mid}").json()
    assert mod_detail["original_count"] == 2
    assert mod_detail["drill_count"] == 9


def test_dojo_sympy_check_and_interleaved_session_hidden_cues_persistence(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "interleaved.sqlite")
    app.init_db()
    c = TestClient(app.app)

    cid = c.post("/api/courses", json={"name": "Calculus"}).json()["id"]
    m1 = c.post(f"/api/courses/{cid}/modules", json={"name": "Module Alpha"}).json()["id"]
    m2 = c.post(f"/api/courses/{cid}/modules", json={"name": "Module Beta"}).json()["id"]

    q1 = c.post(
        f"/api/modules/{m1}/drills",
        json={
            "label": "Alpha Symbolic",
            "group_name": "Derivatives",
            "statement": "Differentiate x^2 + 2*x",
            "solution": "2*x + 2",
            "drill_tier": "apply",
            "scaffolding": "stripped",
            "answer_type": "Expression",
            "expected_answer": "2*x + 2",
        },
    ).json()
    q2 = c.post(
        f"/api/modules/{m2}/drills",
        json={
            "label": "Beta Integral",
            "group_name": "Integration by Parts",
            "statement": "Compute integral of 3/2 from 0 to 2",
            "solution": "3",
            "drill_tier": "apply",
            "scaffolding": "stripped",
            "answer_type": "Exact",
            "expected_answer": "3",
        },
    ).json()

    # Start persisted cross-module interleaved session with hidden cues
    created = c.post(
        f"/api/courses/{cid}/dojo/interleaved-sessions",
        json={"module_ids": [m1, m2], "quota": 2, "mode": "cold_start_sparring", "hide_module_cues": True},
    )
    assert created.status_code == 200
    sid = created.json()["id"]

    # Fetch active interleaved session (simulating full page reload)
    active_resp = c.get(f"/api/courses/{cid}/dojo/interleaved-sessions/active").json()
    sess = active_resp["session"]
    assert sess is not None and sess["id"] == sid
    assert sess["is_interleaved"] is True
    assert sess["hide_module_cues"] is True
    assert len(sess["items"]) == 2
    assert {it["question_id"] for it in sess["items"]} == {q1["id"], q2["id"]}

    # Before reveal or grading: module and topic cues MUST be hidden
    for item in sess["items"]:
        assert item["cues_hidden"] is True
        assert item["module_name"] is None
        assert item["module_id"] is None
        assert item["group_name"] == "Hidden until revealed"
        assert item["concept_title"] is None
        assert "expected_answer" not in item

    # SymPy deterministic answer check inside Dojo session
    chk_ok = c.post(
        f"/api/sessions/{sid}/items/{q1['id']}/check",
        json={"answer": "2*(x + 1)"},
    ).json()
    assert chk_ok["verdict"] == "Correct"
    chk_bad = c.post(
        f"/api/sessions/{sid}/items/{q1['id']}/check",
        json={"answer": "2*x + 5"},
    ).json()
    assert chk_bad["verdict"] == "Incorrect"

    # Reveal q1 -> cues for q1 become visible while q2 stays hidden
    assert c.post(f"/api/sessions/{sid}/items/{q1['id']}/reveal").json()["solution"] == "2*x + 2"
    after_reveal = c.get(f"/api/sessions/{sid}").json()
    item_q1 = next(it for it in after_reveal["items"] if it["question_id"] == q1["id"])
    item_q2 = next(it for it in after_reveal["items"] if it["question_id"] == q2["id"])
    assert item_q1["cues_hidden"] is False
    assert item_q1["module_name"] == "Module Alpha"
    assert item_q1["group_name"] == "Derivatives"
    assert item_q1["check_verdict"] == "Incorrect"
    assert item_q2["cues_hidden"] is True
    assert item_q2["module_name"] is None

    # Record both attempts with confidence, timing, error tag, mistake note
    c.put(
        f"/api/sessions/{sid}/items/{q1['id']}",
        json={
            "result": "Independent",
            "confidence_pre": 4,
            "duration_seconds": 42,
            "rubric_score": 95,
        },
    )
    c.put(
        f"/api/sessions/{sid}/items/{q2['id']}",
        json={
            "result": "Incorrect",
            "confidence_pre": 5,
            "duration_seconds": 75,
            "error_tag": "algebraic_slip",
            "mistake_note": "Dropped factor of 2",
        },
    )

    # After grading q2 -> q2 cues are also revealed
    after_grade = c.get(f"/api/sessions/{sid}").json()
    graded_q2 = next(it for it in after_grade["items"] if it["question_id"] == q2["id"])
    assert graded_q2["cues_hidden"] is False
    assert graded_q2["module_name"] == "Module Beta"
    assert graded_q2["group_name"] == "Integration by Parts"
    assert graded_q2["duration_seconds"] == 75
    assert graded_q2["confidence_pre"] == 5
    assert graded_q2["calibration_verdict"] == "high_confidence_miss"
    assert graded_q2["error_tag"] == "algebraic_slip"
    assert graded_q2["mistake_note"] == "Dropped factor of 2"

    # Finish interleaved session cleanly
    fin = c.post(f"/api/sessions/{sid}/finish", json={"outcome": "Needs more review", "notes": "Interleaved drill"})
    assert fin.status_code == 200
    summary = fin.json()["summary"]
    assert summary["calibration_counts"]["calibrated_mastery"] == 1
    assert summary["calibration_counts"]["high_confidence_miss"] == 1
    assert len(summary["error_bank_entries"]) == 1
    assert summary["error_bank_entries"][0]["severity"] == "P0"

    # Active interleaved session is now cleared
    assert c.get(f"/api/courses/{cid}/dojo/interleaved-sessions/active").json()["session"] is None


def test_concept_patch_metadata_guide_link_and_delete(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "concept_patch.sqlite")
    app.init_db()
    c = TestClient(app.app)

    cid = c.post("/api/courses", json={"name": "Complex Analysis"}).json()["id"]
    other_cid = c.post("/api/courses", json={"name": "Other Course"}).json()["id"]
    m1 = c.post(f"/api/courses/{cid}/modules", json={"name": "Module 1: Analyticity"}).json()["id"]
    m2 = c.post(f"/api/courses/{cid}/modules", json={"name": "Module 2: Residues"}).json()["id"]
    other_m = c.post(f"/api/courses/{other_cid}/modules", json={"name": "Other Mod"}).json()["id"]

    sec1 = c.post(f"/api/modules/{m1}/sections", json={"name": "Cauchy-Riemann"}).json()["id"]
    sec2 = c.post(f"/api/modules/{m2}/sections", json={"name": "Residue Theorem"}).json()["id"]
    other_sec = c.post(f"/api/modules/{other_m}/sections", json={"name": "Foreign Section"}).json()["id"]

    pre = c.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Holomorphic Functions", "module_id": m1, "guide_section_id": sec1},
    ).json()
    dep = c.post(
        f"/api/courses/{cid}/concepts",
        json={
            "title": "Residue Calculus",
            "description": "Initial description",
            "module_id": m1,
            "prerequisites": [pre["id"]],
        },
    ).json()

    # PATCH title, description, module_id, and guide_section_id -> returns updated joined names
    patched = c.patch(
        f"/api/concepts/{dep['id']}",
        json={
            "title": "Residue Theorem",
            "description": "Evaluate contour integrals via isolated poles.",
            "module_id": m2,
            "guide_section_id": sec2,
        },
    )
    assert patched.status_code == 200
    body = patched.json()
    assert body["title"] == "Residue Theorem"
    assert body["description"] == "Evaluate contour integrals via isolated poles."
    assert body["module_id"] == m2
    assert body["module_name"] == "Module 2: Residues"
    assert body["guide_section_id"] == sec2
    assert body["guide_section_name"] == "Residue Theorem"
    assert body["guide_section_module_id"] == m2

    # Clearing guide_section_id and module_id to null works cleanly
    cleared = c.patch(
        f"/api/concepts/{dep['id']}",
        json={"module_id": None, "guide_section_id": None},
    )
    assert cleared.status_code == 200
    cleared_body = cleared.json()
    assert cleared_body["module_id"] is None
    assert cleared_body["module_name"] is None
    assert cleared_body["guide_section_id"] is None
    assert cleared_body["guide_section_name"] is None
    assert cleared_body["guide_section_module_id"] is None

    # Reject blank title and cross-course module/section links
    assert c.patch(f"/api/concepts/{dep['id']}", json={"title": "   "}).status_code == 400
    assert c.patch(f"/api/concepts/{dep['id']}", json={"module_id": other_m}).status_code == 404
    assert c.patch(f"/api/concepts/{dep['id']}", json={"guide_section_id": other_sec}).status_code == 404

    # Deleting concept cleans up its prerequisite edges cleanly
    assert len(c.get(f"/api/courses/{cid}/concept-edges").json()) == 1
    assert c.delete(f"/api/concepts/{dep['id']}").status_code == 200
    assert len(c.get(f"/api/courses/{cid}/concept-edges").json()) == 0
    remaining = c.get(f"/api/courses/{cid}/concepts").json()
    assert [node["id"] for node in remaining] == [pre["id"]]
    assert remaining[0]["dependents"] == []
