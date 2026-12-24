"""Tests for Slice 2 hardening: lifespan/init_db, blob storage, UTC dates, choose_questions, and full CRUD."""
from datetime import date
import hashlib
import sqlite3

from fastapi.testclient import TestClient
import pytest

import app
import db as db_store


def test_lifespan_initializes_wal_and_requests_skip_ddl(tmp_path, monkeypatch):
    db_file = tmp_path / "lifespan.sqlite"
    monkeypatch.setattr(app, "DB", db_file)

    with TestClient(app.app) as client:
        assert client.get("/api/health").status_code == 200
        with app.db() as conn:
            journal_mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
            foreign_keys = conn.execute("PRAGMA foreign_keys").fetchone()[0]
            assert journal_mode.lower() == "wal"
            assert foreign_keys == 1

        executed_sql: list[str] = []
        real_connect = sqlite3.connect

        def traced_connect(*args, **kwargs):
            conn = real_connect(*args, **kwargs)
            conn.set_trace_callback(executed_sql.append)
            return conn

        monkeypatch.setattr(db_store.sqlite3, "connect", traced_connect)

        cid = client.post("/api/courses", json={"name": "Calculus"}).json()["id"]
        mid = client.post(f"/api/courses/{cid}/modules", json={"name": "Week 1"}).json()["id"]
        assert client.get("/api/courses").status_code == 200
        assert client.get(f"/api/modules/{mid}").status_code == 200

        upper_sql = [stmt.upper() for stmt in executed_sql]
        assert upper_sql, "Expected traced SQL statements during requests"
        assert not any("CREATE TABLE" in s for s in upper_sql)
        assert not any("CREATE INDEX" in s for s in upper_sql)
        assert not any("ALTER TABLE" in s for s in upper_sql)
        assert not any("PRAGMA TABLE_INFO" in s for s in upper_sql)


def test_blob_storage_legacy_fallback_and_cleanup(tmp_path, monkeypatch):
    db_file = tmp_path / "blobs.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    app.init_db()
    client = TestClient(app.app)

    cid = client.post("/api/courses", json={"name": "Physics"}).json()["id"]
    mod1 = client.post(f"/api/courses/{cid}/modules", json={"name": "Mod 1"}).json()["id"]
    mod2 = client.post(f"/api/courses/{cid}/modules", json={"name": "Mod 2"}).json()["id"]

    pdf_bytes = b"%PDF-1.4 externalized synthetic document"
    digest = hashlib.sha256(pdf_bytes).hexdigest()
    expected_blob = tmp_path / "blobs" / digest

    s1 = client.post(
        f"/api/modules/{mod1}/sources",
        files={"file": ("notes.pdf", pdf_bytes, "application/pdf")},
    ).json()["id"]
    assert expected_blob.is_file()
    assert expected_blob.read_bytes() == pdf_bytes

    # SQLite row stores relative blob path + byte size, NOT inline binary payload.
    with app.db() as conn:
        row = conn.execute("SELECT raw, blob_path, size FROM source_file WHERE id=?", (s1,)).fetchone()
        assert bytes(row["raw"]) == b""
        assert row["blob_path"] == f"blobs/{digest}"
        assert row["size"] == len(pdf_bytes)

    listing = client.get(f"/api/modules/{mod1}/sources").json()
    assert listing[0]["size"] == len(pdf_bytes)
    assert listing[0]["blob_path"] == f"blobs/{digest}"
    assert client.get(f"/api/modules/{mod1}/sources/{s1}/content").content == pdf_bytes

    # Upload identical bytes to another module -> shares same content-addressed blob file.
    s2 = client.post(
        f"/api/modules/{mod2}/sources",
        files={"file": ("notes-copy.pdf", pdf_bytes, "application/pdf")},
    ).json()["id"]

    # Attach a question and a textbook exercise to source s1, then delete s1.
    sec1 = client.post(f"/api/modules/{mod1}/sections", json={"name": "1.1"}).json()["id"]
    qid = client.post(
        f"/api/modules/{mod1}/questions",
        json={
            "source": "Homework",
            "label": "HW 1",
            "group_name": "Kinematics",
            "statement": "Find velocity",
            "solution": "v = at",
            "source_id": s1,
        },
    ).json()["id"]
    eid = client.post(
        f"/api/modules/{mod1}/sections/{sec1}/exercises",
        json={"source_id": s1, "label": "Ex 1", "statement": "Compute 1+1", "expected": "2"},
    ).json()["id"]
    client.post(f"/api/modules/{mod1}/exercises/{eid}/check", json={"answer": "2"})

    assert client.delete(f"/api/sources/{s1}").status_code == 200
    # Blob file still exists because mod2's source s2 still references it.
    assert expected_blob.is_file()
    # Question survived with source_id cleared; dependent textbook exercise was cascaded.
    mod1_detail = client.get(f"/api/modules/{mod1}").json()
    assert len(mod1_detail["questions"]) == 1
    assert mod1_detail["questions"][0]["id"] == qid
    assert mod1_detail["questions"][0]["source_id"] is None
    assert client.get(f"/api/modules/{mod1}/sections/{sec1}/exercises").json() == []

    # Deleting the last referencing source removes the blob file from disk.
    assert client.delete(f"/api/sources/{s2}").status_code == 200
    assert not expected_blob.exists()

    # Legacy inline BLOB fallback: row with blob_path=NULL and raw bytes still serves cleanly.
    legacy_bytes = b"%PDF-1.4 legacy inline blob"
    legacy_digest = hashlib.sha256(legacy_bytes).hexdigest()
    with app.db() as conn:
        legacy_id = conn.execute(
            "INSERT INTO source_file(module_id,filename,mime,digest,raw,blob_path,size) VALUES(?,?,?,?,?,?,?)",
            (mod1, "legacy.pdf", "application/pdf", legacy_digest, legacy_bytes, None, 0),
        ).lastrowid
    assert client.get(f"/api/modules/{mod1}/sources/{legacy_id}/content").content == legacy_bytes
    legacy_list = client.get(f"/api/modules/{mod1}/sources").json()
    assert legacy_list[0]["size"] == len(legacy_bytes)

    # Path traversal protection on blob paths.
    with pytest.raises(ValueError):
        db_store.resolve_blob_path(db_file, "../escape.pdf")
    with pytest.raises(ValueError):
        db_store.resolve_blob_path(db_file, "blobs/not-a-sha256")


