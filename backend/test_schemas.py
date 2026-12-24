from datetime import datetime
import json
from pathlib import Path
import re
import pytest

ROOT = Path(__file__).resolve().parent.parent
SCHEMAS_DIR = ROOT / "schemas"
COURSES_DIR = ROOT / "domains" / "education" / "courses"


def _load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _matches_type(value, expected: str) -> bool:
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
    raise AssertionError(f"Unsupported schema type: {expected}")


def _validate(instance, schema: dict, path: str = "$") -> list[str]:
    errors: list[str] = []
    if "type" in schema:
        allowed = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(_matches_type(instance, t) for t in allowed):
            errors.append(f"{path}: expected type {allowed}, got {type(instance).__name__}")
            return errors
    if "enum" in schema and instance not in schema["enum"]:
        errors.append(f"{path}: {instance!r} not in enum {schema['enum']}")
    if isinstance(instance, str):
        if "minLength" in schema and len(instance) < schema["minLength"]:
            errors.append(f"{path}: length {len(instance)} < minLength {schema['minLength']}")
        if "pattern" in schema and not re.search(schema["pattern"], instance):
            errors.append(f"{path}: {instance!r} does not match pattern {schema['pattern']!r}")
        if schema.get("format") == "date-time":
            try:
                datetime.fromisoformat(instance.replace("Z", "+00:00"))
            except ValueError:
                errors.append(f"{path}: {instance!r} is not a valid ISO-8601 date-time")
    if isinstance(instance, (int, float)) and not isinstance(instance, bool):
        if "minimum" in schema and instance < schema["minimum"]:
            errors.append(f"{path}: {instance} < minimum {schema['minimum']}")
        if "maximum" in schema and instance > schema["maximum"]:
            errors.append(f"{path}: {instance} > maximum {schema['maximum']}")
    if isinstance(instance, list):
        if "minItems" in schema and len(instance) < schema["minItems"]:
            errors.append(f"{path}: len {len(instance)} < minItems {schema['minItems']}")
        if schema.get("uniqueItems") and len({json.dumps(x, sort_keys=True) for x in instance}) != len(instance):
            errors.append(f"{path}: array items must be unique")
        if "items" in schema:
            for idx, item in enumerate(instance):
                errors.extend(_validate(item, schema["items"], f"{path}[{idx}]"))
    if isinstance(instance, dict):
        props = schema.get("properties", {})
        for req in schema.get("required", []):
            if req not in instance:
                errors.append(f"{path}: missing required key {req!r}")
        if schema.get("additionalProperties") is False:
            extra = sorted(set(instance) - set(props))
            if extra:
                errors.append(f"{path}: unexpected properties {extra}")
        for key, value in instance.items():
            if key in props:
                errors.extend(_validate(value, props[key], f"{path}.{key}"))
    if "anyOf" in schema and not errors:
        branch_errors = [_validate(instance, branch, path) for branch in schema["anyOf"]]
        if not any(len(b_errs) == 0 for b_errs in branch_errors):
            errors.append(f"{path}: failed anyOf constraint")
    return errors


def _check_schema_structure(node: dict, path: str = "$") -> None:
    if "pattern" in node:
        re.compile(node["pattern"])
    if "enum" in node:
        assert isinstance(node["enum"], list) and node["enum"], f"{path}: empty enum"
        assert len(set(node["enum"])) == len(node["enum"]), f"{path}: duplicate enum values"
    props = node.get("properties")
    if props is not None:
        assert isinstance(props, dict), f"{path}.properties must be an object"
        for req in node.get("required", []):
            assert req in props, f"{path}: required key {req!r} missing from properties"
        for key, child in props.items():
            _check_schema_structure(child, f"{path}.properties.{key}")
    if "items" in node and isinstance(node["items"], dict):
        _check_schema_structure(node["items"], f"{path}.items")
    if "anyOf" in node and isinstance(node["anyOf"], list):
        for idx, branch in enumerate(node["anyOf"]):
            _check_schema_structure(branch, f"{path}.anyOf[{idx}]")


def _assert_acyclic(concepts: dict[str, dict]) -> None:
    visiting: set[str] = set()
    visited: set[str] = set()

    def dfs(cid: str) -> None:
        if cid in visited:
            return
        assert cid not in visiting, f"Cycle detected involving concept {cid!r}"
        visiting.add(cid)
        for prereq in concepts[cid]["prerequisites"]:
            assert prereq in concepts, f"Unknown prerequisite {prereq!r} for {cid!r}"
            dfs(prereq)
        visiting.remove(cid)
        visited.add(cid)

    for cid in concepts:
        dfs(cid)


def test_schema_files_are_well_formed():
    schema_files = sorted(SCHEMAS_DIR.glob("*.schema.json"))
    assert len(schema_files) >= 4
    for path in schema_files:
        schema = _load_json(path)
        assert schema.get("$schema") == "https://json-schema.org/draft/2020-12/schema"
        assert schema.get("$id", "").endswith(path.name)
        assert schema.get("title")
        assert schema.get("type") == "object"
        _check_schema_structure(schema, path.name)


