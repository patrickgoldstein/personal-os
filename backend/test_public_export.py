"""Tests of the history-free public export's privacy boundary."""
import importlib.util
from pathlib import Path
import subprocess

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'export_public_release.py'
spec = importlib.util.spec_from_file_location('export_public_release', SCRIPT)
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)


def repository(path):
    path.mkdir()
    subprocess.run(['git', 'init', '-q', '--template=', str(path)], check=True)
    return path


def tracked(root, name, content):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    subprocess.run(['git', '-C', str(root), 'add', '-f', name], check=True)


def test_export_excludes_private_data_and_has_single_new_commit(tmp_path):
    root = repository(tmp_path / 'source')
    tracked(root, 'app.py', 'print("hello")\n')
    tracked(root, 'scripts/fictional-direction-template.json', '{}')
    tracked(root, 'data/fitness/workouts/2026/01/day.json', 'private workout')
    tracked(root, 'data/fitness/archive_weekly.json', 'private summary')
    tracked(root, 'data/investing/inbox/holding.json', 'private holding')
    tracked(root, '.env.example', 'secret')
    dest = tmp_path / 'public'
    exporter.export(root, dest)
    assert (dest / 'app.py').is_file()
    assert list((dest / 'data/fitness/workouts').iterdir()) == [dest / 'data/fitness/workouts/.gitkeep']
    assert not (dest / 'data/investing').exists()
    assert not (dest / 'data/fitness/archive_weekly.json').exists()
    assert not (dest / '.env.example').exists()
    assert subprocess.check_output(['git', '-C', str(dest), 'rev-list', '--count', 'HEAD'], text=True).strip() == '1'


@pytest.mark.parametrize('content', [
    'person' + '@example.com',
    'tail' + 'abc.ts.net',
    'sk-' + 'a' * 20,
    'sk-' + 'x',
    'pat' + 'rickgoldstein',
])
def test_audit_fails_closed_and_removes_export(tmp_path, content):
    root = repository(tmp_path / 'source')
    tracked(root, 'scripts/fictional-direction-template.json', '{}')
    tracked(root, 'source.txt', content)
    dest = tmp_path / 'public'
    with pytest.raises(ValueError, match='Privacy audit failed'):
        exporter.export(root, dest)
    assert not dest.exists()


def test_existing_target_is_never_modified(tmp_path):
    root = repository(tmp_path / 'source')
    dest = tmp_path / 'public'
    dest.mkdir()
    marker = dest / 'keep'
    marker.write_text('keep')
    with pytest.raises(ValueError, match='must not exist'):
        exporter.export(root, dest)
    assert marker.read_text() == 'keep'


def test_dangling_target_symlink_is_never_followed(tmp_path):
    root = repository(tmp_path / 'source')
    target = tmp_path / 'public'
    destination = tmp_path / 'other'
    target.symlink_to(destination, target_is_directory=True)
    with pytest.raises(ValueError, match='must not exist'):
        exporter.export(root, target)
    assert target.is_symlink()
    assert not destination.exists()


def test_allowlist_is_limited_to_exact_fixture_and_value(tmp_path):
    target = tmp_path / 'public'
    fixture = target / 'backend/test_calendar_sync.py'
    fixture.parent.mkdir(parents=True)
    fixture.write_text('pass' + '@example.com')
    assert exporter.audit(target) == []
    fixture.write_text('other' + '@example.com')
    assert exporter.audit(target)
    fixture.unlink()
    other = target / 'application.py'
    other.write_text('pass' + '@example.com')
    assert exporter.audit(target)


def test_repository_export_removes_known_private_seeds(tmp_path):
    source = Path(__file__).resolve().parents[1]
    target = tmp_path / 'public'
    exporter.export(source, target)
    assert not (target / 'data/fitness/archive_weekly.json').exists()
    assert 'Robotics and Embodied Systems Lead' in (target / 'docs/templates/autonomous-systems-direction.json').read_text()
    assert not (target / 'data/investing').exists()
    contents = (target / 'backend/investing.py').read_text()
    assert 'Hold opportunity reserve; do not ' + 'chase semiconductor rally' not in contents
    assert 'original_' + 'watchlist' not in contents
    assert exporter.audit(target) == []
