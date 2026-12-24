import React, { useEffect, useId, useMemo, useState } from 'react';
import { utcToday } from './academicShared';
import type { ConceptEdge, ConceptNode } from './academicShared';

export type ConceptMapStatus = 'mastered' | 'needs_review' | 'due' | 'learning';

export type ConceptMapProps = {
  concepts: ConceptNode[];
  allConceptsById: Record<number, ConceptNode>;
  edges: ConceptEdge[];
  onInspectInList: (conceptId: number) => void;
  onLaunchTargetedDrill: (moduleId: number, conceptId: number) => void;
  onJumpToGuide?: (moduleId: number, sectionId: number) => void;
};

type LayoutNode = {
  node: ConceptNode;
  col: number;
  row: number;
  x: number;
  y: number;
  status: ConceptMapStatus;
  statusLabel: string;
  pillClass: string;
  titleLines: string[];
};

type LayoutEdge = {
  key: string;
  fromId: number;
  toId: number;
  path: string;
  isBackEdge: boolean;
};

type ConceptMapLayout = {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  columns: number;
  width: number;
  height: number;
  prereqsOf: Map<number, number[]>;
  dependentsOf: Map<number, number[]>;
};

const NODE_W = 216;
const NODE_H = 78;
const COL_GAP = 86;
const ROW_GAP = 22;
const PAD_X = 28;
const PAD_Y = 28;

const STATUS_PALETTE: Record<
  ConceptMapStatus,
  { accent: string; border: string; fill: string; barTrack: string; text: string }
> = {
  mastered: {
    accent: '#2D7A68',
    border: '#9ACBBF',
    fill: '#F3FAF7',
    barTrack: '#DCF0EA',
    text: '#215F50',
  },
  needs_review: {
    accent: '#BF463A',
    border: '#E8ADA6',
    fill: '#FDF5F3',
    barTrack: '#F9DFDA',
    text: '#9B352B',
  },
  due: {
    accent: '#B86F20',
    border: '#E7C896',
    fill: '#FDF8EE',
    barTrack: '#F6E7CA',
    text: '#8F5415',
  },
  learning: {
    accent: '#4B49AC',
    border: '#D8D1C4',
    fill: '#FFFDF9',
    barTrack: '#EAE5DC',
    text: '#5B6170',
  },
};

export function classifyConceptStatus(node: ConceptNode): {
  status: ConceptMapStatus;
  label: string;
  pillClass: string;
} {
  if (node.decay_flag || node.open_p0_count > 0) {
    return { status: 'needs_review', label: 'Needs Review', pillClass: 'danger-pill' };
  }
  if (node.is_due) {
    return { status: 'due', label: 'Due', pillClass: 'caution' };
  }
  if (node.mastery_score >= 4) {
    return { status: 'mastered', label: 'Mastered', pillClass: 'good' };
  }
  const unseen = !node.last_review && !node.next_review && node.reps === 0;
  return {
    status: 'learning',
    label: unseen ? 'Unseen' : 'Learning',
    pillClass: 'neutral',
  };
}

