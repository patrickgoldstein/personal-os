import React, { useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { parseWorkedSolution } from './mathFormat';
import type { SolutionStep } from './mathFormat';

export type { SolutionStep };

export type Course = Named & { status: 'current' | 'completed' };

export type Named = {
  id: number;
  name: string;
  position?: number;
  open_review_task_count?: number;
  open_p0_review_task_count?: number;
};

export type CourseReviewTask = {
  id: number;
  course_id: number;
  course_name?: string;
  module_id: number;
  module_name?: string;
  concept_id: number | null;
  concept_title?: string | null;
  concept_slug?: string | null;
  guide_section_id: number | null;
  guide_section_name?: string | null;
  error_bank_entry_id: number | null;
  error_bank_status?: string | null;
  prerequisite_concept_id: number | null;
  prerequisite_concept_title?: string | null;
  prerequisite_module_id?: number | null;
  prerequisite_guide_section_id?: number | null;
  prerequisite_guide_section_name?: string | null;
  severity: 'P0' | 'P1' | 'P2';
  error_tag: string;
  reason: string;
  status: 'open' | 'verified' | 'dismissed';
  source_session_id: number | null;
  verify_session_id: number | null;
  created_at: string;
  resolved_at: string | null;
};

export type SessionVerificationSummary = {
  review_task_id: number;
  passed: boolean | null;
  status: 'open' | 'verified' | 'dismissed';
  message: string;
  course_id: number;
  module_id: number;
  concept_id: number | null;
  concept_title?: string | null;
  guide_section_id: number | null;
  guide_section_name?: string | null;
  reason: string;
};

export type Section = Named & {
  guide: string;
  assigned_problems: string[];
};

export type DojoMode = 'original_bank' | 'cold_start_sparring';
export type SparringPersona =
  | 'standard_tutor'
  | 'socratic_interrogator'
  | 'exam_grader'
  | 'cold_start_derivation';
export type DrillTier = 'recall' | 'apply' | 'derive' | 'debug';
export type Scaffolding = 'standard' | 'stripped';
export type CalibrationVerdict =
  | 'calibrated_mastery'
  | 'high_confidence_miss'
  | 'calibrated_gap'
  | 'underconfident_pass';

export type ToolEvent = {
  call_id?: string;
  name: string;
  badge: string;
  summary?: string;
  ok?: boolean;
  pending?: boolean;
};

export type TutorCitation = {
  kind: 'guide_section' | 'sympy_verified' | 'source_context' | 'ungrounded' | string;
  grounded: boolean;
  label: string;
  module_id?: number | null;
  section_id?: number | null;
  section_name?: string | null;
  detail?: string | null;
};

export type TutorProposal = {
  id: number;
  course_id?: number | null;
  module_id?: number | null;
  section_id?: number | null;
  concept_id?: number | null;
  session_id?: number | null;
  scope: string;
  tool_name: 'propose_guide_patch' | 'propose_error_entry' | string;
  status: 'pending' | 'accepted' | 'rejected';
  payload: Record<string, any>;
  applied_ref?: Record<string, any> | null;
  created?: string;
  resolved_at?: string | null;
};

export type RoutingSettings = {
  fast_model: string;
  deep_model: string;
  task_tiers: Record<string, 'fast' | 'deep'>;
};

export type Question = {
  id: number;
  source: string;
  label: string;
  group_name: string;
  statement: string;
  source_id?: number | null;
  has_solution?: number;
  solution_steps?: SolutionStep[];
  answer_summary?: string;
  common_trap?: string;
  is_original?: number;
  drill_tier?: DrillTier;
  scaffolding?: Scaffolding;
  answer_type?: string;
  has_expected_answer?: boolean;
  rubric_checkpoints?: (string | { criterion: string; weight?: number })[];
  concept_id?: number | null;
  next_review?: string | null;
  stability?: number;
  difficulty?: number;
  retrievability?: number;
  decay_flag?: boolean;
  answer_provenance?: string;
  stable_id?: string;
  uncertainties?: string[];
  section_id?: number | null;
  source_mime?: string;
  source_filename?: string;
};

export type ExamReferenceAnnotatedStep = {
  math: string;
  why: string;
};

export type ExamReferenceCard = {
  id: number;
  module_id: number;
  concept_id: number | null;
  concept_title?: string | null;
  concept_slug?: string | null;
  problem_type: string;
  cue?: string;
  conditions?: string;
  annotated_steps?: ExamReferenceAnnotatedStep[];
  when_you_see_it: string;
  what_it_means: string;
  key_formula: string;
  do_this_in_order: string[];
  worked_example: string;
  common_trap_check: string;
  position: number;
  created_at?: string;
};

export type SessionSummary = {
  id: number;
  created: string;
  completed?: string | null;
  strategy?: 'Smart' | 'Coverage' | 'Targeted' | 'Exam';
  dojo_mode?: DojoMode;
  is_interleaved?: boolean;
  hide_module_cues?: boolean;
  source_module_ids?: number[];
  sparring_persona?: SparringPersona;
  verify_review_task_id?: number | null;
  outcome: string | null;
  notes: string;
};

export type ConceptStat = {
  group_name: string;
  total: number;
  independent: number;
  assisted: number;
  needs_practice: number;
  unseen: number;
};

export type UpstreamPrerequisite = {
  id: number;
  slug: string;
  title: string;
  module_id: number | null;
  module_name: string | null;
  guide_section_id: number | null;
  guide_section_name: string | null;
  mastery_score: number;
  decay_flag: boolean;
  retrievability: number;
  fsrs_lapses: number;
  depth: number;
};

export type UpstreamDiagnosis = {
  concept_id: number;
  concept_title?: string;
  decay_flag?: boolean;
  upstream_prerequisites: UpstreamPrerequisite[];
  weakest_prerequisite: UpstreamPrerequisite | null;
  recommended_guide_section_id: number | null;
  recommended_guide_section_name?: string | null;
};

export type ConceptNode = {
  id: number;
  course_id: number;
  module_id: number | null;
  module_name: string | null;
  slug: string;
  title: string;
  description: string;
  guide_section_id: number | null;
  guide_section_name: string | null;
  guide_section_module_id?: number | null;
  mastery_score: number;
  decay_flag: boolean;
  fluency_followup: boolean;
  calibration_bias: number;
  stripped_passed: boolean;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  state: string;
  last_review: string | null;
  next_review: string | null;
  last_implicit_refresh?: string | null;
  implicit_credit_count?: number;
  retrievability: number;
  is_due: boolean;
  prerequisites: number[];
  dependents: number[];
  open_error_count: number;
  open_p0_count: number;
  question_count: number;
  stripped_drill_count: number;
  upstream_diagnosis: UpstreamDiagnosis | null;
};

export type ConceptEdge = {
  id: number;
  course_id: number;
  prerequisite_concept_id: number;
  dependent_concept_id: number;
  prerequisite_title: string;
  dependent_title: string;
};

export type DojoGate = {
  module_id: number;
  course_id: number;
  gate_status: 'draft' | 'artifacts_ready' | 'dojo_verified';
  checks: {
    has_concepts: boolean;
    all_concepts_mastered: boolean;
    zero_open_p0: boolean;
    zero_decay_flags: boolean;
    stripped_drill_passed: boolean;
  };
  concepts_total: number;
  concepts_at_mastery_4: number;
  open_p0_count: number;
  decayed_count: number;
  stripped_passed_count: number;
  blocking_concepts: {
    id: number;
    title: string;
    mastery_score: number;
    decay_flag: boolean;
    stripped_passed: boolean;
  }[];
  blocking_reasons: string[];
};

export type ErrorBankEntry = {
  id: number;
  course_id: number;
  module_id: number | null;
  module_name: string | null;
  concept_id: number | null;
  concept_title: string | null;
  concept_slug: string | null;
  question_id: number | null;
  question_label: string | null;
  session_id: number | null;
  severity: 'P0' | 'P1' | 'P2';
  error_tag: string;
  calibration_verdict: string;
  summary: string;
  guide_section_id: number | null;
  guide_section_name: string | null;
  status: 'open' | 'remediated';
  review_task_id?: number | null;
  review_task_status?: 'open' | 'verified' | 'dismissed' | null;
  created: string;
  updated: string;
};

export type GroupCoverage = {
  group_name: string;
  total: number;
  covered: number;
};

export type Module = Named & {
  concepts: ConceptStat[];
  concept_nodes?: ConceptNode[];
  dojo_gate?: DojoGate;
  review_tasks?: CourseReviewTask[];
  open_review_task_count?: number;
  open_p0_review_task_count?: number;
  original_count?: number;
  drill_count?: number;
  cycle: number;
  cycle_coverage: GroupCoverage[];
  status: string;
  due: string | null;
  instructions: string;
  notes: string;
  sections: Section[];
  questions: Question[];
  sessions: SessionSummary[];
  coverage: GroupCoverage[];
  exam_reference?: ExamReferenceCard[];
};

export type RefreshedPrerequisite = {
  concept_id: number;
  title: string;
  depth: number;
  weight: number;
  old_next_review: string | null;
  new_next_review: string | null;
  days_added: number;
};

export type Item = Question & {
  question_id: number;
  module_id?: number | null;
  module_name?: string | null;
  concept_title?: string | null;
  cues_hidden?: boolean;
  result: string;
  solution: string | null;
  revealed: number;
  confidence_pre?: number | null;
  duration_seconds?: number | null;
  rubric_score?: number | null;
  calibration_verdict?: CalibrationVerdict | null;
  error_tag?: string | null;
  mistake_note?: string;
  hints_used?: number;
  concept_review_opened?: boolean;
  checked_answer?: string | null;
  check_verdict?: string | null;
  check_feedback?: string | null;
  sparring_persona?: SparringPersona;
  fsrs_next_review?: string | null;
  fsrs_stability?: number;
  fsrs_difficulty?: number;
  refreshed_prerequisites?: RefreshedPrerequisite[];
};

export type SessionSummaryStats = {
  calibration_counts: Record<CalibrationVerdict, number>;
  error_bank_entries: {
    id: number;
    severity: string;
    error_tag: string;
    calibration_verdict: string;
    summary: string;
    status: string;
    concept_id: number | null;
    guide_section_id: number | null;
    concept_title: string | null;
  }[];
  next_reviews: {
    question_id: number;
    label: string;
    result: string;
    calibration_verdict: string | null;
    next_review: string | null;
    stability: number | null;
    difficulty: number | null;
    retrievability: number | null;
    decay_flag: boolean;
  }[];
  dojo_gate: DojoGate | null;
  verification?: SessionVerificationSummary | null;
  refreshed_prerequisites?: RefreshedPrerequisite[];
};

export type Session = SessionSummary & {
  items: Item[];
  summary?: SessionSummaryStats;
};

export type ConceptReviewConcept = {
  id: number;
  course_id: number;
  module_id: number | null;
  module_name: string | null;
  slug: string;
  title: string;
  description: string;
  guide_section_id: number | null;
  guide_section_name: string | null;
  mastery_score: number;
  decay_flag: boolean;
  stripped_passed: boolean;
};

export type ConceptReviewPrerequisite = {
  id: number;
  slug: string;
  title: string;
  mastery_score: number;
  decay_flag: boolean;
  module_id: number | null;
  module_name: string | null;
  guide_section_id: number | null;
  guide_section_name: string | null;
  depth: number;
};

export type ConceptReviewCard = ExamReferenceCard & {
  scope: 'concept' | 'module_fallback';
};

export type ConceptReviewGuideSection = {
  id: number;
  module_id: number;
  module_name: string;
  name: string;
  guide: string;
};

export type ConceptReviewErrorEntry = {
  id: number;
  severity: 'P0' | 'P1' | 'P2' | string;
  error_tag: string;
  summary: string;
  calibration_verdict?: string;
  question_id?: number | null;
  guide_section_id?: number | null;
  created?: string;
};

export type ConceptReviewPayload = {
  session_id: number;
  question_id: number;
  opened_pre_reveal: boolean;
  primary_concept: ConceptReviewConcept | null;
  active_concept: ConceptReviewConcept | null;
  prerequisites: ConceptReviewPrerequisite[];
  exam_reference_cards: ConceptReviewCard[];
  guide_section: ConceptReviewGuideSection | null;
  error_bank_entries: ConceptReviewErrorEntry[];
};

/** Return the browser's current IANA timezone, falling back to America/New_York. */
export function getBrowserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.trim()) return tz.trim();
  } catch {
    // ignore
  }
  return 'America/New_York';
}

