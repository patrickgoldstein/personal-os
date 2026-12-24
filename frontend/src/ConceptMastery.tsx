import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, ConfirmDeleteButton, utcToday } from './academicShared';
import ConceptMap from './ConceptMap';
import type {
  ConceptEdge,
  ConceptNode,
  DojoGate,
  DrillTier,
  Module,
  Named,
  Scaffolding,
} from './academicShared';

type ConceptMasteryProps = {
  courseId: number;
  modules: Named[];
  revision: number;
  focusConcept?: { seq: number; conceptId: number } | null;
  onChanged: () => void;
  onJumpToGuide?: (moduleId: number, sectionId: number) => void;
  onLaunchTargetedDrill: (moduleId: number, conceptId: number) => void;
};

type StatusFilter = 'all' | 'attention' | 'due' | 'in_progress' | 'mastered';
type SortMode = 'urgent' | 'weakest' | 'due' | 'prereq';
type ViewMode = 'list' | 'map';

const STATUS_FILTERS: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'attention', label: 'Needs Attention' },
  { id: 'due', label: 'Due' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'mastered', label: 'Mastered' },
];

function matchesSearch(node: ConceptNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    node.title.toLowerCase().includes(q) ||
    (node.description || '').toLowerCase().includes(q) ||
    (node.module_name || '').toLowerCase().includes(q)
  );
}

function matchesStatusFilter(node: ConceptNode, filter: StatusFilter): boolean {
  switch (filter) {
    case 'attention':
      return node.decay_flag || node.fluency_followup;
    case 'due':
      return node.is_due;
    case 'in_progress':
      return node.mastery_score < 4;
    case 'mastered':
      return node.mastery_score >= 4;
    default:
      return true;
  }
}

function primaryStatusPill(node: ConceptNode): { label: string; className: string } {
  if (node.decay_flag) return { label: 'Decayed', className: 'danger-pill' };
  if (node.is_due) return { label: 'Due', className: 'caution' };
  if (node.mastery_score >= 4) return { label: 'Mastered', className: 'good' };
  if (node.fluency_followup) return { label: 'Fluency', className: 'caution' };
  return { label: 'Learning', className: 'neutral' };
}

function calibrationLabel(node: ConceptNode): string {
  if (node.calibration_bias >= 0.25) return 'Overconfident';
  if (node.calibration_bias <= -0.25) return 'Underconfident';
  return 'Well calibrated';
}

function formatDueRelative(nextReview: string | null): string {
  if (!nextReview) return 'Unseen';
  const datePart = nextReview.slice(0, 10);
  const today = utcToday();
  const targetMs = Date.parse(`${datePart}T00:00:00Z`);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(targetMs) || Number.isNaN(todayMs)) {
    return `Due ${datePart}`;
  }
  const diffDays = Math.round((targetMs - todayMs) / 86_400_000);
  if (diffDays < 0) return `Overdue ${Math.abs(diffDays)}d`;
  if (diffDays === 0) return 'Due today';
  if (diffDays === 1) return 'Due tomorrow';
  return `Due in ${diffDays}d`;
}

function formatRowTelemetry(node: ConceptNode): string {
  if (!node.last_review && !node.next_review && node.reps === 0) {
    return 'Unseen';
  }
  const parts: string[] = [formatDueRelative(node.next_review)];
  if (node.last_review || node.reps > 0) {
    parts.push(`${Math.round(node.retrievability * 100)}% retention`);
    parts.push(calibrationLabel(node));
  }
  return parts.join(' · ');
}

function formatTelemetryTooltip(node: ConceptNode): string {
  const nextText = node.next_review ? node.next_review.slice(0, 10) : 'Unseen';
  const rText = `R=${Math.round(node.retrievability * 100)}%`;
  const biasSign = node.calibration_bias >= 0 ? '+' : '';
  const biasText = `Bias ${biasSign}${node.calibration_bias.toFixed(2)}`;
  const stabilityText = node.stability > 0 ? `Stability ${node.stability.toFixed(1)}d` : 'Stability —';
  return `Next review: ${nextText} · ${rText} · ${biasText} · ${stabilityText}`;
}

function computeTopologicalRanks(concepts: ConceptNode[]): Record<number, number> {
  const byId = new Map<number, ConceptNode>(concepts.map((c) => [c.id, c]));
  const inDegree = new Map<number, number>();
  const dependentsMap = new Map<number, number[]>();

  for (const node of concepts) {
    inDegree.set(node.id, 0);
    dependentsMap.set(node.id, []);
  }

  for (const node of concepts) {
    const validPrereqs = node.prerequisites.filter((pid) => byId.has(pid));
    inDegree.set(node.id, validPrereqs.length);
    for (const pid of validPrereqs) {
      dependentsMap.get(pid)?.push(node.id);
    }
  }

  const compareTie = (aId: number, bId: number) => {
    const a = byId.get(aId)!;
    const b = byId.get(bId)!;
    return (a.module_id ?? 0) - (b.module_id ?? 0) || a.id - b.id;
  };

  const ready: number[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) ready.push(id);
  }
  ready.sort(compareTie);

  const order: number[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    order.push(current);
    for (const depId of dependentsMap.get(current) || []) {
      const nextDeg = (inDegree.get(depId) ?? 1) - 1;
      inDegree.set(depId, nextDeg);
      if (nextDeg === 0) {
        ready.push(depId);
        ready.sort(compareTie);
      }
    }
  }

  if (order.length < concepts.length) {
    const seen = new Set(order);
    const remaining = concepts
      .map((c) => c.id)
      .filter((id) => !seen.has(id))
      .sort(compareTie);
    order.push(...remaining);
  }

  const ranks: Record<number, number> = {};
  order.forEach((id, idx) => {
    ranks[id] = idx;
  });
  return ranks;
}

