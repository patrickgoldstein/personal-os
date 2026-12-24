import sqlite3
from fastapi.testclient import TestClient

import ai_gateway
import app
import continuous_learning
import daily_life
import db as db_store


def _make_client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "academic.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    db_store.init_db(db_file)
    daily_life.init_db()
    continuous_learning.init_db()
    return TestClient(app.app)


def test_learning_path(tmp_path, monkeypatch):
    c = _make_client(tmp_path, monkeypatch)
    base = "/api/learning"
    paths = c.get(base + "/paths").json()
    assert len(paths) == 1
    assert c.get(base + "/paths").json() == paths
    pid = paths[0]["id"]
    detail = c.get(f"{base}/paths/{pid}").json()
    first, second = detail["tasks"][:2]
    assert len(detail["tasks"]) == 14
    assert detail["today_minutes"] == 0
    assert detail["total_minutes"] == 0
    assert first["notes_count"] == 0

    assert c.post(f"{base}/tasks/{second['id']}/progress", json={"done": True}).status_code == 409
    assert (
        c.post(
            f"{base}/tasks/{first['id']}/progress",
            json={"done": False, "minutes": 60, "resume": "1:00:00"},
        ).status_code
        == 200
    )
    refreshed = c.get(f"{base}/paths/{pid}").json()
    assert refreshed["tasks"][0]["spent"] == 60
    assert refreshed["tasks"][0]["total_minutes"] == 60
    assert refreshed["tasks"][0]["today_minutes"] == 60
    assert refreshed["today_minutes"] == 60
    assert refreshed["total_minutes"] == 60

    assert (
        c.post(
            f"{base}/tasks/{first['id']}/progress",
            json={"done": True, "resume": "finished"},
        ).status_code
        == 200
    )
    assert c.post(f"{base}/tasks/{second['id']}/progress", json={"done": True}).status_code == 200
    assert c.post(f"{base}/tasks/{first['id']}/progress", json={"done": False}).status_code == 409
    assert (
        c.put(
            f"{base}/tasks/{first['id']}",
            json={"title": "Cycle", "dependencies": [second["id"]]},
        ).status_code
        == 400
    )
    assert (
        c.post(
            f"{base}/paths/{pid}/tasks",
            json={"title": "Unsafe", "url": "javascript:alert(1)"},
        ).status_code
        == 400
    )
    assert (tmp_path / "continuous-learning.sqlite").exists()


def test_playback_bookmarks(tmp_path, monkeypatch):
    c = _make_client(tmp_path, monkeypatch)
    base = "/api/learning"
    pid = c.get(base + "/paths").json()[0]["id"]
    first, second = c.get(f"{base}/paths/{pid}").json()["tasks"][:2]
    path = f"{base}/tasks/{first['id']}/playback"
    assert c.put(path, json={"seconds": 2535, "url": first["url"]}).status_code == 200
    assert c.get(f"{base}/paths/{pid}").json()["tasks"][0]["playback_seconds"] == 2535
    assert c.put(path, json={"seconds": -1, "url": first["url"]}).status_code == 422
    assert c.put(path, json={"seconds": 10, "url": second["url"]}).status_code == 409
    assert (
        c.put(
            f"{base}/tasks/{second['id']}/playback",
            json={"seconds": 10, "url": second["url"]},
        ).status_code
        == 409
    )
    assert (
        c.post(
            f"{base}/tasks/{first['id']}/progress",
            json={"done": False, "notes": "Remember gradients"},
        ).status_code
        == 200
    )
    assert c.get(f"{base}/paths/{pid}").json()["tasks"][0]["playback_seconds"] == 2535
    assert (
        c.put(
            f"{base}/tasks/{first['id']}",
            json={"title": "Replacement", "url": second["url"], "kind": "Video"},
        ).status_code
        == 200
    )
    assert c.get(f"{base}/paths/{pid}").json()["tasks"][0]["playback_seconds"] == 0


