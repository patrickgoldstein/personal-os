import life_admin
import json
from datetime import date, timedelta
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
import daily_life as life

router = APIRouter(prefix="/api/workspace")
sections = {"Reading & Ideas": ["Fiction", "Nonfiction", "Sparks"]}
sections["Lab"] = ["Directions", "Projects", "Experiments", "Decisions"]
sections["People"] = ["Contacts"]
shelf = "Reading|Up Next|Finished"
forms = {
    "Fiction": {"Shelf": shelf, "Rating or vibe": "", "Favorite moments": ""},
    "Nonfiction": {
        "Format": "Book|Paper|Long-form article",
        "Shelf": shelf,
        "Progress": "",
        "Takeaways": "",
        "Quotes or highlights": "",
    },
    "Sparks": {"Type": "Idea|Quote|Curiosity", "Notes": ""},
    "Projects": {"Status": "Active|Paused|Shipped", "Next step": "", "Lessons": ""},
}


forms.update(
    {
        "Directions": {
            "Theme": "Graduate school|Career path|Long horizon",
            "Milestones": "",
            "Next step": "",
        },
        "Experiments": forms["Projects"],
        "Decisions": {
            "Decision date": "required-date",
            "Context": "",
            "Options": "",
            "Expected outcome": "",
            "Confidence": "Low|Medium|High",
            "Review after": "30 days|60 days|90 days",
            "Review notes": "",
        },
    }
)


@router.get("/reminders")
def reminders(zone=Depends(life.get_zone)):
    today = life.today(zone)
    result = []
    with life.db() as c:
        import studio_tabs

        result.extend(life_admin.reminders(c, today))
        result.extend(studio_tabs.reminders(c, today))
        migrated_ids = studio_tabs.migrated_legacy_ids(c)
        for row in rows(c):
            if row["id"] in migrated_ids:
                continue
            fields = row["fields"]

            def add(tab, message):
                result.append(
                    dict(id=row["id"], title=row["title"], tab=tab, message=message)
                )

            if row["kind"] == "Decisions" and not fields["Review notes"].strip():
                due = date.fromisoformat(fields["Decision date"]) + timedelta(
                    days=int(fields["Review after"][:2])
                )
                if due <= today:
                    add("Lab", f"Review decision · {due}")
            if row["kind"] == "Contacts":
                last = fields["Last catch-up"]
                cadence = fields["Cadence (days)"]
                if cadence and (
                    not last or (today - date.fromisoformat(last)).days >= int(cadence)
                ):
                    add("People", "Time to catch up")
                if fields["Birthday"]:
                    birthday = date.fromisoformat(fields["Birthday"])
                    for offset in range(8):
                        day = today + timedelta(days=offset)
                        if (day.month, day.day) == (birthday.month, birthday.day):
                            add(
                                "People",
                                "Birthday today"
                                if not offset
                                else f"Birthday · {day:%b %d}",
                            )
    return result


forms["Contacts"] = {
    "Circle": "Family|Friend|Mentor|Colleague|Other",
    "Tags": "",
    "Last catch-up": "date",
    "Cadence (days)": "number",
    "Life notes": "",
    "Birthday": "date",
    "Gift ideas": "",
    "Interaction log": "",
}


class Entry(BaseModel):
    kind: str
    title: str = Field(max_length=500)
    fields: dict[str, str]


def rows(c):
    return [
        dict(dict(r), fields=json.loads(r["fields"]))
        for r in c.execute("SELECT * FROM workspace_entry ORDER BY id DESC")
    ]


@router.get("")
def index(zone=Depends(life.get_zone)):
    with life.db() as c:
        entries = rows(c)
    today = life.today(zone)
    return dict(entries=entries, sections=sections, forms=forms, today=today)


@router.post("")
def save(entry: Entry, id: int | None = None):
    spec = forms.get(entry.kind)
    if not spec or not entry.title.strip() or entry.fields.keys() != spec.keys():
        raise HTTPException(422, "Check title and fields")
    for key, rule in spec.items():
        value = entry.fields[key]
        if rule == "required-date" or (rule == "date" and value):
            try:
                if date.fromisoformat(value).year > 9998:
                    raise ValueError()
            except ValueError:
                raise HTTPException(422, "Check " + key)
        if (
            rule == "number"
            and value
            and not (
                value.isascii()
                and value.isdecimal()
                and len(value) <= 4
                and 1 <= int(value) <= 3650
            )
        ):
            raise HTTPException(422, "Choose 1–3650 days")
        if len(value) > 20000 or ("|" in rule and value not in rule.split("|")):
            raise HTTPException(422, "Check " + key)
    with life.db() as c:
        params = (entry.title.strip(), json.dumps(entry.fields), entry.kind)
        if id is None:
            id = c.execute(
                "INSERT INTO workspace_entry(title,fields,kind) VALUES(?,?,?)", params
            ).lastrowid
        elif not c.execute(
            "UPDATE workspace_entry SET title=?,fields=? WHERE kind=? AND id=?",
            (*params, id),
        ).rowcount:
            raise HTTPException(404, "Missing entry")
    return id


@router.delete("/{id}")
def remove(id: int):
    with life.db() as c:
        c.execute("DELETE FROM workspace_entry WHERE id=?", (id,))
    return True


@router.post("/{id}/promote")
def promote(id: int):
    with life.db() as c:
        c.execute(
            """INSERT INTO workspace_entry(kind,title,fields,source)
  SELECT 'Projects',title,?,id FROM workspace_entry WHERE id=? AND kind='Sparks'
  ON CONFLICT(source) DO NOTHING""",
            (json.dumps({"Status": "Active", "Next step": "", "Lessons": ""}), id),
        )
        row = c.execute(
            "SELECT id FROM workspace_entry WHERE source=?", (id,)
        ).fetchone()
        if not row:
            raise HTTPException(404, "Missing Spark")
        return row[0]
