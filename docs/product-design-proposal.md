# Personal OS — Product design and interaction architecture

Status: **Draft for owner review (v0.3, 2026-12-15)**. Revisit before implementation. This proposal captures the agreed direction and candidate designs, not a finalized specification or implemented capability. Existing roadmap remains the baseline until the next design review reconciles it with this proposal.

## Product intent

Automate the organization of life, not the living of it. Reduce the friction between deciding to do something valuable and actually doing it. Preserve owner control, local-first data, contextual AI, traceability, and productive intellectual effort. Optimize for sustainable capability and outcomes rather than task completion alone.

## Interaction architecture

Choose a primary interaction pattern according to the nature of the work. Combine patterns as needed.

| Pattern | When to use | Example |
|---|---|---|
| Pipeline | Repeatable multi-stage transformation with inputs, outputs and checkpoints | Weekly academic module |
| Dashboard | Continuous state and trends | Fitness, finances |
| Project workspace | Nonlinear goal-oriented work, dependencies and milestones | Software, home projects |
| Knowledge hub | Search, retrieval and relationships | Technical knowledge, reading |
| Timeline/routines | Dates, recurring obligations and milestones | Family, appointments |
| Registry | Persistent entities with history and documentation | House, vehicle, equipment |
| Competency roadmap | Skill objectives, prerequisites and evidence | Professional development |

### Domain matrix (proposed)

| Domain | Primary | Supporting |
|---|---|---|
| Academics | Pipeline | Dojo, knowledge hub |
| Fitness | Dashboard/calendar | Weekly training pipeline |
| Nutrition | Dashboard | Meal planning pipeline |
| Investing | Dashboard | Research pipeline, decision journal |
| Personal finance | Dashboard | Timeline, decision workflows |
| Professional development | Competency roadmap | Learning pipeline, Dojo |
| Software and side businesses | Project workspace | Research, knowledge hub |
| Home | Registry | Projects, maintenance timeline |
| Family | Timeline | Checklists, knowledge hub |
| Reading/research | Knowledge hub | Research pipeline |
| Major decisions | Pipeline | Decision journal |
| Daily routines | Calendar/checklist | Habit tracking |

Candidate pipelines:
- Fitness: Assess → Plan → Train → Recover → Review. Daily landing page emphasizes today's workout and readiness; weekly review adapts the plan.
- Investing: Collect → Analyze → Evaluate → Decide → Monitor. Biweekly/quarterly instances, versioned research, evidence, decision or no action, thesis invalidation and follow-up. No automated trades.
- Skill acquisition: Define → Learn → Build → Validate → Retain. Reuse education concepts and Dojo; include real projects and measurable demonstrations.
- Major decisions: Define → Research → Compare → Decide → Evaluate. Preserve criteria, sources, alternatives, trade-offs, rationale, outcome.
- Nutrition: Plan → shop/prep → execute → review, tentative; avoid needless tracking.

## Weekly Academic Pipeline (first vertical slice)

Motivation: finals preparation revealed costly retrieval of old questions and context, repeated study guide revisions, and insufficient independent retesting. Preserve the owner's actual workflow: retrieve Canvas instructions, obtain textbook section PDFs, study each of typically 2–4 sections and solve assigned textbook problems on paper, compile a module companion, complete weekly homework/quiz, and review cumulatively.

Hierarchy: course offering/semester → module/week → sections and module-level assignments. Six persistent, nonblocking tabs; progress reflects evidence rather than selected tab. Resume anywhere, add sources incrementally, and invalidate affected derived outputs.

```mermaid
flowchart LR
 I[Ingestion] --> S[Sections: source, guide, learn, problems]
 S --> M[Combined module companion]
 M --> A[Assignments]
 A --> D[Dojo]
 D --> C[Consolidation]
 C --> R[Reflect]
 R --> N[Next week]
 D -. relearn .-> S
```

