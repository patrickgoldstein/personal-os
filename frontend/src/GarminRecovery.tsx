import React, { useEffect, useState } from 'react';
import { api } from './academicShared';
import './garminRecovery.css';

export type RecoveryDay = {
  day: string; sleep_seconds: number | null; sleep_score: number | null;
  sleep_deep_sec: number | null; sleep_rem_sec: number | null; sleep_light_sec: number | null; sleep_awake_sec: number | null;
  sleep_start_iso: string | null; sleep_end_iso: string | null; body_battery_wake: number | null; body_battery_high: number | null;
  body_battery_low: number | null; body_battery_charged: number | null; body_battery_drained: number | null;
  resting_hr: number | null; hrv_overnight_ms: number | null; hrv_status: string | null; stress_avg: number | null;
};
type Status = { connected: boolean; display_name: string | null; last_sync_at: string | null; last_sync_error: string | null; auto_sync_enabled: boolean };
type Recovery = { latest: RecoveryDay | null; days: RecoveryDay[] };
type LoadDay = { day: string; recovery: RecoveryDay | null; training: null | { status: string; total_minutes: number | null; strength_count: number; zones_complete: boolean; zone_seconds: (number | null)[]; workouts: { title: string; sport: string }[] } };
type LoadData = { days: LoadDay[]; insights: { after_high_avg: number; after_low_or_rest_avg: number; after_high_samples: number; after_low_or_rest_samples: number }[] };
type SyncResult = { days_synced: number; workouts: { new: number; enriched: number; updated: number; ambiguous: number } };
const duration = (s: number | null | undefined) => s == null ? '—' : `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`;
const metric = (v: number | null | undefined, suffix = '') => v == null ? '—' : `${v}${suffix}`;
const clock = (s: string | null) => s ? new Date(s).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—';

function Stages({ day }: { day: RecoveryDay }) {
  const stages = [day.sleep_deep_sec, day.sleep_rem_sec, day.sleep_light_sec, day.sleep_awake_sec];
  const total = stages.reduce<number>((a, b) => a + (b ?? 0), 0);
  return <><div className="garmin-stages" aria-label="Sleep stages">{total > 0 && stages.map((v, i) => <span key={i} className={`stage-${i}`} style={{ width: `${100 * (v ?? 0) / total}%` }} />)}</div><small>Deep {duration(stages[0])} · REM {duration(stages[1])} · Light {duration(stages[2])} · Awake {duration(stages[3])}</small></>;
}

export function MorningReadiness({ day, onOpen, onSynced }: { day: RecoveryDay; onOpen: () => void; onSynced: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sync = async () => { setBusy(true); try { await api('/garmin/sync', 'POST', { days: 14 }); setError(''); onSynced(); } catch (e) { setError(String(e)); } finally { setBusy(false); } };
  return <section className="garmin-card garmin-morning" aria-label="Morning Readiness"><div className="garmin-head"><h2>Morning Readiness</h2><div><button onClick={sync} disabled={busy}>Sync</button> <button onClick={onOpen}>Recovery →</button></div></div><div className="garmin-grid"><div><strong>Sleep {duration(day.sleep_seconds)}</strong> · Score {metric(day.sleep_score)}<Stages day={day} /></div><div><strong>Body Battery {metric(day.body_battery_wake ?? day.body_battery_high)}</strong><p>Charged {day.body_battery_charged == null ? '—' : `+${day.body_battery_charged}`} · Drained {day.body_battery_drained == null ? '—' : `-${day.body_battery_drained}`} · Resting HR {metric(day.resting_hr, ' bpm')} · HRV {metric(day.hrv_overnight_ms, ' ms')}</p></div></div>{error && <p role="alert">{error}</p>}</section>;
}

function TrendLine({ rows, value, max }: { rows: RecoveryDay[]; value: (d: RecoveryDay) => number | null; max: number }) {
  const points = rows.map((row, index) => ({ x: (index + 0.5) * 100 / Math.max(1, rows.length), y: value(row) }));
  return <svg className="garmin-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{points.slice(1).map((point, index) => {
    const previous = points[index];
    if (point.y == null || previous.y == null) return null;
    return <line key={index} x1={previous.x} y1={100 - previous.y / max * 100} x2={point.x} y2={100 - point.y / max * 100} />;
  })}</svg>;
}

