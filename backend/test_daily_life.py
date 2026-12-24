"""Comprehensive tests for daily_life.py: init_db, timezones, CRUD, signals, and today-summary."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

import app
import continuous_learning
import daily_life
import db as db_store


def _make_client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "academic.sqlite"
    fit_dir = tmp_path / "fitness-data"
    fit_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("PERSONAL_OS_FITNESS_DIR", str(fit_dir))
    monkeypatch.setenv("PERSONAL_OS_FITNESS_GOALS_PATH", str(tmp_path / "fitness-goals.json"))
    monkeypatch.setattr(app, "DB", db_file)
    db_store.init_db(db_file)
    daily_life.init_db()
    continuous_learning.init_db()
    return TestClient(app.app)


def test_init_db_sets_wal_and_requests_run_zero_ddl(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    life_db = tmp_path / "daily-life.sqlite"
    assert life_db.exists()

    # Check WAL mode was enabled by init_db
    conn = sqlite3.connect(life_db)
    try:
        mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
        assert mode.lower() == "wal"
    finally:
        conn.close()

    # Trace SQL statements on a normal request to verify ZERO CREATE TABLE / PRAGMA table_info
    traced_sql: list[str] = []
    real_connect = sqlite3.connect

    def traced_connect(*args, **kwargs):
        c = real_connect(*args, **kwargs)
        c.set_trace_callback(traced_sql.append)
        return c

    monkeypatch.setattr(daily_life.sqlite3, "connect", traced_connect)
    res = client.get("/api/life/today")
    assert res.status_code == 200
    assert traced_sql, "Expected SQL statements to be traced"
    for stmt in traced_sql:
        upper = stmt.upper()
        assert "CREATE TABLE" not in upper, f"Unexpected per-request DDL: {stmt}"
        assert "PRAGMA TABLE_INFO" not in upper, f"Unexpected per-request PRAGMA: {stmt}"


def test_dynamic_timezone_query_header_and_fallback(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    # Query param takes precedence
    r_tokyo = client.get("/api/life/today", params={"tz": "Asia/Tokyo"})
    assert r_tokyo.status_code == 200
    assert r_tokyo.json()["timezone"] == "Asia/Tokyo"
    assert r_tokyo.json()["day"] == datetime.now(ZoneInfo("Asia/Tokyo")).date().isoformat()

    # X-Timezone header works when query param omitted
    r_la = client.get("/api/life/today", headers={"X-Timezone": "America/Los_Angeles"})
    assert r_la.status_code == 200
    assert r_la.json()["timezone"] == "America/Los_Angeles"
    assert r_la.json()["day"] == datetime.now(ZoneInfo("America/Los_Angeles")).date().isoformat()

    # Invalid timezone safely falls back to America/New_York
    r_bad = client.get("/api/life/today", params={"tz": "Mars/Olympus_Mons"})
    assert r_bad.status_code == 200
    assert r_bad.json()["timezone"] == "America/New_York"

    # Meditation endpoint respects ?tz=
    r_med = client.get("/api/life/meditation", params={"tz": "Europe/London"})
    assert r_med.status_code == 200
    assert r_med.json()["timezone"] == "Europe/London"
    assert r_med.json()["today"] == datetime.now(ZoneInfo("Europe/London")).date().isoformat()


def test_routine_crud_and_builtin_delete_protection(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    routines = client.get("/api/life/routines").json()
    assert len(routines) == 5
    assert [r["domain"] for r in routines] == ["meditation", "learning", "coursework", "dojo", "fitness"]
    builtin_id = routines[0]["id"]
    assert routines[0]["domain"] is not None

    # Deleting a built-in domain routine returns 400
    del_builtin = client.delete(f"/api/life/routines/{builtin_id}")
    assert del_builtin.status_code == 400
    assert "disable" in del_builtin.json()["detail"].lower()

    # Create a custom routine
    created = client.post(
        "/api/life/routines",
        json={"title": "Evening walk", "weekdays": [0, 1, 2, 3, 4, 5, 6], "enabled": True},
    )
    assert created.status_code == 200
    custom_id = created.json()["id"]

    # Update custom routine
    upd = client.put(
        f"/api/life/routines/{custom_id}",
        json={"title": "Sunset walk", "weekdays": [0, 2, 4], "enabled": True},
    )
    assert upd.status_code == 200

    # Ensure custom routine can be deleted cleanly even if referenced in daily_item
    today_str = client.get("/api/life/today").json()["day"]
    with daily_life.db() as c:
        c.execute(
            "INSERT OR IGNORE INTO daily_item(day,routine_id,title,domain,status,position) VALUES(?,?,?,NULL,'pending',9)",
            (today_str, custom_id, "Sunset walk"),
        )
    del_custom = client.delete(f"/api/life/routines/{custom_id}")
    assert del_custom.status_code == 200
    assert del_custom.json() == {"ok": True}

    remaining_ids = [r["id"] for r in client.get("/api/life/routines").json()]
    assert custom_id not in remaining_ids

    # Deleting non-existent routine returns 404
    assert client.delete("/api/life/routines/99999").status_code == 404


def test_meditation_crud_and_streak_calculation(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    now_day = datetime.now(ZoneInfo(tz)).date()
    yesterday = (now_day - timedelta(days=1)).isoformat()
    two_days_ago = (now_day - timedelta(days=2)).isoformat()
    tomorrow = (now_day + timedelta(days=1)).isoformat()

    # Future date rejected
    assert (
        client.post(
            "/api/life/meditation",
            params={"tz": tz},
            json={"day": tomorrow, "seconds": 600},
        ).status_code
        == 400
    )

    # Add 3 consecutive days ending today -> streak 3, auto-completes meditation on Today
    s1 = client.post(
        "/api/life/meditation",
        params={"tz": tz},
        json={"day": two_days_ago, "seconds": 600, "technique": "Body scan", "before": 2, "after": 4},
    ).json()["id"]
    s2 = client.post(
        "/api/life/meditation",
        params={"tz": tz},
        json={"day": yesterday, "seconds": 900, "technique": "Breath awareness", "notes": "Calm", "tags": "focus"},
    ).json()["id"]
    s3 = client.post(
        "/api/life/meditation",
        params={"tz": tz},
        json={"day": now_day.isoformat(), "seconds": 1200, "technique": "Mindfulness", "notes": "Clear", "tags": "morning", "before": 3, "after": 5},
    ).json()["id"]

    med = client.get("/api/life/meditation", params={"tz": tz}).json()
    assert med["streak"] == 3
    assert med["longest"] == 3
    assert len(med["entries"]) == 3
    assert len(med["calendar"]) == 28

    # Today's meditation item should be auto-completed
    today_items = {i["domain"]: i["status"] for i in client.get("/api/life/today", params={"tz": tz}).json()["items"]}
    assert today_items["meditation"] == "done"

    # PATCH meditation entry (update technique, notes, tags, calmness; clear before to None)
    patched = client.patch(
        f"/api/life/meditation/{s3}",
        params={"tz": tz},
        json={
            "technique": "Loving-kindness",
            "notes": "Updated reflection",
            "tags": "morning, gratitude",
            "before": None,
            "after": 5,
        },
    )
    assert patched.status_code == 200
    body = patched.json()
    assert body["technique"] == "Loving-kindness"
    assert body["notes"] == "Updated reflection"
    assert body["tags"] == "morning, gratitude"
    assert body["before"] is None
    assert body["after"] == 5

    # DELETE middle session breaks streak from 3 down to 1 (today only)
    assert client.delete(f"/api/life/meditation/{s2}").status_code == 200
    med_after = client.get("/api/life/meditation", params={"tz": tz}).json()
    assert med_after["streak"] == 1
    assert len(med_after["entries"]) == 2
    assert {e["id"] for e in med_after["entries"]} == {s1, s3}

    assert client.delete("/api/life/meditation/99999").status_code == 404
    assert client.patch("/api/life/meditation/99999", json={"notes": "x"}).status_code == 404


def test_mindfulness_resources_crud(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    # Unsafe URL rejected
    bad = client.post(
        "/api/life/mindfulness-resources",
        json={"title": "Bad link", "url": "javascript:alert(1)", "kind": "Article"},
    )
    assert bad.status_code == 400

    # Create
    rid = client.post(
        "/api/life/mindfulness-resources",
        json={
            "title": "Wherever You Go, There You Are",
            "url": "https://example.com/mindfulness",
            "kind": "Book",
            "notes": "Classic introduction",
        },
    ).json()["id"]

    # Read
    items = client.get("/api/life/mindfulness-resources").json()
    assert len(items) == 1
    assert items[0]["id"] == rid

    # Patch
    upd = client.patch(
        f"/api/life/mindfulness-resources/{rid}",
        json={"title": "Full Catastrophe Living", "kind": "Audio", "notes": "Updated notes"},
    )
    assert upd.status_code == 200
    assert upd.json()["title"] == "Full Catastrophe Living"
    assert upd.json()["kind"] == "Audio"
    assert upd.json()["notes"] == "Updated notes"
    assert upd.json()["url"] == "https://example.com/mindfulness"

    # Delete
    assert client.delete(f"/api/life/mindfulness-resources/{rid}").status_code == 200
    assert client.get("/api/life/mindfulness-resources").json() == []
    assert client.delete(f"/api/life/mindfulness-resources/{rid}").status_code == 404


def test_signal_auto_completes_and_respects_explicit_skip(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    tz = "America/New_York"

    snap = client.get("/api/life/today", params={"tz": tz}).json()
    by_domain = {i["domain"]: i for i in snap["items"]}
    assert by_domain["coursework"]["status"] == "pending"
    assert by_domain["dojo"]["status"] == "pending"

    # Explicitly skip dojo
    skip_res = client.put(
        f"/api/life/today/{by_domain['dojo']['routine_id']}",
        params={"tz": tz},
        json={"day": snap["day"], "status": "skipped"},
    )
    assert skip_res.status_code == 200

    # Signal both coursework and dojo
    daily_life.signal("coursework", "exercise:1:1", tz=tz)
    daily_life.signal("dojo", "dojo:1", tz=tz)

    after = {
        i["domain"]: i["status"]
        for i in client.get("/api/life/today", params={"tz": tz}).json()["items"]
    }
    assert after["coursework"] == "done"
    assert after["dojo"] == "skipped"


def test_today_summary_live_aggregation(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    now_day = datetime.now(ZoneInfo(tz)).date()

    # 1. Seed meditation entry
    client.post(
        "/api/life/meditation",
        params={"tz": tz},
        json={"day": now_day.isoformat(), "seconds": 900, "technique": "Breath awareness"},
    )

    # 2. Seed academic course, module, section, question, exam, and review task via failed drill
    cid = client.post("/api/courses", json={"name": "Calc III"}).json()["id"]
    mid = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 10 — Stokes"}).json()["id"]
    sid = client.post(f"/api/modules/{mid}/sections", json={"name": "Curl & Flux"}).json()["id"]
    drill = client.post(
        f"/api/modules/{mid}/drills",
        json={
            "label": "Stokes Drill 1",
            "group_name": "Stokes",
            "statement": "Compute flux across hemisphere.",
            "solution": "2 pi",
            "drill_tier": "apply",
            "scaffolding": "standard",
        },
    ).json()
    sess_id = client.post(
        f"/api/modules/{mid}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring"},
    ).json()["id"]
    client.put(
        f"/api/sessions/{sess_id}/items/{drill['id']}",
        json={
            "result": "Incorrect",
            "confidence_pre": 5,
            "duration_seconds": 120,
            "error_tag": "setup_blindness",
            "mistake_note": "Flipped normal orientation",
        },
    )
    client.post(f"/api/sessions/{sess_id}/finish", json={"outcome": "Needs relearning"})

    exam_date = (now_day + timedelta(days=14)).isoformat()
    client.post(
        f"/api/courses/{cid}/exams",
        json={"title": "Midterm 2", "exam_date": exam_date, "module_ids": [mid]},
    )

    # 3. Log continuous learning minutes + video playback
    paths = client.get("/api/learning/paths").json()
    pid = paths[0]["id"]
    first_task = client.get(f"/api/learning/paths/{pid}").json()["tasks"][0]
    client.post(
        f"/api/learning/tasks/{first_task['id']}/progress",
        params={"tz": tz},
        json={"done": False, "minutes": 25, "resume": "18:40"},
    )
    client.put(
        f"/api/learning/tasks/{first_task['id']}/playback",
        params={"tz": tz},
        json={"seconds": 1120, "url": first_task["url"]},
    )

    # 4. Call GET /api/life/today-summary
    res = client.get("/api/life/today-summary", params={"tz": tz})
    assert res.status_code == 200
    data = res.json()

    assert data["day"] == now_day.isoformat()
    assert data["timezone"] == tz
    assert len(data["items"]) == 5
    assert "fitness" in data

    # Meditation summary
    assert data["meditation"]["streak"] == 1
    assert data["meditation"]["month_sessions"] == 1
    assert data["meditation"]["last_seconds"] == 900
    assert data["meditation"]["suggested_minutes"] == 15

    # Coursework summary
    assert data["coursework"]["open_review_tasks"] >= 1
    assert data["coursework"]["open_p0_tasks"] >= 1
    assert data["coursework"]["active_course_id"] == cid
    assert data["coursework"]["active_course_name"] == "Calc III"
    assert data["coursework"]["active_module_id"] == mid
    assert data["coursework"]["active_module_name"] == "Module 10 — Stokes"

    # Dojo summary
    assert data["dojo"]["due_count"] >= 1
    assert data["dojo"]["next_exam_title"] == "Midterm 2"
    assert data["dojo"]["next_exam_days"] in (13, 14, 15)  # tolerant across UTC/local midnight
    assert data["dojo"]["micro_spar_course_id"] == cid
    assert mid in data["dojo"]["micro_spar_module_ids"]
    assert data["dojo"]["micro_spar_quota"] >= 1

    # Continuous Learning summary
    assert data["learning"]["active_path_id"] == pid
    assert data["learning"]["next_task_id"] == first_task["id"]
    assert data["learning"]["next_task_title"] == first_task["title"]
    assert data["learning"]["next_task_kind"] == "Video"
    assert data["learning"]["playback_seconds"] == 1120
    assert data["learning"]["resume"] == "18:40"
    assert data["learning"]["today_minutes"] == 25
    assert data["learning"]["daily_minutes"] == 60

    # 7-day rhythm strip
    assert len(data["recent_days"]) == 7
    assert data["recent_days"][-1]["day"] == now_day.isoformat()
    assert data["recent_days"][-1]["total"] == 5
    assert data["recent_days"][-1]["done"] >= 2  # meditation + learning + dojo


def test_additive_fitness_migration_preserves_existing_routines(tmp_path, monkeypatch):
    """Existing 4-routine daily-life DB upgrades cleanly by appending Fitness at the end."""
    db_file = tmp_path / "academic.sqlite"
    life_db = tmp_path / "daily-life.sqlite"
    fit_dir = tmp_path / "fitness-data"
    fit_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("PERSONAL_OS_FITNESS_DIR", str(fit_dir))
    monkeypatch.setenv("PERSONAL_OS_FITNESS_GOALS_PATH", str(tmp_path / "fitness-goals.json"))
    monkeypatch.setattr(app, "DB", db_file)

    # Create pre-fitness DB state (only defaults-v1 with 4 built-in + 1 custom routine)
    conn = sqlite3.connect(life_db)
    try:
        conn.executescript(daily_life.SCHEMA_SQL)
        conn.executemany(
            "INSERT INTO routine(domain,title,position) VALUES(?,?,?)",
            [
                ("meditation", "Meditation", 0),
                ("learning", "Continuous Learning", 1),
                ("coursework", "Coursework", 2),
                ("dojo", "Practice Dojo", 3),
                (None, "Evening Reading", 4),
            ],
        )
        conn.execute("INSERT INTO setup VALUES('defaults-v1')")
        conn.commit()
    finally:
        conn.close()

    daily_life.init_db(life_db)
    db_store.init_db(db_file)
    continuous_learning.init_db()
    client = TestClient(app.app)

    routines = client.get("/api/life/routines").json()
    assert [r["title"] for r in routines] == [
        "Meditation",
        "Continuous Learning",
        "Coursework",
        "Practice Dojo",
        "Evening Reading",
        "Fitness",
    ]
    assert routines[-1]["domain"] == "fitness"
    assert routines[-1]["position"] == 5


def test_workspace_promotion_and_source_deletion(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    path = "/api/workspace"
    spark = dict(kind="Sparks", title="Night walk", fields={"Type": "Idea", "Notes": "Map"})
    key = client.post(path, json=spark).json()
    promote = f"{path}/{key}/promote"
    project = client.post(promote).json()
    assert client.post(promote).json() == project
    entries = client.get(path).json()["entries"]
    assert len(entries) == 2
    assert entries[0]["source"] == key
    assert entries[1]["fields"] == spark["fields"]
    assert client.post(path, json={**spark, "fields": {}}).status_code == 422
    client.delete(f"{path}/{key}")
    assert client.get(path).json()["entries"] == [{**entries[0], "source": None}]
