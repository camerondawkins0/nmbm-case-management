import { useCallback, useEffect, useState } from "react";
import { formatClockTime, REPEAT_LABELS, REPEAT_MOST, REPEAT_WEEKS, repeatDays, type Repeat } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { DateText } from "./dates.js";

// What the Appointments, Transportation and Financial assistance tabs
// share: loading their list, saving to it, and the small forms that open
// under a row.

export function useRecordLog<T>(url: string, onChanged: (message: string) => void) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Said beside the form it's about, not at the top of a long record.
  const [error, setError] = useState<string | null>(null);
  // One form open at a time: "new", or "edit:<id>", "repeat:<id>", "outcome:<id>",
  // "void:<id>".
  const [open, setOpenForm] = useState<string | null>(null);

  const load = useCallback(() => {
    setFailed(false);
    api<T>(url)
      .then(setData)
      .catch(() => setFailed(true));
  }, [url]);
  useEffect(load, [load]);

  const setOpen = (form: string | null) => {
    setError(null);
    setOpenForm(form);
  };

  /** Runs a save; closes the form and reloads when it goes through. */
  async function save(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setOpenForm(null);
      onChanged(message);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }
  const send = (method: "POST" | "PATCH", path: string, body: unknown, message: string) =>
    save(() => api(path, { method, body: JSON.stringify(body) }), message);

  return { data, failed, busy, error, open, setOpen, save, send, load };
}

/** To come, or gone by with nothing said: still wanting something. */
export const stillOpen = (state: string) => state === "upcoming" || state === "today" || state === "outcome_due";

/** A day, and the time under it when there is one. */
export function DayAndTime({ day, time, struck }: { day: string; time?: string | null; struck?: boolean }) {
  return (
    <span className={struck ? "text-ds-muted line-through" : "text-ds-ink"}>
      <DateText value={day} />
      {time && <span className="block text-xs text-ds-secondary">{formatClockTime(time)}</span>}
    </span>
  );
}

/** The form that opens under a row, across the whole table. */
export function RowForm({ columns, children }: { columns: number; children: React.ReactNode }) {
  return (
    <tr>
      <td colSpan={columns}>{children}</td>
    </tr>
  );
}

export function LogForm({
  busy,
  error,
  submitLabel = "Save",
  blocked = false,
  onCancel,
  onSubmit,
  children,
}: {
  busy: boolean;
  error: string | null;
  submitLabel?: string;
  blocked?: boolean;
  onCancel: () => void;
  onSubmit: () => void;
  children: React.ReactNode;
}) {
  return (
    <form
      className="ds-inset flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">{children}</div>
      {error && (
        <p role="alert" className="nmbm-alert nmbm-alert--alert">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" disabled={busy || blocked}>
          {busy ? "Saving…" : submitLabel}
        </button>
        <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function VoidForm({ what, busy, error, onCancel, onSubmit }: { what: string; busy: boolean; error: string | null; onCancel: () => void; onSubmit: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <LogForm busy={busy} error={error} submitLabel={`Void ${what}`} onCancel={onCancel} onSubmit={() => onSubmit(reason)}>
      <label className="ds-field min-w-[14rem] flex-1">
        Why is it being voided?
        <input required autoFocus className="nmbm-control" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        <span>It stays on the record, marked void.</span>
      </label>
    </LogForm>
  );
}

/** Who wrote a row, and why it was voided if it was. */
export function RowTrail({ row, children }: { row: { recordedByName: string | null; voidReason: string | null }; children?: React.ReactNode }) {
  return (
    <span className="mt-0.5 block text-xs text-ds-muted">
      {children}
      Recorded by {row.recordedByName}
      {row.voidReason && ` · void: ${row.voidReason}`}
    </span>
  );
}

export function LogFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <p className="mt-3 text-sm text-state-alert">
      Couldn't load this.{" "}
      <button type="button" className="ds-text-btn" onClick={onRetry}>
        Try again
      </button>
    </p>
  );
}

/** What the add forms send: the entry, and how it repeats if it does. */
export type AddBody = Record<string, unknown> & { repeat?: Repeat | null };

/** What's typed about repeating; `read` is what to save, null for just once. */
export function useRepeat() {
  const [every, setEvery] = useState("");
  const [times, setTimes] = useState("4");
  const n = Number(times);
  const everyWeeks = REPEAT_WEEKS.find((w) => String(w) === every);
  const read: Repeat | null = everyWeeks && Number.isInteger(n) && n >= 2 && n <= REPEAT_MOST ? { everyWeeks, times: n } : null;
  return { every, setEvery, times, setTimes, read };
}

// For adding an appointment or a ride that comes round again. The days are
// spelled out before saving: a run is a lot to put right one at a time.
export function RepeatFields({ first, repeat, children }: { first: string; repeat: ReturnType<typeof useRepeat>; children?: React.ReactNode }) {
  return (
    <>
      <label className="ds-field">
        Repeats
        <select className="nmbm-control" value={repeat.every} onChange={(e) => repeat.setEvery(e.target.value)}>
          <option value="">Just once</option>
          {REPEAT_WEEKS.map((w) => (
            <option key={w} value={w}>
              {REPEAT_LABELS[w]}
            </option>
          ))}
        </select>
      </label>
      {repeat.every && (
        <label className="ds-field">
          How many in all
          <input
            type="number"
            required
            min={2}
            max={REPEAT_MOST}
            className="nmbm-control"
            value={repeat.times}
            onChange={(e) => repeat.setTimes(e.target.value)}
          />
        </label>
      )}
      {repeat.every && (
        <div className="w-full text-sm text-ds-secondary" aria-live="polite">
          {repeat.read && first ? (
            <p>
              Adds {repeat.read.times}:{" "}
              {repeatDays(first, repeat.read).map((day, i) => (
                <span key={day}>
                  {i > 0 && ", "}
                  <DateText value={day} />
                </span>
              ))}
              . Each can be changed or called off by itself afterward.
            </p>
          ) : (
            <p>Up to {REPEAT_MOST} at a time.</p>
          )}
          {children}
        </div>
      )}
    </>
  );
}
