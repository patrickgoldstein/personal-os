"""Slice 8 tests: ChatGPT Master Spec v2 prompt endpoint, v2/v1 bundle validation, SVG sanitization, preview staging, and atomic importer."""
from __future__ import annotations

import io
import json
import os
import time
import zipfile

from fastapi.testclient import TestClient
import pytest

import app as academic_app
import bundle_import

# Valid 1x1 PNG bytes
PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0"
    b"\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
)

# Minimal valid WEBP header
WEBP_SAMPLE = b"RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x000\x01\x00\x9d\x01*\x01\x00\x01\x00\x02\x004%\xa4\x00"


def _make_zip(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "slice8.sqlite"
    monkeypatch.setattr(academic_app, "DB", db_file)
    monkeypatch.setenv("PERSONAL_OS_BLOBS_DIR", str(tmp_path / "blobs"))
    with TestClient(academic_app.app) as c:
        yield c


def _seed_course_and_modules(client: TestClient):
    cid = client.post("/api/courses", json={"name": "Applied Mathematics"}).json()["id"]
    m1 = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 01 — Series"}).json()["id"]
    m2 = client.post(f"/api/courses/{cid}/modules", json={"name": "Module 04 — Residue Calculus"}).json()["id"]
    c1 = client.post(
        f"/api/courses/{cid}/concepts",
        json={"title": "Laurent Series", "slug": "laurent-series", "module_id": m1},
    ).json()
    return cid, m1, m2, c1


def test_chatgpt_prompt_endpoint_interpolates_context(client: TestClient):
    cid, _, m2, _ = _seed_course_and_modules(client)
    res = client.get(f"/api/prompts/chatgpt-bundle?course_id={cid}&module_id={m2}")
    assert res.status_code == 200
    body = res.json()
    assert body["schema_version"] == 2
    assert body["course_name"] == "Applied Mathematics"
    assert body["module_name"] == "Module 04 — Residue Calculus"
    assert body["existing_concept_count"] == 1
    prompt = body["prompt"]
    assert "Applied Mathematics" in prompt
    assert "Module 04 — Residue Calculus" in prompt
    assert "laurent-series" in prompt
    assert "Laurent Series" in prompt
    assert "{{COURSE_NAME}}" not in prompt
    assert "{{MODULE_NAME}}" not in prompt
    assert "{{EXISTING_CONCEPTS}}" not in prompt
    assert "annotated_steps" in prompt
    assert "Math | Why" in prompt
    assert "conditions" in prompt
    assert "cue" in prompt
    assert "Do NOT write verbose" in prompt
    assert "module-bundle.zip" in prompt
    assert not bundle_import.validate_manifest_v2(body["sample_manifest"])


def test_bundle_validation_rejects_bad_json_schema_and_path_traversal(client: TestClient):
    _, _, m2, _ = _seed_course_and_modules(client)

    # 1. Invalid raw JSON
    bad_json = client.post(
        f"/api/modules/{m2}/bundle/preview",
        data={"manifest_json": "{not valid json"},
    )
    assert bad_json.status_code == 400
    assert "Invalid manifest JSON" in str(bad_json.json()["detail"])

    # 2. Invalid v2 schema fields
    bad_schema = client.post(
        f"/api/modules/{m2}/bundle/preview",
        data={"manifest_json": json.dumps({"schema_version": 2, "module": {"name": ""}, "sparring_drills": [{"label": "D1", "drill_tier": "bad", "scaffolding": "bad", "statement": "s"}]})},
    )
    assert bad_schema.status_code == 400
    detail = bad_schema.json()["detail"]
    assert isinstance(detail, dict)
    assert len(detail["errors"]) >= 3

    # 3. Path traversal in ZIP archive
    traversal_zip = _make_zip(
        {
            "manifest.json": json.dumps({"schema_version": 2, "module": {"name": "M"}}).encode("utf-8"),
            "../evil.png": PNG_1X1,
        }
    )
    bad_zip = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("evil.zip", traversal_zip, "application/zip")},
    )
    assert bad_zip.status_code == 400
    assert "traversal" in str(bad_zip.json()["detail"]).lower() or "unsafe" in str(bad_zip.json()["detail"]).lower()


