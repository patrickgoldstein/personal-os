"""True 3-document module package Markdown & ZIP export conforming to domains/education/AGENTS.md."""
from __future__ import annotations

from datetime import datetime, timezone
import io
import json
import re
import sqlite3
from typing import Literal
import zipfile

import db as db_store
import dojo_service
import fsrs
import math_format

ExportDocType = Literal[
    "instructional-guide",
    "worked-problems",
    "exam-reference",
    "module-review",
]

EXPORT_FILENAMES: dict[ExportDocType, str] = {
    "instructional-guide": "instructional-guide.md",
    "worked-problems": "worked-problems.md",
    "exam-reference": "exam-reference.md",
    "module-review": "module-review.md",
}


def _load_module_bundle(c: sqlite3.Connection, module_id: int) -> dict:
    mod = c.execute(
        """SELECT m.*, co.name AS course_name
        FROM module m JOIN course co ON co.id=m.course_id
        WHERE m.id=?""",
        (module_id,),
    ).fetchone()
    if not mod:
        raise KeyError("Module not found")
    mod_dict = dict(mod)
    sections = db_store.rows(
        c, "SELECT * FROM section WHERE module_id=? ORDER BY id", (module_id,)
    )
    for sec in sections:
        try:
            sec["assigned_problems"] = json.loads(sec.get("assigned_problems") or "[]")
        except ValueError:
            sec["assigned_problems"] = []

    sources = db_store.rows(
        c,
        """SELECT id, filename, mime, size, page_count, created
        FROM source_file WHERE module_id=? ORDER BY id""",
        (module_id,),
    )
    source_map = {s["id"]: s for s in sources}

    questions = db_store.rows(
        c,
        """SELECT q.*, cn.title AS concept_title, cn.slug AS concept_slug
        FROM question q
        LEFT JOIN concept_node cn ON cn.id=q.concept_id
        WHERE q.module_id=?
        ORDER BY q.is_original DESC, q.group_name, q.id""",
        (module_id,),
    )
    for q in questions:
        q["solution_steps"] = math_format.parse_solution_steps_json(q.get("solution_steps"))
        q["answer_summary"] = q.get("answer_summary") or ""
        q["common_trap"] = q.get("common_trap") or ""
        try:
            q["uncertainties"] = json.loads(q.get("uncertainties") or "[]")
        except ValueError:
            q["uncertainties"] = []
    exercises = db_store.rows(
        c,
        """SELECT e.*, s.name AS section_name, f.filename AS source_filename
        FROM textbook_exercise e
        JOIN section s ON s.id=e.section_id
        JOIN source_file f ON f.id=e.source_id
        WHERE s.module_id=?
        ORDER BY s.id, e.id""",
        (module_id,),
    )
    for ex in exercises:
        ex["solution_steps"] = math_format.parse_solution_steps_json(ex.get("solution_steps"))
        ex["answer_summary"] = ex.get("answer_summary") or ""
        ex["common_trap"] = ex.get("common_trap") or ""
    now_dt = fsrs.utc_now()
    concepts = dojo_service.list_course_concepts(
        c, mod_dict["course_id"], module_id=module_id, now=now_dt
    )
    all_course_concepts = {
        cn["id"]: cn
        for cn in db_store.rows(
            c, "SELECT id, slug, title, module_id FROM concept_node WHERE course_id=?", (mod_dict["course_id"],)
        )
    }
    dojo_gate = dojo_service.evaluate_dojo_gate(c, module_id, now=now_dt)

    concept_ids = [cn["id"] for cn in concepts]
    if concept_ids:
        placeholders = ",".join("?" for _ in concept_ids)
        error_entries = db_store.rows(
            c,
            f"""SELECT e.*, cn.title AS concept_title, s.name AS guide_section_name
            FROM error_bank_entry e
            LEFT JOIN concept_node cn ON cn.id=e.concept_id
            LEFT JOIN section s ON s.id=e.guide_section_id
            WHERE e.module_id=? OR e.concept_id IN ({placeholders})
            ORDER BY CASE e.status WHEN 'open' THEN 0 ELSE 1 END,
                     CASE e.severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END,
                     e.id DESC""",
            (module_id, *concept_ids),
        )
    else:
        error_entries = db_store.rows(
            c,
            """SELECT e.*, cn.title AS concept_title, s.name AS guide_section_name
            FROM error_bank_entry e
            LEFT JOIN concept_node cn ON cn.id=e.concept_id
            LEFT JOIN section s ON s.id=e.guide_section_id
            WHERE e.module_id=?
            ORDER BY CASE e.status WHEN 'open' THEN 0 ELSE 1 END,
                     CASE e.severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END,
                     e.id DESC""",
            (module_id,),
        )

    exam_reference_cards = db_store.rows(
        c,
        """SELECT er.*, cn.title AS concept_title, cn.slug AS concept_slug
        FROM exam_reference_card er
        LEFT JOIN concept_node cn ON cn.id=er.concept_id
        WHERE er.module_id=?
        ORDER BY er.position, er.id""",
        (module_id,),
    )
    for card in exam_reference_cards:
        card["cue"] = card.get("cue") or ""
        card["conditions"] = card.get("conditions") or ""
        try:
            card["do_this_in_order"] = json.loads(card.get("do_this_in_order") or "[]")
        except ValueError:
            card["do_this_in_order"] = []
        parsed_annotated: list[dict[str, str]] = []
        try:
            raw_ann = json.loads(card.get("annotated_steps") or "[]")
            if isinstance(raw_ann, list):
                for item in raw_ann:
                    if isinstance(item, dict):
                        parsed_annotated.append(
                            {
                                "math": str(item.get("math") or ""),
                                "why": str(item.get("why") or ""),
                            }
                        )
        except ValueError:
            parsed_annotated = []
        card["annotated_steps"] = parsed_annotated

    return {
        "module": mod_dict,
        "sections": sections,
        "sources": sources,
        "source_map": source_map,
        "questions": questions,
        "exercises": exercises,
        "concepts": concepts,
        "all_course_concepts": all_course_concepts,
        "dojo_gate": dojo_gate,
        "error_entries": error_entries,
        "exam_reference_cards": exam_reference_cards,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
    }