export function DojoGateCard({
  gate,
  moduleName,
  onClear,
}: {
  gate: DojoGate;
  moduleName?: string;
  onClear?: () => void;
}) {
  const pillClass =
    gate.gate_status === 'dojo_verified'
      ? 'good'
      : gate.gate_status === 'artifacts_ready'
        ? 'warn'
        : 'neutral';
  const label =
    gate.gate_status === 'dojo_verified'
      ? 'Dojo Verified'
      : gate.gate_status === 'artifacts_ready'
        ? 'Ready'
        : 'Draft';

  return (
    <div className="dojo-gate-card">
      <div className="dojo-gate-card-head">
        <div className="question-meta">
          <span className={`pill ${pillClass}`}>{label}</span>
          {moduleName && <strong>{moduleName}</strong>}
        </div>
        {onClear && (
          <button type="button" className="reader-quiet" onClick={onClear}>
            All modules
          </button>
        )}
      </div>
      <ul className="gate-checklist">
        <li className={gate.checks.all_concepts_mastered ? 'check-pass' : 'check-pending'}>
          {gate.checks.all_concepts_mastered ? '✓' : '○'} Concepts at mastery ≥ 4 (
          {gate.concepts_at_mastery_4}/{gate.concepts_total})
        </li>
        <li className={gate.checks.zero_open_p0 ? 'check-pass' : 'check-pending'}>
          {gate.checks.zero_open_p0 ? '✓' : '○'} Zero open P0 Error Bank entries ({gate.open_p0_count}{' '}
          open)
        </li>
        <li className={gate.checks.zero_decay_flags ? 'check-pass' : 'check-pending'}>
          {gate.checks.zero_decay_flags ? '✓' : '○'} Zero active decay flags ({gate.decayed_count})
        </li>
        <li className={gate.checks.stripped_drill_passed ? 'check-pass' : 'check-pending'}>
          {gate.checks.stripped_drill_passed ? '✓' : '○'} ≥ 1 zero-hint stripped cold-start drill
          passed ({gate.stripped_passed_count})
        </li>
      </ul>
    </div>
  );
}

