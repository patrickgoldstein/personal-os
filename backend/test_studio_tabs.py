"""Synthetic integration and migration tests for Reading & Ideas, Lab, and People APIs."""
from __future__ import annotations

import json
import sqlite3
from datetime import date, timedelta

from fastapi.testclient import TestClient

import app
import daily_life


def _make_client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "academic.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    daily_life._INITIALIZED_PATHS.clear()
    app.init_db()
    return TestClient(app.app)


def test_book_highlight_locators_and_legacy_updates(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    book = client.post("/api/studio/books", json={"title": "Synthetic book"}).json()
    legacy = client.post("/api/studio/highlights", json={"quote": "Standalone"}).json()
    payload = {
        "book_id": book["id"], "quote": "A passage", "book_title": "Synthetic book",
        "book_author": "Example", "locator_type": "epub_cfi",
        "locator_value": "epubcfi(/6/2!/4/2,/1:0,/1:9)",
        "locator_label": "Chapter 1", "highlight_color": "teal",
    }
    response = client.post("/api/studio/highlights", json=payload)
    assert response.status_code == 200, response.text
    spark = response.json()
    assert (spark["bookId"], spark["locatorType"], spark["locatorValue"], spark["highlightColor"]) == (
        book["id"], "epub_cfi", payload["locator_value"], "teal"
    )
    # Old clients do not know about locator fields and must not erase them.
    updated = client.put(f"/api/studio/highlights/{spark['id']}", json={
        "bookId": book["id"], "quote": "A passage", "note": "Updated"
    }).json()
    assert updated["locatorValue"] == payload["locator_value"]
    patched = client.patch(f"/api/studio/highlights/{spark['id']}", json={
        "locator_type": "pdf_page", "locator_value": '{"page":18}',
        "locator_label": "Page 18", "highlight_color": "indigo"
    })
    assert patched.status_code == 200, patched.text
    assert patched.json()["locatorValue"] == '{"page":18}'
    assert patched.json()["highlightColor"] == "indigo"
    state = client.get("/api/studio/state").json()
    assert {item["id"] for item in state["highlights"]} == {legacy["id"], spark["id"]}
    assert next(item for item in state["highlights"] if item["id"] == legacy["id"])["locatorType"] is None
    assert client.post("/api/studio/highlights", json={"quote": "Bad", "highlight_color": "red"}).status_code == 422


def test_books_sparks_promote_and_cascade(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    # Reject dangerous cover URLs
    bad = client.post(
        "/api/studio/books",
        json={"title": "Bad Cover", "coverUrl": "javascript:alert(1)"},
    )
    assert bad.status_code == 422

    # Create book with bundled cover preset
    book = client.post(
        "/api/studio/books",
        json={
            "title": "Synthetic Systems",
            "author": "A. Author",
            "category": "nonfiction",
            "format": "Book",
            "status": "reading",
            "currentPage": 40,
            "totalPages": 200,
            "rating": 4,
            "coverUrl": "bundled:ignition",
            "thesis": "Empirical feedback beats paper elegance.",
            "themes": ["Systems", "Iteration"],
        },
    )
    assert book.status_code == 200, book.text
    b = book.json()
    assert b["coverUrl"] == "bundled:ignition"
    assert b["themes"] == ["Systems", "Iteration"]

    # Update book progress & mark finished
    updated = client.put(
        f"/api/studio/books/{b['id']}",
        json={**b, "currentPage": 200, "status": "finished", "rating": 5},
    )
    assert updated.status_code == 200
    assert updated.json()["status"] == "finished"

    # Capture book highlight + standalone spark
    hl = client.post(
        "/api/studio/highlights",
        json={
            "bookId": b["id"],
            "quote": "Measure against physical reality early.",
            "note": "Applies to weekend prototypes.",
            "page": "p. 67",
            "theme": "Systems",
        },
    ).json()
    assert hl["bookId"] == b["id"]
    assert hl["reviewCount"] == 0

    reviewed = client.post(f"/api/studio/highlights/{hl['id']}/review").json()
    assert reviewed["reviewCount"] == 1
    assert reviewed["lastReviewed"]

    # Promote spark to Lab (idempotent)
    promoted1 = client.post(f"/api/studio/highlights/{hl['id']}/promote").json()
    assert promoted1["created"] is True
    lab_item = promoted1["item"]
    assert lab_item["sourceHighlightId"] == hl["id"]
    assert "Synthetic Systems" in lab_item["notes"]

    promoted2 = client.post(f"/api/studio/highlights/{hl['id']}/promote").json()
    assert promoted2["created"] is False
    assert promoted2["item"]["id"] == lab_item["id"]

    # Search finds book, spark, and lab item by title
    hits = client.get("/api/search", params={"q": "Synthetic Systems"}).json()["items"]
    assert any(h["id"] == f"Reading & Ideas/book:{b['id']}" for h in hits)

    # Deleting book cascades its highlights, while leaving promoted Lab item intact with null source
    assert client.delete(f"/api/studio/books/{b['id']}").status_code == 200
    state = client.get("/api/studio/state").json()
    assert state["books"] == []
    assert state["highlights"] == []
    assert len(state["labItems"]) == 1
    assert state["labItems"][0]["sourceHighlightId"] is None


def test_lab_decisions_people_tasks_events_and_reminders(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    today_iso = client.get("/api/studio/state").json()["today"]
    today_d = date.fromisoformat(today_iso)

    # Create a Lab decision due for review
    dec = client.post(
        "/api/studio/lab",
        json={
            "kind": "decision",
            "title": "Choose Synthetic Track",
            "summary": "Compare two structured options.",
            "domain": "Study",
            "status": "decided",
            "decisionDate": (today_d - timedelta(days=45)).isoformat(),
            "reviewAfterDays": 30,
            "confidence": "high",
            "options": [
                {
                    "id": "opt-a",
                    "name": "Track A",
                    "subtitle": "Hardware & control",
                    "costSummary": "10 courses",
                    "pros": ["Strong rigor"],
                    "cons": ["Heavier math"],
                },
                {
                    "id": "opt-b",
                    "name": "Track B",
                    "subtitle": "Software ML",
                    "costSummary": "10 courses",
                    "pros": ["Faster ramp"],
                    "cons": ["Less systems depth"],
                },
            ],
            "criteria": [
                {"id": "c1", "name": "Rigor", "weight": 5, "scores": {"opt-a": 5, "opt-b": 3}}
            ],
            "chosenOptionId": "opt-a",
            "verdict": "Committed to Track A.",
            "milestones": [
                {"id": "m1", "title": "Enroll", "date": today_iso, "done": False}
            ],
        },
    )
    assert dec.status_code == 200, dec.text
    dec_id = dec.json()["id"]

    # Create a Person with overdue catch-up, birthday in 2 days, and a yearly birthday task
    bday = today_d + timedelta(days=2)
    bday_mmdd = f"{bday.month:02d}-{bday.day:02d}"
    person = client.post(
        "/api/studio/people",
        json={
            "name": "Jordan Rivera",
            "role": "Systems Mentor",
            "company": "Example Labs",
            "location": "Boston, MA",
            "circle": "mentors",
            "cadenceDays": 14,
            "lastContacted": (today_d - timedelta(days=30)).isoformat(),
            "birthday": bday_mmdd,
            "facts": ["Prefers pour-over coffee"],
            "gifts": [{"id": "g1", "title": "Paper notebook", "occasion": "Birthday", "status": "idea"}],
            "tasks": [
                {
                    "id": "t1",
                    "title": "Call Jordan for birthday",
                    "recurrence": "yearly",
                    "anchor": "birthday",
                    "dueDate": "",
                    "daysBefore": 0,
                    "completed": False,
                    "completedYears": [],
                    "notes": "Ask about robotics project",
                }
            ],
        },
    )
    assert person.status_code == 200, person.text
    p = person.json()

    # Check Today reminders surface Decision review + overdue catch-up + upcoming birthday + due task
    rems = client.get("/api/workspace/reminders").json()
    assert any(r["tab"] == "Lab" and r["id"] == dec_id and "Review decision" in r["message"] for r in rems)
    assert any(r["tab"] == "People" and r["id"] == p["id"] and r["message"] == "Time to catch up" for r in rems)
    assert any(r["tab"] == "People" and r["id"] == p["id"] and "Birthday" in r["message"] for r in rems)
    assert any(r["tab"] == "People" and r["id"] == p["id"] and "Person task" in r["message"] for r in rems)

    # Complete decision review -> reminder disappears
    dec_payload = dec.json()
    dec_payload["reviewNotes"] = "Track A has been worth the effort."
    assert client.put(f"/api/studio/lab/{dec_id}", json=dec_payload).status_code == 200

    # Log interaction -> updates lastContacted & askAboutNext -> catch-up reminder disappears
    logged = client.post(
        f"/api/studio/people/{p['id']}/interactions",
        json={
            "date": today_iso,
            "channel": "coffee",
            "summary": "Caught up on spring coursework.",
            "followUp": "Send syllabus next week.",
            "nextAskAbout": "Ask about summer internship panel.",
        },
    )
    assert logged.status_code == 200
    assert logged.json()["person"]["lastContacted"] == today_iso
    assert logged.json()["person"]["askAboutNext"] == "Ask about summer internship panel."

    # Mark yearly task complete for current cycle year -> task reminder disappears
    p_updated = logged.json()["person"]
    p_updated["tasks"][0]["completedYears"] = [bday.year]
    assert client.put(f"/api/studio/people/{p['id']}", json=p_updated).status_code == 200

    rems_after = client.get("/api/workspace/reminders").json()
    assert not any(r["tab"] == "Lab" and r["id"] == dec_id for r in rems_after)
    assert not any(r["tab"] == "People" and r["id"] == p["id"] and r["message"] == "Time to catch up" for r in rems_after)
    assert not any(r["tab"] == "People" and r["id"] == p["id"] and "Person task" in r["message"] for r in rems_after)

    # Create a birthday event for a person with no birthday -> backfills birthday
    p2 = client.post(
        "/api/studio/people",
        json={"name": "Alex Kim", "circle": "peers", "cadenceDays": 30},
    ).json()
    ev = client.post(
        "/api/studio/events",
        json={
            "title": "Alex Kim's Birthday",
            "date": f"{today_d.year}-08-19",
            "time": "",
            "kind": "birthday",
            "personId": p2["id"],
            "recurringYearly": True,
            "notes": "Send card",
        },
    )
    assert ev.status_code == 200
    assert ev.json()["person"]["birthday"] == "08-19"


def test_legacy_workspace_migration_is_lossless_and_idempotent(tmp_path, monkeypatch):
    """Simulate an existing pre-upgrade daily-life.sqlite database and verify clean migration."""
    db_file = tmp_path / "academic.sqlite"
    daily_file = tmp_path / "daily-life.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    daily_life._INITIALIZED_PATHS.clear()

    # Build a legacy daily-life.sqlite containing ONLY pre-upgrade tables and user records
    conn = sqlite3.connect(daily_file)
    conn.executescript(daily_life.SCHEMA_SQL)
    conn.execute("INSERT INTO setup VALUES('defaults-v1')")
    conn.execute("INSERT INTO setup VALUES('fitness-default-v1')")

    # 1. Legacy Fiction book
    conn.execute(
        "INSERT INTO workspace_entry(kind, title, fields) VALUES(?,?,?)",
        (
            "Fiction",
            "Legacy Novel",
            json.dumps({"Shelf": "Reading", "Rating or vibe": "5", "Favorite moments": "Chapter 4 river scene"}),
        ),
    )
    # 2. Legacy Nonfiction book with quotes
    conn.execute(
        "INSERT INTO workspace_entry(kind, title, fields) VALUES(?,?,?)",
        (
            "Nonfiction",
            "Legacy Engineering Text",
            json.dumps(
                {
                    "Format": "Book",
                    "Shelf": "Finished",
                    "Progress": "240/240",
                    "Takeaways": "Test hardware early.",
                    "Quotes or highlights": "Physics always wins.",
                }
            ),
        ),
    )
    # 3. Legacy Spark + promoted Project
    spark_id = conn.execute(
        "INSERT INTO workspace_entry(kind, title, fields) VALUES(?,?,?)",
        ("Sparks", "Build a sensor rig", json.dumps({"Type": "Idea", "Notes": "Weekend prototype"})),
    ).lastrowid
    conn.execute(
        "INSERT INTO workspace_entry(kind, title, fields, source) VALUES(?,?,?,?)",
        (
            "Projects",
            "Build a sensor rig",
            json.dumps({"Status": "Active", "Next step": "Order IMU", "Lessons": "Keep wiring simple"}),
            spark_id,
        ),
    )
    # 4. Legacy Decision due for review
    conn.execute(
        "INSERT INTO workspace_entry(kind, title, fields) VALUES(?,?,?)",
        (
            "Decisions",
            "Legacy Decision",
            json.dumps(
                {
                    "Decision date": "2020-01-01",
                    "Context": "Pick a focus",
                    "Options": "Option One\nOption Two",
                    "Expected outcome": "Deep mastery",
                    "Confidence": "High",
                    "Review after": "30 days",
                    "Review notes": "",
                }
            ),
        ),
    )
    # 5. Legacy Contact with interaction log & overdue cadence
    conn.execute(
        "INSERT INTO workspace_entry(kind, title, fields) VALUES(?,?,?)",
        (
            "Contacts",
            "Legacy Mentor",
            json.dumps(
                {
                    "Circle": "Mentor",
                    "Tags": "robotics",
                    "Last catch-up": "2020-02-01",
                    "Cadence (days)": "30",
                    "Life notes": "Lives in Baltimore\nLoves espresso",
                    "Birthday": "2000-05-10",
                    "Gift ideas": "Hardcover book",
                    "Interaction log": "2020-02-01 · Great coffee chat",
                }
            ),
        ),
    )
    # 6. Future PR #11 Reflections entry (must be left untouched in workspace_entry!)
    conn.execute(
        "INSERT INTO workspace_entry(kind, title, fields) VALUES(?,?,?)",
        (
            "Reflections",
            "Philosophical Inquiry",
            json.dumps({"Original question": "What endures?"}),
        ),
    )
    conn.commit()
    conn.close()

    # Run upgrade init twice to prove idempotency
    app.init_db()
    daily_life._INITIALIZED_PATHS.clear()
    app.init_db()

    client = TestClient(app.app)
    state = client.get("/api/studio/state").json()

    assert len(state["books"]) == 2
    fiction = next(b for b in state["books"] if b["title"] == "Legacy Novel")
    assert fiction["category"] == "fiction"
    assert fiction["rating"] == 5
    assert fiction["takeaways"] == "Chapter 4 river scene"

    nonfic = next(b for b in state["books"] if b["title"] == "Legacy Engineering Text")
    assert nonfic["status"] == "finished"
    assert nonfic["currentPage"] == 240
    assert nonfic["totalPages"] == 240

    # 1 highlight from Nonfiction quote + 1 standalone Spark
    assert len(state["highlights"]) == 2
    standalone = next(h for h in state["highlights"] if h["bookId"] is None)
    assert standalone["quote"] == "Build a sensor rig"

    # 2 Lab items (promoted Project + Legacy Decision)
    assert len(state["labItems"]) == 2
    promoted_proj = next(i for i in state["labItems"] if i["title"] == "Build a sensor rig")
    assert promoted_proj["sourceHighlightId"] == standalone["id"]

    dec = next(i for i in state["labItems"] if i["title"] == "Legacy Decision")
    assert dec["kind"] == "decision"
    assert len(dec["options"]) == 2
    assert dec["reviewAfterDays"] == 30

    # 1 Contact + 1 parsed interaction
    assert len(state["people"]) == 1
    mentor = state["people"][0]
    assert mentor["name"] == "Legacy Mentor"
    assert mentor["circle"] == "mentors"
    assert len(mentor["gifts"]) == 1
    assert len(state["interactions"]) == 1
    assert "Great coffee chat" in state["interactions"][0]["summary"]

    # Reminders must NOT duplicate migrated rows
    rems = client.get("/api/workspace/reminders").json()
    dec_rems = [r for r in rems if r["title"] == "Legacy Decision"]
    mentor_rems = [r for r in rems if r["title"] == "Legacy Mentor" and r["message"] == "Time to catch up"]
    assert len(dec_rems) == 1
    assert len(mentor_rems) == 1

    # Deleting migrated contact removes its reminder (does not resurrect legacy row)
    assert client.delete(f"/api/studio/people/{mentor['id']}").status_code == 200
    rems_after_del = client.get("/api/workspace/reminders").json()
    assert not any(r["title"] == "Legacy Mentor" for r in rems_after_del)

    # Reflections row in workspace_entry remains intact
    with daily_life.db() as c:
        ref = c.execute(
            "SELECT title FROM workspace_entry WHERE kind='Reflections'"
        ).fetchone()
        assert ref is not None and ref["title"] == "Philosophical Inquiry"
