"""Tests for Feature 3: Global Search API (GET /api/search)."""
from fastapi.testclient import TestClient

import app
import db as db_store


def _make_client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "global_search.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    db_store.init_db(db_file)
    return TestClient(app.app)


def _seed_two_courses(client: TestClient):
    # Course 1: Complex Analysis
    c1 = client.post("/api/courses", json={"name": "Complex Analysis"}).json()["id"]
    m1 = client.post(
        f"/api/courses/{c1}/modules",
        json={"name": "Module 14 — Residue Calculus"},
    ).json()["id"]
    s1 = client.post(
        f"/api/modules/{m1}/sections",
        json={"name": "Cauchy Residue Theorem"},
    ).json()["id"]
    long_guide = (
        "# Overview\n\n"
        + ("Standard introductory background on contour integrals in the complex plane. " * 4)
        + "\n\n## Key Insight\n\n"
        + "Use the Laurent principal part coefficient a_{-1} to evaluate contour integrals around isolated singularities cleanly.\n\n"
        + ("Additional remarks about orientation and simple closed curves. " * 4)
    )
    client.put(f"/api/sections/{s1}", json={"guide": long_guide})

    concept1 = client.post(
        f"/api/courses/{c1}/concepts",
        json={
            "title": "Simple Pole Residue",
            "slug": "simple-pole-residue",
            "description": "Compute Res(f, z0) = lim_{z->z0} (z - z0) f(z) for order-1 poles.",
            "module_id": m1,
            "guide_section_id": s1,
        },
    ).json()["id"]

    # Insert an exam_reference_card directly (matches bundle import schema)
    with app.db() as conn:
        exam_card_id = conn.execute(
            """INSERT INTO exam_reference_card(
                   module_id, concept_id, problem_type, cue, key_formula,
                   conditions, common_trap_check, position
               ) VALUES (?,?,?,?,?,?,?,?)""",
            (
                m1,
                concept1,
                "Residue Formula for Order-m Pole",
                "Denominator has (z - z0)^m factor",
                r"$\operatorname{Res}(f,z_0) = \frac{1}{(m-1)!} \lim_{z \to z_0} \frac{d^{m-1}}{dz^{m-1}}[(z-z_0)^m f(z)]$",
                "Valid when z0 is an isolated pole of exact order m inside positively oriented contour",
                "Forgetting the 1/(m-1)! factorial factor when m >= 2",
                1,
            ),
        ).lastrowid

    # Original HW question vs derived sparring drill with matching wording
    orig_q = client.post(
        f"/api/modules/{m1}/questions",
        json={
            "source": "Homework",
            "label": "HW 14 Q2 — Residue Integral",
            "group_name": "Residue Evaluation",
            "statement": "Evaluate the contour integral using the Residue Theorem around |z| = 2.",
            "solution": "Sum the residues inside |z|=2 and multiply by 2*pi*i.",
            "section_id": s1,
        },
    ).json()["id"]
    with app.db() as conn:
        conn.execute("UPDATE question SET stable_id=? WHERE id=?", ("CA-HW14-Q2", orig_q))

    drill_q = client.post(
        f"/api/modules/{m1}/drills",
        json={
            "label": "HW 14 Q2 — Residue Integral",
            "group_name": "Residue Evaluation",
            "statement": "Evaluate the contour integral using the Residue Theorem around |z| = 2.",
            "solution": "Derived sparring solution.",
            "concept_id": concept1,
        },
    ).json()["id"]

    # Course 2: Linear Algebra (for course_id scoping tests)
    c2 = client.post("/api/courses", json={"name": "Linear Algebra"}).json()["id"]
    m2 = client.post(
        f"/api/courses/{c2}/modules",
        json={"name": "Module 5 — Spectral Decomposition"},
    ).json()["id"]
    s2 = client.post(
        f"/api/modules/{m2}/sections",
        json={"name": "Symmetric Matrices & Residues"},
    ).json()["id"]
    client.put(
        f"/api/sections/{s2}",
        json={"guide": "Orthogonal eigenvectors and residual projection error vectors."},
    )
    concept2 = client.post(
        f"/api/courses/{c2}/concepts",
        json={
            "title": "Spectral Theorem",
            "slug": "spectral-theorem",
            "description": "Every real symmetric matrix is orthogonally diagonalizable.",
            "module_id": m2,
            "guide_section_id": s2,
        },
    ).json()["id"]

    return {
        "c1": c1,
        "m1": m1,
        "s1": s1,
        "concept1": concept1,
        "exam_card_id": exam_card_id,
        "orig_q": orig_q,
        "drill_q": drill_q,
        "c2": c2,
        "m2": m2,
        "s2": s2,
        "concept2": concept2,
    }