def _extract_formula_highlights(guide: str) -> list[str]:
    """Extract display math blocks, theorems/definitions, and key formulas from section markdown."""
    if not guide.strip():
        return []
    highlights: list[str] = []
    lines = guide.splitlines()
    i = 0
    current_heading = ""
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        if re.match(r"^#{1,4}\s+", stripped):
            current_heading = re.sub(r"^#{1,4}\s+", "", stripped)
            i += 1
            continue
        if stripped == "$$":
            block = [line]
            i += 1
            while i < len(lines):
                block.append(lines[i])
                if lines[i].strip() == "$$":
                    i += 1
                    break
                i += 1
            prefix = f"**{current_heading}**\n\n" if current_heading else ""
            highlights.append(prefix + "\n".join(block))
            continue
        if (
            "$$" in stripped
            or re.search(r"(?i)\*\*(theorem|definition|formula|condition|lemma|corollary|rule|key|note)", stripped)
            or (stripped.startswith(("- ", "* ")) and "$" in stripped)
        ):
            highlights.append(stripped)
        i += 1
    return highlights


def render_instructional_guide(bundle: dict, *, include_solutions: bool = False) -> str:
    mod = bundle["module"]
    sections = bundle["sections"]
    concepts = bundle["concepts"]
    all_concepts = bundle["all_course_concepts"]
    exercises = bundle["exercises"]
    sources = bundle["sources"]

    lines: list[str] = [
        f"# {mod['name']} — Instructional guide",
        "",
        f"- **Course:** {mod['course_name']}",
        f"- **Module status:** {mod['status']} · **Dojo Gate:** `{bundle['dojo_gate']['gate_status']}`",
        "",
        "## Objectives and prerequisites",
        "",
    ]

    if mod.get("instructions", "").strip():
        lines.append(mod["instructions"].strip())
        lines.append("")
    else:
        lines.append("_No weekly instructions recorded yet._")
        lines.append("")

    prereq_lines: list[str] = []
    for cn in concepts:
        for pre_id in cn.get("prerequisites") or []:
            pre = all_concepts.get(pre_id)
            if pre:
                prereq_lines.append(f"- `{pre['slug']}` ({pre['title']}) -> `{cn['slug']}` ({cn['title']})")
    if prereq_lines:
        lines.append("### Prerequisite links")
        lines.append("")
        lines.extend(prereq_lines)
        lines.append("")

    lines.append("## Concept map")
    lines.append("")
    if concepts:
        for cn in concepts:
            sec_ref = f" · Guide: {cn['guide_section_name']}" if cn.get("guide_section_name") else ""
            lines.append(f"- **`{cn['slug']}` — {cn['title']}** (Mastery {cn['mastery_score']:.1f}/5{sec_ref})")
        lines.append("")
    else:
        lines.append("_No concept nodes mapped yet._")
        lines.append("")

    for idx, sec in enumerate(sections, start=1):
        lines.append(f"## Topic {idx}: {sec['name']}")
        lines.append("")
        if sec["assigned_problems"]:
            lines.append(f"**Assigned textbook references:** {', '.join(sec['assigned_problems'])}")
            lines.append("")
        guide_body = (sec.get("guide") or "").strip()
        lines.append(guide_body if guide_body else "_No section guide authored yet._")
        lines.append("")

        sec_exercises = [ex for ex in exercises if ex["section_id"] == sec["id"]]
        if sec_exercises:
            lines.append("### Knowledge checks (textbook exercises)")
            lines.append("")
            for ex in sec_exercises:
                lines.append(f"#### Exercise {ex['label']} *(Source: {ex['source_filename']})*")
                lines.append("")
                lines.append(ex["statement"].strip())
                lines.append("")
                ex_has_sol = bool((ex.get("solution") or "").strip() or (ex.get("solution_steps") or []))
                if include_solutions and ex_has_sol:
                    lines.append("**Approved worked solution:**")
                    lines.append("")
                    lines.append(
                        math_format.render_solution_markdown(
                            ex.get("solution") or "",
                            solution_steps=ex.get("solution_steps"),
                            answer_summary=ex.get("answer_summary") or "",
                            common_trap=ex.get("common_trap") or "",
                            expected_answer=ex.get("expected") or "",
                        )
                    )
                    lines.append("")

    lines.append("## Source coverage map and unresolved gaps")
    lines.append("")
    if sources:
        for src in sources:
            pages_note = f", {src['page_count']} pages" if src.get("page_count") else ""
            lines.append(f"- `{src['filename']}` ({src['mime']}{pages_note})")
    else:
        lines.append("- _No source files uploaded for this module._")
    lines.append("")
    return "\n".join(lines).strip() + "\n"


