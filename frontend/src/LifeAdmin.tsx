import { AttachmentPreview, type PreviewFile } from "./AttachmentPreview";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "./academicShared";
import "./lifeAdmin.css";

const views = ["House", "Car", "Taxes"] as const;
type View = (typeof views)[number];

const nouns = {
  House: "property",
  Car: "vehicle",
  Taxes: "tax year",
  Maintenance: "maintenance",
  Service: "service",
  Task: "task",
};
type Kind = keyof typeof nouns;

const plurals: Record<View, string> = {
  House: "Properties",
  Car: "Vehicles",
  Taxes: "Tax years",
};

type Attachment = { id: number; label: string; filename: string };
type Draft = {
  id?: number;
  kind: Kind;
  title: string;
  parent: number | null;
  fields: Record<string, string>;
};
type Item = Draft & {
  id: number;
  files: Attachment[];
  activity_count?: number;
};

const inputs = {
  House: ["Address"],
  Car: ["Year", "Make", "Model"],
  Taxes: ["Year"],
  Maintenance: ["Date"],
  Service: ["Date", "Mileage"],
  Task: ["Due"],
};

const placeholders: Record<string, string> = {
  Address: "123 Maple Street, City",
  Year: "2026",
  Make: "Honda",
  Model: "CR-V",
  Mileage: "45000",
};

const hints: Record<View, string> = {
  House: "Add a property to track repairs, upkeep, contractor timelines and receipts.",
  Car: "Add a vehicle to log mileage, service visits, inspections and receipts.",
  Taxes: "Add a tax year to collect forms, statements and track filing deadlines.",
};

const root = "/admin";

function todayIso(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

function addDaysIso(baseIso: string, days: number): string {
  const [y, m, d] = baseIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function pluralize(count: number, singular: string, plural = singular + "s"): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function fileBadge(filename: string): { label: string; tone: string } {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  if (ext === "pdf") return { label: "PDF", tone: "is-pdf" };
  if (ext === "heic" || ext === "heif") return { label: "HEIC", tone: "is-heic" };
  return { label: ext ? ext.toUpperCase().slice(0, 4) : "FILE", tone: "is-img" };
}

function CategoryIcon({ view }: { view: View }) {
  const paths = {
    House: (
      <>
        <path d="M3 10.5 12 3l9 7.5" />
        <path d="M5.5 9.5V20h13V9.5" />
        <path d="M9.5 20v-5.5h5V20" />
      </>
    ),
    Car: (
      <>
        <path d="M5 16.5H3.5a1 1 0 0 1-1-1v-2.8a2 2 0 0 1 1.1-1.8l2-1 1.7-3.4A2 2 0 0 1 9.1 5.5h5.8a2 2 0 0 1 1.8 1.1l1.7 3.4 2 1a2 2 0 0 1 1.1 1.8v2.7a1 1 0 0 1-1 1H19" />
        <circle cx="7.5" cy="16.5" r="2" />
        <circle cx="16.5" cy="16.5" r="2" />
        <path d="M9.5 16.5h5" />
      </>
    ),
    Taxes: (
      <>
        <path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
        <path d="M14 3v5h5" />
        <path d="M9.5 12.5h5M9.5 16h5" />
      </>
    ),
  }[view];

  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths}
    </svg>
  );
}

function UploadIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 16V4m0 0-4 4m4-4 4 4" />
      <path d="M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" />
    </svg>
  );
}

function TimelineIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5V12l3 1.8" />
    </svg>
  );
}