def test_utc_date_consistency_in_question_due_and_finish(tmp_path, monkeypatch):
    db_file = tmp_path / "utc.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    app.init_db()
    client = TestClient(app.app)

    cid = client.post("/api/courses", json={"name": "UTC Demo"}).json()["id"]
    mid = client.post(f"/api/courses/{cid}/modules", json={"name": "Week 1"}).json()["id"]
    q_inc = client.post(
        f"/api/modules/{mid}/questions",
        json={"source": "Homework", "label": "Q1", "group_name": "G", "statement": "S1", "solution": "A1"},
    ).json()["id"]
    q_ind = client.post(
        f"/api/modules/{mid}/questions",
        json={"source": "Homework", "label": "Q2", "group_name": "G", "statement": "S2", "solution": "A2"},
    ).json()["id"]

    # Fix UTC today to 2026-12-15 and complete a session.
    monkeypatch.setattr(db_store, "utc_today", lambda: date(2026, 12, 15))
    sid = client.post(f"/api/modules/{mid}/sessions", json={"quota": 2}).json()["id"]
    client.put(f"/api/sessions/{sid}/items/{q_inc}", json={"result": "Incorrect"})
    client.put(f"/api/sessions/{sid}/items/{q_ind}", json={"result": "Independent"})
    assert client.post(f"/api/sessions/{sid}/finish", json={"outcome": "Needs more review"}).status_code == 200

    # Module due date uses UTC today + 2 days = 2026-12-17.
    assert client.get(f"/api/modules/{mid}").json()["due"] == "2026-12-17"

    # Simulate a session completed just after UTC midnight (2026-12-15 00:30:00 UTC).
    with app.db() as conn:
        conn.execute("UPDATE session SET completed='2026-12-15 00:30:00' WHERE id=?", (sid,))
        assert app.question_due(conn, mid, today=date(2026, 12, 15)) == set()
        assert app.question_due(conn, mid, today=date(2026, 12, 16)) == {q_inc}
        assert app.question_due(conn, mid, today=date(2026, 12, 21)) == {q_inc}
        assert app.question_due(conn, mid, today=date(2026, 12, 22)) == {q_inc, q_ind}


