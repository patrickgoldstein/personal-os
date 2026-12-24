import React, { useEffect, useState } from 'react';
import { api, ConfirmDeleteButton, formatExamCountdown } from './academicShared';
import type { Course, CourseReviewTask, Named, UpcomingExamPacing } from './academicShared';
import { formatErrorTag } from './ErrorBank';
import type { TutorRemediation } from './Tutor';

export type CommandCenterData = {
  current_courses: Named[];
  generated_at: string;
  upcoming_exams?: UpcomingExamPacing[];
  review_tasks?: {
    open_count: number;
    open_p0_count: number;
    verified_count: number;
    items: CourseReviewTask[];
  };
  fix_in_course?: {
    open_count: number;
    open_p0_count: number;
    tasks: CourseReviewTask[];
  };
  test_in_dojo?: {
    due_items_count: number;
    overdue_items_count: number;
    due_concepts_count: number;
    overdue_concepts_count: number;
    artifacts_ready_count: number;
    artifacts_ready_modules: {
      course_id: number;
      course_name: string;
      module_id: number;
      module_name: string;
      question_count: number;
      concepts_total: number;
      concepts_at_mastery_4: number;
      first_section_id: number | null;
    }[];
  };
  error_bank: {
    p0_open_count: number;
    total_open_count: number;
    items: {
      id: number;
      course_id: number;
      course_name: string;
      module_id: number | null;
      module_name: string | null;
      concept_id: number | null;
      concept_title: string | null;
      concept_slug: string | null;
      guide_section_id: number | null;
      guide_section_name: string | null;
      question_id: number | null;
      question_label: string | null;
      severity: 'P0' | 'P1' | 'P2';
      error_tag: string;
      calibration_verdict: string;
      summary: string;
      status: string;
      created: string;
    }[];
  };
  fsrs_reviews: {
    due_items_count: number;
    overdue_items_count: number;
    due_concepts_count: number;
    overdue_concepts_count: number;
    top_due_concepts: {
      concept_id: number;
      slug: string;
      title: string;
      course_id: number;
      course_name: string;
      module_id: number | null;
      module_name: string | null;
      guide_section_id: number | null;
      guide_section_name: string | null;
      mastery_score: number;
      retrievability: number;
      next_review: string | null;
      decay_flag: boolean;
      is_overdue: boolean;
    }[];
    top_due_items: {
      question_id: number;
      label: string;
      group_name: string;
      course_id: number;
      course_name: string;
      module_id: number;
      module_name: string;
      concept_id: number | null;
      concept_title: string | null;
      next_review: string | null;
      retrievability: number;
      decay_flag: boolean;
      is_overdue: boolean;
    }[];
    micro_spar_target: {
      course_id: number;
      course_name: string;
      module_ids: number[];
      recommended_quota: number;
      due_count: number;
      p0_count: number;
      reason: string;
    } | null;
  };
  dojo_gate_pipeline: {
    counts: {
      draft: number;
      artifacts_ready: number;
      dojo_verified: number;
      total: number;
    };
    modules: {
      course_id: number;
      course_name: string;
      module_id: number;
      module_name: string;
      review_status: string;
      due: string | null;
      gate_status: 'draft' | 'artifacts_ready' | 'dojo_verified';
      concepts_total: number;
      concepts_at_mastery_4: number;
      stripped_drill_passed: boolean;
      stripped_passed_count: number;
      open_p0_count: number;
      decayed_count: number;
      open_review_task_count?: number;
      open_p0_review_task_count?: number;
      blocking_reasons: string[];
      question_count: number;
      first_section_id: number | null;
    }[];
  };
  calibration_health: {
    total_calibrated_attempts: number;
    calibration_accuracy_pct: number | null;
    overconfidence_rate_pct: number | null;
    high_confidence_miss_count: number;
    verdict_counts: {
      calibrated_mastery: number;
      high_confidence_miss: number;
      calibrated_gap: number;
      underconfident_pass: number;
    };
    active_decay_flag_count: number;
    concepts_total: number;
    concepts_mastered: number;
    recent_session_trend: {
      session_id: number;
      date: string;
      course_name: string;
      attempts: number;
      calibration_accuracy_pct: number;
      high_confidence_miss_count: number;
    }[];
  };
  maintenance_and_cost: {
    wamt_minutes_7d: number;
    wamt_seconds_7d: number;
    sessions_7d: number;
    attempts_7d: number;
    daily_minutes_7d: { date: string; minutes: number }[];
    month: string;
    monthly_ai_spend_usd: number;
    monthly_budget_usd: number;
    monthly_requests: number;
    monthly_unpriced: number;
    total_ai_spend_usd: number;
    total_ai_unpriced: number;
    dojo_verified_modules: number;
    completed_modules: number;
    avg_cost_per_verified_module_usd: number | null;
    avg_cost_per_completed_module_usd: number | null;
  };
  resume:
    | {
        kind: 'active_session';
        session_id: number;
        course_id: number;
        course_name: string;
        module_id: number | null;
        module_name: string;
        dojo_mode: 'original_bank' | 'cold_start_sparring';
        is_interleaved: boolean;
        total_items: number;
        pending_items: number;
        created: string;
      }
    | {
        kind: 'module';
        course_id: number;
        course_name: string;
        module_id: number;
        module_name: string;
        first_section_id: number | null;
        review_status: string;
      }
    | null;
};

