import { useEffect, useRef, useState } from 'react';
import type {
  Analytics,
  Theme,
  Audit,
  Decision,
  Detail,
  Holding,
  Instrument,
  Overview,
  Research,
} from './investingTypes';
import './investing.css';

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api/investing/' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok)
    throw Error(typeof data.detail === 'string' ? data.detail : 'Check the submitted fields.');
  return data;
}
type ConnectedAllocation = Record<string, {
  gross_known_value: string;
  missing_values: number;
  by_asset_class: Record<string, string>;
  by_security: { id: string; name: string; value: string; weight_pct: string | null }[];
}>;

type ConnectedAccountsState = {
  enabled: boolean;
  snapshot: {
    captured_at: string;
    source: 'fixture' | 'plaid-sandbox';
    accounts: { account_id: string; name: string; balances: { current: string | null; iso_currency_code: string } }[];
    positions: { account_id: string; security_id: string; name: string; institution_value: string | null; iso_currency_code: string }[];
    totals: Record<string, { known_assets: string; known_liabilities: string; known_net_worth: string; missing_balances: number }>;
    allocation: ConnectedAllocation;
    allocation_by_account: Record<string, ConnectedAllocation>;
    balance_reconciliation: { account_id: string; position_total: string | null; difference: string | null; currency: string }[];
    possible_manual_overlaps: { manual_id: number; symbol: string; account_ids: string[] }[];
  } | null;
};

type HistoricalBalance = Pick<NonNullable<ConnectedAccountsState['snapshot']>, 'captured_at' | 'source' | 'totals'>;

function ConnectedAccounts({ revision }: { revision: number }) {
  const [data, setData] = useState<ConnectedAccountsState>();
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncRevision, setSyncRevision] = useState(0);
  const [accountId, setAccountId] = useState('');
  const [history, setHistory] = useState<HistoricalBalance[]>();

  useEffect(() => {
    let active = true;
    api<ConnectedAccountsState>('connected-accounts').then(
      (result) => { if (active) setData(result); },
      () => { if (active) setError('Could not load connected accounts.'); },
    );
    return () => { active = false; };
  }, [revision, syncRevision]);

  async function sync() {
    setError('');
    setSyncing(true);
    try {
      setData(await api<ConnectedAccountsState>('connected-accounts/demo/sync', 'POST'));
      setHistory(undefined);
      setSyncRevision((value) => value + 1);
    } catch {
      setError('Could not sync synthetic accounts.');
    } finally {
      setSyncing(false);
    }
  }

  async function loadHistory() {
    try {
      setError('');
      setHistory(await api<HistoricalBalance[]>('connected-accounts/history'));
    } catch {
      setError('Could not load snapshot history.');
    }
  }

  if (!data?.enabled) return error ? <p role="status">{error}</p> : null;
  const snapshot = data.snapshot;
  const selectedAccount = snapshot?.accounts.find((account) => account.account_id === accountId);
  const allocation = selectedAccount
    ? snapshot?.allocation_by_account[selectedAccount.account_id]
    : snapshot?.allocation;
  return (
    <section aria-label="Connected Accounts">
      <h2>Connected Accounts</h2>
      <p>Synthetic Plaid demo. Totals use reported account balances. Manual holdings are excluded.</p>
      <button disabled={syncing} onClick={sync}>{syncing ? 'Syncing…' : 'Sync demo accounts'}</button>
      {error && <p role="status">{error}</p>}
      {snapshot && <>
        <p>
          {snapshot.source === 'plaid-sandbox' ? 'Plaid Sandbox' : 'Offline fixture'} · captured{' '}
          {new Date(snapshot.captured_at).toLocaleString()}
        </p>
        {Object.entries(snapshot.totals).map(([currency, total]) => (
          <p key={currency}>
            {currency} assets {total.known_assets} · liabilities {total.known_liabilities} · net worth {total.known_net_worth}
            {total.missing_balances > 0 && ` · Partial coverage (${total.missing_balances} missing balances)`}
          </p>
        ))}
        <label htmlFor="investing-connected-account">Connected account</label>
        <select id="investing-connected-account" value={selectedAccount?.account_id ?? ''} onChange={(event) => setAccountId(event.target.value)}>
          <option value="">All connected accounts</option>
          {snapshot.accounts.map((account) => <option key={account.account_id} value={account.account_id}>{account.name}</option>)}
        </select>
        {(selectedAccount ? [selectedAccount] : snapshot.accounts).map((account) => (
          <article key={account.account_id}>
            <h3>{account.name}</h3>
            <p>{account.balances.current ?? 'Balance unavailable'} {account.balances.iso_currency_code}</p>
            {snapshot.balance_reconciliation.filter((entry) => entry.account_id === account.account_id).map((entry) => (
              <p key={entry.account_id}>
                {entry.difference == null
                  ? 'Balance comparison unavailable for these positions.'
                  : `Positions total ${entry.position_total} ${entry.currency} · balance difference ${entry.difference} ${entry.currency}`}
              </p>
            ))}
            {snapshot.positions.filter((position) => position.account_id === account.account_id).map((position) => (
              <p key={position.security_id}>
                {position.name} · {position.institution_value ?? 'Value unavailable'} {position.iso_currency_code}
              </p>
            ))}
          </article>
        ))}
        <button onClick={loadHistory}>Load snapshot history</button>
        {history && <ul aria-label="Recent snapshots">{history.map((entry) => (
          <li key={entry.captured_at}>
            {new Date(entry.captured_at).toLocaleString()} · {entry.source === 'fixture' ? 'Offline fixture' : 'Plaid Sandbox'}
            <ul>{Object.entries(entry.totals).map(([currency, total]) => (
              <li key={currency}>
                {currency} known net worth {total.known_net_worth}
                {total.missing_balances > 0 && ' · Partial coverage'}
              </li>
            ))}</ul>
          </li>
        ))}</ul>}
        {selectedAccount && allocation && Object.keys(allocation).length === 0 &&
          <p>No positions reported for this account.</p>}
        {Object.entries(allocation ?? {}).map(([currency, allocation]) => (
          <div key={currency}>
            <h3>{currency} position allocation</h3>
            <p>
              Gross known value {allocation.gross_known_value} {currency}
              {allocation.missing_values > 0 && ` · Partial coverage (${allocation.missing_values} missing position values)`}
            </p>
            <h4>Asset classes</h4>
            <ul>{Object.entries(allocation.by_asset_class).map(([name, value]) => (
              <li key={name}>{label(name)} · {value} {currency}</li>
            ))}</ul>
            <h4>Securities</h4>
            <ul>{allocation.by_security.map((security) => (
              <li key={security.id}>
                {security.name} · {security.value} {currency}
                {security.weight_pct != null && ` · ${security.weight_pct}% of gross known value`}
              </li>
            ))}</ul>
          </div>
        ))}
        {snapshot.possible_manual_overlaps.length > 0 && <>
          <h3>Possible overlap with manual holdings</h3>
          <p>Matching symbols require review. Manual holdings are kept as entered.</p>
          <ul>{snapshot.possible_manual_overlaps.map((overlap) => (
            <li key={overlap.manual_id}>
              {overlap.symbol} · {overlap.account_ids.map((id) =>
                snapshot.accounts.find((account) => account.account_id === id)?.name
              ).join(', ')}
            </li>
          ))}</ul>
        </>}
      </>}
    </section>
  );
}