/** Return today's ISO date (YYYY-MM-DD) in the user's browser timezone. */
export function localToday(timeZone?: string): string {
  const tz = timeZone || getBrowserTimeZone();
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // ignore
  }
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Return today's ISO date (YYYY-MM-DD) in UTC to match backend SQLite timestamps. */
export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function api<T = any>(
  path: string,
  method: string = 'GET',
  body?: unknown,
): Promise<T> {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const headers: Record<string, string> = isFormData
    ? {}
    : { 'Content-Type': 'application/json' };
  headers['X-Timezone'] = getBrowserTimeZone();
  const payload =
    body === undefined
      ? undefined
      : isFormData
        ? body
        : JSON.stringify(body);
  const res = await fetch('/api' + path, {
    method,
    headers,
    body: payload,
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ detail: res.statusText }));
    const message =
      typeof errBody.detail === 'string'
        ? errBody.detail
        : JSON.stringify(errBody.detail);
    throw new Error(message);
  }
  return res.json();
}

const GFM_SEP_CELL_RE = /^\s*:?-{3,}:?\s*$/;
const COLLAPSED_TABLE_HINT_RE = /\|\s*\|(?:\s*:?-{3,}:?\s*\|)+/;

function findStructuralPipes(line: string): number[] {
  const pipes: number[] = [];
  let inCode = false;
  let codeTicks = 0;
  let inMath: false | '$' | '$$' = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (ch === '\\' && !inCode) {
      i += 1;
      continue;
    }

    if (!inMath && ch === '`') {
      let count = 1;
      while (line[i + count] === '`') count += 1;
      if (!inCode) {
        inCode = true;
        codeTicks = count;
      } else if (count === codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      i += count - 1;
      continue;
    }

    if (inCode) continue;

    if (ch === '$') {
      const isDouble = line[i + 1] === '$';
      if (!inMath) {
        inMath = isDouble ? '$$' : '$';
        if (isDouble) i += 1;
      } else if (inMath === '$$' && isDouble) {
        inMath = false;
        i += 1;
      } else if (inMath === '$' && !isDouble) {
        inMath = false;
      }
      continue;
    }

    if (inMath) continue;

    if (ch === '|') {
      pipes.push(i);
    }
  }
  return pipes;
}

