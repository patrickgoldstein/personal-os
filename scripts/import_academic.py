"""Import a private academic ZIP (v1 or v2) via the local preview API; no cloud calls.

Usage: python scripts/import_academic.py /path/to/module-bundle.zip [--overwrite-guides]
Existing courses/modules/sections/questions are reused, not overwritten (unless --overwrite-guides is set for v2).
"""
from __future__ import annotations

import argparse
import json
import mimetypes
from pathlib import Path, PurePosixPath
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import uuid
import zipfile

BASE = "http://127.0.0.1:8000/api"


def call(path: str, method: str = "GET", data=None, raw: bytes | None = None, content_type: str | None = None):
    if raw is None and data is not None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        content_type = "application/json"
    req = Request(
        BASE + path,
        data=raw,
        method=method,
        headers={"Content-Type": content_type} if content_type else {},
    )
    try:
        with urlopen(req, timeout=120) as response:
            return json.load(response)
    except HTTPError as exc:
        raise RuntimeError(
            f"{method} {path}: HTTP {exc.code}: {exc.read().decode(errors='replace')}"
        ) from None


def named(records, name: str):
    matches = [row for row in records if row["name"] == name]
    if len(matches) > 1:
        raise ValueError(f"Ambiguous existing name: {name}")
    return matches[0] if matches else None


def _multipart_file(field: str, filename: str, data: bytes, mime: str | None = None) -> tuple[bytes, str]:
    boundary = uuid.uuid4().hex
    resolved_mime = mime or mimetypes.guess_type(filename)[0] or "application/octet-stream"
    header = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{field}"; filename="{filename}"\r\n'
        f"Content-Type: {resolved_mime}\r\n\r\n"
    ).encode("utf-8")
    body = header + data + f"\r\n--{boundary}--\r\n".encode("utf-8")
    return body, f"multipart/form-data; boundary={boundary}"


def upload(mid: int, filename: str, data: bytes) -> int:
    raw, content_type = _multipart_file("file", filename, data)
    return call(f"/modules/{mid}/sources", "POST", raw=raw, content_type=content_type)["id"]


def _read_manifest_from_zip(archive: zipfile.ZipFile) -> dict:
    names = [n for n in archive.namelist() if not n.startswith("__MACOSX/")]
    manifest_name = "manifest.json"
    if manifest_name not in names:
        candidates = [n for n in names if n.endswith("/manifest.json") and n.count("/") == 1]
        if len(candidates) == 1:
            manifest_name = candidates[0]
        else:
            raise ValueError("ZIP bundle is missing manifest.json")
    return json.loads(archive.read(manifest_name).decode("utf-8-sig"))


def load_bundle_v1(archive: zipfile.ZipFile, manifest: dict):
    assets = {}
    for module in manifest["modules"]:
        for filename in module["sources"]:
            if PurePosixPath(filename).name != filename or any(
                ch in filename for ch in ('"', "\\", "\r", "\n")
            ):
                raise ValueError("Invalid source filename")
            if archive.getinfo(filename).file_size > 15 * 1024 * 1024:
                raise ValueError(f"Source too large: {filename}")
            assets[filename] = archive.read(filename)
        for q in module["questions"]:
            if q["source_file"] not in module["sources"]:
                raise ValueError("Question source is outside module")
    return assets


