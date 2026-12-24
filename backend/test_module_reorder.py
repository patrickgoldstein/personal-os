"""Tests for atomic module reordering, position persistence, validation, and migration."""
from __future__ import annotations

import sqlite3

from fastapi.testclient import TestClient
import pytest

import app as academic_app
import db as db_store


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "reorder.sqlite"
    monkeypatch.setattr(academic_app, "DB", db_file)
    monkeypatch.setenv("PERSONAL_OS_BLOBS_DIR", str(tmp_path / "blobs"))
    with TestClient(academic_app.app) as c:
        yield c


def test_reorder_modules_persists_across_modules_dojo_concepts_and_command_center(client):
    cid = client.post("/api/courses", json={"name": "Complex Analysis"}).json()["id"]
    m1 = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 1: Analyticity"}).json()
    m2 = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 2: Integration"}).json()
    m3 = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 3: Residues"}).json()

    assert [m1["position"], m2["position"], m3["position"]] == [1, 2, 3]
    ids_initial = [m["id"] for m in client.get(f"/api/courses/{cid}/modules").json()]
    assert ids_initial == [m1["id"], m2["id"], m3["id"]]

    # Seed one concept per module to confirm concepts list also follows module order
    c1 = client.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Cauchy-Riemann", "module_id": m1["id"]},
    ).json()["id"]
    c2 = client.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Cauchy Integral Formula", "module_id": m2["id"]},
    ).json()["id"]
    c3 = client.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Residue Theorem", "module_id": m3["id"]},
    ).json()["id"]

    # Reorder to [m3, m1, m2]
    new_order = [m3["id"], m1["id"], m2["id"]]
    res = client.put(f"/api/courses/{cid}/modules/reorder", json={"module_ids": new_order})
    assert res.status_code == 200
    body = res.json()
    assert [m["id"] for m in body] == new_order
    assert [m["position"] for m in body] == [1, 2, 3]

    # Persists in GET /api/courses/{cid}/modules
    listed = client.get(f"/api/courses/{cid}/modules").json()
    assert [m["id"] for m in listed] == new_order
    assert [m["position"] for m in listed] == [1, 2, 3]

    # Persists in GET /api/courses/{cid}/dojo
    dojo_mods = client.get(f"/api/courses/{cid}/dojo").json()
    assert [m["id"] for m in dojo_mods] == new_order
    assert [m["position"] for m in dojo_mods] == [1, 2, 3]

    # Persists in GET /api/courses/{cid}/concepts
    concepts = client.get(f"/api/courses/{cid}/concepts").json()
    assert [cn["id"] for cn in concepts] == [c3, c1, c2]

    # Persists in GET /api/dashboard/command-center
    cc = client.get("/api/dashboard/command-center").json()
    pipeline_ids = [
        m["module_id"]
        for m in cc["dojo_gate_pipeline"]["modules"]
        if m["course_id"] == cid
    ]
    assert pipeline_ids == new_order

    # Newly created module appends at max(position) + 1 after reordered modules
    m4 = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 4: Conformal Maps"}).json()
    assert m4["position"] == 4
    listed_after = client.get(f"/api/courses/{cid}/modules").json()
    assert [m["id"] for m in listed_after] == [m3["id"], m1["id"], m2["id"], m4["id"]]
    assert [m["position"] for m in listed_after] == [1, 2, 3, 4]


def test_reorder_modules_validation_rejects_bad_payloads_and_preserves_order(client):
    c1 = client.post("/api/courses", json={"name": "Course A"}).json()["id"]
    c2 = client.post("/api/courses", json={"name": "Course B"}).json()["id"]
    m1 = client.post(f"/api/courses/{c1}/modules", json={"name": "A1"}).json()["id"]
    m2 = client.post(f"/api/courses/{c1}/modules", json={"name": "A2"}).json()["id"]
    m3 = client.post(f"/api/courses/{c1}/modules", json={"name": "A3"}).json()["id"]
    other_m = client.post(f"/api/courses/{c2}/modules", json={"name": "B1"}).json()["id"]

    # Nonexistent course -> 404
    assert client.put("/api/courses/999999/modules/reorder", json={"module_ids": []}).status_code == 404

    # Duplicate IDs -> 400
    dup = client.put(f"/api/courses/{c1}/modules/reorder", json={"module_ids": [m1, m2, m2]})
    assert dup.status_code == 400

    # Missing IDs -> 400
    missing = client.put(f"/api/courses/{c1}/modules/reorder", json={"module_ids": [m2, m1]})
    assert missing.status_code == 400

    # Empty list when modules exist -> 400
    empty = client.put(f"/api/courses/{c1}/modules/reorder", json={"module_ids": []})
    assert empty.status_code == 400

    # Foreign module ID from another course -> 400
    foreign = client.put(
        f"/api/courses/{c1}/modules/reorder",
        json={"module_ids": [m1, m2, other_m]},
    )
    assert foreign.status_code == 400

    # Nonexistent module ID -> 400
    unknown = client.put(
        f"/api/courses/{c1}/modules/reorder",
        json={"module_ids": [m1, m2, 999999]},
    )
    assert unknown.status_code == 400

    # Extra foreign ID along with all valid IDs -> 400
    extra = client.put(
        f"/api/courses/{c1}/modules/reorder",
        json={"module_ids": [m1, m2, m3, other_m]},
    )
    assert extra.status_code == 400

    # Original order remains untouched after all rejected attempts
    assert [m["id"] for m in client.get(f"/api/courses/{c1}/modules").json()] == [m1, m2, m3]

    # Empty course accepts [] cleanly
    c_empty = client.post("/api/courses", json={"name": "Empty Course"}).json()["id"]
    empty_ok = client.put(f"/api/courses/{c_empty}/modules/reorder", json={"module_ids": []})
    assert empty_ok.status_code == 200
    assert empty_ok.json() == []


def test_legacy_module_table_without_position_migrates_and_backfills(tmp_path, monkeypatch):
    db_file = tmp_path / "legacy.sqlite"
    conn = sqlite3.connect(db_file)
    try:
        conn.executescript(
            """
            CREATE TABLE course(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
            CREATE TABLE module(
                id INTEGER PRIMARY KEY,
                course_id INTEGER REFERENCES course(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                status TEXT DEFAULT 'Not reviewed',
                due TEXT,
                instructions TEXT DEFAULT '',
                notes TEXT DEFAULT ''
            );
            INSERT INTO course(id, name) VALUES (1, 'Legacy Course');
            INSERT INTO module(id, course_id, name) VALUES (10, 1, 'Mod 10');
            INSERT INTO module(id, course_id, name) VALUES (20, 1, 'Mod 20');
            """
        )
        conn.commit()
    finally:
        conn.close()

    monkeypatch.setattr(academic_app, "DB", db_file)
    monkeypatch.setenv("PERSONAL_OS_BLOBS_DIR", str(tmp_path / "blobs"))
    db_store.init_db(db_file)

    with TestClient(academic_app.app) as c:
        mods = c.get("/api/courses/1/modules").json()
        assert [(m["id"], m["position"]) for m in mods] == [(10, 1), (20, 2)]
        created = c.post("/api/courses/1/modules", json={"name": "Mod 30"}).json()
        assert created["position"] == 3
        reordered = c.put(
            "/api/courses/1/modules/reorder",
            json={"module_ids": [created["id"], 20, 10]},
        )
        assert reordered.status_code == 200
        assert [(m["id"], m["position"]) for m in reordered.json()] == [
            (created["id"], 1),
            (20, 2),
            (10, 3),
        ]
