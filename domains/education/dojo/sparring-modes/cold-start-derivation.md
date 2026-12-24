# Sparring Mode: Cold-Start Derivation

**Purpose:** Eliminate the "worked-example illusion" by stripping away scaffolds, hints, and method labels so the learner must initiate from a blank page.

**Best Used For:**
- Converting `worked-problems.md` artifacts into true mastery
- `derive` tier drills
- Breaking `setup_blindness` and `time_pressure_stall`

## How to Strip a Scaffold

When generating a drill from a course's `worked-problems.md`:
1. **Remove Method Cues:** Delete phrases like *"Using integration by parts..."*, *"Apply Laplace transform..."*, or *"By Theorem 4.2..."*.
2. **Remove Intermediate Sub-Parts:** Collapse `(a) Show X, (b) Deduce Y, (c) Conclude Z` into a single target prompt: *"Determine Z and justify your approach."*
3. **Perturb Surface Features:** Change variable names, coordinate frames, or boundary conditions so pattern-matching fails.

## Two-Phase Execution

- **Phase 1 — Setup Gate (First 90–120 seconds):**
  The learner must state:
  1. `confidence_pre` (1–5)
  2. Problem classification & chosen strategy
  3. Governing equations / theorem hypotheses that must be checked
  *Do not let the learner grind algebra if Phase 1 is wrong—stop, score Phase 1, and log `setup_blindness`.*
- **Phase 2 — Full Derivation:**
  Execute cleanly to the final expression or proof, then run a 1-line dimensional, limiting-case, or sanity check.
