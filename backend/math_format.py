"""Deterministic, lossless math-first parser & formatter for worked solutions (legacy + structured)."""
from __future__ import annotations

from dataclasses import dataclass, field
import json
import re
from typing import Any


@dataclass
class SolutionStep:
    math: str
    why: str


@dataclass
class SolutionNote:
    heading: str
    body: str


@dataclass
class ParsedWorkedSolution:
    steps: list[SolutionStep] = field(default_factory=list)
    body: str = ""
    answer: str = ""
    trap: str = ""
    notes: list[SolutionNote] = field(default_factory=list)
    from_structured: bool = False


_HEADING_KIND_MAP: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"^(?:source(?:\s*/\s*context)?|context|provenance)$", re.I), "note", "Source / Context"),
    (re.compile(r"^(?:original\s+question|problem(?:\s+statement)?|establish\s+the\s+problem)$", re.I), "note", "Original Question"),
    (re.compile(r"^(?:given\s*(?:/|&|and)\s*find|given|find|prepare(?:\s+the)?\s+inputs|setup)$", re.I), "note", "Given / Find"),
    (re.compile(r"^(?:method\s+selection|method|strategy|approach|recognize\s+the\s+technique|governing\s+principle)$", re.I), "note", "Method Selection"),
    (re.compile(r"^(?:solution|worked\s+solution|step-by-step\s+solution|execute(?:\s+step\s+by\s+step)?|derivation|calculation)$", re.I), "solution", "Solution"),
    (re.compile(r"^(?:answer|final\s+answer|result|final\s+result)$", re.I), "answer", "Answer"),
    (re.compile(r"^(?:verification|verify|sanity\s+check|check|interpretation|interpret(?:\s+the)?\s+result|reusable\s+method|extract\s+the\s+reusable\s+method|key\s+takeaway)$", re.I), "note", "Verification"),
    (re.compile(r"^(?:⚠\s*)?(?:common\s+traps?|traps?|check\s*/\s*trap|common\s+mistakes?|pitfalls?)$", re.I), "trap", "Common Trap"),
]

# Matches standalone heading lines:
#   **GIVEN / FIND**
#   **1. SOURCE / CONTEXT:**
#   ### 5. SOLUTION
#   **ANSWER:** $2\pi i$
#   1. **METHOD SELECTION** — ...
_HEADING_LINE_RE = re.compile(
    r"^\s*(?:"
    r"#{1,6}\s+(?:\d+\.\s*)?([^:\n]+?)(?:\s*:\s*(.*))?$"
    r"|"
    r"(?:\d+\.\s*)?\*\*\s*(?:\d+\.\s*)?([^*:\n]+?)\s*(?::\s*)?\*\*\s*(?:(?::|—|–|-)\s*)?(.*)$"
    r")"
)

_NUMBERED_ITEM_RE = re.compile(r"^\s*(?:(?:\d+[\.\)])|[-*•])\s+(.*)$")
_STEP_PREFIX_RE = re.compile(
    r"^\s*(?:\*\*)?(?:step\s*\d+(?:\s*\([^)]*\))?)\s*(?::|—|–|-)\s*(?:\*\*)?\s*(.*)$",
    re.I,
)
_GFM_SEP_ROW_RE = re.compile(r"^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$")


def parse_solution_steps_json(raw: Any) -> list[dict[str, str]]:
    """Safely parse a JSON column or list into normalized [{math, why}] dicts."""
    if raw is None:
        return []
    data = raw
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            return []
        try:
            data = json.loads(stripped)
        except ValueError:
            return []
    if not isinstance(data, list):
        return []
    out: list[dict[str, str]] = []
    for item in data:
        if isinstance(item, dict):
            math_part = str(item.get("math") or "").strip()
            why_part = str(item.get("why") or "").strip()
            if math_part or why_part:
                out.append({"math": math_part, "why": why_part})
    return out


def _classify_heading(raw_label: str) -> tuple[str, str] | None:
    cleaned = re.sub(r"[*_`]+", "", raw_label or "").strip()
    cleaned = re.sub(r"^\d+\.\s*", "", cleaned).strip()
    cleaned = cleaned.rstrip(":").strip()
    for pat, kind, canonical in _HEADING_KIND_MAP:
        if pat.fullmatch(cleaned):
            return kind, canonical
    return None


