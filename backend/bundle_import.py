"""Structured module-bundle (v1 & v2) validation, preview staging, SVG sanitization, and atomic importer."""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import sqlite3
import time
from typing import Any
from urllib.parse import unquote
import uuid
import xml.etree.ElementTree as ET
import zipfile

import answer_check
import db as db_store
import dojo_service
import fsrs
import pdf_utils

ROOT = Path(__file__).resolve().parents[1]
SCHEMA_V2_PATH = ROOT / "schemas" / "module-bundle.schema.json"
PROMPT_V2_PATH = ROOT / "docs" / "prompts" / "chatgpt-module-bundle-v2.md"

MAX_FILE_BYTES = 15 * 1024 * 1024
MAX_ZIP_TOTAL_BYTES = 64 * 1024 * 1024
MAX_ZIP_FILES = 200
STAGING_TTL_SECONDS = 24 * 3600

PREVIEW_ID_RE = re.compile(r"^[0-9a-f]{32}$")
ASSET_NAME_RE = re.compile(r"^(?!.*\.\.)(?:assets/)?[^/\\:*?\"<>|\r\n]+$")
CONTROL_CHAR_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
MD_LINK_RE = re.compile(r"(!?\[[^\]]*\])\(([^)\r\n]+)\)")

ALLOWED_ASSET_EXTS = {".pdf", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".txt", ".md"}
SAFE_SOURCE_MIMES = {
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/svg+xml",
    "text/plain",
    "text/markdown",
}
OS_JUNK_BASENAMES = {".ds_store", "thumbs.db", "desktop.ini"}
ANSWER_TYPE_CANONICAL = {
    "": "",
    "exact": "Exact",
    "numeric": "Numeric",
    "complex": "Complex",
    "expression": "Expression",
    "vector": "Vector",
    "matrix": "Matrix",
}
PROVENANCE_VALUES = {
    "student_selected",
    "instructor_marked",
    "official_key",
    "independently_verified",
    "unverified",
    "disputed",
}
FLAGGED_PROVENANCE = {"student_selected", "unverified", "disputed"}

DANGEROUS_SVG_TAGS = {
    "script",
    "foreignobject",
    "iframe",
    "object",
    "embed",
    "applet",
    "base",
    "link",
    "meta",
}
DANGEROUS_URL_PREFIXES = (
    "javascript:",
    "vbscript:",
    "data:text/html",
    "data:application/",
)

SAMPLE_MANIFEST_V2: dict[str, Any] = {
    "schema_version": 2,
    "course": "Applied Mathematics",
    "module": {
        "name": "Module 04 — Residue Calculus",
        "overview_markdown": (
            "Connects Laurent series expansions to contour integration via Cauchy's Residue Theorem, "
            "enabling rapid evaluation of real improper and trigonometric integrals."
        ),
        "learning_objectives": [
            "Classify isolated singularities (removable, pole of order m, essential).",
            "Compute residues at simple and higher-order poles without expanding the full Laurent series.",
            "Apply Cauchy's Residue Theorem to closed contours and semicircular indentations.",
        ],
        "instructions": "Read Chapter 6.1–6.3 and complete Homework 4 Questions 1–3.",
        "notes": "Focus on checking which poles lie strictly inside the chosen contour before summing residues.",
        "source_inventory": [
            {
                "filename": "assets/contour-semicircle.svg",
                "title": "Upper Half-Plane Semicircular Contour Diagram",
                "source_type": "diagram",
                "notes": "Schematic showing poles z = i (inside) and z = -i (outside).",
            },
            {
                "filename": "assets/hw04-q01.png",
                "title": "Homework 4 Question 1 Screenshot",
                "source_type": "hw_screenshot",
                "notes": "Legible original screenshot; independently verified.",
            },
        ],
    },
    "assets": [
        {
            "filename": "assets/contour-semicircle.svg",
            "role": "diagram",
            "caption": "Upper half-plane contour enclosing z = i",
        },
        {
            "filename": "assets/hw04-q01.png",
            "role": "hw_screenshot",
            "caption": "Homework 4 Question 1 original screenshot",
        },
    ],
    "sections": [
        {
            "name": "6.1 Residues at Simple and Higher-Order Poles",
            "assigned_problems": ["6.1.1", "6.1.3"],
            "guide_markdown": (
                "# Residues and Cauchy's Residue Theorem\n\n"
                "For a function $f(z)$ analytic inside and on a positively oriented simple closed contour $C$ "
                "except at isolated singularities $z_1, \\dots, z_k$ inside $C$:\n\n"
                "$$\n\\oint_C f(z)\\,dz = 2\\pi i \\sum_{j=1}^k \\operatorname{Res}(f, z_j)\n$$\n\n"
                "![Upper half-plane semicircular contour](assets/contour-semicircle.svg)\n\n"
                "## Simple Pole Formula\n\n"
                "If $z_0$ is a simple pole, then $\\operatorname{Res}(f, z_0) = \\lim_{z \\to z_0} (z - z_0) f(z)$.\n\n"
                "### Worked Example: Simple Pole Residue\n\n"
                "| Math | Why |\n"
                "| --- | --- |\n"
                "| $f(z) = \\frac{1}{z^2 + 1} = \\frac{1}{(z - i)(z + i)}$ | Factor denominator to isolate simple poles at $z = \\pm i$ |\n"
                "| $\\operatorname{Res}(f, i) = \\lim_{z \\to i}(z - i)\\frac{1}{(z - i)(z + i)}$ | Apply simple-pole residue limit at $z_0 = i$ |\n"
                "| $= \\frac{1}{2i} = -\\frac{i}{2}$ | Cancel $(z - i)$, substitute $z = i$, multiply by $i/i$ |"
            ),
            "exercises": [
                {
                    "label": "6.1.1",
                    "statement": "Compute $\\operatorname{Res}\\left(\\frac{1}{z^2 + 1}, i\\right)$.",
                    "anchor": "p. 214",
                    "source_file": "assets/contour-semicircle.svg",
                    "hint": "Factor $z^2 + 1 = (z - i)(z + i)$ first.",
                    "answer_type": "Complex",
                    "expected_answer": "-i/2",
                    "solution": "Factor $z^2 + 1 = (z - i)(z + i)$, so $\\lim_{z \\to i} \\frac{1}{z+i} = \\frac{1}{2i} = -\\frac{i}{2}$.",
                    "solution_steps": [
                        {
                            "math": "$z^2 + 1 = (z - i)(z + i)$",
                            "why": "Factor denominator to expose simple poles at $z = \\pm i$",
                        },
                        {
                            "math": "$\\operatorname{Res}(f, i) = \\lim_{z \\to i}(z - i)\\frac{1}{(z - i)(z + i)} = \\frac{1}{2i}$",
                            "why": "Cancel $(z - i)$ and evaluate at $z = i$",
                        },
                        {
                            "math": "$\\frac{1}{2i} \\cdot \\frac{i}{i} = -\\frac{i}{2}$",
                            "why": "Rationalize denominator using $i^2 = -1$",
                        },
                    ],
                    "answer_summary": "$-\\frac{i}{2}$",
                    "common_trap": "Sign error when converting $1/i = -i$.",
                    "uncertainties": [],
                }
            ],
        }
    ],
    "concepts": [
        {
            "slug": "isolated-singularities",
            "title": "Isolated Singularities",
            "description": "Classifying removable singularities, poles of order m, and essential singularities.",
            "guide_section": "6.1 Residues at Simple and Higher-Order Poles",
            "prerequisites": [],
        },
        {
            "slug": "cauchy-residue-theorem",
            "title": "Cauchy Residue Theorem",
            "description": "Evaluating closed contour integrals by summing residues of enclosed singularities.",
            "guide_section": "6.1 Residues at Simple and Higher-Order Poles",
            "prerequisites": ["isolated-singularities"],
        },
    ],
    "original_questions": [
        {
            "stable_id": "Module 04 — Homework 04 — Question 01",
            "label": "HW 4 Q1",
            "source": "Homework",
            "group_name": "Cauchy Residue Theorem",
            "concept": "cauchy-residue-theorem",
            "section": "6.1 Residues at Simple and Higher-Order Poles",
            "source_file": "assets/hw04-q01.png",
            "statement": (
                "Evaluate $\\oint_{|z|=2} \\frac{1}{z - 1}\\,dz$ traversed counterclockwise.\n\n"
                "![HW 4 Q1 original screenshot](assets/hw04-q01.png)"
            ),
            "solution": (
                "**GIVEN / FIND**\nContour $|z|=2$ (counterclockwise), integrand $f(z) = \\frac{1}{z-1}$.\n\n"
                "**METHOD SELECTION**\nSimple pole at $z_0 = 1$ lies strictly inside $|z| = 2$; apply Cauchy's Residue Theorem.\n\n"
                "**SOLUTION**\n$\\operatorname{Res}(f, 1) = \\lim_{z \\to 1}(z - 1)\\frac{1}{z - 1} = 1$, so "
                "$\\oint_{|z|=2} \\frac{1}{z-1}\\,dz = 2\\pi i (1) = 2\\pi i$.\n\n"
                "**ANSWER**\n$2\\pi i$\n\n"
                "**VERIFICATION**\nMatches Cauchy's Integral Formula with $g(z)=1$ evaluated at $z_0=1$.\n\n"
                "**COMMON TRAP**\nForgetting to verify $|z_0| < 2$ or dropping the factor of $2\\pi i$."
            ),
            "solution_steps": [
                {
                    "math": "$z_0 = 1,\\quad |1| = 1 < 2$",
                    "why": "Confirm the simple pole lies strictly inside $|z| = 2$",
                },
                {
                    "math": "$\\operatorname{Res}(f, 1) = \\lim_{z \\to 1}(z - 1)\\frac{1}{z - 1} = 1$",
                    "why": "Compute simple-pole residue by canceling $(z - 1)$",
                },
                {
                    "math": "$\\oint_{|z|=2} \\frac{1}{z - 1}\\,dz = 2\\pi i (1) = 2\\pi i$",
                    "why": "Apply Cauchy's Residue Theorem with $+2\\pi i$ (CCW)",
                },
            ],
            "answer_summary": "$2\\pi i$",
            "common_trap": "Forgetting to verify $|z_0| < 2$ or dropping the factor of $2\\pi i$.",
            "answer_provenance": "independently_verified",
            "answer_type": "Complex",
            "expected_answer": "2*pi*i",
            "uncertainties": [],
        }
    ],
    "sparring_drills": [
        {
            "label": "Cold-Start Pole Selection 1",
            "concept": "cauchy-residue-theorem",
            "group_name": "Cauchy Residue Theorem",
            "drill_tier": "apply",
            "scaffolding": "stripped",
            "statement": "Evaluate $\\oint_{|z|=1} \\frac{1}{(z - 1/2)(z - 3)}\\,dz$ oriented positively.",
            "solution": (
                "Only $z = 1/2$ lies inside $|z|=1$ ($z=3$ is outside). "
                "The residue at $z=1/2$ is $\\frac{1}{1/2 - 3} = -\\frac{2}{5}$. "
                "Multiplying by $2\\pi i$ gives $-\\frac{4\\pi i}{5}$."
            ),
            "solution_steps": [
                {
                    "math": "$|1/2| < 1 < |3|$",
                    "why": "Keep only the interior pole $z = 1/2$; exclude $z = 3$",
                },
                {
                    "math": "$\\operatorname{Res}(f, 1/2) = \\frac{1}{1/2 - 3} = -\\frac{2}{5}$",
                    "why": "Evaluate simple-pole residue at $z = 1/2$",
                },
                {
                    "math": "$2\\pi i\\left(-\\frac{2}{5}\\right) = -\\frac{4\\pi i}{5}$",
                    "why": "Multiply interior residue by $+2\\pi i$ (CCW)",
                },
            ],
            "answer_summary": "$-\\frac{4\\pi i}{5}$",
            "common_trap": "Including the exterior pole $z = 3$ inside the residue sum.",
            "rubric_checkpoints": [
                "Checks which poles lie inside |z|=1 and excludes z=3",
                "Computes simple-pole residue as -2/5",
                "Multiplies by 2*pi*i to obtain -4*pi*i/5",
            ],
            "answer_type": "Complex",
            "expected_answer": "-4*pi*i/5",
            "uncertainties": [],
        },
        {
            "label": "Cold-Start Classification Recall",
            "concept": "isolated-singularities",
            "group_name": "Isolated Singularities",
            "drill_tier": "recall",
            "scaffolding": "stripped",
            "statement": "Classify the singularity of $f(z) = \\frac{\\sin z}{z}$ at $z = 0$ and justify.",
            "solution": "$\\lim_{z \\to 0} \\frac{\\sin z}{z} = 1$ exists and is finite, so $z=0$ is a removable singularity.",
            "rubric_checkpoints": [
                "Identifies singularity as removable",
                "Verifies finite limit or Taylor series with no negative powers",
            ],
            "answer_type": "",
            "expected_answer": "",
            "uncertainties": [],
        },
    ],
    "exam_reference": [
        {
            "problem_type": "Closed Contour Integral via Cauchy's Residue Theorem",
            "concept": "cauchy-residue-theorem",
            "cue": "Closed contour $\\oint_C f(z)\\,dz$ with isolated poles",
            "key_formula": (
                "$$\\oint_C f(z)\\,dz = 2\\pi i \\sum_{z_j \\text{ inside } C} \\operatorname{Res}(f, z_j)$$\n"
                "Simple pole: $\\operatorname{Res}(f, z_0) = \\lim_{z \\to z_0}(z - z_0)f(z)$"
            ),
            "conditions": "$f$ analytic inside/on simple closed $C$ except finitely many interior poles; $+2\\pi i$ CCW, $-2\\pi i$ CW.",
            "annotated_steps": [
                {
                    "math": "$\\oint_{|z|=2} \\frac{1}{z^2 - 1}\\,dz = \\oint_{|z|=2} \\frac{1}{(z-1)(z+1)}\\,dz$",
                    "why": "Factor denominator to expose all isolated singularities",
                },
                {
                    "math": "$z_1 = 1,\\; z_2 = -1 \\implies |1| < 2,\\; |-1| < 2$",
                    "why": "Keep only poles strictly inside the contour $|z|=2$",
                },
                {
                    "math": "$\\operatorname{Res}(f, 1) = \\frac{1}{1+1} = \\frac{1}{2},\\quad \\operatorname{Res}(f, -1) = \\frac{1}{-1-1} = -\\frac{1}{2}$",
                    "why": "Evaluate each simple-pole residue via $\\lim_{z\\to z_0}(z-z_0)f(z)$",
                },
                {
                    "math": "$2\\pi i \\left(\\frac{1}{2} - \\frac{1}{2}\\right) = 0$",
                    "why": "Sum interior residues and multiply by $+2\\pi i$ (CCW)",
                },
            ],
            "common_trap_check": (
                "Excluding poles outside $C$ and checking contour orientation ($-2\\pi i$ if clockwise)."
            ),
        }
    ],
    "uncertainties": [],
}


