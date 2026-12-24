"""Pure-Python PDF page counting and page-range slicing utilities (via pypdf)."""
from __future__ import annotations

import io
from pypdf import PdfReader, PdfWriter


def detect_page_count(raw: bytes, mime: str) -> int | None:
    """Return the page count for a valid PDF binary, or None for non-PDF / minimal stubs."""
    if mime != "application/pdf" or not raw:
        return None
    try:
        reader = PdfReader(io.BytesIO(raw))
        count = len(reader.pages)
        return count if count > 0 else None
    except Exception:
        return None


def slice_pdf_pages(
    raw: bytes,
    page_start: int | None,
    page_end: int | None,
) -> tuple[bytes, int, tuple[int, int]]:
    """Return (sliced_pdf_bytes, total_pages, (resolved_start, resolved_end)).

    Bounds are 1-indexed inclusive. Raises ValueError on invalid bounds or unreadable PDFs.
    """
    try:
        reader = PdfReader(io.BytesIO(raw))
        total = len(reader.pages)
    except Exception as err:
        raise ValueError("Unable to read PDF pages for range slicing") from err

    if total < 1:
        raise ValueError("PDF contains no readable pages")

    start = 1 if page_start is None else page_start
    end = total if page_end is None else page_end

    if start < 1 or end < 1 or start > end or end > total:
        raise ValueError(
            f"Invalid page range {start}-{end}; PDF has {total} page(s) (valid range: 1-{total})"
        )

    writer = PdfWriter()
    for page_index in range(start - 1, end):
        writer.add_page(reader.pages[page_index])

    out = io.BytesIO()
    writer.write(out)
    return out.getvalue(), total, (start, end)
