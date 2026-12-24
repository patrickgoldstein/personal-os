import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ConfirmDeleteButton, MathText } from './academicShared';
import LearningVideo, {
  parseTimestamp,
  timestamp,
  watchUrl,
  youtubeId,
} from './LearningVideo';
import type { LearningVideoHandle, LearningVideoStatusInfo } from './LearningVideo';
import LearningMap, { computeLearningMapLayout } from './LearningMap';
import type { ReadingJumpCommand } from './bookReaderTypes';

export type LibraryBookSummary = {
  book_id: number;
  match_source?: 'explicit' | 'auto' | 'candidate';
  title: string;
  author: string;
  status: 'reading' | 'finished' | 'queued' | string;
  has_digital_copy: boolean;
  file_format: string | null;
  progress_pct: number;
  current_page: number;
  total_pages: number;
  chapter_label: string;
};

export type LearningPathSummary = {
  id: number;
  title: string;
  goal: string;
  daily_minutes: number;
};

export type LearningTask = {
  id: number;
  path_id: number;
  title: string;
  url: string;
  kind: 'Video' | 'Book' | 'Article' | 'Project' | 'Other' | string;
  estimate: number;
  position: number;
  optional: number;
  done: number;
  resume: string;
  notes: string;
  playback_seconds: number;
  dependencies: number[];
  spent: number;
  total_minutes: number;
  today_minutes: number;
  notes_count: number;
  linked_book_id?: string | null;
  book_link_suppressed?: number;
  library_book?: LibraryBookSummary | null;
  match_candidates?: LibraryBookSummary[];
};

export type LearningPathDetail = LearningPathSummary & {
  tasks: LearningTask[];
  today_minutes: number;
  total_minutes: number;
};

export type TaskNote = {
  id: number;
  task_id: number;
  seconds: number | null;
  text: string;
  created: string;
};

export type LearningJumpCommand = {
  seq: number;
  pathId: number;
  taskId: number;
};

type WorkspaceMode = 'overview' | 'watch';
type CompanionTab = 'notes' | 'tutor';
type PopoverKind =
  | null
  | 'pace'
  | 'path-settings'
  | 'connections'
  | 'watch-pace'
  | 'watch-overflow'
  | 'manual-ts';

type TaskDraft = {
  title: string;
  url: string;
  kind: 'Video' | 'Book' | 'Article' | 'Project' | 'Other';
  estimate: string;
  optional: boolean;
  dependencies: number[];
  bookLinkChoice: string; // '__auto__' | '__unlinked__' | String(book_id)
};

type PathEditDraft = {
  title: string;
  goal: string;
  daily_minutes: string;
};

type TutorTurn = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  tier?: 'fast' | 'deep';
  estimated_cost?: number | null;
  seconds?: number | null;
  savedAsNote?: boolean;
};

type TaskDropTarget = {
  taskId: number;
  position: 'before' | 'after';
};

const RESOURCE_KINDS: TaskDraft['kind'][] = ['Video', 'Book', 'Article', 'Project', 'Other'];

const blankTaskDraft = (): TaskDraft => ({
  title: '',
  url: '',
  kind: 'Video',
  estimate: '60',
  optional: false,
  dependencies: [],
  bookLinkChoice: '__auto__',
});

function truncateLabel(value: string, max = 28): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function getScrollBehavior(): ScrollBehavior {
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return 'auto';
  }
  return 'smooth';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

function computeReorderedTasks(
  list: LearningTask[],
  sourceId: number,
  targetId: number,
  position: 'before' | 'after',
): LearningTask[] | null {
  const fromIdx = list.findIndex((t) => t.id === sourceId);
  const targetIdx = list.findIndex((t) => t.id === targetId);
  if (fromIdx < 0 || targetIdx < 0 || fromIdx === targetIdx) return null;
  const next = [...list];
  const [moved] = next.splice(fromIdx, 1);
  const newTargetIdx = next.findIndex((t) => t.id === targetId);
  if (newTargetIdx < 0) return null;
  const insertIdx = position === 'before' ? newTargetIdx : newTargetIdx + 1;
  next.splice(insertIdx, 0, moved);
  if (next.every((t, i) => t.id === list[i].id)) return null;
  return next.map((t, idx) => ({ ...t, position: idx }));
}

