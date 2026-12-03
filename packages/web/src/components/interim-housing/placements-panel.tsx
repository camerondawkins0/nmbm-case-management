import { HOUSING_BED_TYPE_LABELS } from "@nmbm/shared";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../lib/api.js";
import { can } from "../../lib/use-me.js";
import type { Me } from "../../lib/types.js";
import { DateText } from "../dates.js";
import { Pill } from "../flags.js";
import { money } from "../housing-section.js";
import { bedName, type Placement } from "./types.js";

// Where this client is living, if it's with NMBM, and where they lived
// before. A case manager opens the person, not the house, so "what is
// this person paying" is answered here as well as from their bed.
// Nothing at all for somebody who has never been placed: a permanent
// "no placements" box on every record would be noise.
export function PlacementsPanel({ participantId, me }: { participantId: string; me: Me }) {
  const [rows, setRows] = useState<Placement[] | null>(null);
  useEffect(() => {
    api<Placement[]>(`/api/participants/${participantId}/housing-placements`)
      .then(setRows)
      .catch(() => setRows([]));
  }, [participantId]);
  if (!rows || rows.length === 0) return null;
  const current = rows.find((s) => !s.exitDate);
  const earlier = rows.filter((s) => s.exitDate);
  return (
    <section aria-labelledby="placements-heading" className="nmbm-card nmbm-card--dense mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="placements-heading" className="ds-section-heading">
          Interim housing
        </h2>
        {can(me, "housing.beds.view") && (
          <Link to="/housing" className="ds-link text-sm">
            The bed board
          </Link>
        )}
      </div>
      {current && (
        <div className="ds-inset mt-3 rounded-md px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">
              {current.siteName}, room {current.roomName}, bed {current.bedLabel}
            </span>
            <Pill tone="muted">{HOUSING_BED_TYPE_LABELS[current.bedType]}</Pill>
            {current.state === "on_hold" ? <Pill tone="warn">bed held</Pill> : <Pill tone="ok">in residence</Pill>}
          </div>
          <p className="mt-1 text-ds-secondary">
            <span className="ds-num">{current.nights}</span> night{current.nights === 1 ? "" : "s"}, since <DateText value={current.entryDate} /> ·{" "}
            <span className="ds-num">{current.monthlyRent ? `${money(current.monthlyRent)} a month` : "rent not set"}</span>
          </p>
          {current.reviews.some((r) => r.due) && <p className="mt-1 text-xs text-state-warn">A review is due. It's written up from the bed board.</p>}
        </div>
      )}
      {earlier.length > 0 && (
        <>
          <h3 className="nmbm-label mt-3">Earlier placements</h3>
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {earlier.map((s) => (
              <li key={s.id} className="flex flex-wrap items-baseline gap-x-3">
                <span className="ds-num text-ds-muted">
                  {s.siteName} {bedName(s)}
                </span>
                <span className="text-ds-muted">{HOUSING_BED_TYPE_LABELS[s.bedType]}</span>
                <span className="ds-num text-ds-muted">
                  <DateText value={s.entryDate} /> → <DateText value={s.exitDate} />
                </span>
                <span className="ds-num">{money(s.monthlyRent) || "—"}</span>
                {s.exitOutcomeLabel && <span className="text-ds-secondary">{s.exitOutcomeLabel}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
