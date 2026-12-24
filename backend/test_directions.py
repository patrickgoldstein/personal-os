"""Living Directions integration tests using isolated synthetic databases."""
from datetime import date
import json

import app
import db
import daily_life
import directions
from fastapi.testclient import TestClient


def client_for(tmp_path, monkeypatch):
    monkeypatch.setattr(app, 'DB', tmp_path / 'academic.sqlite')
    daily_life._INITIALIZED_PATHS.clear()
    app.init_db()
    return TestClient(app.app)


def test_reviews_versions_and_portability(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    initial = client.post('/api/studio/directions', json={'title': 'Synthetic strategy', 'vision': 'Original', 'milestones': [{'id': 'm1', 'title': 'Prototype', 'period': 'Spring', 'purpose': 'Learn'}]}).json()
    did = initial['direction']['id']
    base = f'/api/studio/directions/{did}'
    assert initial['direction']['currentVersion'] == 1
    assert initial['direction']['milestones'][0]['id'] == 'm1'
    r = client.post(base + '/reviews', json={'reviewDate': '2027-01-01', 'progress': 'Some progress'}).json()
    assert r['direction']['nextReviewDate'] == '2027-07-01'
    assert len(r['revisions']) == 1
    r = client.post(base + '/reviews', json={'reviewDate': '2027-02-01', 'proposedRevisions': {'vision': 'Rejected'}}).json()
    review = r['reviewId']
    assert r['direction']['vision'] == 'Original'
    r = client.post(base + f'/reviews/{review}/decide', json={'decision': 'reject'}).json()
    assert r['direction']['vision'] == 'Original' and len(r['revisions']) == 1
    r = client.post(base + '/reviews', json={'reviewDate': '2027-03-01', 'proposedRevisions': {'vision': 'Approved'}}).json()
    r = client.post(base + f"/reviews/{r['reviewId']}/decide", json={'decision': 'approve'}).json()
    assert r['direction']['vision'] == 'Approved' and len(r['revisions']) == 2
    assert r['revisions'][1]['snapshot']['vision'] == 'Original'
    assert r['revisions'][0]['diffFromPrevious']
    bundle = client.get(base + '/export?format=json').json()
    preview = client.post('/api/studio/directions/import/preview', json={'bundle': bundle}).json()
    assert preview['valid'] and preview['mode'] == 'update'
    assert client.get(base + '/export?format=markdown').json()['content']
    assert client.post('/api/studio/directions/import/apply', json={'bundle': bundle}).status_code == 200
    assert len(client.get(base).json()['reviews']) == 3


def test_baseline_legacy_and_reminders(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    for kind in ('direction', 'decision', 'idea', 'experiment'):
        item = client.post('/api/studio/lab', json={'kind': kind, 'title': kind}).json()
        assert client.put(f"/api/studio/lab/{item['id']}", json={**item, 'title': kind + ' updated'}).status_code == 200
    first = client.post('/api/studio/directions/seed-baseline').json()
    second = client.post('/api/studio/directions/seed-baseline').json()
    assert first['created'] and not second['created']
    d = first['direction']
    assert d['horizon'] == '2027–2032' and len(d['primaryCapabilities']) == 6
    assert len(d['secondaryCapabilities']) == 8 and len(d['supportingCapabilities']) == 8
    assert len(d['principles']) == 7 and len(d['milestones']) == 5 and len(d['successIndicators']) == 8
    with daily_life.db() as conn:
        assert not any(x['direction_id'] == d['id'] for x in directions.direction_review_reminders(conn, date(2027, 1, 1)))
        assert any(x['direction_id'] == d['id'] for x in directions.direction_review_reminders(conn, date(2027, 5, 18)))
        assert any(x['direction_id'] == d['id'] for x in directions.direction_review_reminders(conn, date(2027, 7, 1)))


def test_stale_proposal_and_missing_links(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    d = client.post('/api/studio/directions', json={'title': 'Test', 'vision': 'Before'}).json()['direction']
    base = f"/api/studio/directions/{d['id']}"
    r = client.post(base + '/reviews', json={'proposedRevisions': {'vision': 'Proposed'}}).json()
    assert client.put(base, json={**d, 'vision': 'Other'}).status_code == 200
    assert client.post(base + f"/reviews/{r['reviewId']}/decide", json={'decision': 'approve'}).status_code == 409
    target = client.post('/api/studio/lab', json={'kind': 'experiment', 'title': 'Synthetic'}).json()
    assert client.post(base + '/links', json={'targetType': 'lab_experiment', 'targetId': target['id']}).status_code == 200
    client.delete(f"/api/studio/lab/{target['id']}")
    assert client.get(base).json()['links'][0]['missing']
    before = client.get(base + '/export').json()
    preview = client.post('/api/studio/directions/import/preview', json={'rawJson': '{bad'}).json()
    assert not preview['valid']
    after = client.get(base + '/export').json()
    assert before['direction'] == after['direction']


def test_import_into_new_database_preserves_history(tmp_path, monkeypatch):
    source = client_for(tmp_path / 'source', monkeypatch)
    created = source.post('/api/studio/directions', json={'title': 'Portable', 'vision': 'First'}).json()
    base = f"/api/studio/directions/{created['direction']['id']}"
    review = source.post(base + '/reviews', json={'proposedRevisions': {'vision': 'Second'}}).json()
    assert source.post(base + f"/reviews/{review['reviewId']}/decide", json={'decision': 'approve'}).status_code == 200
    bundle = source.get(base + '/export').json()
    destination = client_for(tmp_path / 'destination', monkeypatch)
    preview = destination.post('/api/studio/directions/import/preview', json={'bundle': bundle}).json()
    assert preview['valid'] and preview['mode'] == 'create'
    imported = destination.post('/api/studio/directions/import/apply', json={'bundle': bundle})
    assert imported.status_code == 200, imported.text
    assert imported.json()['direction']['vision'] == 'Second'
    assert len(imported.json()['revisions']) == 2 and len(imported.json()['reviews']) == 1
    bundle['revisions'][0]['snapshot']['vision'] = 'Conflict'
    assert not destination.post('/api/studio/directions/import/preview', json={'bundle': bundle}).json()['valid']
    assert destination.post('/api/studio/directions/import/apply', json={'bundle': bundle}).status_code == 409


def test_canonical_link_candidates_and_deleted_targets(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    d = client.post('/api/studio/directions', json={'title': 'Linked direction'}).json()['direction']
    base = f"/api/studio/directions/{d['id']}"
    with db.connect(app.DB) as c:
        course_id = c.execute("INSERT INTO course(name) VALUES('Synthetic course')").lastrowid
    import continuous_learning
    with continuous_learning.db() as c:
        path_id = c.execute("INSERT INTO learning_path(title,goal) VALUES('Synthetic path','Study')").lastrowid
    items = [client.post('/api/studio/lab', json={'kind': kind, 'title': f'Synthetic {kind}'}).json() for kind in ('decision', 'experiment')]
    candidates = client.get(base + '/link-candidates').json()
    assert any(x['targetId'] == str(course_id) for x in candidates['courses'])
    assert any(x['targetId'] == str(path_id) for x in candidates['learningPaths'])
    for kind, target in [('course', course_id), ('learning_path', path_id), ('lab_decision', items[0]['id']), ('lab_experiment', items[1]['id'])]:
        response = client.post(base + '/links', json={'targetType': kind, 'targetId': target})
        assert response.status_code == 200, response.text
    assert len(client.get(base).json()['links']) == 4
    with db.connect(app.DB) as c:
        c.execute('DELETE FROM course WHERE id=?', (course_id,))
    with continuous_learning.db() as c:
        c.execute('DELETE FROM learning_path WHERE id=?', (path_id,))
    for item in items:
        client.delete(f"/api/studio/lab/{item['id']}")
    assert all(link['missing'] for link in client.get(base).json()['links'])


def test_milestone_status_is_authoritative():
    assert directions.normalize_milestone({'id': 'm', 'title': 'Test', 'status': 'complete', 'done': False})['status'] == 'complete'
    assert directions.normalize_milestone({'id': 'm', 'title': 'Test', 'done': True})['status'] == 'complete'


def test_imported_unmatched_link_does_not_resolve_to_unrelated_local_id(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    with db.connect(app.DB) as conn:
        cid = conn.execute("INSERT INTO course(name) VALUES('Unrelated local course')").lastrowid
    d = client.post('/api/studio/directions', json={'title': 'Portable'}).json()['direction']
    bundle = client.get(f"/api/studio/directions/{d['id']}/export").json()
    bundle['links'] = [{'targetType': 'course', 'targetId': str(cid), 'targetTitle': 'Different course', 'targetKey': 'different course', 'relationNote': ''}]
    response = client.post('/api/studio/directions/import/apply', json={'bundle': bundle})
    assert response.status_code == 200, response.text
    assert response.json()['links'][0]['missing'] is True


def test_migration_preserves_existing_lab_records(tmp_path, monkeypatch):
    import sqlite3
    import studio_tabs
    db_path = tmp_path / 'daily-life.sqlite'
    with sqlite3.connect(db_path) as conn:
        conn.executescript(daily_life.SCHEMA_SQL)
        conn.executescript(studio_tabs.STUDIO_SCHEMA_SQL)
        for kind in ('direction', 'decision', 'idea', 'experiment'):
            conn.execute("INSERT INTO studio_lab_item(kind,title,created_at,updated_at,milestones) VALUES(?,?,?,?,?)", (kind, kind, '2026-01-01', '2026-01-01', json.dumps([{'id':'old', 'title':'Old milestone','date':'','done':False}])))
    client = client_for(tmp_path, monkeypatch)
    items = client.get('/api/studio/state').json()['labItems']
    assert {i['kind'] for i in items} == {'direction','decision','idea','experiment'}
    for item in items:
        assert item['milestones'][0]['id'] == 'old'
        assert client.put(f"/api/studio/lab/{item['id']}", json={**item, 'title': item['title'] + ' edited'}).status_code == 200
    daily_life.init_db(db_path)
    assert len(client.get('/api/studio/state').json()['labItems']) == 4


def test_import_rejects_conflicting_review_identity_without_mutation(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    d = client.post('/api/studio/directions', json={'title': 'Review identity'}).json()['direction']
    base = f"/api/studio/directions/{d['id']}"
    client.post(base + '/reviews', json={'progress': 'Original'})
    bundle = client.get(base + '/export').json()
    assert client.post('/api/studio/directions/import/preview', json={'bundle': bundle}).json()['valid']
    bundle['reviews'][0]['progress'] = 'Conflicting content'
    preview = client.post('/api/studio/directions/import/preview', json={'bundle': bundle}).json()
    assert not preview['valid'] and 'conflicts' in preview['errors'][0]
    assert client.post('/api/studio/directions/import/apply', json={'bundle': bundle}).status_code == 409
    assert client.get(base).json()['reviews'][0]['progress'] == 'Original'


def test_delete_direction_with_approved_review(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    d = client.post('/api/studio/directions', json={'title': 'To delete'}).json()['direction']
    base = f"/api/studio/directions/{d['id']}"
    review = client.post(base + '/reviews', json={'proposedRevisions': {'vision': 'Change'}}).json()
    assert client.post(base + f"/reviews/{review['reviewId']}/decide", json={'decision':'approve'}).status_code == 200
    assert client.delete(f"/api/studio/lab/{d['id']}").status_code == 200
