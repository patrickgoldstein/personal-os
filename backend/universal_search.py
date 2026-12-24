"""Read-only, best-effort search over the local stores."""
from __future__ import annotations

import json
import sqlite3
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

import continuous_learning
import daily_life
import fitness

META = {
    'course': ('Courses', 'Learn', 'courses'), 'module': ('Modules', 'Learn', 'courses'),
    'learning': ('Continuous Learning', 'Learn', 'learning'),
    'book': ('Books', 'Library', 'books'), 'spark': ('Sparks & Highlights', 'Library', 'sparks'),
    'resource': ('Resources', 'Library', 'resources'), 'person': ('People', 'Life', 'people'),
    'life_admin': ('Life Admin', 'Life', 'life_admin'), 'lab': ('Lab', 'Strategy', 'lab'),
    'investing': ('Investing', 'Strategy', 'investing'), 'workout': ('Workouts', 'Life', 'fitness'),
}


def _rows(path: Path, sql: str) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    try:
        with sqlite3.connect(f'{path.resolve().as_uri()}?mode=ro', uri=True, timeout=0.05) as conn:
            conn.row_factory = sqlite3.Row
            return [dict(row) for row in conn.execute(sql)]
    except (sqlite3.Error, OSError):
        return []


def _milestone_titles(raw: Any) -> str:
    if not raw:
        return ''
    if isinstance(raw, list):
        items = raw
    elif isinstance(raw, str):
        text = raw.strip()
        if not text:
            return ''
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            return '' if text.startswith(('[', '{')) else text
        if not isinstance(parsed, list):
            return ''
        items = parsed
    else:
        return ''
    titles: list[str] = []
    for item in items:
        if isinstance(item, dict):
            title = str(item.get('title') or '').strip()
            if title:
                titles.append(title)
        elif isinstance(item, str) and item.strip():
            titles.append(item.strip())
    return ' · '.join(titles)