export type CommandCenterProps = {
  visible: boolean;
  revision: number;
  onOpenCourses: () => void;
  onJumpToModule: (courseId: number, moduleId: number, sectionId?: number | null) => void;
  onOpenGuideSection: (
    courseId: number,
    moduleId: number,
    sectionId: number,
    remediation?: Omit<TutorRemediation, 'sequence'> | null,
  ) => void;
  onLaunchDojoSession: (
    courseId: number,
    sessionId: number,
    moduleId?: number | null,
  ) => void;
  onOpenDojoModule: (courseId: number, moduleId: number) => void;
};

function formatUsd(val: number | null | undefined): string {
  if (val == null) return '—';
  if (val > 0 && val < 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(2)}`;
}

function gateLabel(status: 'draft' | 'artifacts_ready' | 'dojo_verified'): string {
  if (status === 'dojo_verified') return 'Mastered';
  if (status === 'artifacts_ready') return 'Ready to Test';
  return 'In Progress';
}

function gatePillClass(status: 'draft' | 'artifacts_ready' | 'dojo_verified'): string {
  if (status === 'dojo_verified') return 'good';
  if (status === 'artifacts_ready') return 'caution';
  return 'neutral';
}

function severityLabel(severity: 'P0' | 'P1' | 'P2'): string {
  if (severity === 'P0') return 'Urgent';
  if (severity === 'P1') return 'Review';
  return 'Note';
}

function severityTitle(severity: 'P0' | 'P1' | 'P2'): string {
  if (severity === 'P0') return 'Missed while feeling confident — worth reviewing first';
  if (severity === 'P1') return 'Recommended to review in your guide';
  return 'Study note to keep in mind';
}

function resumeModeLabel(
  isInterleaved: boolean,
  dojoMode: 'original_bank' | 'cold_start_sparring',
): string {
  if (isInterleaved) return 'Mixed practice session';
  if (dojoMode === 'cold_start_sparring') return 'Adaptive practice';
  return 'HW & Quiz practice';
}

export default function CommandCenter({
  visible,
  revision,
  onOpenCourses,
  onJumpToModule,
  onOpenGuideSection,
  onLaunchDojoSession,
  onOpenDojoModule,
}: CommandCenterProps) {
  const [data, setData] = useState<CommandCenterData | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState('');

  // Add / Edit Exam modal state
  const [examModalOpen, setExamModalOpen] = useState(false);
  const [editingExamId, setEditingExamId] = useState<number | null>(null);
  const [allCourses, setAllCourses] = useState<Named[]>([]);
  const [examCourseId, setExamCourseId] = useState<number>(0);
  const [examCourseModules, setExamCourseModules] = useState<Named[]>([]);
  const [examTitle, setExamTitle] = useState('');
  const [examDate, setExamDate] = useState('');
  const [examModuleIds, setExamModuleIds] = useState<number[]>([]);
  const [examFormError, setExamFormError] = useState('');

  function defaultExamDateIso(): string {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 14);
    return d.toISOString().slice(0, 10);
  }

  async function openExamModal(existing?: UpcomingExamPacing) {
    setExamFormError('');
    setExamModalOpen(true);
    try {
      const courseList = (await api<Course[]>('/courses')).filter((c) => c.status === 'current');
      setAllCourses(courseList);
      const targetCourseId = existing ? existing.course_id : courseList[0]?.id || 0;
      setEditingExamId(existing ? existing.id : null);
      setExamCourseId(targetCourseId);
      setExamTitle(existing ? existing.title : '');
      setExamDate(existing ? existing.exam_date : defaultExamDateIso());
      setExamModuleIds(existing ? [...existing.module_ids] : []);
      if (targetCourseId) {
        const mods = await api<Named[]>(`/courses/${targetCourseId}/modules`);
        setExamCourseModules(mods);
      } else {
        setExamCourseModules([]);
      }
    } catch (err) {
      setExamFormError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleExamCourseChange(nextCid: number) {
    setExamCourseId(nextCid);
    setExamModuleIds([]);
    if (!nextCid) {
      setExamCourseModules([]);
      return;
    }
    try {
      setExamCourseModules(await api<Named[]>(`/courses/${nextCid}/modules`));
    } catch (err) {
      setExamFormError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveExamForm(e: React.FormEvent) {
    e.preventDefault();
    if (!examCourseId) {
      setExamFormError('Choose a course first.');
      return;
    }
    setActionBusy(true);
    setExamFormError('');
    try {
      if (editingExamId !== null) {
        await api(`/exams/${editingExamId}`, 'PATCH', {
          title: examTitle.trim(),
          exam_date: examDate,
          module_ids: examModuleIds,
        });
      } else {
        await api(`/courses/${examCourseId}/exams`, 'POST', {
          title: examTitle.trim(),
          exam_date: examDate,
          module_ids: examModuleIds,
        });
      }
      setExamModalOpen(false);
      await loadCommandCenter();
    } catch (err) {
      setExamFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function deleteExam(examId: number) {
    setActionBusy(true);
    setError('');
    try {
      await api(`/exams/${examId}`, 'DELETE');
      await loadCommandCenter();
    } catch (err) {
      setError(String(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function launchExamPractice(exam: UpcomingExamPacing) {
    setActionBusy(true);
    setError('');
    try {
      const targetQuota = Math.min(
        8,
        Math.max(1, exam.recommended_daily_items || 5, Math.min(5, exam.total_questions_in_scope || 5)),
      );
      const created = await api<{ id: number }>(
        `/courses/${exam.course_id}/dojo/interleaved-sessions`,
        'POST',
        {
          module_ids: exam.scoped_module_ids,
          quota: targetQuota,
          mode: 'cold_start_sparring',
          hide_module_cues: true,
          replace_active: true,
        },
      );
      onLaunchDojoSession(exam.course_id, created.id, null);
    } catch (err) {
      setError(String(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function loadCommandCenter() {
    setLoading(true);
    setError('');
    try {
      setData(await api<CommandCenterData>('/dashboard/command-center'));
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (visible) {
      void loadCommandCenter();
    }
  }, [visible, revision]);

  async function startDailyMicroSpar() {
    const target = data?.fsrs_reviews.micro_spar_target;
    if (!target) return;
    setActionBusy(true);
    setError('');
    try {
      const created = await api<{ id: number }>(
        `/courses/${target.course_id}/dojo/interleaved-sessions`,
        'POST',
        {
          module_ids: target.module_ids,
          quota: target.recommended_quota,
          mode: 'cold_start_sparring',
          hide_module_cues: true,
          replace_active: true,
        },
      );
      onLaunchDojoSession(target.course_id, created.id, null);
    } catch (err) {
      setError(String(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function startReviewTaskVerify(task: CourseReviewTask) {
    setActionBusy(true);
    setError('');
    try {
      const created = await api<{ id: number; course_id: number; module_id: number }>(
        `/review-tasks/${task.id}/start-verify`,
        'POST',
      );
      onLaunchDojoSession(created.course_id, created.id, created.module_id);
    } catch (err) {
      setError(String(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function drillConcept(courseId: number, moduleId: number | null, conceptId: number | null) {
    if (!moduleId) {
      onOpenCourses();
      return;
    }
    setActionBusy(true);
    setError('');
    try {
      const created = await api<{ id: number }>(`/modules/${moduleId}/sessions`, 'POST', {
        quota: 4,
        replace_active: true,
        strategy: 'Targeted',
        mode: 'cold_start_sparring',
        concept_ids: conceptId ? [conceptId] : [],
      });
      onLaunchDojoSession(courseId, created.id, moduleId);
    } catch {
      // Fallback: open module in Dojo if concept has no matching drills yet
      onOpenDojoModule(courseId, moduleId);
    } finally {
      setActionBusy(false);
    }
  }

  const cal = data?.calibration_health;
  const maint = data?.maintenance_and_cost;
  const fsrsInfo = data?.fsrs_reviews;
  const errBank = data?.error_bank;
  const pipeline = data?.dojo_gate_pipeline;
  const upcomingExams = data?.upcoming_exams || [];
  const fixTasks = data?.fix_in_course?.tasks || data?.review_tasks?.items || [];
  const artifactsReadyMods = data?.test_in_dojo?.artifacts_ready_modules || [];
  const linkedErrorIds = new Set(
    fixTasks.map((t) => t.error_bank_entry_id).filter((id): id is number => id != null),
  );
  const standaloneErrors = (errBank?.items || []).filter((e) => !linkedErrorIds.has(e.id));

  return (
    <div className="command-center" aria-label="Today's Study Plan">
      <div className="cc-header-row">
        <div>
          <span className="eyebrow">PERSONAL OS / TODAY</span>
          <h1>Today&apos;s Study Plan</h1>
          <p className="muted">
            What to review, what to practice, and how your courses are progressing.
          </p>
        </div>
        <div className="action-row">
          {fsrsInfo?.micro_spar_target && (
            <button
              type="button"
              disabled={actionBusy}
              title={`Suggested focus: ${fsrsInfo.micro_spar_target.reason}`}
              onClick={() => void startDailyMicroSpar()}
            >
              ◎ Start Quick Practice ({fsrsInfo.micro_spar_target.recommended_quota})
            </button>
          )}
          <button type="button" className="secondary" onClick={onOpenCourses}>
            Open Courses →
          </button>
          <button
            type="button"
            className="reader-quiet"
            disabled={loading}
            onClick={() => void loadCommandCenter()}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}

      {!data && loading && <section className="panel">Loading your study plan…</section>}

      {data && (
        <>
          {/* Resume Card */}
          <section className="panel cc-resume-card" aria-label="Resume learning">
            {data.resume?.kind === 'active_session' ? (
              <div className="cc-resume-inner">
                <div>
                  <span className="eyebrow">ACTIVE PRACTICE SESSION</span>
                  <h2>
                    {data.resume.course_name} · {data.resume.module_name}
                  </h2>
                  <p className="muted">
                    {resumeModeLabel(data.resume.is_interleaved, data.resume.dojo_mode)} ·{' '}
                    {data.resume.pending_items} of {data.resume.total_items}{' '}
                    {data.resume.total_items === 1 ? 'question' : 'questions'} left
                  </p>
                </div>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() =>
                    data.resume?.kind === 'active_session' &&
                    onLaunchDojoSession(
                      data.resume.course_id,
                      data.resume.session_id,
                      data.resume.module_id,
                    )
                  }
                >
                  Resume Practice →
                </button>
              </div>
            ) : data.resume?.kind === 'module' ? (
              <div className="cc-resume-inner">
                <div>
                  <span className="eyebrow">CONTINUE STUDYING</span>
                  <h2>
                    {data.resume.course_name} · {data.resume.module_name}
                  </h2>
                  <p className="muted">
                    Status: {data.resume.review_status}
                    {fsrsInfo?.micro_spar_target
                      ? ` · Suggested focus: ${fsrsInfo.micro_spar_target.reason}`
                      : ''}
                  </p>
                </div>
                <div className="action-row">
                  <button
                    type="button"
                    onClick={() =>
                      data.resume?.kind === 'module' &&
                      onJumpToModule(
                        data.resume.course_id,
                        data.resume.module_id,
                        data.resume.first_section_id,
                      )
                    }
                  >
                    Open Module →
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() =>
                      data.resume?.kind === 'module' &&
                      onOpenDojoModule(data.resume.course_id, data.resume.module_id)
                    }
                  >
                    Practice in Dojo
                  </button>
                </div>
              </div>
            ) : (
              <div className="cc-resume-inner">
                <div>
                  <span className="eyebrow">GET STARTED</span>
                  <h2>{data.current_courses[0]?.name ?? 'No active course'}</h2>
                  <p className="muted">
                    {data.current_courses.length ? 'Add a module in Courses to begin.' :
                      'No active Dojo queue. Start or reopen a course in Courses.'}
                  </p>
                </div>
                <button type="button" onClick={onOpenCourses}>
                  Open Courses →
                </button>
              </div>
            )}
          </section>

          {/* Upcoming Exams & Daily Pacing Strip */}
          <section className="panel cc-exams-strip" aria-label="Upcoming Exams">
            <div className="panel-head-row">
              <div>
                <span className="eyebrow">EXAM COUNTDOWN &amp; PACING</span>
                <h2>Upcoming Exams</h2>
              </div>
              <button
                type="button"
                className="secondary"
                disabled={actionBusy || !data.current_courses.length}
                onClick={() => void openExamModal()}
              >
                + Add Exam Date
              </button>
            </div>

            {upcomingExams.length > 0 ? (
              <div className="cc-exams-list">
                {upcomingExams.map((exam) => (
                  <article key={exam.id} className="cc-exam-card">
                    <div className="cc-exam-card-main">
                      <div className="question-meta">
                        <span className={`pill ${exam.on_track ? 'good' : 'danger-pill'}`}>
                          {exam.on_track ? 'On track' : 'Behind pace'}
                        </span>
                        <span className="pill neutral">{exam.course_name}</span>
                        <span className="pill neutral">{exam.exam_date}</span>
                        {exam.open_p0_in_scope > 0 && (
                          <span className="pill danger-pill">
                            {exam.open_p0_in_scope} urgent{' '}
                            {exam.open_p0_in_scope === 1 ? 'miss' : 'misses'}
                          </span>
                        )}
                      </div>
                      <strong className="cc-exam-headline">
                        {exam.title} · {formatExamCountdown(exam.days_remaining)} ·{' '}
                        {exam.scoped_modules_mastered}/{exam.scoped_modules_total}{' '}
                        {exam.scoped_modules_total === 1 ? 'module' : 'modules'} mastered · ~
                        {exam.recommended_daily_minutes} min/day
                      </strong>
                      <p className="muted cc-exam-submeta">
                        {exam.recommended_daily_items > 0
                          ? `Recommended pace: ${exam.recommended_daily_items} ${exam.recommended_daily_items === 1 ? 'item' : 'items'}/day`
                          : 'All exam modules mastered — light review as needed'}
                        {exam.due_items_in_scope > 0
                          ? ` · ${exam.due_items_in_scope} due now`
                          : ''}
                        {exam.scoped_module_names.length > 0
                          ? ` · Scope: ${
                              exam.module_ids.length === 0
                                ? `All modules (${exam.scoped_module_names.length})`
                                : exam.scoped_module_names.join(', ')
                            }`
                          : ''}
                      </p>
                    </div>
                    <div className="cc-exam-actions">
                      <button
                        type="button"
                        disabled={actionBusy || exam.total_questions_in_scope === 0}
                        title={
                          exam.total_questions_in_scope === 0
                            ? 'Add questions or drills to the exam modules first'
                            : `Launch interleaved practice across ${exam.title} modules`
                        }
                        onClick={() => void launchExamPractice(exam)}
                      >
                        Practice Exam Modules →
                      </button>
                      <button
                        type="button"
                        className="reader-quiet"
                        disabled={actionBusy}
                        onClick={() => void openExamModal(exam)}
                      >
                        Edit
                      </button>
                      <ConfirmDeleteButton
                        label="Delete"
                        itemName={exam.title}
                        disabled={actionBusy}
                        onConfirm={() => deleteExam(exam.id)}
                      />
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="muted cc-exam-empty">
                No upcoming exam dates set yet. Add a midterm or final date to pace your daily
                reviews and cap FSRS intervals before exam day.
              </p>
            )}
          </section>

          {/* Summary KPI Strip */}
          <section className="cc-kpi-grid" aria-label="Key study metrics">
            <article
              className={`cc-kpi-card ${(errBank?.p0_open_count || 0) > 0 ? 'kpi-alert' : ''}`}
              title="Questions you missed while feeling confident, plus any other open mistake notes"
            >
              <span className="cc-kpi-label">Needs Review</span>
              <strong className="cc-kpi-value" data-testid="kpi-p0-count">
                {errBank?.p0_open_count ?? 0}
              </strong>
              <small className="muted">
                {errBank?.p0_open_count ?? 0}{' '}
                {(errBank?.p0_open_count ?? 0) === 1 ? 'confident miss' : 'confident misses'} ·{' '}
                {errBank?.total_open_count ?? 0}{' '}
                {(errBank?.total_open_count ?? 0) === 1 ? 'open note' : 'open notes'}
              </small>
            </article>

            <article
              className="cc-kpi-card"
              title="Questions and topics scheduled for spaced practice today"
            >
              <span className="cc-kpi-label">Due for Practice</span>
              <strong className="cc-kpi-value" data-testid="kpi-fsrs-due">
                {fsrsInfo?.due_items_count ?? 0}
              </strong>
              <small className="muted">
                {fsrsInfo?.overdue_items_count ?? 0} overdue · {fsrsInfo?.due_concepts_count ?? 0}{' '}
                {(fsrsInfo?.due_concepts_count ?? 0) === 1 ? 'topic' : 'topics'} ready
              </small>
            </article>

            <article
              className="cc-kpi-card"
              title="How often your confidence rating before solving matched how you actually did"
            >
              <span className="cc-kpi-label">Confidence Match</span>
              <strong className="cc-kpi-value" data-testid="kpi-calibration">
                {cal?.calibration_accuracy_pct != null ? `${cal.calibration_accuracy_pct}%` : '—'}
              </strong>
              <small className="muted">
                {cal?.overconfidence_rate_pct != null
                  ? `how often confidence matches results · ${cal.overconfidence_rate_pct}% overconfident`
                  : 'rate your confidence in Dojo to track this'}
              </small>
            </article>

            <article
              className="cc-kpi-card"
              title="Active time spent practicing across your courses in the last 7 days"
            >
              <span className="cc-kpi-label">Practice This Week</span>
              <strong className="cc-kpi-value" data-testid="kpi-wamt">
                {maint ? `${maint.wamt_minutes_7d.toFixed(1)} min` : '0.0 min'}
              </strong>
              <small className="muted">
                {maint ? maint.wamt_minutes_7d.toFixed(1) : '0.0'} min active ·{' '}
                {maint?.sessions_7d ?? 0}{' '}
                {(maint?.sessions_7d ?? 0) === 1 ? 'session' : 'sessions'}
              </small>
            </article>
          </section>

          {/* Main 2-column grid: Review in Your Courses + Ready to Practice */}
          <div className="cc-two-col">
            <section className="panel cc-section" aria-label="Review in Your Courses">
              <div className="panel-head-row">
                <div>
                  <span className="eyebrow">FROM RECENT PRACTICE</span>
                  <h2>Review in Your Courses</h2>
                  <p className="muted">
                    Topics to revisit in your study guide based on recent misses, then re-test to
                    clear.
                  </p>
                </div>
                <span
                  className={`pill ${
                    (data.review_tasks?.open_p0_count || errBank?.p0_open_count || 0) > 0
                      ? 'danger-pill'
                      : fixTasks.length > 0
                        ? 'caution'
                        : 'good'
                  }`}
                >
                  {fixTasks.length === 0
                    ? 'All caught up'
                    : `${fixTasks.length} ${fixTasks.length === 1 ? 'item' : 'items'} to review`}
                </span>
              </div>
              {fixTasks.length > 0 || standaloneErrors.length > 0 ? (
                <div className="cc-list">
                  {fixTasks.slice(0, 6).map((task) => (
                    <article
                      key={`rt-${task.id}`}
                      className={`cc-list-card ${task.severity === 'P0' ? 'cc-p0-card' : ''}`}
                    >
                      <div className="question-meta">
                        <span
                          className={`pill ${
                            task.severity === 'P0'
                              ? 'danger-pill'
                              : task.severity === 'P1'
                                ? 'caution'
                                : 'neutral'
                          }`}
                          title={severityTitle(task.severity)}
                        >
                          {severityLabel(task.severity)}
                        </span>
                        <span className="pill neutral">{formatErrorTag(task.error_tag)}</span>
                        {task.guide_section_name && (
                          <span className="pill neutral">§ {task.guide_section_name}</span>
                        )}
                      </div>
                      <strong className="cc-item-title">
                        {task.course_name}
                        {task.module_name ? ` · ${task.module_name}` : ''}
                        {task.concept_title ? ` · ${task.concept_title}` : ''}
                      </strong>
                      <p className="cc-item-summary">{task.reason}</p>
                      {task.prerequisite_concept_title && (
                        <small className="muted">
                          Helpful background topic:{' '}
                          <strong>{task.prerequisite_concept_title}</strong>
                        </small>
                      )}
                      <div className="action-row">
                        {task.guide_section_id && (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() =>
                              onOpenGuideSection(
                                task.course_id,
                                task.module_id,
                                task.guide_section_id!,
                                {
                                  taskId: task.id,
                                  moduleId: task.module_id,
                                  sectionId: task.guide_section_id,
                                  severity: task.severity,
                                  conceptTitle: task.concept_title || task.module_name || 'Concept',
                                  errorTag: task.error_tag,
                                  reason: task.reason,
                                  prerequisiteTitle: task.prerequisite_concept_title,
                                },
                              )
                            }
                          >
                            Open Guide
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void startReviewTaskVerify(task)}
                        >
                          Re-test in Dojo →
                        </button>
                      </div>
                    </article>
                  ))}
                  {standaloneErrors.slice(0, 3).map((item) => (
                    <article
                      key={`eb-${item.id}`}
                      className={`cc-list-card ${item.severity === 'P0' ? 'cc-p0-card' : ''}`}
                    >
                      <div className="question-meta">
                        <span
                          className={`pill ${
                            item.severity === 'P0'
                              ? 'danger-pill'
                              : item.severity === 'P1'
                                ? 'caution'
                                : 'neutral'
                          }`}
                          title={severityTitle(item.severity)}
                        >
                          {severityLabel(item.severity)}
                        </span>
                        <span className="pill neutral">{formatErrorTag(item.error_tag)}</span>
                        <span className="pill neutral">Mistake Note</span>
                      </div>
                      <strong className="cc-item-title">
                        {item.course_name}
                        {item.module_name ? ` · ${item.module_name}` : ''}
                        {item.concept_title ? ` · ${item.concept_title}` : ''}
                      </strong>
                      <p className="cc-item-summary">{item.summary}</p>
                      <div className="action-row">
                        {item.module_id && item.guide_section_id && (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() =>
                              onOpenGuideSection(
                                item.course_id,
                                item.module_id!,
                                item.guide_section_id!,
                              )
                            }
                          >
                            Open Guide
                          </button>
                        )}
                        {item.module_id && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              void drillConcept(item.course_id, item.module_id, item.concept_id)
                            }
                          >
                            Re-test in Dojo →
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="muted">
                  Nothing needs review right now. Great work staying on top of your practice.
                </p>
              )}
            </section>

            <section className="panel cc-section" aria-label="Ready to Practice">
              <div className="panel-head-row">
                <div>
                  <span className="eyebrow">SPACED PRACTICE</span>
                  <h2>Ready to Practice</h2>
                  <p className="muted">
                    Topics due for review and modules ready for their first practice check.
                  </p>
                </div>
                {fsrsInfo?.micro_spar_target && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void startDailyMicroSpar()}
                  >
                    Start Quick Practice →
                  </button>
                )}
              </div>
              {fsrsInfo && fsrsInfo.top_due_concepts.length > 0 ? (
                <div className="cc-list">
                  {fsrsInfo.top_due_concepts.slice(0, 5).map((cn) => (
                    <article key={cn.concept_id} className="cc-list-card">
                      <div className="question-meta">
                        {cn.decay_flag && (
                          <span
                            className="pill danger-pill"
                            title="Flagged after a confident miss or repeated misses"
                          >
                            Needs Refresh
                          </span>
                        )}
                        {cn.is_overdue && <span className="pill caution">Overdue</span>}
                        <span className="pill neutral" title="Estimated recall strength right now">
                          Recall {Math.round(cn.retrievability * 100)}%
                        </span>
                        <span className="pill neutral">
                          Mastery {cn.mastery_score.toFixed(1)}/5
                        </span>
                      </div>
                      <strong className="cc-item-title">
                        {cn.title} · <span className="muted">{cn.course_name}</span>
                      </strong>
                      <div className="action-row">
                        {cn.module_id && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              void drillConcept(cn.course_id, cn.module_id, cn.concept_id)
                            }
                          >
                            Practice Topic
                          </button>
                        )}
                        {cn.module_id && cn.guide_section_id && (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() =>
                              onOpenGuideSection(
                                cn.course_id,
                                cn.module_id!,
                                cn.guide_section_id!,
                              )
                            }
                          >
                            Open Guide
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="muted">All scheduled practice topics are up to date.</p>
              )}

              {artifactsReadyMods.length > 0 && (
                <div className="cc-sublist">
                  <small className="eyebrow">READY TO TEST</small>
                  <div className="cc-list">
                    {artifactsReadyMods.slice(0, 4).map((mod) => (
                      <article key={mod.module_id} className="cc-list-card">
                        <div className="cc-inline-row">
                          <div>
                            <div className="question-meta" style={{ marginBottom: 4 }}>
                              <span className="pill caution">Ready to test</span>
                            </div>
                            <strong className="cc-item-title">
                              {mod.module_name}{' '}
                              <span className="muted">· {mod.course_name}</span>
                            </strong>
                            <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                              {mod.concepts_at_mastery_4}/{mod.concepts_total} topics mastered ·{' '}
                              {mod.question_count}{' '}
                              {mod.question_count === 1 ? 'question' : 'questions'}
                            </p>
                          </div>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => onOpenDojoModule(mod.course_id, mod.module_id)}
                          >
                            Practice →
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Course Progress */}
          <section className="panel cc-section" aria-label="Course Progress">
            <div className="panel-head-row">
              <div>
                <h2>Course Progress</h2>
                <p className="muted">
                  Track each module from in progress to ready to test to mastered across every
                  course.
                </p>
              </div>
              <div className="question-meta">
                <span className="pill neutral">In Progress: {pipeline?.counts.draft ?? 0}</span>
                <span className="pill caution">
                  Ready to Test: {pipeline?.counts.artifacts_ready ?? 0}
                </span>
                <span className="pill good">
                  Mastered: {pipeline?.counts.dojo_verified ?? 0}
                </span>
              </div>
            </div>

            {pipeline && pipeline.modules.length > 0 ? (
              <div className="cc-pipeline-grid">
                {pipeline.modules.map((mod) => (
                  <article key={mod.module_id} className="cc-pipeline-card">
                    <div className="question-meta">
                      <span className={`pill ${gatePillClass(mod.gate_status)}`}>
                        {gateLabel(mod.gate_status)}
                      </span>
                      {(mod.open_p0_count > 0 || (mod.open_review_task_count || 0) > 0) && (
                        <span
                          className={`pill ${
                            mod.open_p0_count > 0 || (mod.open_p0_review_task_count || 0) > 0
                              ? 'danger-pill'
                              : 'caution'
                          }`}
                        >
                          {mod.open_p0_count > 0
                            ? `${mod.open_p0_count} urgent ${mod.open_p0_count === 1 ? 'fix' : 'fixes'}`
                            : `${mod.open_review_task_count} to review`}
                        </span>
                      )}
                      {mod.decayed_count > 0 && (
                        <span className="pill caution">
                          {mod.decayed_count} needs refresh
                        </span>
                      )}
                    </div>
                    <h3>
                      {mod.module_name}{' '}
                      <small className="muted">· {mod.course_name}</small>
                    </h3>
                    <p className="muted cc-progress-meta">
                      {mod.concepts_at_mastery_4}/{mod.concepts_total} topics mastered ·{' '}
                      {mod.open_p0_count} urgent {mod.open_p0_count === 1 ? 'fix' : 'fixes'} ·{' '}
                      {mod.stripped_drill_passed
                        ? 'cold-start test passed'
                        : 'cold-start test pending'}
                    </p>
                    <progress
                      max={Math.max(1, mod.concepts_total)}
                      value={mod.concepts_at_mastery_4}
                      aria-label={`${mod.module_name} mastery progress`}
                    />
                    <div className="action-row">
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          onJumpToModule(mod.course_id, mod.module_id, mod.first_section_id)
                        }
                      >
                        Open Module
                      </button>
                      <button
                        type="button"
                        className="reader-quiet"
                        onClick={() => onOpenDojoModule(mod.course_id, mod.module_id)}
                      >
                        Practice in Dojo →
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="muted">No modules created yet.</p>
            )}
          </section>

          {/* Confidence & Mastery + Weekly Practice & AI Spend */}
          <div className="cc-two-col">
            <section className="panel cc-section" aria-label="Confidence and mastery">
              <h2>Confidence &amp; Mastery</h2>
              <p className="muted">
                {cal?.concepts_mastered ?? 0}/{cal?.concepts_total ?? 0} topics mastered ·{' '}
                {cal?.total_calibrated_attempts ?? 0} rated{' '}
                {(cal?.total_calibrated_attempts ?? 0) === 1 ? 'attempt' : 'attempts'}
              </p>
              {cal && cal.recent_session_trend.length > 0 ? (
                <div className="cc-trend-list">
                  {cal.recent_session_trend.map((pt) => (
                    <div key={pt.session_id} className="cc-trend-row">
                      <span>
                        Session #{pt.session_id} · {pt.date} · {pt.course_name}
                      </span>
                      <div className="cc-trend-bar-wrap">
                        <div
                          className="cc-trend-bar"
                          style={{ width: `${Math.min(100, pt.calibration_accuracy_pct)}%` }}
                        />
                      </div>
                      <strong>
                        {pt.calibration_accuracy_pct}%
                        {pt.high_confidence_miss_count > 0
                          ? ` (${pt.high_confidence_miss_count} overconfident)`
                          : ''}
                      </strong>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted">
                  Complete a practice session with confidence ratings to see how well your
                  confidence matches your results.
                </p>
              )}
            </section>

            <section className="panel cc-section" aria-label="Weekly practice and AI spend">
              <h2>Weekly Practice &amp; AI Spend</h2>
              <p className="muted">
                {maint?.wamt_minutes_7d.toFixed(1) ?? '0.0'} active minutes across{' '}
                {maint?.sessions_7d ?? 0}{' '}
                {(maint?.sessions_7d ?? 0) === 1 ? 'session' : 'sessions'} and{' '}
                {maint?.attempts_7d ?? 0}{' '}
                {(maint?.attempts_7d ?? 0) === 1 ? 'question' : 'questions'} in the last 7 days.
              </p>
              <div className="cc-cost-summary">
                <div>
                  <small className="muted">Monthly AI spend ({maint?.month})</small>
                  <strong>
                    {formatUsd(maint?.monthly_ai_spend_usd)} / {formatUsd(maint?.monthly_budget_usd)}
                  </strong>
                </div>
                <div>
                  <small className="muted">Avg AI cost / mastered module</small>
                  <strong>{formatUsd(maint?.avg_cost_per_verified_module_usd)}</strong>
                </div>
                <div>
                  <small className="muted">Avg AI cost / completed module</small>
                  <strong>{formatUsd(maint?.avg_cost_per_completed_module_usd)}</strong>
                </div>
              </div>
              {maint && (
                <div className="cc-daily-bars" aria-label="7-day practice minutes">
                  {maint.daily_minutes_7d.map((d) => {
                    const maxMins = Math.max(
                      10,
                      ...maint.daily_minutes_7d.map((item) => item.minutes),
                    );
                    const pct = Math.round((d.minutes / maxMins) * 100);
                    return (
                      <div key={d.date} className="cc-day-col" title={`${d.date}: ${d.minutes} min`}>
                        <div className="cc-day-track">
                          <div className="cc-day-fill" style={{ height: `${pct}%` }} />
                        </div>
                        <small>{d.date.slice(5)}</small>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </>
      )}
      {examModalOpen && (
        <div
          className="cc-exam-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setExamModalOpen(false);
          }}
        >
          <div
            className="cc-exam-modal"
            role="dialog"
            aria-modal="true"
            aria-label={editingExamId !== null ? 'Edit Exam Date' : 'Add Exam Date'}
          >
            <div className="panel-head-row">
              <h3>{editingExamId !== null ? 'Edit Exam Date' : 'Add Exam Date'}</h3>
              <button
                type="button"
                className="reader-quiet"
                onClick={() => setExamModalOpen(false)}
              >
                Close
              </button>
            </div>
            {examFormError && (
              <div role="alert" className="error">
                {examFormError}
              </div>
            )}
            <form className="cc-exam-form" onSubmit={(e) => void saveExamForm(e)}>
              <label>
                Course
                <select
                  aria-label="Exam course"
                  value={examCourseId}
                  disabled={editingExamId !== null || actionBusy}
                  onChange={(e) => void handleExamCourseChange(Number(e.target.value))}
                  required
                >
                  <option value={0}>Choose a course</option>
                  {allCourses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Exam title
                <input
                  aria-label="Exam title"
                  placeholder="e.g., Midterm 2"
                  value={examTitle}
                  onChange={(e) => setExamTitle(e.target.value)}
                  required
                />
              </label>

              <label>
                Exam date
                <input
                  type="date"
                  aria-label="Exam date"
                  value={examDate}
                  onChange={(e) => setExamDate(e.target.value)}
                  required
                />
              </label>

              {examCourseModules.length > 0 && (
                <fieldset className="cc-exam-module-fieldset">
                  <legend>Module scope (leave all unchecked for entire course)</legend>
                  <div className="cc-exam-module-checks">
                    {examCourseModules.map((mod) => {
                      const checked = examModuleIds.includes(mod.id);
                      return (
                        <label key={mod.id} className="cc-exam-check-label">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setExamModuleIds((prev) =>
                                prev.includes(mod.id)
                                  ? prev.filter((id) => id !== mod.id)
                                  : [...prev, mod.id],
                              )
                            }
                          />
                          <span>{mod.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              )}

              <div className="action-row">
                <button type="submit" disabled={actionBusy || !examCourseId || !examTitle.trim()}>
                  {editingExamId !== null ? 'Update Exam Date' : 'Save Exam Date'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={actionBusy}
                  onClick={() => setExamModalOpen(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
