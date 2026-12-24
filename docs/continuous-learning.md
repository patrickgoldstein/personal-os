# Continuous Learning MVP

An independent top-level workspace for self-directed learning, not a course or Dojo module. The AI resource path is seeded once on first access. Optional Backprop Ninja and books do not block the core path.

The interface uses the existing Warm Paper Learning Studio tokens, serif headings, a focused resource panel and an ordered checklist. No estimated effort, daily targets, remaining study days or time logging controls are shown. Existing legacy estimate/log database fields are retained for compatibility, not used for recommendations. Completion is explicit and does not imply mastery. Dependencies, priority order, notes and resume positions remain editable. The next-task recommendation favors eligible started work, then checklist order.

## Video resume

YouTube watch, short, embed, Shorts and live video links with valid IDs can use an opt-in embedded player. Loading the player contacts YouTube; navigation alone does not. The official iframe API reads playback position and saves it locally every ten seconds while playing, on pause/end, and best-effort on player cleanup or page hide. No YouTube account, Data API key or OAuth is required. Starting playback uses the saved timestamp; keyframe seeking may be approximate. The last successful save survives a reload. Abrupt closure or network failure can lose the most recent seconds. External YouTube viewing is not tracked. A manual timestamp and timestamped external link are available if embedding fails or external viewing is preferred. Position is independent of notes/completion and resets when the resource URL or type changes. The player does not mark a task complete automatically.

## Run

Restart the existing backend and open Continuous Learning. No new package dependencies. The separate continuous-learning.sqlite file is created beside the academic database and adds playback_seconds automatically. Back up both databases. No AI calls. Resource links open externally. Study notes and bookmarks stay local; embedded playback is subject to YouTube terms, browser policies and network access.

## Acceptance checks

- Seed one path with 14 tasks without duplication.
- Verify there are no effort estimates or time logging controls.
- Save a manual timestamp, reload, verify the timestamped link and resume label.
- Open the embedded player, watch, pause, close, navigate between tabs, reload, and verify the saved position and approximate resumption.
- Simulate blocked embedding and use the manual fallback.
- Complete Micrograd, verify Makemore is unblocked; test circular prerequisites and reorder.
- Change a video URL, verify its old bookmark is reset.
- Verify Courses and Dojo remain unaffected.
- Run backend pytest and frontend build; browser/live YouTube playback and full test execution remain unverified in this environment.

Deferred: automatic tracking on external YouTube pages, visual dependency graph, archive/delete and global search integration.
