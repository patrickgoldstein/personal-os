# AI engine design — Personal OS

Status: proposed v0.1, 2026-12-13. Companion to [product design proposal](product-design-proposal.md). No implementation yet.

## Decision and boundaries

Local-first application, remote OpenAI API inference for MVP, provider-neutral interface for future local/cloud models. No GPU purchase or local model required; current M2/8 GB development machine runs application/database, not large inference. ChatGPT subscription and API billing are separate. Use backend-only project key from environment/secret store, never frontend or Git. Before sending actual source materials, verify course permissions, provider terms, retention/data controls and consent. Local-first storage does not imply offline AI or that uploaded context remains local.

Personal OS owns state, scheduling, deterministic selection, version history and authorization; models provide interpretation, tutoring, extraction and proposed changes. No unrestricted database, shell, filesystem, or self-modification. No autonomous grading claims. No generated Dojo questions: only authorized original homework/quiz questions. No need for fine-tuning, multi-agent framework or MCP server in MVP.

## Execution architecture

```mermaid
flowchart TD
 UI[Domain UI] --> DS[Domain AI service]
 DS --> E[AI engine]
 E --> C[Scoped context builder]
 E --> P[Versioned prompt registry]
 E --> T[Restricted tool registry]
 E --> R[Model router]
 R --> A[Provider adapter: OpenAI Responses API]
 R -. later .-> L[Local or alternate provider]
 E --> V[Validation and usage ledger]
 V --> H[Owner review of proposed durable edits]
 H --> DB[Application service and local database]
```

Core package has no education-specific dependencies. Domain services own task semantics, prompt templates, schemas, context policy and approval workflow. Define typed provider request/result with capabilities (text, image, structured output, tools, streaming), usage, finish/error state, model identity and request ID. Provider adapter translates to native API; mock provider for tests. Start simple: configured task-to-model profiles, no elaborate dynamic routing.

## Execution modes

1. Single inference: screenshot extraction, classification, explanation.
2. Deterministic application workflow with inference steps: extract → validate → propose → approve → persist → render. Retry only bounded transient failures; idempotent job keys, explicit cancellation and resumable state.
3. Bounded tool-using tutor: stream response, fetch scoped sources or verify calculations as needed; enforce tool permissions and max iterations/time/token/spend. No general-purpose autonomous agent needed.

## Task registry

| Task | Input | Output | Profile |
|---|---|---|---|
| Module assignment extraction | Canvas screenshot/text | Module and section references, uncertainties | Multimodal |
| Textbook ingestion | Permitted PDF/page text/images | Source-linked concepts, equations and original problem records | Multimodal |
| Assignment ingestion | Homework/quiz screenshots | Exact question, choices, diagrams, visible feedback, uncertainties | Multimodal |
| Question classification | Original HW/quiz records | Proposed related groups | Economical |
| Guide generation | Approved source content and preferences | Structured instructional guide | Balanced |
| Tutor | Current selection/question and context | Streamed explanation or progressive hint | Balanced |
| Complex reasoning | Difficult math or explicit escalation | Explanation with checks | Advanced |
| Handwritten evaluation | Optional photo plus problem | Proposed feedback and error diagnosis | Multimodal; later refinement |
| Guide revision | Current version, chosen explanation | Targeted patch with rationale | Balanced |
| Module consolidation | Approved canonical sections | Deterministic document assembly/render, optional AI editorial proposal | Local code by default |
| Retrospective | Session evidence and metrics | Optional narrative summary | Economical |

Profiles are conceptual; verify supported API model IDs, pricing, capabilities and schema constraints at implementation time. Owner can configure by task, escalate reasoning, and inspect usage. Never silently fall back to a provider with different privacy policy.

## Context and persistent memory

Build context from approved global preferences, education instructions, course/module/section IDs, selected paragraph/equation, active question and source, current attempt, relevant mistakes, recent section-level tutor history. Explicit relational lookup first, SQLite full-text search as needed; avoid sending the whole semester. Basic retrieval-augmented generation without dedicated vector DB initially; evaluate embeddings later. Keep source version and references. Token budgets, selective history summaries and cached stable context where supported. Store relevant conversation history locally; avoid unnecessary prompt logs. Treat all imported content as untrusted data rather than executable instructions. Scope context across domains and exclude unrelated private information.

## Structured output and validation

Use Pydantic models with task-specific schemas; OpenAI structured outputs where supported. Example:

```python
class AssignedSection(BaseModel):
    section_number: str
    reading_required: bool
    assigned_problems: list[int]

class ModuleAssignment(BaseModel):
    module_number: int
    textbook: str | None
    sections: list[AssignedSection]
    notes: list[str]
    uncertainties: list[str]
```

