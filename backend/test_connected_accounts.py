from decimal import Decimal
import sqlite3

import pytest
from fastapi.testclient import TestClient

import app
import connected_accounts as accounts


@pytest.fixture
def local_store(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "workspace.sqlite")
    monkeypatch.setattr(accounts, "STORE", tmp_path / "private")
    monkeypatch.setenv("PERSONAL_OS_INVESTING_DEMO", "1")


def test_sync_persists_and_preserves_manual_holdings(local_store, monkeypatch):
    url = "/api/investing/connected-accounts"
    portfolio = "/api/investing/portfolio"
    with TestClient(app.app) as client:
        manual_id = client.post(f"{portfolio}/holdings", json={
            "symbol": "DEMO", "market_value": 950,
        }).json()["id"]
        original = client.get(portfolio).json()
        assert client.get(url).json() == {"enabled": True, "snapshot": None}
        first = client.post(f"{url}/demo/sync").json()
        assert first["snapshot"]["totals"]["USD"] == {
            "known_assets": "1500", "known_liabilities": "100",
            "known_net_worth": "1400", "missing_balances": 0,
        }
        assert first["snapshot"]["possible_manual_overlaps"] == [
            {"manual_id": manual_id, "symbol": "DEMO", "account_ids": ["demo-brokerage"]}
        ]
        assert client.post(f"{url}/demo/sync").json() == first
        assert client.get(portfolio).json() == original

    with TestClient(app.app) as client:
        assert client.get(url).json() == first
        changed = accounts.fetch_demo_holdings()
        changed.accounts[0].balances.current = None
        changed.accounts[1].balances.iso_currency_code = "EUR"
        monkeypatch.setattr(accounts, "fetch_demo_holdings", lambda: changed)
        second = client.post(f"{url}/demo/sync").json()["snapshot"]
        assert second["totals"]["USD"]["known_net_worth"] == "-100"
        assert second["totals"]["USD"]["missing_balances"] == 1
        assert second["totals"]["EUR"]["known_net_worth"] == "300"

        def fail():
            raise RuntimeError("fixture read failed")

        monkeypatch.setattr(accounts, "fetch_demo_holdings", fail)
        with pytest.raises(RuntimeError, match="fixture read failed"):
            client.post(f"{url}/demo/sync")
        assert client.get(url).json()["snapshot"] == second
        history = client.get(f"{url}/history").json()
        assert [entry["totals"]["USD"]["known_net_worth"] for entry in history] == ["-100", "1400"]

    path = accounts.STORE / "snapshots.sqlite"
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT count(*) FROM snapshots").fetchone()[0] == 2
    assert path.stat().st_mode & 0o077 == 0
    assert accounts.STORE.stat().st_mode & 0o077 == 0


def test_demo_is_opt_in(local_store, monkeypatch):
    monkeypatch.delenv("PERSONAL_OS_INVESTING_DEMO")
    url = "/api/investing/connected-accounts"
    with TestClient(app.app) as client:
        assert client.get(url).json() == {"enabled": False, "snapshot": None}
        assert client.post(f"{url}/demo/sync").status_code == 404
    assert not accounts.STORE.exists()


def test_sandbox_transport_restricts_host_path_and_credentials(monkeypatch):
    import json

    import httpx

    monkeypatch.setenv("PERSONAL_OS_PLAID_SANDBOX_CLIENT_ID", "fake-id")
    monkeypatch.setenv("PERSONAL_OS_PLAID_SANDBOX_SECRET", "fake-secret")
    monkeypatch.setenv("PERSONAL_OS_PLAID_SANDBOX_ACCESS_TOKEN", "access-production-fake")
    fixture = accounts.fetch_demo_holdings().model_dump(mode="json")
    calls = []

    def handle(request):
        calls.append(request)
        assert request.method == "POST"
        assert str(request.url) == "https://sandbox.plaid.com/investments/holdings/get"
        assert json.loads(request.content)["access_token"] == "access-sandbox-fake"
        return httpx.Response(200, json={**fixture, "request_id": "mock-request"})

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        with pytest.raises(ValueError, match="Sandbox credentials"):
            accounts.fetch_sandbox_holdings(client)
        assert calls == []
        monkeypatch.setenv("PERSONAL_OS_PLAID_SANDBOX_ACCESS_TOKEN", "access-sandbox-fake")
        snapshot = accounts.fetch_sandbox_holdings(client)
        assert snapshot.source == "plaid-sandbox"
        assert snapshot.accounts[0].balances.current == 1200
        assert len(calls) == 1


def test_exposure_and_balance_reconciliation():
    snapshot = accounts.fetch_demo_holdings()
    snapshot.holdings.append(accounts.Position(
        account_id="demo-cash", security_id="demo-security", quantity=1,
        institution_value=-100, iso_currency_code="USD",
    ))
    result = accounts.reconcile(snapshot, [])
    usd = result["allocation"]["USD"]
    assert usd["gross_known_value"] == "1300"
    assert usd["by_asset_class"] == {"cash": "200", "equity": "1100"}
    assert usd["by_security"][0] == {
        "id": "demo-security", "name": "Demo equity", "value": "1100", "weight_pct": "84.62",
    }
    assert result["allocation_by_account"]["demo-brokerage"]["USD"]["gross_known_value"] == "1200"
    assert result["allocation_by_account"]["demo-cash"]["USD"]["gross_known_value"] == "100"
    assert result["allocation_by_account"]["demo-credit"] == {}
    assert result["balance_reconciliation"][0]["difference"] == "0"
    assert result["totals"]["USD"]["known_net_worth"] == "1400"

    snapshot.holdings[0].institution_value = None
    result = accounts.reconcile(snapshot, [])
    assert result["allocation"]["USD"]["missing_values"] == 1
    assert result["balance_reconciliation"][0]["difference"] is None

    snapshot.holdings[0].institution_value = Decimal("1000")
    snapshot.holdings[0].iso_currency_code = "EUR"
    result = accounts.reconcile(snapshot, [])
    assert result["allocation"]["EUR"]["gross_known_value"] == "1000"
    assert result["balance_reconciliation"][0]["difference"] is None
