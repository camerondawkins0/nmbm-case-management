import { useState } from "react";
import { reviewName, todayInOrg } from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { DateText } from "../dates.js";
import { Pill } from "../flags.js";
import { PersonLink } from "./bed-board.js";
import { bedName, personName, type DueFollowUp, type DueReview } from "./types.js";

// What has come due and not been done, above the tabs: the reviews and
// the calls after somebody leaves are the things that slip, and in the
// tracker the WSL board replaced nothing said one was outstanding.
// Only the clients the person looking can see.
export function DueLists({
  reviews,
  followUps,
  canRecord,
  onOpen,
  onChanged,
}: {
  reviews: DueReview[];
  followUps: DueFollowUp[];
  canRecord: boolean;
  onOpen: (stayId: string) => void;
  onChanged: (message: string) => void;
}) {
  if (reviews.length === 0 && followUps.length === 0) return null;
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      {reviews.length > 0 && (
        <section className="nmbm-card nmbm-card--dense">
          <h2 className="ds-section-heading">
            Reviews due <span className="ds-count ds-count--warn">{reviews.length}</span>
          </h2>
          <ul className="mt-2 flex flex-col gap-1.5 text-sm">
            {reviews.map((r) => (
              <li key={`${r.stayId}-${r.dayOffset}`} className="flex flex-wrap items-center gap-2">
                <PersonLink p={r} />
                <Pill tone="warn">{reviewName(r.dayOffset)}</Pill>
                <span className="ds-num text-xs text-ds-muted">{bedName(r)}</span>
                <span className="text-xs text-ds-muted">
                  due <DateText value={r.dueOn} />
                </span>
                <span className="flex-1" />
                <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => onOpen(r.stayId)}>
                  Open
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {followUps.length > 0 && (
        <section className="nmbm-card nmbm-card--dense">
          <h2 className="ds-section-heading">
            Follow-up calls due <span className="ds-count ds-count--warn">{followUps.length}</span>
          </h2>
          <ul className="mt-2 flex flex-col gap-1.5 text-sm">
            {followUps.map((f) => (
              <FollowUpRow key={`${f.stayId}-${f.dayOffset}`} f={f} canRecord={canRecord} onChanged={onChanged} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// A call is two facts: did you reach them, and are they still housed.
function FollowUpRow({ f, canRecord, onChanged }: { f: DueFollowUp; canRecord: boolean; onChanged: (message: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function record(stillHoused: boolean) {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/api/housing/placements/${f.stayId}/follow-ups`, {
        method: "POST",
        body: JSON.stringify({ dayOffset: f.dayOffset, completedOn: todayInOrg(), stillHoused }),
      });
      onChanged(`${f.dayOffset}-day call recorded for ${personName(f)}.`);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "That didn't go through.");
      setBusy(false);
    }
  }
  return (
    <li className="flex flex-wrap items-center gap-2">
      <PersonLink p={f} />
      <Pill tone="warn">{f.dayOffset}-day call</Pill>
      <span className="text-xs text-ds-muted">
        left <DateText value={f.exitDate} />, due <DateText value={f.dueOn} />
      </span>
      <span className="flex-1" />
      {canRecord &&
        (asking ? (
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-ds-secondary">Still housed when you reached them?</span>
            <button type="button" className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" disabled={busy} onClick={() => void record(true)}>
              Still housed
            </button>
            <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" disabled={busy} onClick={() => void record(false)}>
              No longer housed
            </button>
          </span>
        ) : (
          <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setAsking(true)}>
            Record
          </button>
        ))}
      {problem && <span className="w-full text-xs text-state-alert">{problem}</span>}
    </li>
  );
}