def test_svg_sanitization_and_csp_sandbox_header(client: TestClient):
    _, _, m2, _ = _seed_course_and_modules(client)
    malicious_svg = (
        b'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" onload="alert(1)">'
        b"<script>alert('xss')</script>"
        b'<a href="javascript:alert(2)"><circle cx="40" cy="40" r="20" onclick="evil()"/></a>'
        b'<foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><script>bad()</script></body></foreignObject>'
        b"</svg>"
    )
    manifest = {
        "schema_version": 2,
        "module": {"name": "Module 04 — Residue Calculus"},
        "assets": [
            {"filename": "assets/diagram.svg", "role": "diagram", "caption": "Contour"},
            {"filename": "assets/photo.webp", "role": "hw_screenshot", "caption": "WEBP shot"},
        ],
        "sections": [
            {"name": "SVG Sec", "guide_markdown": "# SVG\n\n![Contour](assets/diagram.svg)\n\n![Shot](assets/photo.webp)"}
        ],
    }
    bundle_zip = _make_zip(
        {
            "manifest.json": json.dumps(manifest).encode("utf-8"),
            "assets/diagram.svg": malicious_svg,
            "assets/photo.webp": WEBP_SAMPLE,
        }
    )

    prev = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("bundle.zip", bundle_zip, "application/zip")},
    )
    assert prev.status_code == 200
    preview_id = prev.json()["preview_id"]

    commit = client.post(f"/api/modules/{m2}/bundle/import", json={"preview_id": preview_id})
    assert commit.status_code == 200
    assert commit.json()["created"]["assets"] == 2

    srcs = client.get(f"/api/modules/{m2}/sources").json()
    svg_src = next(s for s in srcs if s["filename"] == "diagram.svg")
    webp_src = next(s for s in srcs if s["filename"] == "photo.webp")

    svg_resp = client.get(f"/api/sources/{svg_src['id']}/file")
    assert svg_resp.status_code == 200
    assert svg_resp.headers["content-type"].startswith("image/svg+xml")
    assert svg_resp.headers.get("content-security-policy") == "sandbox"
    assert svg_resp.headers.get("x-content-type-options") == "nosniff"
    svg_text = svg_resp.text.lower()
    assert "<script" not in svg_text
    assert "onload" not in svg_text
    assert "onclick" not in svg_text
    assert "javascript:" not in svg_text
    assert "foreignobject" not in svg_text
    assert "<circle" in svg_text

    webp_resp = client.get(f"/api/sources/{webp_src['id']}/file")
    assert webp_resp.status_code == 200
    assert webp_resp.headers["content-type"] == "image/webp"


