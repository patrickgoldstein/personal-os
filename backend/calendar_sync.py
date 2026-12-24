"""Local-first read-only Apple Calendar & .ics schedule sync for the Today tab."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import threading

from fastapi import APIRouter, Depends, HTTPException, Query
import httpx
from pydantic import BaseModel, Field

import daily_life
import db as db_store

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/calendar")

CACHE_TTL_SECONDS = 300
APPLE_CALENDAR_TIMEOUT_SECONDS = 6.0
ICS_FETCH_TIMEOUT_SECONDS = 5.0
ICS_MAX_BYTES = 5 * 1024 * 1024
FOCUS_DAY_START_HOUR = 8
FOCUS_DAY_END_HOUR = 21
MIN_FREE_BLOCK_MINUTES = 30

CALENDAR_PALETTE = (
    "#587965",
    "#4d718f",
    "#916a37",
    "#6b5b95",
    "#2d7a68",
    "#a85c4c",
    "#4f6d7a",
    "#7a6a4f",
)

WINDOWS_TZ_MAP: dict[str, str] = {
    "Eastern Standard Time": "America/New_York",
    "US Eastern Standard Time": "America/New_York",
    "Central Standard Time": "America/Chicago",
    "Mountain Standard Time": "America/Denver",
    "US Mountain Standard Time": "America/Phoenix",
    "Pacific Standard Time": "America/Los_Angeles",
    "Alaskan Standard Time": "America/Anchorage",
    "Hawaiian Standard Time": "Pacific/Honolulu",
    "GMT Standard Time": "Europe/London",
    "UTC": "UTC",
    "Greenwich Standard Time": "UTC",
    "W. Europe Standard Time": "Europe/Berlin",
    "Central Europe Standard Time": "Europe/Budapest",
    "Romance Standard Time": "Europe/Paris",
    "Tokyo Standard Time": "Asia/Tokyo",
    "AUS Eastern Standard Time": "Australia/Sydney",
}

WEEKDAY_BYDAY_MAP: dict[str, int] = {
    "MO": 0,
    "TU": 1,
    "WE": 2,
    "TH": 3,
    "FR": 4,
    "SA": 5,
    "SU": 6,
}

HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
DURATION_RE = re.compile(
    r"^(?P<sign>[+-])?P(?:(?P<weeks>\d+)W)?(?:(?P<days>\d+)D)?"
    r"(?:T(?:(?P<hours>\d+)H)?(?:(?P<minutes>\d+)M)?(?:(?P<seconds>\d+)S)?)?$"
)

_SYNC_LOCK = threading.Lock()
_BG_SYNC_IN_FLIGHT: set[str] = set()


# ---------------------------------------------------------------------------
# JXA script: Fast EventKit primary path (<100ms) + Calendar.app fallback
# ---------------------------------------------------------------------------

_JXA_APPLE_CALENDAR_SCRIPT = r"""
function run(argv) {
  const startIso = argv[0];
  const endIso = argv[1];
  const skipJson = argv[2] || "[]";
  const budgetMs = Math.max(1500, parseInt(argv[3] || "5000", 10));
  const startedAt = Date.now();
  let skipSet = new Set();
  try {
    const parsed = JSON.parse(skipJson);
    if (Array.isArray(parsed)) {
      skipSet = new Set(parsed.map(String));
    }
  } catch (e) {}

  function colorFromCGColor(cgColor) {
    try {
      if (!cgColor) return "";
      const nsColor = $.NSColor.colorWithCGColor(cgColor);
      if (!nsColor) return "";
      const rgb = nsColor.colorUsingColorSpace($.NSColorSpace.sRGBColorSpace);
      if (!rgb) return "";
      const r = Math.max(0, Math.min(255, Math.round(rgb.redComponent * 255)));
      const g = Math.max(0, Math.min(255, Math.round(rgb.greenComponent * 255)));
      const b = Math.max(0, Math.min(255, Math.round(rgb.blueComponent * 255)));
      const hex = (n) => n.toString(16).padStart(2, "0");
      return "#" + hex(r) + hex(g) + hex(b);
    } catch (e) {
      return "";
    }
  }

  // Path 1: EventKit (native CoreData store, <100ms, expands recurring events + native colors)
  try {
    ObjC.import("EventKit");
    ObjC.import("Foundation");
    ObjC.import("AppKit");
    const authStatus = Number($.EKEventStore.authorizationStatusForEntityType($.EKEntityTypeEvent));
    // 3 === EKAuthorizationStatusFullAccess (macOS 14+) / EKAuthorizationStatusAuthorized
    if (authStatus === 3) {
      const store = $.EKEventStore.alloc.init;
      const startMs = Date.parse(startIso);
      const endMs = Date.parse(endIso);
      const nsStart = $.NSDate.dateWithTimeIntervalSince1970(startMs / 1000.0);
      const nsEnd = $.NSDate.dateWithTimeIntervalSince1970(endMs / 1000.0);
      const ekCalendars = store.calendarsForEntityType($.EKEntityTypeEvent);
      const calendars = [];
      const calColorMap = {};
      if (ekCalendars) {
        const count = Number(ekCalendars.count);
        for (let i = 0; i < count; i++) {
          const cal = ekCalendars.objectAtIndex(i);
          const name = ObjC.unwrap(cal.title) || "Calendar";
          const color = colorFromCGColor(cal.CGColor);
          calColorMap[name] = color;
          calendars.push({ name: name, color: color, source: "apple_calendar" });
        }
      }
      const pred = store.predicateForEventsWithStartDateEndDateCalendars(nsStart, nsEnd, $());
      const ekEvents = store.eventsMatchingPredicate(pred);
      const events = [];
      if (ekEvents) {
        const count = Number(ekEvents.count);
        for (let i = 0; i < count; i++) {
          const ev = ekEvents.objectAtIndex(i);
          const calTitle = ev.calendar ? (ObjC.unwrap(ev.calendar.title) || "Calendar") : "Calendar";
          const title = ObjC.unwrap(ev.title) || "(Untitled)";
          const sSec = Number(ev.startDate.timeIntervalSince1970);
          const eSec = Number(ev.endDate.timeIntervalSince1970);
          const allDay = Boolean(ev.allDay);
          const loc = ev.location ? (ObjC.unwrap(ev.location) || "") : "";
          const uid = ev.eventIdentifier ? (ObjC.unwrap(ev.eventIdentifier) || "") : "";
          events.push({
            id: uid ? ("ek:" + uid + ":" + Math.round(sSec)) : ("ek:" + calTitle + ":" + Math.round(sSec) + ":" + title),
            title: title,
            start: new Date(sSec * 1000).toISOString(),
            end: new Date(eSec * 1000).toISOString(),
            all_day: allDay,
            calendar: calTitle,
            calendar_color: calColorMap[calTitle] || "",
            location: loc,
            source: "apple_calendar"
          });
        }
      }
      return JSON.stringify({
        status: "ok",
        method: "eventkit",
        calendars: calendars,
        events: events
      });
    }
  } catch (e) {
    // Fall through to Calendar.app Automation
  }

  // Path 2: Calendar.app Automation fallback
  try {
    const calApp = Application("Calendar");
    const names = calApp.calendars.name();
    const calendars = [];
    const seenCal = new Set();
    for (let i = 0; i < names.length; i++) {
      const name = String(names[i] || "Calendar");
      if (!seenCal.has(name)) {
        seenCal.add(name);
        calendars.push({ name: name, color: "", source: "apple_calendar" });
      }
    }

    const startDate = new Date(startIso);
    const endDate = new Date(endIso);
    const events = [];
    let partial = false;

    for (let i = 0; i < names.length; i++) {
      const name = String(names[i] || "Calendar");
      if (skipSet.has(name)) continue;
      if (Date.now() - startedAt > budgetMs) {
        partial = true;
        break;
      }
      try {
        const calRef = calApp.calendars[i];
        const matched = calRef.events.whose({
          _and: [
            { startDate: { _lessThan: endDate } },
            { endDate: { _greaterThan: startDate } }
          ]
        });
        const count = matched.length;
        if (!count || count <= 0) continue;
        const summaries = matched.summary();
        const starts = matched.startDate();
        const ends = matched.endDate();
        const allDays = matched.alldayEvent();
        let locations = [];
        let uids = [];
        try { locations = matched.location(); } catch (e) {}
        try { uids = matched.uid(); } catch (e) {}
        for (let j = 0; j < summaries.length; j++) {
          const sVal = starts[j];
          const eVal = ends[j];
          if (!sVal || !eVal) continue;
          const sIso = new Date(sVal).toISOString();
          const eIso = new Date(eVal).toISOString();
          const title = String(summaries[j] || "(Untitled)");
          const uid = uids[j] ? String(uids[j]) : "";
          const loc = locations[j] ? String(locations[j]) : "";
          events.push({
            id: uid ? ("cal:" + uid + ":" + sIso) : ("cal:" + name + ":" + sIso + ":" + title),
            title: title,
            start: sIso,
            end: eIso,
            all_day: Boolean(allDays[j]),
            calendar: name,
            calendar_color: "",
            location: loc,
            source: "apple_calendar"
          });
        }
      } catch (e) {
        // Skip unreadable individual calendar cleanly
      }
    }

    return JSON.stringify({
      status: "ok",
      method: "calendar_app",
      partial: partial,
      calendars: calendars,
      events: events
    });
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    const lower = msg.toLowerCase();
    if (
      lower.indexOf("-1743") >= 0 ||
      lower.indexOf("not authorized") >= 0 ||
      lower.indexOf("not permitted") >= 0 ||
      lower.indexOf("permission") >= 0 ||
      lower.indexOf("privilege") >= 0
    ) {
      return JSON.stringify({
        status: "permission_needed",
        message: "macOS blocked access to Apple Calendar.",
        hint: "Allow Calendar access in System Settings -> Privacy & Security -> Calendars (or Automation -> Calendar), then click Try Sync — or paste a private .ics link in Settings."
      });
    }
    return JSON.stringify({
      status: "unavailable",
      message: "Apple Calendar could not be reached right now.",
      hint: "Open Calendar.app once or paste a private .ics calendar URL in Schedule settings."
    });
  }
}
"""


# ---------------------------------------------------------------------------
# Pydantic schemas
# ---------------------------------------------------------------------------


class IcsFeedInput(BaseModel):
    name: str = Field(default="", max_length=120)
    url: str = Field(min_length=1, max_length=2000)
    color: str = Field(default="", max_length=24)
    enabled: bool = True


class CalendarSettingsUpdate(BaseModel):
    auto_sync_enabled: bool | None = None
    disabled_calendars: list[str] | None = Field(default=None, max_length=200)
    enabled_calendars: list[str] | None = Field(default=None, max_length=200)
    ics_feeds: list[IcsFeedInput] | None = Field(default=None, max_length=20)


# ---------------------------------------------------------------------------
# Helpers: DB access, colors, URL validation, time formatting
# ---------------------------------------------------------------------------


def _db_path() -> Path:
    import app

    return Path(app.DB)


def _now_local(zone: ZoneInfo) -> datetime:
    return datetime.now(zone)


def _utcnow_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def calendar_color_for_name(name: str, explicit: str = "") -> str:
    cleaned = (explicit or "").strip()
    if cleaned and HEX_COLOR_RE.fullmatch(cleaned):
        return cleaned.lower()
    if cleaned.startswith("#") and len(cleaned) == 9 and HEX_COLOR_RE.fullmatch(cleaned[:7]):
        return cleaned[:7].lower()
    digest = hashlib.sha256((name or "Calendar").encode("utf-8")).digest()
    return CALENDAR_PALETTE[digest[0] % len(CALENDAR_PALETTE)]


def validate_ics_url(raw_url: str) -> str:
    cleaned = (raw_url or "").strip()
    if not cleaned:
        raise HTTPException(400, "Provide a valid http://, https://, or webcal:// calendar URL")
    parsed = urlparse(cleaned)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https", "webcal"):
        raise HTTPException(400, "Calendar URL must start with http://, https://, or webcal://")
    if not parsed.hostname or parsed.username or parsed.password:
        raise HTTPException(400, "Provide a valid calendar URL without embedded credentials")
    return cleaned


def _fetchable_ics_url(url: str) -> str:
    if url.lower().startswith("webcal://"):
        return "https://" + url[len("webcal://") :]
    return url


def _default_settings() -> dict[str, Any]:
    return {
        "auto_sync_enabled": True,
        "disabled_calendars": [],
        "ics_feeds": [],
    }


def load_settings(conn) -> dict[str, Any]:
    row = conn.execute("SELECT settings FROM calendar_settings WHERE id=1").fetchone()
    base = _default_settings()
    if not row:
        return base
    try:
        parsed = json.loads(row["settings"] or "{}")
    except ValueError:
        return base
    if not isinstance(parsed, dict):
        return base
    auto_sync = bool(parsed.get("auto_sync_enabled", True))
    disabled = [
        str(x).strip()
        for x in (parsed.get("disabled_calendars") or [])
        if str(x).strip()
    ]
    feeds: list[dict[str, Any]] = []
    for raw_feed in parsed.get("ics_feeds") or []:
        if not isinstance(raw_feed, dict):
            continue
        url = str(raw_feed.get("url") or "").strip()
        if not url:
            continue
        name = str(raw_feed.get("name") or "").strip()
        color = str(raw_feed.get("color") or "").strip()
        feeds.append(
            {
                "name": name,
                "url": url,
                "color": calendar_color_for_name(name or url, color) if color else "",
                "enabled": bool(raw_feed.get("enabled", True)),
            }
        )
    return {
        "auto_sync_enabled": auto_sync,
        "disabled_calendars": list(dict.fromkeys(disabled)),
        "ics_feeds": feeds,
    }


def save_settings(conn, settings: dict[str, Any]) -> None:
    conn.execute(
        """INSERT INTO calendar_settings(id, settings) VALUES(1, ?)
           ON CONFLICT(id) DO UPDATE SET settings=excluded.settings""",
        (json.dumps(settings),),
    )


def load_cache(conn) -> dict[str, Any] | None:
    row = conn.execute("SELECT payload, synced_at FROM calendar_cache WHERE id=1").fetchone()
    if not row:
        return None
    try:
        payload = json.loads(row["payload"] or "{}")
    except ValueError:
        return None
    if not isinstance(payload, dict):
        return None
    if not payload.get("synced_at"):
        payload["synced_at"] = row["synced_at"]
    return payload


def save_cache(conn, payload: dict[str, Any]) -> None:
    synced_at = str(payload.get("synced_at") or _utcnow_iso())
    payload = {**payload, "synced_at": synced_at}
    conn.execute(
        """INSERT INTO calendar_cache(id, payload, synced_at) VALUES(1, ?, ?)
           ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, synced_at=excluded.synced_at""",
        (json.dumps(payload), synced_at),
    )


def _parse_iso_dt(raw: str, fallback_zone: ZoneInfo) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=fallback_zone)
    return dt


def _cache_is_fresh(cache: dict[str, Any], now_utc: datetime, ttl_seconds: int = CACHE_TTL_SECONDS) -> bool:
    synced_raw = cache.get("synced_at")
    if not synced_raw:
        return False
    parsed = _parse_iso_dt(str(synced_raw), timezone.utc)
    if parsed is None:
        return False
    age = (now_utc - parsed.astimezone(timezone.utc)).total_seconds()
    return 0 <= age < ttl_seconds


def _format_clock_time(dt: datetime) -> str:
    hour = dt.hour % 12 or 12
    meridiem = "AM" if dt.hour < 12 else "PM"
    return f"{hour}:{dt.minute:02d} {meridiem}"


def _format_duration_label(minutes: int) -> str:
    if minutes < 60:
        return f"{minutes}m"
    hours, rem = divmod(minutes, 60)
    if rem == 0:
        return f"{hours}h"
    return f"{hours}h {rem}m"


# ---------------------------------------------------------------------------
# RFC 5545 .ics parser (stdlib only)
# ---------------------------------------------------------------------------


def _unescape_ics_text(value: str) -> str:
    out: list[str] = []
    i = 0
    n = len(value)
    while i < n:
        ch = value[i]
        if ch == "\\" and i + 1 < n:
            nxt = value[i + 1]
            if nxt in ("n", "N"):
                out.append("\n")
            elif nxt in (",", ";", "\\"):
                out.append(nxt)
            else:
                out.append(nxt)
            i += 2
            continue
        out.append(ch)
        i += 1
    return "".join(out).strip()


def _resolve_ics_zone(tzid: str | None, fallback: ZoneInfo) -> ZoneInfo:
    if not tzid:
        return fallback
    cleaned = tzid.strip().strip('"')
    if cleaned in WINDOWS_TZ_MAP:
        cleaned = WINDOWS_TZ_MAP[cleaned]
    try:
        return ZoneInfo(cleaned)
    except (ZoneInfoNotFoundError, KeyError, ValueError):
        return fallback


def _parse_ics_datetime(
    raw_value: str,
    params: dict[str, str],
    fallback_zone: ZoneInfo,
) -> tuple[datetime | None, bool]:
    val = (raw_value or "").strip()
    if not val:
        return None, False
    is_date_only = params.get("VALUE", "").upper() == "DATE" or (len(val) == 8 and val.isdigit())
    if is_date_only:
        try:
            d = date(int(val[0:4]), int(val[4:6]), int(val[6:8]))
            return datetime.combine(d, time(0, 0), tzinfo=fallback_zone), True
        except ValueError:
            return None, True

    is_utc = val.endswith("Z")
    core = val[:-1] if is_utc else val
    if len(core) >= 15:
        fmt, expected_len = "%Y%m%dT%H%M%S", 15
    else:
        fmt, expected_len = "%Y%m%dT%H%M", 13
    try:
        naive = datetime.strptime(core[:expected_len], fmt)
    except ValueError:
        return None, False

    if is_utc:
        return naive.replace(tzinfo=timezone.utc).astimezone(fallback_zone), False
    tz = _resolve_ics_zone(params.get("TZID"), fallback_zone)
    return naive.replace(tzinfo=tz).astimezone(fallback_zone), False


def _parse_ics_duration(raw: str) -> timedelta | None:
    m = DURATION_RE.fullmatch((raw or "").strip().upper())
    if not m:
        return None
    sign = -1 if m.group("sign") == "-" else 1
    td = timedelta(
        weeks=int(m.group("weeks") or 0),
        days=int(m.group("days") or 0),
        hours=int(m.group("hours") or 0),
        minutes=int(m.group("minutes") or 0),
        seconds=int(m.group("seconds") or 0),
    )
    return td * sign


def _add_months(dt: datetime, months: int) -> datetime:
    total = (dt.year * 12 + (dt.month - 1)) + months
    year, month_idx = divmod(total, 12)
    month = month_idx + 1
    # Clamp day to valid end of month
    next_month_first = date(year + (month // 12), (month % 12) + 1, 1)
    max_day = (next_month_first - timedelta(days=1)).day
    return dt.replace(year=year, month=month, day=min(dt.day, max_day))


def _expand_rrule(
    dtstart: datetime,
    duration: timedelta,
    rrule_raw: str,
    exdates: set[datetime],
    window_start: datetime,
    window_end: datetime,
    zone: ZoneInfo,
) -> list[tuple[datetime, datetime]]:
    parts: dict[str, str] = {}
    for item in rrule_raw.split(";"):
        if "=" in item:
            k, v = item.split("=", 1)
            parts[k.strip().upper()] = v.strip().upper()

    freq = parts.get("FREQ", "")
    if freq not in ("DAILY", "WEEKLY", "MONTHLY"):
        return [(dtstart, dtstart + duration)]

    try:
        interval = max(1, int(parts.get("INTERVAL", "1")))
    except ValueError:
        interval = 1

    max_count: int | None = None
    if "COUNT" in parts:
        try:
            max_count = max(1, int(parts["COUNT"]))
        except ValueError:
            max_count = None

    until_dt: datetime | None = None
    if "UNTIL" in parts:
        parsed_until, until_is_date = _parse_ics_datetime(parts["UNTIL"], {}, zone)
        if parsed_until is not None:
            until_dt = parsed_until + timedelta(days=1) - timedelta(seconds=1) if until_is_date else parsed_until

    effective_end = min(window_end, until_dt) if until_dt is not None else window_end
    if dtstart > effective_end:
        return []

    bydays: list[int] = []
    if "BYDAY" in parts:
        for tok in parts["BYDAY"].split(","):
            code = tok[-2:]
            if code in WEEKDAY_BYDAY_MAP:
                bydays.append(WEEKDAY_BYDAY_MAP[code])
        bydays = sorted(set(bydays))

    occurrences: list[tuple[datetime, datetime]] = []
    emitted_count = 0
    hard_cap = 2000

    def _consider(candidate: datetime) -> bool:
        nonlocal emitted_count
        if candidate < dtstart:
            return True
        if until_dt is not None and candidate > until_dt:
            return False
        emitted_count += 1
        if max_count is not None and emitted_count > max_count:
            return False
        if candidate > window_end:
            return False
        if candidate in exdates:
            return True
        cand_end = candidate + duration
        if cand_end > window_start and candidate < window_end:
            occurrences.append((candidate, cand_end))
        return True

    if freq == "DAILY":
        step = timedelta(days=interval)
        cur = dtstart
        if cur < window_start - duration and max_count is None:
            skip_steps = max(0, int(((window_start - duration) - cur) // step) - 1)
            cur = cur + step * skip_steps
        for _ in range(hard_cap):
            if not _consider(cur):
                break
            cur = cur + step
    elif freq == "WEEKLY":
        days_list = bydays or [dtstart.weekday()]
        week_monday = dtstart - timedelta(days=dtstart.weekday())
        step_weeks = timedelta(weeks=interval)
        if week_monday < window_start - timedelta(days=7) - duration and max_count is None:
            skip_weeks = max(0, int(((window_start - timedelta(days=7) - duration) - week_monday) // step_weeks) - 1)
            week_monday = week_monday + step_weeks * skip_weeks
        stop = False
        for _ in range(hard_cap):
            for wd in days_list:
                cand = week_monday + timedelta(days=wd)
                cand = cand.replace(
                    hour=dtstart.hour,
                    minute=dtstart.minute,
                    second=dtstart.second,
                    microsecond=dtstart.microsecond,
                )
                if not _consider(cand):
                    stop = True
                    break
            if stop or week_monday > effective_end:
                break
            week_monday = week_monday + step_weeks
    elif freq == "MONTHLY":
        for idx in range(hard_cap):
            cand = _add_months(dtstart, idx * interval)
            if not _consider(cand):
                break

    return occurrences


def parse_ics_content(
    ics_text: str,
    *,
    zone: ZoneInfo,
    window_start: datetime,
    window_end: datetime,
    default_calendar_name: str = "iCal",
    default_color: str = "",
) -> tuple[dict[str, str], list[dict[str, Any]]]:
    """Parse RFC 5545 .ics text into (calendar_meta, normalized_events) within [window_start, window_end]."""
    normalized_text = (ics_text or "").replace("\r\n", "\n").replace("\r", "\n")
    unfolded_lines: list[str] = []
    for raw_line in normalized_text.split("\n"):
        if raw_line.startswith((" ", "\t")) and unfolded_lines:
            unfolded_lines[-1] += raw_line[1:]
        else:
            unfolded_lines.append(raw_line)

    cal_name = default_calendar_name.strip() or "iCal"
    cal_color = default_color.strip()
    events: list[dict[str, Any]] = []

    in_event = False
    in_subcomponent = 0
    props: list[tuple[str, dict[str, str], str]] = []

    def _parse_prop_line(line: str) -> tuple[str, dict[str, str], str] | None:
        if ":" not in line:
            return None
        left, value = line.split(":", 1)
        segments = left.split(";")
        name = segments[0].strip().upper()
        params: dict[str, str] = {}
        for seg in segments[1:]:
            if "=" in seg:
                pk, pv = seg.split("=", 1)
                params[pk.strip().upper()] = pv.strip().strip('"')
        return name, params, value

    def _flush_event(ev_props: list[tuple[str, dict[str, str], str]]) -> None:
        uid = ""
        summary = "(Untitled)"
        location = ""
        status = ""
        dtstart_raw: tuple[str, dict[str, str]] | None = None
        dtend_raw: tuple[str, dict[str, str]] | None = None
        duration_raw: str | None = None
        rrule_raw: str | None = None
        exdates: set[datetime] = set()

        for pname, pparams, pval in ev_props:
            if pname == "UID":
                uid = pval.strip()
            elif pname == "SUMMARY":
                summary = _unescape_ics_text(pval) or "(Untitled)"
            elif pname == "LOCATION":
                location = _unescape_ics_text(pval)
            elif pname == "STATUS":
                status = pval.strip().upper()
            elif pname == "DTSTART":
                dtstart_raw = (pval, pparams)
            elif pname == "DTEND":
                dtend_raw = (pval, pparams)
            elif pname == "DURATION":
                duration_raw = pval.strip()
            elif pname == "RRULE":
                rrule_raw = pval.strip()
            elif pname == "EXDATE":
                for piece in pval.split(","):
                    ex_dt, _ = _parse_ics_datetime(piece, pparams, zone)
                    if ex_dt is not None:
                        exdates.add(ex_dt)

        if status == "CANCELLED" or dtstart_raw is None:
            return

        start_dt, all_day = _parse_ics_datetime(dtstart_raw[0], dtstart_raw[1], zone)
        if start_dt is None:
            return

        end_dt: datetime | None = None
        if dtend_raw is not None:
            end_dt, _ = _parse_ics_datetime(dtend_raw[0], dtend_raw[1], zone)
        elif duration_raw:
            td = _parse_ics_duration(duration_raw)
            if td is not None and td > timedelta(0):
                end_dt = start_dt + td

        if end_dt is None or end_dt <= start_dt:
            end_dt = start_dt + (timedelta(days=1) if all_day else timedelta(hours=1))

        dur = end_dt - start_dt
        if rrule_raw:
            spans = _expand_rrule(start_dt, dur, rrule_raw, exdates, window_start, window_end, zone)
        else:
            spans = [(start_dt, end_dt)] if (end_dt > window_start and start_dt < window_end) else []

        resolved_color = calendar_color_for_name(cal_name, cal_color)
        for occ_start, occ_end in spans:
            base_id = uid or hashlib.sha1(f"{cal_name}:{summary}:{occ_start.isoformat()}".encode("utf-8")).hexdigest()[:12]
            events.append(
                {
                    "id": f"ics:{base_id}:{occ_start.isoformat()}",
                    "title": summary,
                    "start": occ_start.astimezone(zone).isoformat(),
                    "end": occ_end.astimezone(zone).isoformat(),
                    "all_day": all_day,
                    "calendar": cal_name,
                    "calendar_color": resolved_color,
                    "location": location,
                    "source": "ics",
                }
            )

    for line in unfolded_lines:
        stripped = line.strip()
        if not stripped:
            continue
        upper = stripped.upper()
        if upper == "BEGIN:VEVENT":
            in_event = True
            in_subcomponent = 0
            props = []
            continue
        if upper == "END:VEVENT":
            if in_event:
                _flush_event(props)
            in_event = False
            in_subcomponent = 0
            props = []
            continue
        if in_event:
            if upper.startswith("BEGIN:"):
                in_subcomponent += 1
                continue
            if upper.startswith("END:"):
                in_subcomponent = max(0, in_subcomponent - 1)
                continue
            if in_subcomponent > 0:
                continue
            parsed = _parse_prop_line(line)
            if parsed is not None:
                props.append(parsed)
        else:
            parsed = _parse_prop_line(line)
            if parsed is not None:
                pname, _, pval = parsed
                if pname == "X-WR-CALNAME" and not default_calendar_name.strip():
                    cal_name = _unescape_ics_text(pval) or cal_name
                elif pname == "X-WR-CALNAME" and default_calendar_name.strip() == "iCal":
                    cal_name = _unescape_ics_text(pval) or cal_name
                elif pname == "X-APPLE-CALENDAR-COLOR" and not cal_color:
                    cal_color = pval.strip()

    cal_meta = {
        "name": cal_name,
        "color": calendar_color_for_name(cal_name, cal_color),
        "source": "ics",
    }
    return cal_meta, events


def fetch_ics_feed(
    feed: dict[str, Any],
    *,
    zone: ZoneInfo,
    window_start: datetime,
    window_end: datetime,
    timeout: float = ICS_FETCH_TIMEOUT_SECONDS,
) -> tuple[dict[str, str], list[dict[str, Any]]]:
    """Fetch and parse a single configured .ics URL with strict timeout and size cap."""
    fetch_url = _fetchable_ics_url(str(feed["url"]))
    resp = httpx.get(
        fetch_url,
        timeout=timeout,
        follow_redirects=True,
        headers={"User-Agent": "PersonalOS-Calendar/1.0"},
    )
    resp.raise_for_status()
    raw_bytes = resp.content
    if len(raw_bytes) > ICS_MAX_BYTES:
        raise ValueError("ICS feed exceeds 5 MB size limit")
    text = raw_bytes.decode("utf-8", errors="replace")
    return parse_ics_content(
        text,
        zone=zone,
        window_start=window_start,
        window_end=window_end,
        default_calendar_name=str(feed.get("name") or "").strip() or "iCal",
        default_color=str(feed.get("color") or "").strip(),
    )


# ---------------------------------------------------------------------------
# Local macOS Apple Calendar reader
# ---------------------------------------------------------------------------


def fetch_apple_calendar(
    *,
    window_start: datetime,
    window_end: datetime,
    skip_calendars: list[str] | None = None,
    timeout: float = APPLE_CALENDAR_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """Read macOS Apple Calendar locally via JXA (EventKit primary, Calendar.app fallback)."""
    if sys.platform != "darwin":
        return {
            "status": "unconfigured",
            "message": "Local Apple Calendar sync is available on macOS.",
            "hint": "Paste a private .ics or webcal:// calendar URL in Schedule settings to sync on any platform.",
            "calendars": [],
            "events": [],
        }

    budget_ms = max(1500, int((timeout - 0.8) * 1000))
    cmd = [
        "osascript",
        "-l",
        "JavaScript",
        "-e",
        _JXA_APPLE_CALENDAR_SCRIPT,
        window_start.astimezone(timezone.utc).isoformat(),
        window_end.astimezone(timezone.utc).isoformat(),
        json.dumps(skip_calendars or []),
        str(budget_ms),
    ]
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except FileNotFoundError:
        return {
            "status": "unavailable",
            "message": "macOS osascript runtime was not found.",
            "hint": "Paste a private .ics or webcal:// URL in Schedule settings.",
            "calendars": [],
            "events": [],
        }
    except subprocess.TimeoutExpired:
        discovered_cals: list[dict[str, str]] = []
        try:
            probe = subprocess.run(
                [
                    "osascript",
                    "-l",
                    "JavaScript",
                    "-e",
                    'JSON.stringify(Application("Calendar").calendars.name())',
                ],
                capture_output=True,
                text=True,
                timeout=1.5,
                check=False,
            )
            if probe.returncode == 0 and probe.stdout.strip():
                names = json.loads(probe.stdout.strip())
                if isinstance(names, list):
                    for raw_name in names:
                        cname = str(raw_name or "").strip()
                        if cname and not any(c["name"] == cname for c in discovered_cals):
                            discovered_cals.append(
                                {
                                    "name": cname,
                                    "color": calendar_color_for_name(cname),
                                    "source": "apple_calendar",
                                }
                            )
        except Exception:
            pass
        return {
            "status": "unavailable",
            "message": "Apple Calendar took too long to respond.",
            "hint": "Grant Full Calendar access in System Settings -> Privacy & Security -> Calendars for instant native sync, hide large calendars in Settings, or paste an .ics link.",
            "calendars": discovered_cals,
            "events": [],
        }

    stdout = (proc.stdout or "").strip()
    stderr = (proc.stderr or "").strip()
    combined_err = f"{stderr} {stdout}".lower()

    if proc.returncode != 0:
        if any(tok in combined_err for tok in ("-1743", "not authorized", "not permitted", "permission", "assistive")):
            return {
                "status": "permission_needed",
                "message": "macOS needs permission to read Apple Calendar.",
                "hint": "Allow Calendar access in System Settings -> Privacy & Security -> Calendars (or Automation -> Calendar), then click Try Sync — or add a private .ics URL.",
                "calendars": [],
                "events": [],
            }
        return {
            "status": "unavailable",
            "message": "Could not read Apple Calendar right now.",
            "hint": "Make sure Calendar.app is available on this Mac, or add a private .ics link in Settings.",
            "calendars": [],
            "events": [],
        }

    try:
        data = json.loads(stdout)
    except ValueError:
        return {
            "status": "unavailable",
            "message": "Received an unexpected response from Apple Calendar.",
            "hint": "Click Refresh to retry, or paste a private .ics link in Settings.",
            "calendars": [],
            "events": [],
        }

    if not isinstance(data, dict):
        return {
            "status": "unavailable",
            "message": "Received an unexpected response from Apple Calendar.",
            "hint": "Click Refresh to retry, or paste a private .ics link in Settings.",
            "calendars": [],
            "events": [],
        }

    status = str(data.get("status") or "unavailable")
    calendars: list[dict[str, str]] = []
    for c in data.get("calendars") or []:
        if not isinstance(c, dict):
            continue
        cname = str(c.get("name") or "").strip()
        if not cname:
            continue
        calendars.append(
            {
                "name": cname,
                "color": calendar_color_for_name(cname, str(c.get("color") or "")),
                "source": "apple_calendar",
            }
        )

    events: list[dict[str, Any]] = []
    for ev in data.get("events") or []:
        if not isinstance(ev, dict):
            continue
        cname = str(ev.get("calendar") or "Calendar").strip() or "Calendar"
        events.append(
            {
                "id": str(ev.get("id") or ""),
                "title": str(ev.get("title") or "(Untitled)").strip() or "(Untitled)",
                "start": str(ev.get("start") or ""),
                "end": str(ev.get("end") or ""),
                "all_day": bool(ev.get("all_day", False)),
                "calendar": cname,
                "calendar_color": calendar_color_for_name(cname, str(ev.get("calendar_color") or "")),
                "location": str(ev.get("location") or "").strip(),
                "source": "apple_calendar",
            }
        )

    return {
        "status": status,
        "message": str(data.get("message") or ""),
        "hint": str(data.get("hint") or ""),
        "calendars": calendars,
        "events": events,
    }


# ---------------------------------------------------------------------------
# Deterministic fixture provider (PERSONAL_OS_CALENDAR_FIXTURE)
# ---------------------------------------------------------------------------


def _load_fixture_payload(zone: ZoneInfo, now: datetime) -> dict[str, Any] | None:
    raw = os.environ.get("PERSONAL_OS_CALENDAR_FIXTURE", "").strip()
    if not raw:
        return None

    try:
        if raw.startswith("{"):
            data = json.loads(raw)
        else:
            candidate_path = Path(raw)
            if candidate_path.is_file():
                data = json.loads(candidate_path.read_text(encoding="utf-8"))
            else:
                data = json.loads(raw)
    except Exception:
        logger.warning("Failed to parse PERSONAL_OS_CALENDAR_FIXTURE", exc_info=True)
        return {
            "status": "unavailable",
            "source": "fixture",
            "message": "Calendar fixture could not be parsed.",
            "hint": "Check PERSONAL_OS_CALENDAR_FIXTURE JSON syntax.",
            "calendars": [],
            "events": [],
        }

    if not isinstance(data, dict):
        return None

    status = str(data.get("status") or "ok")
    today_date = now.date()

    calendars: list[dict[str, str]] = []
    cal_color_lookup: dict[str, str] = {}
    for c in data.get("calendars") or []:
        if isinstance(c, str):
            name = c.strip()
            color = calendar_color_for_name(name)
        elif isinstance(c, dict):
            name = str(c.get("name") or "").strip()
            color = calendar_color_for_name(name, str(c.get("color") or ""))
        else:
            continue
        if not name:
            continue
        cal_color_lookup[name] = color
        calendars.append({"name": name, "color": color, "source": "fixture"})

    events: list[dict[str, Any]] = []
    for idx, ev in enumerate(data.get("events") or []):
        if not isinstance(ev, dict):
            continue
        cal_name = str(ev.get("calendar") or "Calendar").strip() or "Calendar"
        cal_color = calendar_color_for_name(
            cal_name,
            str(ev.get("calendar_color") or cal_color_lookup.get(cal_name) or ""),
        )
        all_day = bool(ev.get("all_day", False))

        if "start" in ev and "end" in ev:
            start_dt = _parse_iso_dt(str(ev["start"]), zone)
            end_dt = _parse_iso_dt(str(ev["end"]), zone)
        else:
            day_offset = int(ev.get("day_offset", 0))
            target_day = today_date + timedelta(days=day_offset)
            if all_day:
                span_days = max(1, int(ev.get("span_days", 1)))
                start_dt = datetime.combine(target_day, time(0, 0), tzinfo=zone)
                end_dt = datetime.combine(target_day + timedelta(days=span_days), time(0, 0), tzinfo=zone)
            else:
                sh, sm = (int(p) for p in str(ev.get("start_time", "09:00")).split(":")[:2])
                eh, em = (int(p) for p in str(ev.get("end_time", "10:00")).split(":")[:2])
                start_dt = datetime.combine(target_day, time(sh, sm), tzinfo=zone)
                end_dt = datetime.combine(target_day, time(eh, em), tzinfo=zone)
                if end_dt <= start_dt:
                    end_dt = start_dt + timedelta(hours=1)

        if start_dt is None or end_dt is None:
            continue

        title = str(ev.get("title") or "(Untitled)").strip() or "(Untitled)"
        events.append(
            {
                "id": str(ev.get("id") or f"fixture-{idx + 1}"),
                "title": title,
                "start": start_dt.astimezone(zone).isoformat(),
                "end": end_dt.astimezone(zone).isoformat(),
                "all_day": all_day,
                "calendar": cal_name,
                "calendar_color": cal_color,
                "location": str(ev.get("location") or "").strip(),
                "source": "fixture",
            }
        )

    return {
        "status": status,
        "source": str(data.get("source") or "fixture"),
        "message": str(data.get("message") or ""),
        "hint": str(data.get("hint") or ""),
        "calendars": calendars,
        "events": events,
    }


# ---------------------------------------------------------------------------
# Sync orchestrator + projection + free-focus block computation
# ---------------------------------------------------------------------------


def sync_calendar_snapshot(
    *,
    settings: dict[str, Any],
    zone: ZoneInfo,
    now: datetime | None = None,
    days: int = 7,
    month_start: date | None = None,
) -> dict[str, Any]:
    """Fetch fresh calendar data from fixture / Apple Calendar / .ics feeds."""
    current = (now or _now_local(zone)).astimezone(zone)
    today_start = datetime.combine(month_start or current.date(), time(0, 0), tzinfo=zone)
    window_start = today_start - timedelta(days=1)
    window_end = today_start + timedelta(days=max(days, 15) + 1)

    calendars: list[dict[str, str]] = []
    events: list[dict[str, Any]] = []
    sources_used: list[str] = []
    status = "unconfigured"
    message = ""
    hint = ""

    fixture = _load_fixture_payload(zone, current)
    if fixture is not None:
        status = fixture["status"]
        message = fixture.get("message") or ""
        hint = fixture.get("hint") or ""
        calendars.extend(fixture.get("calendars") or [])
        events.extend(fixture.get("events") or [])
        sources_used.append(fixture.get("source") or "fixture")
    else:
        if settings.get("auto_sync_enabled", True):
            apple_res = fetch_apple_calendar(
                window_start=window_start,
                window_end=window_end,
                skip_calendars=list(settings.get("disabled_calendars") or []),
            )
            status = apple_res.get("status") or "unavailable"
            message = apple_res.get("message") or ""
            hint = apple_res.get("hint") or ""
            if status == "ok":
                sources_used.append("apple_calendar")
                calendars.extend(apple_res.get("calendars") or [])
                events.extend(apple_res.get("events") or [])
        else:
            status = "unconfigured"
            message = "Local Apple Calendar auto-sync is turned off."
            hint = "Enable Apple Calendar auto-sync or add an .ics calendar feed in Settings."

    # Also fetch any enabled .ics feeds
    ics_feeds = [f for f in (settings.get("ics_feeds") or []) if f.get("enabled", True)]
    ics_errors: list[str] = []
    ics_success = False
    for feed in ics_feeds:
        try:
            cal_meta, feed_events = fetch_ics_feed(
                feed,
                zone=zone,
                window_start=window_start,
                window_end=window_end,
            )
            calendars.append(cal_meta)
            events.extend(feed_events)
            ics_success = True
        except Exception as exc:
            label = feed.get("name") or feed.get("url")
            logger.debug("ICS feed fetch failed for %s: %s", label, exc)
            ics_errors.append(f"{label}")

    if ics_success:
        sources_used.append("ics")
        if status != "ok":
            status = "ok"
            message = ""
            hint = ""
    elif ics_feeds and status != "ok" and not sources_used:
        status = "unavailable"
        message = f"Could not fetch .ics feed ({', '.join(ics_errors[:2])})."
        hint = "Verify the .ics URL is reachable and starts with https:// or webcal://."

    # Determine source label
    unique_sources = list(dict.fromkeys(sources_used))
    if len(unique_sources) > 1:
        source = "combined"
    elif len(unique_sources) == 1:
        source = unique_sources[0]
    elif ics_feeds:
        source = "ics"
    else:
        source = "apple_calendar"

    # Deduplicate discovered calendars preserving order
    dedup_cals: list[dict[str, str]] = []
    seen_cal_names: set[str] = set()
    for c in calendars:
        name = str(c.get("name") or "").strip()
        if not name or name in seen_cal_names:
            continue
        seen_cal_names.add(name)
        dedup_cals.append(
            {
                "name": name,
                "color": calendar_color_for_name(name, str(c.get("color") or "")),
                "source": str(c.get("source") or source),
            }
        )
    for ev in events:
        name = str(ev.get("calendar") or "").strip()
        if name and name not in seen_cal_names:
            seen_cal_names.add(name)
            dedup_cals.append(
                {
                    "name": name,
                    "color": calendar_color_for_name(name, str(ev.get("calendar_color") or "")),
                    "source": str(ev.get("source") or source),
                }
            )

    return {
        "status": status,
        "source": source,
        "message": message,
        "hint": hint,
        "calendars": dedup_cals,
        "events": events,
        "synced_at": _utcnow_iso(),
    }


def compute_free_blocks(
    *,
    today_events: list[dict[str, Any]],
    now: datetime,
    zone: ZoneInfo,
    focus_start_hour: int = FOCUS_DAY_START_HOUR,
    focus_end_hour: int = FOCUS_DAY_END_HOUR,
    min_minutes: int = MIN_FREE_BLOCK_MINUTES,
) -> list[dict[str, Any]]:
    """Compute open focus windows remaining today between focus_start_hour and focus_end_hour."""
    local_now = now.astimezone(zone)
    day = local_now.date()
    focus_start = datetime.combine(day, time(focus_start_hour, 0), tzinfo=zone)
    focus_end = datetime.combine(day, time(focus_end_hour, 0), tzinfo=zone)

    # Round current time up to the nearest 5-minute mark for clean human-readable blocks
    rounded_now = local_now.replace(second=0, microsecond=0)
    if local_now.second > 0 or local_now.microsecond > 0:
        rounded_now += timedelta(minutes=1)
    rem_mod = rounded_now.minute % 5
    if rem_mod != 0:
        rounded_now += timedelta(minutes=(5 - rem_mod))

    cursor = max(focus_start, rounded_now)
    if cursor >= focus_end:
        return []

    # Collect busy timed intervals overlapping [cursor, focus_end]
    intervals: list[tuple[datetime, datetime]] = []
    for ev in today_events:
        if ev.get("all_day"):
            continue
        s = _parse_iso_dt(str(ev.get("start") or ""), zone)
        e = _parse_iso_dt(str(ev.get("end") or ""), zone)
        if s is None or e is None:
            continue
        s = s.astimezone(zone)
        e = e.astimezone(zone)
        if e <= cursor or s >= focus_end:
            continue
        intervals.append((max(s, cursor), min(e, focus_end)))

    intervals.sort(key=lambda pair: (pair[0], pair[1]))
    merged: list[tuple[datetime, datetime]] = []
    for s, e in intervals:
        if merged and s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))

    blocks: list[dict[str, Any]] = []
    pos = cursor
    for bs, be in merged:
        if bs > pos:
            mins = int((bs - pos).total_seconds() // 60)
            if mins >= min_minutes:
                blocks.append(
                    {
                        "start": pos.isoformat(),
                        "end": bs.isoformat(),
                        "duration_minutes": mins,
                        "label": f"{_format_clock_time(pos)} – {_format_clock_time(bs)} ({_format_duration_label(mins)})",
                    }
                )
        pos = max(pos, be)

    if focus_end > pos:
        mins = int((focus_end - pos).total_seconds() // 60)
        if mins >= min_minutes:
            blocks.append(
                {
                    "start": pos.isoformat(),
                    "end": focus_end.isoformat(),
                    "duration_minutes": mins,
                    "label": f"{_format_clock_time(pos)} – {_format_clock_time(focus_end)} ({_format_duration_label(mins)})",
                }
            )

    return blocks


def _event_overlaps_day(
    ev: dict[str, Any],
    day: date,
    zone: ZoneInfo,
) -> tuple[bool, datetime | None, datetime | None]:
    s = _parse_iso_dt(str(ev.get("start") or ""), zone)
    e = _parse_iso_dt(str(ev.get("end") or ""), zone)
    if s is None or e is None:
        return False, None, None
    s_loc = s.astimezone(zone)
    e_loc = e.astimezone(zone)
    if ev.get("all_day"):
        start_d = s_loc.date()
        end_d = e_loc.date()
        if end_d <= start_d:
            return day == start_d, s_loc, e_loc
        # RFC 5545 / EventKit all-day end is either next-day 00:00 (exclusive) or same-day 23:59:59 (inclusive)
        if e_loc.hour == 0 and e_loc.minute == 0 and e_loc.second == 0:
            return start_d <= day < end_d, s_loc, e_loc
        return start_d <= day <= end_d, s_loc, e_loc

    day_start = datetime.combine(day, time(0, 0), tzinfo=zone)
    day_end = day_start + timedelta(days=1)
    return (s_loc < day_end and e_loc > day_start), s_loc, e_loc


def project_schedule(
    *,
    snapshot: dict[str, Any],
    settings: dict[str, Any],
    zone: ZoneInfo,
    now: datetime | None = None,
    days: int = 7,
) -> dict[str, Any]:
    """Build the Today + 6-day lookahead API response from a raw snapshot + settings."""
    local_now = (now or _now_local(zone)).astimezone(zone)
    today_date = local_now.date()
    clamped_days = max(1, min(int(days), 31))
    disabled_set = set(settings.get("disabled_calendars") or [])

    calendars_out: list[dict[str, Any]] = []
    seen_cals: set[str] = set()
    for c in snapshot.get("calendars") or []:
        name = str(c.get("name") or "").strip()
        if not name or name in seen_cals:
            continue
        seen_cals.add(name)
        calendars_out.append(
            {
                "name": name,
                "color": calendar_color_for_name(name, str(c.get("color") or "")),
                "source": str(c.get("source") or snapshot.get("source") or "apple_calendar"),
                "enabled": name not in disabled_set,
            }
        )

    raw_events = snapshot.get("events") or []
    visible_events = [
        ev for ev in raw_events if str(ev.get("calendar") or "").strip() not in disabled_set
    ]

    # Build today_events
    today_events: list[dict[str, Any]] = []
    for ev in visible_events:
        overlaps, s_loc, e_loc = _event_overlaps_day(ev, today_date, zone)
        if not overlaps or s_loc is None or e_loc is None:
            continue
        all_day = bool(ev.get("all_day", False))
        cal_name = str(ev.get("calendar") or "Calendar").strip() or "Calendar"
        is_past = False if all_day else (e_loc <= local_now)
        is_now = False if all_day else (s_loc <= local_now < e_loc)
        today_events.append(
            {
                "id": str(ev.get("id") or ""),
                "title": str(ev.get("title") or "(Untitled)"),
                "start": s_loc.isoformat(),
                "end": e_loc.isoformat(),
                "all_day": all_day,
                "calendar": cal_name,
                "calendar_color": calendar_color_for_name(cal_name, str(ev.get("calendar_color") or "")),
                "location": str(ev.get("location") or ""),
                "source": str(ev.get("source") or snapshot.get("source") or "apple_calendar"),
                "is_past": is_past,
                "is_now": is_now,
            }
        )

    today_events.sort(
        key=lambda e: (
            0 if e["all_day"] else 1,
            e["start"],
            e["end"],
            e["title"].lower(),
        )
    )

    next_event = next((e for e in today_events if e["is_now"]), None)
    if next_event is None:
        next_event = next((e for e in today_events if not e["all_day"] and not e["is_past"]), None)

    free_blocks = compute_free_blocks(today_events=today_events, now=local_now, zone=zone)

    # Build upcoming_days (next days-1 days)
    upcoming_days: list[dict[str, Any]] = []
    for offset in range(1, clamped_days):
        target_day = today_date + timedelta(days=offset)
        day_events: list[dict[str, Any]] = []
        for ev in visible_events:
            overlaps, s_loc, e_loc = _event_overlaps_day(ev, target_day, zone)
            if not overlaps or s_loc is None or e_loc is None:
                continue
            cal_name = str(ev.get("calendar") or "Calendar").strip() or "Calendar"
            day_events.append(
                {
                    "id": str(ev.get("id") or ""),
                    "title": str(ev.get("title") or "(Untitled)"),
                    "start": s_loc.isoformat(),
                    "end": e_loc.isoformat(),
                    "all_day": bool(ev.get("all_day", False)),
                    "calendar": cal_name,
                    "calendar_color": calendar_color_for_name(cal_name, str(ev.get("calendar_color") or "")),
                    "location": str(ev.get("location") or ""),
                }
            )
        day_events.sort(
            key=lambda e: (
                0 if e["all_day"] else 1,
                e["start"],
                e["end"],
                e["title"].lower(),
            )
        )
        upcoming_days.append(
            {
                "date": target_day.isoformat(),
                "event_count": len(day_events),
                "events": day_events,
            }
        )

    return {
        "status": str(snapshot.get("status") or "unconfigured"),
        "source": str(snapshot.get("source") or "apple_calendar"),
        "message": str(snapshot.get("message") or ""),
        "hint": str(snapshot.get("hint") or ""),
        "synced_at": snapshot.get("synced_at"),
        "day": today_date.isoformat(),
        "timezone": str(zone),
        "calendars": calendars_out,
        "today_events": today_events,
        "next_event": next_event,
        "upcoming_days": upcoming_days,
        "free_blocks": free_blocks,
        "settings": {
            "auto_sync_enabled": bool(settings.get("auto_sync_enabled", True)),
            "disabled_calendars": list(settings.get("disabled_calendars") or []),
            "ics_feeds": list(settings.get("ics_feeds") or []),
        },
    }


def _trigger_background_refresh(db_path: Path, zone: ZoneInfo, days: int) -> None:
    key = str(db_path.resolve())
    with _SYNC_LOCK:
        if key in _BG_SYNC_IN_FLIGHT:
            return
        _BG_SYNC_IN_FLIGHT.add(key)

    def _worker() -> None:
        try:
            with db_store.connect(db_path) as conn:
                settings = load_settings(conn)
            fresh = sync_calendar_snapshot(settings=settings, zone=zone, days=days)
            with db_store.connect(db_path) as conn:
                save_cache(conn, fresh)
        except Exception:
            logger.debug("Background calendar refresh failed", exc_info=True)
        finally:
            with _SYNC_LOCK:
                _BG_SYNC_IN_FLIGHT.discard(key)

    threading.Thread(target=_worker, name="calendar-bg-sync", daemon=True).start()


def get_schedule(
    *,
    zone: ZoneInfo,
    days: int = 7,
    refresh: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Load cached schedule or sync fresh; guarantees fast non-blocking reads when cached."""
    db_path = _db_path()
    local_now = (now or _now_local(zone)).astimezone(zone)
    now_utc = local_now.astimezone(timezone.utc)

    with db_store.connect(db_path) as conn:
        settings = load_settings(conn)
        cached = load_cache(conn)

    has_fixture = bool(os.environ.get("PERSONAL_OS_CALENDAR_FIXTURE", "").strip())

    if has_fixture:
        # Fixture sync is in-memory and deterministic (<1ms)
        fresh = sync_calendar_snapshot(settings=settings, zone=zone, now=local_now, days=days)
        with db_store.connect(db_path) as conn:
            save_cache(conn, fresh)
        return project_schedule(snapshot=fresh, settings=settings, zone=zone, now=local_now, days=days)

    if refresh or cached is None:
        fresh = sync_calendar_snapshot(settings=settings, zone=zone, now=local_now, days=days)
        # If refresh failed transiently (unavailable) and we already had good cached events, keep events but surface status
        if refresh and cached is not None and fresh["status"] == "unavailable" and cached.get("events"):
            merged_snapshot = {
                **cached,
                "message": fresh.get("message") or cached.get("message") or "",
                "hint": fresh.get("hint") or cached.get("hint") or "",
            }
            return project_schedule(
                snapshot=merged_snapshot,
                settings=settings,
                zone=zone,
                now=local_now,
                days=days,
            )
        with db_store.connect(db_path) as conn:
            save_cache(conn, fresh)
        return project_schedule(snapshot=fresh, settings=settings, zone=zone, now=local_now, days=days)

    # Cached snapshot exists and refresh=False: return immediately (<20ms)!
    if not _cache_is_fresh(cached, now_utc) and (
        settings.get("auto_sync_enabled", True) or any(f.get("enabled", True) for f in settings.get("ics_feeds") or [])
    ):
        _trigger_background_refresh(db_path, zone, days)

    return project_schedule(snapshot=cached, settings=settings, zone=zone, now=local_now, days=days)


