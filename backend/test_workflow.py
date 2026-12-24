from fastapi.testclient import TestClient
import app

def test_plan_and_revisions(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"preview.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Synthetic course"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    plan={"sections":[{"name":"1.1","assigned_problems":["7","9"]},{"name":"1.2","assigned_problems":[]}]}
    assert c.post(f"/api/modules/{mid}/approve-plan",json=plan).json()["added"]==2
    assert c.post(f"/api/modules/{mid}/approve-plan",json=plan).json()["added"]==0
    sections=c.get(f"/api/modules/{mid}").json()["sections"]
    assert sections[0]["assigned_problems"]==["7","9"]
    sid=sections[0]["id"]
    assert c.put(f"/api/sections/{sid}",json={"guide":"First guide"}).status_code==200
    assert c.put(f"/api/sections/{sid}",json={"guide":"Second guide"}).status_code==200
    assert c.get(f"/api/sections/{sid}/revisions").json()[0]["guide"]=="First guide"

def test_source_and_solution(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"source.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Synthetic"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    other=c.post(f"/api/courses/{cid}/modules",json={"name":"Other"}).json()["id"]
    raw=b"%PDF-1.4 synthetic test bytes"
    path=f"/api/modules/{mid}/sources"
    sid=c.post(path,files={"file":("sample.pdf",raw,"application/pdf")}).json()["id"]
    assert c.post(path,files={"file":("duplicate.pdf",raw,"application/pdf")}).json()["id"]==sid
    assert c.get(f"{path}/{sid}/content").content==raw
    assert c.get(f"/api/modules/{other}/sources/{sid}/content").status_code==404
    assert c.post(path,files={"file":("bad.txt",b"bad","text/plain")}).status_code==415
    assert c.post(f"{path}/{sid}/ai",json={"task":"guide","text":"Test","allow_cloud":False}).status_code==400
    qid=c.post(f"/api/modules/{mid}/questions",json={"source":"Homework","label":"Q1","group_name":"Group","statement":"Synthetic question","solution":"","source_id":sid}).json()["id"]
    assert c.put(f"/api/modules/{other}/questions/{qid}/solution",json={"solution":"Test"}).status_code==404
    assert c.put(f"/api/modules/{mid}/questions/{qid}/solution",json={"solution":"Approved answer"}).status_code==200
    session=c.post(f"/api/modules/{mid}/sessions",json={"quota":1}).json()["id"]
    assert c.get(f"/api/sessions/{session}").json()["items"][0]["solution"] is None
    assert c.post(f"/api/sessions/{session}/items/{qid}/reveal").json()["solution"]=="Approved answer"

def test_tutor_history(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"tutor.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Synthetic"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    sid=c.post(f"/api/modules/{mid}/sections",json={"name":"Section"}).json()["id"]
    seen=[]
    def fake(req,context):
        seen.append(context)
        return {"text":"Test answer","plan":None,"model":"mock","usage":{"input_tokens":10,"output_tokens":4}}
    monkeypatch.setattr(app.ai,"infer",fake)
    for question in ["First question","Follow-up"]:
        assert c.post(f"/api/modules/{mid}/ai?section_id={sid}",json={"task":"tutor","text":question,"allow_cloud":True}).status_code==200
    assert "First question" in seen[1]
    assert len(c.get(f"/api/sections/{sid}/tutor").json())==2
