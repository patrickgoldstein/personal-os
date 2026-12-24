# Dojo Session Log — {{SESSION_ID}}

- **Date:** {{TIMESTAMP_ISO}}
- **Course:** `{{COURSE_ID}}`
- **Sparring Mode:** `{{SPARRING_MODE}}`
- **Duration:** {{TOTAL_TIME_MIN}} min
- **Average Score:** {{AVG_SCORE}}%
- **High-Confidence Misses:** {{HIGH_CONFIDENCE_MISSES}}

---

## Attempt Telemetry

| Drill ID | Concept(s) | Tier | Pre-Conf (1–5) | Score | Time (s) | Hints | Calibration Verdict | Error Tags |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :--- | :--- |
| `{{DRILL_ID}}` | `{{CONCEPT_IDS}}` | `{{TIER}}` | {{CONFIDENCE_PRE}} | {{SCORE}}% | {{TIME_SEC}} | {{HINTS_USED}} | `{{CALIBRATION_VERDICT}}` | `{{ERROR_TAGS}}` |

---

## Breakdown & Diagnostics

### Attempt 1 — `{{DRILL_ID}}`
- **What Held Up:** {{STRENGTHS}}
- **Exact Failure Point:** {{FAILURE_POINT}}
- **Error Bank Action:** {{ERROR_BANK_REF_OR_NONE}}

---

## State Updates Proposed (`mastery-state.json`)

- **Flagged Decayed (`decay_flag: true`):** {{CONCEPTS_FLAGGED_DECAYED}}
- **Next Priority Focus:** {{NEXT_FOCUS_CONCEPTS}}
- **FSRS Next Review Adjustments:** {{FSRS_SUMMARY}}
