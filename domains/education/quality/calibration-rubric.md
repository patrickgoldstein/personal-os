# Retention & Confidence Calibration Rubric

This rubric evaluates **learner calibration** during Dojo drills—measuring whether self-assessed certainty matches actual exam-grade performance.

## Pre-Attempt Confidence Scale (`confidence_pre`)

| Rating | Meaning |
| :---: | :--- |
| **1** | Guessing / no clear starting path |
| **2** | Recognize the topic, unsure of method or conditions |
| **3** | Know the general approach, expect friction in execution |
| **4** | Confident in setup and execution; minor slip possible |
| **5** | Cold-start mastery; could teach or defend under exam pressure |

## Calibration Matrix

| Pre-Confidence | Score >= 80% | Score 60–79% | Score < 60% |
| :---: | :--- | :--- | :--- |
| **High (4–5)** | `calibrated_mastery` | `high_confidence_miss` (warning) | **`high_confidence_miss` (P0)** |
| **Medium (3)** | `calibrated_mastery` | `calibrated_gap` | `calibrated_gap` |
| **Low (1–2)** | `underconfident_pass` | `calibrated_gap` | `calibrated_gap` |

## Automated Actions by Verdict

1. **`high_confidence_miss` (Highest Priority Signal):**
   - Immediately log a P0 entry in `domains/education/dojo/error-bank/`.
   - Set `decay_flag: true` on the parent concept in `mastery-state.json`.
   - Reset FSRS stability interval to <= 24 hours and schedule a `socratic-interrogator` follow-up.
2. **`calibrated_gap`:**
   - Expected during active learning. Log error tag if score < 75% and schedule normal FSRS review.
3. **`underconfident_pass`:**
   - Do not penalize mastery, but schedule a timed `cold-start-derivation` drill to build execution fluency and speed.
4. **`calibrated_mastery`:**
   - Advance FSRS stability interval and increment `mastery_score` (capped at 3 until a zero-hint `stripped` drill passes).
