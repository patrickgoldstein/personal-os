# Architecture

## Proposed starting stack
Python, Pydantic, SQLite, pytest, Ruff, mypy; Streamlit and Plotly for initial UI if suitable. Markdown + LaTeX for authored education materials; Pandoc/LaTeX for reproducible PDFs after rendering tests. FSRS library for scheduling after evaluating current implementation. FastAPI/React only if needs justify them.

## Boundaries
- domains: education, fitness, and later domains; independent business logic.
- core/ai: provider protocol, context assembly, permission checks, structured outputs, usage.
- integrations: provider-specific adapters; canonical data does not depend on any provider.
- schemas: versioned machine-readable contracts and migrations.
- apps: dashboard UI; no business logic solely in widgets.
- local-data: git-ignored raw records, SQLite databases and approved exports.

Git stores source code, approved preferences, permitted documents, templates, schemas, tests and ADRs. SQLite stores operational review/activity history. Git is not an operational database. Preserve original authorized exports outside Git where sensitive. Local backup is necessary because ignored data is not protected by Git.

## AI boundaries
Application agents receive scoped read and proposal tools. The application validates and executes authorized changes. A development agent operates in an isolated workspace with synthetic data by default. User approves persistent preference edits and merge/deployment. Track provider, model, source versions and relevant evidence for generated artifacts; do not persist private prompts unnecessarily.

## Data conventions
Stable IDs, schema version, source identifier, original timestamp/timezone, units, import timestamp and confidence where relevant. Raw values are immutable; normalized values and interpretations are traceable. Missing values are not zero. Use CSV/JSON for portable exports; validate before import. Avoid duplicating content in the knowledge base; link to canonical entries.

## Fitness journal boundary

Decision approved 2026-12-20: a narrow exception to the normal operational database boundary permits user-authorized curated workout summaries in the private Git repository, with per-day immutable identifiers and validated corrections. The read-only API recomputes views from the checked-out files; it does not write or push Git commits. Original exports, raw biometric streams and medical notes remain git-ignored/local. Archived weekly mileage is kept distinct from daily-derived totals. See docs/security.md and data/fitness/README.md.

## Calendar and personal workspace preview
Month queries use a bounded read of configured local calendar sources and
existing enabled feeds. They leave the Today cache intact. A failed read can
only show the subset present in that cache.

Reading, Lab and People use the daily-life SQLite file via dedicated studio
tables (`studio_book`, `studio_highlight`, `studio_lab_item`, `studio_person`,
`studio_interaction`, and `studio_people_event`) initialized alongside legacy
`workspace_entry` with a one-time idempotent migration for pre-existing local
entries. A unique source link (`source_highlight_id`) allows one Lab item per
Spark; deleting either leaves the other intact. Review notes complete a decision follow-up. Birthdays surface within
seven days, cadence uses calendar days since the last conversation, and
person-attached tasks support one-off and yearly recurring birthday or custom
date reminders. Interaction logs are stored as structured dated records.

Universal search reads titles and selected notes, metadata and interaction summaries
locally across the configured stores. It does not index attachment contents, raw book
files, or send search results to external services. Search responses can therefore
contain private excerpts and should be treated like the underlying local records.

Use Delete in the editor to remove an entry. For a local export, use SQLite's
.backup command on daily-life.sqlite and keep the copy outside Git with the
same access protections. The backup also includes other daily-life records.

### Life Admin local storage

Life Admin stores parent records, dated events and tasks in daily-life.sqlite.
Only maintenance, service and tax-year entries own attachments. Bounded
originals (20 MiB each) use SQLite BLOBs with cascading foreign keys to keep
deletion and failure recovery atomic. A per-entry digest makes retries safe.
Use the SQLite backup procedure above and protect backups like the documents
themselves. Deletion does not securely erase free pages or older backups.
The UI downloads originals as attachments. Preview draws JPEG, PNG, WebP
and PDF bytes to a canvas. The local PDF.js worker receives bytes only.
There is no interactive form, link layer or document scripting. HEIC and
HEIF remain download-only. File signature checks do not
guarantee a valid or safe document. No document content goes to search or AI.

Maintenance and service activity lives in admin_activity, added on database
initialization without rewriting events or attachments. Reads use event ID,
local calendar day and insertion ID for stable ordering. Removing an event
also removes its activity through the same cascading foreign key mechanism.

### Resources local storage

Resources uses `resource_category` and `resource_item` in `daily-life.sqlite`
so local SQLite backups include all saved links, notes, and local snapshots.
Deleting a custom category reassigns its items to `General` atomically.
Metadata unfurling validates `http`/`https` schemes, blocks loopback, private,
link-local, multicast, and reserved IP targets (including across redirects),
caps response body size, strips X.com oEmbed HTML to plain text, and degrades
gracefully when offline so saving never depends on network availability.

