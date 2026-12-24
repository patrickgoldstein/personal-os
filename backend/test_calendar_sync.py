"""Tests for local Apple Calendar & .ics schedule integration (backend/calendar_sync.py)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import sqlite3
import subprocess
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

import app
import calendar_sync
import continuous_learning
import daily_life
import db as db_store


def _make_client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "academic.sqlite"
    fit_dir = tmp_path / "fitness-data"
    fit_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("PERSONAL_OS_FITNESS_DIR", str(fit_dir))
    monkeypatch.setenv("PERSONAL_OS_FITNESS_GOALS_PATH", str(tmp_path / "fitness-goals.json"))
    monkeypatch.delenv("PERSONAL_OS_CALENDAR_FIXTURE", raising=False)
    monkeypatch.setattr(app, "DB", db_file)
    db_store.init_db(db_file)
    daily_life.init_db()
    continuous_learning.init_db()
    return TestClient(app.app)


def test_calendar_endpoints_run_zero_per_request_ddl(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    fixture = {
        "status": "ok",
        "calendars": [{"name": "Work", "color": "#4d718f"}],
        "events": [
            {
                "id": "e1",
                "title": "Deep Work Block",
                "day_offset": 0,
                "start_time": "10:00",
                "end_time": "11:00",
                "calendar": "Work",
            }
        ],
    }
    monkeypatch.setenv("PERSONAL_OS_CALENDAR_FIXTURE", json.dumps(fixture))

    traced_sql: list[str] = []
    real_connect = sqlite3.connect

    def traced_connect(*args, **kwargs):
        conn = real_connect(*args, **kwargs)
        conn.set_trace_callback(traced_sql.append)
        return conn

    monkeypatch.setattr(db_store.sqlite3, "connect", traced_connect)

    r1 = client.get("/api/calendar/today", headers={"X-Timezone": "America/New_York"})
    assert r1.status_code == 200
    r2 = client.put(
        "/api/calendar/settings",
        json={"disabled_calendars": []},
        headers={"X-Timezone": "America/New_York"},
    )
    assert r2.status_code == 200
    assert traced_sql, "Expected SQL statements to be traced"
    for stmt in traced_sql:
        upper = stmt.upper()
        assert "CREATE TABLE" not in upper, f"Unexpected per-request DDL: {stmt}"
        assert "PRAGMA TABLE_INFO" not in upper, f"Unexpected per-request PRAGMA: {stmt}"


def test_ics_parsing_timed_all_day_multiday_timezones_and_rrule():
    zone = ZoneInfo("America/New_York")
    window_start = datetime(2026, 12, 20, 0, 0, tzinfo=zone)
    window_end = datetime(2026, 12, 28, 0, 0, tzinfo=zone)

    sample_ics = (
        "BEGIN:VCALENDAR\r\n"
        "VERSION:2.0\r\n"
        "X-WR-CALNAME:Grad\\, School\r\n"
        "X-APPLE-CALENDAR-COLOR:#3b82f6\r\n"
        # 1. UTC timed event (14:00Z = 09:00 EST) with folded line & escaped comma
        "BEGIN:VEVENT\r\n"
        "UID:utc-1\r\n"
        "SUMMARY:Analysis Lecture\\, Part \r\n"
        " Two\r\n"
        "LOCATION:Hall 204\\; North\r\n"
        "DTSTART:20261221T140000Z\r\n"
        "DTEND:20261221T153000Z\r\n"
        "END:VEVENT\r\n"
        # 2. All-day multi-day event (Dec 21 and Dec 22; exclusive DTEND Dec 23)
        "BEGIN:VEVENT\r\n"
        "UID:allday-1\r\n"
        "SUMMARY:Winter Reading Days\r\n"
        "DTSTART;VALUE=DATE:20261221\r\n"
        "DTEND;VALUE=DATE:20261223\r\n"
        "END:VEVENT\r\n"
        # 3. Windows timezone timed event + DURATION fallback
        "BEGIN:VEVENT\r\n"
        "UID:tz-win-1\r\n"
        "SUMMARY:Advisor Sync\r\n"
        "DTSTART;TZID=Eastern Standard Time:20261222T130000\r\n"
        "DURATION:PT45M\r\n"
        "END:VEVENT\r\n"
        # 4. Weekly recurring event on MO & WE starting earlier, with EXDATE skipping Dec 23
        "BEGIN:VEVENT\r\n"
        "UID:rec-1\r\n"
        "SUMMARY:Morning Standup\r\n"
        "DTSTART;TZID=America/New_York:20261207T083000\r\n"
        "DTEND;TZID=America/New_York:20261207T090000\r\n"
        "RRULE:FREQ=WEEKLY;BYDAY=MO,WE\r\n"
        "EXDATE;TZID=America/New_York:20261223T083000\r\n"
        "END:VEVENT\r\n"
        # 5. Cancelled event (should be ignored)
        "BEGIN:VEVENT\r\n"
        "UID:cancel-1\r\n"
        "STATUS:CANCELLED\r\n"
        "SUMMARY:Cancelled Talk\r\n"
        "DTSTART:20261221T160000Z\r\n"
        "DTEND:20261221T170000Z\r\n"
        "END:VEVENT\r\n"
        "END:VCALENDAR\r\n"
    )

    meta, events = calendar_sync.parse_ics_content(
        sample_ics,
        zone=zone,
        window_start=window_start,
        window_end=window_end,
        default_calendar_name="",
    )

    assert meta["name"] == "Grad, School"
    assert meta["color"] == "#3b82f6"

    titles = [e["title"] for e in events]
    assert "Cancelled Talk" not in titles
    assert "Analysis Lecture, Part Two" in titles
    assert "Winter Reading Days" in titles
    assert "Advisor Sync" in titles

    lecture = next(e for e in events if e["title"] == "Analysis Lecture, Part Two")
    assert lecture["all_day"] is False
    assert lecture["location"] == "Hall 204; North"
    assert datetime.fromisoformat(lecture["start"]).hour == 9
    assert datetime.fromisoformat(lecture["end"]).hour == 10
    assert datetime.fromisoformat(lecture["end"]).minute == 30

    advisor = next(e for e in events if e["title"] == "Advisor Sync")
    assert datetime.fromisoformat(advisor["start"]).hour == 13
    assert datetime.fromisoformat(advisor["end"]).minute == 45

    # Recurring standup should appear on Mon Dec 21, skip Wed Dec 23 (EXDATE), not appear outside window
    standups = [e for e in events if e["title"] == "Morning Standup"]
    standup_dates = [datetime.fromisoformat(e["start"]).date().isoformat() for e in standups]
    assert standup_dates == ["2026-12-21"]

    # Multi-day all-day event appears on Dec 21 and Dec 22, NOT Dec 23
    snap = {"status": "ok", "source": "ics", "calendars": [meta], "events": events, "synced_at": "2026-12-21T13:00:00+00:00"}
    proj = calendar_sync.project_schedule(
        snapshot=snap,
        settings={"auto_sync_enabled": True, "disabled_calendars": [], "ics_feeds": []},
        zone=zone,
        now=datetime(2026, 12, 21, 9, 30, tzinfo=zone),
        days=4,
    )
    assert any(e["title"] == "Winter Reading Days" and e["all_day"] for e in proj["today_events"])
    dec22 = next(d for d in proj["upcoming_days"] if d["date"] == "2026-12-22")
    dec23 = next(d for d in proj["upcoming_days"] if d["date"] == "2026-12-23")
    assert any(e["title"] == "Winter Reading Days" for e in dec22["events"])
    assert not any(e["title"] == "Winter Reading Days" for e in dec23["events"])


def test_free_focus_blocks_computation_merges_overlaps_and_respects_bounds():
    zone = ZoneInfo("America/New_York")
    now = datetime(2026, 12, 21, 10, 2, tzinfo=zone)  # rounds up to 10:05

    today_events = [
        # All-day event should NOT consume focus time
        {
            "id": "a1",
            "title": "Holiday",
            "start": datetime(2026, 12, 21, 0, 0, tzinfo=zone).isoformat(),
            "end": datetime(2026, 12, 22, 0, 0, tzinfo=zone).isoformat(),
            "all_day": True,
        },
        # Past event before now
        {
            "id": "p1",
            "title": "Early Run",
            "start": datetime(2026, 12, 21, 8, 0, tzinfo=zone).isoformat(),
            "end": datetime(2026, 12, 21, 9, 0, tzinfo=zone).isoformat(),
            "all_day": False,
        },
        # Overlapping midday block: 11:00–12:30 and 12:00–13:30 => merged 11:00–13:30
        {
            "id": "m1",
            "title": "Meeting A",
            "start": datetime(2026, 12, 21, 11, 0, tzinfo=zone).isoformat(),
            "end": datetime(2026, 12, 21, 12, 30, tzinfo=zone).isoformat(),
            "all_day": False,
        },
        {
            "id": "m2",
            "title": "Meeting B",
            "start": datetime(2026, 12, 21, 12, 0, tzinfo=zone).isoformat(),
            "end": datetime(2026, 12, 21, 13, 30, tzinfo=zone).isoformat(),
            "all_day": False,
        },
        # Short 20-minute gap after 13:30 (13:30–13:50) -> ignored (< 30m)
        {
            "id": "m3",
            "title": "Quick Sync",
            "start": datetime(2026, 12, 21, 13, 50, tzinfo=zone).isoformat(),
            "end": datetime(2026, 12, 21, 15, 0, tzinfo=zone).isoformat(),
            "all_day": False,
        },
    ]

    blocks = calendar_sync.compute_free_blocks(today_events=today_events, now=now, zone=zone)
    assert len(blocks) == 2
    assert blocks[0]["duration_minutes"] == 55  # 10:05 – 11:00
    assert blocks[1]["duration_minutes"] == 360  # 15:00 – 21:00
    assert "3:00 PM" in blocks[1]["label"] and "9:00 PM" in blocks[1]["label"]

    # After 21:00, no free focus blocks remain today
    late = datetime(2026, 12, 21, 21, 15, tzinfo=zone)
    assert calendar_sync.compute_free_blocks(today_events=today_events, now=late, zone=zone) == []


def test_settings_calendar_filtering_persistence_and_ics_url_validation(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    fixture = {
        "status": "ok",
        "calendars": [
            {"name": "Work", "color": "#4d718f"},
            {"name": "Birthdays", "color": "#a85c4c"},
        ],
        "events": [
            {
                "id": "w1",
                "title": "Sprint Planning",
                "day_offset": 0,
                "start_time": "11:00",
                "end_time": "12:00",
                "calendar": "Work",
                "location": "Room 3B",
            },
            {
                "id": "b1",
                "title": "Alex's Birthday",
                "day_offset": 0,
                "all_day": True,
                "calendar": "Birthdays",
            },
            {
                "id": "w2",
                "title": "Design Critique",
                "day_offset": 1,
                "start_time": "14:00",
                "end_time": "15:00",
                "calendar": "Work",
            },
        ],
    }
    monkeypatch.setenv("PERSONAL_OS_CALENDAR_FIXTURE", json.dumps(fixture))

    initial = client.get("/api/calendar/today", headers={"X-Timezone": "America/New_York"})
    assert initial.status_code == 200
    body = initial.json()
    assert body["status"] == "ok"
    assert body["source"] == "fixture"
    assert len(body["today_events"]) == 2
    assert len(body["upcoming_days"]) == 6
    assert body["upcoming_days"][0]["event_count"] == 1

    # Hide Birthdays calendar and confirm persistence
    upd = client.put(
        "/api/calendar/settings",
        json={"disabled_calendars": ["Birthdays"]},
        headers={"X-Timezone": "America/New_York"},
    )
    assert upd.status_code == 200
    upd_body = upd.json()
    assert [e["title"] for e in upd_body["today_events"]] == ["Sprint Planning"]
    cal_map = {c["name"]: c["enabled"] for c in upd_body["calendars"]}
    assert cal_map == {"Work": True, "Birthdays": False}

    # Verify persistence on fresh GET
    after = client.get("/api/calendar/today", headers={"X-Timezone": "America/New_York"}).json()
    assert [e["title"] for e in after["today_events"]] == ["Sprint Planning"]
    assert after["settings"]["disabled_calendars"] == ["Birthdays"]

    # Invalid .ics URL schemes are rejected cleanly with 400
    for bad_url in (
        "file:///etc/passwd",
        "javascript:alert(1)",
        "ftp://example.com/cal.ics",
        "https://user:pass@example.com/cal.ics",
        "not-a-url",
    ):
        bad = client.put(
            "/api/calendar/settings",
            json={"ics_feeds": [{"name": "Bad", "url": bad_url, "enabled": True}]},
        )
        assert bad.status_code == 400, f"Expected 400 for {bad_url}, got {bad.status_code}"

    # Global Cmd+K search finds enabled cached calendar events and excludes hidden ones
    search_hit = client.get("/api/search", params={"q": "Sprint Planning"}).json()
    assert any(item["kind"] == "calendar_event" and item["title"] == "Sprint Planning" for item in search_hit["items"])
    search_hidden = client.get("/api/search", params={"q": "Alex's Birthday"}).json()
    assert not any(item["kind"] == "calendar_event" for item in search_hidden["items"])


def test_cache_ttl_avoids_redundant_syncs_and_refresh_forces_sync(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    zone = ZoneInfo("America/New_York")
    today_iso = datetime.now(zone).date().isoformat()
    calls = {"count": 0}

    def fake_apple_fetch(*, window_start, window_end, skip_calendars=None, timeout=6.0):
        calls["count"] += 1
        title = "First Sync Meeting" if calls["count"] == 1 else "Refreshed Sync Meeting"
        return {
            "status": "ok",
            "message": "",
            "hint": "",
            "calendars": [{"name": "Work", "color": "#4d718f", "source": "apple_calendar"}],
            "events": [
                {
                    "id": f"ev-{calls['count']}",
                    "title": title,
                    "start": f"{today_iso}T14:00:00-05:00",
                    "end": f"{today_iso}T15:00:00-05:00",
                    "all_day": False,
                    "calendar": "Work",
                    "calendar_color": "#4d718f",
                    "location": "Studio",
                    "source": "apple_calendar",
                }
            ],
        }

    monkeypatch.setattr(calendar_sync, "fetch_apple_calendar", fake_apple_fetch)

    r1 = client.get("/api/calendar/today", headers={"X-Timezone": "America/New_York"})
    assert r1.status_code == 200
    assert calls["count"] == 1
    assert r1.json()["today_events"][0]["title"] == "First Sync Meeting"

    # Second GET uses SQLite cache without calling fetch_apple_calendar again
    r2 = client.get("/api/calendar/today", headers={"X-Timezone": "America/New_York"})
    assert r2.status_code == 200
    assert calls["count"] == 1
    assert r2.json()["today_events"][0]["title"] == "First Sync Meeting"

    # Explicit POST /api/calendar/refresh forces immediate resync
    r3 = client.post("/api/calendar/refresh", headers={"X-Timezone": "America/New_York"})
    assert r3.status_code == 200
    assert calls["count"] == 2
    assert r3.json()["today_events"][0]["title"] == "Refreshed Sync Meeting"


def test_graceful_permission_needed_timeout_and_linux_unconfigured(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    # 1. Permission needed from Apple Calendar returns HTTP 200 with structured status + hint
    monkeypatch.setattr(
        calendar_sync,
        "fetch_apple_calendar",
        lambda **kwargs: {
            "status": "permission_needed",
            "message": "macOS blocked access to Apple Calendar.",
            "hint": "Allow Calendar access in System Settings or paste an .ics link.",
            "calendars": [],
            "events": [],
        },
    )
    r_perm = client.post("/api/calendar/refresh")
    assert r_perm.status_code == 200
    assert r_perm.json()["status"] == "permission_needed"
    assert "System Settings" in r_perm.json()["hint"]

    # 2. Subprocess timeout in real fetch_apple_calendar returns structured unavailable (never 500)
    monkeypatch.undo()
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(calendar_sync.sys, "platform", "darwin")

    def raise_timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired(cmd="osascript", timeout=6.0)

    monkeypatch.setattr(calendar_sync.subprocess, "run", raise_timeout)
    r_timeout = client.post("/api/calendar/refresh")
    assert r_timeout.status_code == 200
    assert r_timeout.json()["status"] == "unavailable"
    assert "too long" in r_timeout.json()["message"].lower()

    # 3. Linux CI without fixture or .ics URLs returns graceful unconfigured
    monkeypatch.setattr(calendar_sync.sys, "platform", "linux")
    r_linux = client.post("/api/calendar/refresh")
    assert r_linux.status_code == 200
    assert r_linux.json()["status"] == "unconfigured"
    assert ".ics" in r_linux.json()["hint"].lower()


def test_ics_feed_end_to_end_via_settings_and_mocked_http(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    monkeypatch.setattr(calendar_sync.sys, "platform", "linux")

    zone = ZoneInfo("America/New_York")
    today_str = datetime.now(zone).date().strftime("%Y%m%d")
    ics_payload = (
        "BEGIN:VCALENDAR\r\n"
        "VERSION:2.0\r\n"
        "X-WR-CALNAME:iCloud Personal\r\n"
        "BEGIN:VEVENT\r\n"
        "UID:icloud-ev-1\r\n"
        "SUMMARY:Evening Piano Practice\r\n"
        f"DTSTART;TZID=America/New_York:{today_str}T180000\r\n"
        f"DTEND;TZID=America/New_York:{today_str}T190000\r\n"
        "END:VEVENT\r\n"
        "END:VCALENDAR\r\n"
    ).encode("utf-8")

    class _FakeResp:
        content = ics_payload

        def raise_for_status(self):
            return None

    fetched_urls: list[str] = []

    def fake_httpx_get(url, **kwargs):
        fetched_urls.append(url)
        return _FakeResp()

    monkeypatch.setattr(calendar_sync.httpx, "get", fake_httpx_get)

    res = client.put(
        "/api/calendar/settings",
        json={
            "ics_feeds": [
                {
                    "name": "",
                    "url": "webcal://p01-caldav.icloud.com/published/2/demo.ics",
                    "enabled": True,
                }
            ]
        },
        headers={"X-Timezone": "America/New_York"},
    )
    assert res.status_code == 200
    data = res.json()
    assert fetched_urls == ["https://p01-caldav.icloud.com/published/2/demo.ics"]
    assert data["status"] == "ok"
    assert data["source"] == "ics"
    assert [e["title"] for e in data["today_events"]] == ["Evening Piano Practice"]
    assert data["calendars"][0]["name"] == "iCloud Personal"


def test_month_bounds_and_dst(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    zone = ZoneInfo("America/New_York")
    headers = {"X-Timezone": zone.key}
    assert client.get("/api/calendar/month?start=2027-03-02").status_code == 422

    def fetch(**kwargs):
        assert kwargs["window_start"].date().isoformat() == "2027-02-28"
        assert kwargs["window_end"].date().isoformat() == "2027-04-02"
        start = datetime(2027, 3, 13, 9, tzinfo=zone)
        times = calendar_sync._expand_rrule(
            start, timedelta(hours=1), "FREQ=DAILY;COUNT=3", set(),
            kwargs["window_start"], kwargs["window_end"], zone,
        )
        return {"status": "ok", "events": [
            dict(id=str(i), title="Study", start=a.isoformat(), end=b.isoformat(), calendar="Work")
            for i, (a, b) in enumerate(times)
        ]}

    monkeypatch.setattr(calendar_sync, "fetch_apple_calendar", fetch)
    data = client.get("/api/calendar/month?start=2027-03-01", headers=headers).json()
    days = data["upcoming_days"]
    assert len(days) == 30
    assert days[11]["events"][0]["start"].endswith("09:00:00-05:00")
    assert days[12]["events"][0]["start"].endswith("09:00:00-04:00")