function Trends({ days }: { days: RecoveryDay[] }) {
  const rows = [...days].reverse();
  return <div className="garmin-trends"><section className="garmin-card"><h3>Sleep duration &amp; score</h3><p>Hours · 7h and 8h references · score line</p><div className="garmin-chart has-refs" aria-label="Sleep duration and score trend"><TrendLine rows={rows} value={d => d.sleep_score} max={100} /><div className="garmin-ref seven"><span>7h</span></div><div className="garmin-ref eight"><span>8h</span></div>{rows.map(d => <div className="garmin-column" key={d.day} title={`${d.day}: ${duration(d.sleep_seconds)}, score ${metric(d.sleep_score)}`}><div className="garmin-sleep-bar" style={{ height: `${Math.min(100, (d.sleep_seconds ?? 0) / 360)}%` }} /><small>{metric(d.sleep_score)}</small></div>)}</div></section><section className="garmin-card"><h3>Body Battery &amp; resting HR</h3><p>Daily low to peak · wake marker · resting heart rate line</p><div className="garmin-chart" aria-label="Body Battery range and resting heart rate trend"><TrendLine rows={rows} value={d => d.resting_hr} max={120} />{rows.map(d => <div className="garmin-column" key={d.day} title={`${d.day}: low ${metric(d.body_battery_low)}, high ${metric(d.body_battery_high)}, wake ${metric(d.body_battery_wake)}, resting HR ${metric(d.resting_hr)}`}><div className="garmin-range-area">{d.body_battery_low != null && d.body_battery_high != null && <div className="garmin-range" style={{ bottom: `${d.body_battery_low}%`, height: `${Math.max(0, d.body_battery_high - d.body_battery_low)}%` }} />}{d.body_battery_wake != null && <span className="garmin-wake" style={{ bottom: `${d.body_battery_wake}%` }} />}</div><small>{metric(d.resting_hr)}</small></div>)}</div></section></div>;
}

function ReadinessLoad({ data }: { data: LoadData | null }) {
  const [measure, setMeasure] = useState<'sleep' | 'score' | 'hr'>('sleep');
  const rows = data?.days || [];
  const scale = Math.max(30, ...rows.map(r => (r.training?.zone_seconds || []).reduce<number>((a, b) => a + (b ?? 0), 0) / 60));
  return <section className="garmin-card load-view"><h2>Readiness × Training Load</h2><p>Measured zone minutes and strength sessions · daily recovery</p>
    <div className="load-options"><span>Recovery: </span>{([['sleep', 'Sleep duration'], ['score', 'Sleep score'], ['hr', 'Resting HR']] as const).map(([value, label]) => <button key={value} aria-pressed={measure === value} onClick={() => setMeasure(value)}>{label}</button>)}</div>
    <div className="load-legend"><span>■ Z1</span><span>■ Z2</span><span>■ Z3</span><span>■ Z4</span><span>■ Z5</span><span>◆ Strength</span><span>● Wake battery</span></div>
    <div className="load-label">Daily Training Load</div><div className="load-timeline" aria-label="Aligned training load and recovery timeline">
    {rows.map((row, i) => { const next = rows[i + 1]?.recovery; const recovery = row.recovery; const values = row.training?.zone_seconds || [];
      const secondary = measure === 'sleep' ? (recovery?.sleep_seconds == null ? null : recovery.sleep_seconds / 360) : measure === 'score' ? recovery?.sleep_score : recovery?.resting_hr;
      return <div className="load-column" key={row.day} tabIndex={0} aria-label={`Training and recovery ${row.day}`}><div className="load-training">{row.training?.strength_count ? <span className="load-strength">◆</span> : null}<div className="load-stack">{values.map((v, z) => v != null && <span key={z} className={`load-zone z${z + 1}`} style={{ height: `${v / 60 / scale * 100}%` }} />)}</div></div><div className="load-recovery">{secondary != null && <span className="load-secondary" style={{ height: `${Math.min(100, secondary)}%` }} />}{recovery?.body_battery_wake != null && <span className="load-battery" style={{ bottom: `${recovery.body_battery_wake}%` }} />}</div><small>{row.day.slice(5)}</small><div className="load-tooltip" role="tooltip"><strong>{row.day}</strong><br />{row.training ? row.training.workouts.map(w => w.title).join(', ') || 'Recorded rest' : 'No workout record'}{row.training && row.training.status !== 'rest' && !row.training.zones_complete ? ' · Zone data partial or unavailable' : ''}<br />Next morning: sleep {duration(next?.sleep_seconds)} · Body Battery {metric(next?.body_battery_wake)}<br />This morning: sleep {duration(recovery?.sleep_seconds)} · score {metric(recovery?.sleep_score)} · Body Battery {metric(recovery?.body_battery_wake)} · resting HR {metric(recovery?.resting_hr)}</div></div>;
    })}</div><div className="load-label">Recovery Trend · wake battery and {measure === 'sleep' ? 'sleep duration' : measure === 'score' ? 'sleep score' : 'resting HR'}</div>
    {data?.insights.map((insight, i) => <p key={i}>Average next-morning Body Battery after Z3–Z5: {insight.after_high_avg.toFixed(1)} (n={insight.after_high_samples}); after Z1–Z2 or rest: {insight.after_low_or_rest_avg.toFixed(1)} (n={insight.after_low_or_rest_samples}).</p>)}
  </section>;
}

