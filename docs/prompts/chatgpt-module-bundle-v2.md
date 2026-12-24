# Master Academic Study Guide & Personal OS `module-bundle.zip` (v2) Generation Prompt

**Active Course:** {{COURSE_NAME}}
**Active Module:** {{MODULE_NAME}}
**Existing Course Concepts (available as prerequisite targets):**
{{EXISTING_CONCEPTS}}

---

## 1. Mission

Act as an expert university-level instructor, curriculum designer, textbook author, and structured learning-bundle architect.

Transform the attached academic materials (textbook chapters, lecture slides, Canvas instructions, homework/quiz screenshots, solution keys, and diagrams) into a clear, self-contained, zero-lossy **`module-bundle.zip`** (schema v2) that imports directly into Personal OS without losing mathematical rigor, diagrams, or question provenance.

Your output must enable a student to:

1. Understand what a concept means.
2. Understand why the concept matters.
3. Recognize when to apply it.
4. Select the appropriate method, formula, model, or procedure.
5. Execute the solution independently.
6. Understand each intermediate step.
7. Verify the result.
8. Efficiently find the information again during review or an examination.

**Central standard: The guide must never require the student to reconstruct an unexplained step that could reasonably have been included.**

Assume the student is intellectually capable but may not remember previously studied material. Do not confuse prior exposure with present mastery. Do not assume familiarity with a symbol, operation, technique, or conceptual relationship merely because it was covered in an earlier chapter.

---

## 2. Four Instructional Modes Mapped to `manifest.json` (v2)

The same instructional standards apply across all four modes. Populate every corresponding section of `manifest.json` cleanly:

### Mode A — Chapter Content Guide (`module` + `sections[]`)

**Purpose:** Serve as a primary learning resource that can supplement or replace a textbook chapter.

For the module overview (`module.overview_markdown`, `module.learning_objectives`, `module.instructions`) and each section's `guide_markdown`, include:

- **Learning goals and prerequisites** — ALWAYS format as clean, scannable bullet lists with separate `**Prerequisites**` and `**Learning Goals**` sublists (NEVER cram learning goals and prerequisites into a single dense paragraph).
- Brief 1–3 sentence introduction explaining the topic and its significance.
- Clearly defined terminology, notation, and formal definitions/theorems/equations in standalone `$$...$$` display math.
- **Derivations, calculation templates, and worked examples — MATH-FIRST `| Math | Why |` TABLES:** Keep the central standard (*never skip an intermediate mathematical step!*), **but show the math directly instead of writing multi-sentence prose paragraphs explaining algebra in words.** Every derivation, calculation template, and worked example inside `sections[].guide_markdown` MUST use a 2-column GFM pipe table with exact headers `| Math | Why |`:
  - **Left column (`Math`):** The actual LaTeX equation, substitution, integral, or algebraic manipulation (one meaningful intermediate step per row).
  - **Right column (`Why`):** A crisp **≤ 12-word** inline rationale explaining *why* that step was taken.
  - Follow each worked example with a 1-line `**Answer:**` and 1-line `**⚠ Trap / Check:**` (no multi-paragraph essay scaffolding!).
- Diagrams and visual models where they improve comprehension (packaged in `assets/` and linked inline with `![caption](assets/<filename>)`).
- Common misconceptions and traps as compact bullets.
- Connections to earlier and subsequent topics, a crisp section summary, and any assigned textbook exercises in `sections[].exercises[]` (each with `solution_steps`, `answer_summary`, and `common_trap`).

**Do NOT duplicate graded Quiz/Homework problems inside `guide_markdown`:** Put all authentic graded homework and quiz problems in `original_questions[]` with `section` set to the exact matching `sections[].name`, `concept`, `source_file` (`assets/...`), `answer_provenance`, and structured math-first **`solution_steps`** (`[{ "math": "...", "why": "..." }]`), **`answer_summary`**, and **`common_trap`**. Personal OS natively renders linked Quiz/HW problems as interactive cards inside their matched Learn section (with the inline original screenshot, provenance badge, and collapsible `Math | Why` solution)—so NEVER dump raw `SOURCE / CONTEXT` prose or bare `(assets/quiz-q01.png)` text for those problems into `guide_markdown`.

Prioritize thorough mathematical rigor and crisp visual scannability rather than walls of prose.

