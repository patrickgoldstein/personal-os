"""Comprehensive tests for Fitness schema, write/import APIs, goals, analytics, Today, and Search."""
from __future__ import annotations

import json
import tempfile
import unittest
import pytest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

import app as main_app
import continuous_learning
import daily_life
import db as db_store
import fitness
from fitness import DayRecord, Workout, dashboard, path_for, read_days, router


def make_day(day, workouts, status="workouts", source="manual", source_ref="synthetic test"):
    return DayRecord.model_validate(
        {
            "date": day,
            "status": status,
            "source": source,
            "source_ref": source_ref,
            "workouts": workouts,
        }
    )


def workout(id, **kwargs):
    return {"id": id, "sport": "run", "title": "Run", **kwargs}


def _isolated_client(tmp_path: Path, monkeypatch) -> tuple[TestClient, Path, Path]:
    fit_dir = tmp_path / "fitness-data"
    fit_dir.mkdir(parents=True, exist_ok=True)
    goals_file = tmp_path / "fitness-goals.json"
    db_file = tmp_path / "academic.sqlite"

    monkeypatch.setenv("PERSONAL_OS_FITNESS_DIR", str(fit_dir))
    monkeypatch.setenv("PERSONAL_OS_FITNESS_GOALS_PATH", str(goals_file))
    monkeypatch.setattr(main_app, "DB", db_file)

    db_store.init_db(db_file)
    daily_life.init_db()
    continuous_learning.init_db()
    return TestClient(main_app.app), fit_dir, goals_file