function splitCollapsedPipeTableLine(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  if (!COLLAPSED_TABLE_HINT_RE.test(trimmed)) return null;

  const pipes = findStructuralPipes(trimmed);
  if (pipes.length < 4) return null;

  // Locate the first run of consecutive GFM separator cells (e.g. |---|---|---|)
  let sepStart = -1;
  let numCols = 0;
  for (let i = 1; i < pipes.length - 1; i++) {
    const prevGap = trimmed.slice(pipes[i - 1] + 1, pipes[i]);
    if (prevGap.trim() !== '') continue;
    let cols = 0;
    while (
      i + cols + 1 < pipes.length &&
      GFM_SEP_CELL_RE.test(trimmed.slice(pipes[i + cols] + 1, pipes[i + cols + 1]))
    ) {
      cols += 1;
    }
    if (cols >= 1 && i === cols + 1) {
      sepStart = i;
      numCols = cols;
      break;
    }
  }

  if (sepStart < 2 || numCols < 1) return null;

  const rows: string[] = [];
  // Header row + separator row
  rows.push(trimmed.slice(pipes[0], pipes[numCols] + 1));
  rows.push(trimmed.slice(pipes[sepStart], pipes[sepStart + numCols] + 1));

  let pos = sepStart + numCols + 1;
  while (pos < pipes.length) {
    if (
      pos + numCols < pipes.length &&
      (pos + numCols === pipes.length - 1 ||
        trimmed.slice(pipes[pos + numCols] + 1, pipes[pos + numCols + 1]).trim() === '')
    ) {
      rows.push(trimmed.slice(pipes[pos], pipes[pos + numCols] + 1));
      pos += numCols + 1;
      continue;
    }
    // Fallback if a body row has an irregular cell count
    let end = pipes.length - 1;
    for (let j = pos + 1; j < pipes.length - 1; j++) {
      if (trimmed.slice(pipes[j] + 1, pipes[j + 1]).trim() === '') {
        end = j;
        break;
      }
    }
    rows.push(trimmed.slice(pipes[pos], pipes[end] + 1));
    pos = end + 1;
  }

  return rows.length >= 2 ? rows : null;
}

