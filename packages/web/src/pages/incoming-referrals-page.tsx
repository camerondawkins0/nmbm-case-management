import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  INCOMING_REFERRAL_SOURCES,
  orgTime,
  OUTREACH_HOURS,
  PLAN_FEED_LABELS,
  PLAN_FEEDS,
  REFERRAL_PRIORITIES,
  REFERRAL_PRIORITY_LABELS,
  todayInOrg,
  type IncomingReferralSource,
  type Payer,
  type PlanFeed,
  type ReferralPriority,
} from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { PAYER_OPTIONS, REFERRAL_CLOSE_LABELS, REFERRAL_SOURCE_LABELS } from "../lib/labels.js";
import type { IncomingReferralRow } from "../lib/types.js";
import { Pill } from "../components/flags.js";
import { OutreachPill, PriorityPill, useNow } from "../components/first-outreach.js";
import { DateText, Timestamp } from "../components/dates.js";
import { PageHeader } from "../components/page-header.js";
import { TabList, TabPanel } from "../components/tabs.js";

type View = "open" | "outcome_owed" | "all";
const VIEWS: { value: View; label: string }[] = [
  { value: "open", label: "To deal with" },
  { value: "outcome_owed", label: "Tell the referrer" },
  { value: "all", label: "All" },
];

const inputClass = "nmbm-control";
// Long Beach's today, not UTC's: after 4pm here UTC is already tomorrow.
const today = () => todayInOrg();