| Tab | Experience | Outputs |
|---|---|---|
| Ingestion | Paste Canvas module instructions or screenshot, confirm extracted sections and assigned problem references; upload permitted textbook PDFs | Module structure, source checklist, flagged gaps |
| Sections | Repeat source → interactive guide → learning → assigned textbook problems for each section | Canonical section content, attempts, combined module companion available before homework |
| Assignments | Paste authorized Canvas homework/quiz screenshots directly; no intermediary PDF or external chat required | Original question records, verified extraction, feedback, worked solutions where permitted |
| Dojo | Dual-mode practice: (1) Original HW/Quiz Bank for exact instructor problems, and (2) Cold-Start FSRS Sparring for tiered drills, calibration, and Error Bank remediation | Session history, coverage, calibration & FSRS state, Error Bank entries, owner assessment, `dojo_gate` readiness |
| Consolidation | Inspect incremental changes, resolve source/math uncertainties, approve durable edits | Updated cumulative resources and exports |
| Reflect | Brief weekly retrospective | Priorities, maintenance and learning metrics |

### Ingestion

Manual Canvas retrieval is sufficient for MVP; direct LMS integration deferred. Optional lecture videos/slides are supplemental, not required. Support text, clipboard screenshots, PDF upload; preserve source identity, page/image reference and extraction status. Distinguish required reading without assigned problems from missing information. Auto-create section records and problem references after approval. Match uploaded section PDFs to references; flag missing originals, diagrams or choices; never reconstruct a missing question as original. Proposed human setup target under two minutes excluding source acquisition and AI latency; every assigned reference extracted or flagged.

### Interactive section document — agreed default

Read full section guide in-app, with printable PDF export from the same canonical content. Navigation by objectives, theory, formulas, worked examples, assigned problems and summary. Render Markdown/LaTeX; show original source alongside guide; expandable worked solutions; persist reading position and contextual tutor history. Select text/equation or active problem to ask questions; save useful explanation as a proposed targeted edit, inspect/approve diff, propagate to affected module and semester exports. Interactive plots and simulations later. Named formulas include purpose, conditions, adjacent examples; original problem statement before solution, with intermediate steps.

### Paper-first practice — agreed

Solve on paper; quick self-report after checking answer, optional hints, optional photo of handwritten work for diagnostic feedback. No mandatory transcription or photography. Record outcome (independent, assisted, incorrect, unable, skipped), reference use, hints and solution-reveal events permanently even when hidden again; optional notes and mistake categorization. Self-report distinct from verified grading. Tutor explains; practice gives progressive hints; exam mode withholds help until submission. Course rules govern assistance; no unauthorized assessment capture or transmission.

### Canvas homework and quiz ingestion

Paste/drop authorized screenshots directly into assignment workspace, before or after completion as allowed. Preserve original images locally; extract exact statement, choices, diagrams, visible submitted answer and instructor feedback with source links and verification status. AI solutions distinguished from official solutions. Deduplicate repeated imports without merging legitimately different questions. Flag uncertain math or incomplete screenshots. Compile assignment companion and update question bank automatically after approval. Quizzes/graded work reviewed only in accordance with course rules.

### Practice Dojo — dual-mode structured training and FSRS sparring (agreed)

The Practice Dojo supports **two explicit modes** sharing the underlying FSRS scheduler and persistent Error Bank, while keeping source provenance and problem boundaries strictly separated:

#### Mode 1 — Original HW/Quiz Bank (exact instructor problems)
Only original homework and quiz problems are eligible in this mode. Assigned textbook exercises remain in section practice; **no AI-generated variants** are ever mixed into the Original HW/Quiz Bank. Owner chooses a module; AI may propose related problem groups at ingestion, editable by owner. Sessions work through coherent groups or prioritized subsets with configurable total quotas (e.g., Quick 2, Standard 5, Deep 8, Comprehensive all, plus optional concept-group filtering) and explicit strategies (`Smart`, `Targeted`, `Coverage`, `Exam`). Save preferences and launch with one or two clicks.

