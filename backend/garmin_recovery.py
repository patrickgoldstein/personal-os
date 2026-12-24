"""Local, opt-in Garmin recovery integration; no raw streams are persisted."""
from __future__ import annotations

import logging
import os
import secrets
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, SecretStr
from garminconnect import Garmin, GarminConnectAuthenticationError
from garth.exc import GarthException, GarthHTTPError
import daily_life

# The upstream client logs exception details, which can contain request information.
logging.getLogger('garminconnect').disabled = True
logging.getLogger('garth').disabled = True
router = APIRouter(prefix='/api/garmin')
_pending: dict[str, tuple[float, object, object]] = {}
_lock = threading.RLock()
_sync_lock = threading.Lock()


def token_dir() -> Path:
    return Path(os.environ.get('PERSONAL_OS_GARMIN_TOKEN_DIR', str(daily_life.database().parent / 'garmin-tokens'))).expanduser()


def tokens_present() -> bool:
    root = token_dir()
    return root.is_dir() and not root.is_symlink() and all((root / f'oauth{i}_token.json').is_file() and not (root / f'oauth{i}_token.json').is_symlink() for i in (1, 2))


def save_tokens(client):
    root = token_dir()
    if root.is_symlink():
        raise ValueError('Invalid token directory')
    root.mkdir(parents=True, mode=0o700, exist_ok=True)
    root.chmod(0o700)
    # The private directory protects newly created files even before chmod.
    for name in ('oauth1_token.json', 'oauth2_token.json'):
        if (root / name).is_symlink():
            raise ValueError('Invalid token file')
    client.garth.dump(str(root))
    for name in ('oauth1_token.json', 'oauth2_token.json'):
        (root / name).chmod(0o600)


def cleanup():
    now = time.monotonic()
    for key, (expires, _, _) in list(_pending.items()):
        if now >= expires:
            del _pending[key]


def display(client):
    try:
        profile = client.garth.profile
        name = profile.get('displayName') if isinstance(profile, dict) else None
        return name[:200] if isinstance(name, str) else None
    except Exception:
        return None


def connected(client):
    save_tokens(client)
    name = display(client)
    with daily_life.db() as c:
        c.execute("UPDATE garmin_sync_state SET connected=1,display_name=?,last_sync_status=NULL,last_sync_error=NULL WHERE id=1", (name,))
    return {'status': 'connected', 'display_name': name}


class Login(BaseModel):
    email: str = Field(min_length=1, max_length=320)
    password: SecretStr


class MFA(BaseModel):
    mfa_session_id: str = Field(min_length=1, max_length=200)
    code: SecretStr


class Disconnect(BaseModel):
    purge_history: bool = False


class Sync(BaseModel):
    days: int = Field(default=14, ge=1, le=90)
    sync_activities: bool = True


class Settings(BaseModel):
    auto_sync_enabled: bool


def auth_error(exc):
    while exc is not None:
        if isinstance(exc, GarminConnectAuthenticationError):
            return True
        response = getattr(exc, 'response', None)
        if response is None:
            response = getattr(getattr(exc, 'error', None), 'response', None)
        if getattr(response, 'status_code', None) in (401, 403):
            return True
        if isinstance(exc, GarthException) and not isinstance(exc, GarthHTTPError) and ('Unexpected title' in str(exc) or "Couldn't find ticket" in str(exc)):
            return True
        exc = exc.__cause__
    return False


@router.get('/status')
def status():
    with daily_life.db() as c:
        state = dict(c.execute('SELECT * FROM garmin_sync_state WHERE id=1').fetchone())
        count, latest = c.execute('SELECT count(*),max(day) FROM garmin_daily_recovery').fetchone()
    state.pop('id')
    state['connected'] = bool(state['connected'] and tokens_present())
    state['auto_sync_enabled'] = bool(state['auto_sync_enabled'])
    return {**state, 'synced_days_count': count, 'latest_day': latest}


@router.post('/connect')
def connect(payload: Login):
    if not payload.password.get_secret_value():
        raise HTTPException(400, 'Email and password are required')
    try:
        if any(os.environ.get(key) for key in ('GARMINTOKENS', 'GARTH_HOME', 'GARTH_TOKEN')):
            raise ValueError('Conflicting Garmin environment configuration')
        client = Garmin(payload.email, payload.password.get_secret_value(), return_on_mfa=True)
        result, state = client.login()
        # The client and its last response can retain the submitted credentials.
        client.username = None
        client.password = None
        response = getattr(client.garth, 'last_resp', None)
        if response is not None:
            for item in [response, *getattr(response, 'history', [])]:
                request = getattr(item, 'request', None)
                if request is not None:
                    request.body = None
        if result == 'needs_mfa':
            session = secrets.token_urlsafe(32)
            with _lock:
                cleanup()
                _pending[session] = (time.monotonic() + 600, client, state)
            def expire():
                with _lock:
                    cleanup()
            timer = threading.Timer(600, expire)
            timer.daemon = True
            timer.start()
            return {'status': 'mfa_required', 'mfa_session_id': session}
        return connected(client)
    except Exception as exc:
        if auth_error(exc):
            raise HTTPException(401, 'Garmin credentials were rejected') from None
        raise HTTPException(502, 'Unable to connect to Garmin') from None