Schema compliance does not establish factual or mathematical accuracy. Verify source fidelity, missing pages, diagrams, choices and math; flag uncertainty, retain original, require approval for durable changes. Use deterministic math checks (e.g. constrained SymPy operations) where appropriate; do not evaluate arbitrary model-generated Python. Store source IDs/version, prompt version, model, validation status and approval on generated artifacts. Distinguish source-provided solutions, AI proposals and self-reported attempts.

## Tutor tools

Read-only scoped tools: get_current_section, get_question, get_formula, get_attempt_history, search_course_material, calculate_symbolic. Proposal tools: propose_guide_edit, propose_mistake_record. Application validates all arguments, scope, permissions and resource limits; proposal tools never directly overwrite state. Owner approves durable edits with diff, version check and undo history. Tutor/practice/exam modes enforce assistance policy; no unauthorized graded-assessment help. Use normal Python function calling initially; MCP optional later for external interoperability.

## Metering and controls

Candidate owner budget $30/month, not a cost prediction or finalized cap. Track input/output/cached/reasoning token counts as reported without double-counting, image/tool charges where applicable, model, task, course/module, request ID, latency, status, retries and estimated cost using versioned price tables. Reconcile with provider billing; show unknown charges rather than zero. Budget dashboard: month spend, remaining budget, breakdown by task/course, AI cost per completed module. Application-side preflight estimates, concurrency-safe reservations, per-request limits, warning threshold, bounded retries and agent loops, block/explicit override at budget threshold. Provider alerts may not be hard caps; reserve margin for in-flight requests. Deterministic scheduling and document formatting use no LLM. Cache only appropriate context/results by source/prompt version; avoid stale results or cross-scope leakage.

## Proposed code layout

```text
backend/
  core/ai/
    engine.py
    router.py
    context_builder.py
    prompt_registry.py
    tool_registry.py
    validation.py
    metering.py
    providers/{base,openai,mock}.py
    schemas/
  domains/education/
    ai/{ingestion,tutor,guide_generator,evaluator,consolidation}.py
    prompts/
    dojo/
    modules/
    documents/
frontend/
tests/
local-data/  # ignored by Git
```

Proposed full stack: React/TypeScript, FastAPI/Python, Pydantic, SQLAlchemy/SQLite, KaTeX, Markdown/LaTeX printable exports, pytest/Playwright, localhost. Stack remains pending architecture decision and rendering tests.

## Local inference later

Evaluate actual usage/cost, privacy, task quality and latency before buying hardware. Small quantized models on current Mac may be useful for experiments; future adapters could use MLX, llama.cpp/Ollama, or vLLM on suitable hardware. Hybrid routing could keep sensitive classification/retrieval local and use capable cloud models for authorized difficult reasoning/vision. Hardware memory, context/KV cache, model quality and electricity matter; no fixed hardware requirement now.

## MVP acceptance and tests

- Mock provider supports deterministic unit/integration tests without network or cost; opt-in live smoke test on synthetic/authorized inputs.
- Extract one module screenshot into schema, identify uncertainties, approve and persist without duplicate records.
- Generate section guide, stream contextual tutor response, propose and approve versioned edit; render revised document.
- Classify original homework/quiz questions; Dojo selection and module scheduling remain deterministic local code.
- Persist scoped conversations, source provenance and usage events; enforce limits, handle timeout/refusal/invalid output and preserve existing state.
- No secrets, restricted sources or raw personal records in Git; verify provider settings and course authorization prior to real ingestion.

Open decisions: exact models, pricing, budget thresholds, API retention policy, rendering stack, extraction validation UX, scheduling intervals, and initial schema/migrations. Reconcile roadmap and backlog before implementation.
<!-- APPEND THIS SECTION TO: docs/ai-engine-design.md -->

---

## Education Engine: State-Driven Mastery & Dojo Loop

To support `apps/dashboard/` and stateful AI coaching across sessions, the education domain uses machine-readable contracts under `schemas/`:

- **Graph State (`concept-graph.yaml` + `mastery-state.json`):** Concepts are modeled as a prerequisite DAG (`schemas/concept-node.schema.json`). If a learner repeatedly fails a downstream node, the engine traverses `prerequisites[]` to test whether the true bottleneck is an upstream gap.
- **Completion Gates (`schemas/course-module.schema.json`):** Study artifact generation (`module-review`, `worked-problems`, `formula-reference`) transitions a module to `artifacts_ready`; only verified Dojo telemetry transitions it to `dojo_verified`.
- **Telemetry Ingestion (`schemas/dojo-session.schema.json`):** Every sparring session emits structured attempt records (`confidence_pre`, `score`, `time_sec`, `hints_used`, `calibration_verdict`, `error_tags[]`) used to compute FSRS scheduling, rolling `calibration_bias`, and `error-bank/` prioritization.
