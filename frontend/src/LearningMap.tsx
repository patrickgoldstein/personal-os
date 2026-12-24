import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { timestamp } from './LearningVideo';

export type LearningMapLibraryBook = {
  book_id: number;
  has_digital_copy: boolean;
  file_format: string | null;
  progress_pct: number;
};

export type LearningMapTask = {
  id: number;
  title: string;
  kind: string;
  estimate: number;
  position: number;
  optional: number;
  done: number;
  playback_seconds: number;
  notes_count?: number;
  dependencies: number[];
  library_book?: LearningMapLibraryBook | null;
};

export type LearningNodeStatus = 'completed' | 'ready' | 'locked';

export type LearningMapProps = {
  tasks: LearningMapTask[];
  selectedTaskId: number | null;
  nextTaskId?: number | null;
  onSelectTask: (taskId: number) => void;
  variant?: 'full' | 'drawer';
  pathKey?: string | number;
};

type LayoutNode = {
  task: LearningMapTask;
  col: number;
  row: number;
  x: number;
  y: number;
  status: LearningNodeStatus;
  statusLabel: string;
  isOptional: boolean;
  titleLines: string[];
};

type LayoutEdge = {
  key: string;
  fromId: number;
  toId: number;
  path: string;
  isBackEdge: boolean;
};

type MapLayout = {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  columns: number;
  width: number;
  height: number;
  prereqsOf: Map<number, number[]>;
  dependentsOf: Map<number, number[]>;
};

const NODE_W = 244;
const NODE_H = 86;
const COL_GAP = 84;
const ROW_GAP = 22;
const PAD_X = 36;
const PAD_Y = 58;

const STATUS_PALETTE: Record<
  LearningNodeStatus,
  { accent: string; border: string; fill: string; text: string; badgeFill: string }
> = {
  completed: {
    accent: '#2D7A68',
    border: '#9ACBBF',
    fill: '#F3FAF7',
    text: '#215F50',
    badgeFill: '#DCF0EA',
  },
  ready: {
    accent: '#4B49AC',
    border: '#B8B9E8',
    fill: '#F6F6FE',
    text: '#393792',
    badgeFill: '#E6E7FA',
  },
  locked: {
    accent: '#8B909C',
    border: '#D8D1C4',
    fill: '#FAF8F4',
    text: '#676C77',
    badgeFill: '#EEEAE2',
  },
};

const DARK_STATUS_PALETTE: Record<
  LearningNodeStatus,
  { accent: string; border: string; fill: string; text: string; badgeFill: string }
> = {
  completed: {
    accent: '#4ec9a0',
    border: '#3e7f6d',
    fill: '#182c2a',
    text: '#a9e6d2',
    badgeFill: '#203d3d',
  },
  ready: {
    accent: '#9ba6ff',
    border: '#5c68a3',
    fill: '#1d253d',
    text: '#c8cffd',
    badgeFill: '#2d3558',
  },
  locked: {
    accent: '#8e9db0',
    border: '#47586e',
    fill: '#1a2433',
    text: '#a9b8ca',
    badgeFill: '#243144',
  },
};

