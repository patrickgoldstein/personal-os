"""Local research ledger. Only explicit portfolio requests can record ownership."""

import investing_backup as archive
import json, os, re, unicodedata
from pathlib import Path
from datetime import datetime, timezone
from uuid import uuid4
from fastapi import APIRouter, Body, HTTPException, Request
from jsonschema import Draft202012Validator, FormatChecker
from pydantic import BaseModel, ConfigDict, Field, NonNegativeFloat

router = APIRouter(prefix="/api/investing")
ROOT = Path(__file__).resolve().parents[1]
SCHEMA = json.loads((ROOT / "schemas/investing-event.schema.json").read_text())
VALIDATOR = Draft202012Validator(SCHEMA, format_checker=FormatChecker())
LABELS = SCHEMA["properties"]["mutations"]["properties"]["regime_snapshot"][
    "properties"
]["regime_label"]["enum"][:7]
GROUPS = {}
THEMES = []
PRIORITY = []
NEXT = ""


def db():
    import app

    return app.db()


def rows(c, query, args=()):
    return [
        {
            k.removesuffix("_json"): (
                json.loads(v) if k.endswith("_json") and v is not None else v
            )
            for k, v in dict(row).items()
        }
        for row in c.execute(query, args)
    ]


def insert(c, table, **data):
    # Column names originate only from closed schemas or internal literals.
    fields = [
        k + "_json" if isinstance(v, (dict, list)) else k for k, v in data.items()
    ]
    return c.execute(
        f"INSERT INTO investing_{table} ({','.join(fields)}) VALUES ({','.join('?' for _ in fields)})",
        [json.dumps(v) if isinstance(v, (dict, list)) else v for v in data.values()],
    ).lastrowid


SECTORS = {
    "XLK": "Technology",
    "XLI": "Industrials",
    "XLF": "Financials",
    "XLV": "Healthcare",
    "XLE": "Energy",
    "XLU": "Utilities",
    "XLB": "Materials",
    "XLY": "Consumer Discretionary",
    "XLP": "Consumer Staples",
    "XLC": "Communication Services",
    "XLRE": "Real Estate",
}


def seed_defaults(c):
    c.executemany(
        "INSERT OR IGNORE INTO investing_sector_snapshots(sector_code,sector_name) VALUES(?,?)",
        SECTORS.items(),
    )
    if not c.execute('SELECT 1 FROM investing_profile').fetchone():
        insert(c, 'profile', id=1, baseline_dca_monthly=0, dca_reported_by_user=0,
               opportunistic_reserve_min=0, opportunistic_reserve_max=0,
               scheduled_reviews=[{'name': 'Demo research review', 'id': 'demo-review',
                                   'next': datetime.now(timezone.utc).date().isoformat()}])
    if not c.execute('SELECT 1 FROM investing_themes').fetchone():
        for name in ('Defense', 'Robotics', 'Infrastructure', 'Materials', 'Energy',
                     'AI and computing', 'Sensors', 'Health', 'Transport', 'Research'):
            insert(c, 'themes', name=name, slug=name.lower().replace(' ', '-'),
                   hypothesis='Demo only: a fictional research theme.',
                   bottlenecks='Demo only', risks='Demo only')
    if not c.execute('SELECT 1 FROM investing_instruments').fetchone():
        equities = ['NVDA'] + [f'DEMO{i:02d}' for i in range(1, 28)]
        bonds = ['IEF', 'UST-DIRECT'] + [f'BOND{i:02d}' for i in range(1, 8)]
        for symbol in equities + bonds:
            insert(c, 'instruments', symbol=symbol, name=('Demo: NVIDIA' if symbol == 'NVDA' else f'Demo: {symbol}'),
                   asset_type=('treasury' if symbol == 'UST-DIRECT' else
                               'fixed_income_etf' if symbol in bonds else 'equity'),
                   universe_group='fixed_income' if symbol in bonds else 'demo',
                   research_priority='medium')
        c.execute("INSERT OR IGNORE INTO investing_instrument_themes SELECT i.id, t.id FROM investing_instruments i, investing_themes t WHERE i.symbol='NVDA' AND t.slug IN ('robotics','ai-and-computing')")
    if not c.execute('SELECT 1 FROM investing_regime_snapshots').fetchone():
        insert(c, 'regime_snapshots', snapshot_date='2026-01-01', regime_score=0,
               regime_label='NEUTRAL', source='Demo only', evidence={})
    if not c.execute('SELECT 1 FROM investing_decisions').fetchone():
        insert(c, 'decisions', decision_date='2026-01-01', decision_type='no_action',
               title='Review fictional prototype alternatives', summary='Demo only.',
               instruments=['NVDA'], provenance='Synthetic demo')


