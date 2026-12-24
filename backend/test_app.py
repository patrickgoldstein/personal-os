from fastapi.testclient import TestClient
import app

def test_review(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"test.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Synthetic"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Week 1"}).json()["id"]
    for i in range(3):
        assert c.post(f"/api/modules/{mid}/questions",json={"source":"Homework","label":str(i),"group_name":"Algebra","statement":"Synthetic question","solution":"Synthetic answer"}).status_code==200
    sid=c.post(f"/api/modules/{mid}/sessions",json={"quota":1}).json()["id"]
    assert c.post(f"/api/modules/{mid}/sessions",json={"quota":2}).json()["id"]==sid
    item=c.get(f"/api/sessions/{sid}").json()["items"][0]
    assert item["solution"] is None
    qid=item["question_id"]
    assert c.post(f"/api/sessions/{sid}/items/{qid}/reveal").json()["solution"]=="Synthetic answer"
    assert c.put(f"/api/sessions/{sid}/items/{qid}",json={"result":"Independent"}).status_code==200
    assert c.post(f"/api/sessions/{sid}/finish",json={"outcome":"Reviewed"}).status_code==200
    assert c.get(f"/api/modules/{mid}").json()["coverage"][0]["covered"]==1
    new=c.post(f"/api/modules/{mid}/sessions",json={"quota":1}).json()["id"]
    assert c.get(f"/api/sessions/{new}").json()["items"][0]["question_id"]!=qid

def test_cycle_and_partial(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"cycle.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Demo"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    for i in range(2):
        c.post(f"/api/modules/{mid}/questions",json={"source":"Quiz","label":str(i),"group_name":"Group","statement":"Synthetic question","solution":""})
    seen=[]
    for _ in range(2):
        sid=c.post(f"/api/modules/{mid}/sessions",json={"quota":1}).json()["id"]
        q=c.get(f"/api/sessions/{sid}").json()["items"][0]["question_id"]
        seen.append(q)
        assert c.post(f"/api/sessions/{sid}/finish",json={"outcome":"Partial","notes":"Resume here"}).status_code==200
        assert c.get(f"/api/sessions/{sid}").json()["notes"]=="Resume here"
        assert c.put(f"/api/sessions/{sid}/items/{q}",json={"result":"Incorrect"}).status_code==200
        assert c.post(f"/api/sessions/{sid}/finish",json={"outcome":"Needs more review"}).status_code==200
    assert len(set(seen))==2
    sid=c.post(f"/api/modules/{mid}/sessions",json={"quota":1}).json()["id"]
    assert c.get(f"/api/sessions/{sid}").json()["cycle"]==2
    assert c.get(f"/api/modules/{mid}").json()["cycle_coverage"][0]["covered"]==0

def test_ai_permission_and_meter(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"ai.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Demo"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    assert c.post(f"/api/modules/{mid}/ai",json={"task":"plan","text":"Synthetic","allow_cloud":False}).status_code==400
    monkeypatch.setattr(app.ai,"infer",lambda req,ctx: {"text":"Draft","plan":None,"model":"mock","usage":{"input_tokens":12,"output_tokens":3}})
    assert c.post(f"/api/modules/{mid}/ai",json={"task":"guide","text":"Synthetic"}).status_code==200
    assert c.get(f"/api/modules/{mid}/ai-usage").json()[0]["usage"]["input_tokens"]==12

def test_total_review_size_and_replace(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"total.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Demo"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    for i in range(10):
        assert c.post(f"/api/modules/{mid}/questions",json={"source":"Homework","label":str(i),"group_name":str(i%4),"statement":"Synthetic question","solution":"Answer"}).status_code==200
    path=f"/api/modules/{mid}/sessions"
    old=c.post(path,json={"quota":10}).json()["id"]
    previous=c.get(f"/api/sessions/{old}").json()["items"]
    assert len(previous)==10
    qid=previous[0]["question_id"]
    assert c.put(f"/api/sessions/{old}/items/{qid}",json={"result":"Independent"}).status_code==200
    sid=c.post(path,json={"quota":2,"replace_active":True}).json()["id"]
    assert old!=sid
    ended=c.get(f"/api/sessions/{old}").json()
    assert ended["outcome"]=="Ended early"
    assert ended["items"][0]["result"]=="Independent"
    assert c.get(f"/api/modules/{mid}").json()["status"]=="Not reviewed"
    overview=c.get(f"/api/courses/{cid}/dojo").json()[0]
    assert overview["last_review"] is None
    assert overview["covered"]==1
    assert overview["active_session"]==sid
    items=c.get(f"/api/sessions/{sid}").json()["items"]
    assert len(items)==2
    assert len({q["question_id"] for q in items})==2
    assert c.post(path,json={"quota":8}).json()["id"]==sid
    for q in items:
        assert c.put(f"/api/sessions/{sid}/items/{q['question_id']}",json={"result":"Independent"}).status_code==200
    assert c.post(f"/api/sessions/{sid}/finish",json={"outcome":"Reviewed"}).status_code==200
    again=c.post(path,json={"quota":2}).json()["id"]
    assert len(c.get(f"/api/sessions/{again}").json()["items"])==2

def test_small_sessions_cover_all_groups():
    questions=[{"id":i,"group_name":str(i%4)} for i in range(1,11)]
    history={}
    covered=set()
    for session_id in range(1,11):
        selected=app.choose_questions(questions,history,2,covered)
        assert len(selected)==len(set(selected))==2
        covered.update(selected)
        history.update({qid:("Independent",session_id) for qid in selected})
        if len(covered)==10: break
    assert len(covered)==10
    assert len(app.choose_questions(questions,{},100))==10


def test_coverage_targeted_and_snapshots(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"beta.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Demo"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    ids=[]
    for i in range(3):
        ids.append(c.post(f"/api/modules/{mid}/questions",json={"source":"Quiz","label":str(i),"group_name":"G","statement":"Original","solution":"Old"}).json()["id"])
    sid=c.post(f"/api/modules/{mid}/sessions",json={"quota":1,"strategy":"Targeted"}).json()["id"]
    qid=c.get(f"/api/sessions/{sid}").json()["items"][0]["question_id"]
    c.put(f"/api/modules/{mid}/questions/{qid}/solution",json={"solution":"New"})
    assert c.post(f"/api/sessions/{sid}/items/{qid}/reveal").json()["solution"]=="Old"
    c.put(f"/api/sessions/{sid}/items/{qid}",json={"result":"Incorrect"})
    assert c.post(f"/api/sessions/{sid}/finish",json={"outcome":"Needs more review"}).status_code==200
    assert c.get(f"/api/sessions/{sid}").json()["completed"]
    assert c.get(f"/api/modules/{mid}").json()["concepts"][0]["needs_practice"]==1
    sid=c.post(f"/api/modules/{mid}/sessions",json={"quota":2,"strategy":"Coverage"}).json()["id"]
    assert qid not in [i["question_id"] for i in c.get(f"/api/sessions/{sid}").json()["items"]]
    sid=c.post(f"/api/modules/{mid}/sessions",json={"quota":1,"strategy":"Exam","replace_active":True}).json()["id"]
    q=c.get(f"/api/sessions/{sid}").json()["items"][0]
    assert c.post(f"/api/sessions/{sid}/items/{q['question_id']}/reveal").status_code==409


def test_custom_concepts_and_due_priority():
    questions=[{"id":1,"group_name":"A"},{"id":2,"group_name":"A"},{"id":3,"group_name":"B"}]
    assert app.choose_questions(questions,{3:("Independent",1)},2,{3},"Smart")==[1,2]
    assert app.choose_questions(questions,{3:("Incorrect",1)},2,{3},"Smart",{3})[0]==3

def test_custom_group_and_due_summary(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"custom.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Demo"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    for group in ("A","B"):
        c.post(f"/api/modules/{mid}/questions",json={"source":"Quiz","label":group,"group_name":group,"statement":"Question","solution":"Answer"})
    sid=c.post(f"/api/modules/{mid}/sessions",json={"quota":2,"groups":["B"]}).json()["id"]
    assert [q["group_name"] for q in c.get(f"/api/sessions/{sid}").json()["items"]]==["B"]
    assert c.get(f"/api/courses/{cid}/dojo").json()[0]["questions_due"]==0