def render_worked_problems(bundle: dict, *, include_solutions: bool = True) -> str:
    mod = bundle["module"]
    questions = bundle["questions"]
    exercises = bundle["exercises"]
    source_map = bundle["source_map"]

    originals = [q for q in questions if int(q.get("is_original", 1)) == 1]
    drills = [q for q in questions if int(q.get("is_original", 1)) == 0]

    lines: list[str] = [
        f"# {mod['name']} — Worked problem companion",
        "",
        f"- **Course:** {mod['course_name']}",
        f"- **Original HW/Quiz problems:** {len(originals)} · **Approved textbook exercises:** {len(exercises)} · **Derived sparring drills:** {len(drills)}",
        "",
        "## Original Homework & Quiz Problems",
        "",
    ]

    if originals:
        for q in originals:
            src_file = source_map.get(q.get("source_id"))
            src_note = f" · File: `{src_file['filename']}`" if src_file else ""
            concept_note = f" · Concept: `{q['concept_slug']}`" if q.get("concept_slug") else ""
            stable_note = f" · ID: `{q['stable_id']}`" if (q.get("stable_id") or "").strip() else ""
            prov_note = f" · Provenance: `{q['answer_provenance']}`" if (q.get("answer_provenance") or "").strip() else ""
            lines.append(f"### {q['source']} {q['label']} ({q['group_name']})")
            lines.append("")
            lines.append(
                f"**Source and status:** verified original ({q['source']} · {q['label']}{stable_note}{src_note}{concept_note}{prov_note})"
            )
            lines.append("")
            lines.append("**Problem statement:**")
            lines.append("")
            lines.append(q["statement"].strip())
            lines.append("")
            sol = (q.get("solution") or "").strip()
            steps = q.get("solution_steps") or []
            has_sol = bool(sol or steps)
            if include_solutions and has_sol:
                lines.append(
                    math_format.render_solution_markdown(
                        sol,
                        solution_steps=steps,
                        answer_summary=q.get("answer_summary") or "",
                        common_trap=q.get("common_trap") or "",
                        expected_answer=q.get("expected_answer") or "",
                    )
                )
                lines.append("")
            elif not has_sol:
                lines.append("_No saved worked solution yet._")
                lines.append("")
    else:
        lines.append("_No original homework or quiz problems recorded yet._")
        lines.append("")

    lines.append("## Approved Textbook Exercises")
    lines.append("")
    if exercises:
        for ex in exercises:
            lines.append(f"### {ex['section_name']} — Exercise {ex['label']}")
            lines.append("")
            lines.append(f"**Source and status:** verified textbook exercise (`{ex['source_filename']}`)")
            lines.append("")
            lines.append("**Problem statement:**")
            lines.append("")
            lines.append(ex["statement"].strip())
            lines.append("")
            if (ex.get("hint") or "").strip():
                lines.append(f"**Hint:** {ex['hint'].strip()}")
                lines.append("")
            sol = (ex.get("solution") or "").strip()
            steps = ex.get("solution_steps") or []
            has_sol = bool(sol or steps)
            if include_solutions and has_sol:
                lines.append(
                    math_format.render_solution_markdown(
                        sol,
                        solution_steps=steps,
                        answer_summary=ex.get("answer_summary") or "",
                        common_trap=ex.get("common_trap") or "",
                        expected_answer=ex.get("expected") or "",
                    )
                )
                lines.append("")
            elif not has_sol:
                lines.append("_No approved worked solution saved yet._")
                lines.append("")
    else:
        lines.append("_No approved textbook exercises recorded yet._")
        lines.append("")

    if drills:
        lines.append("## Derived Cold-Start Sparring Drills")
        lines.append("")
        lines.append(
            "_Note: These are derived active-practice drills separated from the original HW/Quiz bank._"
        )
        lines.append("")
        for d in drills:
            lines.append(
                f"### {d['label']} ({d['group_name']} · `{d['drill_tier']}` · `{d['scaffolding']}`)"
            )
            lines.append("")
            lines.append("**Source and status:** derived sparring drill (not an original instructor problem)")
            lines.append("")
            lines.append(d["statement"].strip())
            lines.append("")
            sol = (d.get("solution") or "").strip()
            steps = d.get("solution_steps") or []
            has_sol = bool(sol or steps)
            if include_solutions and has_sol:
                lines.append(
                    math_format.render_solution_markdown(
                        sol,
                        solution_steps=steps,
                        answer_summary=d.get("answer_summary") or "",
                        common_trap=d.get("common_trap") or "",
                        expected_answer=d.get("expected_answer") or "",
                    )
                )
                lines.append("")

    return "\n".join(lines).strip() + "\n"


