# Roadmap

Status: initial planning baseline, 2026-12-12. Phases are ordered by dependency, not promised delivery dates. First implementation priority: Practice Dojo before the next course. Treat technologies as proposed until validated.

## Phase 0 — Repository foundation
- Initialize private repository; import education preference and template draft.
- Confirm global and domain instructions; distinguish confirmed preferences from proposals.
- Inventory and recover historical materials; record provenance, version, approval status and access restrictions.
- Establish local data directory, schema conventions, security policy, and architecture decisions.
- Define small issues with testable acceptance criteria.

**Exit:** repository accessible, baseline committed, inventory and privacy rules documented; no credentials or sensitive raw records tracked.

## Phase 1 — Practice Dojo MVP
- Course/module/concept/question registry; stable IDs and source links.
- Markdown/LaTeX document navigation; three-document module package.
- Manual question creation/import, answer reveal, self-rating, session filtering.
- Integrate a tested FSRS implementation; persist review events and scheduling state.
- Distinguish question types and concept-level proficiency; support mistake notes.
- Simple daily queue and progress view; export/import data.

**Exit:** one real module can be studied and reviewed across application restarts; due dates and history survive restart; deterministic scheduler tests pass; equations render correctly.

## Phase 2 — Fitness MVP

Feature branch implementation (2026-12-20): weekly dashboard, deterministic summaries, schema-validated Git journal and partial historical import. Full historical reconciliation, a complete post-race backfill, local raw-record enrichment and provider integrations remain open.
- Import original marathon workbook locally without modifying source.
- Reconcile detailed activity rows, weekly summaries, units, dates and confidence; flag discrepancies.
- Visualize mileage, long runs, cycling duration, power/HR where present, planned versus actual, and subjective notes.
- Provide a manual activity-entry workflow.
- Investigate Garmin and Strava APIs, eligibility, terms, scopes and available metrics; implement only permitted adapters.
- Support idempotent import and deduplication across sources; retain provenance.

**Exit:** historical trends reconcile to verified source totals; repeat imports do not duplicate activities; missing metrics remain missing. Sync is optional until verified.

Per-workout five-zone durations and weekly aggregation are implemented on the review branch. Historical estimates remain combined Z1–2 / Z3–5 and are labeled as estimates.

## Phase 3 — Embedded application AI
- Provider interface with OpenAI first; configuration and model choice.
- Context assembly: global/domain instructions, relevant documents and user-authorized records.
- Streaming tutor, typed tool calls, question generation, explanations, and proposed document edits.
- Validate generated math and source fidelity; approval for durable content/preference changes.
- Render revised PDFs from versioned source; track usage and costs; redact secrets.

**Exit:** tutor can generate validated questions and propose a reviewable guide revision without broad filesystem/shell access. No automatic preference changes.

## Phase 4 — Adaptive learning and knowledge graph
- Prerequisite and cross-course concept links; targeted practice from mistakes.
- Custom sessions, interleaved problem types, exam simulation, formula and method recognition drills.
- Mastery evidence separate from scheduling; support long-term retention and prerequisite remediation.
- Evaluate grading reliability; use deterministic checks when feasible and allow correction of AI grades.

**Exit:** user can select a weak topic, see prerequisite links, and practice it using persistent mastery history.

## Phase 5 — Developer Studio
- Evaluate OpenCode SDK or supported Codex integration; continue using external coding sessions until justified.
- Isolated workspace/branch, limited permissions, test runs, diff and explicit merge/deploy approval.
- Never expose raw personal records or application secrets to coding agent by default.

**Exit:** a feature request can produce a tested, reviewable patch in isolation; no uncontrolled self-modification of the running application.

## Phase 6 — Expand selectively
- Research playbooks and watchlists; career and entrepreneurship knowledge; engineering standards.
- Additional integrations, mobile access, stronger search and analytics only when warranted.
- Evaluate whether UI/backend/database upgrades solve demonstrated needs.

## Cross-cutting quality gates
Privacy, source provenance, reproducible math, import idempotency, backup/export, user-approved durable mutations, and regression tests. Prefer small working vertical slices over speculative infrastructure.

## Investing workspace

P0 through P3 are implemented on the feature branch for review. The [Investing workspace](domains/investing/README.md) includes the research ledger, historical charts, sector and bond comparisons, editable themes, confirmed holdings imports, exposure and fee analysis, and encrypted local backup. Playbook recovery and verification remain open.

## Local workspace preview · items 50–53
Implemented on the review branch. Today includes a fourteen-day lookahead,
month browsing, decision follow-ups and personal reminders. Reading & Ideas,
Lab and People share a local editor and searchable titles. Live Calendar
permissions and source-specific recurrence behavior still need owner validation.

## Life Admin preview

Implemented on the review branch. House, Car and Taxes group local tasks,
maintenance history and labeled originals. Today shows open tasks due within
seven days and all overdue tasks. Attachments live inside daily-life.sqlite
so backups include the originals and deletes cascade in one transaction.

Item 56 adds a dated activity timeline to each maintenance and service event
on the review branch. Notes do not schedule tasks or Today reminders.