def _has_math(text: str) -> bool:
    return "$" in text or "\\(" in text or "\\[" in text


def _split_top_level_pipes(line: str) -> list[str] | None:
    """Split a GFM pipe table row into cells without splitting inside $...$ or escaped \\|."""
    trimmed = line.strip()
    if not (trimmed.startswith("|") and trimmed.endswith("|")):
        return None
    cells: list[str] = []
    buf: list[str] = []
    in_code = False
    in_math: str | None = None
    i = 1  # skip leading |
    n = len(trimmed) - 1  # exclude trailing |
    while i < n:
        ch = trimmed[i]
        if ch == "\\" and not in_code and i + 1 < n:
            nxt = trimmed[i + 1]
            if nxt == "|":
                buf.append("|")
                i += 2
                continue
            buf.append(ch)
            buf.append(nxt)
            i += 2
            continue
        if not in_math and ch == "`":
            in_code = not in_code
            buf.append(ch)
            i += 1
            continue
        if not in_code and ch == "$":
            is_double = i + 1 < n and trimmed[i + 1] == "$"
            if in_math is None:
                in_math = "$$" if is_double else "$"
                buf.append("$$" if is_double else "$")
                i += 2 if is_double else 1
                continue
            if in_math == "$$" and is_double:
                in_math = None
                buf.append("$$")
                i += 2
                continue
            if in_math == "$" and not is_double:
                in_math = None
                buf.append("$")
                i += 1
                continue
        if not in_code and not in_math and ch == "|":
            cells.append("".join(buf).strip())
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    cells.append("".join(buf).strip())
    return cells


def _extract_math_why_table(text: str) -> tuple[list[SolutionStep], str]:
    """If text contains a GFM | Math | Why | table, extract its steps and any remaining prose."""
    lines = text.splitlines()
    steps: list[SolutionStep] = []
    remainder: list[str] = []
    i = 0
    in_fence = False
    found_table = False

    while i < len(lines):
        line = lines[i]
        if re.match(r"^\s*(?:`{3,}|~{3,})", line):
            in_fence = not in_fence
            remainder.append(line)
            i += 1
            continue
        if not in_fence and i + 1 < len(lines) and _GFM_SEP_ROW_RE.match(lines[i + 1]):
            headers = _split_top_level_pipes(line)
            if headers and len(headers) == 2:
                h0 = re.sub(r"[*_`]+", "", headers[0]).strip().lower()
                h1 = re.sub(r"[*_`]+", "", headers[1]).strip().lower()
                if h0 == "math" and h1 == "why":
                    found_table = True
                    i += 2
                    while i < len(lines):
                        row_cells = _split_top_level_pipes(lines[i])
                        if not row_cells or len(row_cells) != 2:
                            break
                        m_cell, w_cell = row_cells[0].strip(), row_cells[1].strip()
                        if m_cell or w_cell:
                            steps.append(SolutionStep(math=m_cell, why=w_cell))
                        i += 1
                    continue
        remainder.append(line)
        i += 1

    if not found_table:
        return [], text
    return steps, "\n".join(remainder).strip()


def _find_outside_math_delimiter(text: str, delimiters: tuple[str, ...]) -> tuple[int, str] | None:
    """Find the first occurrence of any delimiter strictly outside $...$, $$...$$, and backticks."""
    in_code = False
    in_math: str | None = None
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\" and not in_code and i + 1 < n:
            i += 2
            continue
        if not in_math and ch == "`":
            in_code = not in_code
            i += 1
            continue
        if not in_code and ch == "$":
            is_double = i + 1 < n and text[i + 1] == "$"
            if in_math is None:
                in_math = "$$" if is_double else "$"
                i += 2 if is_double else 1
                continue
            if in_math == "$$" and is_double:
                in_math = None
                i += 2
                continue
            if in_math == "$" and not is_double:
                in_math = None
                i += 1
                continue
        if not in_code and not in_math:
            for delim in delimiters:
                if text.startswith(delim, i):
                    return i, delim
        i += 1
    return None


