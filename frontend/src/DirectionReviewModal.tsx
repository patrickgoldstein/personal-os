import React, { useEffect, useState } from 'react';
import { api } from './academicShared';
import { DirectionProposalFields } from './DirectionProposalFields';

export function DirectionReviewModal({ id, current, onClose, onSaved }: { id: number; current: Record<string, unknown>; onClose: () => void; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState({ reviewDate: '', progress: '', evidence: '', changedCircumstances: '', assumptionsAssessment: '', strategicAssessment: '', nextFocus: '', outcome: 'continue', proposedVision: '', proposedThesis: '' });
  const [error, setError] = useState('');
  const [additional, setAdditional] = useState<Record<string, unknown>>({});
  const [priority, setPriority] = useState('');
  const [constraints, setConstraints] = useState('');
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const set = (key: string, value: string) => setForm(old => ({ ...old, [key]: value }));
  const save = async () => {
    try {
      const proposedRevisions: Record<string, string> = {};
      Object.assign(proposedRevisions, additional);
      if (priority.trim()) Object.assign(proposedRevisions, { primaryCapabilities: priority.split('\n').map(x => x.trim()).filter(Boolean) });
      if (constraints.trim()) proposedRevisions.constraints = constraints;
      if (form.proposedVision.trim()) proposedRevisions.vision = form.proposedVision;
      if (form.proposedThesis.trim()) proposedRevisions.strategicThesis = form.proposedThesis;
      await api(`/studio/directions/${id}/reviews`, 'POST', { ...form, proposedRevisions });
      await onSaved(); onClose();
    } catch (e) { setError(String(e)); }
  };
  return <div className="direction-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div role="dialog" aria-modal="true" aria-label="Review Direction" className="direction-modal">
    <div className="direction-modal-head"><h2>Review Direction</h2><button type="button" className="direction-modal-close" aria-label="Close Review Direction" onClick={onClose}>×</button></div><p>A review records your thinking. Proposed changes require a separate approval.</p>
    {error && <p role="alert">{error}</p>}
    <label>Review date<input type="date" value={form.reviewDate} onChange={e => set('reviewDate', e.target.value)} /></label>
    {([['progress','Progress'],['evidence','Evidence'],['changedCircumstances','Changed circumstances'],['assumptionsAssessment','Assumptions assessment'],['strategicAssessment','Strategic assessment'],['nextFocus','Next focus'],['proposedVision','Proposed vision (optional replacement)'],['proposedThesis','Proposed strategic thesis (optional replacement)']] as const).map(([key, label]) => <label key={key}>{label}<textarea value={form[key]} onChange={e => set(key, e.target.value)} /></label>)}
    <label>Proposed primary capabilities (optional replacement, one per line)<textarea value={priority} onChange={e => setPriority(e.target.value)} /></label><label>Proposed constraints (optional replacement)<textarea value={constraints} onChange={e => setConstraints(e.target.value)} /></label>
    <DirectionProposalFields current={current} onChange={setAdditional} />
    <label>Outcome<select value={form.outcome} onChange={e => set('outcome', e.target.value)}>{['continue','adjust_priorities','revise_milestones','reconsider','pause_or_conclude'].map(x => <option key={x} value={x}>{x.replaceAll('_', ' ')}</option>)}</select></label>
    <div className="st-actions direction-actions"><button type="button" className="direction-btn" onClick={onClose}>Cancel</button><button type="button" className="direction-btn direction-btn-primary" onClick={() => void save()}>Save review</button></div>
  </div></div>;
}