class FitnessTest(unittest.TestCase):
    def test_validation(self):
        with self.assertRaises(ValidationError):
            Workout.model_validate(workout("a", avg_hr=180, max_hr=160))
        with self.assertRaises(ValidationError):
            Workout.model_validate(workout("a", duration_min=5, zone_1_2_min=6))
        with self.assertRaises(ValidationError):
            Workout.model_validate(workout("a", intensity="z1-2"))
        with self.assertRaises(ValidationError):
            Workout.model_validate(workout("a", raw_hr=[100, 101]))
        with self.assertRaises(ValidationError):
            make_day("2026-12-20", [workout("a"), workout("a")])

    def test_calendar_and_missing_metrics(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for record in [
                make_day(
                    "2026-12-14",
                    [
                        workout(
                            "a",
                            distance_mi=4,
                            intensity="mixed",
                            intensity_basis="reported",
                            duration_min=40,
                            zone_1_2_min=20,
                            zone_3_5_min=10,
                        ),
                        {"id": "b", "sport": "strength", "title": "Strength", "intensity": "strength"},
                    ],
                ),
                make_day("2026-12-20", [], status="rest"),
            ]:
                p = path_for(root, record.date)
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(record.model_dump_json())
            (root / "archive_weekly.json").write_text(
                json.dumps({"weeks": [{"start": "2026-12-14", "run_miles": 8}]})
            )
            goals_file = root / "goals.json"
            with patch("fitness.goals_path", return_value=goals_file):
                result = dashboard(root, date(2026, 12, 20), date(2026, 12, 20))
            self.assertEqual(result["week"], "2026-12-14")
            self.assertEqual(len(result["days"]), 7)
            self.assertIsNone(result["days"][1]["record"])
            s = result["summary"]
            self.assertEqual(s["sessions"], 2)
            self.assertEqual(s["active_days"], 1)
            self.assertEqual(s["rest_days"], 1)
            self.assertEqual(s["categories"]["mixed"], 1)
            self.assertEqual(s["run_miles"], 4)
            self.assertEqual(s["archive_run_miles"], 8)
            self.assertEqual(s["duration_min"], 40)
            self.assertEqual(s["timed_sessions"], 1)
            self.assertEqual(s["zone_1_2_min"], 20)
            self.assertEqual(s["zone_3_5_min"], 10)
            self.assertIsNone(s["bike_min"])
            self.assertEqual(len(result["heatmap_84d"]), 84)
            app = FastAPI()
            app.include_router(router)
            with patch("fitness.data_root", return_value=root), patch(
                "fitness.goals_path", return_value=goals_file
            ):
                response = TestClient(app).get("/api/fitness/week?week=2026-12-20")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["summary"]["sessions"], 2)

    def test_bad_file_excluded(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            p = path_for(root, date(2026, 12, 20))
            p.parent.mkdir(parents=True)
            p.write_text("{}")
            self.assertEqual(read_days(root), ({}, ["2026-12-20.json"]))


def test_exported_workout_schema_parity():
    tracked = json.loads((fitness.ROOT / "day.schema.json").read_text())
    assert DayRecord.model_json_schema() == tracked


def test_put_day_validation_atomic_write_and_today_signal(tmp_path, monkeypatch):
    client, fit_dir, _ = _isolated_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    now_day = datetime.now(ZoneInfo(tz)).date()
    yesterday = now_day - timedelta(days=1)

    # Path/date mismatch rejected with 400
    mismatch = client.put(
        f"/api/fitness/day/{now_day.isoformat()}",
        params={"tz": tz},
        json={
            "date": yesterday.isoformat(),
            "status": "rest",
            "source": "manual",
            "source_ref": "test",
            "workouts": [],
        },
    )
    assert mismatch.status_code == 400

    # Extra forbidden field rejected with 422
    bad_extra = client.put(
        f"/api/fitness/day/{now_day.isoformat()}",
        params={"tz": tz},
        json={
            "date": now_day.isoformat(),
            "status": "workouts",
            "source": "manual",
            "source_ref": "test",
            "workouts": [
                {
                    "id": f"{now_day.isoformat()}-run-1",
                    "sport": "run",
                    "title": "Bad Run",
                    "gps_route": [[0, 0]],
                }
            ],
        },
    )
    assert bad_extra.status_code == 422

    # Valid rest day on yesterday does NOT check off today's fitness routine
    rest_res = client.put(
        f"/api/fitness/day/{yesterday.isoformat()}",
        params={"tz": tz},
        json={
            "date": yesterday.isoformat(),
            "status": "rest",
            "source": "manual",
            "source_ref": "Manual rest",
            "workouts": [],
        },
    )
    assert rest_res.status_code == 200
    assert path_for(fit_dir, yesterday).exists()

    today_items = {
        i["domain"]: i["status"]
        for i in client.get("/api/life/today", params={"tz": tz}).json()["items"]
    }
    assert today_items["fitness"] == "pending"

    # Valid workout day on today writes canonical JSON and signals daily_life
    put_today = client.put(
        f"/api/fitness/day/{now_day.isoformat()}",
        params={"tz": tz},
        json={
            "date": now_day.isoformat(),
            "status": "workouts",
            "source": "manual",
            "source_ref": "Manual log",
            "workouts": [
                {
                    "id": f"{now_day.isoformat()}-run-1",
                    "sport": "run",
                    "title": "Tempo run",
                    "intensity": "z3-5",
                    "intensity_basis": "reported",
                    "duration_min": 42,
                    "distance_mi": 5.2,
                    "avg_hr": 162,
                    "max_hr": 176,
                    "zone_3_5_min": 30,
                }
            ],
        },
    )
    assert put_today.status_code == 200
    saved_path = path_for(fit_dir, now_day)
    assert saved_path.exists()
    raw_saved = json.loads(saved_path.read_text(encoding="utf-8"))
    assert raw_saved["workouts"][0]["distance_mi"] == 5.2
    assert "avg_watts" not in raw_saved["workouts"][0]  # exclude_none canonical output

    after_items = {
        i["domain"]: i["status"]
        for i in client.get("/api/life/today", params={"tz": tz}).json()["items"]
    }
    assert after_items["fitness"] == "done"


def test_post_workout_auto_slug_upsert_and_delete(tmp_path, monkeypatch):
    client, fit_dir, _ = _isolated_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    now_day = datetime.now(ZoneInfo(tz)).date()
    day_str = now_day.isoformat()

    # 1. Create first workout without id -> auto-generates YYYY-MM-DD-run-1 + signals today
    r1 = client.post(
        f"/api/fitness/day/{day_str}/workouts",
        params={"tz": tz},
        json={
            "sport": "run",
            "title": "Morning easy run",
            "intensity": "z1-2",
            "intensity_basis": "described",
            "distance_mi": 4.5,
            "duration_min": 41,
        },
    )
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["workout"]["id"] == f"{day_str}-run-1"
    assert body1["record"]["source"] == "manual"
    assert body1["record"]["status"] == "workouts"

    # Today's fitness routine should now be done
    today_items = {
        i["domain"]: i["status"]
        for i in client.get("/api/life/today", params={"tz": tz}).json()["items"]
    }
    assert today_items["fitness"] == "done"

    # 2. Append second workout without id (same sport -> -2) preserving first
    r2 = client.post(
        f"/api/fitness/day/{day_str}/workouts",
        params={"tz": tz},
        json={
            "sport": "run",
            "title": "Evening strides",
            "intensity": "mixed",
            "intensity_basis": "described",
            "distance_mi": 1.5,
        },
    )
    assert r2.status_code == 200
    assert r2.json()["workout"]["id"] == f"{day_str}-run-2"
    assert len(r2.json()["record"]["workouts"]) == 2

    # 3. Update first workout in place by id
    r3 = client.post(
        f"/api/fitness/day/{day_str}/workouts",
        params={"tz": tz},
        json={
            "id": f"{day_str}-run-1",
            "sport": "run",
            "title": "Morning easy run (updated)",
            "intensity": "z1-2",
            "intensity_basis": "reported",
            "distance_mi": 5.0,
            "duration_min": 45,
            "zone_1_2_min": 42,
        },
    )
    assert r3.status_code == 200
    workouts_now = r3.json()["record"]["workouts"]
    assert len(workouts_now) == 2
    assert workouts_now[0]["title"] == "Morning easy run (updated)"
    assert workouts_now[0]["distance_mi"] == 5.0
    assert workouts_now[1]["id"] == f"{day_str}-run-2"

    # 4. Delete second workout -> first remains
    d1 = client.delete(f"/api/fitness/day/{day_str}/workouts/{day_str}-run-2")
    assert d1.status_code == 200
    assert d1.json()["deleted_day"] is False
    assert len(d1.json()["record"]["workouts"]) == 1

    # 5. Delete last workout with mark_rest=true -> converts to confirmed rest day
    d2 = client.delete(
        f"/api/fitness/day/{day_str}/workouts/{day_str}-run-1",
        params={"mark_rest": "true"},
    )
    assert d2.status_code == 200
    assert d2.json()["deleted_day"] is False
    assert d2.json()["record"]["status"] == "rest"
    assert d2.json()["record"]["workouts"] == []
    assert path_for(fit_dir, now_day).exists()

    # 6. Add strength workout onto rest day, then delete without mark_rest -> deletes day file
    r4 = client.post(
        f"/api/fitness/day/{day_str}/workouts",
        params={"tz": tz},
        json={
            "sport": "strength",
            "title": "Core & glutes",
            "intensity": "strength",
            "intensity_basis": "not_applicable",
            "exercises": [{"name": "Dead bugs", "sets": 3, "reps": 12, "muscle_groups": ["Core"]}],
        },
    )
    assert r4.status_code == 200
    sid = r4.json()["workout"]["id"]
    assert sid == f"{day_str}-strength-1"

    d3 = client.delete(f"/api/fitness/day/{day_str}/workouts/{sid}")
    assert d3.status_code == 200
    assert d3.json()["deleted_day"] is True
    assert d3.json()["record"] is None
    assert not path_for(fit_dir, now_day).exists()

    # 7. DELETE /api/fitness/day/{day} returns 404 when absent, 200 when present
    assert client.delete(f"/api/fitness/day/{day_str}").status_code == 404
    client.put(
        f"/api/fitness/day/{day_str}",
        params={"tz": tz},
        json={
            "date": day_str,
            "status": "rest",
            "source": "manual",
            "source_ref": "Rest",
            "workouts": [],
        },
    )
    assert client.delete(f"/api/fitness/day/{day_str}").status_code == 200
    assert not path_for(fit_dir, now_day).exists()


def test_import_json_preview_merge_replace_and_errors(tmp_path, monkeypatch):
    client, fit_dir, _ = _isolated_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    now_day = datetime.now(ZoneInfo(tz)).date()
    day_str = now_day.isoformat()

    # Seed an existing workout on today
    client.post(
        f"/api/fitness/day/{day_str}/workouts",
        params={"tz": tz},
        json={
            "id": f"{day_str}-bike-1",
            "sport": "bike",
            "title": "Indoor cycle",
            "intensity": "z1-2",
            "intensity_basis": "reported",
            "duration_min": 45,
            "avg_watts": 140,
            "zone_1_2_min": 40,
        },
    )

    # 1. Invalid JSON -> 422
    bad_json = client.post(
        "/api/fitness/import-json",
        json={"raw_json": "{not valid json", "mode": "merge", "preview": True},
    )
    assert bad_json.status_code == 422
    assert "Invalid JSON" in bad_json.json()["detail"]["message"]

    # 2. Invalid schema (classified intensity without explicit basis) -> 422 with field errors
    bad_schema = client.post(
        "/api/fitness/import-json",
        json={
            "raw_json": json.dumps(
                {
                    "schema_version": 1,
                    "date": day_str,
                    "status": "workouts",
                    "source": "chat",
                    "source_ref": "ChatGPT",
                    "workouts": [
                        {
                            "id": f"{day_str}-run-1",
                            "sport": "run",
                            "title": "Easy run",
                            "intensity": "z1-2",
                        }
                    ],
                }
            ),
            "mode": "merge",
            "preview": True,
        },
    )
    assert bad_schema.status_code == 422
    assert bad_schema.json()["detail"]["errors"]

    # 3. Preview merge with code-fenced JSON does NOT write to disk
    incoming_payload = {
        "schema_version": 1,
        "date": day_str,
        "status": "workouts",
        "source": "chat",
        "confidence": "confirmed",
        "source_ref": "Marathon Training Plan · paste",
        "workouts": [
            {
                "id": f"{day_str}-strength-1",
                "sport": "strength",
                "title": "Lower body PT",
                "intensity": "strength",
                "intensity_basis": "not_applicable",
                "exercises": [
                    {"name": "Calf raises", "sets": 3, "reps": 15, "muscle_groups": ["Calves"]}
                ],
            }
        ],
    }
    fenced = f"```json\n{json.dumps(incoming_payload, indent=2)}\n```"
    prev = client.post(
        "/api/fitness/import-json",
        params={"tz": tz},
        json={"raw_json": fenced, "mode": "merge", "preview": True},
    )
    assert prev.status_code == 200
    pdata = prev.json()
    assert pdata["written"] is False
    assert pdata["has_existing"] is True
    assert pdata["added_ids"] == [f"{day_str}-strength-1"]
    assert pdata["preserved_ids"] == [f"{day_str}-bike-1"]
    assert len(pdata["result"]["workouts"]) == 2
    # Disk still has only 1 workout
    on_disk = json.loads(path_for(fit_dir, now_day).read_text(encoding="utf-8"))
    assert len(on_disk["workouts"]) == 1

    # 4. Commit merge writes both workouts atomically
    commit_merge = client.post(
        "/api/fitness/import-json",
        params={"tz": tz},
        json={"raw_json": fenced, "mode": "merge", "preview": False},
    )
    assert commit_merge.status_code == 200
    assert commit_merge.json()["written"] is True
    on_disk_after = json.loads(path_for(fit_dir, now_day).read_text(encoding="utf-8"))
    assert [w["id"] for w in on_disk_after["workouts"]] == [
        f"{day_str}-bike-1",
        f"{day_str}-strength-1",
    ]

    # 5. Replace mode overwrites existing workouts cleanly
    commit_replace = client.post(
        "/api/fitness/import-json",
        params={"tz": tz},
        json={"raw_json": json.dumps(incoming_payload), "mode": "replace", "preview": False},
    )
    assert commit_replace.status_code == 200
    rep = commit_replace.json()
    assert rep["removed_ids"] == [f"{day_str}-bike-1"]
    assert [w["id"] for w in rep["result"]["workouts"]] == [f"{day_str}-strength-1"]


def test_prompt_endpoint(tmp_path, monkeypatch):
    client, _, _ = _isolated_client(tmp_path, monkeypatch)
    res = client.get("/api/fitness/prompt")
    assert res.status_code == 200
    prompt = res.json()["prompt"]
    assert "day.schema.json" in prompt
    assert "day.schema.json" in prompt
    assert "Never infer HR zone" in prompt


def test_goals_crud_and_week_integration(tmp_path, monkeypatch):
    client, _, goals_file = _isolated_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    now_day = datetime.now(ZoneInfo(tz)).date()
    future_race = now_day + timedelta(days=45)
    past_race = now_day - timedelta(days=10)

    # Default empty goals
    initial = client.get("/api/fitness/goals", params={"tz": tz})
    assert initial.status_code == 200
    assert initial.json()["weekly_run_miles_target"] is None
    assert initial.json()["races"] == []

    # Save goals (one race without explicit id -> auto-slugged)
    saved = client.put(
        "/api/fitness/goals",
        params={"tz": tz},
        json={
            "weekly_run_miles_target": 32.5,
            "weekly_strength_sessions_target": 3,
            "weekly_active_days_target": 5,
            "races": [
                {
                    "title": "Spring Half Marathon",
                    "date": future_race.isoformat(),
                    "distance_mi": 13.1,
                    "notes": "Sub-1:45 goal",
                },
                {
                    "id": "past-10k",
                    "title": "Autumn 10K",
                    "date": past_race.isoformat(),
                    "distance_mi": 6.2,
                },
            ],
        },
    )
    assert saved.status_code == 200
    assert goals_file.exists()
    gdata = saved.json()
    assert gdata["weekly_run_miles_target"] == 32.5
    assert gdata["weekly_strength_sessions_target"] == 3
    assert gdata["weekly_active_days_target"] == 5
    assert len(gdata["races"]) == 2
    assert len(gdata["upcoming_races"]) == 1
    assert gdata["upcoming_races"][0]["title"] == "Spring Half Marathon"
    assert gdata["upcoming_races"][0]["days_remaining"] == 45
    assert gdata["upcoming_races"][0]["id"].startswith(future_race.isoformat())

    # Reflected in GET /api/fitness/week
    week_res = client.get("/api/fitness/week", params={"tz": tz})
    assert week_res.status_code == 200
    wdata = week_res.json()
    assert wdata["goals"]["weekly_run_miles_target"] == 32.5
    assert wdata["goals"]["upcoming_races"][0]["days_remaining"] == 45


def test_exercises_progression_muscle_recency_and_heatmap_84d(tmp_path, monkeypatch):
    client, _, _ = _isolated_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    now_day = datetime.now(ZoneInfo(tz)).date()
    d_old = now_day - timedelta(days=40)
    d_mid = now_day - timedelta(days=10)
    d_recent = now_day - timedelta(days=2)
    d_rest = now_day - timedelta(days=1)

    for d, w in [
        (
            d_old,
            {
                "id": f"{d_old.isoformat()}-strength-1",
                "sport": "strength",
                "title": "Early strength",
                "intensity": "strength",
                "intensity_basis": "not_applicable",
                "exercises": [
                    {
                        "name": "Bulgarian Split Squats",
                        "sets": 3,
                        "reps": 8,
                        "weight_lb": 20,
                        "muscle_groups": ["Quads", "Glutes"],
                    },
                    {
                        "name": "Calf Raises",
                        "sets": 3,
                        "reps": 12,
                        "muscle_groups": ["Calves"],
                    },
                ],
            },
        ),
        (
            d_mid,
            {
                "id": f"{d_mid.isoformat()}-strength-1",
                "sport": "strength",
                "title": "Mid strength",
                "intensity": "strength",
                "intensity_basis": "not_applicable",
                "exercises": [
                    {
                        "name": "Bulgarian Split Squats",
                        "sets": 3,
                        "reps": 10,
                        "weight_lb": 25,
                        "muscle_groups": ["Quads", "Glutes"],
                    }
                ],
            },
        ),
        (
            d_recent,
            {
                "id": f"{d_recent.isoformat()}-strength-1",
                "sport": "strength",
                "title": "Recent strength",
                "intensity": "strength",
                "intensity_basis": "not_applicable",
                "exercises": [
                    {
                        "name": "Bulgarian Split Squats",
                        "sets": 4,
                        "reps": 10,
                        "weight_lb": 30,
                        "muscle_groups": ["Quads", "Glutes"],
                    },
                    {
                        "name": "Pull-ups",
                        "sets": 3,
                        "reps": 8,
                        "muscle_groups": ["Back", "Biceps"],
                    },
                ],
            },
        ),
    ]:
        res = client.post(f"/api/fitness/day/{d.isoformat()}/workouts", params={"tz": tz}, json=w)
        assert res.status_code == 200

    client.put(
        f"/api/fitness/day/{d_rest.isoformat()}",
        params={"tz": tz},
        json={
            "date": d_rest.isoformat(),
            "status": "rest",
            "source": "manual",
            "source_ref": "Rest day",
            "workouts": [],
        },
    )

    # Full exercises endpoint
    ex_res = client.get("/api/fitness/exercises", params={"tz": tz})
    assert ex_res.status_code == 200
    edata = ex_res.json()
    by_name = {e["name"]: e for e in edata["exercises"]}
    assert set(by_name.keys()) == {"Bulgarian Split Squats", "Pull-ups", "Calf Raises"}

    bss = by_name["Bulgarian Split Squats"]
    assert bss["count"] == 3
    assert bss["last_date"] == d_recent.isoformat()
    assert bss["days_since"] == 2
    assert bss["latest_sets"] == 4
    assert bss["latest_reps"] == 10
    assert bss["latest_weight_lb"] == 30
    assert [h["weight_lb"] for h in bss["history"]] == [30, 25, 20]  # newest-first

    # Filters: ?name= and ?muscle=
    by_substr = client.get("/api/fitness/exercises", params={"tz": tz, "name": "split"}).json()
    assert [e["name"] for e in by_substr["exercises"]] == ["Bulgarian Split Squats"]

    by_muscle = client.get("/api/fitness/exercises", params={"tz": tz, "muscle": "Back"}).json()
    assert [e["name"] for e in by_muscle["exercises"]] == ["Pull-ups"]

    # Muscle recency (Calves was 40d ago -> sessions_30d == 0, sessions_total == 1)
    recency = {m["muscle_group"]: m for m in edata["muscle_recency"]}
    assert recency["Quads"]["sessions_30d"] == 2
    assert recency["Quads"]["sessions_total"] == 3
    assert recency["Quads"]["days_since"] == 2
    assert recency["Calves"]["sessions_30d"] == 0
    assert recency["Calves"]["sessions_total"] == 1
    assert recency["Calves"]["days_since"] == 40

    # Heatmap 84d on GET /api/fitness/week
    week_res = client.get("/api/fitness/week", params={"tz": tz}).json()
    heatmap = week_res["heatmap_84d"]
    assert len(heatmap) == 84
    hm_by_date = {c["date"]: c for c in heatmap}
    assert hm_by_date[d_recent.isoformat()]["status"] == "workouts"
    assert hm_by_date[d_recent.isoformat()]["primary_intensity"] == "strength"
    assert hm_by_date[d_rest.isoformat()]["status"] == "rest"
    assert hm_by_date[d_rest.isoformat()]["sessions"] == 0
    assert hm_by_date[now_day.isoformat()]["status"] == "unlogged"
    assert len(week_res["muscle_recency"]) == 5


def test_today_summary_fitness_live_and_external_auto_checkoff(tmp_path, monkeypatch):
    client, fit_dir, _ = _isolated_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    now_day = datetime.now(ZoneInfo(tz)).date()
    future_race = now_day + timedelta(days=30)

    # Set weekly targets + race
    client.put(
        "/api/fitness/goals",
        params={"tz": tz},
        json={
            "weekly_run_miles_target": 25.0,
            "weekly_strength_sessions_target": 2,
            "races": [{"title": "City Marathon", "date": future_race.isoformat(), "distance_mi": 26.2}],
        },
    )

    # Initially no workout logged today -> fitness routine is pending
    s1 = client.get("/api/life/today-summary", params={"tz": tz}).json()
    items1 = {i["domain"]: i for i in s1["items"]}
    assert items1["fitness"]["status"] == "pending"
    assert s1["fitness"]["logged_today"] is False
    assert s1["fitness"]["next_race_title"] == "City Marathon"
    assert s1["fitness"]["next_race_days"] == 30
    assert s1["fitness"]["weekly_run_miles_target"] == 25.0
    assert s1["fitness"]["weekly_strength_sessions_target"] == 2

    # Simulate an EXTERNAL commit writing TODAY.json directly to disk (bypassing API!)
    external_record = make_day(
        now_day.isoformat(),
        [
            workout(
                f"{now_day.isoformat()}-run-1",
                title="River Trail 6mi",
                distance_mi=6.0,
                duration_min=54,
                intensity="z1-2",
                intensity_basis="reported",
                zone_1_2_min=50,
            ),
            {
                "id": f"{now_day.isoformat()}-strength-1",
                "sport": "strength",
                "title": "Mobility & Strength",
                "intensity": "strength",
                "intensity_basis": "not_applicable",
            },
        ],
        source="chat",
        source_ref="External GitHub commit",
    )
    target = path_for(fit_dir, now_day)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(external_record.model_dump_json(indent=2), encoding="utf-8")

    # GET /api/life/today-summary detects TODAY.json and auto-marks Fitness done!
    s2 = client.get("/api/life/today-summary", params={"tz": tz}).json()
    items2 = {i["domain"]: i for i in s2["items"]}
    assert items2["fitness"]["status"] == "done"
    assert s2["fitness"]["logged_today"] is True
    assert s2["fitness"]["sessions_this_week"] == 2
    assert s2["fitness"]["active_days_this_week"] == 1
    assert s2["fitness"]["run_miles_this_week"] == 6.0
    assert s2["fitness"]["strength_sessions_this_week"] == 1
    assert s2["fitness"]["last_workout_date"] == now_day.isoformat()
    assert s2["fitness"]["last_workout_title"] == "Mobility & Strength"


def test_today_summary_respects_explicit_skip_for_fitness(tmp_path, monkeypatch):
    client, fit_dir, _ = _isolated_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    now_day = datetime.now(ZoneInfo(tz)).date()

    snap = client.get("/api/life/today", params={"tz": tz}).json()
    fit_item = next(i for i in snap["items"] if i["domain"] == "fitness")
    skip = client.put(
        f"/api/life/today/{fit_item['routine_id']}",
        params={"tz": tz},
        json={"day": snap["day"], "status": "skipped"},
    )
    assert skip.status_code == 200

    # Write TODAY.json externally
    rec = make_day(now_day.isoformat(), [workout(f"{now_day.isoformat()}-run-1", distance_mi=3.0)])
    p = path_for(fit_dir, now_day)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(rec.model_dump_json(), encoding="utf-8")

    # Explicit skip must remain respected
    after = client.get("/api/life/today-summary", params={"tz": tz}).json()
    fit_after = next(i for i in after["items"] if i["domain"] == "fitness")
    assert fit_after["status"] == "skipped"


def test_global_search_includes_fitness_workouts(tmp_path, monkeypatch):
    client, _, _ = _isolated_client(tmp_path, monkeypatch)
    tz = "America/New_York"

    client.post(
        "/api/fitness/day/2026-11-22/workouts",
        params={"tz": tz},
        json={
            "id": "2026-11-22-run-1",
            "sport": "run",
            "title": "Philadelphia Marathon",
            "distance_mi": 26.2,
            "duration_min": 251.3,
            "pace": "4:11:19 finish",
        },
    )
    client.post(
        "/api/fitness/day/2026-11-25/workouts",
        params={"tz": tz},
        json={
            "id": "2026-11-25-strength-1",
            "sport": "strength",
            "title": "Posterior Chain Session",
            "intensity": "strength",
            "intensity_basis": "not_applicable",
            "strength_focus": "lower",
            "notes": {"goal": "synthetic mobility goal", "rpe": "synthetic exertion", "readiness": "synthetic readiness", "session_feedback": "synthetic steady feedback", "context": "synthetic afternoon context"},
            "exercises": [
                {
                    "name": "Nordic Hamstring Curls",
                    "sets": 3,
                    "reps": 8,
                    "muscle_groups": ["Hamstrings", "Glutes"],
                }
            ],
        },
    )

    # Search by title
    r_title = client.get("/api/search", params={"q": "Philadelphia Marathon"}).json()["items"]
    assert any(
        i["kind"] == "fitness_workout"
        and i["id"] == "2026-11-22-run-1"
        and i["date"] == "2026-11-22"
        and i["week"] == "2026-11-16"
        and "26.2 mi" in i["subtitle"]
        for i in r_title
    )

    # Search by exercise name
    r_ex = client.get("/api/search", params={"q": "Nordic Hamstring"}).json()["items"]
    assert any(
        i["kind"] == "fitness_workout"
        and i["id"] == "2026-11-25-strength-1"
        and "Nordic Hamstring Curls" in i["snippet"]
        for i in r_ex
    )

    # Search by muscle group
    r_mg = client.get("/api/search", params={"q": "Hamstrings"}).json()["items"]
    assert any(
        i["kind"] == "fitness_workout" and i["id"] == "2026-11-25-strength-1" for i in r_mg
    )

    for query in ("lower", "mobility goal", "synthetic exertion", "synthetic readiness", "steady feedback", "afternoon context"):
        hits = client.get("/api/search", params={"q": query}).json()["items"]
        assert any(i["kind"] == "fitness_workout" and i["id"] == "2026-11-25-strength-1" for i in hits)

    # Search by date
    r_date = client.get("/api/search", params={"q": "2026-11-22"}).json()["items"]
    assert any(i["kind"] == "fitness_workout" and i["id"] == "2026-11-22-run-1" for i in r_date)

    # Course-scoped search excludes fitness_workout
    cid = client.post("/api/courses", json={"name": "Physics"}).json()["id"]
    r_scoped = client.get("/api/search", params={"q": "Philadelphia", "course_id": cid}).json()[
        "items"
    ]
    assert not any(i["kind"] == "fitness_workout" for i in r_scoped)


def test_zone_estimation_precedence_hr_fallback_and_full_trends(tmp_path, monkeypatch):
    client, fit_dir, _ = _isolated_client(tmp_path, monkeypatch)
    tz = "America/New_York"

    # Week 1 (2026-07-13): historical week with avg_hr + duration (Z1-2) and avg_hr + distance/pace (>145 -> Z3-5)
    # plus a strength session with avg_hr that must NOT be classified into aerobic zones.
    for rec in [
        make_day(
            "2026-07-14",
            [
                workout(
                    "2026-07-14-bike-1",
                    sport="bike",
                    title="Easy spin",
                    duration_min=60,
                    avg_hr=120,
                ),
                {
                    "id": "2026-07-14-strength-1",
                    "sport": "strength",
                    "title": "Strength",
                    "intensity": "strength",
                    "intensity_basis": "not_applicable",
                    "duration_min": 40,
                    "avg_hr": 110,
                },
            ],
        ),
        make_day(
            "2026-07-16",
            [
                workout(
                    "2026-07-16-run-1",
                    sport="run",
                    title="Tempo run",
                    distance_mi=6.0,
                    pace="8:30/mi",
                    avg_hr=152,
                )
            ],
        ),
        # Week 2 (2026-09-07): pure measured zone session (must NOT double-count into estimated)
        make_day(
            "2026-09-08",
            [
                workout(
                    "2026-09-08-bike-1",
                    sport="bike",
                    title="Measured Z2 ride",
                    intensity="z1-2",
                    intensity_basis="reported",
                    duration_min=50,
                    avg_hr=115,
                    zone_1_2_min=46,
                    zone_3_5_min=2,
                )
            ],
        ),
        # Week 3 (2026-10-12): mixed week — 1 measured session + 1 unmeasured HR session
        make_day(
            "2026-10-13",
            [
                workout(
                    "2026-10-13-run-1",
                    sport="run",
                    title="Measured easy run",
                    intensity="z1-2",
                    intensity_basis="reported",
                    duration_min=40,
                    avg_hr=135,
                    zone_1_2_min=38,
                    zone_3_5_min=2,
                ),
                workout(
                    "2026-10-13-run-2",
                    sport="run",
                    title="Hard threshold session",
                    duration_min=30,
                    avg_hr=160,
                ),
            ],
        ),
    ]:
        p = path_for(fit_dir, rec.date)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(rec.model_dump_json(), encoding="utf-8")

    res = client.get("/api/fitness/week", params={"week": "2026-10-15", "tz": tz})
    assert res.status_code == 200
    payload = res.json()

    # Backward-compatible 8-week slice preserved
    assert len(payload["trends"]) == 8
    assert payload["zone_2_hr_ceiling_bpm"] == fitness.ZONE_2_HR_CEILING_BPM

    # Full multi-week history spans monotonically from earliest week (2026-07-13) through at least 2026-10-12
    all_trends = payload["all_trends"]
    starts = [w["start"] for w in all_trends]
    assert starts[0] == "2026-07-13"
    assert "2026-10-12" in starts
    assert len(all_trends) >= 14
    for prev_s, next_s in zip(starts, starts[1:]):
        assert date.fromisoformat(next_s) - date.fromisoformat(prev_s) == timedelta(weeks=1)

    by_week = {w["start"]: w for w in all_trends}

    # Week 1: estimated Z1-2 from 60m bike (hr=120), estimated Z3-5 from 6mi @ 8:30/mi = 51m run (hr=152)
    # Strength session (40m, hr=110) must NOT be counted in aerobic zones.
    wk1 = by_week["2026-07-13"]
    assert wk1["zone_1_2_min"] is None
    assert wk1["zone_3_5_min"] is None
    assert wk1["estimated_zone_1_2_min"] == 60.0
    assert wk1["estimated_zone_3_5_min"] == 51.0
    assert wk1["zones_estimated"] is True
    assert wk1["hr_sessions_count"] == 3
    assert wk1["avg_hr"] is not None

    # Week 2: purely measured -> no estimated minutes, zones_estimated is False
    wk2 = by_week["2026-09-07"]
    assert wk2["zone_1_2_min"] == 46.0
    assert wk2["zone_3_5_min"] == 2.0
    assert wk2["estimated_zone_1_2_min"] is None
    assert wk2["estimated_zone_3_5_min"] is None
    assert wk2["zones_estimated"] is False
    assert wk2["avg_hr"] == 115.0
    assert wk2["hr_sessions_count"] == 1

    # Week 3: measured + estimated coexist without double-counting
    wk3 = by_week["2026-10-12"]
    assert wk3["zone_1_2_min"] == 38.0
    assert wk3["zone_3_5_min"] == 2.0
    assert wk3["estimated_zone_1_2_min"] is None
    assert wk3["estimated_zone_3_5_min"] == 30.0
    assert wk3["zones_estimated"] is True
    assert wk3["hr_sessions_count"] == 2
    # Duration-weighted avg HR: (135*40 + 160*30) / 70 = 145.7
    assert wk3["avg_hr"] == 145.7


def test_empty_export_has_no_private_workouts(tmp_path):
    days, errors = read_days(fitness.ROOT)
    assert days == {} and errors == []


if __name__ == "__main__":
    unittest.main()


def test_exact_zone_seconds_roundtrip_and_mixed_fallback(tmp_path, monkeypatch):
    monkeypatch.setenv("PERSONAL_OS_FITNESS_DIR", str(tmp_path))
    day = date(2026, 9, 1)
    exact = Workout.model_validate(workout("exact", duration_min=50, avg_hr=130, zone_seconds=[753, 1730, 120, None, None]))
    fallback = Workout.model_validate(workout("fallback", duration_min=20, avg_hr=140))
    record = DayRecord(date=day, status="workouts", source="manual", confidence="confirmed", source_ref="Synthetic", workouts=[exact, fallback])
    target = path_for(tmp_path, day)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(record.model_dump_json(), encoding="utf-8")
    loaded = read_days(tmp_path)[0][day]
    assert loaded.workouts[0].zone_seconds == [753, 1730, 120, None, None]
    summary = fitness.summarize({day: loaded}, date(2026, 8, 31))
    assert summary["zone_seconds"] == [753, 1730, 120, 0, 0]
    assert summary["estimated_zone_1_2_min"] == 20
    assert summary["estimated_zone_3_5_min"] is None
    with pytest.raises(ValidationError):
        Workout.model_validate(workout("invalid", zone_seconds=[-1, None, None, None, None]))


def test_quick_capture_formats_merge_and_zones(tmp_path, monkeypatch):
    client, root, _ = _isolated_client(tmp_path, monkeypatch)
    day = {"date": "2026-12-22", "workouts": [workout("ride", duration_min=60, zone_seconds=[753, 1730, 120, 0, None])]}
    first = client.post('/api/fitness/quick-capture', json=day)
    assert first.status_code == 200, first.text
    assert first.json()['workout_count'] == 1
    assert 'Z1 12:33' in first.json()['summary']
    second = {"date": "2026-12-22", "workouts": [workout("second", duration_min=10, zones={"z1": "1:30", "zone2": 2.5, "z3": "0:02:00"})]}
    response = client.post('/api/fitness/quick-capture', json={'text': 'Here you go:\n```json\n' + json.dumps(second) + '\n```\nDone.'})
    assert response.status_code == 200, response.text
    second['workouts'][0]['title'] = 'Corrected'
    response = client.post('/api/fitness/quick-capture', content=json.dumps(second), headers={'Content-Type': 'text/plain'})
    assert response.status_code == 200, response.text
    record = DayRecord.model_validate_json(path_for(root, date(2026, 12, 22)).read_text())
    assert len(record.workouts) == 2
    assert record.workouts[1].title == 'Corrected'
    assert record.workouts[1].zone_seconds == [90, 150, 120, None, None]
    summary = dashboard(root, date(2026, 12, 22), date(2026, 12, 22))['summary']
    assert summary['zone_seconds'] == [843, 1880, 240, 0, 0]
    other = {"date": "2026-12-23", "workouts": [workout("third")]}
    response = client.post('/api/fitness/quick-capture', json=[second, other])
    assert response.status_code == 200, response.text
    assert response.json()['saved_days'] == ['2026-12-22', '2026-12-23']
    response = client.post('/api/fitness/quick-capture', data={'text': 'Workout: ' + json.dumps(other) + ' end'})
    assert response.status_code == 200, response.text


@pytest.mark.parametrize('payload', ['', 'no JSON', '{"hello": 1}', '{"date": "2026-12-22", "workouts": []}'])
def test_quick_capture_invalid(tmp_path, monkeypatch, payload):
    client, _, _ = _isolated_client(tmp_path, monkeypatch)
    assert client.post('/api/fitness/quick-capture', content=payload, headers={'Content-Type': 'text/plain'}).status_code == 422


def test_workout_notes_import_capture_and_edit(tmp_path, monkeypatch):
    client, root, _ = _isolated_client(tmp_path, monkeypatch)
    day = {"date": "2026-12-22", "status": "workouts", "source": "chat", "source_ref": "synthetic", "workouts": [workout("a", notes="Steady effort")]}
    response = client.post('/api/fitness/import-json', json={'raw_json': json.dumps(day), 'preview': False})
    assert response.status_code == 200, response.text
    assert response.json()['result']['workouts'][0]['notes'] == 'Steady effort'
    day['workouts'][0].pop('notes')
    day['workouts'][0]['description'] = 'Smooth finish'
    response = client.post('/api/fitness/quick-capture', json=day)
    assert response.status_code == 200, response.text
    assert response.json()['results'][0]['result']['workouts'][0]['notes'] == 'Smooth finish'
    response = client.post('/api/fitness/day/2026-12-22/workouts', json=workout('a', notes='Edited effort'))
    assert response.status_code == 200, response.text
    assert DayRecord.model_validate_json(path_for(root, date(2026, 12, 22)).read_text()).workouts[0].notes == 'Edited effort'


@pytest.mark.parametrize('rpe', [6, 6.5, '6/10', None])
def test_structured_workout_notes_round_trip(tmp_path, monkeypatch, rpe):
    client, root, _ = _isolated_client(tmp_path, monkeypatch)
    notes = {'goal': 'easy aerobic', 'rpe': rpe, 'readiness': None,
             'session_feedback': 'Steady effort', 'context': 'Strength yesterday'}
    day = {'date': '2026-12-22', 'status': 'workouts', 'source': 'chat',
           'source_ref': 'synthetic', 'workouts': [workout('a', notes=notes)]}
    for endpoint, payload in [('/api/fitness/import-json', {'raw_json': json.dumps(day), 'preview': False}),
                              ('/api/fitness/quick-capture', day)]:
        response = client.post(endpoint, json=payload)
        assert response.status_code == 200, response.text
        saved = DayRecord.model_validate_json(path_for(root, date(2026, 12, 22)).read_text())
        assert saved.workouts[0].notes.model_dump() == notes
    prompt = client.get('/api/fitness/prompt').json()['shortcut_prompt']
    assert all(key in prompt for key in notes)


def _week_summary(client, day="2026-12-21"):
    res = client.get("/api/fitness/week", params={"week": day, "tz": "America/New_York"})
    assert res.status_code == 200, res.text
    return res.json()


def test_category_defaults_and_validation_rules():
    assert Workout.model_validate(workout("a")).effective_category() == "cardio"
    assert Workout.model_validate(workout("b", sport="bike")).effective_category() == "cardio"
    assert Workout.model_validate(workout("c", sport="walk")).effective_category() == "cardio"
    assert Workout.model_validate(workout("d", sport="strength", intensity="strength")).effective_category() == "strength"
    assert Workout.model_validate(workout("e", sport="other")).effective_category() == "other"
    # Explicit cardio on sport other (rowing, swim, stairmaster) is cardio.
    rowing = Workout.model_validate(workout("f", sport="other", category="cardio", title="Rowing"))
    assert rowing.effective_category() == "cardio"
    # Explicit category/focus must agree with sport.
    for bad in (
        workout("g", sport="run", category="strength"),
        workout("h", sport="strength", intensity="strength", category="cardio"),
        workout("i", sport="run", category="other"),
        workout("j", sport="run", strength_focus="upper"),
        workout("k", sport="strength", intensity="strength", strength_focus="legs"),
        workout("l", sport="other", category="cardio", strength_focus="both"),
    ):
        with pytest.raises(ValidationError):
            Workout.model_validate(bad)
    unspecified = Workout.model_validate(workout("m", sport="strength", intensity="strength", strength_focus=None))
    assert unspecified.strength_focus is None


def test_weekly_summary_cardio_strength_breakdowns_and_other_category(tmp_path, monkeypatch):
    client, root, _ = _isolated_client(tmp_path, monkeypatch)
    strength = {"sport": "strength", "intensity": "strength", "intensity_basis": "not_applicable"}
    days = {
        "2026-12-21": [
            workout("run-1", sport="run", duration_min=40),
            workout("bike-1", sport="bike", duration_min=30),
            workout("up-1", title="Upper", category="strength", strength_focus="upper", **strength),
        ],
        "2026-12-22": [
            workout("walk-1", sport="walk"),
            workout("row-1", sport="other", category="cardio", title="Rowing", duration_min=25),
            workout("lo-1", title="Lower", category="strength", strength_focus="lower", **strength),
            workout("both-1", title="Full", strength_focus="both", **strength),
        ],
        "2026-12-23": [workout("pt-1", title="PT", **strength), workout("yoga-1", sport="other", title="Mobility")],
    }
    for iso, items in days.items():
        record = make_day(iso, items)
        fitness._write_day_record(root, record)
    fitness._write_day_record(root, make_day("2026-12-24", [], status="rest"))

    data = _week_summary(client)
    summary = data["summary"]
    assert summary["cardio_count"] == 4
    assert summary["cardio_breakdown"] == {"run": 1, "bike": 1, "walk": 1, "other": 1}
    assert summary["strength_count"] == 4  # includes unspecified-focus PT session
    assert summary["strength_breakdown"] == {"upper": 1, "lower": 1, "both": 1}
    assert summary["rest_days"] == 1
    assert summary["categories"]["strength"] == 4  # legacy field stays backwards-compatible
    assert summary["sessions"] == 9  # category other (mobility) is neither cardio nor strength

    # Training Trends weekly series carry the same classification totals.
    trend = next(t for t in data["trends"] if t["start"] == "2026-12-21")
    assert trend["cardio_count"] == 4 and trend["cardio_breakdown"]["other"] == 1
    assert trend["strength_breakdown"] == {"upper": 1, "lower": 1, "both": 1}
    series = next(t for t in data["all_trends"] if t["start"] == "2026-12-21")
    assert series["cardio_count"] == 4 and series["strength_count"] == 4
    # Empty weeks stay well-formed.
    empty = fitness.summarize({}, date(2026, 12, 14))
    assert empty["cardio_breakdown"] == {"run": 0, "bike": 0, "walk": 0, "other": 0}
    assert empty["strength_breakdown"] == {"upper": 0, "lower": 0, "both": 0}
    assert empty["cardio_count"] == empty["strength_count"] == 0


def test_legacy_workout_files_without_category_remain_valid(tmp_path, monkeypatch):
    client, root, _ = _isolated_client(tmp_path, monkeypatch)
    legacy = {
        "schema_version": 1,
        "date": "2026-12-21",
        "status": "workouts",
        "source": "chat",
        "confidence": "confirmed",
        "source_ref": "legacy",
        "workouts": [
            {"id": "2026-12-21-run-1", "sport": "run", "title": "Easy run", "intensity": "z1-2", "intensity_basis": "reported"},
            {"id": "2026-12-21-strength-1", "sport": "strength", "title": "Gym", "intensity": "strength", "intensity_basis": "not_applicable"},
        ],
    }
    path = path_for(root, date(2026, 12, 21))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(legacy))
    data = _week_summary(client)
    assert data["warnings"] == []
    summary = data["summary"]
    assert (summary["cardio_count"], summary["strength_count"]) == (1, 1)
    assert summary["cardio_breakdown"]["run"] == 1
    assert summary["strength_breakdown"] == {"upper": 0, "lower": 0, "both": 0}
    # Intensity fields are untouched.
    assert summary["categories"]["z1-2"] == 1 and summary["categories"]["strength"] == 1
    # Round-tripping a legacy day does not invent category fields on disk.
    loaded = DayRecord.model_validate_json(path.read_text())
    assert loaded.workouts[0].category is None and loaded.workouts[1].strength_focus is None