def test_init_db_no_per_request_ddl_and_wal(tmp_path, monkeypatch):
    c = _make_client(tmp_path, monkeypatch)
    cl_db = tmp_path / "continuous-learning.sqlite"
    assert cl_db.exists()

    conn = sqlite3.connect(cl_db)
    try:
        assert conn.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
    finally:
        conn.close()

    traced: list[str] = []
    real_connect = sqlite3.connect

    def traced_connect(*args, **kwargs):
        cx = real_connect(*args, **kwargs)
        cx.set_trace_callback(traced.append)
        return cx

    monkeypatch.setattr(continuous_learning.sqlite3, "connect", traced_connect)
    res = c.get("/api/learning/paths")
    assert res.status_code == 200
    assert traced
    for stmt in traced:
        upper = stmt.upper()
        assert "CREATE TABLE" not in upper, f"Unexpected per-request DDL: {stmt}"
        assert "PRAGMA TABLE_INFO" not in upper, f"Unexpected per-request PRAGMA: {stmt}"


def test_task_notes_crud_and_daily_life_signal(tmp_path, monkeypatch):
    c = _make_client(tmp_path, monkeypatch)
    tz = "America/New_York"
    pid = c.get("/api/learning/paths").json()[0]["id"]
    tid = c.get(f"/api/learning/paths/{pid}").json()["tasks"][0]["id"]

    # Initially learning is pending on Today
    before_status = {
        i["domain"]: i["status"]
        for i in c.get("/api/life/today", params={"tz": tz}).json()["items"]
    }
    assert before_status["learning"] == "pending"

    # Add timestamped and general notes
    n1 = c.post(
        f"/api/learning/tasks/{tid}/notes",
        params={"tz": tz},
        json={"seconds": 420, "text": "Chain rule intuition"},
    )
    assert n1.status_code == 200
    n1_data = n1.json()
    assert n1_data["seconds"] == 420
    assert n1_data["text"] == "Chain rule intuition"

    n2 = c.post(
        f"/api/learning/tasks/{tid}/notes",
        params={"tz": tz},
        json={"seconds": 95, "text": "Value wrapper class"},
    )
    assert n2.status_code == 200

    n3 = c.post(
        f"/api/learning/tasks/{tid}/notes",
        params={"tz": tz},
        json={"seconds": None, "text": "General summary note"},
    )
    assert n3.status_code == 200

    # Adding a note signaled daily_life -> learning is now done
    after_status = {
        i["domain"]: i["status"]
        for i in c.get("/api/life/today", params={"tz": tz}).json()["items"]
    }
    assert after_status["learning"] == "done"

    # Notes ordered by timestamp ascending, untimestamped last
    notes = c.get(f"/api/learning/tasks/{tid}/notes").json()
    assert [n["seconds"] for n in notes] == [95, 420, None]

    # Path detail reports notes_count = 3
    detail = c.get(f"/api/learning/paths/{pid}").json()
    assert detail["tasks"][0]["notes_count"] == 3

    # Delete a note
    assert c.delete(f"/api/learning/notes/{n1_data['id']}").status_code == 200
    assert len(c.get(f"/api/learning/tasks/{tid}/notes").json()) == 2
    assert c.delete(f"/api/learning/notes/{n1_data['id']}").status_code == 404


