import React, { useState } from 'react';
import { api, MathText, WorkedSolutionView } from './academicShared';
import type { SolutionStep } from './academicShared';

type PromptPayload = {
  prompt: string;
  schema_version: number;
  course_name: string;
  module_name: string;
  existing_concept_count: number;
  sample_manifest: Record<string, unknown>;
};

type PreviewSection = {
  index: number;
  name: string;
  assigned_problems: string[];
  guide_markdown: string;
  guide_excerpt: string;
  exercises_count: number;
  exercises: { label: string; statement: string; anchor?: string }[];
  existing_section_id: number | null;
  has_existing_guide: boolean;
};

type PreviewConcept = {
  index: number;
  slug: string;
  title: string;
  description: string;
  guide_section: string;
  prerequisites: string[];
  exists_in_course: boolean;
};

type PreviewQuestion = {
  index: number;
  stable_id: string;
  label: string;
  source: 'Homework' | 'Quiz';
  group_name: string;
  concept: string;
  source_file: string;
  statement: string;
  solution: string;
  solution_steps?: SolutionStep[];
  answer_summary?: string;
  common_trap?: string;
  answer_provenance: string;
  answer_type: string;
  expected_answer: string;
  uncertainties: string[];
};

type PreviewDrill = {
  index: number;
  label: string;
  concept: string;
  group_name: string;
  drill_tier: string;
  scaffolding: string;
  statement: string;
  solution: string;
  solution_steps?: SolutionStep[];
  answer_summary?: string;
  common_trap?: string;
  rubric_checkpoints: string[];
  uncertainties: string[];
};

type PreviewExamRef = {
  index: number;
  problem_type: string;
  concept: string;
  cue?: string;
  conditions?: string;
  annotated_steps?: { math: string; why: string }[];
  when_you_see_it: string;
  what_it_means: string;
  key_formula: string;
  do_this_in_order: string[];
  worked_example: string;
  common_trap_check: string;
};

type PreviewAsset = {
  filename: string;
  canonical_path: string;
  role: string;
  caption: string;
  mime: string;
  size: number;
  present: boolean;
};

type PreviewUncertainty = {
  scope: string;
  label: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
};

type BundlePreview = {
  preview_id: string;
  schema_version: number;
  course: string;
  module: {
    name: string;
    overview_markdown?: string;
    learning_objectives?: string[];
    instructions?: string;
    notes?: string;
  };
  counts: {
    sections: number;
    new_sections: number;
    existing_sections_with_guide: number;
    exercises: number;
    concepts: number;
    new_concepts: number;
    edges: number;
    original_questions: number;
    sparring_drills: number;
    exam_reference: number;
    assets: number;
    missing_assets: number;
  };
  sections: PreviewSection[];
  concepts: PreviewConcept[];
  original_questions: PreviewQuestion[];
  sparring_drills: PreviewDrill[];
  exam_reference: PreviewExamRef[];
  assets: PreviewAsset[];
  warnings: string[];
  uncertainties: PreviewUncertainty[];
};

type QuestionOverride = {
  label?: string;
  source?: 'Homework' | 'Quiz';
  group_name?: string;
  statement?: string;
  solution?: string;
  answer_provenance?: string;
  skip?: boolean;
};

type ImportReceipt = {
  ok: boolean;
  merge_policy: string;
  created: Record<string, number>;
  updated: Record<string, number>;
  skipped: Record<string, number>;
  warnings: string[];
};

type PreviewTab = 'sections' | 'concepts' | 'original_questions' | 'sparring_drills' | 'exam_reference' | 'assets';

const PROVENANCE_OPTIONS = [
  { value: 'independently_verified', label: 'Independently verified' },
  { value: 'official_key', label: 'Official key' },
  { value: 'instructor_marked', label: 'Instructor marked' },
  { value: 'student_selected', label: 'Student selected' },
  { value: 'unverified', label: 'Unverified' },
  { value: 'disputed', label: 'Disputed' },
];

export function provenanceLabel(value?: string): string {
  const found = PROVENANCE_OPTIONS.find((opt) => opt.value === value);
  return found ? found.label : value || 'Unverified';
}

