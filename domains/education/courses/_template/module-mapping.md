# Module Mapping — {{COURSE_TITLE}}

Maps syllabus modules to study artifacts (`templates/`), prerequisite concept nodes (`concept-graph.yaml`), and Dojo verification gates (`schemas/course-module.schema.json`).

| Module ID | Title | Weeks | Concept IDs | Study Artifacts | Dojo Gate Status | Notes / Decay Flags |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `mod-01` | {{MODULE_1_TITLE}} | W1–W2 | `{{COURSE_ID}}.concept-a`, `{{COURSE_ID}}.concept-b` | [ ] Review [ ] Worked [ ] Formula | `not_started` | — |
| `mod-02` | {{MODULE_2_TITLE}} | W3–W4 | `{{COURSE_ID}}.concept-c` | [ ] Review [ ] Worked [ ] Formula | `not_started` | — |

## Closed-Loop Workflow
1. Generate module package artifacts (`domains/education/preferences/module-package.md`).
2. Seed 5–10 tiered drills in `domains/education/dojo/` mapped to the module's Concept IDs.
3. Update status from `artifacts_ready` -> `dojo_verified` only after clearing `dojo_gate`.
4. Any Dojo `decay_flag` must be reflected in the **Notes / Decay Flags** column before exam review.