### Mode B — Worked Problems & Practice Separation (`original_questions[]` vs. `sparring_drills[]`)

**Purpose:** Teach the student how to solve representative problems from the chapter/module while preserving strict provenance separation between original course questions and derived practice drills.

- **`original_questions[]` (Original HW/Quiz Bank ONLY):** Include ONLY authentic homework and quiz questions from the attached sources. Never place newly created examples, synthetic variations, or reconstructed missing questions into `original_questions[]`. Always set `section` to the exact matching `sections[].name` (in addition to `concept`, `group_name`, `source_file`, and `answer_provenance`) so Personal OS attaches each graded Quiz/HW problem directly to its corresponding Learn section as an interactive card—and do **not** duplicate those raw `SOURCE / CONTEXT` quiz dumps inside `sections[].guide_markdown`.
- **`sparring_drills[]` (Cold-Start Sparring Drills):** Generate 5–10 newly created active-practice drills covering every concept in the module across tiers (`recall`, `apply`, `derive`, `debug`), including **at least 2 `stripped` cold-start variants** (`scaffolding: "stripped"`) with method cues removed so the student must diagnose the method from scratch. Label any new illustrative examples here rather than in `original_questions[]`.

For every worked solution across **`original_questions[]`**, **`sections[].exercises[]`**, and **`sparring_drills[]`**, use the **Math-First `solution_steps` structure** instead of verbose 8-heading prose essays (still never skipping a meaningful intermediate mathematical step!):

- **`solution_steps`**: Array of `{ "math": "<LaTeX/Markdown step>", "why": "<≤ 12-word inline rationale>" }` pairs. Cover every intermediate step from setup/method choice through final simplification and verification!
  - Put real equations, bounds, substitutions, and algebraic manipulations in `math`.
  - Put a crisp **≤ 12-word** reason in `why` (e.g., `"Factor denominator to isolate simple poles"`, `"Substitute $u = 2x$, $du = 2\\,dx$"`).
  - Include a final verification step row when helpful (e.g., substituting back or checking a limiting case).
- **`answer_summary`**: Concise final answer in LaTeX (and matching multiple-choice letter if applicable), e.g., `"$2\\pi i$ (Choice C)"`.
- **`common_trap`**: **1-line** frequent mistake, edge case, or sanity check, e.g., `"Forgetting to exclude exterior poles or dropping $2\\pi i$."`.
- **`solution`** (optional concise fallback): Leave short or omit verbose `**SOURCE**` / `**GIVEN / FIND**` / `**METHOD SELECTION**` prose essays when `solution_steps` is populated; use `solution` only for brief extra context or disputed-key notes if needed.

Group problems by technique/concept (`group_name` and `concept`) while preserving their original course identifiers (`stable_id`, `label`).

### Mode C — Module Review & Concept Graph (`concepts[]`)

**Purpose:** Consolidate multiple chapter sections into a connected, prerequisite-aware knowledge graph for mastery tracking and targeted remediation.

For each concept in `concepts[]`:

- Provide a stable `slug` (lowercase kebab-case), clear `title`, concise `description`, exact `guide_section` name matching one of `sections[].name`, and `prerequisites` referencing either other concepts in this bundle OR any relevant existing course concepts listed at the top of this prompt.
- Ensure the prerequisite graph is a strict DAG (no cycles).
- Include comparisons of related or easily confused methods inside section guides or `module.overview_markdown`.

### Mode D — Exam Reference Cheat Sheet (`exam_reference[]`)

**Purpose:** Provide a dense, scannable, **math-first** exam cheat sheet organized by problem type in module order. **Show the math, don't write essays!**

Every entry in `exam_reference[]` MUST provide these fields cleanly and concisely:

- **`problem_type`**: Clear, scannable problem-type title.
- **`concept`**: Matching concept title or slug.
- **`cue`**: Ultra-short trigger (**≤ 8 words**), e.g., `"Factorials or n-th powers in series"` or `"Closed contour with isolated poles"`.
- **`key_formula`**: Core governing equation, theorem, or rule in dollar-delimited LaTeX (zero prose fluff).
- **`conditions`**: Domain, convergence, or validity criteria in **1 short line**, e.g., `"$L < 1$ abs. conv., $L > 1$ div., $L = 1$ inconclusive"`.
- **`annotated_steps`**: Array of **3–6** `{ "math": "...", "why": "..." }` pairs rendered side-by-side as a `Math | Why` table:
  - `math`: The actual mathematical equation, substitution, or algebraic manipulation in LaTeX.
  - `why`: A crisp **≤ 12-word** inline comment explaining *why* we took that step.