class BundleValidationError(ValueError):
    """Raised when an uploaded bundle fails schema, zip, or asset validation."""

    def __init__(self, message: str, errors: list[str] | None = None):
        super().__init__(message)
        self.message = message
        self.errors = errors or [message]


def _load_schema_v2() -> dict[str, Any]:
    return json.loads(SCHEMA_V2_PATH.read_text(encoding="utf-8"))


def _matches_json_type(value: Any, expected: str) -> bool:
    if expected == "null":
        return value is None
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "string":
        return isinstance(value, str)
    if expected == "array":
        return isinstance(value, list)
    if expected == "object":
        return isinstance(value, dict)
    return False


def _validate_against_schema(instance: Any, schema: dict[str, Any], path: str = "$") -> list[str]:
    errors: list[str] = []
    if "type" in schema:
        allowed = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(_matches_json_type(instance, t) for t in allowed):
            errors.append(f"{path}: expected type {allowed}, got {type(instance).__name__}")
            return errors
    if "enum" in schema and instance not in schema["enum"]:
        errors.append(f"{path}: {instance!r} must be one of {schema['enum']}")
    if isinstance(instance, str):
        if "minLength" in schema and len(instance) < schema["minLength"]:
            errors.append(f"{path}: must not be empty (minLength {schema['minLength']})")
        if "pattern" in schema and not re.search(schema["pattern"], instance):
            errors.append(f"{path}: {instance!r} is not a valid safe filename/pattern")
    if isinstance(instance, (int, float)) and not isinstance(instance, bool):
        if "minimum" in schema and instance < schema["minimum"]:
            errors.append(f"{path}: {instance} < minimum {schema['minimum']}")
        if "maximum" in schema and instance > schema["maximum"]:
            errors.append(f"{path}: {instance} > maximum {schema['maximum']}")
    if isinstance(instance, list):
        if "minItems" in schema and len(instance) < schema["minItems"]:
            errors.append(f"{path}: must contain at least {schema['minItems']} item(s)")
        if "items" in schema:
            for idx, item in enumerate(instance):
                errors.extend(_validate_against_schema(item, schema["items"], f"{path}[{idx}]"))
    if isinstance(instance, dict):
        props = schema.get("properties", {})
        for req in schema.get("required", []):
            if req not in instance:
                errors.append(f"{path}: missing required key {req!r}")
        if schema.get("additionalProperties") is False:
            extra = sorted(set(instance) - set(props))
            if extra:
                errors.append(f"{path}: unexpected field(s) {extra}")
        for key, value in instance.items():
            if key in props:
                errors.extend(_validate_against_schema(value, props[key], f"{path}.{key}"))
    if "anyOf" in schema and not errors:
        branches = schema["anyOf"]
        branch_errors = [_validate_against_schema(instance, branch, path) for branch in branches]
        if not any(len(b_errs) == 0 for b_errs in branch_errors):
            summary = " OR ".join("; ".join(b_errs[:2]) for b_errs in branch_errors if b_errs)
            errors.append(f"{path}: failed anyOf constraint ({summary})")
    return errors


def validate_manifest_v2(manifest: Any) -> list[str]:
    """Validate a schema_version 2 manifest against schemas/module-bundle.schema.json."""
    return _validate_against_schema(manifest, _load_schema_v2(), "$")


def _local_tag(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1]
    return tag


def sanitize_svg(raw: bytes) -> bytes:
    """Strictly sanitize an SVG document by stripping scripts, active embeds, and event handlers."""
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise BundleValidationError("SVG file must be valid UTF-8 text") from exc

    if re.search(r"<!\s*(DOCTYPE|ENTITY)\b", text, flags=re.IGNORECASE):
        raise BundleValidationError("SVG containing DOCTYPE or ENTITY declarations is not permitted")

    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise BundleValidationError(f"Invalid SVG XML: {exc}") from exc

    if _local_tag(root.tag).lower() != "svg":
        raise BundleValidationError("SVG root element must be <svg>")

    def _clean_element(elem: ET.Element) -> None:
        # Remove dangerous child elements first
        for child in list(elem):
            child_name = _local_tag(child.tag).lower()
            if child_name in DANGEROUS_SVG_TAGS:
                elem.remove(child)
                continue
            if child_name == "style" and child.text:
                lower_css = child.text.lower()
                if any(tok in lower_css for tok in ("javascript:", "expression(", "@import", "vbscript:")):
                    elem.remove(child)
                    continue
            _clean_element(child)

        # Strip event handlers and dangerous URIs on attributes
        for attr_name in list(elem.attrib.keys()):
            local_attr = _local_tag(attr_name).lower()
            val = elem.attrib.get(attr_name, "")
            compact_val = re.sub(r"\s+", "", val).lower()
            if local_attr.startswith("on"):
                del elem.attrib[attr_name]
                continue
            if local_attr in {"href", "src", "action", "formaction"}:
                if any(compact_val.startswith(prefix) for prefix in DANGEROUS_URL_PREFIXES):
                    del elem.attrib[attr_name]
                    continue
            if local_attr == "style":
                if any(tok in compact_val for tok in ("javascript:", "expression(", "vbscript:", "url(data:text/html")):
                    del elem.attrib[attr_name]
                    continue

    _clean_element(root)
    ET.register_namespace("", "http://www.w3.org/2000/svg")
    ET.register_namespace("xlink", "http://www.w3.org/1999/xlink")
    return ET.tostring(root, encoding="utf-8", xml_declaration=False)


def normalize_asset_path(raw_path: str) -> str:
    """Validate and normalize a bundle asset path (only root filename or assets/<filename>)."""
    if not raw_path or not isinstance(raw_path, str):
        raise BundleValidationError("Asset path cannot be empty")
    cleaned = raw_path.strip()
    if cleaned.startswith("./"):
        cleaned = cleaned[2:]
    if (
        not cleaned
        or cleaned.startswith("/")
        or "\\" in cleaned
        or "\x00" in cleaned
        or any(ord(ch) < 32 for ch in cleaned)
    ):
        raise BundleValidationError(f"Unsafe asset path rejected: {raw_path!r}")
    posix = PurePosixPath(cleaned)
    parts = posix.parts
    if any(part in ("", ".", "..") for part in parts):
        raise BundleValidationError(f"Path traversal rejected in asset path: {raw_path!r}")
    if len(parts) == 1:
        filename = parts[0]
        if not ASSET_NAME_RE.fullmatch(filename):
            raise BundleValidationError(f"Invalid asset filename: {raw_path!r}")
        return filename
    if len(parts) == 2 and parts[0] == "assets":
        canonical = f"assets/{parts[1]}"
        if not ASSET_NAME_RE.fullmatch(canonical):
            raise BundleValidationError(f"Invalid asset filename: {raw_path!r}")
        return canonical
    raise BundleValidationError(
        f"Asset path must be '<filename>' or 'assets/<filename>', got {raw_path!r}"
    )