def test_end_to_end_v2_zip_preview_commit_isolation_and_mode_d_export(client: TestClient, tmp_path):
    cid, _, m2, c1 = _seed_course_and_modules(client)
    manifest = json.loads(json.dumps(bundle_import.SAMPLE_MANIFEST_V2))
    # Link bundle concept to EXISTING Module 1 concept ("laurent-series") + add disputed question
    manifest["concepts"][0]["prerequisites"] = ["laurent-series"]
    manifest["original_questions"].append(
        {
            "stable_id": "Module 04 — Homework 04 — Question 02",
            "label": "HW 4 Q2",
            "source": "Homework",
            "group_name": "Cauchy Residue Theorem",
            "concept": "cauchy-residue-theorem",
            "source_file": "assets/hw04-q01.png",
            "statement": "Cut-off question statement [missing limit]",
            "solution": "Key says 4 but derivation gives 2.",
            "answer_provenance": "disputed",
            "uncertainties": ["Upper limit of integral cropped in screenshot"],
        }
    )
    manifest["uncertainties"] = ["Page 215 margin note partially blurry"]

    svg_diagram = b'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><circle cx="50" cy="30" r="15"/></svg>'
    bundle_zip = _make_zip(
        {
            "manifest.json": json.dumps(manifest).encode("utf-8"),
            "assets/contour-semicircle.svg": svg_diagram,
            "assets/hw04-q01.png": PNG_1X1,
        }
    )

    # Preview
    prev_res = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("module-bundle.zip", bundle_zip, "application/zip")},
    )
    assert prev_res.status_code == 200
    prev = prev_res.json()
    assert prev["schema_version"] == 2
    assert prev["counts"]["sections"] == 1
    assert prev["counts"]["exercises"] == 1
    assert prev["counts"]["concepts"] == 2
    assert prev["counts"]["original_questions"] == 2
    assert prev["counts"]["sparring_drills"] == 2
    assert prev["counts"]["exam_reference"] == 1
    assert prev["counts"]["assets"] == 2
    assert any("Disputed answer key" in u["message"] for u in prev["uncertainties"])
    assert any("cropped" in u["message"].lower() for u in prev["uncertainties"])

    stage_dir = tmp_path / "staging" / prev["preview_id"]
    assert stage_dir.is_dir()

    # Commit with an inline edit on Q2 (index 1) fixing statement & provenance
    commit_res = client.post(
        f"/api/modules/{m2}/bundle/import",
        json={
            "preview_id": prev["preview_id"],
            "merge_policy": "safe_merge",
            "question_overrides": {
                "1": {
                    "statement": "Evaluate verified contour integral from 0 to 2*pi.",
                    "answer_provenance": "independently_verified",
                }
            },
        },
    )
    assert commit_res.status_code == 200
    receipt = commit_res.json()
    assert receipt["created"]["sections"] == 1
    assert receipt["created"]["guides"] == 1
    assert receipt["created"]["exercises"] == 1
    assert receipt["created"]["concepts"] == 2
    assert receipt["created"]["edges"] == 2  # laurent-series -> isolated-singularities -> cauchy-residue-theorem
    assert receipt["created"]["original_questions"] == 2
    assert receipt["created"]["sparring_drills"] == 2
    assert receipt["created"]["exam_reference"] == 1
    assert receipt["created"]["assets"] == 2
    # Staging directory cleaned up after commit
    assert not stage_dir.exists()

    # Verify rewritten inline asset URLs in section guide & original question
    mod_detail = client.get(f"/api/modules/{m2}").json()
    srcs = client.get(f"/api/modules/{m2}/sources").json()
    svg_id = next(s["id"] for s in srcs if s["filename"] == "contour-semicircle.svg")
    png_id = next(s["id"] for s in srcs if s["filename"] == "hw04-q01.png")

    sec = mod_detail["sections"][0]
    assert f"](/api/sources/{svg_id}/file)" in sec["guide"]
    assert "assets/contour-semicircle.svg" not in sec["guide"]

    # Verify textbook exercise imported
    exs = client.get(f"/api/modules/{m2}/sections/{sec['id']}/exercises").json()
    assert len(exs) == 1
    assert exs[0]["label"] == "6.1.1"

    # Verify cross-module concept prerequisite edge (Module 1 Laurent Series -> Module 4 Isolated Singularities)
    edges = client.get(f"/api/courses/{cid}/concept-edges").json()
    assert any(e["prerequisite_concept_id"] == c1["id"] for e in edges)

    # Verify strict dual-mode isolation & edited question override
    originals = [q for q in mod_detail["questions"] if q["is_original"] == 1]
    drills = [q for q in mod_detail["questions"] if q["is_original"] == 0]
    assert len(originals) == 2
    assert len(drills) == 2
    q1 = next(q for q in originals if q["label"] == "HW 4 Q1")
    q2 = next(q for q in originals if q["label"] == "HW 4 Q2")
    assert f"](/api/sources/{png_id}/file)" in q1["statement"]
    assert q1["stable_id"] == "Module 04 — Homework 04 — Question 01"
    assert q1["answer_provenance"] == "independently_verified"
    assert q2["statement"] == "Evaluate verified contour integral from 0 to 2*pi."
    assert q2["answer_provenance"] == "independently_verified"

    # Start Original HW/Quiz Bank session -> must NEVER contain sparring drills!
    orig_sess = client.post(
        f"/api/modules/{m2}/sessions",
        json={"quota": 4, "mode": "original_bank", "strategy": "Coverage"},
    ).json()
    orig_detail = client.get(f"/api/sessions/{orig_sess['id']}").json()
    assert len(orig_detail["items"]) == 2
    assert all(item["is_original"] == 1 for item in orig_detail["items"])

    # Verify math-first exam_reference endpoint + Markdown export + package.zip
    er_cards = client.get(f"/api/modules/{m2}/exam-reference").json()
    assert len(er_cards) == 1
    assert er_cards[0]["problem_type"] == "Closed Contour Integral via Cauchy's Residue Theorem"
    assert er_cards[0]["cue"]
    assert er_cards[0]["conditions"]
    assert len(er_cards[0]["annotated_steps"]) == 4
    assert er_cards[0]["annotated_steps"][0]["math"]
    assert er_cards[0]["annotated_steps"][0]["why"]

    er_md = client.get(f"/api/modules/{m2}/export/exam-reference").text
    assert "## Formula & Conditions Quick Table" in er_md
    assert "| Pattern / Topic | Core Formula | Conditions / Trap |" in er_md
    assert "| Math | Why |" in er_md
    assert "**Conditions:**" in er_md
    assert "**⚠ Check / Trap:**" in er_md
    assert "**WHEN YOU SEE IT**" not in er_md
    assert "**WHAT IT MEANS**" not in er_md
    assert "**DO THIS IN ORDER**" not in er_md
    assert er_md.index("## Formula & Conditions Quick Table") < er_md.index("## Reference Cards (Math | Why)")

    pkg_resp = client.get(f"/api/modules/{m2}/export/package.zip")
    assert pkg_resp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(pkg_resp.content)) as zf:
        zipped_er = zf.read("exam-reference.md").decode("utf-8")
        assert "## Formula & Conditions Quick Table" in zipped_er
        assert "| Math | Why |" in zipped_er