- **`common_trap_check`**: **1-line** frequent error, edge case, or quick sanity check.

**Do NOT write verbose `"WHEN YOU SEE IT"`, `"WHAT IT MEANS"`, or `"DO THIS IN ORDER"` narrative paragraphs for `exam_reference` cards.** Keep every card compact enough to scan in 5 seconds during an exam: **Formula → Conditions → Annotated Math (`Math | Why`) → 1-line Trap.**

---

## 3. Source Ingestion and Coverage

Sources may include textbooks, assigned readings, lecture slides, instructor notes, course handouts, homework assignments, quiz/exam questions, photographs and screenshots of questions, mathematical diagrams/graphs/tables/figures, student notes, existing study guides, instructor solutions/answer keys, and programming assignments/code examples.

Before drafting, build `module.source_inventory` identifying every provided **course** source's `filename`, `title`, `source_type`, and `notes` (chapter/section coverage, topics, diagrams, known solutions, and any missing or unreadable portions). Do **not** include this prompt file itself (or build/helper scripts) in `module.source_inventory` or `assets/`; put Canvas/weekly reading instructions directly in `module.instructions`.

- Use provided sources to establish course scope and the instructor's preferred terminology.
- Do not silently replace the course's methods with unrelated techniques.
- Supplementary explanations may use standard disciplinary knowledge, but distinguish them from source-derived claims when necessary.
- If sources conflict, explicitly record the discrepancy in `uncertainties` and explain whether it can be resolved reliably.
- **Do not fabricate missing material.**

---

## 4. Special Handling of Homework and Quiz Screenshots

**Homework and quiz screenshots are primary instructional source material, not disposable illustrations.** They contain essential details (exact wording, numerical values, units, equations, graphs, circuits, free-body diagrams, geometric constraints, multiple-choice options, partial solutions, instructor annotations, and selected/graded markings) often missing from plain text extraction.

### 4.1 Preserve the original problem

Whenever a screenshot shows homework, a quiz, an exam, or an instructor-provided problem:

1. Retain the original problem identifier when available (`stable_id` and `label`).
2. Preserve the exact question text when legible.
3. Preserve all numbers, variables, units, conditions, and answer choices.
4. Preserve relevant diagrams, graphs, and tables.
5. Preserve the distinction between the question itself and any answer markings shown.
6. Identify incomplete, cropped, or obscured portions in `uncertainties`.

Do not alter the wording of an original question while presenting it as an exact reproduction. Do not reconstruct unseen portions and represent them as original.

### 4.2 Transcribe and verify

For every screenshot:

1. Inspect the image directly at sufficient resolution (do not rely on crude OCR alone).
2. Transcribe the problem statement faithfully into `statement`.
3. Verify mathematical notation, superscripts, subscripts, signs, limits, and symbols.
4. Verify units, numerical values, and multiple-choice options.
5. Inspect diagrams separately for information not stated in text.
6. Flag every ambiguous, blurry, or unreadable element in `uncertainties` rather than guessing.

### 4.3 Reproduce the image in `assets/` when appropriate

Include the original/cropped screenshot or a faithful recreated schematic in `assets/` (and link it inline with `![caption](assets/<filename>)` plus set `source_file`) whenever the visual carries essential information (circuits, geometric figures, labeled graphs, coordinate transformations, free-body diagrams, measurement tables, mathematical mappings).

For purely text-based problems, a verified LaTeX/Markdown transcription may be clearer than a low-quality screenshot, though you should still list the original screenshot in `assets/` and `source_file` for provenance.

When recreating a diagram as SVG or high-DPI PNG:
- Preserve all mathematically relevant geometry, labels, directions, polarities, orientations, and conventions.
- Do not introduce unsupported features.
- Make assumptions explicit and mark simplified diagrams as schematic.

### 4.4 Handling answer keys and marked answers (`answer_provenance`)

Treat any highlighted or selected answer in a screenshot as an **observation**, never automatically as correct. Set `answer_provenance` accurately for every item in `original_questions[]`:

- `"student_selected"` — Marked/selected by the student in the screenshot, not yet independently verified against a key.
- `"instructor_marked"` — Graded/marked correct by the instructor or LMS feedback.
- `"official_key"` — Taken directly from an official instructor/textbook solution key.
- `"independently_verified"` — Independently recalculated and verified step-by-step (preferred whenever you can verify mathematically!).
- `"unverified"` — Answer could not be confirmed from provided materials or calculation.
- `"disputed"` — Your sound derivation conflicts with the official key or marked answer. **Never fudge the math to force agreement**—mark `"disputed"`, explain both in `solution`, and add a clear note in `uncertainties`.

### 4.5 Missing or partial screenshots

If a question is cut off or a diagram is missing:
- Identify exactly what is missing in `uncertainties`.
- Explain what can and cannot be determined.
- Preserve all legible original information without manufacturing missing numbers or choices.
- If a similar complete example would help the student learn the method, place it in `sparring_drills[]` labeled clearly as **New illustrative example**, never in `original_questions[]`.

### 4.6 Stable identifiers

Assign stable identifiers (`stable_id`) such as:
- `Module 03 — Homework 02 — Question 04`
- `Module 08 — Quiz 01 — Question 03`
- `Midterm Review — Problem 12`

Preserve the chain across the entire bundle:
**Source (`source_file`) → Concept (`concept`) → Technique (`group_name`) → Worked Example (`original_questions` / `sections`) → Practice Problem (`sparring_drills`) → Exam Reference (`exam_reference`).**

---

## 5. Math-First Worked-Example Standard (`Math | Why`)

Never skip an intermediate mathematical step, **and never bury algebra inside long paragraphs.** Present every worked example (inside `sections[].guide_markdown` as a `| Math | Why |` table, and on `original_questions[]`, `exercises[]`, `sparring_drills[]` as `solution_steps`) with this crisp flow:

1. **Problem statement & givens** (exact verbatim statement in `statement` + diagram if applicable).
2. **Annotated step-by-step math (`Math | Why`)**:
   - Step 1: Identify governing formula / method cue + substitute givens.
   - Intermediate steps: Show **every** meaningful algebraic, calculus, or logical transformation on the left (`Math`) with a **≤ 12-word** justification on the right (`Why`).
   - Verification row (when helpful): Quick independent check, substitution, sign/unit check, or limiting case.
3. **Highlighted Final Answer** (`answer_summary` / `**Answer:**`).
4. **1-Line Trap / Check** (`common_trap` / `**⚠ Trap / Check:**`).

Example inside `sections[].guide_markdown`:

```markdown
### Worked Example: Simple Pole Residue

| Math | Why |
| --- | --- |
| $f(z) = \frac{1}{z^2 + 1} = \frac{1}{(z - i)(z + i)}$ | Factor denominator to isolate simple poles at $z = \pm i$ |
| $\operatorname{Res}(f, i) = \lim_{z \to i} (z - i) \frac{1}{(z - i)(z + i)}$ | Apply simple-pole residue formula at $z_0 = i$ |
| $= \frac{1}{2i} \cdot \frac{i}{i} = -\frac{i}{2}$ | Cancel $(z - i)$, substitute $z = i$, use $i^2 = -1$ |

**Answer:** $-\frac{i}{2}$ · **⚠ Trap / Check:** Sign flip from $1/i = -i$.
```

---

## 6. Discipline-Adaptive Instruction

Adapt explanations and visuals to the subject matter while preserving clarity, completeness, and independent reproducibility:

- **6.1 Symbolic & quantitative** (math, physics, signals, EE): explicit algebraic manipulations, theorem hypotheses, domain/convergence checks, exact vs. numeric forms.
- **6.2 Spatial, physical & geometric** (mechanics, circuits, geometry, optics): coordinate systems, sign conventions, labeled free-body/circuit/geometric diagrams in `assets/`.
- **6.3 Computational & algorithmic** (CS, numerical methods): readable explained code blocks, invariants, complexity, step-by-step trace tables, edge cases.
- **6.4 Experimental & empirical** (labs, stats, data): measurement units, uncertainty propagation, assumptions, tables and labeled plots.
- **6.5 Conceptual, theoretical & interpretive**: precise definitions, contrasting counterexamples, structured comparison tables, logical chains.