def require(ok, message="Invalid research update", code=422):
    if not ok:
        raise HTTPException(code, message)


def guard(value):
    if isinstance(value, dict):
        for k, v in value.items():
            guard(k)
            require(
                re.sub("[^a-z0-9]", "", k.lower())
                not in {
                    "shares",
                    "balance",
                    "positions",
                    "portfolio",
                    "quantity",
                    "holding",
                    "orders",
                    "order",
                    "trade",
                    "trades",
                    "login",
                    "auth",
                    "username",
                    "passphrase",
                    "apikey",
                    "pwd",
                    "pin",
                    "cashbalance",
                },
                "Private or execution fields blocked",
            )
            guard(v)
    elif isinstance(value, list):
        for v in value:
            guard(v)
    elif isinstance(value, str):
        require(not re.search(r"[\ud800-\udfff]", value), "Invalid text")
        s = unicodedata.normalize("NFKC", value).lower()
        compact = re.sub(r"[^a-z0-9]", "", s)
        bad = re.search(
            r"account|acct|routing|ssn|socialsecurity|apikey|secret|token|password|credential|brokerage|statementofassets|portfolioholdings|holdings|costbasis|marketvalue|sharesowned|iban|bearer|privatekey|placeorder|submitorder|executetrade|executeorder|orderexecution|autotrade|placeanorder|executeatrade|buyorder|sellorder|sendorder|oauth|authorization|bankstatement|monthlystatement|portfoliostatement|transactionhistory|startingbalance|endingbalance|mypositions|myshares",
            compact,
        )
        require(
            not bad
            and not re.search(
                r"xox|(?<![a-z])sk-|gh[pousr]_|github_pat_|ya29\.|eyj[\w-]+\.eyj|"
                r"\d{9,}|\b\d{3}-\d{2}-\d{4}\b|(?:\d[ -]?){12,}|"
                r"\b(?:own|hold|held|bought)\s+[\d,.]+\s+(?:[a-z]+\s+)?shares\b",
                s,
            ),
            "Sensitive data or execution request blocked",
        )


def validate(p):
    try:
        json.dumps(p, allow_nan=False)
        guard(p)
        error = next(VALIDATOR.iter_errors(p), None)
        if error:
            raise HTTPException(
                422,
                "Invalid field at "
                + "/".join(map(str, error.path))
                + " ("
                + str(error.validator)
                + ")",
            )
        require(any(p["mutations"].values()), "Empty event")
    except (ValueError, RecursionError):
        raise HTTPException(422, "Invalid JSON")


