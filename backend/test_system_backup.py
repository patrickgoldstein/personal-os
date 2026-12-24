import io
import json
import sqlite3
import zipfile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import app
import connected_accounts
import daily_life
import system_backup as backup


@pytest.fixture
def environment(tmp_path, monkeypatch):
    monkeypatch.setattr(app, 'DB', tmp_path / 'local' / 'academic.sqlite')
    monkeypatch.setattr(connected_accounts, 'STORE', tmp_path / 'connected')
    monkeypatch.setenv('PERSONAL_OS_INVESTING_INBOX_DIR', str(tmp_path / 'inbox'))
    monkeypatch.setenv('PERSONAL_OS_FITNESS_DIR', str(tmp_path / 'fitness'))
    monkeypatch.setenv('PERSONAL_OS_FITNESS_GOALS_PATH', str(tmp_path / 'goals.json'))
    monkeypatch.setenv('PERSONAL_OS_BOOK_BLOBS_DIR', str(tmp_path / 'books'))
    monkeypatch.setenv('PERSONAL_OS_BLOBS_DIR', str(tmp_path / 'course'))
    app.DB.parent.mkdir()
    with sqlite3.connect(app.DB) as c:
        c.execute('create table sample (value text)')
        c.execute("insert into sample values ('original')")
    (app.DB.parent / 'nested').mkdir()
    with sqlite3.connect(app.DB.parent / 'nested' / 'extra.sqlite') as c:
        c.execute('create table extra (value text)')
        c.execute("insert into extra values ('nested original')")
    (tmp_path / 'connected').mkdir(mode=0o700)
    with sqlite3.connect(tmp_path / 'connected' / 'snapshots.sqlite') as c:
        c.execute('create table demo (value text)')
        c.execute("insert into demo values ('demo original')")
    for directory, name, content in [('fitness', 'workout.json', b'{"workout": 1}'), ('books', 'book', b'book content'), ('course', 'asset', b'course content')]:
        path = tmp_path / directory
        path.mkdir()
        (path / name).write_bytes(content)
    (tmp_path / 'inbox').mkdir()
    (tmp_path / 'inbox' / 'event.json').write_text('{"synthetic": true}')
    (tmp_path / 'goals.json').write_text('{"goal": 1}')
    api = FastAPI()
    api.include_router(backup.router)
    return TestClient(api), tmp_path


def upload(client, endpoint, archive, password='correct horse', **fields):
    return client.post('/api/system/backup/' + endpoint, files={'file': ('backup.posbackup', archive)}, data={'passphrase': password, **fields})


def test_garmin_recovery_database_is_backed_up_but_tokens_are_excluded(environment, monkeypatch, tmp_path):
    _, root = environment
    daily_life.init_db()
    with daily_life.db() as c:
        c.execute("INSERT INTO garmin_daily_recovery(day,sleep_seconds,synced_at) VALUES('2026-01-01',27000,'2026-01-02T00:00:00Z')")
    daily_life.init_db()
    with daily_life.db() as c:
        assert c.execute('SELECT count(*) FROM garmin_daily_recovery').fetchone()[0] == 1
        assert c.execute('SELECT connected,auto_sync_enabled FROM garmin_sync_state WHERE id=1').fetchone()[:] == (0, 0)
    tokens = root / 'books' / 'custom-token-dir'
    tokens.mkdir()
    monkeypatch.setenv('PERSONAL_OS_GARMIN_TOKEN_DIR', str(tokens))
    (tokens / 'oauth.json').write_text('{"token":"synthetic-secret"}')
    default_tokens = app.DB.parent / 'garmin-tokens'
    default_tokens.mkdir()
    # A SQLite header must not make a token file eligible for database discovery.
    with sqlite3.connect(default_tokens / 'session.sqlite') as c:
        c.execute('CREATE TABLE secrets(value TEXT)')
        c.execute("INSERT INTO secrets VALUES('synthetic-secret')")
    archive = backup.make_archive(True, True)
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        assert all('token' not in name for name in z.namelist())
        assert b'synthetic-secret' not in b''.join(z.read(name) for name in z.namelist())
        restored = tmp_path / 'recovery-copy.sqlite'
        restored.write_bytes(z.read('databases/daily-life.sqlite'))
    with sqlite3.connect(restored) as c:
        assert c.execute('SELECT day,sleep_seconds FROM garmin_daily_recovery').fetchall() == [('2026-01-01', 27000)]


