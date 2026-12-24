import './polyfills';
import Synthesis, { type Citation } from './Synthesis';
import {LifeAdmin} from "./LifeAdmin"
import {tabs,Tab,Reminders} from './Workspace'
import {StudioWorkspace} from './StudioWorkspace'
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BookOpen,
  Compass,
  GraduationCap,
  HeartHandshake,
  Pin,
  PinOff,
  Target,
} from 'lucide-react';
import '@fontsource-variable/newsreader';
import '@fontsource-variable/inter';
import 'katex/dist/katex.min.css';
import './style.css';
import {
  MAX_PINNED_VIEWS,
  STUDIO_DOMAINS,
  getActiveViewId,
  getDomainForPage,
  getDomainMeta,
  getViewMeta,
  isMultiViewDomain,
  sanitizeLastViews,
  sanitizePinnedViews,
  type AppPage,
  type StudioDomainId,
  type StudioViewId,
} from './studioShell';
import Budget from './Budget';
import BundleImport, { provenanceClass, provenanceLabel } from './BundleImport';
import CommandCenter, { type CommandCenterData } from './CommandCenter';
import ContinuousLearning from './ContinuousLearning';
import type { LearningJumpCommand } from './ContinuousLearning';
import type { ReadingJumpCommand, ReadingReturnTarget } from './bookReaderTypes';
import Today from './Today';
import WeeklyReview, { TodayWeekly } from './WeeklyReview';
import type { DailyDomain, TodaySummary } from './Today';
import Meditation from './Meditation';
import Investing, { InvestingToday } from './Investing';
import Fitness from './Fitness';
import type { FitnessJumpCommand } from './Fitness';
import ResourcesTab from './ResourcesTab';
import type { ResourceClipPrefill, ResourceJumpCommand } from './ResourcesTab';
import CommandPalette from './CommandPalette';
import SystemBackupModal from './SystemBackupModal';
import type { QuickJumpAction, UniversalResult } from './CommandPalette';
import Sources from './Sources';
import {
  api,
  ConfirmDeleteButton,
  formatExamCountdown,
  LineDiffPreview,
  MathText,
  Pager,
  utcToday,
  WorkedSolutionView,
} from './academicShared';
import type {
  CourseExam,
  CourseReviewTask,
  ExamReferenceCard,
  Module,
  Course,
  Named,
  Question,
  SearchResultItem,
  SolutionStep,
} from './academicShared';
import { splitRedundantSourceDumps } from './mathFormat';
import Dojo from './Dojo';
import type { DojoLaunchCommand } from './Dojo';
import { formatErrorTag } from './ErrorBank';
import Tutor, { contextKey, TutorActions } from './Tutor';
import type { TutorAttach, TutorAttachment, TutorContext, TutorRemediation } from './Tutor';
import InteractiveGuide from './InteractiveGuide';
import './dark-generated.css';
import './dark.css';

type ExportDocType =
  | 'instructional-guide'
  | 'worked-problems'
  | 'exam-reference'
  | 'module-review';

const EXPORT_DOC_TABS: { key: ExportDocType; label: string; filename: string }[] = [
  { key: 'instructional-guide', label: 'Instructional Guide', filename: 'instructional-guide.md' },
  { key: 'worked-problems', label: 'Worked Problems', filename: 'worked-problems.md' },
  { key: 'exam-reference', label: 'Exam Reference', filename: 'exam-reference.md' },
  { key: 'module-review', label: 'Package Index', filename: 'module-review.md' },
];

function compactFormulaInline(formula: string): string {
  const trimmed = (formula || '').trim();
  if (!trimmed) return '—';
  const inlined = trimmed.replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner: string) => {
    return `$${inner.trim().replace(/\s+/g, ' ')}$`;
  });
  const lines = inlined
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return lines[0] || '—';
}