def test_merge_policies_safe_merge_vs_overwrite_guides_snapshot(client: TestClient):
    _, _, m2, _ = _seed_course_and_modules(client)
    sid = client.post(f"/api/modules/{m2}/sections", json={"name": "6.1 Residues"}).json()["id"]
    client.put(f"/api/sections/{sid}", json={"guide": "# Original Guide\n\nKeep me."})

    manifest_v2 = {
        "schema_version": 2,
        "module": {"name": "Module 04 — Residue Calculus"},
        "sections": [{"name": "6.1 Residues", "guide_markdown": "# Updated Guide\n\nFresh content."}],
    }

    # 1. safe_merge keeps existing guide
    p1 = client.post(
        f"/api/modules/{m2}/bundle/preview",
        data={"manifest_json": json.dumps(manifest_v2)},
    ).json()
    assert p1["counts"]["existing_sections_with_guide"] == 1
    c1 = client.post(
        f"/api/modules/{m2}/bundle/import",
        json={"preview_id": p1["preview_id"], "merge_policy": "safe_merge"},
    ).json()
    assert c1["skipped"]["guides"] == 1
    assert c1["updated"]["guides"] == 0
    sec_after_safe = client.get(f"/api/modules/{m2}").json()["sections"][0]
    assert "Keep me." in sec_after_safe["guide"]

    # 2. overwrite_guides saves guide_revision snapshot before replacing
    p2 = client.post(
        f"/api/modules/{m2}/bundle/preview",
        data={"manifest_json": json.dumps(manifest_v2)},
    ).json()
    c2 = client.post(
        f"/api/modules/{m2}/bundle/import",
        json={"preview_id": p2["preview_id"], "merge_policy": "overwrite_guides"},
    ).json()
    assert c2["updated"]["guides"] == 1
    sec_after_overwrite = client.get(f"/api/modules/{m2}").json()["sections"][0]
    assert "Fresh content." in sec_after_overwrite["guide"]
    revs = client.get(f"/api/sections/{sid}/revisions").json()
    assert any("Keep me." in r["guide"] for r in revs)
    assert "Keep me." in revs[0]["guide"]


def test_raw_json_with_sidecars_and_legacy_v1_zip_and_stale_staging_cleanup(client: TestClient, tmp_path):
    _, _, m2, _ = _seed_course_and_modules(client)

    # Create a stale staging directory >24h old and ensure preview cleans it up
    stale_dir = tmp_path / "staging" / "00000000000000000000000000000001"
    stale_dir.mkdir(parents=True, exist_ok=True)
    old_ts = time.time() - (25 * 3600)
    os.utime(stale_dir, (old_ts, old_ts))

    # Raw JSON + sidecar image upload
    raw_manifest = {
        "schema_version": 2,
        "module": {"name": "Module 04 — Residue Calculus"},
        "assets": [{"filename": "assets/shot.png", "role": "hw_screenshot", "caption": "HW shot"}],
        "sections": [{"name": "Sidecar Sec", "guide_markdown": "# Sidecar\n\n![Shot](assets/shot.png)"}],
    }
    prev = client.post(
        f"/api/modules/{m2}/bundle/preview",
        data={"manifest_json": json.dumps(raw_manifest)},
        files=[("sidecars", ("shot.png", PNG_1X1, "image/png"))],
    )
    assert prev.status_code == 200
    assert not stale_dir.exists()
    assert prev.json()["counts"]["assets"] == 1
    commit = client.post(
        f"/api/modules/{m2}/bundle/import",
        json={"preview_id": prev.json()["preview_id"]},
    )
    assert commit.status_code == 200
    assert commit.json()["created"]["assets"] == 1
    assert commit.json()["created"]["sections"] == 1

    # Legacy v1 ZIP backward compatibility
    v1_manifest = {
        "schema_version": 1,
        "course": "Applied Mathematics",
        "modules": [
            {
                "name": "Module 04 — Residue Calculus",
                "instructions": "Legacy instructions",
                "notes": "Legacy notes",
                "sections": [{"name": "Legacy Sec", "assigned_problems": ["1.2"], "guide": "# Legacy Guide"}],
                "sources": ["legacy.png"],
                "questions": [
                    {
                        "source": "Quiz",
                        "label": "Legacy Q1",
                        "group_name": "Legacy Group",
                        "statement": "Legacy prompt",
                        "solution": "Legacy sol",
                        "source_file": "legacy.png",
                    }
                ],
            }
        ],
    }
    v1_zip = _make_zip(
        {
            "manifest.json": json.dumps(v1_manifest).encode("utf-8"),
            "legacy.png": PNG_1X1,
        }
    )
    v1_prev = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("legacy-v1.zip", v1_zip, "application/zip")},
    )
    assert v1_prev.status_code == 200
    assert v1_prev.json()["schema_version"] == 1
    v1_commit = client.post(
        f"/api/modules/{m2}/bundle/import",
        json={"preview_id": v1_prev.json()["preview_id"]},
    )
    assert v1_commit.status_code == 200
    assert v1_commit.json()["created"]["original_questions"] == 1
    assert v1_commit.json()["created"]["sections"] == 1


