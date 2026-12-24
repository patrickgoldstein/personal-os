# Dojo Error Bank

The Error Bank is a high-signal ledger of recurring mistakes, broken mental models, and high-confidence misses. Its job is to turn every failure into a targeted future drill instead of letting errors vanish into chat history.

## Standardized Error Taxonomy

Use these exact tags (aligned with `schemas/dojo-session.schema.json`):

| Tag | Meaning | Primary Fix |
| :--- | :--- | :--- |
| `setup_blindness` | Could not identify the right theorem, transform, or framing from a blank page. | `cold-start-derivation` Phase 1 drills |
| `theorem_condition_missed` | Applied a method without verifying prerequisites (e.g., convergence, linearity, independence). | `socratic-interrogator` edge-case probes |
| `conceptual_inversion` | Remembered a relationship backwards or conflated two distinct definitions. | Contrastive micro-drills + `calibration-rubric.md` |
| `boundary_or_edge_case` | Handled the general case but missed singular, degenerate, or boundary behavior. | `debug` tier drills |
| `algebraic_slip` | Sound strategy, execution error in sign, factor, or manipulation. | Sanity-check habits (dimensions, limiting cases) |
| `notation_confusion` | Misread or overloaded symbols across chapters. | Update course `formula-reference.md` |
| `time_pressure_stall` | Knew the concept but burned too much time deciding or grinding. | Timed `exam-grader` blocks |

## Lifecycle Rules

1. **Create:** Automatically log an entry (`templates/error-entry.md`) on any `high_confidence_miss` or any concept scoring `< 75%`.
2. **Escalate:** If `Occurrences >= 2`, set `decay_flag: true` on the parent concept in `mastery-state.json` and link back to the relevant section in `module-mapping.md`.
3. **Clear:** Move to `status: cleared` only after passing 2 consecutive zero-hint cold-start drills spaced >= 48 hours apart.