def search(query: str, limit: int, types: str | None, academic_path: Path, per_group_limit: int = 5) -> dict[str, Any]:
    started = time.perf_counter()
    query = ' '.join(query.split())
    needle = query.casefold()
    allowed = set(types.split(',')) if types is not None else set(META) | {'action'}
    allowed = {value.strip().lower() for value in allowed}
    scored: dict[str, list[tuple[int, dict[str, Any]]]] = defaultdict(list)

    def add(kind: str, ident: Any, title: Any, subtitle: str = '', secondary: Any = '', body: Any = '', target: dict | None = None, updated: Any = '') -> None:
        if kind not in allowed:
            return
        title, secondary, body = str(title or ''), str(secondary or ''), str(body or '')
        if not title:
            return
        if not needle:
            score, excerpt = 1, ''
        elif title.casefold().startswith(needle):
            score, excerpt = 4, body
        elif needle in title.casefold():
            score, excerpt = 3, body
        elif needle in secondary.casefold():
            score, excerpt = 2, secondary
        elif needle in body.casefold():
            score, excerpt = 1, body
        elif all(token in f'{title} {secondary} {body}'.casefold() for token in needle.split()):
            score, excerpt = 1, body or secondary
        else:
            return
        excerpt = ' '.join(excerpt.split())
        pos = excerpt.casefold().find(needle) if needle else -1
        if pos > 70:
            excerpt = '…' + excerpt[pos - 70:]
        label, pillar, tab = META[kind]
        item = {'id': ident, 'type': kind, 'title': title, 'subtitle': subtitle or '',
                'snippet': excerpt[:180], 'pillar': pillar, 'tab': tab,
                'target': target or {'kind': kind, 'id': ident}, 'updated_at': updated or ''}
        scored[kind].append((score, item))

    academic = Path(academic_path)
    for row in _rows(academic, 'SELECT * FROM course'):
        add('course', row['id'], row['name'])
    for row in _rows(academic, 'SELECT m.*, c.name course_name FROM module m JOIN course c ON c.id=m.course_id'):
        add('module', row['id'], row['name'], row['course_name'], target={'kind': 'module', 'id': row['id'], 'course_id': row['course_id']})
    for row in _rows(academic, 'SELECT n.*, c.name course_name FROM concept_node n JOIN course c ON c.id=n.course_id'):
        add('module', row['id'], row['title'], row['course_name'], body=row.get('description'), target={'kind': 'concept', 'id': row['id'], 'course_id': row['course_id'], 'module_id': row['module_id']})
    for row in _rows(continuous_learning.database(), 'SELECT * FROM learning_path'):
        add('learning', row['id'], row['title'], 'Learning path', body=row.get('goal'), target={'kind': 'learning_path', 'id': row['id']})
    learning_notes: dict[int, list[str]] = defaultdict(list)
    for row in _rows(continuous_learning.database(), 'SELECT task_id, text FROM task_note'):
        learning_notes[row['task_id']].append(row['text'])
    for row in _rows(continuous_learning.database(), 'SELECT t.*, p.title path_title FROM task t JOIN learning_path p ON p.id=t.path_id'):
        body = ' '.join([*(str(row.get(k) or '') for k in ('url', 'notes', 'resume')), *learning_notes[row['id']]])
        add('learning', row['id'], row['title'], row['path_title'], row.get('kind'), body, {'kind': 'learning_task', 'id': row['id'], 'path_id': row['path_id']})

    local = daily_life.database()
    for row in _rows(local, 'SELECT * FROM studio_book'):
        add('book', row['id'], row['title'], row.get('author', ''), ' '.join(str(row.get(k) or '') for k in ('author', 'themes')), ' '.join(str(row.get(k) or '') for k in ('thesis', 'takeaways')), updated=row.get('updated_at'))
    for row in _rows(local, 'SELECT h.*, b.title linked_title FROM studio_highlight h LEFT JOIN studio_book b ON b.id=h.book_id'):
        target = {'kind': 'spark', 'id': row['id'], 'book_id': row.get('book_id'), 'locator_type': row.get('locator_type'), 'locator_value': row.get('locator_value')}
        subtitle = ' · '.join(str(x) for x in (row.get('book_title') or row.get('linked_title'), row.get('locator_label') or row.get('page')) if x)
        add('spark', row['id'], row['quote'], subtitle, ' '.join(str(row.get(k) or '') for k in ('theme', 'book_title', 'linked_title', 'locator_label')), row.get('note'), target, row.get('updated_at'))
    for row in _rows(local, 'SELECT r.*, c.name category_name FROM resource_item r LEFT JOIN resource_category c ON c.id=r.category_id'):
        add('resource', row['id'], row['title'], row.get('category_name') or '', ' '.join(str(row.get(k) or '') for k in ('author', 'tags_json', 'category_name')), ' '.join(str(row.get(k) or '') for k in ('url', 'note', 'snapshot_text')), updated=row.get('updated_at'))
    interactions: dict[int, list[str]] = defaultdict(list)
    for row in _rows(local, 'SELECT person_id, summary FROM studio_interaction ORDER BY date DESC, id DESC'):
        interactions[row['person_id']].append(row['summary'])
    for row in _rows(local, 'SELECT * FROM studio_person'):
        secondary = ' '.join(str(row.get(k) or '') for k in ('role', 'company', 'circle', 'facts'))
        body = ' '.join([str(row.get('ask_about_next') or ''), *interactions[row['id']][:20]])
        add('person', row['id'], row['name'], row.get('company') or '', secondary, body, updated=row.get('updated_at'))
    activities: dict[int, list[str]] = defaultdict(list)
    for row in _rows(local, 'SELECT event, note FROM admin_activity'):
        activities[row['event']].append(row['note'])
    for row in _rows(local, 'SELECT * FROM admin_item'):
        add('life_admin', row['id'], row['title'], row['kind'], row['kind'], ' '.join([row.get('fields') or '', *activities[row['id']]]))
    for row in _rows(local, 'SELECT * FROM studio_lab_item'):
        parts = [
            str(row.get(k) or '')
            for k in ('summary', 'vision', 'strategic_thesis')
        ]
        milestone_text = _milestone_titles(row.get('milestones'))
        if milestone_text:
            parts.append(milestone_text)
        parts.extend(str(row.get(k) or '') for k in ('notes', 'next_step', 'review_notes'))
        body = ' '.join(p for p in parts if p)
        add('lab', row['id'], row['title'], row.get('kind') or '', row.get('domain'), body, updated=row.get('updated_at'))
    for row in _rows(academic, 'SELECT symbol id, symbol || \' · \' || name title, thesis detail FROM investing_instruments'):
        add('investing', row['id'], row['title'], 'Watchlist', row['id'], row['detail'], {'kind': 'investing', 'id': row['id'], 'section': 'Watchlist'})
    for row in _rows(academic, 'SELECT slug id, name title, hypothesis detail FROM investing_themes'):
        add('investing', row['id'], row['title'], 'Research', '', row['detail'], {'kind': 'investing', 'id': row['id'], 'section': 'Research'})
    for row in _rows(academic, 'SELECT id, title, summary detail FROM investing_decisions'):
        add('investing', row['id'], row['title'], 'Decisions', '', row['detail'], {'kind': 'investing', 'id': row['id'], 'section': 'Decisions'})
    if 'workout' in allowed:
        try:
            for row in fitness.search_workout_rows():
                add('workout', row['id'], row['title'], f"{row['date']} · {row['sport']}", ' '.join(str(row.get(k) or '') for k in ('sport', 'category', 'strength_focus', 'date', 'exercise_names')), row.get('notes'), {'kind': 'workout', 'id': row['id'], 'week': row['week'], 'date': row['date']})
        except (OSError, ValueError):
            pass
    if not needle and 'action' in allowed:
        actions = [('weekly-review', 'Start Weekly Review'), ('backup', 'Encrypted Backup & Restore'), ('toggle-theme', 'Toggle Dark / Light Mode'), ('capture-spark', 'Quick Capture Spark'), ('add-task', 'Add Life Admin Task')]
        for ident, title in actions:
            scored['action'].append((5, {'id': ident, 'type': 'action', 'title': title, 'subtitle': '', 'snippet': '', 'pillar': 'Today', 'tab': 'today', 'target': {'kind': 'action', 'id': ident}, 'updated_at': ''}))
    for entries in scored.values():
        if needle:
            entries.sort(key=lambda pair: (-pair[0], pair[1]['title'].casefold(), str(pair[1]['id'])))
        else:
            entries.sort(key=lambda pair: pair[1]['updated_at'], reverse=True)
        del entries[per_group_limit:]
    ordered = sorted(scored, key=lambda kind: (-scored[kind][0][0], kind))
    groups, remaining = [], max(1, min(limit, 100))
    for kind in ordered:
        items = [item for _, item in scored[kind][:remaining]]
        if items:
            groups.append({'type': kind, 'label': 'Quick Actions' if kind == 'action' else META[kind][0], 'items': items})
            remaining -= len(items)
        if remaining <= 0:
            break
    return {'query': query, 'took_ms': round((time.perf_counter() - started) * 1000, 2), 'groups': groups}
