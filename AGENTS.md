# Agent instructions

Read README.md, VISION.md, ROADMAP.md, docs/architecture.md and docs/security.md before substantial work. Follow the relevant domain instructions (education: domains/education/AGENTS.md). User instructions take precedence over project defaults; security boundaries remain enforced.

- Preserve approved content and behavior. Make scoped changes; do not silently remove working sections.
- Separate confirmed preferences from inferred proposals. Ask for approval before durable preference changes.
- Use source provenance; never invent source questions or claim to inspect unavailable files.
- Prefer typed interfaces, explicit validation, deterministic calculations, and tests. These engineering conventions are proposed defaults pending review.
- Do not commit secrets, raw health/financial records, proprietary work, or restricted educational content. Use synthetic fixtures for software tests. The owner explicitly approved the narrow summarized-workout exception in docs/security.md on 2026-12-20; follow data/fitness/README.md for authorized workout commits.
- Use a branch and reviewable diff for substantial work. Run relevant tests and report failures or unverified assumptions. No automatic merging/deployment or live self-modification.
- Update roadmap/backlog status and ADRs when decisions change; avoid treating an aspirational feature as implemented.
