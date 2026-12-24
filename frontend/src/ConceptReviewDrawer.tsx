import React, { useEffect, useRef, useState } from 'react';
import { MathText } from './academicShared';
import type { ConceptReviewCard, ConceptReviewPayload } from './academicShared';
import { formatErrorTag } from './ErrorBank';

type ReviewTab = 'formula' | 'guide';

type ConceptReviewDrawerProps = {
  open: boolean;
  loading: boolean;
  error: string;
  payload: ConceptReviewPayload | null;
  onClose: () => void;
  onSelectConcept: (conceptId: number | null) => void;
  onOpenInLearn?: (moduleId: number, sectionId: number) => void;
};

function masteryPillClass(score: number, decayFlag?: boolean): string {
  if (decayFlag) return 'danger-pill';
  if (score >= 4) return 'good';
  if (score >= 2) return 'caution';
  return 'neutral';
}

function formatMasteryScore(score: number): string {
  return `${Number(score || 0).toFixed(1)}/5`;
}

function cardCue(card: ConceptReviewCard): string {
  return (card.cue || card.when_you_see_it || '').trim();
}

export default function ConceptReviewDrawer({
  open,
  loading,
  error,
  payload,
  onClose,
  onSelectConcept,
  onOpenInLearn,
}: ConceptReviewDrawerProps) {
  const [activeTab, setActiveTab] = useState<ReviewTab>('formula');
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const cards = payload?.exam_reference_cards || [];
  const guideSection = payload?.guide_section || null;
  const primaryConcept = payload?.primary_concept || null;
  const activeConcept = payload?.active_concept || null;
  const prerequisites = payload?.prerequisites || [];
  const pastTraps = payload?.error_bank_entries || [];

  const isInspectingPrerequisite = Boolean(
    primaryConcept && activeConcept && primaryConcept.id !== activeConcept.id,
  );
  const isModuleFallbackCards =
    cards.length > 0 && cards.every((card) => card.scope === 'module_fallback');

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!payload) return;
    setActiveTab(payload.exam_reference_cards.length > 0 ? 'formula' : 'guide');
    bodyRef.current?.scrollTo({ top: 0 });
  }, [payload?.question_id, payload?.active_concept?.id, payload?.exam_reference_cards.length]);

  if (!open) return null;

  const headingTitle =
    activeConcept?.title ||
    guideSection?.name ||
    'Concept Review';

  return (
    <div
      className="concept-drawer-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside
        className="concept-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Concept review"
      >
        <header className="concept-drawer-head">
          <div className="concept-drawer-head-top">
            <div className="concept-drawer-eyebrow-row">
              <span className="eyebrow">CONCEPT REVIEW</span>
              {payload?.opened_pre_reveal && (
                <span className="pill caution concept-reviewed-pill">
                  Concept reviewed · Assisted
                </span>
              )}
            </div>
            <button
              ref={closeBtnRef}
              type="button"
              className="secondary concept-drawer-close"
              aria-label="Close concept review"
              onClick={onClose}
            >
              × Close
            </button>
          </div>

          {isInspectingPrerequisite && primaryConcept && (
            <button
              type="button"
              className="concept-drawer-back-btn"
              disabled={loading}
              onClick={() => onSelectConcept(null)}
            >
              ← Back to {primaryConcept.title}
            </button>
          )}

          <div className="concept-drawer-title-row">
            <h2>{headingTitle}</h2>
            {activeConcept && (
              <div className="concept-drawer-badges">
                <span
                  className={`pill ${masteryPillClass(
                    activeConcept.mastery_score,
                    activeConcept.decay_flag,
                  )}`}
                >
                  Mastery {formatMasteryScore(activeConcept.mastery_score)}
                </span>
                {activeConcept.decay_flag && (
                  <span className="pill danger-pill">Needs review</span>
                )}
              </div>
            )}
          </div>

          {activeConcept?.description && (
            <p className="concept-drawer-desc muted">{activeConcept.description}</p>
          )}

          {prerequisites.length > 0 && (
            <div
              className="concept-drawer-prereqs"
              role="region"
              aria-label="Upstream prerequisites"
            >
              <span className="concept-drawer-prereq-label">Prerequisites</span>
              <div className="concept-drawer-prereq-list">
                {prerequisites.map((pre) => (
                  <button
                    key={pre.id}
                    type="button"
                    disabled={loading}
                    className={`concept-prereq-pill${pre.decay_flag ? ' is-decayed' : ''}`}
                    title={
                      pre.module_name
                        ? `${pre.title} (${pre.module_name}) · Mastery ${formatMasteryScore(pre.mastery_score)}`
                        : `${pre.title} · Mastery ${formatMasteryScore(pre.mastery_score)}`
                    }
                    onClick={() => onSelectConcept(pre.id)}
                  >
                    <span className="concept-prereq-name">{pre.title}</span>
                    <span className="concept-prereq-score">
                      · {formatMasteryScore(pre.mastery_score)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div
            className="concept-drawer-tabs"
            role="tablist"
            aria-label="Concept review views"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'formula'}
              className={`concept-drawer-tab${activeTab === 'formula' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('formula')}
            >
              Quick Formula
              {cards.length > 0 && (
                <span className="concept-drawer-tab-count">{cards.length}</span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'guide'}
              className={`concept-drawer-tab${activeTab === 'guide' ? ' is-active' : ''}`}
              onClick={() => setActiveTab('guide')}
            >
              Guide Section
            </button>
          </div>
        </header>

        <div className="concept-drawer-body" ref={bodyRef}>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}

          {loading && !payload && (
            <div className="concept-drawer-loading muted">Loading concept reference…</div>
          )}

          {payload && (
            <>
              {pastTraps.length > 0 && (
                <section
                  className="concept-past-traps"
                  aria-label="Your Past Traps"
                >
                  <div className="concept-past-traps-head">
                    <strong>Your Past Traps</strong>
                    <span className="muted">
                      {pastTraps.length} open {pastTraps.length === 1 ? 'entry' : 'entries'}
                    </span>
                  </div>
                  <ul className="concept-past-traps-list">
                    {pastTraps.map((entry) => (
                      <li key={entry.id} className="concept-past-trap-item">
                        <span
                          className={`pill ${
                            entry.severity === 'P0' ? 'danger-pill' : 'caution'
                          }`}
                        >
                          {entry.severity}
                        </span>
                        <span className="concept-past-trap-tag">
                          {formatErrorTag(entry.error_tag)}
                        </span>
                        <span className="concept-past-trap-summary">{entry.summary}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {activeTab === 'formula' && (
                <div
                  className="concept-drawer-panel"
                  role="tabpanel"
                  aria-label="Quick Formula"
                >
                  {cards.length > 0 ? (
                    <>
                      {isModuleFallbackCards && (
                        <p className="concept-drawer-fallback-note muted">
                          Showing module reference cards (no concept-specific card linked yet).
                        </p>
                      )}
                      <div className="concept-drawer-cards">
                        {cards.map((card) => {
                          const cue = cardCue(card);
                          const steps = card.annotated_steps || [];
                          return (
                            <article key={card.id} className="concept-ref-card">
                              <div className="concept-ref-card-head">
                                <h3>{card.problem_type}</h3>
                                {cue && (
                                  <span className="exam-cue-badge">
                                    <MathText>{cue}</MathText>
                                  </span>
                                )}
                              </div>

                              {(card.key_formula?.trim() || card.conditions?.trim()) && (
                                <div className="concept-formula-highlight">
                                  <span className="concept-formula-eyebrow">
                                    Formula &amp; Conditions
                                  </span>
                                  {card.key_formula?.trim() && (
                                    <div className="concept-formula-math">
                                      <MathText>{card.key_formula}</MathText>
                                    </div>
                                  )}
                                  {card.conditions?.trim() && (
                                    <div className="concept-formula-conditions">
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
                                    aria-label={`Math and Why steps for ${card.problem_type}`}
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
                              ) : card.do_this_in_order?.length > 0 ? (
                                <ol className="concept-legacy-steps">
                                  {card.do_this_in_order.map((line, lIdx) => (
                                    <li key={lIdx}>
                                      <MathText>{line}</MathText>
                                    </li>
                                  ))}
                                </ol>
                              ) : card.worked_example?.trim() ? (
                                <div className="exam-legacy-worked">
                                  <span className="exam-mini-label">Worked Math</span>
                                  <MathText>{card.worked_example}</MathText>
                                </div>
                              ) : null}

                              {card.common_trap_check?.trim() && (
                                <div className="exam-trap-line">
                                  <span className="exam-trap-tag">⚠ Trap</span>
                                  <div className="exam-trap-body">
                                    <MathText>{card.common_trap_check}</MathText>
                                  </div>
                                </div>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div className="concept-drawer-empty">
                      <p className="muted">
                        No Quick Formula card is linked to this concept yet.
                      </p>
                      {guideSection && (
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setActiveTab('guide')}
                        >
                          Read Guide Section instead →
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'guide' && (
                <div
                  className="concept-drawer-panel"
                  role="tabpanel"
                  aria-label="Guide Section"
                >
                  {guideSection ? (
                    <div className="concept-guide-wrap">
                      <div className="concept-guide-meta">
                        <div>
                          <span className="concept-guide-module muted">
                            {guideSection.module_name}
                          </span>
                          <h3>{guideSection.name}</h3>
                        </div>
                        {onOpenInLearn && (
                          <button
                            type="button"
                            className="reader-quiet concept-open-learn-btn"
                            onClick={() => {
                              onClose();
                              onOpenInLearn(guideSection.module_id, guideSection.id);
                            }}
                          >
                            Open in Learn ↗
                          </button>
                        )}
                      </div>
                      {guideSection.guide.trim() ? (
                        <article className="concept-guide-body">
                          <MathText>{guideSection.guide}</MathText>
                        </article>
                      ) : (
                        <p className="muted">
                          This guide section does not have written notes yet.
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="concept-drawer-empty">
                      <p className="muted">
                        No Learn guide section is linked to this concept yet.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