def test_txt_and_md_assets_validation_and_safe_mime_serving(client: TestClient):
    _, _, m2, _ = _seed_course_and_modules(client)
    manifest = {
        "schema_version": 2,
        "module": {
            "name": "Module 04 — Residue Calculus",
            "instructions": "Complete reading and review notes.",
            "source_inventory": [
                {
                    "filename": "assets/bundle-instructions.txt",
                    "title": "Module Reference Instructions",
                    "source_type": "other",
                    "notes": "Synthetic plain-text instruction handout.",
                },
                {
                    "filename": "assets/formula-notes.md",
                    "title": "Formula Summary Markdown",
                    "source_type": "other",
                    "notes": "Synthetic Markdown handout.",
                },
            ],
        },
        "assets": [
            {"filename": "assets/bundle-instructions.txt", "role": "other", "caption": "Text instructions"},
            {"filename": "assets/formula-notes.md", "role": "other", "caption": "Markdown summary"},
            {"filename": "assets/hw04-q01.png", "role": "hw_screenshot", "caption": "HW screenshot"},
        ],
        "sections": [
            {
                "name": "6.1 Text & Media",
                "guide_markdown": (
                    "# Text & Media\n\n"
                    "See [Instructions](assets/bundle-instructions.txt) and [Notes](assets/formula-notes.md).\n\n"
                    "![HW](assets/hw04-q01.png)"
                ),
                "exercises": [
                    {
                        "label": "6.1.1",
                        "statement": "Compute $\\operatorname{Res}(1/z, 0)$.",
                        "answer_type": "Exact",
                        "expected_answer": "1",
                    }
                ],
            }
        ],
    }

    txt_bytes = "\ufeffSynthetic plain-text handout\nLine 2: α + β = γ\n".encode("utf-8")
    md_bytes = "# Synthetic Markdown Handout\n\n- Formula: $e^{i\\pi} + 1 = 0$\n".encode("utf-8")
    bundle_zip = _make_zip(
        {
            "manifest.json": json.dumps(manifest).encode("utf-8"),
            "assets/bundle-instructions.txt": txt_bytes,
            "assets/formula-notes.md": md_bytes,
            "assets/hw04-q01.png": PNG_1X1,
        }
    )

    prev = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("module-bundle.zip", bundle_zip, "application/zip")},
    )
    assert prev.status_code == 200, prev.text
    prev_body = prev.json()
    assert prev_body["counts"]["assets"] == 3
    assert prev_body["counts"]["missing_assets"] == 0
    mimes_by_name = {a["filename"]: a["mime"] for a in prev_body["assets"]}
    assert mimes_by_name["bundle-instructions.txt"] == "text/plain"
    assert mimes_by_name["formula-notes.md"] == "text/markdown"
    assert mimes_by_name["hw04-q01.png"] == "image/png"

    commit = client.post(
        f"/api/modules/{m2}/bundle/import",
        json={"preview_id": prev_body["preview_id"]},
    )
    assert commit.status_code == 200, commit.text
    assert commit.json()["created"]["assets"] == 3
    assert commit.json()["created"]["exercises"] == 1

    srcs = client.get(f"/api/modules/{m2}/sources").json()
    txt_src = next(s for s in srcs if s["filename"] == "bundle-instructions.txt")
    md_src = next(s for s in srcs if s["filename"] == "formula-notes.md")
    png_src = next(s for s in srcs if s["filename"] == "hw04-q01.png")

    # Exercise without explicit source_file should prefer media asset (PNG) over .txt helper
    sec = client.get(f"/api/modules/{m2}").json()["sections"][0]
    exs = client.get(f"/api/modules/{m2}/sections/{sec['id']}/exercises").json()
    assert exs[0]["source_id"] == png_src["id"]

    # Verify rewritten markdown links for .txt and .md
    assert f"](/api/sources/{txt_src['id']}/file)" in sec["guide"]
    assert f"](/api/sources/{md_src['id']}/file)" in sec["guide"]

    # Verify MIME + charset + nosniff on both /api/sources/{id}/file and /content
    txt_resp = client.get(f"/api/sources/{txt_src['id']}/file")
    assert txt_resp.status_code == 200
    assert txt_resp.headers["content-type"] == "text/plain; charset=utf-8"
    assert txt_resp.headers.get("x-content-type-options") == "nosniff"
    assert "Synthetic plain-text handout" in txt_resp.text
    assert not txt_resp.content.startswith(b"\xef\xbb\xbf")  # BOM stripped cleanly

    md_resp = client.get(f"/api/sources/{md_src['id']}/file")
    assert md_resp.status_code == 200
    assert md_resp.headers["content-type"] == "text/markdown; charset=utf-8"
    assert md_resp.headers.get("x-content-type-options") == "nosniff"
    assert "# Synthetic Markdown Handout" in md_resp.text

    content_resp = client.get(f"/api/modules/{m2}/sources/{md_src['id']}/content")
    assert content_resp.status_code == 200
    assert content_resp.headers["content-type"] == "text/markdown; charset=utf-8"
    assert content_resp.headers.get("x-content-type-options") == "nosniff"

    # Binary NUL bytes or invalid UTF-8 in declared .txt must still be rejected
    bad_nul_zip = _make_zip(
        {
            "manifest.json": json.dumps(
                {
                    "schema_version": 2,
                    "module": {"name": "M"},
                    "assets": [{"filename": "assets/bad.txt", "role": "other"}],
                }
            ).encode("utf-8"),
            "assets/bad.txt": b"hello\x00world",
        }
    )
    bad_nul_res = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("bad-nul.zip", bad_nul_zip, "application/zip")},
    )
    assert bad_nul_res.status_code == 400
    assert "nul" in str(bad_nul_res.json()["detail"]).lower()

    bad_utf8_zip = _make_zip(
        {
            "manifest.json": json.dumps(
                {
                    "schema_version": 2,
                    "module": {"name": "M"},
                    "assets": [{"filename": "assets/bad.md", "role": "other"}],
                }
            ).encode("utf-8"),
            "assets/bad.md": b"\xff\xfe\xfa\xfb",
        }
    )
    bad_utf8_res = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("bad-utf8.zip", bad_utf8_zip, "application/zip")},
    )
    assert bad_utf8_res.status_code == 400
    assert "utf-8" in str(bad_utf8_res.json()["detail"]).lower()


