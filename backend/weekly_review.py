"""Local weekly reflection storage and cross-pillar pulse."""
from __future__ import annotations

import json
import sqlite3
from datetime import date, datetime, timedelta, timezone
from typing import Literal
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, model_validator

import daily_life
import fitness
import studio_tabs

router = APIRouter(prefix="/api/weekly-review")
SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS weekly_reviews (
 id TEXT PRIMARY KEY, week_start TEXT NOT NULL UNIQUE, week_end TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('draft','completed')),
 wins TEXT NOT NULL, lessons TEXT NOT NULL, adjustments TEXT NOT NULL,
 top_priorities_json TEXT NOT NULL, snapshot_json TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT
);
"""


class Priority(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    text: str = Field(min_length=1, max_length=500)
    pillar: Literal['Learn', 'Library', 'Strategy', 'Life', 'General'] = 'General'
    done: bool = False


class ReviewInput(BaseModel):
    status: Literal['draft', 'completed'] = 'draft'
    wins: str = Field(default='', max_length=20000)
    lessons: str = Field(default='', max_length=20000)
    adjustments: str = Field(default='', max_length=20000)
    top_priorities: list[Priority] = Field(default_factory=list, max_length=3)

    @model_validator(mode='after')
    def unique_priorities(self):
        if len({p.id for p in self.top_priorities}) != len(self.top_priorities):
            raise ValueError('Priority IDs must be unique')
        return self


def monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def serialize(row: sqlite3.Row) -> dict:
    result = dict(row)
    result['top_priorities'] = json.loads(result.pop('top_priorities_json'))
    raw = result.pop('snapshot_json')
    result['snapshot'] = json.loads(raw) if raw else None
    return result


def _local_day(raw: str, zone: ZoneInfo) -> date | None:
    try:
        value = datetime.fromisoformat(raw.replace('Z', '+00:00'))
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(zone).date()
    except (ValueError, AttributeError):
        return None


def pulse(start: date, today: date, zone: ZoneInfo | None = None) -> dict:
    zone = zone or daily_life.resolve_zone()
    end = start + timedelta(days=6)
    days, _ = fitness.read_days(fitness.data_root())
    records = [days[start + timedelta(days=i)] for i in range(7) if start + timedelta(days=i) in days]
    workouts = [w for record in records for w in record.workouts]
    f = fitness.summarize(days, start)
    with daily_life.db() as c:
        import garmin_recovery
        recovery = garmin_recovery.weekly_summary(c, start.isoformat(), end.isoformat())
        meditation = c.execute('SELECT count(*), coalesce(sum(seconds),0) FROM meditation WHERE day BETWEEN ? AND ?', (start.isoformat(), end.isoformat())).fetchone()
        books = [dict(r) for r in c.execute("SELECT b.id,b.title,coalesce(s.current_page,b.current_page) AS current_page,coalesce(nullif(s.total_pages,0),b.total_pages) AS total_pages,s.progress_pct FROM studio_book b LEFT JOIN book_reading_state s ON s.book_id=b.id WHERE b.status='reading' ORDER BY b.title")]
        inbox = c.execute("SELECT count(*) FROM resource_item WHERE status='inbox'").fetchone()[0]
        sparks = sum(1 for r in c.execute('SELECT created_at FROM studio_highlight') if (day := _local_day(r[0], zone)) is not None and start <= day <= end)
        followups, birthdays = [], []
        for p in c.execute('SELECT id,name,cadence_days,last_contacted,birthday FROM studio_person'):
            try:
                overdue = bool(p['cadence_days']) and (not p['last_contacted'] or (today - date.fromisoformat(p['last_contacted'])).days >= p['cadence_days'])
            except ValueError:
                overdue = False
            if overdue:
                followups.append({'id': p['id'], 'name': p['name']})
            mmdd = studio_tabs._extract_mmdd(p['birthday'] or '')
            if mmdd:
                for offset in range(15):
                    day = today + timedelta(days=offset)
                    if (day.month, day.day) == mmdd:
                        birthdays.append({'id': p['id'], 'name': p['name'], 'date': day.isoformat()})
                        break
        tasks = []
        for row in c.execute("SELECT id,title,fields FROM admin_item WHERE kind='Task'"):
            try:
                fields = json.loads(row['fields'])
                due = date.fromisoformat(fields.get('Due', ''))
                if fields.get('Status') != 'Done' and due <= today + timedelta(days=14):
                    tasks.append({'id': row['id'], 'title': row['title'], 'due': due.isoformat()})
            except (ValueError, TypeError, json.JSONDecodeError):
                continue
        lab = [r for r in studio_tabs.reminders(c, today) if r['tab'] == 'Lab']
        # Non-decision check-ins use their explicit target dates.
        for r in c.execute("SELECT id,title,kind,target_date FROM studio_lab_item WHERE kind IN ('experiment','project') AND status IN ('active','exploring') AND target_date <> '' AND target_date <= ?", ((today + timedelta(days=14)).isoformat(),)):
            lab.append({'id': r['id'], 'title': r['title'], 'tab': 'Lab', 'message': 'Check in · ' + r['target_date']})
        activity = [r[0] for r in c.execute("SELECT event_key FROM activity_event WHERE domain='learning' AND day BETWEEN ? AND ?", (start.isoformat(), end.isoformat()))]
    coursework, dojo = daily_life._academic_summaries()
    progressed = []
    courses, investing_decisions, investing_themes, pending_events = [], [], [], 0
    import app
    if app.DB.exists():
        try:
            with sqlite3.connect(f'file:{app.DB}?mode=ro', uri=True) as acad:
                acad.row_factory = sqlite3.Row
                courses = [dict(r) for r in acad.execute("SELECT id,name FROM course WHERE status='current' ORDER BY name")]
                investing_decisions = [dict(r) for r in acad.execute("SELECT id,title,follow_up_date FROM investing_decisions WHERE status='active' AND follow_up_date IS NOT NULL AND follow_up_date<>'' AND follow_up_date<=?", ((today + timedelta(days=14)).isoformat(),))]
                investing_themes = [dict(r) for r in acad.execute("SELECT id,name,next_review_date FROM investing_themes WHERE next_review_date IS NOT NULL AND next_review_date<>'' AND next_review_date<=?", ((today + timedelta(days=14)).isoformat(),))]
                pending_events = acad.execute("SELECT count(*) FROM investing_events WHERE status='staged'").fetchone()[0]
        except sqlite3.Error:
            pass
    import continuous_learning
    # Avoid initializing or seeding another store simply to read its pulse.
    path = continuous_learning.database()
    if path.exists():
        with sqlite3.connect(f'file:{path}?mode=ro', uri=True) as c:
            try:
                rows = c.execute('SELECT t.id,t.title,t.done,s.created FROM task t JOIN study_log s ON s.task_id=t.id').fetchall()
                by_id = {r[0]: {'id': r[0], 'title': r[1], 'done': bool(r[2])} for r in rows if (day := _local_day(r[3], zone)) is not None and start <= day <= end}
                progressed = list(by_id.values())
                known = {p['id'] for p in progressed}
                ids = {int(parts[1]) for key in activity if len(parts := key.split(':')) > 1 and parts[1].isdigit()}
                for tid in ids - known:
                    row = c.execute('SELECT id,title,done FROM task WHERE id=?', (tid,)).fetchone()
                    if row:
                        progressed.append({'id': row[0], 'title': row[1], 'done': bool(row[2])})
            except sqlite3.OperationalError:
                pass
    return {
        'fitness': {'workouts': len(workouts), 'strength': sum(w.sport == 'strength' for w in workouts), 'cardio': sum(w.sport != 'strength' for w in workouts), 'rest_days': f['rest_days'], 'zone_seconds': f['zone_seconds'], 'meditation_sessions': meditation[0], 'meditation_minutes': meditation[1] / 60, 'recovery': recovery},
        'learning': {'courses': courses, 'coursework': coursework, 'dojo': dojo, 'progressed': progressed, 'active_books': books},
        'resources': {'inbox': inbox, 'new_sparks': sparks},
        'people': {'overdue_followups': followups, 'birthdays': birthdays},
        'life_admin': {'tasks': tasks, 'overdue_count': sum(t['due'] < today.isoformat() for t in tasks)},
        'strategy': {'lab': lab, 'investing_decisions': investing_decisions, 'investing_theme_reviews': investing_themes, 'pending_events': pending_events, 'catalysts': []},
    }


@router.get('/current')
def current(week: date | None = None, zone: ZoneInfo = Depends(daily_life.get_zone)):
    today = daily_life.today(zone)
    start = monday(week or today)
    with daily_life.db() as c:
        row = c.execute('SELECT * FROM weekly_reviews WHERE week_start=?', (start.isoformat(),)).fetchone()
        previous = c.execute("SELECT status FROM weekly_reviews WHERE week_start=?", ((monday(today) - timedelta(days=7)).isoformat(),)).fetchone()
    with daily_life.db() as c:
        current_row = c.execute('SELECT status FROM weekly_reviews WHERE week_start=?', (monday(today).isoformat(),)).fetchone()
    target = monday(today) if today.weekday() == 6 else monday(today) - timedelta(days=7)
    target_row = current_row if today.weekday() == 6 else previous
    nudge = today.weekday() in (0, 6) and (not target_row or target_row['status'] != 'completed')
    return {'week_start': start.isoformat(), 'week_end': (start + timedelta(days=6)).isoformat(), 'review': serialize(row) if row else None, 'signals': pulse(start, today, zone), 'nudge': {'should_nudge': nudge, 'reason': 'Weekly review is ready' if nudge else None, 'week_start': target.isoformat() if nudge else None, 'week_end': (target + timedelta(days=6)).isoformat() if nudge else None}}


@router.get('/history')
def history(limit: int = Query(default=12, ge=1, le=100)):
    with daily_life.db() as c:
        return [serialize(row) for row in c.execute('SELECT * FROM weekly_reviews ORDER BY week_start DESC LIMIT ?', (limit,))]


@router.put('/{week_start}')
def save(week_start: date, payload: ReviewInput, zone: ZoneInfo = Depends(daily_life.get_zone)):
    if week_start.weekday() != 0:
        raise HTTPException(422, 'week_start must be a Monday')
    key = week_start.isoformat()
    now = daily_life.utcnow()
    with daily_life.db() as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute('SELECT * FROM weekly_reviews WHERE week_start=?', (key,)).fetchone()
        if row and row['status'] == 'completed' and payload.status != 'completed':
            raise HTTPException(409, 'Completed reviews cannot be returned to draft')
        snapshot = row['snapshot_json'] if row else None
        completed_at = row['completed_at'] if row else None
        if payload.status == 'completed' and not completed_at:
            snapshot = json.dumps(pulse(week_start, daily_life.today(zone), zone))
            completed_at = now
        c.execute('''INSERT INTO weekly_reviews VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(week_start) DO UPDATE SET status=excluded.status,wins=excluded.wins,lessons=excluded.lessons,adjustments=excluded.adjustments,top_priorities_json=excluded.top_priorities_json,snapshot_json=excluded.snapshot_json,updated_at=excluded.updated_at,completed_at=excluded.completed_at''',
          (row['id'] if row else str(uuid4()), key, (week_start + timedelta(days=6)).isoformat(), payload.status, payload.wins, payload.lessons, payload.adjustments, json.dumps([p.model_dump() for p in payload.top_priorities]), snapshot, row['created_at'] if row else now, now, completed_at))
        return serialize(c.execute('SELECT * FROM weekly_reviews WHERE week_start=?', (key,)).fetchone())


@router.patch('/{week_start}/priorities/{priority_id}')
def toggle(week_start: date, priority_id: str):
    with daily_life.db() as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute('SELECT * FROM weekly_reviews WHERE week_start=?', (week_start.isoformat(),)).fetchone()
        if not row:
            raise HTTPException(404, 'Review not found')
        priorities = json.loads(row['top_priorities_json'])
        priority = next ( (p for p in priorities if p['id'] == priority_id), None)
        if priority is None:
            raise HTTPException(404, 'Priority not found')
        priority['done'] = not priority['done']
        c.execute('UPDATE weekly_reviews SET top_priorities_json=?,updated_at=? WHERE week_start=?', (json.dumps(priorities), daily_life.utcnow(), week_start.isoformat()))
        return serialize(c.execute('SELECT * FROM weekly_reviews WHERE week_start=?', (week_start.isoformat(),)).fetchone())
