"""Synthetic offline coverage for evidence-backed briefs."""
import json

import app
import daily_life
import synthesis
from test_universal_search import client_for


def seed():
    with daily_life.db() as c:
        c.execute("INSERT INTO studio_book(id,title,created_at,updated_at) VALUES(901,'Orchid book','2026','2026')")
        c.execute("INSERT INTO studio_highlight(id,book_id,quote,note,book_title,locator_type,locator_value,locator_label,created_at,updated_at) VALUES(902,901,'Orchid quote','Orchid note','Orchid book','epub_cfi','epubcfi(/6/2)','Chapter 1','2026','2026')")
        c.execute("INSERT INTO resource_item(id,url,title,note,created_at,updated_at) VALUES(903,'https://example.com','Orchid resource','Orchid note','2026','2026')")
        c.execute("INSERT INTO studio_person(id,name,company,ask_about_next,created_at,updated_at) VALUES(904,'Synthetic person','Orchid','Orchid research','2026','2026')")
        c.execute("INSERT INTO studio_interaction(person_id,date,channel,summary,follow_up,created_at) VALUES(904,'2026-01-01','coffee','Discussion','Send notes','2026')")


def test_empty_and_local_history(tmp_path, monkeypatch):
    monkeypatch.delenv('OPENAI_API_KEY', raising=False)
    client = client_for(tmp_path, monkeypatch)
    seed()
    empty = client.post('/api/synthesis/library', json={'query':'no-such-topic-987'}).json()
    assert empty['mode'] == 'empty' and empty['citations'] == [] and empty['key_takeaways'] == []
    result = client.post('/api/synthesis/library', json={'query':'Orchid'}).json()
    assert result['mode'] == 'local_fallback'
    spark = next(x for x in result['citations'] if x['type'] == 'spark')
    assert spark['target']['locator_value'] == 'epubcfi(/6/2)'
    assert all(x['citation_ids'] for x in result['key_takeaways'])
    repeat = client.post('/api/synthesis/library', json={'query':'Orchid'}).json()
    assert result['citations'] == repeat['citations']
    history = client.get('/api/synthesis/history').json()['items']
    assert len(history) == 1 and history[0]['result']['query'] == 'Orchid'
    second = client.post('/api/synthesis/library', json={'query':'Orchid resource'}).json()
    assert second['mode'] == 'local_fallback'
    history = client.get('/api/synthesis/history').json()['items']
    assert len(history) == 2 and history[0]['result']['query'] == 'Orchid resource'
    assert client.delete(f"/api/synthesis/history/{history[0]['id']}").status_code == 200
    assert len(client.get('/api/synthesis/history').json()['items']) == 1


def test_model_and_invalid_citations(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    seed()
    monkeypatch.setenv('OPENAI_API_KEY', 'synthetic-key')
    body = {'summary': 'Evidence points here [S1].', 'key_takeaways': [{'text':'Evidence', 'citation_ids':['S1']}], 'tensions_or_gaps': [], 'suggested_connections': [], 'next_actions': []}
    class Response:
        def raise_for_status(self): pass
        def json(self): return {'status':'completed','output':[{'type':'message','content':[{'type':'output_text','text':json.dumps(body)}]}]}
    monkeypatch.setattr(synthesis.httpx, 'post', lambda *a, **k: Response())
    assert client.post('/api/synthesis/library', json={'query':'Orchid'}).json()['mode'] == 'ai'
    body['key_takeaways'][0]['citation_ids'] = ['S999']
    result = client.post('/api/synthesis/library', json={'query':'Orchid'}).json()
    assert result['mode'] == 'local_fallback' and 'S999' not in json.dumps(result)
    body['key_takeaways'][0]['citation_ids'] = ['S1']
    body['summary'] = 'Grounded [S1]. Unsupported sentence.'
    assert client.post('/api/synthesis/library', json={'query':'Orchid'}).json()['mode'] == 'local_fallback'


def test_people_prep(tmp_path, monkeypatch):
    monkeypatch.delenv('OPENAI_API_KEY', raising=False)
    client = client_for(tmp_path, monkeypatch)
    seed()
    result = client.post('/api/people/904/catchup-prep').json()
    assert result['mode'] == 'local_fallback'
    assert result['open_follow_ups'][0]['date'] == '2026-01-01'
    assert result['open_follow_ups'][0]['text'] == 'Send notes'
    assert result['open_follow_ups'][0]['citation_id'] in {s['source_id'] for s in result['citations']}
    assert result['ask_about'] == ['Orchid research']
    assert {s['type'] for s in result['worth_sharing']} == {'spark', 'resource'}
    assert client.post('/api/people/99999/catchup-prep').status_code == 404


def test_provider_failure_falls_back_and_redacts_context(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    seed()
    with daily_life.db() as c:
        c.execute("UPDATE studio_highlight SET note='Orchid token=synthetic-private-value' WHERE id=902")
    monkeypatch.setenv('OPENAI_API_KEY', 'synthetic-key')
    seen = []
    def fail(*args, **kwargs):
        seen.append(kwargs['json'])
        raise synthesis.httpx.ConnectError('offline')
    monkeypatch.setattr(synthesis.httpx, 'post', fail)
    result = client.post('/api/synthesis/library', json={'query':'Orchid', 'sources':['sparks']}).json()
    assert result['mode'] == 'local_fallback'
    assert seen and 'synthetic-private-value' not in json.dumps(seen)
    assert 'synthetic-private-value' not in json.dumps(result)


def test_people_model_recap_uses_local_evidence(tmp_path, monkeypatch):
    client = client_for(tmp_path, monkeypatch)
    seed()
    monkeypatch.setenv('OPENAI_API_KEY', 'synthetic-key')
    def fake_model(question, sources):
        return {'summary': f"Recent discussion [{sources[0]['source_id']}]."}
    monkeypatch.setattr(synthesis, '_model_brief', fake_model)
    result = client.post('/api/people/904/catchup-prep').json()
    assert result['mode'] == 'ai' and 'Recent discussion' in result['last_time']
    assert result['open_follow_ups'][0]['text'] == 'Send notes'