@router.post('/connect/mfa')
def connect_mfa(payload: MFA):
    with _lock:
        cleanup()
        pending = _pending.pop(payload.mfa_session_id, None)
    if not pending:
        raise HTTPException(400, 'MFA session expired; connect again')
    try:
        _, client, state = pending
        client.resume_login(state, payload.code.get_secret_value())
        return connected(client)
    except Exception as exc:
        if auth_error(exc):
            raise HTTPException(401, 'Garmin rejected the MFA code; connect again') from None
        raise HTTPException(502, 'Unable to complete Garmin login') from None


@router.post('/disconnect')
def disconnect(payload: Disconnect = Disconnect()):
    with _lock:
        _pending.clear()
    with _sync_lock:
        root = token_dir()
        if root.is_symlink():
            root.unlink()
        elif root.is_dir():
            for name in ('oauth1_token.json', 'oauth2_token.json'):
                (root / name).unlink(missing_ok=True)
            try:
                root.rmdir()
            except OSError:
                pass
        with daily_life.db() as c:
            c.execute('UPDATE garmin_sync_state SET connected=0,display_name=NULL,auto_sync_enabled=0 WHERE id=1')
            if payload.purge_history:
                c.execute('DELETE FROM garmin_daily_recovery')
    return {'status': 'disconnected'}


def obj(value):
    return value if isinstance(value, dict) else {}


def number(value, *, low=0, high=None, integer=True):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < low or (high is not None and value > high):
        return None
    if value != value or abs(value) == float('inf'):
        return None
    return int(value) if integer else float(value)


def stamp(value):
    try:
        return datetime.fromtimestamp(value / 1000, timezone.utc).isoformat() if isinstance(value, (int, float)) and not isinstance(value, bool) else None
    except (ValueError, OverflowError, OSError):
        return None


def parse_day(day, sleep, battery, user, hrv=None):
    daily = obj(obj(sleep).get('dailySleepDTO'))
    score = obj(obj(daily.get('sleepScores')).get('overall')).get('value')
    user = obj(user)
    battery = obj(battery[0]) if isinstance(battery, list) and battery else obj(battery)
    hrv = obj(obj(hrv).get('hrvSummary'))
    result = {'day': day, 'sleep_seconds': number(daily.get('sleepTimeSeconds')), 'sleep_score': number(score, high=100),
              'sleep_start_iso': stamp(daily.get('sleepStartTimestampGMT')), 'sleep_end_iso': stamp(daily.get('sleepEndTimestampGMT')),
              'body_battery_wake': number(user.get('bodyBatteryAtWakeTime'), high=100),
              'body_battery_high': number(user.get('bodyBatteryHighestValue', battery.get('bodyBatteryHigh')), high=100),
              'body_battery_low': number(user.get('bodyBatteryLowestValue', battery.get('bodyBatteryLow')), high=100),
              'body_battery_charged': number(user.get('bodyBatteryChargedValue', battery.get('charged'))),
              'body_battery_drained': number(user.get('bodyBatteryDrainedValue', battery.get('drained'))),
              'resting_hr': number(user.get('restingHeartRate')), 'stress_avg': number(user.get('averageStressLevel'), high=100),
              'hrv_overnight_ms': number(hrv.get('lastNightAvg'), integer=False),
              'hrv_status': hrv.get('status') if isinstance(hrv.get('status'), str) and len(hrv['status']) <= 40 else None}
    for stage in ('deep', 'light', 'rem', 'awake'):
        result[f'sleep_{stage}_sec'] = number(daily.get(f'{stage}SleepSeconds' if stage != 'awake' else 'awakeSleepSeconds'))
    return result


def weekly_summary(c, start, end):
    row = c.execute('SELECT avg(sleep_seconds)/3600.0,avg(sleep_score),avg(body_battery_wake),count(*) FROM garmin_daily_recovery WHERE day BETWEEN ? AND ? AND (sleep_seconds IS NOT NULL OR sleep_score IS NOT NULL OR body_battery_wake IS NOT NULL)', (start, end)).fetchone()
    return dict(zip(('avg_sleep_hours', 'avg_sleep_score', 'avg_body_battery_wake', 'days_logged'), row))


