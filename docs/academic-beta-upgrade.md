# Academic beta workflow upgrade

Implemented on the academic preview branch. Existing databases receive additive migrations; no private course data is committed. Back up local-data before upgrading.

## Student workflow
- Course home and Resume learning persist the last module, stage and question in browser storage. Focused reading remembers its current concept; switch to full-document mode anytime.
- Prepare, Learn, Practice, Review, Complete are the student-facing labels. Manage content exposes authoring controls. Instructions, reflection and guide drafts recover from browser storage; explicit saves publish to SQLite. Unsaved guide text is not the reading source.
- Dojo offers Smart (due weak questions, unseen questions, then other due/covered questions with group rotation), Targeted (weak outcomes first), Coverage (unseen current-pass questions first), and Exam (shuffled, tutor and reveal blocked until completion). Recommended practice sequences up to three eligible modules, and custom practice allows choosing modules and concept groups. Both sequence module reviews rather than mixing questions across modules in a single session. Question-level due dates are derived from the last attempt (1/2/7 days). Assessments are suggestions from self-reported session outcomes, not grading or mastery. Concept breakdown uses the latest non-skipped result per question. New sessions snapshot their question and answer, and record completion time; legacy sessions use current question text and creation date as fallbacks.
- Local answer checking is opt-in by answer format: exact real, numeric absolute tolerance, complex, restricted rational/polynomial expression, vector, matrix. Explicit multiplication required; no arbitrary execution, symbolic domain checking, or general transcendental equivalence. Unsupported inputs remain Unverified.
- Tutor supports module conversations, progressive hint requests, optional in-memory session consent (explicit Send still required), and saved personal notes/misconceptions/explanations searchable by module. Model outputs and self-reports remain unverified evidence.

## Verification
From backend/ with the virtual environment active: python -m pytest -q.
From frontend/: npm install && npm run build. For browser tests stop existing local servers first (ports 3000 and 8000), run npx playwright install chromium and npm run test:e2e. Browser tests start disposable local servers using a temporary synthetic database; no AI key or real course materials are required.

## Remaining scope
A single mixed cross-module session, more sophisticated adaptive question-level spacing, automatic readiness assessment validated against independent performance, and a dedicated three-document PDF package are future work. Current suggested reviews use both module and question-level due dates. The UI/AI prompts require live acceptance testing; no claim that all tests have passed.

## Focused reading and source ownership
On desktop, the reader has its own scrolling content pane and stationary navigation/footer. Changing concepts resets the content pane rather than scrolling the webpage. Tutor message updates scroll only the tutor's own message area. Prepare is the only course-source upload and library location; it supports plan extraction, guide drafting for a selected section, and homework/quiz transcription. Learn opens in study mode; authoring controls can be opened explicitly. Existing source links and tutor work-photo attachments remain available. Browser acceptance tests cover the fixed reading viewport and upload placement; execution remains unverified.
