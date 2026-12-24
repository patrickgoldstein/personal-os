"""Plaid Investments integration restricted to synthetic data and Sandbox."""

from contextlib import contextmanager
from datetime import datetime, timezone
from decimal import Decimal
import os
from pathlib import Path
import sqlite3
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator

import investing

router = APIRouter(prefix="/api/investing/connected-accounts")
STORE = Path(os.environ.get(
    "PERSONAL_OS_CONNECTED_ACCOUNTS_DIR",
    Path(__file__).resolve().parents[1] / "local-data" / "investing-demo",
))


class Balances(BaseModel):
    current: Decimal | None
    iso_currency_code: str = Field(pattern=r"^[A-Z]{3}$")


class Account(BaseModel):
    account_id: str
    name: str
    type: Literal["investment", "depository", "credit", "loan"]
    balances: Balances


class Security(BaseModel):
    security_id: str
    ticker_symbol: str | None
    type: str | None = None
    name: str


class Position(BaseModel):
    account_id: str
    security_id: str
    quantity: Decimal
    institution_value: Decimal | None
    iso_currency_code: str = Field(pattern=r"^[A-Z]{3}$")


class HoldingsResponse(BaseModel):
    source: Literal["fixture", "plaid-sandbox"] = "fixture"
    accounts: list[Account]
    securities: list[Security]
    holdings: list[Position]

    @model_validator(mode="after")
    def validate_references(self):
        account_ids = {account.account_id for account in self.accounts}
        security_ids = {security.security_id for security in self.securities}
        if len(account_ids) != len(self.accounts) or len(security_ids) != len(self.securities):
            raise ValueError("Duplicate account or security identity")
        positions = {(holding.account_id, holding.security_id) for holding in self.holdings}
        if len(positions) != len(self.holdings):
            raise ValueError("Duplicate account position")
        if any(account not in account_ids or security not in security_ids
               for account, security in positions):
            raise ValueError("Holding references an unknown account or security")
        return self


def fetch_demo_holdings() -> HoldingsResponse:
    """Exercise the Plaid field mapping with fabricated, stable observations."""
    return HoldingsResponse.model_validate({
        "accounts": [
            {"account_id": "demo-brokerage", "name": "Demo brokerage", "type": "investment",
             "balances": {"current": "1200", "iso_currency_code": "USD"}},
            {"account_id": "demo-cash", "name": "Demo savings", "type": "depository",
             "balances": {"current": "300", "iso_currency_code": "USD"}},
            {"account_id": "demo-credit", "name": "Demo credit card", "type": "credit",
             "balances": {"current": "100", "iso_currency_code": "USD"}},
        ],
        "securities": [
            {"security_id": "demo-security", "ticker_symbol": "DEMO", "name": "Demo equity", "type": "equity"},
            {"security_id": "demo-usd", "ticker_symbol": None, "name": "Demo brokerage cash", "type": "cash"},
        ],
        "holdings": [
            {"account_id": "demo-brokerage", "security_id": "demo-security",
             "quantity": "10", "institution_value": "1000", "iso_currency_code": "USD"},
            {"account_id": "demo-brokerage", "security_id": "demo-usd",
             "quantity": "200", "institution_value": "200", "iso_currency_code": "USD"},
        ],
    })


def fetch_sandbox_holdings(client: httpx.Client) -> HoldingsResponse:
    access_token = os.environ.get("PERSONAL_OS_PLAID_SANDBOX_ACCESS_TOKEN", "")
    client_id = os.environ.get("PERSONAL_OS_PLAID_SANDBOX_CLIENT_ID", "")
    secret = os.environ.get("PERSONAL_OS_PLAID_SANDBOX_SECRET", "")
    if not access_token.startswith("access-sandbox-") or not client_id or not secret:
        raise ValueError("Plaid Sandbox credentials are missing or invalid")
    response = client.post(
        "https://sandbox.plaid.com/investments/holdings/get",
        json={"client_id": client_id, "secret": secret, "access_token": access_token},
    )
    response.raise_for_status()
    return HoldingsResponse.model_validate({**response.json(), "source": "plaid-sandbox"})