def test_global_search_across_all_five_entity_types_and_shape(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    ids = _seed_two_courses(client)

    # The legacy list remains empty while the palette receives suggestions.
    empty_res = client.get("/api/search", params={"q": "   "}).json()
    assert empty_res["query"] == "" and empty_res["items"] == []
    assert any(group["type"] == "action" for group in empty_res["groups"])

    # Broad term "Residue" hits exam_ref, concept, section, question, and module
    res = client.get("/api/search", params={"q": "Residue", "limit": 20})
    assert res.status_code == 200
    payload = res.json()
    assert payload["query"] == "Residue"
    items = payload["items"]
    kinds_found = {item["kind"] for item in items}
    assert {"exam_ref", "concept", "section", "question", "module"}.issubset(kinds_found)

    required_keys = {
        "kind",
        "id",
        "title",
        "subtitle",
        "snippet",
        "course_id",
        "course_name",
        "module_id",
        "module_name",
        "section_id",
    }
    for item in items:
        assert required_keys.issubset(item.keys())

    # Check exam_ref fields (cue, key_formula, conditions, common_trap_check)
    trap_hits = client.get("/api/search", params={"q": "factorial factor"}).json()["items"]
    assert any(h["kind"] == "exam_ref" and h["id"] == ids["exam_card_id"] for h in trap_hits)

    cond_hits = client.get("/api/search", params={"q": "positively oriented contour"}).json()["items"]
    assert any(h["kind"] == "exam_ref" and h["id"] == ids["exam_card_id"] for h in cond_hits)

    # Check concept search by slug and description
    slug_hits = client.get("/api/search", params={"q": "simple-pole-residue"}).json()["items"]
    assert slug_hits[0]["kind"] == "concept"
    assert slug_hits[0]["id"] == ids["concept1"]

    # Check section guide snippet extraction around match
    guide_hits = client.get("/api/search", params={"q": "principal part coefficient"}).json()["items"]
    sec_hit = next(h for h in guide_hits if h["kind"] == "section" and h["id"] == ids["s1"])
    assert "principal part coefficient" in sec_hit["snippet"].lower()
    assert len(sec_hit["snippet"]) <= 180
    assert sec_hit["section_id"] == ids["s1"]

    # Check question search by stable_id
    stable_hits = client.get("/api/search", params={"q": "CA-HW14-Q2"}).json()["items"]
    assert stable_hits[0]["kind"] == "question"
    assert stable_hits[0]["id"] == ids["orig_q"]
    assert stable_hits[0]["section_id"] == ids["s1"]


def test_global_search_prefers_original_questions_over_drills(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    ids = _seed_two_courses(client)

    res = client.get("/api/search", params={"q": "HW 14 Q2 — Residue Integral"}).json()
    q_items = [item for item in res["items"] if item["kind"] == "question"]
    assert len(q_items) == 2
    assert q_items[0]["id"] == ids["orig_q"]
    assert q_items[1]["id"] == ids["drill_q"]


def test_global_search_course_scoping_and_limit(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    ids = _seed_two_courses(client)

    # Without course_id, "Spectral" finds course 2 items
    all_spectral = client.get("/api/search", params={"q": "Spectral"}).json()["items"]
    assert any(item["course_id"] == ids["c2"] for item in all_spectral)

    # Scoped to course 1, "Spectral" finds nothing
    c1_spectral = client.get(
        "/api/search", params={"q": "Spectral", "course_id": ids["c1"]}
    ).json()["items"]
    assert c1_spectral == []

    # Scoped to course 2, "Residue" only returns course 2 items
    c2_residue = client.get(
        "/api/search", params={"q": "Residue", "course_id": ids["c2"]}
    ).json()["items"]
    assert len(c2_residue) >= 1
    assert all(item["course_id"] == ids["c2"] for item in c2_residue)

    # Limit parameter caps result count
    limited = client.get("/api/search", params={"q": "Residue", "limit": 2}).json()["items"]
    assert len(limited) == 2