def _split_single_step_line(text: str) -> SolutionStep | None:
    """Conservatively split a single step item into (math, why) when clear math + rationale exist."""
    cleaned = text.strip()
    if not cleaned or not _has_math(cleaned):
        return None

    # Pattern 1: **Bold label:** math...
    bold_lead = re.match(r"^\*\*([^*]+?)\*\*\s*(?::|—|–|-)\s*(.+)$", cleaned, re.DOTALL)
    if bold_lead:
        left = bold_lead.group(1).strip().rstrip(":")
        right = bold_lead.group(2).strip()
        if _has_math(right) and not _has_math(left):
            return SolutionStep(math=right, why=left)
        if _has_math(left) and not _has_math(right):
            return SolutionStep(math=left, why=right)

    # Pattern 2: math — why  OR  why — math (using em-dash / en-dash / spaced hyphen)
    dash_hit = _find_outside_math_delimiter(cleaned, (" — ", " – ", " -- ", " - "))
    if dash_hit is not None:
        pos, delim = dash_hit
        left = cleaned[:pos].strip()
        right = cleaned[pos + len(delim) :].strip()
        if left and right:
            left_math = _has_math(left)
            right_math = _has_math(right)
            if left_math and not right_math:
                return SolutionStep(math=left, why=right)
            if right_math and not left_math:
                return SolutionStep(math=right, why=left)
            if left_math and right_math and len(left) <= len(right) * 2.5:
                # Left starts with math equation, right is commentary mentioning a symbol
                if left.startswith("$"):
                    return SolutionStep(math=left, why=right)

    # Pattern 3: Label / short rationale: $math$
    colon_hit = _find_outside_math_delimiter(cleaned, (": ",))
    if colon_hit is not None:
        pos, delim = colon_hit
        left = cleaned[:pos].strip()
        right = cleaned[pos + len(delim) :].strip()
        if left and right and len(left) <= 90 and not _has_math(left) and _has_math(right):
            return SolutionStep(math=right, why=re.sub(r"^\*\*|\*\*$", "", left).strip())

    return None