def test_choose_questions_all_strategies():
    questions = [
        {"id": 1, "group_name": "A"},
        {"id": 2, "group_name": "A"},
        {"id": 3, "group_name": "B"},
        {"id": 4, "group_name": "C"},
    ]
    history = {
        1: ("Incorrect", 1),
        2: ("Independent", 2),
        3: ("Assisted", 1),
    }
    covered = {1, 2, 3}

    # Targeted: weakest first (1 Incorrect -> 3 Assisted -> 4 unseen -> 2 Independent).
    assert app.choose_questions(questions, history, 4, covered, "Targeted") == [1, 3, 4, 2]
    # Coverage: uncovered first (4), then weakest (1, 3, 2).
    assert app.choose_questions(questions, history, 4, covered, "Coverage") == [4, 1, 3, 2]
    # Smart: due weak (1) -> uncovered (4) -> due assisted (3) -> independent (2).
    assert app.choose_questions(questions, history, 4, covered, "Smart", due_questions={1, 3}) == [1, 4, 3, 2]
    # Exam: draws balanced sample across groups without duplicates and respects quota.
    exam_pick = app.choose_questions(questions, history, 3, covered, "Exam")
    assert len(exam_pick) == 3
    assert len(set(exam_pick)) == 3
    assert 4 in exam_pick  # uncovered group C is sampled first before repeating a group
    assert app.choose_questions(questions, history, 0, covered, "Smart") == []
    with pytest.raises(ValueError):
        app.choose_questions(questions, history, 2, covered, "Unknown")