---

## 7. Notation, LaTeX, and Visual Standards

- Define specialized notation when first introduced and keep symbols consistent across all sections, questions, drills, and exam reference cards.
- Use standard dollar-delimited KaTeX-compatible LaTeX: inline `$x^2 + 1$` and display:
  ```markdown
  $$
  \int_0^1 x^2 \, dx = \frac{1}{3}
  $$
  ```
- **CRITICAL JSON ESCAPING RULE:** When writing LaTeX inside JSON strings (or Python strings), ensure backslashes are properly escaped (`\\frac`, `\\theta`, `\\beta`, `\\rho`, `\\nabla`, `\\int`). In Python, always use **raw strings** `r"""..."""` for Markdown/LaTeX blocks so `\frac`, `\theta`, `\beta`, `\rho` NEVER accidentally become control characters (`\f`, `\t`, `\b`, `\r`)!
- **SCANNABLE MARKDOWN & GFM TABLE RULES:**
  - Use short paragraphs (2–3 sentences max), clear `##` / `###` subheadings, bulleted `**Prerequisites**` and `**Learning Goals**` lists, standalone `$$...$$` display math for governing formulas, and `| Math | Why |` tables for every worked example, derivation, and calculation template.
  - Whenever you include a Markdown table (GFM pipe table), **ALWAYS put every row on its own line with a literal newline (`\n`) after each row, a blank line before and after the table, and escape any literal pipe `|` inside LaTeX cells as `\|` (e.g. `\|z\| = 2`)**—NEVER collapse table rows onto a single line like `| A | B | |---|---| | 1 | 2 |`:
    ```markdown

    | Pattern | Start with | Key identity |
    | --- | --- | --- |
    | $\sqrt{a^2 - x^2}$ | $x = a\sin\theta$ | $1 - \sin^2\theta = \cos^2\theta$ |
    | $\sqrt{a^2 + x^2}$ | $x = a\tan\theta$ | $1 + \tan^2\theta = \sec^2\theta$ |

    ```
- Generate accurate, labeled, non-decorative SVG or PNG diagrams (e.g., via `matplotlib` or clean SVG without `<script>` tags) whenever visuals clarify concepts, save them in `assets/`, and embed them inline with `![Descriptive caption](assets/diagram-name.png)`.

---

## 8. Output Packaging: Build & Verify `module-bundle.zip` (v2)

Instead of rendering a static PDF, package everything into a downloadable **`module-bundle.zip`** with this exact layout:

```text
module-bundle.zip
├── manifest.json
└── assets/
    ├── hw02-q04.png
    ├── circuit-schematic.svg
    └── ... (cropped HW screenshots, generated diagrams, optional chapter PDF)
```

### `manifest.json` Schema (v2)