def test_post_workout_persists_category_and_focus(tmp_path, monkeypatch):
    client, root, _ = _isolated_client(tmp_path, monkeypatch)
    res = client.post(
        "/api/fitness/day/2026-12-21/workouts",
        json={"sport": "strength", "category": "strength", "strength_focus": "lower", "title": "Legs", "intensity": "strength"},
    )
    assert res.status_code == 200, res.text
    assert res.json()["workout"]["strength_focus"] == "lower"
    res = client.post("/api/fitness/day/2026-12-21/workouts", json={"sport": "other", "category": "cardio", "title": "Swim"})
    assert res.status_code == 200, res.text
    bad = client.post("/api/fitness/day/2026-12-21/workouts", json={"sport": "run", "strength_focus": "upper", "title": "Bad"})
    assert bad.status_code == 422
    summary = _week_summary(client)["summary"]
    assert summary["cardio_breakdown"]["other"] == 1
    assert summary["strength_breakdown"]["lower"] == 1


def test_quick_capture_and_import_normalize_category_aliases(tmp_path, monkeypatch):
    client, root, _ = _isolated_client(tmp_path, monkeypatch)
    day = {
        "date": "2026-12-21",
        "workouts": [
            {"id": "s1", "category": "strength", "subtype": "upper", "title": "Push"},
            {"id": "s2", "sport": "strength", "category": "strength", "strength_focus": "full", "title": "Full A", "intensity": "strength"},
            {"id": "s3", "category": "Strength", "focus": "Lower", "title": "Legs", "sport": "strength"},
            {"id": "s4", "category": "strength", "strength_focus": "Full Body", "title": "Full B"},
            {"id": "s5", "category": "strength", "strength_focus": "full_body", "title": "Full C"},
            {"id": "c1", "category": "cardio", "subtype": "bike", "title": "Ride"},
            {"id": "c2", "category": "cardio", "sport": "other", "subtype": "walk", "title": "Stroll"},
            {"id": "c3", "category": "cardio", "subtype": "rowing", "title": "Erg"},
            {"id": "c4", "category": "cardio", "sport": "run", "strength_focus": "", "title": "Run"},
            {"id": "s6", "category": "strength", "strength_focus": "upper", "intensity": "unknown", "title": "Upper Default"},
        ],
    }
    res = client.post("/api/fitness/quick-capture", json=day)
    assert res.status_code == 200, res.text
    saved = {w.id: w for w in DayRecord.model_validate_json(path_for(root, date(2026, 12, 21)).read_text()).workouts}
    assert (saved["s1"].sport, saved["s1"].strength_focus, saved["s1"].intensity) == ("strength", "upper", "strength")
    assert saved["s2"].strength_focus == "both"
    assert saved["s3"].category == "strength" and saved["s3"].strength_focus == "lower"
    assert saved["s4"].strength_focus == "both" and saved["s5"].strength_focus == "both"
    assert (saved["s6"].sport, saved["s6"].intensity, saved["s6"].strength_focus) == ("strength", "strength", "upper")
    assert (saved["c1"].sport, saved["c1"].category) == ("bike", "cardio")
    assert saved["c2"].sport == "walk"
    assert (saved["c3"].sport, saved["c3"].effective_category()) == ("other", "cardio")
    assert saved["c4"].strength_focus is None
    summary = _week_summary(client)["summary"]
    assert summary["cardio_breakdown"] == {"run": 1, "bike": 1, "walk": 1, "other": 1}
    assert summary["strength_breakdown"] == {"upper": 2, "lower": 1, "both": 3}
    assert "subtype" not in json.dumps(json.loads(path_for(root, date(2026, 12, 21)).read_text()))

    # import-json accepts the same aliases (preview and commit).
    other = {
        "schema_version": 1, "date": "2026-12-22", "status": "workouts", "source": "chat", "source_ref": "x",
        "workouts": [{"id": "i1", "category": "strength", "subtype": "full body", "title": "Gym"},
                     {"id": "i2", "category": "cardio", "subtype": "run", "title": "Jog"}],
    }
    res = client.post("/api/fitness/import-json", json={"raw_json": json.dumps(other), "preview": False})
    assert res.status_code == 200, res.text
    result = {w["id"]: w for w in res.json()["result"]["workouts"]}
    assert result["i1"]["strength_focus"] == "both" and result["i2"]["sport"] == "run"

    # Truly invalid values still fail validation cleanly.
    bad = {"date": "2026-12-23", "workouts": [{"id": "b1", "category": "strength", "strength_focus": "legs", "title": "x"}]}
    assert client.post("/api/fitness/quick-capture", json=bad).status_code == 422


def test_shortcut_prompt_documents_category_and_strength_focus(tmp_path, monkeypatch):
    client, _, _ = _isolated_client(tmp_path, monkeypatch)
    prompt = client.get("/api/fitness/prompt").json()["shortcut_prompt"]
    for needle in ("category", "cardio", "strength_focus", "upper, lower, or both", "zone_seconds", "session_feedback"):
        assert needle in prompt
    assert "strength_focus to null" in prompt
    assert "category to strength" in prompt
