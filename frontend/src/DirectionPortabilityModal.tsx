import React, { useEffect, useState } from 'react';
import { api } from './academicShared';

type Preview = { valid: boolean; errors: string[]; warnings: string[]; mode: string; title: string; counts: Record<string, number>; diffFromExisting: unknown[] };
export function DirectionPortabilityModal({ id, onClose, onApplied }: { id: number; onClose: () => void; onApplied: () => Promise<void> }) {
  const [raw, setRaw] = useState(''); const [preview, setPreview] = useState<Preview | null>(null); const [error, setError] = useState('');
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const exportFile = async (format: 'json' | 'markdown') => { try {
    const data = await api<unknown>(`/studio/directions/${id}/export?format=${format}`);
    const text = format === 'json' ? JSON.stringify(data, null, 2) : (data as { content: string }).content;
    const url = URL.createObjectURL(new Blob([text], { type: format === 'json' ? 'application/json' : 'text/markdown' }));
    const a = document.createElement('a'); a.href = url; a.download = `direction.${format === 'json' ? 'json' : 'md'}`; a.click(); URL.revokeObjectURL(url);
  } catch (e) { setError(String(e)); } };
  const check = async () => { try { setPreview(await api<Preview>('/studio/directions/import/preview', 'POST', { rawJson: raw })); } catch (e) { setError(String(e)); } };
  const apply = async () => { try { await api('/studio/directions/import/apply', 'POST', { rawJson: raw }); await onApplied(); onClose(); } catch (e) { setError(String(e)); } };
  return <div className="direction-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div role="dialog" aria-modal="true" aria-label="Export or import Direction" className="direction-modal"><div className="direction-modal-head"><h2>Export / Import</h2><button type="button" className="direction-modal-close" aria-label="Close Export / Import" onClick={onClose}>×</button></div>
    {error && <p role="alert">{error}</p>}<div className="st-actions direction-actions"><button type="button" className="direction-btn" onClick={() => void exportFile('json')}>Export JSON</button><button type="button" className="direction-btn" onClick={() => void exportFile('markdown')}>Export Markdown</button></div>
    <label>Paste portable JSON<textarea rows={8} value={raw} onChange={e => { setRaw(e.target.value); setPreview(null); }} /></label><div className="direction-actions"><button type="button" className="direction-btn direction-btn-primary" onClick={() => void check()}>Preview import</button></div>
    {preview && <div><h3>{preview.valid ? `${preview.mode}: ${preview.title}` : 'Invalid import'}</h3>{preview.errors.map(e => <p role="alert" key={e}>{e}</p>)}{preview.warnings.map(e => <p key={e}>{e}</p>)}{preview.valid && <><pre>{JSON.stringify({ counts: preview.counts, changes: preview.diffFromExisting }, null, 2)}</pre><div className="direction-actions"><button type="button" className="direction-btn direction-btn-primary" onClick={() => void apply()}>Confirm import</button></div></>}</div>}
    <div className="direction-actions direction-actions-end"><button type="button" className="direction-btn" onClick={onClose}>Close</button></div></div></div>;
}
