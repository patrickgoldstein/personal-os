"""Tests for In-Dojo Concept Review Slide-Over Drawer with Honest Integrity Guardrails."""
import json

from fastapi.testclient import TestClient

import app
import db as db_store


def _make_client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "concept_review_drawer.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    db_store.init_db(db_file)
    return TestClient(app.app)


def test_exam_mode_lock_and_unlock_after_completion(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    course = client.post("/api/courses", json={"name": "Linear Algebra"}).json()["id"]
    mod = client.post(f"/api/courses/{course}/modules", json={"name": "Module 1: Eigenvalues"}).json()["id"]
    sec = client.post(
        f"/api/modules/{mod}/sections",
        json={"name": "Eigenvalue Computation"},
    ).json()["id"]
    client.put(f"/api/sections/{sec}", json={"guide": "# Eigenvalues\n\nSolve $\\det(A - \\lambda I) = 0$."})

    concept_id = client.post(
        f"/api/courses/{course}/concepts",
        json={"title": "Eigenvalues", "module_id": mod, "guide_section_id": sec},
    ).json()["id"]

    qid = client.post(
        f"/api/modules/{mod}/questions",
        json={
            "source": "Homework",
            "label": "HW 1 #1",
            "group_name": "Eigenvalues",
            "statement": "Find the eigenvalues of $A$.",
            "solution": "Solve $\\det(A - \\lambda I) = 0$.",
            "concept_id": concept_id,
        },
    ).json()["id"]

    sess = client.post(
        f"/api/modules/{mod}/sessions",
        json={"quota": 1, "strategy": "Exam", "mode": "original_bank", "replace_active": True},
    ).json()
    sid = sess["id"]

    # Locked during active Exam session
    locked = client.get(f"/api/sessions/{sid}/items/{qid}/concept-review")
    assert locked.status_code == 409
    assert locked.json()["detail"] == "Concept review is locked during an active Exam session"

    # Still unopened in session payload
    sess_before = client.get(f"/api/sessions/{sid}").json()
    assert sess_before["items"][0]["concept_review_opened"] is False

    # Record attempt and finish Exam session
    assert (
        client.put(
            f"/api/sessions/{sid}/items/{qid}",
            json={"result": "Independent"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/sessions/{sid}/finish",
            json={"outcome": "Reviewed", "notes": "Completed exam"},
        ).status_code
        == 200
    )

    # Unlocked after Exam completion, without marking pre-reveal penalty
    unlocked = client.get(f"/api/sessions/{sid}/items/{qid}/concept-review")
    assert unlocked.status_code == 200
    data = unlocked.json()
    assert data["opened_pre_reveal"] is False
    assert data["active_concept"]["id"] == concept_id
    assert data["guide_section"]["id"] == sec


def test_pre_reveal_disqualifies_dojo_gate_while_post_reveal_is_unpenalized(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    course = client.post("/api/courses", json={"name": "Complex Analysis"}).json()["id"]
    mod = client.post(f"/api/courses/{course}/modules", json={"name": "Module 2: Residues"}).json()["id"]
    sec = client.post(f"/api/modules/{mod}/sections", json={"name": "Residue Theorem"}).json()["id"]
    client.put(f"/api/sections/{sec}", json={"guide": "# Residue Theorem\n\n$\\oint f(z)\\,dz = 2\\pi i \\sum \\text{Res}$"})

    concept_id = client.post(
        f"/api/courses/{course}/concepts",
        json={"title": "Residue Theorem", "module_id": mod, "guide_section_id": sec},
    ).json()["id"]

    # Seed mastery >= 4.0 so the only remaining dojo_gate check is zero-hint stripped pass
    with db_store.connect(app.DB) as c:
        c.execute(
            "UPDATE concept_node SET mastery_score=4.2, stripped_passed=0 WHERE id=?",
            (concept_id,),
        )

    q1 = client.post(
        f"/api/modules/{mod}/drills",
        json={
            "label": "Stripped Drill 1",
            "group_name": "Residue Theorem",
            "statement": "Evaluate $\\oint_{|z|=2} \\frac{dz}{z-1}$ from scratch.",
            "solution": "Pole at $z=1$ has residue $1$, so integral is $2\\pi i$.",
            "drill_tier": "derive",
            "scaffolding": "stripped",
            "concept_id": concept_id,
        },
    ).json()["id"]

    q2 = client.post(
        f"/api/modules/{mod}/drills",
        json={
            "label": "Stripped Drill 2",
            "group_name": "Residue Theorem",
            "statement": "Evaluate $\\oint_{|z|=3} \\frac{dz}{z-2}$ from scratch.",
            "solution": "Pole at $z=2$ has residue $1$, so integral is $2\\pi i$.",
            "drill_tier": "derive",
            "scaffolding": "stripped",
            "concept_id": concept_id,
        },
    ).json()["id"]

    sid = client.post(
        f"/api/modules/{mod}/sessions",
        json={
            "quota": 2,
            "mode": "cold_start_sparring",
            "scaffolding": "stripped",
            "replace_active": True,
        },
    ).json()["id"]

    # 1) Open concept review PRE-reveal on Q1 -> sets concept_review_opened = 1
    r1 = client.get(f"/api/sessions/{sid}/items/{q1}/concept-review")
    assert r1.status_code == 200
    assert r1.json()["opened_pre_reveal"] is True

    sess_mid = client.get(f"/api/sessions/{sid}").json()
    items_by_q = {it["question_id"]: it for it in sess_mid["items"]}
    assert items_by_q[q1]["concept_review_opened"] is True
    assert items_by_q[q2]["concept_review_opened"] is False

    # Even if rated Independent with 0 tutor hints, Q1 must NOT pass the stripped dojo_gate check
    assert (
        client.put(
            f"/api/sessions/{sid}/items/{q1}",
            json={
                "result": "Independent",
                "confidence_pre": 4,
                "rubric_score": 90,
                "hints_used": 0,
            },
        ).status_code
        == 200
    )

    gate_after_q1 = client.get(f"/api/modules/{mod}/dojo-gate").json()
    assert gate_after_q1["checks"]["stripped_drill_passed"] is False
    assert gate_after_q1["gate_status"] == "artifacts_ready"

    # 2) On Q2, reveal solution FIRST, then open concept review -> post-reveal is unpenalized!
    assert client.post(f"/api/sessions/{sid}/items/{q2}/reveal").status_code == 200
    r2 = client.get(f"/api/sessions/{sid}/items/{q2}/concept-review")
    assert r2.status_code == 200
    assert r2.json()["opened_pre_reveal"] is False

    sess_after_r2 = client.get(f"/api/sessions/{sid}").json()
    items_by_q2 = {it["question_id"]: it for it in sess_after_r2["items"]}
    assert items_by_q2[q2]["concept_review_opened"] is False

    # Rating Q2 Independent with 0 hints now passes the stripped dojo_gate check!
    assert (
        client.put(
            f"/api/sessions/{sid}/items/{q2}",
            json={
                "result": "Independent",
                "confidence_pre": 4,
                "rubric_score": 90,
                "hints_used": 0,
            },
        ).status_code
        == 200
    )

    gate_after_q2 = client.get(f"/api/modules/{mod}/dojo-gate").json()
    assert gate_after_q2["checks"]["stripped_drill_passed"] is True
    assert gate_after_q2["gate_status"] == "dojo_verified"

    # Also verify opening concept review AFTER rating on Q2 keeps concept_review_opened = False
    r2_post_rate = client.get(f"/api/sessions/{sid}/items/{q2}/concept-review")
    assert r2_post_rate.status_code == 200
    assert r2_post_rate.json()["opened_pre_reveal"] is False


def test_concept_review_payload_prerequisites_cards_guide_errors_and_fallbacks(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    course = client.post("/api/courses", json={"name": "Linear Algebra"}).json()["id"]
    other_course = client.post("/api/courses", json={"name": "Physics"}).json()["id"]

    mod1 = client.post(f"/api/courses/{course}/modules", json={"name": "Module 1: Vector Spaces"}).json()["id"]
    mod2 = client.post(f"/api/courses/{course}/modules", json={"name": "Module 2: Diagonalization"}).json()["id"]
    other_mod = client.post(f"/api/courses/{other_course}/modules", json={"name": "Mechanics"}).json()["id"]

    sec_basis = client.post(f"/api/modules/{mod1}/sections", json={"name": "Basis & Dimension"}).json()["id"]
    client.put(
        f"/api/sections/{sec_basis}",
        json={"guide": "# Basis & Dimension\n\nA basis is linearly independent and spans $V$."},
    )
    sec_diag = client.post(f"/api/modules/{mod2}/sections", json={"name": "Diagonalization"}).json()["id"]
    client.put(
        f"/api/sections/{sec_diag}",
        json={"guide": "# Diagonalization\n\nWrite $A = PDP^{-1}$ when $A$ has $n$ independent eigenvectors."},
    )

    c_basis = client.post(
        f"/api/courses/{course}/concepts",
        json={"title": "Basis", "module_id": mod1, "guide_section_id": sec_basis},
    ).json()["id"]
    c_diag = client.post(
        f"/api/courses/{course}/concepts",
        json={"title": "Diagonalization", "module_id": mod2, "guide_section_id": sec_diag},
    ).json()["id"]
    c_no_card = client.post(
        f"/api/courses/{course}/concepts",
        json={"title": "Spectral Theorem", "module_id": mod2, "guide_section_id": sec_diag},
    ).json()["id"]
    c_other = client.post(
        f"/api/courses/{other_course}/concepts",
        json={"title": "Kinematics", "module_id": other_mod},
    ).json()["id"]

    assert (
        client.post(
            f"/api/courses/{course}/concept-edges",
            json={"prerequisite_concept_id": c_basis, "dependent_concept_id": c_diag},
        ).status_code
        == 200
    )

    with db_store.connect(app.DB) as c:
        c.execute("UPDATE concept_node SET mastery_score=4.2 WHERE id=?", (c_basis,))
        c.execute("UPDATE concept_node SET mastery_score=2.5, decay_flag=1 WHERE id=?", (c_diag,))

        # Insert exam_reference_cards for Basis and Diagonalization
        c.execute(
            """INSERT INTO exam_reference_card(
                module_id, concept_id, problem_type, cue, conditions, key_formula, annotated_steps, common_trap_check, position
            ) VALUES(?,?,?,?,?,?,?,?,?)""",
            (
                mod1,
                c_basis,
                "Check Basis of Subspace",
                "Asked to verify a basis",
                "Finite-dimensional space $V$",
                "$\\text{span}(B)=V$ and linearly independent",
                json.dumps([
                    {"math": "$\\text{rref}([v_1 \\dots v_k])$", "why": "Pivot in every column proves independence"},
                    {"math": "$k = \\dim(V)$", "why": "Matches dimension so spanning is automatic"},
                ]),
                "Never forget to check BOTH independence and spanning.",
                1,
            ),
        )
        c.execute(
            """INSERT INTO exam_reference_card(
                module_id, concept_id, problem_type, cue, conditions, key_formula, annotated_steps, common_trap_check, position
            ) VALUES(?,?,?,?,?,?,?,?,?)""",
            (
                mod2,
                c_diag,
                "Diagonalize Matrix A",
                "Asked for $P$ and $D$ such that $A = PDP^{-1}$",
                "Geometric multiplicity equals algebraic multiplicity for every eigenvalue",
                "$A = P D P^{-1}$",
                json.dumps([
                    {"math": "$\\det(A - \\lambda I) = 0$", "why": "Find characteristic roots"},
                    {"math": "$(A - \\lambda I)v = 0$", "why": "Compute eigenvector basis for each $\\lambda$"},
                ]),
                "Column order in $P$ must match diagonal order in $D$.",
                1,
            ),
        )

        # Insert open and remediated Error Bank entries
        c.execute(
            """INSERT INTO error_bank_entry(
                course_id, module_id, concept_id, severity, error_tag, summary, status
            ) VALUES(?,?,?,?,?,?,?)""",
            (course, mod2, c_diag, "P0", "order_mismatch", "Swapped column order in P relative to D", "open"),
        )
        c.execute(
            """INSERT INTO error_bank_entry(
                course_id, module_id, concept_id, severity, error_tag, summary, status
            ) VALUES(?,?,?,?,?,?,?)""",
            (course, mod2, c_diag, "P1", "algebra_slip", "Old fixed arithmetic mistake", "remediated"),
        )
        c.execute(
            """INSERT INTO error_bank_entry(
                course_id, module_id, concept_id, severity, error_tag, summary, status
            ) VALUES(?,?,?,?,?,?,?)""",
            (course, mod1, c_basis, "P1", "missed_condition", "Checked span but forgot linear independence", "open"),
        )

    # Legacy question without explicit concept_id (links gracefully by group_name="Diagonalization")
    q_legacy = client.post(
        f"/api/modules/{mod2}/questions",
        json={
            "source": "Quiz",
            "label": "Quiz 2 #1",
            "group_name": "Diagonalization",
            "statement": "Diagonalize $A = \\begin{pmatrix}2 & 1\\\\0 & 3\\end{pmatrix}$.",
            "solution": "$D = \\text{diag}(2, 3)$.",
        },
    ).json()["id"]
    with db_store.connect(app.DB) as c:
        c.execute("UPDATE question SET concept_id=NULL WHERE id=?", (q_legacy,))

    sid = client.post(
        f"/api/modules/{mod2}/sessions",
        json={"quota": 1, "strategy": "Smart", "mode": "original_bank", "replace_active": True},
    ).json()["id"]

    # Primary concept review (resolved via group_name fallback)
    resp = client.get(f"/api/sessions/{sid}/items/{q_legacy}/concept-review")
    assert resp.status_code == 200
    payload = resp.json()
    assert payload["opened_pre_reveal"] is True
    assert payload["primary_concept"]["id"] == c_diag
    assert payload["active_concept"]["id"] == c_diag
    assert len(payload["prerequisites"]) == 1
    assert payload["prerequisites"][0]["id"] == c_basis
    assert payload["prerequisites"][0]["title"] == "Basis"
    assert payload["prerequisites"][0]["mastery_score"] == 4.2
    assert payload["prerequisites"][0]["module_id"] == mod1
    assert payload["prerequisites"][0]["guide_section_id"] == sec_basis

    assert len(payload["exam_reference_cards"]) == 1
    card = payload["exam_reference_cards"][0]
    assert card["scope"] == "concept"
    assert card["problem_type"] == "Diagonalize Matrix A"
    assert len(card["annotated_steps"]) == 2
    assert card["annotated_steps"][0]["math"] == "$\\det(A - \\lambda I) = 0$"
    assert card["annotated_steps"][0]["why"] == "Find characteristic roots"

    assert payload["guide_section"]["id"] == sec_diag
    assert payload["guide_section"]["module_id"] == mod2
    assert payload["guide_section"]["module_name"] == "Module 2: Diagonalization"
    assert "PDP^{-1}" in payload["guide_section"]["guide"]

    # Only open error bank entries are returned
    assert len(payload["error_bank_entries"]) == 1
    assert payload["error_bank_entries"][0]["severity"] == "P0"
    assert payload["error_bank_entries"][0]["error_tag"] == "order_mismatch"

    # Clickable prerequisite lookup via ?concept_id=
    pre_resp = client.get(f"/api/sessions/{sid}/items/{q_legacy}/concept-review?concept_id={c_basis}")
    assert pre_resp.status_code == 200
    pre_data = pre_resp.json()
    assert pre_data["primary_concept"]["id"] == c_diag
    assert pre_data["active_concept"]["id"] == c_basis
    assert pre_data["exam_reference_cards"][0]["problem_type"] == "Check Basis of Subspace"
    assert pre_data["exam_reference_cards"][0]["scope"] == "concept"
    assert pre_data["guide_section"]["id"] == sec_basis
    assert len(pre_data["error_bank_entries"]) == 1
    assert pre_data["error_bank_entries"][0]["error_tag"] == "missed_condition"

    # Module fallback cards when concept has no direct exam_reference_card
    fb_resp = client.get(f"/api/sessions/{sid}/items/{q_legacy}/concept-review?concept_id={c_no_card}")
    assert fb_resp.status_code == 200
    fb_data = fb_resp.json()
    assert fb_data["active_concept"]["id"] == c_no_card
    assert len(fb_data["exam_reference_cards"]) == 1
    assert fb_data["exam_reference_cards"][0]["scope"] == "module_fallback"

    # Cross-course concept_id rejected cleanly
    bad_course = client.get(f"/api/sessions/{sid}/items/{q_legacy}/concept-review?concept_id={c_other}")
    assert bad_course.status_code == 400
