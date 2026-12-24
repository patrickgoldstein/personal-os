import React, { useState, useEffect } from "react";
import { api } from "./academicShared";
export const tabs = ["Reading & Ideas", "Lab", "People", "Life Admin"] as const;
export type Tab = (typeof tabs)[number];
type Row = {
  id: number;
  kind: string;
  title: string;
  fields: Record<string, string>;
  source?: number;
};
type Data = {
  entries: Row[];
  sections: Record<Tab, string[]>;
  forms: Record<string, Record<string, string>>;
  today: string;
};
type Open = (tab: Tab, id?: number) => void;
export function Workspace({
  tab,
  id,
  open,
}: {
  tab: Tab;
  id: number;
  open: Open;
}) {
  const [data, set] = useState<Data>();
  const [kind, choose] = useState("");
  const [current, edit] = useState(0);
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  async function load(target: number, section?: string) {
    const d = await api<Data>("/workspace");
    set(d);
    choose(
      d.entries.find((r) => r.id === target)?.kind ||
        section ||
        d.sections[tab][0],
    );
    edit(target);
  }
  useEffect(() => {
    load(id).catch((e) => fail(e.message));
  }, []);
  async function run(fn: () => Promise<void>) {
    lock(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(String(e));
    } finally {
      lock(false);
    }
  }
  if (!data) return <p>{error || "Loading…"}</p>;
  const row = data.entries.find((r) => r.id === current);
  const spec = data.forms[kind];
  const linked = data.entries.find((r) => r.source === current);
  const source = data.entries.find((r) => r.id === row?.source);
  const entries = data.entries.filter((r) => r.kind === kind);
  return (
    <main className="folio">
      <h1>{tab}</h1>
      <header>
        {data.sections[tab].map((k) => (
          <button
            key={k}
            className={kind === k ? "" : "secondary"}
            onClick={() => {
              choose(k);
              edit(0);
            }}
          >
            {k}
          </button>
        ))}
      </header>
      <div className="sheets">
        <aside>
          <button onClick={() => edit(0)}>+ New entry</button>
          {[false, true].map((archive) => (
            <React.Fragment key={String(archive)}>
              {archive && entries.some((r) => archived(r)) && (
                <h3>Paused & shipped</h3>
              )}
              {entries
                .filter((r) => archived(r) === archive)
                .map((r) => (
                  <button
                    key={r.id}
                    className="secondary"
                    aria-pressed={current === r.id}
                    onClick={() => edit(r.id)}
                  >
                    {r.title}
                    <small>
                      {r.fields.Shelf || r.fields.Status || r.fields.Type}
                    </small>
                  </button>
                ))}
            </React.Fragment>
          ))}
          {!entries.length && <p>No entries yet.</p>}
        </aside>
        <form
          key={kind + current}
          onSubmit={(e) => {
            e.preventDefault();
            const { title, ...fields } = Object.fromEntries(
              new FormData(e.currentTarget),
            );
            run(async () =>
              load(
                await api<number>(
                  "/workspace" + (row ? "?id=" + row.id : ""),
                  "POST",
                  { title, kind, fields },
                ),
              ),
            );
          }}
        >
          <h2>{row?.title || kind}</h2>
          <label>
            Title
            <input
              name="title"
              required
              maxLength={500}
              defaultValue={row?.title}
            />
          </label>
          {Object.entries(spec).map(([label, rule]) => (
            <label key={label}>
              {label}
              {rule.includes("|") ? (
                <select name={label} defaultValue={row?.fields[label]}>
                  {rule.split("|").map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              ) : rule.endsWith("date") ? (
                <input
                  type="date"
                  required={rule === "required-date"}
                  name={label}
                  defaultValue={
                    row?.fields[label] ??
                    (rule === "required-date" ? data.today : "")
                  }
                />
              ) : rule === "number" ? (
                <input
                  type="number"
                  min="1"
                  max="3650"
                  name={label}
                  defaultValue={row?.fields[label]}
                />
              ) : (
                <textarea name={label} defaultValue={row?.fields[label]} />
              )}
            </label>
          ))}
          {kind === "Contacts" && (
            <fieldset>
              <legend>Quick interaction</legend>
              <input
                type="date"
                aria-label="Interaction date"
                defaultValue={data.today}
              />
              <input
                placeholder="Conversation note"
                aria-label="Conversation note"
              />
              <button
                type="button"
                onClick={(e) => {
                  const form = e.currentTarget.form!;
                  const [date, note] = Array.from(
                    e.currentTarget.parentElement!.querySelectorAll("input"),
                  );
                  if (!date.value || !note.value.trim()) return;
                  const last = form.elements.namedItem(
                    "Last catch-up",
                  ) as HTMLInputElement;
                  const log = form.elements.namedItem(
                    "Interaction log",
                  ) as HTMLTextAreaElement;
                  last.value =
                    last.value > date.value ? last.value : date.value;
                  log.value = (
                    date.value +
                    " · " +
                    note.value +
                    "\n" +
                    log.value
                  ).trim();
                  note.value = "";
                  form.requestSubmit();
                }}
              >
                Log & save
              </button>
            </fieldset>
          )}
          {error && <p role="alert">{error}</p>}
          <header>
            <button disabled={busy}>Save</button>
            {row && (
              <button
                disabled={busy}
                className="secondary"
                type="button"
                onClick={() =>
                  confirm("Delete this entry?") &&
                  run(async () => {
                    await api("/workspace/" + current, "DELETE");
                    await load(0, kind);
                  })
                }
              >
                Delete
              </button>
            )}
            {row && kind === "Sparks" && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () =>
                    open(
                      "Lab",
                      linked?.id ??
                        (await api<number>(
                          "/workspace/" + current + "/promote",
                          "POST",
                        )),
                    ),
                  )
                }
              >
                {linked ? "Open in Lab" : "Promote to Lab"}
              </button>
            )}
            {source && (
              <button
                type="button"
                onClick={() => open("Reading & Ideas", source.id)}
              >
                Source Spark · {source.title}
              </button>
            )}
          </header>
        </form>
      </div>
    </main>
  );
}
function archived(r: Row) {
  return ["Paused", "Shipped"].includes(r.fields.Status);
}
export function Reminders({ open }: { open: Open }) {
  const [items, set] = useState<
    { tab: Tab; id: number; message: string; title: string }[]
  >([]);
  const [failed, fail] = useState(false);
  useEffect(() => {
    api<typeof items>("/workspace/reminders")
      .then(set)
      .catch(() => fail(true));
  }, []);
  if (failed) return <p>Reminders unavailable</p>;
  return items.length ? (
    <section className="folio">
      <h2>Worth a moment</h2>
      <header>
        {items.map((i) => (
          <button
            className="secondary"
            key={i.tab + i.id + i.message}
            onClick={() => open(i.tab, i.id)}
          >
            {i.message} · {i.title}
          </button>
        ))}
      </header>
    </section>
  ) : null;
}
