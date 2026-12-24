import React, { useEffect, useRef, useState } from 'react';
import {
  api,
  computeLineDiff,
  ConfirmDeleteButton,
  LineDiffPreview,
  MathText,
  type DojoMode,
  type SparringPersona,
  type ToolEvent,
  type TutorCitation,
  type TutorProposal,
} from './academicShared';

export type TutorContext = {
  moduleId: number;
  kind: 'module' | 'section' | 'assignment' | 'dojo' | 'exercise';
  targetId: number;
  sessionId?: number;
  label: string;
  statement?: string;
  excerpt?: string;
  dojoMode?: DojoMode;
  suggestedPersona?: SparringPersona;
  attemptActive?: boolean;
};

export type TutorAttach = (
  context: TutorContext,
  excerpt?: string,
  answer?: string,
  mode?: 'explain' | 'hint' | 'feedback',
) => void;

export type TutorAttachment = {
  context: TutorContext;
  excerpt?: string;
  answer?: string;
  mode?: 'explain' | 'hint' | 'feedback';
  sequence: number;
};

export type TutorRemediation = {
  taskId: number;
  moduleId: number;
  sectionId: number | null;
  severity: string;
  conceptTitle: string;
  errorTag: string;
  reason: string;
  prerequisiteTitle?: string | null;
  sequence: number;
};

type TutorTurn = {
  id: number;
  question: string;
  answer: string;
  mode: string;
  persona?: SparringPersona;
  hint_level?: number;
  tool_events?: ToolEvent[];
  citations?: TutorCitation[];
  grounded?: boolean;
  created?: string;
  scope?: string;
};

type NoteKind = 'Explanation' | 'Note' | 'Misconception';

type LearningNoteRecord = {
  id: number;
  scope: string;
  text: string;
  created: string;
  kind: NoteKind;
};

const PERSONA_LABELS: Record<SparringPersona, string> = {
  standard_tutor: 'Standard',
  socratic_interrogator: 'Socratic',
  exam_grader: 'Exam Grader',
  cold_start_derivation: 'Cold-Start',
};

function parseSseFrames(
  chunk: string,
  bufferRef: { current: string },
  onEvent: (event: string, data: any) => void,
  flush = false,
) {
  bufferRef.current += chunk.replace(/\r\n/g, '\n');
  const parts = bufferRef.current.split('\n\n');
  const remainder = flush ? '' : parts.pop() || '';
  bufferRef.current = remainder;

  for (const frame of parts) {
    if (!frame.trim()) continue;
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const rawLine of frame.split('\n')) {
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).trimStart());
      }
    }
    if (!dataLines.length) continue;
    const rawData = dataLines.join('\n');
    try {
      onEvent(eventName, JSON.parse(rawData));
    } catch {
      onEvent(eventName, { text: rawData });
    }
  }
}

export const contextKey = (ctx: TutorContext | null): string =>
  ctx ? [ctx.moduleId, ctx.kind, ctx.targetId, ctx.sessionId || 0].join(':') : '';

const backendScopeKey = (ctx: TutorContext | null): string => {
  if (!ctx) return '';
  return ctx.kind === 'dojo' && ctx.sessionId
    ? `dojo:${ctx.targetId}:${ctx.sessionId}`
    : `${ctx.kind}:${ctx.targetId}`;
};

export function TutorActions({
  context,
  onAttach,
}: {
  context: TutorContext;
  onAttach: TutorAttach;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  return (
    <div className="tutor-actions">
      <button type="button" className="secondary" onClick={() => onAttach(context)}>
        ✦ Ask tutor
      </button>
      {context.statement && (
        <button
          type="button"
          className="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(context.statement!);
              setCopied(true);
              setError('');
            } catch {
              setError('Clipboard unavailable; select and copy the problem text.');
            }
          }}
        >
          {copied ? 'Copied' : 'Copy problem'}
        </button>
      )}
      {error && <small role="status">{error}</small>}
    </div>
  );
}

type TutorProps = {
  context: TutorContext | null;
  readingContext?: TutorContext | null;
  onReturnToReading?: () => void;
  attachment: TutorAttachment | null;
  remediation?: TutorRemediation | null;
  onClearRemediation?: () => void;
  open: boolean;
  onToggle: () => void;
  onUsage: () => void;
  onClear: () => void;
  onTurn: () => void;
  currentGuideText?: string;
  onAppend?: (text: string) => void;
  onProposalApplied?: (proposal: TutorProposal) => void | Promise<void>;
  onJumpToGuide?: (moduleId: number, sectionId: number) => void;
  aiConfigured?: boolean;
};