Deterministic selection: prioritize due weak questions, uncovered questions in the current cycle, due assisted/reviewed questions, then recent remediation; stable recency/ID tie-break with round-robin group rotation to prevent starvation. Track unique attempted questions per group and cycle, lifetime history, independent correctness, assistance, and recency separately. Skips do not count as attempted coverage. No duplicates within a session; small groups cap at available count. Persist selected IDs/order and question snapshots so resume is stable. Coverage cycle resets only after all eligible questions are attempted or on explicit owner reset; preserve history and handle newly added questions. Coverage is not mastery.

End session: show selected/attempted/skipped counts, group coverage, independent and assisted results, notes, and unresolved weaknesses. Owner explicitly chooses Reviewed, Needs more review, Needs relearning, or Partial/resume. Partial sessions do not automatically mark the module reviewed. Module-level review status and due dates remain visible on the semester dashboard alongside shared FSRS scheduling state (UTC dates throughout).

#### Mode 2 — Cold-Start FSRS Sparring (tiered drills, calibration, and `dojo_gate`)
For deeper exam readiness, transfer, and misconception detection, Cold-Start FSRS Sparring operates alongside the Original HW/Quiz Bank using the contract in `domains/education/AGENTS.md` and `domains/education/dojo/README.md`:
- **Tiered drills & stripped variants:** Supports `recall`, `apply`, `derive`, and `debug` tiers, including `stripped` cold-start variants derived from worked problems with method cues removed. Derived/AI-assisted drills are always explicitly labeled and kept separate from the Original HW/Quiz Bank.
- **Pre-attempt confidence calibration:** Requires a 1–5 confidence rating before feedback or hints; logs `high_confidence_miss` outcomes as P0 remediation items per `domains/education/quality/calibration-rubric.md`.
- **Shared FSRS scheduler & Error Bank:** Updates concept/item FSRS intervals, `decay_flag`, and structured Error Bank entries across both modes so mistakes surfaced in Original HW/Quiz Bank reviews or Cold-Start Sparring reinforce the same remediation loop and prerequisite concept graph.
- **Closed-loop mastery promotion:** Completing study artifacts sets module status to `artifacts_ready`; promotion to `dojo_verified` requires passing every threshold in `dojo_gate` (`schemas/course-module.schema.json`).

### Living academic resources

Preserve instructional companion, worked problem companion and condensed exam reference, plus canonical concepts/formulas, question records, mistake log and review state. Derive section, combined module and semester documents from canonical approved content; module companion can be rendered before homework and updated afterward. Correct once, regenerate affected outputs; no semester-wide reconstruction. Store restricted raw sources locally, not Git. Persist stable IDs, source/version, concept links, problem group membership, source type, verified solution and hints; attempt and session records independent of scheduling state.

### Metrics and acceptance criteria

Primary operational KPI: **Weekly Academic Maintenance Time (WAMT)** = active human minutes spent importing, organizing, checking and updating weekly resources, correcting extraction or document errors, and curating the question bank. Track AI wait time separately; exclude actual studying. Capture baseline before optimization; avoid burdening the user with time logging.

| Metric | Initial target | Mature target |
|---|---:|---:|
| WAMT | 45 min/week | 15 min/week |
| Review setup | 5 min | under 1 min |
| Relevant question retrieval | 60 sec | under 10 sec |
| Source coverage (eligible scoped items) | 95% | 100% |
| Scheduled reviews completed | 80% | 90%+ |
| Active learning share | 75% | 90%+ |
| Finals document preparation | 60 min | under 15 min |

These are hypotheses, not observed measurements or guarantees. Track independent accuracy, delayed retention, competency coverage, solve time, hint dependency, repeated errors, AI spend per course and correction rate. Do not optimize speed at the expense of source fidelity or mathematical correctness. Define denominators and track missing/unverified content explicitly; avoid false precision in mastery scores.

MVP acceptance: process one real authorized module end-to-end; resume stages after restart; source traceability and exact questions or flagged gaps; contextual tutor and persistent attempt history; launch a deterministic module review of original homework/quiz questions with configurable group quotas, persistent coverage and owner assessment; review and export incremental document updates; record maintenance time and AI usage; preserve existing content on correction; deterministic scheduling and rendering tests; owner can inspect/override proposed changes. Interactive simulations and advanced mastery models can follow.

## Command center

