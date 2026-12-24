"""Synthetic integration tests for In-App Book Reader (Phase A) and Continuous Learning cross-link (Phase C)."""
from __future__ import annotations

import base64
import io
import sqlite3
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient
from pypdf import PdfWriter

import app
import book_files
import continuous_learning
import daily_life
import db as db_store

# Minimal valid 1x1 PNG bytes for synthetic EPUB cover
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def _make_client(tmp_path: Path, monkeypatch) -> TestClient:
    db_file = tmp_path / "academic.sqlite"
    monkeypatch.setattr(app, "DB", db_file)
    monkeypatch.delenv("PERSONAL_OS_BOOK_BLOBS_DIR", raising=False)
    monkeypatch.delenv("PERSONAL_OS_MAX_BOOK_BYTES", raising=False)
    daily_life._INITIALIZED_PATHS.clear()
    continuous_learning._INITIALIZED_PATHS.clear()
    db_store.init_db(db_file)
    daily_life.init_db()
    continuous_learning.init_db()
    return TestClient(app.app)


def _make_epub_bytes(
    *,
    title: str = "Synthetic Transformer Handbook",
    author: str = "Ada Synthetic",
    secret_body_phrase: str = "UNIQUE_BOOK_CONTENT_TOKEN_98765",
    include_cover: bool = True,
    encryption_xml: str | None = None,
    extra_entries: dict[str, bytes] | None = None,
    mimetype_value: bytes | None = b"application/epub+zip",
) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        if mimetype_value is not None:
            zf.writestr("mimetype", mimetype_value, compress_type=zipfile.ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>""",
        )
        if encryption_xml is not None:
            zf.writestr("META-INF/encryption.xml", encryption_xml)

        cover_manifest = (
            '<item id="cover-img" href="images/cover.png" media-type="image/png" properties="cover-image"/>'
            if include_cover
            else ""
        )
        zf.writestr(
            "OEBPS/content.opf",
            f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:synthetic-book-1</dc:identifier>
    <dc:title>{title}</dc:title>
    <dc:creator>{author}</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    {cover_manifest}
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>""",
        )
        zf.writestr(
            "OEBPS/nav.xhtml",
            """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <body>
    <nav epub:type="toc">
      <ol>
        <li><a href="ch1.xhtml">Chapter 1: Foundations</a></li>
        <li><a href="ch2.xhtml">Chapter 2: Attention</a></li>
      </ol>
    </nav>
  </body>
</html>""",
        )
        zf.writestr(
            "OEBPS/ch1.xhtml",
            f"""<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body><h1>Chapter 1: Foundations</h1><p>{secret_body_phrase}</p></body>
</html>""",
        )
        zf.writestr(
            "OEBPS/ch2.xhtml",
            """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body><h1>Chapter 2: Attention</h1><p>Scaled dot-product attention explained clearly.</p></body>
</html>""",
        )
        if include_cover:
            zf.writestr("OEBPS/images/cover.png", TINY_PNG)
        if extra_entries:
            for name, content in extra_entries.items():
                zf.writestr(name, content)
    return buf.getvalue()