def _import_v1(manifest: dict, assets: dict[str, bytes]) -> None:
    course = named(call("/courses"), manifest["course"])
    cid = course["id"] if course else call("/courses", "POST", {"name": manifest["course"]})["id"]
    for mod in manifest["modules"]:
        module_path = f"/courses/{cid}/modules"
        existing = named(call(module_path), mod["name"])
        mid = existing["id"] if existing else call(module_path, "POST", {"name": mod["name"]})["id"]
        base = f"/modules/{mid}"
        detail = call(base)
        if not existing or (not detail["instructions"] and not detail["notes"]):
            call(base, "PUT", {"instructions": mod["instructions"], "notes": mod["notes"]})
        call(
            base + "/approve-plan",
            "POST",
            {
                "sections": [
                    {"name": s["name"], "assigned_problems": s["assigned_problems"]}
                    for s in mod["sections"]
                ]
            },
        )
        detail = call(base)
        for section in mod["sections"]:
            saved = named(detail["sections"], section["name"])
            if not saved["guide"]:
                call(f"/sections/{saved['id']}", "PUT", {"guide": section["guide"]})
        source_ids = {name: upload(mid, name, assets[name]) for name in mod["sources"]}
        known = {(q.get("source_id"), q["source"], q["label"]) for q in detail["questions"]}
        added = 0
        for question in mod["questions"]:
            payload = {k: v for k, v in question.items() if k != "source_file"}
            payload["source_id"] = source_ids[question["source_file"]]
            key = (payload["source_id"], payload["source"], payload["label"])
            if key in known:
                continue
            call(base + "/questions", "POST", payload)
            known.add(key)
            added += 1
        print(
            f"{mod['name']}: {len(mod['sections'])} sections, {len(source_ids)} sources, {added} new questions"
        )


def _import_v2(
    path: Path,
    manifest: dict,
    *,
    course_override: str | None = None,
    module_override: str | None = None,
    overwrite_guides: bool = False,
) -> None:
    course_name = (course_override or manifest.get("course") or "").strip()
    if not course_name:
        raise ValueError("v2 bundle has no 'course' field; pass --course <name>")
    module_name = (module_override or (manifest.get("module") or {}).get("name") or "").strip()
    if not module_name:
        raise ValueError("v2 bundle is missing module.name")

    course = named(call("/courses"), course_name)
    cid = course["id"] if course else call("/courses", "POST", {"name": course_name})["id"]
    module_path = f"/courses/{cid}/modules"
    existing = named(call(module_path), module_name)
    mid = existing["id"] if existing else call(module_path, "POST", {"name": module_name})["id"]

    raw_body, content_type = _multipart_file("file", path.name, path.read_bytes(), "application/zip")
    preview = call(
        f"/modules/{mid}/bundle/preview",
        "POST",
        raw=raw_body,
        content_type=content_type,
    )
    merge_policy = "overwrite_guides" if overwrite_guides else "safe_merge"
    receipt = call(
        f"/modules/{mid}/bundle/import",
        "POST",
        {
            "preview_id": preview["preview_id"],
            "merge_policy": merge_policy,
        },
    )
    created = receipt["created"]
    updated = receipt["updated"]
    print(
        f"{course_name} / {module_name} (v2): "
        f"+{created['sections']} sections, +{created['guides']} guides (updated {updated['guides']}), "
        f"+{created['exercises']} exercises, +{created['concepts']} concepts (+{created['edges']} edges), "
        f"+{created['original_questions']} HW/quiz, +{created['sparring_drills']} drills, "
        f"+{created['exam_reference']} Mode D cards, +{created['assets']} assets."
    )
    for warn in receipt.get("warnings") or []:
        print(f"  warning: {warn}")


def import_bundle(
    bundle_path: str,
    *,
    course: str | None = None,
    module: str | None = None,
    overwrite_guides: bool = False,
) -> None:
    path = Path(bundle_path)
    with zipfile.ZipFile(path) as archive:
        manifest = _read_manifest_from_zip(archive)
        version = manifest.get("schema_version")
        if version == 1:
            assets = load_bundle_v1(archive, manifest)
            call("/health")
            _import_v1(manifest, assets)
        elif version == 2:
            call("/health")
            _import_v2(
                path,
                manifest,
                course_override=course,
                module_override=module,
                overwrite_guides=overwrite_guides,
            )
        else:
            raise ValueError(f"Unsupported bundle schema_version: {version!r}")
    print("Import complete. Refresh Personal OS and select the course.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", help="Path to module-bundle.zip (schema v1 or v2)")
    parser.add_argument("--course", default=None, help="Override target course name (v2)")
    parser.add_argument("--module", default=None, help="Override target module name (v2)")
    parser.add_argument(
        "--overwrite-guides",
        action="store_true",
        help="Overwrite existing non-empty section guides (saves a guide_revision snapshot first)",
    )
    args = parser.parse_args()
    import_bundle(
        args.bundle,
        course=args.course,
        module=args.module,
        overwrite_guides=args.overwrite_guides,
    )