/**
 * Auto-normalize collapsed single-line GFM pipe tables (e.g. "| A | B | |---|---| | 1 | 2 |")
 * outside fenced code blocks into proper newline-separated GFM Markdown tables.
 */
export function normalizeMarkdownTables(md: string): string {
  if (!md || !md.includes('|')) return md;
  const lines = md.split('\n');
  const out: string[] = [];
  let fence: string | null = null;
  let inDisplayMath = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMarker = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMarker && !inDisplayMath) {
      if (!fence) {
        fence = fenceMarker[1][0];
      } else if (fence === fenceMarker[1][0]) {
        fence = null;
      }
      out.push(line);
      continue;
    }
    if (!fence && line.trim() === '$$') {
      inDisplayMath = !inDisplayMath;
      out.push(line);
      continue;
    }

    if (!fence && !inDisplayMath) {
      const normalizedRows = splitCollapsedPipeTableLine(line);
      if (normalizedRows) {
        if (out.length > 0 && out[out.length - 1].trim() !== '') {
          out.push('');
        }
        out.push(...normalizedRows);
        if (i + 1 < lines.length && lines[i + 1].trim() !== '') {
          out.push('');
        }
        continue;
      }
    }

    out.push(line);
  }
  return out.join('\n');
}

function extractHastText(node: any): string {
  if (!node) return '';
  if (typeof node.value === 'string') return node.value;
  if (Array.isArray(node.children)) {
    return node.children.map(extractHastText).join('');
  }
  return '';
}

