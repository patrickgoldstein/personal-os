import answer_check
from fastapi.testclient import TestClient
import app

def test_exact_checker():
    for answer in ("-0.25","-1/4","-(2**-2)","(-2)/8"):
        assert answer_check.check(answer,"-1/4")[0]=="Correct"
    assert answer_check.check("1/4","-1/4")[0]=="Incorrect"
    for answer in ("sqrt(2)","x+1","1/0","2**100","__import__('os')"):
        assert answer_check.check(answer,"1")[0]=="Unverified"
    assert answer_check.check("1","")[0]=="Unverified"

def test_textbook_and_context(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"test.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Demo"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    other=c.post(f"/api/courses/{cid}/modules",json={"name":"Other"}).json()["id"]
    sid=c.post(f"/api/modules/{mid}/sections",json={"name":"Section"}).json()["id"]
    raw=b"%PDF-1.4 synthetic test bytes"
    source=c.post(f"/api/modules/{mid}/sources",files={"file":("sample.pdf",raw,"application/pdf")}).json()["id"]
    exercise={"source_id":source,"label":"Synthetic exercise 1","statement":"Find the result of 1/4.","anchor":"## Concept","expected":"1/4","hint":"Divide 1 by 4.","solution":"0.25"}
    base=f"/api/modules/{mid}/sections/{sid}/exercises"
    eid=c.post(base,json=exercise).json()["id"]
    assert c.post(base,json=exercise).status_code==409
    listing=c.get(base).json()[0]
    assert "expected" not in listing and "solution" not in listing
    assert c.get(f"/api/modules/{mid}").json()["questions"]==[]
    assert c.post(f"/api/modules/{other}/exercises/{eid}/check",json={"answer":"1/4"}).status_code==404
    path=f"/api/modules/{mid}/exercises/{eid}"
    assert c.post(path+"/check",json={"answer":"0.25"}).json()["verdict"]=="Correct"
    assert c.post(path+"/check",json={"answer":"x"}).json()["verdict"]=="Unverified"
    assert len(c.get(path+"/attempts").json())==2
    tutor=f"/api/modules/{mid}/context-tutor"
    request={"kind":"exercise","target_id":eid,"text":"Explain","mode":"feedback","answer":"1/4"}
    assert c.post(tutor,json={**request,"allow_cloud":False}).status_code==400
    captured=[]
    def fake(req,context):
        captured.append(context)
        return {"text":"Synthetic feedback","model":"mock","usage":{"input_tokens":10,"output_tokens":5}}
    monkeypatch.setattr(app.ai,"infer",fake)
    assert c.post(tutor,json=request).status_code==200
    assert "Find the result of 1/4." in captured[0]
    assert "approved_expected" in captured[0]
    assert len(c.get(tutor,params={"kind":"exercise","target_id":eid}).json())==1
    assert c.get(tutor,params={"kind":"section","target_id":sid}).json()==[]
    assert c.get(f"/api/modules/{other}/context-tutor",params={"kind":"exercise","target_id":eid}).status_code==404
    assert c.get(path+"/attempts").json()[0]["verdict"]=="AI feedback (unverified)"
    assert c.get(base).json()[0]["last_verdict"]=="Unverified"
    assert c.get(f"/api/modules/{mid}/textbook-export").json()[0]["label"]==exercise["label"]

def test_dojo_tutor_scoped_to_session(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"dojo.sqlite")
    app.init_db()
    c=TestClient(app.app)
    cid=c.post("/api/courses",json={"name":"Demo"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Module"}).json()["id"]
    for i in range(2):
        c.post(f"/api/modules/{mid}/questions",json={"source":"Quiz","label":str(i),"group_name":"Group","statement":f"Question {i}","solution":"SECRET ANSWER"})
    sid=c.post(f"/api/modules/{mid}/sessions",json={"quota":1}).json()["id"]
    qid=c.get(f"/api/sessions/{sid}").json()["items"][0]["question_id"]
    other=next(q["id"] for q in c.get(f"/api/modules/{mid}").json()["questions"] if q["id"]!=qid)
    endpoint=f"/api/modules/{mid}/context-tutor"
    captured=[]
    def fake(req,context):
        captured.append(context)
        return {"text":"A hint","model":"mock","usage":{}}
    monkeypatch.setattr(app.ai,"infer",fake)
    req={"kind":"dojo","target_id":qid,"session_id":sid,"text":"Hint","mode":"hint","allow_cloud":True}
    assert c.post(endpoint,json={**req,"target_id":other}).status_code==404
    assert c.post(endpoint,json=req).status_code==200
    assert "SECRET ANSWER" not in captured[0]
    assert c.get(f"/api/sessions/{sid}/tutor-help").json()[0]["hint_count"]==1
    assert c.get(f"/api/sessions/{sid}").json()["items"][0]["result"]=="Pending"
    assert c.get(endpoint,params={"kind":"assignment","target_id":qid}).json()==[]


def test_typed_checker():
    for answer,expected,kind,tol in [
        ("0.333333","1/3","Numeric",0.00001),
        ("2*i+1","1+2*i","Complex",0),
        ("x+x","2*x","Expression",0),
        ("[1/2,2]","[0.5,2]","Vector",0),
        ("[[1,2],[3,4]]","[[1,2],[3,4]]","Matrix",0),
        ("sqrt(2)","sqrt(2)","Complex",0),
    ]:
        assert answer_check.check(answer,expected,kind,tol)[0]=="Correct"
    assert answer_check.check("x.__class__","x","Expression")[0]=="Unverified"
    assert answer_check.check("2**100","2","Complex")[0]=="Unverified"
    assert answer_check.check("[1,2]","[1,3]","Vector")[0]=="Incorrect"
