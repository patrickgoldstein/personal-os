"""Tests for Mobile PWA / Tailscale readiness, CORS validation, setup-info, and iOS quick-capture (Item 62)."""
from __future__ import annotations

import json
import socket
import subprocess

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


def test_quick_capture_json_and_form_payloads_with_dedup_and_categories(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    def fake_public_dns(host, port, type=0):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    article_html = """<!doctype html>
    <html><head>
      <meta property="og:title" content="Local-First Software Principles" />
      <meta property="og:description" content="Owning your data and workflows long term." />
      <meta name="author" content="Martin Kleppmann" />
    </head><body></body></html>
    """

    def fake_get_html(url, *, accept=""):
        return (url, 200, "text/html; charset=utf-8", article_html.encode("utf-8"))

    monkeypatch.setattr(socket, "getaddrinfo", fake_public_dns)
    monkeypatch.setattr(resources, "_safe_http_get", fake_get_html)

    # 1. JSON payload with blank title -> auto-unfurls OpenGraph title/snapshot & resolves category case-insensitively
    resp = client.post(
        "/api/resources/quick-capture",
        json={
            "url": "https://www.inkandswitch.com/local-first/",
            "note": "Captured from iPhone Safari Share Sheet",
            "category_name": "ai & engineering",
            "tags": "local-first, mobile",
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["message"] == "Saved to Personal OS Resources"
    assert body["title"] == "Local-First Software Principles"
    assert body["url"] == "https://www.inkandswitch.com/local-first/"
    assert body["category_name"] == "AI & Engineering"
    assert body["source_type"] == "article"
    assert body["status"] == "inbox"
    assert body["author"] == "Martin Kleppmann"
    assert body["snapshot_text"] == "Owning your data and workflows long term."
    assert body["tags"] == ["local-first", "mobile"]
    assert body["deduplicated"] is False

    # 2. Repeat capture of the same URL via form-encoded payload -> deduplicates cleanly & merges note/tags
    dup_resp = client.post(
        "/api/resources/quick-capture",
        data={
            "url": "https://www.inkandswitch.com/local-first/",
            "note": "Follow-up note from second tap",
            "tags": "sqlite, mobile",
        },
    )
    assert dup_resp.status_code == 200, dup_resp.text
    dup_body = dup_resp.json()
    assert dup_body["id"] == body["id"]
    assert dup_body["deduplicated"] is True
    assert dup_body["message"] == "Saved to Personal OS Resources"
    assert "Captured from iPhone Safari Share Sheet" in dup_body["note"]
    assert "Follow-up note from second tap" in dup_body["note"]
    assert dup_body["tags"] == ["local-first", "mobile", "sqlite"]

    listing = client.get("/api/resources").json()
    assert listing["counts"]["all"] == 1

    # 3. Form-encoded payload with custom category & quote field, plus unknown category fallback to General
    cat_created = client.post(
        "/api/resources/categories",
        json={"name": "Mobile Systems", "color": "teal"},
    ).json()
    assert cat_created["name"] == "Mobile Systems"

    form_resp = client.post(
        "/api/resources/quick-capture",
        data={
            "url": "https://arxiv.org/abs/2501.00001",
            "title": "WireGuard Formal Verification",
            "quote": "Cryptokey routing binds peers to Curve25519 keys.",
            "category_name": "Mobile Systems",
            "tags": "networking, wireguard",
        },
    )
    assert form_resp.status_code == 200, form_resp.text
    form_item = form_resp.json()
    assert form_item["title"] == "WireGuard Formal Verification"
    assert form_item["source_type"] == "paper"
    assert form_item["category_name"] == "Mobile Systems"
    assert form_item["snapshot_text"] == "Cryptokey routing binds peers to Curve25519 keys."
    assert form_item["tags"] == ["networking", "wireguard"]

    fallback_cat_resp = client.post(
        "/api/resources/quick-capture",
        json={
            "url": "https://github.com/tailscale/tailscale",
            "title": "tailscale/tailscale",
            "category_name": "Nonexistent Shortcut Category",
        },
    )
    assert fallback_cat_resp.status_code == 200
    assert fallback_cat_resp.json()["category_name"] == "General"


def test_quick_capture_x_auto_unfurl_and_graceful_offline_fallback(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    def fake_public_dns(host, port, type=0):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_public_dns)

    oembed_payload = {
        "author_name": "Andrej Karpathy",
        "author_url": "https://x.com/karpathy",
        "html": (
            '<blockquote class="twitter-tweet"><p>1-tap capture from iOS Share Sheet into '
            "local SQLite keeps threads forever.</p>&mdash; Andrej Karpathy (@karpathy)</blockquote>"
            "<script>evil()</script>"
        ),
    }

    def fake_get_x(url, *, accept=""):
        assert "publish.twitter.com/oembed" in url
        return (url, 200, "application/json", json.dumps(oembed_payload).encode("utf-8"))

    monkeypatch.setattr(resources, "_safe_http_get", fake_get_x)

    # Share Sheet often passes generic "X" title or caption-wrapped URL for X posts
    x_resp = client.post(
        "/api/resources/quick-capture",
        json={
            "url": "Shared from X https://x.com/karpathy/status/1900000000123",
            "title": "X",
        },
    )
    assert x_resp.status_code == 200, x_resp.text
    x_body = x_resp.json()
    assert x_body["source_type"] == "x"
    assert x_body["url"] == "https://x.com/karpathy/status/1900000000123"
    assert "@karpathy" in x_body["title"]
    assert "1-tap capture from iOS Share Sheet" in x_body["snapshot_text"]
    assert "<script>" not in x_body["snapshot_text"]
    assert x_body["message"] == "Saved to Personal OS Resources"

    # Offline / blocked unfurl MUST still capture cleanly without error
    def fake_offline(url, *, accept=""):
        raise httpx.ConnectError("Offline on airplane mode")

    monkeypatch.setattr(resources, "_safe_http_get", fake_offline)
    off_resp = client.post(
        "/api/resources/quick-capture",
        json={"url": "https://x.com/ylecun/status/1900000000999"},
    )
    assert off_resp.status_code == 200, off_resp.text
    off_body = off_resp.json()
    assert off_body["source_type"] == "x"
    assert off_body["title"] == "Post by @ylecun"
    assert off_body["category_name"] == "General"
    assert off_body["message"] == "Saved to Personal OS Resources"

    monkeypatch.setattr(resources, "unfurl_resource_url", lambda _url: {
        "title": "A page", "thumbnail_url": "javascript:invalid"
    })
    malformed_metadata = client.post(
        "/api/resources/quick-capture", json={"url": "https://example.com/page"}
    )
    assert malformed_metadata.status_code == 200
    assert malformed_metadata.json()["title"] == "A page"

    # Dangerous / non-HTTP URL schemes are still strictly rejected
    bad_resp = client.post(
        "/api/resources/quick-capture",
        json={"url": "javascript:alert(1)"},
    )
    assert bad_resp.status_code == 400
    missing_resp = client.post("/api/resources/quick-capture", json={})
    assert missing_resp.status_code == 422


def test_mobile_setup_info_with_tailscale_present_and_absent(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    # 1. Tailscale detected (strips trailing dot from MagicDNS DNSName)
    def fake_run_present(cmd, **kwargs):
        assert cmd[1:] == ["status", "--json"]
        assert kwargs.get("timeout") == 1.0
        payload = {
            "BackendState": "Running",
            "Self": {
                "HostName": "demo-host",
                "DNSName": "demo-host.tail123.ts.net.",
            },
        }
        return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(payload), stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run_present)
    res_present = client.get("/api/mobile/setup-info")
    assert res_present.status_code == 200
    assert res_present.json() == {
        "local_origin_hint": "http://127.0.0.1:3000",
        "capture_endpoint": "/api/resources/quick-capture",
        "tailscale_detected": True,
        "tailscale_hostname": "demo-host.tail123.ts.net",
    }

    # 2. Tailscale CLI missing (CI / Linux / Mac without Tailscale)
    def fake_run_missing(cmd, **kwargs):
        raise FileNotFoundError("tailscale not installed")

    monkeypatch.setattr(subprocess, "run", fake_run_missing)
    res_absent = client.get("/api/mobile/setup-info")
    assert res_absent.status_code == 200
    assert res_absent.json() == {
        "local_origin_hint": "http://127.0.0.1:3000",
        "capture_endpoint": "/api/resources/quick-capture",
        "tailscale_detected": False,
        "tailscale_hostname": None,
    }

    # 3. Tailscale CLI hangs or daemon stopped -> degrades gracefully
    def fake_run_timeout(cmd, **kwargs):
        raise subprocess.TimeoutExpired(cmd=cmd, timeout=1.0)

    monkeypatch.setattr(subprocess, "run", fake_run_timeout)
    res_timeout = client.get("/api/mobile/setup-info")
    assert res_timeout.status_code == 200
    assert res_timeout.json()["tailscale_detected"] is False
    assert res_timeout.json()["tailscale_hostname"] is None

    def fake_run_stopped(cmd, **kwargs):
        payload = {
            "BackendState": "Stopped",
            "Self": {"DNSName": "demo-host.tail123.ts.net."},
        }
        return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(payload), stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run_stopped)
    res_stopped = client.get("/api/mobile/setup-info")
    assert res_stopped.status_code == 200
    assert res_stopped.json()["tailscale_detected"] is False
    assert res_stopped.json()["tailscale_hostname"] is None


@pytest.mark.parametrize(
    "allowed_origin",
    [
        "https://demo-host.tail123.ts.net",
        "https://macbook-pro.tail98765.ts.net:8443",
        "http://127.0.0.1:3000",
        "http://localhost:3000",
    ],
)
def test_cors_allows_private_tailscale_https_and_localhost_origins(
    tmp_path, monkeypatch, allowed_origin
):
    client = _make_client(tmp_path, monkeypatch)
    assert app.is_allowed_cors_origin(allowed_origin) is True

    preflight = client.options(
        "/api/resources/quick-capture",
        headers={
            "Origin": allowed_origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers.get("access-control-allow-origin") == allowed_origin
    assert preflight.headers.get("access-control-allow-origin") != "*"

    actual = client.get("/api/health", headers={"Origin": allowed_origin})
    assert actual.status_code == 200
    assert actual.headers.get("access-control-allow-origin") == allowed_origin


@pytest.mark.parametrize(
    "rejected_origin",
    [
        "https://evil.ts.net.attacker.com",
        "http://demo-host.tail123.ts.net",
        "https://ts.net",
        "https://fakets.net",
        "http://evil.example.com",
        "https://demo-host.tail123.ts.net/path",
    ],
)
def test_cors_rejects_spoofed_or_insecure_origins(tmp_path, monkeypatch, rejected_origin):
    client = _make_client(tmp_path, monkeypatch)
    assert app.is_allowed_cors_origin(rejected_origin) is False

    preflight = client.options(
        "/api/resources/quick-capture",
        headers={
            "Origin": rejected_origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type",
        },
    )
    assert preflight.status_code == 400
    assert "access-control-allow-origin" not in preflight.headers

    actual = client.get("/api/health", headers={"Origin": rejected_origin})
    assert "access-control-allow-origin" not in actual.headers
