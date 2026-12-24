# Learning agent instructions

Read `preferences/` and the relevant course context before producing study materials. Use the relevant template and complete `quality/review-checklist.md`. Explicit current user instructions override defaults. Do not silently change persistent preferences; propose changes for approval. Never invent source questions or claim to have inspected unavailable examples.

For every new course module, read `preferences/module-package.md` and produce the three-document package using `templates/instructional-guide.md`, `templates/worked-problems.md`, and `templates/exam-reference.md`. Use `templates/module-review.md` as the package index.

---

## Closed-Loop Courses <-> Dojo Contract

Education workflows operate as a two-way feedback loop between `courses/` (synthesis) and `dojo/` (verification). Practice Dojo supports **two explicit modes** that share the underlying FSRS scheduler and persistent Error Bank while keeping problem provenance strictly separated:

- **Mode 1 — Original HW/Quiz Bank** (`docs/product-design-proposal.md`): Uses **only exact original homework and quiz problems**—no AI-generated variants are mixed into this bank, and assigned textbook exercises remain in section practice. Supports deterministic selection strategies (`Smart`, `Targeted`, `Coverage`, `Exam`), pass/cycle coverage tracking, snapshots, and explicit owner module assessment.
- **Mode 2 — Cold-Start FSRS Sparring** (`domains/education/dojo/README.md`, `domains/education/dojo/AGENTS.md`): Uses tiered drills (`recall`, `apply`, `derive`, `debug`), `stripped` cold-start variants with method cues removed, pre-attempt confidence calibration (`1–5`), Error Bank remediation, and `dojo_gate` mastery promotion. Derived/stripped variants are always explicitly labeled and never stored as original instructor questions.

1. **Course -> Dojo Handoff (Seeding):**
   - Preserve exact original homework/quiz problems for **Original HW/Quiz Bank** mode without inventing or substituting wording.
   - Whenever a `module-package.md` workflow completes for a course module, also seed **5–10 tiered drills** for **Cold-Start FSRS Sparring** conforming to `schemas/dojo-drill.schema.json` covering every concept in that module's `concept-graph.yaml`.
   - Include at least **2 `stripped` cold-start variants** derived from `worked-problems.md` with method cues removed (explicitly labeled as derived sparring drills).
   - Set the module status in `mastery-state.json` to `artifacts_ready` (never `dojo_verified` on artifact creation alone).

2. **Dojo -> Course Feedback (Decay & Remediation):**
   - After every Dojo session (`domains/education/dojo/AGENTS.md` or Original HW/Quiz Bank review), update shared FSRS scheduling state and `mastery-state.json` (`mastery_score`, `calibration_bias`, review history) as applicable to the mode.
   - If a concept logs a `high_confidence_miss` (`domains/education/quality/calibration-rubric.md`) or fails 2+ drills/problems, set `decay_flag: true`, record the failure mode in `dojo/error-bank/`, and surface the exact section in `module-mapping.md` for targeted review.
   - Promote a module to `dojo_verified` only when every threshold in `dojo_gate` (`schemas/course-module.schema.json`) is met.