### In-app book reader and Continuous Learning cross-link

Managed DRM-free digital book copies (`.epub`, `.pdf`, `.md`, `.txt`) are stored
as content-addressed files under git-ignored `local-data/book-blobs/<sha256>`
(overrideable via `PERSONAL_OS_BOOK_BLOBS_DIR`, capped at 200 MiB via
`PERSONAL_OS_MAX_BOOK_BYTES`), keyed from `book_file` and `book_reading_state`
in `daily-life.sqlite` with `ON DELETE CASCADE` to `studio_book(id)`. Uploads
stream to temporary files, reject DRM/encrypted EPUBs and PDFs plus ZIP path
traversal or zip-bomb payloads, and move atomically via `os.replace`. Deletions
unlink disk blobs only when unreferenced by any remaining `book_file` row.
Book files are served inline with HTTP Range support and `nosniff`/`no-store`
headers. EPUB rendering uses `allowScriptedContent: false` with a chapter
sanitizer and CSP meta injection; PDF rendering uses hardened `pdfjs-dist`
options. Raw book contents never enter global search or AI providers.
Back up `local-data/book-blobs/` alongside `daily-life.sqlite` if you want
originals included in local backups; SQLite holds irreplaceable notes, Sparks,
and reading positions.

The reader saves EPUB selections as CFI ranges and PDF selections as a page
number with text-layer offsets on `studio_highlight`. Locator metadata is
nullable for legacy Sparks. Spark quote excerpts are available in local global
search, as with existing Sparks; saving a passage does not send it to an AI
provider.

`continuous-learning.sqlite` adds nullable `linked_book_id` and
`book_link_suppressed` columns on `task` to connect Book resources to
`studio_book` entries via explicit links or normalized title matching (with
edition-suffix fallback and orphan-safe handling if a book is deleted).

### Full-OS backup (review branch)

The system backup includes SQLite online copies, fitness JSON and goals, and
configured course and book blob roots, and investing inbox JSON. Book and course blobs can be omitted;
the preview identifies incomplete backups. Archives use PBKDF2-HMAC-SHA256
and AES-256-GCM, and restore verifies the manifest and every digest before
creating a local, unencrypted safety snapshot. Keep that snapshot protected
like the original data. Restore refuses to remove a currently present database
that is missing from the archive; resolve that discrepancy before retrying.

Database copies and file replacements are individually safe but the operation
is not a cross-store transaction. Avoid concurrent edits while creating or
restoring an archive, and retain the safety snapshot if a restore is interrupted
or fails. The implementation currently buffers compressed archives in memory,
so very large libraries may require substantial free memory. User validation
and production durability testing remain open.


### Weekly review local storage

Weekly reviews use an additive `weekly_reviews` table in `daily-life.sqlite`.
Each reviewed Monday has one canonical record. Completing a review freezes a
cross-pillar snapshot; priority checkoffs remain editable afterward. The pulse
reads existing local stores without sending records to a remote service. The
investing ledger has no dedicated catalyst records, so the review surfaces
dated theme reviews, active decisions and staged inbox events instead.

### Local library synthesis and People catch-up (review branch)

Explicit synthesis requests search selected local records and send only bounded,
credential-pattern-redacted evidence to the configured OpenAI provider. With no
key, a provider failure, or invalid generated citations, the endpoints return a
local deterministic brief. Citation IDs are checked against retrieved evidence;
this checks references, not whether a model's interpretation is correct. Recent
library briefs are stored in `synthesis_history` in daily-life.sqlite and can be
deleted from the Library. Catch-up follow-ups are the nonempty fields from the
five most recent interactions; the current data model does not track whether an
interaction follow-up has been completed. Opening a cited Spark with a locator
uses the existing passage navigation.

### Demo and workspace reset (review branch)

The workspace mode marker lives beside the academic database. First boot checks
configured databases, workout files, managed book and course blobs, and the
investing stores before initializing demo data. Existing or unreadable data
prevents automatic replacement. A recorded mode prevents later automatic
seeding, and an empty workspace does not recreate the legacy learning or
investing seed. The showcase is fictional and its dates are relative to the
local day; its instructional examples are newly authored and do not claim an
external course source.

Explicit reset and demo replacement first make an unencrypted local safety
snapshot using the full-system backup helper. They clear managed databases and
files while retaining schemas, snapshots and Garmin tokens. The operation spans
multiple stores and is not atomic; pause other edits and retain the snapshot if
an operation fails. Unknown SQLite files in the database directory are backed
up but not cleared. Restoring an archive marks the workspace personal because
backup archives do not establish whether their contents are fictional.
