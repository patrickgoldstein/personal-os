"""Dedicated local-first Resources hub for web links, X.com posts/threads, papers, and tools.

Stored in daily-life.sqlite alongside studio_tabs so SQLite backups remain unified.
Includes SSRF-protected metadata unfurling with graceful offline fallback and
1-click promotion into Continuous Learning, Lab, and Sparks.
"""
from __future__ import annotations

import html as html_lib
from html.parser import HTMLParser
import ipaddress
import json
import re
import socket
import sqlite3
from typing import Any, Literal
from urllib.parse import parse_qs, quote, urljoin, urlparse

from fastapi import APIRouter, HTTPException, Query, Request
import httpx
from pydantic import BaseModel, Field

import continuous_learning
import daily_life as life

router = APIRouter(prefix="/api/resources", tags=["resources"])

SourceType = Literal["x", "article", "github", "paper", "video", "tool", "other"]
ResourceStatus = Literal["inbox", "reference", "archived"]
PaletteToken = Literal["indigo", "forest", "sage", "amber", "coral", "slate", "teal", "stone"]

VALID_SOURCE_TYPES = frozenset({"x", "article", "github", "paper", "video", "tool", "other"})
VALID_STATUSES = frozenset({"inbox", "reference", "archived"})
VALID_COLORS = frozenset({"indigo", "forest", "sage", "amber", "coral", "slate", "teal", "stone"})

DEFAULT_CATEGORIES: list[tuple[str, str, int]] = [
    ("AI & Engineering", "indigo", 0),
    ("Investing", "forest", 1),
    ("Fitness & Health", "sage", 2),
    ("Career & Grad School", "amber", 3),
    ("Life Admin", "slate", 4),
    ("Tools & Apps", "teal", 5),
    ("General", "stone", 6),
]

