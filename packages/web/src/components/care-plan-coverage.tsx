import { useState } from "react";
import {
  CARE_PLAN_AREAS,
  CARE_PLAN_RECIPIENT_LABELS,
  CARE_PLAN_RECIPIENTS,
  COVERAGE_ITEMS,
  COVERAGE_LABELS,
  PRACTICAL_SUPPORTS,
  todayInOrg,
  type CarePlanCoverage as Coverage,
  type CarePlanRecipient,
  type CarePlanShare,
  type CoverageItem,
  type CoverageMark,
} from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { DateText } from "./dates.js";

const GROUPS: { title: string; items: readonly CoverageItem[]; yes: string }[] = [
  { title: "Areas of the plan", items: CARE_PLAN_AREAS, yes: "In the plan" },
  { title: "Practical support", items: PRACTICAL_SUPPORTS, yes: "Offered" },
];

// What the plan covers, area by area, for the plans' audits: each one either
// in the plan or not needed. Marked by hand, because reading it out of the
// plan's words would be a guess. Marking takes nobody's approval off.
export function CarePlanCoverage({
  planId,
  coverage,
  editable,
  onChanged,
}: {
  planId: string;
  coverage: Coverage;
  editable: boolean;
  onChanged: (message: string) => void;
}) {
  const [draft, setDraft] = useState<Coverage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blank = COVERAGE_ITEMS.filter((k) => !coverage[k]).length;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    // Only what moved is sent, so somebody else's marks made meanwhile stay.
    const changed = Object.fromEntries(COVERAGE_ITEMS.filter((k) => draft![k] !== coverage[k]).map((k) => [k, draft![k] ?? null]));
    if (Object.keys(changed).length === 0) return setDraft(null);
    setBusy(true);
    setError(null);
    try {
      await api(`/api/care-plans/${planId}/coverage`, { method: "PATCH", body: JSON.stringify(changed) });
      setDraft(null);
      onChanged("What the plan covers was saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="ds-section-heading">What the Plan Covers</h3>
        {editable && !draft && (
          <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" onClick={() => setDraft(coverage)}>
            Mark areas
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-ds-muted">
        {blank === 0 ? "Every area is marked." : `${blank} of ${COVERAGE_ITEMS.length} not marked.`}
        {editable && " Health plans check that each is covered or not needed. Marking one doesn't change the plan's approval."}
      </p>
      {GROUPS.map((group) => (
        <fieldset key={group.title} className="mt-3">
          <legend className="nmbm-label">{group.title}</legend>
          {draft ? (
            <div className="mt-1.5 grid gap-3 sm:grid-cols-3">
              {group.items.map((k) => (
                <label key={k} className="ds-field">
                  {COVERAGE_LABELS[k]}
                  <select
                    className="nmbm-control"
                    value={draft[k] ?? ""}
                    onChange={(e) => {
                      const { [k]: _was, ...rest } = draft;
                      setDraft(e.target.value ? { ...rest, [k]: e.target.value as CoverageMark } : rest);
                    }}
                  >
                    <option value="">Not marked</option>
                    <option value="yes">{group.yes}</option>
                    <option value="not_needed">Not needed</option>
                  </select>
                </label>
              ))}
            </div>
          ) : (
            <dl className="ds-facts mt-1.5 sm:grid-cols-3">
              {group.items.map((k) => (
                <div key={k}>
                  <dt>{COVERAGE_LABELS[k]}</dt>
                  <dd className={coverage[k] ? undefined : "text-ds-muted"}>
                    {coverage[k] === "yes" ? group.yes : coverage[k] === "not_needed" ? "Not needed" : "Not marked"}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </fieldset>
      ))}
      {error && <p className="mt-3 text-sm text-state-alert">{error}</p>}
      {draft && (
        <div className="mt-3 flex gap-2">
          <button type="submit" disabled={busy} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
            {busy ? "Saving…" : "Save"}
          </button>
          <button type="button" onClick={() => setDraft(null)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
            Cancel
          </button>
        </div>
      )}
    </form>
  );
}

// Who the plan was given to, and when.
export function CarePlanShares({
  planId,
  shares,
  editable,
  onChanged,
}: {
  planId: string;
  shares: CarePlanShare[];
  editable: boolean;
  onChanged: (message: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [sharedOn, setSharedOn] = useState(todayInOrg());
  const [recipients, setRecipients] = useState<CarePlanRecipient[]>([]);
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function post(url: string, body: unknown, message: string) {
    setBusy(true);
    setError(null);
    try {
      await api(url, { method: "POST", body: JSON.stringify(body) });
      setAdding(false);
      setRecipients([]);
      setDetail("");
      setSharedOn(todayInOrg());
      onChanged(message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="ds-section-heading">Shared With</h3>
        {editable && !adding && (
          <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" onClick={() => setAdding(true)}>
            Record sharing
          </button>
        )}
      </div>
      {adding && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (recipients.length === 0) return setError("Say who it was shared with");
            void post(`/api/care-plans/${planId}/shares`, { sharedOn, recipients, detail }, "Sharing recorded.");
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="ds-field">
              Date shared
              <input type="date" required max={todayInOrg()} value={sharedOn} onChange={(e) => setSharedOn(e.target.value)} className="nmbm-control" />
            </label>
            <label className="ds-field sm:col-span-2">
              {recipients.includes("other") ? "Who else, and any detail" : "Detail (optional)"}
              <input
                value={detail}
                maxLength={500}
                required={recipients.includes("other")}
                onChange={(e) => setDetail(e.target.value)}
                placeholder="How it was sent, or to whom"
                className="nmbm-control"
              />
            </label>
          </div>
          <fieldset className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
            <legend className="nmbm-label mb-1.5">Shared with</legend>
            {CARE_PLAN_RECIPIENTS.map((r) => (
              <label key={r} className="ds-check">
                <input
                  type="checkbox"
                  checked={recipients.includes(r)}
                  onChange={() => setRecipients(recipients.includes(r) ? recipients.filter((x) => x !== r) : [...recipients, r])}
                />
                {CARE_PLAN_RECIPIENT_LABELS[r]}
              </label>
            ))}
          </fieldset>
          <div className="mt-3 flex gap-2">
            <button type="submit" disabled={busy} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
              {busy ? "Saving…" : "Save"}
            </button>
            <button type="button" onClick={() => setAdding(false)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <p className="mt-2 text-sm text-state-alert">{error}</p>}
      {shares.length === 0 ? (
        !adding && <p className="mt-2 text-sm text-ds-muted">Not recorded as shared with anyone.</p>
      ) : (
        <ul className="ds-list mt-2">
          {shares.map((s) => (
            <li key={s.id} className="px-3 py-2 text-sm">
              <span className={s.voidedAt ? "text-ds-muted line-through" : "text-ds-ink"}>
                <DateText value={s.sharedOn} /> · {s.recipients.map((r) => CARE_PLAN_RECIPIENT_LABELS[r]).join(", ")}
              </span>
              <p className="mt-0.5 text-xs text-ds-muted">
                {s.detail && `${s.detail} · `}recorded by {s.recordedByName}
                {s.voidReason && ` · void: ${s.voidReason}`}
              </p>
              {editable && !s.voidedAt && (
                <button
                  type="button"
                  className="ds-text-btn mt-1"
                  disabled={busy}
                  onClick={() => {
                    const reason = window.prompt("Why is this entry being voided? It stays on the record, marked void.");
                    if (reason?.trim()) void post(`/api/care-plan-shares/${s.id}/void`, { reason }, "Entry voided.");
                  }}
                >
                  Void
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