function wrapConceptTitle(title: string, maxChars = 23, maxLines = 2): string[] {
  const clean = title.trim().replace(/\s+/g, ' ');
  if (!clean) return ['Untitled concept'];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  const truncateWord = (word: string, limit: number) =>
    word.length > limit ? `${word.slice(0, Math.max(1, limit - 1))}…` : word;

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (!current) {
      current = truncateWord(word, maxChars);
      continue;
    }
    if (`${current} ${word}`.length <= maxChars) {
      current = `${current} ${word}`;
      continue;
    }
    if (lines.length < maxLines - 1) {
      lines.push(current);
      current = truncateWord(word, maxChars);
    } else {
      const trimmed = current.length >= maxChars ? current.slice(0, maxChars - 1) : current;
      current = `${trimmed.replace(/\s+$/, '')}…`;
      break;
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

function formatDueRelative(nextReview: string | null): string {
  if (!nextReview) return 'not scheduled yet';
  const datePart = nextReview.slice(0, 10);
  const today = utcToday();
  const targetMs = Date.parse(`${datePart}T00:00:00Z`);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(targetMs) || Number.isNaN(todayMs)) {
    return `due ${datePart}`;
  }
  const diffDays = Math.round((targetMs - todayMs) / 86_400_000);
  if (diffDays < 0) return `overdue ${Math.abs(diffDays)}d`;
  if (diffDays === 0) return 'due today';
  if (diffDays === 1) return 'due tomorrow';
  return `due in ${diffDays}d`;
}

function formatPlainRetentionSummary(node: ConceptNode): string {
  const unseen = !node.last_review && !node.next_review && node.reps === 0;
  const retentionPct = `${Math.round(node.retrievability * 100)}% retention`;
  const parts: string[] = [];

  if (node.decay_flag) {
    parts.push('Retention decayed — review needed');
  } else if (node.open_p0_count > 0) {
    parts.push(
      `${node.open_p0_count} open P0 error${node.open_p0_count === 1 ? '' : 's'} blocking mastery`,
    );
  } else if (node.is_due) {
    parts.push(`Due for review (${formatDueRelative(node.next_review)})`);
  } else if (node.mastery_score >= 4) {
    parts.push(node.stripped_passed ? 'Mastered & cold-start verified' : 'Mastered');
  } else if (unseen) {
    parts.push('Unseen — ready for your first drill');
  } else {
    parts.push('In progress');
  }

  if (node.decay_flag && node.open_p0_count > 0) {
    parts.push(`${node.open_p0_count} open P0`);
  }

  if (!unseen) {
    parts.push(retentionPct);
    if (!node.is_due && node.next_review) {
      parts.push(formatDueRelative(node.next_review));
    }
    if (node.stability > 0) {
      parts.push(`${node.stability.toFixed(1)}d stability`);
    }
  } else if (node.stripped_passed && node.mastery_score < 4) {
    parts.push('cold-start passed');
  }

  return parts.join(' · ');
}

function buildEdgePath(
  from: LayoutNode,
  to: LayoutNode,
  allNodes: LayoutNode[],
  canvasHeight: number,
): { path: string; isBackEdge: boolean } {
  const x1 = from.x + NODE_W;
  const y1 = from.y + NODE_H / 2;
  const x2 = to.x - 2;
  const y2 = to.y + NODE_H / 2;

  if (from.col >= to.col) {
    // Cycle fallback back-edge: draw a clean overhead/underneath arc
    const loopY = Math.min(from.y, to.y) - 24;
    const startX = from.x + NODE_W * 0.5;
    const startY = from.y;
    const endX = to.x + NODE_W * 0.5;
    const endY = to.y - 2;
    return {
      path: `M ${startX} ${startY} C ${startX} ${loopY}, ${endX} ${loopY}, ${endX} ${endY}`,
      isBackEdge: true,
    };
  }

  const dx = Math.max(38, (x2 - x1) * 0.48);

  // If edge skips intermediate columns, check if any intermediate node lies in its vertical band
  if (to.col - from.col > 1) {
    const midY = (y1 + y2) / 2;
    const hasObstacle = allNodes.some(
      (n) =>
        n.col > from.col &&
        n.col < to.col &&
        midY >= n.y - 10 &&
        midY <= n.y + NODE_H + 10,
    );
    if (hasObstacle) {
      const arcOffset = midY <= canvasHeight / 2 ? -48 : 48;
      return {
        path: `M ${x1} ${y1} C ${x1 + dx} ${y1 + arcOffset}, ${x2 - dx} ${y2 + arcOffset}, ${x2} ${y2}`,
        isBackEdge: false,
      };
    }
  }

  return {
    path: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
    isBackEdge: false,
  };
}

export function computeConceptMapLayout(
  concepts: ConceptNode[],
  edges: ConceptEdge[],
): ConceptMapLayout {
  const byId = new Map<number, ConceptNode>(concepts.map((c) => [c.id, c]));
  const prereqsOf = new Map<number, number[]>();
  const dependentsOf = new Map<number, number[]>();

  for (const c of concepts) {
    prereqsOf.set(c.id, []);
    dependentsOf.set(c.id, []);
  }

  const edgePairs = new Map<string, { fromId: number; toId: number }>();
  const addPair = (fromId: number, toId: number) => {
    if (fromId === toId) return;
    if (!byId.has(fromId) || !byId.has(toId)) return;
    const key = `${fromId}->${toId}`;
    if (!edgePairs.has(key)) {
      edgePairs.set(key, { fromId, toId });
    }
  };

  for (const edge of edges) {
    addPair(edge.prerequisite_concept_id, edge.dependent_concept_id);
  }
  for (const node of concepts) {
    for (const pid of node.prerequisites) {
      addPair(pid, node.id);
    }
  }

  for (const { fromId, toId } of edgePairs.values()) {
    prereqsOf.get(toId)!.push(fromId);
    dependentsOf.get(fromId)!.push(toId);
  }

  for (const list of prereqsOf.values()) list.sort((a, b) => a - b);
  for (const list of dependentsOf.values()) list.sort((a, b) => a - b);

  const isConnected = (id: number) =>
    (prereqsOf.get(id)?.length ?? 0) > 0 || (dependentsOf.get(id)?.length ?? 0) > 0;

  const compareTie = (aId: number, bId: number) => {
    const a = byId.get(aId)!;
    const b = byId.get(bId)!;
    const connDiff = Number(isConnected(bId)) - Number(isConnected(aId));
    if (connDiff !== 0) return connDiff;
    return (a.module_id ?? 0) - (b.module_id ?? 0) || a.title.localeCompare(b.title) || a.id - b.id;
  };

  // Topological longest-path layering with deterministic cycle fallback
  const inDegree = new Map<number, number>();
  const layer = new Map<number, number>();
  for (const c of concepts) {
    inDegree.set(c.id, prereqsOf.get(c.id)!.length);
    layer.set(c.id, 0);
  }

  const visited = new Set<number>();
  const ready: number[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) ready.push(id);
  }

  while (visited.size < concepts.length) {
    if (ready.length === 0) {
      // Cycle fallback: pick unvisited node with minimum remaining in-degree
      let pick: number | null = null;
      let minDeg = Number.POSITIVE_INFINITY;
      for (const c of concepts) {
        if (visited.has(c.id)) continue;
        const deg = inDegree.get(c.id) ?? 0;
        if (deg < minDeg || (deg === minDeg && pick !== null && compareTie(c.id, pick) < 0)) {
          minDeg = deg;
          pick = c.id;
        }
      }
      if (pick === null) break;
      let maxVisitedPrereq = -1;
      for (const pid of prereqsOf.get(pick)!) {
        if (visited.has(pid)) {
          maxVisitedPrereq = Math.max(maxVisitedPrereq, layer.get(pid) ?? 0);
        }
      }
      layer.set(pick, Math.max(layer.get(pick) ?? 0, maxVisitedPrereq + 1));
      ready.push(pick);
    }

    ready.sort(compareTie);
    const current = ready.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);

    const currentLayer = layer.get(current) ?? 0;
    for (const depId of dependentsOf.get(current)!) {
      if (visited.has(depId)) continue;
      layer.set(depId, Math.max(layer.get(depId) ?? 0, currentLayer + 1));
      const nextDeg = Math.max(0, (inDegree.get(depId) ?? 1) - 1);
      inDegree.set(depId, nextDeg);
      if (nextDeg === 0) {
        ready.push(depId);
      }
    }
  }

  const maxLayer = concepts.reduce((acc, c) => Math.max(acc, layer.get(c.id) ?? 0), 0);
  const columnIds: number[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const c of concepts) {
    columnIds[layer.get(c.id) ?? 0].push(c.id);
  }

  // Order column 0 deterministically, then subsequent columns by prerequisite barycenter
  const rowIndexById = new Map<number, number>();
  columnIds[0].sort(compareTie);
  columnIds[0].forEach((id, idx) => rowIndexById.set(id, idx));

  for (let col = 1; col < columnIds.length; col += 1) {
    const barycenter = (id: number) => {
      const earlier = prereqsOf
        .get(id)!
        .filter((pid) => (layer.get(pid) ?? 0) < col && rowIndexById.has(pid));
      if (!earlier.length) return Number.MAX_SAFE_INTEGER;
      const sum = earlier.reduce((acc, pid) => acc + (rowIndexById.get(pid) ?? 0), 0);
      return sum / earlier.length;
    };

    columnIds[col].sort((a, b) => {
      const diff = barycenter(a) - barycenter(b);
      if (Math.abs(diff) > 1e-6) return diff;
      return compareTie(a, b);
    });
    columnIds[col].forEach((id, idx) => rowIndexById.set(id, idx));
  }

  const colCount = columnIds.length;
  const maxRows = Math.max(1, ...columnIds.map((col) => col.length));
  const contentH = maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP;
  const headerOffset = colCount > 1 ? 24 : 0;
  const width = PAD_X * 2 + colCount * NODE_W + Math.max(0, colCount - 1) * COL_GAP;
  const height = PAD_Y * 2 + headerOffset + contentH;

  const layoutNodes: LayoutNode[] = [];
  const layoutNodeById = new Map<number, LayoutNode>();

  for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
    const ids = columnIds[colIdx];
    const colH = ids.length * NODE_H + Math.max(0, ids.length - 1) * ROW_GAP;
    const startY = PAD_Y + headerOffset + Math.round((contentH - colH) / 2);
    const x = PAD_X + colIdx * (NODE_W + COL_GAP);

    ids.forEach((id, rowIdx) => {
      const node = byId.get(id)!;
      const { status, label, pillClass } = classifyConceptStatus(node);
      const ln: LayoutNode = {
        node,
        col: colIdx,
        row: rowIdx,
        x,
        y: startY + rowIdx * (NODE_H + ROW_GAP),
        status,
        statusLabel: label,
        pillClass,
        titleLines: wrapConceptTitle(node.title),
      };
      layoutNodes.push(ln);
      layoutNodeById.set(id, ln);
    });
  }

  const layoutEdges: LayoutEdge[] = [];
  for (const [key, { fromId, toId }] of edgePairs.entries()) {
    const from = layoutNodeById.get(fromId);
    const to = layoutNodeById.get(toId);
    if (!from || !to) continue;
    const { path, isBackEdge } = buildEdgePath(from, to, layoutNodes, height);
    layoutEdges.push({ key, fromId, toId, path, isBackEdge });
  }

  return {
    nodes: layoutNodes,
    edges: layoutEdges,
    columns: colCount,
    width,
    height,
    prereqsOf,
    dependentsOf,
  };
}

