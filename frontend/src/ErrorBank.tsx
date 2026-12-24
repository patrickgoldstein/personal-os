import React, { useEffect, useState } from 'react';
import { api } from './academicShared';
import type { ConceptNode, ErrorBankEntry, Named } from './academicShared';

export const ERROR_TAGS = [
  { value: 'setup_blindness', label: 'Setup blindness' },
  { value: 'algebraic_slip', label: 'Algebraic slip' },
  { value: 'theorem_condition_missed', label: 'Theorem condition missed' },
  { value: 'concept_confusion', label: 'Concept confusion' },
  { value: 'incomplete_derivation', label: 'Incomplete derivation' },
  { value: 'boundary_or_edge_case', label: 'Boundary / edge case' },
  { value: 'notation_confusion', label: 'Notation confusion' },
  { value: 'conceptual_inversion', label: 'Conceptual inversion' },
  { value: 'time_pressure_stall', label: 'Time pressure stall' },
  { value: 'other', label: 'Other' },
] as const;

export function formatErrorTag(tag: string | null | undefined): string {
  if (!tag) return 'Other';
  return ERROR_TAGS.find((item) => item.value === tag)?.label || tag.replace(/_/g, ' ');
}

type ErrorFilter = 'open' | 'p0' | 'remediated' | 'all';

type ErrorBankProps = {
  courseId: number;
  modules: Named[];
  concepts: ConceptNode[];
  revision: number;
  onChanged: () => void;
  onJumpToGuide?: (moduleId: number, sectionId: number) => void;
  onLaunchTargetedDrill: (moduleId: number, conceptId: number) => void;
};