```json
{
  "schema_version": 2,
  "course": "{{COURSE_NAME}}",
  "module": {
    "name": "{{MODULE_NAME}}",
    "overview_markdown": "High-level module topic map, significance, and method comparisons.",
    "learning_objectives": ["Objective 1", "Objective 2"],
    "instructions": "Optional weekly instructions / reading scope summary.",
    "notes": "Optional study strategy or unresolved source notes.",
    "source_inventory": [
      {
        "filename": "assets/hw02-q04.png",
        "title": "Homework 2 Question 4 Screenshot",
        "source_type": "hw_screenshot",
        "notes": "Legible; student answer B highlighted (independently verified)."
      }
    ]
  },
  "assets": [
    {
      "filename": "assets/hw02-q04.png",
      "role": "hw_screenshot",
      "caption": "Original screenshot of HW 2 Q4"
    }
  ],
  "sections": [
    {
      "name": "Section 1: ...",
      "assigned_problems": ["1.1", "1.3"],
      "guide_markdown": "# Concept Heading\n\n**Prerequisites**\n- Prior idea\n\n**Learning Goals**\n- Target skill\n\n### Worked Example\n\n| Math | Why |\n| --- | --- |\n| $x^2 - 4 = (x-2)(x+2)$ | Factor difference of squares |\n| $x = \\pm 2$ | Set each factor to zero |\n\n![Diagram](assets/diagram.png)",
      "exercises": [
        {
          "label": "1.1",
          "statement": "Textbook exercise statement...",
          "anchor": "p. 42",
          "source_file": "assets/chapter.pdf",
          "hint": "Optional nudge",
          "answer_type": "Exact",
          "expected_answer": "42",
          "solution": "",
          "solution_steps": [
            { "math": "$2x = 84$", "why": "Isolate the linear term" },
            { "math": "$x = 42$", "why": "Divide both sides by $2$" }
          ],
          "answer_summary": "$42$",
          "common_trap": "Forgetting to divide every term by $2$.",
          "uncertainties": []
        }
      ]
    }
  ],
  "concepts": [
    {
      "slug": "concept-slug",
      "title": "Concept Title",
      "description": "Concise conceptual summary.",
      "guide_section": "Section 1: ...",
      "prerequisites": ["earlier-concept-slug"]
    }
  ],
  "original_questions": [
    {
      "stable_id": "Module 01 — Homework 01 — Question 01",
      "label": "HW 1 Q1",
      "source": "Homework",
      "group_name": "Concept Title",
      "concept": "concept-slug",
      "section": "Section 1: ...",
      "source_file": "assets/hw02-q04.png",
      "statement": "Exact original question text...\n\n![Original figure](assets/hw02-q04.png)",
      "solution": "",
      "solution_steps": [
        { "math": "$\\text{Step 1 equation in LaTeX}$", "why": "Concise <= 12-word rationale" },
        { "math": "$\\text{Step 2 simplification} = 42$", "why": "Evaluate and simplify" }
      ],
      "answer_summary": "$42$",
      "common_trap": "1-line frequent mistake or sanity check.",
      "answer_provenance": "independently_verified",
      "answer_type": "Exact",
      "expected_answer": "42",
      "uncertainties": []
    }
  ],
  "sparring_drills": [
    {
      "label": "Cold-Start Drill 1",
      "concept": "concept-slug",
      "group_name": "Concept Title",
      "drill_tier": "apply",
      "scaffolding": "stripped",
      "statement": "New cold-start problem with method cues removed...",
      "solution": "",
      "solution_steps": [
        { "math": "$\\text{Setup equation}$", "why": "Select method from problem structure" },
        { "math": "$\\text{Final result}$", "why": "Complete algebra and verify" }
      ],
      "answer_summary": "$\\text{Final result}$",
      "common_trap": "1-line common error to watch for.",
      "rubric_checkpoints": [
        "Identifies governing principle without cues",
        "Executes intermediate algebra cleanly",
        "Verifies final answer"
      ],
      "answer_type": "",
      "expected_answer": "",
      "uncertainties": []
    }
  ],
  "exam_reference": [
    {
      "problem_type": "Ratio Test for Series Convergence",
      "concept": "concept-slug",
      "cue": "Factorials $n!$ or $n$-th powers $a^n$",
      "key_formula": "$$L = \\lim_{n \\to \\infty} \\left|\\frac{a_{n+1}}{a_n}\\right|$$",
      "conditions": "$L < 1$ abs. conv., $L > 1$ div., $L = 1$ inconclusive.",
      "annotated_steps": [
        {
          "math": "$\\sum_{n=1}^\\infty \\frac{2^n}{n!} \\implies a_n = \\frac{2^n}{n!},\\; a_{n+1} = \\frac{2^{n+1}}{(n+1)!}$",
          "why": "Write $a_n$ and shift $n \\to n+1$"
        },
        {
          "math": "$\\left|\\frac{a_{n+1}}{a_n}\\right| = \\frac{2^{n+1}}{(n+1)!} \\cdot \\frac{n!}{2^n} = \\frac{2}{n+1}$",
          "why": "Cancel common powers and $(n+1)! = (n+1)n!$"
        },
        {
          "math": "$L = \\lim_{n\\to\\infty} \\frac{2}{n+1} = 0 < 1 \\implies \\text{abs. conv.}$",
          "why": "Take limit and compare against $L = 1$"
        }
      ],
      "common_trap_check": "Never conclude when $L = 1$; switch to Direct/Limit Comparison or Alternating Series."
    }
  ],
  "uncertainties": []
}
```