function condenseCardCue(card: Pick<ExamReferenceCard, 'cue' | 'when_you_see_it'>): string {
  if (card.cue && card.cue.trim()) return card.cue.trim();
  const raw = (card.when_you_see_it || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  if (raw.length <= 64) return raw;
  let inMath = false;
  let cut = -1;
  for (let i = 0; i < raw.length && i < 80; i++) {
    if (raw[i] === '$' && raw[i - 1] !== '\\') {
      inMath = !inMath;
    } else if (!inMath && (raw[i] === '.' || raw[i] === ';') && i >= 18) {
      cut = i;
      break;
    } else if (!inMath && raw[i] === ' ' && i >= 48 && i <= 68) {
      cut = i;
    }
  }
  if (cut > 0) {
    const snippet = raw.slice(0, cut).trim();
    return snippet.endsWith('.') ? snippet : `${snippet}…`;
  }
  if (inMath) {
    const closeIdx = raw.indexOf('$', 64);
    if (closeIdx > 0 && closeIdx < 110) {
      return `${raw.slice(0, closeIdx + 1).trim()}…`;
    }
  }
  return `${raw.slice(0, 64).trim()}…`;
}

type WorkspaceCommand = {
  seq: number;
  kind:
    | 'open_module'
    | 'open_section'
    | 'open_exam_ref'
    | 'open_practice'
    | 'open_dojo'
    | 'open_dojo_concept'
    | 'launch_dojo_session'
    | 'open_dojo_module';
  courseId: number;
  moduleId?: number | null;
  sectionId?: number | null;
  sessionId?: number | null;
  examCardId?: number | null;
  conceptId?: number | null;
  questionId?: number | null;
  remediation?: Omit<TutorRemediation, 'sequence'> | null;
};

type SavedPosition = {
  mid: number;
  tab: string;
  sid: number;
  assignment: number;
};

type ModuleReviewBrief = {
  id: number;
  status: string;
  due: string | null;
  question_count: number;
  questions_due: number;
  active_session: number | null;
  open_review_task_count?: number;
  open_p0_review_task_count?: number;
};

type ModuleDropTarget = {
  moduleId: number;
  position: 'before' | 'after';
};

function computeReorderedModules(
  list: Named[],
  sourceId: number,
  targetId: number,
  position: 'before' | 'after',
): Named[] | null {
  const fromIdx = list.findIndex((m) => m.id === sourceId);
  const targetIdx = list.findIndex((m) => m.id === targetId);
  if (fromIdx < 0 || targetIdx < 0 || fromIdx === targetIdx) {
    return null;
  }
  const next = [...list];
  const [moved] = next.splice(fromIdx, 1);
  const newTargetIdx = next.findIndex((m) => m.id === targetId);
  if (newTargetIdx < 0) return null;
  const insertIdx = position === 'before' ? newTargetIdx : newTargetIdx + 1;
  next.splice(insertIdx, 0, moved);
  if (next.every((m, i) => m.id === list[i].id)) {
    return null;
  }
  return next;
}

function ReviewTaskBadge({
  openCount,
  p0Count,
}: {
  openCount?: number;
  p0Count?: number;
}) {
  if (!openCount || openCount <= 0) return null;
  const hasP0 = (p0Count || 0) > 0;
  return (
    <span className={`pill ${hasP0 ? 'danger-pill' : 'caution'} nav-review-badge`}>
      {hasP0 ? `${p0Count} P0` : `${openCount} review`}
    </span>
  );
}

function ModuleReviewTasksStrip({
  tasks,
  busy,
  onOpenGuide,
  onReverify,
  onDismiss,
}: {
  tasks: CourseReviewTask[];
  busy: boolean;
  onOpenGuide: (task: CourseReviewTask) => void;
  onReverify: (task: CourseReviewTask) => void;
  onDismiss: (task: CourseReviewTask) => void;
}) {
  if (!tasks.length) return null;
  const p0Count = tasks.filter((t) => t.severity === 'P0').length;
  return (
    <section
      className="dojo-review-tasks-strip"
      aria-label="From Dojo review tasks"
    >
      <div className="dojo-review-strip-head">
        <div>
          <span className="eyebrow">FROM DOJO · REVIEW TASKS</span>
          <strong>
            {tasks.length} open remediation task{tasks.length === 1 ? '' : 's'}
          </strong>
        </div>
        <ReviewTaskBadge openCount={tasks.length} p0Count={p0Count} />
      </div>
      <div className="dojo-review-strip-list">
        {tasks.map((task) => (
          <article
            key={task.id}
            className={`dojo-review-task-card ${task.severity === 'P0' ? 'task-p0' : ''}`}
          >
            <div className="dojo-review-task-body">
              <div className="question-meta">
                <span
                  className={`pill ${
                    task.severity === 'P0'
                      ? 'danger-pill'
                      : task.severity === 'P1'
                        ? 'caution'
                        : 'neutral'
                  }`}
                >
                  {task.severity}
                </span>
                <strong>{task.concept_title || task.module_name || 'Module concept'}</strong>
                <span className="pill neutral">{formatErrorTag(task.error_tag)}</span>
                {task.guide_section_name && (
                  <span className="pill neutral">§ {task.guide_section_name}</span>
                )}
              </div>
              <p className="dojo-review-task-reason">{task.reason}</p>
              {task.prerequisite_concept_title && (
                <p className="dojo-review-task-prereq">
                  Weak upstream prerequisite: <strong>{task.prerequisite_concept_title}</strong>
                </p>
              )}
            </div>
            <div className="dojo-review-task-actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => onOpenGuide(task)}
              >
                Open Guide Section
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onReverify(task)}
              >
                Re-verify in Dojo →
              </button>
              <button
                type="button"
                className="reader-quiet"
                disabled={busy}
                onClick={() => onDismiss(task)}
              >
                Dismiss
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

type ProposedPlan = {
  sections: { name: string; assigned_problems: string[] }[];
  uncertainties: string[];
};

type WorkedProblemQuestion = {
  id: number;
  label: string;
  source: string;
  group_name: string;
  concept_title: string;
  concept_slug: string;
  stable_id: string;
  answer_provenance: string;
  source_id: number | null;
  source_filename: string;
  source_mime: string;
  drill_tier: string;
  scaffolding: string;
  statement: string;
  has_solution: boolean;
  solution: string;
  solution_steps: SolutionStep[];
  answer_summary: string;
  common_trap: string;
  expected_answer: string;
  uncertainties: string[];
};

type WorkedProblemExercise = {
  id: number;
  section_id: number;
  section_name: string;
  label: string;
  source_id: number | null;
  source_filename: string;
  source_mime: string;
  statement: string;
  hint: string;
  has_solution: boolean;
  solution: string;
  solution_steps: SolutionStep[];
  answer_summary: string;
  common_trap: string;
  expected_answer: string;
};

type WorkedProblemsPayload = {
  module_id: number;
  module_name: string;
  course_name: string;
  include_solutions: boolean;
  originals: WorkedProblemQuestion[];
  exercises: WorkedProblemExercise[];
  drills: WorkedProblemQuestion[];
};

type QuestionReformatPreview = {
  question_id: number;
  before_solution: string;
  after_solution: string;
  after_solution_steps: SolutionStep[];
  answer_summary: string;
  common_trap: string;
};

type SavedAnswerState = {
  id: number;
  text: string;
  solution_steps: SolutionStep[];
  answer_summary: string;
  common_trap: string;
  expected_answer: string;
};

type QuestionEditDraft = {
  id: number;
  source: 'Homework' | 'Quiz';
  label: string;
  group_name: string;
  statement: string;
  solution: string;
};

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem('personal-os:' + key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeLocal(key: string, value: unknown) {
  try {
    localStorage.setItem('personal-os:' + key, JSON.stringify(value));
  } catch {
    /* Browser storage can be disabled. */
  }
}

function clearLocal(key: string) {
  try {
    localStorage.removeItem('personal-os:' + key);
  } catch {
    /* Browser storage can be disabled. */
  }
}

const STAGE_LABELS: Record<string, string> = {
  Ingestion: 'Prepare',
  Sections: 'Learn',
  Assignments: 'Practice',
  Consolidation: 'Review',
  Reflect: 'Complete',
};

const WORKSPACE_TABS = ['Ingestion', 'Sections', 'Assignments', 'Consolidation', 'Reflect'];

function CoursesWorkspace({
  onBudgetChange,
  visible,
  workspaceCommand,
  requestedWorkspace,
  onWorkspaceChange,
  onFocusModeChange,
}: {
  onBudgetChange: React.Dispatch<React.SetStateAction<number>>;
  visible: boolean;
  workspaceCommand: WorkspaceCommand | null;
  requestedWorkspace?: { mode: 'coursework' | 'dojo'; seq: number } | null;
  onWorkspaceChange?: (ws: 'coursework' | 'dojo') => void;
  onFocusModeChange: (active: boolean) => void;
}) {
  const [manageMode, setManageMode] = useState(false);
  const [readerFocusMode, setReaderFocusMode] = useState(false);
  const [isCourseHome, setIsCourseHome] = useState(true);
  const [resumePosition, setResumePosition] = useState<SavedPosition | null>(null);
  const [requestedPosition, setRequestedPosition] = useState<SavedPosition | null>(null);
  const [workspace, setWorkspace] = useState<'coursework' | 'dojo'>(() =>
    readLocal<'coursework' | 'dojo'>('workspace', 'coursework'),
  );
  useEffect(() => {
    writeLocal('workspace', workspace);
    onWorkspaceChange?.(workspace);
  }, [workspace, onWorkspaceChange]);
  const [dojoShortcutModuleId, setDojoShortcutModuleId] = useState(0);
  const [dojoLaunchCommand, setDojoLaunchCommand] = useState<DojoLaunchCommand | null>(null);
  const [courseReviews, setCourseReviews] = useState<ModuleReviewBrief[]>([]);
  const pendingNavRef = React.useRef<WorkspaceCommand | null>(null);
  const handledCommandSeqRef = React.useRef(0);
  const handledRequestedWorkspaceSeqRef = React.useRef(0);
  const workspaceRequestGenerationRef = React.useRef(0);

  const [courses, setCourses] = useState<Course[]>([]);
  const [courseId, setCourseId] = useState(0);
  const [emptyFilter, setEmptyFilter] = useState<'current' | 'completed'>('current');

  useEffect(() => {
    if (!requestedWorkspace || requestedWorkspace.seq === handledRequestedWorkspaceSeqRef.current) {
      return;
    }
    handledRequestedWorkspaceSeqRef.current = requestedWorkspace.seq;
    workspaceRequestGenerationRef.current += 1;
    if (requestedWorkspace.mode === 'coursework') {
      setWorkspace('coursework');
    } else if (requestedWorkspace.mode === 'dojo' && courseId > 0) {
      setDojoShortcutModuleId(0);
      setWorkspace('dojo');
    }
  }, [requestedWorkspace, courseId]);

  function selectCourse(id: number, status: 'current' | 'completed' = 'current') {
    setEmptyFilter(status);
    setDojoShortcutModuleId(0);
    setDojoLaunchCommand(null);
    setCourseId(id);
    if (!id || status === 'completed') setWorkspace('coursework');
  }
  function selectCurrent(list: Course[], preferred: number) {
    const current = list.filter((c) => c.status === 'current');
    const id = current.find((c) => c.id === preferred)?.id ?? current.at(-1)?.id ?? 0;
    selectCourse(id);
    return id;
  }

  const courseIdRef = React.useRef(courseId);
  courseIdRef.current = courseId;
  const [modules, setModules] = useState<Named[]>([]);
  const [modulesLoadedFor, setModulesLoadedFor] = useState(0);
  const [courseExams, setCourseExams] = useState<CourseExam[]>([]);
  const [courseExamFormOpen, setCourseExamFormOpen] = useState(false);
  const [editingCourseExamId, setEditingCourseExamId] = useState<number | null>(null);
  const [courseExamTitle, setCourseExamTitle] = useState('');
  const [courseExamDate, setCourseExamDate] = useState('');
  const [courseExamModuleIds, setCourseExamModuleIds] = useState<number[]>([]);
  const [moduleId, setModuleId] = useState(0);
  const [moduleDetail, setModuleDetail] = useState<Module | null>(null);
  const [modulesRevision, setModulesRevision] = useState(0);
  const [draggedModuleId, setDraggedModuleId] = useState<number | null>(null);
  const draggedModuleIdRef = React.useRef<number | null>(null);
  const modulesMutationSeqRef = React.useRef(0);
  const [dropTarget, setDropTarget] = useState<ModuleDropTarget | null>(null);
  const [reorderingModules, setReorderingModules] = useState(false);
  const [reorderAnnouncement, setReorderAnnouncement] = useState('');

  const [activeTab, setActiveTab] = useState('Ingestion');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [includeSolutions, setIncludeSolutions] = useState(true);
  const [activeExportDoc, setActiveExportDoc] = useState<ExportDocType>('instructional-guide');
  const [examRefView, setExamRefView] = useState<'sheet' | 'markdown'>('sheet');
  const [highlightedExamCardId, setHighlightedExamCardId] = useState<number | null>(null);
  const [pendingExamCardId, setPendingExamCardId] = useState<number | null>(null);
  const [pendingQuestionId, setPendingQuestionId] = useState<number | null>(null);
  const examHighlightTimerRef = React.useRef<number | null>(null);
  const [workedProblemsView, setWorkedProblemsView] = useState<'math-first' | 'markdown'>('math-first');
  const [workedProblemsData, setWorkedProblemsData] = useState<WorkedProblemsPayload | null>(null);
  const [workedProblemsLoading, setWorkedProblemsLoading] = useState(false);
  const [reformatQuestionBusyId, setReformatQuestionBusyId] = useState<number | null>(null);
  const [reformatQuestionPreview, setReformatQuestionPreview] = useState<{
    qid: number;
    data: QuestionReformatPreview;
  } | null>(null);
  const [reformatQuestionError, setReformatQuestionError] = useState('');
  const [reviewReformatSectionId, setReviewReformatSectionId] = useState(0);
  const [reviewSectionReformatBusy, setReviewSectionReformatBusy] = useState(false);
  const [reviewSectionReformatPreview, setReviewSectionReformatPreview] = useState<{
    sid: number;
    name: string;
    before_guide: string;
    after_guide: string;
  } | null>(null);
  const [reviewSectionReformatTab, setReviewSectionReformatTab] = useState<'diff' | 'rendered'>('diff');
  const [reviewSectionReformatError, setReviewSectionReformatError] = useState('');
  const [reviewSectionReformatNotice, setReviewSectionReformatNotice] = useState('');
  const [exportDocContent, setExportDocContent] = useState('');
  const [exportLoading, setExportLoading] = useState(false);
  const [showPasteAppendDiff, setShowPasteAppendDiff] = useState(false);

  const [newCourseName, setNewCourseName] = useState('');
  const [courseRenameDraft, setCourseRenameDraft] = useState('');
  const [newModuleName, setNewModuleName] = useState('');
  const [moduleRenameDraft, setModuleRenameDraft] = useState('');
  const [newSectionName, setNewSectionName] = useState('');
  const [renamingSectionId, setRenamingSectionId] = useState<number | null>(null);
  const [sectionRenameDraft, setSectionRenameDraft] = useState('');

  const [sectionId, setSectionId] = useState(0);
  const [guideDraftText, setGuideDraftText] = useState('');
  const [instructions, setInstructions] = useState('');
  const [reflectionNotes, setReflectionNotes] = useState('');

  const [assignmentIndex, setAssignmentIndex] = useState(0);
  const [isEditingGuide, setIsEditingGuide] = useState(false);
  const [savedAnswer, setSavedAnswer] = useState<SavedAnswerState | null>(null);

  const [readingContext, setReadingContext] = useState<TutorContext | null>(null);
  const [isTutorOpen, setIsTutorOpen] = useState(true);
  const [dojoContext, setDojoContext] = useState<TutorContext | null>(null);
  const [tutorAttachment, setTutorAttachment] = useState<TutorAttachment | null>(null);
  const [tutorRemediation, setTutorRemediation] = useState<TutorRemediation | null>(null);
  const [exerciseFocus, setExerciseFocus] = useState<{
    context: TutorContext;
    sectionId: number;
  } | null>(null);
  const [helpRevision, setHelpRevision] = useState(0);

  const [guideRevisions, setGuideRevisions] = useState<
    { id: number; guide: string; created: string }[]
  >([]);
  const [solutionEditQuestionId, setSolutionEditQuestionId] = useState(0);
  const [solutionDraft, setSolutionDraft] = useState('');
  const [questionEditDraft, setQuestionEditDraft] = useState<QuestionEditDraft | null>(null);

  const [aiConfigured, setAiConfigured] = useState(true);
  const [sourcesRefreshKey, setSourcesRefreshKey] = useState(0);

  useEffect(() => {
    api<{ status: string; ai: string }>('/health')
      .then((res) => setAiConfigured(res.ai === 'configured'))
      .catch(() => {});
  }, []);
  const [aiInput, setAiInput] = useState('');
  const [aiOutput, setAiOutput] = useState('');
  const [proposedPlan, setProposedPlan] = useState<ProposedPlan | null>(null);

  const [newQuestionSource, setNewQuestionSource] = useState('Homework');
  const [newQuestionLabel, setNewQuestionLabel] = useState('');
  const [newQuestionGroup, setNewQuestionGroup] = useState('');
  const [newQuestionStatement, setNewQuestionStatement] = useState('');
  const [newQuestionSolution, setNewQuestionSolution] = useState('');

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

  const clearDragState = () => {
    draggedModuleIdRef.current = null;
    setDraggedModuleId(null);
    setDropTarget(null);
  };

  const reorderModules = async (
    nextModules: Named[],
    movedModule?: { id: number; name: string; newIndex: number },
  ) => {
    const targetCourseId = courseIdRef.current;
    if (!targetCourseId || reorderingModules) return;
    const prevModules = modules;
    const prevReviews = courseReviews;
    const orderIds = nextModules.map((m) => m.id);
    const orderMap = new Map(orderIds.map((id, i) => [id, i]));

    setError('');
    modulesMutationSeqRef.current += 1;
    const mutationSeq = modulesMutationSeqRef.current;
    setReorderingModules(true);
    setModules(nextModules);
    if (prevReviews.length > 0) {
      setCourseReviews(
        [...prevReviews].sort(
          (a, b) => (orderMap.get(a.id) ?? 9999) - (orderMap.get(b.id) ?? 9999),
        ),
      );
    }
    if (movedModule) {
      setReorderAnnouncement(
        `Moved ${movedModule.name} to position ${movedModule.newIndex + 1} of ${nextModules.length}.`,
      );
    }

    try {
      const persisted = await api<Named[]>(`/courses/${targetCourseId}/modules/reorder`, 'PUT', {
        module_ids: orderIds,
      });
      if (courseIdRef.current !== targetCourseId || modulesMutationSeqRef.current !== mutationSeq) {
        return;
      }
      setModules(persisted);
      setModulesRevision((n) => n + 1);
      onBudgetChange((n) => n + 1);
      api<ModuleReviewBrief[]>(`/courses/${targetCourseId}/dojo`)
        .then((dojoList) => {
          if (courseIdRef.current === targetCourseId) {
            setCourseReviews(dojoList);
          }
        })
        .catch(() => {});
    } catch (err) {
      if (courseIdRef.current === targetCourseId) {
        setModules(prevModules);
        setCourseReviews(prevReviews);
        setError(`Failed to reorder modules: ${String(err)}`);
      }
    } finally {
      setReorderingModules(false);
    }
  };

  const resolveDropPosition = (
    e: React.DragEvent<HTMLDivElement>,
    sourceId: number,
    targetId: number,
  ): 'before' | 'after' => {
    const rect = e.currentTarget.getBoundingClientRect();
    const midpoint = rect.top + rect.height / 2;
    const fromIdx = modules.findIndex((m) => m.id === sourceId);
    const toIdx = modules.findIndex((m) => m.id === targetId);
    if (Math.abs(e.clientY - midpoint) <= 1 && fromIdx >= 0 && toIdx >= 0) {
      return fromIdx < toIdx ? 'after' : 'before';
    }
    return e.clientY < midpoint ? 'before' : 'after';
  };

  const handleModuleDragStart = (e: React.DragEvent<HTMLDivElement>, modId: number) => {
    if (busy || reorderingModules || modules.length < 2) {
      e.preventDefault();
      return;
    }
    draggedModuleIdRef.current = modId;
    setDraggedModuleId(modId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(modId));
  };

  const handleModuleDragOver = (e: React.DragEvent<HTMLDivElement>, targetModId: number) => {
    const sourceId = draggedModuleIdRef.current;
    if (sourceId === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (sourceId === targetModId) {
      if (dropTarget !== null) setDropTarget(null);
      return;
    }
    const position = resolveDropPosition(e, sourceId, targetModId);
    const preview = computeReorderedModules(modules, sourceId, targetModId, position);
    if (!preview) {
      if (dropTarget !== null) setDropTarget(null);
      return;
    }
    if (dropTarget?.moduleId !== targetModId || dropTarget.position !== position) {
      setDropTarget({ moduleId: targetModId, position });
    }
  };

  const handleModuleDragLeave = (e: React.DragEvent<HTMLDivElement>, targetModId: number) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    if (dropTarget?.moduleId === targetModId) {
      setDropTarget(null);
    }
  };

  const handleModuleDrop = (e: React.DragEvent<HTMLDivElement>, targetModId: number) => {
    e.preventDefault();
    const rawTransferId = Number(e.dataTransfer.getData('text/plain'));
    const sourceId =
      draggedModuleIdRef.current ??
      (Number.isInteger(rawTransferId) && rawTransferId > 0 ? rawTransferId : null);
    if (sourceId === null) {
      clearDragState();
      return;
    }
    const position =
      dropTarget?.moduleId === targetModId
        ? dropTarget.position
        : resolveDropPosition(e, sourceId, targetModId);
    const next = computeReorderedModules(modules, sourceId, targetModId, position);
    clearDragState();
    if (!next) return;
    const movedIdx = next.findIndex((m) => m.id === sourceId);
    const moved = movedIdx >= 0 ? next[movedIdx] : undefined;
    void reorderModules(
      next,
      moved ? { id: moved.id, name: moved.name, newIndex: movedIdx } : undefined,
    );
  };

  const handleModuleDragEnd = () => {
    clearDragState();
  };

  const handleModuleKeyDown = (
    e: React.KeyboardEvent<HTMLElement>,
    idx: number,
    focusKind: 'handle' | 'button',
  ) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    if (busy || reorderingModules || modules.length < 2) return;
    const targetIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= modules.length) return;
    e.preventDefault();
    const next = [...modules];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    void reorderModules(next, { id: moved.id, name: moved.name, newIndex: targetIdx });
    const selector =
      focusKind === 'handle'
        ? `[data-module-id="${moved.id}"] .module-drag-handle`
        : `[data-module-id="${moved.id}"] .module-node-row > button.nav`;
    window.requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(selector);
      el?.focus();
    });
  };

  const refreshModule = async (id = moduleId) => {
    if (id) {
      setModuleDetail(await api<Module>(`/modules/${id}`));
    }
  };

  const refreshCourseBadges = async (cid = courseId, mid = moduleId) => {
    const startSeq = modulesMutationSeqRef.current;
    try {
      const courseList = await api<Course[]>('/courses');
      setCourses(courseList);
      if (cid) {
        const [modList, dojoList] = await Promise.all([
          api<Named[]>(`/courses/${cid}/modules`),
          api<ModuleReviewBrief[]>(`/courses/${cid}/dojo`),
        ]);
        if (modulesMutationSeqRef.current === startSeq && courseIdRef.current === cid) {
          setModules(modList);
          setCourseReviews(dojoList);
          setModulesLoadedFor(cid);
        }
      }
      if (mid) {
        setModuleDetail(await api<Module>(`/modules/${mid}`));
      }
    } catch {
      /* Non-fatal background refresh */
    }
  };

  const triggerRemediation = (rem: Omit<TutorRemediation, 'sequence'>) => {
    setTutorRemediation((prev) => ({
      ...rem,
      sequence: (prev?.sequence || 0) + 1,
    }));
    setIsTutorOpen(true);
  };

  const handleOpenTaskGuide = (task: CourseReviewTask) => {
    const fallbackSec = moduleDetail?.sections[0]?.id || 0;
    const targetSecId = task.guide_section_id || fallbackSec;
    setWorkspace('coursework');
    setIsCourseHome(false);
    setManageMode(false);
    if (targetSecId && moduleDetail?.sections.some((s) => s.id === targetSecId)) {
      selectSection(targetSecId);
    } else {
      setActiveTab('Sections');
      if (targetSecId) setSectionId(targetSecId);
    }
    triggerRemediation({
      taskId: task.id,
      moduleId: task.module_id,
      sectionId: targetSecId || null,
      severity: task.severity,
      conceptTitle: task.concept_title || moduleDetail?.name || 'Concept',
      errorTag: task.error_tag,
      reason: task.reason,
      prerequisiteTitle: task.prerequisite_concept_title,
    });
  };

  const handleReverifyTask = async (task: CourseReviewTask) => {
    const created = await api<{ id: number; course_id: number; module_id: number }>(
      `/review-tasks/${task.id}/start-verify`,
      'POST',
    );
    setWorkspace('dojo');
    setDojoShortcutModuleId(created.module_id);
    setDojoLaunchCommand((prev) => ({
      seq: (prev?.seq || 0) + 1,
      sessionId: created.id,
      moduleId: created.module_id,
    }));
  };

  const handleDismissTask = async (task: CourseReviewTask) => {
    await api(`/review-tasks/${task.id}`, 'PATCH', { status: 'dismissed' });
    if (tutorRemediation?.taskId === task.id) {
      setTutorRemediation(null);
    }
    await refreshCourseBadges();
    onBudgetChange((n) => n + 1);
  };

  useEffect(() => {
    const saved = readLocal('course', 0);
    let active = true;
    api<Course[]>('/courses')
      .then((list) => {
        if (!active || handledCommandSeqRef.current) return;
        setCourses(list);
        selectCurrent(list, saved);
      })
      .catch((err) => setError(String(err)));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const selectedCourse = courses.find((c) => c.id === courseId);
    setCourseRenameDraft(selectedCourse?.name || '');
  }, [courses, courseId]);

  useEffect(() => {
    if (courseId) writeLocal('course', courseId);
    setCourseReviews([]);
    const pending = pendingNavRef.current;
    const matchesPending = !!pending && pending.courseId === courseId;
    if (matchesPending) {
      pendingNavRef.current = null;
    } else {
      setIsCourseHome(true);
      setRequestedPosition(null);
      setModuleId(0);
      setModuleDetail(null);
    }
    setResumePosition(readLocal<SavedPosition | null>(`position:${courseId}`, null));
    setModules([]);
    setCourseExams([]);
    setCourseExamFormOpen(false);
    setEditingCourseExamId(null);
    clearDragState();
    let active = true;
    if (courseId) {
      Promise.all([
        api<Named[]>(`/courses/${courseId}/modules`),
        api<CourseExam[]>(`/courses/${courseId}/exams`),
      ])
        .then(([list, exams]) => {
          if (active) {
            setModules(list);
            setCourseExams(exams);
            setModulesLoadedFor(courseId);
          }
        })
        .catch((err) => {
          if (active) {
            setError(String(err));
            setModulesLoadedFor(courseId);
          }
        });
    }
    return () => {
      active = false;
    };
  }, [courseId]);

  useEffect(() => {
    if (!workspaceCommand || workspaceCommand.seq === handledCommandSeqRef.current) return;
    handledCommandSeqRef.current = workspaceCommand.seq;
    const requestGeneration = workspaceRequestGenerationRef.current;
    // Unscoped Dojo shortcuts follow the same active queue as Today.
    const quickDojo = workspaceCommand.kind === 'open_dojo' && !workspaceCommand.courseId;
    Promise.all([
      api<Course[]>('/courses'),
      quickDojo ? api<CommandCenterData>('/dashboard/command-center') : null,
    ]).then(([list, dashboard]) => {
        if (handledCommandSeqRef.current !== workspaceCommand.seq || requestGeneration !== workspaceRequestGenerationRef.current) return;
        setCourses(list);
        if (!workspaceCommand.courseId) {
          const preferred = dashboard?.fsrs_reviews.micro_spar_target?.course_id
            ?? dashboard?.resume?.course_id ?? courseId;
          const selected = selectCurrent(list, preferred);
          if (quickDojo && selected) setWorkspace('dojo');
        }
      })
      .catch((err) => setError(String(err)));

    if (quickDojo) return;
    const targetCourseId = workspaceCommand.courseId;
    const isChangingCourse = targetCourseId > 0 && targetCourseId !== courseId;
    if (isChangingCourse) {
      pendingNavRef.current = workspaceCommand.moduleId ? workspaceCommand : null;
      setCourseId(targetCourseId);
    }

    if (workspaceCommand.kind === 'open_dojo') {
      setDojoLaunchCommand(null);
      setWorkspace('dojo');
      setDojoShortcutModuleId(0);
      return;
    }

    if (workspaceCommand.kind === 'open_dojo_concept') {
      setWorkspace('dojo');
      setDojoShortcutModuleId(0);
      setDojoLaunchCommand({
        seq: workspaceCommand.seq,
        tab: 'concepts',
        focusConceptId: workspaceCommand.conceptId ?? null,
      });
      return;
    }

    if (
      workspaceCommand.kind === 'launch_dojo_session' ||
      workspaceCommand.kind === 'open_dojo_module'
    ) {
      setWorkspace('dojo');
      setDojoShortcutModuleId(workspaceCommand.moduleId || 0);
      setDojoLaunchCommand({
        seq: workspaceCommand.seq,
        sessionId: workspaceCommand.sessionId ?? null,
        moduleId: workspaceCommand.moduleId ?? null,
      });
      return;
    }

    if (workspaceCommand.kind === 'open_exam_ref') {
      const targetModId = workspaceCommand.moduleId || 0;
      setWorkspace('coursework');
      setManageMode(false);
      if (targetModId) {
        setIsCourseHome(false);
        setRequestedPosition({
          mid: targetModId,
          tab: 'Consolidation',
          sid: 0,
          assignment: 0,
        });
        setModuleId(targetModId);
        setActiveTab('Consolidation');
        setActiveExportDoc('exam-reference');
        setExamRefView('sheet');
        if (workspaceCommand.examCardId) {
          setPendingExamCardId(workspaceCommand.examCardId);
        }
      }
      return;
    }

    if (workspaceCommand.kind === 'open_practice') {
      const targetModId = workspaceCommand.moduleId || 0;
      setWorkspace('coursework');
      setManageMode(false);
      if (targetModId) {
        setIsCourseHome(false);
        setRequestedPosition({
          mid: targetModId,
          tab: 'Assignments',
          sid: 0,
          assignment: 0,
        });
        setModuleId(targetModId);
        setActiveTab('Assignments');
        if (workspaceCommand.questionId) {
          setPendingQuestionId(workspaceCommand.questionId);
        }
      }
      return;
    }

    // Coursework jump: open_module or open_section
    const targetModId = workspaceCommand.moduleId || 0;
    const targetSecId = workspaceCommand.sectionId || 0;
    setWorkspace('coursework');
    setManageMode(false);
    if (targetModId) {
      setIsCourseHome(false);
      setRequestedPosition({
        mid: targetModId,
        tab: 'Sections',
        sid: targetSecId,
        assignment: 0,
      });
      setModuleId(targetModId);
      setActiveTab('Sections');
      if (targetSecId) {
        setSectionId(targetSecId);
      }
      if (workspaceCommand.remediation) {
        triggerRemediation(workspaceCommand.remediation);
      }
    } else if (targetCourseId > 0) {
      setIsCourseHome(true);
    }
  }, [workspaceCommand, courseId, courses]);

  useEffect(() => {
    return () => {
      if (examHighlightTimerRef.current !== null) {
        window.clearTimeout(examHighlightTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (
      !pendingExamCardId ||
      requestedPosition ||
      activeTab !== 'Consolidation' ||
      activeExportDoc !== 'exam-reference' ||
      examRefView !== 'sheet' ||
      !moduleDetail?.exam_reference?.some((c) => c.id === pendingExamCardId)
    ) {
      return;
    }
    const targetId = pendingExamCardId;
    setPendingExamCardId(null);
    setHighlightedExamCardId(targetId);
    window.requestAnimationFrame(() => {
      document
        .getElementById(`exam-card-${targetId}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    if (examHighlightTimerRef.current !== null) {
      window.clearTimeout(examHighlightTimerRef.current);
    }
    examHighlightTimerRef.current = window.setTimeout(() => {
      setHighlightedExamCardId((curr) => (curr === targetId ? null : curr));
    }, 4000);
  }, [pendingExamCardId, requestedPosition, activeTab, activeExportDoc, examRefView, moduleDetail]);

  useEffect(() => {
    if (!pendingQuestionId || requestedPosition || activeTab !== 'Assignments' || !moduleDetail) {
      return;
    }
    const idx = moduleDetail.questions.findIndex((q) => q.id === pendingQuestionId);
    if (idx >= 0) {
      setAssignmentIndex(idx);
    }
    setPendingQuestionId(null);
  }, [pendingQuestionId, requestedPosition, activeTab, moduleDetail]);

  useEffect(() => {
    setModuleDetail(null);
    setSectionId(0);
    setAssignmentIndex(0);
    setIsEditingGuide(false);
    setSavedAnswer(null);
    setGuideRevisions([]);
    setSolutionEditQuestionId(0);
    setSolutionDraft('');
    setQuestionEditDraft(null);
    setRenamingSectionId(null);
    setAiInput('');
    setAiOutput('');
    setProposedPlan(null);
    let active = true;
    if (moduleId) {
      api<Module>(`/modules/${moduleId}`)
        .then((detail) => {
          if (active) {
            setModuleDetail(detail);
            setModuleRenameDraft(detail.name);
            setInstructions(readLocal(`instructions:${detail.id}`, detail.instructions));
            setReflectionNotes(readLocal(`notes:${detail.id}`, detail.notes));
          }
        })
        .catch((err) => {
          if (active) {
            setError(String(err));
            setModulesLoadedFor(courseId);
          }
        });
    }
    return () => {
      active = false;
    };
  }, [moduleId]);

  const askModuleAI = async (task: string, text: string) => {
    setAiOutput('');
    setProposedPlan(null);
    const querySuffix = task === 'tutor' ? `?section_id=${sectionId}` : '';
    const res = await api(`/modules/${moduleId}/ai${querySuffix}`, 'POST', {
      task,
      text,
      allow_cloud: true,
    });
    setAiOutput(res.text);
    setProposedPlan(res.plan);
    onBudgetChange((n) => n + 1);
  };

  const activeSection = moduleDetail?.sections.find((s) => s.id === sectionId);

  const selectSection = (id: number) => {
    setManageMode(false);
    setSectionId(id);
    setGuideRevisions([]);
    setAiOutput('');
    setAiInput('');
    setIsEditingGuide(false);
    const targetGuide = moduleDetail?.sections.find((s) => s.id === id)?.guide || '';
    setGuideDraftText(readLocal(`guide:${id}`, targetGuide));
    setActiveTab('Sections');
  };

  const openCourseModule = (id: number) => {
    setManageMode(false);
    setIsCourseHome(false);
    setRequestedPosition(null);
    setModuleId(id);
    setActiveTab('Sections');
  };

  const restorePosition = (position: SavedPosition) => {
    setIsCourseHome(false);
    setRequestedPosition(position);
    setModuleId(position.mid);
  };

  useEffect(() => {
    if (!moduleDetail || moduleDetail.id !== moduleId) return;
    if (requestedPosition && requestedPosition.mid === moduleId) {
      setActiveTab(requestedPosition.tab);
      setAssignmentIndex(requestedPosition.assignment);
      const restoredSectionId = moduleDetail.sections.some((s) => s.id === requestedPosition.sid)
        ? requestedPosition.sid
        : moduleDetail.sections[0]?.id || 0;
      setSectionId(restoredSectionId);
      const targetGuide =
        moduleDetail.sections.find((s) => s.id === restoredSectionId)?.guide || '';
      setGuideDraftText(readLocal(`guide:${restoredSectionId}`, targetGuide));
      setRequestedPosition(null);
      return;
    }
    if (!sectionId && moduleDetail.sections.length) {
      const firstSection = moduleDetail.sections[0];
      setSectionId(firstSection.id);
      setGuideDraftText(readLocal(`guide:${firstSection.id}`, firstSection.guide));
    }
  }, [moduleDetail?.id, moduleDetail?.sections.length, moduleId, requestedPosition]);

  useEffect(() => {
    if (!isCourseHome && !requestedPosition && moduleDetail && moduleDetail.id === moduleId && courseId) {
      const position: SavedPosition = {
        mid: moduleId,
        tab: activeTab,
        sid: sectionId,
        assignment: assignmentIndex,
      };
      writeLocal(`position:${courseId}`, position);
      setResumePosition(position);
    }
  }, [isCourseHome, requestedPosition, moduleDetail?.id, moduleId, courseId, activeTab, sectionId, assignmentIndex]);

  const updateGuideDraft = (value: string) => {
    setGuideDraftText(value);
    writeLocal(`guide:${sectionId}`, value);
  };

  const updateInstructionsDraft = (value: string) => {
    setInstructions(value);
    writeLocal(`instructions:${moduleId}`, value);
  };

  const updateNotesDraft = (value: string) => {
    setReflectionNotes(value);
    writeLocal(`notes:${moduleId}`, value);
  };

  const isGuideDirty = !!activeSection && guideDraftText !== activeSection.guide;
  const isModuleDirty =
    !!moduleDetail &&
    (instructions !== moduleDetail.instructions || reflectionNotes !== moduleDetail.notes);

  useEffect(() => {
    if (!isGuideDirty && !isModuleDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isGuideDirty, isModuleDirty]);

  const assignmentCount = moduleDetail?.questions.length || 0;
  const currentAssignmentIdx = Math.min(assignmentIndex, Math.max(0, assignmentCount - 1));

  useEffect(() => {
    if (!visible || isCourseHome || workspace !== 'coursework' || busy) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        target?.closest('input,textarea,select,[contenteditable=true]')
      ) {
        return;
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const delta = e.key === 'ArrowLeft' ? -1 : 1;
      if (activeTab === 'Assignments' && assignmentCount) {
        e.preventDefault();
        setAssignmentIndex((idx) => Math.max(0, Math.min(assignmentCount - 1, idx + delta)));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visible, isCourseHome, workspace, busy, activeTab, assignmentCount]);

  const currentQuestion = moduleDetail?.questions[currentAssignmentIdx];

  const sectionContext: TutorContext | null =
    moduleDetail && activeSection
      ? readingContext?.moduleId === moduleDetail.id &&
        readingContext.targetId === activeSection.id
        ? readingContext
        : {
            moduleId: moduleDetail.id,
            kind: 'section',
            targetId: activeSection.id,
            label: activeSection.name,
          }
      : null;

  const assignmentContext: TutorContext | null =
    moduleDetail && currentQuestion
      ? {
          moduleId: moduleDetail.id,
          kind: 'assignment',
          targetId: currentQuestion.id,
          label: `${currentQuestion.source} · ${currentQuestion.label}`,
          statement: currentQuestion.statement,
        }
      : null;

  const courseworkContext: TutorContext | null =
    moduleDetail && !isCourseHome
      ? activeTab === 'Sections' && sectionContext
        ? sectionContext
        : activeTab === 'Assignments' && assignmentContext
          ? assignmentContext
          : {
              moduleId: moduleDetail.id,
              kind: 'module',
              targetId: moduleDetail.id,
              label: `${moduleDetail.name} · ${activeTab}`,
            }
      : null;

  const autoContext = workspace === 'dojo' ? dojoContext : courseworkContext;
  const autoKey = contextKey(autoContext);

  useEffect(() => {
    setTutorAttachment(null);
    setExerciseFocus(null);
  }, [autoKey, workspace, courseId, activeTab]);

  const effectiveContext =
    workspace === 'coursework' &&
    !isCourseHome &&
    activeTab === 'Sections' &&
    exerciseFocus?.sectionId === sectionId &&
    exerciseFocus.context.moduleId === moduleDetail?.id
      ? exerciseFocus.context
      : autoContext;

  const isReadingWorkspace =
    workspace === 'coursework' && !isCourseHome && activeTab === 'Sections' && !manageMode;
  const effectiveFocusMode = visible && isReadingWorkspace && readerFocusMode;

  useEffect(() => {
    if (!isReadingWorkspace && readerFocusMode) {
      setReaderFocusMode(false);
    }
  }, [isReadingWorkspace, readerFocusMode]);

  useEffect(() => {
    onFocusModeChange(effectiveFocusMode);
    return () => onFocusModeChange(false);
  }, [effectiveFocusMode, onFocusModeChange]);

  const attachToTutor: TutorAttach = (context, excerpt, answer, mode) => {
    if (context.kind === 'exercise' || context.kind === 'assignment') {
      setExerciseFocus({ context, sectionId });
    } else {
      setExerciseFocus(null);
    }
    setTutorAttachment((previous) => ({
      context,
      excerpt,
      answer,
      mode,
      sequence: (previous?.sequence || 0) + 1,
    }));
    setIsTutorOpen(true);
  };

  const focusReading = (context: TutorContext) => {
    setReadingContext(context);
    setExerciseFocus(null);
    setTutorAttachment(null);
  };

  const focusExercise = (context: TutorContext) => {
    if (contextKey(effectiveContext) !== contextKey(context)) {
      setExerciseFocus({ context, sectionId });
      setTutorAttachment(null);
    }
  };

  useEffect(() => {
    setExportDocContent('');
    if (activeTab !== 'Consolidation' || !moduleId) return;
    let active = true;
    setExportLoading(true);
    fetch(
      `/api/modules/${moduleId}/export/${activeExportDoc}?include_solutions=${
        includeSolutions ? 'true' : 'false'
      }`,
    )
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Export failed (${res.status})`);
        }
        return res.text();
      })
      .then((text) => {
        if (active) setExportDocContent(text);
      })
      .catch((err) => {
        if (active) setError(String(err));
      })
      .finally(() => {
        if (active) setExportLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeTab, moduleId, activeExportDoc, includeSolutions, moduleDetail]);

  useEffect(() => {
    if (activeTab !== 'Consolidation' || activeExportDoc !== 'worked-problems' || !moduleId) {
      return;
    }
    let active = true;
    setWorkedProblemsLoading(true);
    api<WorkedProblemsPayload>(
      `/modules/${moduleId}/worked-problems?include_solutions=${includeSolutions ? 'true' : 'false'}`,
    )
      .then((payload) => {
        if (active) setWorkedProblemsData(payload);
      })
      .catch((err) => {
        if (active) setError(String(err));
      })
      .finally(() => {
        if (active) setWorkedProblemsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeTab, activeExportDoc, moduleId, includeSolutions, moduleDetail]);

  useEffect(() => {
    const secs = moduleDetail?.sections || [];
    if (!secs.length) {
      setReviewReformatSectionId(0);
      return;
    }
    if (!secs.some((s) => s.id === reviewReformatSectionId)) {
      const firstWithGuide = secs.find((s) => (s.guide || '').trim().length > 0) || secs[0];
      setReviewReformatSectionId(firstWithGuide.id);
    }
  }, [moduleDetail, reviewReformatSectionId]);

  const previewQuestionReformat = async (qid: number) => {
    setReformatQuestionBusyId(qid);
    setReformatQuestionError('');
    try {
      const res = await api<QuestionReformatPreview>(
        `/questions/${qid}/reformat-math-first`,
        'POST',
        { apply: false, allow_cloud: true },
      );
      setReformatQuestionPreview({ qid, data: res });
      onBudgetChange((n) => n + 1);
    } catch (err) {
      setReformatQuestionError(err instanceof Error ? err.message : String(err));
    } finally {
      setReformatQuestionBusyId(null);
    }
  };

  const applyQuestionReformat = async (qid: number, preview: QuestionReformatPreview) => {
    setReformatQuestionBusyId(qid);
    setReformatQuestionError('');
    try {
      const res = await api<QuestionReformatPreview>(
        `/questions/${qid}/reformat-math-first`,
        'POST',
        {
          apply: true,
          proposed_solution_steps: preview.after_solution_steps,
          proposed_solution: preview.after_solution,
          answer_summary: preview.answer_summary,
          common_trap: preview.common_trap,
          allow_cloud: true,
        },
      );
      setReformatQuestionPreview(null);
      if (savedAnswer?.id === qid) {
        setSavedAnswer({
          id: qid,
          text: res.after_solution,
          solution_steps: res.after_solution_steps,
          answer_summary: res.answer_summary,
          common_trap: res.common_trap,
          expected_answer: savedAnswer.expected_answer,
        });
      }
      await refreshModule();
    } catch (err) {
      setReformatQuestionError(err instanceof Error ? err.message : String(err));
    } finally {
      setReformatQuestionBusyId(null);
    }
  };

  useEffect(() => {
    if (workspace === 'coursework' && visible) {
      void refreshCourseBadges();
    }
  }, [workspace, visible]);

  useEffect(() => {
    setTutorRemediation((prev) => (prev && prev.moduleId !== moduleId ? null : prev));
  }, [moduleId, courseId]);

  useEffect(() => {
    if (!courseId || !isCourseHome || workspace !== 'coursework') return;
    let active = true;
    api<ModuleReviewBrief[]>(`/courses/${courseId}/dojo`)
      .then((list) => {
        if (active) setCourseReviews(list);
      })
      .catch((err) => {
        if (active) setError(String(err));
      });
    return () => {
      active = false;
    };
  }, [courseId, isCourseHome, workspace]);

  function downloadUrl(url: string, filename: string) {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  async function openQuestionEditor(question: Question) {
    let existingSolution = '';
    if (question.has_solution) {
      const res = await api<{ solution: string }>(
        `/modules/${moduleId}/questions/${question.id}/solution`,
      );
      existingSolution = res.solution;
    }
    setQuestionEditDraft({
      id: question.id,
      source: question.source === 'Quiz' ? 'Quiz' : 'Homework',
      label: question.label,
      group_name: question.group_name,
      statement: question.statement,
      solution: existingSolution,
    });
    setSolutionEditQuestionId(0);
  }

  const currentCourse = courses.find((c) => c.id === courseId);
  const filter = currentCourse?.status ?? emptyFilter;
  const filteredCourses = courses.filter((c) => c.status === filter);
  const completed = filter === 'completed';
  const dueReviewCount = courseReviews.filter(
    (entry) =>
      entry.question_count > 0 &&
      (entry.questions_due > 0 || (!!entry.due && entry.due <= utcToday())),
  ).length;

  return (
    <div
      className={`shell with-tutor ${isTutorOpen ? 'tutor-open' : 'tutor-closed'}${
        isReadingWorkspace ? ' reading-workspace' : ''
      }${effectiveFocusMode ? ' reader-focus-mode' : ''}`}
    >
      <aside aria-label="Course navigation">
        <div className="course-rail-title">Learning workspace</div>
        <p className="muted">Courses & modules</p>

        <div className="workspace-switch">
          <button
            disabled={busy}
            aria-pressed={workspace === 'coursework'}
            className={workspace === 'coursework' ? 'active' : ''}
            onClick={() => setWorkspace('coursework')}
          >
            ▤ Coursework
          </button>
          <button
            disabled={busy || !courseId}
            aria-pressed={workspace === 'dojo'}
            className={workspace === 'dojo' ? 'active' : ''}
            onClick={() => {
              setDojoShortcutModuleId(0);
              setWorkspace('dojo');
            }}
          >
            ◎ Practice Dojo
          </button>
        </div>

        <div className="sidebar-section-head">
          <h3>Courses</h3>
          {currentCourse && (
            <ReviewTaskBadge
              openCount={currentCourse.open_review_task_count}
              p0Count={currentCourse.open_p0_review_task_count}
            />
          )}
        </div>
        <div className="workspace-switch" role="group" aria-label="Course status">
          {(['current', 'completed'] as const).map((status) => (
            <button key={status} disabled={busy} aria-pressed={filter === status}
              className={filter === status ? 'active' : ''}
              onClick={() => {
                if (filter !== status || !courseId)
                  selectCourse(courses.filter((c) => c.status === status).at(-1)?.id ?? 0, status);
              }}>
              {status === 'current' ? 'Current' : 'Completed'}
            </button>
          ))}
        </div>
        {!filteredCourses.length && <p role="status">
          {completed ? 'No completed courses.' : 'No current courses. Start a new course or reopen one in Completed.'}
        </p>}
        <select
          aria-label="Select course"
          value={courseId}
          disabled={busy}
          onChange={(e) => {
            selectCourse(Number(e.target.value), filter);
          }}
        >
          <option value={0}>Choose a course</option>
          {filteredCourses.map((course) => (
            <option key={course.id} value={course.id}>
              {course.name}
              {(course.open_p0_review_task_count || 0) > 0
                ? ` (${course.open_p0_review_task_count} P0)`
                : (course.open_review_task_count || 0) > 0
                  ? ` (${course.open_review_task_count} review)`
                  : ''}
            </option>
          ))}
        </select>
        {currentCourse && (
          <div className="action-row">
            {completed && <strong className="course-completed" role="status">✓ Completed</strong>}
            <button disabled={busy} className="secondary" onClick={() => void runAction(async () => {
              const status = completed ? 'current' : 'completed';
              await api(`/courses/${courseId}/status`, 'PUT', { status });
              setCourses((list) => list.map((c) => c.id === courseId ? { ...c, status } : c));
              selectCourse(courseId, status);
              onBudgetChange((n) => n + 1);
            })}>{completed ? 'Reopen' : 'Mark complete'}</button>
          </div>
        )}

        <details className="rail-add">
          <summary>＋ New course</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runAction(async () => {
                const created = await api<{ id: number }>('/courses', 'POST', {
                  name: newCourseName,
                });
                setCourses(await api<Course[]>('/courses'));
                selectCourse(created.id);
                setWorkspace('coursework');
                setNewCourseName('');
              });
            }}
          >
            <input
              placeholder="New course"
              required
              value={newCourseName}
              onChange={(e) => setNewCourseName(e.target.value)}
            />
            <button disabled={busy}>Add course</button>
          </form>
        </details>

        {currentCourse && (
          <details className="rail-add rail-manage">
            <summary>Manage course</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await api(`/courses/${currentCourse.id}`, 'PATCH', {
                    name: courseRenameDraft,
                  });
                  setCourses(await api<Course[]>('/courses'));
                });
              }}
            >
              <input
                aria-label="Rename course"
                required
                value={courseRenameDraft}
                onChange={(e) => setCourseRenameDraft(e.target.value)}
              />
              <button disabled={busy || !courseRenameDraft.trim()}>Rename course</button>
            </form>
            <div className="rail-danger-row">
              <ConfirmDeleteButton
                label="Delete course"
                itemName={currentCourse.name}
                disabled={busy}
                onConfirm={() =>
                  runAction(async () => {
                    await api(`/courses/${currentCourse.id}`, 'DELETE');
                    clearLocal(`position:${currentCourse.id}`);
                    setCourses(await api<Course[]>('/courses'));
                    selectCourse(0, filter);
                  })
                }
              />
            </div>
          </details>
        )}

        {courseId > 0 && workspace === 'coursework' && (
          <>
            <button
              className={`nav ${isCourseHome ? 'active' : ''}`}
              onClick={() => setIsCourseHome(true)}
            >
              Course home
            </button>

            <h3>Modules</h3>
            <span className="sr-only" aria-live="polite" role="status">
              {reorderAnnouncement}
            </span>
            {modules.map((mod, idx) => {
              const isDragging = draggedModuleId === mod.id;
              const isDropBefore =
                dropTarget?.moduleId === mod.id && dropTarget.position === 'before';
              const isDropAfter =
                dropTarget?.moduleId === mod.id && dropTarget.position === 'after';
              const canReorder = modules.length > 1 && !busy && !reorderingModules;
              return (
                <div
                  className={`module-node${moduleId === mod.id ? ' expanded' : ''}${
                    isDragging ? ' dragging' : ''
                  }${isDropBefore ? ' drop-before' : ''}${isDropAfter ? ' drop-after' : ''}`}
                  key={mod.id}
                  data-module-id={mod.id}
                  onDragOver={(e) => handleModuleDragOver(e, mod.id)}
                  onDragLeave={(e) => handleModuleDragLeave(e, mod.id)}
                  onDrop={(e) => handleModuleDrop(e, mod.id)}
                >
                  <div
                    className={`module-node-row${moduleId === mod.id ? ' active' : ''}`}
                    draggable={canReorder}
                    onDragStart={(e) => handleModuleDragStart(e, mod.id)}
                    onDragEnd={handleModuleDragEnd}
                  >
                    <span
                      className={`module-drag-handle${canReorder ? '' : ' disabled'}`}
                      role="img"
                      tabIndex={canReorder ? 0 : -1}
                      aria-label={`Drag to reorder ${mod.name}`}
                      title={
                        canReorder
                          ? `Drag to reorder ${mod.name} (Alt+↑ / Alt+↓)`
                          : `Drag to reorder ${mod.name}`
                      }
                      onKeyDown={(e) => handleModuleKeyDown(e, idx, 'handle')}
                    >
                      ⋮⋮
                    </span>
                    <button
                      disabled={busy}
                      aria-expanded={moduleId === mod.id}
                      className={moduleId === mod.id ? 'nav active' : 'nav'}
                      onClick={() => openCourseModule(mod.id)}
                      onKeyDown={(e) => handleModuleKeyDown(e, idx, 'button')}
                    >
                      <span className="nav-module-label">
                        <span>{mod.name}</span>
                        <ReviewTaskBadge
                          openCount={mod.open_review_task_count}
                          p0Count={mod.open_p0_review_task_count}
                        />
                      </span>
                      <span aria-hidden="true">{moduleId === mod.id ? '⌄' : '›'}</span>
                    </button>
                  </div>
                  {!isCourseHome && moduleId === mod.id && moduleDetail && (
                    <div className="module-children">
                      <small>
                        {moduleDetail.sections.filter((s) => s.guide.trim()).length}/
                        {moduleDetail.sections.length} guides ready
                      </small>
                      <button
                        className={activeTab === 'Ingestion' ? 'child-active' : ''}
                        onClick={() => {
                          setManageMode(true);
                          setActiveTab('Ingestion');
                        }}
                      >
                        Prepare & sources
                      </button>
                      {moduleDetail.sections.map((sec) => (
                        <button
                          key={sec.id}
                          disabled={busy}
                          className={
                            activeTab === 'Sections' && sectionId === sec.id ? 'child-active' : ''
                          }
                          onClick={() => {
                            if (sectionId === sec.id) {
                              setManageMode(false);
                              setActiveTab('Sections');
                              return;
                            }
                            selectSection(sec.id);
                          }}
                        >
                          ▤ {sec.name}
                        </button>
                      ))}
                      {['Assignments', 'Consolidation', 'Reflect'].map((tabKey) => (
                        <button
                          key={tabKey}
                          className={activeTab === tabKey ? 'child-active' : ''}
                          onClick={() => setActiveTab(tabKey)}
                        >
                          {STAGE_LABELS[tabKey]}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            <details className="rail-add">
              <summary>＋ New module</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAction(async () => {
                    const created = await api<{ id: number }>(
                      `/courses/${courseId}/modules`,
                      'POST',
                      { name: newModuleName },
                    );
                    setModules(await api<Named[]>(`/courses/${courseId}/modules`));
                    setModulesRevision((n) => n + 1);
                    onBudgetChange((n) => n + 1);
                    openCourseModule(created.id);
                    setManageMode(true);
                    setActiveTab('Ingestion');
                    setNewModuleName('');
                  });
                }}
              >
                <input
                  placeholder="New module"
                  required
                  value={newModuleName}
                  onChange={(e) => setNewModuleName(e.target.value)}
                />
                <button disabled={busy}>Add module</button>
              </form>
            </details>
          </>
        )}
      </aside>

      <div className="coursework-pane" hidden={workspace !== 'coursework'}>
        <main>
          <header>
            <span className="eyebrow">
              COURSES / {currentCourse?.name || 'LEARNING WORKSPACE'}
            </span>
            <h1>
              {isCourseHome
                ? currentCourse?.name || 'Your learning workspace'
                : moduleDetail?.name || 'Loading module…'}
            </h1>
            <p className="muted">
              {moduleDetail && !isCourseHome
                ? `${moduleDetail.status} · ${
                    moduleDetail.due ? `Next review ${moduleDetail.due}` : 'No review scheduled'
                  }`
                : !courseId
                  ? 'Select a course to begin'
                  : modules.length
                    ? `${modules.length} ${modules.length === 1 ? 'module' : 'modules'} · choose one below to continue`
                    : modulesLoadedFor === courseId
                      ? 'No modules yet'
                      : 'Loading modules…'}
            </p>
            {moduleDetail && !isCourseHome && (activeTab !== 'Sections' || manageMode) && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setDojoShortcutModuleId(moduleDetail.id);
                  setWorkspace('dojo');
                }}
              >
                Review this module in Dojo →
              </button>
            )}
          </header>

          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}

          {isCourseHome ? (
            <>
              <section className="panel course-home">
                <span className="eyebrow">CONTINUE LEARNING</span>
                <h2>
                  {resumePosition && modules.some((mod) => mod.id === resumePosition.mid)
                    ? modules.find((mod) => mod.id === resumePosition.mid)?.name
                    : courseId
                      ? 'Choose your next module'
                      : 'Choose a course'}
                </h2>
                {resumePosition && modules.some((mod) => mod.id === resumePosition.mid) ? (
                  <>
                    <p>
                      Resume {STAGE_LABELS[resumePosition.tab] || resumePosition.tab}
                      {resumePosition.tab === 'Assignments'
                        ? ` · question ${resumePosition.assignment + 1}`
                        : ''}
                    </p>
                    <button onClick={() => restorePosition(resumePosition)}>
                      Resume learning →
                    </button>
                  </>
                ) : (
                  <p className="muted">
                    {courseId
                      ? modules.length
                        ? 'Pick a module from the list below to begin.'
                        : modulesLoadedFor === courseId
                          ? 'Add a module from the sidebar to begin.'
                          : 'Loading modules…'
                      : 'Select a course and module to begin.'}
                  </p>
                )}
                <p>
                  {dueReviewCount} reviews due ·{' '}
                  {courseReviews.filter((entry) => entry.active_session !== null).length} in
                  progress
                </p>
                <button
                  disabled={!courseId}
                  className="secondary"
                  onClick={() => {
                    setDojoShortcutModuleId(0);
                    setWorkspace('dojo');
                  }}
                >
                  Open Practice Dojo →
                </button>
              </section>

              {courseId > 0 && (
                <section className="panel course-exams-panel" aria-label="Course exam dates">
                  <div className="panel-head-row">
                    <div>
                      <span className="eyebrow">EXAM SCHEDULE</span>
                      <h2>Exam Dates</h2>
                    </div>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        setEditingCourseExamId(null);
                        setCourseExamTitle('');
                        const d = new Date();
                        d.setUTCDate(d.getUTCDate() + 14);
                        setCourseExamDate(d.toISOString().slice(0, 10));
                        setCourseExamModuleIds([]);
                        setCourseExamFormOpen((prev) => !prev);
                      }}
                    >
                      {courseExamFormOpen && editingCourseExamId === null
                        ? 'Close'
                        : '+ Add Exam Date'}
                    </button>
                  </div>

                  {courseExamFormOpen && (
                    <form
                      className="course-exam-inline-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void runAction(async () => {
                          if (editingCourseExamId !== null) {
                            await api(`/exams/${editingCourseExamId}`, 'PATCH', {
                              title: courseExamTitle.trim(),
                              exam_date: courseExamDate,
                              module_ids: courseExamModuleIds,
                            });
                          } else {
                            await api(`/courses/${courseId}/exams`, 'POST', {
                              title: courseExamTitle.trim(),
                              exam_date: courseExamDate,
                              module_ids: courseExamModuleIds,
                            });
                          }
                          setCourseExams(await api<CourseExam[]>(`/courses/${courseId}/exams`));
                          setCourseExamFormOpen(false);
                          setEditingCourseExamId(null);
                          onBudgetChange((n) => n + 1);
                        });
                      }}
                    >
                      <div className="inline-form-grid">
                        <label>
                          Exam title
                          <input
                            aria-label="Course exam title"
                            placeholder="e.g., Midterm 1"
                            value={courseExamTitle}
                            onChange={(e) => setCourseExamTitle(e.target.value)}
                            required
                          />
                        </label>
                        <label>
                          Exam date
                          <input
                            type="date"
                            aria-label="Course exam date"
                            value={courseExamDate}
                            onChange={(e) => setCourseExamDate(e.target.value)}
                            required
                          />
                        </label>
                      </div>
                      {modules.length > 0 && (
                        <fieldset className="cc-exam-module-fieldset">
                          <legend>Module scope (leave unchecked for all modules)</legend>
                          <div className="cc-exam-module-checks">
                            {modules.map((mod) => (
                              <label key={mod.id} className="cc-exam-check-label">
                                <input
                                  type="checkbox"
                                  checked={courseExamModuleIds.includes(mod.id)}
                                  onChange={() =>
                                    setCourseExamModuleIds((prev) =>
                                      prev.includes(mod.id)
                                        ? prev.filter((id) => id !== mod.id)
                                        : [...prev, mod.id],
                                    )
                                  }
                                />
                                <span>{mod.name}</span>
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      )}
                      <div className="action-row">
                        <button type="submit" disabled={busy || !courseExamTitle.trim()}>
                          {editingCourseExamId !== null ? 'Update Exam Date' : 'Save Exam Date'}
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => {
                            setCourseExamFormOpen(false);
                            setEditingCourseExamId(null);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}

                  {courseExams.length > 0 ? (
                    <div className="cc-exams-list">
                      {courseExams.map((ex) => {
                        const todayMs = Date.parse(`${utcToday()}T00:00:00Z`);
                        const exMs = Date.parse(`${ex.exam_date}T00:00:00Z`);
                        const days = Math.round((exMs - todayMs) / 86400000);
                        const scopeLabel =
                          ex.module_ids.length === 0
                            ? `All modules (${modules.length})`
                            : modules
                                .filter((m) => ex.module_ids.includes(m.id))
                                .map((m) => m.name)
                                .join(', ');
                        return (
                          <article key={ex.id} className="cc-exam-card">
                            <div className="cc-exam-card-main">
                              <div className="question-meta">
                                <span className={`pill ${days < 0 ? 'neutral' : 'caution'}`}>
                                  {days < 0 ? 'Past exam' : formatExamCountdown(days)}
                                </span>
                                <span className="pill neutral">{ex.exam_date}</span>
                              </div>
                              <strong className="cc-exam-headline">{ex.title}</strong>
                              <p className="muted cc-exam-submeta">Scope: {scopeLabel || 'None'}</p>
                            </div>
                            <div className="cc-exam-actions">
                              <button
                                type="button"
                                className="secondary"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(async () => {
                                    const created = await api<{ id: number }>(
                                      `/courses/${courseId}/dojo/interleaved-sessions`,
                                      'POST',
                                      {
                                        module_ids: ex.module_ids,
                                        quota: 5,
                                        mode: 'cold_start_sparring',
                                        hide_module_cues: true,
                                        replace_active: true,
                                      },
                                    );
                                    setWorkspace('dojo');
                                    setDojoShortcutModuleId(0);
                                    setDojoLaunchCommand((prev) => ({
                                      seq: (prev?.seq || 0) + 1,
                                      sessionId: created.id,
                                      moduleId: null,
                                    }));
                                  })
                                }
                              >
                                Practice Exam Modules →
                              </button>
                              <button
                                type="button"
                                className="reader-quiet"
                                disabled={busy}
                                onClick={() => {
                                  setEditingCourseExamId(ex.id);
                                  setCourseExamTitle(ex.title);
                                  setCourseExamDate(ex.exam_date);
                                  setCourseExamModuleIds([...ex.module_ids]);
                                  setCourseExamFormOpen(true);
                                }}
                              >
                                Edit
                              </button>
                              <ConfirmDeleteButton
                                label="Delete"
                                itemName={ex.title}
                                disabled={busy}
                                onConfirm={() =>
                                  runAction(async () => {
                                    await api(`/exams/${ex.id}`, 'DELETE');
                                    setCourseExams(
                                      await api<CourseExam[]>(`/courses/${courseId}/exams`),
                                    );
                                    onBudgetChange((n) => n + 1);
                                  })
                                }
                              />
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="muted cc-exam-empty">
                      No exam dates added for this course yet.
                    </p>
                  )}
                </section>
              )}

              {courseId > 0 && (
                <section className="panel">
                  <h2>Course modules</h2>
                  {modules.length ? (
                    modules.map((mod) => {
                      const reviewEntry = courseReviews.find((entry) => entry.id === mod.id);
                      return (
                        <button
                          key={mod.id}
                          className="nav course-home-module"
                          onClick={() => openCourseModule(mod.id)}
                        >
                          <span className="nav-module-label">
                            <span>
                              {mod.name} · {reviewEntry?.status || 'Not reviewed'}
                            </span>
                            <ReviewTaskBadge
                              openCount={
                                reviewEntry?.open_review_task_count ?? mod.open_review_task_count
                              }
                              p0Count={
                                reviewEntry?.open_p0_review_task_count ??
                                mod.open_p0_review_task_count
                              }
                            />
                          </span>
                          <span aria-hidden="true">→</span>
                        </button>
                      );
                    })
                  ) : (
                    <p>
                      {modulesLoadedFor === courseId
                        ? 'No modules yet. Add one from the sidebar.'
                        : 'Loading modules…'}
                    </p>
                  )}
                </section>
              )}
            </>
          ) : !moduleDetail ? (
            <section className="panel">Loading module…</section>
          ) : (
            <>
              <nav>
                {WORKSPACE_TABS.map((tabKey) => (
                  <button
                    key={tabKey}
                    className={activeTab === tabKey ? 'selected' : ''}
                    onClick={() => {
                      setActiveTab(tabKey);
                      setManageMode(tabKey === 'Ingestion');
                    }}
                  >
                    {STAGE_LABELS[tabKey]}
                  </button>
                ))}
              </nav>

              <div className="action-row">
                {activeTab !== 'Sections' && (
                  <button className="secondary" onClick={() => setIsCourseHome(true)}>
                    ← Course home
                  </button>
                )}
                <button
                  className="secondary"
                  aria-pressed={manageMode}
                  onClick={() => setManageMode((prev) => !prev)}
                >
                  {manageMode ? 'Study mode' : 'Manage content'}
                </button>
                {(isGuideDirty || isModuleDirty) && (
                  <span role="status" className="pill caution">
                    Local draft · not published
                  </span>
                )}
              </div>

              {(manageMode || activeTab === 'Ingestion') && !aiConfigured && (
                <p className="muted" role="note" style={{ marginBottom: 12 }}>
                  AI is not configured on the backend (set OPENAI_API_KEY and PERSONAL_OS_MODEL).
                </p>
              )}

              {activeTab === 'Ingestion' && (
                <section className="panel">
                  <h2>Weekly instructions</h2>
                  <BundleImport
                    key={`${moduleId}-bundle`}
                    courseId={courseId}
                    moduleId={moduleId}
                    onImported={async () => {
                      await refreshCourseBadges(courseId, moduleId);
                      setSourcesRefreshKey((n) => n + 1);
                    }}
                  />
                  <Sources
                    key={`${moduleId}-sources-${sourcesRefreshKey}`}
                    mid={moduleId}
                    sections={moduleDetail.sections}
                    onUsage={() => onBudgetChange((n) => n + 1)}
                    onChange={refreshModule}
                    onPlan={setProposedPlan}
                    onGuide={(text, id) => {
                      const target = moduleDetail.sections.find((s) => s.id === id);
                      if (!target) return;
                      const prior = readLocal(`guide:${id}`, target.guide);
                      const draft = prior.trim() ? `${prior}\n\n${text}` : text;
                      selectSection(id);
                      setGuideDraftText(draft);
                      writeLocal(`guide:${id}`, draft);
                      setManageMode(true);
                      setIsEditingGuide(true);
                    }}
                  />

                  <p>
                    Paste Canvas instructions here. Optional AI can propose a section plan from
                    pasted text. Upload reading screenshots and PDFs in the Source library above,
                    or paste instructions here.
                  </p>
                  <textarea
                    rows={10}
                    value={instructions}
                    onChange={(e) => updateInstructionsDraft(e.target.value)}
                  />
                  <button
                    disabled={busy}
                    onClick={() =>
                      runAction(async () => {
                        await api(`/modules/${moduleId}`, 'PUT', {
                          instructions,
                          notes: reflectionNotes,
                        });
                        clearLocal(`instructions:${moduleId}`);
                        clearLocal(`notes:${moduleId}`);
                        await refreshModule();
                      })
                    }
                  >
                    Save instructions
                  </button>{' '}
                  <button
                    disabled={busy || !instructions.trim()}
                    onClick={() => runAction(() => askModuleAI('plan', instructions))}
                  >
                    Propose section plan
                  </button>

                  {proposedPlan && (
                    <div className="entry">
                      <h3>Proposed plan — verify against Canvas</h3>
                      {proposedPlan.sections.map((sec, idx) => (
                        <p key={idx}>
                          {sec.name}: {sec.assigned_problems.join(', ') || 'No problems listed'}
                        </p>
                      ))}
                      {proposedPlan.uncertainties.map((warning, idx) => (
                        <p key={idx}>{warning}</p>
                      ))}
                      <p>Verify the plan before creating sections. Existing sections are preserved.</p>
                      <button
                        disabled={busy || !proposedPlan.sections.length}
                        onClick={() =>
                          runAction(async () => {
                            await api(`/modules/${moduleId}/approve-plan`, 'POST', {
                              sections: proposedPlan.sections,
                            });
                            setProposedPlan(null);
                            await refreshModule();
                          })
                        }
                      >
                        Approve plan and create sections
                      </button>
                    </div>
                  )}

                  <h3>Sections</h3>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runAction(async () => {
                        await api(`/modules/${moduleId}/sections`, 'POST', {
                          name: newSectionName,
                        });
                        setNewSectionName('');
                        await refreshModule();
                      });
                    }}
                  >
                    <input
                      required
                      placeholder="Section name"
                      value={newSectionName}
                      onChange={(e) => setNewSectionName(e.target.value)}
                    />
                    <button disabled={busy}>Add section</button>
                  </form>

                  {moduleDetail.sections.map((sec) => (
                    <div className="entry section-row" key={sec.id}>
                      {renamingSectionId === sec.id ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void runAction(async () => {
                              await api(`/sections/${sec.id}`, 'PATCH', {
                                name: sectionRenameDraft,
                              });
                              setRenamingSectionId(null);
                              setSectionRenameDraft('');
                              await refreshModule();
                            });
                          }}
                        >
                          <input
                            aria-label="Rename section"
                            required
                            value={sectionRenameDraft}
                            onChange={(e) => setSectionRenameDraft(e.target.value)}
                          />
                          <div className="action-row">
                            <button disabled={busy || !sectionRenameDraft.trim()}>
                              Save section name
                            </button>
                            <button
                              type="button"
                              className="reader-quiet"
                              onClick={() => {
                                setRenamingSectionId(null);
                                setSectionRenameDraft('');
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <div className="section-row-content">
                          <div>
                            <strong>{sec.name}</strong>
                            <p className="muted" style={{ margin: '2px 0 0' }}>
                              {sec.assigned_problems.join(', ') ||
                                'No assigned references recorded'}
                            </p>
                          </div>
                          <div className="inline-crud-row">
                            <button
                              type="button"
                              className="reader-quiet"
                              disabled={busy}
                              onClick={() => {
                                setRenamingSectionId(sec.id);
                                setSectionRenameDraft(sec.name);
                              }}
                            >
                              Rename
                            </button>
                            <ConfirmDeleteButton
                              label="Delete section"
                              itemName={sec.name}
                              disabled={busy}
                              onConfirm={() =>
                                runAction(async () => {
                                  await api(`/sections/${sec.id}`, 'DELETE');
                                  clearLocal(`guide:${sec.id}`);
                                  if (sectionId === sec.id) {
                                    setSectionId(0);
                                  }
                                  await refreshModule();
                                })
                              }
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  ))}

                  <details className="management">
                    <summary>Manage module</summary>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void runAction(async () => {
                          await api(`/modules/${moduleId}`, 'PATCH', {
                            name: moduleRenameDraft,
                          });
                          setModules(await api<Named[]>(`/courses/${courseId}/modules`));
                          setModulesRevision((n) => n + 1);
                          onBudgetChange((n) => n + 1);
                          await refreshModule();
                        });
                      }}
                    >
                      <label>
                        Module name
                        <input
                          aria-label="Rename module"
                          required
                          value={moduleRenameDraft}
                          onChange={(e) => setModuleRenameDraft(e.target.value)}
                        />
                      </label>
                      <button disabled={busy || !moduleRenameDraft.trim()}>Rename module</button>
                    </form>
                    <div className="action-row">
                      <ConfirmDeleteButton
                        label="Delete module"
                        itemName={moduleDetail.name}
                        disabled={busy}
                        onConfirm={() =>
                          runAction(async () => {
                            await api(`/modules/${moduleId}`, 'DELETE');
                            clearLocal(`instructions:${moduleId}`);
                            clearLocal(`notes:${moduleId}`);
                            setModules(await api<Named[]>(`/courses/${courseId}/modules`));
                            setModulesRevision((n) => n + 1);
                            onBudgetChange((n) => n + 1);
                            setModuleId(0);
                            setModuleDetail(null);
                            setIsCourseHome(true);
                          })
                        }
                      />
                    </div>
                  </details>
                </section>
              )}

              {activeTab === 'Sections' && (
                <section className="panel reading-section">
                  <ModuleReviewTasksStrip
                    tasks={moduleDetail.review_tasks || []}
                    busy={busy}
                    onOpenGuide={handleOpenTaskGuide}
                    onReverify={(task) => void runAction(() => handleReverifyTask(task))}
                    onDismiss={(task) => void runAction(() => handleDismissTask(task))}
                  />
                  {!activeSection && (
                    <div className="reading-section-header">
                      <label htmlFor="reading-section-select" className="muted">
                        Section
                      </label>
                      <select
                        id="reading-section-select"
                        value={sectionId}
                        onChange={(e) => selectSection(Number(e.target.value))}
                      >
                        <option value={0}>Select a section</option>
                        {moduleDetail.sections.map((sec) => (
                          <option key={sec.id} value={sec.id}>
                            {sec.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {activeSection && (
                    <>
                      {manageMode && (
                        <>
                          <p>
                            Assigned textbook references:{' '}
                            {activeSection.assigned_problems.join(', ') || 'None recorded'}
                          </p>
                          <div className="action-row">
                            <button
                              className={!isEditingGuide ? 'choice selected-choice' : 'choice'}
                              onClick={() => setIsEditingGuide(false)}
                            >
                              Read
                            </button>
                            <button
                              className={isEditingGuide ? 'choice selected-choice' : 'choice'}
                              onClick={() => {
                                setManageMode(true);
                                setIsEditingGuide(true);
                              }}
                            >
                              Edit guide
                            </button>
                          </div>

                          {isEditingGuide && (
                            <div className="guide-editor">
                              <textarea
                                rows={12}
                                value={guideDraftText}
                                onChange={(e) => updateGuideDraft(e.target.value)}
                                placeholder="Paste or write Markdown; use $...$ or $$...$$ for math."
                              />
                              <button
                                disabled={busy}
                                onClick={() =>
                                  runAction(async () => {
                                    await api(`/sections/${sectionId}`, 'PUT', {
                                      guide: guideDraftText,
                                    });
                                    clearLocal(`guide:${sectionId}`);
                                    await refreshModule();
                                    setIsEditingGuide(false);
                                  })
                                }
                              >
                                Save guide
                              </button>
                            </div>
                          )}

                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() =>
                              runAction(async () => {
                                setGuideRevisions(
                                  await api(`/sections/${sectionId}/revisions`),
                                );
                              })
                            }
                          >
                            Show previous versions
                          </button>

                          {guideRevisions.map((rev) => (
                            <details key={rev.id}>
                              <summary>
                                {rev.created} · revision {rev.id}
                              </summary>
                              <MathText>{rev.guide || 'Empty guide'}</MathText>
                              <button
                                onClick={() => {
                                  updateGuideDraft(rev.guide);
                                  setIsEditingGuide(true);
                                }}
                              >
                                Load into editable draft
                              </button>
                            </details>
                          ))}
                        </>
                      )}

                      <InteractiveGuide
                        key={`${moduleId}-${sectionId}`}
                        mid={moduleId}
                        sid={sectionId}
                        sections={moduleDetail.sections.map((s) => ({ id: s.id, name: s.name }))}
                        onSelectSection={selectSection}
                        guide={activeSection.guide}
                        manage={manageMode}
                        assigned={activeSection.assigned_problems}
                        linkedQuestions={moduleDetail.questions.filter(
                          (q) => q.is_original === 1 && q.section_id === activeSection.id,
                        )}
                        onPracticeInDojo={() => {
                          setReaderFocusMode(false);
                          setDojoShortcutModuleId(moduleDetail.id);
                          setWorkspace('dojo');
                        }}
                        focusMode={effectiveFocusMode}
                        onToggleFocusMode={() => setReaderFocusMode((prev) => !prev)}
                        onUsage={() => onBudgetChange((n) => n + 1)}
                        onAttach={attachToTutor}
                        onContext={focusExercise}
                        onReadingContext={focusReading}
                        visible={
                          visible &&
                          workspace === 'coursework' &&
                          !isCourseHome &&
                          activeTab === 'Sections'
                        }
                        onContinue={() => {
                          const nextSection =
                            moduleDetail.sections[
                              moduleDetail.sections.findIndex((s) => s.id === sectionId) + 1
                            ];
                          if (nextSection) {
                            selectSection(nextSection.id);
                          } else {
                            setActiveTab('Assignments');
                          }
                        }}
                        continueLabel={
                          moduleDetail.sections.findIndex((s) => s.id === sectionId) <
                          moduleDetail.sections.length - 1
                            ? 'Next section'
                            : 'Continue to practice'
                        }
                        helpRevision={helpRevision}
                        onGuideUpdated={async () => {
                          clearLocal(`guide:${sectionId}`);
                          const refreshed = await api<Module>(`/modules/${moduleId}`);
                          setModuleDetail(refreshed);
                          const updatedSec = refreshed.sections.find((s) => s.id === sectionId);
                          if (updatedSec) {
                            setGuideDraftText(updatedSec.guide);
                          }
                        }}
                      />

                      {manageMode && (
                        <>
                          <p className="muted">
                            Upload files or draft from an existing PDF or screenshot in{' '}
                            <button
                              className="reader-quiet"
                              onClick={() => {
                                setManageMode(true);
                                setActiveTab('Ingestion');
                              }}
                            >
                              Prepare
                            </button>
                            .
                          </p>
                          <details className="management">
                            <summary>Draft guide from pasted source text</summary>
                            <textarea
                              value={aiInput}
                              onChange={(e) => setAiInput(e.target.value)}
                              placeholder="Paste authorized source text for a draft guide."
                            />
                            <button
                              disabled={busy || !aiInput.trim()}
                              onClick={() => runAction(() => askModuleAI('guide', aiInput))}
                            >
                              Draft guide
                            </button>
                            {aiOutput && (
                              <article>
                                <MathText>{aiOutput}</MathText>
                                {!showPasteAppendDiff ? (
                                  <button
                                    type="button"
                                    onClick={() => setShowPasteAppendDiff(true)}
                                  >
                                    Preview diff & append to draft
                                  </button>
                                ) : (
                                  <div className="proposal-card manual-append-diff">
                                    <div className="proposal-header">
                                      <strong>Preview manual guide append</strong>
                                      <span className="proposal-status-badge status-pending">
                                        Review diff
                                      </span>
                                    </div>
                                    <LineDiffPreview
                                      beforeText={guideDraftText}
                                      afterText={
                                        guideDraftText.trim()
                                          ? `${guideDraftText}\n\n${aiOutput}`
                                          : aiOutput
                                      }
                                      ariaLabel="Manual guide edit diff preview"
                                    />
                                    <div className="proposal-actions">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          updateGuideDraft(
                                            guideDraftText.trim()
                                              ? `${guideDraftText}\n\n${aiOutput}`
                                              : aiOutput,
                                          );
                                          setIsEditingGuide(true);
                                          setShowPasteAppendDiff(false);
                                        }}
                                      >
                                        Confirm append to draft
                                      </button>
                                      <button
                                        type="button"
                                        className="secondary"
                                        onClick={() => setShowPasteAppendDiff(false)}
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </article>
                            )}
                          </details>
                        </>
                      )}
                    </>
                  )}
                </section>
              )}

              {activeTab === 'Assignments' && (
                <section className="panel">
                  <h2>Assignments</h2>
                  <p className="muted">
                    Review one question at a time. Use ← / → to navigate.
                  </p>

                  {manageMode && (
                    <details className="management">
                      <summary>Import or add questions</summary>
                      <p>
                        Extract original questions in{' '}
                        <button
                          className="reader-quiet"
                          onClick={() => {
                            setManageMode(true);
                            setActiveTab('Ingestion');
                          }}
                        >
                          Prepare
                        </button>
                        , or enter authorized questions manually here. No generated questions.
                      </p>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void runAction(async () => {
                            await api(`/modules/${moduleId}/questions`, 'POST', {
                              source: newQuestionSource,
                              label: newQuestionLabel,
                              group_name: newQuestionGroup,
                              statement: newQuestionStatement,
                              solution: newQuestionSolution,
                            });
                            setNewQuestionLabel('');
                            setNewQuestionStatement('');
                            setNewQuestionSolution('');
                            await refreshModule();
                          });
                        }}
                      >
                        <select
                          value={newQuestionSource}
                          onChange={(e) => setNewQuestionSource(e.target.value)}
                        >
                          <option>Homework</option>
                          <option>Quiz</option>
                        </select>
                        <input
                          required
                          placeholder="Question reference (e.g. HW 1)"
                          value={newQuestionLabel}
                          onChange={(e) => setNewQuestionLabel(e.target.value)}
                        />
                        <input
                          required
                          placeholder="Related problem group"
                          value={newQuestionGroup}
                          onChange={(e) => setNewQuestionGroup(e.target.value)}
                        />
                        <textarea
                          required
                          rows={4}
                          placeholder="Original question (Markdown / math)"
                          value={newQuestionStatement}
                          onChange={(e) => setNewQuestionStatement(e.target.value)}
                        />
                        <textarea
                          rows={4}
                          placeholder="Known solution (optional)"
                          value={newQuestionSolution}
                          onChange={(e) => setNewQuestionSolution(e.target.value)}
                        />
                        <button disabled={busy}>Save question</button>
                      </form>
                    </details>
                  )}

                  <Pager
                    count={assignmentCount}
                    index={currentAssignmentIdx}
                    select={setAssignmentIndex}
                    statuses={moduleDetail.questions.map((q) =>
                      q.has_solution ? 'saved' : 'Pending',
                    )}
                    busy={busy}
                  />

                  {moduleDetail.questions
                    .slice(currentAssignmentIdx, currentAssignmentIdx + 1)
                    .map((question) => (
                      <div className="entry question-card" key={question.id}>
                        <div className="question-meta">
                          <span className="pill">{question.source}</span>
                          <span className="pill neutral">{question.group_name}</span>
                          {question.label.includes('wording unverified') && (
                            <span className="pill caution">Wording unverified</span>
                          )}
                          {question.answer_provenance && (
                            <span className={`pill ${provenanceClass(question.answer_provenance)}`}>
                              {provenanceLabel(question.answer_provenance)}
                            </span>
                          )}
                        </div>
                        <h3>{question.label.replace(/\s*\(wording unverified\)/i, '')}</h3>
                        <MathText>{question.statement}</MathText>
                        <TutorActions
                          context={{
                            moduleId,
                            kind: 'assignment',
                            targetId: question.id,
                            label: `${question.source} · ${question.label}`,
                            statement: question.statement,
                          }}
                          onAttach={attachToTutor}
                        />
                        {question.source_id && (
                          <a
                            href={`/api/modules/${moduleId}/sources/${question.source_id}/content`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Original source
                          </a>
                        )}
                        <p className="muted">
                          {question.has_solution ? 'Solution saved' : 'No solution saved'}
                        </p>
                        {question.has_solution && (
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() =>
                              runAction(async () => {
                                if (savedAnswer?.id === question.id) {
                                  setSavedAnswer(null);
                                  return;
                                }
                                const res = await api<{
                                  solution: string;
                                  solution_steps?: SolutionStep[];
                                  answer_summary?: string;
                                  common_trap?: string;
                                  expected_answer?: string;
                                }>(`/modules/${moduleId}/questions/${question.id}/solution`);
                                setSavedAnswer({
                                  id: question.id,
                                  text: res.solution || '',
                                  solution_steps: res.solution_steps || [],
                                  answer_summary: res.answer_summary || '',
                                  common_trap: res.common_trap || '',
                                  expected_answer: res.expected_answer || '',
                                });
                              })
                            }
                          >
                            {savedAnswer?.id === question.id
                              ? 'Hide solution'
                              : 'Show saved solution'}
                          </button>
                        )}
                        {savedAnswer?.id === question.id && (
                          <article className="solution-panel">
                            <WorkedSolutionView
                              solution={savedAnswer.text}
                              solutionSteps={savedAnswer.solution_steps}
                              answerSummary={savedAnswer.answer_summary}
                              commonTrap={savedAnswer.common_trap}
                              expectedAnswer={savedAnswer.expected_answer}
                              progressiveMode="reading"
                              resetKey={savedAnswer.id}
                            />
                            <div className="reformat-inline-bar">
                              <button
                                type="button"
                                className="reader-quiet reformat-btn"
                                disabled={reformatQuestionBusyId === question.id}
                                onClick={() => void previewQuestionReformat(question.id)}
                              >
                                {reformatQuestionBusyId === question.id
                                  ? 'Reformatting…'
                                  : '✦ Reformat to Math | Why'}
                              </button>
                            </div>
                            {reformatQuestionError && (
                              <p role="alert" className="error">
                                {reformatQuestionError}
                              </p>
                            )}
                            {reformatQuestionPreview?.qid === question.id && (
                              <div className="proposal-card reformat-preview-card">
                                <div className="proposal-header">
                                  <strong>Preview Math | Why reformat</strong>
                                  <span className="proposal-status-badge status-pending">
                                    Review diff
                                  </span>
                                </div>
                                <WorkedSolutionView
                                  solution={reformatQuestionPreview.data.after_solution}
                                  solutionSteps={reformatQuestionPreview.data.after_solution_steps}
                                  answerSummary={reformatQuestionPreview.data.answer_summary}
                                  commonTrap={reformatQuestionPreview.data.common_trap}
                                  compact
                                />
                                <details className="worked-setup-notes">
                                  <summary>View Markdown diff</summary>
                                  <LineDiffPreview
                                    beforeText={reformatQuestionPreview.data.before_solution}
                                    afterText={reformatQuestionPreview.data.after_solution}
                                    ariaLabel="Practice solution Math | Why diff preview"
                                  />
                                </details>
                                <div className="proposal-actions">
                                  <button
                                    type="button"
                                    disabled={reformatQuestionBusyId === question.id}
                                    onClick={() =>
                                      void applyQuestionReformat(
                                        question.id,
                                        reformatQuestionPreview.data,
                                      )
                                    }
                                  >
                                    Apply Math | Why
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary"
                                    disabled={reformatQuestionBusyId === question.id}
                                    onClick={() => setReformatQuestionPreview(null)}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}
                          </article>
                        )}

                        {manageMode && (
                          <>
                            <div className="action-row">
                              <button
                                disabled={busy}
                                onClick={() =>
                                  runAction(async () => {
                                    const res = await api<{ solution: string }>(
                                      `/modules/${moduleId}/questions/${question.id}/solution`,
                                    );
                                    setQuestionEditDraft(null);
                                    setSolutionEditQuestionId(question.id);
                                    setSolutionDraft(res.solution);
                                  })
                                }
                              >
                                Add / replace solution
                              </button>
                              <button
                                disabled={busy}
                                onClick={() =>
                                  runAction(async () => {
                                    const res = await api(
                                      `/modules/${moduleId}/questions/${question.id}/draft-solution`,
                                      'POST',
                                      {
                                        task: 'solution',
                                        text: 'Draft an explanation for authorized retrospective practice only.',
                                        allow_cloud: true,
                                      },
                                    );
                                    setQuestionEditDraft(null);
                                    setSolutionEditQuestionId(question.id);
                                    setSolutionDraft(
                                      `AI-generated draft — not instructor verified.\n\n${res.text}`,
                                    );
                                    onBudgetChange((n) => n + 1);
                                  })
                                }
                              >
                                Draft worked solution
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                disabled={busy}
                                onClick={() => runAction(() => openQuestionEditor(question))}
                              >
                                Edit question
                              </button>
                              <ConfirmDeleteButton
                                label="Delete question"
                                itemName={question.label}
                                disabled={busy}
                                onConfirm={() =>
                                  runAction(async () => {
                                    await api(`/questions/${question.id}`, 'DELETE');
                                    setQuestionEditDraft(null);
                                    setSolutionEditQuestionId(0);
                                    setSavedAnswer(null);
                                    await refreshModule();
                                    setAssignmentIndex((idx) => Math.max(0, idx - 1));
                                  })
                                }
                              />
                            </div>

                            {questionEditDraft?.id === question.id && (
                              <form
                                className="entry"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void runAction(async () => {
                                    await api(`/questions/${question.id}`, 'PATCH', {
                                      source: questionEditDraft.source,
                                      label: questionEditDraft.label,
                                      group_name: questionEditDraft.group_name,
                                      statement: questionEditDraft.statement,
                                      solution: questionEditDraft.solution,
                                    });
                                    setQuestionEditDraft(null);
                                    setSavedAnswer(null);
                                    await refreshModule();
                                  });
                                }}
                              >
                                <h4>Edit question</h4>
                                <label>
                                  Source type
                                  <select
                                    aria-label="Edit question source type"
                                    value={questionEditDraft.source}
                                    onChange={(e) =>
                                      setQuestionEditDraft({
                                        ...questionEditDraft,
                                        source: e.target.value as 'Homework' | 'Quiz',
                                      })
                                    }
                                  >
                                    <option value="Homework">Homework</option>
                                    <option value="Quiz">Quiz</option>
                                  </select>
                                </label>
                                <label>
                                  Question reference
                                  <input
                                    aria-label="Edit question reference"
                                    required
                                    value={questionEditDraft.label}
                                    onChange={(e) =>
                                      setQuestionEditDraft({
                                        ...questionEditDraft,
                                        label: e.target.value,
                                      })
                                    }
                                  />
                                </label>
                                <label>
                                  Concept group
                                  <input
                                    aria-label="Edit concept group"
                                    required
                                    value={questionEditDraft.group_name}
                                    onChange={(e) =>
                                      setQuestionEditDraft({
                                        ...questionEditDraft,
                                        group_name: e.target.value,
                                      })
                                    }
                                  />
                                </label>
                                <label>
                                  Question statement
                                  <textarea
                                    aria-label="Edit question statement"
                                    required
                                    rows={4}
                                    value={questionEditDraft.statement}
                                    onChange={(e) =>
                                      setQuestionEditDraft({
                                        ...questionEditDraft,
                                        statement: e.target.value,
                                      })
                                    }
                                  />
                                </label>
                                <label>
                                  Solution (optional)
                                  <textarea
                                    aria-label="Edit question solution"
                                    rows={4}
                                    value={questionEditDraft.solution}
                                    onChange={(e) =>
                                      setQuestionEditDraft({
                                        ...questionEditDraft,
                                        solution: e.target.value,
                                      })
                                    }
                                  />
                                </label>
                                <div className="action-row">
                                  <button
                                    disabled={
                                      busy ||
                                      !questionEditDraft.label.trim() ||
                                      !questionEditDraft.group_name.trim() ||
                                      !questionEditDraft.statement.trim()
                                    }
                                  >
                                    Save question changes
                                  </button>
                                  <button
                                    type="button"
                                    className="reader-quiet"
                                    onClick={() => setQuestionEditDraft(null)}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </form>
                            )}

                            {solutionEditQuestionId === question.id && (
                              <>
                                <textarea
                                  rows={8}
                                  value={solutionDraft}
                                  onChange={(e) => setSolutionDraft(e.target.value)}
                                />
                                <MathText>{solutionDraft}</MathText>
                                <button
                                  disabled={busy || !solutionDraft.trim()}
                                  onClick={() =>
                                    runAction(async () => {
                                      await api(
                                        `/modules/${moduleId}/questions/${question.id}/solution`,
                                        'PUT',
                                        { solution: solutionDraft },
                                      );
                                      setSolutionEditQuestionId(0);
                                      setSolutionDraft('');
                                      setSavedAnswer(null);
                                      await refreshModule();
                                    })
                                  }
                                >
                                  Approve and save solution
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    ))}
                </section>
              )}

              {activeTab === 'Consolidation' && (
                <section className="panel consolidation-panel">
                  <ModuleReviewTasksStrip
                    tasks={moduleDetail.review_tasks || []}
                    busy={busy}
                    onOpenGuide={handleOpenTaskGuide}
                    onReverify={(task) => void runAction(() => handleReverifyTask(task))}
                    onDismiss={(task) => void runAction(() => handleDismissTask(task))}
                  />
                  <div className="panel-head-row">
                    <div>
                      <h2>Module 3-document package</h2>
                      <p className="muted">
                        Preview and export the Instructional Guide, Worked Problems, Exam
                        Reference, and Package Index.
                      </p>
                    </div>
                    <div className="action-row">
                      <button
                        type="button"
                        onClick={() =>
                          downloadUrl(
                            `/api/modules/${moduleId}/export/package.zip?include_solutions=${
                              includeSolutions ? 'true' : 'false'
                            }`,
                            `module-${moduleId}-package.zip`,
                          )
                        }
                      >
                        Download Package (.zip)
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          const meta = EXPORT_DOC_TABS.find((t) => t.key === activeExportDoc)!;
                          downloadUrl(
                            `/api/modules/${moduleId}/export/${activeExportDoc}?download=true&include_solutions=${
                              includeSolutions ? 'true' : 'false'
                            }`,
                            meta.filename,
                          );
                        }}
                      >
                        Download{' '}
                        {EXPORT_DOC_TABS.find((t) => t.key === activeExportDoc)?.filename}
                      </button>
                      <button type="button" className="secondary" onClick={() => window.print()}>
                        Print / Save as PDF
                      </button>
                    </div>
                  </div>

                  <label className="tutor-consent">
                    <input
                      type="checkbox"
                      checked={includeSolutions}
                      onChange={(e) => setIncludeSolutions(e.target.checked)}
                    />{' '}
                    Include approved worked solutions in Instructional Guide, Worked Problems, and
                    ZIP package
                  </label>

                  <div
                    className="export-doc-tabs"
                    role="tablist"
                    aria-label="Module package documents"
                  >
                    {EXPORT_DOC_TABS.map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={activeExportDoc === tab.key}
                        className={activeExportDoc === tab.key ? 'choice selected-choice' : 'choice'}
                        onClick={() => setActiveExportDoc(tab.key)}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {activeExportDoc === 'exam-reference' &&
                  (moduleDetail.exam_reference?.length || 0) > 0 ? (
                    <section
                      className="exam-sheet"
                      aria-label="Exam Reference Cheat Sheet"
                    >
                      <div className="exam-view-bar">
                        <div className="exam-view-meta">
                          <h3>Exam Reference Cheat Sheet</h3>
                          <span className="pill neutral">
                            {moduleDetail.exam_reference!.length} pattern
                            {moduleDetail.exam_reference!.length === 1 ? '' : 's'}
                          </span>
                        </div>
                        <div
                          className="exam-view-toggle"
                          role="group"
                          aria-label="Exam Reference view mode"
                        >
                          <button
                            type="button"
                            className={
                              examRefView === 'sheet' ? 'choice selected-choice' : 'choice'
                            }
                            aria-pressed={examRefView === 'sheet'}
                            onClick={() => setExamRefView('sheet')}
                          >
                            Cheat Sheet
                          </button>
                          <button
                            type="button"
                            className={
                              examRefView === 'markdown' ? 'choice selected-choice' : 'choice'
                            }
                            aria-pressed={examRefView === 'markdown'}
                            onClick={() => setExamRefView('markdown')}
                          >
                            Raw Markdown
                          </button>
                        </div>
                      </div>

                      {examRefView === 'sheet' ? (
                        <>
                          <div className="exam-index" aria-label="Quick Formula Index">
                            <div className="exam-index-title">Quick Formula Index</div>
                            <div className="exam-index-wrap">
                              <table className="exam-index-table">
                                <thead>
                                  <tr>
                                    <th scope="col">Pattern</th>
                                    <th scope="col">Core Formula</th>
                                    <th scope="col">Conditions / Trap</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {(moduleDetail.exam_reference || []).map((card) => {
                                    const cue = condenseCardCue(card);
                                    const condOrTrap =
                                      (card.conditions || '').trim() ||
                                      (card.common_trap_check || '').trim();
                                    return (
                                      <tr key={card.id}>
                                        <td className="exam-index-topic">
                                          <a
                                            href={`#exam-card-${card.id}`}
                                            className="exam-index-link"
                                            onClick={(e) => {
                                              e.preventDefault();
                                              document
                                                .getElementById(`exam-card-${card.id}`)
                                                ?.scrollIntoView({
                                                  behavior: 'smooth',
                                                  block: 'start',
                                                });
                                            }}
                                          >
                                            {card.problem_type}
                                          </a>
                                          {cue && (
                                            <div className="exam-index-cue">
                                              <MathText>{cue}</MathText>
                                            </div>
                                          )}
                                        </td>
                                        <td className="exam-index-formula">
                                          <MathText>
                                            {compactFormulaInline(card.key_formula)}
                                          </MathText>
                                        </td>
                                        <td className="exam-index-cond">
                                          <MathText>{condOrTrap || '—'}</MathText>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>

                          <div className="exam-sheet-cards">
                            {(moduleDetail.exam_reference || []).map((card) => {
                              const cue = condenseCardCue(card);
                              const steps = card.annotated_steps || [];
                              const hasLegacyProse = Boolean(
                                (card.when_you_see_it || '').trim() ||
                                  (card.what_it_means || '').trim() ||
                                  (card.do_this_in_order?.length || 0) > 0,
                              );
                              return (
                                <article
                                  id={`exam-card-${card.id}`}
                                  className={`exam-card${highlightedExamCardId === card.id ? ' is-highlighted' : ''}`}
                                  data-highlighted={highlightedExamCardId === card.id ? 'true' : 'false'}
                                  key={card.id}
                                >
                                  <div className="exam-card-head">
                                    <h4>{card.problem_type}</h4>
                                    <div className="exam-card-badges">
                                      {cue && (
                                        <span className="exam-cue-badge">
                                          <MathText>{cue}</MathText>
                                        </span>
                                      )}
                                      {card.concept_title &&
                                        card.concept_title.trim().toLowerCase() !==
                                          card.problem_type.trim().toLowerCase() && (
                                          <span className="pill neutral">
                                            {card.concept_title}
                                          </span>
                                        )}
                                    </div>
                                  </div>

                                  {(card.key_formula?.trim() || card.conditions?.trim()) && (
                                    <div className="exam-formula-box">
                                      {card.key_formula?.trim() && (
                                        <MathText>{card.key_formula}</MathText>
                                      )}
                                      {card.conditions?.trim() && (
                                        <div className="exam-conditions">
                                          <span className="exam-cond-tag">Conditions</span>
                                          <MathText>{card.conditions}</MathText>
                                        </div>
                                      )}
                                    </div>
                                  )}

                                  {steps.length > 0 ? (
                                    <div className="exam-steps-wrap">
                                      <table
                                        className="exam-steps-table"
                                        aria-label={`Annotated steps for ${card.problem_type}`}
                                      >
                                        <thead>
                                          <tr>
                                            <th scope="col">Math</th>
                                            <th scope="col">Why</th>
                                          </tr>
                                        </thead>
                                        <tbody>
                                          {steps.map((step, sIdx) => (
                                            <tr key={sIdx}>
                                              <td className="exam-step-math">
                                                <MathText>{step.math}</MathText>
                                              </td>
                                              <td className="exam-step-why">
                                                <MathText>{step.why}</MathText>
                                              </td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  ) : (
                                    card.worked_example?.trim() && (
                                      <div className="exam-legacy-worked">
                                        <span className="exam-mini-label">Worked Math</span>
                                        <MathText>{card.worked_example}</MathText>
                                      </div>
                                    )
                                  )}

                                  {card.common_trap_check?.trim() && (
                                    <div className="exam-trap-line">
                                      <span className="exam-trap-tag">⚠ Check / Trap</span>
                                      <div className="exam-trap-body">
                                        <MathText>{card.common_trap_check}</MathText>
                                      </div>
                                    </div>
                                  )}

                                  {hasLegacyProse && (
                                    <details className="exam-legacy-notes">
                                      <summary>More notes</summary>
                                      <div className="exam-legacy-notes-body">
                                        {card.when_you_see_it?.trim() && (
                                          <div className="exam-legacy-note-item">
                                            <span className="exam-mini-label">
                                              When you see it
                                            </span>
                                            <MathText>{card.when_you_see_it}</MathText>
                                          </div>
                                        )}
                                        {card.what_it_means?.trim() && (
                                          <div className="exam-legacy-note-item">
                                            <span className="exam-mini-label">
                                              What it means
                                            </span>
                                            <MathText>{card.what_it_means}</MathText>
                                          </div>
                                        )}
                                        {(card.do_this_in_order?.length || 0) > 0 && (
                                          <div className="exam-legacy-note-item">
                                            <span className="exam-mini-label">Steps</span>
                                            <ol className="exam-legacy-steps">
                                              {card.do_this_in_order.map((step, sIdx) => (
                                                <li key={sIdx}>
                                                  <MathText>{step}</MathText>
                                                </li>
                                              ))}
                                            </ol>
                                          </div>
                                        )}
                                      </div>
                                    </details>
                                  )}
                                </article>
                              );
                            })}
                          </div>
                        </>
                      ) : (
                        <article
                          className="export-doc-preview"
                          aria-label="Export document preview"
                        >
                          {exportLoading ? (
                            <p className="muted">Generating document preview…</p>
                          ) : (
                            <pre className="exam-raw-markdown">
                              {exportDocContent || 'No content generated yet.'}
                            </pre>
                          )}
                        </article>
                      )}
                    </section>
                  ) : activeExportDoc === 'worked-problems' ? (
                    <section className="worked-sheet" aria-label="Worked Problems Math-First View">
                      <div className="exam-view-bar">
                        <div className="exam-view-meta">
                          <h3>Worked Problems</h3>
                          {workedProblemsData && (
                            <>
                              <span className="pill neutral">
                                {workedProblemsData.originals.length} HW/Quiz
                              </span>
                              {workedProblemsData.exercises.length > 0 && (
                                <span className="pill neutral">
                                  {workedProblemsData.exercises.length} exercise
                                  {workedProblemsData.exercises.length === 1 ? '' : 's'}
                                </span>
                              )}
                              {workedProblemsData.drills.length > 0 && (
                                <span className="pill neutral">
                                  {workedProblemsData.drills.length} drill
                                  {workedProblemsData.drills.length === 1 ? '' : 's'}
                                </span>
                              )}
                            </>
                          )}
                        </div>
                        <div
                          className="exam-view-toggle"
                          role="group"
                          aria-label="Worked Problems view mode"
                        >
                          <button
                            type="button"
                            className={
                              workedProblemsView === 'math-first'
                                ? 'choice selected-choice'
                                : 'choice'
                            }
                            aria-pressed={workedProblemsView === 'math-first'}
                            onClick={() => setWorkedProblemsView('math-first')}
                          >
                            Math-First
                          </button>
                          <button
                            type="button"
                            className={
                              workedProblemsView === 'markdown'
                                ? 'choice selected-choice'
                                : 'choice'
                            }
                            aria-pressed={workedProblemsView === 'markdown'}
                            onClick={() => setWorkedProblemsView('markdown')}
                          >
                            Raw Markdown
                          </button>
                        </div>
                      </div>

                      {reformatQuestionError && (
                        <p role="alert" className="error">
                          {reformatQuestionError}
                        </p>
                      )}

                      {workedProblemsView === 'markdown' ? (
                        <article
                          className="export-doc-preview"
                          aria-label="Export document preview"
                        >
                          {exportLoading ? (
                            <p className="muted">Generating document preview…</p>
                          ) : (
                            <pre className="exam-raw-markdown">
                              {exportDocContent || 'No content generated yet.'}
                            </pre>
                          )}
                        </article>
                      ) : workedProblemsLoading && !workedProblemsData ? (
                        <p className="muted">Loading worked problems…</p>
                      ) : !workedProblemsData ||
                        (workedProblemsData.originals.length === 0 &&
                          workedProblemsData.exercises.length === 0 &&
                          workedProblemsData.drills.length === 0) ? (
                        <p className="muted">
                          No worked problems recorded for this module yet. Import a bundle or add
                          questions in Practice.
                        </p>
                      ) : (
                        <div className="worked-sheet-groups">
                          {workedProblemsData.originals.length > 0 && (
                            <div className="worked-group">
                              <h4 className="worked-group-title">
                                Original Homework &amp; Quiz Problems
                              </h4>
                              <div className="worked-cards-list">
                                {workedProblemsData.originals.map((q) => {
                                  const srcUrl = q.source_id
                                    ? `/api/sources/${q.source_id}/file`
                                    : '';
                                  const isImg =
                                    !!q.source_id && !!q.source_mime?.startsWith('image/');
                                  const embedsSrc =
                                    !!srcUrl && (q.statement || '').includes(srcUrl);
                                  const cleanLabel = q.label.replace(
                                    /\s*\(wording unverified\)/i,
                                    '',
                                  );
                                  return (
                                    <article
                                      key={`orig-${q.id}`}
                                      className="worked-card"
                                      aria-label={`Worked problem ${cleanLabel}`}
                                    >
                                      <div className="worked-card-head">
                                        <div className="worked-card-title-row">
                                          <h5>{cleanLabel}</h5>
                                          <div className="worked-card-badges">
                                            <span className="pill quiz-source-pill">
                                              {q.source === 'Quiz' ? 'Original Quiz' : 'Original HW'}
                                            </span>
                                            {q.group_name && (
                                              <span className="pill neutral">{q.group_name}</span>
                                            )}
                                            {q.answer_provenance && (
                                              <span
                                                className={`pill ${provenanceClass(
                                                  q.answer_provenance,
                                                )}`}
                                              >
                                                {provenanceLabel(q.answer_provenance)}
                                              </span>
                                            )}
                                          </div>
                                        </div>
                                        {includeSolutions && q.has_solution && (
                                          <button
                                            type="button"
                                            className="reader-quiet reformat-btn"
                                            disabled={reformatQuestionBusyId === q.id}
                                            onClick={() => void previewQuestionReformat(q.id)}
                                          >
                                            {reformatQuestionBusyId === q.id
                                              ? 'Reformatting…'
                                              : '✦ Reformat to Math | Why'}
                                          </button>
                                        )}
                                      </div>

                                      <div className="worked-problem-statement">
                                        <MathText>{q.statement}</MathText>
                                        {isImg && !embedsSrc && (
                                          <figure className="linked-quiz-figure">
                                            <img
                                              src={srcUrl}
                                              alt={`Original screenshot for ${cleanLabel}`}
                                            />
                                            <figcaption>
                                              <span className="muted">
                                                {q.source_filename || 'Original screenshot'}
                                              </span>
                                            </figcaption>
                                          </figure>
                                        )}
                                      </div>

                                      {reformatQuestionPreview?.qid === q.id && (
                                        <div className="proposal-card reformat-preview-card">
                                          <div className="proposal-header">
                                            <strong>Preview Math | Why reformat</strong>
                                            <span className="proposal-status-badge status-pending">
                                              Review diff
                                            </span>
                                          </div>
                                          <WorkedSolutionView
                                            solution={reformatQuestionPreview.data.after_solution}
                                            solutionSteps={
                                              reformatQuestionPreview.data.after_solution_steps
                                            }
                                            answerSummary={
                                              reformatQuestionPreview.data.answer_summary
                                            }
                                            commonTrap={reformatQuestionPreview.data.common_trap}
                                            compact
                                          />
                                          <details className="worked-setup-notes">
                                            <summary>View Markdown diff</summary>
                                            <LineDiffPreview
                                              beforeText={
                                                reformatQuestionPreview.data.before_solution
                                              }
                                              afterText={
                                                reformatQuestionPreview.data.after_solution
                                              }
                                              ariaLabel={`Diff preview for ${cleanLabel}`}
                                            />
                                          </details>
                                          <div className="proposal-actions">
                                            <button
                                              type="button"
                                              disabled={reformatQuestionBusyId === q.id}
                                              onClick={() =>
                                                void applyQuestionReformat(
                                                  q.id,
                                                  reformatQuestionPreview.data,
                                                )
                                              }
                                            >
                                              Apply Math | Why
                                            </button>
                                            <button
                                              type="button"
                                              className="secondary"
                                              disabled={reformatQuestionBusyId === q.id}
                                              onClick={() => setReformatQuestionPreview(null)}
                                            >
                                              Cancel
                                            </button>
                                          </div>
                                        </div>
                                      )}

                                      {includeSolutions && (
                                        <div className="worked-card-solution">
                                          {q.has_solution ? (
                                            <WorkedSolutionView
                                              solution={q.solution}
                                              solutionSteps={q.solution_steps}
                                              answerSummary={q.answer_summary}
                                              commonTrap={q.common_trap}
                                              expectedAnswer={q.expected_answer}
                                              progressiveMode="reading"
                                              resetKey={`q-${q.id}`}
                                            />
                                          ) : (
                                            <p className="muted">No saved worked solution yet.</p>
                                          )}
                                        </div>
                                      )}
                                    </article>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {workedProblemsData.exercises.length > 0 && (
                            <div className="worked-group">
                              <h4 className="worked-group-title">Approved Textbook Exercises</h4>
                              <div className="worked-cards-list">
                                {workedProblemsData.exercises.map((ex) => (
                                  <article
                                    key={`ex-${ex.id}`}
                                    className="worked-card"
                                    aria-label={`Textbook exercise ${ex.label}`}
                                  >
                                    <div className="worked-card-head">
                                      <div className="worked-card-title-row">
                                        <h5>Exercise {ex.label}</h5>
                                        <div className="worked-card-badges">
                                          <span className="pill">Textbook Exercise</span>
                                          {ex.section_name && (
                                            <span className="pill neutral">{ex.section_name}</span>
                                          )}
                                          {ex.source_filename && (
                                            <span className="pill neutral">
                                              {ex.source_filename}
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                    <div className="worked-problem-statement">
                                      <MathText>{ex.statement}</MathText>
                                      {ex.hint && (
                                        <p className="muted worked-hint-line">
                                          <strong>Hint:</strong> {ex.hint}
                                        </p>
                                      )}
                                    </div>
                                    {includeSolutions && (
                                      <div className="worked-card-solution">
                                        {ex.has_solution ? (
                                          <WorkedSolutionView
                                            solution={ex.solution}
                                            solutionSteps={ex.solution_steps}
                                            answerSummary={ex.answer_summary}
                                            commonTrap={ex.common_trap}
                                            expectedAnswer={ex.expected_answer}
                                            progressiveMode="reading"
                                            resetKey={`ex-${ex.id}`}
                                          />
                                        ) : (
                                          <p className="muted">
                                            No approved worked solution saved yet.
                                          </p>
                                        )}
                                      </div>
                                    )}
                                  </article>
                                ))}
                              </div>
                            </div>
                          )}

                          {workedProblemsData.drills.length > 0 && (
                            <div className="worked-group">
                              <h4 className="worked-group-title">
                                Derived Cold-Start Sparring Drills
                              </h4>
                              <div className="worked-cards-list">
                                {workedProblemsData.drills.map((d) => (
                                  <article
                                    key={`drill-${d.id}`}
                                    className="worked-card"
                                    aria-label={`Sparring drill ${d.label}`}
                                  >
                                    <div className="worked-card-head">
                                      <div className="worked-card-title-row">
                                        <h5>{d.label}</h5>
                                        <div className="worked-card-badges">
                                          <span className="pill neutral">Derived Drill</span>
                                          <span className="pill neutral">{d.drill_tier}</span>
                                          {d.scaffolding === 'stripped' && (
                                            <span className="pill caution">stripped</span>
                                          )}
                                        </div>
                                      </div>
                                      {includeSolutions && d.has_solution && (
                                        <button
                                          type="button"
                                          className="reader-quiet reformat-btn"
                                          disabled={reformatQuestionBusyId === d.id}
                                          onClick={() => void previewQuestionReformat(d.id)}
                                        >
                                          {reformatQuestionBusyId === d.id
                                            ? 'Reformatting…'
                                            : '✦ Reformat to Math | Why'}
                                        </button>
                                      )}
                                    </div>
                                    <div className="worked-problem-statement">
                                      <MathText>{d.statement}</MathText>
                                    </div>
                                    {reformatQuestionPreview?.qid === d.id && (
                                      <div className="proposal-card reformat-preview-card">
                                        <div className="proposal-header">
                                          <strong>Preview Math | Why reformat</strong>
                                          <span className="proposal-status-badge status-pending">
                                            Review diff
                                          </span>
                                        </div>
                                        <WorkedSolutionView
                                          solution={reformatQuestionPreview.data.after_solution}
                                          solutionSteps={
                                            reformatQuestionPreview.data.after_solution_steps
                                          }
                                          answerSummary={
                                            reformatQuestionPreview.data.answer_summary
                                          }
                                          commonTrap={reformatQuestionPreview.data.common_trap}
                                          compact
                                        />
                                        <details className="worked-setup-notes">
                                          <summary>View Markdown diff</summary>
                                          <LineDiffPreview
                                            beforeText={
                                              reformatQuestionPreview.data.before_solution
                                            }
                                            afterText={reformatQuestionPreview.data.after_solution}
                                            ariaLabel={`Diff preview for ${d.label}`}
                                          />
                                        </details>
                                        <div className="proposal-actions">
                                          <button
                                            type="button"
                                            disabled={reformatQuestionBusyId === d.id}
                                            onClick={() =>
                                              void applyQuestionReformat(
                                                d.id,
                                                reformatQuestionPreview.data,
                                              )
                                            }
                                          >
                                            Apply Math | Why
                                          </button>
                                          <button
                                            type="button"
                                            className="secondary"
                                            disabled={reformatQuestionBusyId === d.id}
                                            onClick={() => setReformatQuestionPreview(null)}
                                          >
                                            Cancel
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                    {includeSolutions && d.has_solution && (
                                      <div className="worked-card-solution">
                                        <WorkedSolutionView
                                          solution={d.solution}
                                          solutionSteps={d.solution_steps}
                                          answerSummary={d.answer_summary}
                                          commonTrap={d.common_trap}
                                          expectedAnswer={d.expected_answer}
                                          progressiveMode="reading"
                                          resetKey={`drill-${d.id}`}
                                        />
                                      </div>
                                    )}
                                  </article>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </section>
                  ) : (
                    <>
                      {activeExportDoc === 'instructional-guide' &&
                        moduleDetail.sections.some((s) => (s.guide || '').trim().length > 0) && (
                          <div className="review-reformat-bar">
                            <div className="review-reformat-controls">
                              <label htmlFor="review-reformat-section-select" className="muted">
                                Upgrade section to Math | Why:
                              </label>
                              <select
                                id="review-reformat-section-select"
                                aria-label="Section to reformat to Math | Why"
                                value={reviewReformatSectionId}
                                onChange={(e) => setReviewReformatSectionId(Number(e.target.value))}
                              >
                                {moduleDetail.sections
                                  .filter((s) => (s.guide || '').trim().length > 0)
                                  .map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {s.name}
                                    </option>
                                  ))}
                              </select>
                              <button
                                type="button"
                                className="reader-quiet reformat-btn"
                                disabled={reviewSectionReformatBusy || !reviewReformatSectionId}
                                onClick={async () => {
                                  const targetSec = moduleDetail.sections.find(
                                    (s) => s.id === reviewReformatSectionId,
                                  );
                                  if (!targetSec) return;
                                  setReviewSectionReformatBusy(true);
                                  setReviewSectionReformatError('');
                                  setReviewSectionReformatNotice('');
                                  try {
                                    const res = await api<{
                                      before_guide: string;
                                      after_guide: string;
                                    }>(`/sections/${targetSec.id}/reformat-math-first`, 'POST', {
                                      apply: false,
                                      allow_cloud: true,
                                    });
                                    setReviewSectionReformatPreview({
                                      sid: targetSec.id,
                                      name: targetSec.name,
                                      before_guide: res.before_guide,
                                      after_guide: res.after_guide,
                                    });
                                    setReviewSectionReformatTab('diff');
                                    onBudgetChange((n) => n + 1);
                                  } catch (err) {
                                    setReviewSectionReformatError(
                                      err instanceof Error ? err.message : String(err),
                                    );
                                  } finally {
                                    setReviewSectionReformatBusy(false);
                                  }
                                }}
                              >
                                {reviewSectionReformatBusy
                                  ? 'Reformatting…'
                                  : '✦ Reformat to Math | Why'}
                              </button>
                            </div>
                            {reviewSectionReformatError && (
                              <p role="alert" className="error">
                                {reviewSectionReformatError}
                              </p>
                            )}
                            {reviewSectionReformatNotice && (
                              <p role="status" className="reformat-notice">
                                {reviewSectionReformatNotice}
                              </p>
                            )}
                            {reviewSectionReformatPreview && (
                              <div
                                className="proposal-card reformat-preview-card"
                                aria-label="Review guide Math | Why reformat preview"
                              >
                                <div className="proposal-header">
                                  <div>
                                    <strong>
                                      Preview Math | Why reformat —{' '}
                                      {reviewSectionReformatPreview.name}
                                    </strong>
                                    <p className="muted reformat-subtitle">
                                      Saves previous version as a guide revision snapshot before
                                      applying.
                                    </p>
                                  </div>
                                  <div
                                    className="exam-view-toggle"
                                    role="group"
                                    aria-label="Review reformat preview mode"
                                  >
                                    <button
                                      type="button"
                                      className={
                                        reviewSectionReformatTab === 'diff'
                                          ? 'choice selected-choice'
                                          : 'choice'
                                      }
                                      onClick={() => setReviewSectionReformatTab('diff')}
                                    >
                                      Diff preview
                                    </button>
                                    <button
                                      type="button"
                                      className={
                                        reviewSectionReformatTab === 'rendered'
                                          ? 'choice selected-choice'
                                          : 'choice'
                                      }
                                      onClick={() => setReviewSectionReformatTab('rendered')}
                                    >
                                      Rendered Math | Why
                                    </button>
                                  </div>
                                </div>
                                {reviewSectionReformatTab === 'diff' ? (
                                  <LineDiffPreview
                                    beforeText={reviewSectionReformatPreview.before_guide}
                                    afterText={reviewSectionReformatPreview.after_guide}
                                    ariaLabel="Review guide diff preview"
                                  />
                                ) : (
                                  <div className="reformat-rendered-preview">
                                    <MathText>{reviewSectionReformatPreview.after_guide}</MathText>
                                  </div>
                                )}
                                <div className="proposal-actions">
                                  <button
                                    type="button"
                                    disabled={reviewSectionReformatBusy}
                                    onClick={async () => {
                                      setReviewSectionReformatBusy(true);
                                      setReviewSectionReformatError('');
                                      try {
                                        const res = await api<{ revision_id: number | null }>(
                                          `/sections/${reviewSectionReformatPreview.sid}/reformat-math-first`,
                                          'POST',
                                          {
                                            apply: true,
                                            proposed_guide:
                                              reviewSectionReformatPreview.after_guide,
                                            allow_cloud: true,
                                          },
                                        );
                                        clearLocal(`guide:${reviewSectionReformatPreview.sid}`);
                                        setReviewSectionReformatPreview(null);
                                        setReviewSectionReformatNotice(
                                          `Updated ${reviewSectionReformatPreview.name} (previous guide saved as revision #${res.revision_id ?? 'snapshot'}).`,
                                        );
                                        await refreshModule();
                                      } catch (err) {
                                        setReviewSectionReformatError(
                                          err instanceof Error ? err.message : String(err),
                                        );
                                      } finally {
                                        setReviewSectionReformatBusy(false);
                                      }
                                    }}
                                  >
                                    Apply &amp; save revision
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary"
                                    disabled={reviewSectionReformatBusy}
                                    onClick={() => setReviewSectionReformatPreview(null)}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                      <article className="export-doc-preview" aria-label="Export document preview">
                        {exportLoading ? (
                          <p className="muted">Generating document preview…</p>
                        ) : activeExportDoc === 'instructional-guide' ? (
                          splitRedundantSourceDumps(
                            exportDocContent || 'No content generated yet.',
                          ).map((seg, segIdx) =>
                            seg.kind === 'collapsed_dump' ? (
                              <details key={segIdx} className="guide-source-dump">
                                <summary>{seg.title}</summary>
                                <div className="guide-source-dump-body">
                                  <MathText>{seg.markdown}</MathText>
                                </div>
                              </details>
                            ) : (
                              <MathText key={segIdx}>{seg.markdown}</MathText>
                            ),
                          )
                        ) : (
                          <MathText>{exportDocContent || 'No content generated yet.'}</MathText>
                        )}
                      </article>
                    </>
                  )}
                </section>
              )}

              {activeTab === 'Reflect' && (
                <section className="panel">
                  <h2>Weekly retrospective</h2>
                  <p>
                    {moduleDetail.sections.length} sections · {moduleDetail.questions.length}{' '}
                    questions · {moduleDetail.sessions.filter((s) => s.outcome).length} completed
                    reviews
                  </p>
                  <p>Module assessment: {moduleDetail.status}</p>
                  <textarea
                    rows={8}
                    value={reflectionNotes}
                    onChange={(e) => updateNotesDraft(e.target.value)}
                    placeholder="What worked? What needs review?"
                  />
                  <button
                    disabled={busy}
                    onClick={() =>
                      runAction(async () => {
                        await api(`/modules/${moduleId}`, 'PUT', {
                          instructions,
                          notes: reflectionNotes,
                        });
                        clearLocal(`instructions:${moduleId}`);
                        clearLocal(`notes:${moduleId}`);
                        await refreshModule();
                      })
                    }
                  >
                    Save reflection
                  </button>
                </section>
              )}
            </>
          )}
        </main>
      </div>

      <div className="dojo-pane" hidden={workspace !== 'dojo'}>
        <Dojo
          key={courseId}
          visible={visible && workspace === 'dojo'}
          courseId={courseId}
          initialModule={dojoShortcutModuleId}
          launchCommand={dojoLaunchCommand}
          onContext={setDojoContext}
          onAttach={attachToTutor}
          helpRevision={helpRevision}
          modulesRevision={modulesRevision}
          onDataChanged={() => {
            void refreshCourseBadges();
            onBudgetChange((n) => n + 1);
          }}
          onJumpToGuide={(targetModId, targetSecId) => {
            setWorkspace('coursework');
            setIsCourseHome(false);
            setManageMode(false);
            setRequestedPosition({
              mid: targetModId,
              tab: 'Sections',
              sid: targetSecId,
              assignment: 0,
            });
            setModuleId(targetModId);
            setActiveTab('Sections');
            setSectionId(targetSecId);
          }}
        />
      </div>

      <Tutor
        context={effectiveContext}
        readingContext={
          workspace === 'coursework' && !isCourseHome && activeTab === 'Sections'
            ? sectionContext
            : null
        }
        onReturnToReading={() => {
          setExerciseFocus(null);
          setTutorAttachment(null);
        }}
        attachment={tutorAttachment}
        remediation={tutorRemediation}
        onClearRemediation={() => setTutorRemediation(null)}
        open={isTutorOpen}
        onToggle={() => setIsTutorOpen((prev) => !prev)}
        onUsage={() => onBudgetChange((n) => n + 1)}
        onClear={() => setTutorAttachment(null)}
        onTurn={() => setHelpRevision((n) => n + 1)}
        currentGuideText={guideDraftText}
        aiConfigured={aiConfigured}
        onJumpToGuide={(targetModId, targetSecId) => {
          setWorkspace('coursework');
          setIsCourseHome(false);
          setManageMode(false);
          setRequestedPosition({
            mid: targetModId,
            tab: 'Sections',
            sid: targetSecId,
            assignment: 0,
          });
          setModuleId(targetModId);
          setActiveTab('Sections');
          setSectionId(targetSecId);
        }}
        onProposalApplied={async (proposal) => {
          setHelpRevision((n) => n + 1);
          if (proposal.tool_name === 'propose_guide_patch' && moduleId) {
            const refreshed = await api<Module>(`/modules/${moduleId}`);
            setModuleDetail(refreshed);
            const patchedSectionId = Number(proposal.payload?.section_id || sectionId);
            const patchedSection = refreshed.sections.find((s) => s.id === patchedSectionId);
            if (patchedSection) {
              clearLocal(`guide:${patchedSection.id}`);
              if (patchedSection.id === sectionId) {
                setGuideDraftText(patchedSection.guide);
              }
            }
          }
        }}
        onAppend={
          workspace === 'coursework' && !isCourseHome && activeTab === 'Sections' && activeSection
            ? (text) => {
                updateGuideDraft(guideDraftText.trim() ? `${guideDraftText}\n\n${text}` : text);
                setManageMode(true);
                setIsEditingGuide(true);
              }
            : undefined
        }
      />
    </div>
  );
}

const DOMAIN_ICONS: Record<StudioDomainId, typeof Compass> = {
  today: Compass,
  learn: GraduationCap,
  library: BookOpen,
  strategy: Target,
  life: HeartHandshake,
};

function App() {
  const [darkMode, setDarkMode] = useState(() => document.documentElement.dataset.theme === 'dark');
  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? 'dark' : 'light';
  }, [darkMode]);
  useEffect(() => {
    const syncTheme = (event: StorageEvent) => {
      if (event.key === 'personal-os:theme') setDarkMode(event.newValue === 'dark');
    };
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, []);
  const [jump,setJump]=useState<{id:number|string,seq:number}>({id:0,seq:0});
  const [readingJumpCommand, setReadingJumpCommand] = useState<ReadingJumpCommand | null>(null);
  function openTab(tab:Tab,id:number|string=0){setAppFocusMode(false);setReadingJumpCommand(null);setJump(j=>({id,seq:j.seq+1}));setPage(tab)}
  function handleOpenBookInReader(cmd: Omit<ReadingJumpCommand, 'seq'>) {
    setAppFocusMode(false);
    setReadingJumpCommand((prev) => ({ ...cmd, seq: (prev?.seq || 0) + 1 }));
    setPage('Reading & Ideas');
  }
  function handleReturnToLearning(target: ReadingReturnTarget) {
    setAppFocusMode(false);
    setReadingJumpCommand(null);
    setLearningJumpCommand((prev) => ({
      seq: (prev?.seq || 0) + 1,
      pathId: target.pathId,
      taskId: target.taskId,
    }));
    setPage('learning');
  }
  const [resourceClipPrefill, setResourceClipPrefill] = useState<ResourceClipPrefill | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const saveUrl = (params.get('saveUrl') || '').trim();
    if (!saveUrl) return null;
    return {
      seq: 1,
      url: saveUrl,
      title: (params.get('saveTitle') || '').trim(),
      quote: (params.get('saveQuote') || '').trim(),
    };
  });
  const [page, setPage] = useState<AppPage>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if ((params.get('saveUrl') || '').trim()) return 'resources';
    }
    const saved = readLocal<string>('page', 'today');
    if(tabs.includes(saved as Tab))return saved as Tab
    if (saved === 'courses' || saved === 'learning' || saved === 'meditation' || saved === 'fitness' || saved === 'investing' || saved === 'resources' || saved === 'synthesis') return saved;
    return 'today';
  });
  useEffect(() => {
    if (!resourceClipPrefill || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.has('saveUrl') || params.has('saveTitle') || params.has('saveQuote')) {
      params.delete('saveUrl');
      params.delete('saveTitle');
      params.delete('saveQuote');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [resourceClipPrefill]);
  const [todayView, setTodayView] = useState<'rhythm' | 'study-plan' | 'weekly'>('rhythm');
  useEffect(() => writeLocal('page', page), [page]);
  const [coursesWorkspace, setCoursesWorkspace] = useState<'coursework' | 'dojo'>(() =>
    readLocal<'coursework' | 'dojo'>('workspace', 'coursework'),
  );
  const [requestedCoursesWorkspace, setRequestedCoursesWorkspace] = useState<{
    mode: 'coursework' | 'dojo';
    seq: number;
  } | null>(null);
  const [lastViewByDomain, setLastViewByDomain] = useState<Record<StudioDomainId, StudioViewId>>(() =>
    sanitizeLastViews(readLocal<unknown>('domain-last-view', null)),
  );
  const [pinnedViews, setPinnedViews] = useState<StudioViewId[]>(() =>
    sanitizePinnedViews(readLocal<unknown>('pinned-views', [])),
  );
  const [budgetRevision, setBudgetRevision] = useState(0);
  const [todayRevision, setTodayRevision] = useState(0);
  const [weeklyWeek, setWeeklyWeek] = useState<string | undefined>();
  const [workspaceCommand, setWorkspaceCommand] = useState<WorkspaceCommand | null>(null);
  const [learningJumpCommand, setLearningJumpCommand] = useState<LearningJumpCommand | null>(null);
  const [investJump, setInvestJump] = useState<{section:string,id:string}|null>(null);
  const [fitnessJumpCommand, setFitnessJumpCommand] = useState<FitnessJumpCommand | null>(null);
  const [fitnessRecoveryRequest, setFitnessRecoveryRequest] = useState(0);
  const [resourceJumpCommand, setResourceJumpCommand] = useState<ResourceJumpCommand | null>(null);
  const [appFocusMode, setAppFocusMode] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [systemBackupOpen, setSystemBackupOpen] = useState(false);
  const [backupInitialTab, setBackupInitialTab] = useState<'create' | 'demo'>('create');
  const [demoBanner, setDemoBanner] = useState(false);
  useEffect(() => {
    fetch('/api/system/workspace-mode').then(r => r.ok ? r.json() : null).then(data => {
      setDemoBanner(data?.mode === 'demo' && sessionStorage.getItem('personal-os:demo-dismissed') !== '1');
    }).catch(() => {});
  }, []);

  const activeDomain = getDomainForPage(page);
  const activeDomainMeta = getDomainMeta(activeDomain);
  const activeViewId = getActiveViewId(page, coursesWorkspace);
  const showSubnav = isMultiViewDomain(activeDomain);
  const isAppFocusMode =
    appFocusMode && (page === 'courses' || page === 'learning' || page === 'Reading & Ideas');

  // Publish the real bottom edge of the sticky global chrome (header + subnav) so
  // full-bleed overlays such as the book reader never slice it, even when the demo
  // banner sits above the header or the page has been scrolled.
  useEffect(() => {
    const root = document.documentElement;
    const measure = () => {
      let bottom = 0;
      for (const el of document.querySelectorAll<HTMLElement>('.app-shell > .global-header, .app-shell > .studio-subnav')) {
        const rect = el.getBoundingClientRect();
        if (rect.height > 0) bottom = Math.max(bottom, rect.bottom);
      }
      root.style.setProperty('--global-chrome-bottom', `${Math.max(0, Math.round(bottom))}px`);
    };
    measure();
    const raf = window.requestAnimationFrame(measure);
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    document.querySelectorAll('.app-shell, .app-shell > .demo-banner, .app-shell > .global-header, .app-shell > .studio-subnav').forEach(el => observer?.observe(el));
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      observer?.disconnect();
      root.style.removeProperty('--global-chrome-bottom');
    };
  }, [demoBanner, showSubnav, isAppFocusMode, page]);

  useEffect(() => {
    setLastViewByDomain((prev) =>
      prev[activeDomain] === activeViewId ? prev : { ...prev, [activeDomain]: activeViewId },
    );
  }, [activeDomain, activeViewId]);
  useEffect(() => writeLocal('domain-last-view', lastViewByDomain), [lastViewByDomain]);
  useEffect(() => writeLocal('pinned-views', pinnedViews), [pinnedViews]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function dispatchWorkspaceCommand(cmd: Omit<WorkspaceCommand, 'seq'>) {
    setAppFocusMode(false);
    setWorkspaceCommand((prev) => ({
      ...cmd,
      seq: (prev?.seq || 0) + 1,
    }));
    setPage('courses');
  }

  function navigateToView(viewId: StudioViewId) {
    if (viewId !== activeViewId) {
      setAppFocusMode(false);
    }
    if (viewId === 'today') {
      setPage('today');
      return;
    }
    if (viewId === 'courses') {
      setRequestedCoursesWorkspace((prev) => ({
        mode: 'coursework',
        seq: (prev?.seq || 0) + 1,
      }));
      setPage('courses');
      return;
    }
    if (viewId === 'dojo') {
      dispatchWorkspaceCommand({ kind: 'open_dojo', courseId: 0 });
      return;
    }
    if (viewId === 'investing') {
      setInvestJump(null);
      setPage('investing');
      return;
    }
    if (tabs.includes(viewId as Tab)) {
      openTab(viewId as Tab);
      return;
    }
    setPage(viewId as AppPage);
  }

  function navigateToDomain(domainId: StudioDomainId) {
    if (domainId === 'today') {
      setAppFocusMode(false);
      setPage('today');
      return;
    }
    if (domainId === activeDomain) return;
    const targetView = lastViewByDomain[domainId] ?? getDomainMeta(domainId).defaultView;
    if (targetView === 'dojo' && coursesWorkspace === 'dojo') {
      setAppFocusMode(false);
      setPage('courses');
      return;
    }
    navigateToView(targetView);
  }

  function togglePinView(viewId: StudioViewId) {
    if (viewId === 'today') return;
    setPinnedViews((prev) => {
      if (prev.includes(viewId)) {
        return prev.filter((id) => id !== viewId);
      }
      if (prev.length >= MAX_PINNED_VIEWS) return prev;
      return [...prev, viewId];
    });
  }

  function handlePrimaryNavKeyDown(e: React.KeyboardEvent<HTMLElement>) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') {
      return;
    }
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-domain]'));
    if (!buttons.length) return;
    const currentIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (currentIdx < 0) return;
    e.preventDefault();
    let nextIdx = currentIdx;
    if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % buttons.length;
    else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + buttons.length) % buttons.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = buttons.length - 1;
    buttons[nextIdx]?.focus();
  }

  function handleSubnavKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') {
      return;
    }
    const views = activeDomainMeta.views;
    if (views.length < 2) return;
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]'));
    const currentIdx = Math.max(0, buttons.indexOf(document.activeElement as HTMLButtonElement));
    e.preventDefault();
    let nextIdx = currentIdx;
    if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % views.length;
    else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + views.length) % views.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = views.length - 1;
    const nextView = views[nextIdx];
    buttons[nextIdx]?.focus();
    if (nextView) {
      navigateToView(nextView);
    }
  }

  function handleQuickJump(action: QuickJumpAction) {
    setAppFocusMode(false);
    if (action === 'weekly-review') {
      setWeeklyWeek(undefined);
      setPage('today');
      setTodayView('weekly');
      return;
    }
    if (action === 'backup') { setBackupInitialTab('create'); setSystemBackupOpen(true); return; }
    if (action === 'capture-spark') { openTab('Reading & Ideas', 'capture-spark'); return; }
    if (action === 'add-task') { openTab('Life Admin', -1); return; }
    if (action === 'toggle-theme') {
      const next = !darkMode;
      setDarkMode(next);
      try { localStorage.setItem('personal-os:theme', next ? 'dark' : 'light'); } catch { /* Storage may be unavailable. */ }
      return;
    }
    if (action === 'today') {
      setPage('today');
      setTodayView('rhythm');
      return;
    }
    if (tabs.includes(action as Tab)) { openTab(action as Tab); return; }
    if (action === 'fitness') { setPage('fitness'); return; }
    if (action === 'meditation') { setPage('meditation'); return; }
    if (action === 'investing') {
      setInvestJump(null);
      setPage('investing');
      return;
    }
    if (action === 'dashboard') {
      setPage('today');
      setTodayView('study-plan');
      return;
    }
    if (action === 'courses') {
      dispatchWorkspaceCommand({ kind: 'open_module', courseId: 0 });
      return;
    }
    if (action === 'dojo') {
      dispatchWorkspaceCommand({ kind: 'open_dojo', courseId: 0 });
      return;
    }
    if (action === 'learning') {
      setPage('learning');
      return;
    }
    if (action === 'resources') {
      setPage('resources');
    }
  }

  async function handleTodayDomainOpen(domain: DailyDomain, summary: TodaySummary) {
    if (domain === 'meditation') {
      setPage('meditation');
      return;
    }
    if (domain === 'fitness') {
      setPage('fitness');
      return;
    }
    if (domain === 'learning') {
      if (summary.learning.active_path_id && summary.learning.next_task_id) {
        setLearningJumpCommand((prev) => ({
          seq: (prev?.seq || 0) + 1,
          pathId: summary.learning.active_path_id!,
          taskId: summary.learning.next_task_id!,
        }));
      }
      setPage('learning');
      return;
    }
    if (domain === 'coursework') {
      const cw = summary.coursework;
      if (cw.active_course_id && cw.active_module_id && cw.active_section_id) {
        dispatchWorkspaceCommand({
          kind: 'open_section',
          courseId: cw.active_course_id,
          moduleId: cw.active_module_id,
          sectionId: cw.active_section_id,
        });
        return;
      }
      if (cw.active_course_id && cw.active_module_id) {
        dispatchWorkspaceCommand({
          kind: 'open_module',
          courseId: cw.active_course_id,
          moduleId: cw.active_module_id,
          sectionId: null,
        });
        return;
      }
      dispatchWorkspaceCommand({ kind: 'open_module', courseId: cw.active_course_id || 0 });
      return;
    }
    if (!summary.coursework.active_course_id) {
      handleQuickJump('courses');
      return;
    }
    // dojo
    const dj = summary.dojo;
    if (dj.micro_spar_course_id && dj.micro_spar_module_ids.length > 0 && dj.micro_spar_quota > 0) {
      try {
        const created = await api<{ id: number }>(
          `/courses/${dj.micro_spar_course_id}/dojo/interleaved-sessions`,
          'POST',
          {
            module_ids: dj.micro_spar_module_ids,
            quota: dj.micro_spar_quota,
            mode: 'cold_start_sparring',
            hide_module_cues: true,
            replace_active: true,
          },
        );
        dispatchWorkspaceCommand({
          kind: 'launch_dojo_session',
          courseId: dj.micro_spar_course_id,
          sessionId: created.id,
          moduleId: null,
        });
        return;
      } catch {
        // fall through to opening Dojo directly
      }
    }
    dispatchWorkspaceCommand({
      kind: 'open_dojo',
      courseId: dj.micro_spar_course_id || summary.coursework.active_course_id,
    });
  }

  function handleSelectSearchResult(item: SearchResultItem) {
    if (item.kind === 'calendar_event') {
      setPage('today');
      setTodayView('rhythm');
      window.requestAnimationFrame(() => {
        document
          .getElementById('today-schedule-card')
          ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      return;
    }
    if(item.kind==='workspace'){const target=String(item.id).split('/').slice(1).join('/');openTab(item.subtitle as Tab,/^\d+$/.test(target)?Number(target):target);return}
    if (item.kind === 'investing') {
      setInvestJump({section: item.subtitle, id: String(item.id)});
      setPage('investing');
      return;
    }
    if (item.kind === 'fitness_workout') {
      setFitnessJumpCommand((prev) => ({
        seq: (prev?.seq || 0) + 1,
        week: item.week ?? null,
        workoutId: String(item.id),
        date: item.date ?? null,
      }));
      setPage('fitness');
      return;
    }
    if (item.kind === 'resource') {
      setResourceJumpCommand((prev) => ({
        seq: (prev?.seq || 0) + 1,
        resourceId: Number(item.id),
      }));
      setPage('resources');
      return;
    }
    if (item.kind === 'learning_task') {
      setLearningJumpCommand((prev) => ({
        seq: (prev?.seq || 0) + 1,
        pathId: item.path_id ?? 0,
        taskId: Number(item.id),
      }));
      setPage('learning');
      return;
    }
    const cid = item.course_id ?? 0;
    const numericId = Number(item.id);
    if (item.kind === 'section') {
      dispatchWorkspaceCommand({
        kind: 'open_section',
        courseId: cid,
        moduleId: item.module_id,
        sectionId: item.section_id ?? numericId,
      });
      return;
    }
    if (item.kind === 'exam_ref') {
      dispatchWorkspaceCommand({
        kind: 'open_exam_ref',
        courseId: cid,
        moduleId: item.module_id,
        examCardId: numericId,
      });
      return;
    }
    if (item.kind === 'concept') {
      dispatchWorkspaceCommand({
        kind: 'open_dojo_concept',
        courseId: cid,
        conceptId: numericId,
      });
      return;
    }
    if (item.kind === 'question') {
      if (item.section_id) {
        dispatchWorkspaceCommand({
          kind: 'open_section',
          courseId: cid,
          moduleId: item.module_id,
          sectionId: item.section_id,
        });
      } else {
        dispatchWorkspaceCommand({
          kind: 'open_practice',
          courseId: cid,
          moduleId: item.module_id,
          questionId: numericId,
        });
      }
      return;
    }
    dispatchWorkspaceCommand({
      kind: 'open_module',
      courseId: cid,
      moduleId: item.module_id ?? numericId,
    });
  }

  function handleSelectUniversal(item: UniversalResult) {
    handleCitationTarget(item.target);
  }

  function handleCitationTarget(target: UniversalResult['target']) {
    switch (target.kind) {
      case 'course': dispatchWorkspaceCommand({ kind: 'open_module', courseId: Number(target.id) }); break;
      case 'module': dispatchWorkspaceCommand({ kind: 'open_module', courseId: target.course_id || 0, moduleId: Number(target.id) }); break;
      case 'concept': dispatchWorkspaceCommand({ kind: 'open_dojo_concept', courseId: target.course_id || 0, conceptId: Number(target.id) }); break;
      case 'learning_path': setLearningJumpCommand(prev => ({ seq: (prev?.seq || 0) + 1, pathId: Number(target.id), taskId: 0 })); setPage('learning'); break;
      case 'learning_task': setLearningJumpCommand(prev => ({ seq: (prev?.seq || 0) + 1, pathId: target.path_id || 0, taskId: Number(target.id) })); setPage('learning'); break;
      case 'book': openTab('Reading & Ideas', `book:${target.id}`); break;
      case 'spark': openTab('Reading & Ideas', target.book_id && target.locator_value ? `passage:${target.id}` : `spark:${target.id}`); break;
      case 'resource': setResourceJumpCommand(prev => ({ seq: (prev?.seq || 0) + 1, resourceId: Number(target.id) })); setPage('resources'); break;
      case 'person': openTab('People', Number(target.id)); break;
      case 'lab': openTab('Lab', Number(target.id)); break;
      case 'life_admin': openTab('Life Admin', Number(target.id)); break;
      case 'investing': setInvestJump({ section: target.section || 'Watchlist', id: String(target.id) }); setPage('investing'); break;
      case 'workout': setFitnessJumpCommand(prev => ({ seq: (prev?.seq || 0) + 1, week: target.week || null, workoutId: String(target.id), date: target.date || null })); setPage('fitness'); break;
    }
  }

  const activeViewMeta = getViewMeta(activeViewId);
  const isActiveViewPinned = pinnedViews.includes(activeViewId);
  const canPinActiveView = isActiveViewPinned || pinnedViews.length < MAX_PINNED_VIEWS;

  return (
    <div
      className={`app-shell${showSubnav ? ' has-subnav' : ''}${
        isAppFocusMode ? ' app-focus-mode' : ''
      }`}
    >
      {demoBanner && <aside className="demo-banner" aria-label="Demo mode">
        <span>Exploring Demo Mode (Alex Rivera) · Ready to use Personal OS for yourself?</span>
        <button type="button" onClick={() => { setBackupInitialTab('demo'); setSystemBackupOpen(true); }}>Start Fresh</button>
        <button type="button" aria-label="Dismiss demo banner" onClick={() => { sessionStorage.setItem('personal-os:demo-dismissed', '1'); setDemoBanner(false); }}>×</button>
      </aside>}
      <header className="global-header">
        <button
          type="button"
          className="global-brand"
          aria-label="Personal OS Today"
          onClick={() => {
            setAppFocusMode(false);
            setPage('today');
            setTodayView('rhythm');
          }}
        >
          <span className="brand-mark">P</span>
          <span>
            Personal<span className="brand-accent"> OS</span>
          </span>
        </button>

        <nav
          aria-label="Application navigation"
          className="global-nav"
          onKeyDown={handlePrimaryNavKeyDown}
        >
          {STUDIO_DOMAINS.map((domain) => {
            const isActive = activeDomain === domain.id;
            const Icon = DOMAIN_ICONS[domain.id];
            return (
              <button
                key={domain.id}
                type="button"
                data-domain={domain.id}
                aria-current={isActive ? 'page' : undefined}
                className={isActive ? 'global-active' : ''}
                onClick={() => navigateToDomain(domain.id)}
              >
                <Icon className="global-nav-icon" size={16} strokeWidth={1.85} aria-hidden="true" />
                <span>{domain.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="global-header-right">
          {pinnedViews.length > 0 && (
            <div className="studio-pinned-bar" aria-label="Pinned shortcuts">
              {pinnedViews.map((vid) => {
                const meta = getViewMeta(vid);
                const isCurrent = activeViewId === vid;
                return (
                  <span
                    key={vid}
                    className={`studio-pin-chip${isCurrent ? ' is-active' : ''}`}
                  >
                    <button
                      type="button"
                      className="studio-pin-jump"
                      onClick={() => navigateToView(vid)}
                      title={`Jump to ${meta.label}`}
                    >
                      <Pin size={11} strokeWidth={2} aria-hidden="true" />
                      <span>{meta.label}</span>
                    </button>
                    <button
                      type="button"
                      className="studio-pin-remove"
                      aria-label={`Unpin ${meta.label}`}
                      onClick={() => togglePinView(vid)}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <button type="button" className="theme-toggle" aria-label="Backup" onClick={() => { setBackupInitialTab('create'); setSystemBackupOpen(true); }}><span aria-hidden="true">⇩</span> <span className="theme-toggle-label">Backup</span></button>
          <button type="button" className="theme-toggle" aria-label="Dark mode" aria-pressed={darkMode} onClick={() => {
            const next = !darkMode;
            setDarkMode(next);
            try { localStorage.setItem('personal-os:theme', next ? 'dark' : 'light'); } catch { /* Storage may be unavailable. */ }
          }}>
            <span aria-hidden="true">{darkMode ? '☀' : '☾'}</span>
            <span className="theme-toggle-label">{darkMode ? 'Light' : 'Dark'}</span>
          </button>
          <button
            type="button"
            className="global-search-trigger"
            aria-label="Search (⌘K)"
            onClick={() => setCommandPaletteOpen(true)}
          >
            <span className="global-search-icon" aria-hidden="true">
              ⌕
            </span>
            <span className="global-search-label">Search</span>
            <kbd>⌘K</kbd>
          </button>
          <span className="local-indicator" title="Local-first SQLite workspace">
            <span />
            <span className="local-indicator-text">Local</span>
          </span>
        </div>
      </header>

      {showSubnav && (
        <nav
          aria-label={`${activeDomainMeta.label} navigation`}
          className="studio-subnav"
          data-domain={activeDomain}
        >
          <div className="studio-subnav-inner">
            <span className="studio-subnav-domain">{activeDomainMeta.label}</span>
            <span className="studio-subnav-sep" aria-hidden="true" />
            <div
              className="studio-subnav-tabs"
              role="tablist"
              aria-label={`${activeDomainMeta.label} views`}
              onKeyDown={handleSubnavKeyDown}
            >
              {activeDomainMeta.views.map((viewId) => {
                const view = getViewMeta(viewId);
                const isActive = activeViewId === viewId;
                return (
                  <button
                    key={viewId}
                    type="button"
                    role="tab"
                    data-view={viewId}
                    aria-selected={isActive}
                    aria-current={isActive ? 'page' : undefined}
                    tabIndex={isActive ? 0 : -1}
                    className={`studio-subnav-tab${isActive ? ' is-active' : ''}${
                      viewId === 'meditation' && isActive ? ' is-meditation' : ''
                    }`}
                    onClick={() => navigateToView(viewId)}
                  >
                    {view.label}
                  </button>
                );
              })}
            </div>

            <div className="studio-subnav-actions">
              <button
                type="button"
                className={`studio-subnav-pin${isActiveViewPinned ? ' is-pinned' : ''}`}
                aria-pressed={isActiveViewPinned}
                disabled={!canPinActiveView}
                title={
                  isActiveViewPinned
                    ? `Unpin ${activeViewMeta.label} from top bar`
                    : canPinActiveView
                      ? `Pin ${activeViewMeta.label} to top bar (max ${MAX_PINNED_VIEWS})`
                      : `Up to ${MAX_PINNED_VIEWS} pinned shortcuts — unpin one first`
                }
                onClick={() => togglePinView(activeViewId)}
              >
                {isActiveViewPinned ? (
                  <PinOff size={13} strokeWidth={1.9} aria-hidden="true" />
                ) : (
                  <Pin size={13} strokeWidth={1.9} aria-hidden="true" />
                )}
                <span>{isActiveViewPinned ? 'Pinned' : 'Pin'}</span>
              </button>
            </div>
          </div>
        </nav>
      )}

      {systemBackupOpen && <SystemBackupModal initialTab={backupInitialTab} onClose={() => setSystemBackupOpen(false)} />}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onQuickJump={handleQuickJump}
        onSelectResult={handleSelectSearchResult}
        onSelectUniversal={handleSelectUniversal}
      />

      <div hidden={page !== 'today'} className="dashboard-page">
        <div className="dashboard-inner dashboard-wide">
          <div className="today-view-bar">
            <div className="today-view-switch" role="tablist" aria-label="Today view">
              <button
                type="button"
                role="tab"
                aria-selected={todayView === 'rhythm'}
                className={todayView === 'rhythm' ? 'is-active' : ''}
                onClick={() => setTodayView('rhythm')}
              >
                Daily
              </button>
              <button type="button" role="tab" aria-selected={todayView === 'weekly'} className={todayView === 'weekly' ? 'is-active' : ''} onClick={() => { setWeeklyWeek(undefined); setTodayView('weekly'); }}>
                Weekly Review
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={todayView === 'study-plan'}
                className={todayView === 'study-plan' ? 'is-active' : ''}
                onClick={() => setTodayView('study-plan')}
              >
                Study Plan
              </button>
            </div>
          </div>

          {page==='today' && todayView !== 'weekly' && <Reminders open={openTab}/>}
          {page === 'today' && todayView !== 'weekly' && <InvestingToday open={() => { setInvestJump(null); setPage('investing'); }} />}
          {todayView === 'rhythm' && <TodayWeekly visible={page === 'today'} revision={todayRevision} onStart={week => { setWeeklyWeek(week); setTodayView('weekly'); }} />}
          {todayView === 'weekly' ? (
            <WeeklyReview week={weeklyWeek} onChanged={() => setTodayRevision(n => n + 1)} open={target => { if (target === 'Reading & Ideas' || target === 'People' || target === 'Life Admin' || target === 'Lab') openTab(target); else setPage(target); }} />
          ) : todayView === 'rhythm' ? (
            <Today
              visible={page === 'today' && todayView === 'rhythm'}
              revision={todayRevision}
              onOpenDomain={handleTodayDomainOpen}
              onOpenRecovery={() => { setFitnessRecoveryRequest(n => n + 1); setPage('fitness'); }}
            />
          ) : (
            <>
              <CommandCenter
                visible={page === 'today' && todayView === 'study-plan'}
                revision={budgetRevision}
                onOpenCourses={() => handleQuickJump('courses')}
                onJumpToModule={(cid, mid, sid) =>
                  dispatchWorkspaceCommand({
                    kind: 'open_module',
                    courseId: cid,
                    moduleId: mid,
                    sectionId: sid ?? null,
                  })
                }
                onOpenGuideSection={(cid, mid, sid, remediation) =>
                  dispatchWorkspaceCommand({
                    kind: 'open_section',
                    courseId: cid,
                    moduleId: mid,
                    sectionId: sid,
                    remediation: remediation ?? null,
                  })
                }
                onLaunchDojoSession={(cid, sessionId, mid) =>
                  dispatchWorkspaceCommand({
                    kind: 'launch_dojo_session',
                    courseId: cid,
                    sessionId,
                    moduleId: mid ?? null,
                  })
                }
                onOpenDojoModule={(cid, mid) =>
                  dispatchWorkspaceCommand({
                    kind: 'open_dojo_module',
                    courseId: cid,
                    moduleId: mid,
                  })
                }
              />
              <Budget revision={budgetRevision} />
            </>
          )}
        </div>
      </div>

      {page==="Life Admin"?<LifeAdmin key={jump.seq} jump={Number(jump.id)||0} />:tabs.includes(page as Tab)&&<StudioWorkspace key={`${page}-${jump.seq}`} tab={page as Exclude<Tab,'Life Admin'>} jumpTarget={jump.id} open={openTab} readingJumpCommand={page==='Reading & Ideas'?readingJumpCommand:null} onReturnToLearning={handleReturnToLearning} onOpenCourse={(courseId) => dispatchWorkspaceCommand({ kind: 'open_module', courseId })} onFocusModeChange={setAppFocusMode} onOpenCitation={(source: Citation) => handleCitationTarget(source.target)}/>}
      {page === 'synthesis' && <Synthesis onOpenCitation={source => handleCitationTarget(source.target)} />}
      {page === 'resources' && (
        <ResourcesTab
          clipPrefill={resourceClipPrefill}
          onConsumeClip={() => setResourceClipPrefill(null)}
          jumpCommand={resourceJumpCommand}
          onConsumeJump={() => setResourceJumpCommand(null)}
          onJumpToLearning={(pathId, taskId) => {
            setLearningJumpCommand((prev) => ({
              seq: (prev?.seq || 0) + 1,
              pathId,
              taskId,
            }));
            setPage('learning');
          }}
          onJumpToLab={(labId) => openTab('Lab', labId)}
          onJumpToSpark={(sparkId) => openTab('Reading & Ideas', `spark:${sparkId}`)}
        />
      )}
      {page === 'investing' && <Investing jump={investJump} />}
      <div hidden={page !== 'fitness'}>
        <Fitness
          visible={page === 'fitness'}
          jumpCommand={fitnessJumpCommand}
          recoveryRequest={fitnessRecoveryRequest}
          onChanged={() => setTodayRevision((n) => n + 1)}
        />
      </div>
      <div hidden={page !== 'meditation'}>
        <Meditation
          visible={page === 'meditation'}
          onToday={() => {
            setPage('today');
            setTodayView('rhythm');
          }}
        />
      </div>
      <div hidden={page !== 'learning'}>
        <ContinuousLearning
          visible={page === 'learning'}
          jumpCommand={learningJumpCommand}
          onFocusModeChange={setAppFocusMode}
          onOpenBookInReader={handleOpenBookInReader}
        />
      </div>
      <div hidden={page !== 'courses'}>
        <CoursesWorkspace
          onBudgetChange={setBudgetRevision}
          visible={page === 'courses'}
          workspaceCommand={workspaceCommand}
          requestedWorkspace={requestedCoursesWorkspace}
          onWorkspaceChange={setCoursesWorkspace}
          onFocusModeChange={setAppFocusMode}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