def test_garmin_token_exclusion_covers_separately_configured_roots(environment, monkeypatch):
    _, root = environment
    monkeypatch.setenv('PERSONAL_OS_GARMIN_TOKEN_DIR', str(root / 'connected'))
    monkeypatch.setenv('PERSONAL_OS_FITNESS_GOALS_PATH', str(root / 'connected' / 'snapshots.sqlite'))
    names = [name for name, _, _ in backup.files()]
    assert 'databases/investing-demo/snapshots.sqlite' not in names
    assert 'goals/fitness-goals.json' not in names


def test_round_trip_and_safety_snapshot(environment):
    client, root = environment
    result = client.post('/api/system/backup/export', json={'passphrase': 'correct horse'})
    assert result.status_code == 200
    archive = result.content
    assert archive.startswith(b'POSBKP01')
    preview = upload(client, 'preview', archive)
    assert preview.status_code == 200
    assert preview.json()['counts'] == {'databases': 3, 'fitness_files': 2, 'book_files': 1, 'attachments': 1, 'total_files': 8, 'total_bytes': preview.json()['counts']['total_bytes']}
    with sqlite3.connect(app.DB) as c:
        c.execute("update sample set value = 'changed'")
    with sqlite3.connect(app.DB.parent / 'nested' / 'extra.sqlite') as c:
        c.execute("update extra set value = 'changed'")
    with sqlite3.connect(root / 'connected' / 'snapshots.sqlite') as c:
        c.execute("update demo set value = 'changed'")
    (root / 'fitness' / 'workout.json').write_text('changed')
    (root / 'fitness' / 'new-workout.json').write_text('new')
    (root / 'books' / 'book').write_text('changed')
    (root / 'inbox' / 'event.json').write_text('changed')
    (root / 'course' / 'asset').write_text('changed')
    result = upload(client, 'restore', archive, confirm='true')
    assert result.status_code == 200, result.text
    with sqlite3.connect(app.DB) as c:
        assert c.execute('select value from sample').fetchone()[0] == 'original'
    assert (root / 'fitness' / 'workout.json').read_text() == '{"workout": 1}'
    assert not (root / 'fitness' / 'new-workout.json').exists()
    with sqlite3.connect(app.DB.parent / 'nested' / 'extra.sqlite') as c:
        assert c.execute('select value from extra').fetchone()[0] == 'nested original'
    with sqlite3.connect(root / 'connected' / 'snapshots.sqlite') as c:
        assert c.execute('select value from demo').fetchone()[0] == 'demo original'
    assert (root / 'inbox' / 'event.json').read_text() == '{"synthetic": true}'
    assert (root / 'books' / 'book').read_bytes() == b'book content'
    assert (root / 'course' / 'asset').read_bytes() == b'course content'
    snapshot = __import__('pathlib').Path(result.json()['safety_snapshot_dir'])
    assert (snapshot / 'fitness' / 'workout.json').read_text() == 'changed'
    assert (snapshot / 'fitness' / 'new-workout.json').read_text() == 'new'
    with sqlite3.connect(snapshot / 'databases' / 'academic.sqlite') as c:
        assert c.execute('select value from sample').fetchone()[0] == 'changed'


def test_invalid_archive_does_not_mutate(environment):
    client, root = environment
    archive = client.post('/api/system/backup/export', json={'passphrase': 'correct horse'}).content
    for data, password in [(archive, 'wrong password'), (archive[:-1] + bytes([archive[-1] ^ 1]), 'correct horse')]:
        response = upload(client, 'restore', data, password, confirm='true')
        assert response.status_code == 400
        assert response.json()['detail'] == backup.ERROR
    assert (root / 'fitness' / 'workout.json').read_text() == '{"workout": 1}'
    assert not (app.DB.parent / 'pre-restore-backups').exists()


