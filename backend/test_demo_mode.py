"""Safety checks for workspace detection before default data is initialized."""
import sqlite3

import pytest

import app
import connected_accounts
import demo_mode


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(app, 'DB', tmp_path / 'db' / 'academic.sqlite')
    monkeypatch.setattr(connected_accounts, 'STORE', tmp_path / 'connected')
    for key, value in {
        'PERSONAL_OS_FITNESS_DIR': 'fitness',
        'PERSONAL_OS_FITNESS_GOALS_PATH': 'goals.json',
        'PERSONAL_OS_BOOK_BLOBS_DIR': 'books',
        'PERSONAL_OS_BLOBS_DIR': 'courses',
        'PERSONAL_OS_INVESTING_INBOX_DIR': 'inbox',
    }.items():
        monkeypatch.setenv(key, str(tmp_path / value))
    return tmp_path


def test_mode_round_trip_and_corrupt_marker_fails_closed(isolated):
    assert demo_mode.read_mode() is None
    demo_mode.write_mode('demo', '2026-01-01T00:00:00Z')
    assert demo_mode.read_mode() == {'mode': 'demo', 'demo_loaded_at': '2026-01-01T00:00:00Z'}
    demo_mode.write_mode('empty')
    assert demo_mode.read_mode() == {'mode': 'empty', 'demo_loaded_at': None}
    demo_mode.metadata_path().write_text('broken')
    with pytest.raises(RuntimeError):
        demo_mode.read_mode()


def test_existing_sqlite_row_detected_without_initializing(isolated):
    assert not demo_mode.has_existing_data()
    app.DB.parent.mkdir()
    with sqlite3.connect(app.DB) as c:
        c.execute('CREATE TABLE records(value TEXT)')
    assert not demo_mode.has_existing_data()
    with sqlite3.connect(app.DB) as c:
        c.execute("INSERT INTO records VALUES ('synthetic')")
    assert demo_mode.has_existing_data()


@pytest.mark.parametrize('directory,filename', [
    ('fitness/workouts/2026/01', 'day.json'), ('books', 'book'),
    ('courses', 'blob'), ('inbox', 'event.json'),
])
def test_configured_external_data_detected(isolated, directory, filename):
    target = isolated / directory / filename
    target.parent.mkdir(parents=True)
    target.write_text('synthetic')
    assert demo_mode.has_existing_data()


def test_auto_seed_restart_and_reset(isolated, monkeypatch):
    from fastapi.testclient import TestClient
    monkeypatch.setenv('PERSONAL_OS_AUTO_SEED_DEMO', '1')
    with TestClient(app.app) as client:
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'demo'
        with sqlite3.connect(app.DB) as c:
            assert c.execute("SELECT count(*) FROM course").fetchone()[0] == 2
        assert client.post('/api/system/reset-data', json={'confirm': False}).status_code == 400
        result = client.post('/api/system/reset-data', json={'confirm': True})
        assert result.status_code == 200, result.text
        assert (isolated / 'db' / 'pre-restore-backups').exists()
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'empty'
    with TestClient(app.app) as client:
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'empty'
        with sqlite3.connect(app.DB) as c:
            assert c.execute('SELECT count(*) FROM course').fetchone()[0] == 0
        with sqlite3.connect(app.DB.with_name('continuous-learning.sqlite')) as c:
            assert c.execute('SELECT count(*) FROM learning_path').fetchone()[0] == 0
        result = client.post('/api/system/load-demo-data', json={'confirm': True})
        assert result.status_code == 200, result.text
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'demo'


def test_auto_seed_never_overwrites_external_data(isolated, monkeypatch):
    from fastapi.testclient import TestClient
    monkeypatch.setenv('PERSONAL_OS_AUTO_SEED_DEMO', '1')
    blob = isolated / 'books' / 'user-blob'
    blob.parent.mkdir()
    blob.write_text('private synthetic file')
    with TestClient(app.app) as client:
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'personal'
        assert blob.read_text() == 'private synthetic file'


def test_snapshot_failure_does_not_change_personal_data(isolated, monkeypatch):
    from fastapi.testclient import TestClient
    app.init_db()
    with sqlite3.connect(app.DB) as c:
        c.execute("INSERT INTO course(name) VALUES ('Personal synthetic course')")
    demo_mode.write_mode('personal')
    monkeypatch.setattr(demo_mode.system_backup, 'snapshot', lambda: (_ for _ in ()).throw(OSError('unavailable')))
    client = TestClient(app.app)
    response = client.post('/api/system/reset-data', json={'confirm': True})
    assert response.status_code == 500
    with sqlite3.connect(app.DB) as c:
        assert c.execute("SELECT count(*) FROM course WHERE name='Personal synthetic course'").fetchone()[0] == 1
    assert demo_mode.read_mode()['mode'] == 'personal'


