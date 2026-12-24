import React, { useEffect, useState } from 'react';
import type { UniversalResult } from './CommandPalette';
import './synthesis.css';

export type Citation = { source_id: string; type: string; title: string; subtitle: string; snippet: string; target: UniversalResult['target'] };
type Bullet = { text: string; citation_ids: string[] };
type Brief = { mode: string; query?: string; summary: string; key_takeaways: Bullet[]; tensions_or_gaps: Bullet[]; suggested_connections: Bullet[]; next_actions: Bullet[]; citations: Citation[] };
type History = { id: number; query: string; result: Brief };
type Props = { onOpenCitation: (source: Citation) => void };

export function Inline({ text, sources, open }: { text: string; sources: Citation[]; open: Props['onOpenCitation'] }) {
  return <>{text.split(/(\[S\d+\])/g).map((part, index) => {
    const source = sources.find(s => `[${s.source_id}]` === part);
    return source ? <button type="button" className="syn-citation" key={index} onClick={() => open(source)}>{part}</button> : <React.Fragment key={index}>{part}</React.Fragment>;
  })}</>;
}

export default function Synthesis({ onOpenCitation }: Props) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(['books', 'sparks', 'resources', 'learning', 'lab']);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [history, setHistory] = useState<History[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function refresh() { const r = await fetch('/api/synthesis/history'); if (r.ok) setHistory((await r.json()).items); }
  useEffect(() => { void refresh(); }, []);
  async function run(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const response = await fetch('/api/synthesis/library', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, sources: selected, max_sources: 16 }) });
      if (!response.ok) throw new Error('Could not create a brief.');
      setBrief(await response.json()); await refresh();
    } catch { setError('Could not create a brief. Please try again.'); } finally { setBusy(false); }
  }
  return <main className="syn-root"><header><p className="syn-eyebrow">YOUR LIBRARY</p><h1>Synthesize</h1><p>Find connections across what you have read and saved.</p></header>
    <form onSubmit={run} className="syn-panel"><label htmlFor="syn-query">Topic or question</label><input id="syn-query" placeholder="What have I read and saved on..." value={query} onChange={e => setQuery(e.target.value)} required maxLength={500} />
      <div className="syn-filters">{['books', 'sparks', 'resources', 'learning', 'lab'].map(source => <label key={source}><input type="checkbox" checked={selected.includes(source)} onChange={() => setSelected(s => s.includes(source) ? s.filter(x => x !== source) : [...s, source])} /> {source[0].toUpperCase() + source.slice(1)}</label>)}</div>
      <button className="syn-primary" disabled={busy || !query.trim() || !selected.length}>{busy ? 'Synthesizing…' : 'Synthesize'}</button></form>
    {error && <p role="alert">{error}</p>}
    {brief && <div className="syn-layout"><article className="syn-panel"><p className="syn-eyebrow">{brief.mode === 'local_fallback' ? 'LOCAL BRIEF' : brief.mode === 'ai' ? 'AI BRIEF' : 'NO MATCHES'}</p><h2>Summary</h2><p><Inline text={brief.summary} sources={brief.citations} open={onOpenCitation} /></p>
      {([['Key Takeaways', brief.key_takeaways], ['Open Gaps / Tensions', brief.tensions_or_gaps], ['Suggested Connections', brief.suggested_connections], ['Next Actions', brief.next_actions]] as [string, Bullet[]][]).map(([title, bullets]) => <section key={title}><h2>{title}</h2>{bullets.length ? <ul>{bullets.map((b, i) => <li key={i}><Inline text={b.text} sources={brief.citations} open={onOpenCitation} /> {b.citation_ids.map(id => { const s = brief.citations.find(c => c.source_id === id); return s ? <button className="syn-citation" key={id} onClick={() => onOpenCitation(s)}>[{id}]</button> : null; })}</li>)}</ul> : <p>No items identified.</p>}</section>)}</article>
      <aside className="syn-panel"><h2>Cited Sources</h2>{brief.citations.map(s => <div className="syn-source" key={s.source_id}><button className="syn-citation" onClick={() => onOpenCitation(s)}>[{s.source_id}] {s.title}</button><p>{s.subtitle}</p><p>{s.snippet}</p></div>)}</aside></div>}
    <section className="syn-panel"><h2>Recent Briefs</h2>{history.length === 0 && <p>No recent briefs yet.</p>}{history.map(h => <div className="syn-history" key={h.id}><button type="button" className="syn-history-open" onClick={() => { setQuery(h.query); setBrief(h.result); }}>{h.query}</button><button type="button" className="syn-history-delete" aria-label={`Delete ${h.query}`} onClick={async () => { await fetch(`/api/synthesis/history/${h.id}`, { method: 'DELETE' }); await refresh(); }}>Delete</button></div>)}</section>
  </main>;
}