export default function ConceptMastery({
  courseId,
  modules,
  revision,
  focusConcept,
  onChanged,
  onJumpToGuide,
  onLaunchTargetedDrill,
}: ConceptMasteryProps) {
  const [concepts, setConcepts] = useState<ConceptNode[]>([]);
  const [edges, setEdges] = useState<ConceptEdge[]>([]);
  const [gates, setGates] = useState<Record<number, DojoGate>>({});
  const [sectionsByModule, setSectionsByModule] = useState<Record<number, Named[]>>({});
  const [loadingSectionsModId, setLoadingSectionsModId] = useState<number | null>(null);

  // Filters, search, sort & navigation state
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [moduleFilter, setModuleFilter] = useState<number>(0);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('urgent');
  const [expandedIds, setExpandedIds] = useState<number[]>([]);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const [pendingScrollId, setPendingScrollId] = useState<number | null>(null);
  const [manageOpen, setManageOpen] = useState(false);

  // Inline concept editing state
  const [editingConceptId, setEditingConceptId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editModuleId, setEditModuleId] = useState<number>(0);
  const [editGuideSectionId, setEditGuideSectionId] = useState<number>(0);

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Add concept form
  const [conceptTitle, setConceptTitle] = useState('');
  const [conceptModuleId, setConceptModuleId] = useState<number>(0);
  const [conceptDescription, setConceptDescription] = useState('');

  // Add edge form
  const [prereqId, setPrereqId] = useState<number>(0);
  const [dependentId, setDependentId] = useState<number>(0);

  // Add tiered/stripped drill form
  const [drillModuleId, setDrillModuleId] = useState<number>(0);
  const [drillConceptId, setDrillConceptId] = useState<number>(0);
  const [drillLabel, setDrillLabel] = useState('');
  const [drillGroup, setDrillGroup] = useState('');
  const [drillTier, setDrillTier] = useState<DrillTier>('apply');
  const [drillScaffolding, setDrillScaffolding] = useState<Scaffolding>('stripped');
  const [drillStatement, setDrillStatement] = useState('');
  const [drillSolution, setDrillSolution] = useState('');
  const [drillAnswerType, setDrillAnswerType] = useState('');
  const [drillExpected, setDrillExpected] = useState('');

  // Import YAML/JSON graph
  const [importText, setImportText] = useState('');

  const rowRefs = useRef<Record<number, HTMLElement | null>>({});
  const highlightTimerRef = useRef<number | null>(null);
  const handledFocusSeqRef = useRef<number>(0);

  const loadAll = async () => {
    if (!courseId) return;
    setLoading(true);
    setError('');
    try {
      const [cList, eList] = await Promise.all([
        api<ConceptNode[]>(`/courses/${courseId}/concepts`),
        api<ConceptEdge[]>(`/courses/${courseId}/concept-edges`),
      ]);
      setConcepts(cList);
      setEdges(eList);
      const gateEntries = await Promise.all(
        modules.map(async (m) => [m.id, await api<DojoGate>(`/modules/${m.id}/dojo-gate`)] as const),
      );
      setGates(Object.fromEntries(gateEntries));
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const ensureModuleSections = async (modId: number): Promise<Named[]> => {
    if (!modId) return [];
    if (sectionsByModule[modId]) return sectionsByModule[modId];
    setLoadingSectionsModId(modId);
    try {
      const detail = await api<Module>(`/modules/${modId}`);
      const list: Named[] = (detail.sections || []).map((s) => ({ id: s.id, name: s.name }));
      setSectionsByModule((prev) => ({ ...prev, [modId]: list }));
      return list;
    } catch (err) {
      setError(String(err));
      return [];
    } finally {
      setLoadingSectionsModId((curr) => (curr === modId ? null : curr));
    }
  };

  useEffect(() => {
    if (modules.length && !drillModuleId) {
      setDrillModuleId(modules[0].id);
      setConceptModuleId(modules[0].id);
    }
  }, [modules]);

  useEffect(() => {
    setSectionsByModule({});
    void loadAll();
  }, [courseId, modules.length, revision]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const conceptById = useMemo(
    () => Object.fromEntries(concepts.map((c) => [c.id, c])),
    [concepts],
  );
  const topoRanks = useMemo(() => computeTopologicalRanks(concepts), [concepts]);

  const moduleScopedConcepts = useMemo(
    () => concepts.filter((c) => moduleFilter === 0 || c.module_id === moduleFilter),
    [concepts, moduleFilter],
  );

  const pulseStats = useMemo(() => {
    let decayed = 0;
    let due = 0;
    let mastered = 0;
    for (const node of moduleScopedConcepts) {
      if (node.decay_flag) decayed += 1;
      if (node.is_due) due += 1;
      if (node.mastery_score >= 4) mastered += 1;
    }
    return {
      total: moduleScopedConcepts.length,
      decayed,
      due,
      mastered,
    };
  }, [moduleScopedConcepts]);

  const visibleConcepts = useMemo(() => {
    const filtered = moduleScopedConcepts.filter(
      (node) => matchesStatusFilter(node, statusFilter) && matchesSearch(node, searchQuery),
    );
    const list = [...filtered];
    list.sort((a, b) => {
      if (sortMode === 'prereq') {
        return (topoRanks[a.id] ?? 0) - (topoRanks[b.id] ?? 0);
      }
      if (sortMode === 'weakest') {
        return (
          a.mastery_score - b.mastery_score ||
          Number(b.decay_flag) - Number(a.decay_flag) ||
          Number(b.is_due) - Number(a.is_due) ||
          a.title.localeCompare(b.title)
        );
      }
      if (sortMode === 'due') {
        const aKey = a.next_review ? a.next_review : '9999-99-99';
        const bKey = b.next_review ? b.next_review : '9999-99-99';
        return (
          Number(b.is_due) - Number(a.is_due) ||
          aKey.localeCompare(bKey) ||
          a.mastery_score - b.mastery_score ||
          a.title.localeCompare(b.title)
        );
      }
      // Urgent first: decayed -> due -> weakest mastery -> fluency -> title
      return (
        Number(b.decay_flag) - Number(a.decay_flag) ||
        Number(b.is_due) - Number(a.is_due) ||
        a.mastery_score - b.mastery_score ||
        Number(b.fluency_followup) - Number(a.fluency_followup) ||
        a.title.localeCompare(b.title)
      );
    });
    return list;
  }, [moduleScopedConcepts, statusFilter, searchQuery, sortMode, topoRanks]);

  useEffect(() => {
    if (pendingScrollId === null || viewMode !== 'list') return;
    const el = rowRefs.current[pendingScrollId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setPendingScrollId(null);
    }
  }, [pendingScrollId, visibleConcepts, viewMode]);

  function toggleExpanded(conceptId: number) {
    setExpandedIds((prev) => {
      if (prev.includes(conceptId)) {
        if (editingConceptId === conceptId) {
          setEditingConceptId(null);
        }
        return prev.filter((id) => id !== conceptId);
      }
      return [...prev, conceptId];
    });
  }

  function jumpToConcept(targetId: number) {
    const target = conceptById[targetId];
    if (!target) return;
    setViewMode('list');
    if (searchQuery.trim() && !matchesSearch(target, searchQuery)) {
      setSearchQuery('');
    }
    if (statusFilter !== 'all' && !matchesStatusFilter(target, statusFilter)) {
      setStatusFilter('all');
    }
    if (moduleFilter !== 0 && target.module_id !== moduleFilter) {
      setModuleFilter(0);
    }
    setExpandedIds((prev) => (prev.includes(targetId) ? prev : [...prev, targetId]));
    setHighlightedId(targetId);
    setPendingScrollId(targetId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedId((curr) => (curr === targetId ? null : curr));
    }, 3600);
  }

  useEffect(() => {
    if (!focusConcept || focusConcept.seq === handledFocusSeqRef.current) return;
    if (!conceptById[focusConcept.conceptId]) return;
    handledFocusSeqRef.current = focusConcept.seq;
    jumpToConcept(focusConcept.conceptId);
  }, [focusConcept, conceptById]);

  async function startEdit(node: ConceptNode) {
    setEditingConceptId(node.id);
    setEditTitle(node.title);
    setEditDescription(node.description || '');
    const modId = node.module_id || 0;
    setEditModuleId(modId);
    setEditGuideSectionId(node.guide_section_id || 0);
    setError('');
    setNotice('');
    if (modId) {
      await ensureModuleSections(modId);
    }
  }

  function cancelEdit() {
    setEditingConceptId(null);
  }

  async function handleEditModuleChange(nextModId: number) {
    setEditModuleId(nextModId);
    if (!nextModId) {
      setEditGuideSectionId(0);
      return;
    }
    const sections = await ensureModuleSections(nextModId);
    if (!sections.some((s) => s.id === editGuideSectionId)) {
      setEditGuideSectionId(0);
    }
  }

  async function saveEdit(e: React.FormEvent, conceptId: number) {
    e.preventDefault();
    if (!editTitle.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/concepts/${conceptId}`, 'PATCH', {
        title: editTitle.trim(),
        description: editDescription.trim(),
        module_id: editModuleId || null,
        guide_section_id: editModuleId && editGuideSectionId ? editGuideSectionId : null,
      });
      setEditingConceptId(null);
      setNotice('Concept updated.');
      await loadAll();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteConcept(conceptId: number) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/concepts/${conceptId}`, 'DELETE');
      setEditingConceptId((curr) => (curr === conceptId ? null : curr));
      setExpandedIds((prev) => prev.filter((id) => id !== conceptId));
      setNotice('Concept deleted.');
      await loadAll();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function addConcept(e: React.FormEvent) {
    e.preventDefault();
    if (!conceptTitle.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/courses/${courseId}/concepts`, 'POST', {
        title: conceptTitle.trim(),
        description: conceptDescription.trim(),
        module_id: conceptModuleId || null,
      });
      setConceptTitle('');
      setConceptDescription('');
      setNotice('Concept node added.');
      await loadAll();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function addEdge(e: React.FormEvent) {
    e.preventDefault();
    if (!prereqId || !dependentId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/courses/${courseId}/concept-edges`, 'POST', {
        prerequisite_concept_id: prereqId,
        dependent_concept_id: dependentId,
      });
      setNotice('Prerequisite edge added.');
      await loadAll();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeEdge(edgeId: number) {
    setBusy(true);
    setError('');
    try {
      await api(`/courses/${courseId}/concept-edges/${edgeId}`, 'DELETE');
      setNotice('Prerequisite edge removed.');
      await loadAll();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function addDrill(e: React.FormEvent) {
    e.preventDefault();
    if (!drillModuleId || !drillLabel.trim() || !drillStatement.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const selectedConcept = concepts.find((c) => c.id === drillConceptId);
      const groupName = drillGroup.trim() || selectedConcept?.title || 'General';
      await api(`/modules/${drillModuleId}/drills`, 'POST', {
        label: drillLabel.trim(),
        group_name: groupName,
        statement: drillStatement.trim(),
        solution: drillSolution.trim(),
        drill_tier: drillTier,
        scaffolding: drillScaffolding,
        answer_type: drillAnswerType,
        expected_answer: drillExpected.trim(),
        concept_id: drillConceptId || null,
      });
      setDrillLabel('');
      setDrillStatement('');
      setDrillSolution('');
      setDrillExpected('');
      setNotice('Sparring drill added (strictly excluded from Original HW/Quiz Bank).');
      await loadAll();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function importGraph(e: React.FormEvent) {
    e.preventDefault();
    if (!importText.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api<{ created_concepts: number; created_edges: number }>(
        `/courses/${courseId}/concepts/import`,
        'POST',
        {
          content: importText,
          default_module_id: conceptModuleId || null,
        },
      );
      setImportText('');
      setNotice(`Imported ${res.created_concepts} concept(s) and ${res.created_edges} edge(s).`);
      await loadAll();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  const activeModule = moduleFilter ? modules.find((m) => m.id === moduleFilter) : null;
  const hasActiveFilters =
    moduleFilter !== 0 || statusFilter !== 'all' || searchQuery.trim().length > 0;

  return (
    <section className="panel concept-mastery-panel" aria-label="Concept Mastery and Prerequisites">
      <div className="panel-head-row concept-header-row">
        <div>
          <span className="eyebrow">CONCEPT GRAPH · FSRS MASTERY</span>
          <h2>Concept Mastery & Prerequisites</h2>
          <p className="muted concept-subtitle">
            Track mastery across concepts, jump through prerequisite chains, and see what each
            module needs for Dojo verification. Mastery reaches 4/5 once you pass a zero-hint
            cold-start drill.
          </p>
        </div>
        <button
          type="button"
          className={manageOpen ? 'choice selected-choice' : 'secondary'}
          aria-expanded={manageOpen}
          aria-controls="concept-manage-drawer"
          onClick={() => setManageOpen((open) => !open)}
        >
          {manageOpen ? 'Close Manage' : '+ Manage'}
        </button>
      </div>

      <p className="concept-pulse" aria-live="polite">
        <span>
          <strong>{pulseStats.total}</strong> concept{pulseStats.total === 1 ? '' : 's'}
        </span>
        <span className="concept-pulse-sep" aria-hidden="true">
          ·
        </span>
        <span className={pulseStats.decayed > 0 ? 'pulse-danger' : ''}>
          <strong>{pulseStats.decayed}</strong> decayed
        </span>
        <span className="concept-pulse-sep" aria-hidden="true">
          ·
        </span>
        <span className={pulseStats.due > 0 ? 'pulse-caution' : ''}>
          <strong>{pulseStats.due}</strong> due
        </span>
        <span className="concept-pulse-sep" aria-hidden="true">
          ·
        </span>
        <span className={pulseStats.mastered > 0 ? 'pulse-good' : ''}>
          <strong>{pulseStats.mastered}</strong> mastered
        </span>
      </p>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="pill good concept-notice">
          {notice}
        </p>
      )}

      {manageOpen && (
        <div
          id="concept-manage-drawer"
          className="concept-manage-drawer"
          aria-label="Manage concepts and drills"
        >
          <details className="management">
            <summary>Add concept node & prerequisite edges</summary>
            <form onSubmit={addConcept} className="inline-form-grid">
              <label>
                Concept title
                <input
                  required
                  placeholder="e.g., Residue Theorem"
                  value={conceptTitle}
                  onChange={(e) => setConceptTitle(e.target.value)}
                />
              </label>
              <label>
                Module
                <select
                  value={conceptModuleId}
                  onChange={(e) => setConceptModuleId(Number(e.target.value))}
                >
                  <option value={0}>Course-wide</option>
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="full-span">
                Description (optional)
                <input
                  placeholder="Key conditions, formulas, or scope"
                  value={conceptDescription}
                  onChange={(e) => setConceptDescription(e.target.value)}
                />
              </label>
              <button disabled={busy || !conceptTitle.trim()}>Add concept</button>
            </form>

            {concepts.length >= 2 && (
              <form onSubmit={addEdge} className="inline-form-grid">
                <label>
                  Prerequisite concept
                  <select value={prereqId} onChange={(e) => setPrereqId(Number(e.target.value))}>
                    <option value={0}>Choose prerequisite…</option>
                    {concepts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Dependent concept
                  <select
                    value={dependentId}
                    onChange={(e) => setDependentId(Number(e.target.value))}
                  >
                    <option value={0}>Choose dependent…</option>
                    {concepts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </label>
                <button disabled={busy || !prereqId || !dependentId}>Add prerequisite edge</button>
              </form>
            )}

            {edges.length > 0 && (
              <ul className="edge-list">
                {edges.map((edge) => (
                  <li key={edge.id}>
                    <span>
                      {edge.prerequisite_title} → {edge.dependent_title}
                    </span>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void removeEdge(edge.id)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </details>

          <details className="management">
            <summary>Add tiered / stripped Cold-Start Sparring drill (offline)</summary>
            <form onSubmit={addDrill} className="inline-form-grid">
              <label>
                Module
                <select
                  value={drillModuleId}
                  onChange={(e) => setDrillModuleId(Number(e.target.value))}
                >
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Linked concept
                <select
                  value={drillConceptId}
                  onChange={(e) => setDrillConceptId(Number(e.target.value))}
                >
                  <option value={0}>Auto-sync from group name</option>
                  {concepts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Drill label
                <input
                  required
                  placeholder="e.g., Cold-Start Drill 1"
                  value={drillLabel}
                  onChange={(e) => setDrillLabel(e.target.value)}
                />
              </label>
              <label>
                Concept / group name
                <input
                  placeholder="e.g., Eigenvalues"
                  value={drillGroup}
                  onChange={(e) => setDrillGroup(e.target.value)}
                />
              </label>
              <label>
                Tier
                <select
                  value={drillTier}
                  onChange={(e) => setDrillTier(e.target.value as DrillTier)}
                >
                  <option value="recall">Recall</option>
                  <option value="apply">Apply</option>
                  <option value="derive">Derive</option>
                  <option value="debug">Debug</option>
                </select>
              </label>
              <label>
                Scaffolding
                <select
                  value={drillScaffolding}
                  onChange={(e) => setDrillScaffolding(e.target.value as Scaffolding)}
                >
                  <option value="stripped">Stripped (cold-start, no method cues)</option>
                  <option value="standard">Standard</option>
                </select>
              </label>
              <label>
                Deterministic check format (optional)
                <select
                  value={drillAnswerType}
                  onChange={(e) => setDrillAnswerType(e.target.value)}
                >
                  <option value="">None (self-assessed)</option>
                  <option value="Exact">Exact arithmetic / fraction</option>
                  <option value="Numeric">Numeric (real)</option>
                  <option value="Expression">Symbolic expression (SymPy)</option>
                  <option value="Complex">Complex number</option>
                  <option value="Vector">Vector</option>
                  <option value="Matrix">Matrix</option>
                </select>
              </label>
              <label>
                Expected answer (optional)
                <input
                  placeholder="e.g., 2*x + 1 or 3/4"
                  value={drillExpected}
                  onChange={(e) => setDrillExpected(e.target.value)}
                />
              </label>
              <label className="full-span">
                Problem statement
                <textarea
                  required
                  rows={3}
                  placeholder="Write the cold-start prompt without method hints…"
                  value={drillStatement}
                  onChange={(e) => setDrillStatement(e.target.value)}
                />
              </label>
              <label className="full-span">
                Worked solution / rubric (optional)
                <textarea
                  rows={2}
                  value={drillSolution}
                  onChange={(e) => setDrillSolution(e.target.value)}
                />
              </label>
              <button
                disabled={busy || !drillModuleId || !drillLabel.trim() || !drillStatement.trim()}
              >
                Add sparring drill
              </button>
            </form>
          </details>

          <details className="management">
            <summary>Import concept graph (YAML or JSON)</summary>
            <form onSubmit={importGraph} className="inline-form-grid">
              <label className="full-span">
                Paste <code>concept-graph.yaml</code> or JSON
                <textarea
                  rows={5}
                  placeholder={`concepts:\n  - id: linear-algebra.basis\n    title: Basis and Dimension\n    prerequisites: []`}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                />
              </label>
              <button disabled={busy || !importText.trim()}>Import concept graph</button>
            </form>
          </details>
        </div>
      )}

      {modules.length > 0 && (
        moduleFilter === 0 ? (
          <div className="dojo-gate-strip" role="region" aria-label="Module Dojo Gate overview">
            {modules.map((m) => {
              const gate = gates[m.id];
              if (!gate) return null;
              const chipStatusClass =
                gate.gate_status === 'dojo_verified'
                  ? 'good'
                  : gate.gate_status === 'artifacts_ready'
                    ? 'caution'
                    : 'neutral';
              const chipLabel =
                gate.gate_status === 'dojo_verified'
                  ? 'Dojo Verified'
                  : gate.gate_status === 'artifacts_ready'
                    ? 'Ready'
                    : 'Draft';
              return (
                <button
                  key={m.id}
                  type="button"
                  className="dojo-gate-chip"
                  onClick={() => setModuleFilter(m.id)}
                  title={`Filter to ${m.name} and inspect Dojo Gate checklist`}
                >
                  <span className="dojo-gate-chip-name">{m.name}</span>
                  <span className={`pill ${chipStatusClass}`}>{chipLabel}</span>
                  <span className="dojo-gate-chip-progress">
                    {gate.concepts_at_mastery_4}/{gate.concepts_total}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          gates[moduleFilter] && (
            <div className="dojo-gate-single">
              <DojoGateCard
                gate={gates[moduleFilter]}
                moduleName={activeModule?.name}
                onClear={() => setModuleFilter(0)}
              />
            </div>
          )
        )
      )}

      <div className="concept-toolbar" role="region" aria-label="Concept filters">
        <div className="concept-toolbar-top">
          <input
            type="search"
            className="concept-search-input"
            aria-label="Search concepts"
            placeholder="Search concepts, descriptions, or modules…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <div className="concept-toolbar-selects">
            <label className="concept-select-label">
              <span className="sr-only">Filter by module</span>
              <select
                aria-label="Filter by module"
                value={moduleFilter}
                onChange={(e) => setModuleFilter(Number(e.target.value))}
              >
                <option value={0}>All modules</option>
                {modules.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            {viewMode === 'list' && (
              <label className="concept-select-label">
                <span className="sr-only">Sort concepts</span>
                <select
                  aria-label="Sort concepts"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                >
                  <option value="urgent">Sort: Urgent first</option>
                  <option value="weakest">Sort: Weakest mastery</option>
                  <option value="due">Sort: Due soonest</option>
                  <option value="prereq">Sort: Prerequisite order</option>
                </select>
              </label>
            )}
            <div
              className="dojo-inline-toggle concept-view-toggle"
              role="group"
              aria-label="Concept view mode"
            >
              <button
                type="button"
                className={`choice ${viewMode === 'list' ? 'selected-choice' : ''}`}
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
              >
                List
              </button>
              <button
                type="button"
                className={`choice ${viewMode === 'map' ? 'selected-choice' : ''}`}
                aria-pressed={viewMode === 'map'}
                onClick={() => setViewMode('map')}
              >
                Map
              </button>
            </div>
          </div>
        </div>

        <div className="concept-status-pills" role="group" aria-label="Filter concepts by status">
          {STATUS_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={statusFilter === item.id}
              className={`choice ${statusFilter === item.id ? 'selected-choice' : ''}`}
              onClick={() => setStatusFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <p className="muted">Loading concept graph…</p>
      ) : !concepts.length ? (
        <p className="muted">
          No concepts yet. Click <strong>+ Manage</strong> to add concepts or import a concept
          graph, or add module questions to sync automatically.
        </p>
      ) : !visibleConcepts.length ? (
        <div className="concept-empty-filter">
          <p className="muted">No concepts match your current search or filters.</p>
          {hasActiveFilters && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setSearchQuery('');
                setStatusFilter('all');
                setModuleFilter(0);
              }}
            >
              Reset filters
            </button>
          )}
        </div>
      ) : viewMode === 'map' ? (
        <ConceptMap
          concepts={visibleConcepts}
          allConceptsById={conceptById}
          edges={edges}
          onInspectInList={jumpToConcept}
          onLaunchTargetedDrill={onLaunchTargetedDrill}
          onJumpToGuide={onJumpToGuide}
        />
      ) : (
        <div className="concept-list" role="list" aria-label="Concepts">
          {visibleConcepts.map((node) => {
            const isExpanded = expandedIds.includes(node.id);
            const isHighlighted = highlightedId === node.id;
            const isEditing = editingConceptId === node.id;
            const pill = primaryStatusPill(node);
            const incomingEdges = edges.filter((edge) => edge.dependent_concept_id === node.id);
            const editSections = editModuleId ? sectionsByModule[editModuleId] || [] : [];
            const guideTargetModuleId = node.guide_section_module_id || node.module_id;

            return (
              <article
                key={node.id}
                role="listitem"
                data-concept-id={node.id}
                ref={(el) => {
                  rowRefs.current[node.id] = el;
                }}
                className={`concept-item${node.decay_flag ? ' is-decayed' : ''}${
                  isExpanded ? ' is-expanded' : ''
                }${isHighlighted ? ' is-highlighted' : ''}`}
              >
                <div className="concept-row-summary">
                  <div className="concept-row-main">
                    <button
                      type="button"
                      className="concept-title-trigger"
                      aria-expanded={isExpanded}
                      aria-controls={`concept-inspector-${node.id}`}
                      onClick={() => toggleExpanded(node.id)}
                    >
                      <span className="concept-row-title">{node.title}</span>
                    </button>
                    <div className="concept-row-tags">
                      {moduleFilter === 0 && node.module_name && (
                        <span className="concept-module-tag">{node.module_name}</span>
                      )}
                      <span className={`pill ${pill.className}`}>{pill.label}</span>
                    </div>
                  </div>

                  <div className="concept-row-metrics" title={formatTelemetryTooltip(node)}>
                    <div className="concept-mastery-meter">
                      <progress
                        aria-label={`${node.title} mastery`}
                        value={node.mastery_score}
                        max={5}
                      />
                      <span className="concept-mastery-score">
                        {node.mastery_score.toFixed(1)} / 5
                      </span>
                    </div>
                    <span className="concept-telemetry">{formatRowTelemetry(node)}</span>
                  </div>

                  <div className="concept-row-actions">
                    {node.module_id && node.question_count > 0 && (
                      <button
                        type="button"
                        className="secondary concept-drill-btn"
                        aria-label={`Drill ${node.title}`}
                        title={`Practice ${node.question_count} item${node.question_count === 1 ? '' : 's'}`}
                        onClick={() => onLaunchTargetedDrill(node.module_id!, node.id)}
                      >
                        Drill →
                      </button>
                    )}
                    <button
                      type="button"
                      className="reader-quiet concept-expand-btn"
                      aria-expanded={isExpanded}
                      aria-controls={`concept-inspector-${node.id}`}
                      onClick={() => toggleExpanded(node.id)}
                    >
                      {isExpanded ? 'Hide ▴' : 'Details ▾'}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div
                    id={`concept-inspector-${node.id}`}
                    className="concept-inspector"
                    aria-label={`${node.title} details`}
                  >
                    {node.description ? (
                      <p className="concept-description">{node.description}</p>
                    ) : (
                      <p className="muted concept-description">No description yet.</p>
                    )}

                    <dl className="concept-stats-grid">
                      <div>
                        <dt>Next review</dt>
                        <dd>{node.next_review ? node.next_review.slice(0, 10) : 'Unseen'}</dd>
                      </div>
                      <div>
                        <dt>Stability</dt>
                        <dd>{node.stability > 0 ? `${node.stability.toFixed(1)}d` : '—'}</dd>
                      </div>
                      <div>
                        <dt>Retention</dt>
                        <dd>
                          {node.last_review || node.reps > 0
                            ? `${Math.round(node.retrievability * 100)}% (R=${node.retrievability.toFixed(2)})`
                            : 'Unseen'}
                        </dd>
                      </div>
                      <div>
                        <dt>Calibration</dt>
                        <dd>
                          {node.reps > 0 || node.calibration_bias !== 0
                            ? `${calibrationLabel(node)} (Bias ${node.calibration_bias >= 0 ? '+' : ''}${node.calibration_bias.toFixed(2)})`
                            : 'No attempts yet'}
                        </dd>
                      </div>
                      <div>
                        <dt>Cold-start drill</dt>
                        <dd>
                          {node.stripped_passed
                            ? 'Passed ✓'
                            : 'Not passed yet (caps mastery at 3/5)'}
                        </dd>
                      </div>
                      <div>
                        <dt>Linked drills</dt>
                        <dd>
                          {node.question_count} item{node.question_count === 1 ? '' : 's'}
                          {node.open_error_count > 0
                            ? ` · ${node.open_error_count} open error${node.open_error_count === 1 ? '' : 's'}`
                            : ''}
                        </dd>
                      </div>
                    </dl>

                    {node.last_implicit_refresh && (
                      <p className="concept-implicit-note" role="note">
                        <span className="pill good">Implicit credit</span>{' '}
                        <span>
                          Implicitly refreshed via downstream mastery on{' '}
                          <strong>{node.last_implicit_refresh.slice(0, 10)}</strong>
                          {(node.implicit_credit_count || 0) > 1
                            ? ` (${node.implicit_credit_count}× total)`
                            : ''}
                          .
                        </span>
                      </p>
                    )}

                    <div className="concept-graph-links">
                      {node.prerequisites.length > 0 && (
                        <div className="concept-link-group">
                          <span className="concept-link-label">Prerequisites (builds on):</span>
                          <div className="concept-link-pills">
                            {node.prerequisites.map((pid) => {
                              const pNode = conceptById[pid];
                              return (
                                <button
                                  key={pid}
                                  type="button"
                                  className={`concept-link-pill${pNode?.decay_flag ? ' is-decayed' : ''}`}
                                  onClick={() => jumpToConcept(pid)}
                                >
                                  <span>{pNode?.title || `#${pid}`}</span>
                                  {pNode && (
                                    <small>{pNode.mastery_score.toFixed(1)}/5</small>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {node.dependents.length > 0 && (
                        <div className="concept-link-group">
                          <span className="concept-link-label">Unlocks (dependents):</span>
                          <div className="concept-link-pills">
                            {node.dependents.map((did) => {
                              const dNode = conceptById[did];
                              return (
                                <button
                                  key={did}
                                  type="button"
                                  className={`concept-link-pill${dNode?.decay_flag ? ' is-decayed' : ''}`}
                                  onClick={() => jumpToConcept(did)}
                                >
                                  <span>{dNode?.title || `#${did}`}</span>
                                  {dNode && (
                                    <small>{dNode.mastery_score.toFixed(1)}/5</small>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {node.prerequisites.length === 0 && node.dependents.length === 0 && (
                        <p className="muted concept-no-links">
                          No prerequisite or dependent links yet.
                        </p>
                      )}
                    </div>

                    {node.upstream_diagnosis?.weakest_prerequisite && (
                      <div className="upstream-alert" role="note">
                        <div>
                          <strong>Upstream prerequisite gap:</strong>{' '}
                          {node.upstream_diagnosis.weakest_prerequisite.title} (mastery{' '}
                          {node.upstream_diagnosis.weakest_prerequisite.mastery_score.toFixed(1)}
                          /5)
                        </div>
                        <div className="action-row">
                          <button
                            type="button"
                            className="secondary"
                            onClick={() =>
                              jumpToConcept(node.upstream_diagnosis!.weakest_prerequisite!.id)
                            }
                          >
                            Jump to prerequisite
                          </button>
                          {node.upstream_diagnosis.recommended_guide_section_id &&
                            node.upstream_diagnosis.weakest_prerequisite.module_id &&
                            onJumpToGuide && (
                              <button
                                type="button"
                                className="secondary"
                                onClick={() =>
                                  onJumpToGuide(
                                    node.upstream_diagnosis!.weakest_prerequisite!.module_id!,
                                    node.upstream_diagnosis!.recommended_guide_section_id!,
                                  )
                                }
                              >
                                Review guide →
                              </button>
                            )}
                        </div>
                      </div>
                    )}

                    <div className="concept-inspector-actions">
                      {node.guide_section_id && guideTargetModuleId && onJumpToGuide && (
                        <div className="concept-guide-link-wrap">
                          <button
                            type="button"
                            className="secondary"
                            onClick={() =>
                              onJumpToGuide(guideTargetModuleId, node.guide_section_id!)
                            }
                          >
                            Open Guide Section
                          </button>
                          {node.guide_section_name && (
                            <span className="muted concept-guide-name">
                              {node.guide_section_name}
                            </span>
                          )}
                        </div>
                      )}
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => (isEditing ? cancelEdit() : void startEdit(node))}
                      >
                        {isEditing ? 'Close edit' : 'Edit'}
                      </button>
                    </div>

                    {isEditing && (
                      <div className="concept-edit-panel" aria-label={`Edit ${node.title}`}>
                        <form
                          onSubmit={(e) => void saveEdit(e, node.id)}
                          className="inline-form-grid"
                        >
                          <label>
                            Concept title
                            <input
                              required
                              aria-label="Edit concept title"
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                            />
                          </label>
                          <label>
                            Module
                            <select
                              aria-label="Edit concept module"
                              value={editModuleId}
                              onChange={(e) =>
                                void handleEditModuleChange(Number(e.target.value))
                              }
                            >
                              <option value={0}>Course-wide</option>
                              {modules.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="full-span">
                            Linked guide section
                            <select
                              aria-label="Edit linked guide section"
                              disabled={!editModuleId || loadingSectionsModId === editModuleId}
                              value={editGuideSectionId}
                              onChange={(e) => setEditGuideSectionId(Number(e.target.value))}
                            >
                              {!editModuleId ? (
                                <option value={0}>Select a module to link a guide section</option>
                              ) : loadingSectionsModId === editModuleId ? (
                                <option value={0}>Loading module sections…</option>
                              ) : (
                                <>
                                  <option value={0}>No linked guide section</option>
                                  {editSections.map((sec) => (
                                    <option key={sec.id} value={sec.id}>
                                      {sec.name}
                                    </option>
                                  ))}
                                </>
                              )}
                            </select>
                          </label>
                          <label className="full-span">
                            Description
                            <textarea
                              rows={2}
                              aria-label="Edit concept description"
                              placeholder="Key conditions, formulas, or scope"
                              value={editDescription}
                              onChange={(e) => setEditDescription(e.target.value)}
                            />
                          </label>

                          {incomingEdges.length > 0 && (
                            <div className="full-span concept-edit-edges">
                              <span className="concept-link-label">Remove prerequisite links</span>
                              <ul className="edge-list">
                                {incomingEdges.map((edge) => (
                                  <li key={edge.id}>
                                    <span>
                                      {edge.prerequisite_title} → {edge.dependent_title}
                                    </span>
                                    <button
                                      type="button"
                                      className="secondary"
                                      aria-label={`Remove prerequisite ${edge.prerequisite_title}`}
                                      disabled={busy}
                                      onClick={() => void removeEdge(edge.id)}
                                    >
                                      Remove
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          <div className="full-span concept-edit-actions">
                            <div className="action-row">
                              <button type="submit" disabled={busy || !editTitle.trim()}>
                                Save changes
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                disabled={busy}
                                onClick={cancelEdit}
                              >
                                Cancel
                              </button>
                            </div>
                            <ConfirmDeleteButton
                              label="Delete concept"
                              confirmLabel="Confirm delete"
                              itemName={node.title}
                              disabled={busy}
                              onConfirm={() => deleteConcept(node.id)}
                            />
                          </div>
                        </form>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