const date = (s: string) =>
  new Date(s + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
const money = (n: number | null) => (n == null ? '—' : '$' + n.toLocaleString('en-US'));
const label = (s: string) => s.replaceAll('_', ' ').replaceAll('-', ' ');
const states = ['WATCH ONLY', 'STABILIZING', 'ENTRY BECOMING ATTRACTIVE'];
const priorities = ['high', 'medium', 'low'];
const reportTypes = [
  'biweekly_opportunity',
  'quarterly_strategy',
  'company_analysis',
  'sector_rotation',
  'market_regime',
  'secular_theme',
  'fixed_income',
];
const decisionTypes = [
  'no_action',
  'buy',
  'trim',
  'rebalance',
  'dca_adjustment',
  'watch_change',
  'thesis_update',
];
const fields = ['thesis', 'entry_criteria', 'invalidation_criteria', 'risks'] as const;
function options(values: string[]) {
  return values.map((v) => (
    <option key={v} value={v}>
      {label(v)}
    </option>
  ));
}
function json(data: unknown) {
  return <pre>{JSON.stringify(data, null, 2)}</pre>;
}
export function InvestingToday({ open }: { open: () => void }) {
  const [o, set] = useState<Overview>();
  useEffect(() => {
    api<Overview>('overview')
      .then(set)
      .catch(() => set(undefined));
  }, []);
  return o ? (
    <button className="invest-today" onClick={open}>
      <strong>Investing</strong> · Review {o.profile?.scheduled_reviews[0] ? date(o.profile.scheduled_reviews[0].next) : 'not scheduled'} ·{' '}
      {o.priority_candidates.length} high priority · {o.pending_count} pending ↗
    </button>
  ) : null;
}
function journal(d: Decision, openResearch?: (symbol: string) => void, known = new Set<string>()) {
  return (
    <article key={d.id} id={'inv-' + d.id}>
      <small>
        {date(d.decision_date)} · {d.decision_type === 'no_action' ? 'No Action' : label(d.decision_type)}
      </small>
      <h3>{d.title}</h3>
      <p>{d.summary}</p>
      {d.rationale && <p>Rationale · {d.rationale}</p>}
      <p>
        Alternatives · {d.alternatives.join(', ') || '—'}
        <br />
        Invalidation · {d.invalidation_criteria || '—'}
        <br />
        Follow-up · {d.follow_up_date ? date(d.follow_up_date) : '—'}
      </p>
      <small>
        {d.provenance} · {d.confidence}
      </small>
      {d.instruments.length > 0 && <p>
        {d.instruments.map((symbol) => openResearch && known.has(symbol)
          ? <button key={symbol} type="button" onClick={() => openResearch(symbol)}>{symbol} research</button>
          : <span key={symbol}>{symbol} </span>)}
      </p>}
      <p className="inv-note">{d.uncertainty_note || 'Uncertainty not recorded'}</p>
    </article>
  );
}
function inspector(
  i: Detail, holdings: Holding[], total: number, themes: Theme[],
  openTheme: (theme: Theme) => void, openPositions: (symbol: string) => void,
) {
  const s = i.snapshots[0];
  return (
    <>
      <h2>{i.symbol} · Instrument Inspector</h2>
      <small>
        {i.name} · {i.is_held ? 'Confirmed Holding' : 'Watchlist'} · Thesis v{i.thesis_version}
      </small>
      {i.themes.length > 0 && <p>{i.themes.map((slug) => {
        const theme = themes.find((entry) => entry.slug === slug);
        return theme
          ? <button key={slug} type="button" onClick={() => openTheme(theme)}>{theme.name}</button>
          : <span key={slug}>{label(slug)} </span>;
      })}</p>}
      <h3>Manually confirmed holdings</h3>
      {holdings.length ? <>
        <ul>{holdings.map((holding) => (
          <li key={holding.id}>
            {holding.account_label || 'No account label'} · {holding.shares ?? '—'} shares · {money(holding.market_value)}
          </li>
        ))}</ul>
        {total > 0 && holdings.some((holding) => holding.market_value != null) &&
          <p>{(100 * holdings.reduce((sum, holding) => sum + (holding.market_value ?? 0), 0) / total).toFixed(1)}% of known manual value</p>}
        <button type="button" onClick={() => openPositions(i.symbol)}>View manual positions</button>
      </> : <p>No manually confirmed positions.</p>}
      <Trend
        points={i.snapshots
          .slice()
          .reverse()
          .flatMap((s) =>
            s.weighted_score == null
              ? []
              : [
                  {
                    day: s.snapshot_date,
                    score: s.weighted_score,
                    detail: s.source,
                  },
                ],
          )}
      />
      {fields.map((f) => (
        <p key={f}>
          <strong>{label(f)}</strong>
          <br />
          {i[f] || '—'}
        </p>
      ))}
      <article>
        <h3>{i.weighted_score == null ? 'Missing evidence' : 'Score ' + i.weighted_score.toFixed(2)}</h3>
        {['treasury', 'fixed_income_etf'].includes(i.asset_type) ? (
          [
            'yield_pct',
            'duration_years',
            'convexity',
            'real_yield_pct',
            'credit_risk',
            'expense_ratio_pct',
            'tax_notes',
            'maturity',
          ].map((k) => (
            <p key={k}>
              {label(k)} · {s?.bond_metrics?.[k] ?? '—'}
            </p>
          ))
        ) : (
          <p>
            Valuation (30%) · {s?.valuation_score ?? '—'}
            <br />
            Fundamentals (30%) · {s?.fundamentals_score ?? '—'}
            <br />
            Technicals (25%) · {s?.technicals_score ?? '—'}
            <br />
            Macro / sector (15%) · {s?.macro_sector_score ?? '—'}
          </p>
        )}
      </article>
      <h3>Snapshot history</h3>
      {!s && 'No verified inputs yet.'}
      {i.snapshots.map((x) => (
        <details key={x.id}>
          <summary>
            {x.snapshot_date} · {x.source} · {x.confidence}
          </summary>
          {json(x)}
        </details>
      ))}
      <h3>Linked decisions</h3>
      {i.decisions.map((decision) => journal(decision))}
    </>
  );
}
export default function Investing({ jump }: { jump: { section: string; id: string } | null }) {
  const [view, show] = useState('Overview'),
    [drawer, open] = useState(''),
    [message, tell] = useState(''),
    [revision, reload] = useState(0);
  const [decisionSymbol, setDecisionSymbol] = useState('');
  const [holdingGroup, setHoldingGroup] = useState<'symbol' | 'account' | 'asset' | 'theme'>('symbol');
  const [holdingFilter, setHoldingFilter] = useState<string | null>(null);
  const [overview, setOverview] = useState<Overview>(),
    [items, setItems] = useState<Instrument[]>([]),
    [research, setResearch] = useState<Research>(),
    [decisions, setDecisions] = useState<Decision[]>([]),
    [holdings, setHoldings] = useState<Holding[]>([]),
    [events, setEvents] = useState<Audit[]>([]);
  const [theme, setTheme] = useState<Theme>(),
    [editing, setEditing] = useState<Holding>(),
    [analysis, setAnalysis] = useState<Analytics>();
  const [item, inspect] = useState<Detail>(),
    [raw, paste] = useState(''),
    [selected, select] = useState<Audit>(),
    [filters, filter] = useState<Record<string, string>>({}),
    [reportType, setType] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, working] = useState(false);
  async function run(fn: () => Promise<void>) {
    tell('');
    working(true);
    try {
      await fn();
    } catch (e) {
      tell(String(e));
    } finally {
      working(false);
    }
  }
  function refresh() {
    reload((x) => x + 1);
  }
  useEffect(() => {
    let live = true;
    Promise.all([
      api<Overview>('overview'),
      api<Instrument[]>('watchlist'),
      api<Research>('research'),
      api<Decision[]>('decisions'),
      api<{ holdings: Holding[]; analytics: Analytics }>('portfolio'),
      api<Audit[]>('events'),
    ])
      .then(([o, i, r, d, h, e]) => {
        if (live) {
          setOverview(o);
          setItems(i);
          setResearch(r);
          setDecisions(d);
          setHoldings(h.holdings);
          setAnalysis(h.analytics);
          setEvents(e);
        }
      })
      .catch((e) => tell(String(e)));
    return () => {
      live = false;
    };
  }, [revision]);
  function panel(name: string) {
    tell('');
    open(name);
  }
  function instrument(symbol: string) {
    run(async () => {
      inspect(await api<Detail>('instruments/' + symbol));
      panel('Inspector');
    });
  }
  useEffect(() => {
    if (jump) {
      show(jump.section);
      if (jump.section === 'Decisions') setDecisionSymbol('');
      if (jump.section === 'Watchlist') instrument(jump.id);
      else panel('');
    }
  }, [jump]);
  useEffect(() => {
    if (jump && overview) document.getElementById('inv-' + jump.id)?.scrollIntoView({ block: 'center' });
  }, [jump, overview]);
  useEffect(() => {
    if (drawer) dialog.current?.showModal();
    else dialog.current?.close();
  }, [drawer]);
  if (!overview || !research) return <p>{message || 'Opening research journal…'}</p>;
  const { profile: p, regime: r } = overview;
  const total = holdings.reduce((sum, h) => sum + (h.market_value ?? 0), 0);
  const catalog = new Map(items.map((entry) => [entry.symbol, entry]));
  const knownSymbols = new Set(catalog.keys());
  const themes = research?.themes ?? [];
  const groups = new Map<string, Holding[]>();
  for (const holding of holdings) {
    const entry = catalog.get(holding.symbol);
    const keys = {
      symbol: [holding.symbol],
      account: [holding.account_label],
      asset: [entry?.asset_type ?? ''],
      theme: entry?.themes.length ? entry.themes : [''],
    }[holdingGroup];
    for (const key of keys) {
      const group = groups.get(key) ?? [];
      group.push(holding);
      groups.set(key, group);
    }
  }
  function groupLabel(key: string) {
    if (holdingGroup === 'asset') return key ? label(key) : 'Unclassified';
    if (holdingGroup === 'theme') return themes.find((theme) => theme.slug === key)?.name ?? (key ? label(key) : 'No linked theme');
    return key || 'No account label';
  }
  function showManualPositions(symbol: string) {
    setHoldingGroup('symbol');
    setHoldingFilter(symbol);
    panel('');
    show('Portfolio');
  }
  const visible = items.filter(
    (i) =>
      (i.symbol + ' ' + i.name).toLowerCase().includes((filters.search || '').toLowerCase()) &&
      (!filters.asset || filters.asset.split(',').includes(i.asset_type)) &&
      (!filters.state || i.research_state === filters.state) &&
      (!filters.priority || i.research_priority === filters.priority) &&
      (!filters.theme || i.themes.includes(filters.theme)),
  );
  function cards(list: Instrument[]) {
    return (
      <div className="inv-grid">
        {list.map((i) => (
          <button key={i.symbol} onClick={() => instrument(i.symbol)}>
            <small>
              {i.is_held ? 'Confirmed Holding' : 'Watchlist'} · {label(i.asset_type)}
            </small>
            <h3>{i.symbol}</h3>
            {i.name !== i.symbol && <p>{i.name}</p>}
            <small>
              {i.research_state} · {i.research_priority}
            </small>
            <p>
              {i.weighted_score == null ? 'Score pending evidence' : i.weighted_score.toFixed(2) + ' / 10'}
            </p>
            Entry · {i.entry_criteria || 'Pending review'}
          </button>
        ))}
      </div>
    );
  }
  function startImport() {
    select(undefined);
    panel('Import Update');
  }
  async function submit(form: HTMLFormElement) {
    const data: Record<string, string> = {};
    new FormData(form).forEach((value, key) => {
      data[key] = String(value);
    });
    if (drawer === 'Log Decision')
      await api('decisions', 'POST', {
        ...data,
        follow_up_date: data.follow_up_date || null,
        instruments: data.instruments.toUpperCase().split(/[, ]+/).filter(Boolean),
        alternatives: data.alternatives.split(',').filter(Boolean),
      });
    else if (drawer === 'Add Confirmed Holding' || drawer === 'Edit Holding')
      await api(
        editing ? 'portfolio/holdings/' + editing.id : 'portfolio/holdings',
        editing ? 'PATCH' : 'POST',
        Object.fromEntries(
          Object.entries(data).map(([k, v]) => [
            k,
            k === 'symbol'
              ? v.toUpperCase()
              : ['account_label', 'notes'].includes(k)
                ? v
                : v
                  ? Number(v)
                  : null,
          ]),
        ),
      );
    else if (drawer === 'Edit Theme')
      await api('themes/' + theme?.slug, 'PATCH', {
        ...data,
        next_review_date: data.next_review_date || null,
      });
    else if (drawer === 'Log Sector Snapshot')
      await api('sectors', 'POST', {
        ...data,
        trend_stage: data.trend_stage || null,
        relative_strength_score: data.relative_strength_score ? Number(data.relative_strength_score) : null,
      });
    else await api('watchlist/' + item?.symbol, 'PATCH', data);
    panel('');
    refresh();
  }
  function audit(e: Audit) {
    return (
      <article key={e.event_id}>
        <small>
          {e.created_at} · {e.source_adapter} · {e.status}
        </small>
        <h3>{e.payload.summary || e.event_id}</h3>
        <p>
          {e.provenance} · {e.event_id} {e.error_message}
        </p>
        <h3>Preview &amp; Diff</h3>
        {Object.entries(e.diff_summary).map(
          ([k, v]) =>
            v.length > 0 && (
              <div key={k}>
                <strong>{label(k)}</strong>
                {json(v)}
              </div>
            ),
        )}
        {e.status === 'staged' &&
          ['Approve & Apply', 'Reject'].map((a, n) => (
            <button
              disabled={busy}
              key={a}
              onClick={() =>
                run(async () => {
                  const result = await api<Audit>(
                    'events/' + e.event_id + (n ? '/reject' : '/approve'),
                    'POST',
                  );
                  select(result);
                  refresh();
                  tell(n ? 'Rejected' : 'Update approved');
                })
              }
            >
              {a}
            </button>
          ))}
      </article>
    );
  }
  const note = <p role="status">{message}</p>;
  return (
    <main className="inv">
      <header>
        <div>
          <small>Research journal / Personal OS</small>
          <h1>Investing</h1>
        </div>
        <button
          onClick={() =>
            run(async () => {
              await navigator.clipboard.writeText((await api<{ prompt: string }>('prompt')).prompt);
              tell('Prompt copied');
            })
          }
        >
          Copy ChatGPT Prompt
        </button>
        <button className="ink" onClick={startImport}>
          Import Update
        </button>
        <button onClick={() => panel(backupTitle)}>Backup & Restore</button>
      </header>
      <nav>
        {['Overview', 'Watchlist', 'Research', 'Decisions', 'Portfolio'].map((v) => (
          <button
            key={v}
            aria-pressed={view === v}
            onClick={() => {
              show(v);
              tell('');
            }}
          >
            {v}
          </button>
        ))}
      </nav>
      {!drawer && note}
      {view === 'Overview' && (
        <>
          {r ? <article className="inv-regime">
            <small>
              Market regime · {date(r.snapshot_date)} · {r.confidence}
            </small>
            <h2>{r.regime_label}</h2>
            <div className="inv-scale">
              {[-3, -2, -1, 0, 1, 2, 3].map((n) => (
                <span key={n} className={n === r.regime_score ? 'ink' : ''}>
                  {n > 0 ? '+' + n : n}
                </span>
              ))}
            </div>
            <p>
              Primary trend · {r.primary_trend || 'Unverified'}　 Short-term momentum ·{' '}
              {r.short_term_momentum || 'Unverified'}
            </p>
            <small>{r.source} · Research context only</small>
          </article> : <p>No market regime recorded.</p>}
          {p && <div className="inv-grid">
            {[
              ['Horizon', p.primary_horizon + ' / ' + p.secular_horizon],
              ['Reported DCA', money(p.baseline_dca_monthly) + ' / month'],
              [
                'Reserve · unverified',
                money(p.opportunistic_reserve_min) + ' – ' + money(p.opportunistic_reserve_max),
              ],
              ['Next reviews', p.scheduled_reviews[0] ? date(p.scheduled_reviews[0].next) : 'Not scheduled'],
            ].map(([a, b]) => (
              <div key={a}>
                <small>{a}</small>
                <p>{b}</p>
              </div>
            ))}
          </div>}
          <h2>High-priority candidates</h2>
          {cards(overview.priority_candidates)}
          <h2>Latest decision</h2>
          {overview.latest_decision ? journal(overview.latest_decision, instrument, knownSymbols) : <p>No decisions recorded.</p>}
          <h2>Recent updates</h2>
          <button onClick={startImport}>{overview.pending_count} pending · Open inbox</button>
          {overview.recent_events.map((e) => (
            <p key={e.event_id}>
              {e.preview_summary.summary || e.event_id} · {e.status}
            </p>
          ))}
        </>
      )}
      {view === 'Watchlist' && (
        <>
          <h2>
            {visible.filter((i) => i.symbol !== 'UST-DIRECT').length} instruments{' '}
            {visible.some((i) => i.symbol === 'UST-DIRECT') && '+ direct Treasuries'}
          </h2>
          <nav>
            <input
              placeholder="Search watchlist"
              value={filters.search || ''}
              onChange={(e) => filter({ ...filters, search: e.target.value })}
            />
            {['asset', 'state', 'priority', 'theme'].map((k) => (
              <select
                key={k}
                aria-label={k}
                value={filters[k] || ''}
                onChange={(e) => filter({ ...filters, [k]: e.target.value })}
              >
                <option value="">All · {k}</option>
                {k === 'asset' ? (
                  <>
                    {options(['equity', 'etf'])}
                    <option value="treasury,fixed_income_etf">Fixed Income</option>
                    <option value="gold,crypto">Gold/Crypto</option>
                  </>
                ) : (
                  options(
                    k === 'state'
                      ? states
                      : k === 'priority'
                        ? priorities
                        : research.themes.map((t) => t.slug),
                  )
                )}
              </select>
            ))}
          </nav>
          {cards(visible)}
        </>
      )}
      {view === 'Research' && (
        <>
          <Markets data={research} inspect={instrument} log={() => panel('Log Sector Snapshot')} />
          <h2>Research reports</h2>
          <select aria-label="Report type" value={reportType} onChange={(e) => setType(e.target.value)}>
            <option value="">All reports</option>
            {options(reportTypes)}
          </select>
          {!research.reports.length && <p>No reports imported yet.</p>}
          {research.reports
            .filter((x) => !reportType || x.report_type === reportType)
            .map((x) => (
              <details key={x.id}>
                <summary>
                  {x.report_date} · {x.title}
                </summary>
                {x.summary}
                <pre>{x.body_markdown}</pre>
                {x.source} · {x.confidence}
              </details>
            ))}
          <h2>Secular themes</h2>
          <p>Working hypotheses · for review</p>
          <div className="inv-grid">
            {research.themes.map((t) => (
              <article
                onClick={() => {
                  setTheme(t);
                  panel('Theme Deep-Dive');
                }}
                key={t.slug}
                id={'inv-' + t.slug}
              >
                <h3>
                  <button>{t.name}</button>
                </h3>
                {t.hypothesis}
                <p>
                  Bottleneck · {t.bottlenecks}
                  <br />
                  Risk · {t.risks}
                </p>
                {items
                  .filter((i) => i.themes.includes(t.slug))
                  .map((i) => (
                    <button
                      key={i.symbol}
                      onClick={(e) => {
                        e.stopPropagation();
                        instrument(i.symbol);
                      }}
                    >
                      {i.symbol}
                    </button>
                  ))}
              </article>
            ))}
          </div>
          <h2>Regime history</h2>
          {research.regimes.map((x) => (
            <details key={x.id}>
              <summary>
                {x.snapshot_date} · {x.regime_label} · {x.confidence}
              </summary>
              {x.summary} · {x.source}
              {json(x.evidence)}
            </details>
          ))}
        </>
      )}
      {view === 'Decisions' && (
        <>
          <h2>Decision Journal</h2>
          <button onClick={() => panel('Log Decision')}>+ Log Decision</button>
          <label>
            Decision instrument
            <select value={decisionSymbol} onChange={(event) => setDecisionSymbol(event.target.value)}>
              <option value="">All instruments</option>
              {Array.from(new Set(decisions.flatMap((decision) => decision.instruments))).sort().map((symbol) => (
                <option key={symbol}>{symbol}</option>
              ))}
            </select>
          </label>
          {decisions.filter((decision) => !decisionSymbol || decision.instruments.includes(decisionSymbol))
            .map((decision) => journal(decision, instrument, knownSymbols))}
        </>
      )}
      {view === 'Portfolio' && (
        <>
          <ConnectedAccounts revision={revision} />
          <h2>Confirmed Holdings</h2>
          <p>Watchlist candidates are never treated as owned investments. Confirmed entries stay local.</p>
          <button
            onClick={() => {
              setEditing(undefined);
              panel('Add Confirmed Holding');
            }}
          >
            + Add Confirmed Holding
          </button>
          <button onClick={() => panel(importTitle)}>{importTitle}</button>
          {!holdings.length ? (
            <article>No confirmed holdings yet.</article>
          ) : (
            <>
              <h3>Manual allocation · known values only</h3>
              <label>
                Group holdings by
                <select value={holdingGroup} onChange={(event) => {
                  setHoldingGroup(event.target.value as typeof holdingGroup);
                  setHoldingFilter(null);
                }}>
                  <option value="symbol">Security</option>
                  <option value="account">Account label</option>
                  <option value="asset">Asset class</option>
                  <option value="theme">Research theme</option>
                </select>
              </label>
              {holdingGroup === 'theme' && <p>Positions can belong to multiple research themes.</p>}
              {holdings.some((holding) => holding.market_value == null) && <p>Some positions have no recorded market value.</p>}
              {holdingFilter != null && <button type="button" onClick={() => setHoldingFilter(null)}>Show all positions</button>}
              {Array.from(groups).map(([key, group]) => {
                const valued = group.filter((holding) => holding.market_value != null);
                const value = valued.reduce((sum, holding) => sum + (holding.market_value ?? 0), 0);
                return <p key={key}>
                  <button type="button" aria-pressed={holdingFilter === key} onClick={() => setHoldingFilter(key)}>
                    {groupLabel(key)}
                  </button>
                  {' · '}{valued.length ? money(value) : 'Value unavailable'}
                  {total > 0 && valued.length > 0 && ` · ${(100 * value / total).toFixed(1)}%`}
                </p>;
              })}
            </>
          )}
          {holdingFilter != null && holdings.length > 0 && !groups.has(holdingFilter) && <p>No positions match this group.</p>}
          {(holdingFilter == null ? holdings : groups.get(holdingFilter) ?? []).map((h) => (
            <article key={h.id}>
              <button
                onClick={() => {
                  setEditing(h);
                  panel('Edit Holding');
                }}
              >
                Edit Holding
              </button>
              <h3>
                {h.symbol} · {h.account_label || 'No account label'}
              </h3>
              {knownSymbols.has(h.symbol) && <button type="button" onClick={() => instrument(h.symbol)}>
                View {h.symbol} research
              </button>}
              <p>
                {h.shares ?? '—'} shares · {money(h.market_value)} value · {money(h.cost_basis)} basis ·
                Expense ratio {h.expense_ratio ?? '—'}
              </p>
              <button
                onClick={() =>
                  run(async () => {
                    await api('portfolio/holdings/' + h.id, 'DELETE');
                    refresh();
                  })
                }
              >
                Remove confirmation
              </button>
            </article>
          ))}
          {analysis && <Exposure a={analysis} />}
          <article>
            <button onClick={() => panel(backupTitle)}>{backupTitle}</button>
          </article>
        </>
      )}
      <dialog ref={dialog} onCancel={() => panel('')}>
        <button onClick={() => panel('')}>Close</button>
        {drawer && (
          <>
            <h2>{drawer}</h2>
            {note}
            {drawer === backupTitle || drawer === importTitle ? (
              <Transfer
                backup={drawer === backupTitle}
                done={() => {
                  panel('');
                  refresh();
                  tell('Saved locally');
                }}
              />
            ) : drawer === 'Theme Deep-Dive' && theme ? (
              <>
                <h3>{theme.name}</h3>
                {theme.linked_instruments.map((i) => (
                  <button key={i.symbol} onClick={() => instrument(i.symbol)}>
                    {i.symbol}
                  </button>
                ))}
                {themeFields.map((f) => (
                  <p key={f}>
                    <strong>{label(f)}</strong>
                    <br />
                    {theme[f] || '—'}
                  </p>
                ))}
                <button onClick={() => panel('Edit Theme')}>Edit Theme</button>
              </>
            ) : drawer === 'Import Update' ? (
              <>
                <label>
                  Paste JSON
                  <textarea
                    rows={6}
                    value={raw}
                    onChange={(e) => {
                      paste(e.target.value);
                      select(undefined);
                      tell('');
                    }}
                  />
                </label>
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      select(undefined);
                      const e = await api<Audit>('events/stage', 'POST', raw);
                      select(e);
                      tell(e.already_applied ? 'Already imported' : '');
                      refresh();
                    })
                  }
                >
                  Preview Update
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      select(undefined);
                      const results = await api<{ status: string }[]>('inbox/scan', 'POST');
                      tell(results.map((x) => x.status).join(', ') || 'Inbox empty');
                      refresh();
                    })
                  }
                >
                  Scan Inbox
                </button>
                {selected && audit(selected)}
                <h2>Event Audit Log</h2>
                {events
                  .filter((e) => e.event_id !== selected?.event_id)
                  .map((e) => (
                    <details key={e.event_id} open={e.status === 'staged'}>
                      <summary>
                        {e.status} · {e.event_id} · {e.source_adapter}
                      </summary>
                      {audit(e)}
                    </details>
                  ))}
              </>
            ) : (
              <>
                {drawer === 'Inspector' && item && inspector(
                  item, holdings.filter((holding) => holding.symbol === item.symbol), total, themes,
                  (entry) => { setTheme(entry); panel('Theme Deep-Dive'); }, showManualPositions,
                )}
                <form
                  key={drawer + item?.symbol}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    run(() => submit(form));
                  }}
                >
                  {drawer === 'Edit Theme' && theme ? (
                    themeFields.map((f) => (
                      <label key={f}>
                        {label(f)}
                        {f === 'next_review_date' ? (
                          <input type="date" name={f} defaultValue={theme[f] ?? ''} />
                        ) : (
                          <textarea name={f} defaultValue={theme[f]} />
                        )}
                      </label>
                    ))
                  ) : drawer === 'Log Sector Snapshot' ? (
                    <>
                      <label>
                        Sector
                        <select name="sector_code">
                          {research.sector_rotation.map((s) => (
                            <option key={s.sector_code} value={s.sector_code}>
                              {s.sector_name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Date
                        <input required type="date" name="snapshot_date" />
                      </label>
                      <label>
                        Relative strength
                        <input type="number" step="any" min="0" max="10" name="relative_strength_score" />
                      </label>
                      <label>
                        Trend stage
                        <select name="trend_stage">
                          <option value="">Pending</option>
                          {options(['leading', 'improving', 'weakening', 'lagging', 'neutral'])}
                        </select>
                      </label>
                      <label>
                        Source
                        <input name="source" required />
                      </label>
                      <label>
                        Confidence
                        <select name="confidence">
                          {options(['unverified', 'verified', 'estimated', 'qualitative'])}
                        </select>
                      </label>
                      <label>
                        Valuation
                        <input name="valuation_note" />
                      </label>
                      <label>
                        Flows
                        <input name="flow_note" />
                      </label>
                    </>
                  ) : drawer === 'Inspector' && item ? (
                    <>
                      <h3>Quick edit</h3>
                      {fields.map((f) => (
                        <label key={f}>
                          {label(f)}
                          <textarea name={f} defaultValue={item[f]} />
                        </label>
                      ))}
                      <select name="research_state" defaultValue={item.research_state}>
                        {options(states)}
                      </select>
                      <select name="research_priority" defaultValue={item.research_priority}>
                        {options(priorities)}
                      </select>
                    </>
                  ) : drawer === 'Log Decision' ? (
                    <>
                      <select name="decision_type">{options(decisionTypes)}</select>
                      {[
                        'decision_date',
                        'title',
                        'summary',
                        'instruments',
                        'rationale',
                        'alternatives',
                        'invalidation_criteria',
                        'follow_up_date',
                        'provenance',
                        'uncertainty_note',
                      ].map((f, n) => (
                        <label key={f}>
                          {label(f)}
                          <input name={f} type={f.endsWith('date') ? 'date' : 'text'} required={n < 3} />
                        </label>
                      ))}
                    </>
                  ) : (
                    <>
                      <p>Use a nickname only. Omit account numbers and credentials.</p>
                      {[
                        'symbol',
                        'account_label',
                        'shares',
                        'market_value',
                        'cost_basis',
                        'expense_ratio',
                        'notes',
                      ].map((f, n) => (
                        <label key={f}>
                          {label(f)}
                          <input
                            defaultValue={editing?.[f as keyof Holding] ?? ''}
                            name={f}
                            required={!n}
                            type={n > 1 && f !== 'notes' ? 'number' : 'text'}
                            min="0"
                            step="any"
                          />
                        </label>
                      ))}
                    </>
                  )}
                  <button disabled={busy} className="ink">
                    {drawer.startsWith('Edit ') || drawer === 'Inspector' ? 'Save changes' : drawer}
                  </button>
                </form>
              </>
            )}
          </>
        )}
      </dialog>
    </main>
  );
}
function Trend({
  points,
  regime = false,
}: {
  points: { day: string; score: number; detail: string }[];
  regime?: boolean;
}) {
  const [index, pick] = useState<number>();
  if (points.length < (regime ? 1 : 2))
    return <p>{regime ? 'Pending evidence' : 'Need 2+ scored snapshots for trend'}</p>;
  const selected = points[index ?? -1] ?? points[points.length - 1];
  const start = Date.parse(points[0].day),
    span = Date.parse(points[points.length - 1].day) - start;
  const positions = points.map(({ day, score }, i) => [
    44 +
      640 * (span ? (Date.parse(day) - start) / span : points.length === 1 ? 0.5 : i / (points.length - 1)),
    regime ? 80 - score * 20 : 140 - score * 12,
  ]);
  return (
    <article>
      <svg
        viewBox="0 0 720 175"
        role="img"
        aria-label={regime ? 'Regime history' : 'Historical score sparkline'}
      >
        {regime &&
          ['#dce9da', '#eee9d9', '#f4ddd0'].map((fill, i) => (
            <rect key={fill} fill={fill} x="33" y={10 + 47 * i} width="665" height="47" />
          ))}
        {(regime ? ['+3', '0', '−3'] : ['10', '5', '0']).map((v, i) => (
          <text key={v} y={25 + i * 60}>
            {v}
          </text>
        ))}
        <polyline
          points={positions.map((p) => p.join(',')).join(' ')}
          fill="none"
          stroke="#346554"
          strokeWidth="3"
        />
        {positions.map(([x, y], i) => (
          <circle
            tabIndex={0}
            key={i}
            cx={x}
            cy={y}
            r="6"
            fill={selected === points[i] ? '#ab6029' : '#235443'}
            onFocus={() => pick(i)}
            onMouseEnter={() => pick(i)}
            onClick={() => pick(i)}
          >
            <title>
              {points[i].day} · {points[i].detail}
            </title>
          </circle>
        ))}
        <text x="33" y="171">
          {points[0].day}
        </text>
        <text x="696" textAnchor="end" y="171">
          {points[points.length - 1].day}
        </text>
      </svg>
      <strong>
        {selected.day} · {+selected.score.toFixed(2)}
      </strong>{' '}
      · {selected.detail}
    </article>
  );
}
const bondKeys = ['yield', 'duration', 'real_yield', 'credit_risk', 'expense_ratio', 'maturity'];
function Markets({ data, inspect, log }: { data: Research; inspect: (s: string) => void; log: () => void }) {
  return (
    <>
      <h2>Market Regime Timeline</h2>
      <Trend
        regime
        points={data.regime_history.map((r) => ({
          day: r.snapshot_date,
          score: r.regime_score,
          detail: [r.primary_trend, r.short_term_momentum, r.summary, r.source].filter(Boolean).join(' · '),
        }))}
      />
      <h2>11-Sector Rotation</h2>
      <button onClick={log}>+ Log Sector Snapshot</button> · {data.sector_snapshot_count} observations
      <article className="ledger">
        <table>
          <thead>
            <tr>
              {['Sector', 'Stage', 'Strength / 10', 'Valuation', 'Flows', 'Evidence'].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.sector_rotation.map((s) => (
              <tr key={s.sector_code}>
                <td>
                  {s.sector_name} <small>{s.sector_code}</small>
                </td>
                <td>
                  <span className={'stage ' + s.trend_stage}>{s.trend_stage ?? 'Pending'}</span>
                </td>
                <td>
                  {s.relative_strength_score == null ? (
                    '—'
                  ) : (
                    <>
                      <meter max={10} value={s.relative_strength_score} /> {s.relative_strength_score}
                    </>
                  )}
                </td>
                <td>{s.valuation_note || '—'}</td>
                <td>{s.flow_note || '—'}</td>
                <td>
                  {s.source ?? '—'} {s.snapshot_date}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </article>
      <h2>Fixed Income · Bond Comparison</h2>
      <article className="ledger">
        <table>
          <thead>
            <tr>
              {[
                'Symbol',
                'Yield %',
                'Duration (yr)',
                'Real yield %',
                'Credit risk',
                'Expense %',
                'Maturity',
                'Research state',
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.bond_comparison.map((b) => (
              <tr
                title={[b.snapshot_date, b.source].filter(Boolean).join(' · ')}
                key={b.symbol}
                onClick={() => inspect(b.symbol)}
              >
                <td>
                  <button>{b.symbol}</button>
                </td>
                {bondKeys.map((k) => (
                  <td key={k}>{b.bond_metrics[k] ?? '—'}</td>
                ))}
                <td>{b.research_state}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </article>
    </>
  );
}
const pct = (n: number | null) => (n == null ? '—' : n.toFixed(2) + '%');
function Exposure({ a }: { a: Analytics }) {
  const [extra, toggle] = useState(false);
  const c = a.concentration;
  return (
    <>
      <h2>Allocation & Exposure</h2>
      <p>
        Market {money(a.total_market_value)} · Basis {money(a.total_cost_basis)} · Unrealized{' '}
        {money(a.unrealized_gain_loss)} ({pct(a.unrealized_gain_loss_pct)})
      </p>
      <div className="inv-grid">
        <article>
          <h3>Asset type</h3>
          {a.allocation_by_asset_type.map((r) => (
            <p key={r.asset_type}>
              {label(r.asset_type)} ({r.holding_count}) · {money(r.market_value)} · {pct(r.weight_pct)}
            </p>
          ))}
        </article>
        <article>
          <h3>Secular themes</h3>
          <small>Symbols can count toward multiple themes.</small>
          {a.allocation_by_theme.map((r) => (
            <p key={r.name}>
              {r.name} · {pct(r.weight_pct)} · {money(r.market_value)}
              <br />
              {r.symbols.join(', ')}
            </p>
          ))}
        </article>
        <article>
          <h3>Concentration Posture</h3>Largest · {c.largest_holding_symbol ?? '—'}{' '}
          {pct(c.largest_holding_pct)}
          <p>Top three · {pct(c.top3_pct)}</p>
          {c.warnings.join(' ')}
        </article>
      </div>
      <h2>Advisory Fee Comparison</h2>
      <article className="ledger">
        Known expenses on {money(a.covered_value)} · Weighted ratio {pct(a.weighted_expense_ratio_pct)} ·
        Annual fees {money(a.estimated_annual_fund_fees)}
        <p>
          Illustrative cumulative drag at 7% nominal annual return with annual fees and no cash flows. Only
          holdings with both value and expense ratio are included.
        </p>
        <label>
          <input type="checkbox" checked={extra} onChange={(e) => toggle(e.target.checked)} /> Show additional
          drag vs self-directed
        </label>
        <table>
          <thead>
            <tr>
              {['Advisor', 'Combined', '1 year', '5 years', '10 years'].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {a.fee_comparison.map((r) => (
              <tr key={r.advisory_pct}>
                <td>
                  {pct(r.advisory_pct)} {!r.advisory_pct && 'Self-directed'}
                </td>
                <td>{pct(r.total_pct)}</td>
                {r.drag.map((v, i) => (
                  <td key={i}>
                    {money(v == null ? null : +(v - (extra ? a.fee_comparison[0].drag[i]! : 0)).toFixed(2))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </article>
    </>
  );
}
const backupTitle = 'Local Encrypted Backup & Restore',
  importTitle = 'Import Holdings (CSV / JSON)';
function Transfer({ backup, done }: { backup: boolean; done: () => void }) {
  const [raw, setRaw] = useState(''),
    [passphrase, setPass] = useState(''),
    [preview, setPreview] = useState<{
      rows?: Omit<Holding, 'id'>[];
      matched_symbols?: string[];
      warnings?: string[];
      totals?: { market_value: number | null; cost_basis: number | null };
      exported_at?: string;
      record_counts?: Record<string, number>;
    }>(),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(false);
  function change(value: string) {
    setRaw(value);
    setPreview(undefined);
    fail('');
  }
  async function action(step: 'export' | 'preview' | 'apply') {
    setBusy(true);
    fail('');
    try {
      if (step === 'export') {
        const data = await api('backup/export', 'POST', { passphrase });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
        link.download = 'investing.enc.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        return;
      }
      const data = backup
        ? await api('backup/restore', 'POST', {
            backup: JSON.parse(raw),
            passphrase,
            dry_run: step === 'preview',
          })
        : await api(
            'portfolio/holdings/import/' + step,
            'POST',
            preview?.rows ?? (raw.trim().startsWith('[') ? JSON.parse(raw) : { csv: raw }),
          );
      if (step === 'apply') done();
      else setPreview(data as typeof preview);
    } catch (e) {
      fail(e instanceof SyntaxError ? 'Invalid JSON' : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy}>
      {backup ? (
        <>
          <label>
            Passphrase
            <input
              type="password"
              autoComplete="off"
              value={passphrase}
              onChange={(e) => {
                setPass(e.target.value);
                setPreview(undefined);
              }}
            />
          </label>
          <p>Use at least eight characters. Keep your passphrase safe. There is no recovery service.</p>
          <button disabled={passphrase.length < 8} onClick={() => action('export')}>
            Download encrypted backup
          </button>
          <h3>Restore from a file or paste JSON</h3>
        </>
      ) : (
        <p>Use nicknames only. Expense ratios are percentages. CSV header or equivalent JSON array fields</p>
      )}
      <input
        type="file"
        accept={backup ? '.json' : '.csv,.json'}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) {
            change('');
            setBusy(true);
            try {
              change(await f.text());
            } catch {
              fail('Unable to read file');
            } finally {
              setBusy(false);
            }
          }
        }}
      />
      <label>
        {backup ? 'Backup JSON' : 'Holdings CSV or JSON'}
        <textarea
          rows={6}
          placeholder={
            backup ? '' : 'symbol,account_label,shares,cost_basis,market_value,expense_ratio,notes'
          }
          value={raw}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <button disabled={!raw || (backup && passphrase.length < 8)} onClick={() => action('preview')}>
        {backup ? 'Verify & Preview' : 'Preview Holdings'}
      </button>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <>
          <h3>{backup ? 'Verified backup' : 'Preview confirmed holdings'}</h3>
          {preview.record_counts && (
            <>
              <p>Exported {preview.exported_at}</p>
              {Object.entries(preview.record_counts).map(([k, n]) => (
                <div key={k}>
                  {label(k.replace('investing_', ''))} · {n}
                </div>
              ))}
            </>
          )}
          {preview.rows && (
            <>
              <p>
                {preview.rows.length} rows · Watchlist matches {preview.matched_symbols?.join(', ') || '—'}
              </p>
              {preview.totals && (
                <p>
                  Market {money(preview.totals.market_value)} · Basis {money(preview.totals.cost_basis)}
                </p>
              )}
              <div className="import-rows">
                {preview.rows.map((r, i) => (
                  <article key={i}>
                    <strong>
                      {r.symbol} · {r.account_label || '—'}
                    </strong>
                    <br />
                    {r.shares ?? '—'} shares · Market {money(r.market_value)} · Basis {money(r.cost_basis)} ·
                    Expenses {r.expense_ratio == null ? '—' : r.expense_ratio + '%'}
                    <br />
                    {r.notes}
                  </article>
                ))}
              </div>
              <p>{preview.warnings?.join(' ')}</p>
            </>
          )}
          {backup && (
            <p>Restoring replaces all local Investing data, including research history and holdings.</p>
          )}
          <button className="ink" onClick={() => action('apply')}>
            {backup ? 'Restore Backup' : 'Approve Holdings'}
          </button>
        </>
      )}
    </fieldset>
  );
}

const themeFields = [
  'hypothesis',
  'key_drivers',
  'bottlenecks',
  'valuation_notes',
  'risks',
  'invalidation_criteria',
  'next_review_date',
] as const;