// People referred to NMBM, before they're participants: intake's queue.
export default function IncomingReferralsPage() {
  const navigate = useNavigate();
  const notice = (useLocation().state as { notice?: string } | null)?.notice;
  const [view, setView] = useState<View>("open");
  const [rows, setRows] = useState<IncomingReferralRow[] | null>(null);
  const [counts, setCounts] = useState<{ open: number; outcomeOwed: number } | null>(null);
  const now = useNow();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    receivedDate: today(),
    receivedTime: orgTime(new Date()),
    priority: "routine" as ReferralPriority,
    planReferralDate: "",
    planAssignedDate: "",
    planFeed: "" as PlanFeed | "",
    sourceType: "health_plan" as IncomingReferralSource,
    sourceName: "",
    sourceContact: "",
    firstName: "",
    lastName: "",
    dateOfBirth: "",
    phone: "",
    payer: "" as Payer | "",
    reason: "",
  });

  const load = useCallback(() => {
    setRows(null);
    api<IncomingReferralRow[]>(`/api/incoming-referrals?view=${view}`)
      .then(setRows)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load referrals"));
    api<{ open: number; outcomeOwed: number }>("/api/incoming-referrals/counts")
      .then(setCounts)
      .catch(() => setCounts(null));
  }, [view]);
  useEffect(load, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const blank = (v: string) => (v.trim() === "" ? null : v);
      const created = await api<{ id: string }>("/api/incoming-referrals", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          receivedTime: fromPlan ? form.receivedTime : null,
          priority: fromPlan ? form.priority : null,
          planReferralDate: fromPlan ? blank(form.planReferralDate) : null,
          planAssignedDate: fromPlan ? blank(form.planAssignedDate) : null,
          planFeed: fromPlan ? blank(form.planFeed) : null,
          sourceName: blank(form.sourceName),
          sourceContact: blank(form.sourceContact),
          dateOfBirth: blank(form.dateOfBirth),
          phone: blank(form.phone),
          payer: form.payer === "" ? null : form.payer,
        }),
      });
      navigate(`/referrals-in/${created.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the referral");
    }
  }

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [key]: e.target.value });

  // The health plans' own rule, so only their referrals are asked for it.
  const fromPlan = form.sourceType === "health_plan";

  return (
    <div>
      <PageHeader
        title="Referrals in"
        intro={
          <>
            People referred to NMBM by a plan, hospital, court or partner. Each one stays here until they're admitted or
            the referral is closed, and the referrer is owed word of what happened.
          </>
        }
        actions={
          !adding && (
            <button onClick={() => setAdding(true)} className="nmbm-btn nmbm-btn--primary nmbm-btn--md">
              Record a referral
            </button>
          )
        }
      />

      {notice && (
        <p className="nmbm-alert nmbm-alert--ok mt-4">{notice}</p>
      )}
      {error && (
        <p className="nmbm-alert nmbm-alert--alert mt-4">
          {error}
        </p>
      )}

      {adding && (
        <form onSubmit={save} className="nmbm-card nmbm-card--dense mt-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="ds-field">
              Received
              <input type="date" required value={form.receivedDate} max={today()} onChange={set("receivedDate")} className={inputClass} />
            </label>
            {fromPlan && (
              <label className="ds-field">
                At what time
                <input type="time" required value={form.receivedTime} onChange={set("receivedTime")} className={inputClass} />
                <span>When NMBM received it. The {OUTREACH_HOURS} hours to reach out run from here.</span>
              </label>
            )}
            <label className="ds-field">
              From
              <select value={form.sourceType} onChange={set("sourceType")} className={inputClass}>
                {INCOMING_REFERRAL_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {REFERRAL_SOURCE_LABELS[s]}
                  </option>
                ))}
              </select>
            </label>
            {form.sourceType !== "self" && (
              <label className="ds-field">
                Who exactly
                <input value={form.sourceName} onChange={set("sourceName")} placeholder="e.g. Molina care team" className={inputClass} />
              </label>
            )}
            {form.sourceType !== "self" && (
              <label className="ds-field sm:col-span-3">
                Their contact (to report back)
                <input value={form.sourceContact} onChange={set("sourceContact")} placeholder="Name, phone or email" className={inputClass} />
              </label>
            )}
            {fromPlan && (
              <>
                <label className="ds-field">
                  Priority
                  <select value={form.priority} onChange={set("priority")} className={inputClass}>
                    {REFERRAL_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {REFERRAL_PRIORITY_LABELS[p]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ds-field">
                  Plan's referral date (if given)
                  <input type="date" value={form.planReferralDate} onChange={set("planReferralDate")} className={inputClass} />
                </label>
                <label className="ds-field">
                  Plan's assignment date (if given)
                  <input type="date" value={form.planAssignedDate} onChange={set("planAssignedDate")} className={inputClass} />
                </label>
                <label className="ds-field">
                  How the plan sent it
                  <select value={form.planFeed} onChange={set("planFeed")} className={inputClass}>
                    <option value="">Not recorded</option>
                    {PLAN_FEEDS.map((f) => (
                      <option key={f} value={f}>
                        {PLAN_FEED_LABELS[f]}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label className="ds-field">
              First name
              <input required value={form.firstName} onChange={set("firstName")} className={inputClass} />
            </label>
            <label className="ds-field">
              Last name
              <input required value={form.lastName} onChange={set("lastName")} className={inputClass} />
            </label>
            <label className="ds-field">
              Date of birth (if given)
              <input type="date" value={form.dateOfBirth} onChange={set("dateOfBirth")} className={inputClass} />
            </label>
            <label className="ds-field">
              Phone
              <input value={form.phone} onChange={set("phone")} className={inputClass} />
            </label>
            <label className="ds-field">
              Payer
              <select value={form.payer} onChange={set("payer")} className={inputClass}>
                <option value="">Not known</option>
                {PAYER_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="ds-field sm:col-span-3">
              Why they were referred
              <textarea required rows={3} value={form.reason} onChange={set("reason")} className={inputClass} />
            </label>
          </div>
          <div className="mt-3 flex gap-2">
            <button type="submit" className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
              Save
            </button>
            <button type="button" onClick={() => setAdding(false)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Cancel
            </button>
          </div>
        </form>
      )}

      <TabList
        tabs={VIEWS.map((v) => {
          const n = v.value === "open" ? counts?.open : v.value === "outcome_owed" ? counts?.outcomeOwed : undefined;
          return { id: v.value, label: n === undefined ? v.label : `${v.label} (${n})` };
        })}
        active={view}
        onChange={(id) => setView(id as View)}
        idPrefix="referrals"
        label="Referrals in"
      />

      <TabPanel id={view} active={view} idPrefix="referrals">
        {!rows ? (
          <p className="mt-4 text-sm text-ds-muted">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="mt-4 text-sm text-ds-muted">
            {view === "open" ? "Nothing waiting." : view === "outcome_owed" ? "Every referrer has been told." : "No referrals yet."}
          </p>
        ) : (
          <ul className="ds-list">
            {rows.map((r) => (
              <li key={r.id} className="px-4 py-3 text-sm">
                <div className="ds-cols ds-cols--wide">
                  <Link to={`/referrals-in/${r.id}`} className="ds-person hover:underline">
                    {r.firstName} {r.lastName}
                  </Link>
                  <span className="flex flex-wrap items-center gap-1.5">
                  {/* With a deadline running, that's what to say; the age of
                      the referral only matters for the ones without. */}
                  {r.outreach && (r.status === "new" || r.status === "contacting") ? (
                    <>
                      <PriorityPill priority={r.priority} />
                      <OutreachPill outreach={r.outreach} now={now} />
                    </>
                  ) : (
                    <>
                      {r.status === "new" && <Pill tone={r.daysWaiting > 2 ? "alert" : "warn"}>new · {r.daysWaiting}d</Pill>}
                      {r.status === "contacting" && <Pill tone="warn">in hand</Pill>}
                    </>
                  )}
                  {r.status === "admitted" && <Pill tone="ok">admitted</Pill>}
                  {r.status === "closed" && <Pill tone="muted">{r.closeReason ? REFERRAL_CLOSE_LABELS[r.closeReason] : "closed"}</Pill>}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-ds-muted">
                  {r.sourceName || REFERRAL_SOURCE_LABELS[r.sourceType]}
                  {r.viaPartnerLink && " (partner link)"} · received <DateText value={r.receivedDate} />
                  {r.dateOfBirth && (
                    <>
                      {" "}
                      · born <DateText value={r.dateOfBirth} />
                    </>
                  )}
                  {r.outreach && (r.outreach.state === "due" || r.outreach.state === "missed") && r.status !== "closed" && (
                    <>
                      {" "}
                      · reach out by <Timestamp at={r.outreach.dueAt} withTime />
                    </>
                  )}
                </p>
                <p className="mt-1 line-clamp-2 text-xs text-ds-secondary">{r.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </TabPanel>
    </div>
  );
}
