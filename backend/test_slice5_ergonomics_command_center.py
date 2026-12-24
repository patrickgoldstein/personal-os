"""Slice 5 tests: PDF page-range slicing, bulk approval, source file streaming, 3-doc exports, and Command Center."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import io
import json
import zipfile

from fastapi.testclient import TestClient
from pypdf import PdfReader, PdfWriter
import pytest

import app as academic_app
import db as db_store
import fsrs


def _make_pdf(num_pages: int) -> bytes:
    """Create a valid multi-page synthetic PDF with distinct page dimensions so slices are verifiable."""
    writer = PdfWriter()
    for idx in range(num_pages):
        # Distinct widths (200 + idx*50) make it easy to verify exact pages in sliced output
        writer.add_blank_page(width=200 + idx * 50, height=300)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "slice5.sqlite"
    monkeypatch.setattr(academic_app, "DB", db_file)
    monkeypatch.setenv("PERSONAL_OS_BLOBS_DIR", str(tmp_path / "blobs"))
    with TestClient(academic_app.app) as c:
        yield c


def _seed_course_module(client: TestClient, course_name="Signals & Systems", module_name="Module 1"):
    cid = client.post("/api/courses", json={"name": course_name}).json()["id"]
    mid = client.post(f"/api/courses/{cid}/modules", json={"name": module_name}).json()["id"]
    sid = client.post(f"/api/modules/{mid}/sections", json={"name": "Fourier Series"}).json()["id"]
    return cid, mid, sid


def test_pdf_page_count_detection_and_page_range_slicing(client, monkeypatch):
    _, mid, sid = _seed_course_module(client)
    pdf_bytes = _make_pdf(5)

    upload = client.post(
        f"/api/modules/{mid}/sources",
        files={"file": ("textbook.pdf", pdf_bytes, "application/pdf")},
    )
    assert upload.status_code == 200
    body = upload.json()
    src_id = body["id"]
    assert body["page_count"] == 5

    listing = client.get(f"/api/modules/{mid}/sources").json()
    assert len(listing) == 1
    assert listing[0]["page_count"] == 5

    captured = {}

    def fake_infer(req, context, attachment=None):
        captured["task"] = req.task
        captured["context"] = context
        captured["attachment"] = attachment
        return {
            "text": "ok",
            "plan": {"sections": [{"name": "Sec 1", "assigned_problems": ["1.1"]}], "uncertainties": []},
            "questions": None,
            "exercises": {"exercises": [], "uncertainties": []},
            "drills": None,
            "usage": {"input_tokens": 100, "output_tokens": 20},
            "model": "gpt-test",
        }

    monkeypatch.setattr(academic_app.ai, "infer", fake_infer)

    # Valid slice: pages 2..4 (3 pages with widths 250, 300, 350)
    res = client.post(
        f"/api/modules/{mid}/sources/{src_id}/ai",
        json={
            "task": "plan",
            "text": "Extract sections",
            "allow_cloud": True,
            "page_start": 2,
            "page_end": 4,
        },
    )
    assert res.status_code == 200
    filename, mime, sliced_bytes = captured["attachment"]
    assert filename == "textbook.pdf"
    assert mime == "application/pdf"
    sliced_reader = PdfReader(io.BytesIO(sliced_bytes))
    assert len(sliced_reader.pages) == 3
    widths = [float(page.mediabox.width) for page in sliced_reader.pages]
    assert widths == [250.0, 300.0, 350.0]
    assert "pages 2-4 of 5" in captured["context"]

    # Textbook exercise extraction also honors page range
    ex_res = client.post(
        f"/api/modules/{mid}/sections/{sid}/extract-exercises",
        json={
            "allow_cloud": True,
            "source_id": src_id,
            "references": "1, 3",
            "page_start": 4,
            "page_end": 5,
        },
    )
    assert ex_res.status_code == 200
    ex_reader = PdfReader(io.BytesIO(captured["attachment"][2]))
    assert len(ex_reader.pages) == 2

    # Invalid ranges MUST return HTTP 400
    for bad in (
        {"page_start": 0, "page_end": 2},
        {"page_start": 4, "page_end": 2},
        {"page_start": 1, "page_end": 6},
        {"page_start": 6, "page_end": 6},
        {"page_start": -1, "page_end": 3},
    ):
        err = client.post(
            f"/api/modules/{mid}/sources/{src_id}/ai",
            json={"task": "plan", "text": "Extract", "allow_cloud": True, **bad},
        )
        assert err.status_code == 400, f"Expected 400 for {bad}, got {err.status_code}"

    # Non-PDF source with page range MUST return HTTP 400
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
    png_id = client.post(
        f"/api/modules/{mid}/sources",
        files={"file": ("shot.png", png_bytes, "image/png")},
    ).json()["id"]
    non_pdf_err = client.post(
        f"/api/modules/{mid}/sources/{png_id}/ai",
        json={"task": "plan", "text": "Extract", "allow_cloud": True, "page_start": 1, "page_end": 1},
    )
    assert non_pdf_err.status_code == 400


def test_source_file_endpoint_serves_blobs_and_legacy_inline_fallback(client):
    _, mid, _ = _seed_course_module(client)
    pdf_bytes = _make_pdf(2)
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"synthetic-png-bytes"

    pdf_id = client.post(
        f"/api/modules/{mid}/sources",
        files={"file": ("lecture-notes.pdf", pdf_bytes, "application/pdf")},
    ).json()["id"]
    png_id = client.post(
        f"/api/modules/{mid}/sources",
        files={"file": ("diagram.png", png_bytes, "image/png")},
    ).json()["id"]

    r_pdf = client.get(f"/api/sources/{pdf_id}/file")
    assert r_pdf.status_code == 200
    assert r_pdf.headers["content-type"].startswith("application/pdf")
    assert "inline" in r_pdf.headers["content-disposition"]
    assert r_pdf.content == pdf_bytes

    r_png = client.get(f"/api/sources/{png_id}/file")
    assert r_png.status_code == 200
    assert r_png.headers["content-type"].startswith("image/png")
    assert "inline" in r_png.headers["content-disposition"]
    assert r_png.content == png_bytes

    # Legacy inline SQLite BLOB fallback (blob_path=NULL, raw populated)
    legacy_jpg = b"\xff\xd8\xff\xe0legacy-jpeg-data"
    with academic_app.db() as c:
        legacy_id = c.execute(
            "INSERT INTO source_file(module_id,filename,mime,digest,raw,blob_path,size) VALUES(?,?,?,?,?,NULL,?)",
            (mid, "legacy.jpg", "image/jpeg", "b" * 64, legacy_jpg, len(legacy_jpg)),
        ).lastrowid

    r_legacy = client.get(f"/api/sources/{legacy_id}/file")
    assert r_legacy.status_code == 200
    assert r_legacy.headers["content-type"].startswith("image/jpeg")
    assert "inline" in r_legacy.headers["content-disposition"]
    assert r_legacy.content == legacy_jpg

    assert client.get("/api/sources/999999/file").status_code == 404


def test_bulk_question_approval_with_inline_edits_and_duplicates(client):
    _, mid, _ = _seed_course_module(client)
    pdf_id = client.post(
        f"/api/modules/{mid}/sources",
        files={"file": ("hw1.pdf", _make_pdf(1), "application/pdf")},
    ).json()["id"]

    res = client.post(
        f"/api/modules/{mid}/questions/bulk",
        json={
            "questions": [
                {
                    "source": "Homework",
                    "label": "HW 1.1",
                    "group_name": "Fourier Coefficients",
                    "statement": "Compute $a_0$ for $f(t)=t^2$ on $[-\\pi,\\pi]$.",
                    "solution": "$a_0 = \\frac{2\\pi^2}{3}$.",
                    "source_id": pdf_id,
                },
                {
                    "source": "Homework",
                    "label": "HW 1.2",
                    "group_name": "Parseval Identity",
                    "statement": "Verify Parseval's identity for a square wave.",
                    "solution": "",
                    "source_id": pdf_id,
                },
            ]
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["count"] == 2
    assert len(data["created_ids"]) == 2
    assert {q["label"] for q in data["questions"]} == {"HW 1.1", "HW 1.2"}

    detail = client.get(f"/api/modules/{mid}").json()
    assert len(detail["questions"]) == 2
    assert all(q["source_id"] == pdf_id for q in detail["questions"])

    # Duplicate rejected with 409 by default
    dup = client.post(
        f"/api/modules/{mid}/questions/bulk",
        json={
            "questions": [
                {
                    "source": "Homework",
                    "label": "HW 1.1",
                    "group_name": "Fourier Coefficients",
                    "statement": "Duplicate",
                    "source_id": pdf_id,
                }
            ]
        },
    )
    assert dup.status_code == 409

    # With skip_duplicates=True, duplicate is skipped and new one created
    mixed = client.post(
        f"/api/modules/{mid}/questions/bulk",
        json={
            "skip_duplicates": True,
            "questions": [
                {
                    "source": "Homework",
                    "label": "HW 1.1",
                    "group_name": "Fourier Coefficients",
                    "statement": "Duplicate",
                    "source_id": pdf_id,
                },
                {
                    "source": "Quiz",
                    "label": "Q 1",
                    "group_name": "Parseval Identity",
                    "statement": "State Parseval's theorem.",
                    "source_id": pdf_id,
                },
            ],
        },
    )
    assert mixed.status_code == 200
    assert mixed.json()["count"] == 1
    assert len(mixed.json()["skipped"]) == 1


def test_three_document_module_exports_and_package_zip(client):
    cid, mid, sid = _seed_course_module(client, "Complex Analysis", "Module 3: Residues")
    client.put(
        f"/api/modules/{mid}",
        json={"instructions": "Read sections 3.1-3.2.", "notes": "Watch branch cuts carefully."},
    )
    client.put(
        f"/api/sections/{sid}",
        json={
            "guide": (
                "# Cauchy Residue Theorem\n\n"
                "**Theorem:** For isolated singularities inside $C$:\n\n"
                "$$\n\\oint_C f(z)\\,dz = 2\\pi i \\sum \\operatorname{Res}(f, z_k)\n$$\n"
            )
        },
    )
    src_id = client.post(
        f"/api/modules/{mid}/sources",
        files={"file": ("ch3.pdf", _make_pdf(3), "application/pdf")},
    ).json()["id"]
    q_id = client.post(
        f"/api/modules/{mid}/questions",
        json={
            "source": "Homework",
            "label": "HW 3.1",
            "group_name": "Residues",
            "statement": "Find the residue of $1/(z^2+1)$ at $z=i$.",
            "solution": "$\\operatorname{Res} = 1/(2i) = -i/2$.",
            "source_id": src_id,
        },
    ).json()["id"]
    client.post(
        f"/api/modules/{mid}/sections/{sid}/exercises",
        json={
            "source_id": src_id,
            "label": "3.1 #7",
            "statement": "Classify the singularity at $z=0$ of $\\sin(z)/z$.",
            "solution": "Removable singularity with limit 1.",
        },
    )
    client.post(
        f"/api/courses/{cid}/error-bank",
        json={
            "module_id": mid,
            "question_id": q_id,
            "severity": "P0",
            "error_tag": "theorem_condition_missed",
            "calibration_verdict": "high_confidence_miss",
            "summary": "Forgot to check pole lies inside contour C",
            "guide_section_id": sid,
        },
    )

    ig = client.get(f"/api/modules/{mid}/export/instructional-guide")
    assert ig.status_code == 200
    assert ig.headers["content-type"].startswith("text/markdown")
    assert "Instructional guide" in ig.text
    assert "Cauchy Residue Theorem" in ig.text
    assert "ch3.pdf" in ig.text

    wp = client.get(f"/api/modules/{mid}/export/worked-problems")
    assert wp.status_code == 200
    assert "Worked problem companion" in wp.text
    assert "HW 3.1" in wp.text
    assert "-i/2" in wp.text
    assert "3.1 #7" in wp.text

    er = client.get(f"/api/modules/{mid}/export/exam-reference")
    assert er.status_code == 200
    assert "Exam reference guide" in er.text
    assert "Forgot to check pole lies inside contour C" in er.text
    assert "Dojo Gate readiness checklist" in er.text
    assert "\\oint_C f(z)" in er.text

    mr = client.get(f"/api/modules/{mid}/export/module-review")
    assert mr.status_code == 200
    assert "Module package index" in mr.text
    assert "instructional-guide.md" in mr.text
    assert "Watch branch cuts carefully." in mr.text

    zip_res = client.get(f"/api/modules/{mid}/export/package.zip")
    assert zip_res.status_code == 200
    assert zip_res.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(zip_res.content)) as zf:
        names = set(zf.namelist())
        assert names == {
            "instructional-guide.md",
            "worked-problems.md",
            "exam-reference.md",
            "module-review.md",
        }
        assert "Cauchy Residue Theorem" in zf.read("instructional-guide.md").decode("utf-8")
        assert "HW 3.1" in zf.read("worked-problems.md").decode("utf-8")
        assert "Forgot to check pole lies inside contour C" in zf.read("exam-reference.md").decode("utf-8")

    # Adding a math-first exam_reference_card switches exam-reference.md to Quick Table + Math | Why layout
    with academic_app.db() as c:
        c.execute(
            """INSERT INTO exam_reference_card(
                module_id, problem_type, cue, conditions, key_formula, annotated_steps, common_trap_check, position
            ) VALUES(?,?,?,?,?,?,?,0)""",
            (
                mid,
                "Simple Pole Residue",
                "Denominator vanishes to order 1",
                "$z_0$ strictly inside $C$",
                "$$\\operatorname{Res}(f, z_0) = \\lim_{z\\to z_0}(z - z_0)f(z)$$",
                json.dumps(
                    [
                        {"math": "$f(z) = \\frac{1}{(z-i)(z+i)}$", "why": "Factor denominator to isolate simple poles"},
                        {"math": "$\\operatorname{Res}(f, i) = \\frac{1}{2i} = -\\frac{i}{2}$", "why": "Cancel $(z-i)$ and evaluate at $z=i$"},
                    ]
                ),
                "Verify $z_0$ lies strictly inside the closed contour $C$.",
            ),
        )
    er_cheat = client.get(f"/api/modules/{mid}/export/exam-reference")
    assert er_cheat.status_code == 200
    assert "## Formula & Conditions Quick Table" in er_cheat.text
    assert "| Math | Why |" in er_cheat.text
    assert "Factor denominator to isolate simple poles" in er_cheat.text
    assert "**⚠ Check / Trap:**" in er_cheat.text
    assert "Forgot to check pole lies inside contour C" in er_cheat.text


def test_command_center_aggregates_p0_fsrs_dojo_gate_calibration_wamt_and_cost(client):
    # Course 1: has a P0 high-confidence miss, overdue FSRS item, and WAMT duration
    c1, m1, s1 = _seed_course_module(client, "Linear Algebra", "Module 1: Eigenvalues")
    client.put(f"/api/sections/{s1}", json={"guide": "# Eigenvalues\n\n$\\det(A-\\lambda I)=0$."})
    d1 = client.post(
        f"/api/modules/{m1}/drills",
        json={
            "label": "Eigen Drill 1",
            "group_name": "Eigenvalues",
            "statement": "Find eigenvalues of $[[2,0],[0,3]]$.",
            "solution": "2 and 3",
            "drill_tier": "apply",
            "scaffolding": "stripped",
        },
    ).json()
    d2 = client.post(
        f"/api/modules/{m1}/drills",
        json={
            "label": "Eigen Drill 2",
            "group_name": "Eigenvalues",
            "statement": "Explain geometric vs algebraic multiplicity.",
            "solution": "Dimension of eigenspace vs root multiplicity.",
            "drill_tier": "recall",
            "scaffolding": "standard",
        },
    ).json()

    sess_id = client.post(
        f"/api/modules/{m1}/sessions",
        json={"quota": 2, "mode": "cold_start_sparring"},
    ).json()["id"]

    # Attempt 1: High-confidence miss (confidence 5, Incorrect) -> P0 Error Bank + decay_flag + 180s
    client.put(
        f"/api/sessions/{sess_id}/items/{d1['id']}",
        json={
            "result": "Incorrect",
            "confidence_pre": 5,
            "duration_seconds": 180,
            "error_tag": "conceptual_inversion",
            "mistake_note": "Confused trace with determinant",
        },
    )
    # Attempt 2: Calibrated mastery (confidence 4, Independent) -> 120s (total WAMT = 300s = 5.0 min)
    client.put(
        f"/api/sessions/{sess_id}/items/{d2['id']}",
        json={
            "result": "Independent",
            "confidence_pre": 4,
            "duration_seconds": 120,
        },
    )
    client.post(f"/api/sessions/{sess_id}/finish", json={"outcome": "Needs more review"})

    # Make d1 overdue in FSRS (yesterday)
    yesterday = fsrs.format_iso(datetime.now(timezone.utc) - timedelta(days=2))
    with academic_app.db() as c:
        c.execute("UPDATE question SET fsrs_next_review=? WHERE id=?", (yesterday, d1["id"]))
        c.execute("UPDATE concept_node SET fsrs_next_review=? WHERE id=?", (yesterday, d1["concept_id"]))

    # Course 2: dojo_verified module + an active unfinished session for Resume card
    c2, m2, s2 = _seed_course_module(client, "Calculus III", "Module 2: Line Integrals")
    client.put(f"/api/sections/{s2}", json={"guide": "# Line Integrals\n\nWork along a curve."})
    d3 = client.post(
        f"/api/modules/{m2}/drills",
        json={
            "label": "Line Integral Stripped",
            "group_name": "Line Integrals",
            "statement": "Compute $\\int_C \\mathbf{F}\\cdot d\\mathbf{r}$.",
            "solution": "Evaluate potential difference.",
            "drill_tier": "apply",
            "scaffolding": "stripped",
        },
    ).json()
    # Promote concept to mastery >= 4 and stripped_passed=True -> dojo_verified!
    client.patch(
        f"/api/concepts/{d3['concept_id']}",
        json={"mastery_score": 4.5, "stripped_passed": True, "decay_flag": False},
    )

    # Configure budget prices & log an AI event this month ($0.50 input + $0.50 output = $1.00)
    client.put(
        "/api/budget",
        json={
            "monthly_budget": 30,
            "prices": {"gpt-test": {"input": 1.0, "output": 2.0}},
        },
    )
    with academic_app.db() as c:
        c.execute(
            "INSERT INTO ai_event(module_id, task, model, usage) VALUES(?,?,?,?)",
            (m2, "guide", "gpt-test", json.dumps({"input_tokens": 500_000, "output_tokens": 250_000})),
        )

    # Start an unfinished session in m2 so resume card points to it
    active_sess_id = client.post(
        f"/api/modules/{m2}/sessions",
        json={"quota": 1, "mode": "cold_start_sparring"},
    ).json()["id"]

    res = client.get("/api/dashboard/command-center")
    assert res.status_code == 200
    cc = res.json()

    # Error Bank assertions
    assert cc["error_bank"]["p0_open_count"] == 1
    assert cc["error_bank"]["total_open_count"] == 1
    p0_item = cc["error_bank"]["items"][0]
    assert p0_item["course_id"] == c1
    assert p0_item["module_id"] == m1
    assert p0_item["concept_id"] == d1["concept_id"]
    assert p0_item["guide_section_id"] == s1
    assert p0_item["severity"] == "P0"
    assert p0_item["error_tag"] == "conceptual_inversion"
    assert "Confused trace with determinant" in p0_item["summary"]

    # FSRS due/overdue & micro-spar target
    assert cc["fsrs_reviews"]["due_items_count"] >= 1
    assert cc["fsrs_reviews"]["overdue_items_count"] >= 1
    assert cc["fsrs_reviews"]["due_concepts_count"] >= 1
    assert cc["fsrs_reviews"]["micro_spar_target"]["course_id"] == c1
    reason = cc["fsrs_reviews"]["micro_spar_target"]["reason"]
    assert "urgent review" in reason
    assert "due for practice" in reason
    assert "P0" not in reason and "FSRS" not in reason

    # Module dojo_gate pipeline
    counts = cc["dojo_gate_pipeline"]["counts"]
    assert counts["dojo_verified"] == 1
    assert counts["artifacts_ready"] == 1
    assert counts["total"] == 2
    by_mod = {m["module_id"]: m for m in cc["dojo_gate_pipeline"]["modules"]}
    assert by_mod[m2]["gate_status"] == "dojo_verified"
    assert by_mod[m2]["stripped_drill_passed"] is True
    assert by_mod[m1]["gate_status"] == "artifacts_ready"
    assert by_mod[m1]["open_p0_count"] == 1

    # Calibration health: 1 calibrated_mastery + 1 high_confidence_miss -> 50.0% accuracy, 50.0% overconfidence
    cal = cc["calibration_health"]
    assert cal["total_calibrated_attempts"] == 2
    assert cal["calibration_accuracy_pct"] == 50.0
    assert cal["overconfidence_rate_pct"] == 50.0
    assert cal["active_decay_flag_count"] == 1
    assert len(cal["recent_session_trend"]) == 1

    # WAMT & AI Cost efficiency: 300s = 5.0 min; spend = $1.00 across 1 dojo_verified module -> $1.00/verified
    mc = cc["maintenance_and_cost"]
    assert mc["wamt_seconds_7d"] == 300
    assert mc["wamt_minutes_7d"] == 5.0
    assert mc["monthly_ai_spend_usd"] == pytest.approx(1.0, rel=1e-6)
    assert mc["dojo_verified_modules"] == 1
    assert mc["avg_cost_per_verified_module_usd"] == pytest.approx(1.0, rel=1e-4)

    # Resume card points to active Dojo session
    assert cc["resume"]["kind"] == "active_session"
    assert cc["resume"]["session_id"] == active_sess_id
    assert cc["resume"]["course_id"] == c2

    import daily_life

    def change(cid, status):
        assert client.put(f"/api/courses/{cid}/status", json={"status": status}).is_success
        return client.get("/api/dashboard/command-center").json()

    mixed = change(c2, "completed")
    assert mixed["resume"]["course_id"] == c1
    assert mixed["dojo_gate_pipeline"]["counts"]["total"] == 1
    empty = change(c1, "completed")
    assert empty["resume"] is None
    assert empty["fsrs_reviews"]["due_items_count"] == 0
    assert empty["fsrs_reviews"]["due_concepts_count"] == 0
    assert empty["error_bank"]["total_open_count"] == 0
    assert empty["fsrs_reviews"]["micro_spar_target"] is None
    assert empty["maintenance_and_cost"]["wamt_seconds_7d"] == 300
    assert daily_life._academic_summaries()[0]["active_course_id"] is None
    assert client.get(f"/api/courses/{c1}/modules").json()[0]["id"] == m1
    assert change(c1, "current")["fsrs_reviews"]["micro_spar_target"]["course_id"] == c1
    assert change(c2, "current")["resume"]["session_id"] == active_sess_id


def test_legacy_course_status(tmp_path):
    path = tmp_path / "legacy.sqlite"
    with db_store.connect(path) as c:
        c.execute("CREATE TABLE course(id INTEGER PRIMARY KEY, name TEXT NOT NULL)")
        c.execute("INSERT INTO course(name) VALUES('Legacy')")
        c.commit()
    db_store.init_db(path)
    with db_store.connect(path) as c:
        assert c.execute("SELECT status FROM course").fetchone()[0] == "current"
        c.execute("UPDATE course SET status='completed'")
        c.commit()
    db_store.init_db(path)
    with db_store.connect(path) as c:
        assert c.execute("SELECT status FROM course").fetchone()[0] == "completed"