def mutate(c, p, apply=False):
    m = p["mutations"]
    diff = dict(
        creates=[],
        updates=[],
        snapshots_added=[],
        decisions=[],
        reports=[],
        warnings=[],
    )
    known = {r["symbol"]: r for r in rows(c, "select * from investing_instruments")}
    themes = {r["slug"]: r["id"] for r in rows(c, "select * from investing_themes")}
    seen = set()
    for up in m.get("instrument_upserts", []):
        fields = {k: v for k, v in up.items() if v is not None}
        s = fields.pop("symbol")
        require(s not in seen, "Repeated symbol")
        seen.add(s)
        tags = fields.pop("themes", None)
        old = known.get(s)
        if old:
            i = old["id"]
            changes = {k: [old[k], v] for k, v in fields.items() if old[k] != v}
            if tags is not None:
                changes["themes"] = [
                    [
                        r[0]
                        for r in c.execute(
                            "select slug from investing_themes join investing_instrument_themes on id=theme_id where instrument_id=? order by slug",
                            (i,),
                        )
                    ],
                    tags,
                ]
            diff["updates"].append(dict(symbol=s, changes=changes))
            if apply and changes:
                for k, v in fields.items():
                    c.execute(
                        f"update investing_instruments set {k}=? where id=?", (v, i)
                    )
                c.execute(
                    "update investing_instruments set thesis_version=thesis_version+?, updated_at=CURRENT_TIMESTAMP where id=?",
                    ("thesis" in changes, i),
                )
        else:
            require("asset_type" in fields, "New symbols need asset_type")
            fields.setdefault("name", s)
            fields.setdefault("universe_group", "custom")
            diff["creates"].append(up)
            i = insert(c, "instruments", symbol=s, **fields) if apply else None
            known[s] = {"id": i}
        if tags is not None:
            require(
                set(tags) <= themes.keys() and len(set(tags)) == len(tags),
                "Unknown or duplicate theme",
            )
            if apply:
                c.execute(
                    "delete from investing_instrument_themes where instrument_id=?",
                    (i,),
                )
                c.executemany(
                    "insert into investing_instrument_themes values (?,?)",
                    [(i, themes[t]) for t in tags],
                )
    for key, table, target in [
        ("research_snapshots", "research_snapshots", "snapshots_added"),
        ("regime_snapshot", "regime_snapshots", "snapshots_added"),
        ("decision_entries", "decisions", "decisions"),
        ("reports", "reports", "reports"),
    ]:
        items = m.get(key) or []
        for item in ([items] if isinstance(items, dict) else items):
            d = dict(item, event_id=p["event_id"])
            d.setdefault(
                "provenance" if table == "decisions" else "source", p["provenance"]
            )
            if table == "research_snapshots":
                s = d.pop("symbol")
                require(s in known, "Unknown snapshot instrument")
                d["instrument_id"] = known[s]["id"]
                scores = [
                    d.get(k + "_score")
                    for k in ["valuation", "fundamentals", "technicals", "macro_sector"]
                ]
                if any(v is not None for v in scores):
                    require(
                        d.get("component_inputs") and d["source"].strip(),
                        "Scores need inputs and source",
                    )
                if None in scores:
                    diff["warnings"].append(
                        s + " · incomplete evidence, no weighted score"
                    )
                else:
                    d["weighted_score"] = sum(
                        v * w for v, w in zip(scores, [0.30, 0.30, 0.25, 0.15])
                    )
                if d.get("bond_metrics") is None:
                    d.pop("bond_metrics", None)
            if table == "regime_snapshots":
                label = LABELS[int(d["regime_score"]) + 3]
                require(d.get("regime_label") in (None, label), "Regime label mismatch")
                d["regime_label"] = label
            diff[target].append(item)
            if apply:
                insert(c, table, **d)
    for d in m.get("sector_snapshots", []):
        diff["snapshots_added"].append(d)
        if apply:
            insert(
                c,
                "sector_snapshots",
                sector_name=SECTORS[d["sector_code"]],
                event_id=p["event_id"],
                **d,
            )
    for d in m.get("theme_updates", []):
        slug = d["slug"]
        require(slug in themes, "Unknown theme")
        old = rows(c, "select * from investing_themes where slug=?", (slug,))[0]
        diff["updates"].append(dict(theme=slug, before={k: old[k] for k in d}, after=d))
        if apply:
            fields = [k for k in d if k != "slug"]
            c.execute(
                "update investing_themes set "
                + ",".join(k + "=?" for k in fields)
                + ",updated_at=CURRENT_TIMESTAMP where slug=?",
                [*[d[k] for k in fields], slug],
            )
    return diff


def event(c, eid):
    data = rows(c, "select * from investing_events where event_id=?", (eid,))
    return data[0] if data else None


def stage(c, p, adapter="paste_json", ref=""):
    validate(p)
    eid = p["event_id"]
    old = event(c, eid)
    if old:
        require(old["payload"] == p, "Event ID reused with different content", 409)
        return dict(old, already_applied=old["status"] == "approved", duplicate=True)
    diff = mutate(c, p)
    insert(
        c,
        "events",
        event_id=eid,
        schema_version=p["schema_version"],
        source_adapter=adapter,
        source_ref=ref or p.get("source_ref", ""),
        source_timestamp=p["source_timestamp"],
        provenance=p["provenance"],
        payload=p,
        preview_summary={"summary": p.get("summary", "")},
        diff_summary=diff,
    )
    return event(c, eid)