export default function GarminRecovery({ onTraining }: { onTraining: () => void }) {
  const [status, setStatus] = useState<Status | null>(null); const [data, setData] = useState<Recovery | null>(null);
  const [range, setRange] = useState<14 | 30>(14); const [modal, setModal] = useState(false);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [code, setCode] = useState(''); const [session, setSession] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [loadData, setLoadData] = useState<LoadData | null>(null); const [syncWorkouts, setSyncWorkouts] = useState(true); const [feedback, setFeedback] = useState('');
  const load = async () => { const [s, d, l] = await Promise.all([api<Status>('/garmin/status'), api<Recovery>(`/garmin/recovery?days=${range}`), api<LoadData>(`/fitness/readiness-load?days=${range}`)]); setStatus(s); setData(d); setLoadData(l); };
  useEffect(() => { void load().catch(e => setError(String(e))); }, [range]);
  const closeModal = () => { setModal(false); setEmail(''); setPassword(''); setCode(''); setSession(''); };
  useEffect(() => {
    if (!modal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modal]);
  const perform = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); await load(); } catch (e) { setError(String(e)); } finally { setBusy(false); } };
  const connect = () => perform(async () => { try { const r = await api<{ status: string; mfa_session_id?: string }>('/garmin/connect', 'POST', { email, password }); setSession(r.mfa_session_id || ''); setEmail(''); if (r.status === 'connected') setModal(false); } finally { setPassword(''); } });
  const mfa = () => perform(async () => { try { await api('/garmin/connect/mfa', 'POST', { mfa_session_id: session, code }); setSession(''); setModal(false); } finally { setCode(''); } });
  const sync = (days: number) => perform(async () => { const r = await api<SyncResult>('/garmin/sync', 'POST', { days, sync_activities: syncWorkouts }); const w = r.workouts; setFeedback(`Synced ${r.days_synced} recovery days · ${w.new + w.enriched + w.updated} workouts (${w.new} new, ${w.enriched} enriched, ${w.updated} updated)${w.ambiguous ? ` · ${w.ambiguous} ambiguous` : ''}`); });
  const day = data?.latest;
  return <main className="fitness-page garmin-page" aria-label="Fitness recovery"><nav className="garmin-nav"><button onClick={onTraining}>Training</button><button aria-current="page">Recovery</button></nav><header className="garmin-head"><div><p className="fit-kicker">Fitness</p><h1>Recovery</h1><p>Garmin Connect · {status?.connected ? `Connected${status.display_name ? ` as ${status.display_name}` : ''}` : 'Not connected'}</p></div><div><button onClick={() => setModal(true)}>{status?.connected ? 'Manage Garmin' : 'Connect Garmin'}</button> <button disabled={!status?.connected || busy} onClick={() => sync(14)}>Sync Now</button> <button disabled={!status?.connected || busy} onClick={() => sync(30)}>30-day backfill</button></div></header>{error && <p role="alert">{error}</p>}{status?.last_sync_error && <p>{status.last_sync_error}</p>}
  {feedback && <p role="status">{feedback}</p>}<div className="garmin-head"><h2>Training and recovery</h2><div><button aria-pressed={range === 14} onClick={() => setRange(14)}>14 days</button> <button aria-pressed={range === 30} onClick={() => setRange(30)}>30 days</button></div></div><ReadinessLoad data={loadData} />
  {day ? <><div className="garmin-grid"><section className="garmin-card"><h2>Sleep</h2><strong className="garmin-big">{duration(day.sleep_seconds)}</strong><p>Score {metric(day.sleep_score)} · {clock(day.sleep_start_iso)} → {clock(day.sleep_end_iso)}</p><Stages day={day} /></section><section className="garmin-card"><h2>Body Battery</h2><strong className="garmin-big">{metric(day.body_battery_wake ?? day.body_battery_high)}</strong><p>Wake {metric(day.body_battery_wake)} · Peak {metric(day.body_battery_high)} · Low {metric(day.body_battery_low)} · Charged {metric(day.body_battery_charged)} · Drained {metric(day.body_battery_drained)}</p><p>Resting HR {metric(day.resting_hr, ' bpm')} · HRV {metric(day.hrv_overnight_ms, ' ms')} {day.hrv_status || ''} · Stress {metric(day.stress_avg)}</p></section></div><h2>Trends</h2><Trends days={data?.days || []} /><section className="garmin-card"><h2>Daily recovery</h2><div className="garmin-table-wrap"><table><thead><tr><th>Date</th><th>Sleep</th><th>Score</th><th>Wake battery</th><th>Resting HR</th></tr></thead><tbody>{data?.days.map(d => <tr key={d.day}><td>{d.day}</td><td>{duration(d.sleep_seconds)}</td><td>{metric(d.sleep_score)}</td><td>{metric(d.body_battery_wake)}</td><td>{metric(d.resting_hr)}</td></tr>)}</tbody></table></div></section></> : <section className="garmin-card"><h2>No recovery data yet</h2><p>Connect Garmin and sync to see your sleep and Body Battery.</p></section>}
  {modal && <div className="garmin-overlay" onClick={e => { if (e.target === e.currentTarget) closeModal(); }}><section role="dialog" aria-modal="true" aria-labelledby="garmin-modal-title" className="garmin-modal"><div className="garmin-head"><h2 id="garmin-modal-title">{status?.connected ? 'Manage Garmin' : session ? 'Garmin verification' : 'Connect Garmin'}</h2><button onClick={closeModal}>Close</button></div>{status?.connected ? <><p>Connected {status.display_name || ''}</p><p>Sleep &amp; Body Battery are included in sync. This workout selection applies to manual syncs; automatic morning sync includes workouts.</p><label><input type="checkbox" checked={syncWorkouts} onChange={e => setSyncWorkouts(e.target.checked)} /> Sync Workouts &amp; HR Zones</label><p><button disabled={busy} onClick={() => sync(14)}>Sync now</button></p>{feedback && <p role="status">{feedback}</p>}<label><input type="checkbox" checked={status.auto_sync_enabled} onChange={e => perform(async () => { await api('/garmin/settings', 'PUT', { auto_sync_enabled: e.target.checked }); })} /> Automatic morning sync</label><p>Disconnect preserves synced recovery history.</p><button disabled={busy} onClick={() => perform(async () => { await api('/garmin/disconnect', 'POST', {}); setModal(false); })}>Disconnect</button></> : session ? <form onSubmit={e => { e.preventDefault(); void mfa(); }}><label>Verification code<input autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} required /></label><button disabled={busy}>Verify</button></form> : <form onSubmit={e => { e.preventDefault(); void connect(); }}><label>Email<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label><label>Password<input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required /></label><button disabled={busy}>Connect</button></form>}{error && <p role="alert">{error}</p>}</section></div>}
  </main>;
}
