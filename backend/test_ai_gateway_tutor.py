"""Tests for Slice 4: Async AI Gateway, SSE streaming, model routing, sparring personas, and tools."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from email.utils import format_datetime
import json

from fastapi.testclient import TestClient
import httpx
import pytest

import ai_gateway
import app
import budget


def parse_sse(raw_text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for frame in raw_text.replace("\r\n", "\n").split("\n\n"):
        if not frame.strip():
            continue
        ev_name = "message"
        data_lines: list[str] = []
        for line in frame.split("\n"):
            if line.startswith("event:"):
                ev_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        if data_lines:
            events.append((ev_name, json.loads("\n".join(data_lines))))
    return events


def seed_workspace(client: TestClient):
    cid = client.post("/api/courses", json={"name": "Applied Math"}).json()["id"]
    mid = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 4: Laplace"}).json()["id"]
    sid = client.post(f"/api/modules/{mid}/sections", json={"name": "Laplace Transforms"}).json()["id"]
    client.put(
        f"/api/sections/{sid}",
        json={"guide": "# Laplace Transform\n\nDefinition: $\\mathcal{L}\\{f(t)\\} = \\int_0^\\infty e^{-st} f(t)\\,dt$.\n\nAssume exponential order."},
    )
    pre_cid = client.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Improper Integrals", "module_id": mid, "guide_section_id": sid},
    ).json()["id"]
    dep_cid = client.post(
        f"/api/courses/{cid}/concepts",
        json={
            "title": "Laplace Existence",
            "module_id": mid,
            "guide_section_id": sid,
            "prerequisites": [pre_cid],
        },
    ).json()["id"]
    # Lower prerequisite mastery so upstream diagnosis picks it cleanly
    client.patch(f"/api/concepts/{pre_cid}", json={"mastery_score": 1.5, "decay_flag": True})
    # Add an open Error Bank entry
    eb_id = client.post(
        f"/api/courses/{cid}/error-bank",
        json={
            "module_id": mid,
            "concept_id": dep_cid,
            "severity": "P0",
            "error_tag": "theorem_condition_missed",
            "summary": "Forgot to check abscissa of convergence Re(s) > a.",
            "guide_section_id": sid,
        },
    ).json()["id"]
    qid = client.post(
        f"/api/modules/{mid}/drills",
        json={
            "label": "Cold-Start Laplace 1",
            "group_name": "Laplace Existence",
            "statement": "Find the transform of $f(t) = e^{3t}$ and state its domain of convergence.",
            "solution": "$\\frac{1}{s-3}$ for $\\operatorname{Re}(s) > 3$.",
            "drill_tier": "derive",
            "scaffolding": "stripped",
            "answer_type": "Expression",
            "expected_answer": "1/(x - 3)",
            "rubric_checkpoints": [
                {"criterion": "Correct integral setup", "weight": 30},
                {"criterion": "Explicit convergence condition Re(s) > 3", "weight": 40},
                {"criterion": "Clean final expression", "weight": 30},
            ],
            "concept_id": dep_cid,
        },
    ).json()["id"]
    return {
        "course_id": cid,
        "module_id": mid,
        "section_id": sid,
        "prereq_id": pre_cid,
        "concept_id": dep_cid,
        "error_bank_id": eb_id,
        "question_id": qid,
    }


def test_retry_after_and_bounded_429_503_backoff():
    # Unit checks for parse_retry_after
    now = datetime(2026, 12, 15, 12, 0, 0, tzinfo=timezone.utc)
    future_http_date = format_datetime(now + timedelta(seconds=4), usegmt=True)
    assert ai_gateway.parse_retry_after("2.5", cap_seconds=10.0) == 2.5
    assert ai_gateway.parse_retry_after("999", cap_seconds=10.0) == 10.0
    assert ai_gateway.parse_retry_after("-3", cap_seconds=10.0) == 0.0
    assert abs((ai_gateway.parse_retry_after(future_http_date, cap_seconds=10.0, now=now) or 0) - 4.0) < 0.01

    calls = {"n": 0}
    sleeps: list[float] = []

    async def fake_sleep(delay: float):
        sleeps.append(delay)

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429, headers={"Retry-After": "1.5"}, json={"error": "rate_limit"})
        if calls["n"] == 2:
            return httpx.Response(503, json={"error": "unavailable"})
        if calls["n"] == 3:
            return httpx.Response(429, headers={"Retry-After": "999"}, json={"error": "rate_limit"})
        return httpx.Response(
            200,
            json={
                "id": "resp_ok",
                "status": "completed",
                "model": "gpt-4o-mini",
                "usage": {"input_tokens": 50, "output_tokens": 12},
                "output": [
                    {"type": "message", "content": [{"type": "output_text", "text": "Recovered!"}]}
                ],
            },
        )

    provider = ai_gateway.OpenAIProvider(
        api_key="test-key",
        max_retries=3,
        base_delay=0.5,
        max_delay=8.0,
        retry_after_cap=6.0,
        sleep_fn=fake_sleep,
        rng=lambda: 0.5,
        transport=httpx.MockTransport(handler),
    )
    req = ai_gateway.GatewayRequest(
        task="tutor",
        instructions="Help",
        input_items=[{"role": "user", "content": "hi"}],
        model="gpt-4o-mini",
        allow_cloud=True,
    )
    res = asyncio.run(provider.complete(req))
    assert res.text == "Recovered!"
    assert calls["n"] == 4
    # 1st sleep honored Retry-After=1.5; 2nd sleep used exp backoff (0.5*2^1=1.0 + jitter 0.5*0.5=0.25 = 1.25); 3rd capped at 6.0
    assert sleeps == [1.5, 1.25, 6.0]

    # Exhausting max_retries raises GatewayError
    fail_sleeps: list[float] = []

    async def fail_sleep(d: float):
        fail_sleeps.append(d)

    always_503 = ai_gateway.OpenAIProvider(
        api_key="test-key",
        max_retries=2,
        base_delay=0.25,
        sleep_fn=fail_sleep,
        rng=lambda: 0.0,
        transport=httpx.MockTransport(lambda _r: httpx.Response(503, json={"error": "down"})),
    )
    with pytest.raises(ai_gateway.GatewayError) as exc_info:
        asyncio.run(always_503.complete(req))
    assert exc_info.value.status_code == 503
    assert exc_info.value.retryable is True
    assert fail_sleeps == [0.25, 0.5]

    # Streaming also retries 429 -> 200 SSE
    stream_attempts = {"n": 0}
    stream_sleeps: list[float] = []

    async def stream_sleep(d: float):
        stream_sleeps.append(d)

    def stream_handler(_r: httpx.Request) -> httpx.Response:
        stream_attempts["n"] += 1
        if stream_attempts["n"] == 1:
            return httpx.Response(429, headers={"Retry-After": "0.75"})
        sse_body = (
            'event: response.output_text.delta\n'
            'data: {"type":"response.output_text.delta","delta":"Hello "}\n\n'
            'event: response.output_text.delta\n'
            'data: {"type":"response.output_text.delta","delta":"world!"}\n\n'
            'event: response.completed\n'
            'data: {"type":"response.completed","response":{"model":"gpt-4o-mini","usage":{"input_tokens":10,"output_tokens":2},"output":[]}}\n\n'
        )
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=sse_body.encode())

    stream_provider = ai_gateway.OpenAIProvider(
        api_key="test-key",
        max_retries=2,
        sleep_fn=stream_sleep,
        transport=httpx.MockTransport(stream_handler),
    )

    async def collect():
        return [ev async for ev in stream_provider.stream_complete(req)]

    events = asyncio.run(collect())
    assert stream_sleeps == [0.75]
    assert [e.event for e in events] == ["delta", "delta", "done"]
    assert "".join(e.data["text"] for e in events if e.event == "delta") == "Hello world!"


def test_sse_streaming_tools_and_review_gated_proposals(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "stream.sqlite")
    app.init_db()
    client = TestClient(app.app)
    ids = seed_workspace(client)

    mock = ai_gateway.MockAIProvider(
        turns=[
            # Round 1: invoke read-only tools + both review-gated proposal tools
            ai_gateway.MockTurn(
                tool_calls=[
                    ai_gateway.ToolCallRequest(
                        call_id="c1",
                        name="verify_math",
                        arguments={"answer": "2*(x + 1)", "expected": "2*x + 2", "answer_type": "Expression"},
                    ),
                    ai_gateway.ToolCallRequest(
                        call_id="c2",
                        name="get_guide_section",
                        arguments={"section_id": ids["section_id"], "query": "exponential"},
                    ),
                    ai_gateway.ToolCallRequest(
                        call_id="c3",
                        name="get_error_bank",
                        arguments={"concept_id": ids["concept_id"]},
                    ),
                    ai_gateway.ToolCallRequest(
                        call_id="c4",
                        name="get_concept_prerequisites",
                        arguments={"concept_id": ids["concept_id"]},
                    ),
                    ai_gateway.ToolCallRequest(
                        call_id="c5",
                        name="propose_guide_patch",
                        arguments={
                            "section_id": ids["section_id"],
                            "before_text": "Assume exponential order.",
                            "after_text": "Assume exponential order ($|f(t)| \\le M e^{at}$ for $t \\ge 0$) and $\\operatorname{Re}(s) > a$.",
                            "rationale": "Make the convergence abscissa explicit in the guide.",
                        },
                    ),
                    ai_gateway.ToolCallRequest(
                        call_id="c6",
                        name="propose_error_entry",
                        arguments={
                            "concept_id": ids["concept_id"],
                            "error_tag": "boundary_or_edge_case",
                            "severity": "P1",
                            "summary": "Omitted lower limit t=0 check during Laplace integration.",
                        },
                    ),
                ],
                usage={"input_tokens": 200, "output_tokens": 60},
            ),
            # Round 2: streamed final synthesis
            ai_gateway.MockTurn(
                chunks=["SymPy confirmed $2(x+1) = 2x+2$. ", "I also proposed a guide clarification below."],
                usage={"input_tokens": 300, "output_tokens": 40},
            ),
        ]
    )
    ai_gateway.set_provider(mock)
    try:
        # Explicit allow_cloud=False still rejected; default allow_cloud=True succeeds
        denied = client.post(
            "/api/tutor/stream",
            json={
                "module_id": ids["module_id"],
                "kind": "section",
                "target_id": ids["section_id"],
                "text": "Check my simplification and guide note.",
                "mode": "explain",
                "allow_cloud": False,
            },
        )
        assert denied.status_code == 400

        resp = client.post(
            "/api/tutor/stream",
            json={
                "module_id": ids["module_id"],
                "kind": "section",
                "target_id": ids["section_id"],
                "text": "Check my simplification and guide note.",
                "mode": "explain",
            },
        )
        assert resp.status_code == 200
        assert "text/event-stream" in resp.headers["content-type"]

        events = parse_sse(resp.text)
        ev_types = [t for t, _ in events]
        assert "tool_call" in ev_types
        assert "tool_result" in ev_types
        assert "proposal" in ev_types
        assert "delta" in ev_types
        assert ev_types[-1] == "done"

        tool_results = {d["name"]: d["result"] for t, d in events if t == "tool_result"}
        assert tool_results["verify_math"]["verdict"] == "Correct"
        assert tool_results["get_guide_section"]["found"] is True
        assert "exponential order" in tool_results["get_guide_section"]["excerpt"]
        assert tool_results["get_error_bank"]["count"] == 1
        assert tool_results["get_concept_prerequisites"]["weakest_prerequisite"]["title"] == "Improper Integrals"

        deltas = "".join(d["text"] for t, d in events if t == "delta")
        assert deltas == "SymPy confirmed $2(x+1) = 2x+2$. I also proposed a guide clarification below."

        proposals = [d for t, d in events if t == "proposal"]
        assert len(proposals) == 2
        guide_prop = next(p for p in proposals if p["tool_name"] == "propose_guide_patch")
        err_prop = next(p for p in proposals if p["tool_name"] == "propose_error_entry")
        assert guide_prop["status"] == "pending"
        assert err_prop["status"] == "pending"

        # Proposals MUST NOT auto-mutate guide or Error Bank before acceptance
        mod_before = client.get(f"/api/modules/{ids['module_id']}").json()
        assert "Assume exponential order." in mod_before["sections"][0]["guide"]
        revs_before = client.get(f"/api/sections/{ids['section_id']}/revisions").json()
        assert len(client.get(f"/api/courses/{ids['course_id']}/error-bank").json()) == 1

        # Rejecting error proposal -> zero mutation
        rej = client.post(f"/api/tutor/proposals/{err_prop['id']}/resolve", json={"decision": "reject"})
        assert rej.status_code == 200
        assert rej.json()["status"] == "rejected"
        assert len(client.get(f"/api/courses/{ids['course_id']}/error-bank").json()) == 1
        assert len(client.get(f"/api/sections/{ids['section_id']}/revisions").json()) == len(revs_before)

        # Accepting guide patch -> snapshots guide_revision and updates section guide
        acc = client.post(f"/api/tutor/proposals/{guide_prop['id']}/resolve", json={"decision": "accept"})
        assert acc.status_code == 200
        assert acc.json()["status"] == "accepted"
        mod_after = client.get(f"/api/modules/{ids['module_id']}").json()
        assert "\\operatorname{Re}(s) > a" in mod_after["sections"][0]["guide"]
        revs_after = client.get(f"/api/sections/{ids['section_id']}/revisions").json()
        assert len(revs_after) == len(revs_before) + 1
        assert "Assume exponential order." in revs_after[0]["guide"]

        # Double-resolve returns 409
        assert client.post(f"/api/tutor/proposals/{guide_prop['id']}/resolve", json={"decision": "accept"}).status_code == 409

        # Accept a new error bank proposal -> persists to error_bank_entry
        mock2 = ai_gateway.MockAIProvider(
            turns=[
                ai_gateway.MockTurn(
                    tool_calls=[
                        ai_gateway.ToolCallRequest(
                            call_id="c_err",
                            name="propose_error_entry",
                            arguments={
                                "concept_id": ids["concept_id"],
                                "error_tag": "algebraic_slip",
                                "severity": "P1",
                                "summary": "Sign flip in exponent during integration.",
                            },
                        )
                    ]
                ),
                ai_gateway.MockTurn(chunks=["Logged an error proposal for review."]),
            ]
        )
        ai_gateway.set_provider(mock2)
        res2 = client.post(
            "/api/tutor",
            json={
                "module_id": ids["module_id"],
                "kind": "section",
                "target_id": ids["section_id"],
                "text": "Flag my sign slip.",
                "mode": "feedback",
                "allow_cloud": True,
            },
        ).json()
        p_err_id = res2["proposals"][0]["id"]
        acc_err = client.post(f"/api/tutor/proposals/{p_err_id}/resolve", json={"decision": "accept"})
        assert acc_err.status_code == 200
        eb_list = client.get(f"/api/courses/{ids['course_id']}/error-bank").json()
        assert len(eb_list) == 2
        assert any(e["error_tag"] == "algebraic_slip" for e in eb_list)
    finally:
        ai_gateway.reset_provider()


def test_bounded_tool_loop_caps_at_three_rounds(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "loop.sqlite")
    app.init_db()
    client = TestClient(app.app)
    ids = seed_workspace(client)

    # Script 5 consecutive tool-call rounds; gateway must stop executing tools after 3 rounds
    turns = [
        ai_gateway.MockTurn(
            tool_calls=[
                ai_gateway.ToolCallRequest(
                    call_id=f"c{i}",
                    name="verify_math",
                    arguments={"answer": "1+1", "expected": "2", "answer_type": "Exact"},
                )
            ]
        )
        for i in range(1, 6)
    ]
    mock = ai_gateway.MockAIProvider(turns=turns)
    ai_gateway.set_provider(mock)
    try:
        resp = client.post(
            "/api/tutor/stream",
            json={
                "module_id": ids["module_id"],
                "kind": "section",
                "target_id": ids["section_id"],
                "text": "Loop test",
                "mode": "explain",
                "allow_cloud": True,
            },
        )
        assert resp.status_code == 200
        events = parse_sse(resp.text)
        tool_results = [d for t, d in events if t == "tool_result"]
        assert len(tool_results) == 3
        # Final 4th request has tools=[] to force completion
        assert len(mock.requests) == 4
        assert mock.requests[-1].tools == []
    finally:
        ai_gateway.reset_provider()


def test_server_enforced_sparring_personas_and_zero_hint_dojo_gate(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "personas.sqlite")
    app.init_db()
    client = TestClient(app.app)
    ids = seed_workspace(client)

    # Start a Cold-Start FSRS Sparring session
    sess = client.post(
        f"/api/modules/{ids['module_id']}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring"},
    ).json()
    sid = sess["id"]
    qid = ids["question_id"]

    mock = ai_gateway.MockAIProvider(
        turns=[
            ai_gateway.MockTurn(chunks=["Score: 60/100. Missing Re(s) > 3 condition."]),
            ai_gateway.MockTurn(chunks=["Phase 1 setup missed convergence domain. Error tag: theorem_condition_missed."]),
            ai_gateway.MockTurn(chunks=["Probe 1: What condition guarantees the improper integral converges?"]),
            ai_gateway.MockTurn(chunks=["Probe 2: Recall your Improper Integrals prerequisite."]),
            ai_gateway.MockTurn(chunks=["Probe 3: Check the sign of (a - s) as t -> infinity."]),
            ai_gateway.MockTurn(chunks=["Probe 4: Still capped at level 3."]),
        ]
    )
    ai_gateway.set_provider(mock)
    try:
        # 1. exam_grader: 409 on hint & explain during active attempt
        for mode in ("hint", "explain"):
            r_stream = client.post(
                "/api/tutor/stream",
                json={
                    "module_id": ids["module_id"],
                    "kind": "dojo",
                    "target_id": qid,
                    "session_id": sid,
                    "text": "Help me start",
                    "mode": mode,
                    "persona": "exam_grader",
                    "allow_cloud": True,
                },
            )
            assert r_stream.status_code == 409
            r_sync = client.post(
                "/api/tutor",
                json={
                    "module_id": ids["module_id"],
                    "kind": "dojo",
                    "target_id": qid,
                    "session_id": sid,
                    "text": "Help me start",
                    "mode": mode,
                    "persona": "exam_grader",
                    "allow_cloud": True,
                },
            )
            assert r_sync.status_code == 409

        # exam_grader allows feedback on submitted work and injects rubric_checkpoints
        r_grade = client.post(
            "/api/tutor",
            json={
                "module_id": ids["module_id"],
                "kind": "dojo",
                "target_id": qid,
                "session_id": sid,
                "text": "Grade my work",
                "answer": "1/(s-3)",
                "mode": "feedback",
                "persona": "exam_grader",
                "allow_cloud": True,
            },
        )
        assert r_grade.status_code == 200
        assert r_grade.json()["tier"] == "deep"
        grade_req = mock.requests[0]
        assert "rubric_checkpoints" in grade_req.input_items[0]["content"]
        assert "0-100" in grade_req.instructions

        # 2. cold_start_derivation: 409 on hint & explain during active attempt
        for mode in ("hint", "explain"):
            r_cs = client.post(
                "/api/tutor/stream",
                json={
                    "module_id": ids["module_id"],
                    "kind": "dojo",
                    "target_id": qid,
                    "session_id": sid,
                    "text": "Give me a hint",
                    "mode": mode,
                    "persona": "cold_start_derivation",
                    "allow_cloud": True,
                },
            )
            assert r_cs.status_code == 409

        # cold_start_derivation feedback checks <= 3 sentence instruction & strips cues on active hidden-cue session
        r_cs_fb = client.post(
            "/api/tutor",
            json={
                "module_id": ids["module_id"],
                "kind": "dojo",
                "target_id": qid,
                "session_id": sid,
                "text": "Evaluate my Phase 1 setup",
                "mode": "feedback",
                "persona": "cold_start_derivation",
                "allow_cloud": True,
            },
        )
        assert r_cs_fb.status_code == 200
        cs_req = mock.requests[1]
        cs_payload = json.loads(cs_req.input_items[0]["content"])
        assert "group" not in cs_payload["context"]
        assert "module_name" not in cs_payload["context"]
        assert "<= 3 sentences" in cs_req.instructions

        # 3. socratic_interrogator: progressive hint levels 1..3 + prereq & Error Bank context + server-side hints_used
        levels = []
        for idx in range(4):
            r_soc = client.post(
                "/api/tutor",
                json={
                    "module_id": ids["module_id"],
                    "kind": "dojo",
                    "target_id": qid,
                    "session_id": sid,
                    "text": f"I am stuck step {idx + 1}",
                    "mode": "hint",
                    "persona": "socratic_interrogator",
                    "allow_cloud": True,
                },
            )
            assert r_soc.status_code == 200
            levels.append(r_soc.json()["hint_level"])
        assert levels == [1, 2, 3, 3]

        soc_req = mock.requests[2]
        soc_payload = json.loads(soc_req.input_items[0]["content"])
        assert soc_payload["context"]["weakest_prerequisite"]["title"] == "Improper Integrals"
        assert len(soc_payload["context"]["open_error_bank"]) == 1
        assert "FORBID revealing the next algebraic" in soc_req.instructions

        # Server-tracked hints_used cannot be bypassed by client sending hints_used=0 -> blocks zero-hint stripped pass!
        client.put(
            f"/api/sessions/{sid}/items/{qid}",
            json={"result": "Independent", "confidence_pre": 4, "rubric_score": 95, "hints_used": 0},
        )
        hydrated = client.get(f"/api/sessions/{sid}").json()
        assert hydrated["items"][0]["hints_used"] >= 4
        assert hydrated["items"][0]["sparring_persona"] == "socratic_interrogator"
        gate = client.get(f"/api/modules/{ids['module_id']}/dojo-gate").json()
        assert gate["checks"]["stripped_drill_passed"] is False
    finally:
        ai_gateway.reset_provider()


def test_task_based_model_routing_and_exact_decimal_cost_logging(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "routing.sqlite")
    app.init_db()
    client = TestClient(app.app)
    ids = seed_workspace(client)

    # Default routing
    default_r = client.get("/api/ai/routing").json()
    assert default_r["fast_model"]
    assert default_r["deep_model"]

    # Update routing tiers
    put_r = client.put(
        "/api/ai/routing",
        json={
            "fast_model": "gpt-fast-custom",
            "deep_model": "gpt-deep-custom",
            "task_tiers": {"tutor_hint": "fast", "tutor_feedback": "deep"},
        },
    )
    assert put_r.status_code == 200
    assert client.get("/api/ai/routing").json()["fast_model"] == "gpt-fast-custom"
    assert client.get("/api/ai/routing").json()["deep_model"] == "gpt-deep-custom"

    # Configure exact pricing in budget
    client.put(
        "/api/budget",
        json={
            "monthly_budget": 20,
            "prices": {
                "gpt-fast-custom": {"input": 0.5, "cached_input": 0.25, "output": 1.5},
                "gpt-deep-custom": {"input": 4.0, "cached_input": 1.0, "output": 12.0},
            },
        },
    )

    mock = ai_gateway.MockAIProvider(
        turns=[
            # Fast call: 1,000,000 input (200,000 cached) + 100,000 output -> 800k*0.5 + 200k*0.25 + 100k*1.5 = $0.40 + $0.05 + $0.15 = $0.60
            ai_gateway.MockTurn(
                chunks=["Quick hint"],
                usage={
                    "input_tokens": 1_000_000,
                    "input_tokens_details": {"cached_tokens": 200_000},
                    "output_tokens": 100_000,
                },
            ),
            # Deep call: 500,000 input + 100,000 output -> 500k*4.0 + 100k*12.0 = $2.00 + $1.20 = $3.20
            ai_gateway.MockTurn(
                chunks=["Deep rubric feedback"],
                usage={"input_tokens": 500_000, "output_tokens": 100_000},
            ),
        ]
    )
    ai_gateway.set_provider(mock)
    try:
        r_fast = client.post(
            "/api/tutor",
            json={
                "module_id": ids["module_id"],
                "kind": "section",
                "target_id": ids["section_id"],
                "text": "Quick hint please",
                "mode": "hint",
                "persona": "standard_tutor",
                "allow_cloud": True,
            },
        ).json()
        assert r_fast["model"] == "gpt-fast-custom"
        assert r_fast["tier"] == "fast"
        assert Decimal(str(r_fast["estimated_cost"])) == Decimal("0.6")

        r_deep = client.post(
            "/api/tutor",
            json={
                "module_id": ids["module_id"],
                "kind": "section",
                "target_id": ids["section_id"],
                "text": "Deep feedback please",
                "mode": "feedback",
                "persona": "standard_tutor",
                "allow_cloud": True,
            },
        ).json()
        assert r_deep["model"] == "gpt-deep-custom"
        assert r_deep["tier"] == "deep"
        assert Decimal(str(r_deep["estimated_cost"])) == Decimal("3.2")

        summary = client.get("/api/budget").json()
        assert summary["requests"] == 2
        assert summary["unpriced"] == 0
        assert Decimal(str(summary["estimated_cost"])) == Decimal("3.8")
        assert Decimal(str(summary["remaining"])) == Decimal("16.2")
        # Also double-check budget.estimate exactness
        assert budget.estimate(
            {"input_tokens": 1_000_000, "input_tokens_details": {"cached_tokens": 200_000}, "output_tokens": 100_000},
            budget.Price(input=0.5, cached_input=0.25, output=1.5),
        ) == Decimal("0.60")
    finally:
        ai_gateway.reset_provider()


def test_tools_enforce_strict_course_scope(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "scope.sqlite")
    app.init_db()
    client = TestClient(app.app)
    ids_a = seed_workspace(client)
    ids_b = seed_workspace(client)

    mock = ai_gateway.MockAIProvider(
        turns=[
            ai_gateway.MockTurn(
                tool_calls=[
                    ai_gateway.ToolCallRequest(
                        call_id="x1",
                        name="get_error_bank",
                        arguments={"concept_id": ids_b["concept_id"]},
                    ),
                    ai_gateway.ToolCallRequest(
                        call_id="x2",
                        name="get_concept_prerequisites",
                        arguments={"concept_id": ids_b["concept_id"]},
                    ),
                    ai_gateway.ToolCallRequest(
                        call_id="x3",
                        name="propose_guide_patch",
                        arguments={
                            "section_id": ids_b["section_id"],
                            "before_text": "Assume exponential order.",
                            "after_text": "Malicious cross-course edit",
                            "rationale": "Cross-course attempt",
                        },
                    ),
                ]
            ),
            ai_gateway.MockTurn(chunks=["Scope enforced."]),
        ]
    )
    ai_gateway.set_provider(mock)
    try:
        resp = client.post(
            "/api/tutor/stream",
            json={
                "module_id": ids_a["module_id"],
                "kind": "section",
                "target_id": ids_a["section_id"],
                "text": "Inspect other course",
                "mode": "explain",
                "allow_cloud": True,
            },
        )
        assert resp.status_code == 200
        events = parse_sse(resp.text)
        tool_results = {d["name"]: d["result"] for t, d in events if t == "tool_result"}
        assert "error" in tool_results["get_error_bank"]
        assert "error" in tool_results["get_concept_prerequisites"]
        assert "error" in tool_results["propose_guide_patch"]
        # No cross-course proposal was created
        assert client.get("/api/tutor/proposals", params={"course_id": ids_b["course_id"], "status": "all"}).json() == []
    finally:
        ai_gateway.reset_provider()


def test_tutor_citations_grounded_tools_and_history(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "citations.sqlite")
    app.init_db()
    client = TestClient(app.app)
    ids = seed_workspace(client)

    mock = ai_gateway.MockAIProvider(
        turns=[
            ai_gateway.MockTurn(
                tool_calls=[
                    ai_gateway.ToolCallRequest(
                        call_id="c1",
                        name="get_guide_section",
                        arguments={"section_id": ids["section_id"], "query": "exponential"},
                    ),
                    ai_gateway.ToolCallRequest(
                        call_id="c2",
                        name="verify_math",
                        arguments={"answer": "1/(x-3)", "expected": "1/(x - 3)", "answer_type": "Expression"},
                    ),
                ]
            ),
            ai_gateway.MockTurn(chunks=["Checked against the Laplace Transforms guide and SymPy."]),
        ]
    )
    ai_gateway.set_provider(mock)
    try:
        resp = client.post(
            "/api/tutor/stream",
            json={
                "module_id": ids["module_id"],
                "kind": "section",
                "target_id": ids["section_id"],
                "text": "Verify exponential order and 1/(x-3)",
                "mode": "explain",
                "allow_cloud": True,
            },
        )
        assert resp.status_code == 200
        events = parse_sse(resp.text)
        done_events = [d for t, d in events if t == "done"]
        assert len(done_events) == 1
        done = done_events[0]
        assert done["grounded"] is True
        citations = done["citations"]
        kinds = {c["kind"] for c in citations}
        assert "guide_section" in kinds
        assert "sympy_verified" in kinds
        guide_cits = [c for c in citations if c["kind"] == "guide_section"]
        assert len(guide_cits) == 1
        assert guide_cits[0]["section_id"] == ids["section_id"]
        assert guide_cits[0]["module_id"] == ids["module_id"]
        assert "Laplace Transforms" in guide_cits[0]["label"]

        # Verify citations persist on contextual history reload
        hist = client.get(
            f"/api/modules/{ids['module_id']}/context-tutor",
            params={"kind": "section", "target_id": ids["section_id"]},
        ).json()
        assert len(hist) == 1
        assert len(hist[0]["citations"]) == len(citations)
        assert any(c["kind"] == "sympy_verified" for c in hist[0]["citations"])
    finally:
        ai_gateway.reset_provider()


def test_tutor_citations_ungrounded_fallback_on_empty_context(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "citations_ungrounded.sqlite")
    app.init_db()
    client = TestClient(app.app)
    cid = client.post("/api/courses", json={"name": "General Math"}).json()["id"]
    mid = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 1"}).json()["id"]
    empty_sid = client.post(f"/api/modules/{mid}/sections", json={"name": "Empty Draft"}).json()["id"]

    mock = ai_gateway.MockAIProvider(
        turns=[ai_gateway.MockTurn(chunks=["Here is a general explanation of integration by parts."])]
    )
    ai_gateway.set_provider(mock)
    try:
        resp = client.post(
            "/api/tutor",
            json={
                "module_id": mid,
                "kind": "section",
                "target_id": empty_sid,
                "text": "Explain integration by parts generally.",
                "mode": "explain",
                "allow_cloud": True,
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["grounded"] is False
        assert len(body["citations"]) == 1
        assert body["citations"][0]["kind"] == "ungrounded"
        assert body["citations"][0]["grounded"] is False
        assert "not directly quoted" in body["citations"][0]["label"].lower()
    finally:
        ai_gateway.reset_provider()
