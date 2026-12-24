from datetime import timedelta

import daily_life
from test_daily_life import _make_client


def test_admin(tmp_path, monkeypatch):
    c = _make_client(tmp_path, monkeypatch)
    url = "/api/admin"

    def add(kind, parent=None, **fields):
        r = c.post(
            url, json={"kind": kind, "title": kind, "parent": parent, "fields": fields}
        )
        assert r.status_code == 200, r.text
        return r.json()

    house = add("House", Address="1 Example Lane")
    car = add("Car")
    taxes = add("Taxes", Year="2027")
    roof = add("Maintenance", house, Date="2026-12-01")
    oil = add("Service", car, Date="2026-12-02", Mileage="500")
    assert (
        c.post(
            url,
            json={
                "kind": "Service",
                "title": "Oil",
                "parent": house,
                "fields": {"Date": "2026-12-02"},
            },
        ).status_code
        == 422
    )
    pdf = b"%PDF-1.4 synthetic"

    def upload(target, data=pdf):
        return c.post(f"{url}/{target}/files", files={"file": ("example.pdf", data)})

    assert upload(house).status_code == 422
    assert upload(roof, b"invalid").status_code == 415
    assert upload(roof).is_success and upload(roof).is_success

    def files():
        return [f for row in c.get(url).json() for f in row["files"]]

    (f,) = files()
    path = f"{url}/{roof}/files/{f['id']}"
    assert c.get(path).content == pdf
    assert c.get(f"{url}/{taxes}/files/{f['id']}").status_code == 404
    # Simulate upgrading an existing database containing an event and original.
    with daily_life.db() as db:
        db.execute("DROP TABLE admin_activity")
    daily_life.init_db()
    assert c.get(path).content == pdf
    timeline = f"{url}/{roof}/activity"
    other = f"{url}/{oil}/activity"
    data = {"day": "2026-12-06", "note": "Call"}
    assert c.post(f"{url}/{taxes}/activity", json=data).status_code == 422
    assert c.post(timeline, json=dict(data, day="2026-02-30")).status_code == 422
    assert c.post(timeline, json=dict(data, note=" ")).status_code == 422
    entry = c.post(timeline, json=data).json()[0]["id"]
    assert c.put(f"{other}/{entry}", json=data).status_code == 404
    assert c.delete(f"{other}/{entry}").status_code == 404
    assert c.get(other).json() == []
    assert c.get(timeline).json() == [dict(data, id=entry)]
    by_id = {row["id"]: row for row in c.get(url).json()}
    assert by_id[roof]["activity_count"] == 1
    assert by_id[oil]["activity_count"] == 0
    c.delete(f"{url}/{house}")
    assert c.post(timeline, json=data).status_code == 404
    assert not files() and upload(roof).status_code == 404
    with daily_life.db() as db:
        assert not db.execute("SELECT 1 FROM admin_activity").fetchall()
        assert not db.execute("SELECT 1 FROM admin_file").fetchall()
    add("Task", car)
    add("Task", taxes, Due=str(daily_life.today() - timedelta(days=2)))
    reminders = c.get("/api/workspace/reminders").json()
    assert len(reminders) == 1 and "Overdue" in reminders[0]["message"]
    future = str(daily_life.today() + timedelta(days=3))
    second = add("House", Address="2 Example Lane")
    add("Task", second, Due=future)
    add("Task", car, Due=future, Status="Done")
    reminders = c.get("/api/workspace/reminders").json()
    assert len(reminders) == 2 and "Due soon" in reminders[1]["message"]
    assert (
        c.post(
            f"{url}/{taxes}/files", files={"file": ("form.pdf", pdf, "image/png")}
        ).status_code
        == 415
    )
    heic = b"\x00\x00\x00\x18ftypheic" + bytes(12)
    assert c.post(
        f"{url}/{taxes}/files", files={"file": ("photo.heic", heic, "image/heic")}
    ).is_success
    (photo,) = files()
    assert c.get(f"{url}/{taxes}/files/{photo['id']}").content == heic
