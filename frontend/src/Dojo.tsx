import React, { useEffect, useMemo, useRef, useState } from 'react';
import { provenanceClass, provenanceLabel } from './BundleImport';
import {
  api,
  formatExamCountdown,
  MathText,
  Pager,
  useProgressiveSteps,
  utcToday,
  WorkedSolutionView,
} from './academicShared';
import { parseWorkedSolution } from './mathFormat';
import type {
  CalibrationVerdict,
  ConceptNode,
  ConceptReviewPayload,
  CourseExam,
  DojoMode,
  DrillTier,
  ErrorBankEntry,
  Module,
  Named,
  RefreshedPrerequisite,
  Session,
  SparringPersona,
} from './academicShared';
import ConceptMastery, { DojoGateCard } from './ConceptMastery';
import ConceptReviewDrawer from './ConceptReviewDrawer';
import ErrorBank, { ERROR_TAGS, formatErrorTag } from './ErrorBank';
import { TutorActions } from './Tutor';
import type { TutorAttach, TutorContext } from './Tutor';

type Strategy = 'Smart' | 'Coverage' | 'Targeted' | 'Exam';
type DojoTab = 'today' | 'by-module' | 'error-bank' | 'concepts';
type TodayPreset = 'quick5' | 'deep8' | 'exam';

type ModuleSummary = Named & {
  status: string;
  due: string | null;
  question_count: number;
  original_count?: number;
  drill_count?: number;
  fsrs_due_count?: number;
  dojo_gate_status?: 'draft' | 'artifacts_ready' | 'dojo_verified';
  decayed_concept_count?: number;
  open_p0_count?: number;
  open_review_task_count?: number;
  open_p0_review_task_count?: number;
  covered: number;
  cycle_covered: number;
  cycle: number;
  last_review: string | null;
  active_session: number | null;
  questions_due: number;
  concepts: Module['concepts'];
  history: {
    id: number;
    created: string;
    completed?: string | null;
    outcome: string | null;
    dojo_mode?: DojoMode;
  }[];
};

function gatePillLabel(status?: 'draft' | 'artifacts_ready' | 'dojo_verified'): string {
  if (status === 'dojo_verified') return 'Dojo Verified';
  if (status === 'artifacts_ready') return 'Artifacts Ready';
  return 'Draft';
}

function gatePillClass(status?: 'draft' | 'artifacts_ready' | 'dojo_verified'): string {
  if (status === 'dojo_verified') return 'good';
  if (status === 'artifacts_ready') return 'caution';
  return 'neutral';
}

type Stage = 'setup' | 'questions' | 'assessment' | 'complete';

const RESULTS = ['Independent', 'Assisted', 'Incorrect', 'Unable', 'Skipped'] as const;
const ASSESSMENTS = ['Reviewed', 'Needs more review', 'Needs relearning'] as const;
const CONFIDENCE_LEVELS = [
  { level: 1, short: '1', label: 'Guessing' },
  { level: 2, short: '2', label: 'Unsure' },
  { level: 3, short: '3', label: 'Approach' },
  { level: 4, short: '4', label: 'Confident' },
  { level: 5, short: '5', label: 'Mastery' },
] as const;

type RubricLevel = 1 | 2 | 3 | 4;

const RUBRIC_LEVELS: readonly {
  level: RubricLevel;
  label: string;
  score: number;
  hint: string;
  tone: 'missed' | 'partial' | 'solid' | 'flawless';
  pillClass: string;
}[] = [
  {
    level: 1,
    label: 'Missed',
    score: 25,
    hint: 'Major gap or wrong setup · FSRS Again',
    tone: 'missed',
    pillClass: 'danger-pill',
  },
  {
    level: 2,
    label: 'Partial',
    score: 65,
    hint: 'Partial progress with key gaps · FSRS Hard & logs Error Bank (P0 if confidence 4–5)',
    tone: 'partial',
    pillClass: 'caution',
  },
  {
    level: 3,
    label: 'Solid',
    score: 85,
    hint: 'Passing mastery · FSRS Good, advances mastery & Dojo Gate',
    tone: 'solid',
    pillClass: 'good',
  },
  {
    level: 4,
    label: 'Flawless',
    score: 100,
    hint: 'Complete and confident · FSRS Easy, stretches next review out',
    tone: 'flawless',
    pillClass: 'good',
  },
] as const;

const DRILL_TIER_TOOLTIPS: Record<DrillTier, string> = {
  recall: 'Definitions, theorem hypotheses/conditions, and intuition',
  apply: 'Standard problem-solving using the right method',
  derive: 'Cold-start setup or first-principles derivation without scaffolds',
  debug: 'Spot and fix subtle errors in a flawed proof or solution',
};

function rubricScoreToLevel(score: number | null | undefined): RubricLevel | null {
  if (score == null || Number.isNaN(score)) return null;
  if (score < 60) return 1;
  if (score < 80) return 2;
  if (score < 95) return 3;
  return 4;
}

function rubricLevelMeta(level: RubricLevel) {
  return RUBRIC_LEVELS.find((entry) => entry.level === level)!;
}

function formatRubricDisplay(score: number | null | undefined): string {
  const level = rubricScoreToLevel(score);
  if (level === null) return '';
  const meta = rubricLevelMeta(level);
  return `Rubric ${meta.level}/4 (${meta.label})`;
}

const QUICK_ERROR_TAGS = ERROR_TAGS.slice(0, 6);

const isModuleDue = (summary: ModuleSummary): boolean =>
  summary.question_count > 0 &&
  ((!!summary.due && summary.due <= utcToday()) ||
    summary.questions_due > 0 ||
    (summary.fsrs_due_count || 0) > 0);

const statusClass = (status: string): string =>
  status === 'Reviewed'
    ? 'good'
    : status === 'Needs more review' || status === 'Needs relearning'
      ? 'warn'
      : 'neutral';

const reviewDate = (entry: { created: string; completed?: string | null }): string =>
  (entry.completed || entry.created).slice(0, 10);

const isAssessed = (entry: { outcome: string | null }): boolean =>
  !!entry.outcome && entry.outcome !== 'Ended early';

const firstPendingIndex = (session: Session): number =>
  Math.max(0, session.items.findIndex((item) => item.result === 'Pending'));

const allRecorded = (session: Session): boolean =>
  session.items.length > 0 && session.items.every((item) => item.result !== 'Pending');

const formatTimer = (seconds: number): string => {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
};

function verdictLabel(verdict: CalibrationVerdict | string | null | undefined): string {
  switch (verdict) {
    case 'calibrated_mastery':
      return 'Calibrated Mastery';
    case 'high_confidence_miss':
      return 'P0 High-Confidence Miss';
    case 'calibrated_gap':
      return 'Calibrated Gap';
    case 'underconfident_pass':
      return 'Underconfident Pass';
    default:
      return '';
  }
}

function verdictPillClass(verdict: CalibrationVerdict | string | null | undefined): string {
  switch (verdict) {
    case 'calibrated_mastery':
      return 'good';
    case 'high_confidence_miss':
      return 'danger-pill';
    case 'calibrated_gap':
      return 'caution';
    case 'underconfident_pass':
      return 'neutral';
    default:
      return 'neutral';
  }
}

function formatImplicitDays(days: number): string {
  if (days <= 0) return 'refreshed';
  return `+${days.toFixed(1)}d`;
}

function formatRefreshedPrereqsSummary(list: RefreshedPrerequisite[]): string {
  const count = list.length;
  const noun = count === 1 ? 'prerequisite' : 'prerequisites';
  const items = list.map((p) => `${p.title} (${formatImplicitDays(p.days_added)})`).join(', ');
  return `Also refreshed ${count} ${noun}: ${items}`;
}

function ImplicitPrereqBanner({
  refreshed,
  compact = false,
}: {
  refreshed: RefreshedPrerequisite[];
  compact?: boolean;
}) {
  if (!refreshed.length) return null;
  return (
    <div
      className={`implicit-prereq-banner${compact ? ' is-compact' : ''}`}
      role="status"
      aria-label="Implicitly refreshed prerequisites"
    >
      <span className="pill good">DAG Credit</span>
      <span className="implicit-prereq-text">{formatRefreshedPrereqsSummary(refreshed)}</span>
    </div>
  );
}

const nextCandidate = (list: ModuleSummary[], currentModuleId: number): ModuleSummary | undefined =>
  list
    .filter(
      (mod) =>
        mod.id !== currentModuleId &&
        mod.question_count > 0 &&
        (mod.active_session !== null || isModuleDue(mod) || mod.status === 'Not reviewed'),
    )
    .sort(
      (a, b) =>
        Number(b.active_session !== null) - Number(a.active_session !== null) ||
        Number(isModuleDue(b)) - Number(isModuleDue(a)) ||
        (a.due || '9999').localeCompare(b.due || '9999') ||
        a.id - b.id,
    )[0];

function recommendAssessment(session: Session): string {
  const attempted = session.items.filter(
    (item) => item.result !== 'Skipped' && item.result !== 'Pending',
  );
  if (!attempted.length) {
    return 'Needs more review';
  }
  const independent = attempted.filter((item) => item.result === 'Independent').length;
  if (independent === attempted.length && attempted.length === session.items.length) {
    return 'Reviewed';
  }
  return independent / attempted.length < 0.5 ? 'Needs relearning' : 'Needs more review';
}

function ConceptSummary({ concepts }: { concepts: Module['concepts'] }) {
  return (
    <div className="concept-summary">
      <h3>Understanding by concept</h3>
      <p className="muted">Latest reported attempt per question, not a mastery score.</p>
      {concepts.map((group) => (
        <div key={group.group_name} className="concept-row">
          <strong>{group.group_name}</strong>
          <div
            className="concept-bar"
            aria-label={`${group.independent} independent, ${group.assisted} assisted, ${group.needs_practice} needs practice, ${group.unseen} unseen`}
          >
            {(
              [
                ['independent', group.independent],
                ['assisted', group.assisted],
                ['weak', group.needs_practice],
                ['unseen', group.unseen],
              ] as const
            ).map(([key, value]) => (
              <span key={key} className={key} style={{ flex: value }} />
            ))}
          </div>
          <small>
            {group.independent} independent · {group.assisted} assisted · {group.needs_practice}{' '}
            needs practice · {group.unseen} unseen
          </small>
        </div>
      ))}
    </div>
  );
}

function OutcomeSummary({ session }: { session: Session }) {
  return (
    <div className="dojo-outcome-grid">
      {RESULTS.map((res) => (
        <div key={res}>
          <strong>{session.items.filter((item) => item.result === res).length}</strong>
          <span>{res}</span>
        </div>
      ))}
    </div>
  );
}