## Course completion (review branch)

Courses can be marked complete and reopened. Today and Study Plan use current
courses for active work. Completed courses retain their materials, practice
sessions and scheduling history for deliberate review.

## Resources hub · item 60 (review branch)

Implemented on the review branch. Resources stores saved web links, X.com
posts/threads, repositories, papers, videos, and tools with custom categories
and permanent local snapshots in daily-life.sqlite. Includes SSRF-protected
metadata unfurling with offline fallback, Inbox/Reference/Archived triage,
1-click Browser Clipper bookmarklet capture, Global Search (`Cmd+K`) indexing,
and 1-click promotion into Continuous Learning, Lab, and Sparks.

## In-app book reader and Continuous Learning link · item 59 (review branch)

Implemented on the review branch (Phases A–C). Books in Reading & Ideas support
managed local copies of DRM-free EPUB, PDF, Markdown, and TXT files with
validation, HTTP Range streaming, Warm Paper / Sepia / Night themes, Focus Mode,
TOC and local in-book search, and auto-synced reading position. Continuous
Learning Book tasks detect owned library copies (explicit link or normalized
title match) with `In Library` indicators and round-trip `Read` deep-links.
EPUB Page Layout offers Single Page and Continuous Scroll. Single Page reflows
text to the available reader height as the window or text size changes.
On the v1.1 review branch, EPUB and PDF selections can be saved as Sparks and
reopened at their stored passage. Browser validation and owner review remain
required before treating this work as shipped.

## Next-Phase Roadmap (Waves 1–3)

Approved sequencing for Personal OS after PR #15. Items remain planned or on
review branches until explicitly validated and merged by the owner.

### Wave 1 — Foundation, Navigation & Capture
- **Studio Shell 5-domain consolidation (item 61, review branch):** Consolidate top-level navigation into five calm domains (`Today` · `Learn` · `Library` · `Strategy` · `Life`) with a contextual secondary strip, per-domain last-visited memory, optional pinned shortcuts, domain-grouped `Cmd+K` search, and a mobile bottom dock.
- **Mobile PWA + Tailscale + iOS Shortcut + DM Capture (planned / parallel branch):** Installable local-first mobile web experience over Tailscale with quick capture from iOS Shortcuts and lightweight DM/inbox capture into Resources and Sparks.
- **Living Directions in Lab — Phases 1–3 (planned / parallel branch):** First-class long-horizon Directions inside Lab linking goals, principles, projects, decisions, and review check-ins.

### Wave 2 — Reflection, Durability & Reading Loop
- **Weekly Executive Review Loop (academic preview):** Guided weekly cadence across Today, Learn, Library, Strategy, and Life to review progress, close stale loops, and set next-week intent.
- **Unified Encrypted Full-OS Backup (review branch; durability validation pending):** Single passphrase-encrypted local backup and verified restore covering SQLite databases, goals, and managed book/document blobs outside Git.
- **Book Reader v1.1 Highlights → Sparks (review branch):** In-reader text-selection highlights with one-click capture into Reading & Ideas Sparks and deep-link return to exact passage locations.

### Wave 3 — Cross-Pillar Intelligence
- **Universal command search (review branch):** Grouped local search and command
  palette actions span academic, learning, library, strategy and life records.
  Browser validation and owner review remain required before this is shipped.
- **Cross-Pillar Local AI Synthesis + Living Directions Phase 4 (planned):** Owner-authorized, provenance-backed synthesis across study notes, Sparks, Resources, Lab Directions, and weekly reviews with explicit approval before any durable edit.

## Investing expansion status

An opt-in synthetic Connected Accounts slice is available for local review in the Investing sandbox branch. Provider connectivity and production activation remain pending the [financial integration feasibility review](docs/financial-integrations-feasibility.md).

## Fitness quick capture (review branch)

The review branch adds a ChatGPT JSON prompt, iPhone Shortcut setup, and a
merge-based quick-capture endpoint. Owner validation of the iPhone and private
Tailscale workflow remains open.

## Garmin recovery (review branch)

The review branch adds opt-in local Garmin sleep and Body Battery synchronization,
recovery views, and weekly summaries. The unofficial provider integration still
requires owner validation with a real account and review of Garmin terms and
data access before use. Automatic checks occur only while the application is
open during the morning and are limited to one attempt per six hours.

### Cross-library synthesis and People catch-up (review branch)

The review branch adds explicit local-evidence briefs, citation navigation,
recent library brief history and People catch-up preparation. Owner review and
provider-output validation remain necessary before treating this as shipped.

## Garmin activity sync and readiness load (review branch)

The review branch adds optional Garmin workout summaries and measured five-zone
splits to the Fitness journal, plus an aligned recovery and training-load view.
Ambiguous duplicate matches are reported without modifying either workout.
Real-account validation and review of the unofficial provider terms remain open.

## Public release preparation (in progress)

The review branch adds a history-free export prototype, privacy audit, fictional
demo data, first-boot guard and snapshot-backed workspace reset. Validation and
manual privacy review of the sanitized export remain required; do not publish
the private repository or its history as the public release.
