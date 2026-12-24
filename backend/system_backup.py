"""Encrypted, portable backups of the local Personal OS data stores."""
import base64
from contextlib import closing
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import sqlite3
import stat
import struct
import tempfile
from datetime import datetime, timezone
import zipfile

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse

import book_files
import connected_accounts
import db
import fitness
import investing

router = APIRouter(prefix='/api/system/backup', tags=['system backup'])
MAGIC = b'POSBKP01'
ITERATIONS = 310_000
ERROR = 'Invalid passphrase or corrupted backup archive'


def now():
    return datetime.now(timezone.utc).isoformat()


def roots():
    import app
    database = Path(app.DB)
    return {'databases': database.parent, 'fitness': fitness.data_root(),
            'books': book_files.book_blobs_dir(database), 'attachments': db.blobs_dir(database),
            'goals': fitness.goals_path(), 'connected': connected_accounts.STORE,
            'other': Path(os.environ.get('PERSONAL_OS_INVESTING_INBOX_DIR', investing.ROOT / 'data/investing/inbox'))}


def _walk_error(error):
    raise error


def files(include_book_blobs=True, include_blobs=True):
    r = roots()
    result = []
    token_root = Path(os.environ.get('PERSONAL_OS_GARMIN_TOKEN_DIR', r['databases'] / 'garmin-tokens')).resolve()

    def is_token_path(path):
        resolved = path.resolve()
        return resolved == token_root or token_root in resolved.parents or 'garmin-tokens' in path.parts

    if r['databases'].exists():
        excluded = {'.git', '.venv', 'node_modules', '__pycache__', 'pre-restore-backups', '.cache', 'cache', 'tmp', 'temp'}
        excluded_roots = {r[key].resolve() for key in ('fitness', 'books', 'attachments', 'other')}
        connected_path = (r['connected'] / 'snapshots.sqlite').resolve()
        for directory, subdirs, filenames in os.walk(r['databases'], followlinks=False, onerror=_walk_error):
            parent = Path(directory)
            subdirs[:] = sorted(name for name in subdirs if name not in excluded and not (parent / name).is_symlink() and (parent / name).resolve() not in excluded_roots and not is_token_path(parent / name))
            for name in sorted(filenames):
                p = parent / name
                if is_token_path(p) or p.is_symlink() or name.endswith(('-wal', '-shm', '-journal')) or name.startswith('.tmp-'):
                    continue
                with p.open('rb') as f:
                    is_db = f.read(16) == b'SQLite format 3\x00'
                if is_db and p.resolve() != connected_path:
                    archive_name = f"databases/{p.relative_to(r['databases']).as_posix()}"
                    if archive_name == 'databases/investing-demo/snapshots.sqlite':
                        raise ValueError('Conflicting connected accounts database path')
                    result.append((archive_name, 'database', p))
    connected = r['connected'] / 'snapshots.sqlite'
    if r['connected'].is_symlink() or connected.is_symlink():
        raise ValueError('Connected accounts storage is a symlink')
    if connected.is_file() and not is_token_path(connected):
        result.append(('databases/investing-demo/snapshots.sqlite', 'database', connected))
    for key, category, enabled in [('fitness', 'fitness', True), ('books', 'books', include_book_blobs), ('attachments', 'attachments', include_blobs), ('other', 'other', True)]:
        root = r[key]
        if not enabled or not root.exists():
            continue
        if root.is_symlink():
            raise ValueError('Storage root is a symlink')
        for p in sorted(root.rglob('*')):
            relative = p.relative_to(root)
            if is_token_path(p):
                continue
            if any(part in {'.git', '.venv', 'node_modules', '__pycache__', 'pre-restore-backups', '.cache', 'cache', 'tmp', 'temp'} for part in relative.parts) or p.name.startswith('.tmp-'):
                continue
            if p.is_symlink():
                raise ValueError('Storage contains a symlink')
            if p.is_file() and (key not in ('fitness', 'other') or p.suffix.lower() == '.json'):
                result.append((f'{key}/{p.relative_to(root).as_posix()}', category, p))
    if r['goals'].exists() and not is_token_path(r['goals']):
        if r['goals'].is_symlink() or not r['goals'].is_file():
            raise ValueError('Invalid fitness goals file')
        result.append(('goals/fitness-goals.json', 'fitness', r['goals']))
    return result


def counts(entries):
    return {'databases': sum(e['category'] == 'database' for e in entries),
            'fitness_files': sum(e['category'] == 'fitness' for e in entries),
            'book_files': sum(e['category'] == 'books' for e in entries),
            'attachments': sum(e['category'] == 'attachments' for e in entries),
            'total_files': len(entries), 'total_bytes': sum(e['size_bytes'] for e in entries)}


def sqlite_copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(f'{source.resolve().as_uri()}?mode=ro', uri=True)) as src, closing(sqlite3.connect(target)) as dst:
        src.backup(dst)


def metadata_path():
    return roots()['databases'] / '.system-backup-status.json'