function SessionAnalyticsSummary({ session }: { session: Session }) {
  const summary = session.summary;
  if (!summary) return null;
  const cal = summary.calibration_counts;
  const totalCalibrated =
    cal.calibrated_mastery +
    cal.high_confidence_miss +
    cal.calibrated_gap +
    cal.underconfident_pass;

  return (
    <div className="session-analytics">
      {totalCalibrated > 0 && (
        <div className="calibration-summary">
          <h3>Calibration breakdown</h3>
          <div className="question-meta">
            <span className="pill good">Calibrated Mastery: {cal.calibrated_mastery}</span>
            <span className="pill danger-pill">
              P0 High-Confidence Miss: {cal.high_confidence_miss}
            </span>
            <span className="pill caution">Calibrated Gap: {cal.calibrated_gap}</span>
            <span className="pill neutral">Underconfident Pass: {cal.underconfident_pass}</span>
          </div>
        </div>
      )}

      {summary.next_reviews.length > 0 && (
        <div className="fsrs-schedule-summary">
          <h3>Updated FSRS schedule</h3>
          <div className="matrix-scroll">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Result</th>
                  <th>Rubric</th>
                  <th>Calibration</th>
                  <th>Next review</th>
                  <th>Stability</th>
                </tr>
              </thead>
              <tbody>
                {summary.next_reviews.map((row) => {
                  const matchedItem = session.items.find(
                    (it) => it.question_id === row.question_id,
                  );
                  const rubricLevelVal = rubricScoreToLevel(matchedItem?.rubric_score);
                  const rubricMeta = rubricLevelVal ? rubricLevelMeta(rubricLevelVal) : null;
                  return (
                    <tr key={row.question_id}>
                      <td>{row.label}</td>
                      <td>{row.result}</td>
                      <td>
                        {rubricMeta ? (
                          <span
                            className={`pill ${rubricMeta.pillClass}`}
                            title={formatRubricDisplay(matchedItem?.rubric_score)}
                          >
                            {`${rubricMeta.level}/4 (${rubricMeta.label})`}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {row.calibration_verdict ? (
                          <span className={`pill ${verdictPillClass(row.calibration_verdict)}`}>
                            {verdictLabel(row.calibration_verdict)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>{row.next_review ? row.next_review.slice(0, 10) : '—'}</td>
                      <td>{row.stability != null ? `${row.stability.toFixed(1)}d` : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {summary.refreshed_prerequisites && summary.refreshed_prerequisites.length > 0 && (
        <div className="implicit-prereq-summary">
          <h3>Upstream prerequisites refreshed</h3>
          <ImplicitPrereqBanner refreshed={summary.refreshed_prerequisites} />
        </div>
      )}

      {summary.error_bank_entries.length > 0 && (
        <div className="session-errors-summary">
          <h3>Error Bank entries logged</h3>
          <ul>
            {summary.error_bank_entries.map((entry) => (
              <li key={entry.id}>
                <span className={`pill ${entry.severity === 'P0' ? 'danger-pill' : 'caution'}`}>
                  {entry.severity}
                </span>{' '}
                <strong>{entry.concept_title || 'Concept'}</strong> ·{' '}
                {formatErrorTag(entry.error_tag)} — {entry.summary}
              </li>
            ))}
          </ul>
        </div>
      )}

      {summary.dojo_gate && (
        <div className="session-gate-summary">
          <h3>Module Dojo Gate</h3>
          <DojoGateCard gate={summary.dojo_gate} />
        </div>
      )}
    </div>
  );
}

function CoverageDetails({
  module: mod,
  onHistory,
  busy,
}: {
  module: Module;
  onHistory: (sessionId: number) => void;
  busy: boolean;
}) {
  return (
    <details className="management">
      <summary>Review history and detailed coverage</summary>
      <p className="muted">
        A pass is one rotation through the question bank. An attempted question counts once per
        pass, regardless of the result. Skipped questions do not count. Coverage is not mastery.
      </p>
      <h3>Current pass {mod.cycle}</h3>
      {mod.cycle_coverage.map((group) => (
        <p className="coverage-count" key={group.group_name}>
          <span>{group.group_name}</span>
          <strong>
            {group.covered}/{group.total} attempted
          </strong>
        </p>
      ))}
      <h3>All-time coverage</h3>
      {mod.coverage.map((group) => (
        <p className="coverage-count" key={group.group_name}>
          <span>{group.group_name}</span>
          <strong>
            {group.covered}/{group.total} ever attempted
          </strong>
        </p>
      ))}
      <h3>Review history</h3>
      {mod.sessions.length ? (
        mod.sessions.map((entry) => (
          <button
            key={entry.id}
            className="history"
            disabled={busy}
            onClick={() => onHistory(entry.id)}
          >
            #{entry.id} · {entry.created} · {entry.outcome || 'In progress'}
          </button>
        ))
      ) : (
        <p className="muted">No sessions yet.</p>
      )}
    </details>
  );
}

export type DojoLaunchCommand = {
  seq: number;
  sessionId?: number | null;
  moduleId?: number | null;
  tab?: DojoTab | null;
  focusConceptId?: number | null;
};

type DojoProps = {
  visible: boolean;
  courseId: number;
  initialModule: number;
  launchCommand?: DojoLaunchCommand | null;
  onContext: (ctx: TutorContext | null) => void;
  onAttach: TutorAttach;
  helpRevision: number;
  modulesRevision?: number;
  onJumpToGuide?: (moduleId: number, sectionId: number) => void;
  onDataChanged?: () => void;
};

export default function Dojo({
  visible,
  courseId,
  initialModule,
  launchCommand,
  onContext,
  onAttach,
  helpRevision,
  modulesRevision = 0,
  onJumpToGuide,
  onDataChanged,
}: DojoProps) {
  const [dojoMode, setDojoMode] = useState<DojoMode>('cold_start_sparring');
  const [activeTab, setActiveTab] = useState<DojoTab>('today');
  const [summaries, setSummaries] = useState<ModuleSummary[]>([]);
  const [courseConcepts, setCourseConcepts] = useState<ConceptNode[]>([]);
  const [courseExams, setCourseExams] = useState<CourseExam[]>([]);
  const [openErrors, setOpenErrors] = useState<ErrorBankEntry[]>([]);
  const [activeInterleaved, setActiveInterleaved] = useState<Session | null>(null);
  const [interleavedExited, setInterleavedExited] = useState(false);

  const [moduleId, setModuleId] = useState(0);
  const [moduleDetail, setModuleDetail] = useState<Module | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [stage, setStage] = useState<Stage>('setup');
  const [quota, setQuota] = useState(2);
  const [strategy, setStrategy] = useState<Strategy>('Smart');
  const [selectedTiers, setSelectedTiers] = useState<DrillTier[]>([]);
  const [scaffoldingFilter, setScaffoldingFilter] = useState<'all' | 'stripped'>('all');
  const [todayPreset, setTodayPreset] = useState<TodayPreset>('quick5');
  const [interleavedModules, setInterleavedModules] = useState<number[]>([]);
  const [todayConceptIds, setTodayConceptIds] = useState<number[]>([]);
  const [todayTiers, setTodayTiers] = useState<DrillTier[]>([]);
  const [todayScaffolding, setTodayScaffolding] = useState<'all' | 'stripped'>('all');
  const [todayCustomQuota, setTodayCustomQuota] = useState<number | null>(null);
  const [hideModuleCues, setHideModuleCues] = useState(true);
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [outcome, setOutcome] = useState('');
  const [reviewNotes, setReviewNotes] = useState('');
  const [questionIndex, setQuestionIndex] = useState(0);
  const [hiddenSolutions, setHiddenSolutions] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('All');
  const [loading, setLoading] = useState(false);
  const [dataRevision, setDataRevision] = useState(0);
  const [helpStats, setHelpStats] = useState<
    { question_id: number; help_count: number; hint_count: number }[]
  >([]);

  // In-session telemetry state (per active item)
  const [confidencePre, setConfidencePre] = useState<number | null>(null);
  const [rubricLevel, setRubricLevel] = useState<RubricLevel | null>(null);
  const [selectedErrorTag, setSelectedErrorTag] = useState<string>('');
  const [mistakeNote, setMistakeNote] = useState<string>('');
  const [answerDraft, setAnswerDraft] = useState<string>('');
  const [checkResult, setCheckResult] = useState<{
    verdict: string;
    feedback: string;
  } | null>(null);
  const [lastFeedback, setLastFeedback] = useState<{
    verdict: string | null;
    nextReview: string | null;
    errorLogged: boolean;
    refreshedPrerequisites: RefreshedPrerequisite[];
  } | null>(null);

  // Solve timer state
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [timerPaused, setTimerPaused] = useState(false);
  const autoResumedInterleaved = useRef(false);
  const [focusConcept, setFocusConcept] = useState<{ seq: number; conceptId: number } | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);

  // In-Dojo Concept Review slide-over drawer state
  const [conceptDrawerOpen, setConceptDrawerOpen] = useState(false);
  const [conceptReviewLoading, setConceptReviewLoading] = useState(false);
  const [conceptReviewError, setConceptReviewError] = useState('');
  const [conceptReviewData, setConceptReviewData] = useState<ConceptReviewPayload | null>(null);
  const conceptFetchSeq = useRef(0);

  const runAction = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const refreshCourseOverview = async () => {
    if (!courseId) return;
    const [list, concepts, errs, activeInt, exams] = await Promise.all([
      api<ModuleSummary[]>(`/courses/${courseId}/dojo`),
      api<ConceptNode[]>(`/courses/${courseId}/concepts`),
      api<ErrorBankEntry[]>(`/courses/${courseId}/error-bank?status=open`),
      api<{ session: Session | null }>(`/courses/${courseId}/dojo/interleaved-sessions/active`),
      api<CourseExam[]>(`/courses/${courseId}/exams`),
    ]);
    setSummaries(list);
    setCourseConcepts(concepts);
    setOpenErrors(errs);
    setActiveInterleaved(activeInt.session);
    setCourseExams(exams);
    setDataRevision((n) => n + 1);
    return activeInt.session;
  };

  const refreshModule = async () => {
    await refreshCourseOverview();
    if (moduleId) {
      setModuleDetail(await api<Module>(`/modules/${moduleId}`));
    }
  };

  function installSession(loaded: Session) {
    setSession(loaded);
    setQuestionIndex(firstPendingIndex(loaded));
    setHiddenSolutions([]);
    setReviewNotes(loaded.notes);
    setOutcome(allRecorded(loaded) ? recommendAssessment(loaded) : '');
    setStrategy(loaded.strategy || 'Smart');
    if (loaded.dojo_mode) {
      setDojoMode(loaded.dojo_mode);
    }
    setLastFeedback(null);
    setStage(loaded.outcome ? 'complete' : allRecorded(loaded) ? 'assessment' : 'questions');
  }

  function openModule(id: number) {
    setSelectedGroups([]);
    setSelectedTiers([]);
    setScaffoldingFilter('all');
    setModuleDetail(null);
    setSession(null);
    setStage('setup');
    setError('');
    setLastFeedback(null);
    setModuleId(id);
  }

  function exitReview() {
    if (session?.is_interleaved) {
      setInterleavedExited(true);
    }
    setModuleId(0);
    setModuleDetail(null);
    setSession(null);
    setError('');
    setLastFeedback(null);
    setStage('setup');
    setFilter('All');
  }

  useEffect(() => {
    autoResumedInterleaved.current = false;
    setInterleavedExited(false);
    setModuleId(0);
    setModuleDetail(null);
    setSession(null);
    setActiveInterleaved(null);
    setSummaries([]);
    setCourseConcepts([]);
    setCourseExams([]);
    setOpenErrors([]);
    setFilter('All');
    setError('');
    setStage('setup');
  }, [courseId]);

  const lastHandledLaunchSeq = useRef(0);

  useEffect(() => {
    if (visible && initialModule) {
      setModuleId(initialModule);
    }
  }, [initialModule, courseId, visible]);

  useEffect(() => {
    if (!visible || !courseId || !launchCommand) return;
    if (launchCommand.seq === lastHandledLaunchSeq.current) return;
    lastHandledLaunchSeq.current = launchCommand.seq;
    if (launchCommand.tab === 'concepts' || launchCommand.focusConceptId) {
      autoResumedInterleaved.current = true;
      setInterleavedExited(true);
      setModuleId(0);
      setModuleDetail(null);
      setSession(null);
      setStage('setup');
      setActiveTab('concepts');
      if (launchCommand.focusConceptId) {
        setFocusConcept({ seq: launchCommand.seq, conceptId: launchCommand.focusConceptId });
      }
      return;
    }
    setActiveTab(launchCommand.tab || 'today');
    setInterleavedExited(false);
    if (launchCommand.sessionId) {
      let active = true;
      void (async () => {
        try {
          const loaded = await api<Session>(`/sessions/${launchCommand.sessionId}`);
          if (!active) return;
          if (loaded.is_interleaved) {
            setModuleId(0);
            setModuleDetail(null);
            setActiveInterleaved(loaded);
            installSession(loaded);
          } else if (launchCommand.moduleId && launchCommand.moduleId !== moduleId) {
            setModuleId(launchCommand.moduleId);
          } else if (launchCommand.moduleId) {
            const detail = await api<Module>(`/modules/${launchCommand.moduleId}`);
            if (!active) return;
            setModuleDetail(detail);
            installSession(loaded);
          } else {
            installSession(loaded);
          }
        } catch (err) {
          if (active) setError(String(err));
        }
      })();
      return () => {
        active = false;
      };
    }
    if (launchCommand.moduleId) {
      openModule(launchCommand.moduleId);
    }
  }, [visible, courseId, launchCommand]);

  useEffect(() => {
    if (!visible || !courseId) return;
    let active = true;
    setLoading(true);
    Promise.all([
      api<ModuleSummary[]>(`/courses/${courseId}/dojo`),
      api<ConceptNode[]>(`/courses/${courseId}/concepts`),
      api<ErrorBankEntry[]>(`/courses/${courseId}/error-bank?status=open`),
      api<{ session: Session | null }>(`/courses/${courseId}/dojo/interleaved-sessions/active`),
      api<CourseExam[]>(`/courses/${courseId}/exams`),
    ])
      .then(([data, concepts, errs, activeInt, exams]) => {
        if (!active) return;
        setSummaries(data);
        setCourseConcepts(concepts);
        setOpenErrors(errs);
        setActiveInterleaved(activeInt.session);
        setCourseExams(exams);
        if (
          activeInt.session &&
          !moduleId &&
          !initialModule &&
          !session &&
          !interleavedExited &&
          !autoResumedInterleaved.current
        ) {
          autoResumedInterleaved.current = true;
          installSession(activeInt.session);
        }
      })
      .catch((err) => {
        if (active) setError(String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [visible, courseId, moduleId === 0, dataRevision, modulesRevision]);

  useEffect(() => {
    if (session?.is_interleaved && !moduleId) return;
    setModuleDetail(null);
    setSession(null);
    setStage('setup');
    setQuestionIndex(0);
    setHiddenSolutions([]);
    setReviewNotes('');
    setOutcome('');
    if (!moduleId || !courseId) return;
    let active = true;
    api<Module>(`/modules/${moduleId}`)
      .then(async (detail) => {
        if (!active) return;
        const pendingSession = detail.sessions.find((s) => s.outcome === null);
        const restored = pendingSession
          ? await api<Session>(`/sessions/${pendingSession.id}`)
          : null;
        if (!active) return;
        setModuleDetail(detail);
        if (restored) {
          installSession(restored);
        }
      })
      .catch((err) => {
        if (active) setError(String(err));
      });
    return () => {
      active = false;
    };
  }, [moduleId, courseId]);

  const itemCount = session?.items.length || 0;
  const clampedIndex = Math.min(questionIndex, Math.max(0, itemCount - 1));
  const recordedCount =
    session?.items.filter((item) => item.result !== 'Pending').length || 0;
  const currentItem = stage === 'questions' ? session?.items[clampedIndex] : null;
  const isExamMode = !!session && session.strategy === 'Exam' && !session.outcome;
  const isInterleavedSession = !!session?.is_interleaved;
  const isSparringSession =
    !!session && (session.dojo_mode === 'cold_start_sparring' || isInterleavedSession);

  const currentParsedSolution = useMemo(
    () =>
      currentItem
        ? parseWorkedSolution({
            solution: currentItem.solution,
            solutionSteps: currentItem.solution_steps,
            answerSummary: currentItem.answer_summary,
            commonTrap: currentItem.common_trap,
          })
        : null,
    [
      currentItem?.question_id,
      currentItem?.solution,
      currentItem?.solution_steps,
      currentItem?.answer_summary,
      currentItem?.common_trap,
    ],
  );
  const currentStepCount = currentParsedSolution?.steps.length || 0;
  const dojoProgressive = useProgressiveSteps(
    currentStepCount,
    currentStepCount > 0 ? 'progressive' : 'off',
    0,
    session && currentItem ? `${session.id}-${currentItem.question_id}` : 'none',
  );

  // Sync per-item telemetry controls when switching questions
  useEffect(() => {
    if (!currentItem) return;
    setConfidencePre(currentItem.confidence_pre ?? null);
    setRubricLevel(rubricScoreToLevel(currentItem.rubric_score));
    setSelectedErrorTag(currentItem.error_tag || '');
    setMistakeNote(currentItem.mistake_note || '');
    setAnswerDraft(currentItem.checked_answer || '');
    setCheckResult(
      currentItem.check_verdict
        ? {
            verdict: currentItem.check_verdict,
            feedback: currentItem.check_feedback || '',
          }
        : null,
    );
    setElapsedSeconds(currentItem.duration_seconds || 0);
    setTimerPaused(false);
    setConceptDrawerOpen(false);
    setConceptReviewError('');
    setConceptReviewData(null);
  }, [session?.id, currentItem?.question_id]);

  useEffect(() => {
    if (stage !== 'questions') {
      setConceptDrawerOpen(false);
    }
  }, [stage]);

  const effectiveTimerPaused = timerPaused || conceptDrawerOpen;

  // Live solve timer while on an active pending question (auto-pauses while Concept Review drawer is open)
  useEffect(() => {
    if (
      !visible ||
      stage !== 'questions' ||
      !session ||
      session.outcome ||
      !currentItem ||
      effectiveTimerPaused
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [visible, stage, session?.id, session?.outcome, currentItem?.question_id, effectiveTimerPaused]);

  const effectiveModuleId = moduleDetail?.id || currentItem?.module_id || 0;
  const activeAttempt =
    !!currentItem &&
    !!session &&
    !session.outcome &&
    currentItem.result === 'Pending' &&
    !currentItem.revealed;
  const suggestedPersona: SparringPersona = isExamMode
    ? 'exam_grader'
    : session?.sparring_persona ||
      (dojoMode === 'cold_start_sparring' ? 'cold_start_derivation' : 'standard_tutor');

  const questionContext: TutorContext | null =
    currentItem &&
    session &&
    effectiveModuleId &&
    !isExamMode &&
    !currentItem.cues_hidden
      ? {
          moduleId: effectiveModuleId,
          kind: 'dojo',
          targetId: currentItem.question_id,
          sessionId: session.id,
          label: `Dojo · ${currentItem.label}`,
          statement: currentItem.statement,
          dojoMode,
          suggestedPersona,
          attemptActive: activeAttempt,
        }
      : null;

  const examLockedContext: TutorContext | null =
    isExamMode && currentItem && session && effectiveModuleId
      ? {
          moduleId: effectiveModuleId,
          kind: 'dojo',
          targetId: currentItem.question_id,
          sessionId: session.id,
          label: `Dojo · Exam · ${currentItem.label}`,
          dojoMode,
          suggestedPersona: 'exam_grader',
          attemptActive: activeAttempt,
        }
      : null;

  useEffect(() => {
    if (visible) {
      onContext(
        questionContext ||
          examLockedContext ||
          (moduleDetail
            ? {
                moduleId: moduleDetail.id,
                kind: 'module',
                targetId: moduleDetail.id,
                label: `${moduleDetail.name} · Review ${stage}`,
                dojoMode,
                suggestedPersona,
                attemptActive: false,
              }
            : null),
      );
    } else {
      onContext(null);
    }
  }, [
    visible,
    moduleDetail?.id,
    session?.id,
    session?.outcome,
    session?.sparring_persona,
    currentItem?.question_id,
    currentItem?.result,
    currentItem?.revealed,
    currentItem?.cues_hidden,
    dojoMode,
    suggestedPersona,
    activeAttempt,
    stage,
    isExamMode,
    onContext,
  ]);

  useEffect(() => {
    setHelpStats([]);
    if (!session?.id) return;
    let active = true;
    api<typeof helpStats>(`/sessions/${session.id}/tutor-help`)
      .then((stats) => {
        if (active) setHelpStats(stats);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [session?.id, helpRevision]);

  async function openConceptReview(targetConceptId: number | null = null) {
    if (!session || !currentItem || isExamMode) return;
    const seq = ++conceptFetchSeq.current;
    const sid = session.id;
    const qid = currentItem.question_id;
    setConceptDrawerOpen(true);
    setConceptReviewError('');
    setConceptReviewLoading(true);
    try {
      const query = targetConceptId != null ? `?concept_id=${targetConceptId}` : '';
      const data = await api<ConceptReviewPayload>(
        `/sessions/${sid}/items/${qid}/concept-review${query}`,
      );
      if (seq !== conceptFetchSeq.current) return;
      setConceptReviewData(data);
      if (data.opened_pre_reveal) {
        setSession((prev) => {
          if (!prev || prev.id !== sid) return prev;
          const existing = prev.items.find((it) => it.question_id === qid);
          if (!existing || existing.concept_review_opened) return prev;
          return {
            ...prev,
            items: prev.items.map((it) =>
              it.question_id === qid ? { ...it, concept_review_opened: true } : it,
            ),
          };
        });
      }
    } catch (err) {
      if (seq !== conceptFetchSeq.current) return;
      setConceptReviewError(String(err));
    } finally {
      if (seq === conceptFetchSeq.current) {
        setConceptReviewLoading(false);
      }
    }
  }

  async function revealCurrentItem() {
    if (!session || !currentItem || currentItem.revealed || isExamMode || !currentItem.has_solution) {
      return;
    }
    if (session.outcome && session.strategy !== 'Exam') return;
    await api(`/sessions/${session.id}/items/${currentItem.question_id}/reveal`, 'POST');
    setSession(await api<Session>(`/sessions/${session.id}`));
  }

  function advanceFromCurrentItem() {
    if (!session || !itemCount) return;
    if (!session.outcome && allRecorded(session)) {
      setOutcome(recommendAssessment(session));
      setStage('assessment');
      return;
    }
    const nextPending = session.items.findIndex(
      (item, idx) => idx > clampedIndex && item.result === 'Pending',
    );
    if (nextPending >= 0) {
      setQuestionIndex(nextPending);
      return;
    }
    if (clampedIndex < itemCount - 1) {
      setQuestionIndex(clampedIndex + 1);
      return;
    }
    const firstPending = firstPendingIndex(session);
    if (firstPending !== clampedIndex) {
      setQuestionIndex(firstPending);
    }
  }

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if (!visible || stage !== 'questions' || !session || !currentItem || !itemCount) return;
    if (conceptDrawerOpen) return;
    if (document.querySelector('.command-palette-backdrop')) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input,textarea,select,[contenteditable=true]')) return;

    if (e.key === '?') {
      e.preventDefault();
      setShowShortcuts((prev) => !prev);
      return;
    }

    if (busy) return;

    if (!e.shiftKey && e.key.toLowerCase() === 'c') {
      if (!isExamMode) {
        e.preventDefault();
        void openConceptReview(null);
      }
      return;
    }

    if (!e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const delta = e.key === 'ArrowLeft' ? -1 : 1;
      setQuestionIndex((prev) => Math.max(0, Math.min(itemCount - 1, prev + delta)));
      return;
    }

    if (e.code === 'Space' || e.key === ' ') {
      if (!currentItem.revealed) {
        if (!isExamMode && currentItem.has_solution && (!session.outcome || session.strategy === 'Exam')) {
          e.preventDefault();
          void runAction(revealCurrentItem);
        }
        return;
      }
      if (hiddenSolutions.includes(currentItem.question_id)) {
        e.preventDefault();
        setHiddenSolutions((prev) => prev.filter((id) => id !== currentItem.question_id));
        return;
      }
      if (dojoProgressive.progressiveActive && !dojoProgressive.allRevealed) {
        e.preventDefault();
        if (e.shiftKey) {
          dojoProgressive.showAll();
        } else {
          dojoProgressive.revealNext();
        }
      }
      return;
    }

    if (e.shiftKey) return;

    const keyLow = e.key.toLowerCase();

    if (keyLow === 'h') {
      if (
        currentItem.revealed &&
        !hiddenSolutions.includes(currentItem.question_id) &&
        dojoProgressive.progressiveActive &&
        !dojoProgressive.allRevealed
      ) {
        e.preventDefault();
        dojoProgressive.togglePeekWhy();
      }
      return;
    }

    if (!session.outcome && ['1', '2', '3', '4', '5'].includes(e.key)) {
      if (!currentItem.revealed) {
        e.preventDefault();
        const lvl = Number(e.key);
        setConfidencePre((prev) => (prev === lvl ? null : lvl));
        return;
      }
      if (['1', '2', '3', '4'].includes(e.key) && isSparringSession) {
        e.preventDefault();
        const lvl = Number(e.key) as RubricLevel;
        setRubricLevel((prev) => (prev === lvl ? null : lvl));
        return;
      }
    }

    const resultShortcuts: Record<string, (typeof RESULTS)[number]> = {
      i: 'Independent',
      a: 'Assisted',
      x: 'Incorrect',
      u: 'Unable',
      s: 'Skipped',
    };
    const chosenResult = resultShortcuts[keyLow];
    if (
      chosenResult &&
      !session.outcome &&
      (currentItem.revealed || !currentItem.has_solution || isExamMode)
    ) {
      e.preventDefault();
      void runAction(() => recordResult(chosenResult, { autoAdvance: false }));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      advanceFromCurrentItem();
    }
  };

  useEffect(() => {
    if (!visible || stage !== 'questions') return;
    const handleKeyDown = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visible, stage]);

  const reviewDates = [
    ...new Set(summaries.flatMap((mod) => mod.history.filter(isAssessed).map(reviewDate))),
  ]
    .sort()
    .slice(-14);

  const filteredModules = summaries.filter(
    (mod) =>
      filter === 'All' ||
      (filter === 'Due' && isModuleDue(mod)) ||
      (filter === 'Reviewed' && mod.status === 'Reviewed') ||
      (filter === 'Not reviewed' && mod.status === 'Not reviewed') ||
      (filter === 'In progress' && mod.active_session !== null),
  );

  const nextModule = nextCandidate(summaries, moduleId);

  const activeModuleWithSession = summaries.find((mod) => mod.active_session !== null) || null;
  const totalOpenReviewTasks = summaries.reduce(
    (sum, mod) => sum + (mod.open_review_task_count || 0),
    0,
  );
  const totalOpenP0ReviewTasks = summaries.reduce(
    (sum, mod) => sum + (mod.open_p0_review_task_count || 0),
    0,
  );
  const totalFsrsDue = summaries.reduce((sum, mod) => sum + (mod.fsrs_due_count || 0), 0);
  const modulesWithContent = summaries.filter((mod) =>
    dojoMode === 'original_bank' ? (mod.original_count ?? mod.question_count) > 0 : mod.question_count > 0,
  );
  const selectedTodayModules = interleavedModules.length
    ? modulesWithContent.filter((mod) => interleavedModules.includes(mod.id))
    : modulesWithContent;
  const totalEligibleForToday = selectedTodayModules.reduce(
    (sum, mod) =>
      sum +
      (dojoMode === 'original_bank' ? (mod.original_count ?? mod.question_count) : mod.question_count),
    0,
  );
  const presetQuota = todayPreset === 'quick5' ? 5 : 8;
  const effectiveTodayQuota = todayCustomQuota ?? presetQuota;
  const displayTodayCount = Math.min(effectiveTodayQuota, totalEligibleForToday);
  const firstArtifactsReady = summaries.find((mod) => mod.dojo_gate_status === 'artifacts_ready');

  const nextNearExam = useMemo(() => {
    const todayStr = utcToday();
    const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
    for (const ex of courseExams) {
      const exMs = Date.parse(`${ex.exam_date}T00:00:00Z`);
      if (Number.isNaN(exMs)) continue;
      const days = Math.round((exMs - todayMs) / 86400000);
      if (days >= 0 && days <= 21) {
        return { ...ex, daysRemaining: days };
      }
    }
    return null;
  }, [courseExams]);

  const todaySummaryLine = (() => {
    if (!totalEligibleForToday) {
      return dojoMode === 'original_bank'
        ? 'No original HW/Quiz questions available yet. Switch to Cold-Start Sparring or add questions in Coursework.'
        : 'Add questions or drills in Coursework to launch your first session.';
    }
    const modeTitle =
      todayPreset === 'exam'
        ? 'Exam Simulation'
        : dojoMode === 'cold_start_sparring'
          ? 'Daily Micro-Spar'
          : 'Original Bank Mix';
    const focusParts: string[] = [];
    if (totalOpenP0ReviewTasks > 0) {
      focusParts.push(`${totalOpenP0ReviewTasks} P0 ${totalOpenP0ReviewTasks === 1 ? 'miss' : 'misses'}`);
    } else if (openErrors.filter((e) => e.severity === 'P0').length > 0) {
      const n = openErrors.filter((e) => e.severity === 'P0').length;
      focusParts.push(`${n} P0 ${n === 1 ? 'miss' : 'misses'}`);
    }
    if (totalFsrsDue > 0) {
      focusParts.push(`${totalFsrsDue} due FSRS`);
    }
    if (focusParts.length > 0) {
      return `${modeTitle} · ${displayTodayCount} question${displayTodayCount === 1 ? '' : 's'} · ${focusParts.join(' + ')} across ${selectedTodayModules.length} module${selectedTodayModules.length === 1 ? '' : 's'}`;
    }
    if (firstArtifactsReady) {
      return `Verify ${firstArtifactsReady.name} · artifacts ready · ${displayTodayCount} question${displayTodayCount === 1 ? '' : 's'}`;
    }
    return `${modeTitle} · ${displayTodayCount} question${displayTodayCount === 1 ? '' : 's'} across ${selectedTodayModules.length} module${selectedTodayModules.length === 1 ? '' : 's'}`;
  })();

  const passCovered =
    moduleDetail?.cycle_coverage.reduce((total, group) => total + group.covered, 0) || 0;

  const eligibleQuestions =
    moduleDetail?.questions.filter((q) => {
      if (dojoMode === 'original_bank' && q.is_original === 0) return false;
      if (selectedGroups.length && !selectedGroups.includes(q.group_name)) return false;
      if (
        dojoMode === 'cold_start_sparring' &&
        selectedTiers.length &&
        q.drill_tier &&
        !selectedTiers.includes(q.drill_tier)
      ) {
        return false;
      }
      if (
        dojoMode === 'cold_start_sparring' &&
        scaffoldingFilter === 'stripped' &&
        q.scaffolding !== 'stripped'
      ) {
        return false;
      }
      return true;
    }) || [];

  const availableQuestionCount = eligibleQuestions.length;
  const openP0Count = openErrors.filter((e) => e.severity === 'P0').length;
  const decayedCount = courseConcepts.filter((c) => c.decay_flag).length;

  async function startSession() {
    const created = await api<{ id: number }>(`/modules/${moduleId}/sessions`, 'POST', {
      quota,
      strategy,
      groups: selectedGroups,
      mode: dojoMode,
      tiers: dojoMode === 'cold_start_sparring' ? selectedTiers : [],
      scaffolding: dojoMode === 'cold_start_sparring' ? scaffoldingFilter : 'all',
      replace_active: true,
    });
    installSession(await api<Session>(`/sessions/${created.id}`));
    await refreshModule();
  }

  async function startTargetedConceptDrill(targetModId: number, targetConceptId: number) {
    setDojoMode('cold_start_sparring');
    setActiveTab('today');
    setModuleId(targetModId);
    const created = await api<{ id: number }>(`/modules/${targetModId}/sessions`, 'POST', {
      quota: 5,
      mode: 'cold_start_sparring',
      concept_ids: [targetConceptId],
      replace_active: true,
    });
    const [detail, loaded] = await Promise.all([
      api<Module>(`/modules/${targetModId}`),
      api<Session>(`/sessions/${created.id}`),
    ]);
    setModuleDetail(detail);
    installSession(loaded);
    await refreshCourseOverview();
  }

  async function startTodaySession() {
    setInterleavedExited(false);
    const created = await api<{ id: number }>(
      `/courses/${courseId}/dojo/interleaved-sessions`,
      'POST',
      {
        module_ids: interleavedModules,
        quota: effectiveTodayQuota,
        mode: dojoMode,
        strategy: todayPreset === 'exam' ? 'Exam' : 'Smart',
        concept_ids: todayConceptIds,
        tiers: dojoMode === 'cold_start_sparring' ? todayTiers : [],
        scaffolding: dojoMode === 'cold_start_sparring' ? todayScaffolding : 'all',
        hide_module_cues: todayPreset === 'exam' ? true : hideModuleCues,
        replace_active: true,
      },
    );
    const loaded = await api<Session>(`/sessions/${created.id}`);
    setModuleId(0);
    setModuleDetail(null);
    installSession(loaded);
    await refreshCourseOverview();
  }

  async function checkItemAnswer() {
    if (!session || !currentItem || !answerDraft.trim()) return;
    const res = await api<{ verdict: string; feedback: string }>(
      `/sessions/${session.id}/items/${currentItem.question_id}/check`,
      'POST',
      { answer: answerDraft.trim() },
    );
    setCheckResult(res);
    setSession(await api<Session>(`/sessions/${session.id}`));
  }

  async function recordResult(chosenResult: string, opts?: { autoAdvance?: boolean }) {
    if (!session || !currentItem || session.outcome) return;
    const autoAdvance = opts?.autoAdvance ?? true;
    const mappedScore = rubricLevel !== null ? rubricLevelMeta(rubricLevel).score : null;
    const resp = await api<{
      ok: boolean;
      calibration_verdict: string | null;
      fsrs: { next_review: string | null } | null;
      error_bank_entry_id: number | null;
      refreshed_prerequisites?: RefreshedPrerequisite[];
    }>(`/sessions/${session.id}/items/${currentItem.question_id}`, 'PUT', {
      result: chosenResult,
      confidence_pre: confidencePre,
      duration_seconds: elapsedSeconds,
      rubric_score: mappedScore,
      error_tag: selectedErrorTag || null,
      mistake_note: mistakeNote,
    });
    setLastFeedback({
      verdict: resp.calibration_verdict,
      nextReview: resp.fsrs?.next_review || null,
      errorLogged: Boolean(resp.error_bank_entry_id),
      refreshedPrerequisites: resp.refreshed_prerequisites || [],
    });
    const updated = await api<Session>(`/sessions/${session.id}`);
    setSession(updated);
    if (allRecorded(updated)) {
      setOutcome(recommendAssessment(updated));
      if (autoAdvance) {
        setStage('assessment');
      }
    } else if (autoAdvance) {
      const nextPending = updated.items.findIndex(
        (item, idx) => idx > clampedIndex && item.result === 'Pending',
      );
      setQuestionIndex(nextPending < 0 ? firstPendingIndex(updated) : nextPending);
    }
    void refreshCourseOverview();
    onDataChanged?.();
  }

  async function finishSession() {
    if (!session || !outcome || !allRecorded(session)) return;
    await api(`/sessions/${session.id}/finish`, 'POST', {
      outcome,
      notes: reviewNotes,
    });
    setSession(await api<Session>(`/sessions/${session.id}`));
    setStage('complete');
    await refreshModule();
    onDataChanged?.();
  }

  async function pauseSession() {
    if (!session || session.outcome) {
      exitReview();
      return;
    }
    await api(`/sessions/${session.id}/finish`, 'POST', {
      outcome: 'Partial',
      notes: reviewNotes,
    });
    await refreshModule();
    exitReview();
  }

  const inPlayerView = Boolean(moduleId || session?.is_interleaved);

  return (
    <main className="dojo-main">
      <header>
        <span className="eyebrow">COURSES / PRACTICE DOJO</span>
        <h1>
          {isInterleavedSession
            ? 'Interleaved Multi-Module Practice'
            : moduleId && moduleDetail
              ? moduleDetail.name
              : 'Practice Dojo'}
        </h1>
        <p className="muted">
          {!inPlayerView
            ? 'One focused session at a time — FSRS sparring, original problem banks, and closed-loop verification.'
            : stage === 'setup'
              ? 'Choose the mode and size of your review.'
              : stage === 'questions'
                ? 'Set confidence before solving, work on paper, then record how you did.'
                : stage === 'assessment'
                  ? 'Assess your understanding and schedule the next review.'
                  : 'Your session is saved.'}
        </p>

        {courseId > 0 && inPlayerView && stage === 'setup' && (
          <div className="dojo-mode-bar" role="group" aria-label="Practice Dojo mode">
            <button
              type="button"
              aria-pressed={dojoMode === 'cold_start_sparring'}
              className={`choice ${dojoMode === 'cold_start_sparring' ? 'selected-choice' : ''}`}
              disabled={busy}
              onClick={() => setDojoMode('cold_start_sparring')}
            >
              <strong>Cold-Start FSRS Sparring</strong>
              <small>Tiered &amp; stripped drills · calibration · Error Bank · dojo_gate</small>
            </button>
            <button
              type="button"
              aria-pressed={dojoMode === 'original_bank'}
              className={`choice ${dojoMode === 'original_bank' ? 'selected-choice' : ''}`}
              disabled={busy}
              onClick={() => setDojoMode('original_bank')}
            >
              <strong>Original HW/Quiz Bank</strong>
              <small>Exact instructor questions only · zero AI variants</small>
            </button>
          </div>
        )}
      </header>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {!courseId ? (
        <section className="panel">Choose a course to see its review modules.</section>
      ) : inPlayerView ? (
        !isInterleavedSession && !moduleDetail ? (
          <>
            <button className="secondary" onClick={exitReview}>
              ← All modules
            </button>
            <p>Loading module…</p>
          </>
        ) : (
          <>
            <div className="dojo-flow" aria-label="Review workflow">
              {(['setup', 'questions', 'assessment', 'complete'] as Stage[]).map((step, i) => (
                <span
                  key={step}
                  aria-current={stage === step ? 'step' : undefined}
                  className={stage === step ? 'active' : ''}
                >
                  {i + 1}. {['Choose', 'Practice', 'Assess', 'Finish'][i]}
                </span>
              ))}
            </div>

            {stage === 'setup' && moduleDetail && (
              <section className="panel dojo-setup">
                <div className="action-row">
                  <button className="secondary" disabled={busy} onClick={exitReview}>
                    ← All modules
                  </button>
                  {session && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        setStage(
                          session.outcome
                            ? 'complete'
                            : allRecorded(session)
                              ? 'assessment'
                              : 'questions',
                        )
                      }
                    >
                      Return to {session.outcome ? 'summary' : 'saved session'}
                    </button>
                  )}
                </div>

                <h2>How much would you like to practice?</h2>
                <p className="muted">
                  {dojoMode === 'original_bank'
                    ? `${moduleDetail.original_count ?? moduleDetail.questions.length} original HW/Quiz questions · ${passCovered} attempted this pass · ${moduleDetail.status}`
                    : `${availableQuestionCount} sparring drills/problems available (${moduleDetail.drill_count ?? 0} dedicated drills) · FSRS priority order`}
                </p>

                {dojoMode === 'original_bank' ? (
                  <label>
                    Practice strategy{' '}
                    <select
                      value={strategy}
                      disabled={busy}
                      onChange={(e) => setStrategy(e.target.value as Strategy)}
                    >
                      <option value="Smart">Smart · balanced rotation</option>
                      <option value="Targeted">Targeted · weak questions first</option>
                      <option value="Coverage">Coverage · unseen this pass first</option>
                      <option value="Exam">Exam · mixed, no assistance until finished</option>
                    </select>
                  </label>
                ) : (
                  <div className="sparring-filters">
                    <div className="action-row">
                      <span>Tiers:</span>
                      {(['recall', 'apply', 'derive', 'debug'] as DrillTier[]).map((tier) => (
                        <button
                          key={tier}
                          type="button"
                          title={DRILL_TIER_TOOLTIPS[tier]}
                          aria-label={`${tier}: ${DRILL_TIER_TOOLTIPS[tier]}`}
                          aria-pressed={selectedTiers.includes(tier)}
                          className={`choice ${selectedTiers.includes(tier) ? 'selected-choice' : ''}`}
                          onClick={() =>
                            setSelectedTiers((prev) =>
                              prev.includes(tier)
                                ? prev.filter((t) => t !== tier)
                                : [...prev, tier],
                            )
                          }
                        >
                          {tier}
                        </button>
                      ))}
                      <label className="tutor-consent">
                        <input
                          type="checkbox"
                          checked={scaffoldingFilter === 'stripped'}
                          onChange={(e) =>
                            setScaffoldingFilter(e.target.checked ? 'stripped' : 'all')
                          }
                        />
                        Stripped cold-start only
                      </label>
                    </div>
                  </div>
                )}

                <details className="management">
                  <summary>Choose concepts (optional)</summary>
                  <p className="muted">No selection means all concepts in this module.</p>
                  {moduleDetail.concepts.map((group) => (
                    <label className="tutor-consent" key={group.group_name}>
                      <input
                        type="checkbox"
                        checked={selectedGroups.includes(group.group_name)}
                        onChange={(e) =>
                          setSelectedGroups((prev) =>
                            e.target.checked
                              ? [...prev, group.group_name]
                              : prev.filter((name) => name !== group.group_name),
                          )
                        }
                      />
                      {group.group_name} · {group.total} questions
                    </label>
                  ))}
                </details>

                <div className="dojo-presets">
                  {[
                    { count: 2, label: 'Quick refresh' },
                    { count: 5, label: 'Standard' },
                    { count: 8, label: 'Deep review' },
                    { count: availableQuestionCount, label: 'Comprehensive' },
                  ]
                    .filter(
                      (preset, idx, list) =>
                        preset.label === 'Comprehensive' ||
                        (preset.count < availableQuestionCount &&
                          list.findIndex((item) => item.count === preset.count) === idx),
                    )
                    .map((preset) => (
                      <button
                        key={preset.label}
                        className={`choice ${quota === preset.count ? 'selected-choice' : ''}`}
                        disabled={busy || !preset.count}
                        onClick={() => setQuota(preset.count)}
                      >
                        {preset.label}
                        <small>
                          {preset.label === 'Comprehensive'
                            ? `All ${preset.count} questions`
                            : `${Math.min(preset.count, availableQuestionCount)} questions total`}
                        </small>
                      </button>
                    ))}
                </div>

                <label>
                  Total questions{' '}
                  <input
                    type="number"
                    min={1}
                    max={availableQuestionCount || 1}
                    value={quota}
                    onChange={(e) => setQuota(Number(e.target.value))}
                  />
                </label>

                {moduleDetail.sessions.some((s) => s.outcome === null) && (
                  <p className="muted">
                    Starting a new review ends the unfinished session early, but preserves recorded
                    attempts.
                  </p>
                )}

                <button
                  disabled={
                    busy || !availableQuestionCount || !Number.isInteger(quota) || quota < 1
                  }
                  onClick={() => runAction(startSession)}
                >
                  {moduleDetail.sessions.some((s) => s.outcome === null)
                    ? 'End current & start'
                    : 'Start'}{' '}
                  {Math.min(quota, availableQuestionCount)}-question review →
                </button>

                {moduleDetail.dojo_gate && (
                  <div className="setup-gate-wrap">
                    <h3>Module Dojo Gate</h3>
                    <DojoGateCard gate={moduleDetail.dojo_gate} />
                  </div>
                )}

                <ConceptSummary concepts={moduleDetail.concepts} />
                <CoverageDetails
                  module={moduleDetail}
                  busy={busy}
                  onHistory={(id) =>
                    runAction(async () => installSession(await api<Session>(`/sessions/${id}`)))
                  }
                />
              </section>
            )}

            {stage === 'questions' && session && (
              <section className="panel dojo-player">
                <div className="action-row">
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => runAction(pauseSession)}
                  >
                    {session.outcome ? '← All modules' : 'Save & exit'}
                  </button>
                  {!session.outcome && !isInterleavedSession && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => setStage('setup')}
                    >
                      Change review size
                    </button>
                  )}
                  {session.outcome && (
                    <button className="secondary" onClick={() => setStage('complete')}>
                      Back to summary
                    </button>
                  )}
                  <span className="pill neutral">
                    {session.dojo_mode === 'cold_start_sparring'
                      ? 'Cold-Start FSRS Sparring'
                      : 'Original HW/Quiz Bank'}
                  </span>
                  {isInterleavedSession && (
                    <span className="pill">
                      Interleaved · {session.hide_module_cues ? 'Cues hidden' : 'Cues visible'}
                    </span>
                  )}
                  {session.verify_review_task_id && (
                    <span className="pill caution">Re-verify drill</span>
                  )}
                </div>

                {lastFeedback &&
                  (lastFeedback.verdict || lastFeedback.refreshedPrerequisites.length > 0) && (
                    <div className="dojo-attempt-feedback">
                      {lastFeedback.verdict && (
                        <div className="calibration-toast" role="status">
                          <span className={`pill ${verdictPillClass(lastFeedback.verdict)}`}>
                            {verdictLabel(lastFeedback.verdict)}
                          </span>
                          <span>
                            {lastFeedback.nextReview
                              ? `Next FSRS review: ${lastFeedback.nextReview.slice(0, 10)}`
                              : ''}
                            {lastFeedback.errorLogged ? ' · Logged to Error Bank' : ''}
                          </span>
                        </div>
                      )}
                      {lastFeedback.refreshedPrerequisites.length > 0 && (
                        <ImplicitPrereqBanner
                          refreshed={lastFeedback.refreshedPrerequisites}
                          compact
                        />
                      )}
                    </div>
                  )}

                <div className="session-progress">
                  <strong>
                    {recordedCount} of {itemCount} questions recorded
                  </strong>
                  <progress
                    aria-label="Session questions recorded"
                    value={recordedCount}
                    max={itemCount || 1}
                  />
                  <small>Recorded includes skips; it is not a score.</small>
                </div>

                <Pager
                  count={itemCount}
                  index={clampedIndex}
                  select={setQuestionIndex}
                  statuses={session.items.map((item) => item.result)}
                  busy={busy}
                />

                {currentItem && (() => {
                  const stepConfidenceDone = confidencePre !== null || currentItem.result !== 'Pending';
                  const stepRevealedDone = Boolean(currentItem.revealed) || currentItem.result !== 'Pending';
                  const stepRatedDone = currentItem.result !== 'Pending';
                  const activePhase = stepRatedDone
                    ? 4
                    : stepRevealedDone
                      ? 4
                      : stepConfidenceDone
                        ? 2
                        : 1;
                  return (
                  <div className="entry question-card dojo-practice-card" key={currentItem.question_id}>
                    {!session.outcome && (
                      <ol className="dojo-step-progress" aria-label="Practice step progression">
                        <li className={stepConfidenceDone ? 'is-done' : activePhase === 1 ? 'is-current' : ''}>
                          <span>1</span> Confidence
                        </li>
                        <li className={stepRevealedDone ? 'is-done' : activePhase === 2 ? 'is-current' : ''}>
                          <span>2</span> Attempt
                        </li>
                        <li className={stepRevealedDone ? 'is-done' : ''}>
                          <span>3</span> Reveal / Step Through
                        </li>
                        <li className={stepRatedDone ? 'is-done' : activePhase === 4 ? 'is-current' : ''}>
                          <span>4</span> 1–4 Rubric
                        </li>
                      </ol>
                    )}
                    <div className="question-meta">
                      {currentItem.cues_hidden ? (
                        <span className="pill caution">Module &amp; topic cues hidden</span>
                      ) : (
                        <>
                          <span className="pill">{currentItem.source}</span>
                          {isInterleavedSession && currentItem.module_name && (
                            <span className="pill">{currentItem.module_name}</span>
                          )}
                          <span className="pill neutral">{currentItem.group_name}</span>
                          {currentItem.is_original !== 0 && currentItem.answer_provenance && (
                            <span
                              className={`pill ${provenanceClass(currentItem.answer_provenance)}`}
                            >
                              {provenanceLabel(currentItem.answer_provenance)}
                            </span>
                          )}
                        </>
                      )}
                      {currentItem.is_original === 0 && (
                        <span
                          className="pill neutral"
                          title={
                            currentItem.drill_tier
                              ? DRILL_TIER_TOOLTIPS[currentItem.drill_tier]
                              : undefined
                          }
                        >
                          {currentItem.drill_tier || 'drill'}
                        </span>
                      )}
                      {currentItem.scaffolding === 'stripped' && (
                        <span className="pill warn">Stripped cold-start</span>
                      )}
                      {currentItem.concept_review_opened && currentItem.result === 'Pending' && (
                        <span className="pill caution concept-reviewed-pill">
                          Concept reviewed · Assisted
                        </span>
                      )}
                      {currentItem.calibration_verdict && (
                        <span
                          className={`pill ${verdictPillClass(currentItem.calibration_verdict)}`}
                        >
                          {verdictLabel(currentItem.calibration_verdict)}
                        </span>
                      )}
                      {currentItem.rubric_score != null && (() => {
                        const recordedLevel = rubricScoreToLevel(currentItem.rubric_score)!;
                        const recordedMeta = rubricLevelMeta(recordedLevel);
                        return (
                          <span
                            className={`pill ${recordedMeta.pillClass}`}
                            title={recordedMeta.hint}
                          >
                            {formatRubricDisplay(currentItem.rubric_score)}
                          </span>
                        );
                      })()}
                    </div>

                    <div className="question-header-row">
                      <h3>{currentItem.label.replace(/\s*\(wording unverified\)/i, '')}</h3>
                      <div className="question-header-actions">
                        {isExamMode ? (
                          <button
                            type="button"
                            className="secondary concept-review-trigger is-locked"
                            disabled
                            aria-label="Review Concept (Locked in Exam mode)"
                            title="Concept review is locked during an active Exam session"
                          >
                            Locked in Exam mode
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="secondary concept-review-trigger"
                            aria-label="Review Concept"
                            title="Open formula card, prerequisites, and guide section (c)"
                            onClick={() => void openConceptReview(null)}
                          >
                            Review Concept <kbd>c</kbd>
                          </button>
                        )}
                        {!session.outcome && (
                          <div
                            className={`solve-timer${effectiveTimerPaused ? ' is-paused' : ''}`}
                            aria-label="Solve timer"
                            data-paused={effectiveTimerPaused ? 'true' : 'false'}
                          >
                            <span className="timer-readout">
                              ⏱ {formatTimer(elapsedSeconds)}
                              {conceptDrawerOpen && !timerPaused ? ' (paused)' : ''}
                            </span>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => setTimerPaused((p) => !p)}
                            >
                              {timerPaused ? 'Resume timer' : 'Pause timer'}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {currentItem.label.includes('wording unverified') && (
                      <span className="pill caution">Wording unverified</span>
                    )}
                    <MathText>{currentItem.statement}</MathText>

                    {!session.outcome && (
                      <div className="confidence-bar" role="group" aria-label="Pre-attempt confidence">
                        <span className="confidence-label">Pre-attempt confidence (1–5):</span>
                        <div className="confidence-buttons">
                          {CONFIDENCE_LEVELS.map((lvl) => (
                            <button
                              key={lvl.level}
                              type="button"
                              aria-label={`Confidence ${lvl.level} (${lvl.label})`}
                              aria-pressed={confidencePre === lvl.level}
                              className={`choice confidence-btn ${
                                confidencePre === lvl.level ? 'selected-choice' : ''
                              }`}
                              disabled={busy}
                              onClick={() =>
                                setConfidencePre((prev) => (prev === lvl.level ? null : lvl.level))
                              }
                            >
                              <strong>{lvl.short}</strong>
                              <small>{lvl.label}</small>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {currentItem.has_expected_answer && !isExamMode && !session.outcome && (
                      <div className="dojo-check-box">
                        <label>
                          Deterministic answer check ({currentItem.answer_type || 'Exact'})
                          <div className="action-row">
                            <input
                              aria-label="Verify answer"
                              placeholder="Enter expression or numeric answer…"
                              value={answerDraft}
                              onChange={(e) => setAnswerDraft(e.target.value)}
                            />
                            <button
                              type="button"
                              className="secondary"
                              disabled={busy || !answerDraft.trim()}
                              onClick={() => runAction(checkItemAnswer)}
                            >
                              Check answer
                            </button>
                          </div>
                        </label>
                        {checkResult && (
                          <p className="muted">
                            <span
                              className={`pill ${
                                checkResult.verdict === 'Correct'
                                  ? 'good'
                                  : checkResult.verdict === 'Incorrect'
                                    ? 'danger-pill'
                                    : 'caution'
                              }`}
                            >
                              {checkResult.verdict}
                            </span>{' '}
                            {checkResult.feedback}
                          </p>
                        )}
                      </div>
                    )}

                    {questionContext && (
                      <>
                        <TutorActions context={questionContext} onAttach={onAttach} />
                        <button
                          className="secondary"
                          onClick={() => onAttach(questionContext, '', '', 'hint')}
                        >
                          Get a hint
                        </button>
                        <p className="muted">
                          {helpStats.find((h) => h.question_id === currentItem.question_id)
                            ?.hint_count || 0}{' '}
                          hint requests ·{' '}
                          {helpStats.find((h) => h.question_id === currentItem.question_id)
                            ?.help_count || 0}{' '}
                          tutor exchanges
                        </p>
                      </>
                    )}

                    {currentItem.source_id && effectiveModuleId > 0 && !isExamMode && (
                      <p>
                        <a
                          href={`/api/modules/${effectiveModuleId}/sources/${currentItem.source_id}/content`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open source
                        </a>
                      </p>
                    )}

                    {isExamMode ? (
                      <p className="muted">
                        Exam mode: tutor and solutions are hidden until you finish.
                      </p>
                    ) : !currentItem.has_solution ? (
                      <p className="muted">
                        No verified saved solution; self-assess or consult the tutor.
                      </p>
                    ) : currentItem.revealed ? (
                      <>
                        <button
                          className="secondary"
                          onClick={() =>
                            setHiddenSolutions((prev) =>
                              prev.includes(currentItem.question_id)
                                ? prev.filter((id) => id !== currentItem.question_id)
                                : [...prev, currentItem.question_id],
                            )
                          }
                        >
                          {hiddenSolutions.includes(currentItem.question_id)
                            ? 'Show solution'
                            : 'Hide solution'}
                        </button>
                        {!hiddenSolutions.includes(currentItem.question_id) && (
                          <article className="solution-panel">
                            <WorkedSolutionView
                              solution={currentItem.solution}
                              solutionSteps={currentItem.solution_steps}
                              answerSummary={currentItem.answer_summary}
                              commonTrap={currentItem.common_trap}
                              emptyText="No solution recorded."
                              compact
                              progressiveMode="progressive"
                              progressiveState={dojoProgressive}
                              resetKey={`${session.id}-${currentItem.question_id}`}
                            />
                          </article>
                        )}
                      </>
                    ) : (
                      <button
                        disabled={busy || (!!session.outcome && session.strategy !== 'Exam')}
                        onClick={() =>
                          runAction(async () => {
                            await api(
                              `/sessions/${session.id}/items/${currentItem.question_id}/reveal`,
                              'POST',
                            );
                            setSession(await api<Session>(`/sessions/${session.id}`));
                          })
                        }
                      >
                        Check solution
                      </button>
                    )}

                    {!session.outcome && isSparringSession && (
                      <div className="sparring-reflection">
                        <div className="rubric-bar" role="group" aria-label="Rubric score (1–4)">
                          <div className="rubric-header">
                            <span className="rubric-label">Rubric score (1–4, optional)</span>
                            <span
                              className="rubric-helper muted"
                              title="Optional partial credit on a 1–4 scale. Auto-mapped from your self-rating if left unselected; click a selected button again to clear."
                            >
                              Optional partial credit · auto-mapped from self-rating if unselected
                            </span>
                          </div>
                          <div className="rubric-buttons">
                            {RUBRIC_LEVELS.map((lvl) => (
                              <button
                                key={lvl.level}
                                type="button"
                                aria-label={`Rubric ${lvl.level} (${lvl.label})`}
                                aria-pressed={rubricLevel === lvl.level}
                                title={`${lvl.level} — ${lvl.label}: ${lvl.hint}`}
                                className={`choice rubric-btn rubric-${lvl.tone} ${
                                  rubricLevel === lvl.level ? 'selected-choice' : ''
                                }`}
                                disabled={busy}
                                onClick={() =>
                                  setRubricLevel((prev) => (prev === lvl.level ? null : lvl.level))
                                }
                              >
                                <strong>{lvl.level}</strong>
                                <small>{lvl.label}</small>
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="inline-form-grid">
                          <label className="full-span">
                            Mistake note (optional · saved to Error Bank on miss)
                            <input
                              aria-label="Mistake note"
                              placeholder="e.g., Forgot to check pole order before applying residue formula"
                              value={mistakeNote}
                              onChange={(e) => setMistakeNote(e.target.value)}
                            />
                          </label>
                        </div>
                        <div className="error-tag-chips" role="group" aria-label="Error tags">
                          {QUICK_ERROR_TAGS.map((tag) => (
                            <button
                              key={tag.value}
                              type="button"
                              aria-pressed={selectedErrorTag === tag.value}
                              className={`choice ${
                                selectedErrorTag === tag.value ? 'selected-choice' : ''
                              }`}
                              onClick={() =>
                                setSelectedErrorTag((prev) =>
                                  prev === tag.value ? '' : tag.value,
                                )
                              }
                            >
                              {tag.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <h4>
                      {session.outcome
                        ? `Recorded result: ${currentItem.result}`
                        : 'How did you do?'}
                    </h4>
                    {!session.outcome && (
                      <>
                        <p className="muted">
                          Select a result to save it and move to the next unanswered question.
                        </p>
                        <div className="result-actions">
                          {RESULTS.map((res) => {
                            const suggestAssisted =
                              res === 'Assisted' &&
                              Boolean(currentItem.concept_review_opened) &&
                              currentItem.result === 'Pending';
                            return (
                              <button
                                key={res}
                                aria-pressed={currentItem.result === res}
                                data-suggested={suggestAssisted ? 'true' : undefined}
                                className={`result-action ${res.toLowerCase()}${
                                  currentItem.result === res ? ' chosen' : ''
                                }${suggestAssisted ? ' is-suggested' : ''}`}
                                disabled={busy}
                                onClick={() => runAction(() => recordResult(res))}
                              >
                                {res}
                                {suggestAssisted && (
                                  <span className="result-suggested-badge">Suggested</span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                  );
                })()}

                {!session.outcome && allRecorded(session) && (
                  <button disabled={busy} onClick={() => setStage('assessment')}>
                    Continue to assessment →
                  </button>
                )}

                <footer className="dojo-player-footer">
                  <div className="dojo-player-footer-bar">
                    <span className="muted dojo-footer-hint">
                      {!currentItem?.revealed
                        ? 'Keys: 1–5 confidence · c review concept · Space reveal · ? shortcuts'
                        : 'Keys: 1–4 rubric · c review concept · i/a/x/u/s rate · Enter next · ? shortcuts'}
                    </span>
                    <button
                      type="button"
                      className="reader-quiet dojo-shortcuts-toggle"
                      aria-expanded={showShortcuts}
                      onClick={() => setShowShortcuts((prev) => !prev)}
                    >
                      Shortcuts (?)
                    </button>
                  </div>
                  {showShortcuts && (
                    <div
                      className="dojo-shortcut-strip"
                      role="region"
                      aria-label="Dojo keyboard shortcuts"
                    >
                      <div className="dojo-shortcut-group">
                        <span className="dojo-shortcut-heading">Before reveal</span>
                        <span>
                          <kbd>1</kbd>–<kbd>5</kbd> Confidence
                        </span>
                        <span>
                          <kbd>c</kbd> Review concept
                        </span>
                        <span>
                          <kbd>Space</kbd> Reveal solution
                        </span>
                      </div>
                      <div className="dojo-shortcut-group">
                        <span className="dojo-shortcut-heading">Step-by-step</span>
                        <span>
                          <kbd>Space</kbd> Next step
                        </span>
                        <span>
                          <kbd>Shift+Space</kbd> All steps
                        </span>
                        <span>
                          <kbd>h</kbd> Peek Why hints
                        </span>
                      </div>
                      <div className="dojo-shortcut-group">
                        <span className="dojo-shortcut-heading">After reveal</span>
                        <span>
                          <kbd>1</kbd>–<kbd>4</kbd> Rubric
                        </span>
                        <span>
                          <kbd>i</kbd> Independent · <kbd>a</kbd> Assisted · <kbd>x</kbd> Incorrect
                          · <kbd>u</kbd> Unable · <kbd>s</kbd> Skipped
                        </span>
                        <span>
                          <kbd>Enter</kbd> Next / Assessment
                        </span>
                      </div>
                      <div className="dojo-shortcut-group">
                        <span className="dojo-shortcut-heading">Navigation</span>
                        <span>
                          <kbd>←</kbd> / <kbd>→</kbd> Switch question
                        </span>
                        <span>
                          <kbd>c</kbd> / <kbd>Esc</kbd> Concept drawer
                        </span>
                        <span>
                          <kbd>?</kbd> Toggle shortcuts
                        </span>
                      </div>
                    </div>
                  )}
                </footer>
              </section>
            )}

            {stage === 'assessment' && session && (
              <section className="panel dojo-assessment">
                <span className="eyebrow">REVIEW RESULTS</span>
                <h2>All {itemCount} results recorded</h2>
                <OutcomeSummary session={session} />
                {session.summary?.refreshed_prerequisites &&
                  session.summary.refreshed_prerequisites.length > 0 && (
                    <ImplicitPrereqBanner
                      refreshed={session.summary.refreshed_prerequisites}
                      compact
                    />
                  )}

                <h3>How well do you understand this material?</h3>
                <p className="muted">
                  Suggested assessment: <strong>{recommendAssessment(session)}</strong> based on
                  this session’s independent results. Override if your broader understanding
                  differs.
                </p>
                <p className="muted">
                  Your assessment determines when the module is due again; per-item and per-concept
                  FSRS schedules update automatically.
                </p>

                <div className="assessment-options">
                  {ASSESSMENTS.map((label, idx) => (
                    <button
                      key={label}
                      aria-pressed={outcome === label}
                      className={`choice ${outcome === label ? 'selected-choice' : ''}`}
                      disabled={
                        busy ||
                        (label === 'Reviewed' &&
                          session.items.every((item) => item.result === 'Skipped'))
                      }
                      onClick={() => setOutcome(label)}
                    >
                      <strong>{label}</strong>
                      <small>
                        {
                          [
                            'Comfortable with the material · review in 7 days',
                            'Some gaps remain · review in 2 days',
                            'Revisit the foundations · review tomorrow',
                          ][idx]
                        }
                      </small>
                    </button>
                  ))}
                </div>

                <label>
                  Notes (optional)
                  <textarea
                    rows={3}
                    value={reviewNotes}
                    onChange={(e) => setReviewNotes(e.target.value)}
                  />
                </label>

                <div className="action-row">
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => setStage('questions')}
                  >
                    ← Revisit questions
                  </button>
                  <button
                    disabled={busy || !outcome}
                    onClick={() => runAction(finishSession)}
                  >
                    Save assessment & finish →
                  </button>
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => runAction(pauseSession)}
                  >
                    Save & exit for now
                  </button>
                </div>
              </section>
            )}

            {stage === 'complete' && session && (() => {
              const independentCount = session.items.filter(
                (item) => item.result === 'Independent',
              ).length;
              const refreshedList = session.summary?.refreshed_prerequisites || [];
              const isEndedEarly = session.outcome === 'Ended early';
              const nextReviewDate =
                moduleDetail?.due ||
                session.summary?.next_reviews?.[0]?.next_review?.slice(0, 10) ||
                null;
              return (
                <section className="panel dojo-complete">
                  <div className="dojo-complete-hero">
                    <div
                      className={`dojo-complete-badge${isEndedEarly ? ' is-paused' : ''}`}
                      aria-hidden="true"
                    >
                      {isEndedEarly ? '⏸' : '✓'}
                    </div>
                    <div className="dojo-complete-hero-copy">
                      <span className="eyebrow">SESSION SAVED</span>
                      <h2>
                        {isEndedEarly ? 'Review ended early' : 'Review complete!'}
                      </h2>
                      <p className="dojo-complete-lead">
                        {isEndedEarly
                          ? `Progress saved (${recordedCount} of ${itemCount} recorded) so you can pick up right where you left off.`
                          : independentCount === itemCount && itemCount > 0
                            ? `Strong work — you solved all ${itemCount} problem${itemCount === 1 ? '' : 's'} independently.`
                            : `You solved ${independentCount} of ${itemCount} independently (${session.outcome}). Every recorded attempt sharpened your review schedule.`}
                      </p>
                    </div>
                  </div>

                  {session.summary?.verification && session.summary.verification.passed !== null && (
                    <div
                      role="status"
                      className={`dojo-verify-banner ${
                        session.summary.verification.passed ? 'verify-passed' : 'verify-failed'
                      }`}
                    >
                      <div>
                        <strong>
                          {session.summary.verification.passed
                            ? 'Review task verified & closed!'
                            : 'Still needs work — review task remains open'}
                        </strong>
                        <p className="muted">
                          {session.summary.verification.passed
                            ? 'Linked Error Bank entry remediated and concept decay flag cleared where eligible.'
                            : session.summary.verification.reason}
                        </p>
                      </div>
                      {!session.summary.verification.passed &&
                        onJumpToGuide &&
                        session.summary.verification.guide_section_id && (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() =>
                              onJumpToGuide(
                                session.summary!.verification!.module_id,
                                session.summary!.verification!.guide_section_id!,
                              )
                            }
                          >
                            Open Guide Section →
                          </button>
                        )}
                    </div>
                  )}

                  <div className="dojo-complete-highlights">
                    <div className="dojo-highlight-card">
                      <small>Mastery takeaway</small>
                      <strong>
                        {session.outcome} · {recordedCount} of {itemCount} results recorded
                      </strong>
                      {isAssessed(session) && moduleDetail && (
                        <span className="muted">
                          Current module status: {moduleDetail.status} · Next scheduled review:{' '}
                          {nextReviewDate || 'Not scheduled'}
                        </span>
                      )}
                    </div>
                    {refreshedList.length > 0 && (
                      <div className="dojo-highlight-card dojo-highlight-prereq">
                        <small>Foundations refreshed</small>
                        <strong>
                          +{refreshedList.length} upstream prerequisite
                          {refreshedList.length === 1 ? '' : 's'} boosted
                        </strong>
                        <span className="muted">
                          {refreshedList
                            .slice(0, 3)
                            .map((r) => r.title)
                            .join(', ')}
                          {refreshedList.length > 3 ? ` +${refreshedList.length - 3} more` : ''}
                        </span>
                      </div>
                    )}
                  </div>

                  <OutcomeSummary session={session} />

                  <div className="dojo-complete-next-box">
                    <div className="dojo-complete-next-head">
                      <h3>What would you like to do next?</h3>
                      <span className="muted">
                        Your review intervals and concept mastery have been updated.
                      </span>
                    </div>
                    <div className="dojo-next-actions">
                      {nextModule && !isInterleavedSession ? (
                        <button
                          className="dojo-primary-next-cta"
                          disabled={busy}
                          onClick={() => {
                            setQuota(2);
                            setStrategy('Smart');
                            openModule(nextModule.id);
                          }}
                        >
                          <strong>
                            {nextModule.active_session !== null
                              ? 'Resume next review'
                              : 'Next review'}{' '}
                            →
                          </strong>
                          <small>
                            {nextModule.name} ·{' '}
                            {nextModule.active_session !== null
                              ? 'In progress'
                              : isModuleDue(nextModule)
                                ? 'Due for review'
                                : 'Not reviewed'}
                          </small>
                        </button>
                      ) : (
                        <button
                          className="dojo-primary-next-cta"
                          disabled={busy}
                          onClick={exitReview}
                        >
                          Exit to Dojo overview
                        </button>
                      )}

                      <div className="dojo-secondary-next-actions">
                        {nextModule && !isInterleavedSession && (
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={exitReview}
                          >
                            Exit to Dojo overview
                          </button>
                        )}
                        {!isInterleavedSession && (
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() => setStage('setup')}
                          >
                            Practice this module again
                          </button>
                        )}
                        <button className="secondary" onClick={() => setStage('questions')}>
                          Revisit this session
                        </button>
                      </div>
                    </div>
                  </div>

                  <SessionAnalyticsSummary session={session} />

                  {moduleDetail && (
                    <CoverageDetails
                      module={moduleDetail}
                      busy={busy}
                      onHistory={(id) =>
                        runAction(async () => installSession(await api<Session>(`/sessions/${id}`)))
                      }
                    />
                  )}
                </section>
              );
            })()}
          </>
        )
      ) : (
        <>
          <div className="action-row dojo-subtabs" role="tablist" aria-label="Practice Dojo views">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'today'}
              className={`choice ${activeTab === 'today' ? 'selected-choice' : ''}`}
              onClick={() => setActiveTab('today')}
            >
              Today
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'by-module'}
              className={`choice ${activeTab === 'by-module' ? 'selected-choice' : ''}`}
              onClick={() => setActiveTab('by-module')}
            >
              By Module{totalOpenReviewTasks > 0 ? ` (${totalOpenReviewTasks})` : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'error-bank'}
              className={`choice ${activeTab === 'error-bank' ? 'selected-choice' : ''}`}
              onClick={() => setActiveTab('error-bank')}
            >
              Error Bank{openP0Count > 0 ? ` (${openP0Count} P0)` : openErrors.length ? ` (${openErrors.length})` : ''}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'concepts'}
              className={`choice ${activeTab === 'concepts' ? 'selected-choice' : ''}`}
              onClick={() => setActiveTab('concepts')}
            >
              Concepts{decayedCount > 0 ? ` (${decayedCount} decayed)` : ''}
            </button>
          </div>

          {activeTab === 'error-bank' ? (
            <ErrorBank
              courseId={courseId}
              modules={summaries}
              concepts={courseConcepts}
              revision={dataRevision + modulesRevision}
              onChanged={() => {
                void refreshCourseOverview();
                onDataChanged?.();
              }}
              onJumpToGuide={onJumpToGuide}
              onLaunchTargetedDrill={(mid, cid) =>
                void runAction(() => startTargetedConceptDrill(mid, cid))
              }
            />
          ) : activeTab === 'concepts' ? (
            <>
              <ConceptMastery
                courseId={courseId}
                modules={summaries}
                revision={dataRevision + modulesRevision}
                focusConcept={focusConcept}
                onChanged={() => {
                  void refreshCourseOverview();
                  onDataChanged?.();
                }}
                onJumpToGuide={onJumpToGuide}
                onLaunchTargetedDrill={(mid, cid) =>
                  void runAction(() => startTargetedConceptDrill(mid, cid))
                }
              />

              <details className="panel dojo-history">
                <summary>Semester review history</summary>
                {reviewDates.length ? (
                  <div className="matrix-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Module</th>
                          {reviewDates.map((day) => (
                            <th key={day}>{day.slice(5)}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {summaries.map((mod) => (
                          <tr key={mod.id}>
                            <th>{mod.name}</th>
                            {reviewDates.map((day) => {
                              const daySessions = mod.history.filter(
                                (s) => isAssessed(s) && reviewDate(s) === day,
                              );
                              const latest = daySessions[0];
                              return (
                                <td key={day}>
                                  <span
                                    title={
                                      daySessions.map((s) => s.outcome).join(', ') || 'No session'
                                    }
                                    className={`matrix-cell ${latest ? statusClass(latest.outcome!) : 'empty'}`}
                                  >
                                    {latest ? (latest.outcome === 'Reviewed' ? '✓' : '↻') : '–'}
                                  </span>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="muted">Completed reviews will appear here.</p>
                )}
                <p className="muted">
                  ✓ Reviewed · ↻ More review or relearning · – No completed session. Latest outcome
                  per completion date (UTC); legacy sessions use creation date.
                </p>
              </details>
            </>
          ) : activeTab === 'by-module' ? (
            <section className="panel dojo-by-module" aria-label="Practice by module">
              <div className="action-row" role="group" aria-label="Module status filter">
                {['All', 'Due', 'Reviewed', 'Not reviewed', 'In progress'].map((filterName) => (
                  <button
                    key={filterName}
                    type="button"
                    className={`choice ${filter === filterName ? 'selected-choice' : ''}`}
                    onClick={() => setFilter(filterName)}
                  >
                    {filterName}
                  </button>
                ))}
              </div>

              {loading ? (
                <p className="muted">Loading modules…</p>
              ) : !filteredModules.length ? (
                <p className="muted">No modules match this filter.</p>
              ) : (
                <div className="dojo-module-list">
                  {filteredModules.map((mod) => {
                    const dueCount = Math.max(mod.questions_due || 0, mod.fsrs_due_count || 0);
                    const openTasks = mod.open_review_task_count || 0;
                    const openP0Tasks = mod.open_p0_review_task_count || 0;
                    return (
                      <article className="dojo-module-row" key={mod.id}>
                        <div className="dojo-module-row-info">
                          <div className="dojo-module-row-title">
                            <strong>{mod.name}</strong>
                            <span className={`pill ${gatePillClass(mod.dojo_gate_status)}`}>
                              {gatePillLabel(mod.dojo_gate_status)}
                            </span>
                            {mod.status !== 'Not reviewed' && (
                              <span className={`pill ${statusClass(mod.status)}`}>
                                {mod.status}
                              </span>
                            )}
                            {mod.active_session !== null && (
                              <span className="pill">In progress</span>
                            )}
                            {openTasks > 0 && (
                              <span
                                className={`pill ${openP0Tasks > 0 ? 'danger-pill' : 'caution'}`}
                              >
                                {openP0Tasks > 0
                                  ? `${openP0Tasks} P0`
                                  : `${openTasks} review`}
                              </span>
                            )}
                          </div>
                          <small className="muted">
                            {dueCount > 0 ? `${dueCount} due · ` : ''}
                            {mod.question_count} item{mod.question_count === 1 ? '' : 's'}
                            {mod.due ? ` · Next review ${mod.due}` : ''}
                          </small>
                        </div>
                        <button type="button" onClick={() => openModule(mod.id)}>
                          {mod.active_session !== null ? 'Resume →' : 'Practice →'}
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          ) : (
            <div className="dojo-today-view">
              {(activeInterleaved || activeModuleWithSession) && (
                <section className="panel dojo-resume-banner" aria-label="Resume active session">
                  <div>
                    <span className="eyebrow">IN PROGRESS</span>
                    <h3>
                      {activeInterleaved
                        ? `Active interleaved session · ${activeInterleaved.items.filter((i) => i.result === 'Pending').length} of ${activeInterleaved.items.length} remaining`
                        : `Active review · ${activeModuleWithSession!.name}`}
                    </h3>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (activeInterleaved) {
                        setInterleavedExited(false);
                        installSession(activeInterleaved);
                      } else if (activeModuleWithSession) {
                        openModule(activeModuleWithSession.id);
                      }
                    }}
                  >
                    Resume Active Session →
                  </button>
                </section>
              )}

              <section className="panel dojo-today-hero" aria-label="Today's Session">
                <div className="question-meta">
                  <span className="eyebrow">TODAY'S SESSION</span>
                  {nextNearExam && (
                    <span className="pill caution">
                      Exam priority: {nextNearExam.title} ·{' '}
                      {formatExamCountdown(nextNearExam.daysRemaining)}
                    </span>
                  )}
                </div>
                <h2>Today's Session</h2>
                <p className="dojo-today-summary">{todaySummaryLine}</p>

                <div className="dojo-today-controls">
                  <div className="dojo-inline-toggle" role="group" aria-label="Practice mode">
                    <button
                      type="button"
                      aria-pressed={dojoMode === 'cold_start_sparring'}
                      className={`choice ${
                        dojoMode === 'cold_start_sparring' ? 'selected-choice' : ''
                      }`}
                      disabled={busy}
                      onClick={() => setDojoMode('cold_start_sparring')}
                    >
                      Cold-Start Sparring
                    </button>
                    <button
                      type="button"
                      aria-pressed={dojoMode === 'original_bank'}
                      className={`choice ${
                        dojoMode === 'original_bank' ? 'selected-choice' : ''
                      }`}
                      disabled={busy}
                      onClick={() => setDojoMode('original_bank')}
                    >
                      Original HW/Quiz Bank
                    </button>
                  </div>

                  <div className="dojo-inline-toggle" role="group" aria-label="Session length">
                    {(
                      [
                        ['quick5', 'Quick 5'],
                        ['deep8', 'Deep 8'],
                        ['exam', 'Exam'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={todayPreset === key && todayCustomQuota === null}
                        className={`choice ${
                          todayPreset === key && todayCustomQuota === null ? 'selected-choice' : ''
                        }`}
                        disabled={busy}
                        onClick={() => {
                          setTodayPreset(key);
                          setTodayCustomQuota(null);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="dojo-today-cta">
                  <button
                    type="button"
                    className="dojo-start-today-btn"
                    disabled={busy || !totalEligibleForToday || effectiveTodayQuota < 1}
                    onClick={() => runAction(startTodaySession)}
                  >
                    Start Today's Session →
                  </button>
                </div>

                <details className="dojo-customize">
                  <summary>Customize session ▾</summary>
                  <div className="dojo-customize-body">
                    {modulesWithContent.length > 0 && (
                      <div className="dojo-customize-group">
                        <small className="muted">Modules (blank = all)</small>
                        <div className="dojo-chip-wrap">
                          {modulesWithContent.map((mod) => (
                            <label className="tutor-consent" key={mod.id}>
                              <input
                                type="checkbox"
                                checked={interleavedModules.includes(mod.id)}
                                onChange={(e) =>
                                  setInterleavedModules((prev) =>
                                    e.target.checked
                                      ? [...prev, mod.id]
                                      : prev.filter((id) => id !== mod.id),
                                  )
                                }
                              />
                              {mod.name}
                            </label>
                          ))}
                        </div>
                      </div>
                    )}

                    {courseConcepts.length > 0 && (
                      <div className="dojo-customize-group">
                        <small className="muted">Concepts (optional)</small>
                        <div className="dojo-chip-wrap">
                          {courseConcepts.map((cn) => (
                            <label className="tutor-consent" key={cn.id}>
                              <input
                                type="checkbox"
                                checked={todayConceptIds.includes(cn.id)}
                                onChange={(e) =>
                                  setTodayConceptIds((prev) =>
                                    e.target.checked
                                      ? [...prev, cn.id]
                                      : prev.filter((id) => id !== cn.id),
                                  )
                                }
                              />
                              {cn.title}
                            </label>
                          ))}
                        </div>
                      </div>
                    )}

                    {dojoMode === 'cold_start_sparring' && (
                      <div className="dojo-customize-group">
                        <small className="muted">Drill tiers &amp; scaffolding</small>
                        <div className="action-row">
                          {(['recall', 'apply', 'derive', 'debug'] as DrillTier[]).map((tier) => (
                            <button
                              key={tier}
                              type="button"
                              title={DRILL_TIER_TOOLTIPS[tier]}
                              aria-label={`${tier}: ${DRILL_TIER_TOOLTIPS[tier]}`}
                              aria-pressed={todayTiers.includes(tier)}
                              className={`choice ${
                                todayTiers.includes(tier) ? 'selected-choice' : ''
                              }`}
                              onClick={() =>
                                setTodayTiers((prev) =>
                                  prev.includes(tier)
                                    ? prev.filter((t) => t !== tier)
                                    : [...prev, tier],
                                )
                              }
                            >
                              {tier}
                            </button>
                          ))}
                          <label className="tutor-consent">
                            <input
                              type="checkbox"
                              checked={todayScaffolding === 'stripped'}
                              onChange={(e) =>
                                setTodayScaffolding(e.target.checked ? 'stripped' : 'all')
                              }
                            />
                            Stripped only
                          </label>
                        </div>
                      </div>
                    )}

                    <div className="action-row">
                      <label>
                        Items{' '}
                        <input
                          aria-label="Custom session question count"
                          type="number"
                          min={1}
                          max={30}
                          value={effectiveTodayQuota}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setTodayCustomQuota(val > 0 ? val : null);
                          }}
                        />
                      </label>
                      <label className="tutor-consent">
                        <input
                          type="checkbox"
                          checked={todayPreset === 'exam' ? true : hideModuleCues}
                          disabled={todayPreset === 'exam'}
                          onChange={(e) => setHideModuleCues(e.target.checked)}
                        />
                        Hide module &amp; topic cues until reveal
                      </label>
                    </div>
                  </div>
                </details>
              </section>
            </div>
          )}
        </>
      )}
      <ConceptReviewDrawer
        open={conceptDrawerOpen && stage === 'questions' && Boolean(session && currentItem)}
        loading={conceptReviewLoading}
        error={conceptReviewError}
        payload={conceptReviewData}
        onClose={() => setConceptDrawerOpen(false)}
        onSelectConcept={(cid) => void openConceptReview(cid)}
        onOpenInLearn={onJumpToGuide}
      />
    </main>
  );
}
