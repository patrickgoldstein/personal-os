import React, { useEffect, useState } from 'react';
import { api, type RoutingSettings } from './academicShared';

type Price = {
  input: number;
  cached_input: number | null;
  output: number;
};

type BreakdownEntry = {
  model: string;
  task: string;
  requests: number;
  unpriced: number;
  estimated_cost: number;
};

type BudgetSummary = {
  month: string;
  monthly_budget: number;
  estimated_cost: number;
  remaining: number | null;
  requests: number;
  unpriced: number;
  prices: Record<string, Price>;
  breakdown: BreakdownEntry[];
};

const formatMoney = (amount: number): string =>
  amount.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });

export default function Budget({ revision }: { revision: number }) {
  const [summary, setSummary] = useState<BudgetSummary | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [error, setError] = useState('');
  const [monthlyTarget, setMonthlyTarget] = useState('30');
  const [modelId, setModelId] = useState('');
  const [inputRate, setInputRate] = useState('');
  const [cachedInputRate, setCachedInputRate] = useState('');
  const [outputRate, setOutputRate] = useState('');
  const [routing, setRouting] = useState<RoutingSettings | null>(null);
  const [fastModel, setFastModel] = useState('');
  const [deepModel, setDeepModel] = useState('');
  const [routingSaved, setRoutingSaved] = useState('');
  const [busy, setBusy] = useState(false);

  async function loadBudget(): Promise<BudgetSummary> {
    const [data, routingData] = await Promise.all([
      api<BudgetSummary>('/budget'),
      api<RoutingSettings>('/ai/routing').catch(() => null),
    ]);
    setSummary(data);
    if (routingData) {
      setRouting(routingData);
      setFastModel(routingData.fast_model);
      setDeepModel(routingData.deep_model);
    }
    return data;
  }

  async function saveRouting(e: React.FormEvent) {
    e.preventDefault();
    if (!fastModel.trim() || !deepModel.trim()) return;
    setBusy(true);
    setError('');
    setRoutingSaved('');
    try {
      const updated = await api<RoutingSettings>('/ai/routing', 'PUT', {
        fast_model: fastModel.trim(),
        deep_model: deepModel.trim(),
        task_tiers: routing?.task_tiers || {},
      });
      setRouting(updated);
      setFastModel(updated.fast_model);
      setDeepModel(updated.deep_model);
      setRoutingSaved('Model routing saved.');
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    loadBudget().catch((err) => setError(String(err)));
  }, [revision]);

  async function saveBudgetSettings(prices: Record<string, Price>, amount: number) {
    setBusy(true);
    setError('');
    try {
      await api('/budget', 'PUT', { monthly_budget: amount, prices });
      await loadBudget();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel budget-panel" style={{ marginBottom: 16 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div>
          <small className="eyebrow">
            AI SPENDING · {summary?.month || 'CURRENT MONTH'} UTC
          </small>
          <h2 style={{ margin: '6px 0' }}>
            {summary ? formatMoney(summary.estimated_cost) : '—'}{' '}
            <small className="muted" style={{ fontSize: 14 }}>
              estimated / {summary ? formatMoney(summary.monthly_budget) : '—'}
            </small>
          </h2>
        </div>
        <button
          onClick={() => {
            if (!isOpen && summary) {
              setMonthlyTarget(String(summary.monthly_budget));
            }
            setIsOpen(!isOpen);
          }}
        >
          {isOpen ? 'Close' : 'Budget & usage'}
        </button>
      </div>

      {summary && (
        <>
          <progress
            aria-label="Estimated share of budget used"
            max={summary.monthly_budget || 1}
            value={Math.min(summary.estimated_cost, summary.monthly_budget || 1)}
            style={{
              width: '100%',
              accentColor:
                summary.estimated_cost > summary.monthly_budget ? '#b65c25' : '#256b69',
            }}
          />
          <p className="muted">
            {summary.requests} logged requests ·{' '}
            {summary.unpriced
              ? `${summary.unpriced} unpriced; total incomplete`
              : summary.remaining !== null && summary.remaining < 0
                ? `${formatMoney(-summary.remaining)} over target`
                : `${formatMoney(summary.remaining ?? 0)} remaining against target`}{' '}
            · advisory only
          </p>
        </>
      )}

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {isOpen && summary && (
        <>
          <p>
            USD estimates from successful calls logged by Personal OS, not provider invoices.
            Current entered rates are applied to all logged calls this month; changes may revise
            earlier estimates. No spending cap or request blocking.
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveBudgetSettings(summary.prices, Number(monthlyTarget));
            }}
          >
            <label>
              Monthly target (USD)
              <input
                type="number"
                min="0"
                max="100000"
                step="0.01"
                required
                value={monthlyTarget}
                onChange={(e) => setMonthlyTarget(e.target.value)}
              />
            </label>
            <button disabled={busy}>Save target</button>
          </form>

          <h3>Model routing</h3>
          <p>
            Configure task-based model tiers. Fast tier handles quick hints, explanations, and
            Socratic probes; Deep tier handles complex math feedback, handwritten photos, exam
            grading, cold-start derivations, and extraction.
          </p>
          <form className="routing-form" onSubmit={saveRouting}>
            <label>
              Fast tier model
              <input
                aria-label="Fast tier model"
                required
                placeholder="e.g. gpt-4o-mini"
                value={fastModel}
                onChange={(e) => setFastModel(e.target.value)}
              />
            </label>
            <label>
              Deep tier model
              <input
                aria-label="Deep tier model"
                required
                placeholder="e.g. gpt-4o"
                value={deepModel}
                onChange={(e) => setDeepModel(e.target.value)}
              />
            </label>
            <button disabled={busy || !fastModel.trim() || !deepModel.trim()}>
              Save model routing
            </button>
            {routingSaved && (
              <small role="status" className="muted">
                {routingSaved}
              </small>
            )}
          </form>

          <h3>Model prices per million tokens</h3>
          <p>
            Use exact returned model IDs from the breakdown below and rates from{' '}
            <a href="https://openai.com/api/pricing/" target="_blank" rel="noreferrer">
              provider pricing
            </a>
            . Missing cached-input prices leave cached calls unpriced.
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!modelId.trim()) return;
              void saveBudgetSettings(
                {
                  ...summary.prices,
                  [modelId.trim()]: {
                    input: Number(inputRate),
                    cached_input: cachedInputRate === '' ? null : Number(cachedInputRate),
                    output: Number(outputRate),
                  },
                },
                summary.monthly_budget,
              );
            }}
          >
            <input
              required
              placeholder="Exact model ID"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
            />
            <label>
              Input USD
              <input
                type="number"
                min="0"
                step="any"
                required
                value={inputRate}
                onChange={(e) => setInputRate(e.target.value)}
              />
            </label>
            <label>
              Cached input USD (optional)
              <input
                type="number"
                min="0"
                step="any"
                value={cachedInputRate}
                onChange={(e) => setCachedInputRate(e.target.value)}
              />
            </label>
            <label>
              Output USD
              <input
                type="number"
                min="0"
                step="any"
                required
                value={outputRate}
                onChange={(e) => setOutputRate(e.target.value)}
              />
            </label>
            <button disabled={busy}>Save model price</button>
          </form>

          {Object.entries(summary.prices).map(([id, price]) => (
            <div className="entry" key={id}>
              <b>{id}</b>
              <p>
                Input {formatMoney(price.input)} · Cached{' '}
                {price.cached_input === null ? 'Unset' : formatMoney(price.cached_input)} · Output{' '}
                {formatMoney(price.output)}
              </p>
              <button
                onClick={() => {
                  setModelId(id);
                  setInputRate(String(price.input));
                  setCachedInputRate(
                    price.cached_input === null ? '' : String(price.cached_input),
                  );
                  setOutputRate(String(price.output));
                }}
              >
                Edit rates
              </button>
            </div>
          ))}

          <h3>Monthly breakdown</h3>
          {summary.breakdown.length === 0 ? (
            <p>No logged calls this month.</p>
          ) : (
            summary.breakdown.map((entry) => (
              <div key={`${entry.model}|${entry.task}`} className="entry">
                <b>
                  {entry.task} · {entry.model}
                </b>
                <p>
                  {entry.requests} requests · {formatMoney(entry.estimated_cost)} priced portion
                  {entry.unpriced ? ` · ${entry.unpriced} unpriced` : ''}
                </p>
              </div>
            ))
          )}

          <p className="muted">
            Includes only logged successful responses. Failed calls, other apps, non-token charges
            and provider adjustments may be missing. Verify against the provider usage dashboard.
          </p>
          <button onClick={() => loadBudget().catch((err) => setError(String(err)))}>
            Refresh
          </button>
        </>
      )}
    </section>
  );
}
