"""Workspace mode and cautious discovery of existing local data.

A missing or unreadable store must never be interpreted as permission to replace it.
"""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import tempfile
from pathlib import Path
from typing import Literal

import system_backup

Mode = Literal['demo', 'personal', 'empty']


def metadata_path() -> Path:
    return system_backup.roots()['databases'] / 'workspace-mode.json'


def read_mode() -> dict | None:
    path = metadata_path()
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        if not isinstance(data, dict) or data.get('mode') not in ('demo', 'personal', 'empty'):
            raise ValueError('Invalid workspace mode')
        return data
    except (OSError, ValueError, TypeError) as exc:
        # A damaged marker must not turn an existing workspace into a new one.
        raise RuntimeError('Cannot read workspace mode; refusing automatic initialization') from exc


def write_mode(mode: Mode, loaded_at: str | None = None) -> None:
    path = metadata_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {'mode': mode, 'demo_loaded_at': loaded_at if mode == 'demo' else None}
    fd, name = tempfile.mkstemp(prefix='.workspace-mode-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as output:
            json.dump(payload, output)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def _managed_databases() -> set[Path]:
    import app
    import connected_accounts
    import continuous_learning
    import daily_life
    return {app.DB.resolve(), daily_life.database().resolve(), continuous_learning.database().resolve(), (connected_accounts.STORE / 'snapshots.sqlite').resolve()}


def has_existing_data(*, ignore_marker: bool = False) -> bool:
    """Conservatively identify data before initialization creates default rows.

    Snapshot discovery covers SQLite files, configured blob roots, fitness JSON,
    goals, and investing inbox. Any discovered non-database file is treated as
    personal. Existing databases are read-only and any row is treated as data.
    Errors propagate, preventing an automatic overwrite.
    """
    roots = system_backup.roots()
    # Backup discovery intentionally ignores symlinks and unknown files in the
    # database directory. Those must never make first boot appear safe to seed.
    for root in (roots['databases'], roots['fitness'], roots['books'], roots['attachments'], roots['connected'], roots['other'], roots['goals']):
        if root.is_symlink():
            return True
    entries = system_backup.files()
    backed_up_databases = {path.resolve() for _, category, path in entries if category == 'database'}
    # Inspect configured content roots independently of backup exclusions: a
    # token-root overlap or an unknown file format must not permit auto-seeding.
    content_roots = (roots['fitness'] / 'workouts', roots['books'], roots['attachments'], roots['connected'], roots['other'])
    for root in content_roots:
        if root.is_symlink():
            return True
        if root.exists():
            if not root.is_dir():
                return True
            for directory, subdirs, names in os.walk(root, followlinks=False, onerror=system_backup._walk_error):
                parent = Path(directory)
                if any((parent / name).is_symlink() for name in subdirs + names):
                    return True
                for name in names:
                    path = parent / name
                    if name == '.gitkeep' or (ignore_marker and path == metadata_path()):
                        continue
                    # Only skip databases actually discovered for inspection below.
                    with path.open('rb') as stream:
                        if stream.read(16) == b'SQLite format 3\x00' and path.resolve() in backed_up_databases:
                            continue
                    return True
    if roots['goals'].exists():
        return True
    database_root = roots['databases']
    if database_root.exists():
        for directory, subdirs, names in os.walk(database_root, followlinks=False, onerror=system_backup._walk_error):
            parent = Path(directory)
            subdirs[:] = [name for name in subdirs if name not in ('pre-restore-backups', 'garmin-tokens')]
            if any((parent / name).is_symlink() for name in subdirs + names):
                return True
            for name in names:
                path = parent / name
                if name.endswith(('-wal', '-shm', '-journal')) or name in ('.gitkeep', '.system-backup-status.json') or (ignore_marker and path == metadata_path()) or (os.environ.get('PERSONAL_OS_CALENDAR_FIXTURE') and path.resolve() == Path(os.environ['PERSONAL_OS_CALENDAR_FIXTURE']).resolve()):
                    continue
                with path.open('rb') as stream:
                    if stream.read(16) != b'SQLite format 3\x00':
                        return True
    for _name, category, path in entries:
        if ignore_marker and (path == metadata_path() or (category == 'database' and path.resolve() not in _managed_databases())):
            continue
        if category != 'database':
            return True
        with sqlite3.connect(f'{path.resolve().as_uri()}?mode=ro', uri=True) as conn:
            tables = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()
            for (table,) in tables:
                quoted = '"' + table.replace('"', '""') + '"'
                if not conn.execute(f'SELECT 1 FROM {quoted} LIMIT 1').fetchone():
                    continue
                if table == 'calendar_cache':
                    continue
                if path.name == 'daily-life.sqlite' and table == 'day_snapshot':
                    continue
                if path.name == 'daily-life.sqlite' and table == 'daily_item':
                    changed = conn.execute("""SELECT 1 FROM daily_item d LEFT JOIN routine r ON r.id=d.routine_id
                        WHERE r.id IS NULL OR d.title!=r.title OR d.domain IS NOT r.domain
                           OR d.position!=r.position OR d.status!='pending' LIMIT 1""").fetchone()
                    if not changed:
                        continue
                if path.name == 'daily-life.sqlite' and table == 'setup':
                    known = {'defaults-v1', 'fitness-default-v1', 'studio-tabs-v1-migrated', 'resources-defaults-v1'}
                    if all(row[0] in known for row in conn.execute('SELECT key FROM setup')):
                        continue
                if path.name == 'daily-life.sqlite' and table == 'routine':
                    import daily_life
                    expected = [(title, domain, pos, '0123456', 1) for pos, (domain, title) in enumerate(daily_life.DEFAULTS)]
                    actual = conn.execute('SELECT title,domain,position,weekdays,enabled FROM routine ORDER BY position').fetchall()
                    if actual == expected:
                        continue
                if path.name == 'daily-life.sqlite' and table == 'resource_category':
                    import resources
                    actual = conn.execute('SELECT name,color,sort_order FROM resource_category ORDER BY sort_order').fetchall()
                    if actual == resources.DEFAULT_CATEGORIES:
                        continue
                if path.name == 'daily-life.sqlite' and table == 'garmin_sync_state':
                    actual = conn.execute('SELECT id,connected,display_name,last_sync_at,last_sync_status,last_sync_error,auto_sync_enabled FROM garmin_sync_state').fetchall()
                    if actual == [(1, 0, None, None, None, None, 0)]:
                        continue
                return True
    return False


# Mutations are serialized with each other. As with system restore, users should
# pause other application edits; the stores do not share a transaction boundary.
import threading
from datetime import date, datetime, timedelta, timezone
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, StrictBool

router = APIRouter(prefix='/api/system', tags=['workspace'])
_LOCK = threading.RLock()


class ReplaceRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    confirm: StrictBool
    create_safety_snapshot: StrictBool = True


def _require_confirmation(payload: ReplaceRequest) -> None:
    if not payload.confirm:
        raise HTTPException(400, 'Confirmation is required')
    if not payload.create_safety_snapshot:
        raise HTTPException(400, 'A safety snapshot is required')


def _clear(entries: list[tuple[str, str, Path]]) -> None:
    """Delete only files that the snapshot helper actually inventoried."""
    for _, category, path in entries:
        if category != 'database':
            continue
        with sqlite3.connect(path, timeout=10) as c:
            # Investing's append-only triggers permit deletion during restores.
            c.create_function('investing_restore', 0, lambda: 1)
            c.execute('PRAGMA foreign_keys=OFF')
            c.execute('BEGIN IMMEDIATE')
            names = c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()
            for (name,) in names:
                quoted = '"' + name.replace('"', '""') + '"'
                c.execute(f'DELETE FROM {quoted}')
    for _, category, path in entries:
        if category != 'database' and path != metadata_path():
            path.unlink()


def _check_demo_targets(entries: list[tuple[str, str, Path]]) -> None:
    import fitness
    roots = system_backup.roots()
    token_root = Path(os.environ.get('PERSONAL_OS_GARMIN_TOKEN_DIR', roots['databases'] / 'garmin-tokens')).resolve()
    covered = {path.resolve() for _, category, path in entries if category == 'fitness'}
    workouts = roots['fitness'] / 'workouts'
    if roots['fitness'].is_symlink() or workouts.is_symlink():
        raise ValueError('Invalid fitness storage')
    for offset in range(14):
        target = fitness.path_for(roots['fitness'], date.today() - timedelta(days=offset))
        resolved = target.resolve()
        if resolved == token_root or token_root in resolved.parents:
            raise ValueError('Demo workouts overlap Garmin token storage')
        if target.exists() and resolved not in covered:
            raise ValueError('Existing workout is not included in the snapshot')
        current = target.parent
        while current != workouts and current != current.parent:
            if current.is_symlink():
                raise ValueError('Invalid workout storage')
            current = current.parent


def _digest(path: Path) -> bytes:
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.digest()


def _check_storage_boundaries() -> None:
    roots = system_backup.roots()
    token_root = Path(os.environ.get('PERSONAL_OS_GARMIN_TOKEN_DIR', roots['databases'] / 'garmin-tokens')).resolve()
    for root in (roots['fitness'] / 'workouts', roots['books'], roots['attachments'], roots['other'], roots['goals']):
        resolved = root.resolve()
        if resolved == token_root or token_root in resolved.parents:
            raise ValueError('Managed data overlaps Garmin token storage')



def _replace(seed_demo: bool) -> dict:
    import app
    import demo_seed
    with _LOCK:
        try:
            _check_storage_boundaries()
            entries = system_backup.files()
            if seed_demo:
                _check_demo_targets(entries)
            db_paths = {path.resolve() for _, category, path in entries if category == 'database'}
            if app.DB.exists() and app.DB.resolve() not in db_paths:
                raise ValueError('Academic database is not included in the snapshot')
            paths = [path.resolve() for _, _, path in entries if path != metadata_path()]
            if len(set(paths)) != len(paths):
                raise ValueError('Configured storage roots overlap')
            snapshot = system_backup.snapshot()
            if system_backup.files() != entries:
                raise ValueError('Storage changed during snapshot')
            for name, category, path in entries:
                saved = snapshot / name
                if not saved.is_file():
                    raise ValueError('Snapshot is incomplete')
                if category != 'database' and _digest(path) != _digest(saved):
                    raise ValueError('A file changed during snapshot')
        except Exception as exc:
            raise HTTPException(500, 'Could not create a safety snapshot; no data was changed') from exc
        # The backup inventories other SQLite files too, but reset only owns
        # the application's configured databases, not unrelated local files.
        managed = _managed_databases()
        owned_entries = [(name, category, path) for name, category, path in entries if category != 'database' or path.resolve() in managed]
        # A crash or failed seed must never cause a later automatic overwrite.
        write_mode('personal')
        try:
            _clear(owned_entries)
            app.init_db(seed_defaults=False)
            if seed_demo:
                demo_seed.seed(app.DB)
                write_mode('demo', datetime.now(timezone.utc).isoformat())
            else:
                write_mode('empty')
        except Exception as exc:
            raise HTTPException(500, f'Workspace replacement was interrupted; safety snapshot: {snapshot}') from exc
        return {'ok': True, 'mode': 'demo' if seed_demo else 'empty', 'safety_snapshot_dir': str(snapshot)}


@router.get('/workspace-mode')
def workspace_mode():
    state = read_mode()
    if state is None:
        state = {'mode': 'personal' if has_existing_data() else 'empty', 'demo_loaded_at': None}
    elif state['mode'] == 'empty' and has_existing_data(ignore_marker=True):
        write_mode('personal')
        state = {'mode': 'personal', 'demo_loaded_at': None}
    return {**state, 'is_demo_seeded': state['mode'] == 'demo'}


@router.post('/reset-data')
def reset_data(payload: ReplaceRequest):
    _require_confirmation(payload)
    return _replace(False)


@router.post('/load-demo-data')
def load_demo_data(payload: ReplaceRequest):
    _require_confirmation(payload)
    return _replace(True)
