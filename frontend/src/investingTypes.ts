export type Decision = {
  id: number;
  decision_date: string;
  decision_type: string;
  title: string;
  summary: string;
  rationale: string;
  alternatives: string[];
  invalidation_criteria: string;
  follow_up_date: string | null;
  provenance: string;
  uncertainty_note: string;
  instruments: string[];
  confidence: string;
};
export type Instrument = {
  symbol: string;
  name: string;
  asset_type: string;
  research_priority: string;
  research_state: string;
  weighted_score: number | null;
  is_held: boolean;
  themes: string[];
  thesis: string;
  entry_criteria: string;
  risks: string;
  invalidation_criteria: string;
  thesis_version: number;
};
export type Snapshot = {
  weighted_score: number | null;
  id: number;
  snapshot_date: string;
  source: string;
  confidence: string;
  methodology_version: string;
  valuation_score: number | null;
  fundamentals_score: number | null;
  technicals_score: number | null;
  macro_sector_score: number | null;
  bond_metrics: Record<string, string | number | null> | null;
  notes: string;
  component_inputs: object;
};
export type Detail = Instrument & {
  snapshots: Snapshot[];
  decisions: Decision[];
};
type Regime = {
  id: number;
  regime_score: number;
  regime_label: string;
  primary_trend: string;
  short_term_momentum: string;
  snapshot_date: string;
  source: string;
  confidence: string;
  summary: string;
  evidence: object;
};
export type Overview = {
  profile: {
    primary_horizon: string;
    secular_horizon: string;
    baseline_dca_monthly: number;
    opportunistic_reserve_min: number;
    opportunistic_reserve_max: number;
    scheduled_reviews: { name: string; next: string }[];
  } | null;
  regime: Regime | null;
  priority_candidates: Instrument[];
  pending_count: number;
  latest_decision: Decision | null;
  recent_events: {
    event_id: string;
    status: string;
    preview_summary: { summary: string };
  }[];
};
export type Research = {
  themes: Theme[];
  regime_history: Regime[];
  sector_snapshot_count: number;
  sector_rotation: {
    sector_code: string;
    sector_name: string;
    trend_stage: string | null;
    relative_strength_score: number | null;
    valuation_note: string | null;
    flow_note: string | null;
    source: string | null;
    snapshot_date: string | null;
  }[];
  bond_comparison: (Instrument & {
    bond_metrics: Record<string, string | number | null>;
    source: string | null;
    snapshot_date: string | null;
  })[];
  reports: {
    id: number;
    title: string;
    report_type: string;
    report_date: string;
    summary: string;
    body_markdown: string;
    source: string;
    confidence: string;
  }[];
  regimes: Regime[];
};
export type Holding = {
  notes: string;
  id: number;
  symbol: string;
  account_label: string;
  market_value: number | null;
  shares: number | null;
  cost_basis: number | null;
  expense_ratio: number | null;
};
export type Audit = {
  event_id: string;
  source_adapter: string;
  created_at: string;
  status: string;
  provenance: string;
  diff_summary: Record<string, unknown[]>;
  payload: { summary?: string };
  already_applied?: boolean;
  error_message: string | null;
};
export type Theme = {
  name: string;
  slug: string;
  hypothesis: string;
  key_drivers: string;
  bottlenecks: string;
  risks: string;
  valuation_notes: string;
  invalidation_criteria: string;
  next_review_date: string | null;
  linked_instruments: Instrument[];
};
type Amount = number | null;
type Exposure = { market_value: Amount; weight_pct: Amount };
export type Analytics = {
  total_market_value: Amount;
  total_cost_basis: Amount;
  unrealized_gain_loss: Amount;
  unrealized_gain_loss_pct: Amount;
  weighted_expense_ratio_pct: Amount;
  estimated_annual_fund_fees: Amount;
  covered_value: Amount;
  allocation_by_asset_type: (Exposure & {
    asset_type: string;
    holding_count: number;
  })[];
  allocation_by_theme: (Exposure & { name: string; symbols: string[] })[];
  concentration: {
    largest_holding_symbol: string | null;
    largest_holding_pct: Amount;
    top3_pct: Amount;
    warnings: string[];
  };
  fee_comparison: { advisory_pct: number; total_pct: Amount; drag: Amount[] }[];
};
