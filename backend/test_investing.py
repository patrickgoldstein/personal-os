import json
import pytest
import app
from fastapi.testclient import TestClient


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(app, "DB", tmp_path / "test.db")
    monkeypatch.setenv("PERSONAL_OS_INVESTING_INBOX_DIR", str(tmp_path))
    # Exercise the legacy personal workspace with its existing seeded ledger.
    app.init_db()
    with TestClient(app.app, base_url="http://testserver/api/investing/") as c:
        yield c


def sample():
    return dict(
        event_id="fixture-001",
        schema_version="1.0",
        source_timestamp="2026-12-21T12:00:00Z",
        provenance="Synthetic",
        summary="Review",
        mutations=dict(
            instrument_upserts=[dict(symbol="NVDA", thesis="Synthetic thesis")],
            research_snapshots=[
                dict(
                    symbol="NVDA",
                    snapshot_date="2026-12-20",
                    valuation_score=5,
                    technicals_score=None,
                    component_inputs={"valuation": "fixture"},
                )
            ],
            decision_entries=[
                dict(
                    title="Synthetic",
                    summary="Wait",
                    decision_date="2026-12-20",
                    decision_type="no_action",
                    instruments=["NVDA"],
                )
            ],
        ),
    )


def test_ledger(client):
    c = client
    assert len(c.get("watchlist").json()) == 37
    assert c.post("events/stage", json=sample()).json()["diff_summary"]["updates"]
    assert not c.get("instruments/NVDA").json()["thesis"]
    assert c.post("events/fixture-001/approve").json()["status"] == "approved"
    app.init_db()
    assert c.post("events/stage", json=sample()).json()["already_applied"]
    assert c.post("events/fixture-001/approve").json()["already_applied"]
    item = c.get("instruments/NVDA").json()
    assert item["thesis"] == "Synthetic thesis" and item["thesis_version"] == 2
    assert len(item["decisions"]) == 2
    (snap,) = item["snapshots"]
    assert (
        snap["valuation_score"] == 5
        and snap["technicals_score"] is snap["weighted_score"] is None
    )
    assert not item["is_held"] and c.get("portfolio").json()["holdings"] == []
    hid = c.post("portfolio/holdings", json={"symbol": "NVDA", "shares": 1}).json()[
        "id"
    ]
    assert c.get("instruments/NVDA").json()["is_held"]
    assert c.delete(f"portfolio/holdings/{hid}").json()["removed"]


@pytest.mark.parametrize(
    "bad",
    [
        "account_number",
        "routing_number",
        "api_key",
        "ssn",
        "access_token",
        "xox",
        "sk-example",
        "brokerage statement",
        "execute_trade",
        "place_order",
        "123456789",
        "123-45-6789",
        "I own 123 NVDA shares",
        "ya29.synthetic",
    ],
)
def test_guard(client, tmp_path, bad):
    p = dict(sample(), summary=bad)
    assert client.post("events/stage", json=p).status_code == 422
    (tmp_path / "bad.json").write_text(json.dumps(p))
    assert client.post("inbox/scan").json() == [{"status": "blocked"}]
    assert client.get("events").json() == []


def test_validation(client, tmp_path):
    for raw in [
        "{",
        json.dumps(dict(sample(), schema_version="2")),
        json.dumps(sample()).replace('"valuation_score": 5', '"valuation_score": 11'),
        json.dumps(
            dict(
                sample(),
                mutations={
                    "regime_snapshot": {
                        "snapshot_date": "2026-12-20",
                        "regime_score": 4,
                    }
                },
            )
        ),
    ]:
        assert (
            client.post(
                "events/stage",
                content=raw,
                headers={"Content-Type": "application/json"},
            ).status_code
            == 422
        )
        (tmp_path / "update.json").write_text(raw)
        assert client.post("inbox/scan").json() == [{"status": "blocked"}]
    (tmp_path / "update.json").write_text(json.dumps(sample()))
    assert client.post("inbox/scan").json()[0]["status"] == "staged"
    assert client.post("inbox/scan").json()[0]["status"] == "skipped"
    assert client.post("events/fixture-001/reject").json()["status"] == "rejected"
    assert client.post("events/fixture-001/approve").status_code == 409
    assert not client.get("instruments/NVDA").json()["snapshots"]


def test_stale_preview_and_scoring(client):
    c = client
    p = sample()
    assert c.post("events/stage", json=p).is_success
    assert c.patch("watchlist/NVDA", json={"thesis": "Independent review"}).is_success
    assert c.post("events/fixture-001/approve").status_code == 409
    assert not c.get("instruments/NVDA").json()["snapshots"]
    p["event_id"] = "complete"
    p["mutations"]["research_snapshots"][0].update(
        fundamentals_score=6, technicals_score=7, macro_sector_score=8
    )
    p["mutations"]["regime_snapshot"] = dict(snapshot_date="2026-12-21", regime_score=2)
    assert c.post("events/stage", json=p).is_success
    assert c.post("events/complete/approve").is_success
    assert c.get("instruments/NVDA").json()["weighted_score"] == pytest.approx(6.25)
    assert c.get("overview").json()["regime"]["regime_label"] == "BULLISH RECOVERY"
    assert c.post("events/stage", json=dict(p, summary="conflict")).status_code == 409
    import sqlite3

    with pytest.raises(sqlite3.IntegrityError), app.db() as db:
        db.execute("DELETE FROM investing_research_snapshots")
    with pytest.raises(sqlite3.IntegrityError), app.db() as db:
        db.execute("UPDATE investing_regime_snapshots SET regime_score=3")


