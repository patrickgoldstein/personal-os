import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './academicShared';

export type CalendarInfo = {
  name: string;
  color: string;
  source: string;
  enabled: boolean;
};

export type CalendarEvent = {
  id: string;
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  calendar: string;
  calendar_color: string;
  location: string;
  source?: string;
  is_past?: boolean;
  is_now?: boolean;
};

export type UpcomingDay = {
  date: string;
  event_count: number;
  events: CalendarEvent[];
};

export type FreeFocusBlock = {
  start: string;
  end: string;
  duration_minutes: number;
  label: string;
};

export type IcsFeed = {
  name: string;
  url: string;
  color: string;
  enabled: boolean;
};

export type CalendarSettings = {
  auto_sync_enabled: boolean;
  disabled_calendars: string[];
  ics_feeds: IcsFeed[];
};

export type CalendarTodayPayload = {
  status: 'ok' | 'permission_needed' | 'unconfigured' | 'unavailable';
  source: 'apple_calendar' | 'ics' | 'combined' | 'fixture' | string;
  message: string;
  hint: string;
  synced_at: string | null;
  day: string;
  timezone: string;
  calendars: CalendarInfo[];
  today_events: CalendarEvent[];
  next_event: CalendarEvent | null;
  upcoming_days: UpcomingDay[];
  free_blocks: FreeFocusBlock[];
  settings: CalendarSettings;
};

const SOURCE_LABELS: Record<string, string> = {
  apple_calendar: 'Apple Calendar',
  ics: 'iCal',
  combined: 'Apple + iCal',
  fixture: 'Local Preview',
};

function formatClock(iso: string, timeZone?: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  try {
    return dt.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      ...(timeZone ? { timeZone } : {}),
    });
  } catch {
    return dt.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
}

function formatTimeRange(startIso: string, endIso: string, timeZone?: string): string {
  const s = formatClock(startIso, timeZone);
  const e = formatClock(endIso, timeZone);
  if (!s) return '';
  return e && e !== s ? `${s} – ${e}` : s;
}

function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hrs = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem === 0 ? `${hrs}h` : `${hrs}h ${rem}m`;
}

function formatSyncedRelative(iso: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'Synced just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `Synced ${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return `Synced ${hrs}h ago`;
}

function formatCountdown(startIso: string): string {
  const startMs = Date.parse(startIso);
  if (Number.isNaN(startMs)) return '';
  const diffMin = Math.round((startMs - Date.now()) / 60000);
  if (diffMin <= 0) return 'starting now';
  if (diffMin < 60) return `in ${diffMin}m`;
  const hrs = Math.floor(diffMin / 60);
  const rem = diffMin % 60;
  return rem === 0 ? `in ${hrs}h` : `in ${hrs}h ${rem}m`;
}

function formatUpcomingDayHeader(isoDate: string): { weekday: string; monthDay: string } {
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return { weekday: '', monthDay: isoDate };
  return {
    weekday: d.toLocaleDateString(undefined, { weekday: 'short' }),
    monthDay: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
  };
}

