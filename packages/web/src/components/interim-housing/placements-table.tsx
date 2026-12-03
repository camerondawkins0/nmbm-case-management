import { useState } from "react";
import { todayInOrg } from "@nmbm/shared";
import { DateText } from "../dates.js";
import { Pill } from "../flags.js";
import { money } from "../housing-section.js";
import { useShowMore } from "../show-more.js";
import { PersonLink } from "./bed-board.js";
import { HOUSING_BED_TYPE_LABELS } from "@nmbm/shared";
import { bedName, type Placement } from "./types.js";

// Every placement in the house, newest first. The rent is a column, since
// "who is paying what" gets asked of everybody at once.
export function PlacementsTable({ rows, notShown, onOpen }: { rows: Placement[]; notShown: number; onOpen: (stayId: string) => void }) {
  const more = useShowMore(rows, 20);
  if (rows.length === 0) {
    return (
      <p className="nmbm-card nmbm-card--dense text-sm text-ds-muted">
        No placements yet.{notShown > 0 && ` ${notShown} placement${notShown === 1 ? " is" : "s are"} of clients you can't see.`}
      </p>
    );
  }
  return (
    <div>
      <div className="nmbm-table-wrap">
        <table className="nmbm-table">
          <thead>
            <tr>
              <th>Resident</th>
              <th>Bed</th>
              <th>Type</th>
              <th>Dates</th>
              <th className="is-right">Nights</th>
              <th className="is-right">Rent</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {more.shown.map((s) => (
              <tr key={s.id} className={s.exitDate ? "" : "is-clickable"} onClick={() => !s.exitDate && onOpen(s.id)}>
                <td>
                  <PersonLink p={s} />
                </td>
                <td className="is-mono">{bedName(s)}</td>
                <td>{HOUSING_BED_TYPE_LABELS[s.bedType]}</td>
                <td className="is-mono">
                  <DateText value={s.entryDate} /> → {s.exitDate ? <DateText value={s.exitDate} /> : "now"}
                </td>
                <td className="is-right is-mono">{s.nights}</td>
                <td className="is-right is-mono">{money(s.monthlyRent) || "—"}</td>
                <td>
                  {s.exitOutcomeLabel ? (
                    <Pill tone="muted">{s.exitOutcomeLabel}</Pill>
                  ) : s.state === "on_hold" ? (
                    <Pill tone="warn">bed held</Pill>
                  ) : (
                    <Pill tone="ok">in residence</Pill>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more.toggle}
      {notShown > 0 && (
        <p className="mt-2 text-xs text-ds-muted">
          {notShown} more placement{notShown === 1 ? " is" : "s are"} of clients you can't see. They count in the figures; nobody is named.
        </p>
      )}
    </div>
  );
}

// The placements that overlap a period, as a spreadsheet: who, where, the
// nights in the period, rent and what was chosen — not the notes. Each
// download is recorded in the audit log.
export function PlacementsExport({ siteId }: { siteId: string }) {
  const today = todayInOrg();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/housing/placements-export", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ siteId, from, to }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message ?? "Could not export");
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `housing-placements-${from}-to-${to}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={download} className="nmbm-card nmbm-card--dense mt-6">
      <h2 className="ds-section-heading">Placements for reporting</h2>
      <p className="mt-1 text-xs text-ds-muted">
        A spreadsheet of everybody living here in a period: bed, dates, nights in the period, rent, agreement, referral source, target
        population and exit outcome — not the notes. Each download is recorded in the audit log.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="ds-field">
          <span>From</span>
          <input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} className="nmbm-control" />
        </label>
        <label className="ds-field">
          <span>To</span>
          <input type="date" required value={to} min={from} onChange={(e) => setTo(e.target.value)} className="nmbm-control" />
        </label>
        <button disabled={busy} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
          {busy ? "Preparing…" : "Download CSV"}
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-state-alert">{error}</p>}
    </form>
  );
}
