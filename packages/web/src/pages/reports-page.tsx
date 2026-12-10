import { useEffect, useMemo, useState } from "react";
import {
  REPORT_FILTER_OP_LABELS,
  REPORT_MAX_COLUMNS,
  REPORT_OPS_FOR_TYPE,
  REPORT_SCREEN_ROWS,
  type ReportColumnInfo,
  type ReportFilter,
  type ReportRequest,
  type ReportResult,
  type ReportSubjectInfo,
} from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import type { Me } from "../lib/types.js";
import { DateText } from "../components/dates.js";

// The report builder (R7/R8/M25). Pick what to report on, the columns or
// what to count by, dates and filters; run it, print it, download it, save
// it. Every rule — whose clients, whether names may appear, who may
// download — is the server's; this page only offers what the server
// says this person can use.

type Catalog = { subjects: ReportSubjectInfo[]; canExport: boolean; canIdentify: boolean; canShare: boolean };
type SavedReport = {
  id: string;
  name: string;
  description: string | null;
  definition: ReportRequest;
  shared: boolean;
  ownerId: string;
  ownerName: string;
  updatedAt: string;
};
type Mode = "rows" | "counts";

const message = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof Error ? e.message : fallback);

export default function ReportsPage({ me }: { me: Me }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [saved, setSaved] = useState<SavedReport[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [subjectKey, setSubjectKey] = useState("");
  const [mode, setMode] = useState<Mode>("rows");
  const [columns, setColumns] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState<string[]>([]);
  const [filters, setFilters] = useState<ReportFilter[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [identified, setIdentified] = useState(false);
  const [openSaved, setOpenSaved] = useState<SavedReport | null>(null);

  const [result, setResult] = useState<{ result: ReportResult; request: ReportRequest; at: Date } | null>(null);
  const [busy, setBusy] = useState<null | "run" | "export" | "save">(null);
  const [runError, setRunError] = useState<string | null>(null);

  const loadSaved = () =>
    api<{ reports: SavedReport[] }>("/api/saved-reports")
      .then((r) => setSaved(r.reports))
      .catch(() => undefined);

  useEffect(() => {
    api<Catalog>("/api/reports/subjects")
      .then((c) => {
        setCatalog(c);
        if (c.subjects[0]) choose(c.subjects[0]);
      })
      .catch((e) => setError(message(e, "Could not load reports")));
    void loadSaved();
  }, []);

  const subject = catalog?.subjects.find((s) => s.key === subjectKey) ?? null;
  const column = (key: string) => subject?.columns.find((c) => c.key === key);

  function choose(s: ReportSubjectInfo) {
    setSubjectKey(s.key);
    setColumns(s.defaultColumns);
    setGroupBy([]);
    setFilters([]);
    setMode("rows");
    setResult(null);
    setRunError(null);
    setOpenSaved(null);
  }

  function load(r: SavedReport) {
    const d = r.definition;
    setSubjectKey(d.subject);
    setColumns(d.columns ?? []);
    setGroupBy(d.groupBy ?? []);
    setMode((d.groupBy ?? []).length > 0 ? "counts" : "rows");
    setFilters(d.filters ?? []);
    setFrom(d.from ?? "");
    setTo(d.to ?? "");
    setIdentified(!!d.identified);
    setOpenSaved(r);
    setResult(null);
    setRunError(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // Names off takes any identifying column out of the report with it, so
  // the request never asks for something the switch says it doesn't.
  function setNames(on: boolean) {
    setIdentified(on);
    if (on || !subject) return;
    const ok = (k: string) => !column(k)?.identified;
    setColumns((cs) => cs.filter(ok));
    setGroupBy((gs) => gs.filter(ok));
    setFilters((fs) => fs.filter((f) => ok(f.column)));
  }

  const request: ReportRequest = useMemo(
    () => ({
      subject: subjectKey,
      columns: mode === "rows" ? columns : [],
      groupBy: mode === "counts" ? groupBy : [],
      filters,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      identified,
    }),
    [subjectKey, mode, columns, groupBy, filters, from, to, identified],
  );

  async function run() {
    setBusy("run");
    setRunError(null);
    try {
      const r = await api<ReportResult>("/api/reports/run", { method: "POST", body: JSON.stringify(request) });
      setResult({ result: r, request, at: new Date() });
    } catch (e) {
      setRunError(message(e, "Could not run the report"));
    } finally {
      setBusy(null);
    }
  }

  async function download() {
    setBusy("export");
    setRunError(null);
    try {
      const res = await fetch("/api/reports/export", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message ?? "Could not download the report");
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      const name = (openSaved?.name ?? subject?.label ?? "report").toLowerCase().replace(/[^a-z0-9]+/g, "-");
      a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setRunError(message(e, "Could not download the report"));
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p className="text-sm text-state-alert">{error}</p>;
  if (!catalog) return <p className="text-sm text-ds-muted">Loading…</p>;
  if (!subject) return <p className="text-sm text-ds-muted">There's nothing you can report on yet.</p>;

  const groups = [...new Set(catalog.subjects.map((s) => s.group))];
  const usable = subject.columns.filter((c) => identified || !c.identified);
  const ready = mode === "rows" ? columns.length > 0 : groupBy.length > 0;

  return (
    <div>
      <div className="print:hidden">
        <h1 className="ds-display">Reports</h1>
        <p className="mt-1 text-sm text-ds-muted">
          Build a report over the clients you can see: one row per record, or counts. Run it here, print it or save it
          as a PDF, download it as a spreadsheet, or save it to run again.
        </p>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_18rem] print:block">
        <div className="min-w-0">
          <section className="nmbm-card print:hidden" aria-label="Build a report">
            {openSaved && (
              <p className="mb-3 text-sm">
                <span className="font-semibold text-ds-ink">{openSaved.name}</span>{" "}
                <span className="text-ds-muted">
                  {openSaved.ownerId === me.id ? "— your saved report" : `— shared by ${openSaved.ownerName}`}
                </span>
              </p>
            )}

            <div className="flex flex-wrap items-end gap-4">
              <label className="flex flex-col gap-1 text-xs text-ds-secondary">
                Report on
                <select
                  className="nmbm-control"
                  value={subjectKey}
                  onChange={(e) => choose(catalog.subjects.find((s) => s.key === e.target.value)!)}
                >
                  {groups.map((g) => (
                    <optgroup key={g} label={g}>
                      {catalog.subjects
                        .filter((s) => s.group === g)
                        .map((s) => (
                          <option key={s.key} value={s.key}>
                            {s.label}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              {subject.dateLabel && (
                <>
                  <label className="flex flex-col gap-1 text-xs text-ds-secondary">
                    {subject.dateLabel} from
                    <input type="date" className="nmbm-control" value={from} onChange={(e) => setFrom(e.target.value)} />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-ds-secondary">
                    to
                    <input type="date" className="nmbm-control" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
                  </label>
                </>
              )}
            </div>
            <p className="mt-2 text-xs text-ds-muted">{subject.description}</p>

            {catalog.canIdentify && (
              <label className="mt-4 flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={identified} onChange={(e) => setNames(e.target.checked)} />
                <span>
                  Include names and contact details
                  <span className="block text-xs text-ds-muted">
                    Names, dates of birth, Medi-Cal CINs, addresses and anything typed about a client. Every report with
                    them is recorded in the audit log.
                  </span>
                </span>
              </label>
            )}

            <fieldset className="mt-5">
              <legend className="ds-section-heading">Show</legend>
              <div className="mt-2 flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2">
                  <input type="radio" name="mode" checked={mode === "rows"} onChange={() => setMode("rows")} />
                  One row per record
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="mode" checked={mode === "counts"} onChange={() => setMode("counts")} />
                  Counts by…
                </label>
              </div>
              <ColumnPicker
                columns={usable}
                selected={mode === "rows" ? columns : groupBy}
                max={mode === "rows" ? REPORT_MAX_COLUMNS : 4}
                onChange={mode === "rows" ? setColumns : setGroupBy}
              />
              {mode === "counts" && (
                <p className="mt-2 text-xs text-ds-muted">
                  Up to four. Each row is one combination, with how many records and how many different clients it
                  covers.
                </p>
              )}
              {!catalog.canIdentify && subject.columns.some((c) => c.identified) && (
                <p className="mt-2 text-xs text-ds-muted">Columns that name clients aren't offered to your role.</p>
              )}
            </fieldset>

            <Filters columns={usable} filters={filters} onChange={setFilters} />

            <div className="mt-5 flex flex-wrap items-center gap-2">
              <button className="nmbm-btn nmbm-btn--dark nmbm-btn--md" disabled={!ready || busy !== null} onClick={run}>
                {busy === "run" ? "Running…" : "Run report"}
              </button>
              {catalog.canExport && (
                <button className="nmbm-btn nmbm-btn--secondary nmbm-btn--md" disabled={!ready || busy !== null} onClick={download}>
                  {busy === "export" ? "Preparing…" : "Download CSV"}
                </button>
              )}
              {result && (
                <button className="nmbm-btn nmbm-btn--secondary nmbm-btn--md" onClick={() => window.print()}>
                  Print or save as PDF
                </button>
              )}
            </div>
            {catalog.canExport && (
              <p className="mt-2 text-xs text-ds-muted">Each download is recorded in the audit log.</p>
            )}
            {runError && <p className="mt-2 text-sm text-state-alert">{runError}</p>}

            <SaveForm
              key={openSaved?.id ?? "new"}
              me={me}
              open={openSaved}
              canShare={catalog.canShare}
              disabled={!ready || busy !== null}
              definition={request}
              onSaved={(r) => {
                setOpenSaved(r);
                void loadSaved();
              }}
              onRetired={() => {
                setOpenSaved(null);
                void loadSaved();
              }}
            />
          </section>

          {result && <Results subject={catalog.subjects.find((s) => s.key === result.request.subject)!} title={openSaved?.name} {...result} />}
        </div>

        <aside className="print:hidden" aria-label="Saved reports">
          <h2 className="ds-section-heading">Saved reports</h2>
          {saved.length === 0 ? (
            <p className="mt-1 text-sm text-ds-muted">None yet. Build one and save it to run it again.</p>
          ) : (
            <ul className="ds-list mt-2">
              {saved.map((r) => (
                <li key={r.id} className="px-3 py-2 text-sm">
                  <button className="text-left font-medium text-ds-ink hover:underline" onClick={() => load(r)}>
                    {r.name}
                  </button>
                  <span className="block text-xs text-ds-muted">
                    {catalog.subjects.find((s) => s.key === r.definition.subject)?.label ?? r.definition.subject}
                    {r.shared ? (r.ownerId === me.id ? " · shared by you" : ` · shared by ${r.ownerName}`) : " · only you"}
                  </span>
                  {r.description && <span className="block text-xs text-ds-muted">{r.description}</span>}
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}

function ColumnPicker({
  columns,
  selected,
  max,
  onChange,
}: {
  columns: ReportColumnInfo[];
  selected: string[];
  max: number;
  onChange: (keys: string[]) => void;
}) {
  // Kept in the catalog's order, which reads as a record does: who, then
  // what, then when.
  const toggle = (key: string, on: boolean) =>
    onChange(on ? columns.map((c) => c.key).filter((k) => k === key || selected.includes(k)) : selected.filter((k) => k !== key));
  return (
    <div className="mt-3 grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-2 xl:grid-cols-3">
      {columns.map((c) => (
        <label key={c.key} className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={selected.includes(c.key)}
            disabled={!selected.includes(c.key) && selected.length >= max}
            onChange={(e) => toggle(c.key, e.target.checked)}
          />
          <span>
            {c.label}
            {c.identified && <span className="ml-1 text-xs text-ds-muted">(names)</span>}
          </span>
        </label>
      ))}
    </div>
  );
}

function Filters({
  columns,
  filters,
  onChange,
}: {
  columns: ReportColumnInfo[];
  filters: ReportFilter[];
  onChange: (f: ReportFilter[]) => void;
}) {
  const set = (i: number, patch: Partial<ReportFilter>) => onChange(filters.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const first = columns[0];
  return (
    <fieldset className="mt-5">
      <legend className="ds-section-heading">Only include</legend>
      {filters.length === 0 && <p className="mt-1 text-xs text-ds-muted">Everything, within the dates above.</p>}
      <div className="mt-2 space-y-2">
        {filters.map((f, i) => {
          const c = columns.find((x) => x.key === f.column) ?? first!;
          const ops = REPORT_OPS_FOR_TYPE[c.type];
          const needsValue = f.op !== "empty" && f.op !== "not_empty";
          return (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Column"
                className="nmbm-control"
                value={f.column}
                onChange={(e) => {
                  const next = columns.find((x) => x.key === e.target.value)!;
                  set(i, { column: next.key, op: REPORT_OPS_FOR_TYPE[next.type][0]!, value: next.type === "boolean" ? "true" : "" });
                }}
              >
                {columns.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </select>
              <select aria-label="Condition" className="nmbm-control" value={f.op} onChange={(e) => set(i, { op: e.target.value as ReportFilter["op"] })}>
                {ops.map((op) => (
                  <option key={op} value={op}>
                    {c.type === "date" && op === "gte" ? "is on or after" : c.type === "date" && op === "lte" ? "is on or before" : c.type === "number" && op === "gte" ? "is at least" : c.type === "number" && op === "lte" ? "is at most" : REPORT_FILTER_OP_LABELS[op]}
                  </option>
                ))}
              </select>
              {needsValue &&
                (c.type === "boolean" ? (
                  <select aria-label="Value" className="nmbm-control" value={f.value ?? "true"} onChange={(e) => set(i, { value: e.target.value })}>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                ) : c.options ? (
                  <select aria-label="Value" className="nmbm-control" value={f.value ?? ""} onChange={(e) => set(i, { value: e.target.value })}>
                    <option value="">Choose…</option>
                    {c.options.map((o) => (
                      <option key={o}>{o}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    aria-label="Value"
                    className="nmbm-control"
                    type={c.type === "date" ? "date" : c.type === "number" ? "number" : "text"}
                    value={f.value ?? ""}
                    onChange={(e) => set(i, { value: e.target.value })}
                  />
                ))}
              <button className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => onChange(filters.filter((_, j) => j !== i))}>
                Remove
              </button>
            </div>
          );
        })}
      </div>
      {first && filters.length < 20 && (
        <button
          className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm mt-2"
          onClick={() =>
            onChange([...filters, { column: first.key, op: REPORT_OPS_FOR_TYPE[first.type][0]!, value: first.type === "boolean" ? "true" : "" }])
          }
        >
          Add a filter
        </button>
      )}
    </fieldset>
  );
}

function SaveForm({
  me,
  open,
  canShare,
  disabled,
  definition,
  onSaved,
  onRetired,
}: {
  me: Me;
  open: SavedReport | null;
  canShare: boolean;
  disabled: boolean;
  definition: ReportRequest;
  onSaved: (r: SavedReport) => void;
  onRetired: () => void;
}) {
  const mine = open && open.ownerId === me.id;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(mine ? open.name : "");
  const [description, setDescription] = useState(mine ? (open.description ?? "") : "");
  const [shared, setShared] = useState(mine ? open.shared : false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(asNew: boolean) {
    setBusy(true);
    setError(null);
    try {
      const body = JSON.stringify({ name, description: description || null, definition, shared });
      const saved = asNew || !mine
        ? await api<SavedReport>("/api/saved-reports", { method: "POST", body })
        : await api<SavedReport>(`/api/saved-reports/${open!.id}`, { method: "PATCH", body });
      onSaved({ ...saved, ownerName: me.displayName, definition });
      setEditing(false);
    } catch (e) {
      setError(message(e, "Could not save the report"));
    } finally {
      setBusy(false);
    }
  }

  async function retire() {
    setBusy(true);
    try {
      await api(`/api/saved-reports/${open!.id}/retire`, { method: "POST" });
      onRetired();
    } catch (e) {
      setError(message(e, "Could not remove the report"));
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-ds-border pt-4">
        <button className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" disabled={disabled} onClick={() => setEditing(true)}>
          {mine ? "Save changes…" : open ? "Save a copy…" : "Save this report…"}
        </button>
        {mine && (
          <button className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" disabled={busy} onClick={retire}>
            Remove from saved reports
          </button>
        )}
        {error && <p className="w-full text-sm text-state-alert">{error}</p>}
      </div>
    );
  }

  return (
    <form
      className="mt-4 space-y-3 border-t border-ds-border pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-ds-secondary">
        Name
        <input className="nmbm-control" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-xs text-ds-secondary">
        What it's for (optional)
        <input className="nmbm-control" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {canShare && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={shared} onChange={(e) => setShared(e.target.checked)} />
          <span>
            Share with everyone who builds reports
            <span className="block text-xs text-ds-muted">
              They can run it, over the clients they can see. Only you can change it.
            </span>
          </span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" disabled={busy}>
          {busy ? "Saving…" : mine ? "Save changes" : "Save"}
        </button>
        {mine && (
          <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" disabled={busy} onClick={() => save(true)}>
            Save as a new report
          </button>
        )}
        <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
      {error && <p className="text-sm text-state-alert">{error}</p>}
    </form>
  );
}

function Results({
  subject,
  title,
  result,
  request,
  at,
}: {
  subject: ReportSubjectInfo;
  title?: string;
  result: ReportResult;
  request: ReportRequest;
  at: Date;
}) {
  const label = (key: string) => subject.columns.find((c) => c.key === key)?.label ?? key;
  const conditions = [
    request.from || request.to
      ? `${subject.dateLabel}: ${request.from ? `from ${request.from}` : ""}${request.from && request.to ? " " : ""}${request.to ? `to ${request.to}` : ""}`
      : null,
    ...request.filters.map((f) => `${label(f.column)} ${REPORT_FILTER_OP_LABELS[f.op]}${f.value && f.op !== "empty" && f.op !== "not_empty" ? ` ${f.value === "true" ? "yes" : f.value === "false" ? "no" : f.value}` : ""}`),
  ].filter(Boolean);

  const cell = (v: ReportResult["rows"][number][string], type: string) => {
    if (v === null || v === undefined || v === "") return <span className="text-ds-muted">—</span>;
    if (v === true) return "Yes";
    if (v === false) return "No";
    if (type === "date") return <DateText value={String(v)} />;
    return String(v);
  };

  return (
    <section className="mt-6" aria-label="Report results">
      <h2 className="text-lg font-semibold text-ds-ink">{title ?? subject.label}</h2>
      <p className="text-xs text-ds-muted">
        {conditions.length ? conditions.join(" · ") : "All dates, no filters"}
        {request.identified ? " · includes names" : ""} · run {at.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}
      </p>
      <p className="mt-2 text-sm">
        {result.rows.length.toLocaleString("en-US")} {request.groupBy.length ? "group" : "row"}
        {result.rows.length === 1 ? "" : "s"}
        {result.truncated && (
          <span className="text-state-alert">
            {" "}— the first {REPORT_SCREEN_ROWS} only. Download it for the whole report, or narrow it.
          </span>
        )}
      </p>
      <div className="ds-panel mt-2">
        <div className="ds-panel__scroll">
          <table className="ds-table">
            <thead>
              <tr>
                {result.columns.map((c) => (
                  <th key={c.key} style={c.type === "number" ? { textAlign: "right" } : undefined}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row, i) => (
                <tr key={i}>
                  {result.columns.map((c) => (
                    <td key={c.key} className={c.type === "number" ? "text-right tabular-nums" : undefined}>
                      {cell(row[c.key] ?? null, c.type)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {result.rows.length === 0 && <p className="ds-panel__empty">Nothing matches.</p>}
      </div>
    </section>
  );
}
