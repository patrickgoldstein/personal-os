import React, { useEffect, useMemo, useState } from 'react';
import { api } from './academicShared';
import { DirectionDetailView } from './DirectionDetailView';
import {
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  FlaskConical,
  GitBranch,
  Lightbulb,
  Plus,
  Scale,
  Sparkles,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  FIELD_LIMITS,
  type ConfidenceLevel,
  type Highlight,
  type LabCriterion,
  type LabItem,
  type LabItemDraft,
  type LabItemKind,
  type LabItemStatus,
  type LabMilestone,
  type LabOption,
} from './studioTypes';

interface LabTabProps {
  today: string;
  labItems: LabItem[];
  highlights: Highlight[];
  onCreateLabItem: (draft: LabItemDraft) => Promise<LabItem>;
  onUpdateLabItem: (item: LabItem, immediate?: boolean) => Promise<void>;
  onDeleteLabItem: (itemId: number) => Promise<void>;
  onOpenSourceSpark: (highlightId: number) => void;
  focusedItemId?: number | null;
  onRefresh: () => Promise<void>;
  onOpenLearning: (pathId: number) => void;
  onOpenCourse: (courseId: number) => void;
}

const KIND_META: Record<
  LabItemKind,
  {
    label: string;
    plural: string;
    description: string;
    colorClass: string;
    icon: LucideIcon;
  }
> = {
  direction: {
    label: 'Direction',
    plural: 'Directions',
    description: 'Long-horizon tracks and multi-quarter ambitions',
    colorClass: 'st-kind-direction',
    icon: Compass,
  },
  decision: {
    label: 'Decision',
    plural: 'Decisions',
    description: 'Structured choices with tradeoffs, options, and verdicts',
    colorClass: 'st-kind-decision',
    icon: Scale,
  },
  idea: {
    label: 'Idea',
    plural: 'Ideas',
    description: 'Concepts to grow and shape without forcing a binary choice',
    colorClass: 'st-kind-idea',
    icon: Lightbulb,
  },
  experiment: {
    label: 'Experiment',
    plural: 'Experiments',
    description: 'Time-boxed trials and protocols to test in the real world',
    colorClass: 'st-kind-experiment',
    icon: FlaskConical,
  },
};

const STATUS_LABELS: Record<LabItemStatus, string> = {
  active: 'Active',
  exploring: 'Exploring',
  decided: 'Decided',
  paused: 'Paused',
  shipped: 'Shipped',
};