def search_cached_events(zone: ZoneInfo | None = None) -> list[dict[str, Any]]:
    """Read-only search rows from SQLite calendar_cache (zero AppleScript/network I/O)."""
    resolved_zone = zone or daily_life.resolve_zone()
    db_path = _db_path()
    if not db_path.exists():
        return []
    try:
        with db_store.connect(db_path) as conn:
            settings = load_settings(conn)
            cached = load_cache(conn)
    except Exception:
        return []

    if not cached:
        return []

    disabled = set(settings.get("disabled_calendars") or [])
    today_date = _now_local(resolved_zone).date()
    cutoff_start = today_date - timedelta(days=1)
    cutoff_end = today_date + timedelta(days=7)

    results: list[dict[str, Any]] = []
    for ev in cached.get("events") or []:
        cal_name = str(ev.get("calendar") or "").strip()
        if cal_name in disabled:
            continue
        start_dt = _parse_iso_dt(str(ev.get("start") or ""), resolved_zone)
        end_dt = _parse_iso_dt(str(ev.get("end") or ""), resolved_zone)
        if start_dt is None or end_dt is None:
            continue
        s_loc = start_dt.astimezone(resolved_zone)
        e_loc = end_dt.astimezone(resolved_zone)
        ev_date = s_loc.date()
        if ev_date < cutoff_start or ev_date > cutoff_end:
            continue
        time_label = "All day" if ev.get("all_day") else _format_clock_time(s_loc)
        results.append(
            {
                "id": str(ev.get("id") or ""),
                "title": str(ev.get("title") or "(Untitled)"),
                "calendar": cal_name or "Calendar",
                "location": str(ev.get("location") or ""),
                "date": ev_date.isoformat(),
                "time_label": time_label,
                "all_day": bool(ev.get("all_day", False)),
                "start": s_loc.isoformat(),
                "end": e_loc.isoformat(),
            }
        )
    return results