def detect_and_sanitize_asset(filename: str, raw: bytes) -> tuple[str, bytes]:
    """Verify supported file type by magic bytes or safe UTF-8 text (and sanitize SVG), returning (mime, safe_bytes)."""
    if not raw:
        raise BundleValidationError(f"Asset {filename!r} is empty")
    if len(raw) > MAX_FILE_BYTES:
        raise BundleValidationError(f"Asset {filename!r} exceeds 15 MiB limit")

    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_ASSET_EXTS:
        raise BundleValidationError(
            f"Unsupported asset extension for {filename!r} (allowed: PDF, PNG, JPEG, WEBP, SVG, TXT, MD)"
        )

    if ext in {".txt", ".md"}:
        if b"\x00" in raw:
            raise BundleValidationError(f"Text asset {filename!r} contains binary NUL bytes")
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise BundleValidationError(f"Text asset {filename!r} must be valid UTF-8 text") from exc
        mime = "text/markdown" if ext == ".md" else "text/plain"
        return mime, text.encode("utf-8")

    if raw.startswith(b"%PDF-"):
        return "application/pdf", raw
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", raw
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", raw
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp", raw
    if ext == ".svg":
        safe_svg = sanitize_svg(raw)
        return "image/svg+xml", safe_svg

    raise BundleValidationError(
        f"Asset {filename!r} content does not match a supported PDF/PNG/JPEG/WEBP/SVG/TXT/MD signature"
    )