function maskUrlHost(rawUrl: string): string {
  try {
    const normalized = rawUrl.replace(/^webcal:\/\//i, 'https://');
    const u = new URL(normalized);
    return `${u.hostname}${u.pathname.length > 24 ? `${u.pathname.slice(0, 22)}…` : u.pathname}`;
  } catch {
    return rawUrl.slice(0, 36);
  }
}

export default function TodayCalendarCard({
  visible,
  revision = 0,
}: {
  visible: boolean;
  revision?: number;
}) {
  const [data, setData] = useState<CalendarTodayPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [upcomingOpen, setUpcomingOpen] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const [newFeedName, setNewFeedName] = useState('');
  const [newFeedUrl, setNewFeedUrl] = useState('');

  const icsInputRef = useRef<HTMLInputElement | null>(null);

  const loadSchedule = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) {
      setSyncing(true);
    }
    try {
      const payload = forceRefresh
        ? await api<CalendarTodayPayload>('/calendar/refresh?days=15', 'POST')
        : await api<CalendarTodayPayload>('/calendar/today?days=15&refresh=false');
      setData(payload);
    } catch (err) {
      setData((prev) =>
        prev
          ? {
              ...prev,
              message: err instanceof Error ? err.message : String(err),
            }
          : {
              status: 'unavailable',
              source: 'apple_calendar',
              message: 'Could not reach the local schedule service.',
              hint: 'Click Refresh to try again.',
              synced_at: null,
              day: '',
              timezone: '',
              calendars: [],
              today_events: [],
              next_event: null,
              upcoming_days: [],
              free_blocks: [],
              settings: {
                auto_sync_enabled: true,
                disabled_calendars: [],
                ics_feeds: [],
              },
            },
      );
    } finally {
      setLoading(false);
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    const fetchQuiet = async () => {
      try {
        const payload = await api<CalendarTodayPayload>('/calendar/today?days=15&refresh=false');
        if (active) {
          setData(payload);
          setLoading(false);
        }
      } catch {
        if (active) setLoading(false);
      }
    };
    void fetchQuiet();
    const timer = window.setInterval(fetchQuiet, 60000);
    window.addEventListener('focus', fetchQuiet);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', fetchQuiet);
    };
  }, [visible, revision]);

  const updateSettings = async (patch: {
    auto_sync_enabled?: boolean;
    disabled_calendars?: string[];
    ics_feeds?: IcsFeed[];
  }) => {
    const previous = data;
    if (previous) {
      const nextDisabled = patch.disabled_calendars ?? previous.settings.disabled_calendars;
      const disabledSet = new Set(nextDisabled);
      const nextAutoSync =
        patch.auto_sync_enabled !== undefined
          ? patch.auto_sync_enabled
          : previous.settings.auto_sync_enabled;
      const nextFeeds = patch.ics_feeds ?? previous.settings.ics_feeds;
      setData({
        ...previous,
        calendars: previous.calendars.map((c) => ({
          ...c,
          enabled: !disabledSet.has(c.name),
        })),
        settings: {
          auto_sync_enabled: nextAutoSync,
          disabled_calendars: nextDisabled,
          ics_feeds: nextFeeds,
        },
      });
    }
    setSavingSettings(true);
    setSettingsError('');
    try {
      const updated = await api<CalendarTodayPayload>('/calendar/settings?days=15', 'PUT', patch);
      setData(updated);
    } catch (err) {
      if (previous) setData(previous);
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const toggleCalendar = (calName: string, nextEnabled: boolean) => {
    if (!data) return;
    const currentDisabled = new Set(data.settings.disabled_calendars);
    if (nextEnabled) {
      currentDisabled.delete(calName);
    } else {
      currentDisabled.add(calName);
    }
    void updateSettings({ disabled_calendars: [...currentDisabled] });
  };

  const handleAddFeed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !newFeedUrl.trim()) return;
    const nextFeeds: IcsFeed[] = [
      ...data.settings.ics_feeds,
      {
        name: newFeedName.trim(),
        url: newFeedUrl.trim(),
        color: '',
        enabled: true,
      },
    ];
    setSavingSettings(true);
    setSettingsError('');
    try {
      const updated = await api<CalendarTodayPayload>('/calendar/settings?days=15', 'PUT', {
        ics_feeds: nextFeeds,
      });
      setData(updated);
      setNewFeedName('');
      setNewFeedUrl('');
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRemoveFeed = (url: string) => {
    if (!data) return;
    const remaining = data.settings.ics_feeds.filter((f) => f.url !== url);
    void updateSettings({ ics_feeds: remaining });
  };

  const openIcsSetup = () => {
    setSettingsOpen(true);
    window.requestAnimationFrame(() => {
      icsInputRef.current?.focus();
    });
  };

  const allDayEvents = useMemo(
    () => (data?.today_events || []).filter((ev) => ev.all_day),
    [data],
  );
  const timedEvents = useMemo(
    () => (data?.today_events || []).filter((ev) => !ev.all_day),
    [data],
  );
  const upcomingTotalCount = useMemo(
    () => (data?.upcoming_days || []).reduce((acc, d) => acc + d.event_count, 0),
    [data],
  );

  const showSetupState =
    data &&
    (data.status === 'permission_needed' ||
      data.status === 'unconfigured' ||
      (data.status === 'unavailable' && data.today_events.length === 0));

  const sourceLabel = data ? SOURCE_LABELS[data.source] || 'Calendar' : 'Calendar';
  const syncedText = data ? formatSyncedRelative(data.synced_at) : '';
  const tz = data?.timezone || undefined;

  return (
    <section
      id="today-schedule-card"
      className="panel today-schedule-card"
      aria-label="Today's schedule"
    >
      <div className="schedule-card-head">
        <div className="schedule-card-title-row">
          <h2>Schedule</h2>
          {data && !showSetupState && (
            <span className="schedule-source-badge">{sourceLabel}</span>
          )}
          {syncedText && !showSetupState && (
            <span className="schedule-synced-label">{syncedText}</span>
          )}
        </div>

        <div className="schedule-card-controls">
          {visible && data && <CalendarView today={data.day} />}
          <button
            type="button"
            className="secondary schedule-icon-btn"
            aria-label="Refresh schedule"
            title="Refresh schedule"
            disabled={syncing || loading}
            onClick={() => void loadSchedule(true)}
          >
            <span className={syncing ? 'schedule-spin' : ''} aria-hidden="true">
              ↻
            </span>
            <span>{syncing ? 'Syncing…' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            className={`secondary schedule-icon-btn${settingsOpen ? ' is-active' : ''}`}
            aria-label="Schedule settings"
            aria-expanded={settingsOpen}
            title="Schedule settings"
            onClick={() => setSettingsOpen((prev) => !prev)}
          >
            <span aria-hidden="true">⚙</span>
            <span>Settings</span>
          </button>
        </div>
      </div>

      {settingsOpen && data && (
        <div className="schedule-settings-drawer" role="region" aria-label="Schedule settings">
          {settingsError && (
            <p className="schedule-settings-error" role="alert">
              {settingsError}
            </p>
          )}

          <div className="schedule-settings-grid">
            <div className="schedule-settings-block">
              <h3>Visible calendars</h3>
              {data.calendars.length === 0 ? (
                <p className="muted schedule-settings-empty">
                  No calendars discovered yet. Try Sync or add an .ics link below.
                </p>
              ) : (
                <div className="schedule-calendar-toggles">
                  {data.calendars.map((cal) => (
                    <label key={cal.name} className="schedule-calendar-toggle">
                      <input
                        type="checkbox"
                        checked={cal.enabled}
                        disabled={savingSettings}
                        onChange={(e) => toggleCalendar(cal.name, e.target.checked)}
                      />
                      <span
                        className="schedule-cal-dot"
                        style={{ backgroundColor: cal.color }}
                        aria-hidden="true"
                      />
                      <span className="schedule-cal-name">{cal.name}</span>
                    </label>
                  ))}
                </div>
              )}

              <label className="schedule-autosync-toggle">
                <input
                  type="checkbox"
                  checked={data.settings.auto_sync_enabled}
                  disabled={savingSettings}
                  onChange={(e) =>
                    void updateSettings({ auto_sync_enabled: e.target.checked })
                  }
                />
                <span>Auto-sync local Apple Calendar (macOS)</span>
              </label>
            </div>

            <div className="schedule-settings-block">
              <h3>Private iCal (.ics) feeds</h3>
              <p className="muted schedule-settings-hint">
                Works with Apple iCloud calendar links or Google Calendar secret iCal addresses.
              </p>

              {data.settings.ics_feeds.length > 0 && (
                <ul className="schedule-ics-list">
                  {data.settings.ics_feeds.map((feed) => (
                    <li key={feed.url} className="schedule-ics-row">
                      <div className="schedule-ics-meta">
                        <strong>{feed.name || 'iCal feed'}</strong>
                        <span className="muted">{maskUrlHost(feed.url)}</span>
                      </div>
                      <button
                        type="button"
                        className="reader-quiet"
                        disabled={savingSettings}
                        onClick={() => handleRemoveFeed(feed.url)}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <form className="schedule-ics-form" onSubmit={(e) => void handleAddFeed(e)}>
                <input
                  type="text"
                  placeholder="Label (optional)"
                  aria-label="Calendar feed label"
                  value={newFeedName}
                  onChange={(e) => setNewFeedName(e.target.value)}
                />
                <input
                  ref={icsInputRef}
                  type="text"
                  placeholder="https://… or webcal://… (.ics)"
                  aria-label="Calendar .ics URL"
                  value={newFeedUrl}
                  onChange={(e) => setNewFeedUrl(e.target.value)}
                />
                <button type="submit" disabled={savingSettings || !newFeedUrl.trim()}>
                  Add feed
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <p className="muted schedule-loading">Checking your schedule…</p>
      ) : showSetupState && data ? (
        <div className="schedule-setup-card" data-calendar-status={data.status}>
          <div className="schedule-setup-copy">
            <h3>
              {data.status === 'permission_needed'
                ? 'Allow Apple Calendar access'
                : data.status === 'unavailable'
                  ? 'Apple Calendar isn’t reachable right now'
                  : 'Connect your schedule'}
            </h3>
            <p>{data.message || 'Bring today’s events and open focus windows right into Today.'}</p>
            {data.hint && <p className="muted schedule-setup-hint">{data.hint}</p>}
          </div>
          <div className="schedule-setup-actions">
            <button
              type="button"
              disabled={syncing}
              onClick={() => void loadSchedule(true)}
            >
              {syncing ? 'Checking…' : 'Try Sync'}
            </button>
            <button type="button" className="secondary" onClick={openIcsSetup}>
              Add .ics link
            </button>
          </div>
        </div>
      ) : data ? (
        <div className="schedule-card-body">
          {data.next_event && (
            <div
              className={`schedule-next-banner${data.next_event.is_now ? ' is-live' : ''}`}
              data-testid="schedule-next-up"
            >
              <div className="schedule-next-left">
                <span className="schedule-next-pill">
                  {data.next_event.is_now ? 'Live now' : 'Next up'}
                </span>
                <strong className="schedule-next-title">{data.next_event.title}</strong>
                {data.next_event.location && (
                  <span className="schedule-next-loc">· {data.next_event.location}</span>
                )}
              </div>
              <div className="schedule-next-right">
                <span>{formatTimeRange(data.next_event.start, data.next_event.end, tz)}</span>
                {!data.next_event.is_now && (
                  <span className="schedule-next-eta">
                    {formatCountdown(data.next_event.start)}
                  </span>
                )}
              </div>
            </div>
          )}

          {allDayEvents.length > 0 && (
            <div className="schedule-allday-strip" aria-label="All-day events">
              {allDayEvents.map((ev) => (
                <span key={ev.id} className="schedule-allday-chip" data-calendar={ev.calendar}>
                  <span
                    className="schedule-cal-dot"
                    style={{ backgroundColor: ev.calendar_color }}
                    aria-hidden="true"
                  />
                  <span className="schedule-allday-tag">All day</span>
                  <span>{ev.title}</span>
                </span>
              ))}
            </div>
          )}

          {timedEvents.length === 0 && allDayEvents.length === 0 ? (
            <p className="muted schedule-clear-msg">
              Your calendar is clear today — open space for deep work.
            </p>
          ) : timedEvents.length > 0 ? (
            <ul className="schedule-timeline" aria-label="Today's events">
              {timedEvents.map((ev) => (
                <li
                  key={ev.id}
                  data-calendar={ev.calendar}
                  className={`schedule-event-row${ev.is_past ? ' is-past' : ''}${ev.is_now ? ' is-now' : ''}`}
                >
                  <span className="schedule-event-time">
                    {formatTimeRange(ev.start, ev.end, tz)}
                  </span>
                  <span
                    className="schedule-cal-dot"
                    style={{ backgroundColor: ev.calendar_color }}
                    aria-hidden="true"
                  />
                  <div className="schedule-event-copy">
                    <span className="schedule-event-title">{ev.title}</span>
                    {(ev.location || ev.calendar) && (
                      <span className="schedule-event-meta">
                        {ev.location ? `${ev.location} · ${ev.calendar}` : ev.calendar}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}

          {data.free_blocks.length > 0 && (
            <div className="schedule-focus-strip" aria-label="Open focus windows">
              <span className="schedule-focus-label">Open focus</span>
              <div className="schedule-focus-chips">
                {data.free_blocks.slice(0, 4).map((block) => (
                  <span
                    key={`${block.start}-${block.end}`}
                    className="schedule-focus-chip"
                    title={block.label}
                  >
                    {formatTimeRange(block.start, block.end, tz)} (
                    {formatDuration(block.duration_minutes)})
                  </span>
                ))}
                {data.free_blocks.length > 4 && (
                  <span className="schedule-focus-more">
                    +{data.free_blocks.length - 4} more
                  </span>
                )}
              </div>
            </div>
          )}

          {data.upcoming_days.length > 0 && (
            <div className="schedule-upcoming-section">
              <button
                type="button"
                className="schedule-upcoming-toggle"
                aria-expanded={upcomingOpen}
                onClick={() => setUpcomingOpen((prev) => !prev)}
              >
                <span>
                  Next {data.upcoming_days.length} days ·{' '}
                  {upcomingTotalCount === 0
                    ? 'all clear'
                    : `${upcomingTotalCount} ${upcomingTotalCount === 1 ? 'event' : 'events'}`}
                </span>
                <span className="schedule-upcoming-chevron" aria-hidden="true">
                  {upcomingOpen ? '▾' : '▸'}
                </span>
              </button>

              {upcomingOpen && (
                <div className="schedule-upcoming-grid" role="region" aria-label="Upcoming 14 days">
                  {data.upcoming_days.map((day) => {
                    const hdr = formatUpcomingDayHeader(day.date);
                    return (
                      <div key={day.date} className="schedule-upcoming-day" data-date={day.date}>
                        <div className="schedule-upcoming-day-head">
                          <strong>
                            {hdr.weekday} {hdr.monthDay}
                          </strong>
                          <span className="schedule-upcoming-count">
                            {day.event_count === 0 ? 'Clear' : day.event_count}
                          </span>
                        </div>
                        {day.events.length === 0 ? (
                          <p className="schedule-upcoming-empty">Open day</p>
                        ) : (
                          <ul className="schedule-upcoming-list">
                            {day.events.slice(0, 3).map((ev) => (
                              <li key={ev.id} className="schedule-upcoming-item">
                                <span
                                  className="schedule-cal-dot"
                                  style={{ backgroundColor: ev.calendar_color }}
                                  aria-hidden="true"
                                />
                                <span className="schedule-upcoming-time">
                                  {ev.all_day ? 'All day' : formatClock(ev.start, tz)}
                                </span>
                                <span className="schedule-upcoming-title">{ev.title}</span>
                              </li>
                            ))}
                            {day.events.length > 3 && (
                              <li className="schedule-upcoming-more">
                                +{day.events.length - 3} more
                              </li>
                            )}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {data.message && data.status !== 'ok' && (
            <p className="muted schedule-inline-note">{data.message}</p>
          )}
        </div>
      ) : null}
    </section>
  );
}

import "./workspace.css";
function CalendarView({ today }: { today: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [day, select] = useState("");
  const [result, set] = useState<CalendarTodayPayload | null>(null);
  const [error, fail] = useState(false);
  const month = day.slice(0, 7);
  const date = new Date(day + "T12:00:00");
  useEffect(() => {
    if (!month) return;
    let active = true;
    set(null);
    fail(false);
    api<CalendarTodayPayload>("/calendar/month?start=" + month + "-01")
      .then((r) => active && set(r))
      .catch(() => active && fail(true));
    return () => {
      active = false;
    };
  }, [month]);
  useEffect(() => {
    if (day && window.matchMedia("(max-width: 850px)").matches) {
      ref.current?.querySelector(".selected")?.scrollIntoView({block:"center"});
    }
  }, [day, result]);
  function shift(m: number, d = 0) {
    const next = new Date(
      Date.UTC(
        date.getFullYear(),
        date.getMonth() + m,
        m ? 1 : date.getDate() + d,
      ),
    );
    if (next.getUTCFullYear() >= 1900 && next.getUTCFullYear() <= 2100)
      select(next.toISOString().slice(0, 10));
  }
  const days =
    result?.day === month + "-01"
      ? [
          { date: result.day, events: result.today_events },
          ...result.upcoming_days,
        ]
      : [];
  return (
    <>
      <button
        className="secondary"
        onClick={() => {
          select(today || new Date().toLocaleDateString("sv-SE"));
          ref.current?.showModal();
        }}
      >
        View Calendar
      </button>
      <dialog
        ref={ref}
        className="month"
        aria-label="Calendar"
        onClose={() => select("")}
        onKeyDown={(e) => {
          const delta: Record<string, number> = {
            ArrowLeft: -1,
            ArrowRight: 1,
            ArrowUp: -7,
            ArrowDown: 7,
          };
          if (delta[e.key]) {
            e.preventDefault();
            shift(0, delta[e.key]);
          }
        }}
      >
        <header>
          <button onClick={() => ref.current?.close()}>Close</button>
          <button aria-label="Previous month" onClick={() => shift(-1)}>
            ‹
          </button>
          <button disabled={!today} onClick={() => select(today)}>
            Today
          </button>
          <button aria-label="Next month" onClick={() => shift(1)}>
            ›
          </button>
          <strong aria-live="polite">
            {day &&
              date.toLocaleDateString(undefined, {
                month: "long",
                year: "numeric",
              })}
          </strong>
        </header>
        <p role="status">
          {error
            ? "Unable to load calendar. Reopen to retry."
            : !days.length
              ? "Loading calendar…"
              : result?.message || result?.timezone}
        </p>
        <div className="spread">
          <div className="dates">
            {"Sun Mon Tue Wed Thu Fri Sat".split(" ").map((d) => (
              <small key={d}>{d}</small>
            ))}
            {days.map(({ date: d, events }, i) => (
              <button
                key={d}
                style={{
                  gridColumn: i
                    ? undefined
                    : new Date(d + "T12:00:00").getDay() + 1,
                }}
                aria-pressed={day === d}
                onClick={() => select(d)}
              >
                {i + 1}
                {events.slice(0, 2).map((e) => (
                  <small key={e.id}>{e.title}</small>
                ))}
                {events.length > 2 && <small>+{events.length - 2} more</small>}
              </button>
            ))}
          </div>
          <section aria-live="polite">
            {days.map(({ date: d, events }) => (
              <article
                key={d}
                className={d === day ? "selected" : "other"}
              >
                <h3>
                  {new Date(d + "T12:00:00").toLocaleDateString(undefined, {
                    weekday: "long",
                    month: "short",
                    day: "numeric",
                  })}
                </h3>
                {!events.length && result?.status === "ok" && "No events"}
                {events.map((e) => (
                  <p
                    key={e.id}
                    style={{
                      borderLeft: "4px solid " + e.calendar_color,
                      paddingLeft: 10,
                    }}
                  >
                    <b>{e.title}</b>
                    <br />
                    {e.all_day
                      ? "All day"
                      : formatTimeRange(e.start, e.end, result?.timezone)}
                    <br />
                    {[e.calendar, e.location].filter(Boolean).join(" · ")}
                  </p>
                ))}
              </article>
            ))}
          </section>
        </div>
      </dialog>
    </>
  );
}
