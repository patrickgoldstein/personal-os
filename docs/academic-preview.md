# Academic preview 0.5

Early implementation branch, not the full AI-enabled MVP. Use synthetic data for initial testing. Python 3.11+ and Node 22+ recommended. No GPU or API key needed for manual use. Optional cloud AI requires separate API billing.

From repository root:

Terminal 1:
```sh
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
cd backend
python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

Terminal 2 (repository root):
```sh
cd frontend
npm install
npm run dev
```

Open http://localhost:3000. API docs: http://127.0.0.1:8000/docs. Keep both servers loopback-only. This is single-user development software without authentication; do not expose to the network. Database lives in local-data/academic.sqlite (ignored by Git). Stop servers before backing up the local-data directory. Cloud calls occur only through the opt-in AI controls. Verify permissions before sending course material.

## Try the preview

Create a synthetic course/module, paste sample instructions, add sections and Markdown guides with math, add a few synthetic homework/quiz records in related groups, run a review with one or two questions per group, record paper-first outcomes, finish or resume and inspect coverage/status/history. Export the combined section guide as Markdown and save a reflection. Reopen after stopping/restarting to verify persistence.

## Test

```sh
# activated environment, from backend/
python -m pytest -q
# from frontend/
npm run build
```

The included backend test exercises persistence across requests, answer reveal, stable resume and rotation. Test/build execution is pending verification; the initial commit is not a release certification.

## Optional AI setup

Before starting the backend, set OPENAI_API_KEY securely in your shell environment and set PERSONAL_OS_MODEL to an available Responses API model ID from your OpenAI API project. Do not commit keys or paste them into the frontend. Enable the cloud checkbox only for authorized text. Try a synthetic Canvas plan, a guide draft, and a tutor question about a saved guide. Review every output; no automatic writes. Successful calls record provider-reported usage locally, accessible at /api/modules/{id}/ai-usage. The monetary dashboard is advisory only by design; no application spending enforcement. Monitor actual provider billing. Live calls have not been verified. The configured model must support PDF/image input and structured outputs for source extraction. Live calls remain unverified.

## AI budget display (advisory only)

The global header shows the estimated cost of logged successful AI calls in the current UTC calendar month versus a configurable USD target (default $30). Open Budget & usage to set the target and exact returned model-ID prices per million input, cached input and output tokens. Use the provider pricing page for current rates; no model prices are assumed. Unknown prices or token counts are flagged rather than treated as free. Reasoning tokens are included in output tokens, not charged twice. Rates and budget persist in the local database; changing rates recalculates current-month estimates, not historical invoice amounts. The dashboard refreshes after successful AI calls. No AI request is blocked, even when over target. Estimates exclude unlogged calls, other applications, non-token fees and provider adjustments; reconcile with actual billing.

## Source ingestion, split-pane viewing, and 3-document package export

In Prepare (Ingestion), upload/drop a PDF, PNG or JPEG, or focus the source library and paste a clipboard screenshot. Prepare is the sole course-source upload location. Maximum 15 MiB per file. Original bytes are stored content-addressed under `local-data/blobs/<sha256>` (with legacy SQLite BLOB read fallback) and duplicate bytes within a module reuse the same source ID. PDF uploads automatically detect and store `page_count` via pure-Python `pypdf`.

- **PDF page-range extraction:** When running opt-in AI extraction (reading plan, section guide draft, original question transcription, or textbook exercise extraction) on a PDF, specify optional 1-indexed inclusive `From page` / `To page` bounds so only the sliced PDF pages are transmitted to the AI gateway. Out-of-bounds ranges return HTTP `400`.
- **Bulk extracted-question approval:** Review extracted questions with inline editing (`Reference`, `Concept group`, `Original question`, optional `Solution`), multi-select checkboxes, **Approve Selected**, and **Approve All** (`POST /api/modules/{mid}/questions/bulk`).
- **Split-pane original source viewer:** In `Learn`, toggle **Source pane** beside the focused KaTeX reader to inspect any uploaded PDF or image inline via `GET /api/sources/{id}/file` while reading or drafting.
- **Diff-previewed manual guide edits:** Appending a Tutor explanation or pasted-source guide draft to the editable section guide now opens a line-level `-` / `+` diff preview with explicit Confirm / Cancel before modifying the draft.
- **Three-document module package (`Review` / `Consolidation`):** Preview and download all four module artifacts (`instructional-guide.md`, `worked-problems.md`, `exam-reference.md`, and `module-review.md`) via `GET /api/modules/{mid}/export/{doc_type}`, print via browser Print / Save as PDF, or export everything in one click via `GET /api/modules/{mid}/export/package.zip`.

## Unified Daily Command Center

Dashboard now renders the **Unified Daily Command Center** (`GET /api/dashboard/command-center`) alongside advisory AI budget and model routing controls:

- **P0 & Open Error Bank queue:** Surfaces open `high_confidence_miss` and Error Bank entries across all courses with 1-click **Drill P0 Concept** and **Open Guide Section** actions.
- **Overdue & Due FSRS Reviews:** Aggregates due/overdue concepts and drills across courses with a 1-click **Start Daily Micro-Spar** button launching a persisted interleaved `cold_start_sparring` session.
- **Module `dojo_gate` pipeline:** Tracks every module across `draft` -> `artifacts_ready` -> `dojo_verified` with mastered concept counts, zero-hint stripped drill status, and open P0 blockers.
- **Calibration & Mastery health:** Displays calibration accuracy %, overconfidence (`high_confidence_miss`) rate, recent session trend, and active `decay_flag` counts.
- **WAMT & AI cost efficiency:** Reports Weekly Academic Maintenance Time (last 7 days from persisted Dojo durations), current-month advisory AI spend (`Decimal`), and average AI cost per `dojo_verified` / completed module.
- **Resume card:** One-click resume into an active Dojo session or most recent course module.

## Scope and remaining work

Implemented in code: React/TypeScript workspace with Unified Daily Command Center, FastAPI + SQLite WAL persistence + content-addressed blob store, focused Markdown/KaTeX reading with split-pane original source viewer, PDF page-range ingestion and bulk question approval, dual-mode Practice Dojo (Original HW/Quiz Bank + Cold-Start FSRS-5 Sparring), prerequisite concept DAG, Error Bank, `dojo_gate` verification, cross-module interleaved sessions with hidden cues, SSE streaming tool-using AI gateway with fast/deep tier routing, server-enforced sparring personas (Standard, Socratic, Exam Grader, Cold-Start), SymPy deterministic math verification, diff-previewed guide edits/proposals, and 3-document Markdown + ZIP module package exports.

Deferred: dedicated Pandoc/LaTeX PDF rendering, full schema migration framework, multi-user authentication, and non-education domains (Fitness MVP in Phase 2). Review outcomes remain owner-controlled; AI feedback is advisory, not instructor grading.

## Import an existing course for local acceptance testing

The generic `scripts/import_academic.py` importer reads a private ZIP containing a version-1 `manifest.json` and its source files. Keep the ZIP and course materials outside Git. Start the backend on 127.0.0.1:8000, then run from the repository root:

```sh
python3 scripts/import_academic.py /path/to/course-import.zip
```

The importer creates/reuses named courses and modules, approves missing sections and their problem references, fills empty guides, uploads local source files and adds source-linked questions with saved solutions. Re-running reuses existing records and does not overwrite populated guides or existing questions. If an existing name is ambiguous, it stops. It makes no AI calls and does not fabricate review history. The manifest must distinguish retrospective review-derived prompts from verified originals, and must contain only material the owner is authorized to store. Never commit the bundle or generated database. Refresh the browser to see the imported course.

## Application navigation

Dashboard is the initial landing page and placeholder for future cross-domain command-center features. AI budget and usage are available there. Courses opens the existing academic workspace, including course/module navigation and the six academic tabs. Switching between the two preserves the mounted course workspace during the current browser session; no database changes are required.

## Standalone Practice Dojo

Within Courses, select Coursework or Practice Dojo. Coursework has five weekly stages (Ingestion, Sections, Assignments, Consolidation, Reflect). Dojo is a separate retention workspace with course-wide status filters, current-cycle/lifetime coverage, review dates, module selection, session presets, automatic active-session resume and a history matrix of the last 14 dates with completed sessions. The matrix uses stored session creation dates in UTC and the latest completed outcome per date; it is not a mastery score. Review this module in Dojo opens the coursework module as a shortcut. Existing questions, schedules and attempts are shared; no new database tables or course reimport required. Runtime validation pending.

### Review size and session replacement

Review size is a total across the module, not a per-group quota. Quick selects 2, Standard 5, Deep 8, Comprehensive all available questions; a custom total is capped at the bank size. Selection rotates across groups based on coverage and recency, prioritizing uncovered material and remediation while preserving grouped order. Active sessions resume with their saved selection. To change size, choose Configure a new review and explicitly End current & start the new review. The old session is retained as Ended early, with attempts/reveals preserved, and does not update the module assessment or appear as a completed assessment in the history matrix. No migration or reimport needed.


## Interactive learning and contextual tutor

Courses now includes a shared right-hand tutor pane, available in Coursework and Dojo, with collapse and width controls. The tutor uses the current saved module, section, assignment, textbook exercise or exact Dojo session/question. Navigation updates context locally without making an AI call. Conversations are stored per context; previous section tutor turns remain available. Ask tutor attaches a question or concept excerpt; Copy problem copies the question; selected text can be attached explicitly. In Dojo, the default is hint-oriented and tutor exchanges/hint requests are recorded independently of self-ratings. Enable cloud permission in the tutor before each context's first request. Tutor responses are metered; no spending enforcement. PNG/JPEG handwritten-work attachments (up to 5 MiB) are transmitted only on Send, not stored as image bytes; the text conversation records that a photo was submitted. Source PDFs are not sent automatically with tutor questions. AI feedback is advisory, not instructor grading.

### Textbook practice in Sections

1. Upload the authorized textbook source in the Source library.
2. Open Manage textbook practice and refresh sources if needed.
3. Select the source, specify assigned exercise references, and optionally use authorized AI extraction. Review the proposed statement and uncertainty flags against the original; do not approve missing diagrams or incomplete wording.
4. Choose a guide heading to place the exercise after that concept. If no heading matches, the exercise appears at the end of the guide. Enter a verified numeric answer, hint or worked solution if available; otherwise leave them blank. Approve explicitly.
5. Read the guide, solve the exercise on paper, enter an answer, and check it locally or send it to the tutor for qualified feedback. Attempt history and last local verdict persist. AI feedback is stored separately as unverified; it does not replace the deterministic verdict. Editing an exercise does not retroactively regrade historical attempts.

Textbook exercises have separate tables and never enter the homework/quiz-only Dojo. Exact local arithmetic supports rational numbers, decimal forms, arithmetic operations and small integer powers with bounded evaluation. Unsupported symbolic/complex expressions, missing answer keys and free-form reasoning return Unverified rather than an incorrect grade. The Markdown and browser print exports include approved exercise prompts and optionally approved worked solutions, appended to their section. Existing section guides and sources are retained; no automatic textbook question transcription or answer-key fabrication occurs. Previously imported Calculus III references are not automatically populated as verified textbook exercises.

Additive SQLite tables are created automatically at backend startup/request; back up local-data with servers stopped before upgrading. The new regression tests use synthetic fixtures and mocked model calls. Full build, browser, backend integration and live provider verification remain pending. The isolated arithmetic checker has been exercised against representative equivalent/unsupported expressions.

## Focused review workflow

Dojo has four distinct stages: Choose, Practice, Assess, Finish. Recording a question result moves to the next unanswered question; once all questions have a recorded result or skip, the assessment screen opens. Assessments require explicit selection and retain the existing 7/2/1-day scheduling rules. Save & exit keeps unfinished sessions resumable without assessing the module. The completion screen shows recorded outcomes and current module schedule, recommends another eligible module (unfinished, due, then not reviewed), and offers exit to overview, practice this module again or revisit the saved session. No automatic new review is started. There is one session progress bar counting recorded results including skips, not correctness. Module cards display unique attempted questions in the current pass; lifetime/group counts and history are available under details. Skips do not count toward question coverage. The coursework rail shows guides ready, not review coverage. No new database migration is needed. Frontend build and browser acceptance testing remain pending.