def test_symlinked_database_cannot_be_reset_without_snapshot(isolated, monkeypatch):
    from fastapi.testclient import TestClient
    real_db = isolated / 'outside.sqlite'
    with sqlite3.connect(real_db) as c:
        c.execute('CREATE TABLE records(value TEXT)')
        c.execute("INSERT INTO records VALUES ('private synthetic')")
    app.DB.parent.mkdir()
    app.DB.symlink_to(real_db)
    assert demo_mode.has_existing_data()
    response = TestClient(app.app).post('/api/system/reset-data', json={'confirm': True})
    assert response.status_code == 500
    with sqlite3.connect(real_db) as c:
        assert c.execute('SELECT value FROM records').fetchone()[0] == 'private synthetic'


def test_initialized_but_unused_stores_are_fresh(isolated):
    app.init_db(seed_defaults=False)
    assert not demo_mode.has_existing_data()
    with sqlite3.connect(app.DB.with_name('daily-life.sqlite')) as c:
        c.execute("UPDATE routine SET title='My routine' WHERE domain='fitness'")
    assert demo_mode.has_existing_data()


def test_empty_workspace_becomes_personal_after_user_adds_data(isolated):
    from fastapi.testclient import TestClient
    with TestClient(app.app) as client:
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'empty'
        assert client.post('/api/courses', json={'name': 'My synthetic course'}).status_code == 200
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'personal'
    with TestClient(app.app) as client:
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'personal'


def test_demo_rejects_workout_target_inside_token_root(isolated, monkeypatch):
    from fastapi.testclient import TestClient
    import datetime
    import fitness
    token_dir = isolated / 'fitness' / 'workouts'
    monkeypatch.setenv('PERSONAL_OS_GARMIN_TOKEN_DIR', str(token_dir))
    target = fitness.path_for(isolated / 'fitness', datetime.date.today())
    target.parent.mkdir(parents=True)
    target.write_text('private synthetic token')
    app.init_db(seed_defaults=False)
    response = TestClient(app.app).post('/api/system/load-demo-data', json={'confirm': True})
    assert response.status_code == 500
    assert target.read_text() == 'private synthetic token'


def test_showcase_records_are_fictional_and_relative_to_today(isolated, monkeypatch):
    from datetime import date, timedelta
    from fastapi.testclient import TestClient
    import fitness
    monkeypatch.setenv('PERSONAL_OS_AUTO_SEED_DEMO', '1')
    with TestClient(app.app):
        with sqlite3.connect(app.DB) as c:
            assert c.execute("SELECT count(*) FROM course WHERE status='completed'").fetchone()[0] == 1
            assert c.execute('SELECT count(*) FROM module').fetchone()[0] == 2
            assert c.execute('SELECT count(*) FROM question WHERE is_original=0').fetchone()[0] == 10
            assert c.execute("SELECT count(*) FROM investing_instruments WHERE universe_group='demo'").fetchone()[0] == 3
            assert c.execute('SELECT count(*) FROM investing_regime_snapshots').fetchone()[0] == 1
            assert c.execute('SELECT count(*) FROM investing_decisions').fetchone()[0] == 2
            assert c.execute('SELECT count(*) FROM investing_holdings').fetchone()[0] == 3
        with sqlite3.connect(app.DB.with_name('continuous-learning.sqlite')) as c:
            assert c.execute('SELECT count(*) FROM dependency').fetchone()[0] == 2
        with sqlite3.connect(app.DB.with_name('daily-life.sqlite')) as c:
            for table, expected in [('studio_book', 2), ('studio_highlight', 4), ('resource_item', 6), ('studio_person', 4), ('studio_interaction', 4), ('admin_activity', 3), ('garmin_daily_recovery', 14), ('meditation', 5), ('weekly_reviews', 2), ('synthesis_history', 2)]:
                assert c.execute(f'SELECT count(*) FROM {table}').fetchone()[0] == expected
            assert c.execute('SELECT min(day),max(day) FROM garmin_daily_recovery').fetchone() == ((date.today()-timedelta(days=13)).isoformat(), date.today().isoformat())
            assert c.execute(
                'SELECT count(*) FROM garmin_daily_recovery WHERE sleep_deep_sec IS NOT NULL AND sleep_rem_sec IS NOT NULL AND sleep_light_sec IS NOT NULL AND sleep_awake_sec IS NOT NULL AND body_battery_high IS NOT NULL AND body_battery_low IS NOT NULL AND body_battery_charged IS NOT NULL AND body_battery_drained IS NOT NULL AND hrv_overnight_ms IS NOT NULL'
            ).fetchone()[0] == 14
            assert c.execute("SELECT count(*) FROM studio_lab_item WHERE kind='decision'").fetchone()[0] == 2
        days, errors = fitness.read_days(fitness.data_root())
        assert not errors
        assert len(days) == 14
        assert all(len(record.workouts[0].zone_seconds) == 5 for record in days.values())


