"""Synthetic readiness and training fixtures."""
import json
from datetime import date

from test_garmin_recovery import env
import daily_life


def test_readiness_load_aligns_missing_days(env):
    client, root = env
    path = root / 'fitness' / 'workouts' / '2026' / '12' / '2026-12-22.json'
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({'schema_version': 1, 'date': '2026-12-22', 'status': 'workouts',
        'source': 'manual', 'source_ref': 'synthetic', 'workouts': [{'id': 'run-1', 'sport': 'run',
        'title': 'Run', 'duration_min': 30, 'zone_seconds': [300, 600, 300, 0, 0]}]}))
    with daily_life.db() as c:
        c.execute("INSERT INTO garmin_daily_recovery(day,synced_at,body_battery_wake) VALUES('2026-12-23','synthetic',80)")
    response = client.get('/api/fitness/readiness-load?days=14')
    assert response.status_code == 200
    data = response.json()
    assert len(data['days']) == 14
    assert data['days'][-2]['training']['high_intensity_minutes'] == 5
    assert data['days'][-1]['recovery']['body_battery_wake'] == 80
    assert data['days'][-1]['training'] is None
    assert client.get('/api/fitness/readiness-load?days=15').status_code == 422


def test_partial_zone_data_remains_visible(env):
    client, root = env
    path = root / 'fitness/workouts/2026/12/2026-12-22.json'
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({'date': '2026-12-22', 'status': 'workouts', 'source': 'manual', 'source_ref': 'synthetic',
        'workouts': [{'id': 'run', 'sport': 'run', 'title': 'run', 'duration_min': 10, 'zone_seconds': [60, 120, 0, 0, 0]},
                     {'id': 'strength', 'sport': 'strength', 'title': 'strength', 'intensity': 'strength'}]}))
    training = client.get('/api/fitness/readiness-load?days=14').json()['days'][-2]['training']
    assert training['zone_seconds'] == [60, 120, 0, 0, 0] and not training['zones_complete']


def test_activity_sync_conversion_dedup_and_resync(env, monkeypatch):
    import garmin_recovery as g
    from test_garmin_recovery import FakeGarmin
    client, root = env
    activity = {'activityId': 123, 'startTimeLocal': '2026-12-22 09:00:00',
                'activityType': {'typeKey': 'rowing'}, 'duration': 1800, 'distance': 1609.344,
                'elevationGain': 100, 'averageHR': 130, 'maxHR': 160, 'averagePower': 120}
    monkeypatch.setattr(FakeGarmin, 'get_activities_by_date', lambda self, start, end: [activity])
    monkeypatch.setattr(FakeGarmin, 'get_activity_hr_in_timezones', lambda self, id: [
        {'zoneNumber': i, 'secsInZone': seconds} for i, seconds in enumerate([100, 200, 300, 400, 500], 1)], raising=False)
    client.post('/api/garmin/connect', json={'email': 'synthetic@example.test', 'password': 'synthetic-password'})
    result = client.post('/api/garmin/sync', json={'days': 2}).json()
    assert result['workouts']['new'] == 1
    path = root / 'fitness/workouts/2026/12/2026-12-22.json'
    record = json.loads(path.read_text())
    workout = record['workouts'][0]
    assert workout['id'] == 'garmin-123' and workout['category'] == 'cardio' and workout['sport'] == 'other'
    assert workout['distance_mi'] == 1 and abs(workout['elevation_ft'] - 328.0839895) < 0.001
    assert workout['duration_min'] == 30 and workout['zone_seconds'] == [100, 200, 300, 400, 500]
    workout['notes'] = {'goal': 'synthetic', 'rpe': None, 'readiness': None, 'session_feedback': None, 'context': None}
    workout['title'] = 'Custom title'
    path.write_text(json.dumps(record))
    assert client.post('/api/garmin/sync', json={'days': 2}).json()['workouts']['updated'] == 1
    resynced = json.loads(path.read_text())['workouts']
    assert len(resynced) == 1 and resynced[0]['title'] == 'Custom title' and resynced[0]['notes'] == workout['notes']
    path.unlink()
    path.write_text(json.dumps({'schema_version': 1, 'date': '2026-12-22', 'status': 'workouts',
        'source': 'chat', 'source_ref': 'synthetic chat', 'workouts': [{'id': 'manual-1', 'sport': 'other',
        'category': 'cardio', 'title': 'My row', 'duration_min': 30, 'notes': {'goal': 'easy'}, 'exercises': []}]}))
    assert client.post('/api/garmin/sync', json={'days': 2}).json()['workouts']['enriched'] == 1
    record = json.loads(path.read_text())
    assert record['source'] == 'chat' and len(record['workouts']) == 1
    workout = record['workouts'][0]
    assert workout['title'] == 'My row' and workout['notes']['goal'] == 'easy'
    assert workout['garmin_activity_id'] == '123' and workout['zone_seconds'] == [100, 200, 300, 400, 500]
    assert client.post('/api/garmin/sync', json={'days': 2}).json()['workouts']['updated'] == 1
    assert len(json.loads(path.read_text())['workouts']) == 1