def test_unreferenced_helper_files_and_os_junk_skipped_gracefully(client: TestClient):
    _, _, m2, _ = _seed_course_and_modules(client)
    manifest = {
        "schema_version": 2,
        "module": {"name": "Module 04 — Residue Calculus"},
        "assets": [{"filename": "assets/shot.png", "role": "hw_screenshot", "caption": "HW shot"}],
        "sections": [{"name": "6.1 Clean", "guide_markdown": "# Clean\n\n![Shot](assets/shot.png)"}],
    }
    bundle_zip = _make_zip(
        {
            "manifest.json": json.dumps(manifest).encode("utf-8"),
            "assets/shot.png": PNG_1X1,
            # OS junk that should be ignored silently
            "__MACOSX/._manifest.json": b"mac resource fork",
            "__MACOSX/assets/._shot.png": b"mac resource fork",
            ".DS_Store": b"\x00\x00\x00\x01Bud1",
            "assets/.DS_Store": b"\x00\x00\x00\x01Bud1",
            "assets/Thumbs.db": b"\xd0\xcf\x11\xe0",
            "assets/._shot.png": b"apple double",
            # Unreferenced helper files that should be skipped with a warning (not hard-fail!)
            "assets/build_bundle.py": b"print('generated by chatgpt')\n",
            "scripts/pack_zip.sh": b"#!/bin/sh\nzip -r out.zip .\n",
            "extra_notes.docx": b"PK\x03\x04fake-docx-bytes",
        }
    )

    prev = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("noisy-bundle.zip", bundle_zip, "application/zip")},
    )
    assert prev.status_code == 200, prev.text
    body = prev.json()
    assert body["counts"]["assets"] == 1
    assert [a["filename"] for a in body["assets"]] == ["shot.png"]
    warnings_joined = "\n".join(body["warnings"])
    assert "build_bundle.py" in warnings_joined
    assert "pack_zip.sh" in warnings_joined
    assert "extra_notes.docx" in warnings_joined
    assert ".DS_Store" not in warnings_joined
    assert "Thumbs.db" not in warnings_joined
    assert "__MACOSX" not in warnings_joined

    commit = client.post(
        f"/api/modules/{m2}/bundle/import",
        json={"preview_id": body["preview_id"]},
    )
    assert commit.status_code == 200
    assert commit.json()["created"]["assets"] == 1
    assert commit.json()["created"]["sections"] == 1


