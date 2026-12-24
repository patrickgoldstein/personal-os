"""Comprehensive tests for the dedicated Resources tab API (Item 60).

Covers CRUD, default category seeding, category lifecycle & safe reassignment to General,
URL source-type classification, SSRF protection, mocked X.com oEmbed & OpenGraph HTML unfurl
with graceful offline fallback, 1-click promotion to Continuous Learning / Lab / Sparks,
and Global Search (/api/search) integration.
"""
from __future__ import annotations

import json
import socket

from fastapi.testclient import TestClient
import httpx
import pytest

import app
import continuous_learning
import daily_life
import resources


def _make_client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "academic.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    daily_life._INITIALIZED_PATHS.clear()
    continuous_learning._INITIALIZED_PATHS.clear()
    app.init_db()
    return TestClient(app.app)


def test_default_categories_and_crud_lifecycle(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    # Seeded default categories present immediately
    res = client.get("/api/resources")
    assert res.status_code == 200
    payload = res.json()
    cat_names = [c["name"] for c in payload["categories"]]
    for expected in (
        "AI & Engineering",
        "Investing",
        "Fitness & Health",
        "Career & Grad School",
        "Life Admin",
        "Tools & Apps",
        "General",
    ):
        assert expected in cat_names
    assert payload["counts"] == {"inbox": 0, "reference": 0, "archived": 0, "all": 0}

    ai_cat = next(c for c in payload["categories"] if c["name"] == "AI & Engineering")

    # Create resource with auto-classification and tags dedupe
    created_resp = client.post(
        "/api/resources",
        json={
            "url": "https://x.com/karpathy/status/1890000000001",
            "title": "Deep Dive on Tokenization",
            "category_id": ai_cat["id"],
            "tags": ["llm", "LLM", "tokenizers"],
            "note": "Revisit when building custom BPE tokenizer.",
            "snapshot_text": "Tokenization is at the heart of many weird LLM quirks.",
        },
    )
    assert created_resp.status_code == 200, created_resp.text
    item = created_resp.json()
    assert item["source_type"] == "x"
    assert item["domain"] == "x.com"
    assert item["author"] == "@karpathy"
    assert item["status"] == "inbox"
    assert item["category_name"] == "AI & Engineering"
    assert item["tags"] == ["llm", "tokenizers"]

    # Reject dangerous schemes on create
    bad_scheme = client.post(
        "/api/resources",
        json={"url": "javascript:alert(1)", "title": "Bad"},
    )
    assert bad_scheme.status_code == 400

    # Filtering by status, category, source_type, and q
    inbox_list = client.get("/api/resources", params={"status": "inbox"}).json()
    assert len(inbox_list["items"]) == 1
    assert inbox_list["counts"] == {"inbox": 1, "reference": 0, "archived": 0, "all": 1}

    by_cat = client.get("/api/resources", params={"category": "AI & Engineering"}).json()
    assert len(by_cat["items"]) == 1

    by_q = client.get("/api/resources", params={"q": "BPE tokenizer"}).json()
    assert len(by_q["items"]) == 1

    # PATCH triage status & snapshot update
    patched = client.patch(
        f"/api/resources/{item['id']}",
        json={
            "status": "reference",
            "snapshot_text": "Updated local thread snapshot kept forever.",
            "tags": ["llm", "bpe"],
        },
    )
    assert patched.status_code == 200
    updated = patched.json()
    assert updated["status"] == "reference"
    assert updated["snapshot_text"] == "Updated local thread snapshot kept forever."
    assert updated["tags"] == ["llm", "bpe"]

    ref_list = client.get("/api/resources", params={"status": "reference"}).json()
    assert len(ref_list["items"]) == 1
    assert ref_list["counts"] == {"inbox": 0, "reference": 1, "archived": 0, "all": 1}

    # DELETE item
    del_resp = client.delete(f"/api/resources/{item['id']}")
    assert del_resp.status_code == 200
    assert client.get(f"/api/resources/{item['id']}").status_code == 404


def test_category_lifecycle_and_safe_reassignment_on_delete(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    # Create custom category
    cat_resp = client.post(
        "/api/resources/categories",
        json={"name": "Robotics", "color": "teal"},
    )
    assert cat_resp.status_code == 200
    cat = cat_resp.json()
    assert cat["name"] == "Robotics"
    assert cat["color"] == "teal"

    # Case-insensitive duplicate rejected with 409
    dup = client.post(
        "/api/resources/categories",
        json={"name": "robotics", "color": "sage"},
    )
    assert dup.status_code == 409

    # Rename & recolor category
    renamed = client.patch(
        f"/api/resources/categories/{cat['id']}",
        json={"name": "Robotics & Controls", "color": "indigo"},
    )
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Robotics & Controls"
    assert renamed.json()["color"] == "indigo"

    # Save an item under this custom category
    item = client.post(
        "/api/resources",
        json={
            "url": "https://arxiv.org/abs/2401.12345",
            "title": "Optimal Control Survey",
            "category_id": cat["id"],
        },
    ).json()
    assert item["category_name"] == "Robotics & Controls"

    # Cannot delete General
    cats = client.get("/api/resources/categories").json()
    general = next(c for c in cats if c["name"] == "General")
    assert client.delete(f"/api/resources/categories/{general['id']}").status_code == 400

    # Delete custom category -> item is preserved and reassigned to General
    del_cat = client.delete(f"/api/resources/categories/{cat['id']}")
    assert del_cat.status_code == 200
    del_body = del_cat.json()
    assert del_body["reassigned_count"] == 1
    assert del_body["reassigned_to_category_id"] == general["id"]

    fetched = client.get(f"/api/resources/{item['id']}").json()
    assert fetched["category_id"] == general["id"]
    assert fetched["category_name"] == "General"


@pytest.mark.parametrize(
    ("url", "expected_type", "expected_domain", "expected_author"),
    [
        ("https://x.com/ylecun/status/1234567890", "x", "x.com", "@ylecun"),
        ("https://mobile.twitter.com/karpathy/status/42", "x", "x.com", "@karpathy"),
        ("https://github.com/pytorch/pytorch", "github", "github.com", "pytorch"),
        ("https://arxiv.org/abs/1706.03762", "paper", "arxiv.org", ""),
        ("https://example.org/docs/whitepaper.pdf", "paper", "example.org", ""),
        ("https://www.youtube.com/watch?v=kCc8FmEb1nY", "video", "youtube.com", ""),
        ("https://youtu.be/VMj-3S1tku0", "video", "youtu.be", ""),
        ("https://pypi.org/project/fastapi/", "tool", "pypi.org", ""),
        ("https://lilianweng.github.io/posts/2023-06-23-agent/", "article", "lilianweng.github.io", ""),
    ],
)
def test_url_source_type_classification(url, expected_type, expected_domain, expected_author):
    info = resources.classify_url(url)
    assert info["source_type"] == expected_type
    assert info["domain"] == expected_domain
    assert info["author"] == expected_author


@pytest.mark.parametrize(
    "blocked_url",
    [
        "http://127.0.0.1:8000/api/health",
        "http://localhost:3000/",
        "http://sub.localhost/secret",
        "http://10.0.0.5/internal",
        "http://172.16.0.1/admin",
        "http://192.168.1.1/router",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]:8000/",
        "http://0.0.0.0:8000/",
        "file:///etc/passwd",
        "ftp://example.com/file.txt",
        "javascript:alert(1)",
        "http://user:pass@example.com/",
    ],
)
def test_ssrf_guard_rejects_local_private_and_non_http_urls(tmp_path, monkeypatch, blocked_url):
    client = _make_client(tmp_path, monkeypatch)
    resp = client.post("/api/resources/unfurl", json={"url": blocked_url})
    assert resp.status_code == 400, f"Expected 400 for {blocked_url}, got {resp.status_code}: {resp.text}"


def test_ssrf_guard_rejects_hostname_resolving_to_private_ip(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    def fake_getaddrinfo(host, port, type=0):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)
    resp = client.post("/api/resources/unfurl", json={"url": "https://rebind.example.test/page"})
    assert resp.status_code == 400


def test_unfurl_x_oembed_html_opengraph_and_offline_fallback(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    def fake_public_dns(host, port, type=0):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_public_dns)

    # 1. Mocked X.com oEmbed -> plain text extracted, zero raw HTML tags
    oembed_payload = {
        "author_name": "Andrej Karpathy",
        "author_url": "https://twitter.com/karpathy",
        "html": (
            '<blockquote class="twitter-tweet"><p lang="en">Training LLMs from scratch is '
            'the cleanest way to build intuition.<br>Start small &amp; inspect gradients.</p>'
            '&mdash; Andrej Karpathy (@karpathy) <a href="https://x.com/karpathy/status/999">Dec 2026</a>'
            '</blockquote><script>alert("xss")</script>'
        ),
    }

    def fake_get_x(url, *, accept=""):
        assert "publish.twitter.com/oembed" in url
        return (url, 200, "application/json", json.dumps(oembed_payload).encode("utf-8"))

    monkeypatch.setattr(resources, "_safe_http_get", fake_get_x)
    x_resp = client.post(
        "/api/resources/unfurl",
        json={"url": "https://x.com/karpathy/status/999"},
    )
    assert x_resp.status_code == 200
    x_data = x_resp.json()
    assert x_data["unfurl_status"] == "ok"
    assert x_data["source_type"] == "x"
    assert "Andrej Karpathy" in x_data["author"]
    assert "@karpathy" in x_data["author"]
    assert "<script>" not in x_data["snapshot_text"]
    assert "<blockquote>" not in x_data["snapshot_text"]
    assert "cleanest way to build intuition" in x_data["snapshot_text"]
    assert "Start small & inspect gradients." in x_data["snapshot_text"]

    # 2. Mocked OpenGraph HTML article unfurl
    article_html = """<!doctype html>
    <html><head>
      <title>Fallback Title</title>
      <meta property="og:title" content="Mechanistic Interpretability Notes" />
      <meta property="og:description" content="Practical circuits and sparse autoencoders." />
      <meta property="og:image" content="/images/cover.png" />
      <meta name="author" content="Chris Olah" />
    </head><body><p>Body</p></body></html>
    """

    def fake_get_html(url, *, accept=""):
        return (url, 200, "text/html; charset=utf-8", article_html.encode("utf-8"))

    monkeypatch.setattr(resources, "_safe_http_get", fake_get_html)
    art_resp = client.post(
        "/api/resources/unfurl",
        json={"url": "https://transformer-circuits.pub/2026/notes"},
    )
    assert art_resp.status_code == 200
    art_data = art_resp.json()
    assert art_data["unfurl_status"] == "ok"
    assert art_data["title"] == "Mechanistic Interpretability Notes"
    assert art_data["description"] == "Practical circuits and sparse autoencoders."
    assert art_data["author"] == "Chris Olah"
    assert art_data["thumbnail_url"] == "https://transformer-circuits.pub/images/cover.png"

    # 3. Graceful offline fallback when network fails -> still returns 200 with classified fields
    def fake_get_offline(url, *, accept=""):
        raise httpx.ConnectError("Network unreachable")

    monkeypatch.setattr(resources, "_safe_http_get", fake_get_offline)
    off_resp = client.post(
        "/api/resources/unfurl",
        json={"url": "https://github.com/karpathy/nanoGPT"},
    )
    assert off_resp.status_code == 200
    off_data = off_resp.json()
    assert off_data["unfurl_status"] == "fallback"
    assert off_data["source_type"] == "github"
    assert off_data["title"] == "karpathy/nanoGPT"
    assert off_data["author"] == "karpathy"
    assert off_data["warning"]

    # Saving while offline MUST succeed without touching network
    saved = client.post(
        "/api/resources",
        json={"url": "https://github.com/karpathy/nanoGPT"},
    )
    assert saved.status_code == 200
    assert saved.json()["title"] == "karpathy/nanoGPT"


def test_promote_to_learning_lab_sparks_and_global_search(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    cats = client.get("/api/resources/categories").json()
    ai_cat = next(c for c in cats if c["name"] == "AI & Engineering")

    res = client.post(
        "/api/resources",
        json={
            "url": "https://www.youtube.com/watch?v=kCc8FmEb1nY",
            "title": "Build GPT from Scratch Lecture",
            "author": "Andrej Karpathy",
            "category_id": ai_cat["id"],
            "tags": ["transformers", "attention"],
            "note": "Essential self-attention walkthrough.",
            "snapshot_text": "Self-attention is a data-dependent weighted average over past tokens.",
        },
    ).json()

    # 1. Promote to Continuous Learning
    paths = client.get("/api/learning/paths").json()
    assert len(paths) >= 1
    path_id = paths[0]["id"]

    promo_learn = client.post(
        f"/api/resources/{res['id']}/promote/learning",
        json={"path_id": path_id},
    )
    assert promo_learn.status_code == 200, promo_learn.text
    pl_data = promo_learn.json()
    assert pl_data["promoted"]["target"] == "learning"
    assert pl_data["promoted"]["kind"] == "Video"  # auto-mapped from youtube video

    path_detail = client.get(f"/api/learning/paths/{path_id}").json()
    created_task = next(t for t in path_detail["tasks"] if t["id"] == pl_data["promoted"]["id"])
    assert created_task["title"] == "Build GPT from Scratch Lecture"
    assert created_task["url"] == "https://www.youtube.com/watch?v=kCc8FmEb1nY"
    assert "Essential self-attention walkthrough." in created_task["notes"]

    # 2. Promote to Lab
    promo_lab = client.post(
        f"/api/resources/{res['id']}/promote/lab",
        json={"kind": "experiment"},
    )
    assert promo_lab.status_code == 200, promo_lab.text
    plab_data = promo_lab.json()
    assert plab_data["promoted"]["target"] == "lab"

    studio_state = client.get("/api/studio/state").json()
    lab_entry = next(i for i in studio_state["labItems"] if i["id"] == plab_data["promoted"]["id"])
    assert lab_entry["title"] == "Build GPT from Scratch Lecture"
    assert lab_entry["kind"] == "experiment"
    assert lab_entry["domain"] == "AI & Engineering"
    assert "https://www.youtube.com/watch?v=kCc8FmEb1nY" in lab_entry["notes"]

    # 3. Promote to Sparks (Reading & Ideas)
    promo_spark = client.post(f"/api/resources/{res['id']}/promote/spark", json={})
    assert promo_spark.status_code == 200, promo_spark.text
    ps_data = promo_spark.json()
    assert ps_data["promoted"]["target"] == "spark"

    studio_state2 = client.get("/api/studio/state").json()
    spark_entry = next(
        h for h in studio_state2["highlights"] if h["id"] == ps_data["promoted"]["id"]
    )
    assert "weighted average over past tokens" in spark_entry["quote"]
    assert spark_entry["theme"] == "AI & Engineering"
    assert "https://www.youtube.com/watch?v=kCc8FmEb1nY" in spark_entry["note"]

    # Resource tracks all three promotions
    updated_res = client.get(f"/api/resources/{res['id']}").json()
    targets = [p["target"] for p in updated_res["promoted_targets"]]
    assert targets == ["learning", "lab", "spark"]

    # 4. Global Search (/api/search) finds resource by title, author, tag, note, and snapshot
    for query in ("Scratch Lecture", "Andrej Karpathy", "transformers", "weighted average"):
        hits = client.get("/api/search", params={"q": query}).json()["items"]
        assert any(
            h["kind"] == "resource" and h["id"] == res["id"] for h in hits
        ), f"Expected resource hit for query {query!r}, got {hits}"