def test_delete_task_and_delete_path_cascades(tmp_path, monkeypatch):
    c = _make_client(tmp_path, monkeypatch)
    pid = c.get("/api/learning/paths").json()[0]["id"]
    first, second = c.get(f"/api/learning/paths/{pid}").json()["tasks"][:2]

    # Attach log + note to first task
    c.post(f"/api/learning/tasks/{first['id']}/progress", json={"done": False, "minutes": 15})
    c.post(f"/api/learning/tasks/{first['id']}/notes", json={"seconds": 60, "text": "Key derivation"})

    # Delete first task -> cascades its logs, notes, and removes dependency from second task
    assert c.delete(f"/api/learning/tasks/{first['id']}").status_code == 200
    after_tasks = c.get(f"/api/learning/paths/{pid}").json()["tasks"]
    assert all(t["id"] != first["id"] for t in after_tasks)
    second_after = next(t for t in after_tasks if t["id"] == second["id"])
    assert first["id"] not in second_after["dependencies"]
    assert c.delete(f"/api/learning/tasks/{first['id']}").status_code == 404

    # Delete entire seeded path -> cascades all tasks and does NOT resurrect on list_paths
    assert c.delete(f"/api/learning/paths/{pid}").status_code == 200
    assert c.get("/api/learning/paths").json() == []
    assert c.delete(f"/api/learning/paths/{pid}").status_code == 404


def test_global_search_includes_learning_tasks_and_respects_course_scope(tmp_path, monkeypatch):
    c = _make_client(tmp_path, monkeypatch)
    pid = c.get("/api/learning/paths").json()[0]["id"]
    first = c.get(f"/api/learning/paths/{pid}").json()["tasks"][0]
    c.post(
        f"/api/learning/tasks/{first['id']}/notes",
        json={"seconds": 120, "text": "Topological sort for autograd backward pass"},
    )

    # Unscoped global search returns learning_task matches
    res = c.get("/api/search", params={"q": "Makemore"})
    assert res.status_code == 200
    items = res.json()["items"]
    assert any(
        it["kind"] == "learning_task"
        and it["path_id"] == pid
        and "Makemore" in it["title"]
        and "AI foundations & language models · Video" == it["subtitle"]
        for it in items
    )

    # Note text also surfaces the learning_task
    note_res = c.get("/api/search", params={"q": "autograd backward pass"}).json()["items"]
    assert any(it["kind"] == "learning_task" and it["id"] == first["id"] for it in note_res)

    # Scoped to an academic course_id excludes learning_task results
    cid = c.post("/api/courses", json={"name": "Real Analysis"}).json()["id"]
    scoped = c.get("/api/search", params={"q": "Makemore", "course_id": cid}).json()["items"]
    assert scoped == []