export default function ErrorBank({
  courseId,
  modules,
  concepts,
  revision,
  onChanged,
  onJumpToGuide,
  onLaunchTargetedDrill,
}: ErrorBankProps) {
  const [entries, setEntries] = useState<ErrorBankEntry[]>([]);
  const [filter, setFilter] = useState<ErrorFilter>('open');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [newModuleId, setNewModuleId] = useState<number>(0);
  const [newConceptId, setNewConceptId] = useState<number>(0);
  const [newSeverity, setNewSeverity] = useState<'P0' | 'P1' | 'P2'>('P1');
  const [newTag, setNewTag] = useState<string>('setup_blindness');
  const [newSummary, setNewSummary] = useState('');

  const loadEntries = async () => {
    if (!courseId) return;
    setLoading(true);
    setError('');
    try {
      const data = await api<ErrorBankEntry[]>(`/courses/${courseId}/error-bank?status=all`);
      setEntries(data);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadEntries();
  }, [courseId, revision]);

  const openCount = entries.filter((e) => e.status === 'open').length;
  const openP0Count = entries.filter((e) => e.status === 'open' && e.severity === 'P0').length;
  const remediatedCount = entries.filter((e) => e.status === 'remediated').length;

  const filtered = entries.filter((entry) => {
    if (filter === 'open') return entry.status === 'open';
    if (filter === 'p0') return entry.status === 'open' && entry.severity === 'P0';
    if (filter === 'remediated') return entry.status === 'remediated';
    return true;
  });

  async function toggleStatus(entry: ErrorBankEntry) {
    setBusy(true);
    setError('');
    try {
      const nextStatus = entry.status === 'open' ? 'remediated' : 'open';
      await api(`/error-bank/${entry.id}`, 'PATCH', { status: nextStatus });
      await loadEntries();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function createEntry(e: React.FormEvent) {
    e.preventDefault();
    if (!newSummary.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api(`/courses/${courseId}/error-bank`, 'POST', {
        module_id: newModuleId || null,
        concept_id: newConceptId || null,
        severity: newSeverity,
        error_tag: newTag,
        summary: newSummary.trim(),
      });
      setNewSummary('');
      await loadEntries();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel error-bank-panel" aria-label="Error Bank">
      <div className="panel-head-row">
        <div>
          <span className="eyebrow">REMEDIATION QUEUE</span>
          <h2>Error Bank</h2>
          <p className="muted">
            High-confidence misses automatically log P0 items here and trigger FSRS ≤24h review.
          </p>
        </div>
        <div className="dojo-overview-line">
          <strong>{openP0Count} open P0</strong>
          <span>{openCount} total open</span>
          <span>{remediatedCount} remediated</span>
        </div>
      </div>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      <div className="action-row" role="tablist" aria-label="Error Bank filters">
        {(
          [
            ['open', `Open (${openCount})`],
            ['p0', `P0 only (${openP0Count})`],
            ['remediated', `Remediated (${remediatedCount})`],
            ['all', `All (${entries.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`choice ${filter === key ? 'selected-choice' : ''}`}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="muted">Loading Error Bank…</p>
      ) : !filtered.length ? (
        <p className="muted">No Error Bank entries match this filter.</p>
      ) : (
        <div className="error-bank-list">
          {filtered.map((entry) => (
            <article
              key={entry.id}
              className={`error-bank-card severity-${entry.severity.toLowerCase()} status-${entry.status}`}
            >
              <div className="question-meta">
                <span
                  className={`pill ${
                    entry.severity === 'P0' ? 'danger-pill' : entry.severity === 'P1' ? 'caution' : 'neutral'
                  }`}
                >
                  {entry.severity}
                </span>
                <span className="pill neutral">{formatErrorTag(entry.error_tag)}</span>
                {entry.calibration_verdict === 'high_confidence_miss' && (
                  <span className="pill danger-pill">High-Confidence Miss</span>
                )}
                <span className={`pill ${entry.status === 'remediated' ? 'good' : 'warn'}`}>
                  {entry.status === 'remediated' ? 'Remediated' : 'Open'}
                </span>
                {entry.review_task_status && (
                  <span
                    className={`pill ${
                      entry.review_task_status === 'verified'
                        ? 'good'
                        : entry.review_task_status === 'open'
                          ? 'caution'
                          : 'neutral'
                    }`}
                  >
                    Review task: {entry.review_task_status}
                  </span>
                )}
              </div>
              <h3>{entry.concept_title || entry.question_label || 'General error'}</h3>
              <p>{entry.summary}</p>
              <p className="muted">
                {entry.module_name ? `${entry.module_name} · ` : ''}
                {entry.question_label ? `${entry.question_label} · ` : ''}
                {entry.guide_section_name ? `Guide: ${entry.guide_section_name} · ` : ''}
                Logged {entry.created.slice(0, 10)}
              </p>
              <div className="action-row">
                {entry.module_id && entry.guide_section_id && onJumpToGuide && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => onJumpToGuide(entry.module_id!, entry.guide_section_id!)}
                  >
                    Open guide section →
                  </button>
                )}
                {entry.module_id && entry.concept_id && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => onLaunchTargetedDrill(entry.module_id!, entry.concept_id!)}
                  >
                    Targeted drill
                  </button>
                )}
                <button
                  type="button"
                  className={entry.status === 'open' ? '' : 'secondary'}
                  disabled={busy}
                  onClick={() => void toggleStatus(entry)}
                >
                  {entry.status === 'open' ? 'Mark remediated' : 'Reopen'}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      <details className="management">
        <summary>Log manual error entry</summary>
        <form onSubmit={createEntry} className="inline-form-grid">
          <label>
            Module
            <select
              value={newModuleId}
              onChange={(e) => setNewModuleId(Number(e.target.value))}
            >
              <option value={0}>Course-wide</option>
              {modules.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Concept
            <select
              value={newConceptId}
              onChange={(e) => setNewConceptId(Number(e.target.value))}
            >
              <option value={0}>Unlinked</option>
              {concepts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Severity
            <select
              value={newSeverity}
              onChange={(e) => setNewSeverity(e.target.value as 'P0' | 'P1' | 'P2')}
            >
              <option value="P0">P0 · Critical blind spot</option>
              <option value="P1">P1 · Recurring gap</option>
              <option value="P2">P2 · Minor slip</option>
            </select>
          </label>
          <label>
            Error tag
            <select value={newTag} onChange={(e) => setNewTag(e.target.value)}>
              {ERROR_TAGS.map((tag) => (
                <option key={tag.value} value={tag.value}>
                  {tag.label}
                </option>
              ))}
            </select>
          </label>
          <label className="full-span">
            What went wrong & remediation trigger
            <textarea
              rows={2}
              required
              placeholder="e.g., Missed boundary condition before applying theorem"
              value={newSummary}
              onChange={(e) => setNewSummary(e.target.value)}
            />
          </label>
          <button disabled={busy || !newSummary.trim()}>Log error entry</button>
        </form>
      </details>
    </section>
  );
}