RESOURCES_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS resource_category(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    color TEXT NOT NULL DEFAULT 'stone',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resource_item(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'article',
    author TEXT NOT NULL DEFAULT '',
    domain TEXT NOT NULL DEFAULT '',
    thumbnail_url TEXT NOT NULL DEFAULT '',
    category_id INTEGER REFERENCES resource_category(id) ON DELETE SET NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'inbox',
    note TEXT NOT NULL DEFAULT '',
    snapshot_text TEXT NOT NULL DEFAULT '',
    promoted_targets_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resource_item_status
    ON resource_item(status, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_resource_item_category
    ON resource_item(category_id);
"""

_X_RESERVED_PATHS = frozenset(
    {
        "i",
        "home",
        "explore",
        "search",
        "settings",
        "notifications",
        "messages",
        "intent",
        "compose",
        "hashtag",
        "share",
        "login",
        "signup",
        "tos",
        "privacy",
    }
)

_PAPER_DOMAINS = frozenset(
    {
        "arxiv.org",
        "openreview.net",
        "scholar.google.com",
        "semanticscholar.org",
        "paperswithcode.com",
        "biorxiv.org",
        "medrxiv.org",
        "aclanthology.org",
        "dl.acm.org",
        "ieeexplore.ieee.org",
        "proceedings.mlr.press",
        "proceedings.neurips.cc",
    }
)

_VIDEO_DOMAINS = frozenset(
    {
        "youtube.com",
        "youtu.be",
        "vimeo.com",
        "loom.com",
    }
)

_TOOL_DOMAINS = frozenset(
    {
        "npmjs.com",
        "pypi.org",
        "crates.io",
        "producthunt.com",
        "raycast.com",
        "linear.app",
        "figma.com",
        "notion.so",
    }
)

_UNFURL_TIMEOUT = httpx.Timeout(4.5, connect=3.0)
_UNFURL_MAX_BYTES = 262_144  # 256 KiB cap
_UNFURL_MAX_REDIRECTS = 3
_UNFURL_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) "
    "AppleWebKit/537.36 (KHTML, like Gecko) PersonalOS/1.0"
)


# ---------------------------------------------------------------------------
# Migrations & Seeding
# ---------------------------------------------------------------------------


def _ensure_general_category(conn: sqlite3.Connection) -> int:
    row = conn.execute(
        "SELECT id FROM resource_category WHERE name = 'General' COLLATE NOCASE"
    ).fetchone()
    if row:
        return int(row["id"])
    now = life.utcnow()
    next_order = int(
        conn.execute("SELECT coalesce(max(sort_order), -1) + 1 FROM resource_category").fetchone()[0]
    )
    return int(
        conn.execute(
            "INSERT INTO resource_category(name, color, sort_order, created_at) VALUES(?,?,?,?)",
            ("General", "stone", next_order, now),
        ).lastrowid
    )


def run_migrations(conn: sqlite3.Connection) -> None:
    """Seed default resource categories once if empty and guarantee General exists."""
    now = life.utcnow()
    if not conn.execute("SELECT 1 FROM setup WHERE key='resources-defaults-v1'").fetchone():
        existing_count = int(conn.execute("SELECT count(*) FROM resource_category").fetchone()[0])
        if existing_count == 0:
            conn.executemany(
                "INSERT OR IGNORE INTO resource_category(name, color, sort_order, created_at) VALUES(?,?,?,?)",
                [(name, color, order, now) for name, color, order in DEFAULT_CATEGORIES],
            )
        conn.execute("INSERT INTO setup VALUES('resources-defaults-v1')")
    _ensure_general_category(conn)


# ---------------------------------------------------------------------------
# Helpers & Validation
# ---------------------------------------------------------------------------


def _clamp(value: str | None, max_len: int) -> str:
    return (value or "").strip()[:max_len]


def _safe_json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except json.JSONDecodeError:
        return []


def _clean_tags(tags: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for raw in tags:
        cleaned = " ".join((raw or "").strip().split())[:48]
        if not cleaned:
            continue
        key = cleaned.lower()
        if key in seen:
            continue
        seen.add(key)
        result.append(cleaned)
        if len(result) >= 20:
            break
    return result


def validate_http_url(raw: str, *, field_name: str = "URL", allow_empty: bool = False) -> str:
    val = (raw or "").strip()[:2000]
    if not val:
        if allow_empty:
            return ""
        raise HTTPException(422, f"{field_name} is required")
    parsed = urlparse(val)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(400, f"{field_name} must use http:// or https://")
    if not parsed.hostname or parsed.username or parsed.password:
        raise HTTPException(400, f"{field_name} must be a valid public http(s) URL")
    try:
        _ = parsed.port
    except ValueError as exc:
        raise HTTPException(400, f"{field_name} has an invalid port") from exc
    return val


def _normalize_domain(hostname: str) -> str:
    host = hostname.strip().lower().rstrip(".")
    for prefix in ("www.", "m.", "mobile."):
        if host.startswith(prefix) and len(host) > len(prefix):
            host = host[len(prefix) :]
    return host


def classify_url(url: str) -> dict[str, str]:
    """Deterministically classify source_type, domain, author handle, and fallback title."""
    parsed = urlparse(url)
    raw_host = (parsed.hostname or "").strip().lower().rstrip(".")
    domain = _normalize_domain(raw_host)
    path = parsed.path or ""
    segments = [seg for seg in path.split("/") if seg]
    path_lower = path.lower()

    source_type: SourceType = "article"
    author = ""
    fallback_title = domain or url

    if domain in ("x.com", "twitter.com") or domain.endswith(".x.com") or domain.endswith(".twitter.com"):
        source_type = "x"
        domain = "x.com"
        if segments and segments[0].lower() not in _X_RESERVED_PATHS:
            handle = segments[0].lstrip("@")
            if re.fullmatch(r"[A-Za-z0-9_]{1,30}", handle):
                author = f"@{handle}"
        if author and len(segments) >= 3 and segments[1].lower() == "status":
            fallback_title = f"Post by {author}"
        elif author:
            fallback_title = f"{author} on X"
        else:
            fallback_title = "X Post"
    elif domain in ("github.com", "gist.github.com"):
        source_type = "github"
        if len(segments) >= 2 and domain == "github.com":
            author = segments[0]
            fallback_title = f"{segments[0]}/{segments[1]}"
        elif segments:
            author = segments[0]
            fallback_title = f"GitHub · {segments[0]}"
        else:
            fallback_title = "GitHub Repository"
    elif (
        domain in _PAPER_DOMAINS
        or path_lower.endswith(".pdf")
        or (domain == "huggingface.co" and segments and segments[0].lower() == "papers")
    ):
        source_type = "paper"
        if domain == "arxiv.org" and len(segments) >= 2:
            paper_id = segments[-1].removesuffix(".pdf")
            fallback_title = f"arXiv:{paper_id}"
        elif segments:
            slug = segments[-1].removesuffix(".pdf").replace("-", " ").replace("_", " ").strip()
            fallback_title = slug.title()[:160] if slug else f"Paper · {domain}"
        else:
            fallback_title = f"Paper · {domain}"
    elif domain in _VIDEO_DOMAINS:
        source_type = "video"
        fallback_title = f"Video · {domain}"
    elif domain in _TOOL_DOMAINS or domain == "huggingface.co":
        source_type = "tool"
        if segments:
            fallback_title = f"{domain}/{'/'.join(segments[:2])}"
        else:
            fallback_title = domain
    else:
        source_type = "article"
        if segments:
            last = segments[-1]
            last = re.sub(r"\.(html?|php|aspx?)$", "", last, flags=re.IGNORECASE)
            humanized = re.sub(r"[-_]+", " ", last).strip()
            if humanized and len(humanized) >= 3 and not humanized.isdigit():
                fallback_title = f"{humanized[:140]} — {domain}"
            else:
                fallback_title = domain

    return {
        "source_type": source_type,
        "domain": domain,
        "author": author,
        "title": fallback_title[:240],
    }


# ---------------------------------------------------------------------------
# SSRF Protection & Safe Outbound Fetch
# ---------------------------------------------------------------------------


def _is_blocked_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        if _is_blocked_ip(ip.ipv4_mapped):
            return True
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or not ip.is_global
    )


def _assert_safe_public_url(url: str) -> tuple[str, bool]:
    """Validate URL scheme and reject loopback/private/link-local/reserved IPs.

    Raises HTTPException(400) for invalid schemes or blocked/private targets.
    Returns (validated_url, resolvable) where resolvable=False indicates a DNS lookup
    failure (e.g. offline environment) rather than a blocked private address.
    """
    validated = validate_http_url(url, field_name="URL")
    parsed = urlparse(validated)
    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise HTTPException(400, "URL must include a hostname")

    # Block obvious local hostnames without even touching DNS
    if (
        hostname == "localhost"
        or hostname.endswith(".localhost")
        or hostname.endswith(".local")
        or hostname.endswith(".internal")
        or hostname == "0.0.0.0"
    ):
        raise HTTPException(400, "URL targets a blocked or private network address")

    # Check IP literal directly first
    try:
        literal_ip = ipaddress.ip_address(hostname)
    except ValueError:
        literal_ip = None

    if literal_ip is not None:
        if _is_blocked_ip(literal_ip):
            raise HTTPException(400, "URL targets a blocked or private network address")
        return validated, True

    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        addrinfos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except OSError:
        # Offline / unresolvable external host: allow caller to degrade gracefully
        return validated, False

    if not addrinfos:
        return validated, False

    for info in addrinfos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        ip_str = sockaddr[0]
        try:
            resolved_ip = ipaddress.ip_address(ip_str)
        except ValueError:
            raise HTTPException(400, "URL resolved to an invalid IP address")
        if _is_blocked_ip(resolved_ip):
            raise HTTPException(400, "URL targets a blocked or private network address")

    return validated, True


def _safe_http_get(url: str, *, accept: str = "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5") -> tuple[str, int, str, bytes]:
    """Perform a bounded, SSRF-checked GET request with manual redirect validation."""
    current_url = url
    headers = {
        "User-Agent": _UNFURL_USER_AGENT,
        "Accept": accept,
    }
    with httpx.Client(timeout=_UNFURL_TIMEOUT, follow_redirects=False) as client:
        for _ in range(_UNFURL_MAX_REDIRECTS + 1):
            checked_url, resolvable = _assert_safe_public_url(current_url)
            if not resolvable:
                raise httpx.ConnectError(f"Could not resolve host for {checked_url}")
            with client.stream("GET", checked_url, headers=headers) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get("location", "").strip()
                    if not location:
                        return str(resp.url), resp.status_code, resp.headers.get("content-type", ""), b""
                    current_url = urljoin(checked_url, location)
                    continue
                buf = bytearray()
                for chunk in resp.iter_bytes():
                    if not chunk:
                        continue
                    remaining = _UNFURL_MAX_BYTES - len(buf)
                    if remaining <= 0:
                        break
                    buf.extend(chunk[:remaining])
                    if len(buf) >= _UNFURL_MAX_BYTES:
                        break
                return (
                    str(resp.url),
                    int(resp.status_code),
                    resp.headers.get("content-type", ""),
                    bytes(buf),
                )
    raise httpx.TooManyRedirects("Too many redirects")


# ---------------------------------------------------------------------------
# Stdlib HTML & Plain-Text Parsers (Zero heavy deps, never inject raw HTML)
# ---------------------------------------------------------------------------


class _MetadataHTMLParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._in_title = False
        self._title_parts: list[str] = []
        self.meta: dict[str, str] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_l = tag.lower()
        if tag_l == "title":
            self._in_title = True
            return
        if tag_l == "meta":
            attr_map = {k.lower(): (v or "").strip() for k, v in attrs if k}
            key = (attr_map.get("property") or attr_map.get("name") or "").lower()
            content = attr_map.get("content", "").strip()
            if key and content and key not in self.meta:
                self.meta[key] = content

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._in_title and len(self._title_parts) < 20:
            self._title_parts.append(data)

    @property
    def title_text(self) -> str:
        return " ".join("".join(self._title_parts).split()).strip()


class _PlainTextExtractor(HTMLParser):
    """Strip all HTML tags into clean plain text (used for X.com oEmbed snippets)."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_l = tag.lower()
        if tag_l in ("script", "style"):
            self._skip_depth += 1
        elif tag_l == "br":
            self._parts.append("\n")
        elif tag_l in ("p", "div", "blockquote", "li"):
            if self._parts and not self._parts[-1].endswith("\n"):
                self._parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        tag_l = tag.lower()
        if tag_l in ("script", "style") and self._skip_depth > 0:
            self._skip_depth -= 1
        elif tag_l in ("p", "div", "blockquote", "li"):
            if self._parts and not self._parts[-1].endswith("\n"):
                self._parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._parts.append(data)

    def get_text(self) -> str:
        raw = html_lib.unescape("".join(self._parts))
        lines = [" ".join(line.split()) for line in raw.splitlines()]
        cleaned = "\n".join(line for line in lines if line)
        return cleaned.strip()


def _parse_html_metadata(raw_bytes: bytes, base_url: str) -> dict[str, str]:
    try:
        text = raw_bytes.decode("utf-8", errors="replace")
    except Exception:
        return {}
    parser = _MetadataHTMLParser()
    try:
        parser.feed(text)
        parser.close()
    except Exception:
        pass
    title = (
        parser.meta.get("og:title")
        or parser.meta.get("twitter:title")
        or parser.title_text
        or ""
    )
    description = (
        parser.meta.get("og:description")
        or parser.meta.get("twitter:description")
        or parser.meta.get("description")
        or ""
    )
    author = (
        parser.meta.get("author")
        or parser.meta.get("article:author")
        or parser.meta.get("twitter:creator")
        or ""
    )
    thumb = parser.meta.get("og:image") or parser.meta.get("twitter:image") or ""
    if thumb:
        thumb = urljoin(base_url, thumb)
        parsed_thumb = urlparse(thumb)
        if parsed_thumb.scheme not in ("http", "https") or not parsed_thumb.hostname:
            thumb = ""
    return {
        "title": " ".join(title.split())[:240],
        "description": " ".join(description.split())[:1000],
        "author": " ".join(author.split())[:160],
        "thumbnail_url": thumb[:1000],
    }


def _strip_html_to_text(raw_html: str) -> str:
    parser = _PlainTextExtractor()
    try:
        parser.feed(raw_html or "")
        parser.close()
    except Exception:
        return ""
    return parser.get_text()


def _unfurl_x_oembed(url: str, base_info: dict[str, str]) -> dict[str, Any]:
    oembed_url = f"https://publish.twitter.com/oembed?url={quote(url, safe='')}&omit_script=true"
    try:
        _final_url, status_code, _ctype, body = _safe_http_get(
            oembed_url, accept="application/json"
        )
    except HTTPException:
        raise
    except Exception:
        return {
            **base_info,
            "description": "",
            "snapshot_text": "",
            "thumbnail_url": "",
            "unfurl_status": "fallback",
            "warning": "Could not reach X oEmbed; filled from URL.",
        }

    if status_code != 200 or not body:
        return {
            **base_info,
            "description": "",
            "snapshot_text": "",
            "thumbnail_url": "",
            "unfurl_status": "fallback",
            "warning": f"X oEmbed returned status {status_code}; filled from URL.",
        }

    try:
        payload = json.loads(body.decode("utf-8", errors="replace"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return {
            **base_info,
            "description": "",
            "snapshot_text": "",
            "thumbnail_url": "",
            "unfurl_status": "fallback",
            "warning": "Could not parse X oEmbed response; filled from URL.",
        }

    author_name = _clamp(str(payload.get("author_name") or ""), 120)
    author_url = str(payload.get("author_url") or "")
    handle = base_info["author"]
    if not handle and author_url:
        h_segs = [s for s in urlparse(author_url).path.split("/") if s]
        if h_segs and h_segs[0].lower() not in _X_RESERVED_PATHS:
            handle = f"@{h_segs[0].lstrip('@')}"

    if author_name and handle and handle.lower() not in author_name.lower():
        author_display = f"{author_name} ({handle})"
    else:
        author_display = author_name or handle

    plain_text = _strip_html_to_text(str(payload.get("html") or ""))
    # Extract the first paragraph as tweet body when oEmbed appends "— Author (@h) Date"
    lines = [ln.strip() for ln in plain_text.splitlines() if ln.strip()]
    tweet_body = ""
    if lines:
        body_lines = [ln for ln in lines if not ln.startswith("— ")]
        tweet_body = "\n".join(body_lines).strip() or lines[0]

    first_line = tweet_body.splitlines()[0].strip() if tweet_body else ""
    if first_line:
        short = first_line[:110].rstrip() + ("…" if len(first_line) > 110 else "")
        title = f"{handle}: {short}" if handle else short
    else:
        title = f"Post by {author_display}" if author_display else base_info["title"]

    return {
        "source_type": "x",
        "domain": "x.com",
        "author": author_display[:160],
        "title": title[:240],
        "description": tweet_body[:600],
        "snapshot_text": plain_text[:4000],
        "thumbnail_url": "",
        "unfurl_status": "ok",
        "warning": "",
    }


def unfurl_url(url: str) -> dict[str, Any]:
    """Classify and safely fetch metadata for a public http(s) URL."""
    validated_url, resolvable = _assert_safe_public_url(url)
    base = classify_url(validated_url)

    if base["source_type"] == "x":
        return _unfurl_x_oembed(validated_url, base)

    if not resolvable:
        return {
            **base,
            "description": "",
            "snapshot_text": "",
            "thumbnail_url": "",
            "unfurl_status": "fallback",
            "warning": "Host unreachable offline; filled from URL.",
        }

    try:
        final_url, status_code, content_type, body = _safe_http_get(validated_url)
    except HTTPException:
        raise
    except Exception:
        return {
            **base,
            "description": "",
            "snapshot_text": "",
            "thumbnail_url": "",
            "unfurl_status": "fallback",
            "warning": "Could not fetch page preview; filled from URL.",
        }

    if status_code >= 400 or not body:
        return {
            **base,
            "description": "",
            "snapshot_text": "",
            "thumbnail_url": "",
            "unfurl_status": "fallback",
            "warning": f"Remote page returned status {status_code}; filled from URL.",
        }

    ctype_l = (content_type or "").lower()
    is_html = "html" in ctype_l or body.lstrip()[:15].lower().startswith((b"<!doctype", b"<html", b"<head"))
    if not is_html:
        return {
            **base,
            "description": "",
            "snapshot_text": "",
            "thumbnail_url": "",
            "unfurl_status": "fallback",
            "warning": "",
        }

    meta = _parse_html_metadata(body, final_url)
    return {
        "source_type": base["source_type"],
        "domain": base["domain"],
        "author": meta["author"] or base["author"],
        "title": meta["title"] or base["title"],
        "description": meta["description"],
        "snapshot_text": meta["description"][:1000] if meta["description"] else "",
        "thumbnail_url": meta["thumbnail_url"],
        "unfurl_status": "ok",
        "warning": "",
    }


def unfurl_resource_url(url: str) -> dict[str, Any]:
    """SSRF-safe metadata unfurler used by /api/resources/unfurl and quick-capture."""
    return unfurl_url(url)


# ---------------------------------------------------------------------------
# Serialization & Queries
# ---------------------------------------------------------------------------


def _serialize_category(row: sqlite3.Row | dict[str, Any], item_count: int = 0) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "name": row["name"],
        "color": row["color"],
        "sort_order": int(row["sort_order"]),
        "item_count": int(item_count),
        "created_at": row["created_at"],
    }


def _serialize_resource(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "url": row["url"],
        "title": row["title"],
        "source_type": row["source_type"],
        "author": row["author"],
        "domain": row["domain"],
        "thumbnail_url": row["thumbnail_url"],
        "category_id": int(row["category_id"]) if row["category_id"] is not None else None,
        "category_name": row["category_name"] if "category_name" in row.keys() and row["category_name"] else "General",
        "category_color": row["category_color"] if "category_color" in row.keys() and row["category_color"] else "stone",
        "tags": _safe_json_list(row["tags_json"]),
        "status": row["status"],
        "note": row["note"],
        "snapshot_text": row["snapshot_text"],
        "promoted_targets": _safe_json_list(row["promoted_targets_json"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _fetch_resource_row(conn: sqlite3.Connection, resource_id: int) -> sqlite3.Row:
    row = conn.execute(
        """SELECT r.*,
                  coalesce(c.name, 'General') AS category_name,
                  coalesce(c.color, 'stone') AS category_color
           FROM resource_item r
           LEFT JOIN resource_category c ON c.id = r.category_id
           WHERE r.id = ?""",
        (resource_id,),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Resource not found")
    return row


def _resolve_category_id(
    conn: sqlite3.Connection,
    category_id: int | None = None,
    category_name: str | None = None,
) -> int:
    if category_id is not None:
        row = conn.execute("SELECT id FROM resource_category WHERE id=?", (category_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Category not found")
        return int(row["id"])
    if category_name and category_name.strip():
        row = conn.execute(
            "SELECT id FROM resource_category WHERE name = ? COLLATE NOCASE",
            (category_name.strip(),),
        ).fetchone()
        if row:
            return int(row["id"])
        raise HTTPException(404, "Category not found")
    return _ensure_general_category(conn)


def search_resource_rows(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Return searchable resource rows for Global Search (/api/search)."""
    results: list[dict[str, Any]] = []
    for r in conn.execute(
        """SELECT r.id, r.url, r.title, r.source_type, r.author, r.domain,
                  r.tags_json, r.status, r.note, r.snapshot_text,
                  coalesce(c.name, 'General') AS category_name
           FROM resource_item r
           LEFT JOIN resource_category c ON c.id = r.category_id
           ORDER BY r.updated_at DESC, r.id DESC"""
    ):
        tags = _safe_json_list(r["tags_json"])
        results.append(
            {
                "id": int(r["id"]),
                "url": r["url"],
                "title": r["title"],
                "source_type": r["source_type"],
                "author": r["author"],
                "domain": r["domain"],
                "tags_text": " ".join(str(t) for t in tags),
                "category_name": r["category_name"],
                "status": r["status"],
                "note": r["note"],
                "snapshot_text": r["snapshot_text"],
            }
        )
    return results


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------


class UnfurlInput(BaseModel):
    url: str = Field(min_length=1, max_length=2000)


class ResourceCreateInput(BaseModel):
    url: str = Field(min_length=1, max_length=2000)
    title: str = Field(default="", max_length=240)
    source_type: SourceType | None = None
    author: str = Field(default="", max_length=160)
    domain: str = Field(default="", max_length=200)
    thumbnail_url: str = Field(default="", max_length=1000)
    category_id: int | None = None
    category_name: str | None = Field(default=None, max_length=80)
    tags: list[str] = Field(default_factory=list, max_length=20)
    status: ResourceStatus = "inbox"
    note: str = Field(default="", max_length=4000)
    snapshot_text: str = Field(default="", max_length=50000)


class ResourcePatchInput(BaseModel):
    url: str | None = Field(default=None, min_length=1, max_length=2000)
    title: str | None = Field(default=None, max_length=240)
    source_type: SourceType | None = None
    author: str | None = Field(default=None, max_length=160)
    thumbnail_url: str | None = Field(default=None, max_length=1000)
    category_id: int | None = None
    category_name: str | None = Field(default=None, max_length=80)
    tags: list[str] | None = Field(default=None, max_length=20)
    status: ResourceStatus | None = None
    note: str | None = Field(default=None, max_length=4000)
    snapshot_text: str | None = Field(default=None, max_length=50000)


class CategoryCreateInput(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    color: PaletteToken = "sage"
    sort_order: int | None = Field(default=None, ge=0, le=1000)


class CategoryPatchInput(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    color: PaletteToken | None = None
    sort_order: int | None = Field(default=None, ge=0, le=1000)


class PromoteLearningInput(BaseModel):
    path_id: int = Field(ge=1)
    kind: Literal["Video", "Book", "Article", "Project", "Other"] | None = None
    estimate: int | None = Field(default=None, ge=5, le=10000)
    optional: bool = False


class PromoteLabInput(BaseModel):
    kind: Literal["idea", "experiment", "direction", "decision"] = "idea"


class PromoteSparkInput(BaseModel):
    spark_type: Literal["Idea", "Quote", "Curiosity"] | None = None


# ---------------------------------------------------------------------------
# API Endpoints
# ---------------------------------------------------------------------------


@router.post("/unfurl")
def api_unfurl_resource(payload: UnfurlInput):
    return unfurl_resource_url(payload.url)


def _normalize_flexible_tags(raw_tags: Any) -> list[str]:
    if raw_tags is None:
        return []
    parts: list[str] = []
    if isinstance(raw_tags, str):
        parts.extend(raw_tags.split(","))
    elif isinstance(raw_tags, (list, tuple)):
        for item in raw_tags:
            if item is None:
                continue
            parts.extend(str(item).split(","))
    else:
        parts.extend(str(raw_tags).split(","))
    return _clean_tags(parts)


def _extract_candidate_url(raw_value: Any) -> str:
    raw = str(raw_value or "").strip()
    if not raw:
        return ""
    # iOS Share Sheet occasionally wraps a shared link with surrounding caption text
    if any(ch.isspace() for ch in raw):
        match = re.search(r"https?://\S+", raw)
        if match:
            return match.group(0).rstrip(".,;)>]\"'")
    return raw


async def _parse_quick_capture_request(request: Request) -> dict[str, Any]:
    content_type = (request.headers.get("content-type") or "").lower()
    if "application/x-www-form-urlencoded" in content_type or "multipart/form-data" in content_type:
        form = await request.form()
        data: dict[str, Any] = {}
        for key in (
            "url",
            "title",
            "quote",
            "snapshot_text",
            "note",
            "category_name",
            "category",
            "category_id",
            "author",
            "status",
        ):
            val = form.get(key)
            if isinstance(val, str):
                data[key] = val
        tag_values = [v for v in form.getlist("tags") if isinstance(v, str)]
        if tag_values:
            data["tags"] = tag_values
        return data

    raw_body = await request.body()
    if not raw_body or not raw_body.strip():
        return dict(request.query_params)

    text_body = raw_body.decode("utf-8", errors="replace").strip()
    try:
        parsed = json.loads(text_body)
        if not isinstance(parsed, dict):
            raise HTTPException(400, "Quick-capture payload must be a JSON object")
        return parsed
    except json.JSONDecodeError:
        if "application/json" in content_type:
            raise HTTPException(400, "Invalid JSON payload") from None
        qs = parse_qs(text_body, keep_blank_values=True)
        if qs:
            return {
                k: (v if k == "tags" and len(v) > 1 else v[0])
                for k, v in qs.items()
                if v
            }
        raise HTTPException(400, "Unsupported quick-capture payload") from None


def _resolve_quick_capture_category_id(
    conn: sqlite3.Connection,
    category_id: int | None = None,
    category_name: str | None = None,
) -> int:
    if category_id is not None:
        row = conn.execute(
            "SELECT id FROM resource_category WHERE id=?", (category_id,)
        ).fetchone()
        if row:
            return int(row["id"])
    if category_name and category_name.strip():
        row = conn.execute(
            "SELECT id FROM resource_category WHERE name = ? COLLATE NOCASE",
            (category_name.strip(),),
        ).fetchone()
        if row:
            return int(row["id"])
    return _ensure_general_category(conn)


@router.post("/quick-capture")
async def quick_capture_resource(request: Request):
    """1-tap iOS Share Sheet / Apple Shortcuts capture endpoint (JSON or form-encoded)."""
    data = await _parse_quick_capture_request(request)

    candidate_url = _extract_candidate_url(data.get("url"))
    clean_url = validate_http_url(candidate_url, field_name="URL")
    classified = classify_url(clean_url)

    provided_title = _clamp(str(data.get("title") or ""), 240)
    provided_quote = _clamp(str(data.get("quote") or ""), 50000)
    provided_snapshot = _clamp(str(data.get("snapshot_text") or ""), 50000) or provided_quote
    provided_note = _clamp(str(data.get("note") or ""), 4000)
    provided_author = _clamp(str(data.get("author") or ""), 160)
    raw_cat_name = str(data.get("category_name") or data.get("category") or "").strip()[:80]
    raw_cat_id = data.get("category_id")
    cat_id_opt: int | None = None
    if raw_cat_id is not None and str(raw_cat_id).strip().isdigit():
        cat_id_opt = int(str(raw_cat_id).strip())
    tags = _normalize_flexible_tags(data.get("tags"))

    raw_status = str(data.get("status") or "inbox").strip().lower()
    status_val: str = raw_status if raw_status in VALID_STATUSES else "inbox"

    # Auto-unfurl via SSRF-safe unfurler when title is blank or an X.com link is shared;
    # always degrade gracefully if offline or blocked so 1-tap mobile capture never fails.
    unfurled: dict[str, Any] | None = None
    if not provided_title or classified["source_type"] == "x":
        try:
            unfurled = unfurl_resource_url(clean_url)
        except Exception:
            unfurled = None

    source_type = (
        str(unfurled.get("source_type"))
        if unfurled and unfurled.get("source_type") in VALID_SOURCE_TYPES
        else classified["source_type"]
    )
    domain = _clamp(
        str((unfurled and unfurled.get("domain")) or classified["domain"]), 200
    ) or classified["domain"]
    author = (
        provided_author
        or _clamp(str((unfurled and unfurled.get("author")) or ""), 160)
        or classified["author"]
    )

    unfurled_title = _clamp(str((unfurled and unfurled.get("title")) or ""), 240)
    if provided_title and not (
        source_type == "x" and provided_title.lower() in {"x", "twitter", "x.com", "twitter.com"}
    ):
        title = provided_title
    else:
        title = unfurled_title or provided_title or classified["title"]

    snapshot_text = provided_snapshot or _clamp(
        str((unfurled and unfurled.get("snapshot_text")) or ""), 50000
    )
    try:
        thumbnail_url = validate_http_url(
            str((unfurled and unfurled.get("thumbnail_url")) or ""),
            field_name="Thumbnail URL",
            allow_empty=True,
        )
    except (HTTPException, ValueError):
        # Untrusted metadata must never prevent the shared URL from being saved.
        thumbnail_url = ""

    now = life.utcnow()
    deduplicated = False

    with life.db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute(
            "SELECT * FROM resource_item WHERE url = ? ORDER BY id DESC LIMIT 1",
            (clean_url,),
        ).fetchone()

        if existing:
            deduplicated = True
            resource_id = int(existing["id"])
            merged_tags = _clean_tags(_safe_json_list(existing["tags_json"]) + tags)
            existing_note = existing["note"] or ""
            if provided_note and provided_note not in existing_note:
                merged_note = _clamp(
                    f"{existing_note}\n\n{provided_note}".strip() if existing_note else provided_note,
                    4000,
                )
            else:
                merged_note = existing_note

            merged_snapshot = existing["snapshot_text"] or snapshot_text
            merged_author = existing["author"] or author
            merged_thumb = existing["thumbnail_url"] or thumbnail_url
            merged_cat_id = (
                _resolve_quick_capture_category_id(
                    conn, category_id=cat_id_opt, category_name=raw_cat_name
                )
                if (cat_id_opt is not None or raw_cat_name)
                else existing["category_id"]
            )
            conn.execute(
                """UPDATE resource_item
                   SET author=?, thumbnail_url=?, category_id=?, tags_json=?,
                       note=?, snapshot_text=?, updated_at=?
                   WHERE id=?""",
                (
                    merged_author,
                    merged_thumb,
                    merged_cat_id,
                    json.dumps(merged_tags),
                    merged_note,
                    merged_snapshot,
                    now,
                    resource_id,
                ),
            )
        else:
            category_id = _resolve_quick_capture_category_id(
                conn, category_id=cat_id_opt, category_name=raw_cat_name
            )
            resource_id = int(
                conn.execute(
                    """INSERT INTO resource_item(
                           url, title, source_type, author, domain, thumbnail_url,
                           category_id, tags_json, status, note, snapshot_text,
                           promoted_targets_json, created_at, updated_at
                       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        clean_url,
                        title,
                        source_type,
                        author,
                        domain,
                        thumbnail_url,
                        category_id,
                        json.dumps(tags),
                        status_val,
                        provided_note,
                        snapshot_text,
                        "[]",
                        now,
                        now,
                    ),
                ).lastrowid
            )

        row = _fetch_resource_row(conn, resource_id)

    serialized = _serialize_resource(row)
    return {
        "id": serialized["id"],
        "title": serialized["title"],
        "url": serialized["url"],
        "category_name": serialized["category_name"],
        "source_type": serialized["source_type"],
        "status": serialized["status"],
        "author": serialized["author"],
        "note": serialized["note"],
        "snapshot_text": serialized["snapshot_text"],
        "tags": serialized["tags"],
        "deduplicated": deduplicated,
        "message": "Saved to Personal OS Resources",
    }


@router.get("")
def list_resources(
    status: Literal["inbox", "reference", "archived", "all"] = Query(default="all"),
    category: str | None = Query(default=None, max_length=80),
    source_type: str | None = Query(default=None, max_length=32),
    q: str | None = Query(default=None, max_length=200),
):
    with life.db() as conn:
        # Global counts per status
        count_rows = conn.execute(
            "SELECT status, count(*) AS cnt FROM resource_item GROUP BY status"
        ).fetchall()
        counts = {"inbox": 0, "reference": 0, "archived": 0, "all": 0}
        for cr in count_rows:
            st = cr["status"]
            cnt = int(cr["cnt"])
            if st in counts:
                counts[st] = cnt
            counts["all"] += cnt

        # Categories with per-category counts
        cat_count_map: dict[int, int] = {}
        for cr in conn.execute(
            "SELECT category_id, count(*) AS cnt FROM resource_item WHERE category_id IS NOT NULL GROUP BY category_id"
        ):
            cat_count_map[int(cr["category_id"])] = int(cr["cnt"])

        categories = [
            _serialize_category(r, cat_count_map.get(int(r["id"]), 0))
            for r in conn.execute(
                "SELECT * FROM resource_category ORDER BY sort_order ASC, id ASC"
            )
        ]

        clauses: list[str] = ["1=1"]
        params: list[Any] = []

        if status != "all":
            clauses.append("r.status = ?")
            params.append(status)

        if category and category.strip() and category.strip().lower() != "all":
            cat_val = category.strip()
            if cat_val.isdigit():
                clauses.append("r.category_id = ?")
                params.append(int(cat_val))
            else:
                clauses.append("c.name = ? COLLATE NOCASE")
                params.append(cat_val)

        if source_type and source_type.strip() and source_type.strip().lower() != "all":
            st_val = source_type.strip().lower()
            if st_val in VALID_SOURCE_TYPES:
                clauses.append("r.source_type = ?")
                params.append(st_val)

        sql = f"""
            SELECT r.*,
                   coalesce(c.name, 'General') AS category_name,
                   coalesce(c.color, 'stone') AS category_color
            FROM resource_item r
            LEFT JOIN resource_category c ON c.id = r.category_id
            WHERE {' AND '.join(clauses)}
            ORDER BY r.updated_at DESC, r.id DESC
        """
        rows = conn.execute(sql, tuple(params)).fetchall()
        items = [_serialize_resource(r) for r in rows]

        if q and q.strip():
            tokens = [tok for tok in q.strip().lower().split() if tok]
            filtered: list[dict[str, Any]] = []
            for item in items:
                haystack = " ".join(
                    [
                        item["title"],
                        item["url"],
                        item["author"],
                        item["domain"],
                        item["category_name"],
                        item["note"],
                        item["snapshot_text"],
                        " ".join(str(t) for t in item["tags"]),
                    ]
                ).lower()
                if all(tok in haystack for tok in tokens):
                    filtered.append(item)
            items = filtered

    return {
        "items": items,
        "categories": categories,
        "counts": counts,
    }


@router.post("")
def create_resource(payload: ResourceCreateInput):
    clean_url = validate_http_url(payload.url, field_name="URL")
    classified = classify_url(clean_url)
    title = _clamp(payload.title, 240) or classified["title"]
    source_type = payload.source_type or classified["source_type"]
    author = _clamp(payload.author, 160) or classified["author"]
    domain = _clamp(payload.domain, 200) or classified["domain"]
    thumbnail_url = validate_http_url(
        payload.thumbnail_url, field_name="Thumbnail URL", allow_empty=True
    )
    tags = _clean_tags(payload.tags)
    note = _clamp(payload.note, 4000)
    snapshot_text = _clamp(payload.snapshot_text, 50000)
    now = life.utcnow()

    with life.db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        category_id = _resolve_category_id(
            conn, category_id=payload.category_id, category_name=payload.category_name
        )
        new_id = int(
            conn.execute(
                """INSERT INTO resource_item(
                       url, title, source_type, author, domain, thumbnail_url,
                       category_id, tags_json, status, note, snapshot_text,
                       promoted_targets_json, created_at, updated_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    clean_url,
                    title,
                    source_type,
                    author,
                    domain,
                    thumbnail_url,
                    category_id,
                    json.dumps(tags),
                    payload.status,
                    note,
                    snapshot_text,
                    "[]",
                    now,
                    now,
                ),
            ).lastrowid
        )
        row = _fetch_resource_row(conn, new_id)
    return _serialize_resource(row)


@router.get("/categories")
def list_categories():
    with life.db() as conn:
        cat_count_map: dict[int, int] = {}
        for cr in conn.execute(
            "SELECT category_id, count(*) AS cnt FROM resource_item WHERE category_id IS NOT NULL GROUP BY category_id"
        ):
            cat_count_map[int(cr["category_id"])] = int(cr["cnt"])
        return [
            _serialize_category(r, cat_count_map.get(int(r["id"]), 0))
            for r in conn.execute(
                "SELECT * FROM resource_category ORDER BY sort_order ASC, id ASC"
            )
        ]


@router.post("/categories")
def create_category(payload: CategoryCreateInput):
    name = " ".join(payload.name.strip().split())[:80]
    if not name:
        raise HTTPException(422, "Category name is required")
    now = life.utcnow()
    with life.db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if conn.execute(
            "SELECT 1 FROM resource_category WHERE name = ? COLLATE NOCASE", (name,)
        ).fetchone():
            raise HTTPException(409, f"Category '{name}' already exists")
        sort_order = (
            payload.sort_order
            if payload.sort_order is not None
            else int(
                conn.execute(
                    "SELECT coalesce(max(sort_order), -1) + 1 FROM resource_category"
                ).fetchone()[0]
            )
        )
        cid = int(
            conn.execute(
                "INSERT INTO resource_category(name, color, sort_order, created_at) VALUES(?,?,?,?)",
                (name, payload.color, sort_order, now),
            ).lastrowid
        )
        row = conn.execute("SELECT * FROM resource_category WHERE id=?", (cid,)).fetchone()
    return _serialize_category(row, 0)


@router.patch("/categories/{category_id}")
def update_category(category_id: int, payload: CategoryPatchInput):
    with life.db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute(
            "SELECT * FROM resource_category WHERE id=?", (category_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(404, "Category not found")

        new_name = existing["name"]
        if payload.name is not None:
            cleaned = " ".join(payload.name.strip().split())[:80]
            if not cleaned:
                raise HTTPException(422, "Category name cannot be blank")
            if existing["name"].lower() == "general" and cleaned.lower() != "general":
                raise HTTPException(400, "The default General category cannot be renamed")
            dup = conn.execute(
                "SELECT id FROM resource_category WHERE name = ? COLLATE NOCASE AND id != ?",
                (cleaned, category_id),
            ).fetchone()
            if dup:
                raise HTTPException(409, f"Category '{cleaned}' already exists")
            new_name = cleaned

        new_color = payload.color if payload.color is not None else existing["color"]
        new_order = (
            payload.sort_order if payload.sort_order is not None else int(existing["sort_order"])
        )
        conn.execute(
            "UPDATE resource_category SET name=?, color=?, sort_order=? WHERE id=?",
            (new_name, new_color, new_order, category_id),
        )
        cnt = int(
            conn.execute(
                "SELECT count(*) FROM resource_item WHERE category_id=?", (category_id,)
            ).fetchone()[0]
        )
        row = conn.execute("SELECT * FROM resource_category WHERE id=?", (category_id,)).fetchone()
    return _serialize_category(row, cnt)


@router.delete("/categories/{category_id}")
def delete_category(category_id: int):
    with life.db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute(
            "SELECT * FROM resource_category WHERE id=?", (category_id,)
        ).fetchone()
        if not existing:
            raise HTTPException(404, "Category not found")
        if existing["name"].lower() == "general":
            raise HTTPException(400, "Cannot delete the default General category")

        general_id = _ensure_general_category(conn)
        reassigned = conn.execute(
            "UPDATE resource_item SET category_id=?, updated_at=? WHERE category_id=?",
            (general_id, life.utcnow(), category_id),
        ).rowcount
        conn.execute("DELETE FROM resource_category WHERE id=?", (category_id,))
    return {
        "ok": True,
        "reassigned_to_category_id": general_id,
        "reassigned_count": int(reassigned),
    }


@router.get("/{resource_id}")
def get_resource(resource_id: int):
    with life.db() as conn:
        row = _fetch_resource_row(conn, resource_id)
    return _serialize_resource(row)


@router.patch("/{resource_id}")
def update_resource(resource_id: int, payload: ResourcePatchInput):
    with life.db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = _fetch_resource_row(conn, resource_id)

        new_url = existing["url"]
        new_domain = existing["domain"]
        new_source_type = existing["source_type"]
        if payload.url is not None:
            new_url = validate_http_url(payload.url, field_name="URL")
            classified = classify_url(new_url)
            new_domain = classified["domain"]
            if payload.source_type is None:
                new_source_type = classified["source_type"]

        if payload.source_type is not None:
            new_source_type = payload.source_type

        new_title = existing["title"]
        if payload.title is not None:
            cleaned_title = _clamp(payload.title, 240)
            if not cleaned_title:
                raise HTTPException(422, "Title cannot be blank")
            new_title = cleaned_title

        new_author = (
            _clamp(payload.author, 160) if payload.author is not None else existing["author"]
        )
        new_thumb = (
            validate_http_url(payload.thumbnail_url, field_name="Thumbnail URL", allow_empty=True)
            if payload.thumbnail_url is not None
            else existing["thumbnail_url"]
        )
        new_cat_id = existing["category_id"]
        if payload.category_id is not None or payload.category_name is not None:
            new_cat_id = _resolve_category_id(
                conn, category_id=payload.category_id, category_name=payload.category_name
            )
        new_tags_json = (
            json.dumps(_clean_tags(payload.tags))
            if payload.tags is not None
            else existing["tags_json"]
        )
        new_status = payload.status if payload.status is not None else existing["status"]
        new_note = _clamp(payload.note, 4000) if payload.note is not None else existing["note"]
        new_snapshot = (
            _clamp(payload.snapshot_text, 50000)
            if payload.snapshot_text is not None
            else existing["snapshot_text"]
        )
        now = life.utcnow()

        conn.execute(
            """UPDATE resource_item
               SET url=?, title=?, source_type=?, author=?, domain=?, thumbnail_url=?,
                   category_id=?, tags_json=?, status=?, note=?, snapshot_text=?, updated_at=?
               WHERE id=?""",
            (
                new_url,
                new_title,
                new_source_type,
                new_author,
                new_domain,
                new_thumb,
                new_cat_id,
                new_tags_json,
                new_status,
                new_note,
                new_snapshot,
                now,
                resource_id,
            ),
        )
        row = _fetch_resource_row(conn, resource_id)
    return _serialize_resource(row)


@router.delete("/{resource_id}")
def delete_resource(resource_id: int):
    with life.db() as conn:
        deleted = conn.execute("DELETE FROM resource_item WHERE id=?", (resource_id,)).rowcount
        if not deleted:
            raise HTTPException(404, "Resource not found")
    return {"ok": True}


# ---------------------------------------------------------------------------
# 1-Click Promote Endpoints
# ---------------------------------------------------------------------------


def _map_source_type_to_learning_kind(source_type: str) -> str:
    return {
        "video": "Video",
        "github": "Project",
        "tool": "Project",
        "article": "Article",
        "x": "Article",
        "paper": "Article",
    }.get(source_type, "Other")


@router.post("/{resource_id}/promote/learning")
def promote_to_learning(resource_id: int, payload: PromoteLearningInput):
    with life.db() as conn:
        res_row = _fetch_resource_row(conn, resource_id)
        resource_data = _serialize_resource(res_row)

    kind = payload.kind or _map_source_type_to_learning_kind(resource_data["source_type"])
    estimate = payload.estimate or (45 if kind == "Video" else 30)
    note_parts = []
    if resource_data["note"]:
        note_parts.append(resource_data["note"])
    if resource_data["author"]:
        note_parts.append(f"Author: {resource_data['author']}")
    if resource_data["snapshot_text"]:
        excerpt = resource_data["snapshot_text"][:2000]
        note_parts.append(f"Saved snapshot:\n{excerpt}")
    combined_notes = "\n\n".join(note_parts)[:8000]

    with continuous_learning.db() as lconn:
        lconn.execute("BEGIN IMMEDIATE")
        continuous_learning.require_path(lconn, payload.path_id)
        path_row = lconn.execute(
            "SELECT title FROM learning_path WHERE id=?", (payload.path_id,)
        ).fetchone()
        path_title = path_row["title"] if path_row else "Learning Path"
        pos = int(
            lconn.execute(
                "SELECT coalesce(max(position), -1) + 1 FROM task WHERE path_id=?",
                (payload.path_id,),
            ).fetchone()[0]
        )
        task_id = int(
            lconn.execute(
                """INSERT INTO task(path_id, title, url, kind, estimate, position, optional, notes)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (
                    payload.path_id,
                    _clamp(resource_data["title"], 200) or "Saved Resource",
                    resource_data["url"],
                    kind,
                    estimate,
                    pos,
                    int(payload.optional),
                    combined_notes,
                ),
            ).lastrowid
        )

    now = life.utcnow()
    promo_record = {
        "target": "learning",
        "target_id": task_id,
        "path_id": payload.path_id,
        "label": path_title,
        "created_at": now,
    }
    with life.db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _fetch_resource_row(conn, resource_id)
        promoted = _safe_json_list(row["promoted_targets_json"])
        promoted.append(promo_record)
        conn.execute(
            "UPDATE resource_item SET promoted_targets_json=?, updated_at=? WHERE id=?",
            (json.dumps(promoted), now, resource_id),
        )
        updated_row = _fetch_resource_row(conn, resource_id)

    return {
        "resource": _serialize_resource(updated_row),
        "promoted": {
            "target": "learning",
            "id": task_id,
            "path_id": payload.path_id,
            "path_title": path_title,
            "kind": kind,
        },
    }


@router.post("/{resource_id}/promote/lab")
def promote_to_lab(resource_id: int, payload: PromoteLabInput | None = None):
    body = payload or PromoteLabInput()
    now = life.utcnow()
    with life.db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _fetch_resource_row(conn, resource_id)
        res = _serialize_resource(row)

        summary_src = (
            res["note"]
            or (res["snapshot_text"].splitlines()[0] if res["snapshot_text"] else "")
            or f"Saved from {res['domain']}"
        )
        notes_parts = [f"Source: {res['url']}"]
        if res["author"]:
            notes_parts.append(f"Author: {res['author']}")
        if res["note"]:
            notes_parts.append(f"Why saved:\n{res['note']}")
        if res["snapshot_text"]:
            notes_parts.append(f"Snapshot:\n{res['snapshot_text']}")
        notes_blob = "\n\n".join(notes_parts)

        lab_id = int(
            conn.execute(
                """INSERT INTO studio_lab_item(
                       kind, title, summary, domain, status, next_step, target_date,
                       decision_date, review_after_days, review_notes, milestones, options,
                       criteria, chosen_option_id, confidence, verdict, pre_mortem, notes,
                       source_highlight_id, created_at, updated_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    body.kind,
                    _clamp(res["title"], 200) or "Saved Resource",
                    _clamp(summary_src, 1500),
                    _clamp(res["category_name"], 80) or "General",
                    "active",
                    "Review saved resource and define first concrete step",
                    "",
                    "",
                    None,
                    "",
                    "[]",
                    "[]",
                    "[]",
                    "",
                    "medium",
                    "",
                    "",
                    _clamp(notes_blob, 3000),
                    None,
                    now,
                    now,
                ),
            ).lastrowid
        )
        promoted = _safe_json_list(row["promoted_targets_json"])
        promoted.append(
            {
                "target": "lab",
                "target_id": lab_id,
                "label": f"Lab ({body.kind.capitalize()})",
                "created_at": now,
            }
        )
        conn.execute(
            "UPDATE resource_item SET promoted_targets_json=?, updated_at=? WHERE id=?",
            (json.dumps(promoted), now, resource_id),
        )
        updated_row = _fetch_resource_row(conn, resource_id)

    return {
        "resource": _serialize_resource(updated_row),
        "promoted": {
            "target": "lab",
            "id": lab_id,
            "kind": body.kind,
        },
    }


@router.post("/{resource_id}/promote/spark")
def promote_to_spark(resource_id: int, payload: PromoteSparkInput | None = None):
    body = payload or PromoteSparkInput()
    now = life.utcnow()
    with life.db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _fetch_resource_row(conn, resource_id)
        res = _serialize_resource(row)

        quote_text = _clamp(res["snapshot_text"], 2000) or _clamp(res["title"], 2000)
        spark_type = body.spark_type or ("Quote" if res["snapshot_text"] else "Idea")
        note_parts = []
        if res["note"]:
            note_parts.append(res["note"])
        source_line = (
            f"{res['author']} · {res['url']}" if res["author"] else res["url"]
        )
        note_parts.append(f"Source: {source_line}")
        spark_note = _clamp("\n\n".join(note_parts), 1500)
        theme = _clamp(res["category_name"], 80) or "General"
        page_ref = _clamp(res["domain"], 32)

        hl_id = int(
            conn.execute(
                """INSERT INTO studio_highlight(
                       book_id, spark_type, quote, note, page, theme,
                       review_count, last_reviewed, created_at, updated_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (
                    None,
                    spark_type,
                    quote_text,
                    spark_note,
                    page_ref,
                    theme,
                    0,
                    "",
                    now,
                    now,
                ),
            ).lastrowid
        )
        promoted = _safe_json_list(row["promoted_targets_json"])
        promoted.append(
            {
                "target": "spark",
                "target_id": hl_id,
                "label": "Sparks",
                "created_at": now,
            }
        )
        conn.execute(
            "UPDATE resource_item SET promoted_targets_json=?, updated_at=? WHERE id=?",
            (json.dumps(promoted), now, resource_id),
        )
        updated_row = _fetch_resource_row(conn, resource_id)

    return {
        "resource": _serialize_resource(updated_row),
        "promoted": {
            "target": "spark",
            "id": hl_id,
            "spark_type": spark_type,
            "theme": theme,
        },
    }