export function provenanceClass(value?: string): string {
  if (value === 'independently_verified' || value === 'official_key' || value === 'instructor_marked') {
    return 'good';
  }
  if (value === 'disputed') {
    return 'warn';
  }
  return 'caution';
}

function downloadBlob(text: string, filename: string, mime: string) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function BundleImport({
  courseId,
  moduleId,
  onImported,
}: {
  courseId: number;
  moduleId: number;
  onImported: () => Promise<void>;
}) {
  const [promptData, setPromptData] = useState<PromptPayload | null>(null);
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [bundleFile, setBundleFile] = useState<File | null>(null);
  const [sidecarFiles, setSidecarFiles] = useState<File[]>([]);
  const [pastedJson, setPastedJson] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<BundlePreview | null>(null);
  const [activePreviewTab, setActivePreviewTab] = useState<PreviewTab>('sections');
  const [mergePolicy, setMergePolicy] = useState<'safe_merge' | 'overwrite_guides'>('safe_merge');

  const [includeSections, setIncludeSections] = useState(true);
  const [includeConcepts, setIncludeConcepts] = useState(true);
  const [includeOriginalQuestions, setIncludeOriginalQuestions] = useState(true);
  const [includeSparringDrills, setIncludeSparringDrills] = useState(true);
  const [includeExamReference, setIncludeExamReference] = useState(true);

  const [questionOverrides, setQuestionOverrides] = useState<Record<string, QuestionOverride>>({});
  const [editingQuestionIdx, setEditingQuestionIdx] = useState<number | null>(null);
  const [receipt, setReceipt] = useState<ImportReceipt | null>(null);

  async function ensurePromptLoaded(): Promise<PromptPayload> {
    if (promptData) return promptData;
    const data = await api<PromptPayload>(
      `/prompts/chatgpt-bundle?course_id=${courseId}&module_id=${moduleId}`,
    );
    setPromptData(data);
    return data;
  }

  async function handleCopyPrompt() {
    setError('');
    try {
      const data = await ensurePromptLoaded();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(data.prompt);
      } else {
        const ta = document.createElement('textarea');
        ta.value = data.prompt;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2500);
    } catch (err) {
      setError(`Could not copy prompt: ${String(err)}`);
    }
  }

  async function handleTogglePromptPreview() {
    setError('');
    if (showPromptPreview) {
      setShowPromptPreview(false);
      return;
    }
    try {
      await ensurePromptLoaded();
      setShowPromptPreview(true);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleDownloadPrompt() {
    setError('');
    try {
      const data = await ensurePromptLoaded();
      downloadBlob(data.prompt, 'chatgpt-module-bundle-v2-prompt.md', 'text/markdown;charset=utf-8');
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleDownloadSampleJson() {
    setError('');
    try {
      const data = await ensurePromptLoaded();
      downloadBlob(
        JSON.stringify(data.sample_manifest, null, 2),
        'sample-manifest-v2.json',
        'application/json;charset=utf-8',
      );
    } catch (err) {
      setError(String(err));
    }
  }

  async function handlePreviewBundle() {
    if (!bundleFile && !pastedJson.trim()) {
      setError('Choose a module-bundle.zip / manifest.json file or paste manifest JSON first.');
      return;
    }
    setBusy(true);
    setError('');
    setReceipt(null);
    try {
      const formData = new FormData();
      if (bundleFile) {
        formData.append('file', bundleFile);
      } else if (pastedJson.trim()) {
        formData.append('manifest_json', pastedJson.trim());
      }
      for (const sc of sidecarFiles) {
        formData.append('sidecars', sc);
      }
      const data = await api<BundlePreview>(
        `/modules/${moduleId}/bundle/preview`,
        'POST',
        formData,
      );
      setPreview(data);
      setQuestionOverrides({});
      setEditingQuestionIdx(null);
      setIncludeSections(true);
      setIncludeConcepts(true);
      setIncludeOriginalQuestions(true);
      setIncludeSparringDrills(true);
      setIncludeExamReference(true);
      if (data.counts.sections > 0) setActivePreviewTab('sections');
      else if (data.counts.original_questions > 0) setActivePreviewTab('original_questions');
      else if (data.counts.concepts > 0) setActivePreviewTab('concepts');
      else setActivePreviewTab('exam_reference');
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  function updateOverride(idx: number, patch: Partial<QuestionOverride>) {
    const key = String(idx);
    setQuestionOverrides((prev) => ({
      ...prev,
      [key]: { ...(prev[key] || {}), ...patch },
    }));
  }

  async function handleApproveImport() {
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      const res = await api<ImportReceipt>(`/modules/${moduleId}/bundle/import`, 'POST', {
        preview_id: preview.preview_id,
        merge_policy: mergePolicy,
        include_sections: includeSections,
        include_concepts: includeConcepts,
        include_original_questions: includeOriginalQuestions,
        include_sparring_drills: includeSparringDrills,
        include_exam_reference: includeExamReference,
        question_overrides: questionOverrides,
      });
      setReceipt(res);
      setPreview(null);
      setBundleFile(null);
      setSidecarFiles([]);
      setPastedJson('');
      setQuestionOverrides({});
      setEditingQuestionIdx(null);
      await onImported();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  const isJsonMode =
    Boolean(pastedJson.trim()) || Boolean(bundleFile && bundleFile.name.toLowerCase().endsWith('.json'));

  return (
    <div className="entry bundle-import-panel" aria-label="Import from ChatGPT or Bundle">
      <div className="panel-head-row">
        <div>
          <h3>Import from ChatGPT / Bundle</h3>
          <p className="muted">
            Copy the Master Spec v2 prompt into ChatGPT with your chapter PDF and HW screenshots,
            then drop the generated <code>module-bundle.zip</code> (or paste <code>manifest.json</code>)
            to review and populate Learn, Concepts, Dojo, and Mode D Exam Reference in one step.
          </p>
        </div>
      </div>

      {/* Step 1 — Copy Prompt for ChatGPT */}
      <div className="bundle-step-box">
        <div className="bundle-step-head">
          <strong>Step 1 — Copy Prompt for ChatGPT</strong>
          <span className="muted">Pre-filled with this course, module, and existing concepts</span>
        </div>
        <div className="action-row">
          <button type="button" onClick={() => void handleCopyPrompt()} disabled={busy}>
            {copiedPrompt ? 'Copied!' : 'Copy ChatGPT Prompt'}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => void handleTogglePromptPreview()}
            disabled={busy}
          >
            {showPromptPreview ? 'Hide Prompt Preview' : 'Preview / Download Prompt (.md)'}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => void handleDownloadSampleJson()}
            disabled={busy}
          >
            Download Sample JSON
          </button>
        </div>

        {showPromptPreview && promptData && (
          <div className="bundle-prompt-preview">
            <div className="action-row" style={{ justifyContent: 'space-between' }}>
              <span className="muted">
                Schema v{promptData.schema_version} · {promptData.course_name} /{' '}
                {promptData.module_name} · {promptData.existing_concept_count} existing concept(s)
              </span>
              <button
                type="button"
                className="secondary"
                onClick={() => void handleDownloadPrompt()}
              >
                Download Prompt (.md)
              </button>
            </div>
            <pre className="bundle-prompt-code" aria-label="ChatGPT prompt preview">
              {promptData.prompt}
            </pre>
          </div>
        )}
      </div>

      {/* Step 2 — Upload .zip or Paste .json */}
      <div className="bundle-step-box">
        <div className="bundle-step-head">
          <strong>Step 2 — Upload module-bundle.zip or Paste manifest.json</strong>
          <span className="muted">Validated and staged locally before anything is written</span>
        </div>

        <div
          className="bundle-dropzone"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const dropped = e.dataTransfer.files[0];
            if (dropped && !busy) {
              setBundleFile(dropped);
              setPastedJson('');
              setError('');
            }
          }}
        >
          <div>
            <strong>Drop module-bundle.zip (or manifest.json) here</strong>
            <div className="muted">
              {bundleFile
                ? `Selected: ${bundleFile.name} (${Math.max(1, Math.ceil(bundleFile.size / 1024))} KB)`
                : 'Supports schema v2 (and legacy v1) ZIP bundles with bundled assets/*'}
            </div>
          </div>
          <input
            aria-label="Upload bundle zip or manifest json"
            type="file"
            accept=".zip,.json"
            disabled={busy}
            onChange={(e) => {
              const chosen = e.target.files?.[0] || null;
              if (chosen) {
                setBundleFile(chosen);
                setPastedJson('');
                setError('');
              }
              e.target.value = '';
            }}
          />
        </div>

        <details className="bundle-paste-details">
          <summary>Or paste manifest.json directly (fallback when ChatGPT cannot output a ZIP)</summary>
          <textarea
            aria-label="Paste manifest.json"
            rows={7}
            placeholder='{"schema_version": 2, "module": {"name": "..."}, ...}'
            value={pastedJson}
            disabled={busy}
            onChange={(e) => {
              setPastedJson(e.target.value);
              if (e.target.value.trim()) setBundleFile(null);
            }}
          />
        </details>

        {isJsonMode && (
          <div className="bundle-sidecars">
            <label>
              Optional sidecar screenshots / PDFs / diagrams (matched by filename)
              <input
                aria-label="Upload sidecar assets"
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,.webp,.svg,.txt,.md"
                disabled={busy}
                onChange={(e) => {
                  setSidecarFiles(Array.from(e.target.files || []));
                }}
              />
            </label>
            {sidecarFiles.length > 0 && (
              <p className="muted">
                Attached {sidecarFiles.length} sidecar file(s):{' '}
                {sidecarFiles.map((f) => f.name).join(', ')}
              </p>
            )}
          </div>
        )}

        <div className="action-row">
          <button
            type="button"
            disabled={busy || (!bundleFile && !pastedJson.trim())}
            onClick={() => void handlePreviewBundle()}
          >
            {busy ? 'Inspecting bundle…' : 'Preview Bundle →'}
          </button>
          {(bundleFile || pastedJson || preview) && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setBundleFile(null);
                setSidecarFiles([]);
                setPastedJson('');
                setPreview(null);
                setError('');
              }}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {receipt && (
        <div role="status" className="bundle-receipt">
          <strong>Bundle imported cleanly into this module!</strong>
          <div className="bundle-pill-strip">
            <span className="pill good">+{receipt.created.sections} sections</span>
            <span className="pill good">
              +{receipt.created.guides} new / {receipt.updated.guides} updated guides
            </span>
            <span className="pill good">+{receipt.created.exercises} exercises</span>
            <span className="pill good">
              +{receipt.created.concepts} concepts ({receipt.created.edges} prereq links)
            </span>
            <span className="pill good">+{receipt.created.original_questions} HW/quiz</span>
            <span className="pill good">+{receipt.created.sparring_drills} sparring drills</span>
            <span className="pill good">
              +{receipt.created.exam_reference} Mode D exam ref cards
            </span>
            <span className="pill good">+{receipt.created.assets} assets</span>
          </div>
          {receipt.warnings.length > 0 && (
            <ul className="bundle-warning-list">
              {receipt.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Step 3 — Preview & Approve */}
      {preview && (
        <div className="bundle-preview-card" aria-label="Bundle preview and approval">
          <div className="panel-head-row">
            <div>
              <h4>
                Preview &amp; Approve — {preview.module.name}{' '}
                <span className="pill neutral">schema v{preview.schema_version}</span>
              </h4>
              <p className="muted">
                Inspect items, review any flagged uncertainties or disputed answer keys, then
                approve to commit into this module.
              </p>
            </div>
          </div>

          <div className="bundle-pill-strip" aria-label="Bundle item counts">
            <span className="pill">{preview.counts.sections} sections</span>
            <span className="pill">{preview.counts.exercises} exercises</span>
            <span className="pill">
              {preview.counts.concepts} concepts ({preview.counts.edges} edges)
            </span>
            <span className="pill">{preview.counts.original_questions} original HW/quiz</span>
            <span className="pill">{preview.counts.sparring_drills} sparring drills</span>
            <span className="pill">{preview.counts.exam_reference} Mode D exam ref</span>
            <span className="pill">{preview.counts.assets} assets</span>
          </div>

          {(preview.uncertainties.length > 0 || preview.warnings.length > 0) && (
            <div
              className="bundle-uncertainty-alert"
              role="region"
              aria-label="Uncertainties and provenance review"
            >
              <strong>
                Uncertainties &amp; Provenance Review (
                {preview.uncertainties.length + preview.warnings.length})
              </strong>
              <ul>
                {preview.uncertainties.map((u, i) => (
                  <li key={`u-${i}`} className={`uncertainty-${u.severity}`}>
                    <strong>[{u.label}]</strong> {u.message}
                  </li>
                ))}
                {preview.warnings.map((w, i) => (
                  <li key={`w-${i}`} className="uncertainty-warning">
                    {w}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Category toggles & merge policy */}
          <div className="bundle-options-bar">
            <div className="bundle-toggles" role="group" aria-label="Categories to import">
              <label>
                <input
                  type="checkbox"
                  checked={includeSections}
                  onChange={(e) => setIncludeSections(e.target.checked)}
                />{' '}
                Sections &amp; Guides ({preview.counts.sections})
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={includeConcepts}
                  onChange={(e) => setIncludeConcepts(e.target.checked)}
                />{' '}
                Concepts ({preview.counts.concepts})
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={includeOriginalQuestions}
                  onChange={(e) => setIncludeOriginalQuestions(e.target.checked)}
                />{' '}
                Original HW/Quiz ({preview.counts.original_questions})
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={includeSparringDrills}
                  onChange={(e) => setIncludeSparringDrills(e.target.checked)}
                />{' '}
                Sparring Drills ({preview.counts.sparring_drills})
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={includeExamReference}
                  onChange={(e) => setIncludeExamReference(e.target.checked)}
                />{' '}
                Exam Reference ({preview.counts.exam_reference})
              </label>
            </div>

            <label className="bundle-merge-select">
              Existing guides policy
              <select
                aria-label="Existing guides merge policy"
                value={mergePolicy}
                onChange={(e) =>
                  setMergePolicy(e.target.value as 'safe_merge' | 'overwrite_guides')
                }
              >
                <option value="safe_merge">Keep existing guides (safe merge)</option>
                <option value="overwrite_guides">
                  Overwrite existing guides (saves revision snapshot)
                </option>
              </select>
            </label>
          </div>

          {/* Preview sub-tabs */}
          <div className="bundle-preview-tabs" role="tablist" aria-label="Bundle preview sections">
            {(
              [
                ['sections', `Sections (${preview.sections.length})`],
                ['concepts', `Concepts (${preview.concepts.length})`],
                ['original_questions', `Original HW (${preview.original_questions.length})`],
                ['sparring_drills', `Sparring Drills (${preview.sparring_drills.length})`],
                ['exam_reference', `Exam Reference (${preview.exam_reference.length})`],
                ['assets', `Assets (${preview.assets.length})`],
              ] as [PreviewTab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activePreviewTab === key}
                className={activePreviewTab === key ? 'choice selected-choice' : 'choice'}
                onClick={() => setActivePreviewTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="bundle-preview-body">
            {activePreviewTab === 'sections' && (
              <div className="bundle-preview-list">
                {preview.sections.length === 0 ? (
                  <p className="muted">No sections in this bundle.</p>
                ) : (
                  preview.sections.map((sec) => (
                    <div className="bundle-item-row" key={sec.index}>
                      <div className="bundle-item-head">
                        <strong>{sec.name}</strong>
                        <span className="pill neutral">
                          {sec.existing_section_id
                            ? sec.has_existing_guide
                              ? mergePolicy === 'overwrite_guides'
                                ? 'Will overwrite guide (snapshot saved)'
                                : 'Existing guide preserved'
                              : 'Will populate empty guide'
                            : 'New section'}
                        </span>
                        {sec.exercises_count > 0 && (
                          <span className="pill">{sec.exercises_count} exercise(s)</span>
                        )}
                      </div>
                      {sec.assigned_problems.length > 0 && (
                        <p className="muted">Assigned: {sec.assigned_problems.join(', ')}</p>
                      )}
                      {sec.guide_excerpt && <p className="muted">{sec.guide_excerpt}</p>}
                    </div>
                  ))
                )}
              </div>
            )}

            {activePreviewTab === 'concepts' && (
              <div className="bundle-preview-list">
                {preview.concepts.length === 0 ? (
                  <p className="muted">No concepts in this bundle.</p>
                ) : (
                  preview.concepts.map((cn) => (
                    <div className="bundle-item-row" key={cn.index}>
                      <div className="bundle-item-head">
                        <strong>{cn.title}</strong>
                        <code>{cn.slug}</code>
                        <span className={`pill ${cn.exists_in_course ? 'neutral' : 'good'}`}>
                          {cn.exists_in_course ? 'Exists in course' : 'New concept'}
                        </span>
                      </div>
                      {cn.description && <p className="muted">{cn.description}</p>}
                      {cn.prerequisites.length > 0 && (
                        <p className="muted">Prerequisites: {cn.prerequisites.join(' → ')}</p>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {activePreviewTab === 'original_questions' && (
              <div className="bundle-preview-list">
                {preview.original_questions.length === 0 ? (
                  <p className="muted">No original HW/Quiz questions in this bundle.</p>
                ) : (
                  preview.original_questions.map((q) => {
                    const ov = questionOverrides[String(q.index)] || {};
                    const effLabel = ov.label ?? q.label;
                    const effStatement = ov.statement ?? q.statement;
                    const effSolution = ov.solution ?? q.solution;
                    const effProv = ov.answer_provenance ?? q.answer_provenance;
                    const isSkipped = Boolean(ov.skip);
                    const isEditing = editingQuestionIdx === q.index;
                    return (
                      <div
                        className={`bundle-item-row ${isSkipped ? 'bundle-item-skipped' : ''}`}
                        key={q.index}
                      >
                        <div className="bundle-item-head">
                          <strong>{effLabel}</strong>
                          <span className="pill">{ov.source ?? q.source}</span>
                          <span className={`pill ${provenanceClass(effProv)}`}>
                            {provenanceLabel(effProv)}
                          </span>
                          {q.stable_id && <span className="muted">{q.stable_id}</span>}
                          <div className="action-row" style={{ marginLeft: 'auto' }}>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() =>
                                setEditingQuestionIdx(isEditing ? null : q.index)
                              }
                            >
                              {isEditing ? 'Done editing' : 'Edit'}
                            </button>
                            <button
                              type="button"
                              className="reader-quiet"
                              onClick={() => updateOverride(q.index, { skip: !isSkipped })}
                            >
                              {isSkipped ? 'Restore' : 'Skip'}
                            </button>
                          </div>
                        </div>

                        {q.uncertainties.length > 0 && (
                          <div className="bundle-inline-uncertainties">
                            {q.uncertainties.map((u, ui) => (
                              <span key={ui} className="pill warn">
                                Verify: {u}
                              </span>
                            ))}
                          </div>
                        )}

                        {isEditing ? (
                          <div className="bundle-inline-editor">
                            <div className="inline-form-grid">
                              <label>
                                Label
                                <input
                                  aria-label={`Edit preview question label ${q.index + 1}`}
                                  value={effLabel}
                                  onChange={(e) =>
                                    updateOverride(q.index, { label: e.target.value })
                                  }
                                />
                              </label>
                              <label>
                                Answer provenance
                                <select
                                  aria-label={`Edit preview question provenance ${q.index + 1}`}
                                  value={effProv}
                                  onChange={(e) =>
                                    updateOverride(q.index, { answer_provenance: e.target.value })
                                  }
                                >
                                  {PROVENANCE_OPTIONS.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>
                            <label>
                              Original question statement
                              <textarea
                                aria-label={`Edit preview question statement ${q.index + 1}`}
                                rows={4}
                                value={effStatement}
                                onChange={(e) =>
                                  updateOverride(q.index, { statement: e.target.value })
                                }
                              />
                            </label>
                            <label>
                              Worked solution
                              <textarea
                                aria-label={`Edit preview question solution ${q.index + 1}`}
                                rows={3}
                                value={effSolution}
                                onChange={(e) =>
                                  updateOverride(q.index, { solution: e.target.value })
                                }
                              />
                            </label>
                          </div>
                        ) : (
                          <>
                            <MathText>{effStatement}</MathText>
                            {(q.solution_steps?.length || effSolution) ? (
                              <details className="worked-setup-notes">
                                <summary>
                                  Preview solution{' '}
                                  {q.solution_steps?.length
                                    ? `(${q.solution_steps.length} Math | Why steps)`
                                    : ''}
                                </summary>
                                <div className="worked-setup-notes-body">
                                  <WorkedSolutionView
                                    solution={effSolution}
                                    solutionSteps={q.solution_steps}
                                    answerSummary={q.answer_summary}
                                    commonTrap={q.common_trap}
                                    compact
                                  />
                                </div>
                              </details>
                            ) : null}
                          </>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {activePreviewTab === 'sparring_drills' && (
              <div className="bundle-preview-list">
                {preview.sparring_drills.length === 0 ? (
                  <p className="muted">No sparring drills in this bundle.</p>
                ) : (
                  preview.sparring_drills.map((d) => (
                    <div className="bundle-item-row" key={d.index}>
                      <div className="bundle-item-head">
                        <strong>{d.label}</strong>
                        <span className="pill neutral">{d.drill_tier}</span>
                        <span className={`pill ${d.scaffolding === 'stripped' ? 'warn' : ''}`}>
                          {d.scaffolding === 'stripped' ? 'Stripped cold-start' : 'Standard'}
                        </span>
                      </div>
                      <MathText>{d.statement}</MathText>
                    </div>
                  ))
                )}
              </div>
            )}

            {activePreviewTab === 'exam_reference' && (
              <div className="bundle-preview-list">
                {preview.exam_reference.length === 0 ? (
                  <p className="muted">No Exam Reference cards in this bundle.</p>
                ) : (
                  preview.exam_reference.map((card) => (
                    <div className="bundle-item-row exam-preview-item" key={card.index}>
                      <div className="bundle-item-head">
                        <strong>{card.problem_type}</strong>
                        {card.cue && (
                          <span className="exam-cue-badge">
                            <MathText>{card.cue}</MathText>
                          </span>
                        )}
                        {card.concept && <span className="pill neutral">{card.concept}</span>}
                      </div>
                      <div className="exam-formula-box">
                        <MathText>{card.key_formula}</MathText>
                        {card.conditions && (
                          <div className="exam-conditions">
                            <span className="exam-cond-tag">Conditions</span>
                            <MathText>{card.conditions}</MathText>
                          </div>
                        )}
                      </div>
                      {(card.annotated_steps?.length || 0) > 0 ? (
                        <div className="exam-steps-wrap">
                          <table className="exam-steps-table">
                            <thead>
                              <tr>
                                <th scope="col">Math</th>
                                <th scope="col">Why</th>
                              </tr>
                            </thead>
                            <tbody>
                              {card.annotated_steps!.map((step, sIdx) => (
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
                        <>
                          {card.worked_example && (
                            <div className="exam-legacy-worked">
                              <span className="exam-mini-label">Worked Math</span>
                              <MathText>{card.worked_example}</MathText>
                            </div>
                          )}
                          {(card.do_this_in_order?.length || 0) > 0 && (
                            <p className="muted">
                              Legacy steps: {card.do_this_in_order.length} step(s)
                            </p>
                          )}
                        </>
                      )}
                      {card.common_trap_check && (
                        <div className="exam-trap-line">
                          <span className="exam-trap-tag">⚠ Check / Trap</span>
                          <div className="exam-trap-body">
                            <MathText>{card.common_trap_check}</MathText>
                          </div>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {activePreviewTab === 'assets' && (
              <div className="bundle-preview-list">
                {preview.assets.length === 0 ? (
                  <p className="muted">No bundled assets.</p>
                ) : (
                  preview.assets.map((asset, i) => (
                    <div className="bundle-item-row" key={i}>
                      <div className="bundle-item-head">
                        <code>{asset.canonical_path}</code>
                        <span className="pill neutral">{asset.role}</span>
                        <span className={`pill ${asset.present ? 'good' : 'warn'}`}>
                          {asset.present
                            ? `${asset.mime} · ${Math.max(1, Math.ceil(asset.size / 1024))} KB`
                            : 'Missing'}
                        </span>
                      </div>
                      {asset.caption && <p className="muted">{asset.caption}</p>}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="action-row bundle-approve-bar">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleApproveImport()}
            >
              {busy ? 'Importing bundle…' : 'Approve & Import into Module →'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              Cancel Preview
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
