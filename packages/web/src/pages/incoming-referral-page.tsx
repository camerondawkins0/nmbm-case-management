import { PageLoading } from "../components/page-loading.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { INCOMING_REFERRAL_CLOSE_REASONS, formatPhone, PLAN_FEED_LABELS, REFERRAL_PRIORITY_LABELS, type IncomingReferralCloseReason } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { PAYER_OPTIONS, REFERRAL_CLOSE_LABELS, REFERRAL_SOURCE_LABELS } from "../lib/labels.js";
import type { IncomingReferralDetail } from "../lib/types.js";
import { Pill } from "../components/flags.js";
import { useParticipantSearch } from "../components/participant-search.js";
import { DateText, Timestamp } from "../components/dates.js";
import { FirstOutreach, ReferralTiming } from "../components/first-outreach.js";
import { PageHeader } from "../components/page-header.js";

const inputClass = "nmbm-control";

export default function IncomingReferralPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [r, setR] = useState<IncomingReferralDetail | null>(null);
  const [note, setNote] = useState("");
  const [closing, setClosing] = useState(false);
  const [closeReason, setCloseReason] = useState<IncomingReferralCloseReason>("declined");
  const [closeNote, setCloseNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<IncomingReferralDetail>(`/api/incoming-referrals/${id}`)
      .then(setR)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the referral"));
  }, [id]);
  useEffect(load, [load]);

  // Somebody NMBM already knows? Looked for as soon as the page opens,
  // so a returning client is readmitted rather than created twice.
  const open = r?.status === "new" || r?.status === "contacting";
  const matches = useParticipantSearch(
    open && r ? (r.dateOfBirth ? { dob: r.dateOfBirth } : { q: `${r.firstName} ${r.lastName}` }) : null,
  );

  async function run(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(message);
      load();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (error && !r) return <p className="text-sm text-state-alert">{error}</p>;
  if (!r) return <PageLoading />;

  const payer = PAYER_OPTIONS.find((p) => p.value === r.payer)?.label;
  const address = [r.addressLine1, r.addressLine2, [r.city, [r.state, r.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ")]
    .filter(Boolean)
    .join(", ");

  return (
    <div>
      <Breadcrumbs trail={[{ label: "Referrals in", to: "/referrals-in" }, { label: `${r.firstName} ${r.lastName}` }]} />
      <PageHeader
        title={
          <>
            {r.firstName} {r.lastName}
          </>
        }
        intro={
          <>
            Referred by {r.sourceName || REFERRAL_SOURCE_LABELS[r.sourceType]}
            {r.sourceName && ` (${REFERRAL_SOURCE_LABELS[r.sourceType].toLowerCase()})`} · received{" "}
            {r.receivedAt ? <Timestamp at={r.receivedAt} withTime /> : <DateText value={r.receivedDate} />}
            {r.partnerLinkId ? (
              <>
                {" "}
                · sent through their partner link
                {r.reference && (
                  <>
                    , reference <span className="font-mono">{r.reference}</span>
                  </>
                )}
              </>
            ) : (
              <> · recorded by {r.recordedByName}</>
            )}
          </>
        }
        actions={
          <>
            {r.status === "admitted" && <Pill tone="ok">admitted</Pill>}
            {r.status === "closed" && <Pill tone="muted">closed</Pill>}
            {open && <Pill tone="warn">{r.status === "new" ? "new" : "in hand"}</Pill>}
          </>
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

      {/* The referral and its history on the left; while it's open, what
          happens next sits beside it rather than below the notes. */}
      <div className={`${open ? "ds-split " : ""}mt-6`}>
      <div className="ds-col">
      <section className="nmbm-card nmbm-card--dense mt-6">
        <dl className="ds-facts ds-facts--two">
          <div>
            <dt>Date of birth</dt>
            <dd>{r.dateOfBirth ?? "Not given"}</dd>
          </div>
          <div>
            <dt>Phone</dt>
            <dd>{r.phone ? formatPhone(r.phone) : "Not given"}</dd>
          </div>
          <div>
            <dt>Payer</dt>
            <dd>{payer ?? (r.insuranceProvider ? `${r.insuranceProvider} (as the referrer wrote it)` : "Not known")}</dd>
          </div>
          {address && (
            <div className="sm:col-span-2">
              <dt>Address</dt>
              <dd>{address}</dd>
            </div>
          )}
          <div>
            <dt>Referrer's contact</dt>
            <dd>{r.sourceContact ?? "—"}</dd>
          </div>
          {r.partnerLinkId ? (
            <>
              <div className="sm:col-span-2">
                <dt>Needs ticked</dt>
                <dd>
                  {r.requestedNeeds && r.requestedNeeds.length > 0 ? (
                    <ul className="mt-1 flex flex-wrap gap-1.5">
                      {r.requestedNeeds.map((n) => (
                        <li key={n}>
                          <Pill tone="muted">{n}</Pill>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    "None"
                  )}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt>Additional needs</dt>
                <dd className="whitespace-pre-wrap">{r.additionalNeeds ?? "None given"}</dd>
              </div>
              {r.consentAttestedAt && (
                <div className="sm:col-span-2">
                  <dt>Consent</dt>
                  <dd>
                    The partner confirmed the person agreed to be referred and to these details being shared (
                    <Timestamp at={r.consentAttestedAt} withTime />
                    ).
                  </dd>
                </div>
              )}
            </>
          ) : (
            <div className="sm:col-span-2">
              <dt>Why they were referred</dt>
              <dd className="whitespace-pre-wrap">{r.reason}</dd>
            </div>
          )}
          {r.sourceType === "health_plan" && (
            <>
              <div>
                <dt>Priority</dt>
                <dd>{REFERRAL_PRIORITY_LABELS[r.priority ?? "routine"]}</dd>
              </div>
              <div>
                <dt>Plan's referral date</dt>
                <dd>{r.planReferralDate ? <DateText value={r.planReferralDate} /> : "Not given"}</dd>
              </div>
              <div>
                <dt>Plan's assignment date</dt>
                <dd>{r.planAssignedDate ? <DateText value={r.planAssignedDate} /> : "Not given"}</dd>
              </div>
              <div>
                <dt>How the plan sent it</dt>
                <dd>{r.planFeed ? PLAN_FEED_LABELS[r.planFeed] : "Not recorded"}</dd>
              </div>
            </>
          )}
        </dl>
        {/* Shown fresh after a save, so the form starts from what's stored. */}
        {r.sourceType === "health_plan" && (
          <ReferralTiming
            key={[r.receivedAt, r.priority, r.planReferralDate, r.planAssignedDate, r.planFeed].join()}
            referral={r}
            onSaved={() => {
              setNotice("Referral changed.");
              load();
            }}
          />
        )}
      </section>

      <section className="mt-6">
        <h2 className="ds-section-heading">First Outreach</h2>
        {!r.outreach && r.attempts.length === 0 && <p className="mt-2 text-sm text-ds-muted">No attempts logged.</p>}
        <FirstOutreach
          outreach={r.outreach}
          attempts={r.attempts}
          priority={r.priority}
          logUrl={r.closeReason === "duplicate" || r.closeReason === "entered_in_error" ? null : `/api/incoming-referrals/${r.id}/outreach`}
          reason={{ url: `/api/incoming-referrals/${r.id}`, method: "PATCH" }}
          canVoid={() => true}
          onChanged={(message) => {
            setNotice(message);
            load();
          }}
        />
      </section>

      {r.status === "admitted" && r.participantId && (
        <p className="mt-4 text-sm text-ds-secondary">
          Admitted {r.admittedAt && <Timestamp at={r.admittedAt} />} by {r.admittedByName}.{" "}
          <Link to={`/participants/${r.participantId}`} className="font-medium text-ds-ink underline underline-offset-2">
            Open the record
          </Link>{" "}
          (if they're on a caseload you can see).
        </p>
      )}
      {r.status === "closed" && r.closeReason && (
        <p className="mt-4 text-sm text-ds-secondary">
          Closed {r.closedAt && <Timestamp at={r.closedAt} />} by {r.closedByName}: {REFERRAL_CLOSE_LABELS[r.closeReason]}
          {r.closeNote && ` — ${r.closeNote}`}
        </p>
      )}

      {(r.outcomeOwed || r.outcomeReportedAt) && (
        <section className="ds-row mt-4">
          {r.outcomeReportedAt ? (
            <p className="text-ds-secondary">
              {r.sourceName || "The referrer"} was told the outcome on <Timestamp at={r.outcomeReportedAt} /> by{" "}
              {r.outcomeReportedByName}.
            </p>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-ds-secondary">
                Let {r.sourceName || "the referrer"} know what happened
                {r.sourceContact ? ` (${r.sourceContact})` : ""}, then mark it done.
              </p>
              <button
                disabled={busy}
                onClick={() =>
                  run(() => api(`/api/incoming-referrals/${r.id}/outcome-reported`, { method: "POST" }), "Recorded that the referrer was told.")
                }
                className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
              >
                Referrer told
              </button>
            </div>
          )}
        </section>
      )}

      <section className="mt-6">
        <h2 className="ds-section-heading">Notes</h2>
        {r.notes.length === 0 && <p className="mt-2 text-sm text-ds-muted">None yet.</p>}
        <ul className="mt-2 flex flex-col gap-2">
          {r.notes.map((n) => (
            <li key={n.id} className="ds-row">
              <p className="whitespace-pre-wrap">{n.body}</p>
              <p className="mt-0.5 text-xs text-ds-muted">
                {n.createdByName} · <Timestamp at={n.createdAt} withTime />
              </p>
            </li>
          ))}
        </ul>
        {open && (
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              run(
                () => api(`/api/incoming-referrals/${r.id}/notes`, { method: "POST", body: JSON.stringify({ body: note }) }),
                "Note added.",
              ).then((ok) => ok && setNote(""));
            }}
          >
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Prefers calls after 3pm"
              aria-label="Add a note"
              className={`${inputClass} flex-1`}
            />
            <button disabled={busy || !note.trim()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Add
            </button>
          </form>
        )}
      </section>
      </div>

      {open && (
        <section className="nmbm-card nmbm-card--dense mt-8">
          <h2 className="ds-section-heading">Admission Decision</h2>

          {matches && matches.length > 0 && (
            <div className="mt-3">
              <p className="text-sm text-ds-secondary">Already known to NMBM? Records that match:</p>
              <ul className="ds-list mt-2">
                {matches.map((m) => (
                  <li key={m.id} className="ds-cols ds-cols--middle px-3 py-2 text-sm">
                    <span>
                      <span className="font-medium">
                        {m.firstName} {m.lastName}
                      </span>
                      <span className="ml-2 text-xs text-ds-muted">born {m.dateOfBirth}</span>
                    </span>
                    {m.active ? (
                      <button
                        disabled={busy}
                        onClick={() =>
                          run(
                            () =>
                              api(`/api/incoming-referrals/${r.id}/link`, {
                                method: "POST",
                                body: JSON.stringify({ participantId: m.id }),
                              }),
                            "Added to their current stay.",
                          )
                        }
                        className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                      >
                        Add to their current stay
                      </button>
                    ) : (
                      <button
                        onClick={() => navigate(`/participants/${m.id}?referral=${r.id}`)}
                        className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                      >
                        Readmit from this referral
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              onClick={() => navigate(`/participants/new?referral=${r.id}`)}
              className="nmbm-btn nmbm-btn--primary nmbm-btn--md"
            >
              Admit as a new client
            </button>
            {!closing && (
              <button onClick={() => setClosing(true)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
                Close without admitting
              </button>
            )}
          </div>

          {closing && (
            <form
              className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                run(
                  () =>
                    api(`/api/incoming-referrals/${r.id}/close`, {
                      method: "POST",
                      body: JSON.stringify({ reason: closeReason, note: closeNote.trim() || null }),
                    }),
                  "Referral closed.",
                ).then((ok) => ok && setClosing(false));
              }}
            >
              <label className="ds-field">
                Reason
                <select
                  value={closeReason}
                  onChange={(e) => setCloseReason(e.target.value as IncomingReferralCloseReason)}
                  className={inputClass}
                >
                  {INCOMING_REFERRAL_CLOSE_REASONS.map((c) => (
                    <option key={c} value={c}>
                      {REFERRAL_CLOSE_LABELS[c]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ds-field flex-1">
                Note (optional)
                <input value={closeNote} onChange={(e) => setCloseNote(e.target.value)} className={inputClass} />
              </label>
              <button disabled={busy} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
                Close
              </button>
            </form>
          )}
        </section>
      )}
      </div>
    </div>
  );
}