function isMathWhyHastTable(tableNode: any): boolean {
  if (!tableNode || !Array.isArray(tableNode.children)) return false;
  const thead = tableNode.children.find((child: any) => child?.tagName === 'thead');
  if (!thead || !Array.isArray(thead.children)) return false;
  const headerRow = thead.children.find((child: any) => child?.tagName === 'tr');
  if (!headerRow || !Array.isArray(headerRow.children)) return false;
  const thCells = headerRow.children.filter((child: any) => child?.tagName === 'th');
  if (thCells.length !== 2) return false;
  const h0 = extractHastText(thCells[0]).trim().toLowerCase();
  const h1 = extractHastText(thCells[1]).trim().toLowerCase();
  return h0 === 'math' && h1 === 'why';
}

export function MathText({ children }: { children: string }) {
  const normalized = normalizeMarkdownTables(children || '');
  return (
    <div className="math-content">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          table: ({ node, className, ...props }) => {
            const isMathWhy = isMathWhyHastTable(node);
            const tableClass = [className, isMathWhy ? 'math-why-table' : '']
              .filter(Boolean)
              .join(' ');
            return (
              <div className={isMathWhy ? 'math-table-wrap math-why-wrap' : 'math-table-wrap'}>
                <table {...props} className={tableClass || undefined} />
              </div>
            );
          },
        }}
      >
        {normalized}
      </Markdown>
    </div>
  );
}

export type ProgressiveMode = 'off' | 'progressive' | 'reading';

export type ProgressiveStepsState = {
  mode: ProgressiveMode;
  progressiveActive: boolean;
  revealedCount: number;
  peekWhy: boolean;
  totalSteps: number;
  isMasking: boolean;
  allRevealed: boolean;
  enterProgressive: () => void;
  exitProgressive: () => void;
  revealNext: () => void;
  togglePeekWhy: () => void;
  showAll: () => void;
  reset: () => void;
};

export function useProgressiveSteps(
  totalSteps: number,
  mode: ProgressiveMode = 'off',
  initialRevealed: number = 0,
  resetKey?: string | number,
): ProgressiveStepsState {
  const clampedInitial = Math.max(0, Math.min(initialRevealed, totalSteps));
  const [progressiveActive, setProgressiveActive] = useState<boolean>(mode === 'progressive');
  const [revealedCount, setRevealedCount] = useState<number>(
    mode === 'progressive' ? clampedInitial : totalSteps,
  );
  const [peekWhy, setPeekWhy] = useState<boolean>(false);

  useEffect(() => {
    if (mode === 'progressive') {
      setProgressiveActive(true);
      setRevealedCount(Math.max(0, Math.min(initialRevealed, totalSteps)));
      setPeekWhy(false);
    } else {
      setProgressiveActive(false);
      setRevealedCount(totalSteps);
      setPeekWhy(false);
    }
  }, [mode, totalSteps, initialRevealed, resetKey]);

  const effectiveRevealed = progressiveActive
    ? Math.max(0, Math.min(revealedCount, totalSteps))
    : totalSteps;
  const allRevealed = totalSteps === 0 || effectiveRevealed >= totalSteps;
  const isMasking = mode !== 'off' && progressiveActive && !allRevealed;

  return {
    mode,
    progressiveActive: mode !== 'off' && progressiveActive,
    revealedCount: effectiveRevealed,
    peekWhy: progressiveActive ? peekWhy : false,
    totalSteps,
    isMasking,
    allRevealed,
    enterProgressive: () => {
      setProgressiveActive(true);
      setRevealedCount(Math.max(0, Math.min(initialRevealed, totalSteps)));
      setPeekWhy(false);
    },
    exitProgressive: () => {
      setProgressiveActive(false);
      setRevealedCount(totalSteps);
      setPeekWhy(false);
    },
    revealNext: () => {
      setRevealedCount((prev) => Math.min(totalSteps, prev + 1));
    },
    togglePeekWhy: () => {
      setPeekWhy((prev) => !prev);
    },
    showAll: () => {
      setRevealedCount(totalSteps);
      setPeekWhy(false);
    },
    reset: () => {
      setRevealedCount(0);
      setPeekWhy(false);
    },
  };
}

