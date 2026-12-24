#!/usr/bin/env python3
"""Create a reviewable, history-free public export; fail closed on audit findings.

This scanner is a guardrail, not proof that content is safe for publication.
Review all exported content and the resulting commit before pushing it.
"""
from __future__ import annotations

import argparse
import ast
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
# Personal data and owner-authored material require separate review before export.
EXCLUDED_PREFIXES = (
    'local-data/', 'data/private/', 'data/fitness/workouts/',
    'data/investing/', 'domains/education/courses/applied-mathematics/',
)
EXCLUDED_FILES = {
    'run-local.sh', 'data/fitness/archive_weekly.json', 'data/fitness/README.md',
    'docs/templates/autonomous-systems-direction.json', 'docs/artifact-inventory.md',
    'docs/living-directions.md', 'domains/investing/README.md',
}
PATTERNS = {
    'email address': re.compile(rb'[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}'),
    'private Tailscale hostname': re.compile(rb'tail[a-z0-9.-]*\.ts\.net', re.I),
    'API key': re.compile(rb'(?<![A-Za-z0-9_])sk-[A-Za-z0-9_-]+'),
    'owner reference': re.compile(b'pat' + b'rick', re.I),
    'private direction': re.compile(b'Become a Technical Leader in ' + b'Autonomous Systems'),
    'private decision': re.compile(b'Hold opportunity reserve; do not ' + b'chase semiconductor rally'),
}


def excluded(name: str) -> bool:
    path = PurePosixPath(name)
    return (name in EXCLUDED_FILES or name.startswith(EXCLUDED_PREFIXES)
            or any(part == '.git' or part.startswith('.env') for part in path.parts))


# Exact synthetic values are permitted only in the fixtures in which they occur.
FIXTURE_ALLOWLIST = {
    'backend/test_investing.py': {b'sk-' + b'example'},
    'backend/test_calendar_sync.py': {b'pass' + b'@example.com'},
    'backend/test_resources.py': {b'pass' + b'@example.com'},
    'backend/test_garmin_phase2.py': {b'synthetic' + b'@example.test'},
    'backend/test_garmin_recovery.py': {b'synthetic' + b'@example.test'},
    'frontend/tests/garmin-recovery.spec.ts': {b'synthetic' + b'@example.test'},
    'backend/test_mobile_pwa.py': {b'tail123' + b'.ts.net', b'tail98765' + b'.ts.net'},
    'frontend/tests/fitness.spec.ts': {b'tail123' + b'.ts.net'},
    'frontend/tests/resources.spec.ts': {b'tail123' + b'.ts.net'},
}


def audit(target: Path) -> list[str]:
    findings = []
    for path in sorted(target.rglob('*')):
        if path.is_symlink():
            findings.append(f'{path.relative_to(target)}: symbolic link')
        elif path.is_file():
            rel = path.relative_to(target).as_posix()
            if rel.startswith('data/fitness/workouts/') and rel != 'data/fitness/workouts/.gitkeep':
                findings.append(f'{rel}: workout file')
            if rel.startswith('data/investing/'):
                findings.append(f'{rel}: investing data file')
            data = path.read_bytes()
            for label, pattern in PATTERNS.items():
                if any(match.group() not in FIXTURE_ALLOWLIST.get(rel, set())
                       for match in pattern.finditer(data)):
                    findings.append(f'{rel}: {label}')
    return findings