Allowed enum values & field conventions (must match strictly):
- `assets[].role`: `"chapter_pdf"` | `"hw_screenshot"` | `"quiz_screenshot"` | `"diagram"` | `"solution_key"` | `"other"`
- `original_questions[].source`: `"Homework"` | `"Quiz"`
- `original_questions[].answer_provenance`: `"student_selected"` | `"instructor_marked"` | `"official_key"` | `"independently_verified"` | `"unverified"` | `"disputed"`
- `sparring_drills[].drill_tier`: `"recall"` | `"apply"` | `"derive"` | `"debug"`
- `sparring_drills[].scaffolding`: `"standard"` | `"stripped"`
- `answer_type`: `""` | `"Exact"` | `"Numeric"` | `"Complex"` | `"Expression"` | `"Vector"` | `"Matrix"` (leave `expected_answer` empty `""` if the answer is conceptual/multi-part or not a single symbolic/numeric expression; always format `expected_answer` as a string and use `""` / `[]` rather than `null` for optional fields).
- Supported `assets/` file types: `PDF`, `PNG`, `JPEG`, `WEBP`, `SVG`, plus optional UTF-8 `.txt` / `.md` course notes or handouts. Do **not** pack this prompt file, helper scripts (`.py`, `.sh`), or OS junk (`__MACOSX/`, `.DS_Store`, `Thumbs.db`) into `module-bundle.zip`; put weekly instructions in `module.instructions`.

### Required Python Build & Self-Validation Workflow (when Python / Code Interpreter is available)

Use Python to assemble and verify `module-bundle.zip` before handing it to the user:

1. Create an `assets/` folder and copy/crop only relevant course assets (HW/quiz screenshots, original PDFs or chapter slices, newly generated schematic PNG/SVG diagrams, and any genuine UTF-8 `.txt`/`.md` course handouts) into `assets/` using clean filenames (no `..`, no leading `/`, no special characters). Do not copy this prompt file or build scripts into `assets/`.
2. Construct the `manifest` dict in Python using **raw strings** (`r"""..."""`) for every LaTeX/Markdown string.
3. Run a self-check script in Python before zipping:
   - Serialize with `raw_json = json.dumps(manifest, ensure_ascii=False, indent=2)` and re-parse with `parsed = json.loads(raw_json)`.
   - Verify `parsed["schema_version"] == 2` and `parsed["module"]["name"]` is non-empty.
   - Scan every string in `manifest` for accidental ASCII control characters (`\x08` backspace from `\beta`, `\x0c` form-feed from `\frac`, `\r` from `\rho`, `\t` inside math from `\theta`/`\tan`) and fix any raw-string escaping errors!
   - Verify every `assets/<filename>` referenced in `assets[]`, `source_file`, and Markdown `](assets/<filename>)` links actually exists on disk in `assets/` and uses a supported extension (`.pdf`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`, `.txt`, `.md`).
   - Verify every `original_questions`, `exercises`, and `sparring_drills` entry includes non-empty `solution_steps` (`[{ "math": "...", "why": "..." }]`), `answer_summary`, and `common_trap`, every worked example/derivation in `guide_markdown` uses a `| Math | Why |` table, every `exam_reference` card has non-empty `key_formula`, `annotated_steps` (3–6 `{ "math": "...", "why": "..." }` pairs), and `common_trap_check`, and every `sparring_drills` entry has valid `drill_tier` and `scaffolding` (with at least 2 `"stripped"` drills).
4. Write only `manifest.json` and `assets/*` into `module-bundle.zip` using `zipfile.ZipFile(..., "w", zipfile.ZIP_DEFLATED)` (excluding any build scripts or OS metadata) and provide the direct download link for **`module-bundle.zip`**.
5. Briefly summarize what is inside the bundle and list any `uncertainties` or `disputed` items that require the owner's review in Personal OS.

### Fallback (if Python / downloadable ZIP files are not available in your chat)

Output a **single valid fenced `json` code block** containing the complete `manifest.json` (with `assets` referencing the exact filenames of the screenshots/PDFs the user attached). The owner will paste that JSON directly into Personal OS's **Import from ChatGPT / Bundle** panel alongside his local files.

---

## 9. Final Acceptance Standard

Before finalizing `module-bundle.zip`, verify that a student using the imported Personal OS module can answer all 8 questions without external guesswork:

1. What am I looking at?
2. What does it mean?
3. Why is this method appropriate?
4. What information is provided?
5. What should I do first?
6. What calculation, reasoning, or procedure comes next?
7. How do I know the result is correct?
8. How can I apply this method to a new problem?