@pytest.mark.parametrize("course_dir,placeholder", [
    ("_template", ("{{COURSE_ID}}", "template-course")),
])
def test_starter_mastery_states_match_schemas(course_dir: str, placeholder):
    module_schema = _load_json(SCHEMAS_DIR / "course-module.schema.json")
    concept_schema = _load_json(SCHEMAS_DIR / "concept-node.schema.json")
    raw = (COURSES_DIR / course_dir / "mastery-state.json").read_text(encoding="utf-8")
    if placeholder is not None:
        raw = raw.replace(placeholder[0], placeholder[1])
    state = json.loads(raw)

    assert state["modules"], f"{course_dir}: expected at least one starter module"
    assert state["concepts"], f"{course_dir}: expected at least one starter concept"

    for idx, module in enumerate(state["modules"]):
        errors = _validate(module, module_schema, f"{course_dir}.modules[{idx}]")
        assert not errors, "\n".join(errors)
        for cid in module["concept_ids"]:
            assert cid in state["concepts"], f"{course_dir}: module references unknown concept {cid!r}"

    for key, concept in state["concepts"].items():
        assert concept["id"] == key
        errors = _validate(concept, concept_schema, f"{course_dir}.concepts[{key}]")
        assert not errors, "\n".join(errors)

    _assert_acyclic(state["concepts"])


def test_validator_rejects_invalid_concept_node():
    concept_schema = _load_json(SCHEMAS_DIR / "concept-node.schema.json")
    invalid = {
        "id": "INVALID_ID",
        "title": "X",
        "course_id": "applied-mathematics",
        "module_id": "mod-01",
        "prerequisites": [],
        "mastery_score": 99,
        "status": "unknown",
        "fsrs_state": {
            "stability_days": -1,
            "difficulty": 5.0,
            "reps": 0,
            "lapses": 0,
            "last_reviewed": "not-a-date",
            "next_review": None,
        },
        "unexpected_extra": True,
    }
    errors = _validate(invalid, concept_schema)
    assert len(errors) >= 6


def test_module_bundle_v2_schema_validates_sample_and_rejects_invalid():
    import bundle_import

    bundle_schema = _load_json(SCHEMAS_DIR / "module-bundle.schema.json")
    errors = _validate(bundle_import.SAMPLE_MANIFEST_V2, bundle_schema, "$")
    assert not errors, "\n".join(errors)

    invalid_bundle = {
        "schema_version": 99,
        "module": {"name": ""},
        "assets": [{"filename": "../escape.png", "role": "bad_role"}],
        "original_questions": [{"label": "Q1", "statement": "x", "answer_provenance": "guessed"}],
        "sparring_drills": [{"label": "D1", "drill_tier": "invalid", "scaffolding": "nope", "statement": "x"}],
        "exam_reference": [{"problem_type": "P1"}],
        "unexpected_root_key": True,
    }
    bad_errors = _validate(invalid_bundle, bundle_schema, "$")
    assert len(bad_errors) >= 8

    # Legacy Mode D exam_reference card without annotated_steps still validates
    legacy_bundle = {
        "schema_version": 2,
        "module": {"name": "Legacy Module"},
        "exam_reference": [
            {
                "problem_type": "Ratio Test",
                "when_you_see_it": "Series with factorials or exponential terms.",
                "what_it_means": "Compares consecutive terms to a geometric ratio.",
                "key_formula": "$L = \\lim_{n\\to\\infty} |a_{n+1}/a_n|$",
                "do_this_in_order": ["Form |a_{n+1}/a_n|", "Take limit as n -> inf"],
                "worked_example": "For 2^n/n!, L = 0 < 1, converges.",
                "common_trap_check": "L = 1 is inconclusive.",
            }
        ],
    }
    assert not _validate(legacy_bundle, bundle_schema, "$")

    # Card with neither annotated_steps nor legacy fields must fail
    incomplete_card_bundle = {
        "schema_version": 2,
        "module": {"name": "Incomplete Card"},
        "exam_reference": [
            {
                "problem_type": "Ratio Test",
                "key_formula": "$L = \\lim |a_{n+1}/a_n|$",
                "common_trap_check": "L = 1 is inconclusive.",
            }
        ],
    }
    assert _validate(incomplete_card_bundle, bundle_schema, "$")

    # Structured solution_steps on questions, exercises, and drills validate; malformed steps fail
    assert "| Math | Why |" in bundle_import.SAMPLE_MANIFEST_V2["sections"][0]["guide_markdown"]
    assert bundle_import.SAMPLE_MANIFEST_V2["original_questions"][0]["solution_steps"]
    assert bundle_import.SAMPLE_MANIFEST_V2["sections"][0]["exercises"][0]["solution_steps"]
    assert bundle_import.SAMPLE_MANIFEST_V2["sparring_drills"][0]["solution_steps"]

    bad_steps_bundle = {
        "schema_version": 2,
        "module": {"name": "Bad Steps"},
        "original_questions": [
            {
                "label": "Q1",
                "statement": "Solve $x=1$",
                "solution_steps": [{"math": "$x=1$"}],
            }
        ],
    }
    assert _validate(bad_steps_bundle, bundle_schema, "$")
