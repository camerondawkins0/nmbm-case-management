import { useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import { Dialog } from "../dialog.js";
import { HOUSING_BED_TYPE_LABELS, type HousingBedType } from "@nmbm/shared";
import type { UtilizationMonth, UtilizationQuarter } from "./types.js";

const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const num = (v: number | null) => (v === null ? "—" : String(Math.round(v * 10) / 10));

// The monthly and quarterly figures, every one computed. In the tracker
// the WSL board replaced, four were typed by hand: the month's bed count,
// the narrative, and two quarterly percentages nothing in the workbook
// could have produced. Everybody in the house counts; nobody is named.
export function UtilizationTables({
  siteId,
  bedType,
  monthly,
  quarterly,
  canEdit: canEditHouse,
  onChanged,
}: {
  siteId: string;
  // Figures for one kind of bed. The month note and its hand-set bed count
  // are the whole house's, so they're read-only here: saving one from a
  // filtered view would clear the house's count.
  bedType: HousingBedType | null;
  monthly: UtilizationMonth[];
  quarterly: UtilizationQuarter[];
  canEdit: boolean;
  onChanged: (message: string) => void;
}) {
  const [editing, setEditing] = useState<UtilizationMonth | null>(null);
  const canEdit = canEditHouse && !bedType;
  if (monthly.length === 0) {
    return <p className="nmbm-card nmbm-card--dense text-sm text-ds-muted">Nothing to report yet. The months fill in once somebody is placed.</p>;
  }
  return (
    <div className="flex flex-col gap-6">
      {bedType && (
        <p className="text-sm text-ds-muted">
          {HOUSING_BED_TYPE_LABELS[bedType]} beds only, as each bed is set now, and the stays placed as {HOUSING_BED_TYPE_LABELS[bedType].toLowerCase()}. Month notes
          are for the whole house{canEditHouse ? "; choose All types to change one" : ""}.
        </p>
      )}
      <section>
        <h2 className="ds-section-heading mb-2">By month</h2>
        <div className="nmbm-table-wrap">
          <table className="nmbm-table">
            <thead>
              <tr>
                <th>Month</th>
                <th className="is-right">Beds in service</th>
                <th className="is-right">Occupancy</th>
                <th className="is-right">Admissions</th>
                <th className="is-right">Exits</th>
                <th className="is-right">Avg stay (days)</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {[...monthly].reverse().map((m) => (
                <tr key={m.month}>
                  <td className="is-mono">{m.month.slice(0, 7)}</td>
                  <td className="is-right is-mono">
                    {m.bedsInService}
                    {m.totalBedsOverride !== null && <span className="ml-1 text-xs text-ds-muted">set by hand</span>}
                  </td>
                  <td className="is-right is-mono font-semibold">{pct(m.occupancyRate)}</td>
                  <td className="is-right is-mono">{m.admissions}</td>
                  <td className="is-right is-mono">{m.exits}</td>
                  <td className="is-right is-mono">{num(m.averageStayDays)}</td>
                  <td>
                    {canEdit ? (
                      <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setEditing(m)}>
                        {m.narrative ? "Notes" : "Add notes"}
                      </button>
                    ) : (
                      <span className="text-xs text-ds-muted">{m.narrative ? "Has notes" : ""}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="ds-section-heading mb-2">By quarter</h2>
        <div className="nmbm-table-wrap">
          <table className="nmbm-table">
            <thead>
              <tr>
                <th>Quarter</th>
                <th className="is-right">Residents</th>
                <th className="is-right">Exits</th>
                <th className="is-right">Positive housing</th>
                <th className="is-right">Employment</th>
                <th className="is-right">Education</th>
                <th className="is-right">Housed at 90 days</th>
                <th className="is-right">Occupancy</th>
              </tr>
            </thead>
            <tbody>
              {[...quarterly].reverse().map((q) => (
                <tr key={q.quarter}>
                  <td>{q.quarter}</td>
                  <td className="is-right is-mono">{q.residentsServed}</td>
                  <td className="is-right is-mono">{q.exits}</td>
                  <td className="is-right is-mono">{pct(q.positiveHousingRate)}</td>
                  <td className="is-right is-mono">{pct(q.employmentRate)}</td>
                  <td className="is-right is-mono">{pct(q.educationRate)}</td>
                  <td className="is-right is-mono">{pct(q.housedAt90Rate)}</td>
                  <td className="is-right is-mono">{pct(q.occupancyRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 max-w-[80ch] text-xs text-ds-muted">
          A dash means nobody has been asked yet, which isn't the same as zero: education comes from the question on each placement, and the
          90-day figure from the calls actually made. What each exit outcome counts as is set in Settings, under Housing lists. Bed nights
          count the move-in day and not the move-out day, so the 9th of one month to the 9th of the next is 31 nights.
        </p>
      </section>

      {editing && (
        <MonthNoteDialog
          siteId={siteId}
          month={editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            onChanged(message);
          }}
        />
      )}
    </div>
  );
}

function MonthNoteDialog({ siteId, month, onClose, onSaved }: { siteId: string; month: UtilizationMonth; onClose: () => void; onSaved: (message: string) => void }) {
  const [narrative, setNarrative] = useState(month.narrative ?? "");
  const [override, setOverride] = useState(month.totalBedsOverride === null ? "" : String(month.totalBedsOverride));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Dialog labelId="month-note-title" title={`Notes for ${month.month.slice(0, 7)}`} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setProblem(null);
          try {
            await api("/api/housing/month-notes", {
              method: "PUT",
              body: JSON.stringify({ siteId, month: month.month, narrative: narrative || null, totalBedsOverride: override === "" ? null : Number(override) }),
            });
            onSaved(`Notes for ${month.month.slice(0, 7)} saved.`);
          } catch (err) {
            setProblem(err instanceof ApiError ? err.message : "That didn't go through.");
            setBusy(false);
          }
        }}
      >
        <label className="ds-field">
          <span>Narrative</span>
          <textarea className="nmbm-control" rows={5} value={narrative} onChange={(e) => setNarrative(e.target.value)} />
        </label>
        <label className="ds-field">
          <span>Beds in service (overrides the count from beds and outages)</span>
          <input type="number" min={0} className="nmbm-control is-mono w-32" value={override} placeholder={String(month.bedsInService)} onChange={(e) => setOverride(e.target.value)} />
          <p className="text-xs text-ds-muted">Leave empty to use the beds and outages on record. Set it only for a month whose bed count can't be rebuilt.</p>
        </label>
        {problem && <p className="nmbm-alert nmbm-alert--alert">{problem}</p>}
        <div>
          <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