def test_invalid_checksum_and_traversal(environment):
    client, _ = environment
    payload = backup.make_archive(True, True)
    with zipfile.ZipFile(io.BytesIO(payload)) as z:
        contents = {name: z.read(name) for name in z.namelist()}
    manifest = json.loads(contents['manifest.json'])
    for traversal in (False, True):
        modified = dict(contents)
        current = json.loads(json.dumps(manifest))
        if traversal:
            entry = current['entries'][0]
            modified['../evil'] = modified.pop(entry['archive_path'])
            entry['archive_path'] = '../evil'
        else:
            current['entries'][0]['sha256'] = '0' * 64
        modified['manifest.json'] = json.dumps(current).encode()
        out = io.BytesIO()
        with zipfile.ZipFile(out, 'w') as z:
            for name, data in modified.items(): z.writestr(name, data)
        response = upload(client, 'restore', backup.encrypt(out.getvalue(), 'correct horse'), confirm='true')
        assert response.status_code == 400
    assert not (app.DB.parent / 'pre-restore-backups').exists()


def test_lightweight_backup_and_short_password(environment):
    client, _ = environment
    assert client.post('/api/system/backup/export', json={'passphrase': 'short'}).status_code == 422
    archive = client.post('/api/system/backup/export', json={'passphrase': 'correct horse', 'include_book_blobs': False, 'include_blobs': False}).content
    result = upload(client, 'preview', archive).json()
    assert result['counts']['book_files'] == result['counts']['attachments'] == 0
    assert result['warnings']


def test_export_includes_uncheckpointed_wal(environment):
    client, _ = environment
    connection = sqlite3.connect(app.DB)
    try:
        connection.execute('pragma journal_mode=wal')
        connection.execute('pragma wal_autocheckpoint=0')
        connection.execute("insert into sample values ('in wal')")
        connection.commit()
        assert app.DB.with_name(app.DB.name + '-wal').stat().st_size > 0
        archive = client.post('/api/system/backup/export', json={'passphrase': 'correct horse'}).content
        _, data = backup.validate(archive, 'correct horse')
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as directory:
            copy = Path(directory) / 'copy.sqlite'
            copy.write_bytes(data['databases/academic.sqlite'])
            with sqlite3.connect(copy) as restored:
                assert restored.execute("select count(*) from sample where value='in wal'").fetchone()[0] == 1
    finally:
        connection.close()


def test_weekly_review_round_trip_and_safety_snapshot(environment):
    client, _ = environment
    app.init_db()
    review_client = TestClient(app.app)
    week = '2026-12-14'
    created = review_client.put(f'/api/weekly-review/{week}', json={
        'status': 'completed',
        'wins': 'Synthetic weekly win',
        'lessons': 'Synthetic lesson',
        'adjustments': 'Synthetic adjustment',
        'top_priorities': [{'id': 'p1', 'text': 'Synthetic next step', 'pillar': 'Learn'}],
    })
    assert created.status_code == 200, created.text
    original = created.json()
    assert original['snapshot'] is not None
    export = client.post('/api/system/backup/export', json={'passphrase': 'correct horse'})
    assert export.status_code == 200
    preview = upload(client, 'preview', export.content)
    assert preview.status_code == 200
    assert any(entry['archive_path'] == 'databases/daily-life.sqlite' for entry in preview.json()['manifest']['entries'])

    life_db = app.DB.with_name('daily-life.sqlite')
    with sqlite3.connect(life_db) as connection:
        connection.execute("UPDATE weekly_reviews SET wins = 'Changed after backup' WHERE week_start = ?", (week,))
    result = upload(client, 'restore', export.content, confirm='true')
    assert result.status_code == 200, result.text
    assert review_client.get('/api/weekly-review/history').json() == [original]
    from pathlib import Path
    safety_database = Path(result.json()['safety_snapshot_dir']) / 'databases' / 'daily-life.sqlite'
    with sqlite3.connect(safety_database) as connection:
        assert connection.execute('SELECT wins FROM weekly_reviews WHERE week_start = ?', (week,)).fetchone() == ('Changed after backup',)