export function LifeAdmin({ jump }: { jump: number }) {
  const [rows, set] = useState<Item[]>([]);
  const [view, choose] = useState<View>("House");
  const [selected, select] = useState(0);
  const [opened, openEvent] = useState<number>();
  const [draft, edit] = useState<Draft>();
  const [error, fail] = useState("");
  const [status, progress] = useState("Loading…");
  const [preview, showPreview] = useState<PreviewFile>();
  const [taskFilter, setTaskFilter] = useState<"all" | "open" | "done">("all");
  const [historyQuery, setHistoryQuery] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    api<Item[]>(root)
      .then((data) => {
        set(data);
        const target = data.find((r) => r.id === jump);
        const record = data.find((r) => r.id === (target?.parent || jump));
        if (record) {
          choose(record.kind as View);
          select(record.id);
          if (target && (target.kind === 'Maintenance' || target.kind === 'Service')) openEvent(target.id);
        }
        if (jump === -1) {
          const parent = data.find((r) => r.kind === 'House' || r.kind === 'Car' || r.kind === 'Taxes');
          if (parent) {
            choose(parent.kind as View);
            select(parent.id);
            edit({ kind: 'Task', parent: parent.id, title: '', fields: {} });
          }
        }
        progress("");
      })
      .catch((e) => {
        fail(e.message);
        progress("");
      });
  }, [jump]);

  useEffect(() => {
    if (draft) dialog.current?.showModal();
  }, [draft]);

  const nowIso = todayIso();
  const soonIso = addDaysIso(nowIso, 7);

  const list = rows.filter((r) => r.kind === view);
  const record = list.find((r) => r.id === selected) || list[0];
  const children = rows.filter((r) => r.parent === record?.id);
  const tasks = children
    .filter((r) => r.kind === "Task")
    .sort(
      (a, b) =>
        Number(a.fields.Status === "Done") -
          Number(b.fields.Status === "Done") ||
        (a.fields.Due || "9999").localeCompare(b.fields.Due || "9999"),
    );
  const openTasksCount = tasks.filter((t) => t.fields.Status !== "Done").length;
  const doneTasksCount = tasks.length - openTasksCount;
  const visibleTasks =
    taskFilter === "open"
      ? tasks.filter((t) => t.fields.Status !== "Done")
      : taskFilter === "done"
        ? tasks.filter((t) => t.fields.Status === "Done")
        : tasks;

  const history = children
    .filter((r) => r.kind !== "Task")
    .sort((a, b) => b.fields.Date.localeCompare(a.fields.Date));
  const normalizedQuery = historyQuery.trim().toLowerCase();
  const visibleHistory = normalizedQuery
    ? history.filter((r) =>
        [r.title, r.fields.Date, r.fields.Mileage, r.fields.Notes]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(normalizedQuery),
      )
    : history;
  const detail = history.find((r) => r.id === opened);

  // Portfolio-level calm KPI metrics
  const allOpenTasks = rows.filter(
    (r) => r.kind === "Task" && r.fields.Status !== "Done",
  );
  const overdueTasksCount = allOpenTasks.filter(
    (t) => t.fields.Due && t.fields.Due < nowIso,
  ).length;
  const dueSoonTasksCount = allOpenTasks.filter(
    (t) => t.fields.Due && t.fields.Due >= nowIso && t.fields.Due <= soonIso,
  ).length;
  const totalEventsCount = rows.filter(
    (r) => r.kind === "Maintenance" || r.kind === "Service",
  ).length;
  const totalActivityCount = rows.reduce(
    (sum, r) => sum + (r.activity_count || 0),
    0,
  );
  const totalFilesCount = rows.reduce((sum, r) => sum + r.files.length, 0);
  const totalParentRecords = rows.filter((r) =>
    views.includes(r.kind as View),
  ).length;

  async function run(work: () => Promise<void>) {
    fail("");
    progress("Saving…");
    try {
      await work();
      edit(undefined);
    } catch (e) {
      fail(String(e));
    } finally {
      try {
        set(await api<Item[]>(root));
      } catch {
        fail("Could not refresh. Reload before retrying.");
      }
      progress("");
    }
  }

  function add(kind: Kind, parent: number | null = null) {
    fail("");
    edit({ kind, parent, title: "", fields: {} });
  }

  function save(item: Draft) {
    const { id, kind, title, parent, fields } = item;
    return run(async () => {
      const saved = await api<number>(
        id ? root + "/" + id : root,
        id ? "PUT" : "POST",
        { kind, title, parent, fields },
      );
      select(parent || saved);
    });
  }

  function remove(item: Item) {
    if (
      confirm(
        "Delete " +
          item.title +
          " and all linked tasks, events, activity and files? This cannot be undone.",
      )
    )
      run(() => api(root + "/" + item.id, "DELETE"));
  }

  function renderTaskDuePill(task: Item) {
    const due = task.fields.Due;
    if (task.fields.Status === "Done") {
      return (
        <>
          <span className="la-pill is-sage">Completed</span>
          {due && <span className="la-pill">Due {due}</span>}
        </>
      );
    }
    if (!due) {
      return <span className="la-pill">No due date</span>;
    }
    if (due < nowIso) {
      return <span className="la-pill is-coral">Overdue · {due}</span>;
    }
    if (due === nowIso) {
      return <span className="la-pill is-amber">Due today · {due}</span>;
    }
    if (due <= soonIso) {
      return <span className="la-pill is-amber">Due soon · {due}</span>;
    }
    return <span className="la-pill">Due {due}</span>;
  }

  function files(item: Item, standalone = false) {
    const path = root + "/" + item.id + "/files";
    return (
      <div
        className={`originals la-originals${standalone ? " is-standalone" : ""}`}
      >
        {item.files.length > 0 && (
          <div className="la-file-list">
            {item.files.map((f) => {
              const badge = fileBadge(f.filename);
              const previewable = /\.(pdf|png|jpe?g|webp)$/i.test(f.filename);
              return (
                <div className="la-file-row" key={f.id}>
                  <div className="la-file-info">
                    <span
                      className={`la-file-badge ${badge.tone}`}
                      aria-hidden="true"
                    >
                      {badge.label}
                    </span>
                    <div className="la-file-names">
                      <strong>{f.label}</strong>
                      <a
                        className="la-file-download"
                        download
                        href={"/api" + path + "/" + f.id}
                      >
                        Download {f.filename}
                      </a>
                    </div>
                  </div>
                  <div className="la-file-actions">
                    {previewable && (
                      <button
                        type="button"
                        className="la-btn-secondary"
                        aria-label={"Preview " + f.label}
                        onClick={() =>
                          showPreview({ ...f, url: "/api" + path + "/" + f.id })
                        }
                      >
                        Preview
                      </button>
                    )}
                    <button
                      type="button"
                      className="la-btn-quiet"
                      onClick={() => {
                        const title = prompt("File label", f.label)?.trim();
                        if (title)
                          run(() => api(path + "/" + f.id, "PUT", { title }));
                      }}
                    >
                      Edit label
                    </button>
                    <button
                      type="button"
                      className="la-btn-danger-quiet"
                      onClick={() => {
                        if (confirm("Delete " + f.filename + "?"))
                          run(() => api(path + "/" + f.id, "DELETE"));
                      }}
                    >
                      Delete file
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <label className="la-upload-zone">
          <span className="la-upload-copy">
            <UploadIcon />
            <span>Attach files to {item.title}</span>
          </span>
          <span className="la-upload-cta" aria-hidden="true">
            Choose files
          </span>
          <input
            className="la-upload-input"
            type="file"
            multiple
            accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.heif"
            onChange={(e) => {
              const batch = Array.from(e.target.files || []);
              e.target.value = "";
              run(async () => {
                for (const [i, file] of batch.entries()) {
                  progress(
                    "Uploading " +
                      (i + 1) +
                      " of " +
                      batch.length +
                      " · " +
                      file.name,
                  );
                  const body = new FormData();
                  body.append("file", file);
                  try {
                    await api(path, "POST", body);
                  } catch (err) {
                    throw Error(
                      file.name +
                        " · " +
                        err +
                        " Upload stopped. Earlier files were kept.",
                    );
                  }
                }
              });
            }}
          />
        </label>
        <small className="la-upload-hint">
          PDF, JPEG, PNG, WebP or HEIC/HEIF · 20 MB each. Identical files are
          kept once per entry.
        </small>
      </div>
    );
  }

  const event = view === "House" ? "Maintenance" : "Service";
  const recordFilesTotal = record
    ? record.files.length +
      history.reduce((sum, h) => sum + h.files.length, 0)
    : 0;

  return (
    <section className="admin la-page">
      <fieldset className="la-shell-fieldset" disabled={!!status}>
        <header className="la-hero">
          <div className="la-hero-copy">
            <p className="la-kicker">HOUSEHOLD · VEHICLES · TAX RECORDS</p>
            <h1>Life Admin</h1>
            <p className="la-hero-sub">
              Keep properties, vehicles, tax years, maintenance timelines and
              original documents organized in one calm local ledger.
            </p>
          </div>
          <div
            className="la-segmented"
            role="group"
            aria-label="Life Admin categories"
          >
            {views.map((v) => {
              const count = rows.filter((r) => r.kind === v).length;
              return (
                <button
                  type="button"
                  key={v}
                  aria-label={v}
                  aria-pressed={view === v}
                  className={`la-seg-btn${view === v ? " is-active" : ""}`}
                  onClick={() => {
                    choose(v);
                    select(0);
                    setTaskFilter("all");
                    setHistoryQuery("");
                    fail("");
                  }}
                >
                  <CategoryIcon view={v} />
                  <span aria-hidden="true">{v}</span>
                  <span className="la-seg-count" aria-hidden="true">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </header>

        <div className="la-kpi-strip" aria-label="Life Admin overview">
          <div
            className={`la-kpi-card${
              overdueTasksCount > 0
                ? " is-alert"
                : dueSoonTasksCount > 0
                  ? " is-warn"
                  : ""
            }`}
          >
            <span className="la-kpi-label">Open tasks</span>
            <strong className="la-kpi-value">{allOpenTasks.length}</strong>
            <span
              className={`la-kpi-sub${
                overdueTasksCount > 0
                  ? " is-coral"
                  : dueSoonTasksCount > 0
                    ? " is-amber"
                    : " is-sage"
              }`}
            >
              {overdueTasksCount > 0
                ? `${pluralize(overdueTasksCount, "overdue")} · shown on Today`
                : dueSoonTasksCount > 0
                  ? `${pluralize(dueSoonTasksCount, "task")} due within 7 days`
                  : "All caught up across records"}
            </span>
          </div>
          <div className="la-kpi-card">
            <span className="la-kpi-label">{plurals[view]}</span>
            <strong className="la-kpi-value">{list.length}</strong>
            <span className="la-kpi-sub">
              {pluralize(totalParentRecords, "total record")} in ledger
            </span>
          </div>
          <div className="la-kpi-card">
            <span className="la-kpi-label">Maintenance &amp; service</span>
            <strong className="la-kpi-value">{totalEventsCount}</strong>
            <span className="la-kpi-sub">
              {totalActivityCount > 0
                ? `${pluralize(totalActivityCount, "timeline update")} logged`
                : "Click any event for its timeline"}
            </span>
          </div>
          <div className="la-kpi-card">
            <span className="la-kpi-label">Stored originals</span>
            <strong className="la-kpi-value">{totalFilesCount}</strong>
            <span className="la-kpi-sub">
              Saved locally in daily-life.sqlite
            </span>
          </div>
        </div>

        <div className="la-status-slot" role="status">
          {status}
        </div>
        {!draft && error && (
          <p className="la-alert" role="alert">
            <span>{error}</span>
            <button
              type="button"
              className="la-btn-quiet"
              onClick={() => fail("")}
            >
              Dismiss
            </button>
          </p>
        )}

        <div className="la-workspace">
          <aside className="la-rail" aria-label={plurals[view]}>
            <div className="la-rail-head">
              <span className="la-kicker is-muted">{plurals[view]}</span>
              <span className="la-rail-count">{list.length}</span>
            </div>
            <button
              type="button"
              className="la-btn-primary la-rail-add"
              aria-label={"Add " + nouns[view]}
              onClick={() => add(view)}
            >
              <span aria-hidden="true">+</span> Add {nouns[view]}
            </button>
            <div className="la-rail-list">
              {list.map((r) => {
                const rChildren = rows.filter((c) => c.parent === r.id);
                const rOpenTasks = rChildren.filter(
                  (c) => c.kind === "Task" && c.fields.Status !== "Done",
                );
                const rOverdue = rOpenTasks.some(
                  (t) => t.fields.Due && t.fields.Due < nowIso,
                );
                const rEvents = rChildren.filter((c) => c.kind !== "Task");
                const rFiles =
                  r.files.length +
                  rEvents.reduce((sum, ev) => sum + ev.files.length, 0);
                return (
                  <button
                    type="button"
                    className="la-rail-item"
                    key={r.id}
                    aria-label={r.title}
                    aria-pressed={record?.id === r.id}
                    onClick={() => {
                      select(r.id);
                      setTaskFilter("all");
                      setHistoryQuery("");
                    }}
                  >
                    <span className="la-rail-item-title">{r.title}</span>
                    <span className="la-rail-item-meta" aria-hidden="true">
                      {rOverdue && (
                        <span className="la-rail-dot" title="Overdue task" />
                      )}
                      <span>{pluralize(rOpenTasks.length, "open task")}</span>
                      <span>·</span>
                      <span>
                        {view === "Taxes"
                          ? pluralize(rFiles, "file")
                          : pluralize(rEvents.length, "event")}
                      </span>
                    </span>
                  </button>
                );
              })}
              {!list.length && (
                <p className="la-rail-empty">
                  No {view === "House" ? "properties" : nouns[view] + "s"} yet.
                </p>
              )}
            </div>
          </aside>

          <section className="ledger la-ledger">
            {!record ? (
              <div className="la-empty-stage">
                <div className="la-empty-glyph">
                  <CategoryIcon view={view} />
                </div>
                <h2>
                  No {view === "House" ? "properties" : nouns[view] + "s"} yet
                </h2>
                <p>{hints[view]}</p>
                <button
                  type="button"
                  className="la-btn-primary"
                  onClick={() => add(view)}
                >
                  Create your first {nouns[view]}
                </button>
              </div>
            ) : (
              <>
                <div className="la-record-card">
                  <div className="la-record-top">
                    <div className="la-record-heading">
                      <span className="la-kicker">
                        <CategoryIcon view={view} />
                        {nouns[record.kind]}
                      </span>
                      <h2 className="la-record-title">{record.title}</h2>
                    </div>
                    <div className="la-record-actions">
                      <button
                        type="button"
                        className="la-btn-secondary"
                        onClick={() => {
                          fail("");
                          edit(record);
                        }}
                      >
                        Edit {nouns[record.kind]}
                      </button>
                      <button
                        type="button"
                        className="la-btn-danger-quiet"
                        onClick={() => remove(record)}
                      >
                        Delete {nouns[record.kind]}
                      </button>
                    </div>
                  </div>
                  <div className="la-meta-bar">
                    {record.fields.Address && (
                      <span className="la-pill">{record.fields.Address}</span>
                    )}
                    {record.fields.Year && (
                      <span className="la-pill">{record.fields.Year}</span>
                    )}
                    {record.fields.Make && (
                      <span className="la-pill">{record.fields.Make}</span>
                    )}
                    {record.fields.Model && (
                      <span className="la-pill">{record.fields.Model}</span>
                    )}
                    <span className="la-pill is-indigo">
                      {pluralize(openTasksCount, "open task")}
                    </span>
                    {view !== "Taxes" && (
                      <span className="la-pill">
                        {pluralize(history.length, nouns[event] + " event")}
                      </span>
                    )}
                    <span className="la-pill">
                      {pluralize(recordFilesTotal, "original file")}
                    </span>
                  </div>
                  {record.fields.Notes && (
                    <p className="la-notes-box">{record.fields.Notes}</p>
                  )}
                </div>

                <section className="la-section" aria-label="Tasks">
                  <div className="la-section-head">
                    <div className="la-section-title-group">
                      <h2>Tasks</h2>
                      {tasks.length > 0 && (
                        <span className="la-pill">
                          {openTasksCount} open · {doneTasksCount} done
                        </span>
                      )}
                    </div>
                    <div className="la-section-controls">
                      {openTasksCount > 0 && doneTasksCount > 0 && (
                        <div
                          className="la-filter-pills"
                          role="group"
                          aria-label="Filter tasks"
                        >
                          {(["all", "open", "done"] as const).map((mode) => (
                            <button
                              type="button"
                              key={mode}
                              className={`la-filter-pill${
                                taskFilter === mode ? " is-active" : ""
                              }`}
                              aria-pressed={taskFilter === mode}
                              onClick={() => setTaskFilter(mode)}
                            >
                              {mode === "all"
                                ? "All"
                                : mode === "open"
                                  ? "Open"
                                  : "Completed"}
                            </button>
                          ))}
                        </div>
                      )}
                      <button
                        type="button"
                        className="la-btn-primary"
                        onClick={() => add("Task", record.id)}
                      >
                        Add task
                      </button>
                    </div>
                  </div>

                  {!tasks.length ? (
                    <p className="la-empty-inline">
                      Set a due date for a reminder on Today, or leave it open.
                    </p>
                  ) : (
                    <div className="la-task-list">
                      {visibleTasks.map((t) => {
                        const isDone = t.fields.Status === "Done";
                        const isOverdue =
                          !isDone && Boolean(t.fields.Due && t.fields.Due < nowIso);
                        const isDueSoon =
                          !isDone &&
                          !isOverdue &&
                          Boolean(t.fields.Due && t.fields.Due <= soonIso);
                        return (
                          <article
                            key={t.id}
                            className={`la-task-card${
                              isDone ? " is-done" : ""
                            }${isOverdue ? " is-overdue" : ""}${
                              isDueSoon ? " is-due-soon" : ""
                            }${t.id === jump ? " linked" : ""}`}
                          >
                            <div className="la-task-top">
                              <div className="la-task-main">
                                <div className="la-task-title-row">
                                  <h3 className="la-task-title">{t.title}</h3>
                                  {renderTaskDuePill(t)}
                                  {t.id === jump && (
                                    <span className="la-pill is-indigo">
                                      Linked from Today
                                    </span>
                                  )}
                                </div>
                                {t.fields.Notes && (
                                  <p className="la-task-notes">
                                    {t.fields.Notes}
                                  </p>
                                )}
                              </div>
                              <div className="la-task-actions">
                                <button
                                  type="button"
                                  className={
                                    isDone ? "la-btn-secondary" : "la-btn-sage"
                                  }
                                  onClick={() =>
                                    save({
                                      ...t,
                                      fields: {
                                        ...t.fields,
                                        Status: isDone ? "Open" : "Done",
                                      },
                                    })
                                  }
                                >
                                  {isDone ? "Reopen" : "Complete"}
                                </button>
                                <button
                                  type="button"
                                  className="la-btn-quiet"
                                  onClick={() => {
                                    fail("");
                                    edit(t);
                                  }}
                                >
                                  Edit task
                                </button>
                                <button
                                  type="button"
                                  className="la-btn-danger-quiet"
                                  onClick={() => remove(t)}
                                >
                                  Delete task
                                </button>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>

                {view === "Taxes" ? (
                  <section className="la-section" aria-label="Documents">
                    <div className="la-section-head">
                      <div className="la-section-title-group">
                        <h2>Documents</h2>
                        <span className="la-pill">
                          {pluralize(record.files.length, "file")}
                        </span>
                      </div>
                    </div>
                    {files(record, true)}
                  </section>
                ) : (
                  <section
                    className="la-section"
                    aria-label={`${event} history`}
                  >
                    <div className="la-section-head">
                      <div className="la-section-title-group">
                        <h2>{event} history</h2>
                        {history.length > 0 && (
                          <span className="la-pill">
                            {pluralize(history.length, "entry", "entries")}
                          </span>
                        )}
                      </div>
                      <div className="la-section-controls">
                        {history.length >= 4 && (
                          <input
                            type="search"
                            className="la-search-input"
                            aria-label={`Filter ${nouns[event]} history`}
                            placeholder={`Filter ${nouns[event]}…`}
                            value={historyQuery}
                            onChange={(e) => setHistoryQuery(e.target.value)}
                          />
                        )}
                        <button
                          type="button"
                          className="la-btn-primary"
                          onClick={() => add(event, record.id)}
                        >
                          Log {nouns[event]}
                        </button>
                      </div>
                    </div>

                    {!history.length ? (
                      <p className="la-empty-inline">
                        Log your first visit or repair, then attach receipts and
                        photos.
                      </p>
                    ) : !visibleHistory.length ? (
                      <p className="la-empty-inline">
                        No {nouns[event]} events match “{historyQuery}”.
                      </p>
                    ) : (
                      <div className="la-event-list">
                        {visibleHistory.map((r) => {
                          const actCount = r.activity_count || 0;
                          return (
                            <article className="la-event-card" key={r.id}>
                              <div className="la-event-head">
                                <div className="la-event-identity">
                                  <div className="la-event-meta-row">
                                    {r.fields.Date && (
                                      <time
                                        className="la-pill"
                                        dateTime={r.fields.Date}
                                      >
                                        {r.fields.Date}
                                      </time>
                                    )}
                                    {r.fields.Mileage && (
                                      <span className="la-pill">
                                        {r.fields.Mileage} mi
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      className="la-timeline-chip"
                                      aria-haspopup="dialog"
                                      aria-label={`Open timeline for ${r.title}`}
                                      onClick={() => {
                                        fail("");
                                        openEvent(r.id);
                                      }}
                                    >
                                      <TimelineIcon />
                                      <span>
                                        {actCount > 0
                                          ? pluralize(actCount, "update")
                                          : "Timeline"}
                                      </span>
                                    </button>
                                  </div>
                                  <h3 className="la-event-heading">
                                    <button
                                      type="button"
                                      className="event-link"
                                      aria-haspopup="dialog"
                                      onClick={() => {
                                        fail("");
                                        openEvent(r.id);
                                      }}
                                    >
                                      {r.title}
                                    </button>
                                  </h3>
                                </div>
                                <div className="la-event-actions">
                                  <button
                                    type="button"
                                    className="la-btn-quiet"
                                    onClick={() => {
                                      fail("");
                                      edit(r);
                                    }}
                                  >
                                    Edit {nouns[r.kind]}
                                  </button>
                                  <button
                                    type="button"
                                    className="la-btn-danger-quiet"
                                    onClick={() => remove(r)}
                                  >
                                    Delete {nouns[r.kind]}
                                  </button>
                                </div>
                              </div>
                              {r.fields.Notes && (
                                <p className="la-event-notes">
                                  {r.fields.Notes}
                                </p>
                              )}
                              {files(r)}
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}
              </>
            )}
          </section>
        </div>
      </fieldset>

      {detail && (
        <EventDetail
          key={detail.id}
          item={detail}
          parentTitle={record?.title}
          close={() => openEvent(undefined)}
          onActivityCountChange={(count) =>
            set((prev) =>
              prev.map((row) =>
                row.id === detail.id ? { ...row, activity_count: count } : row,
              ),
            )
          }
        >
          <div className="la-status-slot" role="status">
            {status}
          </div>
          {error && (
            <p className="la-alert" role="alert">
              {error}
            </p>
          )}
          <fieldset className="la-detail-attachments" disabled={!!status}>
            <legend>Attachments</legend>
            {files(detail, true)}
          </fieldset>
        </EventDetail>
      )}

      {preview && (
        <AttachmentPreview
          file={preview}
          close={() => showPreview(undefined)}
        />
      )}

      {draft && (
        <dialog
          className="la-dialog admin-editor"
          ref={dialog}
          aria-labelledby="admin-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !status) {
              edit(undefined);
              fail("");
            }
          }}
          onCancel={(e) => {
            e.preventDefault();
            if (!status) {
              edit(undefined);
              fail("");
            }
          }}
        >
          <form
            className="la-dialog-surface"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const fields = { ...draft.fields };
              for (const name of [...inputs[draft.kind], "Notes"])
                fields[name] = String(data.get(name));
              save({ ...draft, title: String(data.get("Title")), fields });
            }}
          >
            <fieldset className="la-form-fieldset" disabled={!!status}>
              <header className="la-dialog-head">
                <div className="la-dialog-head-copy">
                  <span className="la-kicker">LIFE ADMIN</span>
                  <h2 id="admin-title">
                    {draft.id ? "Edit" : "New"} {nouns[draft.kind]}
                  </h2>
                  {draft.parent && record && (
                    <p className="la-dialog-subtitle">{record.title}</p>
                  )}
                </div>
                <button
                  type="button"
                  className="la-btn-quiet"
                  aria-label="Close editor"
                  onClick={() => {
                    edit(undefined);
                    fail("");
                  }}
                >
                  ✕
                </button>
              </header>

              <div className="la-dialog-body">
                <div className="la-form-grid">
                  {["Title", ...inputs[draft.kind]].map((name) => {
                    const isFull =
                      name === "Title" ||
                      name === "Address" ||
                      inputs[draft.kind].length === 1;
                    return (
                      <label
                        key={name}
                        className={`la-field${isFull ? " is-full" : ""}`}
                      >
                        <span>
                          {name === "Due" ? "Due date (optional)" : name}
                        </span>
                        <input
                          name={name}
                          autoFocus={name === 'Title'}
                          type={
                            ["Date", "Due"].includes(name)
                              ? "date"
                              : ["Year", "Mileage"].includes(name)
                                ? "number"
                                : "text"
                          }
                          placeholder={placeholders[name]}
                          min={
                            name === "Year"
                              ? 1000
                              : name === "Mileage"
                                ? 0
                                : undefined
                          }
                          max={name === "Year" ? 9999 : undefined}
                          required={
                            ["Title", "Date"].includes(name) ||
                            draft.kind === "Taxes"
                          }
                          maxLength={name === "Title" ? 180 : undefined}
                          defaultValue={
                            name === "Title" ? draft.title : draft.fields[name]
                          }
                        />
                      </label>
                    );
                  })}
                  <label className="la-field is-full">
                    <span>Notes</span>
                    <textarea
                      rows={4}
                      name="Notes"
                      placeholder="Warranty info, vendor details, filing notes…"
                      defaultValue={draft.fields.Notes}
                    />
                  </label>
                </div>
                {error && (
                  <p className="la-alert" role="alert">
                    {error}
                  </p>
                )}
              </div>

              <footer className="la-dialog-footer">
                <button
                  type="button"
                  className="la-btn-secondary"
                  onClick={() => {
                    edit(undefined);
                    fail("");
                  }}
                >
                  Cancel
                </button>
                <button className="la-btn-primary">Save</button>
              </footer>
            </fieldset>
          </form>
        </dialog>
      )}
    </section>
  );
}

type Entry = { id: number; day: string; note: string };

function EventDetail({
  item,
  parentTitle,
  close,
  onActivityCountChange,
  children,
}: {
  item: Item;
  parentTitle?: string;
  close: () => void;
  onActivityCountChange: (count: number) => void;
  children: React.ReactNode;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const path = root + "/" + item.id + "/activity";
  const [entries, setEntries] = useState<Entry[]>();
  const [editing, edit] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");

  useLayoutEffect(() => {
    const node = modal.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let active = true;
    api<Entry[]>(path)
      .then((rows) => {
        if (active) {
          setEntries(rows);
          onActivityCountChange(rows.length);
        }
      })
      .catch((e) => {
        if (active) fail(String(e));
      });
    return () => {
      active = false;
    };
  }, [path]);

  async function change(id?: number, data?: Omit<Entry, "id">) {
    setBusy(true);
    fail("");
    try {
      const updated = await api<Entry[]>(
        id ? path + "/" + id : path,
        !data ? "DELETE" : id ? "PUT" : "POST",
        data,
      );
      setEntries(updated);
      onActivityCountChange(updated.length);
      edit(undefined);
      if (data && !id) input.current?.form?.reset();
    } catch (e) {
      fail(String(e));
    } finally {
      setBusy(false);
    }
  }

  const f = item.fields;
  return (
    <dialog
      className="la-dialog event-detail"
      ref={modal}
      aria-labelledby="event-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="la-dialog-surface">
        <header className="la-dialog-head">
          <div className="la-dialog-head-copy">
            <span className="la-kicker">
              {item.kind === "Maintenance"
                ? "MAINTENANCE RECORD"
                : "SERVICE RECORD"}
              {parentTitle ? ` · ${parentTitle}` : ""}
            </span>
            <h2 id="event-title">{item.title}</h2>
            <div className="la-detail-meta">
              <time className="la-pill is-indigo" dateTime={f.Date}>
                {f.Date}
              </time>
              {f.Mileage && <span className="la-pill">{f.Mileage} mi</span>}
            </div>
          </div>
          <button type="button" className="la-btn-secondary" onClick={close}>
            Close
          </button>
        </header>

        <div className="la-dialog-body">
          {f.Notes && <p className="la-notes-box">{f.Notes}</p>}

          <section className="la-detail-section" aria-label="Activity timeline">
            <div className="la-detail-section-head">
              <h3>Activity timeline</h3>
              {entries && (
                <span className="la-pill">
                  {pluralize(entries.length, "entry", "entries")}
                </span>
              )}
            </div>

            {error && (
              <p className="la-alert" role="alert">
                {error}
              </p>
            )}
            {!entries && !error && (
              <p className="la-empty-inline" role="status">
                Loading…
              </p>
            )}

            {entries && (
              <fieldset className="la-timeline-fieldset" disabled={busy}>
                <form
                  className={`la-timeline-form${editing ? " is-editing" : ""}`}
                  key={editing?.id ?? 0}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    change(editing?.id, {
                      day: String(data.get("day")),
                      note: String(data.get("note")).trim(),
                    });
                  }}
                >
                  {editing && (
                    <div className="la-timeline-form-head">
                      <span>Editing timeline entry from {editing.day}</span>
                    </div>
                  )}
                  <div className="la-timeline-form-fields">
                    <label className="la-field">
                      <span>Activity date</span>
                      <input
                        type="date"
                        name="day"
                        required
                        defaultValue={editing?.day ?? todayIso()}
                      />
                    </label>
                    <label className="la-field">
                      <span>Activity note</span>
                      <textarea
                        ref={input}
                        name="note"
                        rows={2}
                        required
                        maxLength={10000}
                        placeholder="Contractor visit, phone call, quote, follow-up…"
                        defaultValue={editing?.note}
                      />
                    </label>
                  </div>
                  <div className="la-timeline-form-actions">
                    <button className="la-btn-primary">
                      {editing ? "Save entry" : "Add entry"}
                    </button>
                    {editing && (
                      <button
                        type="button"
                        className="la-btn-secondary"
                        onClick={() => edit(undefined)}
                      >
                        Cancel edit
                      </button>
                    )}
                  </div>
                </form>

                {!entries.length ? (
                  <p className="la-empty-inline">
                    No activity yet. Log contractor visits, phone calls, quotes,
                    or follow-ups above.
                  </p>
                ) : (
                  <ol className="la-timeline-list">
                    {entries.map((entry) => (
                      <li
                        key={entry.id}
                        className={editing?.id === entry.id ? "is-editing" : ""}
                      >
                        <div className="la-timeline-entry-head">
                          <time dateTime={entry.day}>{entry.day}</time>
                          <div className="la-timeline-entry-actions">
                            <button
                              type="button"
                              className="la-btn-quiet"
                              onClick={() => {
                                edit(entry);
                                requestAnimationFrame(() =>
                                  input.current?.focus(),
                                );
                              }}
                            >
                              Edit entry
                            </button>
                            <button
                              type="button"
                              className="la-btn-danger-quiet"
                              disabled={!!editing}
                              onClick={() => {
                                if (confirm("Delete this activity entry?"))
                                  change(entry.id);
                              }}
                            >
                              Delete entry
                            </button>
                          </div>
                        </div>
                        <p>{entry.note}</p>
                      </li>
                    ))}
                  </ol>
                )}
              </fieldset>
            )}
          </section>

          {children}
        </div>
      </div>
    </dialog>
  );
}