def test_new_symbol_and_report(client):
    assert client.post(
        "watchlist", json=dict(symbol="TEST", asset_type="equity", themes=["defense"])
    ).is_success
    assert client.get("instruments/TEST").json()["themes"] == ["defense"]
    assert client.post(
        "reports",
        json=dict(
            report_type="fixed_income", title="Synthetic", report_date="2026-12-21"
        ),
    ).is_success
    assert len(client.get("research").json()["reports"]) == 1
    assert client.get("portfolio").json()["holdings"] == []
    assert "TEST" in client.get("prompt").json()["prompt"]


def test_report_with_digit_heavy_generated_id(client, monkeypatch):
    from uuid import UUID

    # A valid UUIDv4 can contain a run resembling an account number.
    generated = UUID("abcdefab-cdef-4abc-8def-123456789012")
    monkeypatch.setattr("investing.uuid4", lambda: generated)
    report = dict(
        report_type="fixed_income", title="Synthetic", report_date="2026-12-21"
    )
    response = client.post("reports", json=report)
    assert response.is_success, response.text
    assert client.get("research").json()["reports"][0]["title"] == "Synthetic"


def test_rotation(client):
    research = lambda: client.get("research").json()
    r = research()
    assert len(r["sector_rotation"]) == 11 and all(
        x["relative_strength_score"] is None for x in r["sector_rotation"]
    )
    assert len(r["bond_comparison"]) == 9
    slug = r["themes"][0]["slug"]
    assert client.patch("themes/" + slug, json=dict(risks="Synthetic")).is_success
    sector = dict(snapshot_date="2026-10-10", sector_code="XLK", source="Synthetic")
    assert client.post("sectors", json=sector).is_success
    p = sample()
    p["mutations"] = dict(
        sector_snapshots=[dict(sector, relative_strength_score=7)],
        theme_updates=[dict(slug=slug, hypothesis="Test")],
    )
    assert client.post("events/stage", json=p).is_success
    assert research()["sector_snapshot_count"] == 1
    for _ in range(2):
        assert client.post("events/fixture-001/approve").is_success
    r = research()
    assert r["sector_snapshot_count"] == 2 and r["themes"][0]["hypothesis"] == "Test"
    assert (
        next(x for x in r["sector_rotation"] if x["sector_code"] == "XLK")[
            "relative_strength_score"
        ]
        == 7
    )


def test_exposure(client):
    path = "portfolio/holdings/import/"
    for label in ("123456789", "token xyz", "123-45-6789"):
        assert (
            client.post(
                path + "apply", json=[dict(symbol="NVDA", account_label=label)]
            ).status_code
            == 422
        )
    csv = dict(
        csv="symbol,market_value,cost_basis,expense_ratio\nNVDA,800,600,0.1\nZZ,200,200,0.6"
    )
    preview = client.post(path + "preview", json=csv).json()
    assert preview["matched_symbols"] == ["NVDA"]
    assert not client.get("portfolio").json()["holdings"]
    ids = client.post(path + "apply", json=preview["rows"]).json()["ids"]
    a = client.get("portfolio").json()["analytics"]
    assert a["concentration"]["largest_holding_pct"] == 80 and a["allocation_by_theme"]
    assert a["weighted_expense_ratio_pct"] == pytest.approx(0.2)
    assert a["fee_comparison"][-1]["drag"][0] == pytest.approx(12)
    assert a["unrealized_gain_loss_pct"] == 25
    assert client.patch(
        f"portfolio/holdings/{ids[0]}", json={"market_value": None}
    ).is_success
    assert client.get("portfolio").json()["analytics"]["total_market_value"] is None
    assert not any(i["symbol"] == "ZZ" for i in client.get("watchlist").json())


def test_archive(client):
    password = dict(passphrase="synthetic only")
    client.post("portfolio/holdings", json=dict(symbol="ZZ"))
    before = client.get("portfolio").json()
    backup = client.post("backup/export", json=password).json()
    client.delete("portfolio/holdings/1")
    restore = lambda **args: client.post(
        "backup/restore", json={**password, "backup": backup, **args}
    )
    assert restore(passphrase="wrong password").status_code == 400
    assert restore(backup=dict(backup, ciphertext_b64="AAAA")).status_code == 400
    assert restore().json()["verified"]
    assert not client.get("portfolio").json()["holdings"]
    assert restore(dry_run=False).is_success
    assert before == client.get("portfolio").json()


def test_archive_rollback(client):
    password = dict(passphrase="local synthetic")
    assert client.post("backup/export", json={"passphrase": "tiny"}).status_code == 422
    backup = client.post("backup/export", json=password).json()
    client.post("portfolio/holdings", json=dict(symbol="ZZ"))
    before = client.get("portfolio").json()
    with app.db() as c:
        c.execute(
            "CREATE TRIGGER fail_restore BEFORE INSERT ON investing_themes BEGIN SELECT RAISE(ABORT,'test'); END"
        )
    assert (
        client.post(
            "backup/restore", json=dict(**password, backup=backup, dry_run=False)
        ).status_code
        == 400
    )
    assert client.get("portfolio").json() == before


def test_bond_metrics(client):
    p = sample()
    p["mutations"] = dict(
        research_snapshots=[
            dict(
                symbol="IEF",
                snapshot_date="2026-12-18",
                bond_metrics=dict(duration_years=6.1, yield_pct=None),
            )
        ]
    )
    assert client.post("events/stage", json=p).is_success
    assert client.post("events/fixture-001/approve").is_success
    bonds = client.get("research").json()["bond_comparison"]
    metrics = next(b for b in bonds if b["symbol"] == "IEF")["bond_metrics"]
    assert metrics["duration"] == 6.1 and metrics["yield"] is None
