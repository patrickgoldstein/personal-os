# Error Entry — {{ERROR_ID}}

- **Concept ID:** `{{CONCEPT_ID}}`
- **Course:** `{{COURSE_ID}}`
- **Error Tag:** `{{ERROR_TAG}}`
- **Severity:** `P0-high-confidence-miss` | `P1-recurring` | `P2-mechanical`
- **Status:** `open` | `re-drilled` | `cleared`
- **First Seen:** {{FIRST_SEEN_DATE}}
- **Occurrences:** {{COUNT}}

---

## What Happened
- **Triggering Drill:** `{{DRILL_ID}}`
- **What I Believed / Did:** {{WRONG_STEP_OR_ASSUMPTION}}
- **Why It Failed:** {{ROOT_CAUSE}}

## Correct Mental Model & Invariant
> {{SHARP_CORRECT_RULE_OR_INVARIANT}}

## Detection Cue (Exam Trigger)
- **Next time I see:** {{PATTERN_OR_SIGNAL}}
- **I will immediately check:** {{VERIFICATION_STEP}}

## Clearance Criteria
- Pass **2 consecutive** `stripped` cold-start drills on `{{CONCEPT_ID}}` separated by at least **48 hours** with `score >= 85%` and `hints_used == 0`.