function parseDateKey(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function daysUntil(iso: string, todayKey: string): number {
  const a = parseDateKey(todayKey).getTime();
  const b = parseDateKey(iso).getTime();
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

function formatShortDate(iso: string): string {
  if (!iso) return 'No date';
  return parseDateKey(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

function formatCountdown(iso: string, todayKey: string): { label: string; urgent: boolean } {
  if (!iso) return { label: 'Undated', urgent: false };
  const diff = daysUntil(iso, todayKey);
  if (diff < 0) return { label: `Overdue ${Math.abs(diff)}d`, urgent: true };
  if (diff === 0) return { label: 'Due today', urgent: true };
  if (diff === 1) return { label: 'Tomorrow', urgent: true };
  if (diff <= 14) return { label: `In ${diff}d`, urgent: false };
  return { label: formatShortDate(iso), urgent: false };
}

function computeOptionTotals(item: LabItem): Record<string, number> {
  const totals: Record<string, number> = {};
  if (!item.options.length || !item.criteria.length) return totals;
  const maxPossible = item.criteria.reduce((sum, c) => sum + c.weight * 5, 0) || 1;
  for (const opt of item.options) {
    const raw = item.criteria.reduce(
      (sum, c) => sum + c.weight * (c.scores[opt.id] ?? 3),
      0,
    );
    totals[opt.id] = Math.round((raw / maxPossible) * 100);
  }
  return totals;
}

export const LabTab: React.FC<LabTabProps> = ({
  today,
  labItems,
  highlights,
  onCreateLabItem,
  onUpdateLabItem,
  onDeleteLabItem,
  onOpenSourceSpark,
  focusedItemId,
  onRefresh,
  onOpenLearning,
  onOpenCourse,
}) => {
  const [kindFilter, setKindFilter] = useState<'all' | LabItemKind>('all');
  const [statusFilter, setStatusFilter] = useState<'open' | 'all' | 'closed'>('all');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [showScorecard, setShowScorecard] = useState(false);
  const [seedError, setSeedError] = useState('');

  // Inline milestone & option forms inside detail view
  const [newMsTitle, setNewMsTitle] = useState('');
  const [newMsDate, setNewMsDate] = useState('');
  const [proDrafts, setProDrafts] = useState<Record<string, string>>({});
  const [conDrafts, setConDrafts] = useState<Record<string, string>>({});
  const [newOptionName, setNewOptionName] = useState('');
  const [newOptionSub, setNewOptionSub] = useState('');
  const [newOptionCost, setNewOptionCost] = useState('');
  const [showAddOptionForm, setShowAddOptionForm] = useState(false);
  const [newCritName, setNewCritName] = useState('');

  // New Lab Entry modal
  const [showNewModal, setShowNewModal] = useState(false);
  const [nlKind, setNlKind] = useState<LabItemKind>('idea');
  const [nlTitle, setNlTitle] = useState('');
  const [nlDomain, setNlDomain] = useState('');
  const [nlSummary, setNlSummary] = useState('');
  const [nlNextStep, setNlNextStep] = useState('');
  const [nlFirstMilestone, setNlFirstMilestone] = useState('');
  const [nlFirstMilestoneDate, setNlFirstMilestoneDate] = useState('');
  const [nlOptionA, setNlOptionA] = useState('');
  const [nlOptionB, setNlOptionB] = useState('');
  const [nlDecisionDate, setNlDecisionDate] = useState('');
  const [nlReviewAfter, setNlReviewAfter] = useState('');

  useEffect(() => {
    if (focusedItemId && focusedItemId > 0) {
      setSelectedId(focusedItemId);
    }
  }, [focusedItemId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showNewModal) setShowNewModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showNewModal]);

  const selectedItem = useMemo(
    () => (selectedId !== null ? labItems.find((i) => i.id === selectedId) ?? null : null),
    [labItems, selectedId],
  );

  const sourceHighlight = useMemo(
    () =>
      selectedItem?.sourceHighlightId
        ? highlights.find((h) => h.id === selectedItem.sourceHighlightId) ?? null
        : null,
    [selectedItem, highlights],
  );

  const outstandingDecisions = useMemo(
    () =>
      labItems.filter(
        (i) => i.kind === 'decision' && (i.status === 'exploring' || i.status === 'active'),
      ),
    [labItems],
  );

  const recentDecided = useMemo(
    () => labItems.filter((i) => i.kind === 'decision' && i.status === 'decided'),
    [labItems],
  );

  const upcomingMilestones = useMemo(() => {
    const list: Array<{ item: LabItem; milestone: LabMilestone }> = [];
    for (const item of labItems) {
      for (const ms of item.milestones) {
        if (!ms.done) list.push({ item, milestone: ms });
      }
    }
    return list.sort((a, b) => {
      if (!a.milestone.date && b.milestone.date) return 1;
      if (a.milestone.date && !b.milestone.date) return -1;
      return a.milestone.date.localeCompare(b.milestone.date);
    });
  }, [labItems]);

  const milestoneCounts = useMemo(() => {
    let total = 0;
    let done = 0;
    for (const item of labItems) {
      total += item.milestones.length;
      done += item.milestones.filter((m) => m.done).length;
    }
    return { total, done };
  }, [labItems]);

  const kindCounts = useMemo(() => {
    const counts: Record<'all' | LabItemKind, number> = {
      all: labItems.length,
      direction: 0,
      decision: 0,
      idea: 0,
      experiment: 0,
    };
    for (const item of labItems) counts[item.kind] += 1;
    return counts;
  }, [labItems]);

  const filteredItems = useMemo(() => {
    return labItems.filter((item) => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (statusFilter === 'open') {
        return item.status === 'active' || item.status === 'exploring';
      }
      if (statusFilter === 'closed') {
        return item.status === 'decided' || item.status === 'shipped' || item.status === 'paused';
      }
      return true;
    });
  }, [labItems, kindFilter, statusFilter]);

  const updateSelected = (patch: Partial<LabItem>, immediate = false) => {
    if (!selectedItem) return;
    void onUpdateLabItem({ ...selectedItem, ...patch }, immediate);
  };

  const toggleMilestone = (item: LabItem, milestoneId: string) => {
    if (item.kind === 'direction') {
      const milestone = item.milestones.find(m => m.id === milestoneId);
      if (!milestone) return;
      void api(`/studio/directions/${item.id}/milestones/${encodeURIComponent(milestoneId)}`, 'PATCH', { status: milestone.done ? 'planned' : 'complete' })
        .then(onRefresh).catch(error => setSeedError(String(error)));
      return;
    }
    const nextMilestones = item.milestones.map((m) =>
      m.id === milestoneId ? { ...m, done: !m.done } : m,
    );
    void onUpdateLabItem({ ...item, milestones: nextMilestones }, true);
  };

  const handleAddMilestone = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem || !newMsTitle.trim()) return;
    if (selectedItem.milestones.length >= FIELD_LIMITS.labMilestonesMax) return;
    const ms: LabMilestone = {
      id: `ms-${Date.now()}`,
      title: newMsTitle.trim(),
      date: newMsDate || today,
      done: false,
    };
    const nextMilestones = [...selectedItem.milestones, ms].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    updateSelected({ milestones: nextMilestones }, true);
    setNewMsTitle('');
    setNewMsDate('');
  };

  const handleDeleteMilestone = (milestoneId: string) => {
    if (!selectedItem) return;
    updateSelected(
      { milestones: selectedItem.milestones.filter((m) => m.id !== milestoneId) },
      true,
    );
  };

  const handleUpdateMilestoneDate = (milestoneId: string, nextDate: string) => {
    if (!selectedItem) return;
    const nextMilestones = selectedItem.milestones.map((m) =>
      m.id === milestoneId ? { ...m, date: nextDate } : m,
    );
    updateSelected({ milestones: nextMilestones }, true);
  };

  const handleAddOption = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem || !newOptionName.trim()) return;
    if (selectedItem.options.length >= FIELD_LIMITS.labOptionsMax) return;
    const opt: LabOption = {
      id: `opt-${Date.now()}`,
      name: newOptionName.trim(),
      subtitle: newOptionSub.trim(),
      costSummary: newOptionCost.trim(),
      pros: [],
      cons: [],
    };
    updateSelected({ options: [...selectedItem.options, opt] }, true);
    setNewOptionName('');
    setNewOptionSub('');
    setNewOptionCost('');
    setShowAddOptionForm(false);
  };

  const handleRemoveOption = (optId: string) => {
    if (!selectedItem) return;
    updateSelected(
      {
        options: selectedItem.options.filter((o) => o.id !== optId),
        chosenOptionId: selectedItem.chosenOptionId === optId ? '' : selectedItem.chosenOptionId,
      },
      true,
    );
  };

  const handleAddProCon = (optId: string, type: 'pros' | 'cons') => {
    if (!selectedItem) return;
    const text = (type === 'pros' ? proDrafts[optId] : conDrafts[optId])?.trim();
    if (!text) return;
    const nextOptions = selectedItem.options.map((o) =>
      o.id === optId ? { ...o, [type]: [...o[type], text] } : o,
    );
    updateSelected({ options: nextOptions }, true);
    if (type === 'pros') setProDrafts((prev) => ({ ...prev, [optId]: '' }));
    else setConDrafts((prev) => ({ ...prev, [optId]: '' }));
  };

  const handleRemoveProCon = (optId: string, type: 'pros' | 'cons', idx: number) => {
    if (!selectedItem) return;
    const nextOptions = selectedItem.options.map((o) =>
      o.id === optId ? { ...o, [type]: o[type].filter((_, i) => i !== idx) } : o,
    );
    updateSelected({ options: nextOptions }, true);
  };

  const handleAddCriterion = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem || !newCritName.trim()) return;
    if (selectedItem.criteria.length >= FIELD_LIMITS.labCriteriaMax) return;
    const scores: Record<string, number> = {};
    for (const o of selectedItem.options) scores[o.id] = 3;
    const crit: LabCriterion = {
      id: `c-${Date.now()}`,
      name: newCritName.trim(),
      weight: 3,
      scores,
    };
    updateSelected({ criteria: [...selectedItem.criteria, crit] }, true);
    setNewCritName('');
  };

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nlTitle.trim()) return;
    const options: LabOption[] = [];
    if (nlKind === 'decision') {
      if (nlOptionA.trim()) {
        options.push({
          id: `opt-a-${Date.now()}`,
          name: nlOptionA.trim(),
          subtitle: '',
          costSummary: '',
          pros: [],
          cons: [],
        });
      }
      if (nlOptionB.trim()) {
        options.push({
          id: `opt-b-${Date.now() + 1}`,
          name: nlOptionB.trim(),
          subtitle: '',
          costSummary: '',
          pros: [],
          cons: [],
        });
      }
    }

    const milestones: LabMilestone[] = nlFirstMilestone.trim()
      ? [
          {
            id: `ms-${Date.now()}`,
            title: nlFirstMilestone.trim(),
            date: nlFirstMilestoneDate || today,
            done: false,
          },
        ]
      : [];

    const created = await onCreateLabItem({
      kind: nlKind,
      title: nlTitle.trim(),
      summary: nlSummary.trim(),
      domain: nlDomain.trim() || 'General',
      status: nlKind === 'decision' ? 'exploring' : 'active',
      nextStep: nlNextStep.trim(),
      targetDate: nlFirstMilestoneDate || '',
      decisionDate: nlKind === 'decision' ? nlDecisionDate || today : '',
      reviewAfterDays: nlKind === 'decision' && nlReviewAfter ? Number(nlReviewAfter) : null,
      reviewNotes: '',
      milestones,
      options,
      criteria: [],
      chosenOptionId: '',
      confidence: 'medium',
      verdict: '',
      preMortem: '',
      notes: '',
      sourceHighlightId: null,
    });

    setSelectedId(created.id);
    setShowNewModal(false);
    setNlTitle('');
    setNlDomain('');
    setNlSummary('');
    setNlNextStep('');
    setNlFirstMilestone('');
    setNlFirstMilestoneDate('');
    setNlOptionA('');
    setNlOptionB('');
    setNlDecisionDate('');
    setNlReviewAfter('');
  };

  // =========================================================================
  // FOCUSED ENTRY STUDIO VIEW
  // =========================================================================
  if (selectedItem?.kind === 'direction') {
    return <DirectionDetailView id={selectedItem.id} onBack={() => setSelectedId(null)} onChanged={onRefresh} onOpenLab={setSelectedId} onOpenLearning={onOpenLearning} onOpenCourse={onOpenCourse} onDelete={async () => { await onDeleteLabItem(selectedItem.id); setSelectedId(null); }} />;
  }
  if (selectedItem) {
    const KindIcon = KIND_META[selectedItem.kind].icon;
    const optionTotals = computeOptionTotals(selectedItem);
    const doneMs = selectedItem.milestones.filter((m) => m.done).length;
    const hasOptionsSection =
      selectedItem.kind === 'decision' || selectedItem.options.length > 0;

    return (
      <div className="st-stack">
        {/* Top Breadcrumb & Controls */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <button
            type="button"
            onClick={() => {
              setSelectedId(null);
              setShowScorecard(false);
            }}
            className="st-link-btn is-forest"
            style={{ fontSize: 14 }}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back to Lab Dashboard</span>
          </button>

          <div className="st-actions">
            {sourceHighlight && (
              <button
                type="button"
                onClick={() => onOpenSourceSpark(sourceHighlight.id)}
                className="st-btn st-btn-surface st-btn-xs"
              >
                <Sparkles size={13} style={{ color: 'var(--studio-amber)' }} aria-hidden="true" />
                <span>Source Spark</span>
              </button>
            )}
            {!hasOptionsSection && (
              <button
                type="button"
                onClick={() => setShowAddOptionForm(true)}
                className="st-btn st-btn-indigo-outline st-btn-xs"
              >
                <GitBranch size={13} aria-hidden="true" />
                <span>Compare Options</span>
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                await onDeleteLabItem(selectedItem.id);
                setSelectedId(null);
              }}
              className="st-btn st-btn-danger-outline st-btn-xs"
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>Delete</span>
            </button>
          </div>
        </div>

        {/* Main Header & Framing Card */}
        <section className="st-card st-card-lg st-stack" style={{ gap: 18 }}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              paddingBottom: 14,
              borderBottom: '1px solid var(--studio-divider)',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <KindIcon size={15} className={KIND_META[selectedItem.kind].colorClass} />
                <select
                  value={selectedItem.kind}
                  onChange={(e) =>
                    updateSelected({ kind: e.target.value as LabItemKind }, true)
                  }
                  aria-label="Entry type"
                  className="st-select is-compact"
                >
                  <option value="direction">Direction</option>
                  <option value="decision">Decision</option>
                  <option value="idea">Idea</option>
                  <option value="experiment">Experiment</option>
                </select>
              </div>

              <select
                value={selectedItem.status}
                onChange={(e) =>
                  updateSelected({ status: e.target.value as LabItemStatus }, true)
                }
                aria-label="Status"
                className="st-select is-compact"
              >
                {Object.entries(STATUS_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>

              <input
                type="text"
                aria-label="Domain"
                value={selectedItem.domain}
                onChange={(e) => updateSelected({ domain: e.target.value })}
                placeholder="Domain"
                className="st-input"
                style={{ width: 150, padding: '5px 10px', fontSize: 12.5 }}
              />
            </div>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12.5,
                color: 'var(--studio-ink-secondary)',
              }}
            >
              <span>Target Date</span>
              <input
                type="date"
                value={selectedItem.targetDate}
                onChange={(e) => updateSelected({ targetDate: e.target.value }, true)}
                className="st-input st-mono"
                style={{ width: 'auto', padding: '5px 9px', fontSize: 12 }}
              />
            </label>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input
              type="text"
              aria-label="Entry title"
              value={selectedItem.title}
              onChange={(e) => updateSelected({ title: e.target.value })}
              className="st-title-input"
            />
            <textarea
              rows={2}
              aria-label="Summary"
              value={selectedItem.summary}
              onChange={(e) => updateSelected({ summary: e.target.value })}
              placeholder="Briefly describe what you are building, exploring, or deciding..."
              className="st-textarea"
              style={{ background: 'transparent', borderColor: 'transparent', paddingLeft: 0 }}
            />
          </div>

          <div
            style={{
              background: 'var(--studio-cream)',
              borderRadius: 12,
              padding: '11px 15px',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <span className="st-eyebrow is-forest">Next Step</span>
            <input
              type="text"
              aria-label="Next step"
              value={selectedItem.nextStep}
              onChange={(e) => updateSelected({ nextStep: e.target.value })}
              placeholder="What is the single next concrete action?"
              style={{
                flex: 1,
                minWidth: 180,
                border: 0,
                background: 'transparent',
                fontSize: 14,
                color: 'var(--studio-ink)',
                outline: 'none',
              }}
            />
          </div>
        </section>

        {/* Milestones & Dates Card */}
        <section className="st-card st-card-lg st-stack" style={{ gap: 16 }}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div>
              <h2 style={{ fontSize: 21, fontWeight: 600 }}>Milestones &amp; Key Dates</h2>
              <p style={{ marginTop: 2, fontSize: 12.5, color: 'var(--studio-ink-secondary)' }}>
                Anchor each checkpoint to a date so progress stays visible on your Lab dashboard.
              </p>
            </div>
            <span className="st-mono" style={{ fontSize: 12.5, color: 'var(--studio-forest)' }}>
              {doneMs} / {selectedItem.milestones.length} complete
            </span>
          </div>

          {selectedItem.milestones.length === 0 ? (
            <p style={{ fontSize: 13.5, color: 'var(--studio-ink-muted)', padding: '6px 0' }}>
              No milestones yet. Add a dated checkpoint below to give this{' '}
              {KIND_META[selectedItem.kind].label.toLowerCase()} momentum.
            </p>
          ) : (
            <div className="st-list-divider">
              {[...selectedItem.milestones]
                .sort((a, b) => a.date.localeCompare(b.date))
                .map((ms) => {
                  const cd = formatCountdown(ms.date, today);
                  return (
                    <div
                      key={ms.id}
                      style={{
                        padding: '12px 0',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 11, minWidth: 0 }}>
                        <button
                          type="button"
                          onClick={() => toggleMilestone(selectedItem, ms.id)}
                          aria-label={ms.done ? `Mark ${ms.title} incomplete` : `Mark ${ms.title} complete`}
                          className={`st-check-box${ms.done ? ' is-done' : ''}`}
                        >
                          {ms.done && <Check size={13} aria-hidden="true" />}
                        </button>
                        <span
                          className={ms.done ? 'st-done-text' : ''}
                          style={{ fontSize: 14 }}
                        >
                          {ms.title}
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        {!ms.done && (
                          <span
                            className={`st-mono${cd.urgent ? ' st-urgent' : ''}`}
                            style={{ fontSize: 12 }}
                          >
                            {cd.label}
                          </span>
                        )}
                        <input
                          type="date"
                          aria-label={`Date for ${ms.title}`}
                          value={ms.date}
                          onChange={(e) => handleUpdateMilestoneDate(ms.id, e.target.value)}
                          className="st-input st-mono"
                          style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                        />
                        <button
                          type="button"
                          onClick={() => handleDeleteMilestone(ms.id)}
                          aria-label={`Delete milestone ${ms.title}`}
                          className="st-icon-btn is-danger"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
          )}

          <form
            onSubmit={handleAddMilestone}
            style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 }}
          >
            <input
              type="text"
              value={newMsTitle}
              onChange={(e) => setNewMsTitle(e.target.value)}
              aria-label="New milestone title"
              placeholder="Add a milestone..."
              className="st-input"
              style={{ flex: 1, minWidth: 180 }}
            />
            <input
              type="date"
              value={newMsDate}
              onChange={(e) => setNewMsDate(e.target.value)}
              aria-label="New milestone date"
              className="st-input st-mono"
              style={{ width: 'auto' }}
            />
            <button type="submit" className="st-btn st-btn-forest">
              <Plus size={15} aria-hidden="true" />
              <span>Add Milestone</span>
            </button>
          </form>
        </section>

        {/* Paths & Tradeoffs Section */}
        {(hasOptionsSection || showAddOptionForm) && (
          <section className="st-card st-card-lg st-stack" style={{ gap: 18 }}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div>
                <h2 style={{ fontSize: 21, fontWeight: 600 }}>Paths &amp; Tradeoffs</h2>
                <p style={{ marginTop: 2, fontSize: 12.5, color: 'var(--studio-ink-secondary)' }}>
                  Compare options plainly, highlight strengths and tradeoffs, and record your call.
                </p>
              </div>
              <div className="st-actions">
                {selectedItem.options.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => setShowScorecard((s) => !s)}
                    className="st-btn st-btn-ghost st-btn-xs"
                  >
                    <span>{showScorecard ? 'Hide Scorecard' : 'Quick Scorecard (1–5)'}</span>
                    {showScorecard ? (
                      <ChevronUp size={14} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={14} aria-hidden="true" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAddOptionForm((v) => !v)}
                  className="st-btn st-btn-surface st-btn-xs"
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>Add Option</span>
                </button>
              </div>
            </div>

            {showAddOptionForm && (
              <form onSubmit={handleAddOption} className="st-card-soft st-form-row-3">
                <input
                  type="text"
                  required
                  value={newOptionName}
                  onChange={(e) => setNewOptionName(e.target.value)}
                  placeholder="Option title *"
                  aria-label="Option title"
                  className="st-input is-paper"
                />
                <input
                  type="text"
                  value={newOptionSub}
                  onChange={(e) => setNewOptionSub(e.target.value)}
                  placeholder="Short focus / description"
                  aria-label="Option description"
                  className="st-input is-paper"
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    value={newOptionCost}
                    onChange={(e) => setNewOptionCost(e.target.value)}
                    placeholder="Cost / time"
                    aria-label="Option cost or time"
                    className="st-input is-paper"
                    style={{ flex: 1 }}
                  />
                  <button type="submit" className="st-btn st-btn-primary st-btn-sm">
                    Add
                  </button>
                </div>
              </form>
            )}

            {selectedItem.options.length > 0 && (
              <div className="st-grid-2">
                {selectedItem.options.map((opt) => {
                  const isChosen = selectedItem.chosenOptionId === opt.id;
                  const scorePct = optionTotals[opt.id];
                  return (
                    <div
                      key={opt.id}
                      className={`st-option-card${isChosen ? ' is-chosen' : ''}`}
                    >
                      <div className="st-stack" style={{ gap: 12 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: 10,
                          }}
                        >
                          <div>
                            <h3 style={{ fontSize: 18, fontWeight: 600 }}>{opt.name}</h3>
                            {opt.subtitle && (
                              <p
                                style={{
                                  marginTop: 2,
                                  fontSize: 12.5,
                                  color: 'var(--studio-ink-secondary)',
                                }}
                              >
                                {opt.subtitle}
                              </p>
                            )}
                            {opt.costSummary && (
                              <p
                                className="st-mono"
                                style={{
                                  marginTop: 4,
                                  fontSize: 12,
                                  color: 'var(--studio-ink-muted)',
                                }}
                              >
                                {opt.costSummary}
                              </p>
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {typeof scorePct === 'number' && (
                              <span
                                className="st-mono"
                                style={{
                                  fontSize: 14,
                                  fontWeight: 600,
                                  color: 'var(--studio-forest)',
                                }}
                              >
                                {scorePct}%
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveOption(opt.id)}
                              aria-label={`Remove option ${opt.name}`}
                              className="st-icon-btn is-danger"
                            >
                              <X size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        {/* Strengths */}
                        <div>
                          <span className="st-eyebrow is-sage">Strengths</span>
                          <ul
                            style={{
                              listStyle: 'none',
                              padding: 0,
                              margin: '6px 0 0',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                            }}
                          >
                            {opt.pros.map((pro, idx) => (
                              <li
                                key={`${pro}-${idx}`}
                                style={{
                                  display: 'flex',
                                  alignItems: 'flex-start',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  fontSize: 13.5,
                                }}
                              >
                                <span>+ {pro}</span>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveProCon(opt.id, 'pros', idx)}
                                  aria-label="Remove strength"
                                  className="st-icon-btn is-danger"
                                  style={{ padding: 2 }}
                                >
                                  <X size={12} aria-hidden="true" />
                                </button>
                              </li>
                            ))}
                          </ul>
                          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                            <input
                              type="text"
                              value={proDrafts[opt.id] ?? ''}
                              onChange={(e) =>
                                setProDrafts((p) => ({ ...p, [opt.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleAddProCon(opt.id, 'pros');
                                }
                              }}
                              placeholder="Add strength..."
                              aria-label={`Add strength for ${opt.name}`}
                              className="st-input is-paper"
                              style={{ padding: '5px 9px', fontSize: 12.5 }}
                            />
                            <button
                              type="button"
                              onClick={() => handleAddProCon(opt.id, 'pros')}
                              className="st-btn st-btn-surface st-btn-xs"
                            >
                              +
                            </button>
                          </div>
                        </div>

                        {/* Tradeoffs */}
                        <div>
                          <span className="st-eyebrow is-coral">Tradeoffs</span>
                          <ul
                            style={{
                              listStyle: 'none',
                              padding: 0,
                              margin: '6px 0 0',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                            }}
                          >
                            {opt.cons.map((con, idx) => (
                              <li
                                key={`${con}-${idx}`}
                                style={{
                                  display: 'flex',
                                  alignItems: 'flex-start',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  fontSize: 13.5,
                                  color: 'var(--studio-ink-secondary)',
                                }}
                              >
                                <span>− {con}</span>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveProCon(opt.id, 'cons', idx)}
                                  aria-label="Remove tradeoff"
                                  className="st-icon-btn is-danger"
                                  style={{ padding: 2 }}
                                >
                                  <X size={12} aria-hidden="true" />
                                </button>
                              </li>
                            ))}
                          </ul>
                          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                            <input
                              type="text"
                              value={conDrafts[opt.id] ?? ''}
                              onChange={(e) =>
                                setConDrafts((p) => ({ ...p, [opt.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleAddProCon(opt.id, 'cons');
                                }
                              }}
                              placeholder="Add tradeoff..."
                              aria-label={`Add tradeoff for ${opt.name}`}
                              className="st-input is-paper"
                              style={{ padding: '5px 9px', fontSize: 12.5 }}
                            />
                            <button
                              type="button"
                              onClick={() => handleAddProCon(opt.id, 'cons')}
                              className="st-btn st-btn-surface st-btn-xs"
                              style={{ color: 'var(--studio-coral)' }}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          updateSelected(
                            {
                              chosenOptionId: isChosen ? '' : opt.id,
                              status: isChosen ? 'exploring' : 'decided',
                              decisionDate:
                                !isChosen && !selectedItem.decisionDate
                                  ? today
                                  : selectedItem.decisionDate,
                            },
                            true,
                          )
                        }
                        className={`st-btn st-btn-sm ${isChosen ? 'st-btn-forest' : 'st-btn-surface'}`}
                        style={{ width: '100%' }}
                      >
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>{isChosen ? 'Committed Path' : 'Choose This Path'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Collapsible 1–5 Scorecard */}
            {showScorecard && selectedItem.options.length >= 2 && (
              <div className="st-card-soft st-stack" style={{ gap: 12 }}>
                <span className="st-eyebrow">Quick Scorecard (1 = Weak · 5 = Strong)</span>
                <div style={{ overflowX: 'auto' }}>
                  <table className="st-score-table">
                    <thead>
                      <tr>
                        <th>Factor</th>
                        <th>Importance</th>
                        {selectedItem.options.map((o) => (
                          <th key={o.id}>{o.name}</th>
                        ))}
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {selectedItem.criteria.map((c) => (
                        <tr key={c.id}>
                          <td style={{ fontWeight: 500 }}>{c.name}</td>
                          <td>
                            <select
                              aria-label={`Importance for ${c.name}`}
                              value={c.weight}
                              onChange={(e) => {
                                const w = Number(e.target.value);
                                updateSelected(
                                  {
                                    criteria: selectedItem.criteria.map((cr) =>
                                      cr.id === c.id ? { ...cr, weight: w } : cr,
                                    ),
                                  },
                                  true,
                                );
                              }}
                              className="st-select is-paper is-compact st-mono"
                            >
                              {[1, 2, 3, 4, 5].map((n) => (
                                <option key={n} value={n}>
                                  {n}/5
                                </option>
                              ))}
                            </select>
                          </td>
                          {selectedItem.options.map((o) => (
                            <td key={o.id}>
                              <div style={{ display: 'inline-flex', gap: 4 }}>
                                {[1, 2, 3, 4, 5].map((score) => {
                                  const active = (c.scores[o.id] ?? 3) === score;
                                  return (
                                    <button
                                      key={score}
                                      type="button"
                                      aria-label={`Score ${o.name} ${score} on ${c.name}`}
                                      aria-pressed={active}
                                      onClick={() =>
                                        updateSelected(
                                          {
                                            criteria: selectedItem.criteria.map((cr) =>
                                              cr.id === c.id
                                                ? {
                                                    ...cr,
                                                    scores: { ...cr.scores, [o.id]: score },
                                                  }
                                                : cr,
                                            ),
                                          },
                                          true,
                                        )
                                      }
                                      className={`st-score-pip${active ? ' is-active' : ''}`}
                                    >
                                      {score}
                                    </button>
                                  );
                                })}
                              </div>
                            </td>
                          ))}
                          <td style={{ textAlign: 'right' }}>
                            <button
                              type="button"
                              aria-label={`Remove factor ${c.name}`}
                              onClick={() =>
                                updateSelected(
                                  {
                                    criteria: selectedItem.criteria.filter(
                                      (cr) => cr.id !== c.id,
                                    ),
                                  },
                                  true,
                                )
                              }
                              className="st-icon-btn is-danger"
                            >
                              <X size={14} aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <form onSubmit={handleAddCriterion} style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    value={newCritName}
                    onChange={(e) => setNewCritName(e.target.value)}
                    placeholder="Add a comparison factor (e.g. Time Fit, Long-Term Leverage)..."
                    aria-label="New comparison factor"
                    className="st-input is-paper"
                    style={{ flex: 1, padding: '6px 10px', fontSize: 12.5 }}
                  />
                  <button type="submit" className="st-btn st-btn-surface st-btn-xs">
                    Add Factor
                  </button>
                </form>
              </div>
            )}

            {/* Verdict & Pre-Mortem */}
            <div
              className="st-grid-2"
              style={{ paddingTop: 14, borderTop: '1px solid var(--studio-divider)' }}
            >
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 6,
                  }}
                >
                  <label htmlFor="lab-verdict" className="st-eyebrow is-forest">
                    Decision Verdict
                  </label>
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    {(['low', 'medium', 'high'] as ConfidenceLevel[]).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        aria-pressed={selectedItem.confidence === lvl}
                        onClick={() => updateSelected({ confidence: lvl }, true)}
                        className={`st-btn st-btn-xs ${
                          selectedItem.confidence === lvl ? 'st-btn-forest' : 'st-btn-ghost'
                        }`}
                        style={{ textTransform: 'capitalize', padding: '3px 8px' }}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  id="lab-verdict"
                  rows={3}
                  value={selectedItem.verdict}
                  onChange={(e) => updateSelected({ verdict: e.target.value })}
                  placeholder="Why this choice? Write the clear rationale you want to read in 6 months..."
                  className="st-textarea"
                />
              </div>

              <div>
                <label
                  htmlFor="lab-premortem"
                  className="st-eyebrow is-amber"
                  style={{ display: 'block', marginBottom: 6 }}
                >
                  Pre-Mortem (What Could Go Wrong?)
                </label>
                <textarea
                  id="lab-premortem"
                  rows={3}
                  value={selectedItem.preMortem}
                  onChange={(e) => updateSelected({ preMortem: e.target.value })}
                  placeholder="Imagine looking back in a year and regretting this—what caused it?"
                  className="st-textarea"
                />
              </div>
            </div>

            {/* Decision Journal Review Schedule (connects to Today reminders) */}
            {selectedItem.kind === 'decision' && (
              <div
                className="st-card-soft st-stack"
                style={{ gap: 12, marginTop: 4 }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <span className="st-eyebrow is-forest">
                    Decision Journal Review Check-In
                  </span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        color: 'var(--studio-ink-secondary)',
                      }}
                    >
                      <span>Decision date</span>
                      <input
                        type="date"
                        value={selectedItem.decisionDate}
                        onChange={(e) => updateSelected({ decisionDate: e.target.value }, true)}
                        className="st-input is-paper st-mono"
                        style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                      />
                    </label>
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        color: 'var(--studio-ink-secondary)',
                      }}
                    >
                      <span>Review after</span>
                      <select
                        value={selectedItem.reviewAfterDays ?? ''}
                        onChange={(e) =>
                          updateSelected(
                            {
                              reviewAfterDays: e.target.value ? Number(e.target.value) : null,
                            },
                            true,
                          )
                        }
                        className="st-select is-paper is-compact"
                      >
                        <option value="">No reminder</option>
                        <option value="30">30 days</option>
                        <option value="60">60 days</option>
                        <option value="90">90 days</option>
                      </select>
                    </label>
                  </div>
                </div>
                <div>
                  <label htmlFor="lab-review-notes" className="st-field-label">
                    Review notes (completes the Today follow-up reminder)
                  </label>
                  <textarea
                    id="lab-review-notes"
                    rows={2}
                    value={selectedItem.reviewNotes}
                    onChange={(e) => updateSelected({ reviewNotes: e.target.value })}
                    placeholder="Looking back, how did this decision hold up?"
                    className="st-textarea is-paper"
                    style={{ background: 'var(--studio-paper)' }}
                  />
                </div>
              </div>
            )}
          </section>
        )}

        {/* Working Notes */}
        <section className="st-card st-card-lg">
          <label htmlFor="lab-working-notes">
            <h2 style={{ fontSize: 19, fontWeight: 600 }}>Working Notes</h2>
          </label>
          <textarea
            id="lab-working-notes"
            rows={4}
            value={selectedItem.notes}
            onChange={(e) => updateSelected({ notes: e.target.value })}
            placeholder="Capture evolving thoughts, links, constraints, or observations..."
            className="st-textarea"
            style={{ marginTop: 10 }}
          />
        </section>
      </div>
    );
  }

  // =========================================================================
  // MAIN LAB DASHBOARD VIEW
  // =========================================================================
  return (
    <div className="st-stack">
      <div className="st-header">
        <div>
          <h1 className="st-title">Lab</h1>
          <p className="st-subtitle">
            Directions, decisions, ideas, and experiments — with every milestone anchored to a real date.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowNewModal(true)}
          className="st-btn st-btn-primary"
        >
          <Plus size={15} aria-hidden="true" />
          <span>New Lab Entry</span>
        </button>
      </div>
      {seedError && <p role="alert">{seedError}</p>}

      {/* Executive Overview: Outstanding Decisions + Upcoming Milestones */}
      <div className="st-split-5-7">
        {/* Left: Outstanding Decisions */}
        <section
          className="st-card"
          style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}
        >
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: 12,
                borderBottom: '1px solid var(--studio-divider)',
              }}
            >
              <h2 style={{ fontSize: 19, fontWeight: 600 }}>Outstanding Decisions</h2>
              <span className="st-mono" style={{ fontSize: 12, color: 'var(--studio-indigo)' }}>
                {outstandingDecisions.length} open
              </span>
            </div>

            {outstandingDecisions.length === 0 ? (
              <p
                style={{
                  padding: '20px 0',
                  fontSize: 13.5,
                  color: 'var(--studio-ink-secondary)',
                }}
              >
                All major decisions are currently settled.
              </p>
            ) : (
              <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {outstandingDecisions.map((dec) => {
                  const nextMs = dec.milestones
                    .filter((m) => !m.done)
                    .sort((a, b) => a.date.localeCompare(b.date))[0];
                  const due = nextMs
                    ? formatCountdown(nextMs.date, today)
                    : formatCountdown(dec.targetDate, today);
                  return (
                    <button
                      key={dec.id}
                      type="button"
                      onClick={() => setSelectedId(dec.id)}
                      className="st-card-soft st-card-interactive"
                      style={{ width: '100%', textAlign: 'left', padding: 14 }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          fontSize: 12,
                        }}
                      >
                        <span style={{ color: 'var(--studio-indigo)', fontWeight: 600 }}>
                          {dec.domain}
                        </span>
                        <span className={`st-mono${due.urgent ? ' st-urgent' : ''}`}>
                          {due.label}
                        </span>
                      </div>
                      <p
                        className="st-display"
                        style={{ marginTop: 4, fontSize: 16.5, fontWeight: 600 }}
                      >
                        {dec.title}
                      </p>
                      <p
                        style={{
                          marginTop: 4,
                          fontSize: 12,
                          color: 'var(--studio-ink-secondary)',
                        }}
                      >
                        {dec.options.length} options · Next: {dec.nextStep || 'Review tradeoffs'}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {recentDecided.length > 0 && (
            <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--studio-divider)' }}>
              <span className="st-eyebrow">Recently Committed</span>
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {recentDecided.slice(0, 2).map((dec) => {
                  const chosen = dec.options.find((o) => o.id === dec.chosenOptionId);
                  return (
                    <button
                      key={dec.id}
                      type="button"
                      onClick={() => setSelectedId(dec.id)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: '7px 8px',
                        borderRadius: 9,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <p style={{ fontSize: 13.5, fontWeight: 600 }}>{dec.title}</p>
                        {chosen && (
                          <p style={{ fontSize: 12, color: 'var(--studio-sage)' }}>
                            Chose {chosen.name}
                          </p>
                        )}
                      </div>
                      <span style={{ fontSize: 12, color: 'var(--studio-indigo)', flexShrink: 0 }}>
                        Open →
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Right: Upcoming Milestones Across All Lab Objects */}
        <section className="st-card">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingBottom: 12,
              borderBottom: '1px solid var(--studio-divider)',
            }}
          >
            <h2 style={{ fontSize: 19, fontWeight: 600 }}>Upcoming Milestones</h2>
            <span className="st-mono" style={{ fontSize: 12, color: 'var(--studio-ink-secondary)' }}>
              {milestoneCounts.done} / {milestoneCounts.total} done
            </span>
          </div>

          {upcomingMilestones.length === 0 ? (
            <p
              style={{
                padding: '28px 12px',
                textAlign: 'center',
                fontSize: 13.5,
                color: 'var(--studio-ink-secondary)',
              }}
            >
              All milestones complete. Open any entry below to schedule your next checkpoint.
            </p>
          ) : (
            <div className="st-list-divider" style={{ marginTop: 6 }}>
              {upcomingMilestones.slice(0, 6).map(({ item, milestone }) => {
                const cd = formatCountdown(milestone.date, today);
                return (
                  <div
                    key={`${item.id}-${milestone.id}`}
                    style={{
                      padding: '10px 0',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
                      <button
                        type="button"
                        onClick={() => toggleMilestone(item, milestone.id)}
                        aria-label={`Complete ${milestone.title}`}
                        className="st-check-box"
                      />
                      <div style={{ minWidth: 0 }}>
                        <p style={{ fontSize: 13.5, fontWeight: 500 }}>{milestone.title}</p>
                        <button
                          type="button"
                          onClick={() => setSelectedId(item.id)}
                          style={{
                            fontSize: 12,
                            color: 'var(--studio-ink-secondary)',
                            textAlign: 'left',
                            marginTop: 2,
                          }}
                        >
                          <span className={KIND_META[item.kind].colorClass}>
                            {KIND_META[item.kind].label}
                          </span>
                          <span> · {item.title}</span>
                        </button>
                      </div>
                    </div>

                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <p
                        className={`st-mono${cd.urgent ? ' st-urgent' : ''}`}
                        style={{ fontSize: 12 }}
                      >
                        {formatShortDate(milestone.date)}
                      </p>
                      <p
                        className="st-mono"
                        style={{ fontSize: 11, color: 'var(--studio-ink-muted)' }}
                      >
                        {cd.label}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Filter Bar */}
      <div className="st-toolbar">
        <div className="st-subtabs" role="tablist" aria-label="Filter Lab entries by kind">
          {(['all', 'direction', 'decision', 'idea', 'experiment'] as const).map((k) => {
            const active = kindFilter === k;
            const label = k === 'all' ? 'All Entries' : KIND_META[k].plural;
            return (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setKindFilter(k)}
                className={`st-subtab${active ? ' is-active' : ''}`}
              >
                <span>{label}</span>
                <span className="st-subtab-count">{kindCounts[k]}</span>
              </button>
            );
          })}
        </div>

        <div className="st-segmented" role="group" aria-label="Filter by status">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'open', label: 'Open & Active' },
              { id: 'closed', label: 'Decided & Shipped' },
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={statusFilter === s.id}
              onClick={() => setStatusFilter(s.id)}
              className={`st-seg-btn${statusFilter === s.id ? ' is-active' : ''}`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {/* Lab Entries Grid */}
      {filteredItems.length === 0 ? (
        <div className="st-empty">
          <p>No Lab entries match this filter yet.</p>
          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="st-btn st-btn-primary st-btn-sm"
            style={{ marginTop: 14 }}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Create Lab Entry</span>
          </button>
        </div>
      ) : (
        <div className="st-grid-2">
          {filteredItems.map((item) => {
            const Icon = KIND_META[item.kind].icon;
            const doneCount = item.milestones.filter((m) => m.done).length;
            const totalMs = item.milestones.length;
            const nextMs = item.milestones
              .filter((m) => !m.done)
              .sort((a, b) => a.date.localeCompare(b.date))[0];
            const chosenOpt = item.options.find((o) => o.id === item.chosenOptionId);

            return (
              <div
                key={item.id}
                onClick={() => setSelectedId(item.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedId(item.id);
                  }
                }}
                className="st-card st-card-interactive"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 16,
                }}
              >
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 12,
                    }}
                  >
                    <span
                      className={KIND_META[item.kind].colorClass}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}
                    >
                      <Icon size={14} />
                      <span>{KIND_META[item.kind].label}</span>
                      <span style={{ color: '#9a9ea8' }}>·</span>
                      <span style={{ color: 'var(--studio-ink-secondary)', fontWeight: 400 }}>
                        {item.domain}
                      </span>
                    </span>
                    <span
                      className="st-mono"
                      style={{
                        fontSize: 11,
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        color: 'var(--studio-ink-secondary)',
                      }}
                    >
                      {STATUS_LABELS[item.status]}
                    </span>
                  </div>

                  <h3 style={{ marginTop: 8, fontSize: 20, fontWeight: 600, lineHeight: 1.25 }}>
                    {item.title}
                  </h3>

                  {item.summary && (
                    <p
                      className="st-clamp-2"
                      style={{
                        marginTop: 6,
                        fontSize: 13.5,
                        color: 'var(--studio-ink-secondary)',
                      }}
                    >
                      {item.summary}
                    </p>
                  )}

                  {chosenOpt && (
                    <p
                      style={{
                        marginTop: 8,
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: 'var(--studio-sage)',
                      }}
                    >
                      Committed: {chosenOpt.name}
                    </p>
                  )}
                </div>

                <div
                  style={{
                    paddingTop: 12,
                    borderTop: '1px solid var(--studio-divider)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 12.5,
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        color: 'var(--studio-ink-secondary)',
                        minWidth: 0,
                      }}
                    >
                      <Calendar size={13} style={{ flexShrink: 0, color: 'var(--studio-ink-muted)' }} />
                      {nextMs ? (
                        <span>
                          Next: <strong style={{ color: 'var(--studio-ink)' }}>{nextMs.title}</strong>
                        </span>
                      ) : (
                        <span>{item.nextStep || 'Open to add milestones'}</span>
                      )}
                    </span>
                    {nextMs && (
                      <span
                        className="st-mono"
                        style={{ color: 'var(--studio-forest)', flexShrink: 0 }}
                      >
                        {formatShortDate(nextMs.date)}
                      </span>
                    )}
                  </div>

                  {totalMs > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div className="st-progress-track" style={{ flex: 1 }}>
                        <div
                          className="st-progress-fill is-sage"
                          style={{ width: `${Math.round((doneCount / totalMs) * 100)}%` }}
                        />
                      </div>
                      <span
                        className="st-mono"
                        style={{ fontSize: 11, color: 'var(--studio-ink-muted)' }}
                      >
                        {doneCount}/{totalMs}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* NEW LAB ENTRY MODAL */}
      {showNewModal && (
        <div className="st-backdrop" onClick={() => setShowNewModal(false)} role="presentation">
          <form
            role="dialog"
            aria-modal="true"
            aria-label="New Lab Entry"
            onSubmit={handleCreateItem}
            onClick={(e) => e.stopPropagation()}
            className="st-modal is-wide"
          >
            <div className="st-modal-header">
              <h2 className="st-modal-title">New Lab Entry</h2>
              <button
                type="button"
                aria-label="Close New Lab Entry dialog"
                onClick={() => setShowNewModal(false)}
                className="st-icon-btn"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="st-grid-4">
              {(['direction', 'decision', 'idea', 'experiment'] as LabItemKind[]).map((k) => {
                const Icon = KIND_META[k].icon;
                const active = nlKind === k;
                return (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setNlKind(k)}
                    className={`st-kind-card${active ? ' is-active' : ''}`}
                  >
                    <Icon size={16} className={active ? '' : KIND_META[k].colorClass} />
                    <p style={{ marginTop: 6, fontSize: 12.5, fontWeight: 600 }}>
                      {KIND_META[k].label}
                    </p>
                  </button>
                );
              })}
            </div>
            <p style={{ fontSize: 12.5, color: 'var(--studio-ink-secondary)' }}>
              {KIND_META[nlKind].description}
            </p>

            <div className="st-form-row-2-1">
              <div>
                <label htmlFor="nl-title" className="st-field-label">
                  Title *
                </label>
                <input
                  id="nl-title"
                  type="text"
                  required
                  value={nlTitle}
                  onChange={(e) => setNlTitle(e.target.value)}
                  placeholder={
                    nlKind === 'decision'
                      ? 'e.g. Option A vs. Option B'
                      : nlKind === 'idea'
                        ? 'e.g. Weekly Family Dinner Rhythm'
                        : nlKind === 'experiment'
                          ? 'e.g. 14-Day Paper-First Study Protocol'
                          : 'e.g. Build Applied Autonomy Portfolio'
                  }
                  className="st-input"
                />
              </div>
              <div>
                <label htmlFor="nl-domain" className="st-field-label">
                  Domain
                </label>
                <input
                  id="nl-domain"
                  type="text"
                  value={nlDomain}
                  onChange={(e) => setNlDomain(e.target.value)}
                  placeholder="Career, Life, Study..."
                  className="st-input"
                />
              </div>
            </div>

            <div>
              <label htmlFor="nl-summary" className="st-field-label">
                Summary
              </label>
              <textarea
                id="nl-summary"
                rows={2}
                value={nlSummary}
                onChange={(e) => setNlSummary(e.target.value)}
                placeholder="What are you trying to explore, grow, or resolve?"
                className="st-textarea"
              />
            </div>

            {nlKind === 'decision' && (
              <div
                style={{
                  background: 'var(--studio-cream)',
                  borderRadius: 12,
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div className="st-form-row-2">
                  <div>
                    <label htmlFor="nl-opt-a" className="st-field-label">
                      Option A
                    </label>
                    <input
                      id="nl-opt-a"
                      type="text"
                      value={nlOptionA}
                      onChange={(e) => setNlOptionA(e.target.value)}
                      placeholder="First path..."
                      className="st-input is-paper"
                    />
                  </div>
                  <div>
                    <label htmlFor="nl-opt-b" className="st-field-label">
                      Option B
                    </label>
                    <input
                      id="nl-opt-b"
                      type="text"
                      value={nlOptionB}
                      onChange={(e) => setNlOptionB(e.target.value)}
                      placeholder="Second path..."
                      className="st-input is-paper"
                    />
                  </div>
                </div>
                <div className="st-form-row-2">
                  <div>
                    <label htmlFor="nl-dec-date" className="st-field-label">
                      Decision Date
                    </label>
                    <input
                      id="nl-dec-date"
                      type="date"
                      value={nlDecisionDate || today}
                      onChange={(e) => setNlDecisionDate(e.target.value)}
                      className="st-input is-paper st-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="nl-review-after" className="st-field-label">
                      Review Reminder
                    </label>
                    <select
                      id="nl-review-after"
                      value={nlReviewAfter}
                      onChange={(e) => setNlReviewAfter(e.target.value)}
                      className="st-select is-paper"
                    >
                      <option value="">No automatic reminder</option>
                      <option value="30">Review in 30 days</option>
                      <option value="60">Review in 60 days</option>
                      <option value="90">Review in 90 days</option>
                    </select>
                  </div>
                </div>
              </div>
            )}

            <div className="st-form-row-2-1">
              <div>
                <label htmlFor="nl-ms-title" className="st-field-label">
                  First Milestone (optional)
                </label>
                <input
                  id="nl-ms-title"
                  type="text"
                  value={nlFirstMilestone}
                  onChange={(e) => setNlFirstMilestone(e.target.value)}
                  placeholder="e.g. Draft initial outline or make decision call"
                  className="st-input"
                />
              </div>
              <div>
                <label htmlFor="nl-ms-date" className="st-field-label">
                  Milestone Date
                </label>
                <input
                  id="nl-ms-date"
                  type="date"
                  value={nlFirstMilestoneDate}
                  onChange={(e) => setNlFirstMilestoneDate(e.target.value)}
                  className="st-input st-mono"
                />
              </div>
            </div>

            <div>
              <label htmlFor="nl-next-step" className="st-field-label">
                Next Step
              </label>
              <input
                id="nl-next-step"
                type="text"
                value={nlNextStep}
                onChange={(e) => setNlNextStep(e.target.value)}
                placeholder="Smallest concrete action..."
                className="st-input"
              />
            </div>

            <div className="st-modal-footer">
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="st-btn st-btn-ghost"
              >
                Cancel
              </button>
              <button type="submit" className="st-btn st-btn-primary">
                Create {KIND_META[nlKind].label}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