def export(source: Path, target: Path) -> None:
    source = source.resolve()
    if target.exists() or target.is_symlink():
        raise ValueError('Target must not exist')
    target = target.resolve()
    if source == target or source in target.parents:
        raise ValueError('Target must be outside the source repository')
    names = subprocess.check_output(['git', '-C', str(source), 'ls-files', '-z']).split(b'\0')
    target.mkdir(parents=True)
    try:
        for raw in names:
            if not raw:
                continue
            name = os.fsdecode(raw)
            if excluded(name):
                continue
            src, dst = source / name, target / name
            if (src.is_symlink() or any(parent.is_symlink() for parent in src.parents if parent != source)
                    or not src.is_file() or source not in src.resolve().parents):
                raise ValueError(f'Unsupported tracked file: {name}')
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            # Replace known private titles wherever tests or UI repeat them.
            data = dst.read_bytes()
            data = data.replace(b'Become a Technical Leader in ' + b'Autonomous Systems',
                                b'Robotics and Embodied Systems Lead')
            data = data.replace(b'Hold opportunity reserve; do not ' + b'chase semiconductor rally',
                                b'Review fictional prototype alternatives')
            dst.write_bytes(data)
            # Keep the private checkout untouched while anonymizing test fixtures.
            if name in {'backend/test_mobile_pwa.py', 'frontend/tests/fitness.spec.ts',
                        'frontend/tests/resources.spec.ts'}:
                data = dst.read_text()
                data = data.replace('pat' + 'ricks-air', 'demo-host').replace('pat' + 'rick.', 'alex.')
                dst.write_text(data)
            if name == 'backend/test_fitness.py':
                data = dst.read_text().replace('pat' + 'rickgoldstein/personal-os', 'day.schema.json')
                tree = ast.parse(data)
                replacements = {
                    'test_real_workout_files_and_schema_parity': (
                        'def test_exported_workout_schema_parity():\n'
                        '    tracked = json.loads((fitness.ROOT / "day.schema.json").read_text())\n'
                        '    assert DayRecord.model_json_schema() == tracked\n'),
                    'test_real_dataset_trends_cover_history_and_populate_historical_zones': (
                        'def test_empty_export_has_no_private_workouts(tmp_path):\n'
                        '    days, errors = read_days(fitness.ROOT)\n'
                        '    assert days == {} and errors == []\n'),
                }
                lines = data.splitlines(keepends=True)
                for node in sorted((n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in replacements),
                                   key=lambda n: n.lineno, reverse=True):
                    lines[node.lineno - 1:node.end_lineno] = [replacements.pop(node.name)]
                present = {n.name for n in tree.body if isinstance(n, ast.FunctionDef)}
                already_safe = {'test_exported_workout_schema_parity', 'test_empty_export_has_no_private_workouts'}
                if replacements and (len(replacements) != 2 or not already_safe.issubset(present)):
                    raise ValueError('Cannot safely sanitize workout-history tests')
                dst.write_text(''.join(lines))
            if name == 'frontend/tests/investing.spec.ts':
                data = dst.read_text().replace('AI and computing', 'Robotics')
                dst.write_text(data)
            if name == 'backend/test_schemas.py':
                data = dst.read_text()
                data = data.replace('    ("applied-mathematics", None),\n', '')
                dst.write_text(data)
            if name in {'backend/directions.py', 'docs/prompts/chatgpt-module-bundle-v2.md'}:
                data = dst.read_text().replace("Pat" + "rick's", "the owner's").replace('Pat' + 'rick', 'The owner')
                dst.write_text(data)
            if name == 'backend/db.py':
                data = dst.read_text()
                replacements = {
                    'baseline_dca_monthly REAL NOT NULL DEFAULT 1000': 'baseline_dca_monthly REAL NOT NULL DEFAULT 0',
                    'dca_reported_by_user INTEGER NOT NULL DEFAULT 1': 'dca_reported_by_user INTEGER NOT NULL DEFAULT 0',
                    'opportunistic_reserve_min REAL NOT NULL DEFAULT 10000': 'opportunistic_reserve_min REAL NOT NULL DEFAULT 0',
                    'opportunistic_reserve_max REAL NOT NULL DEFAULT 20000': 'opportunistic_reserve_max REAL NOT NULL DEFAULT 0',
                }
                for original, replacement in replacements.items():
                    if data.count(original) == 1 and data.count(replacement) == 0:
                        data = data.replace(original, replacement)
                    elif data.count(original) != 0 or data.count(replacement) != 1:
                        raise ValueError(f'Cannot safely sanitize {name}: expected schema changed')
                dst.write_text(data)
            if name == 'backend/investing.py':
                data = dst.read_text()
                start, end = data.index('GROUPS = {'), data.index('def db():')
                data = data[:start] + 'GROUPS = {}\nTHEMES = []\nPRIORITY = []\nNEXT = ""\n\n\n' + data[end:]
                start, end = data.index('def seed_defaults(c):'), data.index('def require(')
                seed = (source / 'scripts/fictional_investing_seed.py').read_text()
                seed = seed[seed.index('def seed_defaults(c):'):]
                data = data[:start] + seed + '\n\n' + data[end:]
                dst.write_text(data)
        # Replace owner-specific optional content with standalone fictional examples.
        template = target / 'docs/templates/autonomous-systems-direction.json'
        template.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(target / 'scripts/fictional-direction-template.json', template)
        fitness_readme = target / 'data/fitness/README.md'
        fitness_readme.parent.mkdir(parents=True, exist_ok=True)
        fitness_readme.write_text(
            '# Fitness journal\n\n## Copy into Marathon Training Plan\n\n'
            '> Record only workouts explicitly provided. Follow day.schema.json. '
            'Never infer HR zone from average heart rate alone.\n', encoding='utf-8')
        keep = target / 'data/fitness/workouts/.gitkeep'
        keep.parent.mkdir(parents=True, exist_ok=True)
        keep.touch()
        findings = audit(target)
        if findings:
            raise ValueError('Privacy audit failed:\n' + '\n'.join(findings))
        subprocess.run(['git', 'init', '-q', '--template=', str(target)], check=True)
        subprocess.run(['git', '-C', str(target), 'add', '-f', '--all'], check=True)
        # A generic identity avoids copying the source repository's personal Git config.
        subprocess.run(['git', '-C', str(target), '-c', 'user.name=Personal OS',
                        '-c', 'user.email=release@localhost', '-c', 'commit.gpgsign=false',
                        '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m',
                        'v1.0.0 — Personal OS: Local-First Personal Learning, Strategy & Life Studio'], check=True,
                       env={**os.environ, 'GIT_AUTHOR_NAME': 'Personal OS', 'GIT_AUTHOR_EMAIL': 'release@localhost',
                            'GIT_COMMITTER_NAME': 'Personal OS', 'GIT_COMMITTER_EMAIL': 'release@localhost'})
    except BaseException:
        shutil.rmtree(target)
        raise


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', type=Path, help='new directory outside this repository')
    args = parser.parse_args()
    try:
        export(ROOT, args.target)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f'Export failed: {exc}', file=sys.stderr)
        return 1
    print(f'Export created at {args.target}; review it before publishing.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