export default function ContinuousLearning({
  visible,
  jumpCommand,
  onJumpHandled,
  onFocusModeChange,
  onOpenBookInReader,
}: {
  visible: boolean;
  jumpCommand?: LearningJumpCommand | null;
  onJumpHandled?: () => void;
  onFocusModeChange?: (active: boolean) => void;
  onOpenBookInReader?: (cmd: Omit<ReadingJumpCommand, 'seq'>) => void;
}) {
  const [paths, setPaths] = useState<LearningPathSummary[]>([]);
  const [pid, setPid] = useState(0);
  const [data, setData] = useState<LearningPathDetail | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Two-mode workspace state
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('overview');
  const [roadmapView, setRoadmapView] = useState<'map' | 'list'>('map');
  const [autoStartVideo, setAutoStartVideo] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [miniMapOpen, setMiniMapOpen] = useState(false);
  const [companionTab, setCompanionTab] = useState<CompanionTab>('notes');
  const [activePopover, setActivePopover] = useState<PopoverKind>(null);
  const [lockedNodeId, setLockedNodeId] = useState<number | null>(null);
  const [sessionNotesOpen, setSessionNotesOpen] = useState(false);

  // Path creation & editing
  const [newPathTitle, setNewPathTitle] = useState('');
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState<PathEditDraft>({
    title: '',
    goal: '',
    daily_minutes: '60',
  });

  // Resource progress & study logging
  const [resume, setResume] = useState('');
  const [notes, setNotes] = useState('');
  const [customMinutes, setCustomMinutes] = useState('');
  const [progressNotice, setProgressNotice] = useState('');
  const [manualTsInput, setManualTsInput] = useState('');

  // Video live-time bridge & timestamped notes
  const videoRef = useRef<LearningVideoHandle | null>(null);
  const noteInputRef = useRef<HTMLInputElement | null>(null);
  const overviewScrollYRef = useRef(0);
  const workspaceModeRef = useRef<WorkspaceMode>(workspaceMode);
  workspaceModeRef.current = workspaceMode;
  const [liveSeconds, setLiveSeconds] = useState(0);
  const [videoMeta, setVideoMeta] = useState<LearningVideoStatusInfo>({
    watching: false,
    savedSeconds: 0,
    status: '',
    error: '',
  });
  const [taskNotes, setTaskNotes] = useState<TaskNote[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [noteTimeInput, setNoteTimeInput] = useState('');
  const [noteTextInput, setNoteTextInput] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);

  // Contextual AI Tutor
  const [tutorTier, setTutorTier] = useState<'fast' | 'deep'>('fast');
  const [tutorPrompt, setTutorPrompt] = useState('');
  const [tutorBusy, setTutorBusy] = useState(false);
  const [tutorError, setTutorError] = useState('');
  const [tutorTurnsByTask, setTutorTurnsByTask] = useState<Record<number, TutorTurn[]>>({});

  // Task CRUD & drag-and-drop reordering
  const [includeOptional, setIncludeOptional] = useState(false);
  const [taskFormOpen, setTaskFormOpen] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [taskDraft, setTaskDraft] = useState<TaskDraft>(blankTaskDraft);
  const [libraryBooksList, setLibraryBooksList] = useState<LibraryBookSummary[]>([]);

  const [draggedTaskId, setDraggedTaskId] = useState<number | null>(null);
  const draggedTaskIdRef = useRef<number | null>(null);
  const [dropTarget, setDropTarget] = useState<TaskDropTarget | null>(null);
  const [reorderingTasks, setReorderingTasks] = useState(false);
  const [reorderAnnouncement, setReorderAnnouncement] = useState('');

  // Cmd+K / Today jump coordination refs
  const handledJumpSeqRef = useRef(0);
  const pendingJumpRef = useRef<{ pathId: number; taskId: number } | null>(null);
  const prevLoadedPidRef = useRef<number>(0);

  // App-level Focus Mode coordination (never stomps Courses when hidden)
  const effectiveFocusMode = visible && workspaceMode === 'watch' && focusMode;
  const prevFocusAppliedRef = useRef(false);

  useEffect(() => {
    if (workspaceMode !== 'watch' && focusMode) {
      setFocusMode(false);
    }
  }, [workspaceMode, focusMode]);

  useEffect(() => {
    if (!visible && focusMode) {
      setFocusMode(false);
    }
  }, [visible, focusMode]);

  useEffect(() => {
    if (effectiveFocusMode) {
      prevFocusAppliedRef.current = true;
      onFocusModeChange?.(true);
    } else if (prevFocusAppliedRef.current) {
      prevFocusAppliedRef.current = false;
      onFocusModeChange?.(false);
    }
  }, [effectiveFocusMode, onFocusModeChange]);

  useEffect(() => {
    return () => {
      if (prevFocusAppliedRef.current) {
        prevFocusAppliedRef.current = false;
        onFocusModeChange?.(false);
      }
    };
  }, [onFocusModeChange]);

  // Dismiss popovers on outside click
  useEffect(() => {
    if (!activePopover) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('.learning-popover-anchor') || target.closest('.learning-modal-card')) {
        return;
      }
      setActivePopover(null);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [activePopover]);

  const enterWatchMode = useCallback(
    (taskId: number, options?: { autoStart?: boolean }) => {
      const shouldAutoStart = options?.autoStart ?? true;
      if (workspaceModeRef.current === 'overview') {
        overviewScrollYRef.current = window.scrollY;
      }
      setLockedNodeId(null);
      setActivePopover(null);
      setSelectedTaskId(taskId);
      setAutoStartVideo(shouldAutoStart);
      setWorkspaceMode('watch');
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: 0, behavior: getScrollBehavior() });
      });
    },
    [],
  );

  const exitWatchMode = useCallback(() => {
    setMiniMapOpen(false);
    setActivePopover(null);
    setFocusMode(false);
    setAutoStartVideo(false);
    setWorkspaceMode('overview');
    const savedY = overviewScrollYRef.current;
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: savedY, behavior: getScrollBehavior() });
    });
  }, []);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const loadPathDetail = useCallback(
    async (targetPid = pid): Promise<LearningPathDetail | null> => {
      if (!targetPid) return null;
      const detail = await api<LearningPathDetail>(`/learning/paths/${targetPid}`);
      setData(detail);
      return detail;
    },
    [pid],
  );

  // Capture incoming jump commands (from Cmd+K Global Search or Today) -> transition directly to Watch Mode
  useEffect(() => {
    if (!visible || !jumpCommand || jumpCommand.seq === handledJumpSeqRef.current) return;
    handledJumpSeqRef.current = jumpCommand.seq;
    pendingJumpRef.current = { pathId: jumpCommand.pathId, taskId: jumpCommand.taskId };

    if (jumpCommand.pathId > 0) {
      if (pid === jumpCommand.pathId && data && data.id === jumpCommand.pathId) {
        if (data.tasks.some((t) => t.id === jumpCommand.taskId)) {
          enterWatchMode(jumpCommand.taskId, { autoStart: true });
        }
        pendingJumpRef.current = null;
        onJumpHandled?.();
      } else {
        setPid(jumpCommand.pathId);
      }
    } else if (data && data.tasks.some((t) => t.id === jumpCommand.taskId)) {
      enterWatchMode(jumpCommand.taskId, { autoStart: true });
      pendingJumpRef.current = null;
      onJumpHandled?.();
    }
  }, [visible, jumpCommand, pid, data, enterWatchMode, onJumpHandled]);

  // Load learning path list when tab becomes visible
  useEffect(() => {
    if (!visible) return;
    let active = true;
    api<LearningPathSummary[]>('/learning/paths')
      .then((list) => {
        if (!active) return;
        setPaths(list);
        setPid((old) => {
          const pendingPid = pendingJumpRef.current?.pathId || 0;
          if (pendingPid && list.some((p) => p.id === pendingPid)) return pendingPid;
          if (list.some((p) => p.id === old)) return old;
          return list[0]?.id || 0;
        });
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [visible]);

  // Load selected path detail
  useEffect(() => {
    if (!visible || !pid) {
      if (visible && !pid) setData(null);
      return;
    }
    let active = true;
    setTaskFormOpen(false);
    setEditingPath(false);
    setLockedNodeId(null);
    setActivePopover(null);

    const hasMatchingJump =
      pendingJumpRef.current !== null &&
      (pendingJumpRef.current.pathId === pid || pendingJumpRef.current.pathId === 0);
    const pidChanged = prevLoadedPidRef.current !== 0 && prevLoadedPidRef.current !== pid;
    prevLoadedPidRef.current = pid;
    if (pidChanged && !hasMatchingJump) {
      setSelectedTaskId(0);
    }

    api<LearningPathDetail>(`/learning/paths/${pid}`)
      .then((detail) => {
        if (!active) return;
        setData(detail);
        const pending = pendingJumpRef.current;
        if (pending && (pending.pathId === detail.id || pending.pathId === 0)) {
          if (detail.tasks.some((t) => t.id === pending.taskId)) {
            enterWatchMode(pending.taskId, { autoStart: true });
          }
          pendingJumpRef.current = null;
          onJumpHandled?.();
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      active = false;
    };
  }, [pid, visible, enterWatchMode, onJumpHandled]);

  const tasks = data?.tasks || [];
  const byId = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  const isTaskReady = useCallback(
    (task: LearningTask) => task.dependencies.every((depId) => Boolean(byId.get(depId)?.done)),
    [byId],
  );

  const coreTasks = useMemo(() => tasks.filter((t) => !t.optional), [tasks]);
  const completedCoreCount = useMemo(
    () => coreTasks.filter((t) => Boolean(t.done)).length,
    [coreTasks],
  );

  const readyQueue = useMemo(
    () => tasks.filter((t) => !t.done && isTaskReady(t) && (includeOptional || !t.optional)),
    [tasks, isTaskReady, includeOptional],
  );

  const nextTask = useMemo(
    () => readyQueue.find((t) => t.playback_seconds > 0 || t.resume || t.notes) || readyQueue[0],
    [readyQueue],
  );

  const current =
    (selectedTaskId ? byId.get(selectedTaskId) : undefined) || nextTask || tasks[0] || null;
  const currentReady = current ? isTaskReady(current) : false;
  const currentVideoId = current && current.kind === 'Video' ? youtubeId(current.url) : null;
  const currentIsYouTube = Boolean(currentVideoId);

  // Topological order & direct graph connections for Watch Mode navigation
  const topoLayout = useMemo(() => computeLearningMapLayout(tasks), [tasks]);
  const topoTasks = useMemo(
    () => topoLayout.nodes.map((n) => byId.get(n.task.id)).filter((t): t is LearningTask => Boolean(t)),
    [topoLayout.nodes, byId],
  );

  const currentTopoIndex = current ? topoTasks.findIndex((t) => t.id === current.id) : -1;
  const prevSeqTask = currentTopoIndex > 0 ? topoTasks[currentTopoIndex - 1] : null;
  const nextSeqTask =
    currentTopoIndex >= 0 && currentTopoIndex < topoTasks.length - 1
      ? topoTasks[currentTopoIndex + 1]
      : null;

  const directPrereqs = useMemo(() => {
    if (!current) return [];
    return (topoLayout.prereqsOf.get(current.id) || [])
      .map((id) => byId.get(id))
      .filter((t): t is LearningTask => Boolean(t));
  }, [current, topoLayout.prereqsOf, byId]);

  const directUnlocks = useMemo(() => {
    if (!current) return [];
    return (topoLayout.dependentsOf.get(current.id) || [])
      .map((id) => byId.get(id))
      .filter((t): t is LearningTask => Boolean(t));
  }, [current, topoLayout.dependentsOf, byId]);

  const lockedTask = lockedNodeId ? byId.get(lockedNodeId) || null : null;

  // Sync per-task form fields & timestamped notes when active task changes
  useEffect(() => {
    setResume(current?.resume || '');
    setNotes(current?.notes || '');
    setLiveSeconds(current?.playback_seconds || 0);
    setVideoMeta({
      watching: Boolean(autoStartVideo && current && current.kind === 'Video' && youtubeId(current.url)),
      savedSeconds: current?.playback_seconds || 0,
      status: '',
      error: '',
    });
    setNoteTimeInput('');
    setNoteTextInput('');
    setProgressNotice('');
    setTutorError('');
    setSessionNotesOpen(Boolean(current && !(current.kind === 'Video' && youtubeId(current.url))));

    if (!visible || !current) {
      setTaskNotes([]);
      return;
    }
    let active = true;
    setNotesLoading(true);
    api<TaskNote[]>(`/learning/tasks/${current.id}/notes`)
      .then((rows) => {
        if (active) setTaskNotes(rows);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setNotesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [current?.id, visible]);

  const updateLocalNoteCount = (taskId: number, count: number) => {
    setData((old) =>
      old
        ? {
            ...old,
            tasks: old.tasks.map((t) => (t.id === taskId ? { ...t, notes_count: count } : t)),
          }
        : old,
    );
  };

  async function saveProgressForTask(
    targetTask: LearningTask,
    done: boolean,
    minutes = 0,
    opts?: { advanceOnComplete?: boolean; overrideResume?: string; overrideNotes?: string },
  ) {
    await api(`/learning/tasks/${targetTask.id}/progress`, 'POST', {
      done,
      resume: opts?.overrideResume ?? (targetTask.id === current?.id ? resume : targetTask.resume),
      notes: opts?.overrideNotes ?? (targetTask.id === current?.id ? notes : targetTask.notes),
      minutes,
    });
    const detail = await loadPathDetail();
    if (minutes > 0) {
      setProgressNotice(`Logged +${minutes}m`);
      return;
    }
    if (done && !targetTask.done) {
      setProgressNotice('Marked complete');
      if (opts?.advanceOnComplete && detail) {
        const updatedById = new Map(detail.tasks.map((t) => [t.id, t]));
        const readyCheck = (t: LearningTask) =>
          t.dependencies.every((depId) => Boolean(updatedById.get(depId)?.done));
        const unlockedNext = detail.tasks.find(
          (t) => !t.done && readyCheck(t) && t.dependencies.includes(targetTask.id),
        );
        const fallbackNext = detail.tasks.find(
          (t) => !t.done && readyCheck(t) && (includeOptional || !t.optional),
        );
        const nextUp = unlockedNext || fallbackNext;
        if (nextUp) {
          enterWatchMode(nextUp.id, { autoStart: true });
        } else {
          setSelectedTaskId(targetTask.id);
        }
      }
      return;
    }
    setProgressNotice('Saved');
  }

  async function logStudyMinutes(minutes: number) {
    const target =
      (workspaceMode === 'watch' && current && currentReady ? current : null) ||
      nextTask ||
      tasks.find((t) => isTaskReady(t)) ||
      null;
    if (!target || minutes <= 0) return;
    await runAction(async () => {
      await saveProgressForTask(target, Boolean(target.done), minutes);
      setCustomMinutes('');
    });
  }

  const handleCaptureTimestampNote = useCallback(() => {
    if (!current) return;
    const sec = currentIsYouTube
      ? (videoRef.current?.getCurrentSeconds() ?? liveSeconds)
      : liveSeconds;
    setLiveSeconds(sec);
    setCompanionTab('notes');
    setNoteTimeInput(timestamp(sec));
    window.requestAnimationFrame(() => {
      noteInputRef.current?.focus();
    });
  }, [current, currentIsYouTube, liveSeconds]);

  // Keyboard shortcuts (Esc, M, F, N, [, ])
  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"][aria-label="Global search"]')) return;

      const editable = isEditableTarget(e.target);

      if (e.key === 'Escape') {
        if (taskFormOpen) {
          e.preventDefault();
          setTaskFormOpen(false);
          return;
        }
        if (editingPath) {
          e.preventDefault();
          setEditingPath(false);
          return;
        }
        if (activePopover !== null) {
          e.preventDefault();
          setActivePopover(null);
          return;
        }
        if (miniMapOpen) {
          e.preventDefault();
          setMiniMapOpen(false);
          return;
        }
        if (lockedNodeId !== null) {
          e.preventDefault();
          setLockedNodeId(null);
          return;
        }
        if (!editable && workspaceMode === 'watch') {
          e.preventDefault();
          exitWatchMode();
        }
        return;
      }

      if (editable) return;
      if (taskFormOpen || editingPath) return;

      if (workspaceMode === 'watch') {
        const lower = e.key.toLowerCase();
        if (lower === 'm') {
          e.preventDefault();
          setActivePopover(null);
          setMiniMapOpen((open) => !open);
        } else if (lower === 'f') {
          e.preventDefault();
          setFocusMode((f) => !f);
        } else if (lower === 'n') {
          e.preventDefault();
          handleCaptureTimestampNote();
        } else if (e.key === '[' && prevSeqTask) {
          e.preventDefault();
          enterWatchMode(prevSeqTask.id, {
            autoStart: isTaskReady(prevSeqTask) || Boolean(prevSeqTask.done),
          });
        } else if (e.key === ']' && nextSeqTask) {
          e.preventDefault();
          enterWatchMode(nextSeqTask.id, {
            autoStart: isTaskReady(nextSeqTask) || Boolean(nextSeqTask.done),
          });
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    visible,
    workspaceMode,
    taskFormOpen,
    editingPath,
    activePopover,
    miniMapOpen,
    lockedNodeId,
    prevSeqTask,
    nextSeqTask,
    isTaskReady,
    exitWatchMode,
    enterWatchMode,
    handleCaptureTimestampNote,
  ]);

  async function handleAddTaskNote(e: React.FormEvent) {
    e.preventDefault();
    if (!current) return;
    const cleaned = noteTextInput.trim();
    if (!cleaned) return;

    let parsedSeconds: number | null = null;
    if (noteTimeInput.trim()) {
      const parsed = parseTimestamp(noteTimeInput);
      if (parsed === null) {
        setError('Use a valid timestamp like 1:30 or 1:05:20, or leave blank for a general note.');
        return;
      }
      parsedSeconds = parsed;
    }

    setNoteBusy(true);
    setError('');
    try {
      const created = await api<TaskNote>(`/learning/tasks/${current.id}/notes`, 'POST', {
        seconds: parsedSeconds,
        text: cleaned,
      });
      setTaskNotes((old) => {
        const next = [...old, created].sort((a, b) => {
          if (a.seconds === null && b.seconds === null) return a.id - b.id;
          if (a.seconds === null) return 1;
          if (b.seconds === null) return -1;
          return a.seconds - b.seconds || a.id - b.id;
        });
        updateLocalNoteCount(current.id, next.length);
        return next;
      });
      setNoteTextInput('');
      setNoteTimeInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setNoteBusy(false);
    }
  }

  async function handleDeleteTaskNote(noteId: number) {
    if (!current) return;
    setNoteBusy(true);
    setError('');
    try {
      await api(`/learning/notes/${noteId}`, 'DELETE');
      setTaskNotes((old) => {
        const next = old.filter((n) => n.id !== noteId);
        updateLocalNoteCount(current.id, next.length);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setNoteBusy(false);
    }
  }

  function handleJumpToNoteTimestamp(seconds: number) {
    if (!current) return;
    setLiveSeconds(seconds);
    if (currentIsYouTube && currentReady && videoRef.current) {
      videoRef.current.seekTo(seconds);
      return;
    }
    setResume(timestamp(seconds));
  }

  async function handleSaveManualTimestamp(e: React.FormEvent) {
    e.preventDefault();
    if (!current) return;
    const parsed = parseTimestamp(manualTsInput);
    if (parsed === null) {
      setError('Enter seconds, m:ss, or h:mm:ss.');
      return;
    }
    setError('');
    if (videoRef.current) {
      videoRef.current.setManualSeconds(parsed);
    } else {
      await runAction(async () => {
        await api(`/learning/tasks/${current.id}/playback`, 'PUT', {
          seconds: parsed,
          url: current.url,
        });
        setLiveSeconds(parsed);
        await loadPathDetail();
      });
    }
    setActivePopover(null);
  }

  // AI Tutor handlers
  const activeTutorTurns = current ? tutorTurnsByTask[current.id] || [] : [];

  async function handleAskTutor(e: React.FormEvent) {
    e.preventDefault();
    if (!current) return;
    const prompt = tutorPrompt.trim();
    if (!prompt) return;

    const currentSec = currentIsYouTube
      ? (videoRef.current?.getCurrentSeconds() ?? liveSeconds)
      : liveSeconds > 0
        ? liveSeconds
        : null;

    const historyPayload = activeTutorTurns.slice(-10).map((turn) => ({
      role: turn.role,
      content: turn.content,
    }));

    const userTurn: TutorTurn = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: prompt,
    };

    setTutorBusy(true);
    setTutorError('');
    setTutorPrompt('');
    setTutorTurnsByTask((prev) => ({
      ...prev,
      [current.id]: [...(prev[current.id] || []), userTurn],
    }));

    try {
      const res = await api<{
        task_id: number;
        text: string;
        model: string;
        tier: 'fast' | 'deep';
        estimated_cost: number | null;
        seconds: number | null;
      }>(`/learning/tasks/${current.id}/tutor`, 'POST', {
        prompt,
        tier: tutorTier,
        allow_cloud: true,
        history: historyPayload,
        current_seconds: currentSec,
      });

      const assistantTurn: TutorTurn = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: res.text,
        model: res.model,
        tier: res.tier,
        estimated_cost: res.estimated_cost,
        seconds: res.seconds,
      };
      setTutorTurnsByTask((prev) => ({
        ...prev,
        [current.id]: [...(prev[current.id] || []), assistantTurn],
      }));
    } catch (err) {
      setTutorError(err instanceof Error ? err.message : String(err));
    } finally {
      setTutorBusy(false);
    }
  }

  async function handleSaveTutorTurnAsNote(turn: TutorTurn) {
    if (!current || turn.savedAsNote) return;
    setNoteBusy(true);
    setError('');
    try {
      const noteSec =
        turn.seconds !== undefined && turn.seconds !== null
          ? turn.seconds
          : currentIsYouTube
            ? (videoRef.current?.getCurrentSeconds() ?? liveSeconds)
            : null;
      const created = await api<TaskNote>(`/learning/tasks/${current.id}/notes`, 'POST', {
        seconds: noteSec,
        text: turn.content,
      });
      setTaskNotes((old) => {
        const next = [...old, created].sort((a, b) => {
          if (a.seconds === null && b.seconds === null) return a.id - b.id;
          if (a.seconds === null) return 1;
          if (b.seconds === null) return -1;
          return a.seconds - b.seconds || a.id - b.id;
        });
        updateLocalNoteCount(current.id, next.length);
        return next;
      });
      setTutorTurnsByTask((prev) => ({
        ...prev,
        [current.id]: (prev[current.id] || []).map((item) =>
          item.id === turn.id ? { ...item, savedAsNote: true } : item,
        ),
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setNoteBusy(false);
    }
  }

  // Path CRUD
  function openEditPath() {
    if (!data) return;
    setActivePopover(null);
    setPathDraft({
      title: data.title,
      goal: data.goal,
      daily_minutes: String(data.daily_minutes || 60),
    });
    setEditingPath(true);
  }

  async function handleCreatePath(e: React.FormEvent) {
    e.preventDefault();
    if (!newPathTitle.trim()) return;
    await runAction(async () => {
      const created = await api<{ id: number }>('/learning/paths', 'POST', {
        title: newPathTitle.trim(),
        goal: '',
        daily_minutes: 60,
      });
      const updatedPaths = await api<LearningPathSummary[]>('/learning/paths');
      setPaths(updatedPaths);
      setPid(created.id);
      setNewPathTitle('');
      setActivePopover(null);
      setWorkspaceMode('overview');
    });
  }

  async function handleSavePathEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;
    const mins = Math.max(5, Math.min(600, Math.round(Number(pathDraft.daily_minutes) || 60)));
    await runAction(async () => {
      await api(`/learning/paths/${data.id}`, 'PUT', {
        title: pathDraft.title,
        goal: pathDraft.goal,
        daily_minutes: mins,
      });
      const updatedPaths = await api<LearningPathSummary[]>('/learning/paths');
      setPaths(updatedPaths);
      await loadPathDetail(data.id);
      setEditingPath(false);
    });
  }

  async function handleDeleteCurrentPath() {
    if (!data) return;
    const deletingId = data.id;
    await runAction(async () => {
      await api(`/learning/paths/${deletingId}`, 'DELETE');
      const remaining = await api<LearningPathSummary[]>('/learning/paths');
      setPaths(remaining);
      setEditingPath(false);
      setActivePopover(null);
      setSelectedTaskId(0);
      setWorkspaceMode('overview');
      if (remaining.length > 0) {
        setPid(remaining[0].id);
      } else {
        setPid(0);
        setData(null);
      }
    });
  }

  // Task CRUD
  function openTaskForm(task?: LearningTask) {
    setActivePopover(null);
    setEditingTaskId(task?.id ?? null);
    const linkChoice = task?.linked_book_id
      ? String(task.linked_book_id)
      : task?.book_link_suppressed
        ? '__unlinked__'
        : '__auto__';
    setTaskDraft(
      task
        ? {
            title: task.title,
            url: task.url,
            kind: RESOURCE_KINDS.includes(task.kind as TaskDraft['kind'])
              ? (task.kind as TaskDraft['kind'])
              : 'Other',
            estimate: String(task.estimate || 60),
            optional: Boolean(task.optional),
            dependencies: [...task.dependencies],
            bookLinkChoice: linkChoice,
          }
        : blankTaskDraft(),
    );
    setTaskFormOpen(true);
    void api<LibraryBookSummary[]>('/books/summary')
      .then((list) => setLibraryBooksList(list))
      .catch(() => {});
  }

  async function handleSaveTask(e: React.FormEvent) {
    e.preventDefault();
    if (!pid) return;
    const parsedEst = Math.max(1, Math.min(100000, Math.round(Number(taskDraft.estimate) || 60)));
    await runAction(async () => {
      const isBook = taskDraft.kind === 'Book';
      const linkedBookId =
        isBook && taskDraft.bookLinkChoice !== '__auto__' && taskDraft.bookLinkChoice !== '__unlinked__'
          ? taskDraft.bookLinkChoice
          : null;
      const bookLinkSuppressed = isBook && taskDraft.bookLinkChoice === '__unlinked__';
      const payload = {
        title: taskDraft.title,
        url: taskDraft.url.trim(),
        kind: taskDraft.kind,
        estimate: parsedEst,
        optional: taskDraft.optional,
        dependencies: taskDraft.dependencies,
        linked_book_id: linkedBookId,
        book_link_suppressed: bookLinkSuppressed,
      };
      if (editingTaskId) {
        await api(`/learning/tasks/${editingTaskId}`, 'PUT', payload);
      } else {
        await api(`/learning/paths/${pid}/tasks`, 'POST', payload);
      }
      setTaskFormOpen(false);
      await loadPathDetail();
    });
  }

  async function handleQuickLinkBook(task: LearningTask, bookId: number) {
    await runAction(async () => {
      await api(`/learning/tasks/${task.id}`, 'PUT', {
        title: task.title,
        url: task.url,
        kind: task.kind,
        estimate: task.estimate,
        optional: Boolean(task.optional),
        dependencies: task.dependencies,
        linked_book_id: String(bookId),
        book_link_suppressed: false,
      });
      await loadPathDetail();
    });
  }

  function handleOpenLibraryBook(task: LearningTask, mode: 'reader' | 'dossier') {
    const lib = task.library_book;
    if (!lib || !data || !onOpenBookInReader) return;
    onOpenBookInReader({
      bookId: lib.book_id,
      mode,
      returnTo: {
        page: 'learning',
        pathId: data.id,
        taskId: task.id,
        label: `Continuous Learning · ${data.title}`,
      },
    });
  }

  async function handleDeleteTask(task: LearningTask) {
    await runAction(async () => {
      await api(`/learning/tasks/${task.id}`, 'DELETE');
      if (selectedTaskId === task.id) {
        setSelectedTaskId(0);
        if (workspaceMode === 'watch') {
          setWorkspaceMode('overview');
        }
      }
      if (lockedNodeId === task.id) {
        setLockedNodeId(null);
      }
      setActivePopover(null);
      await loadPathDetail();
    });
  }

  // Smart Map node click behavior
  const handleOverviewMapNodeClick = useCallback(
    (taskId: number) => {
      const task = byId.get(taskId);
      if (!task) return;
      if (task.done || isTaskReady(task)) {
        enterWatchMode(task.id, { autoStart: true });
      } else {
        setActivePopover(null);
        setLockedNodeId(task.id);
      }
    },
    [byId, isTaskReady, enterWatchMode],
  );

  // Drag-and-Drop + Keyboard Reordering with Optimistic Update & Rollback
  const clearDragState = () => {
    draggedTaskIdRef.current = null;
    setDraggedTaskId(null);
    setDropTarget(null);
  };

  const commitReorder = async (
    nextTasks: LearningTask[],
    moved?: { id: number; title: string; newIndex: number },
  ) => {
    if (!data || reorderingTasks) return;
    const previousData = data;
    const orderedIds = nextTasks.map((t) => t.id);

    setError('');
    setReorderingTasks(true);
    setData({ ...data, tasks: nextTasks });
    if (moved) {
      setReorderAnnouncement(
        `Moved ${moved.title} to position ${moved.newIndex + 1} of ${nextTasks.length}.`,
      );
    }

    try {
      await api(`/learning/paths/${data.id}/order`, 'PUT', { ids: orderedIds });
      await loadPathDetail(data.id);
    } catch (err) {
      setData(previousData);
      setError(`Failed to reorder resources: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setReorderingTasks(false);
    }
  };

  const resolveDropPosition = (
    e: React.DragEvent<HTMLElement>,
    sourceId: number,
    targetId: number,
  ): 'before' | 'after' => {
    const rect = e.currentTarget.getBoundingClientRect();
    const midpoint = rect.top + rect.height / 2;
    const fromIdx = tasks.findIndex((t) => t.id === sourceId);
    const toIdx = tasks.findIndex((t) => t.id === targetId);
    if (Math.abs(e.clientY - midpoint) <= 1 && fromIdx >= 0 && toIdx >= 0) {
      return fromIdx < toIdx ? 'after' : 'before';
    }
    return e.clientY < midpoint ? 'before' : 'after';
  };

  const handleTaskDragStart = (e: React.DragEvent<HTMLElement>, taskId: number) => {
    if (busy || reorderingTasks || tasks.length < 2) {
      e.preventDefault();
      return;
    }
    draggedTaskIdRef.current = taskId;
    setDraggedTaskId(taskId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(taskId));
  };

  const handleTaskDragOver = (e: React.DragEvent<HTMLElement>, targetTaskId: number) => {
    const sourceId = draggedTaskIdRef.current;
    if (sourceId === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (sourceId === targetTaskId) {
      if (dropTarget !== null) setDropTarget(null);
      return;
    }
    const position = resolveDropPosition(e, sourceId, targetTaskId);
    const preview = computeReorderedTasks(tasks, sourceId, targetTaskId, position);
    if (!preview) {
      if (dropTarget !== null) setDropTarget(null);
      return;
    }
    if (dropTarget?.taskId !== targetTaskId || dropTarget.position !== position) {
      setDropTarget({ taskId: targetTaskId, position });
    }
  };

  const handleTaskDragLeave = (e: React.DragEvent<HTMLElement>, targetTaskId: number) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    if (dropTarget?.taskId === targetTaskId) {
      setDropTarget(null);
    }
  };

  const handleTaskDrop = (e: React.DragEvent<HTMLElement>, targetTaskId: number) => {
    e.preventDefault();
    const rawId = Number(e.dataTransfer.getData('text/plain'));
    const sourceId =
      draggedTaskIdRef.current ?? (Number.isInteger(rawId) && rawId > 0 ? rawId : null);
    if (sourceId === null) {
      clearDragState();
      return;
    }
    const position =
      dropTarget?.taskId === targetTaskId
        ? dropTarget.position
        : resolveDropPosition(e, sourceId, targetTaskId);
    const next = computeReorderedTasks(tasks, sourceId, targetTaskId, position);
    clearDragState();
    if (!next) return;
    const movedIdx = next.findIndex((t) => t.id === sourceId);
    const moved = movedIdx >= 0 ? next[movedIdx] : undefined;
    void commitReorder(
      next,
      moved ? { id: moved.id, title: moved.title, newIndex: movedIdx } : undefined,
    );
  };

  const handleTaskKeyDown = (e: React.KeyboardEvent<HTMLElement>, idx: number) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    if (busy || reorderingTasks || tasks.length < 2) return;
    const targetIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= tasks.length) return;
    e.preventDefault();
    const next = [...tasks];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    const normalized = next.map((t, i) => ({ ...t, position: i }));
    void commitReorder(normalized, { id: moved.id, title: moved.title, newIndex: targetIdx });
    window.requestAnimationFrame(() => {
      const handle = document.querySelector<HTMLElement>(
        `[data-learning-task-id="${moved.id}"] .learning-drag-handle`,
      );
      handle?.focus();
    });
  };

  const dailyTarget = data?.daily_minutes || 60;
  const todayMinutes = data?.today_minutes || 0;
  const pacePct = Math.min(100, Math.round((todayMinutes / Math.max(1, dailyTarget)) * 100));
  const paceMet = todayMinutes >= dailyTarget;
  const canLogStudyTime = Boolean(
    (workspaceMode === 'watch' && current && currentReady) ||
      nextTask ||
      tasks.some((t) => isTaskReady(t)),
  );

  const currentStatusBadge = current
    ? current.done
      ? { label: 'Completed', cls: 'good' }
      : !currentReady
        ? { label: 'Locked', cls: 'neutral' }
        : current.optional
          ? { label: 'Optional', cls: 'neutral learning-optional-pill' }
          : { label: 'Ready', cls: 'learning-ready-pill' }
    : null;

  const connectionsLabel = (() => {
    const parts: string[] = [];
    if (directPrereqs.length > 0) parts.push(`Prereqs (${directPrereqs.length})`);
    if (directUnlocks.length > 0) parts.push(`Unlocks (${directUnlocks.length})`);
    return parts.join(' · ');
  })();

  const renderPacePopoverBody = (includeGoal: boolean) => (
    <div className="learning-pace-popover-body">
      {includeGoal && data && (
        <div className="learning-popover-goal">
          <span className="eyebrow">LEARNING GOAL</span>
          <p className={data.goal ? '' : 'muted'}>
            {data.goal || 'Set a goal and daily study target in Path settings.'}
          </p>
          <p className="muted learning-popover-stats">
            {completedCoreCount} of {coreTasks.length} core completed · {readyQueue.length} ready
            {data.total_minutes > 0 ? ` · ${data.total_minutes}m total` : ''}
          </p>
        </div>
      )}

      <div className={`learning-pace-summary${paceMet ? ' is-met' : ''}`}>
        <div className="learning-pace-head">
          <span className="eyebrow">DAILY PACE</span>
          <strong data-testid="learning-daily-pace-detail">
            {todayMinutes} / {dailyTarget} min today
          </strong>
        </div>
        <div
          className="learning-pace-track"
          role="progressbar"
          aria-label="Daily study pace"
          aria-valuenow={todayMinutes}
          aria-valuemin={0}
          aria-valuemax={dailyTarget}
        >
          <span className="learning-pace-fill" style={{ width: `${pacePct}%` }} />
        </div>
        <small className="muted">
          {paceMet
            ? 'Daily target reached — steady momentum.'
            : `${Math.max(0, dailyTarget - todayMinutes)} min remaining today`}
        </small>
      </div>

      <div className="learning-quick-log" aria-label="Log study minutes">
        <span className="muted">Quick log</span>
        <div className="learning-study-log-controls">
          <button
            type="button"
            className="secondary"
            disabled={busy || !canLogStudyTime}
            onClick={() => void logStudyMinutes(15)}
          >
            +15m
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy || !canLogStudyTime}
            onClick={() => void logStudyMinutes(30)}
          >
            +30m
          </button>
          <form
            className="learning-custom-minutes-form"
            onSubmit={(e) => {
              e.preventDefault();
              const mins = Math.round(Number(customMinutes));
              if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
                setError('Enter study minutes between 1 and 1440.');
                return;
              }
              void logStudyMinutes(mins);
            }}
          >
            <input
              type="number"
              min={1}
              max={1440}
              aria-label="Custom study minutes"
              placeholder="Min"
              value={customMinutes}
              onChange={(e) => setCustomMinutes(e.target.value)}
              disabled={busy || !canLogStudyTime}
            />
            <button
              className="secondary"
              disabled={busy || !canLogStudyTime || !customMinutes.trim()}
            >
              Log
            </button>
          </form>
        </div>
      </div>
    </div>
  );

  return (
    <main
      className={`learning-page learning-mode-${workspaceMode}${focusMode ? ' is-focus' : ''}`}
      data-workspace-mode={workspaceMode}
    >
      {error && (
        <div className="learning-error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="reader-quiet" onClick={() => setError('')}>
            Dismiss
          </button>
        </div>
      )}

      {workspaceMode === 'overview' ? (
        /* ==================== OVERVIEW MODE (MAP-FIRST STUDIO) ==================== */
        <div className="learning-mode-view learning-overview-shell" key="overview">
          <h1 className="sr-only">Continuous Learning</h1>

          <header className="learning-studio-bar" aria-label="Continuous Learning controls">
            <div className="learning-studio-bar-left">
              <div className="learning-path-select-wrap">
                <label htmlFor="learning-path-select" className="sr-only">
                  Learning path
                </label>
                <select
                  id="learning-path-select"
                  className="learning-path-select"
                  disabled={busy || paths.length === 0}
                  value={pid}
                  onChange={(e) => setPid(Number(e.target.value))}
                >
                  {paths.length === 0 ? (
                    <option value={0}>No learning paths yet</option>
                  ) : (
                    paths.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))
                  )}
                </select>
              </div>

              {data && (
                <div className="learning-popover-anchor">
                  <button
                    type="button"
                    className={`learning-pace-pill${paceMet ? ' is-met' : ''}${
                      activePopover === 'pace' ? ' is-open' : ''
                    }`}
                    aria-expanded={activePopover === 'pace'}
                    aria-haspopup="dialog"
                    data-testid="learning-pace-pill"
                    onClick={() =>
                      setActivePopover((curr) => (curr === 'pace' ? null : 'pace'))
                    }
                  >
                    <span className="learning-pace-pill-text">
                      {completedCoreCount}/{coreTasks.length} core ·{' '}
                      <strong data-testid="learning-daily-pace">
                        {todayMinutes}/{dailyTarget}m today
                      </strong>
                    </span>
                    <span className="learning-mini-bar" aria-hidden="true">
                      <span style={{ width: `${pacePct}%` }} />
                    </span>
                  </button>

                  {activePopover === 'pace' && (
                    <div
                      className="learning-popover learning-popover-left"
                      role="dialog"
                      aria-label="Goal and daily study pace"
                    >
                      {renderPacePopoverBody(true)}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="learning-studio-bar-right">
              {data && (
                <>
                  <div className="learning-segmented" role="tablist" aria-label="Roadmap view">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={roadmapView === 'map'}
                      className={roadmapView === 'map' ? 'is-active' : ''}
                      onClick={() => setRoadmapView('map')}
                    >
                      Map
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={roadmapView === 'list'}
                      className={roadmapView === 'list' ? 'is-active' : ''}
                      onClick={() => {
                        setLockedNodeId(null);
                        setRoadmapView('list');
                      }}
                    >
                      List
                    </button>
                  </div>

                  {nextTask && (
                    <button
                      type="button"
                      className="learning-continue-cta"
                      title={`Continue: ${nextTask.title}`}
                      onClick={() => enterWatchMode(nextTask.id, { autoStart: true })}
                    >
                      Continue: {truncateLabel(nextTask.title, 24)} →
                    </button>
                  )}

                  <button
                    type="button"
                    className="secondary learning-add-res-btn"
                    onClick={() => openTaskForm()}
                  >
                    ＋ Add resource
                  </button>
                </>
              )}

              <div className="learning-popover-anchor">
                <button
                  type="button"
                  className={`secondary learning-icon-btn${
                    activePopover === 'path-settings' ? ' is-open' : ''
                  }`}
                  aria-label="Path settings"
                  aria-expanded={activePopover === 'path-settings'}
                  aria-haspopup="dialog"
                  onClick={() =>
                    setActivePopover((curr) =>
                      curr === 'path-settings' ? null : 'path-settings',
                    )
                  }
                >
                  ⋯
                </button>

                {activePopover === 'path-settings' && (
                  <div
                    className="learning-popover learning-popover-right learning-settings-popover"
                    role="dialog"
                    aria-label="Path settings"
                  >
                    {data && (
                      <button
                        type="button"
                        className="learning-menu-item"
                        disabled={busy}
                        onClick={openEditPath}
                      >
                        Edit path
                      </button>
                    )}

                    <form
                      className="learning-popover-new-path"
                      onSubmit={(e) => void handleCreatePath(e)}
                    >
                      <span className="eyebrow">NEW LEARNING PATH</span>
                      <div className="learning-popover-inline-row">
                        <input
                          aria-label="New path title"
                          placeholder="New learning path"
                          value={newPathTitle}
                          onChange={(e) => setNewPathTitle(e.target.value)}
                        />
                        <button disabled={busy || !newPathTitle.trim()}>Add path</button>
                      </div>
                    </form>

                    <label className="tutor-consent learning-popover-checkbox">
                      <input
                        type="checkbox"
                        checked={includeOptional}
                        onChange={(e) => setIncludeOptional(e.target.checked)}
                      />{' '}
                      Include optional resources in recommendations
                    </label>

                    {data && (
                      <div className="learning-popover-danger-zone">
                        <ConfirmDeleteButton
                          label="Delete path"
                          confirmLabel="Confirm delete"
                          itemName={data.title}
                          disabled={busy}
                          onConfirm={handleDeleteCurrentPath}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </header>

          <div className="sr-only" role="status" aria-live="polite">
            {reorderAnnouncement}
          </div>

          {!data ? (
            <section className="panel learning-empty-studio">
              <h2>Start a learning path</h2>
              <p className="muted">
                Map out courses, lectures, books, and projects with clear prerequisites.
              </p>
              <form
                className="learning-empty-path-form"
                onSubmit={(e) => void handleCreatePath(e)}
              >
                <input
                  aria-label="New path title"
                  placeholder="e.g., Systems & Compilers"
                  value={newPathTitle}
                  onChange={(e) => setNewPathTitle(e.target.value)}
                />
                <button disabled={busy || !newPathTitle.trim()}>Create path</button>
              </form>
            </section>
          ) : tasks.length === 0 ? (
            <section className="panel learning-empty-studio">
              <h2>No resources in {data.title} yet</h2>
              <p className="muted">
                Add your first video, book, article, or project to build your roadmap.
              </p>
              <button type="button" onClick={() => openTaskForm()}>
                ＋ Add resource
              </button>
            </section>
          ) : roadmapView === 'map' ? (
            <section className="learning-map-frame" aria-label="Interactive learning map">
              <LearningMap
                tasks={tasks}
                selectedTaskId={lockedNodeId}
                nextTaskId={nextTask?.id ?? null}
                pathKey={data.id}
                variant="full"
                onSelectTask={handleOverviewMapNodeClick}
              />

              {lockedTask && (
                <div
                  className="learning-locked-popover"
                  role="dialog"
                  aria-label="Locked resource prerequisites"
                >
                  <div className="learning-locked-popover-head">
                    <div className="learning-locked-popover-title">
                      <span className="pill neutral">Locked</span>
                      <strong>{lockedTask.title}</strong>
                    </div>
                    <button
                      type="button"
                      className="reader-quiet learning-locked-close"
                      aria-label="Close prerequisite popover"
                      onClick={() => setLockedNodeId(null)}
                    >
                      ×
                    </button>
                  </div>

                  <div className="learning-locked-prereqs">
                    <span className="muted learning-locked-label">Finish first:</span>
                    <div className="learning-prereq-chips">
                      {lockedTask.dependencies.map((depId) => {
                        const dep = byId.get(depId);
                        if (!dep) return null;
                        const depReady = isTaskReady(dep);
                        return (
                          <button
                            key={dep.id}
                            type="button"
                            className={`learning-prereq-chip${
                              dep.done ? ' is-done' : depReady ? ' is-ready' : ' is-locked'
                            }`}
                            onClick={() => {
                              if (dep.done || depReady) {
                                enterWatchMode(dep.id, { autoStart: true });
                              } else {
                                setLockedNodeId(dep.id);
                              }
                            }}
                          >
                            <span aria-hidden="true">{dep.done ? '✓' : depReady ? '→' : '·'}</span>
                            <span>{dep.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="learning-locked-popover-actions">
                    {lockedTask.library_book && onOpenBookInReader && (
                      <button
                        type="button"
                        className={lockedTask.library_book.has_digital_copy ? 'learning-read-btn' : 'secondary'}
                        onClick={() =>
                          handleOpenLibraryBook(
                            lockedTask,
                            lockedTask.library_book!.has_digital_copy ? 'reader' : 'dossier',
                          )
                        }
                      >
                        {lockedTask.library_book.has_digital_copy
                          ? 'Read in Books →'
                          : 'Attach copy'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="reader-quiet"
                      onClick={() => enterWatchMode(lockedTask.id, { autoStart: false })}
                    >
                      View details
                    </button>
                    <button
                      type="button"
                      className="reader-quiet"
                      onClick={() => openTaskForm(lockedTask)}
                    >
                      Edit
                    </button>
                  </div>
                </div>
              )}
            </section>
          ) : (
            <section className="panel learning-list-panel" aria-label="Learning Roadmap">
              <div className="learning-task-list" aria-label="Learning resources list">
                {tasks.map((task, idx) => {
                  const ready = isTaskReady(task);
                  const isUpNext = nextTask?.id === task.id;
                  const isDragging = draggedTaskId === task.id;
                  const isDropBefore =
                    dropTarget?.taskId === task.id && dropTarget.position === 'before';
                  const isDropAfter =
                    dropTarget?.taskId === task.id && dropTarget.position === 'after';

                  return (
                    <article
                      key={task.id}
                      data-learning-task-id={task.id}
                      draggable={!busy && !reorderingTasks && tasks.length > 1}
                      onDragStart={(e) => handleTaskDragStart(e, task.id)}
                      onDragOver={(e) => handleTaskDragOver(e, task.id)}
                      onDragLeave={(e) => handleTaskDragLeave(e, task.id)}
                      onDrop={(e) => handleTaskDrop(e, task.id)}
                      onDragEnd={clearDragState}
                      className={`learning-task${task.done ? ' learning-done' : ''}${
                        isUpNext ? ' is-selected' : ''
                      }${isDragging ? ' is-dragging' : ''}${
                        isDropBefore ? ' is-drop-before' : ''
                      }${isDropAfter ? ' is-drop-after' : ''}`}
                    >
                      <button
                        type="button"
                        className="learning-drag-handle"
                        aria-label={`Reorder ${task.title}. Drag or press Alt+Up or Alt+Down.`}
                        title="Drag to reorder, or use Alt+↑ / Alt+↓"
                        disabled={busy || reorderingTasks || tasks.length < 2}
                        onKeyDown={(e) => handleTaskKeyDown(e, idx)}
                      >
                        ⋮⋮
                      </button>

                      <div className="learning-task-main">
                        <div className="learning-task-pills">
                          <span
                            className={`pill ${
                              task.done ? 'good' : ready ? 'learning-ready-pill' : 'neutral'
                            }`}
                          >
                            {task.done ? 'Completed' : ready ? 'Ready' : 'Locked'}
                          </span>
                          {isUpNext && !task.done && (
                            <span className="pill learning-upnext-pill">Up Next</span>
                          )}
                          {Boolean(task.optional) && (
                            <span className="pill neutral learning-optional-pill">Optional</span>
                          )}
                          {task.notes_count > 0 && (
                            <span className="pill neutral">
                              {task.notes_count} {task.notes_count === 1 ? 'note' : 'notes'}
                            </span>
                          )}
                          {task.library_book && (
                            <span
                              className={`pill ${
                                task.library_book.has_digital_copy
                                  ? 'learning-library-pill'
                                  : 'neutral'
                              }`}
                            >
                              {task.library_book.has_digital_copy && task.library_book.file_format
                                ? `In Library · ${task.library_book.file_format.toUpperCase()}`
                                : 'In Library'}
                              {task.library_book.progress_pct > 0
                                ? ` · ${Math.round(task.library_book.progress_pct)}%`
                                : ''}
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          className="learning-task-title"
                          disabled={busy}
                          onClick={() =>
                            enterWatchMode(task.id, { autoStart: ready || Boolean(task.done) })
                          }
                          onKeyDown={(e) => handleTaskKeyDown(e, idx)}
                        >
                          {idx + 1}. {task.title}
                        </button>

                        <p className="muted learning-task-meta">
                          {task.kind}
                          {task.playback_seconds > 0 && !task.done
                            ? ` · Resume at ${timestamp(task.playback_seconds)}`
                            : ''}
                          {task.total_minutes > 0 ? ` · ${task.total_minutes}m logged` : ''}
                        </p>

                        {task.dependencies.length > 0 && (
                          <small>
                            Requires:{' '}
                            {task.dependencies
                              .map(
                                (depId) =>
                                  `${byId.get(depId)?.done ? '✓ ' : ''}${
                                    byId.get(depId)?.title || 'Unknown'
                                  }`,
                              )
                              .join('; ')}
                          </small>
                        )}
                      </div>

                      <div className="learning-task-actions">
                        {task.library_book && onOpenBookInReader && (
                          <button
                            type="button"
                            className={
                              task.library_book.has_digital_copy ? 'learning-read-btn' : 'secondary'
                            }
                            disabled={busy}
                            onClick={() =>
                              handleOpenLibraryBook(
                                task,
                                task.library_book!.has_digital_copy ? 'reader' : 'dossier',
                              )
                            }
                          >
                            {task.library_book.has_digital_copy ? 'Read' : 'Attach copy'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => openTaskForm(task)}
                        >
                          Edit
                        </button>
                        <ConfirmDeleteButton
                          label="Delete"
                          confirmLabel="Confirm delete"
                          itemName={task.title}
                          disabled={busy}
                          onConfirm={() => void handleDeleteTask(task)}
                        />
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      ) : (
        /* ==================== WATCH / VIDEO FOCUS MODE ==================== */
        <div className="learning-mode-view learning-watch-shell" key="watch">
          {data && current ? (
            <>
              <header className="learning-watch-topbar" aria-label="Watch workspace controls">
                {/* Left: Back to Map + Breadcrumb + Status Pill */}
                <div className="learning-watch-topbar-left">
                  <button
                    type="button"
                    className="secondary learning-back-btn"
                    title="Back to Map (Esc)"
                    onClick={exitWatchMode}
                  >
                    ← Map
                  </button>

                  <div className="learning-watch-breadcrumb">
                    <span className="learning-breadcrumb-path" title={data.title}>
                      {data.title}
                    </span>
                    <span className="learning-breadcrumb-sep" aria-hidden="true">
                      ›
                    </span>
                    <h1
                      className="learning-breadcrumb-title"
                      data-testid="learning-theater-title"
                      title={current.title}
                    >
                      {current.title}
                    </h1>
                  </div>

                  {currentStatusBadge && (
                    <span className={`pill ${currentStatusBadge.cls}`}>
                      {currentStatusBadge.label}
                    </span>
                  )}
                </div>

                {/* Center-Right: Tree Navigation (Prev/Next, Prereqs/Unlocks, Mini-Map) */}
                <div className="learning-watch-topbar-nav">
                  <div className="learning-seq-group" role="group" aria-label="Sequence navigation">
                    <button
                      type="button"
                      className="secondary learning-compact-btn"
                      disabled={!prevSeqTask}
                      title={
                        prevSeqTask
                          ? `Previous: ${prevSeqTask.title} ([)`
                          : 'First resource in path'
                      }
                      aria-label={prevSeqTask ? `Previous: ${prevSeqTask.title}` : 'Previous resource'}
                      onClick={() =>
                        prevSeqTask &&
                        enterWatchMode(prevSeqTask.id, {
                          autoStart: isTaskReady(prevSeqTask) || Boolean(prevSeqTask.done),
                        })
                      }
                    >
                      ‹ Prev
                    </button>
                    <button
                      type="button"
                      className="secondary learning-compact-btn"
                      disabled={!nextSeqTask}
                      title={
                        nextSeqTask
                          ? `Next: ${nextSeqTask.title} (])`
                          : 'Last resource in path'
                      }
                      aria-label={nextSeqTask ? `Next: ${nextSeqTask.title}` : 'Next resource'}
                      onClick={() =>
                        nextSeqTask &&
                        enterWatchMode(nextSeqTask.id, {
                          autoStart: isTaskReady(nextSeqTask) || Boolean(nextSeqTask.done),
                        })
                      }
                    >
                      Next ›
                    </button>
                  </div>

                  {connectionsLabel && (
                    <div className="learning-popover-anchor">
                      <button
                        type="button"
                        className={`secondary learning-compact-btn${
                          activePopover === 'connections' ? ' is-open' : ''
                        }`}
                        aria-expanded={activePopover === 'connections'}
                        aria-haspopup="dialog"
                        onClick={() =>
                          setActivePopover((curr) =>
                            curr === 'connections' ? null : 'connections',
                          )
                        }
                      >
                        {connectionsLabel}
                      </button>

                      {activePopover === 'connections' && (
                        <div
                          className="learning-popover learning-popover-right learning-connections-popover"
                          role="dialog"
                          aria-label="Connected resources"
                        >
                          {directPrereqs.length > 0 && (
                            <div className="learning-conn-section">
                              <span className="eyebrow">PREREQUISITES</span>
                              {directPrereqs.map((dep) => {
                                const depReady = isTaskReady(dep);
                                return (
                                  <button
                                    key={dep.id}
                                    type="button"
                                    className="learning-conn-item"
                                    onClick={() =>
                                      enterWatchMode(dep.id, {
                                        autoStart: depReady || Boolean(dep.done),
                                      })
                                    }
                                  >
                                    <span
                                      className={`concept-map-dot ${
                                        dep.done
                                          ? 'is-mastered'
                                          : depReady
                                            ? 'is-learning'
                                            : 'is-locked-dot'
                                      }`}
                                      aria-hidden="true"
                                    />
                                    <span className="learning-conn-title">{dep.title}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {directUnlocks.length > 0 && (
                            <div className="learning-conn-section">
                              <span className="eyebrow">UNLOCKS</span>
                              {directUnlocks.map((dep) => {
                                const depReady = isTaskReady(dep);
                                return (
                                  <button
                                    key={dep.id}
                                    type="button"
                                    className="learning-conn-item"
                                    onClick={() =>
                                      enterWatchMode(dep.id, {
                                        autoStart: depReady || Boolean(dep.done),
                                      })
                                    }
                                  >
                                    <span
                                      className={`concept-map-dot ${
                                        dep.done
                                          ? 'is-mastered'
                                          : depReady
                                            ? 'is-learning'
                                            : 'is-locked-dot'
                                      }`}
                                      aria-hidden="true"
                                    />
                                    <span className="learning-conn-title">{dep.title}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    className={`secondary learning-compact-btn${miniMapOpen ? ' is-active-toggle' : ''}`}
                    aria-pressed={miniMapOpen}
                    title="Toggle Mini-Map (M)"
                    onClick={() => {
                      setActivePopover(null);
                      setMiniMapOpen((o) => !o);
                    }}
                  >
                    Mini-Map
                  </button>
                </div>

                {/* Rightmost: Pace Pill + Complete & Next + Focus + Overflow */}
                <div className="learning-watch-topbar-actions">
                  <div className="learning-popover-anchor">
                    <button
                      type="button"
                      className={`learning-pace-pill learning-pace-pill-compact${
                        paceMet ? ' is-met' : ''
                      }${activePopover === 'watch-pace' ? ' is-open' : ''}`}
                      aria-expanded={activePopover === 'watch-pace'}
                      aria-haspopup="dialog"
                      data-testid="learning-daily-pace"
                      title="Daily study pace & quick log"
                      onClick={() =>
                        setActivePopover((curr) =>
                          curr === 'watch-pace' ? null : 'watch-pace',
                        )
                      }
                    >
                      {todayMinutes}/{dailyTarget}m
                    </button>

                    {activePopover === 'watch-pace' && (
                      <div
                        className="learning-popover learning-popover-right"
                        role="dialog"
                        aria-label="Daily study pace"
                      >
                        {renderPacePopoverBody(false)}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    className={current.done ? 'secondary learning-compact-btn' : 'learning-compact-btn'}
                    disabled={busy || !currentReady}
                    onClick={() =>
                      void runAction(() =>
                        saveProgressForTask(current, !current.done, 0, {
                          advanceOnComplete: !current.done,
                        }),
                      )
                    }
                  >
                    {current.done ? 'Reopen' : 'Complete & Next →'}
                  </button>

                  <button
                    type="button"
                    className={`secondary learning-compact-btn${focusMode ? ' is-active-toggle' : ''}`}
                    aria-pressed={focusMode}
                    title="Toggle distraction-free Focus Mode (F)"
                    onClick={() => setFocusMode((f) => !f)}
                  >
                    Focus
                  </button>

                  <div className="learning-popover-anchor">
                    <button
                      type="button"
                      className={`secondary learning-icon-btn${
                        activePopover === 'watch-overflow' || activePopover === 'manual-ts'
                          ? ' is-open'
                          : ''
                      }`}
                      aria-label="Resource actions"
                      aria-expanded={activePopover === 'watch-overflow'}
                      aria-haspopup="menu"
                      onClick={() =>
                        setActivePopover((curr) =>
                          curr === 'watch-overflow' ? null : 'watch-overflow',
                        )
                      }
                    >
                      ⋯
                    </button>

                    {activePopover === 'watch-overflow' && (
                      <div
                        className="learning-popover learning-popover-right learning-overflow-menu"
                        role="menu"
                        aria-label="Resource actions"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          className="learning-menu-item"
                          disabled={busy}
                          onClick={() => openTaskForm(current)}
                        >
                          Edit resource
                        </button>

                        {currentIsYouTube && currentReady && (
                          <button
                            type="button"
                            role="menuitem"
                            className="learning-menu-item"
                            onClick={() => {
                              setManualTsInput(timestamp(liveSeconds));
                              setActivePopover('manual-ts');
                            }}
                          >
                            Set manual timestamp
                          </button>
                        )}

                        {currentIsYouTube && currentVideoId ? (
                          <a
                            role="menuitem"
                            className="learning-menu-item"
                            href={watchUrl(currentVideoId, liveSeconds)}
                            target="_blank"
                            rel="noreferrer"
                            onClick={() => setActivePopover(null)}
                          >
                            Open on YouTube ↗
                          </a>
                        ) : current.url ? (
                          <a
                            role="menuitem"
                            className="learning-menu-item"
                            href={current.url}
                            target="_blank"
                            rel="noreferrer"
                            onClick={() => setActivePopover(null)}
                          >
                            Open resource ↗
                          </a>
                        ) : null}

                        <div className="learning-popover-danger-zone">
                          <ConfirmDeleteButton
                            label="Delete resource"
                            confirmLabel="Confirm delete"
                            itemName={current.title}
                            disabled={busy}
                            onConfirm={() => void handleDeleteTask(current)}
                          />
                        </div>
                      </div>
                    )}

                    {activePopover === 'manual-ts' && (
                      <div
                        className="learning-popover learning-popover-right learning-manual-ts-popover"
                        role="dialog"
                        aria-label="Set manual timestamp"
                      >
                        <span className="eyebrow">MANUAL TIMESTAMP</span>
                        <form
                          className="learning-bookmark-form"
                          onSubmit={(e) => void handleSaveManualTimestamp(e)}
                        >
                          <input
                            aria-label="Video timestamp"
                            value={manualTsInput}
                            onChange={(e) => setManualTsInput(e.target.value)}
                            placeholder="12:40"
                            autoFocus
                          />
                          <button type="submit">Save</button>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setActivePopover(null)}
                          >
                            Cancel
                          </button>
                        </form>
                      </div>
                    )}
                  </div>
                </div>
              </header>

              {/* Above-the-Fold 2-Column Theater Grid (1.8fr Video Stage | 1fr Tabbed Companion) */}
              <div className="learning-watch-grid">
                <section className="learning-watch-stage" aria-label="Video Stage">
                  {currentIsYouTube && currentReady ? (
                    visible && (
                      <LearningVideo
                        ref={videoRef}
                        key={`${current.id}:${current.url}`}
                        taskId={current.id}
                        url={current.url}
                        seconds={current.playback_seconds}
                        autoStart={autoStartVideo}
                        onTimeUpdate={(sec) => setLiveSeconds(sec)}
                        onStatusChange={setVideoMeta}
                        onSaved={(savedSec) => {
                          setLiveSeconds(savedSec);
                          setData((old) =>
                            old
                              ? {
                                  ...old,
                                  tasks: old.tasks.map((t) =>
                                    t.id === current.id && t.url === current.url
                                      ? { ...t, playback_seconds: savedSec }
                                      : t,
                                  ),
                                }
                              : old,
                          );
                        }}
                      />
                    )
                  ) : current.kind === 'Book' && current.library_book ? (
                    <div
                      className="learning-resource-stage-card learning-book-stage-card"
                      data-testid="learning-book-stage-card"
                    >
                      <div className="learning-book-stage-head">
                        <div>
                          <span className="eyebrow">
                            BOOK · IN LIBRARY
                            {current.library_book.has_digital_copy && current.library_book.file_format
                              ? ` · ${current.library_book.file_format.toUpperCase()}`
                              : ''}
                          </span>
                          <h2>{current.library_book.title || current.title}</h2>
                          {current.library_book.author && (
                            <p className="muted">{current.library_book.author}</p>
                          )}
                        </div>
                        <span
                          className={`pill ${
                            current.library_book.has_digital_copy
                              ? 'learning-library-pill'
                              : 'neutral'
                          }`}
                        >
                          {current.library_book.status}
                        </span>
                      </div>

                      <div className="learning-book-progress-wrap">
                        <div className="learning-book-progress-meta">
                          <span>
                            {current.library_book.total_pages > 0
                              ? `p. ${current.library_book.current_page} / ${current.library_book.total_pages}`
                              : 'Reading progress'}
                            {' · '}
                            {Math.round(current.library_book.progress_pct)}%
                          </span>
                          {current.library_book.chapter_label && (
                            <span className="muted">{current.library_book.chapter_label}</span>
                          )}
                        </div>
                        <div className="learning-book-progress-track">
                          <div
                            className="learning-book-progress-fill"
                            style={{
                              width: `${Math.min(100, Math.round(current.library_book.progress_pct))}%`,
                            }}
                          />
                        </div>
                      </div>

                      {!currentReady && (
                        <div className="learning-book-prereq-note">
                          <p className="muted">
                            Prerequisites pending — you can still read your owned copy in Books anytime.
                          </p>
                          <div className="learning-prereq-chips">
                            {current.dependencies.map((depId) => {
                              const dep = byId.get(depId);
                              if (!dep) return null;
                              const depReady = isTaskReady(dep);
                              return (
                                <button
                                  key={dep.id}
                                  type="button"
                                  className={`learning-prereq-chip${
                                    dep.done ? ' is-done' : depReady ? ' is-ready' : ' is-locked'
                                  }`}
                                  onClick={() =>
                                    enterWatchMode(dep.id, {
                                      autoStart: depReady || Boolean(dep.done),
                                    })
                                  }
                                >
                                  <span aria-hidden="true">
                                    {dep.done ? '✓' : depReady ? '→' : '·'}
                                  </span>
                                  <span>{dep.title}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="learning-book-stage-actions">
                        {onOpenBookInReader && (
                          <button
                            type="button"
                            className="learning-read-btn"
                            onClick={() =>
                              handleOpenLibraryBook(
                                current,
                                current.library_book!.has_digital_copy ? 'reader' : 'dossier',
                              )
                            }
                          >
                            {current.library_book.has_digital_copy
                              ? 'Read in Books →'
                              : 'Attach Digital Copy →'}
                          </button>
                        )}
                        {current.url && (
                          <a
                            className="learning-open-link"
                            href={current.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Open publisher link ↗
                          </a>
                        )}
                        <button
                          type="button"
                          className="reader-quiet"
                          onClick={() => openTaskForm(current)}
                        >
                          Link different book
                        </button>
                      </div>
                    </div>
                  ) : current.url && currentReady ? (
                    <div className="learning-resource-stage-card">
                      <div>
                        <span className="eyebrow">{current.kind.toUpperCase()}</span>
                        <h2>{current.title}</h2>
                        <p className="muted">{current.url}</p>
                      </div>
                      {current.kind === 'Book' &&
                        current.match_candidates &&
                        current.match_candidates.length > 0 && (
                          <div className="learning-book-candidates">
                            <span className="muted">
                              Multiple matching books found in Reading &amp; Ideas — link one:
                            </span>
                            <div className="learning-prereq-chips">
                              {current.match_candidates.map((cand) => (
                                <button
                                  key={cand.book_id}
                                  type="button"
                                  className="secondary"
                                  onClick={() => void handleQuickLinkBook(current, cand.book_id)}
                                >
                                  Link “{cand.title}”
                                  {cand.author ? ` (${cand.author})` : ''}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      <a
                        className="learning-open-link"
                        href={current.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open resource ↗
                      </a>
                    </div>
                  ) : !currentReady ? (
                    <div className="learning-locked-stage-card">
                      <span className="eyebrow">PREREQUISITES REQUIRED</span>
                      <h2>{current.title}</h2>
                      <p className="muted">
                        Finish these prerequisites first to unlock this resource:
                      </p>
                      <div className="learning-prereq-chips">
                        {current.dependencies.map((depId) => {
                          const dep = byId.get(depId);
                          if (!dep) return null;
                          const depReady = isTaskReady(dep);
                          return (
                            <button
                              key={dep.id}
                              type="button"
                              className={`learning-prereq-chip${
                                dep.done ? ' is-done' : depReady ? ' is-ready' : ' is-locked'
                              }`}
                              onClick={() =>
                                enterWatchMode(dep.id, {
                                  autoStart: depReady || Boolean(dep.done),
                                })
                              }
                            >
                              <span aria-hidden="true">{dep.done ? '✓' : depReady ? '→' : '·'}</span>
                              <span>{dep.title}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="learning-resource-stage-card">
                      <div>
                        <span className="eyebrow">{current.kind.toUpperCase()}</span>
                        <h2>{current.title}</h2>
                        <p className="muted">
                          No link attached yet. Use ⋯ → Edit resource to add a URL.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Slim Single-Row Utility Bar (~36px) directly beneath player */}
                  <div className="learning-stage-utility-bar">
                    <div className="learning-stage-utility-left">
                      {currentIsYouTube && currentReady ? (
                        <>
                          <span
                            className="muted learning-autosave-label"
                            role="status"
                            data-testid="learning-video-status"
                          >
                            {videoMeta.status
                              ? videoMeta.status
                              : videoMeta.savedSeconds > 0
                                ? `Autosaved ${timestamp(videoMeta.savedSeconds)}`
                                : 'Ready to watch'}
                          </span>
                          <button
                            type="button"
                            className="reader-quiet learning-utility-quiet"
                            onClick={() =>
                              videoMeta.watching
                                ? videoRef.current?.closePlayer()
                                : videoRef.current?.openPlayer()
                            }
                          >
                            {videoMeta.watching ? 'Close player' : 'Open player'}
                          </button>
                        </>
                      ) : (
                        <span className="muted learning-autosave-label">
                          {current.kind}
                          {current.total_minutes > 0 ? ` · ${current.total_minutes}m logged` : ''}
                        </span>
                      )}

                      {progressNotice && (
                        <span className="learning-utility-notice" role="status">
                          {progressNotice}
                        </span>
                      )}
                    </div>

                    <div className="learning-stage-utility-right">
                      <button
                        type="button"
                        className="secondary learning-utility-btn"
                        disabled={noteBusy}
                        title="Add timestamped note (N)"
                        onClick={handleCaptureTimestampNote}
                      >
                        + Note at {timestamp(liveSeconds)}
                      </button>

                      <button
                        type="button"
                        className="reader-quiet learning-utility-quiet"
                        aria-expanded={sessionNotesOpen}
                        onClick={() => setSessionNotesOpen((o) => !o)}
                      >
                        Session notes &amp; resume {sessionNotesOpen ? '▴' : '▾'}
                      </button>
                    </div>
                  </div>

                  {sessionNotesOpen && (
                    <div className="learning-session-notes-panel">
                      <div className="learning-progress-fields">
                        <label>
                          Resume position
                          <input
                            value={resume}
                            onChange={(e) => setResume(e.target.value)}
                            placeholder="Chapter, page, or next coding step (optional)"
                          />
                        </label>
                        <label>
                          Notes / next action
                          <textarea
                            rows={2}
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            placeholder="High-level takeaway or where to pick up next session"
                          />
                        </label>
                      </div>
                      <div className="action-row">
                        <button
                          type="button"
                          disabled={busy || !currentReady}
                          onClick={() =>
                            void runAction(() =>
                              saveProgressForTask(current, Boolean(current.done)),
                            )
                          }
                        >
                          Save progress
                        </button>
                      </div>
                    </div>
                  )}
                </section>

                {/* Right: Calm Tabbed Companion Sidebar (Notes | AI Tutor) */}
                <aside className="learning-companion" aria-label="Study companion">
                  <div className="learning-companion-tabs" role="tablist" aria-label="Companion tabs">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={companionTab === 'notes'}
                      className={`learning-companion-tab${companionTab === 'notes' ? ' is-active' : ''}`}
                      onClick={() => setCompanionTab('notes')}
                    >
                      Notes <span className="learning-tab-count">{taskNotes.length}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={companionTab === 'tutor'}
                      className={`learning-companion-tab${companionTab === 'tutor' ? ' is-active' : ''}`}
                      onClick={() => setCompanionTab('tutor')}
                    >
                      AI Tutor
                    </button>
                  </div>

                  {companionTab === 'notes' ? (
                    <div className="learning-companion-pane" role="tabpanel" aria-label="Study notes">
                      <form
                        className="learning-note-composer"
                        onSubmit={(e) => void handleAddTaskNote(e)}
                      >
                        <input
                          aria-label="Note timestamp"
                          className="learning-note-ts-input"
                          placeholder={currentIsYouTube ? timestamp(liveSeconds) : 'mm:ss'}
                          value={noteTimeInput}
                          onChange={(e) => setNoteTimeInput(e.target.value)}
                          disabled={noteBusy}
                        />
                        <input
                          ref={noteInputRef}
                          aria-label="Timestamped note text"
                          className="learning-note-text-input"
                          placeholder="Capture an insight, formula, or question…"
                          value={noteTextInput}
                          onChange={(e) => setNoteTextInput(e.target.value)}
                          disabled={noteBusy}
                        />
                        <button
                          className="learning-note-save-btn"
                          disabled={noteBusy || !noteTextInput.trim()}
                        >
                          Save
                        </button>
                      </form>

                      <div className="learning-notes-list">
                        {notesLoading ? (
                          <p className="muted">Loading notes…</p>
                        ) : taskNotes.length === 0 ? (
                          <p className="muted learning-notes-empty">
                            Press <kbd>N</kbd> or click <strong>+ Note at {timestamp(liveSeconds)}</strong>{' '}
                            to anchor key moments. Click any saved timestamp to jump back.
                          </p>
                        ) : (
                          taskNotes.map((note) => (
                            <article key={note.id} className="learning-note-card">
                              <div className="learning-note-card-head">
                                {note.seconds !== null ? (
                                  <button
                                    type="button"
                                    className="learning-note-ts-pill"
                                    title={`Jump video to ${timestamp(note.seconds)}`}
                                    onClick={() => handleJumpToNoteTimestamp(note.seconds!)}
                                  >
                                    [{timestamp(note.seconds)}]
                                  </button>
                                ) : (
                                  <span className="pill neutral">Note</span>
                                )}
                                <button
                                  type="button"
                                  className="reader-quiet learning-note-delete"
                                  aria-label={`Delete note ${note.text.slice(0, 32)}`}
                                  disabled={noteBusy}
                                  onClick={() => void handleDeleteTaskNote(note.id)}
                                >
                                  Delete
                                </button>
                              </div>
                              <div className="learning-note-body">
                                <MathText>{note.text}</MathText>
                              </div>
                            </article>
                          ))
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="learning-companion-pane" role="tabpanel" aria-label="AI Tutor">
                      <div className="learning-tutor-tier-row">
                        <div className="learning-segmented" role="group" aria-label="Tutor depth">
                          <button
                            type="button"
                            aria-pressed={tutorTier === 'fast'}
                            className={tutorTier === 'fast' ? 'is-active' : ''}
                            onClick={() => setTutorTier('fast')}
                          >
                            Fast
                          </button>
                          <button
                            type="button"
                            aria-pressed={tutorTier === 'deep'}
                            className={tutorTier === 'deep' ? 'is-active' : ''}
                            onClick={() => setTutorTier('deep')}
                          >
                            Deep
                          </button>
                        </div>
                        {activeTutorTurns.length > 0 && (
                          <button
                            type="button"
                            className="reader-quiet"
                            disabled={tutorBusy}
                            onClick={() =>
                              setTutorTurnsByTask((prev) => ({
                                ...prev,
                                [current.id]: [],
                              }))
                            }
                          >
                            Clear
                          </button>
                        )}
                      </div>

                      <div className="learning-tutor-thread" aria-label="AI Tutor conversation">
                        {activeTutorTurns.length === 0 ? (
                          <p className="muted learning-notes-empty">
                            Ask a question scoped to <strong>{current.title}</strong> and your
                            notes.
                          </p>
                        ) : (
                          activeTutorTurns.map((turn) => (
                            <div
                              key={turn.id}
                              className={`learning-tutor-msg is-${turn.role}`}
                            >
                              <div className="learning-tutor-msg-head">
                                <span className="eyebrow">
                                  {turn.role === 'user' ? 'YOU' : 'AI TUTOR'}
                                </span>
                                {turn.model && (
                                  <span className="muted learning-tutor-meta">
                                    {turn.model}
                                    {typeof turn.estimated_cost === 'number'
                                      ? ` · $${turn.estimated_cost.toFixed(4)}`
                                      : ''}
                                  </span>
                                )}
                              </div>
                              <div className="learning-tutor-msg-content">
                                <MathText>{turn.content}</MathText>
                              </div>
                              {turn.role === 'assistant' && (
                                <div className="learning-tutor-msg-actions">
                                  <button
                                    type="button"
                                    className="secondary"
                                    disabled={noteBusy || Boolean(turn.savedAsNote)}
                                    onClick={() => void handleSaveTutorTurnAsNote(turn)}
                                  >
                                    {turn.savedAsNote ? 'Saved to notes ✓' : 'Save as note'}
                                  </button>
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>

                      {tutorError && (
                        <p className="error" role="alert">
                          {tutorError}
                        </p>
                      )}

                      <form
                        className="learning-tutor-form"
                        onSubmit={(e) => void handleAskTutor(e)}
                      >
                        <textarea
                          rows={2}
                          aria-label="Ask Continuous Learning AI Tutor"
                          placeholder={`Ask about ${current.title}…`}
                          value={tutorPrompt}
                          onChange={(e) => setTutorPrompt(e.target.value)}
                          disabled={tutorBusy}
                        />
                        <div className="action-row">
                          <button disabled={tutorBusy || !tutorPrompt.trim()}>
                            {tutorBusy ? 'Thinking…' : 'Ask Tutor'}
                          </button>
                        </div>
                      </form>
                    </div>
                  )}
                </aside>
              </div>

              {/* Non-Jumping Slide-Over Mini-Map Drawer */}
              {miniMapOpen && (
                <>
                  <div
                    className="learning-drawer-backdrop"
                    aria-hidden="true"
                    onClick={() => setMiniMapOpen(false)}
                  />
                  <aside
                    className="learning-minimap-drawer"
                    role="dialog"
                    aria-label="Mini-Map navigation drawer"
                  >
                    <div className="learning-minimap-drawer-head">
                      <div>
                        <span className="eyebrow">ROADMAP JUMP</span>
                        <h2>{data.title}</h2>
                      </div>
                      <button
                        type="button"
                        className="secondary learning-compact-btn"
                        onClick={() => setMiniMapOpen(false)}
                      >
                        Close
                      </button>
                    </div>
                    <div className="learning-minimap-drawer-body">
                      <LearningMap
                        tasks={tasks}
                        selectedTaskId={current.id}
                        nextTaskId={nextTask?.id ?? null}
                        variant="drawer"
                        pathKey={`drawer-${data.id}-${current.id}`}
                        onSelectTask={(tid) => {
                          const target = byId.get(tid);
                          setMiniMapOpen(false);
                          enterWatchMode(tid, {
                            autoStart: target ? isTaskReady(target) || Boolean(target.done) : true,
                          });
                        }}
                      />
                    </div>
                  </aside>
                </>
              )}
            </>
          ) : (
            <section className="panel learning-empty-studio">
              <h2>No resource selected</h2>
              <button type="button" onClick={exitWatchMode}>
                ← Back to Map
              </button>
            </section>
          )}
        </div>
      )}

      {/* ==================== NON-JUMPING OVERLAY MODALS ==================== */}
      {editingPath && data && (
        <div
          className="learning-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingPath(false);
          }}
        >
          <form
            className="panel learning-modal-card"
            role="dialog"
            aria-label="Edit learning path"
            onSubmit={(e) => void handleSavePathEdit(e)}
          >
            <div className="learning-section-head">
              <h3>Edit learning path</h3>
              <button
                type="button"
                className="reader-quiet"
                onClick={() => setEditingPath(false)}
              >
                Cancel
              </button>
            </div>
            <div className="learning-form-grid">
              <label>
                Path title
                <input
                  required
                  value={pathDraft.title}
                  onChange={(e) => setPathDraft({ ...pathDraft, title: e.target.value })}
                />
              </label>
              <label>
                Daily study target (minutes)
                <input
                  type="number"
                  min={5}
                  max={600}
                  required
                  value={pathDraft.daily_minutes}
                  onChange={(e) => setPathDraft({ ...pathDraft, daily_minutes: e.target.value })}
                />
              </label>
            </div>
            <label>
              Learning goal
              <textarea
                rows={3}
                value={pathDraft.goal}
                onChange={(e) => setPathDraft({ ...pathDraft, goal: e.target.value })}
                placeholder="What do you want to build or understand by finishing this path?"
              />
            </label>
            <div className="action-row">
              <button disabled={busy || !pathDraft.title.trim()}>Save path</button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => setEditingPath(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {taskFormOpen && (
        <div
          className="learning-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTaskFormOpen(false);
          }}
        >
          <form
            className="panel learning-modal-card learning-modal-wide"
            role="dialog"
            aria-label={editingTaskId ? 'Edit resource' : 'Add resource'}
            onSubmit={(e) => void handleSaveTask(e)}
          >
            <div className="learning-section-head">
              <h3>{editingTaskId ? 'Edit resource' : 'Add resource'}</h3>
              <button
                type="button"
                className="reader-quiet"
                onClick={() => setTaskFormOpen(false)}
              >
                Cancel
              </button>
            </div>
            <div className="learning-form-grid">
              <label>
                Title
                <input
                  required
                  value={taskDraft.title}
                  onChange={(e) => setTaskDraft({ ...taskDraft, title: e.target.value })}
                />
              </label>
              <label>
                Resource link
                <input
                  type="url"
                  placeholder="https://…"
                  value={taskDraft.url}
                  onChange={(e) => setTaskDraft({ ...taskDraft, url: e.target.value })}
                />
              </label>
              <label>
                Type
                <select
                  value={taskDraft.kind}
                  onChange={(e) =>
                    setTaskDraft({
                      ...taskDraft,
                      kind: e.target.value as TaskDraft['kind'],
                    })
                  }
                >
                  {RESOURCE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {kind}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Estimated study budget (minutes)
                <input
                  type="number"
                  min={1}
                  max={100000}
                  value={taskDraft.estimate}
                  onChange={(e) => setTaskDraft({ ...taskDraft, estimate: e.target.value })}
                />
              </label>
            </div>

            <label className="tutor-consent">
              <input
                type="checkbox"
                checked={taskDraft.optional}
                onChange={(e) => setTaskDraft({ ...taskDraft, optional: e.target.checked })}
              />{' '}
              Optional resource
            </label>

            {taskDraft.kind === 'Book' && (
              <label>
                Linked Book in Reading &amp; Ideas
                <select
                  aria-label="Linked Book in Reading & Ideas"
                  value={taskDraft.bookLinkChoice}
                  onChange={(e) =>
                    setTaskDraft({ ...taskDraft, bookLinkChoice: e.target.value })
                  }
                >
                  <option value="__auto__">Automatic title match</option>
                  <option value="__unlinked__">Unlinked (do not auto-match)</option>
                  {libraryBooksList.map((b) => (
                    <option key={b.book_id} value={String(b.book_id)}>
                      {b.title}
                      {b.author ? ` — ${b.author}` : ''}
                      {b.has_digital_copy && b.file_format
                        ? ` [${b.file_format.toUpperCase()}]`
                        : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {tasks.filter((t) => t.id !== editingTaskId).length > 0 && (
              <fieldset>
                <legend>Prerequisites</legend>
                <div className="learning-prereq-grid">
                  {tasks
                    .filter((t) => t.id !== editingTaskId)
                    .map((t) => (
                      <label className="tutor-consent" key={t.id}>
                        <input
                          type="checkbox"
                          checked={taskDraft.dependencies.includes(t.id)}
                          onChange={(e) =>
                            setTaskDraft({
                              ...taskDraft,
                              dependencies: e.target.checked
                                ? [...taskDraft.dependencies, t.id]
                                : taskDraft.dependencies.filter((id) => id !== t.id),
                            })
                          }
                        />{' '}
                        {t.title}
                      </label>
                    ))}
                </div>
              </fieldset>
            )}

            <div className="action-row">
              <button disabled={busy}>Save resource</button>
              <button
                type="button"
                className="secondary"
                onClick={() => setTaskFormOpen(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