def read_metadata():
    try:
        return json.loads(metadata_path().read_text())
    except (OSError, ValueError):
        return {}


def update_metadata(key):
    path = metadata_path()
    data = read_metadata()
    data[key] = now()
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as f:
        tmp = f.name
        json.dump(data, f)
    os.replace(tmp, path)


def make_archive(include_book_blobs, include_blobs):
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp)
        entries = []
        for name, category, source in files(include_book_blobs, include_blobs):
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            if category == 'database':
                sqlite_copy(source, dest)
            else:
                shutil.copyfile(source, dest)
            raw = dest.read_bytes()
            entries.append({'archive_path': name, 'category': category, 'size_bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()})
        manifest = {'schema_version': 1, 'format': 'personal-os-full-backup', 'created_at': now(),
                    'include_book_blobs': include_book_blobs, 'include_blobs': include_blobs,
                    'entries': entries, 'counts': counts(entries)}
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('manifest.json', json.dumps(manifest))
            for entry in entries:
                archive.write(stage / entry['archive_path'], entry['archive_path'])
        return output.getvalue()


def encrypt(payload, password):
    salt, nonce = os.urandom(16), os.urandom(12)
    header = json.dumps({'kdf': 'PBKDF2HMAC-SHA256', 'iterations': ITERATIONS,
                         'salt_b64': base64.b64encode(salt).decode(), 'nonce_b64': base64.b64encode(nonce).decode(), 'cipher': 'AES-256-GCM'}, separators=(',', ':')).encode()
    prefix = MAGIC + struct.pack('>I', len(header)) + header
    key = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITERATIONS).derive(password.encode())
    return prefix + AESGCM(key).encrypt(nonce, payload, prefix)


def validate(raw, password):
    try:
        if raw[:8] != MAGIC or len(raw) < 12:
            raise ValueError()
        length = struct.unpack('>I', raw[8:12])[0]
        if not 1 <= length <= 4096:
            raise ValueError()
        prefix = raw[:12 + length]
        header = json.loads(raw[12:12 + length])
        if header['kdf'] != 'PBKDF2HMAC-SHA256' or header['iterations'] != ITERATIONS or header['cipher'] != 'AES-256-GCM':
            raise ValueError()
        salt = base64.b64decode(header['salt_b64'], validate=True)
        nonce = base64.b64decode(header['nonce_b64'], validate=True)
        if len(salt) != 16 or len(nonce) != 12:
            raise ValueError()
        key = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITERATIONS).derive(password.encode())
        payload = AESGCM(key).decrypt(nonce, raw[12 + length:], prefix)
        with zipfile.ZipFile(io.BytesIO(payload)) as z:
            infos = z.infolist()
            names = [i.filename for i in infos]
            if len(names) != len(set(names)) or 'manifest.json' not in names:
                raise ValueError()
            for info in infos:
                path = PurePosixPath(info.filename)
                if path.is_absolute() or path.as_posix() != info.filename or any(part in ('..', '.') for part in path.parts) or '\\' in info.filename or stat.S_ISLNK(info.external_attr >> 16) or info.is_dir():
                    raise ValueError()
            manifest = json.loads(z.read('manifest.json'))
            if manifest['schema_version'] != 1 or manifest['format'] != 'personal-os-full-backup' or type(manifest['include_book_blobs']) is not bool or type(manifest['include_blobs']) is not bool:
                raise ValueError()
            created_at = datetime.fromisoformat(manifest['created_at'].replace('Z', '+00:00'))
            if created_at.utcoffset() != timezone.utc.utcoffset(created_at):
                raise ValueError()
            entries = manifest['entries']
            if not isinstance(entries, list) or not isinstance(manifest['counts'], dict) or any(type(value) is not int or value < 0 for value in manifest['counts'].values()):
                raise ValueError()
            expected = {'databases': 'database', 'fitness': 'fitness', 'goals': 'fitness', 'books': 'books', 'attachments': 'attachments', 'other': 'other'}
            data = {}
            for entry in entries:
                name = entry['archive_path']
                path = PurePosixPath(name)
                if len(path.parts) < 2 or path.parts[0] not in expected or entry['category'] != expected[path.parts[0]] or name in data or name not in names:
                    raise ValueError()
                if (path.parts[0] == 'books' and not manifest['include_book_blobs']) or (path.parts[0] == 'attachments' and not manifest['include_blobs']):
                    raise ValueError()
                if path.parts[0] == 'goals' and len(path.parts) != 2:
                    raise ValueError()
                if path.parts[0] == 'goals' and path.name != 'fitness-goals.json':
                    raise ValueError()
                blob = z.read(name)
                if type(entry['size_bytes']) is not int or len(blob) != entry['size_bytes'] or hashlib.sha256(blob).hexdigest() != entry['sha256']:
                    raise ValueError()
                if path.parts[0] == 'databases':
                    with tempfile.TemporaryDirectory() as verify_dir:
                        verify_path = Path(verify_dir) / 'verify.sqlite'
                        verify_path.write_bytes(blob)
                        with sqlite3.connect(f'{verify_path.as_uri()}?mode=ro', uri=True) as connection:
                            if connection.execute('PRAGMA integrity_check').fetchone() != ('ok',):
                                raise ValueError()
                data[name] = blob
            if set(names) != set(data) | {'manifest.json'} or manifest['counts'] != counts(entries):
                raise ValueError()
            return manifest, data
    except Exception:
        raise HTTPException(400, ERROR) from None