def test_v2_manifest_normalization_handles_null_optionals_and_numeric_expected_answer(client: TestClient):
    _, _, m2, _ = _seed_course_and_modules(client)
    manifest = {
        "schema_version": 2,
        "course": None,
        "module": {
            "name": "Module 04 — Residue Calculus",
            "overview_markdown": None,
            "learning_objectives": None,
            "instructions": None,
            "notes": None,
            "source_inventory": None,
        },
        "assets": [{"filename": "assets/shot.png", "role": "hw_screenshot", "caption": None}],
        "sections": [
            {
                "name": "6.1 Normalized",
                "assigned_problems": None,
                "guide_markdown": "# Normalized Guide",
                "exercises": [
                    {
                        "label": "6.1.2",
                        "statement": "Evaluate $2 + 2$.",
                        "anchor": None,
                        "source_file": None,
                        "hint": None,
                        "answer_type": "exact",
                        "expected_answer": 4,
                        "tolerance": None,
                        "solution": None,
                        "uncertainties": None,
                    }
                ],
            }
        ],
        "concepts": [
            {
                "slug": None,
                "title": "Simple Poles",
                "description": None,
                "guide_section": None,
                "prerequisites": None,
            }
        ],
        "original_questions": [
            {
                "stable_id": None,
                "label": "HW 4 Q3",
                "source": "Homework",
                "group_name": None,
                "concept": None,
                "source_file": None,
                "statement": "Find $\\operatorname{Res}(2/z, 0)$.",
                "solution": None,
                "answer_provenance": None,
                "answer_type": "numeric",
                "expected_answer": 2.0,
                "tolerance": None,
                "uncertainties": None,
            }
        ],
        "sparring_drills": [
            {
                "label": "Normalized Drill 1",
                "concept": None,
                "group_name": None,
                "drill_tier": "apply",
                "scaffolding": "stripped",
                "statement": "Compute $3 + 5$.",
                "solution": None,
                "rubric_checkpoints": None,
                "answer_type": None,
                "expected_answer": None,
                "tolerance": None,
                "uncertainties": None,
            }
        ],
        "exam_reference": None,
        "uncertainties": None,
    }
    bundle_zip = _make_zip(
        {
            "manifest.json": json.dumps(manifest).encode("utf-8"),
            "assets/shot.png": PNG_1X1,
        }
    )

    prev = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("normalized.zip", bundle_zip, "application/zip")},
    )
    assert prev.status_code == 200, prev.text
    commit = client.post(
        f"/api/modules/{m2}/bundle/import",
        json={"preview_id": prev.json()["preview_id"]},
    )
    assert commit.status_code == 200, commit.text
    created = commit.json()["created"]
    assert created["assets"] == 1
    assert created["sections"] == 1
    assert created["exercises"] == 1
    assert created["concepts"] == 1
    assert created["original_questions"] == 1
    assert created["sparring_drills"] == 1