def render_chatgpt_prompt(
    course_name: str | None = None,
    module_name: str | None = None,
    existing_concepts: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Render the translated Master Spec v2 ChatGPT prompt with active course/module context."""
    template = PROMPT_V2_PATH.read_text(encoding="utf-8")
    resolved_course = (course_name or "").strip() or "My Course"
    resolved_module = (module_name or "").strip() or "Current Module"

    concepts = existing_concepts or []
    if concepts:
        concept_lines = []
        for cn in concepts:
            mod_note = f" [{cn['module_name']}]" if cn.get("module_name") else ""
            concept_lines.append(f"- `{cn['slug']}` — {cn['title']}{mod_note}")
        concepts_block = "\n".join(concept_lines)
    else:
        concepts_block = "- None recorded yet in this course."

    rendered = (
        template.replace("{{COURSE_NAME}}", resolved_course)
        .replace("{{MODULE_NAME}}", resolved_module)
        .replace("{{EXISTING_CONCEPTS}}", concepts_block)
    )
    return {
        "prompt": rendered,
        "schema_version": 2,
        "course_name": resolved_course,
        "module_name": resolved_module,
        "existing_concept_count": len(concepts),
        "sample_manifest": SAMPLE_MANIFEST_V2,
    }


def _staging_root(db_path: Path) -> Path:
    return db_path.parent / "staging"


def cleanup_stale_staging(db_path: Path, max_age_seconds: int = STAGING_TTL_SECONDS) -> int:
    """Remove staged preview directories older than max_age_seconds."""
    root = _staging_root(db_path)
    if not root.is_dir():
        return 0
    cutoff = time.time() - max_age_seconds
    removed = 0
    for entry in root.iterdir():
        if not entry.is_dir():
            continue
        try:
            mtime = entry.stat().st_mtime
            if mtime < cutoff:
                shutil.rmtree(entry, ignore_errors=True)
                removed += 1
        except OSError:
            continue
    return removed


def _is_os_junk_entry(name: str) -> bool:
    """Identify macOS/Windows archive metadata junk that should be ignored silently."""
    posix = PurePosixPath(name)
    if any(part == "__MACOSX" for part in posix.parts):
        return True
    base = posix.name.lower()
    if base in OS_JUNK_BASENAMES or base.startswith("._"):
        return True
    return False


def _extract_zip_bundle(zip_bytes: bytes) -> tuple[dict[str, Any], dict[str, bytes], list[str]]:
    """Safely inspect and extract manifest.json + asset bytes from a ZIP archive."""
    if not zip_bytes:
        raise BundleValidationError("Uploaded ZIP archive is empty")
    try:
        zf = zipfile.ZipFile(io.BytesIO(zip_bytes))
    except zipfile.BadZipFile as exc:
        raise BundleValidationError("Uploaded file is not a valid ZIP archive") from exc

    with zf:
        infos = zf.infolist()
        if len(infos) > MAX_ZIP_FILES:
            raise BundleValidationError(f"ZIP archive contains too many entries (max {MAX_ZIP_FILES})")

        entries: list[tuple[zipfile.ZipInfo, str]] = []
        total_uncompressed = 0

        for info in infos:
            name = info.filename
            if _is_os_junk_entry(name):
                continue
            # Reject symlinks (POSIX mode 0o120000)
            unix_mode = (info.external_attr >> 16) & 0o170000
            if unix_mode == 0o120000:
                raise BundleValidationError(f"Symlink entries are not permitted in bundle: {name!r}")
            if info.is_dir():
                continue
            if name.startswith("/") or "\\" in name or "\x00" in name or any(ord(ch) < 32 for ch in name):
                raise BundleValidationError(f"Unsafe path in ZIP archive: {name!r}")
            posix = PurePosixPath(name)
            if any(part in ("..", "") for part in posix.parts):
                raise BundleValidationError(f"Path traversal rejected in ZIP archive: {name!r}")
            if info.file_size > MAX_FILE_BYTES:
                raise BundleValidationError(f"ZIP entry {name!r} exceeds 15 MiB limit")
            total_uncompressed += info.file_size
            if total_uncompressed > MAX_ZIP_TOTAL_BYTES:
                raise BundleValidationError("ZIP archive exceeds 64 MiB uncompressed limit")
            entries.append((info, name))

        if not entries:
            raise BundleValidationError("ZIP archive contains no files")

        # Allow an optional single top-level wrapper directory if manifest.json lives inside it
        raw_names = [name for _, name in entries]
        prefix = ""
        if "manifest.json" not in raw_names:
            first_segments = {PurePosixPath(n).parts[0] for n in raw_names}
            if len(first_segments) == 1:
                candidate = next(iter(first_segments)) + "/"
                if (candidate + "manifest.json") in raw_names:
                    prefix = candidate

        manifest_bytes: bytes | None = None
        extracted_files: dict[str, bytes] = {}
        skipped_extra_entries: list[str] = []

        for info, raw_name in entries:
            rel_name = raw_name[len(prefix) :] if prefix and raw_name.startswith(prefix) else raw_name
            data = zf.read(info)
            if len(data) > MAX_FILE_BYTES:
                raise BundleValidationError(f"ZIP entry {rel_name!r} exceeds 15 MiB limit")
            if rel_name == "manifest.json":
                manifest_bytes = data
                continue
            try:
                canonical = normalize_asset_path(rel_name)
            except BundleValidationError:
                # Safe non-traversal relative helper file outside root / assets/ (e.g. scripts/build.py)
                skipped_extra_entries.append(rel_name)
                continue
            extracted_files[canonical] = data

        if manifest_bytes is None:
            raise BundleValidationError("ZIP archive is missing required manifest.json at root")

    try:
        manifest = json.loads(manifest_bytes.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise BundleValidationError(f"manifest.json is not valid JSON: {exc}") from exc

    if not isinstance(manifest, dict):
        raise BundleValidationError("manifest.json must be a JSON object")

    return manifest, extracted_files, skipped_extra_entries


def _normalize_v1_manifest(manifest: dict[str, Any], target_module_name: str | None = None) -> dict[str, Any]:
    """Convert a legacy schema_version 1 bundle manifest into normalized v2 structure."""
    modules = manifest.get("modules")
    if not isinstance(modules, list) or not modules:
        raise BundleValidationError("Schema v1 bundle must include a non-empty 'modules' array")

    chosen = modules[0]
    if target_module_name:
        needle = target_module_name.strip().lower()
        for mod in modules:
            if isinstance(mod, dict) and str(mod.get("name") or "").strip().lower() == needle:
                chosen = mod
                break

    if not isinstance(chosen, dict) or not str(chosen.get("name") or "").strip():
        raise BundleValidationError("Schema v1 module entry is missing 'name'")

    v1_sources = chosen.get("sources") or []
    assets = []
    for src in v1_sources:
        canonical = normalize_asset_path(str(src))
        ext = Path(canonical).suffix.lower()
        role = "chapter_pdf" if ext == ".pdf" else "hw_screenshot"
        assets.append({"filename": canonical, "role": role, "caption": Path(canonical).name})

    sections = []
    for sec in chosen.get("sections") or []:
        sections.append(
            {
                "name": str(sec.get("name") or "").strip(),
                "assigned_problems": [str(x) for x in (sec.get("assigned_problems") or [])],
                "guide_markdown": str(sec.get("guide") or ""),
                "exercises": [],
            }
        )

    original_questions = []
    for q in chosen.get("questions") or []:
        src_kind = str(q.get("source") or "Homework")
        if src_kind not in ("Homework", "Quiz"):
            src_kind = "Homework"
        original_questions.append(
            {
                "stable_id": str(q.get("stable_id") or ""),
                "label": str(q.get("label") or "").strip(),
                "source": src_kind,
                "group_name": str(q.get("group_name") or "").strip(),
                "concept": str(q.get("concept") or q.get("group_name") or "").strip(),
                "section": str(q.get("section") or "").strip(),
                "source_file": str(q.get("source_file") or ""),
                "statement": str(q.get("statement") or ""),
                "solution": str(q.get("solution") or ""),
                "answer_provenance": str(q.get("answer_provenance") or "unverified"),
                "answer_type": str(q.get("answer_type") or ""),
                "expected_answer": str(q.get("expected_answer") or ""),
                "tolerance": float(q.get("tolerance") or 0),
                "uncertainties": [],
            }
        )

    return {
        "schema_version": 2,
        "course": manifest.get("course"),
        "module": {
            "name": str(chosen.get("name") or "").strip(),
            "overview_markdown": "",
            "learning_objectives": [],
            "instructions": str(chosen.get("instructions") or ""),
            "notes": str(chosen.get("notes") or ""),
            "source_inventory": [],
        },
        "assets": assets,
        "sections": sections,
        "concepts": [],
        "original_questions": original_questions,
        "sparring_drills": [],
        "exam_reference": [],
        "uncertainties": [],
    }


def _scan_control_chars(obj: Any, path: str = "$") -> list[str]:
    """Detect likely unescaped LaTeX control chars (e.g. \\f from \\frac or \\b from \\beta)."""
    hits: list[str] = []
    if isinstance(obj, str):
        if CONTROL_CHAR_RE.search(obj):
            hits.append(
                f"{path} contains ASCII control characters (often caused by unescaped LaTeX like \\frac or \\beta in JSON)."
            )
    elif isinstance(obj, list):
        for i, item in enumerate(obj):
            hits.extend(_scan_control_chars(item, f"{path}[{i}]"))
    elif isinstance(obj, dict):
        for k, v in obj.items():
            hits.extend(_scan_control_chars(v, f"{path}.{k}"))
    return hits


def _extract_referenced_asset_paths(text: str) -> list[str]:
    refs: list[str] = []
    for match in MD_LINK_RE.finditer(text or ""):
        raw_target = match.group(2).strip()
        if raw_target.startswith("<") and ">" in raw_target:
            url_part = raw_target[1 : raw_target.index(">")]
        else:
            url_part = raw_target.split()[0]
        if url_part.startswith(("http://", "https://", "/", "#", "mailto:")):
            continue
        cleaned = unquote(url_part)
        if cleaned.startswith("./"):
            cleaned = cleaned[2:]
        if cleaned.startswith("assets/"):
            refs.append(cleaned)
    return refs


def rewrite_asset_links(text: str, asset_lookup: dict[str, int]) -> str:
    """Rewrite Markdown image/file references to assets/<name> into /api/sources/<id>/file."""
    if not text or not asset_lookup:
        return text

    def _replace(match: re.Match[str]) -> str:
        label = match.group(1)
        raw_target = match.group(2).strip()
        title_suffix = ""
        if raw_target.startswith("<") and ">" in raw_target:
            end_idx = raw_target.index(">")
            url_part = raw_target[1:end_idx]
            title_suffix = raw_target[end_idx + 1 :]
        else:
            parts = raw_target.split(None, 1)
            url_part = parts[0]
            if len(parts) > 1:
                title_suffix = " " + parts[1]

        if url_part.startswith(("http://", "https://", "/", "#", "mailto:")):
            return match.group(0)

        candidate = unquote(url_part)
        if candidate.startswith("./"):
            candidate = candidate[2:]

        sid = (
            asset_lookup.get(candidate)
            or asset_lookup.get(candidate.lower())
            or asset_lookup.get(f"assets/{PurePosixPath(candidate).name}")
            or asset_lookup.get(PurePosixPath(candidate).name)
        )
        if sid is None:
            return match.group(0)
        return f"{label}(/api/sources/{sid}/file{title_suffix})"

    return MD_LINK_RE.sub(_replace, text)


def _normalize_v2_manifest(raw_manifest: dict[str, Any]) -> dict[str, Any]:
    """Apply safe, non-destructive normalization for common LLM JSON quirks before strict v2 validation."""
    manifest = json.loads(json.dumps(raw_manifest))

    def _null_to_empty_str(obj: dict[str, Any], keys: tuple[str, ...]) -> None:
        for k in keys:
            if k in obj and obj[k] is None:
                obj[k] = ""

    def _null_to_empty_list(obj: dict[str, Any], keys: tuple[str, ...]) -> None:
        for k in keys:
            if k in obj and obj[k] is None:
                obj[k] = []

    def _clean_answer_fields(obj: dict[str, Any]) -> None:
        _null_to_empty_str(obj, ("answer_type", "expected_answer"))
        if isinstance(obj.get("answer_type"), str):
            norm = ANSWER_TYPE_CANONICAL.get(obj["answer_type"].strip().lower())
            if norm is not None:
                obj["answer_type"] = norm
        if isinstance(obj.get("expected_answer"), (int, float)) and not isinstance(obj.get("expected_answer"), bool):
            obj["expected_answer"] = str(obj["expected_answer"])
        if "tolerance" in obj and obj["tolerance"] is None:
            obj["tolerance"] = 0

    _null_to_empty_list(
        manifest,
        ("assets", "sections", "concepts", "original_questions", "sparring_drills", "exam_reference", "uncertainties"),
    )

    mod = manifest.get("module")
    if isinstance(mod, dict):
        _null_to_empty_str(mod, ("overview_markdown", "instructions", "notes"))
        _null_to_empty_list(mod, ("learning_objectives", "source_inventory"))
        if isinstance(mod.get("source_inventory"), list):
            for item in mod["source_inventory"]:
                if isinstance(item, dict):
                    _null_to_empty_str(item, ("notes",))

    if isinstance(manifest.get("assets"), list):
        for asset in manifest["assets"]:
            if isinstance(asset, dict):
                _null_to_empty_str(asset, ("caption",))

    if isinstance(manifest.get("sections"), list):
        for sec in manifest["sections"]:
            if not isinstance(sec, dict):
                continue
            _null_to_empty_str(sec, ("guide_markdown",))
            _null_to_empty_list(sec, ("assigned_problems", "exercises"))
            if isinstance(sec.get("exercises"), list):
                for ex in sec["exercises"]:
                    if not isinstance(ex, dict):
                        continue
                    _null_to_empty_str(ex, ("anchor", "source_file", "hint", "solution", "answer_summary", "common_trap"))
                    _null_to_empty_list(ex, ("solution_steps", "uncertainties"))
                    _clean_answer_fields(ex)

    if isinstance(manifest.get("concepts"), list):
        for c_item in manifest["concepts"]:
            if not isinstance(c_item, dict):
                continue
            if "slug" in c_item and c_item["slug"] is None:
                del c_item["slug"]
            _null_to_empty_str(c_item, ("description", "guide_section"))
            _null_to_empty_list(c_item, ("prerequisites",))

    if isinstance(manifest.get("original_questions"), list):
        for q in manifest["original_questions"]:
            if not isinstance(q, dict):
                continue
            _null_to_empty_str(q, ("stable_id", "group_name", "concept", "section", "source_file", "solution", "answer_summary", "common_trap"))
            _null_to_empty_list(q, ("solution_steps", "uncertainties"))
            if "answer_provenance" in q and q["answer_provenance"] is None:
                q["answer_provenance"] = "unverified"
            _clean_answer_fields(q)

    if isinstance(manifest.get("sparring_drills"), list):
        for d in manifest["sparring_drills"]:
            if not isinstance(d, dict):
                continue
            _null_to_empty_str(d, ("concept", "group_name", "solution", "answer_summary", "common_trap"))
            _null_to_empty_list(d, ("solution_steps", "rubric_checkpoints", "uncertainties"))
            _clean_answer_fields(d)

    if isinstance(manifest.get("exam_reference"), list):
        for card in manifest["exam_reference"]:
            if isinstance(card, dict):
                _null_to_empty_str(
                    card,
                    (
                        "concept",
                        "cue",
                        "conditions",
                        "when_you_see_it",
                        "what_it_means",
                        "worked_example",
                    ),
                )
                _null_to_empty_list(card, ("do_this_in_order", "annotated_steps"))

    return manifest


def _collect_manifest_asset_refs(manifest: dict[str, Any]) -> set[str]:
    """Collect normalized asset path keys referenced anywhere in manifest.json."""
    raw_refs: list[str] = []

    for entry in manifest.get("assets") or []:
        if isinstance(entry, dict) and entry.get("filename"):
            raw_refs.append(str(entry["filename"]).strip())

    mod = manifest.get("module") or {}
    if isinstance(mod, dict):
        for inv in mod.get("source_inventory") or []:
            if isinstance(inv, dict) and inv.get("filename"):
                raw_refs.append(str(inv["filename"]).strip())
        for field in ("overview_markdown", "instructions", "notes"):
            raw_refs.extend(_extract_referenced_asset_paths(str(mod.get(field) or "")))

    for sec in manifest.get("sections") or []:
        if not isinstance(sec, dict):
            continue
        raw_refs.extend(_extract_referenced_asset_paths(str(sec.get("guide_markdown") or "")))
        for ex in sec.get("exercises") or []:
            if not isinstance(ex, dict):
                continue
            if ex.get("source_file"):
                raw_refs.append(str(ex["source_file"]).strip())
            raw_refs.extend(_extract_referenced_asset_paths(str(ex.get("statement") or "")))
            raw_refs.extend(_extract_referenced_asset_paths(str(ex.get("solution") or "")))
            raw_refs.extend(_extract_referenced_asset_paths(str(ex.get("answer_summary") or "")))
            raw_refs.extend(_extract_referenced_asset_paths(str(ex.get("common_trap") or "")))
            for sstep in ex.get("solution_steps") or []:
                if isinstance(sstep, dict):
                    raw_refs.extend(_extract_referenced_asset_paths(str(sstep.get("math") or "")))
                    raw_refs.extend(_extract_referenced_asset_paths(str(sstep.get("why") or "")))

    for q in manifest.get("original_questions") or []:
        if not isinstance(q, dict):
            continue
        if q.get("source_file"):
            raw_refs.append(str(q["source_file"]).strip())
        raw_refs.extend(_extract_referenced_asset_paths(str(q.get("statement") or "")))
        raw_refs.extend(_extract_referenced_asset_paths(str(q.get("solution") or "")))
        raw_refs.extend(_extract_referenced_asset_paths(str(q.get("answer_summary") or "")))
        raw_refs.extend(_extract_referenced_asset_paths(str(q.get("common_trap") or "")))
        for sstep in q.get("solution_steps") or []:
            if isinstance(sstep, dict):
                raw_refs.extend(_extract_referenced_asset_paths(str(sstep.get("math") or "")))
                raw_refs.extend(_extract_referenced_asset_paths(str(sstep.get("why") or "")))

    for d in manifest.get("sparring_drills") or []:
        if not isinstance(d, dict):
            continue
        raw_refs.extend(_extract_referenced_asset_paths(str(d.get("statement") or "")))
        raw_refs.extend(_extract_referenced_asset_paths(str(d.get("solution") or "")))
        raw_refs.extend(_extract_referenced_asset_paths(str(d.get("answer_summary") or "")))
        raw_refs.extend(_extract_referenced_asset_paths(str(d.get("common_trap") or "")))
        for sstep in d.get("solution_steps") or []:
            if isinstance(sstep, dict):
                raw_refs.extend(_extract_referenced_asset_paths(str(sstep.get("math") or "")))
                raw_refs.extend(_extract_referenced_asset_paths(str(sstep.get("why") or "")))

    for card in manifest.get("exam_reference") or []:
        if not isinstance(card, dict):
            continue
        for field in (
            "cue",
            "conditions",
            "when_you_see_it",
            "what_it_means",
            "key_formula",
            "worked_example",
            "common_trap_check",
        ):
            raw_refs.extend(_extract_referenced_asset_paths(str(card.get(field) or "")))
        for step in card.get("do_this_in_order") or []:
            raw_refs.extend(_extract_referenced_asset_paths(str(step or "")))
        for astep in card.get("annotated_steps") or []:
            if isinstance(astep, dict):
                raw_refs.extend(_extract_referenced_asset_paths(str(astep.get("math") or "")))
                raw_refs.extend(_extract_referenced_asset_paths(str(astep.get("why") or "")))

    canonical_refs: list[str] = []
    for ref in raw_refs:
        try:
            canonical_refs.append(normalize_asset_path(ref))
        except BundleValidationError:
            continue
    return _build_asset_path_keys(canonical_refs)


def _build_asset_path_keys(canonical_paths: list[str]) -> set[str]:
    keys: set[str] = set()
    for p in canonical_paths:
        keys.add(p)
        keys.add(p.lower())
        base = PurePosixPath(p).name
        keys.add(base)
        keys.add(base.lower())
        keys.add(f"assets/{base}")
        keys.add(f"assets/{base}".lower())
    return keys


def stage_and_preview_bundle(
    conn: sqlite3.Connection,
    db_path: Path,
    module_id: int,
    *,
    zip_bytes: bytes | None = None,
    manifest_raw: str | None = None,
    sidecar_files: list[tuple[str, bytes]] | None = None,
) -> dict[str, Any]:
    """Validate, stage, and generate an inspectable Preview & Approve summary for a v1/v2 bundle."""
    cleanup_stale_staging(db_path)

    mod_row = conn.execute(
        "SELECT m.*, co.name AS course_name FROM module m JOIN course co ON co.id=m.course_id WHERE m.id=?",
        (module_id,),
    ).fetchone()
    if not mod_row:
        raise KeyError("Module not found")
    mod = dict(mod_row)
    course_id = int(mod["course_id"])

    raw_assets: dict[str, bytes] = {}
    skipped_extra_entries: list[str] = []
    if zip_bytes is not None:
        raw_manifest, raw_assets, skipped_extra_entries = _extract_zip_bundle(zip_bytes)
    elif manifest_raw is not None:
        try:
            raw_manifest = json.loads(manifest_raw.strip())
        except json.JSONDecodeError as exc:
            raise BundleValidationError(f"Invalid manifest JSON: {exc}") from exc
        if not isinstance(raw_manifest, dict):
            raise BundleValidationError("Manifest must be a JSON object")
        for sc_name, sc_bytes in sidecar_files or []:
            canonical = normalize_asset_path(Path(sc_name or "asset").name)
            raw_assets[f"assets/{PurePosixPath(canonical).name}"] = sc_bytes
    else:
        raise BundleValidationError("Provide either a module-bundle.zip file or manifest.json content")

    version = raw_manifest.get("schema_version")
    if version == 1:
        source_schema_version = 1
        manifest = _normalize_v1_manifest(raw_manifest, target_module_name=mod["name"])
    elif version == 2:
        source_schema_version = 2
        normalized_manifest = _normalize_v2_manifest(raw_manifest)
        errors = validate_manifest_v2(normalized_manifest)
        if errors:
            raise BundleValidationError(
                "Manifest failed v2 schema validation: " + "; ".join(errors[:5]),
                errors=errors,
            )
        manifest = normalized_manifest
    else:
        raise BundleValidationError(
            f"Unsupported schema_version: {version!r}. Expected 2 (or legacy 1)."
        )

    # Validate & sanitize every provided binary/text asset
    staged_assets_meta: list[dict[str, Any]] = []
    sanitized_blobs: dict[str, bytes] = {}
    declared_assets = manifest.get("assets") or []
    declared_by_path: dict[str, dict[str, Any]] = {}
    for entry in declared_assets:
        canonical = normalize_asset_path(entry["filename"])
        declared_by_path[canonical] = entry

    referenced_asset_keys = _collect_manifest_asset_refs(manifest)
    all_canonical_paths = list(dict.fromkeys([*declared_by_path.keys(), *raw_assets.keys()]))
    # Map basename -> raw_assets key for flexible matching between assets/foo.png and foo.png
    raw_by_basename: dict[str, str] = {}
    for rk in raw_assets:
        base = PurePosixPath(rk).name
        raw_by_basename.setdefault(base, rk)
        raw_by_basename.setdefault(base.lower(), rk)

    warnings: list[str] = []
    warnings.extend(_scan_control_chars(manifest))
    for extra_path in skipped_extra_entries:
        warnings.append(
            f"Skipped unreferenced extra file {extra_path!r} outside root/assets/."
        )

    seen_stage_paths: set[str] = set()
    for path_key in all_canonical_paths:
        base = PurePosixPath(path_key).name
        matched_raw_key = None
        if path_key in raw_assets:
            matched_raw_key = path_key
        elif f"assets/{base}" in raw_assets:
            matched_raw_key = f"assets/{base}"
        elif base in raw_assets:
            matched_raw_key = base
        elif base.lower() in raw_by_basename:
            matched_raw_key = raw_by_basename[base.lower()]

        decl = declared_by_path.get(path_key) or declared_by_path.get(f"assets/{base}") or declared_by_path.get(base)
        canonical_display = decl["filename"] if decl else path_key
        norm_display = normalize_asset_path(canonical_display)
        if norm_display in seen_stage_paths:
            continue
        seen_stage_paths.add(norm_display)

        is_referenced = bool(decl) or (
            norm_display.lower() in referenced_asset_keys
            or base.lower() in referenced_asset_keys
        )
        role = (decl or {}).get("role") or (
            "chapter_pdf" if Path(norm_display).suffix.lower() == ".pdf" else "other"
        )
        caption = (decl or {}).get("caption") or ""

        if matched_raw_key is not None:
            try:
                mime, safe_bytes = detect_and_sanitize_asset(norm_display, raw_assets[matched_raw_key])
            except BundleValidationError as err:
                if not is_referenced:
                    warnings.append(
                        f"Skipped unreferenced helper file {norm_display!r}: {err.message}"
                    )
                    continue
                raise
            digest = hashlib.sha256(safe_bytes).hexdigest()
            sanitized_blobs[norm_display] = safe_bytes
            staged_assets_meta.append(
                {
                    "filename": PurePosixPath(norm_display).name,
                    "canonical_path": norm_display,
                    "role": role,
                    "caption": caption,
                    "mime": mime,
                    "size": len(safe_bytes),
                    "digest": digest,
                    "present": True,
                }
            )
        else:
            staged_assets_meta.append(
                {
                    "filename": PurePosixPath(norm_display).name,
                    "canonical_path": norm_display,
                    "role": role,
                    "caption": caption,
                    "mime": "",
                    "size": 0,
                    "digest": "",
                    "present": False,
                }
            )
            warnings.append(f"Declared asset {norm_display!r} is missing from uploaded files.")

    present_keys = _build_asset_path_keys(
        [a["canonical_path"] for a in staged_assets_meta if a["present"]]
    )
    existing_sources = db_store.rows(
        conn, "SELECT id, filename FROM source_file WHERE module_id=?", (module_id,)
    )
    existing_source_names = {s["filename"].lower() for s in existing_sources}

    # Check existing sections in module
    existing_sections = db_store.rows(
        conn, "SELECT id, name, guide FROM section WHERE module_id=? ORDER BY id", (module_id,)
    )
    existing_sec_by_name = {s["name"].strip().lower(): s for s in existing_sections}

    # Check existing concepts in course
    existing_concepts = db_store.rows(
        conn, "SELECT id, slug, title FROM concept_node WHERE course_id=?", (course_id,)
    )
    existing_concept_slugs = {c["slug"] for c in existing_concepts}
    existing_concept_titles = {c["title"].strip().lower() for c in existing_concepts}

    uncertainties: list[dict[str, str]] = []
    for msg in manifest.get("uncertainties") or []:
        if str(msg).strip():
            uncertainties.append(
                {"scope": "bundle", "label": "Module bundle", "message": str(msg).strip(), "severity": "warning"}
            )

    # Preview sections
    preview_sections: list[dict[str, Any]] = []
    new_sections_count = 0
    existing_guides_count = 0
    total_exercises = 0
    for idx, sec in enumerate(manifest.get("sections") or []):
        name = sec["name"].strip()
        existing = existing_sec_by_name.get(name.lower())
        has_existing_guide = bool(existing and (existing.get("guide") or "").strip())
        if not existing:
            new_sections_count += 1
        elif has_existing_guide:
            existing_guides_count += 1
        guide_md = sec.get("guide_markdown") or ""
        for ref in _extract_referenced_asset_paths(guide_md):
            if ref.lower() not in present_keys and PurePosixPath(ref).name.lower() not in existing_source_names:
                warnings.append(f"Section {name!r} references missing asset {ref!r}.")
        exs = sec.get("exercises") or []
        total_exercises += len(exs)
        for ex in exs:
            for u in ex.get("uncertainties") or []:
                if str(u).strip():
                    uncertainties.append(
                        {
                            "scope": "exercise",
                            "label": f"{name} — Ex {ex['label']}",
                            "message": str(u).strip(),
                            "severity": "warning",
                        }
                    )
        excerpt = guide_md.strip().splitlines()[0][:160] if guide_md.strip() else ""
        preview_sections.append(
            {
                "index": idx,
                "name": name,
                "assigned_problems": sec.get("assigned_problems") or [],
                "guide_markdown": guide_md,
                "guide_excerpt": excerpt,
                "exercises_count": len(exs),
                "exercises": exs,
                "existing_section_id": existing["id"] if existing else None,
                "has_existing_guide": has_existing_guide,
            }
        )

    if existing_guides_count > 0:
        warnings.append(
            f"{existing_guides_count} section(s) already have a saved guide. "
            "Under 'Keep existing guides' they will be preserved; choose 'Overwrite existing guides' to replace them (a revision snapshot is saved first)."
        )

    if total_exercises > 0 and not any(a["present"] for a in staged_assets_meta) and not existing_sources:
        warnings.append(
            f"Bundle includes {total_exercises} textbook exercise(s) but no PDF/image source is attached or uploaded in this module; "
            "attach a source file to save textbook exercises."
        )

    # Preview concepts & prerequisite resolution check
    raw_concepts = manifest.get("concepts") or []
    bundle_concept_keys: set[str] = set()
    for c_item in raw_concepts:
        c_slug = fsrs.slugify(c_item.get("slug") or c_item["title"])
        bundle_concept_keys.add(c_slug)
        bundle_concept_keys.add(c_item["title"].strip().lower())

    preview_concepts: list[dict[str, Any]] = []
    new_concepts_count = 0
    edge_count = 0
    for idx, c_item in enumerate(raw_concepts):
        title = c_item["title"].strip()
        slug = fsrs.slugify(c_item.get("slug") or title)
        exists_in_course = slug in existing_concept_slugs or title.lower() in existing_concept_titles
        if not exists_in_course:
            new_concepts_count += 1
        prereqs = [str(p).strip() for p in (c_item.get("prerequisites") or []) if str(p).strip()]
        for pre in prereqs:
            edge_count += 1
            pre_slug = fsrs.slugify(pre)
            if (
                pre_slug not in bundle_concept_keys
                and pre.lower() not in bundle_concept_keys
                and pre_slug not in existing_concept_slugs
                and pre.lower() not in existing_concept_titles
            ):
                warnings.append(
                    f"Concept {title!r} references prerequisite {pre!r}, which is not in this bundle or existing course concepts (edge will be skipped)."
                )
        preview_concepts.append(
            {
                "index": idx,
                "slug": slug,
                "title": title,
                "description": c_item.get("description") or "",
                "guide_section": c_item.get("guide_section") or "",
                "prerequisites": prereqs,
                "exists_in_course": exists_in_course,
            }
        )

    # Preview original questions
    preview_questions: list[dict[str, Any]] = []
    for idx, q in enumerate(manifest.get("original_questions") or []):
        prov = q.get("answer_provenance") or "unverified"
        q_uncertainties = [str(u).strip() for u in (q.get("uncertainties") or []) if str(u).strip()]
        src_file = (q.get("source_file") or "").strip()
        if src_file:
            if (
                src_file.lower() not in present_keys
                and PurePosixPath(src_file).name.lower() not in existing_source_names
            ):
                warnings.append(f"Question {q['label']!r} references missing source_file {src_file!r}.")
        for ref in _extract_referenced_asset_paths(q.get("statement") or ""):
            if ref.lower() not in present_keys and PurePosixPath(ref).name.lower() not in existing_source_names:
                warnings.append(f"Question {q['label']!r} embeds missing image {ref!r}.")
        for u in q_uncertainties:
            uncertainties.append(
                {
                    "scope": "original_question",
                    "label": q["label"],
                    "message": u,
                    "severity": "warning",
                }
            )
        if prov == "disputed":
            uncertainties.append(
                {
                    "scope": "original_question",
                    "label": q["label"],
                    "message": "Disputed answer key: derivation conflicts with marked/official key. Review carefully before approving.",
                    "severity": "error",
                }
            )
        elif prov in ("student_selected", "unverified"):
            uncertainties.append(
                {
                    "scope": "original_question",
                    "label": q["label"],
                    "message": f"Answer provenance is '{prov}' — verify solution accuracy.",
                    "severity": "info",
                }
            )
        preview_questions.append(
            {
                "index": idx,
                "stable_id": q.get("stable_id") or "",
                "label": q["label"],
                "source": q.get("source") or "Homework",
                "group_name": q.get("group_name") or q.get("concept") or mod["name"],
                "concept": q.get("concept") or "",
                "section": q.get("section") or "",
                "source_file": src_file,
                "statement": q["statement"],
                "solution": q.get("solution") or "",
                "solution_steps": [
                    {"math": str(st.get("math") or ""), "why": str(st.get("why") or "")}
                    for st in (q.get("solution_steps") or [])
                    if isinstance(st, dict)
                ],
                "answer_summary": q.get("answer_summary") or "",
                "common_trap": q.get("common_trap") or "",
                "answer_provenance": prov,
                "answer_type": q.get("answer_type") or "",
                "expected_answer": q.get("expected_answer") or "",
                "tolerance": float(q.get("tolerance") or 0),
                "uncertainties": q_uncertainties,
            }
        )

    # Preview sparring drills
    preview_drills: list[dict[str, Any]] = []
    for idx, d in enumerate(manifest.get("sparring_drills") or []):
        d_uncertainties = [str(u).strip() for u in (d.get("uncertainties") or []) if str(u).strip()]
        for u in d_uncertainties:
            uncertainties.append(
                {
                    "scope": "sparring_drill",
                    "label": d["label"],
                    "message": u,
                    "severity": "warning",
                }
            )
        preview_drills.append(
            {
                "index": idx,
                "label": d["label"],
                "concept": d.get("concept") or "",
                "group_name": d.get("group_name") or d.get("concept") or mod["name"],
                "drill_tier": d["drill_tier"],
                "scaffolding": d["scaffolding"],
                "statement": d["statement"],
                "solution": d.get("solution") or "",
                "solution_steps": [
                    {"math": str(st.get("math") or ""), "why": str(st.get("why") or "")}
                    for st in (d.get("solution_steps") or [])
                    if isinstance(st, dict)
                ],
                "answer_summary": d.get("answer_summary") or "",
                "common_trap": d.get("common_trap") or "",
                "rubric_checkpoints": d.get("rubric_checkpoints") or [],
                "answer_type": d.get("answer_type") or "",
                "expected_answer": d.get("expected_answer") or "",
                "tolerance": float(d.get("tolerance") or 0),
                "uncertainties": d_uncertainties,
            }
        )

    # Preview Mode D Exam Reference cards
    preview_exam_ref: list[dict[str, Any]] = []
    for idx, card in enumerate(manifest.get("exam_reference") or []):
        annotated_steps: list[dict[str, str]] = []
        for astep in card.get("annotated_steps") or []:
            if isinstance(astep, dict):
                annotated_steps.append(
                    {
                        "math": str(astep.get("math") or ""),
                        "why": str(astep.get("why") or ""),
                    }
                )
        preview_exam_ref.append(
            {
                "index": idx,
                "problem_type": card["problem_type"],
                "concept": card.get("concept") or "",
                "cue": card.get("cue") or "",
                "conditions": card.get("conditions") or "",
                "annotated_steps": annotated_steps,
                "when_you_see_it": card.get("when_you_see_it") or "",
                "what_it_means": card.get("what_it_means") or "",
                "key_formula": card.get("key_formula") or "",
                "do_this_in_order": card.get("do_this_in_order") or [],
                "worked_example": card.get("worked_example") or "",
                "common_trap_check": card.get("common_trap_check") or "",
            }
        )

    # Persist staged bundle on disk
    preview_id = uuid.uuid4().hex
    stage_dir = _staging_root(db_path) / preview_id
    files_dir = stage_dir / "files"
    files_dir.mkdir(parents=True, exist_ok=True)

    staged_file_records: list[dict[str, Any]] = []
    for idx, asset_meta in enumerate(staged_assets_meta):
        if not asset_meta["present"]:
            continue
        blob_bytes = sanitized_blobs[asset_meta["canonical_path"]]
        rel_stage_name = f"asset_{idx}.bin"
        (files_dir / rel_stage_name).write_bytes(blob_bytes)
        staged_file_records.append(
            {
                **asset_meta,
                "staged_file": rel_stage_name,
            }
        )

    meta_payload = {
        "preview_id": preview_id,
        "module_id": module_id,
        "course_id": course_id,
        "schema_version": source_schema_version,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "manifest": manifest,
        "staged_assets": staged_file_records,
    }
    (stage_dir / "meta.json").write_text(
        json.dumps(meta_payload, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    counts = {
        "sections": len(preview_sections),
        "new_sections": new_sections_count,
        "existing_sections_with_guide": existing_guides_count,
        "exercises": total_exercises,
        "concepts": len(preview_concepts),
        "new_concepts": new_concepts_count,
        "edges": edge_count,
        "original_questions": len(preview_questions),
        "sparring_drills": len(preview_drills),
        "exam_reference": len(preview_exam_ref),
        "assets": sum(1 for a in staged_assets_meta if a["present"]),
        "missing_assets": sum(1 for a in staged_assets_meta if not a["present"]),
    }

    return {
        "preview_id": preview_id,
        "schema_version": source_schema_version,
        "course": manifest.get("course") or mod["course_name"],
        "module": manifest["module"],
        "counts": counts,
        "sections": preview_sections,
        "concepts": preview_concepts,
        "original_questions": preview_questions,
        "sparring_drills": preview_drills,
        "exam_reference": preview_exam_ref,
        "assets": staged_assets_meta,
        "warnings": list(dict.fromkeys(warnings)),
        "uncertainties": uncertainties,
    }


def _safe_validate_expected(answer_type: str, expected_answer: str, warnings: list[str], label: str) -> tuple[str, str]:
    cleaned = (expected_answer or "").strip()
    if not cleaned:
        return answer_type or "", ""
    resolved_type = answer_type or "Exact"
    try:
        answer_check.validate_expected(cleaned, resolved_type)
        return resolved_type, cleaned
    except (ValueError, SyntaxError, ArithmeticError, TypeError):
        warnings.append(
            f"{label}: expected_answer {cleaned!r} could not be parsed as {resolved_type}; saved question without deterministic expected answer."
        )
        return "", ""


def commit_staged_bundle(
    conn: sqlite3.Connection,
    db_path: Path,
    module_id: int,
    *,
    preview_id: str,
    merge_policy: str = "safe_merge",
    include_sections: bool = True,
    include_concepts: bool = True,
    include_original_questions: bool = True,
    include_sparring_drills: bool = True,
    include_exam_reference: bool = True,
    question_overrides: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Atomically import a previously staged preview bundle into the target module."""
    if not PREVIEW_ID_RE.fullmatch(preview_id or ""):
        raise BundleValidationError("Invalid preview_id format")
    if merge_policy not in ("safe_merge", "overwrite_guides"):
        raise BundleValidationError("merge_policy must be 'safe_merge' or 'overwrite_guides'")

    stage_dir = _staging_root(db_path) / preview_id
    meta_path = stage_dir / "meta.json"
    if not meta_path.is_file():
        raise FileNotFoundError("Staged bundle preview not found or expired")

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if int(meta["module_id"]) != int(module_id):
        raise BundleValidationError("Staged preview belongs to a different module")

    mod_row = conn.execute("SELECT * FROM module WHERE id=?", (module_id,)).fetchone()
    if not mod_row:
        raise KeyError("Module not found")
    mod = dict(mod_row)
    course_id = int(mod["course_id"])
    manifest: dict[str, Any] = meta["manifest"]
    overrides = question_overrides or {}

    created = {
        "assets": 0,
        "sections": 0,
        "guides": 0,
        "exercises": 0,
        "concepts": 0,
        "edges": 0,
        "original_questions": 0,
        "sparring_drills": 0,
        "exam_reference": 0,
    }
    updated = {
        "guides": 0,
        "exam_reference": 0,
    }
    skipped = {
        "assets": 0,
        "guides": 0,
        "exercises": 0,
        "concepts": 0,
        "edges": 0,
        "original_questions": 0,
        "sparring_drills": 0,
        "exam_reference": 0,
    }
    warnings: list[str] = []

    # 1. Persist bundled assets into content-addressed blobs & source_file rows
    asset_lookup: dict[str, int] = {}
    chapter_pdf_source_id: int | None = None
    first_media_source_id: int | None = None
    first_bundle_source_id: int | None = None
    files_dir = stage_dir / "files"

    # Also register existing module sources by filename for fallback resolution
    existing_sources = db_store.rows(
        conn, "SELECT id, filename, mime FROM source_file WHERE module_id=? ORDER BY id", (module_id,)
    )
    for src in existing_sources:
        fname = src["filename"]
        asset_lookup.setdefault(fname, src["id"])
        asset_lookup.setdefault(fname.lower(), src["id"])
        asset_lookup.setdefault(f"assets/{fname}", src["id"])
        asset_lookup.setdefault(f"assets/{fname}".lower(), src["id"])

    for asset in meta.get("staged_assets") or []:
        raw_bytes = (files_dir / asset["staged_file"]).read_bytes()
        digest = asset["digest"]
        mime = asset["mime"]
        display_name = asset["filename"][:200]
        page_count = pdf_utils.detect_page_count(raw_bytes, mime)
        blob_path = db_store.write_blob(db_path, digest, raw_bytes)
        cur = conn.execute(
            "INSERT OR IGNORE INTO source_file(module_id,filename,mime,digest,raw,blob_path,size,page_count) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (module_id, display_name, mime, digest, b"", blob_path, len(raw_bytes), page_count),
        )
        if cur.rowcount:
            created["assets"] += 1
        else:
            skipped["assets"] += 1
        row = conn.execute(
            "SELECT id FROM source_file WHERE module_id=? AND digest=?",
            (module_id, digest),
        ).fetchone()
        sid = int(row["id"])
        if first_bundle_source_id is None:
            first_bundle_source_id = sid
        if first_media_source_id is None and not mime.startswith("text/"):
            first_media_source_id = sid
        if asset.get("role") == "chapter_pdf" and chapter_pdf_source_id is None:
            chapter_pdf_source_id = sid
        canonical = asset["canonical_path"]
        asset_lookup[canonical] = sid
        asset_lookup[canonical.lower()] = sid
        asset_lookup[display_name] = sid
        asset_lookup[display_name.lower()] = sid
        asset_lookup[f"assets/{display_name}"] = sid
        asset_lookup[f"assets/{display_name}".lower()] = sid

    default_exercise_source_id = (
        chapter_pdf_source_id
        or first_media_source_id
        or first_bundle_source_id
        or (existing_sources[0]["id"] if existing_sources else None)
    )

    # 2. Module metadata (overview/objectives/instructions/notes)
    mod_meta = manifest.get("module") or {}
    incoming_instructions_parts: list[str] = []
    if (mod_meta.get("instructions") or "").strip():
        incoming_instructions_parts.append(mod_meta["instructions"].strip())
    if (mod_meta.get("overview_markdown") or "").strip():
        incoming_instructions_parts.append(
            rewrite_asset_links(mod_meta["overview_markdown"].strip(), asset_lookup)
        )
    if mod_meta.get("learning_objectives"):
        obj_lines = "\n".join(f"- {o}" for o in mod_meta["learning_objectives"] if str(o).strip())
        if obj_lines:
            incoming_instructions_parts.append("### Learning Objectives\n\n" + obj_lines)
    combined_instructions = "\n\n".join(incoming_instructions_parts)
    incoming_notes = rewrite_asset_links((mod_meta.get("notes") or "").strip(), asset_lookup)

    new_instructions = mod.get("instructions") or ""
    new_notes = mod.get("notes") or ""
    if combined_instructions and (not new_instructions.strip() or merge_policy == "overwrite_guides"):
        new_instructions = combined_instructions
    if incoming_notes and (not new_notes.strip() or merge_policy == "overwrite_guides"):
        new_notes = incoming_notes
    if new_instructions != (mod.get("instructions") or "") or new_notes != (mod.get("notes") or ""):
        conn.execute(
            "UPDATE module SET instructions=?, notes=? WHERE id=?",
            (new_instructions, new_notes, module_id),
        )

    # 3. Sections, guides, and textbook exercises
    existing_sections = db_store.rows(
        conn, "SELECT id, name, guide, assigned_problems FROM section WHERE module_id=? ORDER BY id", (module_id,)
    )
    section_by_name: dict[str, dict[str, Any]] = {
        s["name"].strip().lower(): s for s in existing_sections
    }

    if include_sections:
        for sec in manifest.get("sections") or []:
            sec_name = sec["name"].strip()
            assigned = [str(p).strip() for p in (sec.get("assigned_problems") or []) if str(p).strip()]
            guide_md = rewrite_asset_links(sec.get("guide_markdown") or "", asset_lookup)
            existing = section_by_name.get(sec_name.lower())

            if existing is None:
                sec_id = conn.execute(
                    "INSERT INTO section(module_id, name, guide, assigned_problems) VALUES(?,?,?,?)",
                    (module_id, sec_name, guide_md, json.dumps(assigned)),
                ).lastrowid
                created["sections"] += 1
                if guide_md.strip():
                    created["guides"] += 1
                section_by_name[sec_name.lower()] = {
                    "id": sec_id,
                    "name": sec_name,
                    "guide": guide_md,
                    "assigned_problems": json.dumps(assigned),
                }
            else:
                sec_id = int(existing["id"])
                try:
                    old_assigned = json.loads(existing.get("assigned_problems") or "[]")
                except ValueError:
                    old_assigned = []
                merged_assigned = list(dict.fromkeys([*old_assigned, *assigned]))
                old_guide = existing.get("guide") or ""
                if not old_guide.strip() and guide_md.strip():
                    conn.execute(
                        "UPDATE section SET guide=?, assigned_problems=? WHERE id=?",
                        (guide_md, json.dumps(merged_assigned), sec_id),
                    )
                    created["guides"] += 1
                    existing["guide"] = guide_md
                elif old_guide.strip() and guide_md.strip() and merge_policy == "overwrite_guides":
                    conn.execute(
                        "INSERT INTO guide_revision(section_id, guide) VALUES(?,?)",
                        (sec_id, old_guide),
                    )
                    conn.execute(
                        "UPDATE section SET guide=?, assigned_problems=? WHERE id=?",
                        (guide_md, json.dumps(merged_assigned), sec_id),
                    )
                    updated["guides"] += 1
                    existing["guide"] = guide_md
                else:
                    conn.execute(
                        "UPDATE section SET assigned_problems=? WHERE id=?",
                        (json.dumps(merged_assigned), sec_id),
                    )
                    if old_guide.strip() and guide_md.strip():
                        skipped["guides"] += 1

            # Import textbook exercises for this section
            for ex in sec.get("exercises") or []:
                ex_src_ref = (ex.get("source_file") or "").strip()
                ex_source_id = (
                    asset_lookup.get(ex_src_ref)
                    or asset_lookup.get(ex_src_ref.lower())
                    or asset_lookup.get(PurePosixPath(ex_src_ref).name.lower())
                    if ex_src_ref
                    else None
                ) or default_exercise_source_id

                if ex_source_id is None:
                    skipped["exercises"] += 1
                    warnings.append(
                        f"Skipped textbook exercise {ex['label']!r} in {sec_name!r}: no source file in bundle or module."
                    )
                    continue

                ex_label = ex["label"].strip()
                ex_stmt = rewrite_asset_links(ex["statement"], asset_lookup)
                ex_sol = rewrite_asset_links(ex.get("solution") or "", asset_lookup)
                ex_steps = [
                    {
                        "math": rewrite_asset_links(str(st.get("math") or ""), asset_lookup),
                        "why": rewrite_asset_links(str(st.get("why") or ""), asset_lookup),
                    }
                    for st in (ex.get("solution_steps") or [])
                    if isinstance(st, dict)
                ]
                ex_ans_summary = rewrite_asset_links(str(ex.get("answer_summary") or ""), asset_lookup)
                ex_trap = rewrite_asset_links(str(ex.get("common_trap") or ""), asset_lookup)
                ex_anchor = (ex.get("anchor") or "").strip()
                ex_hint = (ex.get("hint") or "").strip()
                ans_type, expected = _safe_validate_expected(
                    ex.get("answer_type") or "",
                    ex.get("expected_answer") or "",
                    warnings,
                    f"Exercise {ex_label}",
                )
                ex_type = ans_type or "Exact"
                ex_tol = float(ex.get("tolerance") or 0)
                cur = conn.execute(
                    "INSERT OR IGNORE INTO textbook_exercise("
                    "section_id,source_id,label,statement,anchor,hint,expected,solution,solution_steps,answer_summary,common_trap,answer_type,tolerance"
                    ") VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        sec_id,
                        ex_source_id,
                        ex_label,
                        ex_stmt,
                        ex_anchor,
                        ex_hint,
                        expected,
                        ex_sol,
                        json.dumps(ex_steps),
                        ex_ans_summary,
                        ex_trap,
                        ex_type,
                        ex_tol,
                    ),
                )
                if cur.rowcount:
                    created["exercises"] += 1
                else:
                    skipped["exercises"] += 1

    # 4. Concept Graph + Prerequisite DAG (supports cross-module existing course concepts!)
    course_concepts = db_store.rows(
        conn,
        "SELECT id, slug, title, module_id, description, guide_section_id FROM concept_node WHERE course_id=?",
        (course_id,),
    )
    concept_by_slug: dict[str, int] = {c["slug"]: int(c["id"]) for c in course_concepts}
    concept_by_title: dict[str, int] = {c["title"].strip().lower(): int(c["id"]) for c in course_concepts}
    concept_meta_by_id: dict[int, dict[str, Any]] = {int(c["id"]): c for c in course_concepts}
    concept_section_by_id: dict[int, int | None] = {
        int(c["id"]): (int(c["guide_section_id"]) if c.get("guide_section_id") is not None else None)
        for c in course_concepts
    }

    def _resolve_concept_ref(ref: str | None) -> int | None:
        if not ref or not str(ref).strip():
            return None
        cleaned = str(ref).strip()
        slug = fsrs.slugify(cleaned)
        return (
            concept_by_slug.get(cleaned)
            or concept_by_slug.get(slug)
            or concept_by_title.get(cleaned.lower())
        )

    if include_concepts:
        pending_edges: list[tuple[str, int, str]] = []
        for c_item in manifest.get("concepts") or []:
            title = c_item["title"].strip()
            slug = fsrs.slugify(c_item.get("slug") or title)
            desc = (c_item.get("description") or "").strip()
            guide_sec_name = (c_item.get("guide_section") or "").strip()
            guide_sec = section_by_name.get(guide_sec_name.lower()) if guide_sec_name else None
            guide_sec_id = int(guide_sec["id"]) if guide_sec else None

            existing_id = concept_by_slug.get(slug) or concept_by_title.get(title.lower())
            if existing_id is None:
                cid = conn.execute(
                    "INSERT INTO concept_node(course_id, module_id, slug, title, description, guide_section_id) "
                    "VALUES(?,?,?,?,?,?)",
                    (course_id, module_id, slug, title, desc, guide_sec_id),
                ).lastrowid
                concept_by_slug[slug] = cid
                concept_by_title[title.lower()] = cid
                concept_section_by_id[int(cid)] = guide_sec_id
                created["concepts"] += 1
                target_cid = cid
            else:
                skipped["concepts"] += 1
                target_cid = existing_id
                existing_meta = concept_meta_by_id.get(existing_id) or {}
                upd_mod = existing_meta.get("module_id") or module_id
                upd_desc = existing_meta.get("description") or desc
                upd_sec = existing_meta.get("guide_section_id") or guide_sec_id
                conn.execute(
                    "UPDATE concept_node SET module_id=?, description=?, guide_section_id=? WHERE id=?",
                    (upd_mod, upd_desc, upd_sec, existing_id),
                )
                concept_by_slug.setdefault(slug, existing_id)
                concept_by_title.setdefault(title.lower(), existing_id)
                concept_section_by_id[int(existing_id)] = int(upd_sec) if upd_sec is not None else None

            for pre_ref in c_item.get("prerequisites") or []:
                if str(pre_ref).strip():
                    pending_edges.append((str(pre_ref).strip(), target_cid, title))

        for pre_ref, dep_id, dep_title in pending_edges:
            pre_id = _resolve_concept_ref(pre_ref)
            if pre_id is None:
                skipped["edges"] += 1
                warnings.append(
                    f"Skipped prerequisite link {pre_ref!r} -> {dep_title!r}: prerequisite concept not found."
                )
                continue
            if dojo_service.would_create_cycle(conn, course_id, pre_id, dep_id):
                skipped["edges"] += 1
                warnings.append(
                    f"Skipped prerequisite link {pre_ref!r} -> {dep_title!r}: would introduce a cycle."
                )
                continue
            cur = conn.execute(
                "INSERT OR IGNORE INTO concept_edge(course_id, prerequisite_concept_id, dependent_concept_id) VALUES(?,?,?)",
                (course_id, pre_id, dep_id),
            )
            if cur.rowcount:
                created["edges"] += 1
            else:
                skipped["edges"] += 1

    # 5. Original HW / Quiz Questions (STRICT is_original = 1)
    if include_original_questions:
        existing_orig = db_store.rows(
            conn,
            "SELECT id, source, label, stable_id FROM question WHERE module_id=? AND is_original=1",
            (module_id,),
        )
        known_orig_keys = {(q["source"], q["label"].strip().lower()) for q in existing_orig}
        known_stable_ids = {q["stable_id"].strip().lower() for q in existing_orig if (q.get("stable_id") or "").strip()}

        for idx, raw_q in enumerate(manifest.get("original_questions") or []):
            ov = overrides.get(str(idx)) or {}
            if ov.get("skip"):
                skipped["original_questions"] += 1
                continue

            q_label = str(ov.get("label") if "label" in ov else raw_q["label"]).strip()
            q_source = str(ov.get("source") if "source" in ov else (raw_q.get("source") or "Homework")).strip()
            if q_source not in ("Homework", "Quiz"):
                q_source = "Homework"
            q_stable_id = str(ov.get("stable_id") if "stable_id" in ov else (raw_q.get("stable_id") or "")).strip()
            q_group = str(
                ov.get("group_name")
                if "group_name" in ov
                else (raw_q.get("group_name") or raw_q.get("concept") or mod["name"])
            ).strip()
            q_stmt = rewrite_asset_links(
                str(ov.get("statement") if "statement" in ov else raw_q["statement"]),
                asset_lookup,
            )
            q_sol = rewrite_asset_links(
                str(ov.get("solution") if "solution" in ov else (raw_q.get("solution") or "")),
                asset_lookup,
            )
            raw_q_steps = (
                ov["solution_steps"]
                if "solution_steps" in ov and isinstance(ov["solution_steps"], list)
                else (raw_q.get("solution_steps") or [])
            )
            q_steps = [
                {
                    "math": rewrite_asset_links(str(st.get("math") or ""), asset_lookup),
                    "why": rewrite_asset_links(str(st.get("why") or ""), asset_lookup),
                }
                for st in raw_q_steps
                if isinstance(st, dict)
            ]
            q_ans_summary = rewrite_asset_links(
                str(ov.get("answer_summary") if "answer_summary" in ov else (raw_q.get("answer_summary") or "")),
                asset_lookup,
            )
            q_trap = rewrite_asset_links(
                str(ov.get("common_trap") if "common_trap" in ov else (raw_q.get("common_trap") or "")),
                asset_lookup,
            )
            q_prov = str(
                ov.get("answer_provenance")
                if "answer_provenance" in ov
                else (raw_q.get("answer_provenance") or "unverified")
            ).strip()
            if q_prov not in PROVENANCE_VALUES:
                q_prov = "unverified"
            q_uncertainties = (
                ov["uncertainties"]
                if "uncertainties" in ov and isinstance(ov["uncertainties"], list)
                else (raw_q.get("uncertainties") or [])
            )

            if not q_label or not q_stmt.strip():
                skipped["original_questions"] += 1
                warnings.append(f"Skipped original question #{idx + 1}: missing label or statement.")
                continue

            dedupe_key = (q_source, q_label.lower())
            if dedupe_key in known_orig_keys or (q_stable_id and q_stable_id.lower() in known_stable_ids):
                skipped["original_questions"] += 1
                continue

            src_ref = str(raw_q.get("source_file") or "").strip()
            q_source_id = (
                asset_lookup.get(src_ref)
                or asset_lookup.get(src_ref.lower())
                or asset_lookup.get(PurePosixPath(src_ref).name.lower())
                if src_ref
                else None
            )

            concept_id = _resolve_concept_ref(raw_q.get("concept")) or _resolve_concept_ref(q_group)
            if concept_id is None:
                concept_id = dojo_service.ensure_concept_for_group(conn, course_id, module_id, q_group)
                concept_by_title.setdefault(q_group.lower(), concept_id)
                cn_row = conn.execute(
                    "SELECT guide_section_id FROM concept_node WHERE id=?", (concept_id,)
                ).fetchone()
                concept_section_by_id[int(concept_id)] = (
                    int(cn_row["guide_section_id"])
                    if cn_row and cn_row["guide_section_id"] is not None
                    else None
                )

            valid_module_sec_ids = {int(s["id"]) for s in section_by_name.values()}
            q_sec_ref = str(ov.get("section") if "section" in ov else (raw_q.get("section") or "")).strip()
            matched_sec = section_by_name.get(q_sec_ref.lower()) if q_sec_ref else None
            q_section_id: int | None = int(matched_sec["id"]) if matched_sec else None
            if q_section_id is None and concept_id is not None:
                fallback_sec_id = concept_section_by_id.get(int(concept_id))
                if fallback_sec_id in valid_module_sec_ids:
                    q_section_id = fallback_sec_id

            ans_type, expected = _safe_validate_expected(
                str(ov.get("answer_type") if "answer_type" in ov else (raw_q.get("answer_type") or "")),
                str(ov.get("expected_answer") if "expected_answer" in ov else (raw_q.get("expected_answer") or "")),
                warnings,
                f"Question {q_label}",
            )
            tol = float(raw_q.get("tolerance") or 0)

            conn.execute(
                """INSERT INTO question(
                    module_id,source,label,group_name,statement,solution,solution_steps,answer_summary,common_trap,source_id,
                    is_original,drill_tier,scaffolding,answer_type,expected_answer,tolerance,
                    rubric_checkpoints,concept_id,answer_provenance,stable_id,uncertainties,section_id
                ) VALUES(?,?,?,?,?,?,?,?,?,?,1,'apply','standard',?,?,?,'[]',?,?,?,?,?)""",
                (
                    module_id,
                    q_source,
                    q_label,
                    q_group,
                    q_stmt,
                    q_sol,
                    json.dumps(q_steps),
                    q_ans_summary,
                    q_trap,
                    q_source_id,
                    ans_type,
                    expected,
                    tol,
                    concept_id,
                    q_prov,
                    q_stable_id,
                    json.dumps([str(u) for u in q_uncertainties]),
                    q_section_id,
                ),
            )
            known_orig_keys.add(dedupe_key)
            if q_stable_id:
                known_stable_ids.add(q_stable_id.lower())
            created["original_questions"] += 1

    # 6. Cold-Start Sparring Drills (STRICT is_original = 0, never mixed into Original HW/Quiz Bank)
    if include_sparring_drills:
        existing_drills = db_store.rows(
            conn,
            "SELECT label, drill_tier, scaffolding FROM question WHERE module_id=? AND is_original=0",
            (module_id,),
        )
        known_drills = {
            (d["label"].strip().lower(), d["drill_tier"], d["scaffolding"]) for d in existing_drills
        }

        for d in manifest.get("sparring_drills") or []:
            d_label = d["label"].strip()
            d_tier = d["drill_tier"]
            d_scaf = d["scaffolding"]
            key = (d_label.lower(), d_tier, d_scaf)
            if key in known_drills:
                skipped["sparring_drills"] += 1
                continue

            d_group = (d.get("group_name") or d.get("concept") or mod["name"]).strip()
            d_stmt = rewrite_asset_links(d["statement"], asset_lookup)
            d_sol = rewrite_asset_links(d.get("solution") or "", asset_lookup)
            d_steps = [
                {
                    "math": rewrite_asset_links(str(st.get("math") or ""), asset_lookup),
                    "why": rewrite_asset_links(str(st.get("why") or ""), asset_lookup),
                }
                for st in (d.get("solution_steps") or [])
                if isinstance(st, dict)
            ]
            d_ans_summary = rewrite_asset_links(str(d.get("answer_summary") or ""), asset_lookup)
            d_trap = rewrite_asset_links(str(d.get("common_trap") or ""), asset_lookup)
            d_rubric = [str(cp).strip() for cp in (d.get("rubric_checkpoints") or []) if str(cp).strip()]
            d_uncertainties = [str(u).strip() for u in (d.get("uncertainties") or []) if str(u).strip()]

            concept_id = _resolve_concept_ref(d.get("concept")) or _resolve_concept_ref(d_group)
            if concept_id is None:
                concept_id = dojo_service.ensure_concept_for_group(conn, course_id, module_id, d_group)
                concept_by_title.setdefault(d_group.lower(), concept_id)

            ans_type, expected = _safe_validate_expected(
                d.get("answer_type") or "",
                d.get("expected_answer") or "",
                warnings,
                f"Drill {d_label}",
            )
            tol = float(d.get("tolerance") or 0)

            conn.execute(
                """INSERT INTO question(
                    module_id,source,label,group_name,statement,solution,solution_steps,answer_summary,common_trap,source_id,
                    is_original,drill_tier,scaffolding,answer_type,expected_answer,tolerance,
                    rubric_checkpoints,concept_id,answer_provenance,stable_id,uncertainties
                ) VALUES(?,?,?,?,?,?,?,?,?,NULL,0,?,?,?,?,?,?,?,?,?,?)""",
                (
                    module_id,
                    "Drill",
                    d_label,
                    d_group,
                    d_stmt,
                    d_sol,
                    json.dumps(d_steps),
                    d_ans_summary,
                    d_trap,
                    d_tier,
                    d_scaf,
                    ans_type,
                    expected,
                    tol,
                    json.dumps(d_rubric),
                    concept_id,
                    "",
                    "",
                    json.dumps(d_uncertainties),
                ),
            )
            known_drills.add(key)
            created["sparring_drills"] += 1

    # 7. Mode D Exam Reference Cards
    if include_exam_reference:
        existing_cards = db_store.rows(
            conn,
            "SELECT id, problem_type, position FROM exam_reference_card WHERE module_id=? ORDER BY position, id",
            (module_id,),
        )
        card_by_type = {c["problem_type"].strip().lower(): c for c in existing_cards}
        next_pos = (max((int(c["position"]) for c in existing_cards), default=-1)) + 1

        for card in manifest.get("exam_reference") or []:
            ptype = card["problem_type"].strip()
            concept_id = _resolve_concept_ref(card.get("concept"))
            cue_txt = rewrite_asset_links(str(card.get("cue") or ""), asset_lookup)
            cond_txt = rewrite_asset_links(str(card.get("conditions") or ""), asset_lookup)
            annotated_steps = [
                {
                    "math": rewrite_asset_links(str(st.get("math") or ""), asset_lookup),
                    "why": rewrite_asset_links(str(st.get("why") or ""), asset_lookup),
                }
                for st in (card.get("annotated_steps") or [])
                if isinstance(st, dict)
            ]
            when_txt = rewrite_asset_links(str(card.get("when_you_see_it") or ""), asset_lookup)
            what_txt = rewrite_asset_links(str(card.get("what_it_means") or ""), asset_lookup)
            formula_txt = rewrite_asset_links(str(card.get("key_formula") or ""), asset_lookup)
            steps = [
                rewrite_asset_links(str(step), asset_lookup)
                for step in (card.get("do_this_in_order") or [])
            ]
            example_txt = rewrite_asset_links(str(card.get("worked_example") or ""), asset_lookup)
            trap_txt = rewrite_asset_links(str(card.get("common_trap_check") or ""), asset_lookup)

            existing = card_by_type.get(ptype.lower())
            if existing is None:
                conn.execute(
                    """INSERT INTO exam_reference_card(
                        module_id, concept_id, problem_type, cue, conditions, annotated_steps,
                        when_you_see_it, what_it_means, key_formula, do_this_in_order,
                        worked_example, common_trap_check, position
                    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        module_id,
                        concept_id,
                        ptype,
                        cue_txt,
                        cond_txt,
                        json.dumps(annotated_steps),
                        when_txt,
                        what_txt,
                        formula_txt,
                        json.dumps(steps),
                        example_txt,
                        trap_txt,
                        next_pos,
                    ),
                )
                next_pos += 1
                created["exam_reference"] += 1
                card_by_type[ptype.lower()] = {"id": -1, "problem_type": ptype}
            elif merge_policy == "overwrite_guides":
                conn.execute(
                    """UPDATE exam_reference_card
                    SET concept_id=?, cue=?, conditions=?, annotated_steps=?,
                        when_you_see_it=?, what_it_means=?, key_formula=?,
                        do_this_in_order=?, worked_example=?, common_trap_check=?
                    WHERE id=?""",
                    (
                        concept_id,
                        cue_txt,
                        cond_txt,
                        json.dumps(annotated_steps),
                        when_txt,
                        what_txt,
                        formula_txt,
                        json.dumps(steps),
                        example_txt,
                        trap_txt,
                        existing["id"],
                    ),
                )
                updated["exam_reference"] += 1
            else:
                skipped["exam_reference"] += 1

    return {
        "ok": True,
        "module_id": module_id,
        "preview_id": preview_id,
        "merge_policy": merge_policy,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "warnings": list(dict.fromkeys(warnings)),
        "_stage_dir": str(stage_dir),
    }


def remove_stage_dir(stage_dir: str | Path) -> None:
    """Clean up a staging directory after a successful commit."""
    shutil.rmtree(Path(stage_dir), ignore_errors=True)
