"""Private maintenance history, responsibilities and supporting originals."""

import json
from datetime import date, timedelta
from hashlib import sha256
from pathlib import Path
from typing import Literal
from urllib.parse import quote

import daily_life as life
from fastapi import APIRouter, HTTPException, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field, field_validator

router = APIRouter(prefix="/api/admin")
Kind = Literal["House", "Car", "Taxes", "Maintenance", "Service", "Task"]
parents = {
    "Maintenance": {"House"},
    "Service": {"Car"},
    "Task": {"House", "Car", "Taxes"},
}
fields = {
    "House": {"Address"},
    "Car": {"Year", "Make", "Model"},
    "Taxes": {"Year"},
    "Maintenance": {"Date"},
    "Service": {"Date", "Mileage"},
    "Task": {"Due", "Status"},
}


class Label(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=180)


class Item(Label):
    kind: Kind
    parent: int | None = None
    fields: dict[str, str]


def lookup(c, id):
    row = c.execute("SELECT * FROM admin_item WHERE id=?", (id,)).fetchone()
    if not row:
        raise HTTPException(404, "Record no longer exists.")
    return row


@router.get("")
def index(response: Response):
    response.headers["Cache-Control"] = "no-store"
    with life.db() as c:
        c.execute("BEGIN")
        items = [
            dict(dict(r), fields=json.loads(r["fields"]), files=[], activity_count=0)
            for r in c.execute("SELECT * FROM admin_item ORDER BY id DESC")
        ]
        targets = {r["id"]: r for r in items}
        for f in c.execute(
            "SELECT id,target,label,filename FROM admin_file ORDER BY id"
        ):
            targets[f["target"]]["files"].append(dict(f))
        for a in c.execute(
            "SELECT event, COUNT(*) AS cnt FROM admin_activity GROUP BY event"
        ):
            if a["event"] in targets:
                targets[a["event"]]["activity_count"] = a["cnt"]
        return items


@router.post("")
@router.put("/{id}")
def save(item: Item, id: int | None = None):
    k, f = item.kind, item.fields
    if f.keys() - fields[k] - {"Notes"} or any(len(x) > 10000 for x in f.values()):
        raise HTTPException(422, "Unexpected or oversized field.")
    if k == "Task" and f.get("Status", "Open") not in ("Open", "Done"):
        raise HTTPException(422, "Invalid status.")
    if k in ("Service", "Maintenance") or f.get("Due"):
        value = f.get("Date") or f.get("Due", "")
        try:
            if date.fromisoformat(value).isoformat() != value:
                raise ValueError
        except ValueError:
            raise HTTPException(422, "Enter a calendar date.")
    year = f.get("Year", "")
    if (k == "Taxes" or year) and not (
        len(year) == 4 and year.isdecimal() and int(year) >= 1000
    ):
        raise HTTPException(422, "Enter a four-digit year.")
    if f.get("Mileage") and not (f["Mileage"].isdecimal() and len(f["Mileage"]) <= 9):
        raise HTTPException(422, "Enter whole miles.")
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        if k in parents:
            if lookup(c, item.parent)["kind"] not in parents[k]:
                raise HTTPException(422, "Wrong parent record.")
        elif item.parent is not None:
            raise HTTPException(422, "Unexpected parent.")
        values = (item.title, json.dumps(f))
        if id is None:
            id = c.execute(
                "INSERT INTO admin_item(title,fields,kind,parent) VALUES(?,?,?,?)",
                (*values, k, item.parent),
            ).lastrowid
        else:
            row = lookup(c, id)
            if (row["kind"], row["parent"]) != (k, item.parent):
                raise HTTPException(409, "Record target changed.")
            c.execute(
                "UPDATE admin_item SET title=?, fields=? WHERE id=?", (*values, id)
            )
        return id


def reminders(c, today):
    for (
        row
    ) in c.execute("""SELECT t.id,t.title,t.fields,p.title AS owner FROM admin_item t
        JOIN admin_item p ON t.parent=p.id WHERE t.kind='Task' ORDER BY json_extract(t.fields,'$.Due')"""):
        f = json.loads(row["fields"])
        if f.get("Due") and f.get("Status") != "Done":
            due = date.fromisoformat(f["Due"])
            if due <= today + timedelta(days=7):
                when = (
                    "Overdue"
                    if due < today
                    else "Due today"
                    if due == today
                    else "Due soon"
                )
                yield {
                    "tab": "Life Admin",
                    "id": row["id"],
                    "title": row["title"],
                    "message": f"{when} · {due} · {row['owner']}",
                }


@router.delete("/{id}")
def remove(id: int):
    with life.db() as c:
        c.execute("DELETE FROM admin_item WHERE id=?", (id,))


