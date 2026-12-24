from datetime import date

from fastapi.testclient import TestClient

import app
import daily_life


def client_for(tmp_path, monkeypatch):
    monkeypatch.setattr(app, 'DB', tmp_path / 'academic.sqlite')
    monkeypatch.setenv('PERSONAL_OS_FITNESS_DIR', str(tmp_path / 'fitness'))
    daily_life.init_db()
    return TestClient(app.app)


def test_empty_pulse_and_review_lifecycle(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    monkeypatch.setattr(daily_life, 'today', lambda zone=None: date(2026, 12, 20))
    response = client.get('/api/weekly-review/current')
    assert response.status_code == 200
    initial = response.json()
    assert initial['week_start'] == '2026-12-14'
    assert initial['nudge']['should_nudge']
    assert initial['signals']['fitness']['workouts'] == 0
    assert initial['signals']['people']['birthdays'] == []
    payload = {'wins': 'A win', 'top_priorities': [{'id': 'p1', 'text': 'Next step'}]}
    assert client.put('/api/weekly-review/2026-12-14', json=payload).json()['status'] == 'draft'
    with daily_life.db() as c:
        c.execute("INSERT INTO meditation(day,seconds,technique,notes,tags,created) VALUES('2026-12-15',600,'','','','2026-12-15')")
    payload['status'] = 'completed'
    completed = client.put('/api/weekly-review/2026-12-14', json=payload).json()
    assert completed['snapshot']['fitness']['meditation_minutes'] == 10
    with daily_life.db() as c:
        c.execute("INSERT INTO meditation(day,seconds,technique,notes,tags,created) VALUES('2026-12-16',600,'','','','2026-12-16')")
    assert client.put('/api/weekly-review/2026-12-14', json=payload).json()['snapshot'] == completed['snapshot']
    assert client.patch('/api/weekly-review/2026-12-14/priorities/p1').json()['top_priorities'][0]['done']
    assert client.patch('/api/weekly-review/2026-12-14/priorities/missing').status_code == 404
    assert client.put('/api/weekly-review/2026-12-21', json={}).status_code == 200
    assert [r['week_start'] for r in client.get('/api/weekly-review/history').json()] == ['2026-12-21', '2026-12-14']
    assert client.put('/api/weekly-review/2026-12-15', json={}).status_code == 422


def test_nudge_follows_reviewed_week(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    monkeypatch.setattr(daily_life, 'today', lambda zone=None: date(2026, 12, 21))
    result = client.get('/api/weekly-review/current').json()
    assert result['week_start'] == '2026-12-21'
    assert result['nudge']['should_nudge'] and result['nudge']['week_start'] == '2026-12-14'
    assert client.put('/api/weekly-review/2026-12-14', json={'status': 'completed'}).status_code == 200
    assert not client.get('/api/weekly-review/current').json()['nudge']['should_nudge']
    monkeypatch.setattr(daily_life, 'today', lambda zone=None: date(2026, 12, 27))
    assert client.get('/api/weekly-review/current').json()['nudge']['week_start'] == '2026-12-21'
    client.put('/api/weekly-review/2026-12-21', json={'status': 'completed'})
    assert not client.get('/api/weekly-review/current').json()['nudge']['should_nudge']


def test_pulse_reads_local_sources(tmp_path, monkeypatch):
    import json
    import continuous_learning
    import db
    client = client_for(tmp_path, monkeypatch)
    db.init_db(app.DB)
    continuous_learning.init_db()
    monkeypatch.setattr(daily_life, 'today', lambda zone=None: date(2026, 12, 20))
    with daily_life.db() as c:
        c.execute("INSERT INTO studio_book(title,created_at,updated_at) VALUES('Synthetic book','2026-12-15','2026-12-15')")
        c.execute("INSERT INTO studio_highlight(quote,created_at,updated_at) VALUES('Synthetic spark','2026-12-15','2026-12-15')")
        c.execute("INSERT INTO resource_item(title,url,status,created_at,updated_at) VALUES('Synthetic resource','https://example.com','inbox','2026-12-15','2026-12-15')")
        c.execute("INSERT INTO studio_person(name,cadence_days,last_contacted,birthday,created_at,updated_at) VALUES('Synthetic person',30,'2026-01-01','12-30','2026-01-01','2026-01-01')")
        parent = c.execute("INSERT INTO admin_item(kind,title,fields) VALUES('House','Synthetic', '{}')").lastrowid
        c.execute("INSERT INTO admin_item(kind,parent,title,fields) VALUES('Task',?,?,?)", (parent, 'Synthetic task', json.dumps({'Due': '2026-12-22', 'Status': 'Open'})))
        c.execute("INSERT INTO studio_lab_item(kind,title,status,target_date,created_at,updated_at) VALUES('experiment','Synthetic experiment','active','2026-12-23','2026-01-01','2026-01-01')")
        c.execute("INSERT INTO studio_lab_item(kind,title,status,next_review_date,created_at,updated_at) VALUES('direction','Synthetic direction','active','2026-12-25','2026-01-01','2026-01-01')")
    with continuous_learning.db() as c:
        task = c.execute('SELECT id FROM task LIMIT 1').fetchone()[0]
        c.execute("INSERT INTO study_log(task_id,minutes,created) VALUES(?,10,'2026-12-15')", (task,))
    with db.connect(app.DB) as c:
        c.execute("INSERT INTO course(name,status) VALUES('Synthetic course','current')")
        c.execute("INSERT INTO investing_decisions(decision_date,decision_type,title,summary,follow_up_date) VALUES('2026-12-01','no_action','Synthetic decision','', '2026-12-22')")
        c.execute("INSERT INTO investing_events(event_id,payload_json) VALUES('synthetic','{}')")
        c.execute("INSERT INTO investing_themes(slug,name,next_review_date) VALUES('synthetic-theme','Synthetic theme','2026-12-25')")
    s = client.get('/api/weekly-review/current').json()['signals']
    assert len(s['learning']['courses']) == 1
    assert len(s['learning']['progressed']) == 1 and len(s['learning']['active_books']) == 1
    assert s['resources'] == {'inbox': 1, 'new_sparks': 1}
    assert len(s['people']['overdue_followups']) == len(s['people']['birthdays']) == 1
    assert len(s['life_admin']['tasks']) == 1
    assert {x['title'] for x in s['strategy']['lab']} == {'Synthetic experiment', 'Synthetic direction'}
    assert any(t['name'] == 'Synthetic theme' for t in s['strategy']['investing_theme_reviews'])
    assert any(d['title'] == 'Synthetic decision' for d in s['strategy']['investing_decisions'])
    assert s['strategy']['pending_events'] == 1


def test_fitness_zone_and_rest_aggregation(tmp_path, monkeypatch):
    import fitness
    client = client_for(tmp_path, monkeypatch)
    monkeypatch.setattr(daily_life, 'today', lambda zone=None: date(2026, 12, 20))
    root = tmp_path / 'fitness'
    records = [
        fitness.DayRecord.model_validate({'date': '2026-12-15', 'status': 'workouts', 'source': 'manual', 'source_ref': 'synthetic', 'workouts': [
            {'id': 'run', 'sport': 'run', 'title': 'Synthetic run', 'duration_min': 30, 'zone_seconds': [60, 120, 180, 240, 300]},
            {'id': 'lift', 'sport': 'strength', 'title': 'Synthetic lift', 'intensity': 'strength'},
        ]}),
        fitness.DayRecord.model_validate({'date': '2026-12-16', 'status': 'rest', 'source': 'manual', 'source_ref': 'synthetic'}),
    ]
    for record in records:
        path = fitness.path_for(root, record.date)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(record.model_dump_json())
    with daily_life.db() as c:
        c.execute("INSERT INTO meditation(day,seconds,technique,notes,tags,created) VALUES('2026-12-15',900,'','','','2026-12-15')")
    result = client.get('/api/weekly-review/current').json()['signals']['fitness']
    assert (result['workouts'], result['strength'], result['cardio'], result['rest_days']) == (2, 1, 1, 1)
    assert result['zone_seconds'] == [60, 120, 180, 240, 300]
    assert (result['meditation_sessions'], result['meditation_minutes']) == (1, 15)


def test_timestamp_week_uses_requested_timezone(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    monkeypatch.setattr(daily_life, 'today', lambda zone=None: date(2026, 12, 20))
    with daily_life.db() as c:
        c.execute("INSERT INTO studio_highlight(quote,created_at,updated_at) VALUES('Boundary','2026-12-21T02:00:00+00:00','2026-12-21T02:00:00+00:00')")
    assert client.get('/api/weekly-review/current?tz=America/New_York').json()['signals']['resources']['new_sparks'] == 1
    assert client.get('/api/weekly-review/current?tz=UTC').json()['signals']['resources']['new_sparks'] == 0
