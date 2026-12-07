import { useEffect, useState } from "react";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../lib/api.js";
import type { AssignableWorker, IncomingReferralDetail } from "../lib/types.js";
import { PARTICIPANT_LABEL, PARTICIPANT_LABEL_PLURAL, formatPhone, todayInOrg } from "@nmbm/shared";
import type { Payer } from "@nmbm/shared";
import { SearchResults, useParticipantSearch } from "../components/participant-search.js";
import { PAYER_OPTIONS } from "../lib/labels.js";
import { DetailsFields, detailsPayload, emptyDetails } from "../components/client-details.js";
import { DateText } from "../components/dates.js";

const PAYERS = PAYER_OPTIONS;

// Intake in one screen: the record, the episode that starts the 30-day
// care plan clock, and the named worker. M3 — what a funder
// additionally requires at intake — is still unanswered, so contact,
// address, insurance and emergency contact are asked for but optional.
export default function IntakePage() {
  const navigate = useNavigate();
  // Admitting somebody from the referrals queue. The id travels in the
  // URL, never their name or birthday — those are fetched, so they don't
  // end up in browser history or request logs.
  const [params] = useSearchParams();
  const referralId = params.get("referral");
  const [referral, setReferral] = useState<IncomingReferralDetail | null>(null);
  const [workers, setWorkers] = useState<AssignableWorker[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Set when the server says a record with this name and birthday already
  // exists. The only way past it is saying, deliberately, that this is
  // someone else — and that's written to the audit log.
  const [possibleDuplicate, setPossibleDuplicate] = useState<string | null>(null);
  const [confirmedDifferent, setConfirmedDifferent] = useState(false);
  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    dateOfBirth: "",
    payer: "" as Payer | "",
    assignedWorkerId: "",
    secondaryWorkerId: "",
    startDate: todayInOrg(),
  });
  const [details, setDetails] = useState(emptyDetails);

  // R10: a returning client belongs on their existing record. Look as
  // soon as there's a birthday or a last name to go on, before anyone has
  // typed out the rest of the form.
  const returningQuery = form.dateOfBirth
    ? { dob: form.dateOfBirth }
    : form.lastName.trim().length >= 2
      ? { q: `${form.firstName} ${form.lastName}`.trim() }
      : null;
  const returning = useParticipantSearch(returningQuery);

  useEffect(() => {
    setPossibleDuplicate(null);
    setConfirmedDifferent(false);
  }, [form.firstName, form.lastName, form.dateOfBirth]);

  useEffect(() => {
    if (!referralId) return;
    api<IncomingReferralDetail>(`/api/incoming-referrals/${referralId}`)
      .then((r) => {
        setReferral(r);
        setForm((f) => ({
          ...f,
          firstName: r.firstName,
          lastName: r.lastName,
          dateOfBirth: r.dateOfBirth ?? "",
          payer: r.payer ?? "",
        }));
        // What a partner sent with the referral, so it isn't typed twice.
        setDetails((d) => ({
          ...d,
          phone: r.phone ? formatPhone(r.phone) : d.phone,
          addressLine1: r.addressLine1 ?? d.addressLine1,
          addressLine2: r.addressLine2 ?? d.addressLine2,
          city: r.city ?? d.city,
          state: r.state ?? d.state,
          postalCode: r.postalCode ?? d.postalCode,
        }));
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the referral"));
  }, [referralId]);

  useEffect(() => {
    api<AssignableWorker[]>("/api/participants/assignable-workers")
      .then(setWorkers)
      .catch(() => setWorkers([]));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const result = await api<{ participant: { id: string } }>("/api/participants/intake", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          ...detailsPayload(details),
          payer: form.payer === "" ? undefined : form.payer,
          secondaryWorkerId: form.secondaryWorkerId || undefined,
          confirmNotDuplicate: confirmedDifferent || undefined,
          incomingReferralId: referral?.id,
        }),
      });
      // Admitted onto somebody else's caseload, the record is one intake
      // can't open — say it worked rather than landing on "not found".
      const id = result.participant.id;
      const worker = workers.find((w) => w.id === form.assignedWorkerId)?.displayName ?? "their case manager";
      const notice = `${form.firstName} ${form.lastName} admitted and assigned to ${worker}.`;
      try {
        await api(`/api/participants/${id}`);
        navigate(`/participants/${id}`);
      } catch {
        navigate(referral ? "/referrals-in" : "/participants", { state: { notice } });
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "possible_duplicate") {
        setPossibleDuplicate(e.message);
      } else {
        setError(e instanceof ApiError ? e.message : "Could not complete intake");
      }
      setSaving(false);
    }
  }

  const field = "nmbm-control";
  const label = "ds-field";

  return (
    <div>
      <Breadcrumbs trail={[{ label: PARTICIPANT_LABEL_PLURAL, to: "/participants" }, { label: `New ${PARTICIPANT_LABEL.toLowerCase()}` }]} />
      <h1 className="ds-display">New {PARTICIPANT_LABEL.toLowerCase()}</h1>
      <p className="mt-1 text-sm text-ds-muted">
        Opens an episode and starts the 30-day care plan countdown.
      </p>

      {referral && (
        <p className="nmbm-alert nmbm-alert--info mt-4">
          Admitting from the referral by {referral.sourceName || "a referrer"} received <DateText value={referral.receivedDate} />.
          Admitting closes the referral.
        </p>
      )}

      {error && (
        <p className="nmbm-alert nmbm-alert--alert mt-4">
          {error}
        </p>
      )}

      <form onSubmit={submit} className="mt-6 flex flex-col gap-6">
        {/* What admission needs on the left, the optional details beside it,
            so the whole form fits on a laptop screen without scrolling. */}
        <div className="ds-split ds-split--even">
        <div className="nmbm-card flex flex-col gap-4">
        <h2 className="ds-section-heading">Admission</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={label}>
            First name
            <input
              required
              value={form.firstName}
              onChange={(e) => setForm({ ...form, firstName: e.target.value })}
              className={field}
            />
          </label>
          <label className={label}>
            Last name
            <input
              required
              value={form.lastName}
              onChange={(e) => setForm({ ...form, lastName: e.target.value })}
              className={field}
            />
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className={label}>
            Date of birth
            <input
              required
              type="date"
              value={form.dateOfBirth}
              onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })}
              className={field}
            />
          </label>
          <label className={label}>
            Enrollment date
            <input
              required
              type="date"
              value={form.startDate}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })}
              className={field}
            />
          </label>
        </div>

        <label className={label}>
          Health plan
          <select
            value={form.payer}
            onChange={(e) => setForm({ ...form, payer: e.target.value as Payer | "" })}
            className={field}
          >
            <option value="">Not recorded</option>
            {PAYERS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          {form.payer === "molina" && (
            <span className="text-xs text-ds-muted">
              Molina cases require a warning letter before a no-contact disenrollment.
            </span>
          )}
        </label>

        <label className={label}>
          Assigned worker
          <select
            required
            value={form.assignedWorkerId}
            onChange={(e) =>
              setForm({
                ...form,
                assignedWorkerId: e.target.value,
                // One person can't be both; clear the secondary rather than
                // let the server refuse the whole intake over it.
                secondaryWorkerId: form.secondaryWorkerId === e.target.value ? "" : form.secondaryWorkerId,
              })
            }
            className={field}
          >
            <option value="">Choose a worker…</option>
            {workers.map((w) => (
              <option key={w.id} value={w.id}>
                {w.displayName}
              </option>
            ))}
          </select>
        </label>

        <label className={label}>
          Secondary case manager (optional)
          <select
            value={form.secondaryWorkerId}
            onChange={(e) => setForm({ ...form, secondaryWorkerId: e.target.value })}
            className={field}
          >
            <option value="">None</option>
            {workers
              .filter((w) => w.id !== form.assignedWorkerId)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.displayName}
                </option>
              ))}
          </select>
        </label>
        </div>

        <div className="nmbm-card">
          <DetailsFields value={details} onChange={setDetails} />
        </div>
        </div>

        {returning && returning.length > 0 && (
          <div className="nmbm-alert nmbm-alert--warn">
            <p className="text-sm font-medium text-state-warn">Has this person been with NMBM before?</p>
            <p className="mt-1 text-sm text-ds-secondary">
              These records match. If one is them, open it and readmit rather than starting a new
              record — their history stays together that way.
            </p>
            <div className="mt-3 bg-ds-surface">
              <SearchResults results={returning} compact />
            </div>
          </div>
        )}

        {possibleDuplicate && (
          <div className="nmbm-alert nmbm-alert--alert">
            <p>{possibleDuplicate}</p>
            <label className="mt-3 flex items-center gap-2 text-ds-ink">
              <input
                type="checkbox"
                checked={confirmedDifferent}
                onChange={(e) => setConfirmedDifferent(e.target.checked)}
              />
              I've checked — this is a different person
            </label>
          </div>
        )}

        <button
          type="submit"
          disabled={saving || (possibleDuplicate !== null && !confirmedDifferent)}
          className="nmbm-btn nmbm-btn--primary nmbm-btn--md self-start"
        >
          {saving ? "Saving…" : "Complete intake"}
        </button>
      </form>
    </div>
  );
}
