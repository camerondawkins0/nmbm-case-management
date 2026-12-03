import { useState } from "react";
import { todayInOrg, HOUSING_BED_TYPE_LABELS } from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { useConfigLists } from "../../lib/config.js";
import { Dialog } from "../dialog.js";
import { parseSearch, useParticipantSearch } from "../participant-search.js";
import { money } from "../housing-section.js";
import { bedName, type BedRow } from "./types.js";

// Placing somebody in a bed. The resident is a client record, so their
// notes, care plan and documents stay on one file. The move-in date can
// be backdated: placements get written up after the fact.
export function PlaceDialog({ bed, onClose, onPlaced }: { bed: BedRow; onClose: () => void; onPlaced: (message: string) => void }) {
  const lists = useConfigLists();
  const [query, setQuery] = useState("");
  const results = useParticipantSearch(parseSearch(query));
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [form, setForm] = useState({ entryDate: todayInOrg(), agreementId: "", referralSourceId: "", targetPopulationId: "", education: "", rent: "" });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function place(e: React.FormEvent) {
    e.preventDefault();
    if (!picked) return;
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/housing/placements", {
        method: "POST",
        body: JSON.stringify({
          bedId: bed.bedId,
          participantId: picked.id,
          entryDate: form.entryDate,
          agreementId: form.agreementId || null,
          referralSourceId: form.referralSourceId || null,
          targetPopulationId: form.targetPopulationId || null,
          enrolledInEducation: form.education === "" ? null : form.education === "yes",
          // Blank sends nothing, and the server uses the room's rate; a
          // blank can't mean both "the usual" and "nothing".
          ...(form.rent.trim() ? { monthlyRent: form.rent.trim() } : {}),
        }),
      });
      onPlaced(`Placed ${picked.name} in ${bedName(bed)}.`);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : "That didn't go through. Nothing was changed.");
      setBusy(false);
    }
  }

  const select = (key: "housing_agreements" | "housing_referral_sources" | "housing_target_populations", field: "agreementId" | "referralSourceId" | "targetPopulationId", text: string) => (
    <label className="ds-field">
      <span>{text}</span>
      <select className="nmbm-control" value={form[field]} onChange={set(field)}>
        <option value="">Not set</option>
        {(lists?.[key] ?? []).map((i) => (
          <option key={i.id} value={i.id}>
            {i.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <Dialog labelId="place-dialog-title" title={`Place somebody in ${bedName(bed)}`}
      description={`${HOUSING_BED_TYPE_LABELS[bed.bedType]} bed, so the placement counts as ${HOUSING_BED_TYPE_LABELS[bed.bedType].toLowerCase()}. The resident is a client record, so their notes and documents stay on one file.`} onClose={onClose}>
      <form onSubmit={place} className="flex flex-col gap-3">
        {!picked ? (
          <label className="ds-field">
            <span>Who</span>
            <input type="search" className="nmbm-control" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, or date of birth" autoFocus />
            {results && (
              <ul className="ds-list mt-1 max-h-52 overflow-y-auto">
                {results.filter((r) => r.active).length === 0 && <li className="px-3 py-2 text-sm text-ds-muted">No current clients you can open match.</li>}
                {results
                  .filter((r) => r.active)
                  .map((r) => (
                    <li key={r.id}>
                      <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-ds-subtle" onClick={() => setPicked({ id: r.id, name: `${r.firstName} ${r.lastName}` })}>
                        <span className="ds-person">
                          {r.firstName} {r.lastName}
                        </span>
                        <span className="ds-num text-xs text-ds-muted">{r.dateOfBirth}</span>
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </label>
        ) : (
          <div className="ds-inset flex items-center justify-between rounded-md px-3 py-2 text-sm">
            <span className="ds-person">{picked.name}</span>
            <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setPicked(null)}>
              Change
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="ds-field">
            <span>Moved in</span>
            <input type="date" required className="nmbm-control" value={form.entryDate} max={todayInOrg()} onChange={set("entryDate")} />
          </label>
          <label className="ds-field">
            <span>Monthly rent</span>
            <input className="nmbm-control is-mono" inputMode="decimal" value={form.rent} placeholder={bed.roomMonthlyRent ?? "Not set"} onChange={set("rent")} />
            <p className="text-xs text-ds-muted">
              {bed.roomMonthlyRent ? `Blank for the room's ${money(bed.roomMonthlyRent)} a month. 0 if they pay nothing.` : "This room has no standard rate. 0 if they pay nothing."}
            </p>
          </label>
          {select("housing_agreements", "agreementId", "Agreement")}
          {select("housing_referral_sources", "referralSourceId", "Referral source")}
          {select("housing_target_populations", "targetPopulationId", "Target population")}
          <label className="ds-field">
            {/* Three answers, not two: not asked isn't no. */}
            <span>In education or training</span>
            <select className="nmbm-control" value={form.education} onChange={set("education")}>
              <option value="">Not asked</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
        </div>

        {problem && (
          <p className="nmbm-alert nmbm-alert--alert" role="alert">
            {problem}
          </p>
        )}
        <div className="ds-dialog__foot">
          <span className="text-xs text-ds-muted">The 90-day and 6-month reviews are dated from the move-in.</span>
          <button className="nmbm-btn nmbm-btn--dark nmbm-btn--md" disabled={!picked || !form.entryDate || busy}>
            {busy ? "Placing…" : "Place in this bed"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