def snapshot():
    root = roots()['databases'] / 'pre-restore-backups'
    root.mkdir(parents=True, exist_ok=True)
    path = Path(tempfile.mkdtemp(prefix='pre-restore-' + datetime.now().strftime('%Y%m%d-%H%M%S') + '-', dir=root))
    for name, category, source in files():
        target = path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        if category == 'database':
            sqlite_copy(source, target)
        else:
            shutil.copyfile(source, target)
    return path


def destination(name):
    parts = PurePosixPath(name).parts
    r = roots()
    if parts[0] == 'goals':
        return r['goals']
    if name == 'databases/investing-demo/snapshots.sqlite':
        if r['connected'].is_symlink() or (r['connected'] / 'snapshots.sqlite').is_symlink():
            raise ValueError('Storage contains a symlink')
        return r['connected'] / 'snapshots.sqlite'
    root = r[parts[0]]
    if root.is_symlink():
        raise ValueError('Storage root is a symlink')
    target = root.joinpath(*parts[1:])
    for parent in (target, *target.parents):
        if parent == root.parent:
            break
        if parent.is_symlink():
            raise ValueError('Storage contains a symlink')
    return target


@router.get('/status')
def status():
    entries = [{'category': cat, 'size_bytes': p.stat().st_size} for _, cat, p in files()]
    return {**counts(entries), **{'last_backup_at': None, 'last_restore_at': None}, **read_metadata()}


@router.post('/export')
def export(body: dict):
    password = body.get('passphrase')
    if not isinstance(password, str) or len(password) < 8:
        raise HTTPException(422, 'Provide a passphrase of at least eight characters')
    include_books = body.get('include_book_blobs', True)
    include_blobs = body.get('include_blobs', True)
    if type(include_books) is not bool or type(include_blobs) is not bool:
        raise HTTPException(422, 'Blob options must be boolean')
    result = encrypt(make_archive(include_books, include_blobs), password)
    update_metadata('last_backup_at')
    return StreamingResponse(io.BytesIO(result), media_type='application/octet-stream', headers={'Content-Disposition': f'attachment; filename="personal-os-backup-{datetime.now(timezone.utc):%Y-%m-%d}.posbackup"'})


@router.post('/preview')
async def preview(file: UploadFile = File(...), passphrase: str = Form(...)):
    manifest, _ = validate(await file.read(), passphrase)
    warnings = []
    if not manifest['include_book_blobs'] or not manifest['include_blobs']:
        warnings.append('Some file blobs were excluded from this backup.')
    return {'valid': True, 'manifest': manifest, 'counts': manifest['counts'], 'warnings': warnings}


@router.post('/restore')
async def restore(file: UploadFile = File(...), passphrase: str = Form(...), confirm: str = Form(...)):
    if confirm != 'true':
        raise HTTPException(422, 'Explicit confirmation is required')
    manifest, data = validate(await file.read(), passphrase)
    # Check every destination before taking the safety snapshot or changing data.
    targets = {name: destination(name) for name in data}
    existing = files(manifest['include_book_blobs'], manifest['include_blobs'])
    # Removing unrepresented SQLite databases while other connections are active
    # is unsafe. Refuse instead of silently retaining a different database state.
    extra_databases = [name for name, category, _ in existing if category == 'database' and name not in data]
    if extra_databases:
        raise HTTPException(409, 'Current databases are absent from this backup; resolve them before restoring')
    snap = snapshot()
    try:
        with tempfile.TemporaryDirectory() as tmp:
            for name, raw in data.items():
                target = targets[name]
                target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                if name == 'databases/investing-demo/snapshots.sqlite' and not target.exists():
                    fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                    os.close(fd)
                if name.startswith('databases/'):
                    staged = Path(tmp) / name
                    staged.parent.mkdir(parents=True, exist_ok=True)
                    staged.write_bytes(raw)
                    # SQLite backup cooperates with live connections and WAL.
                    sqlite_copy(staged, target)
                else:
                    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as f:
                        temp_name = f.name
                        f.write(raw)
                    os.replace(temp_name, target)
            for name, category, old_path in existing:
                if category != 'database' and name not in data:
                    old_path.unlink()
            # Backup archives do not carry a trustworthy workspace-mode marker.
            # Treat restored data as personal until explicitly replaced.
            import demo_mode
            demo_mode.write_mode('personal')
    except (OSError, sqlite3.Error):
        raise HTTPException(500, f'Restore failed after changes may have been made. Safety snapshot: {snap}') from None
    update_metadata('last_restore_at')
    return {'ok': True, 'restored_counts': manifest['counts'], 'safety_snapshot_dir': str(snap)}
