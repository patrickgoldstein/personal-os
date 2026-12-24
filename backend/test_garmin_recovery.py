"""Synthetic Garmin fixtures only; no network access or real credentials."""
import json
import os
from datetime import date
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import app
import daily_life
import garmin_recovery as g


class FakeGarth:
    def __init__(self):
        self.profile = {'displayName': 'synthetic'}
        self.last_resp = SimpleNamespace(request=SimpleNamespace(body='synthetic-password'), history=[])

    def dump(self, path):
        for n in (1, 2):
            (g.Path(path) / f'oauth{n}_token.json').write_text(json.dumps({'token': f'synthetic-{n}'}))


class FakeGarmin:
    mfa = False
    expired = False
    clients = []
    def __init__(self, username=None, password=None, **kwargs):
        self.username, self.password, self.garth = username, password, FakeGarth()
        self.clients.append(self)

    def login(self, path=None):
        if self.expired:
            raise g.GarminConnectAuthenticationError('sensitive upstream details')
        return ('needs_mfa', {'client': self.garth}) if self.mfa and path is None else ('token', 'token')

    def resume_login(self, state, code):
        assert state['client'].last_resp.request.body is None
        assert code == '123456'

    def get_sleep_data(self, day):
        return {'dailySleepDTO': {'sleepTimeSeconds': 27000, 'deepSleepSeconds': 4000, 'sleepScores': {'overall': {'value': 80}}}, 'ignored': 'private-stream'}

    def get_body_battery(self, day):
        return [{'bodyBatteryHigh': 90, 'bodyBatteryLow': 20, 'charged': 60, 'drained': 30, 'bodyBatteryValuesArray': [[1, 90]]}]

    def get_user_summary(self, day):
        return {'bodyBatteryAtWakeTime': 85, 'restingHeartRate': 52, 'averageStressLevel': 25}

    def get_hrv_data(self, day):
        return {'hrvSummary': {'lastNightAvg': 65.5, 'status': 'BALANCED'}}

    def get_activities_by_date(self, start, end):
        return []


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(app, 'DB', tmp_path / 'academic.sqlite')
    monkeypatch.setenv('PERSONAL_OS_GARMIN_TOKEN_DIR', str(tmp_path / 'garmin-tokens'))
    monkeypatch.setenv('PERSONAL_OS_FITNESS_DIR', str(tmp_path / 'fitness'))
    monkeypatch.setattr(g, 'Garmin', FakeGarmin)
    monkeypatch.setattr(g.time, 'sleep', lambda _: None)
    monkeypatch.setattr(daily_life, 'today', lambda zone=None: date(2026, 12, 23))
    FakeGarmin.mfa = False
    FakeGarmin.expired = False
    FakeGarmin.clients.clear()
    g._pending.clear()
    app.init_db()
    return TestClient(app.app), tmp_path


def test_direct_connect_permissions_and_disconnect(env):
    client, root = env
    assert client.post('/api/garmin/connect', json={'email': 'synthetic@example.test', 'password': 'synthetic-password'}).json()['status'] == 'connected'
    assert client.get('/api/garmin/status').json()['connected']
    assert os.stat(root / 'garmin-tokens').st_mode & 0o777 == 0o700
    for path in (root / 'garmin-tokens').iterdir():
        assert path.stat().st_mode & 0o777 == 0o600
    assert FakeGarmin.clients[-1].username is None and FakeGarmin.clients[-1].password is None
    for path in root.rglob('*'):
        if path.is_file():
            assert b'synthetic-password' not in path.read_bytes()
            assert b'synthetic@example.test' not in path.read_bytes()
    with daily_life.db() as c:
        c.execute("INSERT INTO garmin_daily_recovery(day,synced_at) VALUES('2026-12-23','synthetic')")
    assert client.post('/api/garmin/disconnect', json={}).status_code == 200
    assert not (root / 'garmin-tokens').exists()
    assert client.get('/api/garmin/status').json()['synced_days_count'] == 1
    client.post('/api/garmin/disconnect', json={'purge_history': True})
    assert client.get('/api/garmin/status').json()['synced_days_count'] == 0


def test_mfa_and_expiration(env):
    client, _ = env
    FakeGarmin.mfa = True
    result = client.post('/api/garmin/connect', json={'email': 'synthetic@example.test', 'password': 'synthetic-password'}).json()
    assert result['status'] == 'mfa_required'
    assert client.post('/api/garmin/connect/mfa', json={'mfa_session_id': result['mfa_session_id'], 'code': '123456'}).json()['status'] == 'connected'
    assert client.post('/api/garmin/connect/mfa', json={'mfa_session_id': result['mfa_session_id'], 'code': '123456'}).status_code == 400
    result = client.post('/api/garmin/connect', json={'email': 'synthetic@example.test', 'password': 'synthetic-password'}).json()
    token = result['mfa_session_id']
    _, a, b = g._pending[token]
    g._pending[token] = (0, a, b)
    assert client.post('/api/garmin/connect/mfa', json={'mfa_session_id': token, 'code': '123456'}).status_code == 400


