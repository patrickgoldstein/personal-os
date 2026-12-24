"""Synthetic, isolated coverage for the grouped universal search contract."""
from fastapi.testclient import TestClient

import app
import continuous_learning
import daily_life
import db as db_store
import fitness


def client_for(tmp_path, monkeypatch):
    monkeypatch.setattr(app, 'DB', tmp_path / 'academic.sqlite')
    monkeypatch.setenv('PERSONAL_OS_FITNESS_DIR', str(tmp_path / 'fitness'))
    db_store.init_db(app.DB)
    daily_life.init_db()
    continuous_learning.init_db()
    return TestClient(app.app)


def test_grouped_sources_and_targets(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    with app.db() as c:
        c.execute("INSERT INTO course(id,name) VALUES(101,'Orchid Course')")
        c.execute("INSERT INTO module(id,course_id,name) VALUES(102,101,'Orchid Module')")
        c.execute("INSERT INTO investing_instruments(symbol,name,asset_type,universe_group,thesis) VALUES('ORCH','Synthetic Instrument','stock','test','Orchid thesis')")
    with continuous_learning.db() as c:
        c.execute("INSERT INTO learning_path(id,title,goal) VALUES(101,'Orchid Path','Synthetic goal')")
        c.execute("INSERT INTO task(id,path_id,title,url,kind,estimate,position) VALUES(102,101,'Orchid Video','','Video',10,0)")
    with daily_life.db() as c:
        c.execute("INSERT INTO studio_book(id,title,author,created_at,updated_at) VALUES(101,'Orchid Book','Synthetic Author','2026','2026')")
        c.execute("INSERT INTO studio_highlight(id,book_id,quote,note,book_title,locator_type,locator_value,locator_label,created_at,updated_at) VALUES(102,101,'Orchid quote','Synthetic note','Orchid Book','epub_cfi','epubcfi(/6/2)','Chapter 1','2026','2026')")
        c.execute("INSERT INTO resource_item(id,url,title,note,created_at,updated_at) VALUES(101,'https://example.com','Orchid resource','Synthetic note','2026','2026')")
        c.execute("INSERT INTO studio_person(id,name,ask_about_next,created_at,updated_at) VALUES(101,'Synthetic Person','Orchid question','2026','2026')")
        c.execute("INSERT INTO studio_interaction(person_id,date,summary,created_at) VALUES(101,'2026-01-01','Orchid interaction','2026')")
        c.execute("INSERT INTO admin_item(id,kind,title,fields) VALUES(101,'House','Synthetic house','{}')")
        c.execute("INSERT INTO admin_activity(event,day,note) VALUES(101,'2026-01-01','Orchid maintenance')")
        c.execute("INSERT INTO studio_lab_item(id,kind,title,vision,created_at,updated_at) VALUES(101,'direction','Synthetic direction','Orchid vision','2026','2026')")
    monkeypatch.setattr(fitness, 'search_workout_rows', lambda: [{'id':'synthetic-workout','title':'Synthetic workout','date':'2026-01-01','week':'2025-12-29','sport':'run','category':'cardio','strength_focus':'','exercise_names':'','notes':'Orchid feedback','primary_metric':'','muscle_groups':'','pace':''}])
    response = client.get('/api/search', params={'q':'orchid','limit':100})
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'no-store'
    result = response.json()
    groups = {g['type']: g['items'] for g in result['groups']}
    assert {'course','module','learning','book','spark','resource','person','life_admin','lab','investing','workout'} <= groups.keys()
    spark = groups['spark'][0]['target']
    assert (spark['book_id'], spark['locator_type'], spark['locator_value']) == (101, 'epub_cfi', 'epubcfi(/6/2)')
    assert result['took_ms'] >= 0 and 'items' in result
    filtered = client.get('/api/search', params={'q':'orchid','types':'book,spark','limit':1}).json()
    assert sum(len(group['items']) for group in filtered['groups']) == 1
    assert {group['type'] for group in filtered['groups']} <= {'book','spark'}
    assert any(g['type'] == 'person' for g in client.get('/api/search', params={'q':'Orchid interaction'}).json()['groups'])
    assert any(g['type'] == 'life_admin' for g in client.get('/api/search', params={'q':'Orchid maintenance'}).json()['groups'])


def test_ranking_limits_and_missing_stores(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    with daily_life.db() as c:
        for ident, title, author, thesis in [(101,'Orchid first','',''),(102,'A Orchid second','',''),(103,'Third','Orchid author',''),(104,'Fourth','','Orchid notes')]:
            c.execute('INSERT INTO studio_book(id,title,author,thesis,created_at,updated_at) VALUES(?,?,?,?,?,?)', (ident,title,author,thesis,'2026','2026'))
        for ident in range(105, 112):
            c.execute('INSERT INTO studio_book(id,title,created_at,updated_at) VALUES(?,?,?,?)', (ident,f'Orchid {ident}','2026','2026'))
        for ident, title, author, thesis in [(201, 'Rankingtoken prefix', '', ''), (202, 'A rankingtoken substring', '', ''), (203, 'Third ranked', 'Rankingtoken author', ''), (204, 'Fourth ranked', '', 'Rankingtoken body')]:
            c.execute('INSERT INTO studio_book(id,title,author,thesis,created_at,updated_at) VALUES(?,?,?,?,?,?)', (ident, title, author, thesis, '2026', '2026'))
    books = client.get('/api/search', params={'q':'orchid','types':'book'}).json()['groups'][0]['items']
    assert len(books) == 5 and all(item['title'].startswith('Orchid') for item in books)
    ranked = client.get('/api/search', params={'q': 'rankingtoken', 'types': 'book'}).json()['groups'][0]['items']
    assert [item['id'] for item in ranked] == [201, 202, 203, 204]
    empty = client.get('/api/search', params={'q':''}).json()
    assert any(group['type'] == 'action' for group in empty['groups'])
    monkeypatch.setattr(app, 'DB', tmp_path / 'missing' / 'absent.sqlite')
    missing = client.get('/api/search', params={'q':'unmatched','types':'book'})
    assert missing.status_code == 200 and missing.json()['groups'] == []


def test_lab_milestones_json_never_leaks_into_search_snippets(tmp_path, monkeypatch):
    import json

    client = client_for(tmp_path, monkeypatch)
    milestones = json.dumps([
        {'id': 'ms-abc123-0', 'title': 'Prototype milestone alpha', 'date': '2027-01-22', 'status': 'planned'},
        {'id': 'ms-abc123-1', 'title': 'Field validation beta', 'date': '2027-06-01', 'status': 'planned'},
    ])
    with daily_life.db() as c:
        c.execute(
            "INSERT INTO studio_lab_item(id,kind,title,summary,milestones,created_at,updated_at) VALUES(501,'direction','Robotics Direction','Build dependable robots.',?,'2026','2026')",
            (milestones,),
        )
        c.execute(
            "INSERT INTO studio_lab_item(id,kind,title,summary,milestones,created_at,updated_at) VALUES(502,'direction','Broken JSON Direction','Summary text.','[{\"broken\": true','2026','2026')",
        )
    res = client.get('/api/search', params={'q': 'Prototype milestone alpha', 'types': 'lab'}).json()
    items = res['groups'][0]['items']
    assert len(items) == 1
    snippet = items[0]['snippet']
    assert 'Prototype milestone alpha' in snippet
    assert '{' not in snippet and '[' not in snippet and 'ms-abc123' not in snippet

    broken = client.get('/api/search', params={'q': 'Broken JSON Direction', 'types': 'lab'}).json()['groups'][0]['items'][0]
    assert '{' not in broken['snippet'] and '[' not in broken['snippet']
