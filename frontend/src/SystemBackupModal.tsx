import React, { useEffect, useRef, useState } from 'react';
import './systemBackup.css';

type Counts = { databases: number; fitness_files: number; book_files: number; attachments: number; total_bytes: number; total_files: number };
type Status = Counts & { last_backup_at: string | null };
type Preview = { counts: Counts; manifest: { created_at: string }; warnings: string[] };
const size = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const summary = (c: Counts) => `${c.databases} databases · ${c.fitness_files} fitness files · ${c.book_files} book files · ${c.attachments} attachments · ${size(c.total_bytes)}`;
async function checked(response: Response) {
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(typeof body.detail === 'string' ? body.detail : 'Backup request failed');
  }
  return response;
}
export default function SystemBackupModal({ onClose, initialTab = 'create' }: { onClose: () => void; initialTab?: 'create' | 'restore' | 'demo' }) {
  const [tab, setTab] = useState<'create' | 'restore' | 'demo'>(initialTab);
  const [mode, setMode] = useState<string | null>(null);
  const [clearText, setClearText] = useState('');
  const [replacementDone, setReplacementDone] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [show, setShow] = useState(false);
  const [books, setBooks] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    if (message) statusRef.current?.scrollIntoView({ block: 'nearest' });
  }, [message]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const refresh = () => fetch('/api/system/backup/status').then(checked).then(r => r.json()).then(setStatus).catch(() => setMessage('Could not load backup inventory.'));
  useEffect(() => { void refresh(); fetch('/api/system/workspace-mode').then(checked).then(r => r.json()).then(data => setMode(data.mode)).catch(() => setMessage('Could not load workspace mode.')); }, []);
  const execute = async (action: () => Promise<void>) => {
    setBusy(true); setMessage('');
    try { await action(); } catch (e) { setMessage(e instanceof Error ? e.message : 'Backup request failed'); }
    finally { setBusy(false); }
  };
  const form = () => { const data = new FormData(); if (file) data.append('file', file); data.append('passphrase', password); return data; };
  const download = () => execute(async () => {
    const r = await checked(await fetch('/api/system/backup/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passphrase: password, include_book_blobs: books }) }));
    const url = URL.createObjectURL(await r.blob()); const a = document.createElement('a'); a.href = url;
    a.download = `personal-os-backup-${new Date().toISOString().slice(0, 10)}.posbackup`; a.click(); URL.revokeObjectURL(url); setPassword(''); setConfirmation(''); await refresh();
  });
  return <div className="system-backup-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section className="system-backup-modal" role="dialog" aria-modal="true" aria-labelledby="system-backup-title">
      <header><h2 id="system-backup-title">Full-OS Backup &amp; Restore</h2><button type="button" aria-label="Close backup" onClick={onClose}>×</button></header>
      <p>Pause other edits while creating or restoring a backup. Restore saves a local safety snapshot before changing data.</p>
      <div className="system-backup-tabs"><button type="button" aria-pressed={tab === 'create'} onClick={() => { setTab('create'); setMessage(''); setPassword(''); }}>Create Backup</button><button type="button" aria-pressed={tab === 'restore'} onClick={() => { setTab('restore'); setMessage(''); setPassword(''); }}>Preview &amp; Restore</button><button type="button" aria-pressed={tab === 'demo'} onClick={() => { setTab('demo'); setMessage(''); }}>Demo &amp; Reset</button></div>
      {tab === 'create' ? <>
        <p>{status ? summary(status) : 'Loading inventory…'}</p><p>Last backup: {status?.last_backup_at ? new Date(status.last_backup_at).toLocaleString() : 'None yet'}</p>
        <label>Passphrase<input type={show ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" /></label>
        <label>Confirm passphrase<input type={show ? 'text' : 'password'} value={confirmation} onChange={e => setConfirmation(e.target.value)} autoComplete="new-password" /></label>
        <label className="system-backup-check"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> Show passphrases</label>
        <p>{password.length < 8 ? 'Use at least 8 characters.' : password !== confirmation ? 'Passphrases do not match.' : 'Passphrases match.'}</p>
        <label className="system-backup-check"><input type="checkbox" checked={books} onChange={e => setBooks(e.target.checked)} /> Include book files (EPUB/PDF)</label>
        <button type="button" disabled={busy || password.length < 8 || password !== confirmation} onClick={download}>Download Encrypted Backup</button>
      </> : tab === 'restore' ? <>
        <label>Backup file<input type="file" accept=".posbackup" onChange={e => { setFile(e.target.files?.[0] || null); setPreview(null); setConfirmed(false); }} /></label>
        <label>Passphrase<input type={show ? 'text' : 'password'} value={password} onChange={e => { setPassword(e.target.value); setPreview(null); setConfirmed(false); }} autoComplete="current-password" /></label>
        <label className="system-backup-check"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> Show passphrase</label>
        <button type="button" disabled={busy || !file || !password} onClick={() => execute(async () => { const r = await checked(await fetch('/api/system/backup/preview', { method: 'POST', body: form() })); setPreview(await r.json()); })}>Preview Backup</button>
        {preview && <div className="system-backup-preview"><strong>✓ Checksums verified</strong><p>Created {new Date(preview.manifest.created_at).toLocaleString()}</p><p>{summary(preview.counts)}</p>{preview.warnings.map(w => <p key={w}>{w}</p>)}
          <label className="system-backup-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I understand this replaces current local data after saving an automatic pre-restore snapshot</label>
          <button type="button" disabled={busy || !confirmed} onClick={() => execute(async () => { const data = form(); data.append('confirm', 'true'); const r = await checked(await fetch('/api/system/backup/restore', { method: 'POST', body: data })); const result = await r.json(); setMessage(`Restore complete. Safety snapshot: ${result.safety_snapshot_dir}. Reload this page to see restored data.`); setConfirmed(false); setPreview(null); })}>Restore Full OS</button>
        </div>}
      </> : <div className="demo-controls">
        <p>Workspace: <strong>{mode === 'demo' ? 'Demo Mode' : mode === 'personal' ? 'Personal Workspace' : mode === 'empty' ? 'Clean Slate' : 'Loading…'}</strong></p>
        <p>Start fresh clears your local data. A local safety snapshot is saved first; keep it protected like your original data.</p>
        <label>Type CLEAR to confirm<input value={clearText} onChange={e => setClearText(e.target.value)} autoComplete="off" /></label>
        <button type="button" disabled={busy || clearText !== 'CLEAR' || replacementDone} onClick={() => execute(async () => {
          const r = await checked(await fetch('/api/system/reset-data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true, create_safety_snapshot: true }) }));
          const result = await r.json(); setMode('empty'); setClearText(''); setReplacementDone(true); setMessage(`Workspace cleared. Safety snapshot: ${result.safety_snapshot_dir}`);
        })}>Start Fresh (Clear All Data)</button>
        <p>Load the fictional Alex Rivera showcase. This replaces your workspace after saving a local safety snapshot.</p>
        <label className="system-backup-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I understand this replaces the current workspace</label>
        <button type="button" disabled={busy || !confirmed || replacementDone} onClick={() => execute(async () => {
          const r = await checked(await fetch('/api/system/load-demo-data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true, create_safety_snapshot: true }) }));
          const result = await r.json(); sessionStorage.removeItem('personal-os:demo-dismissed'); setMode('demo'); setConfirmed(false); setReplacementDone(true); setMessage(`Demo loaded. Safety snapshot: ${result.safety_snapshot_dir}`);
        })}>Load Fictional Demo Data</button>
        {replacementDone && <button type="button" onClick={() => window.location.reload()}>Reload Workspace</button>}
      </div>}
      {message && <p ref={statusRef} role="status" className="system-backup-status">{message}</p>}
    </section>
  </div>;
}
