"""Tests for math-first Math | Why worked problems, deterministic parser, and AI reformat endpoints."""
from __future__ import annotations

import base64
import io
import json
from pathlib import Path
import zipfile

from fastapi.testclient import TestClient
import pytest

import ai_gateway
import app
import math_format


PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def _make_zip(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "math_first.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    monkeypatch.setenv("PERSONAL_OS_BLOBS_DIR", str(tmp_path / "blobs"))
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("PERSONAL_OS_MODEL", raising=False)
    monkeypatch.delenv("PERSONAL_OS_FAST_MODEL", raising=False)
    monkeypatch.delenv("PERSONAL_OS_DEEP_MODEL", raising=False)
    ai_gateway.reset_provider()
    app.init_db()
    yield TestClient(app.app)
    ai_gateway.reset_provider()


def test_deterministic_parser_upgrades_legacy_8_stage_prose_without_data_loss():
    legacy_solution = """**SOURCE / CONTEXT**
Module 15 — Quiz 1 — Question 1 (Section 15.1)

**GIVEN / FIND**
Find $\\iint_R (2x + y)\\,dA$ over $R = [0, 1] \\times [0, 2]$.

**METHOD SELECTION**
Apply Fubini's Theorem on a rectangular region.

**SOLUTION**
1. $\\int_0^2 \\int_0^1 (2x + y)\\,dx\\,dy$ — Set up iterated integral with constant rectangular limits
2. $\\int_0^1 (2x + y)\\,dx = [x^2 + xy]_0^1 = 1 + y$ — Integrate with respect to $x$, holding $y$ constant
3. $\\int_0^2 (1 + y)\\,dy = [y + \\frac{y^2}{2}]_0^2 = 2 + 2 = 4$ — Integrate outer variable $y$ from $0$ to $2$

**ANSWER**
$4$

**VERIFICATION**
Average value on $[0,1]\\times[0,2]$ is $2(0.5) + 1 = 2$; area is $2$, so $2 \\times 2 = 4$.

**COMMON TRAP**
Swapping the differential order $dx\\,dy$ without swapping the limits $[0,1]$ and $[0,2]$.
"""
    parsed = math_format.parse_worked_solution(legacy_solution)
    assert not parsed.from_structured
    assert len(parsed.steps) == 3
    assert parsed.steps[0].math == "$\\int_0^2 \\int_0^1 (2x + y)\\,dx\\,dy$"
    assert "iterated integral" in parsed.steps[0].why
    assert parsed.answer == "$4$"
    assert "Swapping" in parsed.trap
    note_headings = [n.heading for n in parsed.notes]
    assert "Source / Context" in note_headings
    assert "Given / Find" in note_headings
    assert "Method Selection" in note_headings
    assert "Verification" in note_headings

    md = math_format.render_solution_markdown(legacy_solution)
    assert "| Math | Why |" in md
    assert "**Answer:** $4$" in md
    assert "**⚠ Trap / Check:**" in md
    assert "**SOURCE / CONTEXT**" not in md
    assert "**METHOD SELECTION**" not in md


def test_deterministic_parser_preserves_unstructured_legacy_solution_faithfully():
    plain_prose = (
        "Because $\\left|f(z)\\right| \\le M$ on $|z| = R$, apply Cauchy's estimate "
        "to get $|f'(0)| \\le M/R$. Letting $R \\to \\infty$ forces $f'(0) = 0$."
    )
    parsed = math_format.parse_worked_solution(plain_prose)
    assert parsed.steps == []
    assert parsed.body == plain_prose
    md = math_format.render_solution_markdown(plain_prose)
    assert "|f'(0)| \\le M/R" in md
    assert "Cauchy's estimate" in md


def test_bundle_import_persists_solution_steps_rewrites_assets_and_exports_math_why(client: TestClient):
    cid = client.post("/api/courses", json={"name": "Complex Analysis"}).json()["id"]
    mid = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 4"}).json()["id"]

    manifest = {
        "schema_version": 2,
        "module": {"name": "Module 4"},
        "assets": [
            {"filename": "assets/pole-map.png", "role": "diagram", "caption": "Pole map"},
        ],
        "sections": [
            {
                "name": "4.1 Residues",
                "guide_markdown": (
                    "# Residues\n\n"
                    "| Math | Why |\n"
                    "| --- | --- |\n"
                    "| $\\operatorname{Res}(f, 1) = 1$ | Simple pole at $z = 1$ |"
                ),
                "exercises": [
                    {
                        "label": "4.1.1",
                        "statement": "Find $\\operatorname{Res}(1/(z^2+1), i)$.",
                        "source_file": "assets/pole-map.png",
                        "answer_type": "Complex",
                        "expected_answer": "-i/2",
                        "solution": "",
                        "solution_steps": [
                            {
                                "math": "$z^2 + 1 = (z - i)(z + i)$",
                                "why": "Factor denominator (see ![map](assets/pole-map.png))",
                            },
                            {
                                "math": "$\\lim_{z\\to i} \\frac{1}{z+i} = \\frac{1}{2i} = -\\frac{i}{2}$",
                                "why": "Cancel $(z-i)$ and use $1/i = -i$",
                            },
                        ],
                        "answer_summary": "$-\\frac{i}{2}$",
                        "common_trap": "Sign error on $1/i = -i$.",
                    }
                ],
            }
        ],
        "original_questions": [
            {
                "stable_id": "M04-HW1-Q1",
                "label": "HW 1 Q1",
                "source": "Homework",
                "group_name": "Residues",
                "section": "4.1 Residues",
                "source_file": "assets/pole-map.png",
                "statement": "Evaluate $\\oint_{|z|=2} \\frac{1}{z-1}\\,dz$.",
                "solution": "",
                "solution_steps": [
                    {
                        "math": "$|z_0| = |1| < 2$",
                        "why": "Verify pole lies inside $|z| = 2$ ![map](assets/pole-map.png)",
                    },
                    {
                        "math": "$\\oint_{|z|=2} \\frac{1}{z-1}\\,dz = 2\\pi i (1) = 2\\pi i$",
                        "why": "Apply Cauchy Residue Theorem (CCW)",
                    },
                ],
                "answer_summary": "$2\\pi i$",
                "common_trap": "Forgetting $+2\\pi i$ or exterior pole check.",
                "answer_provenance": "independently_verified",
            }
        ],
        "sparring_drills": [
            {
                "label": "Cold-Start Pole Drill",
                "group_name": "Residues",
                "drill_tier": "apply",
                "scaffolding": "stripped",
                "statement": "Evaluate $\\oint_{|z|=1} \\frac{1}{z - 1/2}\\,dz$.",
                "solution_steps": [
                    {"math": "$|1/2| < 1$", "why": "Pole lies inside unit circle"},
                    {"math": "$2\\pi i (1) = 2\\pi i$", "why": "Multiply residue by $2\\pi i$"},
                ],
                "answer_summary": "$2\\pi i$",
                "common_trap": "Assuming radius 1 excludes $z = 1/2$.",
            }
        ],
    }

    zbytes = _make_zip(
        {
            "manifest.json": json.dumps(manifest).encode("utf-8"),
            "assets/pole-map.png": PNG_1X1,
        }
    )
    prev = client.post(
        f"/api/modules/{mid}/bundle/preview",
        files={"file": ("bundle.zip", zbytes, "application/zip")},
    )
    assert prev.status_code == 200, prev.text
    assert len(prev.json()["original_questions"][0]["solution_steps"]) == 2
    assert len(prev.json()["sparring_drills"][0]["solution_steps"]) == 2

    commit = client.post(
        f"/api/modules/{mid}/bundle/import",
        json={"preview_id": prev.json()["preview_id"]},
    )
    assert commit.status_code == 200, commit.text

    srcs = client.get(f"/api/modules/{mid}/sources").json()
    img_id = srcs[0]["id"]

    # Module detail returns parsed solution_steps and has_solution=1 even when legacy `solution` string is empty
    mod = client.get(f"/api/modules/{mid}").json()
    orig_q = next(q for q in mod["questions"] if q["label"] == "HW 1 Q1")
    assert orig_q["has_solution"] == 1
    assert len(orig_q["solution_steps"]) == 2
    assert f"](/api/sources/{img_id}/file)" in orig_q["solution_steps"][0]["why"]
    assert "assets/pole-map.png" not in orig_q["solution_steps"][0]["why"]
    assert orig_q["answer_summary"] == "$2\\pi i$"

    # Question solution endpoint returns structured steps too
    q_sol = client.get(f"/api/modules/{mid}/questions/{orig_q['id']}/solution").json()
    assert len(q_sol["solution_steps"]) == 2
    assert q_sol["common_trap"] == "Forgetting $+2\\pi i$ or exterior pole check."

    # Exercise listing & reveal return parsed solution_steps with rewritten asset links
    sec_id = mod["sections"][0]["id"]
    ex_list = client.get(f"/api/modules/{mid}/sections/{sec_id}/exercises").json()
    assert len(ex_list) == 1
    assert ex_list[0]["has_solution"] == 1
    assert len(ex_list[0]["solution_steps"]) == 2
    assert f"](/api/sources/{img_id}/file)" in ex_list[0]["solution_steps"][0]["why"]
    assert "expected" not in ex_list[0] and "solution" not in ex_list[0]

    ex_reveal = client.get(
        f"/api/modules/{mid}/exercises/{ex_list[0]['id']}/reveal?kind=solution"
    ).json()
    assert len(ex_reveal["solution_steps"]) == 2
    assert ex_reveal["answer_summary"] == "$-\\frac{i}{2}$"

    # Structured worked-problems endpoint returns originals, exercises, drills
    wp = client.get(f"/api/modules/{mid}/worked-problems").json()
    assert len(wp["originals"]) == 1
    assert len(wp["exercises"]) == 1
    assert len(wp["drills"]) == 1
    assert len(wp["originals"][0]["solution_steps"]) == 2

    # Exported worked-problems.md emits crisp | Math | Why | tables with pipe-escaped LaTeX
    wp_md = client.get(f"/api/modules/{mid}/export/worked-problems").text
    assert "| Math | Why |" in wp_md
    assert r"\|z_0\|" in wp_md
    assert "**Answer:** $2\\pi i$" in wp_md
    assert "**⚠ Trap / Check:** Forgetting $+2\\pi i$ or exterior pole check." in wp_md


def test_reformat_section_and_question_math_first_with_mock_provider_and_graceful_fallback(
    client: TestClient,
):
    cid = client.post("/api/courses", json={"name": "Calculus III"}).json()["id"]
    mid = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 15"}).json()["id"]
    sid = client.post(f"/api/modules/{mid}/sections", json={"name": "15.1 Double Integrals"}).json()["id"]
    original_guide = (
        "# 15.1 Double Integrals\n\n"
        "To evaluate the integral over a rectangle, we first integrate with respect to x "
        "treating y as constant and then integrate the result with respect to y."
    )
    assert client.put(f"/api/sections/{sid}", json={"guide": original_guide}).status_code == 200

    qid = client.post(
        f"/api/modules/{mid}/questions",
        json={
            "source": "Quiz",
            "label": "Quiz 1 Q1",
            "group_name": "Double Integrals",
            "statement": "Compute $\\int_0^2 \\int_0^1 2x\\,dx\\,dy$.",
            "solution": "Integrate 2x from 0 to 1 to get 1, then integrate 1 from 0 to 2 to get 2.",
        },
    ).json()["id"]

    # Unconfigured AI degrades gracefully with 503
    unconf_sec = client.post(f"/api/sections/{sid}/reformat-math-first", json={"apply": False})
    assert unconf_sec.status_code == 503
    unconf_q = client.post(f"/api/questions/{qid}/reformat-math-first", json={"apply": False})
    assert unconf_q.status_code == 503

    # Configure deterministic MockAIProvider
    reformatted_guide = (
        "# 15.1 Double Integrals\n\n"
        "### Calculation Template\n\n"
        "| Math | Why |\n"
        "| --- | --- |\n"
        "| $\\int_0^2 \\left(\\int_0^1 2x\\,dx\\right) dy = \\int_0^2 [x^2]_0^1\\,dy$ | Integrate inner variable $x$ holding $y$ fixed |\n"
        "| $= \\int_0^2 1\\,dy = 2$ | Evaluate outer integral over $y \\in [0, 2]$ |"
    )
    reformatted_q_json = json.dumps(
        {
            "solution_steps": [
                {"math": "$\\int_0^1 2x\\,dx = [x^2]_0^1 = 1$", "why": "Evaluate inner integral in $x$"},
                {"math": "$\\int_0^2 1\\,dy = 2$", "why": "Evaluate outer integral in $y$"},
            ],
            "answer_summary": "$2$",
            "common_trap": "Forgetting to evaluate bounds on the inner integral before integrating $y$.",
        }
    )
    mock = ai_gateway.MockAIProvider(
        turns=[
            ai_gateway.MockTurn(chunks=[reformatted_guide]),
            ai_gateway.MockTurn(chunks=[reformatted_q_json]),
        ]
    )
    ai_gateway.set_provider(mock)

    # 1. Preview section reformat (does NOT mutate DB or create revision yet)
    revs_before = client.get(f"/api/sections/{sid}/revisions").json()
    sec_prev = client.post(f"/api/sections/{sid}/reformat-math-first", json={"apply": False})
    assert sec_prev.status_code == 200, sec_prev.text
    sec_prev_data = sec_prev.json()
    assert sec_prev_data["applied"] is False
    assert sec_prev_data["before_guide"] == original_guide
    assert "| Math | Why |" in sec_prev_data["after_guide"]
    assert len(client.get(f"/api/sections/{sid}/revisions").json()) == len(revs_before)

    # 2. Apply section reformat (saves guide_revision snapshot and updates section.guide)
    sec_apply = client.post(
        f"/api/sections/{sid}/reformat-math-first",
        json={"apply": True, "proposed_guide": sec_prev_data["after_guide"]},
    )
    assert sec_apply.status_code == 200, sec_apply.text
    assert sec_apply.json()["applied"] is True
    assert sec_apply.json()["revision_id"] is not None
    revs = client.get(f"/api/sections/{sid}/revisions").json()
    assert len(revs) == len(revs_before) + 1
    assert revs[0]["guide"] == original_guide
    mod_after = client.get(f"/api/modules/{mid}").json()
    assert "| Math | Why |" in mod_after["sections"][0]["guide"]

    # 3. Preview question reformat (does NOT mutate DB yet)
    q_prev = client.post(f"/api/questions/{qid}/reformat-math-first", json={"apply": False})
    assert q_prev.status_code == 200, q_prev.text
    q_prev_data = q_prev.json()
    assert q_prev_data["applied"] is False
    assert len(q_prev_data["after_solution_steps"]) == 2
    assert q_prev_data["answer_summary"] == "$2$"
    assert client.get(f"/api/modules/{mid}/questions/{qid}/solution").json()["solution_steps"] == []

    # 4. Apply question reformat (persists solution_steps, answer_summary, common_trap, and formatted solution)
    q_apply = client.post(
        f"/api/questions/{qid}/reformat-math-first",
        json={
            "apply": True,
            "proposed_solution_steps": q_prev_data["after_solution_steps"],
            "proposed_solution": q_prev_data["after_solution"],
            "answer_summary": q_prev_data["answer_summary"],
            "common_trap": q_prev_data["common_trap"],
        },
    )
    assert q_apply.status_code == 200, q_apply.text
    assert q_apply.json()["applied"] is True

    sol_after = client.get(f"/api/modules/{mid}/questions/{qid}/solution").json()
    assert len(sol_after["solution_steps"]) == 2
    assert sol_after["answer_summary"] == "$2$"
    assert "Forgetting" in sol_after["common_trap"]
    wp_md = client.get(f"/api/modules/{mid}/export/worked-problems").text
    assert "| Math | Why |" in wp_md
    assert "**Answer:** $2$" in wp_md