def test_reset_snapshot_contains_user_data_and_uploaded_files(isolated):
    from fastapi.testclient import TestClient
    app.init_db(seed_defaults=False)
    demo_mode.write_mode('personal')
    with sqlite3.connect(app.DB) as c:
        c.execute("INSERT INTO course(name) VALUES('Synthetic personal course')")
    blob = isolated / 'books' / 'user-book'
    blob.parent.mkdir()
    blob.write_text('Synthetic book bytes')
    response = TestClient(app.app).post('/api/system/reset-data', json={'confirm': True})
    assert response.status_code == 200, response.text
    snapshot = __import__('pathlib').Path(response.json()['safety_snapshot_dir'])
    assert (snapshot / 'books' / 'user-book').read_text() == 'Synthetic book bytes'
    assert not blob.exists()
    with sqlite3.connect(snapshot / 'databases' / 'academic.sqlite') as c:
        assert c.execute('SELECT name FROM course').fetchall() == [('Synthetic personal course',)]
    with sqlite3.connect(app.DB) as c:
        assert c.execute('SELECT count(*) FROM course').fetchone()[0] == 0


def test_auto_seed_rechecks_for_records_created_during_initialization(isolated, monkeypatch):
    from fastapi.testclient import TestClient
    monkeypatch.setenv('PERSONAL_OS_AUTO_SEED_DEMO', '1')
    original = app.init_db
    def initialize_and_write(*, seed_defaults=True):
        original(seed_defaults=seed_defaults)
        with sqlite3.connect(app.DB) as c:
            c.execute("INSERT INTO course(name) VALUES ('Concurrent synthetic course')")
    monkeypatch.setattr(app, 'init_db', initialize_and_write)
    with TestClient(app.app) as client:
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'personal'
        with sqlite3.connect(app.DB) as c:
            assert c.execute('SELECT name FROM course').fetchall() == [('Concurrent synthetic course',)]


def test_reset_preserves_unrelated_database_in_workspace_directory(isolated):
    from fastapi.testclient import TestClient
    app.init_db(seed_defaults=False)
    other = app.DB.parent / 'unrelated.sqlite'
    with sqlite3.connect(other) as c:
        c.execute('CREATE TABLE notes(value TEXT)')
        c.execute("INSERT INTO notes VALUES ('Unrelated synthetic data')")
    response = TestClient(app.app).post('/api/system/reset-data', json={'confirm': True})
    assert response.status_code == 200, response.text
    assert TestClient(app.app).get('/api/system/workspace-mode').json()['mode'] == 'empty'
    with sqlite3.connect(other) as c:
        assert c.execute('SELECT value FROM notes').fetchone()[0] == 'Unrelated synthetic data'


def test_backup_restore_marks_workspace_personal(isolated, monkeypatch):
    from fastapi.testclient import TestClient
    monkeypatch.setenv('PERSONAL_OS_AUTO_SEED_DEMO', '1')
    with TestClient(app.app) as client:
        archive = client.post('/api/system/backup/export', json={'passphrase': 'synthetic password'}).content
        assert client.post('/api/system/reset-data', json={'confirm': True}).status_code == 200
        result = client.post('/api/system/backup/restore', files={'file': ('fixture.posbackup', archive)}, data={'passphrase': 'synthetic password', 'confirm': 'true'})
        assert result.status_code == 200, result.text
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'personal'


def test_token_excluded_sqlite_in_configured_root_blocks_auto_seed(isolated, monkeypatch):
    from fastapi.testclient import TestClient
    monkeypatch.setenv('PERSONAL_OS_AUTO_SEED_DEMO', '1')
    token_dir = isolated / 'books'
    token_dir.mkdir()
    monkeypatch.setenv('PERSONAL_OS_GARMIN_TOKEN_DIR', str(token_dir))
    secret_db = token_dir / 'existing.sqlite'
    with sqlite3.connect(secret_db) as c:
        c.execute('CREATE TABLE records(value TEXT)')
        c.execute("INSERT INTO records VALUES ('synthetic private record')")
    with TestClient(app.app) as client:
        assert client.get('/api/system/workspace-mode').json()['mode'] == 'personal'
    with sqlite3.connect(secret_db) as c:
        assert c.execute('SELECT value FROM records').fetchone()[0] == 'synthetic private record'