def _extract_steps_from_body(body: str) -> tuple[list[SolutionStep], str]:
    """Conservatively extract Math | Why steps from a solution body without dropping content."""
    stripped = body.strip()
    if not stripped:
        return [], ""

    # 1. Existing | Math | Why | table
    table_steps, remainder = _extract_math_why_table(stripped)
    if table_steps:
        return table_steps, remainder

    # Do not try to split code blocks into math steps
    if "```" in stripped or "~~~" in stripped:
        return [], stripped

    # 2. Try numbered / bulleted / Step N items (preserving multi-line continuations like $$...$$)
    lines = stripped.splitlines()
    items: list[str] = []
    current_item: list[str] = []
    in_display = False
    all_lines_in_items = True

    for raw_line in lines:
        s = raw_line.strip()
        if not s:
            if current_item and in_display:
                current_item.append(raw_line)
            continue
        if s == "$$":
            in_display = not in_display
            if current_item:
                current_item.append(raw_line)
            else:
                all_lines_in_items = False
                break
            continue
        if in_display:
            current_item.append(raw_line)
            continue
        m_num = _NUMBERED_ITEM_RE.match(raw_line)
        m_step = _STEP_PREFIX_RE.match(raw_line)
        if m_num or m_step:
            if current_item:
                items.append("\n".join(current_item).strip())
            first_part = m_num.group(1) if m_num else m_step.group(1)
            # Strip nested "Step N:" if numbered list also started with Step N
            m_inner = _STEP_PREFIX_RE.match(first_part)
            if m_num and m_inner and m_inner.group(1).strip():
                first_part = m_inner.group(1)
            current_item = [first_part.strip()]
        elif current_item:
            current_item.append(s)
        else:
            all_lines_in_items = False
            break

    if current_item:
        items.append("\n".join(current_item).strip())

    if all_lines_in_items and not in_display and len(items) >= 2:
        extracted: list[SolutionStep] = []
        ok = True
        for item in items:
            # Handle multi-line item with rationale line + $$...$$ display block
            if "\n" in item and "$$" in item:
                dm = re.search(r"\$\$(.*?)\$\$", item, re.DOTALL)
                if dm:
                    math_expr = f"$${dm.group(1).strip()}$$"
                    prose = (item[: dm.start()] + " " + item[dm.end() :]).strip()
                    prose = re.sub(r"\s+", " ", prose).rstrip(":").strip()
                    prose = re.sub(r"^\*\*|\*\*$", "", prose).strip()
                    if prose:
                        extracted.append(SolutionStep(math=math_expr, why=prose))
                        continue
            parsed_line = _split_single_step_line(item.replace("\n", " "))
            if parsed_line is None:
                ok = False
                break
            extracted.append(parsed_line)
        if ok and len(extracted) >= 2:
            return extracted, ""

    # 3. Try display-math blocks $$...$$ paired with a short rationale line before or after
    blocks: list[tuple[str, str]] = []  # ('math' | 'text', content)
    buf: list[str] = []
    i = 0
    while i < len(lines):
        s = lines[i].strip()
        if s == "$$":
            if buf:
                txt = "\n".join(buf).strip()
                if txt:
                    blocks.append(("text", txt))
                buf = []
            math_lines = ["$$"]
            i += 1
            while i < len(lines):
                math_lines.append(lines[i])
                if lines[i].strip() == "$$":
                    i += 1
                    break
                i += 1
            blocks.append(("math", "\n".join(math_lines).strip()))
            continue
        if s.startswith("$$") and s.endswith("$$") and len(s) > 4:
            if buf:
                txt = "\n".join(buf).strip()
                if txt:
                    blocks.append(("text", txt))
                buf = []
            blocks.append(("math", s))
            i += 1
            continue
        buf.append(lines[i])
        i += 1
    if buf:
        txt = "\n".join(buf).strip()
        if txt:
            blocks.append(("text", txt))

    math_block_count = sum(1 for kind, _ in blocks if kind == "math")
    if math_block_count >= 2:
        # Pair every math block with its adjacent short text block (all blocks must be consumed cleanly)
        paired: list[SolutionStep] = []
        idx = 0
        clean_pairing = True
        while idx < len(blocks):
            kind, content = blocks[idx]
            if kind == "text" and idx + 1 < len(blocks) and blocks[idx + 1][0] == "math":
                why = re.sub(r"\s+", " ", content).rstrip(":").strip()
                if len(why) > 200:
                    clean_pairing = False
                    break
                paired.append(SolutionStep(math=blocks[idx + 1][1], why=why))
                idx += 2
                continue
            if kind == "math" and idx + 1 < len(blocks) and blocks[idx + 1][0] == "text":
                why = re.sub(r"\s+", " ", blocks[idx + 1][1]).strip()
                why = re.sub(r"^(?:—|–|-)\s*", "", why)
                if len(why) > 200:
                    clean_pairing = False
                    break
                paired.append(SolutionStep(math=content, why=why))
                idx += 2
                continue
            clean_pairing = False
            break
        if clean_pairing and len(paired) >= 2:
            return paired, ""

    return [], stripped


