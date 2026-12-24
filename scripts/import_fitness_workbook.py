"""Import the owner's 2026 historical workbook as curated summaries, not raw records.

Usage: python scripts/import_fitness_workbook.py /path/to/workbook.xlsx
Requires openpyxl; skips existing day files unless --replace is explicitly provided.
"""
import argparse
from datetime import datetime, timedelta
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from fitness import DayRecord, path_for, data_root  # noqa: E402

EXERCISES = {
    "step-down": ("Step-downs", ["Quads", "Glutes"]),
    "rdl": ("Single-leg RDL", ["Hamstrings", "Glutes"]),
    "push-up": ("Push-ups", ["Chest", "Triceps"]),
    "pull-up": ("Pull-ups", ["Back", "Biceps"]),
    "side plank": ("Side planks", ["Core"]),
    "dead bug": ("Dead bugs", ["Core"]),
    "hip hike": ("Hip hikes", ["Glutes"]),
    "superman": ("Supermans", ["Back", "Core"]),
    "split squat": ("Split squats", ["Quads", "Glutes"]),
    "lunge": ("Lunges", ["Quads", "Glutes"]),
    "lateral leg raise": ("Lateral leg raises", ["Glutes"]),
    "single-arm row": ("Single-arm rows", ["Back"]),
    "soleus raise": ("Soleus raises", ["Calves"]),
    "toe raise": ("Toe raises", ["Lower leg"]),
    "clean & press": ("Kettlebell clean & press", ["Shoulders"]),
    "kettlebell swing": ("Kettlebell swings", ["Glutes", "Hamstrings"]),
}


def exercises(text):
    result = []
    for needle, (name, groups) in EXERCISES.items():
        if needle not in text.lower():
            continue
        item = {"name": name, "muscle_groups": groups}
        # Only directly associated sets/reps. Grouped prescriptions remain unspecified.
        match = re.search(r"(\d+)\s*[x×]\s*(\d+)\s+(?:lateral |single-leg |single-arm )?" + re.escape(needle), text, re.I)
        if match:
            item["sets"], item["reps"] = map(int, match.groups())
        result.append(item)
    return result


def numeric(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def convert(row, index):
    d, _, _, label, miles, bike, walk, pace, hr, peak, watts, _, elev, _, details, _, _, _, confidence = row
    if not isinstance(d, datetime) or not label:
        return None
    day = d.date()
    label = str(label)
    low = label.lower()
    workouts = []
    uncertain = "infer" in str(confidence).lower() or "reconstruct" in str(confidence).lower()
    base = {
        "date": day.isoformat(), "schema_version": 1, "source": "workbook",
        "source_ref": f"2026-11-08 high-fidelity log · Two-Week Log row {index}",
        "confidence": "reconstructed" if uncertain else "confirmed",
    }
    if any(x in low for x in ("no workout", "unreported", "pending", "strength-prep", "mobility")):
        return None
    if miles is not None:
        title = "Long run" if "long" in low else "Trail run" if "trail" in low else "Group run" if "group" in low or "club" in low else "Run"
        if "race" in low or "strides" in low:
            intensity, basis = "mixed", "described"
        elif "easy" in low or ("aerobic" in low and "progression" not in low and "steady" not in low):
            intensity, basis = "z1-2", "described"
        else:
            intensity, basis = "unknown", "unknown"
        workouts.append({"id": f"{day}-run-1", "sport": "run", "title": title,
                         "intensity": intensity, "intensity_basis": basis,
                         "distance_mi": numeric(miles), "pace": pace if isinstance(pace, str) else None,
                         "avg_hr": numeric(hr), "max_hr": numeric(peak), "elevation_ft": numeric(elev)})
    if bike is not None:
        easy = "easy" in low or "recovery" in low or "aerobic" in low
        workouts.append({"id": f"{day}-bike-1", "sport": "bike", "title": "Indoor cycle" if "indoor" in low else "Cycling",
                         "intensity": "z1-2" if easy else "unknown", "intensity_basis": "described" if easy else "unknown",
                         "duration_min": numeric(bike), "avg_hr": numeric(hr), "max_hr": numeric(peak),
                         "avg_watts": numeric(watts), "elevation_ft": numeric(elev)})
    if walk is not None or ("walk" in low and "rest" not in low):
        recovery = "recovery" in low
        workouts.append({"id": f"{day}-walk-1", "sport": "walk", "title": "Incline walk" if "incline" in low else "Walk",
                         "intensity": "z1-2" if recovery else "unknown", "intensity_basis": "described" if recovery else "unknown",
                         "duration_min": numeric(walk), "avg_hr": numeric(hr), "max_hr": numeric(peak)})
    if any(word in low for word in ("strength", "upper", "core")):
        workouts.append({"id": f"{day}-strength-1", "sport": "strength", "title": "Strength / PT",
                         "intensity": "strength", "intensity_basis": "not_applicable", "exercises": exercises(str(details or ""))})
    if not workouts:
        if "rest" in low and not uncertain:
            return DayRecord.model_validate({**base, "status": "rest"})
        return None
    return DayRecord.model_validate({**base, "status": "workouts", "workouts": workouts})


def main():
    from openpyxl import load_workbook
    parser = argparse.ArgumentParser()
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--replace", action="store_true")
    args = parser.parse_args()
    wb = load_workbook(args.workbook, read_only=True, data_only=True)
    root = data_root()
    count = skipped = 0
    for index, row in enumerate(wb["Two-Week Log"].iter_rows(min_row=2, values_only=True), start=2):
        record = convert(row, index)
        if record is None:
            continue
        path = path_for(root, record.date)
        if path.exists() and not args.replace:
            skipped += 1
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(record.model_dump(mode="json", exclude_none=True), indent=2) + "\n")
        count += 1
    archive = root / "archive_weekly.json"
    if not archive.exists() or args.replace:
        weeks = [{"start": (r[0].date() - timedelta(days=6)).isoformat(), "run_miles": r[1]}
                 for r in wb["7-Week Mileage"].iter_rows(min_row=2, values_only=True)
                 if isinstance(r[0], datetime) and numeric(r[1]) is not None]
        root.mkdir(parents=True, exist_ok=True)
        archive.write_text(json.dumps({"source": "2026-11-08 high-fidelity log · 7-Week Mileage", "weeks": weeks}, indent=2) + "\n")
    print(f"Imported {count} days; preserved {skipped} existing days.")


if __name__ == "__main__":
    main()
