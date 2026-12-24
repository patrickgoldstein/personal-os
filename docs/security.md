# Security and privacy

Private repository is necessary but not sufficient. Do not commit API keys, OAuth tokens, raw personal health or financial data, family details, proprietary work or restricted course materials. Git history retains deleted files. Review staged diffs and use secret scanning.

Keep raw records and operational databases in a git-ignored local directory with suitable OS access controls and encrypted backups. Do not transmit personal records to a model or external integration without a permitted, purpose-specific workflow. Review provider terms, scopes, deletion and retention requirements before connecting. Prefer least privilege and synthetic fixtures. Store credentials in an environment/credential store, not source or logs. Provide export and deletion procedures.

Garmin recovery is an opt-in local integration on the review branch. Its OAuth
tokens reside in `local-data/garmin-tokens/` (or the configured
`PERSONAL_OS_GARMIN_TOKEN_DIR`), with owner-only permissions, and are excluded
from system backups. Daily recovery summaries reside in `daily-life.sqlite` and
are included in encrypted system backups; they are not authorized for Git.
Disconnect removes local token files and retains recovery history unless the
API's explicit `purge_history` option is used. OAuth tokens must be re-created
after a restore. The integration uses an unofficial client and the owner should
review Garmin's terms before connecting.

Application tools validate authorization and inputs, and propose durable document edits for review. Developer agents use isolated branches/workspaces without personal databases or production credentials. No automatic merge, deployment or arbitrary code execution by tutoring agents.

## Owner-approved fitness summary exception (2026-12-20)

The owner authorizes storing summarized exercise and athletic performance metrics in this **private** Personal OS repository: workout dates and activity types, durations, distance, pace, elevation, incline, average power, average and maximum workout heart rate, reported zone classifications and aggregate time in heart-rate zones, and strength exercises/sets/reps/weights. This is the only health-related exception to the raw-record exclusion. Do not commit raw biometric streams, device exports, workbook originals, chat transcripts, medical records, injury/symptom notes, diagnoses, medications, body weight, location routes, or identifying account details. Use only curated records conforming to the fitness schema. Keep raw records local and review Git visibility before logging; Git history persists. Do not write workout data if the repository becomes public.