function collectReachable(startId: number, adj: Map<number, number[]>): Set<number> {
  const visited = new Set<number>();
  const queue = [...(adj.get(startId) || [])];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (curr === startId || visited.has(curr)) continue;
    visited.add(curr);
    for (const next of adj.get(curr) || []) {
      if (next !== startId && !visited.has(next)) {
        queue.push(next);
      }
    }
  }
  return visited;
}

export default function ConceptMap({
  concepts,
  allConceptsById,
  edges,
  onInspectInList,
  onLaunchTargetedDrill,
  onJumpToGuide,
}: ConceptMapProps) {
  const markerPrefix = useId().replace(/:/g, '');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);

  const visibleById = useMemo(
    () => new Map<number, ConceptNode>(concepts.map((c) => [c.id, c])),
    [concepts],
  );

  useEffect(() => {
    if (selectedId !== null && !visibleById.has(selectedId)) {
      setSelectedId(null);
    }
    if (hoveredId !== null && !visibleById.has(hoveredId)) {
      setHoveredId(null);
    }
  }, [visibleById, selectedId, hoveredId]);

  const layout = useMemo(() => computeConceptMapLayout(concepts, edges), [concepts, edges]);

  const activeFocusId = hoveredId ?? selectedId;

  const chainState = useMemo(() => {
    if (activeFocusId === null) {
      return {
        focusId: null as number | null,
        upstream: new Set<number>(),
        downstream: new Set<number>(),
      };
    }
    return {
      focusId: activeFocusId,
      upstream: collectReachable(activeFocusId, layout.prereqsOf),
      downstream: collectReachable(activeFocusId, layout.dependentsOf),
    };
  }, [activeFocusId, layout.prereqsOf, layout.dependentsOf]);

  const selectedNode = selectedId !== null ? visibleById.get(selectedId) ?? null : null;
  const selectedStatus = selectedNode ? classifyConceptStatus(selectedNode) : null;
  const guideTargetModuleId = selectedNode
    ? selectedNode.guide_section_module_id || selectedNode.module_id
    : null;

  function handleNeighborPillClick(targetId: number) {
    if (visibleById.has(targetId)) {
      setSelectedId(targetId);
    } else {
      onInspectInList(targetId);
    }
  }

  return (
    <div className="concept-map-container" role="region" aria-label="Prerequisite Concept Map">
      <div className="concept-map-header">
        <div className="concept-map-legend" aria-label="Concept mastery legend">
          <span className="concept-map-legend-item">
            <span className="concept-map-dot is-mastered" aria-hidden="true" />
            Mastered
          </span>
          <span className="concept-map-legend-sep" aria-hidden="true">
            ·
          </span>
          <span className="concept-map-legend-item">
            <span className="concept-map-dot is-due" aria-hidden="true" />
            Due
          </span>
          <span className="concept-map-legend-sep" aria-hidden="true">
            ·
          </span>
          <span className="concept-map-legend-item">
            <span className="concept-map-dot is-needs-review" aria-hidden="true" />
            Needs Review
          </span>
          <span className="concept-map-legend-sep" aria-hidden="true">
            ·
          </span>
          <span className="concept-map-legend-item">
            <span className="concept-map-dot is-learning" aria-hidden="true" />
            Learning
          </span>
        </div>

        <span className="concept-map-meta muted">
          {layout.nodes.length} concept{layout.nodes.length === 1 ? '' : 's'} ·{' '}
          {layout.edges.length} link{layout.edges.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="concept-map-canvas-wrap">
        <svg
          className="concept-map-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label={`Concept prerequisite graph with ${layout.nodes.length} concepts and ${layout.edges.length} prerequisite links`}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setSelectedId(null);
            }
          }}
        >
          <defs>
            <marker
              id={`${markerPrefix}-arrow-default`}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" fill="#A59E92" />
            </marker>
            <marker
              id={`${markerPrefix}-arrow-upstream`}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" fill="#4B49AC" />
            </marker>
            <marker
              id={`${markerPrefix}-arrow-downstream`}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" fill="#2D7A68" />
            </marker>
            <marker
              id={`${markerPrefix}-arrow-dimmed`}
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" fill="#DDD6C9" />
            </marker>
          </defs>

          {layout.columns > 1 && (
            <g className="concept-map-stage-labels" aria-hidden="true">
              {Array.from({ length: layout.columns }, (_, colIdx) => {
                const label =
                  colIdx === 0
                    ? 'FOUNDATIONS'
                    : colIdx === layout.columns - 1
                      ? `STAGE ${colIdx + 1} · ADVANCED`
                      : `STAGE ${colIdx + 1}`;
                return (
                  <text
                    key={colIdx}
                    x={PAD_X + colIdx * (NODE_W + COL_GAP) + 4}
                    y={PAD_Y + 6}
                    className="concept-map-col-label"
                  >
                    {label}
                  </text>
                );
              })}
            </g>
          )}

          <g className="concept-map-edges">
            {layout.edges.map((edge) => {
              let edgeState: 'normal' | 'upstream' | 'downstream' | 'dimmed' = 'normal';
              if (chainState.focusId !== null) {
                const isUp =
                  chainState.upstream.has(edge.fromId) &&
                  (edge.toId === chainState.focusId || chainState.upstream.has(edge.toId));
                const isDown =
                  (edge.fromId === chainState.focusId || chainState.downstream.has(edge.fromId)) &&
                  chainState.downstream.has(edge.toId);
                if (isUp) {
                  edgeState = 'upstream';
                } else if (isDown) {
                  edgeState = 'downstream';
                } else {
                  edgeState = 'dimmed';
                }
              }

              const markerId =
                edgeState === 'upstream'
                  ? `${markerPrefix}-arrow-upstream`
                  : edgeState === 'downstream'
                    ? `${markerPrefix}-arrow-downstream`
                    : edgeState === 'dimmed'
                      ? `${markerPrefix}-arrow-dimmed`
                      : `${markerPrefix}-arrow-default`;

              return (
                <path
                  key={edge.key}
                  d={edge.path}
                  className={`concept-map-edge is-${edgeState}`}
                  data-edge-from={edge.fromId}
                  data-edge-to={edge.toId}
                  data-edge-state={edgeState}
                  markerEnd={`url(#${markerId})`}
                  fill="none"
                />
              );
            })}
          </g>

          <g className="concept-map-nodes">
            {layout.nodes.map((ln) => {
              const { node, x, y, status, statusLabel, titleLines } = ln;
              const palette = STATUS_PALETTE[status];
              const isSelected = selectedId === node.id;

              let chainRole: 'normal' | 'focus' | 'upstream' | 'downstream' | 'dimmed' = 'normal';
              if (chainState.focusId !== null) {
                if (node.id === chainState.focusId) {
                  chainRole = 'focus';
                } else if (chainState.upstream.has(node.id)) {
                  chainRole = 'upstream';
                } else if (chainState.downstream.has(node.id)) {
                  chainRole = 'downstream';
                } else {
                  chainRole = 'dimmed';
                }
              }

              const barTrackW = 114;
              const barFillW = Math.max(
                0,
                Math.min(barTrackW, (node.mastery_score / 5) * barTrackW),
              );
              const isTwoLine = titleLines.length > 1;

              return (
                <g
                  key={node.id}
                  transform={`translate(${x}, ${y})`}
                  className={`concept-map-node is-${status} is-role-${chainRole}${
                    isSelected ? ' is-selected' : ''
                  }`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`${node.title}, mastery ${node.mastery_score.toFixed(1)} of 5, ${statusLabel}`}
                  data-concept-id={node.id}
                  data-layer={ln.col}
                  data-status={status}
                  data-chain-role={chainRole}
                  onMouseEnter={() => setHoveredId(node.id)}
                  onMouseLeave={() =>
                    setHoveredId((curr) => (curr === node.id ? null : curr))
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedId(node.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(node.id);
                    }
                  }}
                >
                  {(isSelected || chainRole === 'focus') && (
                    <rect
                      x={-3}
                      y={-3}
                      width={NODE_W + 6}
                      height={NODE_H + 6}
                      rx={14}
                      ry={14}
                      className="concept-map-node-halo"
                      fill="none"
                    />
                  )}
                  <rect
                    x={0}
                    y={0}
                    width={NODE_W}
                    height={NODE_H}
                    rx={12}
                    ry={12}
                    fill={palette.fill}
                    stroke={
                      chainRole === 'upstream'
                        ? '#4B49AC'
                        : chainRole === 'downstream'
                          ? '#2D7A68'
                          : isSelected || chainRole === 'focus'
                            ? '#3B3994'
                            : palette.border
                    }
                    strokeWidth={isSelected || chainRole !== 'normal' && chainRole !== 'dimmed' ? 2 : 1.25}
                    className="concept-map-node-card"
                  />
                  <rect
                    x={6}
                    y={10}
                    width={4}
                    height={NODE_H - 20}
                    rx={2}
                    fill={palette.accent}
                  />
                  {isTwoLine ? (
                    <>
                      <text x={18} y={25} className="concept-map-node-title">
                        {titleLines[0]}
                      </text>
                      <text x={18} y={42} className="concept-map-node-title">
                        {titleLines[1]}
                      </text>
                    </>
                  ) : (
                    <text x={18} y={32} className="concept-map-node-title">
                      {titleLines[0]}
                    </text>
                  )}

                  <rect
                    x={18}
                    y={56}
                    width={barTrackW}
                    height={6}
                    rx={3}
                    fill={palette.barTrack}
                  />
                  {barFillW > 0 && (
                    <rect
                      x={18}
                      y={56}
                      width={barFillW}
                      height={6}
                      rx={3}
                      fill={palette.accent}
                    />
                  )}
                  <text
                    x={NODE_W - 14}
                    y={63}
                    textAnchor="end"
                    className="concept-map-node-score"
                    fill={palette.text}
                  >
                    {node.mastery_score.toFixed(1)}/5
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      {selectedNode && selectedStatus ? (
        <div
          className="concept-map-action-bar"
          role="region"
          aria-label="Selected concept actions"
          data-selected-concept-id={selectedNode.id}
        >
          <div className="concept-map-action-head">
            <div className="concept-map-action-title-group">
              <div className="concept-map-action-title-row">
                <h3>{selectedNode.title}</h3>
                {selectedNode.module_name && (
                  <span className="concept-module-tag">{selectedNode.module_name}</span>
                )}
                <span className={`pill ${selectedStatus.pillClass}`}>
                  {selectedStatus.label}
                </span>
              </div>
              <p className="concept-map-action-summary">
                {formatPlainRetentionSummary(selectedNode)}
              </p>
              {selectedNode.description && (
                <p className="muted concept-map-action-desc">{selectedNode.description}</p>
              )}
            </div>

            <div className="concept-map-action-meter">
              <progress
                aria-label={`${selectedNode.title} mastery`}
                value={selectedNode.mastery_score}
                max={5}
              />
              <span className="concept-mastery-score">
                {selectedNode.mastery_score.toFixed(1)} / 5
              </span>
            </div>
          </div>

          {(selectedNode.prerequisites.length > 0 || selectedNode.dependents.length > 0) && (
            <div className="concept-map-action-chains">
              {selectedNode.prerequisites.length > 0 && (
                <div className="concept-map-chain-group">
                  <span className="concept-link-label">Prerequisites:</span>
                  <div className="concept-link-pills">
                    {selectedNode.prerequisites.map((pid) => {
                      const pNode = allConceptsById[pid];
                      return (
                        <button
                          key={pid}
                          type="button"
                          className={`concept-link-pill${pNode?.decay_flag ? ' is-decayed' : ''}`}
                          onClick={() => handleNeighborPillClick(pid)}
                        >
                          <span>{pNode?.title || `#${pid}`}</span>
                          {pNode && <small>{pNode.mastery_score.toFixed(1)}/5</small>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {selectedNode.dependents.length > 0 && (
                <div className="concept-map-chain-group">
                  <span className="concept-link-label">Unlocks:</span>
                  <div className="concept-link-pills">
                    {selectedNode.dependents.map((did) => {
                      const dNode = allConceptsById[did];
                      return (
                        <button
                          key={did}
                          type="button"
                          className={`concept-link-pill${dNode?.decay_flag ? ' is-decayed' : ''}`}
                          onClick={() => handleNeighborPillClick(did)}
                        >
                          <span>{dNode?.title || `#${did}`}</span>
                          {dNode && <small>{dNode.mastery_score.toFixed(1)}/5</small>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="concept-map-action-buttons">
            {selectedNode.module_id && selectedNode.question_count > 0 && (
              <button
                type="button"
                onClick={() => onLaunchTargetedDrill(selectedNode.module_id!, selectedNode.id)}
              >
                Drill Concept →
              </button>
            )}
            {selectedNode.guide_section_id && guideTargetModuleId && onJumpToGuide && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  onJumpToGuide(guideTargetModuleId, selectedNode.guide_section_id!)
                }
              >
                Open Guide →
              </button>
            )}
            <button
              type="button"
              className="secondary"
              onClick={() => onInspectInList(selectedNode.id)}
            >
              Inspect in List
            </button>
          </div>
        </div>
      ) : (
        <p className="concept-map-hint muted">
          Hover a concept to preview its prerequisite and unlock chain, or click any node to drill,
          open its guide, or inspect details.
        </p>
      )}
    </div>
  );
}