def parse(raw):
    def unique(pairs):
        require(len(dict(pairs)) == len(pairs), "Duplicate JSON key")
        return dict(pairs)

    try:
        require(len(raw) <= 1000000, "File too large")
        return json.loads(raw, object_pairs_hook=unique)
    except (ValueError, RecursionError):
        raise HTTPException(422, "Malformed JSON")


@router.post("/events/stage")
async def paste(request: Request):
    require(
        request.headers.get("content-type", "").split(";")[0].lower()
        == "application/json",
        "JSON required",
    )
    p = parse(await request.body())
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        return stage(c, p)


def resolve(c, eid, approve, reason=""):
    e = event(c, eid)
    require(e, "Unknown event", 404)
    if approve and e["status"] == "approved":
        return dict(e, already_applied=True)
    require(e["status"] == "staged", "Already resolved", 409)
    diff = {}
    if approve:
        validate(e["payload"])
        require(
            mutate(c, e["payload"]) == e["diff_summary"],
            "Preview changed. Reject and restage with a new ID.",
            409,
        )
        diff = mutate(c, e["payload"], True)
    c.execute(
        "update investing_events set status=?,resolved_at=CURRENT_TIMESTAMP,applied_summary_json=?,error_message=? where event_id=?",
        ("approved" if approve else "rejected", json.dumps(diff), reason, eid),
    )
    return event(c, eid)


@router.post("/events/{event_id}/approve")
def approve(event_id: str):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        return resolve(c, event_id, True)


@router.post("/events/{event_id}/reject")
def reject(event_id: str, body: dict[str, str] | None = None):
    reason = (body or {}).get("reason", "")
    guard(reason)
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        return resolve(c, event_id, False, reason)


@router.get("/events")
def events():
    with db() as c:
        return rows(c, "select * from investing_events order by id desc")


@router.post("/inbox/scan")
def scan():
    root = Path(
        os.getenv("PERSONAL_OS_INVESTING_INBOX_DIR", ROOT / "data/investing/inbox")
    )
    result = []
    require(not root.is_symlink(), "Invalid inbox")
    for path in sorted(root.glob("*.json")):
        # A configured inbox can share the database directory.
        import demo_mode
        if path == demo_mode.metadata_path():
            continue
        try:
            guard(path.name)
            require(
                not path.is_symlink()
                and path.is_file()
                and path.stat().st_size <= 1000000
            )
            p = parse(path.read_bytes())
            with db() as c:
                c.execute("BEGIN IMMEDIATE")
                e = stage(c, p, "github_inbox", path.name)
                result.append(
                    dict(
                        event_id=e["event_id"],
                        status="skipped" if e.get("duplicate") else "staged",
                    )
                )
        except (OSError, HTTPException):
            result.append(dict(status="blocked"))
    return result


def direct(key, item, existing=None):
    p = dict(
        # Separate four-digit groups with dots so random UUID digits cannot
        # match the financial identifier guard. Keep all 128 bits.
        event_id=uuid4().bytes.hex(".", 2),
        schema_version="1.0",
        source_timestamp=datetime.now(timezone.utc).isoformat(),
        provenance="Local journal",
        mutations={key: item if key == "regime_snapshot" else [item]},
    )
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        validate(p)
        if existing is not None:
            found = c.execute(
                "select 1 from investing_instruments where symbol=?", (item["symbol"],)
            ).fetchone()
            require(bool(found) == existing, "Unknown or duplicate instrument", 409)
        stage(c, p, "api")
        return resolve(c, p["event_id"], True)


@router.post("/watchlist")
def add(item: dict):
    return direct("instrument_upserts", item, False)


@router.patch("/watchlist/{symbol}")
def edit(symbol: str, item: dict):
    return direct("instrument_upserts", dict(item, symbol=symbol), True)


@router.post("/decisions")
def log(item: dict):
    return direct("decision_entries", item)


@router.post("/reports")
def report(item: dict):
    return direct("reports", item)


@router.post("/regime")
def regime(item: dict):
    return direct("regime_snapshot", item)


def instruments(c):
    items = rows(
        c,
        """select i.*,exists(select 1 from investing_holdings h where h.symbol=i.symbol) is_held,
 (select weighted_score from investing_research_snapshots where instrument_id=i.id order by snapshot_date desc,id desc limit 1) weighted_score
 from investing_instruments i order by symbol""",
    )
    links = rows(
        c,
        "select instrument_id,slug from investing_instrument_themes join investing_themes on theme_id=id",
    )
    for i in items:
        i["is_held"] = bool(i["is_held"])
        i["themes"] = [r["slug"] for r in links if r["instrument_id"] == i["id"]]
    return items