@contextmanager
def storage():
    STORE.mkdir(parents=True, mode=0o700, exist_ok=True)
    if STORE.is_symlink() or STORE.stat().st_mode & 0o077:
        raise RuntimeError("Connected accounts requires a private storage directory")
    path = STORE / "snapshots.sqlite"
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    os.close(fd)
    if path.stat().st_mode & 0o077:
        raise RuntimeError("Connected accounts requires a private snapshot file")
    conn = sqlite3.connect(path)
    try:
        with conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS snapshots (
                    id INTEGER PRIMARY KEY,
                    observed_at TEXT NOT NULL,
                    payload TEXT NOT NULL
                )
            """)
            yield conn
    finally:
        conn.close()


def latest(conn):
    return conn.execute(
        "SELECT observed_at, payload FROM snapshots ORDER BY id DESC LIMIT 1"
    ).fetchone()


def exposure(holdings: list[Position], securities: dict[str, Security]) -> dict:
    by_currency: dict[str, list[Position]] = {}
    for position in holdings:
        by_currency.setdefault(position.iso_currency_code, []).append(position)

    results = {}
    for currency, positions in sorted(by_currency.items()):
        by_security: dict[str, Decimal] = {}
        by_class: dict[str, Decimal] = {}
        missing = 0
        for position in positions:
            value = position.institution_value
            if value is None:
                missing += 1
                continue
            security = securities[position.security_id]
            category = security.type or "Unclassified"
            by_security[security.security_id] = by_security.get(security.security_id, Decimal(0)) + abs(value)
            by_class[category] = by_class.get(category, Decimal(0)) + abs(value)
        gross = sum(by_security.values(), Decimal(0))
        results[currency] = {
            "gross_known_value": str(gross),
            "missing_values": missing,
            "by_security": [
                {"id": key, "name": securities[key].name, "value": str(value),
                 "weight_pct": str((value * 100 / gross).quantize(Decimal("0.01"))) if gross else None}
                for key, value in sorted(by_security.items(), key=lambda item: (-item[1], item[0]))
            ],
            "by_asset_class": {key: str(value) for key, value in sorted(by_class.items())},
        }
    return results


def balance_reconciliation(snapshot: HoldingsResponse) -> list[dict]:
    positions_by_account: dict[str, list[Position]] = {}
    for position in snapshot.holdings:
        positions_by_account.setdefault(position.account_id, []).append(position)

    results = []
    for account in snapshot.accounts:
        if account.type != "investment":
            continue
        positions = positions_by_account.get(account.account_id, [])
        balance = account.balances.current
        currency = account.balances.iso_currency_code
        complete = bool(positions) and all(
            position.institution_value is not None and position.iso_currency_code == currency
            for position in positions
        )
        position_total = sum(
            (position.institution_value for position in positions if position.institution_value is not None),
            Decimal(0),
        ) if complete else None
        difference = balance - position_total if balance is not None and position_total is not None else None
        results.append({
            "account_id": account.account_id,
            "reported_balance": str(balance) if balance is not None else None,
            "position_total": str(position_total) if position_total is not None else None,
            "difference": str(difference) if difference is not None else None,
            "currency": currency,
        })
    return results


def balance_totals(snapshot: HoldingsResponse) -> dict:
    totals = {}
    for currency in sorted({a.balances.iso_currency_code for a in snapshot.accounts}):
        assets = liabilities = Decimal(0)
        missing = 0
        for account in snapshot.accounts:
            if account.balances.iso_currency_code != currency:
                continue
            balance = account.balances.current
            if balance is None:
                missing += 1
            elif account.type in {"credit", "loan"}:
                liabilities += balance
            else:
                assets += balance
        totals[currency] = {
            "known_assets": str(assets), "known_liabilities": str(liabilities),
            "known_net_worth": str(assets - liabilities), "missing_balances": missing,
        }

    return totals


def reconcile(snapshot: HoldingsResponse, manual: list[dict]) -> dict:
    securities = {security.security_id: security for security in snapshot.securities}
    positions = [
        {**position.model_dump(mode="json"),
         "symbol": securities[position.security_id].ticker_symbol,
         "name": securities[position.security_id].name}
        for position in snapshot.holdings
    ]
    overlaps = [
        {"manual_id": holding["id"], "symbol": holding["symbol"],
         "account_ids": sorted({p["account_id"] for p in positions if p["symbol"] == holding["symbol"]})}
        for holding in manual if any(p["symbol"] == holding["symbol"] for p in positions)
    ]
    return {"source": snapshot.source, "accounts": snapshot.model_dump(mode="json")["accounts"],
            "positions": positions, "totals": balance_totals(snapshot), "possible_manual_overlaps": overlaps,
            "allocation": exposure(snapshot.holdings, securities),
            "allocation_by_account": {
                account.account_id: exposure(
                    [position for position in snapshot.holdings if position.account_id == account.account_id],
                    securities,
                )
                for account in snapshot.accounts
            },
            "balance_reconciliation": balance_reconciliation(snapshot)}


def status(row):
    if row is None:
        return {"snapshot": None}
    observed_at, payload = row
    with investing.db() as conn:
        manual = investing.rows(conn, "SELECT id, symbol FROM investing_holdings ORDER BY id")
    return {"snapshot": {"captured_at": observed_at,
                         **reconcile(HoldingsResponse.model_validate_json(payload), manual)}}


def enabled():
    return os.environ.get("PERSONAL_OS_INVESTING_DEMO") == "1"


@router.get("")
def connected_accounts():
    if not enabled():
        return {"enabled": False, "snapshot": None}
    with storage() as conn:
        row = latest(conn)
    return {"enabled": True, **status(row)}


@router.get("/history")
def snapshot_history():
    if not enabled():
        raise HTTPException(404, "Connected accounts demo is disabled")
    with storage() as conn:
        rows = conn.execute(
            "SELECT observed_at, payload FROM snapshots ORDER BY id DESC LIMIT 12"
        ).fetchall()
    history = []
    for captured_at, payload in rows:
        snapshot = HoldingsResponse.model_validate_json(payload)
        history.append({"captured_at": captured_at, "source": snapshot.source,
                        "totals": balance_totals(snapshot)})
    return history


@router.post("/demo/sync")
def sync_demo():
    if not enabled():
        raise HTTPException(404, "Connected accounts demo is disabled")
    if os.environ.get("PERSONAL_OS_INVESTING_DEMO_SOURCE") == "plaid-sandbox":
        try:
            with httpx.Client(timeout=15, trust_env=False, follow_redirects=False) as client:
                snapshot = fetch_sandbox_holdings(client)
        except (httpx.HTTPError, ValueError):
            raise HTTPException(502, "Could not read Plaid Sandbox holdings") from None
    else:
        snapshot = fetch_demo_holdings()
    payload = snapshot.model_dump_json()
    with storage() as conn:
        conn.execute("BEGIN IMMEDIATE")
        previous = latest(conn)
        if previous is None or previous[1] != payload:
            conn.execute("INSERT INTO snapshots (observed_at, payload) VALUES (?, ?)",
                         (datetime.now(timezone.utc).isoformat(), payload))
        row = latest(conn)
    return {"enabled": True, **status(row)}
