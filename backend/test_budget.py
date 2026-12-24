from budget import BudgetSettings, Price, estimate, summarize
from decimal import Decimal
from fastapi.testclient import TestClient
import app

def test_cost_math():
    p=Price(input=2,cached_input=0.5,output=10)
    usage={"input_tokens":1000000,"input_tokens_details":{"cached_tokens":200000},"output_tokens":100000,"output_tokens_details":{"reasoning_tokens":50000}}
    assert estimate(usage,p)==Decimal("2.7")
    assert estimate(usage,Price(input=2,output=10)) is None
    assert estimate({},p) is None
    assert estimate({"input_tokens":5,"output_tokens":3,"input_tokens_details":{"cached_tokens":6}},p) is None

def test_unknown_is_not_free():
    settings=BudgetSettings(monthly_budget=30,prices={"known":Price(input=2,output=10)})
    s=summarize([{"model":"unknown","task":"guide","usage":{}},{"model":"known","task":"tutor","usage":{"input_tokens":1000000,"output_tokens":0}}],settings,"2026-12")
    assert s["estimated_cost"]==2
    assert s["unpriced"]==1
    assert s["remaining"] is None

def test_budget_api_is_advisory(tmp_path,monkeypatch):
    monkeypatch.setattr(app,"DB",tmp_path/"budget.sqlite")
    app.init_db()
    c=TestClient(app.app)
    assert c.get("/api/budget").json()["monthly_budget"]==30
    assert c.put("/api/budget",json={"monthly_budget":0,"prices":{"mock":{"input":2,"output":10}}}).status_code==200
    cid=c.post("/api/courses",json={"name":"Synthetic"}).json()["id"]
    mid=c.post(f"/api/courses/{cid}/modules",json={"name":"Week 1"}).json()["id"]
    monkeypatch.setattr(app.ai,"infer",lambda req,ctx: {"text":"Draft","plan":None,"model":"mock","usage":{"input_tokens":1000000,"output_tokens":0}})
    assert c.post(f"/api/modules/{mid}/ai",json={"task":"guide","text":"Synthetic","allow_cloud":True}).status_code==200
    with app.db() as db:
        db.execute("INSERT INTO ai_event(module_id,task,model,usage,created) VALUES(?,?,?,?,?)",(mid,"guide","mock",'{"input_tokens":1000000,"output_tokens":0}',"2000-01-01 00:00:00"))
    s=c.get("/api/budget").json()
    assert s["estimated_cost"]==2
    assert s["remaining"]==-2
    assert s["requests"]==1
    assert c.put("/api/budget",json={"monthly_budget":-1}).status_code==422