export function ProgressiveMathSteps({
  steps,
  mode = 'reading',
  initialRevealed = 0,
  resetKey,
  state: externalState,
  ariaLabel = 'Annotated math solution steps',
}: {
  steps: SolutionStep[];
  mode?: ProgressiveMode;
  initialRevealed?: number;
  resetKey?: string | number;
  state?: ProgressiveStepsState;
  ariaLabel?: string;
}) {
  const internalState = useProgressiveSteps(
    steps.length,
    externalState ? externalState.mode : mode,
    initialRevealed,
    resetKey,
  );
  const ctrl = externalState || internalState;

  if (!steps.length) return null;

  const isProgressive = ctrl.progressiveActive;

  return (
    <div
      className={`progressive-math-steps${isProgressive ? ' is-progressive' : ''}`}
      data-progressive-active={isProgressive ? 'true' : 'false'}
      data-revealed-count={ctrl.revealedCount}
      data-total-steps={steps.length}
      data-peek-why={ctrl.peekWhy ? 'true' : 'false'}
    >
      {ctrl.mode !== 'off' && (
        <div
          className={`progressive-steps-toolbar${isProgressive ? ' is-progressive' : ' is-reading'}`}
          role="toolbar"
          aria-label="Step-by-step solution controls"
        >
          {!isProgressive ? (
            <button
              type="button"
              className="reader-quiet progressive-toggle-btn"
              onClick={ctrl.enterProgressive}
            >
              Practice step-by-step
            </button>
          ) : (
            <>
              <button
                type="button"
                className="progressive-reveal-btn"
                disabled={ctrl.allRevealed}
                onClick={ctrl.revealNext}
              >
                Reveal next step ({ctrl.revealedCount} / {steps.length})
              </button>
              <button
                type="button"
                className={`choice progressive-peek-btn${ctrl.peekWhy ? ' selected-choice' : ''}`}
                aria-pressed={ctrl.peekWhy}
                disabled={ctrl.allRevealed}
                onClick={ctrl.togglePeekWhy}
              >
                Peek &quot;Why&quot; hints
              </button>
              <button
                type="button"
                className="reader-quiet progressive-show-all-btn"
                disabled={ctrl.allRevealed}
                onClick={ctrl.showAll}
              >
                Show all
              </button>
              <button
                type="button"
                className="reader-quiet progressive-reset-btn"
                disabled={ctrl.revealedCount === 0 && !ctrl.peekWhy}
                onClick={ctrl.reset}
              >
                Reset
              </button>
              {ctrl.mode === 'reading' && (
                <button
                  type="button"
                  className="reader-quiet progressive-exit-btn"
                  onClick={ctrl.exitProgressive}
                >
                  Reading view
                </button>
              )}
            </>
          )}
        </div>
      )}

      <div className="math-table-wrap math-why-wrap">
        <table className="math-why-table" aria-label={ariaLabel}>
          <thead>
            <tr>
              <th scope="col">Math</th>
              <th scope="col">Why</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((step, idx) => {
              const isRowRevealed = !isProgressive || idx < ctrl.revealedCount;
              const isWhyPeeked = !isRowRevealed && ctrl.peekWhy;
              const rowState = isRowRevealed ? 'revealed' : isWhyPeeked ? 'peeked' : 'masked';
              return (
                <tr
                  key={idx}
                  className={`progressive-step-row is-${rowState}`}
                  data-step-index={idx}
                  data-step-state={rowState}
                >
                  <td
                    className={`progressive-cell ${isRowRevealed ? 'is-revealed' : 'is-masked'}`}
                    data-col="math"
                    data-step-index={idx}
                    data-cell-state={isRowRevealed ? 'revealed' : 'masked'}
                  >
                    {isRowRevealed ? (
                      <MathText>{step.math}</MathText>
                    ) : (
                      <div className="progressive-mask-wrap">
                        <div className="progressive-blurred" aria-hidden="true">
                          <MathText>{step.math}</MathText>
                        </div>
                        <span className="progressive-mask-placeholder">
                          Step {idx + 1} math hidden
                        </span>
                      </div>
                    )}
                  </td>
                  <td
                    className={`progressive-cell ${
                      isRowRevealed ? 'is-revealed' : isWhyPeeked ? 'is-peeked' : 'is-masked'
                    }`}
                    data-col="why"
                    data-step-index={idx}
                    data-cell-state={rowState}
                  >
                    {isRowRevealed || isWhyPeeked ? (
                      <div className={isWhyPeeked ? 'progressive-peeked-why' : undefined}>
                        {isWhyPeeked && <span className="progressive-peek-badge">Hint</span>}
                        <MathText>{step.why}</MathText>
                      </div>
                    ) : (
                      <div className="progressive-mask-wrap">
                        <div className="progressive-blurred" aria-hidden="true">
                          <MathText>{step.why}</MathText>
                        </div>
                        <span className="progressive-mask-placeholder">
                          Strategy hint hidden
                        </span>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export type SearchResultKind =
  | 'exam_ref'
  | 'concept'
  | 'section'
  | 'question'
  | 'module'
  | 'learning_task'
  | 'resource'
  | 'investing'
  | 'workspace'
  | 'fitness_workout'
  | 'calendar_event';

export type SearchResultItem = {
  kind: SearchResultKind;
  id: number | string;
  title: string;
  subtitle: string;
  snippet: string;
  course_id: number | null;
  course_name: string;
  module_id: number | null;
  module_name: string;
  section_id: number | null;
  path_id?: number | null;
  is_original?: boolean;
  date?: string | null;
  week?: string | null;
};

export type CourseExam = {
  id: number;
  course_id: number;
  title: string;
  exam_date: string;
  module_ids: number[];
  created_at?: string;
};

export type UpcomingExamPacing = {
  id: number;
  course_id: number;
  course_name: string;
  title: string;
  exam_date: string;
  module_ids: number[];
  scoped_module_ids: number[];
  scoped_module_names: string[];
  days_remaining: number;
  scoped_modules_total: number;
  scoped_modules_mastered: number;
  due_items_in_scope: number;
  open_p0_in_scope: number;
  total_questions_in_scope: number;
  recommended_daily_items: number;
  recommended_daily_minutes: number;
  on_track: boolean;
};

export function formatExamCountdown(daysRemaining: number): string {
  if (daysRemaining <= 0) return 'Exam today';
  if (daysRemaining === 1) return '1 day left';
  return `${daysRemaining} days left`;
}

export function WorkedSolutionView({
  solution,
  solutionSteps,
  answerSummary,
  commonTrap,
  expectedAnswer,
  emptyText = 'No worked solution saved.',
  compact = false,
  progressiveMode = 'off',
  initialRevealed = 0,
  resetKey,
  progressiveState,
}: {
  solution?: string | null;
  solutionSteps?: SolutionStep[] | null;
  answerSummary?: string | null;
  commonTrap?: string | null;
  expectedAnswer?: string | null;
  emptyText?: string;
  compact?: boolean;
  progressiveMode?: ProgressiveMode;
  initialRevealed?: number;
  resetKey?: string | number;
  progressiveState?: ProgressiveStepsState;
}) {
  const parsed = parseWorkedSolution({
    solution,
    solutionSteps,
    answerSummary,
    commonTrap,
    expectedAnswer,
  });

  const stepsSignature =
    resetKey !== undefined
      ? resetKey
      : parsed.steps.map((s) => `${s.math}||${s.why}`).join('##');

  const internalProgressive = useProgressiveSteps(
    parsed.steps.length,
    parsed.steps.length > 0 ? progressiveMode : 'off',
    initialRevealed,
    stepsSignature,
  );
  const progressive = progressiveState || internalProgressive;

  const hasContent =
    parsed.steps.length > 0 ||
    !!parsed.body ||
    !!parsed.answer ||
    !!parsed.trap ||
    parsed.notes.length > 0;

  if (!hasContent) {
    return <p className="muted">{emptyText}</p>;
  }

  return (
    <div className={`worked-solution-view${compact ? ' is-compact' : ''}`}>
      {parsed.steps.length > 0 && (
        <ProgressiveMathSteps steps={parsed.steps} state={progressive} />
      )}

      {parsed.body && (
        <div className="worked-solution-body">
          <MathText>{parsed.body}</MathText>
        </div>
      )}

      {parsed.answer && (
        <div
          className={`worked-answer-box${progressive.isMasking ? ' is-masked' : ''}`}
          data-masked={progressive.isMasking ? 'true' : 'false'}
        >
          <span className="worked-answer-tag">Answer</span>
          {progressive.isMasking ? (
            <div className="worked-answer-masked">
              <div className="worked-answer-body progressive-blurred" aria-hidden="true">
                <MathText>{parsed.answer}</MathText>
              </div>
              <span className="progressive-mask-placeholder">
                Reveal all steps to check final answer
              </span>
            </div>
          ) : (
            <div className="worked-answer-body">
              <MathText>{parsed.answer}</MathText>
            </div>
          )}
        </div>
      )}

      {parsed.trap && (
        <div className="exam-trap-line">
          <span className="exam-trap-tag">⚠ Trap / Check</span>
          <div className="exam-trap-body">
            <MathText>{parsed.trap}</MathText>
          </div>
        </div>
      )}

      {parsed.notes.length > 0 && (
        <details className="worked-setup-notes">
          <summary>Setup &amp; notes ({parsed.notes.length})</summary>
          <div className="worked-setup-notes-body">
            {parsed.notes.map((note, idx) => (
              <div className="worked-setup-note-item" key={idx}>
                <span className="exam-mini-label">{note.heading}</span>
                <MathText>{note.body}</MathText>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function ConfirmDeleteButton({
  label,
  confirmLabel = 'Confirm delete',
  itemName,
  disabled = false,
  className = 'danger-quiet',
  onConfirm,
}: {
  label: string;
  confirmLabel?: string;
  itemName?: string;
  disabled?: boolean;
  className?: string;
  onConfirm: () => void | Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);

  if (confirming) {
    return (
      <span className="confirm-delete" role="group" aria-label={`Confirm deleting ${itemName || 'item'}`}>
        <button
          type="button"
          className="danger"
          disabled={disabled}
          onClick={async () => {
            setConfirming(false);
            await onConfirm();
          }}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className="reader-quiet"
          disabled={disabled}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      className={className}
      aria-label={itemName ? `${label} ${itemName}` : label}
      disabled={disabled}
      onClick={() => setConfirming(true)}
    >
      {label}
    </button>
  );
}

export function Pager({
  count,
  index,
  select,
  statuses,
  busy,
}: {
  count: number;
  index: number;
  select: (i: number) => void;
  statuses: string[];
  busy: boolean;
}) {
  if (!count) {
    return (
      <p className="muted">No questions yet. Import or add questions to get started.</p>
    );
  }

  return (
    <div className="pager">
      <div className="pager-top">
        <button
          className="secondary"
          disabled={busy || index === 0}
          onClick={() => select(index - 1)}
        >
          ← Previous
        </button>
        <strong>
          Question {index + 1} of {count}
        </strong>
        <button
          className="secondary"
          disabled={busy || index === count - 1}
          onClick={() => select(index + 1)}
        >
          Next →
        </button>
      </div>
      <div className="question-chips">
        {statuses.map((status, i) => (
          <button
            key={i}
            aria-label={`Question ${i + 1}: ${status}`}
            aria-current={index === i ? 'step' : undefined}
            title={status}
            disabled={busy}
            className={`question-chip ${status.toLowerCase()}${index === i ? ' current' : ''}`}
            onClick={() => select(i)}
          >
            {i + 1}
          </button>
        ))}
      </div>
    </div>
  );
}

export type DiffLine = {
  kind: 'same' | 'del' | 'add';
  text: string;
};

export function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const before = beforeText ? beforeText.split('\n') : [];
  const after = afterText ? afterText.split('\n') : [];
  const m = before.length;
  const n = after.length;
  if (m === 0) {
    return after.map((text) => ({ kind: 'add', text }));
  }
  if (n === 0) {
    return before.map((text) => ({ kind: 'del', text }));
  }
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        before[i] === after[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (before[i] === after[j]) {
      out.push({ kind: 'same', text: before[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'del', text: before[i] });
      i++;
    } else {
      out.push({ kind: 'add', text: after[j] });
      j++;
    }
  }
  while (i < m) {
    out.push({ kind: 'del', text: before[i++] });
  }
  while (j < n) {
    out.push({ kind: 'add', text: after[j++] });
  }
  return out;
}

export function LineDiffPreview({
  beforeText,
  afterText,
  ariaLabel = 'Guide diff preview',
}: {
  beforeText: string;
  afterText: string;
  ariaLabel?: string;
}) {
  const diffLines = computeLineDiff(beforeText, afterText);
  return (
    <pre className="proposal-diff" aria-label={ariaLabel}>
      {diffLines.map((line, idx) => (
        <div key={idx} className={`diff-line diff-${line.kind}`}>
          <span className="diff-prefix">
            {line.kind === 'del' ? '-' : line.kind === 'add' ? '+' : ' '}
          </span>
          <span>{line.text}</span>
        </div>
      ))}
    </pre>
  );
}