@router.get("/watchlist")
def watchlist():
    with db() as c:
        return instruments(c)


JOURNAL = "select * from investing_decisions order by decision_date desc,id desc"
REGIMES = "select * from investing_regime_snapshots order by snapshot_date desc,id desc"


@router.get("/instruments/{symbol}")
def detail(symbol: str):
    with db() as c:
        i = next((r for r in instruments(c) if r["symbol"] == symbol), None)
        require(i, "Unknown instrument", 404)
        return dict(
            i,
            snapshots=rows(
                c,
                "select * from investing_research_snapshots where instrument_id=? order by snapshot_date desc,id desc",
                (i["id"],),
            ),
            decisions=[r for r in rows(c, JOURNAL) if symbol in r["instruments"]],
        )


@router.get("/decisions")
def decisions():
    with db() as c:
        return rows(c, JOURNAL)


@router.post("/sectors")
def sector(item: dict):
    return direct("sector_snapshots", item)


@router.patch("/themes/{slug}")
def theme(slug: str, item: dict):
    return direct("theme_updates", {**item, "slug": slug})


@router.get("/research")
def research():
    with db() as c:
        c.execute("BEGIN")
        items = instruments(c)
        sectors = rows(
            c, "select * from investing_sector_snapshots order by snapshot_date,id"
        )
        latest = {r["sector_code"]: r for r in sectors}
        bonds = []
        for i in items:
            if i["asset_type"] not in ("fixed_income_etf", "treasury"):
                continue
            snapshots = rows(
                c,
                "select snapshot_date,source,bond_metrics_json from investing_research_snapshots where instrument_id=? order by snapshot_date desc,id desc limit 1",
                (i["id"],),
            )
            snap = snapshots[0] if snapshots else dict(snapshot_date=None, source=None)
            metrics = snap.get("bond_metrics") or {}
            aliases = dict(
                yield_pct="yield",
                duration_years="duration",
                real_yield_pct="real_yield",
                expense_ratio_pct="expense_ratio",
            )
            bonds.append(
                {
                    **i,
                    **snap,
                    "bond_metrics": {
                        aliases.get(k, k): metrics.get(k)
                        for k in [
                            *aliases,
                            "convexity",
                            "credit_risk",
                            "tax_notes",
                            "maturity",
                        ]
                    },
                }
            )
        return dict(
            sector_rotation=list(latest.values()),
            sector_snapshot_count=max(0, len(sectors) - len(SECTORS)),
            bond_comparison=bonds,
            regime_history=rows(c, REGIMES)[::-1],
            themes=[
                dict(
                    t, linked_instruments=[i for i in items if t["slug"] in i["themes"]]
                )
                for t in rows(c, "select * from investing_themes")
            ],
            reports=rows(
                c, "select * from investing_reports order by report_date desc,id desc"
            ),
            regimes=rows(c, REGIMES),
        )


@router.get("/overview")
def overview():
    with db() as c:
        items = instruments(c)
        return dict(
            profile=next(iter(rows(c, "select * from investing_profile")), None),
            regime=next(iter(rows(c, REGIMES + " limit 1")), None),
            latest_decision=next(iter(rows(c, JOURNAL + " limit 1")), None),
            priority_candidates=[i for i in items if i["research_priority"] == "high"],
            watchlist_count=len(items),
            holdings_count=c.execute(
                "select count(*) from investing_holdings"
            ).fetchone()[0],
            pending_count=c.execute(
                "select count(*) from investing_events where status='staged'"
            ).fetchone()[0],
            recent_events=rows(
                c,
                "select event_id,status,created_at,preview_summary_json from investing_events order by id desc limit 4",
            ),
        )