def test_full_crud_patch_and_delete_with_cascades(tmp_path, monkeypatch):
    db_file = tmp_path / "crud.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    app.init_db()
    client = TestClient(app.app)

    # Course create & PATCH rename
    cid = client.post("/api/courses", json={"name": "Math 101"}).json()["id"]
    renamed_course = client.patch(f"/api/courses/{cid}", json={"name": "Applied Math"}).json()
    assert renamed_course["name"] == "Applied Math"
    assert client.patch(f"/api/courses/{cid}", json={"name": "   "}).status_code == 400
    assert client.patch("/api/courses/9999", json={"name": "Missing"}).status_code == 404

    # Module create & PATCH partial updates
    mid = client.post(f"/api/courses/{cid}/modules", json={"name": "Week 1"}).json()["id"]
    patched_mod = client.patch(
        f"/api/modules/{mid}",
        json={"name": "Module 1: Linear Systems", "status": "Reviewed", "due": "2026-12-20"},
    ).json()
    assert patched_mod["name"] == "Module 1: Linear Systems"
    assert patched_mod["status"] == "Reviewed"
    assert patched_mod["due"] == "2026-12-20"
    assert client.patch(f"/api/modules/{mid}", json={"due": "not-a-date"}).status_code == 400
    assert client.patch(f"/api/modules/{mid}", json={"due": None}).json()["due"] is None

    # Section create, PATCH name/guide/assigned_problems (verifying guide revision), DELETE
    sid1 = client.post(f"/api/modules/{mid}/sections", json={"name": "Sec A"}).json()["id"]
    sid2 = client.post(f"/api/modules/{mid}/sections", json={"name": "Sec B"}).json()["id"]
    client.put(f"/api/sections/{sid1}", json={"guide": "v1"})
    patched_sec = client.patch(
        f"/api/sections/{sid1}",
        json={"name": "1.1 Vectors", "guide": "v2", "assigned_problems": ["1", "3"]},
    ).json()
    assert patched_sec["name"] == "1.1 Vectors"
    assert patched_sec["guide"] == "v2"
    assert patched_sec["assigned_problems"] == ["1", "3"]
    assert client.get(f"/api/sections/{sid1}/revisions").json()[0]["guide"] == "v1"

    # Upload source, create exercise + attempt, PATCH exercise, DELETE exercise
    pdf = b"%PDF-1.4 crud blob"
    src_id = client.post(
        f"/api/modules/{mid}/sources",
        files={"file": ("textbook.pdf", pdf, "application/pdf")},
    ).json()["id"]
    ex_id = client.post(
        f"/api/modules/{mid}/sections/{sid2}/exercises",
        json={"source_id": src_id, "label": "Ex 1", "statement": "Solve 2+2", "expected": "4"},
    ).json()["id"]
    client.post(f"/api/modules/{mid}/exercises/{ex_id}/check", json={"answer": "4"})

    patched_ex = client.patch(
        f"/api/exercises/{ex_id}",
        json={"label": "Ex 1a", "statement": "Solve 3+3", "expected": "6", "hint": "Add them"},
    ).json()
    assert patched_ex["label"] == "Ex 1a"
    assert patched_ex["expected"] == "6"
    assert client.patch(f"/api/exercises/{ex_id}", json={"expected": "not_valid_math("}).status_code == 400
    assert client.delete(f"/api/exercises/{ex_id}").status_code == 200
    assert client.delete(f"/api/exercises/{ex_id}").status_code == 404

    # Delete section cascades revisions and exercises
    ex_on_sec2 = client.post(
        f"/api/modules/{mid}/sections/{sid2}/exercises",
        json={"source_id": src_id, "label": "Ex 2", "statement": "Solve 5+5", "expected": "10"},
    ).json()["id"]
    client.post(f"/api/modules/{mid}/exercises/{ex_on_sec2}/check", json={"answer": "10"})
    assert client.delete(f"/api/sections/{sid2}").status_code == 200
    assert len(client.get(f"/api/modules/{mid}").json()["sections"]) == 1

    # Question create, session item, PATCH question (including source_id attach/detach), DELETE question
    qid = client.post(
        f"/api/modules/{mid}/questions",
        json={
            "source": "Homework",
            "label": "HW 1",
            "group_name": "Vectors",
            "statement": "Compute dot product",
            "solution": "0",
            "source_id": src_id,
        },
    ).json()["id"]
    sess_id = client.post(f"/api/modules/{mid}/sessions", json={"quota": 1}).json()["id"]
    patched_q = client.patch(
        f"/api/questions/{qid}",
        json={
            "source": "Quiz",
            "label": "Quiz 1",
            "group_name": "Inner Products",
            "statement": "Updated dot product question",
            "solution": "42",
            "source_id": None,
        },
    ).json()
    assert patched_q["source"] == "Quiz"
    assert patched_q["label"] == "Quiz 1"
    assert patched_q["group_name"] == "Inner Products"
    assert patched_q["source_id"] is None
    assert patched_q["has_solution"] == 1
    assert client.get(f"/api/modules/{mid}/questions/{qid}/solution").json()["solution"] == "42"
    assert client.delete(f"/api/questions/{qid}").status_code == 200
    assert client.get(f"/api/sessions/{sess_id}").json()["items"] == []

    # Learning notes create, PATCH, DELETE
    nid = client.post(
        f"/api/modules/{mid}/learning-notes",
        json={"scope": f"section:{sid1}", "kind": "Note", "text": "Initial note"},
    ).json()["id"]
    patched_note = client.patch(
        f"/api/notes/{nid}",
        json={"kind": "Misconception", "text": "Clarified note"},
    ).json()
    assert patched_note["kind"] == "Misconception"
    assert patched_note["text"] == "Clarified note"
    assert client.patch(f"/api/notes/{nid}", json={"text": "   "}).status_code == 400
    assert client.delete(f"/api/notes/{nid}").status_code == 200
    assert client.get(f"/api/modules/{mid}/learning-notes").json()["notes"] == []

    # Log an AI event to ensure module/course deletion preserves budget telemetry with module_id=NULL.
    with app.db() as conn:
        conn.execute(
            "INSERT INTO ai_event(module_id,task,model,usage) VALUES(?,?,?,?)",
            (mid, "guide", "mock", '{"input_tokens":10,"output_tokens":5}'),
        )

    # Delete module cascades remaining section, source (and blob!), session.
    digest = hashlib.sha256(pdf).hexdigest()
    blob_file = tmp_path / "blobs" / digest
    assert blob_file.is_file()
    assert client.delete(f"/api/modules/{mid}").status_code == 200
    assert not blob_file.exists()
    assert client.get(f"/api/modules/{mid}").status_code == 404
    with app.db() as conn:
        ai_row = conn.execute("SELECT module_id FROM ai_event").fetchone()
        assert ai_row is not None and ai_row["module_id"] is None

    # Create another module with a source under the same course, then delete the whole course.
    mid2 = client.post(f"/api/courses/{cid}/modules", json={"name": "Week 2"}).json()["id"]
    pdf2 = b"%PDF-1.4 course delete blob"
    client.post(
        f"/api/modules/{mid2}/sources",
        files={"file": ("ch2.pdf", pdf2, "application/pdf")},
    )
    blob_file2 = tmp_path / "blobs" / hashlib.sha256(pdf2).hexdigest()
    assert blob_file2.is_file()
    assert client.delete(f"/api/courses/{cid}").status_code == 200
    assert not blob_file2.exists()
    assert client.get("/api/courses").json() == []