def _md_table_cell(text: str, *, inline_math: bool = True) -> str:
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
    # Escape unescaped pipe characters so GFM never splits table cells on |x| or |z|
    joined = re.sub(r"(?<!\\)\|", r"\\|", joined)
    return joined or "—"


def _single_line(text: str) -> str:
    return " ".join((text or "").split())


def render_exam_reference(bundle: dict) -> str:
    mod = bundle["module"]
    sections = bundle["sections"]
    gate = bundle["dojo_gate"]
    error_entries = bundle["error_entries"]
    exam_cards = bundle.get("exam_reference_cards") or []
    open_errors = [e for e in error_entries if e["status"] == "open"]

    lines: list[str] = [
        f"# {mod['name']} — Exam reference guide",
        "",
        f"- **Course:** {mod['course_name']} · **Dojo Gate:** `{gate['gate_status']}` ({gate['concepts_at_mastery_4']}/{gate['concepts_total']} concepts at mastery ≥ 4)",
        "",
    ]

    if exam_cards:
        lines.append("## Formula & Conditions Quick Table")
        lines.append("")
        lines.append("| Pattern / Topic | Core Formula | Conditions / Trap |")
        lines.append("| --- | --- | --- |")
        for card in exam_cards:
            cue = _single_line(card.get("cue") or "")
            topic_cell = f"**{_md_table_cell(card['problem_type'], inline_math=False)}**"
            if cue:
                topic_cell += f" *({_md_table_cell(cue)})*"
            formula_cell = _md_table_cell(card.get("key_formula") or "")
            cond_or_trap = (card.get("conditions") or "").strip() or (card.get("common_trap_check") or "").strip()
            cond_cell = _md_table_cell(cond_or_trap)
            lines.append(f"| {topic_cell} | {formula_cell} | {cond_cell} |")
        lines.append("")

        lines.append("## Reference Cards (Math | Why)")
        lines.append("")
        for card in exam_cards:
            cue = _single_line(card.get("cue") or "")
            if cue:
                heading_suffix = f" *({cue})*"
            elif card.get("concept_title"):
                heading_suffix = f" *({card['concept_title']})*"
            else:
                heading_suffix = ""
            lines.append(f"### {card['problem_type']}{heading_suffix}")
            lines.append("")

            formula_text = (card.get("key_formula") or "").strip()
            if formula_text:
                lines.append(formula_text)
                lines.append("")

            cond_text = (card.get("conditions") or "").strip()
            if cond_text:
                lines.append(f"**Conditions:** {cond_text}")
                lines.append("")

            annotated_steps = card.get("annotated_steps") or []
            if annotated_steps:
                lines.append("| Math | Why |")
                lines.append("| --- | --- |")
                for step in annotated_steps:
                    math_cell = _md_table_cell(step.get("math") or "")
                    why_cell = _md_table_cell(step.get("why") or "")
                    lines.append(f"| {math_cell} | {why_cell} |")
                lines.append("")
            else:
                worked = (card.get("worked_example") or "").strip()
                if worked:
                    lines.append(f"**Worked Math:** {worked}")
                    lines.append("")

            trap_text = _single_line(card.get("common_trap_check") or "")
            if trap_text:
                lines.append(f"**⚠ Check / Trap:** {trap_text}")
                lines.append("")
    else:
        lines.append("## Condensed formulas, definitions & conditions")
        lines.append("")
        any_formula = False
        for sec in sections:
            highlights = _extract_formula_highlights(sec.get("guide") or "")
            if highlights:
                any_formula = True
                lines.append(f"### {sec['name']}")
                lines.append("")
                for snippet in highlights:
                    lines.append(snippet)
                    lines.append("")
        if not any_formula:
            lines.append(
                "_Add display equations (`$$...$$`) or import Exam Reference cards to populate this cheat sheet._"
            )
            lines.append("")

    lines.append("## Open Error Bank Traps")
    lines.append("")
    if open_errors:
        for err in open_errors:
            concept_label = err.get("concept_title") or "Module concept"
            verdict_note = f" · `{err['calibration_verdict']}`" if err.get("calibration_verdict") else ""
            guide_note = f" · Review: {err['guide_section_name']}" if err.get("guide_section_name") else ""
            lines.append(
                f"- **[{err['severity']}] {concept_label}** (`{err['error_tag']}`{verdict_note}): {_single_line(err['summary'])}{guide_note}"
            )
        lines.append("")
    else:
        lines.append("- _No open Error Bank traps for this module._")
        lines.append("")

    lines.append("## Dojo Gate readiness checklist")
    lines.append("")
    checks = gate["checks"]
    check_rows = [
        (checks["has_concepts"], f"Concept coverage mapped ({gate['concepts_total']} concept(s))"),
        (
            checks["all_concepts_mastered"],
            f"All concepts at mastery ≥ 4 ({gate['concepts_at_mastery_4']}/{gate['concepts_total']})",
        ),
        (checks["zero_open_p0"], f"Zero open P0 Error Bank entries ({gate['open_p0_count']} open)"),
        (checks["zero_decay_flags"], f"Zero active concept decay flags ({gate['decayed_count']} active)"),
        (
            checks["stripped_drill_passed"],
            f"At least 1 zero-hint stripped cold-start drill passed ({gate['stripped_passed_count']} passed)",
        ),
    ]
    for passed, label in check_rows:
        lines.append(f"- [{'x' if passed else ' '}] {label}")
    lines.append("")
    if gate["blocking_reasons"]:
        lines.append("**Blocking items:** " + " · ".join(gate["blocking_reasons"]))
        lines.append("")

    return "\n".join(lines).strip() + "\n"