export default function Tutor({
  context: pageContext,
  readingContext,
  onReturnToReading,
  attachment,
  remediation,
  onClearRemediation,
  open,
  onToggle,
  onUsage,
  onClear,
  onTurn,
  currentGuideText = '',
  onAppend,
  onProposalApplied,
  onJumpToGuide,
  aiConfigured = true,
}: TutorProps) {
  const [pendingAppend, setPendingAppend] = useState<{ turnId: number; text: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [isModuleScope, setIsModuleScope] = useState(false);
  const [showLibrary, setShowLibrary] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchedTurns, setMatchedTurns] = useState<TutorTurn[]>([]);
  const [notes, setNotes] = useState<LearningNoteRecord[]>([]);
  const [noteDraft, setNoteDraft] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [editingNoteKind, setEditingNoteKind] = useState<NoteKind>('Note');
  const [editingNoteText, setEditingNoteText] = useState('');
  const [libraryError, setLibraryError] = useState('');

  const context: TutorContext | null =
    isModuleScope && pageContext
      ? {
          moduleId: pageContext.moduleId,
          kind: 'module',
          targetId: pageContext.moduleId,
          label: 'Module conversation',
        }
      : pageContext;

  useEffect(() => {
    setIsModuleScope(false);
    setShowLibrary(false);
    setNoteDraft('');
    setEditingNoteId(null);
    setMatchedTurns([]);
    setNotes([]);
  }, [pageContext?.moduleId, contextKey(pageContext)]);

  useEffect(() => {
    if (attachment) {
      setIsModuleScope(false);
    }
  }, [attachment?.sequence]);

  const [turns, setTurns] = useState<TutorTurn[]>([]);
  const [proposals, setProposals] = useState<TutorProposal[]>([]);
  const [resolvingProposalId, setResolvingProposalId] = useState<number | null>(null);
  const [messageText, setMessageText] = useState('');
  const [responseMode, setResponseMode] = useState<'explain' | 'hint' | 'feedback'>('explain');
  const [persona, setPersona] = useState<SparringPersona>('standard_tutor');
  const [busy, setBusy] = useState(false);
  const [streamingQuestion, setStreamingQuestion] = useState('');
  const [streamingText, setStreamingText] = useState('');
  const [streamingTools, setStreamingTools] = useState<ToolEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [panelWidth, setPanelWidth] = useState(360);

  const photoInputRef = useRef<HTMLInputElement>(null);
  const messageInputRef = useRef<HTMLTextAreaElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastRemediationSeqRef = useRef(0);

  const activeContextKey = contextKey(context);
  const currentKeyRef = useRef(activeContextKey);
  currentKeyRef.current = activeContextKey;

  const endpoint = context ? `/modules/${context.moduleId}/context-tutor` : '';
  const query = context
    ? `?kind=${context.kind}&target_id=${context.targetId}${context.sessionId ? `&session_id=${context.sessionId}` : ''}`
    : '';

  const isZeroHintPersona =
    persona === 'exam_grader' || persona === 'cold_start_derivation';
  const isZeroHintLocked =
    isZeroHintPersona && (context?.attemptActive ?? true);

  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setBusy(false);
    setStreamingQuestion('');
    setStreamingText('');
    setStreamingTools([]);
    setTurns([]);
    setProposals([]);
    setMessageText('');
    setPhotoFile(null);
    setError('');
    const nextPersona: SparringPersona = context?.suggestedPersona || 'standard_tutor';
    setPersona(nextPersona);
    if (nextPersona === 'exam_grader' || nextPersona === 'cold_start_derivation') {
      setResponseMode('feedback');
    } else {
      setResponseMode(context?.kind === 'dojo' ? 'hint' : 'explain');
    }
    if (!context) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    const scopeParam = encodeURIComponent(backendScopeKey(context));
    Promise.all([
      api<TutorTurn[]>(endpoint + query),
      api<TutorProposal[]>(
        `/tutor/proposals?module_id=${context.moduleId}&scope=${scopeParam}&status=pending`,
      ).catch(() => []),
    ])
      .then(([turnData, proposalData]) => {
        if (active) {
          setTurns(turnData);
          setProposals(proposalData);
        }
      })
      .catch((err) => {
        if (active) setError(String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeContextKey, context?.suggestedPersona]);

  useEffect(() => {
    if (open && attachment && contextKey(attachment.context) === activeContextKey) {
      const nextMode =
        isZeroHintLocked
          ? 'feedback'
          : attachment.mode || (context?.kind === 'dojo' ? 'hint' : 'explain');
      setResponseMode(nextMode);
      if (nextMode === 'feedback') {
        setMessageText('Please review my answer and explain any mistakes.');
      } else if (nextMode === 'hint') {
        setMessageText('Give me a hint without revealing the answer.');
      }
      messageInputRef.current?.focus({ preventScroll: true });
    }
  }, [attachment?.sequence, activeContextKey, open, isZeroHintLocked]);

  useEffect(() => {
    if (open && messagesContainerRef.current) {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
    }
  }, [turns, streamingText, streamingTools, proposals, open]);

  const activeAttachment =
    attachment && contextKey(attachment.context) === activeContextKey ? attachment : null;
  const activeRemediation =
    remediation && context && remediation.moduleId === context.moduleId ? remediation : null;

  useEffect(() => {
    if (!activeRemediation) return;
    if (activeRemediation.sequence === lastRemediationSeqRef.current) return;
    lastRemediationSeqRef.current = activeRemediation.sequence;
    setResponseMode('explain');
    const preNote = activeRemediation.prerequisiteTitle
      ? ` (weak prerequisite: ${activeRemediation.prerequisiteTitle})`
      : '';
    setMessageText(
      `Help me repair my mental model for "${activeRemediation.conceptTitle}"${preNote}. ` +
        `In Practice Dojo I logged a ${activeRemediation.severity} miss (${activeRemediation.errorTag.replace(/_/g, ' ')}): ${activeRemediation.reason}. ` +
        `Walk me through the key condition in this guide section so I can pass re-verification.`,
    );
    if (open) {
      messageInputRef.current?.focus({ preventScroll: true });
    }
  }, [activeRemediation?.sequence, activeContextKey, open]);
  const socraticHintCount = turns.filter(
    (t) => t.mode === 'hint' || t.persona === 'socratic_interrogator',
  ).length;

  const upsertProposal = (proposal: TutorProposal) => {
    setProposals((prev) => {
      const idx = prev.findIndex((item) => item.id === proposal.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = proposal;
        return copy;
      }
      return [proposal, ...prev];
    });
  };

  const handlePersonaChange = (next: SparringPersona) => {
    setPersona(next);
    setError('');
    if (next === 'exam_grader' || next === 'cold_start_derivation') {
      setResponseMode('feedback');
    } else if (next === 'socratic_interrogator' && context?.kind === 'dojo') {
      setResponseMode('hint');
    }
  };

  const loadLibrary = async (queryText = searchQuery) => {
    if (!pageContext) return;
    try {
      setLibraryError('');
      const data = await api<{ turns: TutorTurn[]; notes: LearningNoteRecord[] }>(
        `/modules/${pageContext.moduleId}/learning-notes?q=${encodeURIComponent(queryText)}`,
      );
      setMatchedTurns(data.turns);
      setNotes(data.notes);
    } catch (err) {
      setLibraryError(String(err));
    }
  };

  const saveNote = async (textToSave: string, kind: NoteKind) => {
    if (!context || !textToSave.trim()) return;
    try {
      await api(`/modules/${context.moduleId}/learning-notes`, 'POST', {
        text: textToSave,
        kind,
        scope: activeContextKey,
      });
      setNoteDraft('');
      setShowLibrary(true);
      await loadLibrary();
    } catch (err) {
      setLibraryError(String(err));
    }
  };

  const updateNote = async (noteId: number) => {
    if (!editingNoteText.trim()) return;
    try {
      setLibraryError('');
      await api(`/notes/${noteId}`, 'PATCH', {
        kind: editingNoteKind,
        text: editingNoteText,
      });
      setEditingNoteId(null);
      setEditingNoteText('');
      await loadLibrary();
    } catch (err) {
      setLibraryError(String(err));
    }
  };

  const deleteNote = async (noteId: number) => {
    try {
      setLibraryError('');
      await api(`/notes/${noteId}`, 'DELETE');
      if (editingNoteId === noteId) {
        setEditingNoteId(null);
        setEditingNoteText('');
      }
      await loadLibrary();
    } catch (err) {
      setLibraryError(String(err));
    }
  };

  const resolveProposal = async (proposal: TutorProposal, decision: 'accept' | 'reject') => {
    setResolvingProposalId(proposal.id);
    setError('');
    try {
      const updated = await api<TutorProposal>(
        `/tutor/proposals/${proposal.id}/resolve`,
        'POST',
        { decision },
      );
      upsertProposal(updated);
      if (decision === 'accept') {
        await onProposalApplied?.(updated);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setResolvingProposalId(null);
    }
  };

  const handleStopStream = () => {
    abortControllerRef.current?.abort();
  };

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!context || busy || !messageText.trim()) return;
    const sentKey = activeContextKey;
    const sentContext = context;
    const sentText = messageText;
    const sentMode = responseMode;
    const sentPersona = persona;

    setBusy(true);
    setError('');
    setStreamingQuestion(sentText);
    setStreamingText('');
    setStreamingTools([]);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let liveAnswer = '';
    const liveTools: ToolEvent[] = [];
    let finalized = false;

    try {
      let imageData: string | undefined;
      if (photoFile) {
        if (photoFile.size > 5 * 1024 * 1024) {
          throw Error('Photo exceeds 5 MiB');
        }
        imageData = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = () => reject(Error('Unable to read photo'));
          reader.readAsDataURL(photoFile);
        });
      }

      const remediationExcerpt = activeRemediation
        ? `[Dojo Review Task ${activeRemediation.severity} · ${activeRemediation.conceptTitle} · ${activeRemediation.errorTag}] ${activeRemediation.reason}`
        : '';
      const combinedExcerpt = [
        activeAttachment?.excerpt || sentContext.excerpt || '',
        remediationExcerpt,
      ]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 4000);
      const payload = {
        module_id: sentContext.moduleId,
        kind: sentContext.kind,
        target_id: sentContext.targetId,
        session_id: sentContext.sessionId,
        text: sentText,
        mode: sentMode,
        persona: sentPersona,
        allow_cloud: true,
        excerpt: combinedExcerpt,
        answer: (activeAttachment?.answer || '').slice(0, 4000),
        image_data: imageData,
      };

      const res = await fetch('/api/tutor/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ detail: res.statusText }));
        const message =
          typeof errBody.detail === 'string'
            ? errBody.detail
            : JSON.stringify(errBody.detail);
        throw new Error(message);
      }

      const sseBuffer = { current: '' };
      const handleEvent = (eventName: string, data: any) => {
        if (currentKeyRef.current !== sentKey) return;
        if (eventName === 'delta') {
          const deltaText = String(data?.text || '');
          if (deltaText) {
            liveAnswer += deltaText;
            setStreamingText(liveAnswer);
          }
        } else if (eventName === 'tool_call') {
          const entry: ToolEvent = {
            call_id: data?.call_id,
            name: String(data?.name || ''),
            badge: String(data?.badge || data?.name || 'Running tool'),
            pending: true,
          };
          const idx = liveTools.findIndex(
            (t) => (entry.call_id && t.call_id === entry.call_id) || (t.name === entry.name && t.pending),
          );
          if (idx >= 0) {
            liveTools[idx] = entry;
          } else {
            liveTools.push(entry);
          }
          setStreamingTools([...liveTools]);
        } else if (eventName === 'tool_result') {
          const entry: ToolEvent = {
            call_id: data?.call_id,
            name: String(data?.name || ''),
            badge: String(data?.badge || data?.name || 'Tool completed'),
            summary: data?.summary ? String(data.summary) : undefined,
            ok: data?.ok !== false,
            pending: false,
          };
          const idx = liveTools.findIndex(
            (t) => (entry.call_id && t.call_id === entry.call_id) || t.name === entry.name,
          );
          if (idx >= 0) {
            liveTools[idx] = entry;
          } else {
            liveTools.push(entry);
          }
          setStreamingTools([...liveTools]);
        } else if (eventName === 'proposal' && data && typeof data.id === 'number') {
          upsertProposal(data as TutorProposal);
        } else if (eventName === 'error') {
          setError(String(data?.message || 'Tutor streaming error'));
        } else if (eventName === 'done') {
          finalized = true;
          const finalAnswer = String(data?.text || liveAnswer || '');
          const finalTools: ToolEvent[] = Array.isArray(data?.tool_events)
            ? data.tool_events
            : [...liveTools];
          const finalCitations: TutorCitation[] = Array.isArray(data?.citations)
            ? data.citations
            : finalTools
                .filter((t) => t.name === 'verify_math' && t.ok !== false)
                .map((t) => ({
                  kind: 'sympy_verified',
                  grounded: true,
                  label: 'Verified with SymPy',
                  detail: t.summary || 'Symbolic verification',
                }));
          const newTurn: TutorTurn = {
            id: typeof data?.id === 'number' ? data.id : Date.now(),
            question: sentText,
            answer: finalAnswer,
            mode: String(data?.mode || sentMode),
            persona: (data?.persona as SparringPersona) || sentPersona,
            hint_level: typeof data?.hint_level === 'number' ? data.hint_level : undefined,
            tool_events: finalTools,
            citations: finalCitations,
            grounded:
              typeof data?.grounded === 'boolean'
                ? data.grounded
                : finalCitations.some((c) => c.grounded),
          };
          setTurns((prev) => [...prev, newTurn]);
          if (Array.isArray(data?.proposals)) {
            for (const prop of data.proposals) {
              if (prop && typeof prop.id === 'number') {
                upsertProposal(prop as TutorProposal);
              }
            }
          }
          setMessageText('');
          setPhotoFile(null);
          onClear();
          onUsage();
          onTurn();
        }
      };

      if (res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const textChunk = decoder.decode(value, { stream: true });
          parseSseFrames(textChunk, sseBuffer, handleEvent, false);
        }
        parseSseFrames(decoder.decode(), sseBuffer, handleEvent, true);
      } else {
        const fullText = await res.text();
        parseSseFrames(fullText, sseBuffer, handleEvent, true);
      }

      // Fallback if stream closed cleanly after deltas without a trailing done frame
      if (!finalized && liveAnswer && currentKeyRef.current === sentKey) {
        setTurns((prev) => [
          ...prev,
          {
            id: Date.now(),
            question: sentText,
            answer: liveAnswer,
            mode: sentMode,
            persona: sentPersona,
            tool_events: [...liveTools],
          },
        ]);
        setMessageText('');
        setPhotoFile(null);
        onClear();
        onUsage();
        onTurn();
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        if (liveAnswer && currentKeyRef.current === sentKey) {
          setTurns((prev) => [
            ...prev,
            {
              id: Date.now(),
              question: sentText,
              answer: `${liveAnswer}\n\n*(Stopped)*`,
              mode: sentMode,
              persona: sentPersona,
              tool_events: [...liveTools],
            },
          ]);
        }
      } else if (currentKeyRef.current === sentKey) {
        setError(String(err));
      }
    } finally {
      abortControllerRef.current = null;
      if (currentKeyRef.current === sentKey) {
        setBusy(false);
        setStreamingQuestion('');
        setStreamingText('');
        setStreamingTools([]);
      }
    }
  }

  return (
    <aside
      className={`tutor-sidebar ${open ? '' : 'tutor-collapsed'}`}
      style={{ '--tutor-width': `${panelWidth}px` } as React.CSSProperties}
      aria-label="AI Tutor"
    >
      <div className="tutor-heading">
        <strong>✦ Tutor</strong>
        <div className="tutor-header-actions">
          {open && (
            <button
              className="reader-quiet"
              aria-label="Tutor settings"
              aria-expanded={showSettings}
              onClick={() => setShowSettings((prev) => !prev)}
            >
              ⋯
            </button>
          )}
          <button
            className="reader-quiet"
            aria-label={open ? 'Collapse tutor' : 'Expand tutor'}
            onClick={onToggle}
          >
            {open ? '→' : '←'}
          </button>
        </div>
      </div>

      {open && (
        <>
          {showSettings && (
            <div className="tutor-settings">
              <label>
                Panel width{' '}
                <input
                  type="range"
                  min={280}
                  max={520}
                  step={20}
                  value={panelWidth}
                  onChange={(e) => setPanelWidth(Number(e.target.value))}
                />
              </label>
              {pageContext && pageContext.kind !== 'module' && (
                <label>
                  Conversation scope
                  <select
                    value={isModuleScope ? 'module' : 'current'}
                    onChange={(e) => setIsModuleScope(e.target.value === 'module')}
                  >
                    <option value="current">Current page or problem</option>
                    <option value="module">Whole module</option>
                  </select>
                </label>
              )}
            </div>
          )}

          <div className="tutor-context compact-context">
            <div
              className="tutor-context-chip"
              data-context-kind={isModuleScope ? 'module' : context?.kind || 'none'}
              aria-label="Active tutor context"
            >
              <span className="tutor-context-dot" aria-hidden="true" />
              <small className="tutor-context-verb">
                {context?.kind === 'exercise'
                  ? 'Working on'
                  : context?.kind === 'dojo'
                    ? 'Practicing'
                    : context?.kind === 'assignment'
                      ? 'Problem'
                      : isModuleScope
                        ? 'Module'
                        : context?.kind === 'section'
                          ? 'Reading'
                          : 'Context'}
              </small>
              <span className="tutor-context-sep" aria-hidden="true">
                ·
              </span>
              <strong>{context?.label || 'Select material to begin'}</strong>
            </div>

            <div className="tutor-tools-strip">
              <div className="tutor-persona-row">
                <label className="tutor-persona-label">
                  <span>Mode</span>
                  <select
                    aria-label="Sparring persona"
                    value={persona}
                    disabled={busy}
                    onChange={(e) => handlePersonaChange(e.target.value as SparringPersona)}
                  >
                    <option value="standard_tutor">Standard</option>
                    <option value="socratic_interrogator">Socratic</option>
                    <option value="exam_grader">Exam Grader</option>
                    <option value="cold_start_derivation">Cold-Start</option>
                  </select>
                </label>
                {persona === 'socratic_interrogator' && (
                  <span className="persona-badge socratic-badge">
                    Hint lvl {Math.min(socraticHintCount + 1, 3)}/3
                  </span>
                )}
              </div>

              {proposals.filter((p) => p.status === 'pending').length > 0 && (
                <span className="tutor-pending-pill">
                  {proposals.filter((p) => p.status === 'pending').length} proposal
                  {proposals.filter((p) => p.status === 'pending').length === 1 ? '' : 's'}
                </span>
              )}
            </div>

            {pageContext && (
              <details
                open={showLibrary}
                onToggle={(e) => {
                  setShowLibrary(e.currentTarget.open);
                  if (e.currentTarget.open) {
                    void loadLibrary();
                  }
                }}
                className="management tutor-library"
              >
                <summary>Notes &amp; past explanations</summary>
                <div className="tutor-library-body">
                  <div className="tutor-library-search">
                    <input
                      placeholder="Search this module"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                    <button type="button" className="secondary" onClick={() => loadLibrary()}>
                      Search
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    placeholder="Personal note or misconception"
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                  />
                  <div className="action-row">
                    <button
                      type="button"
                      disabled={!noteDraft.trim()}
                      onClick={() => saveNote(noteDraft, 'Note')}
                    >
                      Save note
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={!noteDraft.trim()}
                      onClick={() => saveNote(noteDraft, 'Misconception')}
                    >
                      Save misconception
                    </button>
                  </div>

                  {notes.map((item) => (
                    <article className="entry" key={item.id}>
                      <small>
                        {item.kind} · {item.created}
                      </small>
                      {editingNoteId === item.id ? (
                        <div className="note-edit-form">
                          <select
                            aria-label="Note category"
                            value={editingNoteKind}
                            onChange={(e) => setEditingNoteKind(e.target.value as NoteKind)}
                          >
                            <option value="Note">Note</option>
                            <option value="Misconception">Misconception</option>
                            <option value="Explanation">Explanation</option>
                          </select>
                          <textarea
                            aria-label="Edit note text"
                            rows={3}
                            value={editingNoteText}
                            onChange={(e) => setEditingNoteText(e.target.value)}
                          />
                          <div className="action-row">
                            <button
                              type="button"
                              disabled={!editingNoteText.trim()}
                              onClick={() => updateNote(item.id)}
                            >
                              Save note changes
                            </button>
                            <button
                              type="button"
                              className="reader-quiet"
                              onClick={() => {
                                setEditingNoteId(null);
                                setEditingNoteText('');
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <MathText>{item.text}</MathText>
                          <div className="inline-crud-row">
                            <button
                              type="button"
                              className="reader-quiet"
                              onClick={() => {
                                setEditingNoteId(item.id);
                                setEditingNoteKind(item.kind);
                                setEditingNoteText(item.text);
                              }}
                            >
                              Edit note
                            </button>
                            <ConfirmDeleteButton
                              label="Delete note"
                              itemName={item.kind}
                              onConfirm={() => deleteNote(item.id)}
                            />
                          </div>
                        </>
                      )}
                    </article>
                  ))}

                  {searchQuery.trim() &&
                    matchedTurns.map((turn) => (
                      <article className="entry" key={turn.id}>
                        <small>{turn.scope}</small>
                        <MathText>{turn.question}</MathText>
                        <MathText>{turn.answer}</MathText>
                      </article>
                    ))}

                  {libraryError && <p role="alert">{libraryError}</p>}
                </div>
              </details>
            )}

            {isZeroHintPersona && (
              <div
                className="zero-hint-lock"
                role="status"
                data-zero-hint-lock={isZeroHintLocked ? 'true' : 'false'}
              >
                <strong>Zero-hint lock active</strong>
                <small>
                  {persona === 'exam_grader'
                    ? 'Hints and explanations are blocked during active attempts. Submit your work for 0–100 rubric grading.'
                    : 'Module & method cues are stripped until submission. Submit your attempt for a <= 3 sentence diagnosis.'}
                </small>
              </div>
            )}

            {readingContext && pageContext?.kind === 'exercise' && (
              <button className="reader-quiet" onClick={onReturnToReading}>
                ← Back to reading context
              </button>
            )}
            {(context?.statement || context?.excerpt) && (
              <details>
                <summary>Context details</summary>
                <MathText>{context.statement || context.excerpt || ''}</MathText>
              </details>
            )}
            {activeRemediation && (
              <div className="tutor-remediation-banner" role="status" aria-label="Dojo remediation context">
                <div className="tutor-remediation-head">
                  <span
                    className={`pill ${
                      activeRemediation.severity === 'P0' ? 'danger-pill' : 'caution'
                    }`}
                  >
                    {activeRemediation.severity} Review Task
                  </span>
                  {onClearRemediation && (
                    <button
                      type="button"
                      aria-label="Clear remediation context"
                      className="reader-quiet"
                      onClick={onClearRemediation}
                    >
                      ×
                    </button>
                  )}
                </div>
                <strong>{activeRemediation.conceptTitle}</strong>
                <small>{activeRemediation.reason}</small>
                {activeRemediation.prerequisiteTitle && (
                  <small className="muted">
                    Weak prerequisite: {activeRemediation.prerequisiteTitle}
                  </small>
                )}
              </div>
            )}
            {activeAttachment?.excerpt && (
              <div className="tutor-attachment">
                <small>
                  Selected: {activeAttachment.excerpt.slice(0, 100)}
                  {activeAttachment.excerpt.length > 100 ? '…' : ''}
                </small>
                <button
                  aria-label="Clear attachment"
                  className="reader-quiet"
                  onClick={onClear}
                >
                  ×
                </button>
              </div>
            )}
            {activeAttachment?.answer && (
              <div className="tutor-attachment">
                <small>Your answer: {activeAttachment.answer.slice(0, 100)}</small>
                <button
                  aria-label="Clear answer attachment"
                  className="reader-quiet"
                  onClick={onClear}
                >
                  ×
                </button>
              </div>
            )}
          </div>

          <div className="tutor-messages" ref={messagesContainerRef}>
            {loading && context && <p className="muted">Loading conversation…</p>}
            {!turns.length && !busy && !loading && (
              <p className="muted">
                Ask a question about the material you are viewing. Nothing is sent until you choose
                Send.
              </p>
            )}
            {turns.map((turn) => {
              const contextMarker = /\n\[(Selected excerpt|Submitted answer|Photo submitted)\]/;
              const markerPos = turn.question.search(contextMarker);
              const personaTag = turn.persona ? PERSONA_LABELS[turn.persona] || turn.persona : null;
              return (
                <div key={turn.id}>
                  <div className="tutor-user">
                    <small>You</small>
                    <MathText>{turn.question.split(contextMarker)[0]}</MathText>
                    {markerPos >= 0 && (
                      <details>
                        <summary>Attached context</summary>
                        <MathText>{turn.question.slice(markerPos)}</MathText>
                      </details>
                    )}
                  </div>
                  <div className="tutor-answer">
                    <small>
                      Tutor · {turn.mode}
                      {personaTag && turn.persona !== 'standard_tutor' ? ` · ${personaTag}` : ''}
                      {turn.hint_level ? ` · L${turn.hint_level}` : ''}
                    </small>
                    {turn.tool_events && turn.tool_events.length > 0 && (
                      <div className="tool-badges" aria-label="Tool activity">
                        {turn.tool_events.map((tool, idx) => (
                          <span
                            key={`${tool.call_id || tool.name}-${idx}`}
                            className={`tool-badge ${tool.ok === false ? 'tool-badge-warn' : ''}`}
                            title={tool.summary || tool.badge}
                          >
                            {tool.badge}
                          </span>
                        ))}
                      </div>
                    )}
                    <MathText>{turn.answer}</MathText>
                    {turn.citations && turn.citations.length > 0 && (
                      <div className="tutor-citations" aria-label="Source evidence">
                        {turn.citations.map((cit, cIdx) => {
                          if (cit.kind === 'guide_section' && cit.section_id && onJumpToGuide) {
                            const targetMod = cit.module_id || context?.moduleId;
                            return (
                              <button
                                key={`${cit.kind}-${cit.section_id}-${cIdx}`}
                                type="button"
                                className="citation-chip citation-guide"
                                title={cit.detail || `Jump to ${cit.section_name || 'section'}`}
                                onClick={() => {
                                  if (targetMod) {
                                    onJumpToGuide(targetMod, cit.section_id!);
                                  }
                                }}
                              >
                                <span className="citation-chip-text">{cit.label}</span>
                                <span className="citation-chip-cta">View passage →</span>
                              </button>
                            );
                          }
                          if (cit.kind === 'sympy_verified') {
                            return (
                              <span
                                key={`${cit.kind}-${cIdx}`}
                                className="citation-chip citation-sympy"
                                title={cit.detail || 'Verified deterministically with SymPy'}
                              >
                                ✓ {cit.label}
                              </span>
                            );
                          }
                          if (cit.kind === 'ungrounded' || cit.grounded === false) {
                            return (
                              <span
                                key={`${cit.kind}-${cIdx}`}
                                className="citation-chip citation-ungrounded"
                                role="note"
                              >
                                {cit.label}
                              </span>
                            );
                          }
                          return (
                            <span
                              key={`${cit.kind}-${cIdx}`}
                              className="citation-chip citation-source"
                              title={cit.detail || cit.label}
                            >
                              {cit.label}
                            </span>
                          );
                        })}
                      </div>
                    )}
                    {context && (
                      <details className="tutor-response-more">
                        <summary>More</summary>
                        <button
                          className="reader-quiet"
                          onClick={() => saveNote(turn.answer, 'Explanation')}
                        >
                          Save explanation
                        </button>
                        {onAppend && context.kind === 'section' && (
                          <button
                            className="reader-quiet"
                            onClick={() => setPendingAppend({ turnId: turn.id, text: turn.answer })}
                          >
                            Append to guide draft
                          </button>
                        )}
                      </details>
                    )}
                    {pendingAppend?.turnId === turn.id && onAppend && (
                      <div className="proposal-card manual-append-diff">
                        <div className="proposal-header">
                          <strong>Preview manual guide append</strong>
                          <span className="proposal-status-badge status-pending">Review diff</span>
                        </div>
                        <LineDiffPreview
                          beforeText={currentGuideText}
                          afterText={
                            currentGuideText.trim()
                              ? `${currentGuideText}\n\n${pendingAppend.text}`
                              : pendingAppend.text
                          }
                          ariaLabel="Manual guide edit diff preview"
                        />
                        <div className="proposal-actions">
                          <button
                            type="button"
                            onClick={() => {
                              onAppend(pendingAppend.text);
                              setPendingAppend(null);
                            }}
                          >
                            Confirm append to draft
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setPendingAppend(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {busy && (
              <div className="tutor-streaming-turn" aria-live="polite">
                {streamingQuestion && (
                  <div className="tutor-user">
                    <small>You</small>
                    <MathText>{streamingQuestion}</MathText>
                  </div>
                )}
                <div className="tutor-answer streaming">
                  <small>
                    Tutor · {responseMode} · {PERSONA_LABELS[persona]} · streaming…
                  </small>
                  {streamingTools.length > 0 && (
                    <div className="tool-badges" aria-label="Active tool activity">
                      {streamingTools.map((tool, idx) => (
                        <span
                          key={`${tool.call_id || tool.name}-${idx}`}
                          className={`tool-badge ${tool.pending ? 'tool-badge-pending' : ''}`}
                          title={tool.summary || tool.badge}
                        >
                          {tool.pending ? `… ${tool.badge}` : tool.badge}
                        </span>
                      ))}
                    </div>
                  )}
                  {streamingText ? (
                    <MathText>{streamingText}</MathText>
                  ) : (
                    <p className="muted">Thinking…</p>
                  )}
                </div>
              </div>
            )}

            {proposals.length > 0 && (
              <div className="proposal-list" aria-label="Review-gated proposals">
                {proposals.map((proposal) => {
                  const isGuidePatch = proposal.tool_name === 'propose_guide_patch';
                  const isErrorEntry = proposal.tool_name === 'propose_error_entry';
                  const isPending = proposal.status === 'pending';
                  const isResolving = resolvingProposalId === proposal.id;
                  const diffLines = isGuidePatch
                    ? computeLineDiff(
                        String(proposal.payload?.before_text || ''),
                        String(proposal.payload?.after_text || ''),
                      )
                    : [];

                  return (
                    <article
                      key={proposal.id}
                      className={`proposal-card proposal-${proposal.status}`}
                      data-proposal-id={proposal.id}
                    >
                      <div className="proposal-header">
                        <strong>
                          {isGuidePatch
                            ? `Guide patch · ${proposal.payload?.section_name || 'Section'}`
                            : isErrorEntry
                              ? `Error Bank · ${proposal.payload?.severity || 'P1'} · ${proposal.payload?.error_tag || 'other'}`
                              : proposal.tool_name}
                        </strong>
                        <span className={`proposal-status-badge status-${proposal.status}`}>
                          {proposal.status === 'pending'
                            ? 'Review required'
                            : proposal.status === 'accepted'
                              ? isGuidePatch
                                ? 'Applied'
                                : 'Saved'
                              : 'Dismissed'}
                        </span>
                      </div>

                      {isGuidePatch && (
                        <>
                          {proposal.payload?.rationale && (
                            <p className="proposal-rationale">{proposal.payload.rationale}</p>
                          )}
                          <pre className="proposal-diff" aria-label="Guide diff preview">
                            {diffLines.map((line, i) => (
                              <div key={i} className={`diff-line diff-${line.kind}`}>
                                <span className="diff-prefix">
                                  {line.kind === 'del' ? '-' : line.kind === 'add' ? '+' : ' '}
                                </span>
                                <span>{line.text}</span>
                              </div>
                            ))}
                          </pre>
                          {isPending && (
                            <div className="proposal-actions">
                              <button
                                type="button"
                                disabled={isResolving}
                                onClick={() => resolveProposal(proposal, 'accept')}
                              >
                                {isResolving ? 'Applying…' : 'Apply to Guide'}
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                disabled={isResolving}
                                onClick={() => resolveProposal(proposal, 'reject')}
                              >
                                Dismiss
                              </button>
                            </div>
                          )}
                        </>
                      )}

                      {isErrorEntry && (
                        <>
                          {proposal.payload?.concept_title && (
                            <small className="muted">
                              Concept: {proposal.payload.concept_title}
                            </small>
                          )}
                          <p className="proposal-summary">{proposal.payload?.summary}</p>
                          {isPending && (
                            <div className="proposal-actions">
                              <button
                                type="button"
                                disabled={isResolving}
                                onClick={() => resolveProposal(proposal, 'accept')}
                              >
                                {isResolving ? 'Saving…' : 'Save to Error Bank'}
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                disabled={isResolving}
                                onClick={() => resolveProposal(proposal, 'reject')}
                              >
                                Dismiss
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}

          <form className="tutor-composer compact-composer" onSubmit={handleSend}>
            {context && !turns.length && !messageText && !isZeroHintLocked && (
              <div className="tutor-starters">
                {context.kind === 'exercise' || context.kind === 'dojo' ? (
                  <button
                    type="button"
                    className="reader-quiet"
                    onClick={() => {
                      setResponseMode('hint');
                      setMessageText('Give me a small hint without revealing the answer.');
                      messageInputRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    Give me a hint
                  </button>
                ) : (
                  <button
                    type="button"
                    className="reader-quiet"
                    onClick={() => {
                      setResponseMode('explain');
                      setMessageText('Explain the main idea and why it matters.');
                      messageInputRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    Explain the main idea
                  </button>
                )}
              </div>
            )}

            <div className="tutor-input-box">
              <textarea
                aria-label="Ask tutor"
                ref={messageInputRef}
                rows={3}
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                disabled={busy || !context}
                placeholder={
                  !context
                    ? 'Select material first'
                    : isZeroHintLocked
                      ? 'Submit your work for grading/diagnosis…'
                      : 'Ask anything about this…'
                }
              />
              <div className="tutor-input-actions">
                <button
                  type="button"
                  className="reader-quiet"
                  aria-label="Attach handwritten work"
                  disabled={busy || !context}
                  onClick={() => photoInputRef.current?.click()}
                >
                  ＋
                </button>
                <input
                  ref={photoInputRef}
                  hidden
                  type="file"
                  accept="image/png,image/jpeg"
                  onChange={(e) => {
                    setPhotoFile(e.target.files?.[0] || null);
                    e.target.value = '';
                  }}
                />
                <select
                  aria-label="Tutor response style"
                  title="Response style"
                  value={responseMode}
                  onChange={(e) =>
                    setResponseMode(e.target.value as 'explain' | 'hint' | 'feedback')
                  }
                  disabled={busy}
                >
                  <option value="explain" disabled={isZeroHintLocked}>
                    Explain
                  </option>
                  <option value="hint" disabled={isZeroHintLocked}>
                    Hint
                  </option>
                  <option value="feedback">Feedback</option>
                </select>
                {busy ? (
                  <button
                    type="button"
                    className="danger"
                    aria-label="Stop streaming"
                    onClick={handleStopStream}
                  >
                    Stop
                  </button>
                ) : (
                  <button type="submit" disabled={!context || !messageText.trim()}>
                    Send ↑
                  </button>
                )}
              </div>
            </div>

            {photoFile && (
              <div className="tutor-attachment">
                <small>{photoFile.name}</small>
                <button
                  type="button"
                  className="reader-quiet"
                  onClick={() => setPhotoFile(null)}
                  aria-label="Remove photo"
                >
                  ×
                </button>
              </div>
            )}

            {context && !aiConfigured && (
              <small className="tutor-privacy" role="note">
                AI is not configured on the backend (set OPENAI_API_KEY and PERSONAL_OS_MODEL).
              </small>
            )}
          </form>
        </>
      )}
    </aside>
  );
}