def test_learning_task_tutor_scoping_routing_and_budget_logging(tmp_path, monkeypatch):
    c = _make_client(tmp_path, monkeypatch)
    pid = c.get("/api/learning/paths").json()[0]["id"]
    first = c.get(f"/api/learning/paths/{pid}").json()["tasks"][0]
    tid = first["id"]

    # Seed study context: resume position, playback bookmark, general notes, and timestamped notes
    assert (
        c.post(
            f"/api/learning/tasks/{tid}/progress",
            json={
                "done": False,
                "resume": "Backprop topological sort",
                "notes": "Focus on why gradients accumulate with +=.",
            },
        ).status_code
        == 200
    )
    assert c.put(f"/api/learning/tasks/{tid}/playback", json={"seconds": 1120, "url": first["url"]}).status_code == 200
    assert (
        c.post(
            f"/api/learning/tasks/{tid}/notes",
            json={"seconds": 420, "text": "Chain rule across fan-out nodes"},
        ).status_code
        == 200
    )

    # Configure routing models + model pricing so exact cost is computed via budget.py
    assert (
        c.put(
            "/api/ai/routing",
            json={"fast_model": "gpt-4o-mini", "deep_model": "gpt-4o"},
        ).status_code
        == 200
    )
    assert (
        c.put(
            "/api/budget",
            json={
                "monthly_budget": 30,
                "prices": {
                    "gpt-4o-mini": {"input": 0.15, "output": 0.60},
                    "gpt-4o": {"input": 2.50, "output": 10.0},
                },
            },
        ).status_code
        == 200
    )

    mock = ai_gateway.MockAIProvider(
        turns=[
            ai_gateway.MockTurn(
                chunks=["Gradients accumulate with `+=` because multivariable chain rule sums paths."],
                usage={"input_tokens": 1000, "output_tokens": 250},
                model="gpt-4o-mini",
            ),
            ai_gateway.MockTurn(
                chunks=["Deep derivation: $\\frac{\\partial L}{\\partial x} = \\sum_i \\frac{\\partial L}{\\partial y_i}\\frac{\\partial y_i}{\\partial x}$."],
                usage={"input_tokens": 2000, "output_tokens": 500},
                model="gpt-4o",
            ),
        ]
    )
    ai_gateway.set_provider(mock)
    try:
        # 1. Fast tier request with default allow_cloud=True and conversation history
        r_fast = c.post(
            f"/api/learning/tasks/{tid}/tutor",
            json={
                "prompt": "Why does Micrograd use += for grad?",
                "tier": "fast",
                "history": [
                    {"role": "user", "content": "What is a Value node?"},
                    {"role": "assistant", "content": "A scalar wrapper tracking data and grad."},
                ],
            },
        )
        assert r_fast.status_code == 200, r_fast.text
        fast_body = r_fast.json()
        assert fast_body["task_id"] == tid
        assert fast_body["tier"] == "fast"
        assert fast_body["model"] == "gpt-4o-mini"
        assert fast_body["seconds"] == 1120
        assert "+=" in fast_body["text"]
        # Exact cost: (1000 * 0.15 + 250 * 0.60) / 1_000_000 = 0.0003
        assert abs(fast_body["estimated_cost"] - 0.0003) < 1e-12

        # Verify strict context scoping sent to AI provider
        req0 = mock.requests[0]
        assert req0.task == "learning_tutor"
        assert req0.model == "gpt-4o-mini"
        assert "AI foundations & language models" in req0.instructions
        assert first["title"] in req0.instructions
        assert first["url"] in req0.instructions
        assert "18:40" in req0.instructions
        assert "Backprop topological sort" in req0.instructions
        assert "Focus on why gradients accumulate with +=." in req0.instructions
        assert "[7:00] Chain rule across fan-out nodes" in req0.instructions
        assert len(req0.input_items) == 3
        assert req0.input_items[-1]["content"] == "Why does Micrograd use += for grad?"

        # 2. Deep tier request with explicit current_seconds override
        r_deep = c.post(
            f"/api/learning/tasks/{tid}/tutor",
            json={
                "prompt": "Show the multivariable chain rule formula.",
                "tier": "deep",
                "current_seconds": 500,
            },
        )
        assert r_deep.status_code == 200, r_deep.text
        deep_body = r_deep.json()
        assert deep_body["tier"] == "deep"
        assert deep_body["model"] == "gpt-4o"
        assert deep_body["seconds"] == 500
        assert "8:20" in mock.requests[1].instructions
        # Exact cost: (2000 * 2.50 + 500 * 10.0) / 1_000_000 = 0.01
        assert abs(deep_body["estimated_cost"] - 0.01) < 1e-12

        # 3. Verify ai_event rows were persisted and reflected in /api/budget
        budget_res = c.get("/api/budget").json()
        assert budget_res["requests"] == 2
        assert abs(budget_res["estimated_cost"] - 0.0103) < 1e-9

        # 4. Guardrails: allow_cloud=False, blank prompt, missing task
        assert (
            c.post(
                f"/api/learning/tasks/{tid}/tutor",
                json={"prompt": "Help", "allow_cloud": False},
            ).status_code
            == 400
        )
        assert (
            c.post(
                f"/api/learning/tasks/{tid}/tutor",
                json={"prompt": "   "},
            ).status_code
            == 400
        )
        assert (
            c.post(
                "/api/learning/tasks/999999/tutor",
                json={"prompt": "Help"},
            ).status_code
            == 404
        )
    finally:
        ai_gateway.reset_provider()

    # 5. Unconfigured provider returns 503 cleanly (no network call)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    r_unconf = c.post(
        f"/api/learning/tasks/{tid}/tutor",
        json={"prompt": "Help"},
    )
    assert r_unconf.status_code == 503
