"""Managed DRM-free digital book file storage, validation, streaming, and reading state.

Backed by daily-life.sqlite (`book_file`, `book_reading_state` keyed to `studio_book.id`)
and content-addressed files under `local-data/book-blobs/<sha256>`.

Security & privacy boundaries:
- Managed copy only (never links arbitrary external filesystem paths).
- Only DRM-free `.epub`, `.pdf`, `.md`, and `.txt` files are accepted.
- EPUB archives are checked for zip-slip, zip-bomb limits, valid mimetype, and DRM in
  `META-INF/encryption.xml` (only standard font obfuscation is allowed).
- PDFs are checked via `pypdf.PdfReader`; encrypted/DRM PDFs are rejected with HTTP 422.
- Raw book contents are never indexed into global search or transmitted to AI providers.
"""
from __future__ import annotations

import hashlib
import os
import posixpath
import re
import sqlite3
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any, Iterable, Literal

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from pypdf import PdfReader

import daily_life as life

router = APIRouter(prefix="/api/books", tags=["books"])

BOOK_FILES_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS book_file (
    book_id INTEGER PRIMARY KEY REFERENCES studio_book(id) ON DELETE CASCADE,
    format TEXT NOT NULL CHECK(format IN ('epub', 'pdf', 'md', 'txt')),
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    digest TEXT NOT NULL,
    blob_path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    page_count INTEGER,
    extracted_title TEXT NOT NULL DEFAULT '',
    extracted_author TEXT NOT NULL DEFAULT '',
    has_cover INTEGER NOT NULL DEFAULT 0,
    cover_blob_path TEXT,
    cover_mime TEXT NOT NULL DEFAULT '',
    uploaded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_book_file_blob ON book_file(blob_path);
CREATE INDEX IF NOT EXISTS idx_book_file_cover_blob ON book_file(cover_blob_path);

CREATE TABLE IF NOT EXISTS book_reading_state (
    book_id INTEGER PRIMARY KEY REFERENCES studio_book(id) ON DELETE CASCADE,
    file_digest TEXT NOT NULL,
    locator_type TEXT NOT NULL CHECK(locator_type IN ('cfi', 'page', 'scroll')),
    locator_value TEXT NOT NULL DEFAULT '',
    progress_pct REAL NOT NULL DEFAULT 0.0 CHECK(progress_pct >= 0 AND progress_pct <= 100),
    current_page INTEGER NOT NULL DEFAULT 0,
    total_pages INTEGER NOT NULL DEFAULT 0,
    chapter_label TEXT NOT NULL DEFAULT '',
    epub_locations_json TEXT,
    updated_at TEXT NOT NULL
);
"""

DEFAULT_MAX_BOOK_BYTES = 200 * 1024 * 1024  # 200 MiB
STREAM_CHUNK_BYTES = 1024 * 1024  # 1 MiB
MAX_EPUB_ENTRIES = 5000
MAX_EPUB_UNCOMPRESSED_BYTES = 500 * 1024 * 1024  # 500 MiB
MAX_COVER_BYTES = 10 * 1024 * 1024  # 10 MiB

DIGEST_RE = re.compile(r"^[0-9a-f]{64}$")
BLOB_PATH_RE = re.compile(r"^book-blobs/([0-9a-f]{64})$")
WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:")

ALLOWED_FORMATS: dict[str, tuple[str, str]] = {
    ".epub": ("epub", "application/epub+zip"),
    ".pdf": ("pdf", "application/pdf"),
    ".md": ("md", "text/markdown; charset=utf-8"),
    ".txt": ("txt", "text/plain; charset=utf-8"),
}

DRM_LOCKED_EXTENSIONS = frozenset({".azw", ".azw3", ".kfx", ".acsm", ".aax", ".m4b"})

ALLOWED_FONT_OBFUSCATION_ALGORITHMS = frozenset(
    {
        "http://www.idpf.org/2008/embedding",
        "http://ns.adobe.com/pdf/enc#RC",
    }
)

FONT_EXTENSIONS = frozenset({".ttf", ".otf", ".woff", ".woff2"})

ALLOWED_COVER_MIMES = frozenset(
    {
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp",
        "image/gif",
    }
)

DRM_EPUB_MESSAGE = (
    "This EPUB is DRM-protected and cannot be opened in Personal OS. "
    "Attach a DRM-free EPUB or PDF copy from your publisher."
)
DRM_PDF_MESSAGE = (
    "This PDF is encrypted or DRM-protected and cannot be opened in Personal OS. "
    "Attach an unencrypted, DRM-free PDF copy."
)


# ---------------------------------------------------------------------------
# Path & configuration helpers
# ---------------------------------------------------------------------------


def max_book_bytes() -> int:
    raw = os.environ.get("PERSONAL_OS_MAX_BOOK_BYTES", "").strip()
    if raw:
        try:
            val = int(raw)
            if val > 0:
                return val
        except ValueError:
            pass
    return DEFAULT_MAX_BOOK_BYTES


def book_blobs_dir(db_path: Path | None = None) -> Path:
    override = os.environ.get("PERSONAL_OS_BOOK_BLOBS_DIR", "").strip()
    if override:
        return Path(override)
    base_db = (db_path or life.database()).resolve()
    return base_db.parent / "book-blobs"


def relative_book_blob_path(digest: str) -> str:
    if not DIGEST_RE.fullmatch(digest):
        raise ValueError("Invalid SHA-256 digest")
    return f"book-blobs/{digest}"


def resolve_book_blob_path(blob_path: str, db_path: Path | None = None) -> Path:
    match = BLOB_PATH_RE.fullmatch(blob_path)
    if not match:
        raise ValueError("Invalid book blob path")
    digest = match.group(1)
    root = book_blobs_dir(db_path).resolve()
    target = (root / digest).resolve()
    if target.parent != root:
        raise ValueError("Resolved book blob path escapes book-blobs directory")
    return target


def _write_blob_bytes(raw: bytes, db_path: Path | None = None) -> tuple[str, str]:
    digest = hashlib.sha256(raw).hexdigest()
    rel = relative_book_blob_path(digest)
    target = resolve_book_blob_path(rel, db_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=".tmp-book-")
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(raw)
            os.replace(tmp_name, target)
        except Exception:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise
    return digest, rel


def find_unreferenced_book_blobs(
    conn: sqlite3.Connection, blob_paths: Iterable[str | None]
) -> list[str]:
    """Return book blob paths no longer referenced by any book_file row (file or cover)."""
    unreferenced: list[str] = []
    for rel in sorted({p for p in blob_paths if p}):
        still_used = conn.execute(
            "SELECT 1 FROM book_file WHERE blob_path=? OR cover_blob_path=? LIMIT 1",
            (rel, rel),
        ).fetchone()
        if not still_used:
            unreferenced.append(rel)
    return unreferenced


def remove_book_blob_files(
    blob_paths: Iterable[str], db_path: Path | None = None
) -> list[str]:
    """Unlink unreferenced book blobs after transaction commit."""
    removed: list[str] = []
    for rel in blob_paths:
        try:
            target = resolve_book_blob_path(rel, db_path)
        except ValueError:
            continue
        if target.is_file():
            target.unlink(missing_ok=True)
            removed.append(rel)
    return removed


def _sanitize_filename(raw_name: str | None, fmt: str) -> str:
    base = Path(raw_name or f"book.{fmt}").name
    cleaned = re.sub(r"[\r\n\x00/\\]+", "_", base).strip()
    if not cleaned:
        return f"book.{fmt}"
    return cleaned[:240]


def _default_title_from_filename(filename: str) -> str:
    stem = Path(filename).stem
    cleaned = re.sub(r"[_\-]+", " ", stem)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return (cleaned or "Untitled Book")[:200]


# ---------------------------------------------------------------------------
# Format validation, security checks, and metadata extraction
# ---------------------------------------------------------------------------


def _local_tag(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1]
    return tag


def _parse_xml_safe(raw: bytes) -> ET.Element:
    if b"<!ENTITY" in raw.upper():
        raise HTTPException(422, "XML entity declarations are not permitted in EPUB metadata.")
    try:
        return ET.fromstring(raw)
    except ET.ParseError as exc:
        raise HTTPException(422, "Invalid or corrupted XML inside EPUB archive.") from exc


def _is_unsafe_zip_member(name: str) -> bool:
    if not name or name.startswith("/") or name.startswith("\\"):
        return True
    if WINDOWS_DRIVE_RE.match(name):
        return True
    parts = re.split(r"[/\\]", name)
    return any(part == ".." for part in parts)


def _validate_and_inspect_epub(path: Path) -> dict[str, Any]:
    if not zipfile.is_zipfile(path):
        raise HTTPException(422, "Uploaded file is not a valid EPUB archive.")

    try:
        zf = zipfile.ZipFile(path, "r")
    except zipfile.BadZipFile as exc:
        raise HTTPException(422, "Uploaded EPUB archive is corrupted.") from exc

    extracted_title = ""
    extracted_author = ""
    cover_bytes: bytes | None = None
    cover_mime = ""

    with zf:
        infos = zf.infolist()
        if len(infos) > MAX_EPUB_ENTRIES:
            raise HTTPException(
                422,
                f"EPUB archive contains too many entries (limit {MAX_EPUB_ENTRIES}).",
            )

        total_uncompressed = 0
        names_set: set[str] = set()
        for info in infos:
            if _is_unsafe_zip_member(info.filename):
                raise HTTPException(
                    422, "EPUB archive contains unsafe file paths (path traversal rejected)."
                )
            total_uncompressed += max(0, int(info.file_size))
            if total_uncompressed > MAX_EPUB_UNCOMPRESSED_BYTES:
                raise HTTPException(
                    422, "EPUB archive uncompressed size exceeds safety limit."
                )
            names_set.add(info.filename)

        # Verify mimetype
        if "mimetype" not in names_set:
            raise HTTPException(422, "Invalid EPUB: missing mimetype entry.")
        try:
            mimetype_bytes = zf.read("mimetype")
        except Exception as exc:
            raise HTTPException(422, "Invalid EPUB: could not read mimetype entry.") from exc
        if mimetype_bytes.strip() != b"application/epub+zip":
            raise HTTPException(422, "Invalid EPUB: mimetype must be application/epub+zip.")

        # Check META-INF/encryption.xml for DRM
        enc_entry = next(
            (n for n in names_set if n.lower() == "meta-inf/encryption.xml"),
            None,
        )
        if enc_entry:
            enc_root = _parse_xml_safe(zf.read(enc_entry))
            for elem in enc_root.iter():
                if _local_tag(elem.tag) != "EncryptedData":
                    continue
                algo = ""
                cipher_uri = ""
                for child in elem.iter():
                    tag = _local_tag(child.tag)
                    if tag == "EncryptionMethod":
                        algo = (child.attrib.get("Algorithm") or "").strip()
                    elif tag == "CipherReference":
                        cipher_uri = (child.attrib.get("URI") or "").strip()
                if algo not in ALLOWED_FONT_OBFUSCATION_ALGORITHMS:
                    raise HTTPException(422, DRM_EPUB_MESSAGE)
                if cipher_uri:
                    uri_ext = Path(cipher_uri.split("?", 1)[0]).suffix.lower()
                    if uri_ext not in FONT_EXTENSIONS:
                        raise HTTPException(422, DRM_EPUB_MESSAGE)

        # Parse OPF metadata & cover (best-effort)
        container_entry = next(
            (n for n in names_set if n.lower() == "meta-inf/container.xml"),
            None,
        )
        if container_entry:
            try:
                container_root = _parse_xml_safe(zf.read(container_entry))
                opf_path = ""
                for elem in container_root.iter():
                    if _local_tag(elem.tag) == "rootfile":
                        candidate = (elem.attrib.get("full-path") or "").strip()
                        if candidate and not _is_unsafe_zip_member(candidate):
                            opf_path = candidate
                            break
                if opf_path and opf_path in names_set:
                    opf_root = _parse_xml_safe(zf.read(opf_path))
                    opf_dir = posixpath.dirname(opf_path)

                    manifest_by_id: dict[str, tuple[str, str]] = {}
                    cover_href = ""
                    cover_media_type = ""
                    cover_meta_id = ""

                    for elem in opf_root.iter():
                        tag = _local_tag(elem.tag)
                        if tag == "title" and not extracted_title:
                            text = (elem.text or "").strip()
                            if text:
                                extracted_title = text[:200]
                        elif tag == "creator" and not extracted_author:
                            text = (elem.text or "").strip()
                            if text:
                                extracted_author = text[:160]
                        elif tag == "meta":
                            if (elem.attrib.get("name") or "").strip().lower() == "cover":
                                cover_meta_id = (elem.attrib.get("content") or "").strip()
                        elif tag == "item":
                            item_id = (elem.attrib.get("id") or "").strip()
                            href = (elem.attrib.get("href") or "").strip()
                            mtype = (elem.attrib.get("media-type") or "").strip().lower()
                            props = set((elem.attrib.get("properties") or "").split())
                            if item_id and href:
                                manifest_by_id[item_id] = (href, mtype)
                            if "cover-image" in props and href and not cover_href:
                                cover_href = href
                                cover_media_type = mtype

                    if not cover_href and cover_meta_id and cover_meta_id in manifest_by_id:
                        cover_href, cover_media_type = manifest_by_id[cover_meta_id]

                    if cover_href and cover_media_type in ALLOWED_COVER_MIMES:
                        joined = posixpath.normpath(
                            posixpath.join(opf_dir, cover_href) if opf_dir else cover_href
                        )
                        if not _is_unsafe_zip_member(joined) and joined in names_set:
                            info = zf.getinfo(joined)
                            if 0 < info.file_size <= MAX_COVER_BYTES:
                                cover_bytes = zf.read(joined)
                                cover_mime = (
                                    "image/jpeg"
                                    if cover_media_type == "image/jpg"
                                    else cover_media_type
                                )
            except HTTPException:
                raise
            except Exception:
                # Best-effort metadata extraction should never reject a valid EPUB
                pass

    return {
        "page_count": None,
        "extracted_title": extracted_title,
        "extracted_author": extracted_author,
        "cover_bytes": cover_bytes,
        "cover_mime": cover_mime,
    }


def _validate_and_inspect_pdf(path: Path) -> dict[str, Any]:
    with open(path, "rb") as handle:
        head = handle.read(1024)
    if b"%PDF-" not in head:
        raise HTTPException(422, "Uploaded file is not a valid PDF document.")

    try:
        reader = PdfReader(str(path))
    except Exception as exc:
        raise HTTPException(422, "Uploaded PDF could not be parsed.") from exc

    if reader.is_encrypted:
        raise HTTPException(422, DRM_PDF_MESSAGE)

    try:
        page_count = len(reader.pages)
    except Exception as exc:
        raise HTTPException(422, "Uploaded PDF pages could not be read.") from exc

    if page_count < 1:
        raise HTTPException(422, "Uploaded PDF contains no readable pages.")

    extracted_title = ""
    extracted_author = ""
    try:
        meta = reader.metadata
        if meta:
            if getattr(meta, "title", None):
                extracted_title = str(meta.title).strip()[:200]
            if getattr(meta, "author", None):
                extracted_author = str(meta.author).strip()[:160]
    except Exception:
        pass

    return {
        "page_count": page_count,
        "extracted_title": extracted_title,
        "extracted_author": extracted_author,
        "cover_bytes": None,
        "cover_mime": "",
    }


def _validate_and_inspect_text(path: Path, fmt: str) -> dict[str, Any]:
    raw = path.read_bytes()
    if b"\x00" in raw:
        raise HTTPException(422, f"Uploaded .{fmt} file appears to be binary, not UTF-8 text.")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise HTTPException(422, f"Uploaded .{fmt} file must be valid UTF-8 text.") from exc

    extracted_title = ""
    if fmt == "md":
        for line in text.splitlines()[:40]:
            stripped = line.strip()
            if stripped.startswith("# "):
                extracted_title = stripped[2:].strip()[:200]
                break

    word_count = len(text.split())
    estimated_pages = max(1, (word_count + 299) // 300) if word_count > 0 else 1

    return {
        "page_count": min(10000, estimated_pages),
        "extracted_title": extracted_title,
        "extracted_author": "",
        "cover_bytes": None,
        "cover_mime": "",
    }


async def _stream_and_validate_upload(
    upload: UploadFile,
) -> dict[str, Any]:
    raw_name = upload.filename or ""
    ext = Path(raw_name).suffix.lower()
    if ext in DRM_LOCKED_EXTENSIONS:
        raise HTTPException(
            422,
            f"Files with extension {ext} are typically DRM-locked and cannot be opened in Personal OS. "
            "Attach a DRM-free EPUB, PDF, Markdown, or TXT copy.",
        )
    if ext not in ALLOWED_FORMATS:
        raise HTTPException(
            422,
            "Unsupported book format. Supported DRM-free formats: .epub, .pdf, .md, .txt.",
        )

    fmt, mime = ALLOWED_FORMATS[ext]
    safe_filename = _sanitize_filename(raw_name, fmt)
    limit = max_book_bytes()

    target_dir = book_blobs_dir().resolve()
    target_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=target_dir, prefix=".tmp-book-upload-")
    tmp_path = Path(tmp_name)
    hasher = hashlib.sha256()
    size_bytes = 0

    try:
        with os.fdopen(fd, "wb") as out:
            while True:
                chunk = await upload.read(STREAM_CHUNK_BYTES)
                if not chunk:
                    break
                size_bytes += len(chunk)
                if size_bytes > limit:
                    raise HTTPException(
                        413,
                        f"Book file exceeds the maximum allowed size of {limit // (1024 * 1024)} MiB.",
                    )
                hasher.update(chunk)
                out.write(chunk)

        if size_bytes == 0:
            raise HTTPException(422, "Uploaded file is empty.")

        if fmt == "epub":
            meta = _validate_and_inspect_epub(tmp_path)
        elif fmt == "pdf":
            meta = _validate_and_inspect_pdf(tmp_path)
        else:
            meta = _validate_and_inspect_text(tmp_path, fmt)

        digest = hasher.hexdigest()
        rel_blob_path = relative_book_blob_path(digest)
        final_path = resolve_book_blob_path(rel_blob_path)
        if final_path.exists():
            tmp_path.unlink(missing_ok=True)
        else:
            os.replace(tmp_path, final_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    cover_blob_path: str | None = None
    has_cover = 0
    cover_mime = meta.get("cover_mime") or ""
    if meta.get("cover_bytes") and cover_mime:
        _cdigest, cover_blob_path = _write_blob_bytes(meta["cover_bytes"])
        has_cover = 1

    return {
        "format": fmt,
        "filename": safe_filename,
        "mime": mime,
        "digest": digest,
        "blob_path": rel_blob_path,
        "size_bytes": size_bytes,
        "page_count": meta["page_count"],
        "extracted_title": meta["extracted_title"],
        "extracted_author": meta["extracted_author"],
        "has_cover": has_cover,
        "cover_blob_path": cover_blob_path,
        "cover_mime": cover_mime,
    }


# ---------------------------------------------------------------------------
# Serialization & Cross-Domain Summary Helpers
# ---------------------------------------------------------------------------


def serialize_digital_copy(
    book_id: int,
    file_row: sqlite3.Row | dict[str, Any] | None,
    state_row: sqlite3.Row | dict[str, Any] | None,
) -> dict[str, Any]:
    if not file_row:
        return {
            "has_file": False,
            "format": None,
            "filename": "",
            "size_bytes": 0,
            "page_count": None,
            "progress_pct": 0.0,
            "chapter_label": "",
            "has_cover": False,
            "cover_url": "",
        }
    has_cover = bool(file_row["has_cover"])
    return {
        "has_file": True,
        "format": file_row["format"],
        "filename": file_row["filename"],
        "size_bytes": int(file_row["size_bytes"]),
        "page_count": int(file_row["page_count"]) if file_row["page_count"] is not None else None,
        "progress_pct": round(float(state_row["progress_pct"]), 1) if state_row else 0.0,
        "chapter_label": (state_row["chapter_label"] or "") if state_row else "",
        "has_cover": has_cover,
        "cover_url": f"/api/books/{book_id}/cover" if has_cover else "",
    }


def load_digital_copy_map(conn: sqlite3.Connection) -> dict[int, dict[str, Any]]:
    """Load digital_copy metadata for all books in one fast query."""
    result: dict[int, dict[str, Any]] = {}
    rows = conn.execute(
        """SELECT f.book_id, f.format, f.filename, f.size_bytes, f.page_count, f.has_cover,
                  s.progress_pct, s.chapter_label
           FROM book_file f
           LEFT JOIN book_reading_state s ON s.book_id = f.book_id"""
    ).fetchall()
    for r in rows:
        bid = int(r["book_id"])
        has_cover = bool(r["has_cover"])
        result[bid] = {
            "has_file": True,
            "format": r["format"],
            "filename": r["filename"],
            "size_bytes": int(r["size_bytes"]),
            "page_count": int(r["page_count"]) if r["page_count"] is not None else None,
            "progress_pct": round(float(r["progress_pct"]), 1) if r["progress_pct"] is not None else 0.0,
            "chapter_label": r["chapter_label"] or "",
            "has_cover": has_cover,
            "cover_url": f"/api/books/{bid}/cover" if has_cover else "",
        }
    return result


def get_digital_copy_for_book(conn: sqlite3.Connection, book_id: int) -> dict[str, Any]:
    file_row = conn.execute("SELECT * FROM book_file WHERE book_id=?", (book_id,)).fetchone()
    state_row = conn.execute(
        "SELECT * FROM book_reading_state WHERE book_id=?", (book_id,)
    ).fetchone()
    return serialize_digital_copy(book_id, file_row, state_row)


def book_index_summary() -> list[dict[str, Any]]:
    """Single-query read-only book summary for Continuous Learning cross-linking."""
    db_path = life.database().resolve()
    if not db_path.exists():
        return []
    with life.db() as c:
        rows = c.execute(
            """SELECT b.id, b.title, b.author, b.status, b.current_page, b.total_pages,
                      f.format AS file_format, f.filename, f.size_bytes, f.page_count, f.has_cover,
                      s.progress_pct AS state_progress_pct,
                      s.current_page AS state_current_page,
                      s.total_pages AS state_total_pages,
                      s.chapter_label AS state_chapter_label
               FROM studio_book b
               LEFT JOIN book_file f ON f.book_id = b.id
               LEFT JOIN book_reading_state s ON s.book_id = b.id
               ORDER BY b.id DESC"""
        ).fetchall()

    summaries: list[dict[str, Any]] = []
    for r in rows:
        bid = int(r["id"])
        total_pages = int(r["state_total_pages"] or r["page_count"] or r["total_pages"] or 0)
        current_page = int(r["state_current_page"] if r["state_current_page"] is not None else r["current_page"] or 0)
        if r["state_progress_pct"] is not None:
            progress_pct = round(float(r["state_progress_pct"]), 1)
        elif total_pages > 0:
            progress_pct = round(min(100.0, (current_page / total_pages) * 100.0), 1)
        else:
            progress_pct = 0.0
        summaries.append(
            {
                "book_id": bid,
                "title": r["title"],
                "author": r["author"],
                "status": r["status"],
                "has_digital_copy": bool(r["file_format"]),
                "file_format": r["file_format"] or None,
                "progress_pct": progress_pct,
                "current_page": current_page,
                "total_pages": total_pages,
                "chapter_label": r["state_chapter_label"] or "",
            }
        )
    return summaries


def default_locator_type_for_format(fmt: str | None) -> str:
    if fmt == "epub":
        return "cfi"
    if fmt == "pdf":
        return "page"
    return "scroll"


# ---------------------------------------------------------------------------
# Pydantic Models
# ---------------------------------------------------------------------------


class ReadingStateInput(BaseModel):
    locator_type: Literal["cfi", "page", "scroll"]
    locator_value: str = Field(default="", max_length=2000)
    progress_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    current_page: int = Field(default=0, ge=0, le=100000)
    total_pages: int = Field(default=0, ge=0, le=100000)
    chapter_label: str = Field(default="", max_length=300)
    epub_locations_json: str | None = Field(default=None, max_length=4_000_000)
    file_digest: str | None = Field(default=None, max_length=128)


# ---------------------------------------------------------------------------
# API Endpoints
# ---------------------------------------------------------------------------


@router.get("/summary")
def list_books_summary():
    """Lightweight list of library books for cross-domain pickers (e.g., Continuous Learning)."""
    return book_index_summary()


@router.post("/import-file")
async def import_book_from_file(
    file: UploadFile = File(...),
    title: str = Form(default=""),
    author: str = Form(default=""),
    category: Literal["nonfiction", "fiction"] = Form(default="nonfiction"),
    status: Literal["reading", "finished", "queued"] = Form(default="reading"),
):
    """Create a new Bookshelf entry and attach a DRM-free digital copy in one step."""
    import studio_tabs

    meta = await _stream_and_validate_upload(file)
    resolved_title = (
        title.strip()[:200]
        or meta["extracted_title"]
        or _default_title_from_filename(meta["filename"])
    )
    resolved_author = author.strip()[:160] or meta["extracted_author"]
    resolved_total_pages = min(10000, max(1, int(meta["page_count"] or 300)))
    now = life.utcnow()
    today_iso = life.today().isoformat()

    try:
        with life.db() as c:
            c.execute("BEGIN IMMEDIATE")
            book_id = c.execute(
                """INSERT INTO studio_book(
                       title, author, category, format, status, current_page, total_pages,
                       rating, cover_url, thesis, takeaways, themes, started_date,
                       finished_date, reader_source_ref, created_at, updated_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    resolved_title,
                    resolved_author,
                    category,
                    "Book",
                    status,
                    resolved_total_pages if status == "finished" else 0,
                    resolved_total_pages,
                    0,
                    "",
                    "",
                    "",
                    "[]",
                    today_iso if status == "reading" else "",
                    today_iso if status == "finished" else "",
                    "",
                    now,
                    now,
                ),
            ).lastrowid
            c.execute(
                """INSERT INTO book_file(
                       book_id, format, filename, mime, digest, blob_path, size_bytes,
                       page_count, extracted_title, extracted_author, has_cover,
                       cover_blob_path, cover_mime, uploaded_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    book_id,
                    meta["format"],
                    meta["filename"],
                    meta["mime"],
                    meta["digest"],
                    meta["blob_path"],
                    meta["size_bytes"],
                    meta["page_count"],
                    meta["extracted_title"],
                    meta["extracted_author"],
                    meta["has_cover"],
                    meta["cover_blob_path"],
                    meta["cover_mime"],
                    now,
                ),
            )
            book_row = c.execute("SELECT * FROM studio_book WHERE id=?", (book_id,)).fetchone()
            digital_copy = get_digital_copy_for_book(c, int(book_id))
    except Exception:
        # Clean up newly written blobs if DB insert failed and nothing references them
        with life.db() as c:
            unreferenced = find_unreferenced_book_blobs(
                c, [meta["blob_path"], meta["cover_blob_path"]]
            )
        remove_book_blob_files(unreferenced)
        raise

    return studio_tabs._serialize_book(book_row, digital_copy=digital_copy)


@router.post("/{book_id}/file")
async def upload_book_file(book_id: int, file: UploadFile = File(...)):
    """Attach or replace a DRM-free digital copy on an existing book."""
    import studio_tabs

    # Fast check that book exists before streaming large uploads
    with life.db() as c:
        if not c.execute("SELECT 1 FROM studio_book WHERE id=?", (book_id,)).fetchone():
            raise HTTPException(404, "Book not found")

    meta = await _stream_and_validate_upload(file)
    now = life.utcnow()
    unreferenced: list[str] = []

    try:
        with life.db() as c:
            c.execute("BEGIN IMMEDIATE")
            book_row = c.execute("SELECT * FROM studio_book WHERE id=?", (book_id,)).fetchone()
            if not book_row:
                raise HTTPException(404, "Book not found")

            prev_file = c.execute(
                "SELECT digest, blob_path, cover_blob_path FROM book_file WHERE book_id=?",
                (book_id,),
            ).fetchone()
            old_blobs = (
                [prev_file["blob_path"], prev_file["cover_blob_path"]] if prev_file else []
            )
            digest_changed = bool(prev_file and prev_file["digest"] != meta["digest"])

            c.execute(
                """INSERT INTO book_file(
                       book_id, format, filename, mime, digest, blob_path, size_bytes,
                       page_count, extracted_title, extracted_author, has_cover,
                       cover_blob_path, cover_mime, uploaded_at
                   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(book_id) DO UPDATE SET
                       format=excluded.format,
                       filename=excluded.filename,
                       mime=excluded.mime,
                       digest=excluded.digest,
                       blob_path=excluded.blob_path,
                       size_bytes=excluded.size_bytes,
                       page_count=excluded.page_count,
                       extracted_title=excluded.extracted_title,
                       extracted_author=excluded.extracted_author,
                       has_cover=excluded.has_cover,
                       cover_blob_path=excluded.cover_blob_path,
                       cover_mime=excluded.cover_mime,
                       uploaded_at=excluded.uploaded_at""",
                (
                    book_id,
                    meta["format"],
                    meta["filename"],
                    meta["mime"],
                    meta["digest"],
                    meta["blob_path"],
                    meta["size_bytes"],
                    meta["page_count"],
                    meta["extracted_title"],
                    meta["extracted_author"],
                    meta["has_cover"],
                    meta["cover_blob_path"],
                    meta["cover_mime"],
                    now,
                ),
            )

            if digest_changed:
                c.execute("DELETE FROM book_reading_state WHERE book_id=?", (book_id,))

            # Auto-fill total_pages when known and author if blank
            updates: list[str] = []
            params: list[Any] = []
            if meta["page_count"] and (int(book_row["total_pages"]) == 300 or not prev_file):
                new_total = min(10000, max(1, int(meta["page_count"])))
                new_cur = min(new_total, int(book_row["current_page"]))
                updates.extend(["total_pages=?", "current_page=?"])
                params.extend([new_total, new_cur])
            if meta["extracted_author"] and not (book_row["author"] or "").strip():
                updates.append("author=?")
                params.append(meta["extracted_author"])
            if updates:
                updates.append("updated_at=?")
                params.append(now)
                params.append(book_id)
                c.execute(f"UPDATE studio_book SET {', '.join(updates)} WHERE id=?", params)

            if old_blobs:
                unreferenced = find_unreferenced_book_blobs(c, old_blobs)

            book_row = c.execute("SELECT * FROM studio_book WHERE id=?", (book_id,)).fetchone()
            digital_copy = get_digital_copy_for_book(c, book_id)
    except Exception:
        with life.db() as c:
            stale = find_unreferenced_book_blobs(
                c, [meta["blob_path"], meta["cover_blob_path"]]
            )
        remove_book_blob_files(stale)
        raise

    if unreferenced:
        remove_book_blob_files(unreferenced)

    return {
        "book": studio_tabs._serialize_book(book_row, digital_copy=digital_copy),
        "extracted_title": meta["extracted_title"],
        "extracted_author": meta["extracted_author"],
        "page_count": meta["page_count"],
        "has_cover": bool(meta["has_cover"]),
    }


@router.get("/{book_id}/file")
def download_book_file(book_id: int):
    """Stream a book file inline with HTTP Range support and safe security headers."""
    with life.db() as c:
        row = c.execute(
            "SELECT format, filename, mime, blob_path FROM book_file WHERE book_id=?",
            (book_id,),
        ).fetchone()
    if not row:
        raise HTTPException(404, "No digital copy attached to this book")

    try:
        target = resolve_book_blob_path(row["blob_path"])
    except ValueError:
        raise HTTPException(404, "Digital copy path is invalid") from None

    if not target.is_file():
        raise HTTPException(404, "Digital copy file is missing from local storage")

    return FileResponse(
        path=target,
        media_type=row["mime"],
        filename=row["filename"],
        content_disposition_type="inline",
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
        },
    )


@router.get("/{book_id}/cover")
def get_book_cover(book_id: int):
    """Serve an extracted EPUB cover image if available."""
    with life.db() as c:
        row = c.execute(
            "SELECT has_cover, cover_blob_path, cover_mime FROM book_file WHERE book_id=?",
            (book_id,),
        ).fetchone()
    if not row or not row["has_cover"] or not row["cover_blob_path"]:
        raise HTTPException(404, "Extracted cover not available")

    try:
        target = resolve_book_blob_path(row["cover_blob_path"])
    except ValueError:
        raise HTTPException(404, "Cover path is invalid") from None

    if not target.is_file():
        raise HTTPException(404, "Cover file is missing from local storage")

    return FileResponse(
        path=target,
        media_type=row["cover_mime"] or "image/jpeg",
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=3600",
        },
    )


@router.delete("/{book_id}/file")
def delete_book_file(book_id: int):
    """Detach a digital copy from a book, preserving the book record, notes, and Sparks."""
    import studio_tabs

    unreferenced: list[str] = []
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        book_row = c.execute("SELECT * FROM studio_book WHERE id=?", (book_id,)).fetchone()
        if not book_row:
            raise HTTPException(404, "Book not found")
        file_row = c.execute(
            "SELECT blob_path, cover_blob_path FROM book_file WHERE book_id=?",
            (book_id,),
        ).fetchone()
        if not file_row:
            raise HTTPException(404, "No digital copy attached to this book")

        c.execute("DELETE FROM book_file WHERE book_id=?", (book_id,))
        c.execute("DELETE FROM book_reading_state WHERE book_id=?", (book_id,))
        unreferenced = find_unreferenced_book_blobs(
            c, [file_row["blob_path"], file_row["cover_blob_path"]]
        )
        book_row = c.execute("SELECT * FROM studio_book WHERE id=?", (book_id,)).fetchone()
        digital_copy = get_digital_copy_for_book(c, book_id)

    if unreferenced:
        remove_book_blob_files(unreferenced)

    return {
        "ok": True,
        "book": studio_tabs._serialize_book(book_row, digital_copy=digital_copy),
    }


@router.get("/{book_id}/reading-state")
def get_reading_state(book_id: int):
    """Fetch persisted reading position, cached EPUB locations, and file metadata."""
    with life.db() as c:
        book_row = c.execute("SELECT * FROM studio_book WHERE id=?", (book_id,)).fetchone()
        if not book_row:
            raise HTTPException(404, "Book not found")
        file_row = c.execute("SELECT * FROM book_file WHERE book_id=?", (book_id,)).fetchone()
        state_row = c.execute(
            "SELECT * FROM book_reading_state WHERE book_id=?", (book_id,)
        ).fetchone()

    has_file = bool(file_row)
    fmt = file_row["format"] if file_row else None
    file_digest = file_row["digest"] if file_row else ""
    valid_state = state_row if (state_row and (not file_digest or state_row["file_digest"] == file_digest)) else None

    return {
        "book_id": book_id,
        "title": book_row["title"],
        "author": book_row["author"],
        "status": book_row["status"],
        "has_file": has_file,
        "format": fmt,
        "filename": file_row["filename"] if file_row else "",
        "size_bytes": int(file_row["size_bytes"]) if file_row else 0,
        "page_count": int(file_row["page_count"]) if (file_row and file_row["page_count"] is not None) else None,
        "file_digest": file_digest,
        "locator_type": valid_state["locator_type"] if valid_state else default_locator_type_for_format(fmt),
        "locator_value": valid_state["locator_value"] if valid_state else "",
        "progress_pct": round(float(valid_state["progress_pct"]), 1) if valid_state else 0.0,
        "current_page": int(valid_state["current_page"]) if valid_state else int(book_row["current_page"]),
        "total_pages": (
            int(valid_state["total_pages"])
            if (valid_state and int(valid_state["total_pages"]) > 0)
            else int((file_row["page_count"] if file_row and file_row["page_count"] else book_row["total_pages"]) or 0)
        ),
        "chapter_label": valid_state["chapter_label"] if valid_state else "",
        "epub_locations_json": valid_state["epub_locations_json"] if valid_state else None,
        "updated_at": valid_state["updated_at"] if valid_state else "",
    }


@router.put("/{book_id}/reading-state")
def put_reading_state(book_id: int, payload: ReadingStateInput):
    """Persist reading position & auto-sync book progress without overwriting finished status."""
    now = life.utcnow()
    today_iso = life.today().isoformat()

    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        book_row = c.execute("SELECT * FROM studio_book WHERE id=?", (book_id,)).fetchone()
        if not book_row:
            raise HTTPException(404, "Book not found")
        file_row = c.execute(
            "SELECT digest, format, page_count FROM book_file WHERE book_id=?",
            (book_id,),
        ).fetchone()
        if not file_row:
            raise HTTPException(404, "No digital copy attached to this book")

        current_digest = file_row["digest"]
        if payload.file_digest and payload.file_digest != current_digest:
            raise HTTPException(409, "Digital copy has been replaced")

        existing = c.execute(
            "SELECT epub_locations_json, file_digest FROM book_reading_state WHERE book_id=?",
            (book_id,),
        ).fetchone()

        locations_json = payload.epub_locations_json
        if locations_json is None and existing and existing["file_digest"] == current_digest:
            locations_json = existing["epub_locations_json"]

        resolved_total_pages = int(payload.total_pages)
        if resolved_total_pages <= 0:
            resolved_total_pages = int(file_row["page_count"] or book_row["total_pages"] or 0)

        resolved_current_page = int(payload.current_page)
        if resolved_total_pages > 0 and resolved_current_page > resolved_total_pages:
            resolved_current_page = resolved_total_pages

        pct = round(max(0.0, min(100.0, float(payload.progress_pct))), 2)
        chapter = payload.chapter_label.strip()[:300]

        c.execute(
            """INSERT INTO book_reading_state(
                   book_id, file_digest, locator_type, locator_value, progress_pct,
                   current_page, total_pages, chapter_label, epub_locations_json, updated_at
               ) VALUES (?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(book_id) DO UPDATE SET
                   file_digest=excluded.file_digest,
                   locator_type=excluded.locator_type,
                   locator_value=excluded.locator_value,
                   progress_pct=excluded.progress_pct,
                   current_page=excluded.current_page,
                   total_pages=excluded.total_pages,
                   chapter_label=excluded.chapter_label,
                   epub_locations_json=excluded.epub_locations_json,
                   updated_at=excluded.updated_at""",
            (
                book_id,
                current_digest,
                payload.locator_type,
                payload.locator_value,
                pct,
                resolved_current_page,
                resolved_total_pages,
                chapter,
                locations_json,
                now,
            ),
        )

        # Sync progress back to studio_book (never revert 'finished' -> 'reading')
        book_total = (
            min(10000, max(1, resolved_total_pages))
            if resolved_total_pages > 0
            else int(book_row["total_pages"])
        )
        book_cur = (
            min(book_total, max(0, resolved_current_page))
            if (resolved_current_page > 0 or pct > 0)
            else int(book_row["current_page"])
        )
        if book_cur == 0 and pct > 0 and book_total > 0:
            book_cur = min(book_total, max(1, round(book_total * pct / 100.0)))

        new_status = book_row["status"]
        started_date = book_row["started_date"]
        has_progress = pct > 0 or resolved_current_page > 0 or bool(payload.locator_value.strip())
        if new_status == "queued" and has_progress:
            new_status = "reading"
            if not started_date:
                started_date = today_iso

        c.execute(
            """UPDATE studio_book
               SET current_page=?, total_pages=?, status=?, started_date=?, updated_at=?
               WHERE id=?""",
            (book_cur, book_total, new_status, started_date, now, book_id),
        )

    return {
        "book_id": book_id,
        "file_digest": current_digest,
        "locator_type": payload.locator_type,
        "locator_value": payload.locator_value,
        "progress_pct": round(pct, 1),
        "current_page": resolved_current_page,
        "total_pages": resolved_total_pages,
        "chapter_label": chapter,
        "updated_at": now,
        "book_status": new_status,
        "book_current_page": book_cur,
        "book_total_pages": book_total,
    }