@router.get('/recovery')
def recovery(days: int = Query(default=14), zone=Depends(daily_life.get_zone)):
    if days not in (14, 30, 90):
        raise HTTPException(422, 'Days must be 14, 30, or 90')
    end = daily_life.today(zone)
    start = end - timedelta(days=days-1)
    with daily_life.db() as c:
        rows = [dict(r) for r in c.execute('SELECT * FROM garmin_daily_recovery WHERE day BETWEEN ? AND ? ORDER BY day DESC', (start.isoformat(), end.isoformat()))]
        state = c.execute('SELECT connected,last_sync_at FROM garmin_sync_state WHERE id=1').fetchone()
    def avg(key):
        values = [r[key] for r in rows if r[key] is not None]
        return sum(values) / len(values) if values else None
    return {'connected': bool(state['connected'] and tokens_present()), 'last_sync_at': state['last_sync_at'], 'latest': rows[0] if rows else None, 'days': rows,
            'summary': {'avg_sleep_seconds': avg('sleep_seconds'), 'avg_sleep_score': avg('sleep_score'), 'avg_body_battery_wake': avg('body_battery_wake'), 'avg_resting_hr': avg('resting_hr'), 'days_with_sleep': sum(r['sleep_seconds'] is not None for r in rows), 'days_with_bb': sum(r['body_battery_wake'] is not None for r in rows)}}


@router.put('/settings')
def settings(payload: Settings):
    with daily_life.db() as c:
        c.execute('UPDATE garmin_sync_state SET auto_sync_enabled=? WHERE id=1', (int(payload.auto_sync_enabled),))
    return status()


def _sync(days, zone=None, sync_activities=True):
    if not status()['connected']:
        raise HTTPException(401, 'Connect Garmin before syncing')
    try:
        if any(os.environ.get(key) for key in ('GARTH_HOME', 'GARTH_TOKEN')):
            raise ValueError('Conflicting Garmin environment configuration')
        client = Garmin()
        client.login(str(token_dir()))
        # Reload through the public login method after direct or MFA login to populate display_name.
        today = daily_life.today(zone)
        records = []
        for offset in range(days):
            day = (today - timedelta(days=offset)).isoformat()
            if offset:
                time.sleep(1)
            sleep = client.get_sleep_data(day)
            battery = client.get_body_battery(day)
            user = client.get_user_summary(day)
            try:
                hrv = client.get_hrv_data(day)
            except Exception as exc:
                if auth_error(exc):
                    raise
                hrv = None
            row = parse_day(day, sleep, battery, user, hrv)
            if any(v is not None for k, v in row.items() if k != 'day'):
                records.append(row)
        counts = {'new': 0, 'enriched': 0, 'updated': 0, 'ambiguous': 0}
        if sync_activities:
            import garmin_activities
            start = today - timedelta(days=days - 1)
            activities = client.get_activities_by_date(start.isoformat(), today.isoformat())
            if not isinstance(activities, list):
                raise ValueError('Invalid activity response')
            for activity in activities:
                if not isinstance(activity, dict):
                    raise ValueError('Invalid activity')
                try:
                    splits = client.get_activity_hr_in_timezones(activity.get('activityId'))
                except Exception as exc:
                    if auth_error(exc):
                        raise
                    splits = None
                activity_day, workout = garmin_activities.parse_activity(activity, splits)
                if start <= activity_day <= today:
                    counts[garmin_activities.upsert(activity_day, workout)] += 1
        now = daily_life.utcnow()
        with daily_life.db() as c:
            for row in records:
                row['synced_at'] = now
                columns = list(row)
                c.execute(f"INSERT INTO garmin_daily_recovery ({','.join(columns)}) VALUES ({','.join('?' for _ in columns)}) ON CONFLICT(day) DO UPDATE SET " + ','.join(f'{k}=excluded.{k}' for k in columns if k != 'day'), tuple(row.values()))
            c.execute("UPDATE garmin_sync_state SET last_sync_at=?,last_sync_status='ok',last_sync_error=NULL WHERE id=1", (now,))
        return {'ok': True, 'days_synced': len(records), 'latest': records[0] if records else None,
                'workouts': counts}
    except Exception as exc:
        expired = auth_error(exc)
        msg = 'Garmin session expired; reconnect with MFA' if expired else 'Garmin sync failed; try again later'
        with daily_life.db() as c:
            c.execute('UPDATE garmin_sync_state SET last_sync_at=?,last_sync_status=?,last_sync_error=? WHERE id=1', (daily_life.utcnow(), 'auth_expired' if expired else 'error', msg))
        raise HTTPException(401 if expired else 502, msg) from None


@router.post('/sync')
def sync(payload: Sync = Sync(), zone=Depends(daily_life.get_zone)):
    if not _sync_lock.acquire(blocking=False):
        raise HTTPException(409, 'Garmin sync is already running')
    try:
        return _sync(payload.days, zone, payload.sync_activities)
    finally:
        _sync_lock.release()


def maybe_auto_sync(zone):
    """Start an opt-in morning check without delaying Today; never overlap syncs."""
    now = datetime.now(zone)
    if not 4 <= now.hour < 12:
        return
    state = status()
    if not state['connected'] or not state['auto_sync_enabled']:
        return
    if state['last_sync_at']:
        try:
            if (datetime.now(timezone.utc) - datetime.fromisoformat(state['last_sync_at'])).total_seconds() < 21600:
                return
        except (ValueError, TypeError):
            return
    if not _sync_lock.acquire(blocking=False):
        return
    def run():
        try:
            _sync(14, zone)
        except Exception:
            pass
        finally:
            _sync_lock.release()
    threading.Thread(target=run, daemon=True).start()