# ---------------------------------------------------------------------------
# FastAPI Routes
# ---------------------------------------------------------------------------


@router.get("/today")
def get_calendar_today(
    days: int = Query(default=7, ge=1, le=15),
    refresh: bool = Query(default=False),
    zone: ZoneInfo = Depends(daily_life.get_zone),
):
    return get_schedule(zone=zone, days=days, refresh=refresh)


@router.put("/settings")
def update_calendar_settings(
    payload: CalendarSettingsUpdate,
    days: int = Query(default=7, ge=1, le=15),
    zone: ZoneInfo = Depends(daily_life.get_zone),
):
    db_path = _db_path()
    with db_store.connect(db_path) as conn:
        current = load_settings(conn)
        cached = load_cache(conn)

        needs_resync = False
        updated = {**current}

        if payload.auto_sync_enabled is not None:
            if bool(payload.auto_sync_enabled) != bool(current.get("auto_sync_enabled", True)):
                needs_resync = True
            updated["auto_sync_enabled"] = bool(payload.auto_sync_enabled)

        if payload.disabled_calendars is not None:
            updated["disabled_calendars"] = list(
                dict.fromkeys(str(x).strip() for x in payload.disabled_calendars if str(x).strip())
            )
        elif payload.enabled_calendars is not None:
            enabled_set = {str(x).strip() for x in payload.enabled_calendars if str(x).strip()}
            discovered = [
                str(c.get("name") or "").strip()
                for c in (cached.get("calendars") or [])
                if str(c.get("name") or "").strip()
            ] if cached else []
            updated["disabled_calendars"] = [name for name in discovered if name not in enabled_set]

        if payload.ics_feeds is not None:
            validated_feeds: list[dict[str, Any]] = []
            seen_urls: set[str] = set()
            for feed in payload.ics_feeds:
                url = validate_ics_url(feed.url)
                if url in seen_urls:
                    continue
                seen_urls.add(url)
                name = feed.name.strip()
                color = feed.color.strip()
                if color and not HEX_COLOR_RE.fullmatch(color):
                    raise HTTPException(400, "Feed color must be a valid hex color like #4f6d7a")
                validated_feeds.append(
                    {
                        "name": name,
                        "url": url,
                        "color": color.lower() if color else "",
                        "enabled": bool(feed.enabled),
                    }
                )
            if validated_feeds != current.get("ics_feeds"):
                needs_resync = True
            updated["ics_feeds"] = validated_feeds

        save_settings(conn, updated)

    return get_schedule(zone=zone, days=days, refresh=needs_resync)


@router.post("/refresh")
def refresh_calendar(
    days: int = Query(default=7, ge=1, le=15),
    zone: ZoneInfo = Depends(daily_life.get_zone),
):
    return get_schedule(zone=zone, days=days, refresh=True)


@router.get("/month")
def month_schedule(start: date, zone: ZoneInfo = Depends(daily_life.get_zone)):
    from calendar import monthrange

    if start.day != 1 or not 1900 <= start.year <= 2100:
        raise HTTPException(422, "Choose a month between 1900 and 2100")
    now = datetime.combine(start, time.min, tzinfo=zone)
    days = monthrange(start.year, start.month)[1]
    with db_store.connect(_db_path()) as conn:
        settings = load_settings(conn)
        cached = load_cache(conn)
    snapshot = sync_calendar_snapshot(settings=settings, zone=zone, month_start=start, days=days)
    if snapshot["status"] != "ok" and cached:
        snapshot["events"] = cached.get("events", [])
        snapshot["message"] = "Calendar unavailable. Cached events may be incomplete."
    return project_schedule(snapshot=snapshot, settings=settings, zone=zone, now=now, days=days)