def test_sync_upsert_summary_and_cross_pillar(env):
    client, _ = env
    client.post('/api/garmin/connect', json={'email': 'synthetic@example.test', 'password': 'synthetic-password'})
    assert client.post('/api/garmin/sync', json={'days': 14}).json()['days_synced'] == 14
    assert client.post('/api/garmin/sync', json={'days': 14}).json()['days_synced'] == 14
    result = client.get('/api/garmin/recovery?days=14').json()
    assert len(result['days']) == 14
    assert result['summary']['avg_sleep_seconds'] == 27000
    assert result['summary']['avg_body_battery_wake'] == 85
    assert client.get('/api/garmin/recovery?days=30').json()['summary']['days_with_sleep'] == 14
    with daily_life.db() as c:
        c.execute("INSERT INTO garmin_daily_recovery(day,sleep_seconds,synced_at) VALUES('2026-12-01',36000,'synthetic')")
    assert client.get('/api/garmin/recovery?days=30').json()['summary']['avg_sleep_seconds'] == 27600
    assert client.get('/api/garmin/recovery?days=14').json()['summary']['avg_sleep_seconds'] == 27000
    assert client.get('/api/garmin/recovery?days=15').status_code == 422
    latest = result['latest']
    assert latest['sleep_rem_sec'] is None and latest['hrv_overnight_ms'] == 65.5
    assert latest['raw_summary_json'] is None
    assert client.get('/api/life/today-summary').json()['recovery']['day'] == '2026-12-23'
    pulse = client.get('/api/weekly-review/current').json()['signals']['fitness']['recovery']
    assert pulse['avg_sleep_hours'] == 7.5 and pulse['avg_body_battery_wake'] == 85 and pulse['days_logged'] == 3
    FakeGarmin.expired = True
    assert client.post('/api/garmin/sync', json={'days': 1}).status_code == 401
    state = client.get('/api/garmin/status').json()
    assert state['last_sync_status'] == 'auth_expired' and 'sensitive' not in state['last_sync_error']


def test_defensive_partial_parsing():
    row = g.parse_day('2026-12-23', {'dailySleepDTO': {'sleepScores': {'overall': {'value': 105}}}}, [], {'restingHeartRate': -1})
    assert all(value is None for key, value in row.items() if key != 'day')
    assert g.parse_day('2026-12-23', None, None, None)['sleep_seconds'] is None


def test_errors_are_sanitized_and_auto_sync_is_opt_in(env, monkeypatch, caplog):
    client, _ = env
    class Rejected(FakeGarmin):
        def login(self, path=None):
            raise g.GarminConnectAuthenticationError('synthetic-password sensitive error')
    monkeypatch.setattr(g, 'Garmin', Rejected)
    result = client.post('/api/garmin/connect', json={'email': 'synthetic@example.test', 'password': 'synthetic-password'})
    assert result.status_code == 401
    assert 'synthetic-password' not in result.text + caplog.text
    assert client.put('/api/garmin/settings', json={'auto_sync_enabled': True}).json()['auto_sync_enabled'] is True
    assert client.put('/api/garmin/settings', json={'auto_sync_enabled': False}).json()['auto_sync_enabled'] is False


def test_conflicting_garth_environment_does_not_use_external_tokens(env, monkeypatch):
    client, _ = env
    monkeypatch.setenv('GARTH_HOME', '/not-a-token-store')
    result = client.post('/api/garmin/connect', json={'email': 'synthetic@example.test', 'password': 'synthetic-password'})
    assert result.status_code == 502
    assert not FakeGarmin.clients


def test_auto_sync_six_hour_limit(env, monkeypatch):
    from datetime import datetime, timezone
    from zoneinfo import ZoneInfo
    client, _ = env
    client.post('/api/garmin/connect', json={'email': 'synthetic@example.test', 'password': 'synthetic-password'})
    client.put('/api/garmin/settings', json={'auto_sync_enabled': True})
    class FixedDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 12, 23, 14, 0, tzinfo=timezone.utc).astimezone(tz)
    monkeypatch.setattr(g, 'datetime', FixedDatetime)
    calls = []
    class ImmediateThread:
        def __init__(self, target, daemon):
            self.target = target
        def start(self):
            self.target()
    monkeypatch.setattr(g.threading, 'Thread', ImmediateThread)
    monkeypatch.setattr(g, '_sync', lambda days, zone: calls.append(days))
    with daily_life.db() as c:
        c.execute("UPDATE garmin_sync_state SET last_sync_at='2026-12-23T09:00:00+00:00'")
    g.maybe_auto_sync(ZoneInfo('America/New_York'))
    assert calls == []
    with daily_life.db() as c:
        c.execute("UPDATE garmin_sync_state SET last_sync_at='2026-12-23T07:00:00+00:00'")
    g.maybe_auto_sync(ZoneInfo('America/New_York'))
    assert calls == [14]
