"""Slice 9 tests: section-linked original quiz/HW questions, fallback resolution, source metadata, and prompt tuning."""
from __future__ import annotations

import io
import json
import sqlite3
import zipfile

from fastapi.testclient import TestClient
import pytest

import app as academic_app
import bundle_import

PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0"
    b"\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _make_zip(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "slice9.sqlite"
    monkeypatch.setattr(academic_app, "DB", db_file)
    monkeypatch.setenv("PERSONAL_OS_BLOBS_DIR", str(tmp_path / "blobs"))
    with TestClient(academic_app.app) as c:
        yield c, db_file


def test_bundle_v2_schema_accepts_section_and_resolves_explicit_and_concept_fallback(client):
    c, _ = client
    cid = c.post("/api/courses", json={"name": "Calculus III"}).json()["id"]
    mid = c.post(f"/api/courses/{cid}/modules", json={"name": "Module 10 — Multiple Integrals"}).json()["id"]

    manifest = {
        "schema_version": 2,
        "course": "Calculus III",
        "module": {"name": "Module 10 — Multiple Integrals"},
        "assets": [
            {"filename": "assets/quiz-q01.png", "role": "quiz_screenshot", "caption": "Quiz Q1"},
            {"filename": "assets/hw-q02.pdf", "role": "chapter_pdf", "caption": "HW Q2 PDF"},
        ],
        "sections": [
            {"name": "15.1 Double Integrals over Rectangles", "guide_markdown": "# 15.1\n\nFubini's theorem."},
            {"name": "15.2 General Regions", "guide_markdown": "# 15.2\n\nType I and II regions."},
        ],
        "concepts": [
            {
                "slug": "fubini-rectangles",
                "title": "Fubini on Rectangles",
                "guide_section": "15.1 Double Integrals over Rectangles",
            },
            {
                "slug": "type-i-regions",
                "title": "Type I Regions",
                "guide_section": "15.2 General Regions",
            },
        ],
        "original_questions": [
            {
                "stable_id": "Module 10 — Quiz 01 — Question 01",
                "label": "Quiz 1 Q1",
                "source": "Quiz",
                "group_name": "Double Integrals",
                "concept": "type-i-regions",
                # Explicit section overrides concept's guide_section
                "section": "15.1 Double Integrals over Rectangles",
                "source_file": "assets/quiz-q01.png",
                "statement": "Evaluate $\\iint_R (2x + y)\\,dA$.",
                "solution": "**ANSWER**\n$12$",
                "answer_provenance": "independently_verified",
                "uncertainties": [],
            },
            {
                "stable_id": "Module 10 — HW 10 — Question 02",
                "label": "HW 10 Q2",
                "source": "Homework",
                "group_name": "Type I Regions",
                "concept": "type-i-regions",
                # Omitted section -> must fall back to concept's guide_section_id (15.2)
                "source_file": "assets/hw-q02.pdf",
                "statement": "Reverse the order of integration.",
                "solution": "**ANSWER**\nSwap bounds.",
                "answer_provenance": "instructor_marked",
                "uncertainties": ["Verify upper bound from scan"],
            },
        ],
    }

    assert bundle_import.validate_manifest_v2(manifest) == []

    zip_bytes = _make_zip(
        {
            "manifest.json": json.dumps(manifest).encode("utf-8"),
            "assets/quiz-q01.png": PNG_1X1,
            "assets/hw-q02.pdf": b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
        }
    )

    prev = c.post(
        f"/api/modules/{mid}/bundle/preview",
        files={"file": ("module-bundle.zip", zip_bytes, "application/zip")},
    )
    assert prev.status_code == 200, prev.text
    preview_id = prev.json()["preview_id"]
    assert prev.json()["original_questions"][0]["section"] == "15.1 Double Integrals over Rectangles"

    imp = c.post(f"/api/modules/{mid}/bundle/import", json={"preview_id": preview_id})
    assert imp.status_code == 200, imp.text

    detail = c.get(f"/api/modules/{mid}").json()
    sec_by_name = {s["name"]: s["id"] for s in detail["sections"]}
    q_by_label = {q["label"]: q for q in detail["questions"]}

    q1 = q_by_label["Quiz 1 Q1"]
    assert q1["section_id"] == sec_by_name["15.1 Double Integrals over Rectangles"]
    assert q1["source_mime"] == "image/png"
    assert q1["source_filename"] == "quiz-q01.png"

    q2 = q_by_label["HW 10 Q2"]
    assert q2["section_id"] == sec_by_name["15.2 General Regions"]
    assert q2["source_mime"] == "application/pdf"
    assert q2["source_filename"] == "hw-q02.pdf"


def test_module_detail_dynamically_resolves_legacy_null_section_id_via_concept_and_preserves_question_on_section_delete(
    client,
):
    c, db_file = client
    cid = c.post("/api/courses", json={"name": "Vector Calculus"}).json()["id"]
    mid = c.post(f"/api/courses/{cid}/modules", json={"name": "Module 10"}).json()["id"]
    s1 = c.post(f"/api/modules/{mid}/sections", json={"name": "15.1 Rectangles"}).json()["id"]

    # Upload an image source
    src = c.post(
        f"/api/modules/{mid}/sources",
        files={"file": ("quiz-legacy.png", PNG_1X1, "image/png")},
    ).json()
    concept = c.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Iterated Integrals", "module_id": mid, "guide_section_id": s1},
    ).json()
    qid = c.post(
        f"/api/modules/{mid}/questions",
        json={
            "source": "Quiz",
            "label": "Legacy Quiz Q1",
            "group_name": "Iterated Integrals",
            "statement": "Legacy statement.",
            "solution": "Legacy solution.",
            "source_id": src["id"],
            "concept_id": concept["id"],
        },
    ).json()["id"]

    # Simulate an already-imported pre-Slice 9 row where question.section_id is NULL
    conn = sqlite3.connect(db_file)
    conn.execute("UPDATE question SET section_id=NULL WHERE id=?", (qid,))
    conn.commit()
    conn.close()

    detail = c.get(f"/api/modules/{mid}").json()
    q = next(item for item in detail["questions"] if item["id"] == qid)
    assert q["section_id"] == s1
    assert q["source_mime"] == "image/png"
    assert q["source_filename"] == "quiz-legacy.png"

    # Deleting the section clears section_id cleanly without deleting the original question
    del_res = c.delete(f"/api/sections/{s1}")
    assert del_res.status_code == 200
    after_detail = c.get(f"/api/modules/{mid}").json()
    q_after = next(item for item in after_detail["questions"] if item["id"] == qid)
    assert q_after["section_id"] is None


def test_chatgpt_prompt_includes_slice9_readability_and_table_rules(client):
    c, _ = client
    res = c.get("/api/prompts/chatgpt-bundle")
    assert res.status_code == 200
    prompt = res.json()["prompt"]
    assert "**Prerequisites**" in prompt
    assert "**Learning Goals**" in prompt
    assert "NEVER collapse table rows onto a single line" in prompt
    assert "Do NOT duplicate graded Quiz/Homework problems inside `guide_markdown`" in prompt
    assert '"section":' in prompt
