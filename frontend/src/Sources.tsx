import React, { useEffect, useState } from 'react';
import { api, ConfirmDeleteButton, MathText } from './academicShared';

type SourceRecord = {
  id: number;
  filename: string;
  mime: string;
  size: number;
  page_count?: number | null;
};

type ExtractedQuestion = {
  label: string;
  statement: string;
  group_name: string;
  solution?: string;
  uncertainties: string[];
};

type SectionPlan = {
  sections: { name: string; assigned_problems: string[] }[];
  uncertainties: string[];
};

type SourcesProps = {
  mid: number;
  onUsage: () => void;
  onChange: () => Promise<void>;
  onGuide: (text: string, sectionId: number) => void;
  onPlan: (plan: SectionPlan) => void;
  sections: { id: number; name: string }[];
};

export default function Sources({
  mid,
  onUsage,
  onChange,
  onGuide,
  onPlan,
  sections,
}: SourcesProps) {
  const [sources, setSources] = useState<SourceRecord[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState(0);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [extractedQuestions, setExtractedQuestions] = useState<ExtractedQuestion[]>([]);
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [uncertainties, setUncertainties] = useState<string[]>([]);
  const [assignmentKind, setAssignmentKind] = useState<'Homework' | 'Quiz'>('Homework');
  const [taskMode, setTaskMode] = useState<'plan' | 'guide' | 'questions'>('plan');
  const [guideTargetSectionId, setGuideTargetSectionId] = useState(0);
  const [guideDraft, setGuideDraft] = useState<{ text: string; sectionId: number } | null>(null);
  const [pageStart, setPageStart] = useState('');
  const [pageEnd, setPageEnd] = useState('');
  const [textPreview, setTextPreview] = useState('');
  const [textPreviewLoading, setTextPreviewLoading] = useState(false);

  const apiBase = `/modules/${mid}/sources`;

  async function loadSources() {
    setSources(await api<SourceRecord[]>(apiBase));
  }

  useEffect(() => {
    loadSources().catch((err) => setError(String(err)));
  }, [mid]);

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setStatusMessage('');
    try {
      await action();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function uploadFile(file: File) {
    await runAction(async () => {
      const formData = new FormData();
      formData.append('file', file);
      const uploaded = await api<{ id: number; page_count?: number | null }>(
        apiBase,
        'POST',
        formData,
      );
      setSelectedSourceId(uploaded.id);
      setExtractedQuestions([]);
      setSelectedIndices([]);
      setUncertainties([]);
      setGuideDraft(null);
      setPageStart('');
      setPageEnd('');
      await loadSources();
    });
  }

  async function deleteSelectedSource(sourceId: number) {
    await runAction(async () => {
      await api(`/sources/${sourceId}`, 'DELETE');
      setSelectedSourceId(0);
      setExtractedQuestions([]);
      setSelectedIndices([]);
      setUncertainties([]);
      setGuideDraft(null);
      setPageStart('');
      setPageEnd('');
      await loadSources();
      await onChange();
    });
  }

  const activeSource = sources.find((s) => s.id === selectedSourceId);
  const contentUrl = `/api/sources/${selectedSourceId}/file`;
  const isTextSource =
    activeSource?.mime === 'text/plain' || activeSource?.mime === 'text/markdown';

  useEffect(() => {
    if (!activeSource || !isTextSource) {
      setTextPreview('');
      setTextPreviewLoading(false);
      return;
    }
    let active = true;
    setTextPreviewLoading(true);
    fetch(`/api/sources/${activeSource.id}/file`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => {
        if (active) setTextPreview(text);
      })
      .catch(() => {
        if (active) setTextPreview('');
      })
      .finally(() => {
        if (active) setTextPreviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeSource?.id, isTextSource]);

  function updateExtractedQuestion(
    index: number,
    field: 'label' | 'statement' | 'group_name' | 'solution',
    value: string,
  ) {
    setExtractedQuestions((previous) =>
      previous.map((item, i) => (i === index ? { ...item, [field]: value } : item)),
    );
  }

  function removeExtractedAt(indicesToRemove: Set<number>) {
    const remaining: ExtractedQuestion[] = [];
    const nextSelected: number[] = [];
    extractedQuestions.forEach((item, idx) => {
      if (!indicesToRemove.has(idx)) {
        const newIdx = remaining.length;
        remaining.push(item);
        if (selectedIndices.includes(idx)) {
          nextSelected.push(newIdx);
        }
      }
    });
    setExtractedQuestions(remaining);
    setSelectedIndices(nextSelected);
  }

  function toggleQuestionSelection(index: number) {
    setSelectedIndices((prev) =>
      prev.includes(index) ? prev.filter((idx) => idx !== index) : [...prev, index],
    );
  }

  const allSelected =
    extractedQuestions.length > 0 && selectedIndices.length === extractedQuestions.length;

  function isValidQuestion(item: ExtractedQuestion) {
    return Boolean(item.label.trim() && item.statement.trim() && item.group_name.trim());
  }

  async function approveBulk(targetIndices: number[]) {
    const validIndices = targetIndices.filter((idx) => {
      const q = extractedQuestions[idx];
      return q && isValidQuestion(q);
    });
    if (!validIndices.length) {
      setError('Select at least one complete question (label, group, and statement required).');
      return;
    }
    await runAction(async () => {
      const payload = {
        questions: validIndices.map((idx) => {
          const item = extractedQuestions[idx];
          return {
            source: assignmentKind,
            label: item.label.trim(),
            group_name: item.group_name.trim(),
            statement: item.statement.trim(),
            solution: (item.solution || '').trim(),
            source_id: selectedSourceId || null,
          };
        }),
      };
      const res = await api<{ count: number }>(`/modules/${mid}/questions/bulk`, 'POST', payload);
      removeExtractedAt(new Set(validIndices));
      await onChange();
      setStatusMessage(`Approved ${res.count} extracted question${res.count === 1 ? '' : 's'}.`);
    });
  }

  return (
    <div
      className="entry"
      onPaste={(e) => {
        const imageFile = Array.from(e.clipboardData.files).find((f) =>
          f.type.startsWith('image/'),
        );
        if (imageFile && !busy) {
          e.preventDefault();
          void uploadFile(imageFile);
        }
      }}
    >
      <h3>Source library</h3>
      <p>
        Upload authorized PDFs or screenshots. Focus this box and paste a screenshot with your
        clipboard. Files stay local until an explicit AI request.
      </p>

      <div
        tabIndex={0}
        style={{ border: '1px dashed #64748b', padding: 12 }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const droppedFile = e.dataTransfer.files[0];
          if (droppedFile && !busy) {
            void uploadFile(droppedFile);
          }
        }}
      >
        Drop or paste a file here
        <input
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,.webp,.svg"
          disabled={busy}
          onChange={(e) => {
            const chosenFile = e.target.files?.[0];
            if (chosenFile) {
              void uploadFile(chosenFile);
            }
            e.target.value = '';
          }}
        />
      </div>

      <select
        aria-label="Select source"
        value={selectedSourceId}
        disabled={busy}
        onChange={(e) => {
          setSelectedSourceId(Number(e.target.value));
          setExtractedQuestions([]);
          setSelectedIndices([]);
          setUncertainties([]);
          setGuideDraft(null);
          setPageStart('');
          setPageEnd('');
          setStatusMessage('');
        }}
      >
        <option value={0}>Select source</option>
        {sources.map((src) => (
          <option key={src.id} value={src.id}>
            {src.filename}
            {src.page_count ? ` · ${src.page_count} pages` : ''} · {Math.ceil(src.size / 1024)} KB
          </option>
        ))}
      </select>

      {activeSource && (
        <>
          <label>
            Use selected source for
            <select
              aria-label="Source task"
              value={taskMode}
              disabled={busy}
              onChange={(e) => {
                setTaskMode(e.target.value as 'plan' | 'guide' | 'questions');
                setExtractedQuestions([]);
                setSelectedIndices([]);
                setUncertainties([]);
                setGuideDraft(null);
              }}
            >
              <option value="plan">Extract weekly reading plan</option>
              <option value="guide">Draft a section guide</option>
              <option value="questions">Extract homework or quiz questions</option>
            </select>
          </label>

          {taskMode === 'guide' && (
            <label>
              Target section
              <select
                value={guideTargetSectionId}
                disabled={busy}
                onChange={(e) => {
                  setGuideTargetSectionId(Number(e.target.value));
                  setGuideDraft(null);
                }}
              >
                <option value={0}>Choose a section</option>
                {sections.map((section) => (
                  <option value={section.id} key={section.id}>
                    {section.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {activeSource.mime === 'application/pdf' && (
            <div className="pdf-range-box">
              <div className="pdf-range-header">
                <strong>PDF page range (optional)</strong>
                <span className="muted">
                  {activeSource.page_count
                    ? `${activeSource.page_count} page${activeSource.page_count === 1 ? '' : 's'} total · only sliced pages are sent to AI`
                    : 'Only sliced pages are sent to AI'}
                </span>
              </div>
              <div className="pdf-range-inputs">
                <label>
                  From page
                  <input
                    aria-label="From page"
                    type="number"
                    min={1}
                    max={activeSource.page_count || undefined}
                    placeholder="1"
                    value={pageStart}
                    disabled={busy}
                    onChange={(e) => setPageStart(e.target.value)}
                  />
                </label>
                <label>
                  To page
                  <input
                    aria-label="To page"
                    type="number"
                    min={1}
                    max={activeSource.page_count || undefined}
                    placeholder={activeSource.page_count ? String(activeSource.page_count) : 'End'}
                    value={pageEnd}
                    disabled={busy}
                    onChange={(e) => setPageEnd(e.target.value)}
                  />
                </label>
              </div>
            </div>
          )}

          <div className="action-row">
            <a href={contentUrl} target="_blank" rel="noreferrer">
              Open original {activeSource.filename}
            </a>
            <ConfirmDeleteButton
              label="Delete source"
              itemName={activeSource.filename}
              disabled={busy}
              onConfirm={() => deleteSelectedSource(activeSource.id)}
            />
          </div>

          {activeSource.mime.startsWith('image/') && (
            <img
              alt="Original source screenshot"
              src={contentUrl}
              style={{ maxWidth: '100%', maxHeight: 360 }}
            />
          )}

          {isTextSource && (
            <div className="source-text-preview" aria-label={`Text preview of ${activeSource.filename}`}>
              {textPreviewLoading ? (
                <p className="muted">Loading text preview…</p>
              ) : activeSource.mime === 'text/markdown' ? (
                <MathText>{textPreview}</MathText>
              ) : (
                <pre>{textPreview}</pre>
              )}
            </div>
          )}

          <button
            disabled={
              busy ||
              (taskMode === 'guide' && !sections.some((s) => s.id === guideTargetSectionId))
            }
            onClick={() =>
              runAction(async () => {
                setExtractedQuestions([]);
                setSelectedIndices([]);
                setUncertainties([]);
                setGuideDraft(null);
                const targetName = sections.find((s) => s.id === guideTargetSectionId)?.name;
                const promptText =
                  taskMode === 'plan'
                    ? 'Extract the assigned section plan.'
                    : taskMode === 'guide'
                      ? `Draft a section companion for ${targetName} based on this source.`
                      : 'Transcribe original questions without answers or solutions.';
                const requestBody: Record<string, unknown> = {
                  task: taskMode,
                  text: promptText,
                  allow_cloud: true,
                };
                if (activeSource.mime === 'application/pdf') {
                  if (pageStart.trim() !== '') {
                    requestBody.page_start = Number(pageStart);
                  }
                  if (pageEnd.trim() !== '') {
                    requestBody.page_end = Number(pageEnd);
                  }
                }
                const result = await api(`${apiBase}/${selectedSourceId}/ai`, 'POST', requestBody);
                onUsage();
                if (taskMode === 'plan') {
                  onPlan(result.plan);
                } else if (taskMode === 'guide') {
                  setGuideDraft({ text: result.text, sectionId: guideTargetSectionId });
                } else {
                  const qs: ExtractedQuestion[] = (result.questions.questions || []).map(
                    (q: ExtractedQuestion) => ({
                      ...q,
                      solution: q.solution || '',
                    }),
                  );
                  setExtractedQuestions(qs);
                  setSelectedIndices(qs.map((_, idx) => idx));
                  setUncertainties(result.questions.uncertainties || []);
                }
              })
            }
          >
            {taskMode === 'plan'
              ? 'Extract reading plan'
              : taskMode === 'guide'
                ? 'Draft guide from source'
                : 'Extract original questions'}
          </button>
        </>
      )}

      {guideDraft && (
        <div className="entry">
          <h3>Draft section guide — not published</h3>
          <MathText>{guideDraft.text}</MathText>
          <button
            disabled={busy}
            onClick={() => onGuide(guideDraft.text, guideDraft.sectionId)}
          >
            Open editable draft in Learn →
          </button>
        </div>
      )}

      {busy && <p>Processing request…</p>}
      {statusMessage && (
        <p role="status" className="pill good">
          {statusMessage}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {uncertainties.map((warning, i) => (
        <p key={i}>Source uncertainty: {warning}</p>
      ))}

      {extractedQuestions.length > 0 && (
        <div className="bulk-extract-review">
          <h3>Review extracted questions</h3>
          <p>
            Verify and edit each statement against the original before approving. Select questions
            to approve in batch or approve all at once.
          </p>
          <div className="bulk-extract-toolbar">
            <label>
              Assignment type
              <select
                value={assignmentKind}
                onChange={(e) => setAssignmentKind(e.target.value as 'Homework' | 'Quiz')}
              >
                <option value="Homework">Homework</option>
                <option value="Quiz">Quiz</option>
              </select>
            </label>
            <label className="bulk-select-all">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={(e) =>
                  setSelectedIndices(
                    e.target.checked ? extractedQuestions.map((_, idx) => idx) : [],
                  )
                }
              />{' '}
              Select all ({selectedIndices.length}/{extractedQuestions.length})
            </label>
            <div className="action-row">
              <button
                type="button"
                disabled={busy || selectedIndices.length === 0}
                onClick={() => approveBulk(selectedIndices)}
              >
                Approve Selected ({selectedIndices.length})
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy || extractedQuestions.length === 0}
                onClick={() => approveBulk(extractedQuestions.map((_, idx) => idx))}
              >
                Approve All ({extractedQuestions.length})
              </button>
            </div>
          </div>

          {extractedQuestions.map((item, i) => {
            const isChecked = selectedIndices.includes(i);
            return (
              <div
                className={`entry extracted-question-card ${isChecked ? 'selected-extract' : ''}`}
                key={i}
              >
                <div className="extracted-question-head">
                  <label className="bulk-item-check">
                    <input
                      type="checkbox"
                      aria-label={`Select extracted question ${i + 1}`}
                      checked={isChecked}
                      onChange={() => toggleQuestionSelection(i)}
                    />{' '}
                    <strong>Draft #{i + 1}</strong>
                  </label>
                  <button
                    type="button"
                    className="reader-quiet"
                    disabled={busy}
                    onClick={() => removeExtractedAt(new Set([i]))}
                  >
                    Discard draft
                  </button>
                </div>
                <div className="inline-form-grid">
                  <label>
                    Reference
                    <input
                      aria-label={`Reference ${i + 1}`}
                      value={item.label}
                      onChange={(e) => updateExtractedQuestion(i, 'label', e.target.value)}
                    />
                  </label>
                  <label>
                    Concept group
                    <input
                      aria-label={`Concept group ${i + 1}`}
                      value={item.group_name}
                      onChange={(e) => updateExtractedQuestion(i, 'group_name', e.target.value)}
                    />
                  </label>
                </div>
                <label>
                  Original question
                  <textarea
                    aria-label={`Original question ${i + 1}`}
                    value={item.statement}
                    rows={4}
                    onChange={(e) => updateExtractedQuestion(i, 'statement', e.target.value)}
                  />
                </label>
                <label>
                  Solution (optional)
                  <textarea
                    aria-label={`Solution ${i + 1}`}
                    value={item.solution || ''}
                    rows={2}
                    placeholder="Optional verified solution"
                    onChange={(e) => updateExtractedQuestion(i, 'solution', e.target.value)}
                  />
                </label>
                {item.uncertainties.map((warning, j) => (
                  <p key={j}>Verify: {warning}</p>
                ))}
                <button
                  type="button"
                  disabled={busy || !isValidQuestion(item)}
                  onClick={() =>
                    runAction(async () => {
                      await api(`/modules/${mid}/questions`, 'POST', {
                        source: assignmentKind,
                        label: item.label.trim(),
                        group_name: item.group_name.trim(),
                        statement: item.statement.trim(),
                        solution: (item.solution || '').trim(),
                        source_id: selectedSourceId || null,
                      });
                      removeExtractedAt(new Set([i]));
                      await onChange();
                    })
                  }
                >
                  Approve verified question
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