def _make_pdf_bytes(
    *,
    pages: int = 3,
    title: str = "Synthetic PDF Textbook",
    author: str = "Linus Example",
    password: str | None = None,
) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=612, height=792)
    writer.add_metadata({"/Title": title, "/Author": author})
    if password:
        writer.encrypt(password)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def test_epub_upload_cover_range_streaming_and_privacy(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    book = client.post(
        "/api/studio/books",
        json={"title": "My EPUB Book", "status": "queued", "totalPages": 300},
    ).json()
    assert book["digital_copy"]["has_file"] is False

    epub_raw = _make_epub_bytes()
    up = client.post(
        f"/api/books/{book['id']}/file",
        files={"file": ("handbook.epub", epub_raw, "application/epub+zip")},
    )
    assert up.status_code == 200, up.text
    body = up.json()
    assert body["extracted_title"] == "Synthetic Transformer Handbook"
    assert body["extracted_author"] == "Ada Synthetic"
    assert body["has_cover"] is True
    assert body["book"]["author"] == "Ada Synthetic"
    dc = body["book"]["digital_copy"]
    assert dc["has_file"] is True
    assert dc["format"] == "epub"
    assert dc["filename"] == "handbook.epub"
    assert dc["has_cover"] is True
    assert dc["cover_url"] == f"/api/books/{book['id']}/cover"

    # GET /file headers + HTTP Range 206 support
    full_res = client.get(f"/api/books/{book['id']}/file")
    assert full_res.status_code == 200
    assert full_res.content == epub_raw
    assert full_res.headers["x-content-type-options"] == "nosniff"
    assert "no-store" in full_res.headers["cache-control"]
    assert "inline" in full_res.headers["content-disposition"]
    assert full_res.headers.get("accept-ranges") == "bytes"

    range_res = client.get(
        f"/api/books/{book['id']}/file",
        headers={"Range": "bytes=0-15"},
    )
    assert range_res.status_code == 206
    assert range_res.content == epub_raw[:16]
    assert range_res.headers["content-range"].startswith("bytes 0-15/")

    # GET /cover serves extracted cover PNG
    cov_res = client.get(f"/api/books/{book['id']}/cover")
    assert cov_res.status_code == 200
    assert cov_res.headers["content-type"].startswith("image/png")
    assert cov_res.headers["x-content-type-options"] == "nosniff"
    assert cov_res.content == TINY_PNG

    # Privacy boundary: book body text must NEVER enter global search
    search_body = client.get("/api/search", params={"q": "UNIQUE_BOOK_CONTENT_TOKEN_98765"}).json()
    assert search_body["items"] == []
    search_title = client.get("/api/search", params={"q": "My EPUB Book"}).json()
    assert any(item["id"] == f"Reading & Ideas/book:{book['id']}" for item in search_title["items"])


def test_drm_zip_slip_validation_and_size_cap(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)
    book = client.post("/api/studio/books", json={"title": "Security Test Book"}).json()
    bid = book["id"]

    # 1. Content DRM EPUB -> 422
    drm_xml = """<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"
            xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/ch1.xhtml"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>"""
    drm_epub = _make_epub_bytes(encryption_xml=drm_xml)
    r_drm = client.post(
        f"/api/books/{bid}/file",
        files={"file": ("locked.epub", drm_epub, "application/epub+zip")},
    )
    assert r_drm.status_code == 422
    assert "DRM" in r_drm.json()["detail"]

    # 2. Font obfuscation only EPUB -> 200 allowed
    font_obf_xml = """<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"
            xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/fonts/serif.ttf"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>"""
    font_epub = _make_epub_bytes(
        encryption_xml=font_obf_xml,
        extra_entries={"OEBPS/fonts/serif.ttf": b"FAKEFONTBYTES"},
    )
    r_font = client.post(
        f"/api/books/{bid}/file",
        files={"file": ("font-obf.epub", font_epub, "application/epub+zip")},
    )
    assert r_font.status_code == 200, r_font.text

    # 3. Zip-slip path traversal EPUB -> 422
    slip_epub = _make_epub_bytes(extra_entries={"../escape.txt": b"nope"})
    r_slip = client.post(
        f"/api/books/{bid}/file",
        files={"file": ("slip.epub", slip_epub, "application/epub+zip")},
    )
    assert r_slip.status_code == 422
    assert "traversal" in r_slip.json()["detail"].lower()

    # 4. Missing mimetype EPUB -> 422
    bad_mime_epub = _make_epub_bytes(mimetype_value=None)
    r_bad_mime = client.post(
        f"/api/books/{bid}/file",
        files={"file": ("nomime.epub", bad_mime_epub, "application/epub+zip")},
    )
    assert r_bad_mime.status_code == 422

    # 5. Encrypted PDF -> 422
    enc_pdf = _make_pdf_bytes(password="secret123")
    r_enc_pdf = client.post(
        f"/api/books/{bid}/file",
        files={"file": ("locked.pdf", enc_pdf, "application/pdf")},
    )
    assert r_enc_pdf.status_code == 422
    assert "encrypted" in r_enc_pdf.json()["detail"].lower()

    # 6. Retail DRM extension (.azw3) -> 422
    r_azw = client.post(
        f"/api/books/{bid}/file",
        files={"file": ("kindle.azw3", b"dummy", "application/octet-stream")},
    )
    assert r_azw.status_code == 422
    assert "DRM" in r_azw.json()["detail"]

    # 7. Binary disguised as .txt -> 422
    r_bin = client.post(
        f"/api/books/{bid}/file",
        files={"file": ("bad.txt", b"abc\x00def", "text/plain")},
    )
    assert r_bin.status_code == 422

    # 8. Size cap enforcement via PERSONAL_OS_MAX_BOOK_BYTES -> 413
    monkeypatch.setenv("PERSONAL_OS_MAX_BOOK_BYTES", "512")
    r_big = client.post(
        f"/api/books/{bid}/file",
        files={"file": ("big.txt", b"a" * 1024, "text/plain")},
    )
    assert r_big.status_code == 413


def test_pdf_markdown_import_and_ref_counted_blob_cleanup(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    # Import PDF directly via /api/books/import-file
    pdf_raw = _make_pdf_bytes(pages=5, title="Linear Algebra Done Right", author="Sheldon Axler")
    imp = client.post(
        "/api/books/import-file",
        files={"file": ("ladr.pdf", pdf_raw, "application/pdf")},
    )
    assert imp.status_code == 200, imp.text
    b1 = imp.json()
    assert b1["title"] == "Linear Algebra Done Right"
    assert b1["author"] == "Sheldon Axler"
    assert b1["totalPages"] == 5
    assert b1["digital_copy"]["format"] == "pdf"
    assert b1["digital_copy"]["page_count"] == 5

    # Import Markdown file with heading extraction
    md_raw = b"# Systems Notes\n\n## Intro\n\nEnergy equals $mc^2$.\n"
    imp_md = client.post(
        "/api/books/import-file",
        files={"file": ("notes.md", md_raw, "text/markdown")},
    )
    assert imp_md.status_code == 200, imp_md.text
    b_md = imp_md.json()
    assert b_md["title"] == "Systems Notes"
    assert b_md["digital_copy"]["format"] == "md"

    # Attach identical EPUB to two separate books -> single content-addressed blob on disk
    epub_raw = _make_epub_bytes(include_cover=True)
    b_a = client.post("/api/studio/books", json={"title": "Copy A"}).json()
    b_b = client.post("/api/studio/books", json={"title": "Copy B"}).json()
    client.post(f"/api/books/{b_a['id']}/file", files={"file": ("a.epub", epub_raw)})
    client.post(f"/api/books/{b_b['id']}/file", files={"file": ("b.epub", epub_raw)})

    # Add a Spark to Copy A to ensure detaching file preserves notes/Sparks
    hl = client.post(
        "/api/studio/highlights",
        json={"bookId": b_a["id"], "quote": "Preserve this spark!"},
    ).json()

    blobs_dir = book_files.book_blobs_dir()
    with daily_life.db() as c:
        row_a = c.execute(
            "SELECT blob_path, cover_blob_path FROM book_file WHERE book_id=?", (b_a["id"],)
        ).fetchone()
    epub_disk = book_files.resolve_book_blob_path(row_a["blob_path"])
    cover_disk = book_files.resolve_book_blob_path(row_a["cover_blob_path"])
    assert epub_disk.is_file()
    assert cover_disk.is_file()

    # Detach file from Copy A -> blob MUST remain because Copy B still references it
    del_file = client.delete(f"/api/books/{b_a['id']}/file")
    assert del_file.status_code == 200
    assert del_file.json()["book"]["digital_copy"]["has_file"] is False
    assert epub_disk.is_file()
    assert cover_disk.is_file()

    # Spark on Copy A is preserved
    state = client.get("/api/studio/state").json()
    assert any(h["id"] == hl["id"] for h in state["highlights"])

    # Deleting Copy B cascades book_file and unlinks now-unreferenced blobs!
    assert client.delete(f"/api/studio/books/{b_b['id']}").status_code == 200
    assert not epub_disk.exists()
    assert not cover_disk.exists()
    assert blobs_dir.exists()


def test_reading_state_persistence_and_book_status_sync(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    # Create queued book + attach EPUB
    book = client.post(
        "/api/studio/books",
        json={"title": "Queued Book", "status": "queued", "totalPages": 300},
    ).json()
    bid = book["id"]
    epub_raw = _make_epub_bytes()
    client.post(f"/api/books/{bid}/file", files={"file": ("q.epub", epub_raw)})

    # Initial reading state
    st0 = client.get(f"/api/books/{bid}/reading-state").json()
    assert st0["has_file"] is True
    assert st0["locator_type"] == "cfi"
    assert st0["progress_pct"] == 0.0

    # Save progress + cached epub locations -> transitions queued -> reading & syncs pages
    put1 = client.put(
        f"/api/books/{bid}/reading-state",
        json={
            "locator_type": "cfi",
            "locator_value": "epubcfi(/6/4!/4/2/1:0)",
            "progress_pct": 42.5,
            "current_page": 85,
            "total_pages": 200,
            "chapter_label": "Chapter 2: Attention",
            "epub_locations_json": '["epubcfi(/6/2!/4/2)","epubcfi(/6/4!/4/2)"]',
            "file_digest": st0["file_digest"],
        },
    )
    assert put1.status_code == 200, put1.text
    p1 = put1.json()
    assert p1["book_status"] == "reading"
    assert p1["book_current_page"] == 85
    assert p1["book_total_pages"] == 200

    # Second save omitting epub_locations_json preserves cached locations
    put2 = client.put(
        f"/api/books/{bid}/reading-state",
        json={
            "locator_type": "cfi",
            "locator_value": "epubcfi(/6/4!/4/8/1:0)",
            "progress_pct": 55.0,
            "current_page": 110,
            "total_pages": 200,
            "chapter_label": "Chapter 2: Attention",
        },
    )
    assert put2.status_code == 200
    st1 = client.get(f"/api/books/{bid}/reading-state").json()
    assert st1["locator_value"] == "epubcfi(/6/4!/4/8/1:0)"
    assert st1["epub_locations_json"] == '["epubcfi(/6/2!/4/2)","epubcfi(/6/4!/4/2)"]'

    # Mark book finished -> saving reading state must NEVER revert finished -> reading
    studio_book = next(
        b for b in client.get("/api/studio/state").json()["books"] if b["id"] == bid
    )
    assert studio_book["status"] == "reading"
    assert studio_book["currentPage"] == 110
    assert studio_book["startedDate"] != ""

    upd = client.put(
        f"/api/studio/books/{bid}",
        json={**{k: v for k, v in studio_book.items() if k not in ("id", "digital_copy")}, "status": "finished"},
    )
    assert upd.status_code == 200

    put3 = client.put(
        f"/api/books/{bid}/reading-state",
        json={
            "locator_type": "cfi",
            "locator_value": "epubcfi(/6/2!/4/2/1:0)",
            "progress_pct": 12.0,
            "current_page": 24,
            "total_pages": 200,
            "chapter_label": "Chapter 1: Foundations",
        },
    )
    assert put3.status_code == 200
    assert put3.json()["book_status"] == "finished"

    # Digest mismatch returns 409
    bad_dig = client.put(
        f"/api/books/{bid}/reading-state",
        json={
            "locator_type": "cfi",
            "locator_value": "epubcfi(/6/2!/4/2)",
            "progress_pct": 10.0,
            "file_digest": "0" * 64,
        },
    )
    assert bad_dig.status_code == 409


def test_continuous_learning_two_tier_matching_suppression_and_orphan_safety(tmp_path, monkeypatch):
    client = _make_client(tmp_path, monkeypatch)

    pid = client.get("/api/learning/paths").json()[0]["id"]

    # Create library books matching seeded Continuous Learning books:
    # 1. Exact normalized match (with different case/punctuation): Build a Large Language Model (From Scratch)
    b_llm = client.post(
        "/api/studio/books",
        json={
            "title": "Build a Large Language Model — From Scratch",
            "author": "Sebastian Raschka",
            "status": "reading",
            "currentPage": 100,
            "totalPages": 300,
        },
    ).json()
    client.post(
        f"/api/books/{b_llm['id']}/file",
        files={"file": ("llm.epub", _make_epub_bytes())},
    )
    client.put(
        f"/api/books/{b_llm['id']}/reading-state",
        json={
            "locator_type": "cfi",
            "locator_value": "epubcfi(/6/4!/4/2)",
            "progress_pct": 33.4,
            "current_page": 100,
            "total_pages": 300,
            "chapter_label": "Ch. 4",
        },
    )

    # 2. Edition-suffix fallback: "Deep Learning with PyTorch" matches "Deep Learning with PyTorch, Second Edition"
    b_torch = client.post(
        "/api/studio/books",
        json={"title": "Deep Learning with PyTorch", "author": "Eli Stevens"},
    ).json()

    # 3. Ambiguous match: two books titled "Understanding Deep Learning"
    b_udl_1 = client.post(
        "/api/studio/books",
        json={"title": "Understanding Deep Learning", "author": "Simon Prince (Print)"},
    ).json()
    b_udl_2 = client.post(
        "/api/studio/books",
        json={"title": "The Understanding Deep Learning", "author": "Simon Prince (PDF)"},
    ).json()

    detail = client.get(f"/api/learning/paths/{pid}").json()
    by_title = {t["title"]: t for t in detail["tasks"]}

    # Verify exact normalized auto-match + progress metadata
    llm_task = by_title["Build a Large Language Model (From Scratch)"]
    assert llm_task["library_book"] is not None
    assert llm_task["library_book"]["book_id"] == b_llm["id"]
    assert llm_task["library_book"]["match_source"] == "auto"
    assert llm_task["library_book"]["has_digital_copy"] is True
    assert llm_task["library_book"]["file_format"] == "epub"
    assert llm_task["library_book"]["progress_pct"] == 33.4
    assert llm_task["library_book"]["chapter_label"] == "Ch. 4"

    # Verify edition-suffix fallback auto-match (no file attached yet)
    torch_task = by_title["Deep Learning with PyTorch, Second Edition"]
    assert torch_task["library_book"] is not None
    assert torch_task["library_book"]["book_id"] == b_torch["id"]
    assert torch_task["library_book"]["match_source"] == "auto"
    assert torch_task["library_book"]["has_digital_copy"] is False

    # Verify ambiguous match returns candidates and does NOT guess
    udl_task = by_title["Understanding Deep Learning"]
    assert udl_task["library_book"] is None
    cand_ids = {c["book_id"] for c in udl_task["match_candidates"]}
    assert cand_ids == {b_udl_1["id"], b_udl_2["id"]}

    # Explicit link resolves ambiguity
    r_link = client.put(
        f"/api/learning/tasks/{udl_task['id']}",
        json={
            "title": udl_task["title"],
            "url": udl_task["url"],
            "kind": "Book",
            "estimate": udl_task["estimate"],
            "optional": bool(udl_task["optional"]),
            "dependencies": udl_task["dependencies"],
            "linked_book_id": b_udl_2["id"],
            "book_link_suppressed": False,
        },
    )
    assert r_link.status_code == 200
    refreshed = {t["title"]: t for t in client.get(f"/api/learning/paths/{pid}").json()["tasks"]}
    assert refreshed["Understanding Deep Learning"]["library_book"]["book_id"] == b_udl_2["id"]
    assert refreshed["Understanding Deep Learning"]["library_book"]["match_source"] == "explicit"

    # Suppress auto-match on LLM task -> stays unlinked
    r_sup = client.put(
        f"/api/learning/tasks/{llm_task['id']}",
        json={
            "title": llm_task["title"],
            "url": llm_task["url"],
            "kind": "Book",
            "estimate": llm_task["estimate"],
            "optional": bool(llm_task["optional"]),
            "dependencies": llm_task["dependencies"],
            "linked_book_id": None,
            "book_link_suppressed": True,
        },
    )
    assert r_sup.status_code == 200
    refreshed2 = {t["title"]: t for t in client.get(f"/api/learning/paths/{pid}").json()["tasks"]}
    assert refreshed2["Build a Large Language Model (From Scratch)"]["library_book"] is None

    # Orphan safety: delete explicitly linked book from studio_book -> task returns library_book=None cleanly
    assert client.delete(f"/api/studio/books/{b_udl_2['id']}").status_code == 200
    refreshed3 = {t["title"]: t for t in client.get(f"/api/learning/paths/{pid}").json()["tasks"]}
    assert refreshed3["Understanding Deep Learning"]["library_book"] is None


def test_continuous_learning_additive_migration_on_legacy_db(tmp_path, monkeypatch):
    """Ensure existing continuous-learning.sqlite without book-link columns migrates cleanly."""
    db_file = tmp_path / "academic.sqlite"
    cl_file = tmp_path / "continuous-learning.sqlite"
    monkeypatch.setattr(app, "DB", db_file)

    conn = sqlite3.connect(cl_file)
    try:
        conn.executescript(
            """
            CREATE TABLE learning_path(id INTEGER PRIMARY KEY, title TEXT NOT NULL, goal TEXT NOT NULL, daily_minutes INTEGER NOT NULL DEFAULT 60, seed_key TEXT UNIQUE);
            CREATE TABLE task(id INTEGER PRIMARY KEY, path_id INTEGER NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, kind TEXT NOT NULL, estimate INTEGER NOT NULL, position INTEGER NOT NULL, optional INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, resume TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '');
            CREATE TABLE dependency(task_id INTEGER NOT NULL, requires_id INTEGER NOT NULL, PRIMARY KEY(task_id, requires_id));
            CREATE TABLE study_log(id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, minutes INTEGER NOT NULL, created TEXT NOT NULL);
            CREATE TABLE task_note(id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, seconds INTEGER, text TEXT NOT NULL, created TEXT NOT NULL);
            CREATE TABLE setup(key TEXT PRIMARY KEY);
            INSERT INTO setup VALUES('ai-foundations-v1');
            INSERT INTO learning_path VALUES(1, 'Legacy Path', 'Goal', 60, 'ai-foundations-v1');
            INSERT INTO task(id, path_id, title, url, kind, estimate, position) VALUES(1, 1, 'Legacy Book', '', 'Book', 120, 0);
            """
        )
        conn.commit()
    finally:
        conn.close()

    continuous_learning._INITIALIZED_PATHS.clear()
    daily_life._INITIALIZED_PATHS.clear()
    continuous_learning.init_db(cl_file)

    conn2 = sqlite3.connect(cl_file)
    try:
        cols = {r[1] for r in conn2.execute("PRAGMA table_info(task)")}
        assert "playback_seconds" in cols
        assert "linked_book_id" in cols
        assert "book_link_suppressed" in cols
    finally:
        conn2.close()