@router.get("/prompt")
def prompt():
    with db() as c:
        symbols = [
            r[0]
            for r in c.execute(
                "select symbol from investing_instruments order by symbol"
            )
        ]
        themes = [r[0] for r in c.execute("select slug from investing_themes")]
        profile = next(iter(rows(c, "select * from investing_profile")), {})
    return {
        "prompt": f"""Summarize this investing conversation as one JSON object only. Use a unique stable event_id and ISO timestamp. Research only. Exclude holdings, account data, credentials and execution instructions. Include at least one nonempty mutation. Provide asset_type for new symbols. Leave missing scores null. Include component_inputs, dated source, methodology_version and confidence for scores. Do not infer ownership or invent evidence.
Use sector_snapshots for sourced, dated sector observations. Leave unknown strength and stage null. Use theme_updates for partial revisions keyed by exact slug.
Strategy: {json.dumps(profile)}
Watchlist: {symbols}
Themes: {themes}
Follow this exact schema: {json.dumps(SCHEMA)}"""
    }


class Holding(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    symbol: str = Field(pattern=r"^[A-Z0-9][A-Z0-9.-]{0,19}$")
    account_label: str = Field(default="", max_length=60)
    shares: NonNegativeFloat | None = None
    cost_basis: NonNegativeFloat | None = None
    market_value: NonNegativeFloat | None = None
    expense_ratio: NonNegativeFloat | None = Field(default=None, le=100)
    notes: str = ""


@router.get("/portfolio")
def portfolio():
    with db() as c:
        c.execute("BEGIN")
        hs = rows(c, "select * from investing_holdings order by symbol")
        return dict(holdings=hs, analytics=analytics(c, hs))


@router.post("/portfolio/holdings")
def holding(item: Holding):
    checked(item.model_dump())
    with db() as c:
        r = c.execute(
            "select id from investing_instruments where symbol=?", (item.symbol,)
        ).fetchone()
        return {
            "id": insert(
                c, "holdings", instrument_id=r[0] if r else None, **item.model_dump()
            )
        }


@router.delete("/portfolio/holdings/{id}")
def remove(id: int):
    with db() as c:
        return {
            "removed": c.execute(
                "delete from investing_holdings where id=?", (id,)
            ).rowcount
        }


def search_rows():
    with db() as c:
        return rows(
            c,
            """select 'Watchlist' section,symbol id,symbol||' · '||name title,thesis detail from investing_instruments
 union all select 'Research',slug,name,hypothesis from investing_themes
 union all select 'Decisions',cast(id as text),title,summary from investing_decisions""",
        )


def total(group, key):
    if group and all(h[key] is not None for h in group):
        return sum(h[key] for h in group)


def analytics(c, hs):
    value = total(hs, "market_value")
    basis = total(hs, "cost_basis")
    gain = value - basis if None not in (value, basis) else None
    covered = [h for h in hs if None not in (h["market_value"], h["expense_ratio"])]
    amount = total(covered, "market_value")
    fees = (
        sum(h["market_value"] * h["expense_ratio"] / 100 for h in covered)
        if covered
        else None
    )
    rate = 100 * fees / amount if amount else None

    def weight(v):
        return 100 * v / value if value and v is not None else None

    assets = {}
    themes = {}
    symbols = {}
    catalog = {i["symbol"]: i for i in instruments(c)}
    names = dict(c.execute("select slug,name from investing_themes"))
    for h in hs:
        i = catalog.get(h["symbol"], {})
        symbols.setdefault(h["symbol"], []).append(h)
        assets.setdefault(i.get("asset_type", "Unclassified"), []).append(h)
        for slug in i.get("themes", []):
            themes.setdefault(slug, []).append(h)

    def exposure(group):
        v = total(group, "market_value")
        return dict(market_value=v, weight_pct=weight(v))

    ranked = (
        sorted(
            ((total(group, "market_value"), s) for s, group in symbols.items()),
            reverse=True,
        )
        if value
        else []
    )
    largest, symbol = ranked[0] if ranked else (None, None)
    top = weight(sum(v for v, s in ranked[:3]))
    warnings = []
    if value and weight(largest) > 20:
        warnings.append("Largest symbol exceeds 20%.")
    if value and top > 60:
        warnings.append("Top three symbols exceed 60%.")
    comparisons = []
    for advisory in [0, 0.5, 0.75, 1]:
        combined = rate + advisory if rate is not None else None
        comparisons.append(
            dict(
                advisory_pct=advisory,
                total_pct=combined,
                drag=[
                    (
                        amount * (1.07**n - (1.07 - combined / 100) ** n)
                        if combined is not None
                        else None
                    )
                    for n in (1, 5, 10)
                ],
            )
        )
    return dict(
        total_market_value=value,
        total_cost_basis=basis,
        unrealized_gain_loss=gain,
        unrealized_gain_loss_pct=(
            100 * gain / basis if basis and gain is not None else None
        ),
        weighted_expense_ratio_pct=rate,
        estimated_annual_fund_fees=fees,
        covered_value=amount,
        allocation_by_asset_type=[
            dict(asset_type=k, holding_count=len(g), **exposure(g))
            for k, g in assets.items()
        ],
        allocation_by_theme=[
            dict(
                slug=k,
                name=names[k],
                symbols=sorted({h["symbol"] for h in g}),
                **exposure(g),
            )
            for k, g in themes.items()
        ],
        concentration=dict(
            largest_holding_symbol=symbol,
            largest_holding_pct=weight(largest),
            top3_pct=top,
            warnings=warnings,
        ),
        fee_comparison=comparisons,
    )


def checked(data):
    try:
        require(isinstance(data, dict))
        guard([data.get(k) for k in ("symbol", "account_label", "notes")])
        require(
            not any(
                re.search(
                    r"(?:\d[ -]?){7}",
                    unicodedata.normalize("NFKC", str(data.get(k, ""))),
                )
                for k in ("symbol", "account_label", "notes")
            ),
            "Use a nickname only",
        )
        return Holding.model_validate(data).model_dump()
    except (ValueError, OverflowError):
        raise HTTPException(422, "Invalid holding fields")


def linked(c, data):
    r = c.execute(
        "select id from investing_instruments where symbol=?", (data["symbol"],)
    ).fetchone()
    return dict(data, instrument_id=r[0] if r else None)


@router.patch("/portfolio/holdings/{id}")
def update_holding(id: int, item: dict):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        old = c.execute("select * from investing_holdings where id=?", (id,)).fetchone()
        require(old, "Unknown holding", 404)
        data = linked(c, checked({**{k: old[k] for k in Holding.model_fields}, **item}))
        c.execute(
            "update investing_holdings set "
            + ",".join(k + "=?" for k in data)
            + ",updated_at=CURRENT_TIMESTAMP where id=?",
            [*data.values(), id],
        )
        return dict(id=id, **data)


def parse_holdings(body):
    import csv, io

    if isinstance(body, dict):
        require(set(body) in ({"rows"}, {"csv"}))
        body = next(iter(body.values()))
    if isinstance(body, str):
        try:
            reader = csv.DictReader(io.StringIO(body), strict=True)
            keys = reader.fieldnames or []
            require(
                "symbol" in keys
                and len(set(keys)) == len(keys)
                and set(keys) <= Holding.model_fields.keys(),
                "Invalid CSV header",
            )
            body = []
            for row in reader:
                require(None not in row and None not in row.values(), "Invalid CSV row")
                for k in row.keys() - {"symbol", "account_label", "notes"}:
                    row[k] = float(row[k]) if row[k] else None
                body.append(row)
        except (ValueError, csv.Error):
            raise HTTPException(422, "Invalid CSV")
    require(isinstance(body, list) and 0 < len(body) <= 5000, "Expected 1–5000 rows")
    return [checked(h) for h in body]


@router.post("/portfolio/holdings/import/preview")
def preview_holdings(body: list | dict | str = Body(...)):
    hs = parse_holdings(body)
    with db() as c:
        matched = sorted({h["symbol"] for h in hs if linked(c, h)["instrument_id"]})
        return dict(
            rows=hs,
            matched_symbols=matched,
            warnings=["New rows append to confirmed holdings, including duplicates."],
            totals={k: total(hs, k) for k in ("market_value", "cost_basis")},
        )


@router.post("/portfolio/holdings/import/apply")
def apply_holdings(body: list | dict | str = Body(...)):
    hs = parse_holdings(body)
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        return dict(ids=[insert(c, "holdings", **linked(c, h)) for h in hs])


@router.post("/backup/export")
def export_backup(body: dict):
    body = archive.validate_request(archive.Export, body)
    with db() as c:
        return archive.export_backup(c, body.passphrase)


@router.post("/backup/restore")
def restore_backup(body: dict):
    body = archive.validate_request(archive.Restore, body)
    with db() as c:
        return archive.restore_backup(c, body)