def test_exam_reference_math_first_and_legacy_coexistence_with_asset_rewriting(client: TestClient):
    _, _, m2, _ = _seed_course_and_modules(client)
    manifest = {
        "schema_version": 2,
        "module": {"name": "Module 04 — Residue Calculus"},
        "assets": [{"filename": "assets/contour.png", "role": "diagram", "caption": "Contour"}],
        "exam_reference": [
            {
                "problem_type": "Ratio Test",
                "cue": "Factorials $n!$ or $n$-th powers",
                "key_formula": "$$L = \\lim_{n\\to\\infty} \\left|\\frac{a_{n+1}}{a_n}\\right|$$",
                "conditions": "$L < 1$ abs. conv., $L > 1$ div., $L = 1$ inconclusive",
                "annotated_steps": [
                    {
                        "math": "$\\left|\\frac{a_{n+1}}{a_n}\\right| = \\frac{2^{n+1}/(n+1)!}{2^n/n!} = \\frac{2}{n+1}$",
                        "why": "Cancel common powers & expand $(n+1)!$ ![ref](assets/contour.png)",
                    },
                    {
                        "math": "$L = \\lim_{n\\to\\infty}\\frac{2}{n+1} = 0 < 1$",
                        "why": "Limit $< 1$ proves absolute convergence",
                    },
                ],
                "common_trap_check": "If $L = 1$, test is inconclusive — use Comparison or Alternating Series.",
            },
            {
                "problem_type": "Legacy Divergence Test",
                "when_you_see_it": "A long essay explaining when you see a series whose terms do not approach zero.",
                "what_it_means": "Terms must vanish for a series to have any chance of converging.",
                "key_formula": "$$\\lim_{n\\to\\infty} a_n \\ne 0 \\implies \\sum a_n \\text{ diverges}$$",
                "do_this_in_order": ["Compute limit of a_n.", "If nonzero, conclude divergence."],
                "worked_example": "$\\lim_{n\\to\\infty} \\frac{n}{n+1} = 1 \\ne 0 \\implies$ diverges.",
                "common_trap_check": "$\\lim a_n = 0$ does NOT prove convergence (e.g. harmonic series).",
            },
        ],
    }
    bundle_zip = _make_zip(
        {
            "manifest.json": json.dumps(manifest).encode("utf-8"),
            "assets/contour.png": PNG_1X1,
        }
    )

    prev = client.post(
        f"/api/modules/{m2}/bundle/preview",
        files={"file": ("coexist.zip", bundle_zip, "application/zip")},
    )
    assert prev.status_code == 200, prev.text
    prev_cards = prev.json()["exam_reference"]
    assert len(prev_cards) == 2
    assert len(prev_cards[0]["annotated_steps"]) == 2
    assert prev_cards[1]["annotated_steps"] == []

    commit = client.post(
        f"/api/modules/{m2}/bundle/import",
        json={"preview_id": prev.json()["preview_id"]},
    )
    assert commit.status_code == 200, commit.text
    assert commit.json()["created"]["exam_reference"] == 2

    srcs = client.get(f"/api/modules/{m2}/sources").json()
    img_id = srcs[0]["id"]

    # Check GET /api/modules/{mid}/exam-reference and module detail
    cards = client.get(f"/api/modules/{m2}/exam-reference").json()
    mod_detail = client.get(f"/api/modules/{m2}").json()
    assert len(cards) == 2
    assert len(mod_detail["exam_reference"]) == 2

    new_card = cards[0]
    assert new_card["cue"] == "Factorials $n!$ or $n$-th powers"
    assert "$L < 1$" in new_card["conditions"]
    assert f"](/api/sources/{img_id}/file)" in new_card["annotated_steps"][0]["why"]
    assert "assets/contour.png" not in new_card["annotated_steps"][0]["why"]

    legacy_card = cards[1]
    assert legacy_card["annotated_steps"] == []
    assert legacy_card["worked_example"]
    assert len(legacy_card["do_this_in_order"]) == 2

    # Check exam-reference.md renders both cleanly without legacy essay headers
    er_md = client.get(f"/api/modules/{m2}/export/exam-reference").text
    assert "## Formula & Conditions Quick Table" in er_md
    assert "| Math | Why |" in er_md
    assert "### Ratio Test" in er_md
    assert "### Legacy Divergence Test" in er_md
    assert "**Worked Math:**" in er_md
    assert "**WHEN YOU SEE IT**" not in er_md
    assert "**WHAT IT MEANS**" not in er_md
    assert "**DO THIS IN ORDER**" not in er_md
    # Pipes inside LaTeX |a_{n+1}/a_n| are escaped in GFM table rows so columns stay aligned
    assert r"\|" in er_md