function useDarkTheme(): boolean {
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'dark',
  );

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const root = document.documentElement;
    const sync = () => setIsDark(root.getAttribute('data-theme') === 'dark');
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function wrapTaskTitle(title: string, maxChars = 26, maxLines = 2): string[] {
  const clean = title.trim().replace(/\s+/g, ' ');
  if (!clean) return ['Untitled resource'];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  const truncate = (word: string, limit: number) =>
    word.length > limit ? `${word.slice(0, Math.max(1, limit - 1))}…` : word;

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (!current) {
      current = truncate(word, maxChars);
      continue;
    }
    if (`${current} ${word}`.length <= maxChars) {
      current = `${current} ${word}`;
      continue;
    }
    if (lines.length < maxLines - 1) {
      lines.push(current);
      current = truncate(word, maxChars);
    } else {
      const trimmed = current.length >= maxChars ? current.slice(0, maxChars - 1) : current;
      current = `${trimmed.replace(/\s+$/, '')}…`;
      break;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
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

export function computeLearningMapLayout(tasks: LearningMapTask[]): MapLayout {
  const byId = new Map<number, LearningMapTask>(tasks.map((t) => [t.id, t]));
  const prereqsOf = new Map<number, number[]>();
  const dependentsOf = new Map<number, number[]>();

  for (const task of tasks) {
    prereqsOf.set(task.id, []);
    dependentsOf.set(task.id, []);
  }

  const edgePairs = new Map<string, { fromId: number; toId: number }>();
  for (const task of tasks) {
    for (const reqId of task.dependencies) {
      if (reqId === task.id || !byId.has(reqId)) continue;
      const key = `${reqId}->${task.id}`;
      if (!edgePairs.has(key)) {
        edgePairs.set(key, { fromId: reqId, toId: task.id });
      }
    }
  }

  for (const { fromId, toId } of edgePairs.values()) {
    prereqsOf.get(toId)!.push(fromId);
    dependentsOf.get(fromId)!.push(toId);
  }

  const isConnected = (id: number) =>
    (prereqsOf.get(id)?.length ?? 0) > 0 || (dependentsOf.get(id)?.length ?? 0) > 0;

  const compareTie = (aId: number, bId: number) => {
    const a = byId.get(aId)!;
    const b = byId.get(bId)!;
    const connDiff = Number(isConnected(bId)) - Number(isConnected(aId));
    if (connDiff !== 0) return connDiff;
    const optDiff = Number(Boolean(a.optional)) - Number(Boolean(b.optional));
    if (optDiff !== 0) return optDiff;
    return a.position - b.position || a.id - b.id;
  };

  // Topological longest-path layering with deterministic cycle fallback
  const inDegree = new Map<number, number>();
  const layer = new Map<number, number>();
  for (const task of tasks) {
    inDegree.set(task.id, prereqsOf.get(task.id)!.length);
    layer.set(task.id, 0);
  }

  const visited = new Set<number>();
  const queue: number[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  while (visited.size < tasks.length) {
    if (queue.length === 0) {
      let pick: number | null = null;
      let minDeg = Number.POSITIVE_INFINITY;
      for (const t of tasks) {
        if (visited.has(t.id)) continue;
        const deg = inDegree.get(t.id) ?? 0;
        if (deg < minDeg || (deg === minDeg && pick !== null && compareTie(t.id, pick) < 0)) {
          minDeg = deg;
          pick = t.id;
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
      queue.push(pick);
    }

    queue.sort(compareTie);
    const curr = queue.shift()!;
    if (visited.has(curr)) continue;
    visited.add(curr);

    const currLayer = layer.get(curr) ?? 0;
    for (const depId of dependentsOf.get(curr)!) {
      if (visited.has(depId)) continue;
      layer.set(depId, Math.max(layer.get(depId) ?? 0, currLayer + 1));
      const nextDeg = Math.max(0, (inDegree.get(depId) ?? 1) - 1);
      inDegree.set(depId, nextDeg);
      if (nextDeg === 0) queue.push(depId);
    }
  }

  const maxLayer = tasks.reduce((acc, t) => Math.max(acc, layer.get(t.id) ?? 0), 0);
  const columnIds: number[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const task of tasks) {
    columnIds[layer.get(task.id) ?? 0].push(task.id);
  }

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

  const colCount = Math.max(1, columnIds.length);
  const maxRows = Math.max(1, ...columnIds.map((col) => col.length));
  const contentH = maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP;
  const headerOffset = colCount > 1 ? 24 : 0;
  const width = PAD_X * 2 + colCount * NODE_W + Math.max(0, colCount - 1) * COL_GAP;
  const height = PAD_Y * 2 + headerOffset + contentH;

  const layoutNodes: LayoutNode[] = [];
  const layoutNodeById = new Map<number, LayoutNode>();

  for (let colIdx = 0; colIdx < columnIds.length; colIdx += 1) {
    const ids = columnIds[colIdx];
    const colH = ids.length * NODE_H + Math.max(0, ids.length - 1) * ROW_GAP;
    const startY = PAD_Y + headerOffset + Math.round((contentH - colH) / 2);
    const x = PAD_X + colIdx * (NODE_W + COL_GAP);

    ids.forEach((id, rowIdx) => {
      const task = byId.get(id)!;
      const isReady = task.dependencies.every((depId) => Boolean(byId.get(depId)?.done));
      const status: LearningNodeStatus = task.done ? 'completed' : isReady ? 'ready' : 'locked';
      const statusLabel =
        status === 'completed' ? 'Completed' : status === 'ready' ? 'Ready' : 'Locked';
      const node: LayoutNode = {
        task,
        col: colIdx,
        row: rowIdx,
        x,
        y: startY + rowIdx * (NODE_H + ROW_GAP),
        status,
        statusLabel,
        isOptional: Boolean(task.optional),
        titleLines: wrapTaskTitle(task.title),
      };
      layoutNodes.push(node);
      layoutNodeById.set(id, node);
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

export default function LearningMap({
  tasks,
  selectedTaskId,
  nextTaskId = null,
  onSelectTask,
  variant = 'full',
  pathKey,
}: LearningMapProps) {
  const markerPrefix = useId().replace(/:/g, '');
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [scale, setScale] = useState(1);
  const [isFitted, setIsFitted] = useState(false);
  const [isPanning, setIsPanning] = useState(false);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });
  const suppressClickUntilRef = useRef(0);

  const layout = useMemo(() => computeLearningMapLayout(tasks), [tasks]);

  // Only dim unrelated nodes when actively hovering or keyboard-focusing a node; never at rest.
  const traceId = hoveredId ?? focusedId;

  const chainState = useMemo(() => {
    if (traceId === null) {
      return {
        focusId: null as number | null,
        upstream: new Set<number>(),
        downstream: new Set<number>(),
      };
    }
    return {
      focusId: traceId,
      upstream: collectReachable(traceId, layout.prereqsOf),
      downstream: collectReachable(traceId, layout.dependentsOf),
    };
  }, [traceId, layout.prereqsOf, layout.dependentsOf]);

  const scrollToNode = useCallback(
    (targetId: number | null, targetScale = 1, instant = false) => {
      const wrap = wrapRef.current;
      if (!wrap || layout.nodes.length === 0) return;
      const node =
        (targetId !== null ? layout.nodes.find((n) => n.task.id === targetId) : undefined) ||
        layout.nodes[0];
      if (!node) return;
      const centerX = (node.x + NODE_W / 2) * targetScale;
      const centerY = (node.y + NODE_H / 2) * targetScale;
      const nextLeft = Math.max(0, centerX - wrap.clientWidth / 2);
      const nextTop = Math.max(0, centerY - wrap.clientHeight / 2);
      wrap.scrollTo({
        left: nextLeft,
        top: nextTop,
        behavior: instant || prefersReducedMotion() ? 'auto' : 'smooth',
      });
    },
    [layout.nodes],
  );

  const handleCenterActive = useCallback(() => {
    setScale(1);
    setIsFitted(false);
    const targetId =
      variant === 'drawer'
        ? (selectedTaskId ?? nextTaskId ?? layout.nodes[0]?.task.id ?? null)
        : (nextTaskId ?? selectedTaskId ?? layout.nodes[0]?.task.id ?? null);
    window.requestAnimationFrame(() => {
      scrollToNode(targetId, 1, false);
    });
  }, [variant, selectedTaskId, nextTaskId, layout.nodes, scrollToNode]);

  const handleFitView = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap || layout.width <= 0 || layout.height <= 0) return;
    if (isFitted) {
      setScale(1);
      setIsFitted(false);
      return;
    }
    const availW = Math.max(240, wrap.clientWidth - 24);
    const availH = Math.max(200, wrap.clientHeight - 24);
    const nextScale = Math.min(1, Math.max(0.45, Math.min(availW / layout.width, availH / layout.height)));
    setScale(Number(nextScale.toFixed(3)));
    setIsFitted(true);
    window.requestAnimationFrame(() => {
      wrap.scrollTo({
        left: 0,
        top: 0,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    });
  }, [isFitted, layout.width, layout.height]);

  // Auto-center on active / Up Next node whenever path opens or changes
  useEffect(() => {
    setScale(1);
    setIsFitted(false);
    setHoveredId(null);
    setFocusedId(null);
    if (layout.nodes.length === 0) return;
    const targetId =
      variant === 'drawer'
        ? (selectedTaskId ?? nextTaskId ?? layout.nodes[0]?.task.id ?? null)
        : (nextTaskId ?? selectedTaskId ?? layout.nodes[0]?.task.id ?? null);
    const raf = window.requestAnimationFrame(() => {
      scrollToNode(targetId, 1, true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pathKey, variant]);

  // Pointer drag-to-pan with >5px threshold so normal node clicks stay crisp
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      const wrap = wrapRef.current;
      if (!drag.active || !wrap) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > 5) {
        drag.moved = true;
        setIsPanning(true);
      }
      if (drag.moved) {
        wrap.scrollLeft = drag.scrollLeft - dx;
        wrap.scrollTop = drag.scrollTop - dy;
      }
    };

    const handlePointerUp = () => {
      const drag = dragRef.current;
      if (!drag.active) return;
      if (drag.moved) {
        suppressClickUntilRef.current = Date.now() + 250;
      }
      drag.active = false;
      drag.moved = false;
      setIsPanning(false);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, []);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: wrap.scrollLeft,
      scrollTop: wrap.scrollTop,
    };
  };

  if (tasks.length === 0) {
    return (
      <div className="learning-map-empty">
        <p className="muted">Add resources to see your visual prerequisite roadmap.</p>
      </div>
    );
  }

  const isDark = useDarkTheme();
  const statusPalette = isDark ? DARK_STATUS_PALETTE : STATUS_PALETTE;
  const arrowColors = isDark
    ? { default: '#7b8da3', upstream: '#9ba6ff', downstream: '#4ec9a0', dimmed: '#3a495e' }
    : { default: '#A59E92', upstream: '#4B49AC', downstream: '#2D7A68', dimmed: '#DDD6C9' };
  const scaledW = Math.round(layout.width * scale);
  const scaledH = Math.round(layout.height * scale);

  return (
    <div
      className={`learning-map-container${variant === 'drawer' ? ' is-drawer' : ''}`}
      role="region"
      aria-label="Learning Prerequisite Roadmap"
    >
      {/* Translucent floating status strip + Center / Fit controls */}
      <div className="learning-map-floating-bar">
        <div className="learning-map-status-strip" aria-label="Roadmap status legend">
          <span className="concept-map-legend-item">
            <span className="concept-map-dot is-mastered" aria-hidden="true" />
            Done
          </span>
          <span className="concept-map-legend-sep" aria-hidden="true">
            ·
          </span>
          <span className="concept-map-legend-item">
            <span className="concept-map-dot is-learning" aria-hidden="true" />
            Ready
          </span>
          <span className="concept-map-legend-sep" aria-hidden="true">
            ·
          </span>
          <span className="concept-map-legend-item">
            <span className="learning-map-dot-locked" aria-hidden="true" />
            Locked
          </span>
          <span className="concept-map-legend-sep" aria-hidden="true">
            ·
          </span>
          <span className="concept-map-legend-item">
            <span className="learning-map-optional-swatch" aria-hidden="true" />
            Optional
          </span>
          <span className="learning-map-strip-divider" aria-hidden="true" />
          <span className="concept-map-meta muted">
            {layout.nodes.length} {layout.nodes.length === 1 ? 'resource' : 'resources'} ·{' '}
            {layout.edges.length} {layout.edges.length === 1 ? 'link' : 'links'}
          </span>
        </div>

        <div className="learning-map-view-controls" role="group" aria-label="Map navigation controls">
          <button
            type="button"
            className="learning-map-mini-btn"
            onClick={handleCenterActive}
            title="Center on active resource"
          >
            Center
          </button>
          <button
            type="button"
            className={`learning-map-mini-btn${isFitted ? ' is-active' : ''}`}
            aria-pressed={isFitted}
            onClick={handleFitView}
            title={isFitted ? 'Reset map zoom to 100%' : 'Fit entire map to view'}
          >
            Fit
          </button>
        </div>
      </div>

      <div
        ref={wrapRef}
        className={`concept-map-canvas-wrap learning-map-canvas-wrap${
          variant === 'drawer' ? ' is-drawer' : ''
        }${isPanning ? ' is-panning' : ''}`}
        onPointerDown={handleCanvasPointerDown}
      >
        <svg
          className="concept-map-svg learning-map-svg"
          width={scaledW}
          height={scaledH}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label={`Learning prerequisite roadmap with ${layout.nodes.length} resources and ${layout.edges.length} prerequisite links`}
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
              <path d="M 0 1 L 7 4 L 0 7 z" fill={arrowColors.default} />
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
              <path d="M 0 1 L 7 4 L 0 7 z" fill={arrowColors.upstream} />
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
              <path d="M 0 1 L 7 4 L 0 7 z" fill={arrowColors.downstream} />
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
              <path d="M 0 1 L 7 4 L 0 7 z" fill={arrowColors.dimmed} />
            </marker>
          </defs>

          {layout.columns > 1 && (
            <g className="concept-map-stage-labels" aria-hidden="true">
              {Array.from({ length: layout.columns }, (_, colIdx) => {
                const label =
                  colIdx === 0
                    ? 'FOUNDATIONS'
                    : colIdx === layout.columns - 1
                      ? `STAGE ${colIdx + 1} · FRONTIER`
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
                if (isUp) edgeState = 'upstream';
                else if (isDown) edgeState = 'downstream';
                else edgeState = 'dimmed';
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
              const { task, x, y, status, statusLabel, isOptional, titleLines } = ln;
              const palette = statusPalette[status];
              const isSelected = selectedTaskId === task.id;
              const isUpNext = nextTaskId === task.id && !task.done;
              const showRing =
                variant === 'drawer'
                  ? isSelected || chainRoleIsFocus(chainState.focusId, task.id)
                  : isUpNext || isSelected || chainRoleIsFocus(chainState.focusId, task.id);

              let chainRole: 'normal' | 'focus' | 'upstream' | 'downstream' | 'dimmed' = 'normal';
              if (chainState.focusId !== null) {
                if (task.id === chainState.focusId) chainRole = 'focus';
                else if (chainState.upstream.has(task.id)) chainRole = 'upstream';
                else if (chainState.downstream.has(task.id)) chainRole = 'downstream';
                else chainRole = 'dimmed';
              }

              const isTwoLine = titleLines.length > 1;
              const libBook = task.library_book ?? null;
              const libraryMetaLabel = libBook
                ? libBook.has_digital_copy && libBook.file_format
                  ? `In Library · ${libBook.file_format.toUpperCase()}`
                  : 'In Library'
                : null;
              const metaParts = [task.kind, statusLabel];
              if (!libraryMetaLabel) {
                if (isOptional) metaParts.push('Optional');
                else if (task.playback_seconds > 0 && !task.done) {
                  metaParts.push(timestamp(task.playback_seconds));
                }
              }

              const badgeText =
                variant === 'drawer' && isSelected
                  ? 'WATCHING'
                  : isUpNext
                    ? 'UP NEXT'
                    : null;

              return (
                <g
                  key={task.id}
                  transform={`translate(${x}, ${y})`}
                  className={`concept-map-node learning-map-node is-${status} is-role-${chainRole}${
                    isSelected ? ' is-selected' : ''
                  }${isUpNext ? ' is-up-next' : ''}${isOptional ? ' is-optional' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`${task.title}, ${statusLabel}${isUpNext ? ', Up Next' : ''}${
                    isOptional ? ', Optional' : ''
                  }, ${task.kind}${libraryMetaLabel ? `, ${libraryMetaLabel}` : ''}`}
                  data-task-id={task.id}
                  data-layer={ln.col}
                  data-status={status}
                  data-optional={isOptional ? 'true' : 'false'}
                  data-up-next={isUpNext ? 'true' : 'false'}
                  data-in-library={libBook ? 'true' : 'false'}
                  data-chain-role={chainRole}
                  onMouseEnter={() => setHoveredId(task.id)}
                  onMouseLeave={() => setHoveredId((curr) => (curr === task.id ? null : curr))}
                  onFocus={(e) => {
                    if (e.currentTarget.matches(':focus-visible')) {
                      setFocusedId(task.id);
                    }
                  }}
                  onBlur={() => setFocusedId((curr) => (curr === task.id ? null : curr))}
                  onClick={() => {
                    if (Date.now() < suppressClickUntilRef.current) return;
                    onSelectTask(task.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectTask(task.id);
                    }
                  }}
                >
                  {showRing && (
                    <rect
                      x={-3.5}
                      y={-3.5}
                      width={NODE_W + 7}
                      height={NODE_H + 7}
                      rx={14.5}
                      ry={14.5}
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
                        ? arrowColors.upstream
                        : chainRole === 'downstream'
                          ? arrowColors.downstream
                          : showRing
                            ? arrowColors.upstream
                            : palette.border
                    }
                    strokeWidth={
                      showRing || (chainRole !== 'normal' && chainRole !== 'dimmed') ? 2 : 1.35
                    }
                    strokeDasharray={isOptional ? '6 4' : undefined}
                    className="concept-map-node-card"
                  />
                  <rect
                    x={6}
                    y={11}
                    width={4}
                    height={NODE_H - 22}
                    rx={2}
                    fill={palette.accent}
                  />
                  {isTwoLine ? (
                    <>
                      <text
                        x={18}
                        y={27}
                        className="concept-map-node-title"
                        fill={isDark ? '#f1f4f8' : undefined}
                      >
                        {titleLines[0]}
                      </text>
                      <text
                        x={18}
                        y={44}
                        className="concept-map-node-title"
                        fill={isDark ? '#f1f4f8' : undefined}
                      >
                        {titleLines[1]}
                      </text>
                    </>
                  ) : (
                    <text
                      x={18}
                      y={35}
                      className="concept-map-node-title"
                      fill={isDark ? '#f1f4f8' : undefined}
                    >
                      {titleLines[0]}
                    </text>
                  )}

                  <text x={18} y={69} className="learning-map-node-meta" fill={palette.text}>
                    {metaParts.join(' · ')}
                    {libraryMetaLabel && (
                      <tspan fill={isDark ? '#8bd5c0' : '#2D7A68'} fontWeight={600}>
                        {' · '}
                        {libraryMetaLabel}
                      </tspan>
                    )}
                  </text>

                  {badgeText && (
                    <g transform={`translate(${NODE_W - 68}, 55)`} aria-hidden="true">
                      <rect
                        x={0}
                        y={0}
                        width={58}
                        height={18}
                        rx={9}
                        fill={isDark ? '#5862d1' : '#4B49AC'}
                      />
                      <text
                        x={29}
                        y={12.2}
                        textAnchor="middle"
                        className="learning-map-upnext-badge"
                      >
                        {badgeText}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
}

function chainRoleIsFocus(focusId: number | null, taskId: number): boolean {
  return focusId !== null && focusId === taskId;
}