Three levels: Command Center (what needs attention?), domain workspace (how am I doing?), activity/workflow (what am I doing now?). Command Center views: Today (next useful actions, due reviews), This week (active pipeline instances and blockers), Overview (domain navigation). Do not manufacture urgency or force all life activities into metrics. Provide a contextual assistant with scoped permissions.

## Shared architecture

```mermaid
flowchart TD
 D[Domain workspaces] --> U[Interaction primitives: pipeline, dashboard, project, hub, timeline, registry]
 U --> S[Shared services: AI, documents, search, scheduling, metrics, tasks, versions]
 S --> P[Persistent data: SQLite, local files, search index, relationships]
```

Candidate pipeline model: definition and version; stage definitions and domain-specific UI; instance; stage state; inputs/outputs and provenance; dependencies and invalidation; approval gates; recurrence; time/cost events; retrospective. Keep business logic separate from UI. Reuse services and interfaces, not identical screens. Start with a concrete academic implementation; extract generic abstractions once a second real workflow establishes commonality. Avoid building a generic workflow designer prematurely.

Cross-cutting: local-first, backup/export, source and version traceability, typed validated AI outputs, user approval for durable changes, no secrets or restricted raw content in Git, model/provider and token/cost metering, scoped contextual tutor. Existing architecture and security policies remain applicable. AI integration is essential for the academic workflow, not an optional late add-on.

## AI engine

See [AI engine design](ai-engine-design.md) for the proposed cloud-first inference architecture, task contracts, context retrieval, tool permissions, metering and future local inference. AI is required in the academic MVP; no GPU purchase or local model requirement.

## Implementation direction (proposed, pending roadmap reconciliation)

1. Academic end-to-end weekly pipeline, three-document package, contextual AI, Dojo, basic spaced repetition, maintenance metrics.
2. Generalize proven shared infrastructure as needed; expand to independent professional skill learning.
3. Fitness dashboard and weekly feedback workflow.
4. Projects and cross-domain knowledge retrieval.
5. Selectively add finance/research, home and family workflows.

P0 candidate capabilities: persistent course/week workspace, pipeline tabs, ingestion/source provenance, companion generation, contextual tutor, question bank/attempt history, basic review scheduling, incremental documents. Minimal time and cost instrumentation is necessary to test the MVP hypothesis. P1: richer metrics, handwritten evaluation, interactive visualizations, refined grading. P2: cross-course links and advanced adaptation. Scope each as vertical slices, not a single giant release.

## Next design review — before development

- [x] Refine six tabs, nested section workflow, interactive document, paper-first practice and module-level Dojo.
- [ ] Validate the agreed workflow with one authorized real module end-to-end; test extraction and failure modes.
- [ ] Decide minimum document rendering/export and extraction fidelity; test math and figures.
- [ ] Decide UI stack based on tabbed interactive workflow, not prior assumptions alone.
- [ ] Reconcile ROADMAP.md, BACKLOG.md, domain specs and AI integration timing (current roadmap places embedded AI after fitness; proposal brings minimum AI into academic MVP).
- [ ] Agree on MVP vertical slices, WAMT baseline method and acceptance targets.
- [ ] Decide what should remain explicitly out of scope; review privacy and approval boundaries.

## Revision log
- v0.1 — 2026-12-12: captured weekly pipeline, interaction patterns, domain matrix, command center, shared architecture, metrics and proposed implementation direction. No code changes.

- v0.2 — 2026-12-13: owner walkthrough refined nested section workflows, interactive guides, paper-first practice, direct screenshot ingestion, module-level Dojo and deterministic group rotation. Linked AI engine proposal.
- v0.3 — 2026-12-15: reconciled Practice Dojo into an explicit dual-mode specification supporting both (1) **Original HW/Quiz Bank** (exact instructor problems, zero AI variants, module-level coverage & owner assessment) and (2) **Cold-Start FSRS Sparring** (tiered drills, stripped variants, confidence calibration, Error Bank, and `dojo_gate` mastery promotion), sharing the underlying FSRS scheduler and Error Bank. Roadmap reconciliation remains pending.