def test_activity_types_and_missing_zones():
    from garmin_activities import parse_activity
    for kind, expected in [('running', ('cardio', 'run')), ('cycling', ('cardio', 'bike')),
                           ('hiking', ('cardio', 'walk')), ('strength_training', ('strength', 'strength')),
                           ('rowing', ('cardio', 'other')), ('yoga', ('other', 'other'))]:
        _, workout = parse_activity({'activityId': 42, 'startTimeLocal': '2026-12-22',
                                     'activityType': {'typeKey': kind}}, None)
        assert (workout.category, workout.sport) == expected
        assert workout.zone_seconds is None and workout.strength_focus is None


def test_insight_uses_next_morning_and_requires_three_samples(env):
    from datetime import timedelta
    client, root = env
    base = date(2026, 12, 11)
    for i in range(6):
        day = base + timedelta(days=2*i)
        path = root / 'fitness' / 'workouts' / str(day.year) / f'{day.month:02}' / f'{day}.json'
        path.parent.mkdir(parents=True, exist_ok=True)
        zones = [60, 60, 60 if i < 3 else 0, 0, 0]
        path.write_text(json.dumps({'date': str(day), 'status': 'workouts', 'source': 'manual', 'source_ref': 'synthetic',
            'workouts': [{'id': 'run', 'sport': 'run', 'title': 'run', 'duration_min': 3, 'zone_seconds': zones}]}))
        with daily_life.db() as c:
            c.execute('INSERT INTO garmin_daily_recovery(day,synced_at,body_battery_wake) VALUES(?,?,?)',
                      (str(day + timedelta(days=1)), 'synthetic', 60 if i < 3 else 90))
    result = client.get('/api/fitness/readiness-load?days=14').json()
    assert result['insights'] == [{'kind': 'next_day_body_battery', 'after_high_avg': 60.0,
        'after_low_or_rest_avg': 90.0, 'after_high_samples': 3, 'after_low_or_rest_samples': 3}]


def test_ambiguous_duplicates_are_not_modified(env):
    from garmin_activities import parse_activity, upsert
    client, root = env
    path = root / 'fitness/workouts/2026/12/2026-12-22.json'
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({'date': '2026-12-22', 'status': 'workouts', 'source': 'manual', 'source_ref': 'synthetic',
        'workouts': [{'id': 'run-1', 'sport': 'run', 'title': 'one', 'duration_min': 30},
                     {'id': 'run-2', 'sport': 'run', 'title': 'two', 'duration_min': 31}]}))
    before = path.read_bytes()
    day, workout = parse_activity({'activityId': 17, 'startTimeLocal': '2026-12-22',
        'activityType': {'typeKey': 'running'}, 'duration': 1800}, None)
    assert upsert(day, workout) == 'ambiguous'
    assert path.read_bytes() == before


def test_sync_can_exclude_workouts(env, monkeypatch):
    from test_garmin_recovery import FakeGarmin
    client, _ = env
    def fail(*args):
        raise AssertionError('activity sync must not run')
    monkeypatch.setattr(FakeGarmin, 'get_activities_by_date', fail)
    client.post('/api/garmin/connect', json={'email': 'synthetic@example.test', 'password': 'synthetic-password'})
    assert client.post('/api/garmin/sync', json={'days': 1, 'sync_activities': False}).status_code == 200