def parse_worked_solution(
    solution: str = "",
    *,
    solution_steps: list[dict[str, str]] | str | None = None,
    answer_summary: str = "",
    common_trap: str = "",
    expected_answer: str = "",
) -> ParsedWorkedSolution:
    """Parse structured or legacy worked solution into math-first display parts without data loss."""
    raw_sol = (solution or "").strip()
    structured = parse_solution_steps_json(solution_steps)
    explicit_answer = (answer_summary or "").strip()
    explicit_trap = (common_trap or "").strip()

    # Parse headings out of raw_sol (useful both for legacy solutions and to preserve legacy notes alongside structured steps)
    sections: list[tuple[str, str, str]] = []  # (kind, canonical_heading, body)
    preface_lines: list[str] = []
    cur_kind: str | None = None
    cur_heading = ""
    cur_lines: list[str] = []
    in_fence = False
    in_display = False

    for line in raw_sol.splitlines():
        s = line.strip()
        if re.match(r"^\s*(?:`{3,}|~{3,})", line) and not in_display:
            in_fence = not in_fence
        elif not in_fence and s == "$$":
            in_display = not in_display

        if not in_fence and not in_display:
            m = _HEADING_LINE_RE.match(line)
            if m:
                raw_label = m.group(1) if m.group(1) is not None else m.group(3)
                inline_rest = (m.group(2) if m.group(1) is not None else m.group(4)) or ""
                classified = _classify_heading(raw_label or "")
                if classified is not None:
                    if cur_kind is not None:
                        sections.append((cur_kind, cur_heading, "\n".join(cur_lines).strip()))
                    cur_kind, cur_heading = classified
                    cur_lines = [inline_rest.strip()] if inline_rest.strip() else []
                    continue

        if cur_kind is None:
            preface_lines.append(line)
        else:
            cur_lines.append(line)

    if cur_kind is not None:
        sections.append((cur_kind, cur_heading, "\n".join(cur_lines).strip()))

    notes: list[SolutionNote] = []
    sol_parts: list[str] = []
    answer_parts: list[str] = []
    trap_parts: list[str] = []

    preface = "\n".join(preface_lines).strip()
    if sections:
        if preface:
            sol_parts.append(preface)
        for kind, heading, body in sections:
            if not body:
                continue
            if kind == "solution":
                sol_parts.append(body)
            elif kind == "answer":
                answer_parts.append(body)
            elif kind == "trap":
                trap_parts.append(body)
            else:
                notes.append(SolutionNote(heading=heading, body=body))
    elif raw_sol:
        sol_parts.append(raw_sol)

    extracted_answer = explicit_answer or "\n".join(answer_parts).strip()
    if not extracted_answer and (expected_answer or "").strip():
        extracted_answer = f"`{expected_answer.strip()}`"
    extracted_trap = explicit_trap or "\n".join(trap_parts).strip()

    if structured:
        return ParsedWorkedSolution(
            steps=[SolutionStep(math=s["math"], why=s["why"]) for s in structured],
            body="",
            answer=extracted_answer,
            trap=extracted_trap,
            notes=notes,
            from_structured=True,
        )

    combined_solution_body = "\n\n".join(p for p in sol_parts if p).strip()
    if combined_solution_body:
        steps, remainder = _extract_steps_from_body(combined_solution_body)
        return ParsedWorkedSolution(
            steps=steps,
            body=remainder,
            answer=extracted_answer,
            trap=extracted_trap,
            notes=notes,
            from_structured=False,
        )

    # Edge case: legacy solution had only notes/answer/trap and no explicit SOLUTION heading
    return ParsedWorkedSolution(
        steps=[],
        body="",
        answer=extracted_answer,
        trap=extracted_trap,
        notes=notes,
        from_structured=False,
    )


def md_table_cell(text: str, *, inline_math: bool = True) -> str:
    """Format arbitrary Markdown/LaTeX text as a single-line, pipe-safe GFM table cell."""
    cleaned = (text or "").strip()
    if not cleaned:
        return "—"
    if inline_math:
        cleaned = re.sub(
            r"\$\$(.*?)\$\$",
            lambda m: "$" + " ".join(m.group(1).split()) + "$",
            cleaned,
            flags=re.DOTALL,
        )
    parts = [line.strip() for line in cleaned.splitlines() if line.strip()]
    joined = " · ".join(parts) if len(parts) > 1 else (parts[0] if parts else "")
    joined = re.sub(r"(?<!\\)\|", r"\\|", joined)
    return joined or "—"


def render_solution_markdown(
    solution: str = "",
    *,
    solution_steps: list[dict[str, str]] | str | None = None,
    answer_summary: str = "",
    common_trap: str = "",
    expected_answer: str = "",
) -> str:
    """Render a worked solution as crisp math-first Markdown (| Math | Why | + Answer + Trap)."""
    parsed = parse_worked_solution(
        solution,
        solution_steps=solution_steps,
        answer_summary=answer_summary,
        common_trap=common_trap,
        expected_answer=expected_answer,
    )
    chunks: list[str] = []

    if parsed.steps:
        table_lines = ["| Math | Why |", "| --- | --- |"]
        for step in parsed.steps:
            table_lines.append(f"| {md_table_cell(step.math)} | {md_table_cell(step.why)} |")
        chunks.append("\n".join(table_lines))

    if parsed.body:
        chunks.append(parsed.body)

    # If a legacy solution had ONLY meta-notes and no solution body/steps/answer, preserve notes so nothing disappears
    if not parsed.steps and not parsed.body and not parsed.answer and parsed.notes:
        for note in parsed.notes:
            chunks.append(f"**{note.heading}:** {note.body}")

    if parsed.answer:
        ans_line = " ".join(parsed.answer.splitlines()).strip()
        chunks.append(f"**Answer:** {ans_line}")

    if parsed.trap:
        trap_line = " ".join(parsed.trap.splitlines()).strip()
        chunks.append(f"**⚠ Trap / Check:** {trap_line}")

    return "\n\n".join(c for c in chunks if c).strip()