def valid_file(name, data, mime):
    expected = {
        ".pdf": {"application/pdf"},
        ".jpg": {"image/jpeg"},
        ".jpeg": {"image/jpeg"},
        ".png": {"image/png"},
        ".webp": {"image/webp"},
        ".heic": {"image/heic", "image/heif"},
        ".heif": {"image/heic", "image/heif"},
    }
    ext = Path(name).suffix.lower()
    if (
        mime
        and mime != "application/octet-stream"
        and mime not in expected.get(ext, set())
    ):
        return False
    if ext in (".jpg", ".jpeg"):
        return data.startswith(b"\xff\xd8\xff")
    if ext == ".png":
        return data.startswith(b"\x89PNG\r\n\x1a\n")
    if ext == ".pdf":
        return data.startswith(b"%PDF-")
    if ext == ".webp":
        return data.startswith(b"RIFF") and data[8:12] == b"WEBP"
    return (
        ext in (".heic", ".heif")
        and data[4:8] == b"ftyp"
        and data[8:12] in (b"heic", b"heix", b"mif1", b"hevc")
    )


@router.post("/{target}/files")
def upload(target: int, file: UploadFile):
    name = (file.filename or "").replace("\\", "/").split("/")[-1]
    limit = 20 * 1024 * 1024
    data = file.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(413, "File exceeds 20 MB.")
    if (
        len(name) > 180
        or not name.isprintable()
        or not valid_file(name, data, file.content_type)
    ):
        raise HTTPException(
            415, "Choose a matching PDF, JPEG, PNG, WebP or HEIC/HEIF file."
        )
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        if lookup(c, target)["kind"] not in ("Maintenance", "Service", "Taxes"):
            raise HTTPException(422, "Attach files to an event or tax year.")
        # Retries preserve user labels and cannot leave detached file content.
        c.execute(
            """INSERT INTO admin_file(target,label,filename,digest,content)
            VALUES(?,?,?,?,?) ON CONFLICT(target,digest) DO NOTHING""",
            (target, Path(name).stem, name, sha256(data).hexdigest(), data),
        )


@router.get("/{target}/files/{fid}")
def download(target: int, fid: int):
    with life.db() as c:
        row = c.execute(
            "SELECT filename,content FROM admin_file WHERE target=? AND id=?",
            (target, fid),
        ).fetchone()
        if not row:
            raise HTTPException(404, "File unavailable.")
        return Response(
            row["content"],
            media_type="application/octet-stream",
            headers={
                "Content-Disposition": "attachment; filename*=UTF-8''"
                + quote(row["filename"]),
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "no-store",
            },
        )


@router.put("/{target}/files/{fid}")
def rename(target: int, fid: int, label: Label):
    with life.db() as c:
        if not c.execute(
            "UPDATE admin_file SET label=? WHERE target=? AND id=?",
            (label.title, target, fid),
        ).rowcount:
            raise HTTPException(404, "File unavailable.")


@router.delete("/{target}/files/{fid}")
def unlink(target: int, fid: int):
    with life.db() as c:
        c.execute("DELETE FROM admin_file WHERE target=? AND id=?", (target, fid))


class Activity(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    day: date
    note: str = Field(min_length=1, max_length=10000)

    @field_validator("day", mode="before")
    @classmethod
    def calendar_day(cls, value):
        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
            raise ValueError("Expected YYYY-MM-DD")
        return value


def check_event(c, event):
    if lookup(c, event)["kind"] not in ("Maintenance", "Service"):
        raise HTTPException(422, "Choose a maintenance or service event.")


def timeline(c, event):
    return [
        dict(row)
        for row in c.execute(
            "SELECT id,day,note FROM admin_activity WHERE event=? ORDER BY day,id",
            (event,),
        )
    ]


@router.get("/{event}/activity")
def activity(event: int, response: Response):
    response.headers["Cache-Control"] = "no-store"
    with life.db() as c:
        c.execute("BEGIN")
        check_event(c, event)
        return timeline(c, event)


@router.post("/{event}/activity")
def add_activity(event: int, entry: Activity):
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        check_event(c, event)
        c.execute(
            "INSERT INTO admin_activity(event,day,note) VALUES(?,?,?)",
            (event, entry.day.isoformat(), entry.note),
        )
        return timeline(c, event)


@router.put("/{event}/activity/{id}")
def edit_activity(event: int, id: int, entry: Activity):
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        check_event(c, event)
        if not c.execute(
            "UPDATE admin_activity SET day=?,note=? WHERE event=? AND id=?",
            (entry.day.isoformat(), entry.note, event, id),
        ).rowcount:
            raise HTTPException(404, "Entry no longer exists.")
        return timeline(c, event)


@router.delete("/{event}/activity/{id}")
def delete_activity(event: int, id: int):
    with life.db() as c:
        c.execute("BEGIN IMMEDIATE")
        check_event(c, event)
        if not c.execute(
            "DELETE FROM admin_activity WHERE event=? AND id=?", (event, id)
        ).rowcount:
            raise HTTPException(404, "Entry no longer exists.")
        return timeline(c, event)
