# Education Dojo

The **Dojo** is the active-practice, calibration, and adversarial stress-testing counterpart to `domains/education/courses/`.

Where `courses/` synthesizes material into clean study artifacts (`module-review.md`, `worked-problems.md`, `formula-reference.md`), the Dojo exists to **introduce productive friction**, expose hidden illusions of competence, and verify exam readiness under cold-start conditions.

## Dual-Mode Architecture

Practice Dojo supports two explicit, non-overlapping modes backed by a **shared FSRS scheduler and persistent Error Bank**:

1. **Original HW/Quiz Bank Mode** (see `docs/product-design-proposal.md`):
   - Trains strictly on **exact original homework and quiz problems** from the course (zero AI-generated variants; assigned textbook exercises remain in section practice).
   - Supports configurable session sizes, concept-group filtering, deterministic strategies (`Smart`, `Targeted`, `Coverage`, `Exam`), pass coverage tracking, and explicit owner module assessment.
2. **Cold-Start FSRS Sparring Mode** (detailed below and in `domains/education/dojo/AGENTS.md`):
   - Trains with tiered drills (`recall`, `apply`, `derive`, `debug`), `stripped` cold-start variants with method cues removed, pre-attempt confidence calibration (`1–5`), Error Bank resurfacing, and `dojo_gate` mastery promotion (`artifacts_ready` -> `dojo_verified`).
   - Derived drills and stripped variants are always explicitly labeled and never mixed into the Original HW/Quiz Bank.

## Core Principles

1. **No Passive Completion:** A course module is not mastered when its study guide is generated—it is mastered when its `dojo_gate` passes (`schemas/course-module.schema.json`).
2. **Calibration Before Feedback:** Every drill begins with a 1–5 pre-attempt confidence rating. A *high-confidence miss* (confidence 4–5, score < 70%) is treated as a P0 remediation item.
3. **Escalating Difficulty Tiers:** Drills progress across four tiers:
   - `recall` — define concepts, state hypotheses/conditions, explain intuition.
   - `apply` — solve a constrained problem using the right method.
   - `derive` — cold-start setup or first-principles derivation without scaffolds.
   - `debug` — spot and fix subtle errors in a flawed proof, derivation, or model.
4. **Closed Feedback Loop:**
   - **Course -> Dojo:** Completing a `module-package.md` workflow seeds 5–10 drills mapped to `concept-graph.yaml`.
   - **Dojo -> Course:** Failing a concept twice or logging a high-confidence miss sets `decay_flag: true` in `mastery-state.json` and logs a structured entry in `error-bank/`.

## Directory Structure

- `AGENTS.md` — Strict execution rules for AI agents running Dojo sessions.
- `sparring-modes/` — Persona specifications (`socratic-interrogator.md`, `exam-grader.md`, `cold-start-derivation.md`).
- `templates/` — Standardized Markdown templates for session logs and error-bank entries.
- `error-bank/` — Persistent catalog of failure modes, misconception patterns, and targeted re-drills.
- `sessions/` — Timestamped session logs and JSON telemetry matching `schemas/dojo-session.schema.json`.

## Recommended Cadence

- **Daily Micro-Spar (15–20 min):** 3–5 drills prioritized by (1) `decay_flag == true`, (2) overdue `fsrs_state.next_review`, (3) `error-bank/` resurfacing.
- **Weekly Cold-Start Exam Block (45–60 min):** Run `exam-grader.md` across mixed modules with zero hints and strict time-boxing.
- **Pre-Exam Calibration Sweep (72 hrs before exam):** Clear all open `high_confidence_miss` entries and verify every module concept is at mastery >= 4.