def render_module_review(bundle: dict) -> str:
    mod = bundle["module"]
    sections = bundle["sections"]
    sources = bundle["sources"]
    concepts = bundle["concepts"]
    gate = bundle["dojo_gate"]

    lines: list[str] = [
        f"# {mod['name']} — Module package index",
        "",
        f"- **Course / Module:** {mod['course_name']} / {mod['name']}",
        f"- **Assessment status:** {mod['status']}",
        f"- **Next review due:** {mod['due'] or 'Not scheduled'}",
        f"- **Dojo Gate status:** `{gate['gate_status']}` ({gate['concepts_at_mastery_4']}/{gate['concepts_total']} concepts mastered)",
        f"- **Exported:** {bundle['generated_at']}",
        "",
        "## Package artifacts",
        "",
        "- **01 Instructional guide:** `instructional-guide.md`",
        "- **02 Worked problem companion:** `worked-problems.md`",
        "- **03 Exam reference guide:** `exam-reference.md`",
        "- **00 Package index:** `module-review.md`",
        "",
        "## Assigned sections & textbook references",
        "",
    ]

    if sections:
        for sec in sections:
            refs = ", ".join(sec["assigned_problems"]) if sec["assigned_problems"] else "None recorded"
            ready = "Guide ready" if (sec.get("guide") or "").strip() else "Draft empty"
            lines.append(f"- **{sec['name']}** ({ready}) — References: {refs}")
    else:
        lines.append("- _No sections recorded yet._")
    lines.append("")

    lines.append("## Source inventory")
    lines.append("")
    if sources:
        for src in sources:
            kb = max(1, (int(src.get("size") or 0) + 1023) // 1024)
            pages = f" · {src['page_count']} pages" if src.get("page_count") else ""
            lines.append(f"- `{src['filename']}` ({src['mime']}{pages} · {kb} KB)")
    else:
        lines.append("- _No source files attached._")
    lines.append("")

    lines.append("## Shared concept IDs")
    lines.append("")
    if concepts:
        for cn in concepts:
            lines.append(f"- `{cn['slug']}` — {cn['title']} (mastery {cn['mastery_score']:.1f}/5)")
    else:
        lines.append("- _No concepts registered yet._")
    lines.append("")

    if (mod.get("notes") or "").strip():
        lines.append("## Retrospective & revision notes")
        lines.append("")
        lines.append(mod["notes"].strip())
        lines.append("")

    return "\n".join(lines).strip() + "\n"


def render_document(
    c: sqlite3.Connection,
    module_id: int,
    doc_type: ExportDocType,
    *,
    include_solutions: bool = True,
) -> tuple[str, str]:
    """Render one module package document and return (filename, markdown_text)."""
    bundle = _load_module_bundle(c, module_id)
    if doc_type == "instructional-guide":
        text = render_instructional_guide(bundle, include_solutions=include_solutions)
    elif doc_type == "worked-problems":
        text = render_worked_problems(bundle, include_solutions=include_solutions)
    elif doc_type == "exam-reference":
        text = render_exam_reference(bundle)
    elif doc_type == "module-review":
        text = render_module_review(bundle)
    else:
        raise ValueError(f"Unsupported export document type: {doc_type}")
    return EXPORT_FILENAMES[doc_type], text


def build_package_zip(
    c: sqlite3.Connection,
    module_id: int,
    *,
    include_solutions: bool = True,
) -> tuple[str, bytes]:
    """Build a ZIP archive containing all 4 module package Markdown documents."""
    bundle = _load_module_bundle(c, module_id)
    slug = fsrs.slugify(bundle["module"]["name"])
    docs = {
        "instructional-guide.md": render_instructional_guide(bundle, include_solutions=include_solutions),
        "worked-problems.md": render_worked_problems(bundle, include_solutions=include_solutions),
        "exam-reference.md": render_exam_reference(bundle),
        "module-review.md": render_module_review(bundle),
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for filename, content in docs.items():
            zf.writestr(filename, content.encode("utf-8"))
    return f"{slug}-package.zip", buf.getvalue()
