import React, { useEffect, useRef, useState } from 'react';
import {
  api,
  ConfirmDeleteButton,
  LineDiffPreview,
  MathText,
  WorkedSolutionView,
} from './academicShared';
import type { Question, SolutionStep } from './academicShared';
import { splitRedundantSourceDumps } from './mathFormat';
import { provenanceClass, provenanceLabel } from './BundleImport';
import type { TutorAttach, TutorContext } from './Tutor';

type AnswerType = 'Exact' | 'Numeric' | 'Complex' | 'Expression' | 'Vector' | 'Matrix';

type ExerciseRecord = {
  answer_type: AnswerType;
  id: number;
  label: string;
  statement: string;
  source_id: number;
  anchor: string;
  has_hint: number;
  has_solution: number;
  attempts: number;
  last_verdict: string | null;
};

type ExerciseDraft = {
  answer_type: AnswerType;
  tolerance: number;
  label: string;
  statement: string;
  source_id: number;
  anchor: string;
  hint: string;
  expected: string;
  solution: string;
};

type SourceOption = {
  id: number;
  filename: string;
  mime?: string;
  page_count?: number | null;
};

type AttemptRecord = {
  id: number;
  answer: string;
  verdict: string;
  feedback: string;
  created: string;
};

type ExtractedExercise = {
  label: string;
  statement: string;
  anchor: string;
  uncertainties: string[];
};

export type ReadingBlock = {
  text: string;
  headings: string[];
  title: string;
};

// Keep code fences and display math intact; avoid a separate page for an
// empty chapter heading followed immediately by a more specific heading.
export function readingBlocks(markdown: string): ReadingBlock[] {
  const pages: ReadingBlock[] = [];
  let lines: string[] = [];
  let anchors: string[] = [];
  let fence: string | null = null;
  let inDisplayMath = false;
  let hasBody = false;

  const flush = () => {
    if (lines.join('\n').trim()) {
      pages.push({
        text: lines.join('\n'),
        headings: anchors,
        title: anchors.at(-1)?.replace(/^#{1,6}\s+/, '') || 'Introduction',
      });
    }
    lines = [];
    anchors = [];
    hasBody = false;
  };

  for (const line of markdown.split('\n')) {
    const fenceMarker = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMarker) {
      if (!fence && !inDisplayMath) {
        fence = fenceMarker[1][0];
      } else if (fence === fenceMarker[1][0]) {
        fence = null;
      }
      lines.push(line);
      hasBody = true;
      continue;
    }
    if (!fence && line.trim() === '$$') {
      inDisplayMath = !inDisplayMath;
      lines.push(line);
      hasBody = true;
      continue;
    }
    if (!fence && !inDisplayMath && /^#{1,6}\s+/.test(line)) {
      if (hasBody) {
        flush();
      }
      anchors.push(line.trim());
      lines.push(line);
      continue;
    }
    lines.push(line);
    if (line.trim()) {
      hasBody = true;
    }
  }
  flush();
  return pages;
}

const createBlankDraft = (sourceId = 0): ExerciseDraft => ({
  label: '',
  statement: '',
  source_id: sourceId,
  anchor: '',
  hint: '',
  expected: '',
  solution: '',
  answer_type: 'Exact',
  tolerance: 0,
});

function ExerciseCard({
  exercise,
  mid,
  onAttach,
  onContext,
  onSaved,
  onEdit,
  onDelete,
  manage,
}: {
  exercise: ExerciseRecord;
  mid: number;
  onAttach: TutorAttach;
  onContext: (ctx: TutorContext) => void;
  onSaved: () => Promise<void>;
  onEdit: () => void;
  onDelete: () => Promise<void>;
  manage: boolean;
}) {
  const [answer, setAnswer] = useState('');
  const [feedback, setFeedback] = useState<{ verdict: string; feedback: string } | null>(null);
  const [revealed, setRevealed] = useState<{
    kind: string;
    text: string;
    solution_steps?: SolutionStep[];
    answer_summary?: string;
    common_trap?: string;
    expected?: string;
  } | null>(null);
  const [attemptHistory, setAttemptHistory] = useState<AttemptRecord[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const exerciseContext: TutorContext = {
    moduleId: mid,
    kind: 'exercise',
    targetId: exercise.id,
    label: `Textbook exercise ${exercise.label}`,
    statement: exercise.statement,
  };
  const exerciseBase = `/modules/${mid}/exercises/${exercise.id}`;

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="exercise-card your-turn-card" onFocusCapture={() => onContext(exerciseContext)}>
      <div className="question-meta">
        <span className="pill your-turn-pill">Your Turn · Textbook Exercise</span>
        {exercise.last_verdict && (
          <span
            className={`pill ${
              exercise.last_verdict === 'Correct'
                ? 'good'
                : exercise.last_verdict === 'Incorrect'
                  ? 'warn'
                  : 'neutral'
            }`}
          >
            {exercise.last_verdict}
          </span>
        )}
        <span className="muted">{exercise.attempts} attempts</span>
      </div>

      <h3>Exercise {exercise.label}</h3>
      <MathText>{exercise.statement}</MathText>
      <p className="muted checkpoint-instruction">
        Try it on paper, then enter your answer or reasoning.
      </p>

      <div className={`exercise-answer-grid${feedback ? ' has-feedback' : ''}`}>
        <div className="exercise-answer-col">
          <textarea
            aria-label={`Answer to ${exercise.label}`}
            rows={3}
            value={answer}
            onChange={(e) => {
              setAnswer(e.target.value);
              setFeedback(null);
            }}
            placeholder="e.g. -1/4, or explain your approach"
          />

          <div className="checkpoint-actions">
            <button
              disabled={busy || !answer.trim()}
              onClick={() =>
                runAction(async () => {
                  setFeedback(await api(`${exerciseBase}/check`, 'POST', { answer }));
                  setAttemptHistory(null);
                  await onSaved();
                })
              }
            >
              Check answer
            </button>
            <button
              className="reader-quiet"
              onClick={() =>
                onAttach(exerciseContext, '', answer.trim(), answer.trim() ? 'feedback' : 'hint')
              }
            >
              ✦ Ask tutor
            </button>
            <details className="checkpoint-more">
              <summary>More</summary>
              <div className="checkpoint-menu">
                <small>Answer format: {exercise.answer_type || 'Exact'}</small>
                <a
                  href={`/api/modules/${mid}/sources/${exercise.source_id}/content`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Original source ↗
                </a>
                <button
                  className="reader-quiet"
                  onClick={() =>
                    runAction(async () => {
                      await navigator.clipboard.writeText(exercise.statement);
                    })
                  }
                >
                  Copy problem
                </button>
                {(['hint', 'solution'] as const).map((kind) => {
                  const available = kind === 'hint' ? exercise.has_hint : exercise.has_solution;
                  if (!available) return null;
                  return (
                    <button
                      className="reader-quiet"
                      key={kind}
                      disabled={busy}
                      onClick={() =>
                        runAction(async () => {
                          if (revealed?.kind === kind) {
                            setRevealed(null);
                          } else {
                            const res = await api<{
                              text: string;
                              solution_steps?: SolutionStep[];
                              answer_summary?: string;
                              common_trap?: string;
                              expected?: string;
                            }>(`${exerciseBase}/reveal?kind=${kind}`);
                            setRevealed({
                              kind,
                              text: res.text,
                              solution_steps: res.solution_steps,
                              answer_summary: res.answer_summary,
                              common_trap: res.common_trap,
                              expected: res.expected,
                            });
                          }
                        })
                      }
                    >
                      {revealed?.kind === kind ? 'Hide' : 'Show'} saved {kind}
                    </button>
                  );
                })}
                <button
                  className="reader-quiet"
                  onClick={() =>
                    runAction(async () =>
                      setAttemptHistory(
                        attemptHistory ? null : await api<AttemptRecord[]>(`${exerciseBase}/attempts`),
                      ),
                    )
                  }
                >
                  {attemptHistory ? 'Hide attempts' : 'Attempt history'}
                </button>
                {manage && (
                  <>
                    <button className="reader-quiet" onClick={onEdit}>
                      Edit exercise
                    </button>
                    <ConfirmDeleteButton
                      label="Delete exercise"
                      itemName={`Exercise ${exercise.label}`}
                      disabled={busy}
                      onConfirm={() => runAction(onDelete)}
                    />
                  </>
                )}
              </div>
            </details>
          </div>
        </div>

        {feedback && (
          <div
            className={`exercise-feedback ${feedback.verdict.toLowerCase()}`}
            role="status"
          >
            <strong>{feedback.verdict}</strong>
            <p>{feedback.feedback}</p>
          </div>
        )}
      </div>

      {revealed && (
        <article className="solution-panel">
          {revealed.kind === 'solution' ? (
            <WorkedSolutionView
              solution={revealed.text}
              solutionSteps={revealed.solution_steps}
              answerSummary={revealed.answer_summary}
              commonTrap={revealed.common_trap}
              expectedAnswer={revealed.expected}
              compact
              progressiveMode="progressive"
              resetKey={exercise.id}
            />
          ) : (
            <MathText>{revealed.text}</MathText>
          )}
        </article>
      )}

      {attemptHistory && (
        <div>
          {attemptHistory.length ? (
            attemptHistory.map((attempt) => (
              <div className="entry" key={attempt.id}>
                <small>
                  {attempt.created} · {attempt.verdict}
                </small>
                <MathText>{attempt.answer}</MathText>
                <MathText>{attempt.feedback}</MathText>
              </div>
            ))
          ) : (
            <p>No saved attempts.</p>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

type QuestionSolutionPayload = {
  solution: string;
  solution_steps: SolutionStep[];
  answer_summary: string;
  common_trap: string;
  expected_answer: string;
};

type QuestionReformatPreview = {
  before_solution: string;
  after_solution: string;
  after_solution_steps: SolutionStep[];
  answer_summary: string;
  common_trap: string;
};

function LinkedQuizCard({
  question,
  mid,
  onAttach,
  onContext,
  onPracticeInDojo,
  onQuestionUpdated,
  onUsage,
}: {
  question: Question;
  mid: number;
  onAttach: TutorAttach;
  onContext: (ctx: TutorContext) => void;
  onPracticeInDojo: (q: Question) => void;
  onQuestionUpdated?: () => Promise<void>;
  onUsage?: () => void;
}) {
  const [solutionOpen, setSolutionOpen] = useState(false);
  const [solutionData, setSolutionData] = useState<QuestionSolutionPayload | null>(null);
  const [solutionLoading, setSolutionLoading] = useState(false);
  const [solutionError, setSolutionError] = useState('');
  const [expandedImage, setExpandedImage] = useState(false);
  const [reformatBusy, setReformatBusy] = useState(false);
  const [reformatPreview, setReformatPreview] = useState<QuestionReformatPreview | null>(null);
  const [reformatError, setReformatError] = useState('');

  const quizContext: TutorContext = {
    moduleId: mid,
    kind: 'assignment',
    targetId: question.id,
    label: `${question.source} · ${question.label}`,
    statement: question.statement,
  };

  const sourceUrl = question.source_id ? `/api/sources/${question.source_id}/file` : '';
  const isImageSource = !!question.source_id && !!question.source_mime?.startsWith('image/');
  const alreadyEmbedsSource =
    !!sourceUrl && (question.statement || '').includes(sourceUrl);
  const cleanLabel = question.label.replace(/\s*\(wording unverified\)/i, '');
  const uncertainties = question.uncertainties || [];

  async function handleToggleSolution(open: boolean) {
    setSolutionOpen(open);
    if (!open || solutionData !== null || !question.has_solution) return;
    setSolutionLoading(true);
    setSolutionError('');
    try {
      const res = await api<QuestionSolutionPayload>(
        `/modules/${mid}/questions/${question.id}/solution`,
      );
      setSolutionData({
        solution: res.solution || '',
        solution_steps: res.solution_steps || [],
        answer_summary: res.answer_summary || '',
        common_trap: res.common_trap || '',
        expected_answer: res.expected_answer || '',
      });
    } catch (err) {
      setSolutionError(String(err));
    } finally {
      setSolutionLoading(false);
    }
  }

  async function handlePreviewReformat() {
    setReformatBusy(true);
    setReformatError('');
    try {
      const res = await api<QuestionReformatPreview>(
        `/questions/${question.id}/reformat-math-first`,
        'POST',
        { apply: false, allow_cloud: true },
      );
      setReformatPreview(res);
      onUsage?.();
    } catch (err) {
      setReformatError(err instanceof Error ? err.message : String(err));
    } finally {
      setReformatBusy(false);
    }
  }

  async function handleApplyReformat() {
    if (!reformatPreview) return;
    setReformatBusy(true);
    setReformatError('');
    try {
      const res = await api<QuestionReformatPreview>(
        `/questions/${question.id}/reformat-math-first`,
        'POST',
        {
          apply: true,
          proposed_solution_steps: reformatPreview.after_solution_steps,
          proposed_solution: reformatPreview.after_solution,
          answer_summary: reformatPreview.answer_summary,
          common_trap: reformatPreview.common_trap,
          allow_cloud: true,
        },
      );
      setSolutionData({
        solution: res.after_solution,
        solution_steps: res.after_solution_steps,
        answer_summary: res.answer_summary,
        common_trap: res.common_trap,
        expected_answer: solutionData?.expected_answer || '',
      });
      setReformatPreview(null);
      await onQuestionUpdated?.();
    } catch (err) {
      setReformatError(err instanceof Error ? err.message : String(err));
    } finally {
      setReformatBusy(false);
    }
  }

  return (
    <section
      className="linked-quiz-card"
      aria-label={`${question.source} problem ${cleanLabel}`}
      onFocusCapture={() => onContext(quizContext)}
    >
      <div className="question-meta">
        <span className="pill quiz-source-pill">
          {question.source === 'Quiz' ? 'Original Graded Quiz' : 'Original HW'}
        </span>
        {question.group_name && <span className="pill neutral">{question.group_name}</span>}
        {question.answer_provenance && (
          <span className={`pill ${provenanceClass(question.answer_provenance)}`}>
            {provenanceLabel(question.answer_provenance)}
          </span>
        )}
        {uncertainties.length > 0 && (
          <span className="pill caution">
            ⚠ {uncertainties.length} review {uncertainties.length === 1 ? 'note' : 'notes'}
          </span>
        )}
      </div>

      <div className="linked-quiz-heading">
        <h4>{cleanLabel}</h4>
        {question.stable_id && question.stable_id !== cleanLabel && (
          <small className="muted">{question.stable_id}</small>
        )}
      </div>

      <MathText>{question.statement}</MathText>

      {isImageSource && !alreadyEmbedsSource && (
        <figure className={`linked-quiz-figure${expandedImage ? ' is-expanded' : ''}`}>
          <img
            src={sourceUrl}
            alt={`Original screenshot for ${cleanLabel}`}
            onClick={() => setExpandedImage((prev) => !prev)}
          />
          <figcaption>
            <span className="muted">
              {question.source_filename || 'Original problem screenshot'}
            </span>
            <span className="linked-quiz-figure-actions">
              <button
                type="button"
                className="reader-quiet"
                onClick={() => setExpandedImage((prev) => !prev)}
              >
                {expandedImage ? 'Shrink image' : 'Expand image'}
              </button>
              <a href={sourceUrl} target="_blank" rel="noreferrer" className="reader-quiet">
                Open full size ↗
              </a>
            </span>
          </figcaption>
        </figure>
      )}

      {question.source_id && !isImageSource && (
        <div className="linked-quiz-source-row">
          <a href={sourceUrl} target="_blank" rel="noreferrer" className="secondary-link">
            View source ({question.source_filename || 'Original file'}) ↗
          </a>
        </div>
      )}

      {isImageSource && alreadyEmbedsSource && (
        <div className="linked-quiz-source-row">
          <a href={sourceUrl} target="_blank" rel="noreferrer" className="reader-quiet">
            Open original screenshot ({question.source_filename || 'image'}) ↗
          </a>
        </div>
      )}

      {uncertainties.length > 0 && (
        <div className="linked-quiz-uncertainties" role="note">
          <strong>Verify before relying on key:</strong>
          <ul>
            {uncertainties.map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      {question.has_solution ? (
        <details
          className="linked-quiz-solution"
          open={solutionOpen}
          onToggle={(e) => void handleToggleSolution(e.currentTarget.open)}
        >
          <summary>Show worked solution</summary>
          <div className="linked-quiz-solution-body">
            {solutionLoading && <p className="muted">Loading worked solution…</p>}
            {solutionError && (
              <p role="alert" className="error">
                {solutionError}
              </p>
            )}
            {solutionData !== null && !solutionLoading && (
              <article className="solution-panel">
                <WorkedSolutionView
                  solution={solutionData.solution}
                  solutionSteps={solutionData.solution_steps}
                  answerSummary={solutionData.answer_summary}
                  commonTrap={solutionData.common_trap}
                  expectedAnswer={solutionData.expected_answer}
                  compact
                  progressiveMode="progressive"
                  resetKey={question.id}
                />
                <div className="reformat-inline-bar">
                  <button
                    type="button"
                    className="reader-quiet reformat-btn"
                    disabled={reformatBusy}
                    onClick={() => void handlePreviewReformat()}
                  >
                    {reformatBusy ? 'Reformatting…' : '✦ Reformat to Math | Why'}
                  </button>
                </div>
                {reformatError && (
                  <p role="alert" className="error">
                    {reformatError}
                  </p>
                )}
                {reformatPreview && (
                  <div className="proposal-card reformat-preview-card">
                    <div className="proposal-header">
                      <strong>Preview Math | Why reformat</strong>
                      <span className="proposal-status-badge status-pending">Review diff</span>
                    </div>
                    <WorkedSolutionView
                      solution={reformatPreview.after_solution}
                      solutionSteps={reformatPreview.after_solution_steps}
                      answerSummary={reformatPreview.answer_summary}
                      commonTrap={reformatPreview.common_trap}
                      compact
                    />
                    <details className="worked-setup-notes">
                      <summary>View Markdown diff</summary>
                      <LineDiffPreview
                        beforeText={reformatPreview.before_solution}
                        afterText={reformatPreview.after_solution}
                        ariaLabel="Solution Math | Why diff preview"
                      />
                    </details>
                    <div className="proposal-actions">
                      <button
                        type="button"
                        disabled={reformatBusy}
                        onClick={() => void handleApplyReformat()}
                      >
                        Apply Math | Why
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={reformatBusy}
                        onClick={() => setReformatPreview(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </article>
            )}
          </div>
        </details>
      ) : (
        <p className="muted linked-quiz-no-solution">No worked solution saved yet.</p>
      )}

      <div className="linked-quiz-actions">
        <button type="button" onClick={() => onPracticeInDojo(question)}>
          Practice in Dojo →
        </button>
        <button
          type="button"
          className="reader-quiet"
          onClick={() => onAttach(quizContext, '', '', 'explain')}
        >
          ✦ Ask Tutor
        </button>
      </div>
    </section>
  );
}

type InteractiveGuideProps = {
  mid: number;
  sid: number;
  sections: { id: number; name: string }[];
  onSelectSection: (id: number) => void;
  guide: string;
  manage: boolean;
  assigned: string[];
  linkedQuestions: Question[];
  onPracticeInDojo: (question: Question) => void;
  focusMode: boolean;
  onToggleFocusMode: () => void;
  onUsage: () => void;
  onAttach: TutorAttach;
  onContext: (ctx: TutorContext) => void;
  onReadingContext: (ctx: TutorContext) => void;
  visible: boolean;
  onContinue: () => void;
  continueLabel: string;
  helpRevision: number;
  onGuideUpdated?: () => Promise<void>;
};

export default function InteractiveGuide({
  mid,
  sid,
  sections,
  onSelectSection,
  guide,
  manage,
  assigned,
  linkedQuestions,
  onPracticeInDojo,
  focusMode,
  onToggleFocusMode,
  onUsage,
  onAttach,
  onContext,
  onReadingContext,
  visible,
  onContinue,
  continueLabel,
  helpRevision,
  onGuideUpdated,
}: InteractiveGuideProps) {
  const [exercises, setExercises] = useState<ExerciseRecord[]>([]);
  const [sources, setSources] = useState<SourceOption[]>([]);
  const [exerciseDraft, setExerciseDraft] = useState<ExerciseDraft>(createBlankDraft());
  const [editingExerciseId, setEditingExerciseId] = useState<number | null>(null);
  const [references, setReferences] = useState(assigned.join(', '));
  const [extractedExercises, setExtractedExercises] = useState<ExtractedExercise[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showManager, setShowManager] = useState(false);
  const [isVerified, setIsVerified] = useState(false);
  const [showSourcePane, setShowSourcePane] = useState(false);
  const [pinSourceSideBySide, setPinSourceSideBySide] = useState(false);
  const [viewerSourceId, setViewerSourceId] = useState(0);
  const [viewerTextContent, setViewerTextContent] = useState('');
  const [viewerTextLoading, setViewerTextLoading] = useState(false);
  const [viewerTextError, setViewerTextError] = useState('');
  const [extractPageStart, setExtractPageStart] = useState('');
  const [extractPageEnd, setExtractPageEnd] = useState('');
  const [sectionReformatBusy, setSectionReformatBusy] = useState(false);
  const [sectionReformatPreview, setSectionReformatPreview] = useState<{
    before_guide: string;
    after_guide: string;
  } | null>(null);
  const [sectionReformatTab, setSectionReformatTab] = useState<'diff' | 'rendered'>('diff');
  const [sectionReformatError, setSectionReformatError] = useState('');
  const [sectionReformatNotice, setSectionReformatNotice] = useState('');

  const sectionApiBase = `/modules/${mid}/sections/${sid}`;
  const positionStorageKey = `personal-os:reading:${mid}:${sid}`;

  const [isFocused, setIsFocused] = useState(true);
  const [blockPosition, setBlockPosition] = useState(() => {
    try {
      return Math.max(0, Number(localStorage.getItem(positionStorageKey) || 0) || 0);
    } catch {
      return 0;
    }
  });
  const [textSelection, setTextSelection] = useState<{ text: string; block: number } | null>(null);
  const [showContents, setShowContents] = useState(false);

  const readerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const linkedQuizRef = useRef<HTMLElement>(null);

  const jumpToLinkedQuestions = () => {
    setShowContents(false);
    if (isFocused && blocks.length > 0 && activeIndex !== blocks.length - 1) {
      setBlockPosition(blocks.length - 1);
      try {
        localStorage.setItem(positionStorageKey, String(blocks.length - 1));
      } catch {
        /* Ignore storage errors */
      }
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        linkedQuizRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  };

  const moveToBlock = (targetIndex: number) => {
    setBlockPosition(targetIndex);
    setTextSelection(null);
    setShowContents(false);
    try {
      localStorage.setItem(positionStorageKey, String(targetIndex));
    } catch {
      /* Ignore storage errors */
    }
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
    requestAnimationFrame(() => {
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0;
      }
      toolbarRef.current?.focus({ preventScroll: true });
    });
  };

  const loadExercises = async () => {
    setExercises(await api<ExerciseRecord[]>(`${sectionApiBase}/exercises`));
  };

  useEffect(() => {
    let active = true;
    Promise.all([
      api<ExerciseRecord[]>(`${sectionApiBase}/exercises`),
      api<SourceOption[]>(`/modules/${mid}/sources`),
    ])
      .then(([exerciseList, sourceList]) => {
        if (active) {
          setExercises(exerciseList);
          setSources(sourceList);
          const preferredDefault =
            sourceList.find((s) => s.mime === 'application/pdf') ||
            sourceList.find((s) => s.mime?.startsWith('image/')) ||
            sourceList[0];
          setViewerSourceId((prev) =>
            prev && sourceList.some((s) => s.id === prev) ? prev : preferredDefault?.id || 0,
          );
        }
      })
      .catch((err) => {
        if (active) setError(String(err));
      });
    return () => {
      active = false;
    };
  }, [sectionApiBase, helpRevision]);

  const activeViewerSource = sources.find((s) => s.id === viewerSourceId);
  const isViewerTextSource =
    activeViewerSource?.mime === 'text/plain' || activeViewerSource?.mime === 'text/markdown';

  useEffect(() => {
    if (!showSourcePane || !activeViewerSource || !isViewerTextSource) {
      setViewerTextContent('');
      setViewerTextLoading(false);
      setViewerTextError('');
      return;
    }
    let active = true;
    setViewerTextLoading(true);
    setViewerTextError('');
    fetch(`/api/sources/${activeViewerSource.id}/file`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => {
        if (active) setViewerTextContent(text);
      })
      .catch((err) => {
        if (active) setViewerTextError(String(err));
      })
      .finally(() => {
        if (active) setViewerTextLoading(false);
      });
    return () => {
      active = false;
    };
  }, [showSourcePane, activeViewerSource?.id, isViewerTextSource]);

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  const pages = readingBlocks(guide);
  const headings = pages.flatMap((page) => page.headings);
  const blocks = pages.map((page) => page.text);
  const activeIndex = Math.min(blockPosition, Math.max(0, blocks.length - 1));

  const titleFor = (_block: string, index: number) =>
    pages[index]?.title.slice(0, 120) || 'Section guide';

  const contextFor = (index: number): TutorContext => ({
    moduleId: mid,
    kind: 'section',
    targetId: sid,
    label: blocks[index] ? titleFor(blocks[index], index) : 'Section guide',
    excerpt: blocks[index]?.slice(0, 4000) || '',
  });

  const currentBlock = blocks[activeIndex] || '';
  const currentLabel = titleFor(currentBlock, activeIndex);

  useEffect(() => {
    if (visible) {
      onReadingContext({
        moduleId: mid,
        kind: 'section',
        targetId: sid,
        label: currentLabel,
        excerpt: currentBlock.slice(0, 4000),
      });
    }
  }, [visible, mid, sid, currentBlock, currentLabel]);

  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable = !!target?.closest(
        'input,textarea,select,button,a,summary,[contenteditable=true]',
      );
      if (e.key === 'Escape' && showSourcePane && !target?.closest('input,textarea,select,[contenteditable=true]')) {
        e.preventDefault();
        setShowSourcePane(false);
        return;
      }
      if (e.key === 'Escape' && showContents && !target?.closest('input,textarea,select,[contenteditable=true]')) {
        e.preventDefault();
        setShowContents(false);
        return;
      }
      if (e.key === 'Escape' && focusMode && !target?.closest('input,textarea,select,[contenteditable=true]')) {
        e.preventDefault();
        onToggleFocusMode();
        return;
      }
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        inEditable ||
        window.getSelection()?.toString()
      ) {
        return;
      }
      if ((e.key === 'f' || e.key === 'F') && !manage) {
        e.preventDefault();
        onToggleFocusMode();
        return;
      }
      if (!isFocused || !blocks.length) return;
      if (e.key === 'ArrowRight' && activeIndex < blocks.length - 1) {
        e.preventDefault();
        moveToBlock(activeIndex + 1);
      }
      if (e.key === 'ArrowLeft' && activeIndex > 0) {
        e.preventDefault();
        moveToBlock(activeIndex - 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visible, isFocused, activeIndex, blocks.length, focusMode, manage, onToggleFocusMode, showSourcePane, showContents]);

  const captureSelection = (blockIdx: number) => {
    const selected = window.getSelection();
    const text = selected?.toString().trim() || '';
    if (
      text &&
      selected?.anchorNode &&
      selected.focusNode &&
      readerRef.current?.contains(selected.anchorNode) &&
      readerRef.current?.contains(selected.focusNode)
    ) {
      setTextSelection({ text: text.slice(0, 4000), block: blockIdx });
    } else {
      setTextSelection(null);
    }
  };

  const placedExerciseIds = new Set<number>(
    exercises.filter((ex) => headings.includes(ex.anchor)).map((ex) => ex.id),
  );

  const renderExerciseCard = (exercise: ExerciseRecord) => (
    <ExerciseCard
      key={exercise.id}
      exercise={exercise}
      mid={mid}
      manage={manage}
      onAttach={onAttach}
      onContext={onContext}
      onSaved={loadExercises}
      onEdit={() =>
        runAction(async () => {
          setExerciseDraft(await api<ExerciseDraft>(`/modules/${mid}/exercises/${exercise.id}/edit`));
          setEditingExerciseId(exercise.id);
          setShowManager(true);
          setIsVerified(false);
        })
      }
      onDelete={async () => {
        await api(`/exercises/${exercise.id}`, 'DELETE');
        if (editingExerciseId === exercise.id) {
          setEditingExerciseId(null);
          setExerciseDraft(createBlankDraft(exerciseDraft.source_id));
        }
        await loadExercises();
      }}
    />
  );

  const unplacedExercises = exercises.filter((ex) => !placedExerciseIds.has(ex.id));

  const updateDraftField = (key: keyof ExerciseDraft, value: string | number) =>
    setExerciseDraft((prev) => ({ ...prev, [key]: value }));

  return (
    <div
      className={`interactive-guide ${isFocused ? 'focused-reader' : 'document-reader'}`}
      ref={readerRef}
    >
      <div className="reader-toolbar" ref={toolbarRef} tabIndex={-1}>
        <div className="reader-toolbar-left">
          {sections.length > 0 && (
            <div className="reader-section-picker">
              <label htmlFor="reading-section-select" className="sr-only">
                Section
              </label>
              <select
                id="reading-section-select"
                aria-label="Section"
                value={sid}
                onChange={(e) => onSelectSection(Number(e.target.value))}
              >
                {sections.map((sec) => (
                  <option key={sec.id} value={sec.id}>
                    {sec.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="reader-location">
            <small>
              {isFocused && blocks.length
                ? `Concept ${activeIndex + 1} of ${blocks.length}`
                : 'Section reading'}
            </small>
            {isFocused && blocks.length > 0 && (
              <div
                className="reader-segments"
                aria-label={`Reading position ${activeIndex + 1} of ${blocks.length}`}
              >
                {blocks.map((_, i) => (
                  <span
                    key={i}
                    className={i < activeIndex ? 'past' : i === activeIndex ? 'current' : ''}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="reader-toolbar-controls">
          {linkedQuestions.length > 0 && (
            <button
              type="button"
              className="reader-quiet reader-quiz-jump"
              onClick={jumpToLinkedQuestions}
            >
              Quiz/HW ({linkedQuestions.length})
            </button>
          )}

          <details
            open={showContents}
            onToggle={(e) => setShowContents(e.currentTarget.open)}
            className="reader-contents"
          >
            <summary>Contents</summary>
            <div className="reader-toc">
              {blocks.map((block, i) => (
                <button
                  key={i}
                  className="reader-quiet"
                  aria-current={activeIndex === i ? 'step' : undefined}
                  onClick={() => {
                    setIsFocused(true);
                    moveToBlock(i);
                  }}
                >
                  {i + 1}. {titleFor(block, i)}
                </button>
              ))}
              {linkedQuestions.length > 0 && (
                <button
                  type="button"
                  className="reader-quiet reader-toc-quiz"
                  onClick={jumpToLinkedQuestions}
                >
                  ★ Linked Quiz / HW ({linkedQuestions.length})
                </button>
              )}
            </div>
          </details>

          <button
            type="button"
            className="reader-quiet"
            aria-pressed={showSourcePane}
            onClick={() => {
              setShowSourcePane((prev) => {
                const next = !prev;
                if (next && !viewerSourceId && sources.length) {
                  setViewerSourceId(sources[0].id);
                }
                return next;
              });
            }}
          >
            {showSourcePane ? 'Hide source' : 'Source pane'}
          </button>

          <button
            type="button"
            className="reader-quiet"
            onClick={() => {
              setTextSelection(null);
              setIsFocused((prev) => !prev);
            }}
          >
            {isFocused ? 'Full document' : 'Focused reading'}
          </button>

          {guide.trim().length > 0 && (
            <button
              type="button"
              className="reader-quiet reformat-btn"
              disabled={sectionReformatBusy}
              title="Convert dense prose examples in this section into Math | Why tables (with diff preview)"
              onClick={async () => {
                setSectionReformatBusy(true);
                setSectionReformatError('');
                setSectionReformatNotice('');
                try {
                  const res = await api<{ before_guide: string; after_guide: string }>(
                    `/sections/${sid}/reformat-math-first`,
                    'POST',
                    { apply: false, allow_cloud: true },
                  );
                  setSectionReformatPreview(res);
                  setSectionReformatTab('diff');
                  onUsage();
                } catch (err) {
                  setSectionReformatError(err instanceof Error ? err.message : String(err));
                } finally {
                  setSectionReformatBusy(false);
                }
              }}
            >
              {sectionReformatBusy ? 'Reformatting…' : '✦ Reformat to Math | Why'}
            </button>
          )}

          {!manage && (
            <button
              type="button"
              className={`reader-quiet reader-focus-btn${focusMode ? ' is-active' : ''}`}
              aria-pressed={focusMode}
              title={focusMode ? 'Exit Focus Mode (Esc or f)' : 'Focus Mode — hide chrome (f)'}
              onClick={onToggleFocusMode}
            >
              {focusMode ? 'Exit focus' : 'Focus'}
            </button>
          )}
        </div>
      </div>

      {sectionReformatError && (
        <p role="alert" className="error">
          {sectionReformatError}
        </p>
      )}
      {sectionReformatNotice && (
        <p role="status" className="reformat-notice">
          {sectionReformatNotice}
        </p>
      )}
      {sectionReformatPreview && (
        <section
          className="proposal-card reformat-preview-card"
          aria-label="Guide Math | Why reformat preview"
        >
          <div className="proposal-header">
            <div>
              <strong>Preview Math | Why guide reformat</strong>
              <p className="muted reformat-subtitle">
                Applying saves your current guide as a revision snapshot first so nothing is lost.
              </p>
            </div>
            <div className="exam-view-toggle" role="group" aria-label="Reformat preview mode">
              <button
                type="button"
                className={sectionReformatTab === 'diff' ? 'choice selected-choice' : 'choice'}
                onClick={() => setSectionReformatTab('diff')}
              >
                Diff preview
              </button>
              <button
                type="button"
                className={sectionReformatTab === 'rendered' ? 'choice selected-choice' : 'choice'}
                onClick={() => setSectionReformatTab('rendered')}
              >
                Rendered Math | Why
              </button>
            </div>
          </div>

          {sectionReformatTab === 'diff' ? (
            <LineDiffPreview
              beforeText={sectionReformatPreview.before_guide}
              afterText={sectionReformatPreview.after_guide}
              ariaLabel="Section guide Math | Why diff preview"
            />
          ) : (
            <div className="reformat-rendered-preview">
              <MathText>{sectionReformatPreview.after_guide}</MathText>
            </div>
          )}

          <div className="proposal-actions">
            <button
              type="button"
              disabled={sectionReformatBusy}
              onClick={async () => {
                setSectionReformatBusy(true);
                setSectionReformatError('');
                try {
                  const res = await api<{ applied: boolean; revision_id: number | null }>(
                    `/sections/${sid}/reformat-math-first`,
                    'POST',
                    {
                      apply: true,
                      proposed_guide: sectionReformatPreview.after_guide,
                      allow_cloud: true,
                    },
                  );
                  setSectionReformatPreview(null);
                  setSectionReformatNotice(
                    `Applied Math | Why reformat (saved previous guide as revision #${res.revision_id ?? 'snapshot'}).`,
                  );
                  await onGuideUpdated?.();
                } catch (err) {
                  setSectionReformatError(err instanceof Error ? err.message : String(err));
                } finally {
                  setSectionReformatBusy(false);
                }
              }}
            >
              Apply &amp; save revision
            </button>
            <button
              type="button"
              className="secondary"
              disabled={sectionReformatBusy}
              onClick={() => setSectionReformatPreview(null)}
            >
              Cancel
            </button>
          </div>
        </section>
      )}

      <div
        className={`reader-stage ${
          showSourcePane && pinSourceSideBySide ? 'reader-split-layout' : 'reader-single-layout'
        }`}
      >
        <div className="reader-body" ref={bodyRef} tabIndex={0} aria-label="Reading content">
        {blocks.length ? (
          blocks.map((block, i) => {
            const anchoredHere = exercises.filter(
              (ex) =>
                pages[i].headings.includes(ex.anchor) &&
                pages.findIndex((p) => p.headings.includes(ex.anchor)) === i,
            );
            if (isFocused && i !== activeIndex) {
              return null;
            }
            return (
              <React.Fragment key={i}>
                <article
                  className="reading-card"
                  onPointerUp={() => captureSelection(i)}
                  onKeyUp={() => captureSelection(i)}
                  onClick={() => {
                    if (!isFocused && !window.getSelection()?.toString()) {
                      setBlockPosition(i);
                      try {
                        localStorage.setItem(positionStorageKey, String(i));
                      } catch {
                        /* Ignore storage errors */
                      }
                      onReadingContext(contextFor(i));
                    }
                  }}
                >
                  {splitRedundantSourceDumps(block).map((seg, segIdx) =>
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
                  )}
                  {textSelection?.block === i && (
                    <div className="reader-selection">
                      <small>Selected text</small>
                      <button
                        className="reader-quiet"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          const ctx = contextFor(i);
                          onReadingContext(ctx);
                          onAttach(ctx, textSelection.text);
                          setTextSelection(null);
                          window.getSelection()?.removeAllRanges();
                        }}
                      >
                        ✦ Ask tutor about selection
                      </button>
                    </div>
                  )}
                </article>
                {anchoredHere.map(renderExerciseCard)}
              </React.Fragment>
            );
          })
        ) : (
          <p className="muted">
            No guide yet. Add or draft a guide to place exercises alongside its concepts.
          </p>
        )}

        {unplacedExercises.length > 0 &&
          (!isFocused || activeIndex === blocks.length - 1 || !blocks.length) && (
            <div>
              <h3>Additional textbook exercises</h3>
              <p className="muted">These exercises have no matching guide heading yet.</p>
              {unplacedExercises.map(renderExerciseCard)}
            </div>
          )}

        {linkedQuestions.length > 0 &&
          (!isFocused || activeIndex === blocks.length - 1 || !blocks.length) && (
            <section
              ref={linkedQuizRef}
              className="linked-quiz-section"
              aria-label="Section-linked graded problems"
            >
              <div className="linked-quiz-section-head">
                <div>
                  <span className="eyebrow">LINKED GRADED PROBLEMS</span>
                  <h3>
                    Original Quiz &amp; Homework ({linkedQuestions.length})
                  </h3>
                </div>
                <span className="muted">
                  Try on paper first, then expand the math-first worked solution or drill in Dojo.
                </span>
              </div>
              {linkedQuestions.map((q) => (
                <LinkedQuizCard
                  key={q.id}
                  question={q}
                  mid={mid}
                  onAttach={onAttach}
                  onContext={onContext}
                  onPracticeInDojo={onPracticeInDojo}
                  onQuestionUpdated={onGuideUpdated}
                  onUsage={onUsage}
                />
              ))}
            </section>
          )}
        </div>

        {showSourcePane && !pinSourceSideBySide && (
          <div
            className="source-drawer-backdrop"
            aria-hidden="true"
            onClick={() => setShowSourcePane(false)}
          />
        )}

        {showSourcePane && (
          <aside
            className={`source-viewer-pane ${
              pinSourceSideBySide ? 'source-viewer-pinned' : 'source-viewer-overlay'
            }`}
            data-source-mode={pinSourceSideBySide ? 'pinned' : 'overlay'}
            aria-label="Original source viewer"
          >
            <div className="source-viewer-header">
              <select
                aria-label="Source viewer file"
                value={viewerSourceId}
                onChange={(e) => setViewerSourceId(Number(e.target.value))}
              >
                <option value={0}>Choose a source</option>
                {sources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.filename}
                    {src.page_count ? ` (${src.page_count}p)` : ''}
                  </option>
                ))}
              </select>
              <div className="source-viewer-actions">
                <button
                  type="button"
                  className={`reader-quiet source-pin-toggle${pinSourceSideBySide ? ' is-pinned' : ''}`}
                  aria-pressed={pinSourceSideBySide}
                  title={
                    pinSourceSideBySide
                      ? 'Switch back to non-disruptive overlay drawer'
                      : 'Pin source pane side-by-side on wide screens'
                  }
                  onClick={() => setPinSourceSideBySide((prev) => !prev)}
                >
                  {pinSourceSideBySide ? 'Unpin' : 'Pin side-by-side'}
                </button>
                {viewerSourceId > 0 && (
                  <a
                    href={`/api/sources/${viewerSourceId}/file`}
                    target="_blank"
                    rel="noreferrer"
                    className="reader-quiet"
                  >
                    Open ↗
                  </a>
                )}
                <button
                  type="button"
                  className="reader-quiet"
                  aria-label="Close source pane"
                  onClick={() => setShowSourcePane(false)}
                >
                  ×
                </button>
              </div>
            </div>
            <div className="source-viewer-content">
              {(() => {
                const viewerSource = sources.find((s) => s.id === viewerSourceId);
                if (!sources.length) {
                  return (
                    <p className="muted">
                      No uploaded sources yet. Upload a PDF or screenshot in Prepare to view it
                      beside your guide.
                    </p>
                  );
                }
                if (!viewerSource) {
                  return <p className="muted">Select a source above to inspect it side-by-side.</p>;
                }
                const fileUrl = `/api/sources/${viewerSource.id}/file`;
                if (viewerSource.mime?.startsWith('image/')) {
                  return (
                    <img
                      className="source-viewer-image"
                      src={fileUrl}
                      alt={`Original source ${viewerSource.filename}`}
                    />
                  );
                }
                if (
                  viewerSource.mime === 'text/plain' ||
                  viewerSource.mime === 'text/markdown'
                ) {
                  if (viewerTextLoading) {
                    return <p className="muted">Loading {viewerSource.filename}…</p>;
                  }
                  if (viewerTextError) {
                    return (
                      <p role="alert" className="error">
                        Could not load {viewerSource.filename}: {viewerTextError}
                      </p>
                    );
                  }
                  if (viewerSource.mime === 'text/markdown') {
                    return (
                      <div
                        className="source-viewer-text source-viewer-markdown"
                        aria-label={`Markdown source ${viewerSource.filename}`}
                      >
                        <MathText>{viewerTextContent}</MathText>
                      </div>
                    );
                  }
                  return (
                    <pre
                      className="source-viewer-text"
                      aria-label={`Text source ${viewerSource.filename}`}
                    >
                      {viewerTextContent}
                    </pre>
                  );
                }
                return (
                  <iframe
                    className="source-viewer-frame"
                    title={`Original PDF ${viewerSource.filename}`}
                    src={fileUrl}
                  />
                );
              })()}
            </div>
          </aside>
        )}
      </div>

      {blocks.length > 0 && (
        <footer className="reader-footer">
          {isFocused && (
            <button
              className="reader-quiet"
              disabled={activeIndex === 0}
              onClick={() => moveToBlock(activeIndex - 1)}
            >
              ← Previous concept
            </button>
          )}
          <span>
            {exercises.length > 0
              ? `${exercises.filter((ex) => ex.last_verdict === 'Correct').length}/${exercises.length} checkpoints correct`
              : ''}
          </span>
          {isFocused && activeIndex < blocks.length - 1 ? (
            <button onClick={() => moveToBlock(activeIndex + 1)}>Next concept →</button>
          ) : (
            <button onClick={onContinue}>{continueLabel} →</button>
          )}
        </footer>
      )}

      {manage && (
        <details
          open={showManager}
          onToggle={(e) => setShowManager(e.currentTarget.open)}
          className="management"
        >
          <summary>Manage textbook practice</summary>
          <p>
            Import exact assigned textbook exercises from an authorized source. Verify the full
            wording, diagrams and any answer key. These records never enter the Dojo.
          </p>

          <label>
            Source PDF or screenshot
            <select
              value={exerciseDraft.source_id}
              disabled={busy}
              onChange={(e) => {
                updateDraftField('source_id', Number(e.target.value));
                setIsVerified(false);
                setExtractedExercises([]);
              }}
            >
              <option value={0}>Choose a source already uploaded in Prepare</option>
              {sources.map((src) => (
                <option key={src.id} value={src.id}>
                  {src.filename}
                </option>
              ))}
            </select>
          </label>

          <button
            className="secondary"
            disabled={busy}
            onClick={() =>
              runAction(async () => setSources(await api<SourceOption[]>(`/modules/${mid}/sources`)))
            }
          >
            Refresh uploaded sources
          </button>
          {exerciseDraft.source_id > 0 && (
            <a
              href={`/api/modules/${mid}/sources/${exerciseDraft.source_id}/content`}
              target="_blank"
              rel="noreferrer"
            >
              {' '}
              View selected source
            </a>
          )}

          <label>
            Assigned exercise references
            <input
              value={references}
              onChange={(e) => setReferences(e.target.value)}
              placeholder="e.g. 1, 5, 15"
            />
          </label>
          {sources.find((s) => s.id === exerciseDraft.source_id)?.mime === 'application/pdf' && (
            <div className="pdf-range-inputs">
              <label>
                From page
                <input
                  type="number"
                  min={1}
                  placeholder="1"
                  value={extractPageStart}
                  onChange={(e) => setExtractPageStart(e.target.value)}
                />
              </label>
              <label>
                To page
                <input
                  type="number"
                  min={1}
                  placeholder="End"
                  value={extractPageEnd}
                  onChange={(e) => setExtractPageEnd(e.target.value)}
                />
              </label>
            </div>
          )}
          <button
            disabled={busy || !exerciseDraft.source_id || !references.trim()}
            onClick={() =>
              runAction(async () => {
                const payload: Record<string, unknown> = {
                  source_id: exerciseDraft.source_id,
                  references,
                  allow_cloud: true,
                };
                if (extractPageStart.trim() !== '') {
                  payload.page_start = Number(extractPageStart);
                }
                if (extractPageEnd.trim() !== '') {
                  payload.page_end = Number(extractPageEnd);
                }
                const res = await api(`${sectionApiBase}/extract-exercises`, 'POST', payload);
                onUsage();
                setExtractedExercises(res.exercises.exercises);
                setWarnings(res.exercises.uncertainties);
              })
            }
          >
            Extract from source with AI
          </button>

          {warnings.map((warning, i) => (
            <p key={i} className="muted">
              {warning}
            </p>
          ))}

          {extractedExercises.map((item, i) => (
            <div key={i} className="entry">
              <strong>{item.label}</strong>
              <MathText>{item.statement}</MathText>
              {item.uncertainties.map((warning, j) => (
                <p className="muted" key={j}>
                  Verify: {warning}
                </p>
              ))}
              <button
                className="secondary"
                onClick={() => {
                  setExerciseDraft({
                    ...createBlankDraft(exerciseDraft.source_id),
                    label: item.label,
                    statement: item.statement,
                    anchor: headings.includes(item.anchor) ? item.anchor : '',
                  });
                  setEditingExerciseId(null);
                  setIsVerified(false);
                  setExtractedExercises((prev) => prev.filter((_, j) => j !== i));
                }}
              >
                Load draft for verification
              </button>
            </div>
          ))}

          <h3>{editingExerciseId ? 'Edit verified exercise' : 'Add verified exercise'}</h3>
          <label>
            Textbook reference
            <input
              value={exerciseDraft.label}
              onChange={(e) => {
                updateDraftField('label', e.target.value);
                setIsVerified(false);
              }}
            />
          </label>
          <label>
            Exact original statement
            <textarea
              rows={5}
              value={exerciseDraft.statement}
              onChange={(e) => {
                updateDraftField('statement', e.target.value);
                setIsVerified(false);
              }}
            />
          </label>
          <label>
            Place after concept
            <select
              value={exerciseDraft.anchor}
              onChange={(e) => updateDraftField('anchor', e.target.value)}
            >
              <option value="">End of guide</option>
              {[...new Set(headings)].map((heading) => (
                <option key={heading}>{heading}</option>
              ))}
            </select>
          </label>
          <label>
            Answer format
            <select
              value={exerciseDraft.answer_type}
              onChange={(e) => {
                updateDraftField('answer_type', e.target.value);
                setIsVerified(false);
              }}
            >
              {['Exact', 'Numeric', 'Complex', 'Expression', 'Vector', 'Matrix'].map((kind) => (
                <option key={kind}>{kind}</option>
              ))}
            </select>
          </label>
          {exerciseDraft.answer_type === 'Numeric' && (
            <label>
              Absolute tolerance
              <input
                type="number"
                min="0"
                max="1"
                step="any"
                value={exerciseDraft.tolerance}
                onChange={(e) => {
                  updateDraftField('tolerance', Number(e.target.value));
                  setIsVerified(false);
                }}
              />
            </label>
          )}
          <p className="muted">
            Use explicit multiplication, e.g. 2*x, 1+2*i, sqrt(2), [1,2], [[1,2],[3,4]]. Expression
            equivalence is limited to rational/polynomial forms and does not check domains.
          </p>
          <label>
            Verified answer (optional)
            <input
              value={exerciseDraft.expected}
              onChange={(e) => {
                updateDraftField('expected', e.target.value);
                setIsVerified(false);
              }}
            />
          </label>
          <label>
            Hint (optional)
            <textarea
              rows={2}
              value={exerciseDraft.hint}
              onChange={(e) => updateDraftField('hint', e.target.value)}
            />
          </label>
          <label>
            Approved worked solution (optional)
            <textarea
              rows={4}
              value={exerciseDraft.solution}
              onChange={(e) => {
                updateDraftField('solution', e.target.value);
                setIsVerified(false);
              }}
            />
          </label>
          <label className="tutor-consent">
            <input
              type="checkbox"
              checked={isVerified}
              onChange={(e) => setIsVerified(e.target.checked)}
            />{' '}
            I checked the exercise against the source and any supplied answer or solution.
          </label>

          <div className="action-row">
            <button
              disabled={
                busy ||
                !isVerified ||
                !exerciseDraft.source_id ||
                !exerciseDraft.label.trim() ||
                !exerciseDraft.statement.trim()
              }
              onClick={() =>
                runAction(async () => {
                  if (editingExerciseId) {
                    await api(`/exercises/${editingExerciseId}`, 'PATCH', exerciseDraft);
                  } else {
                    await api(`${sectionApiBase}/exercises`, 'POST', exerciseDraft);
                  }
                  setExerciseDraft(createBlankDraft(exerciseDraft.source_id));
                  setEditingExerciseId(null);
                  setIsVerified(false);
                  await loadExercises();
                })
              }
            >
              Approve & save exercise
            </button>
            <button
              className="secondary"
              onClick={() => {
                setExerciseDraft(createBlankDraft(exerciseDraft.source_id));
                setEditingExerciseId(null);
                setIsVerified(false);
              }}
            >
              Clear draft
            </button>
          </div>
        </details>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
