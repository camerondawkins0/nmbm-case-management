import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import {
  CARE_PLAN_RECIPIENT_LABELS,
  COVERAGE_ITEMS,
  COVERAGE_LABELS,
  OUTREACH_METHOD_LABELS,
  ATTENDANCE_STATUSES,
  formatPhone,
  PARTICIPANT_DETAIL_FIELDS,
  PARTICIPANT_DETAIL_LABELS,
  CONTACT_RESULT_LABELS,
  CS_SERVICE_LABELS,
  CS_UNIT_LABELS,
  DEPOSIT_PURPOSE_LABELS,
  HOUSING_ACTIVITY_LABELS,
  HOUSING_SITUATION_LABELS,
  RECORD_EXPORT_PURPOSES,
  type RecordExportPurpose,
  GOAL_OUTCOME_LABELS,
  PARTICIPANT_LABEL_PLURAL,
  CLIENT_TAG_STATE_LABELS,
  APPOINTMENT_KIND_LABELS,
  APPOINTMENT_OUTCOME_LABELS,
  FINANCIAL_ASSISTANCE_KIND_LABELS,
  formatClockTime,
  PAYMENT_METHOD_LABELS,
  RIDE_KIND_LABELS,
  RIDE_OUTCOME_LABELS,
} from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { useClientTab } from "../lib/tab-title.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import {
  ASSESSMENT_MODE_LABELS,
  CLOSURE_REASON_LABELS,
  EXPORT_PURPOSE_LABELS,
  PAYER_OPTIONS,
  REFERRAL_SOURCE_LABELS,
  workWords,
} from "../lib/labels.js";
import type { RecordExport } from "../lib/types.js";
import { money } from "../components/housing-section.js";
import { DateText, Timestamp, formatDay } from "../components/dates.js";
import { contactInWords } from "../components/contact-details.js";
import { ClinicalNoteView, staffKind } from "../components/clinical-note.js";
import { PageHeader } from "../components/page-header.js";

const words = (code: string) => code.replace(/_/g, " ");
// The Long Beach day, not the UTC one slicing the timestamp gave: an evening
// note was printed as the next day.
const day = (iso: string | null) => (iso ? <Timestamp at={iso} /> : "—");

function Section({ title, empty, children }: { title: string; empty: boolean; children: React.ReactNode }) {
  return (
    <section className="mt-8 break-inside-avoid-page">
      <h2 className="border-b border-ds-control pb-1 text-base font-semibold text-ds-ink">{title}</h2>
      {empty ? <p className="mt-2 text-sm text-ds-muted">None on record.</p> : <div className="mt-2">{children}</div>}
    </section>
  );
}

// A participant's whole record as one document. Nothing is fetched until
// the person exporting says why — the purpose goes in the audit log with
// the export, as a disclosure — and nothing is kept: the export exists
// in this page and whatever they print or save from it.
export default function RecordExportPage() {
  const { id } = useParams();
  const [purpose, setPurpose] = useState<RecordExportPurpose>("participant_request");
  const [note, setNote] = useState("");
  const [doc, setDoc] = useState<RecordExport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // For the breadcrumb, before the export (which has the name) is made, and
  // for the tab, whose title is what the browser names a saved PDF.
  const [client, setClient] = useState<{ clientId: string; firstName: string; lastName: string } | null>(null);
  useClientTab(client?.clientId, "Export");
  useEffect(() => {
    if (!id) return;
    api<{ clientId: string; firstName: string; lastName: string }>(`/api/participants/${id}`)
      .then(setClient)
      .catch(() => setClient(null));
  }, [id]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setDoc(
        await api<RecordExport>(`/api/participants/${id}/record-export`, {
          method: "POST",
          body: JSON.stringify({ purpose, note: note.trim() || null }),
        }),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create the export");
    } finally {
      setBusy(false);
    }
  }

  function download() {
    if (!doc) return;
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `record-${doc.participant.lastName}-${formatDay(doc.generatedAt)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const trail = [
    { label: PARTICIPANT_LABEL_PLURAL, to: "/participants" },
    { label: doc ? `${doc.participant.firstName} ${doc.participant.lastName}` : client ? `${client.firstName} ${client.lastName}` : "Record", to: `/participants/${id}` },
    { label: "Export" },
  ];

  if (!doc) {
    return (
      <div className="ds-centered">
        <Breadcrumbs trail={trail} />
        <PageHeader
          title="Full record export"
          intro={
            <>
              Everything on this person's record, as one document to print, save as a PDF or send on. Sending a whole
              record outside NMBM is a disclosure: the export is logged with your name and the reason below.
            </>
          }
        />
        {error && (
          <p className="nmbm-alert nmbm-alert--alert mt-4">
            {error}
          </p>
        )}
        <form onSubmit={create} className="mt-6 flex flex-col gap-3">
          <fieldset className="flex flex-col gap-1.5">
            <legend className="nmbm-label">What is it for?</legend>
            {RECORD_EXPORT_PURPOSES.map((p) => (
              <label key={p} className="ds-check flex">
                <input type="radio" name="purpose" checked={purpose === p} onChange={() => setPurpose(p)} />
                {EXPORT_PURPOSE_LABELS[p]}
              </label>
            ))}
          </fieldset>
          <label className="ds-field">
            {purpose === "other" ? "Say what it's for" : "Reference or note (optional)"}
            <input
              value={note}
              required={purpose === "other"}
              onChange={(e) => setNote(e.target.value)}
              placeholder={purpose === "legal_request" ? "e.g. case or subpoena number" : ""}
              className="nmbm-control"
            />
          </label>
          <button
            disabled={busy}
            className="nmbm-btn nmbm-btn--dark nmbm-btn--md self-start"
          >
            {busy ? "Preparing…" : "Create the export"}
          </button>
        </form>
      </div>
    );
  }

  const p = doc.participant;
  const payer = PAYER_OPTIONS.find((o) => o.value === p.payer)?.label ?? "Not recorded";

  return (
    <div className="ds-centered text-ds-ink">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Breadcrumbs trail={trail} />
        <div className="flex gap-2">
          <button onClick={() => window.print()} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
            Print or save as PDF
          </button>
          <button onClick={download} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
            Download as data
          </button>
        </div>
      </div>

      <header className="mt-4 border-b-2 border-nmbm-ink pb-3">
        <p className="nmbm-label">NMBM · participant record · confidential</p>
        <h1 className="ds-display mt-1">
          {p.firstName} {p.lastName}
        </h1>
        <p className="text-sm">
          {p.clientId} · born <DateText value={p.dateOfBirth} /> · payer {payer} · on file since {day(p.recordCreatedAt)}
        </p>
        <ExportDetails details={p.details} />
        <p className="mt-2 text-xs text-ds-muted">
          Exported <Timestamp at={doc.generatedAt} withTime /> by {doc.generatedByName} for:{" "}
          {EXPORT_PURPOSE_LABELS[doc.purpose]}
          {doc.purposeNote && ` (${doc.purposeNote})`}
        </p>
      </header>

      <Section title="Enrollments" empty={doc.episodes.length === 0}>
        <ul className="text-sm">
          {doc.episodes.map((e) => (
            <li key={e.id}>
              <DateText value={e.startDate} /> to {e.endDate ? <DateText value={e.endDate} /> : "now"}
              {e.closureReason && ` — ${CLOSURE_REASON_LABELS[e.closureReason]}`}
              {e.closureNote && `: ${e.closureNote}`}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Case Managers" empty={doc.caseManagers.length === 0}>
        <ul className="text-sm">
          {doc.caseManagers.map((c, i) => (
            <li key={i}>
              {c.name}, {day(c.startedAt)} to {c.endedAt ? day(c.endedAt) : "now"}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Secondary Case Managers" empty={doc.secondaryCaseManagers.length === 0}>
        <ul className="text-sm">
          {doc.secondaryCaseManagers.map((c, i) => (
            <li key={i}>
              {c.name}, {day(c.startedAt)} to {c.endedAt ? day(c.endedAt) : "now"}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Contracts and Programs" empty={doc.tags.length === 0}>
        <ul className="text-sm">
          {doc.tags.map((t, i) => (
            <li key={i}>
              {t.label}
              {t.startsOn && (
                <>
                  , from <DateText value={t.startsOn} />
                </>
              )}
              {t.endsOn && (
                <>
                  {t.startsOn ? " " : ", "}to <DateText value={t.endsOn} />
                </>
              )}
              {t.state !== "current" && ` (${CLIENT_TAG_STATE_LABELS[t.state].toLowerCase()})`}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Support People" empty={doc.supportPeople.people.length === 0 && !doc.supportPeople.noneRecordedAt}>
        <ul className="text-sm">
          {doc.supportPeople.people.map((s) => (
            <li key={s.id}>
              {s.name}
              {s.relationship && ` (${s.relationship})`}
              {s.phone && `, ${formatPhone(s.phone)}`}
              {s.consentName ? ` · release: ${s.consentName}${s.releaseCurrent ? "" : " (ended)"}` : " · no release"}
            </li>
          ))}
          {doc.supportPeople.noneRecordedAt && <li>The client has nobody they want involved.</li>}
        </ul>
      </Section>

      <Section title="Referred to NMBM" empty={doc.referralsIn.length === 0}>
        <ul className="flex flex-col gap-1 text-sm">
          {doc.referralsIn.map((r) => (
            <li key={r.id}>
              {r.sourceName || REFERRAL_SOURCE_LABELS[r.sourceType]},{" "}
              {r.receivedAt ? <Timestamp at={r.receivedAt} withTime /> : <DateText value={r.receivedDate} />}: {r.reason}
              {r.attempts.map((a) => (
                <p key={a.id} className={`pl-4 text-xs text-ds-muted${a.voidedAt ? " line-through" : ""}`}>
                  Outreach <Timestamp at={a.attemptedAt} withTime /> · {OUTREACH_METHOD_LABELS[a.method].toLowerCase()} ·{" "}
                  {a.reached ? "reached" : "not reached"} · {a.recordedByName}
                  {a.note && ` · ${a.note}`}
                  {a.voidReason && ` (void: ${a.voidReason})`}
                </p>
              ))}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Contact Notes" empty={doc.notes.length === 0}>
        <ul className="flex flex-col gap-3 text-sm">
          {[...doc.notes].reverse().map((n) => (
            <li key={n.id} className="break-inside-avoid">
              <p className="text-xs text-ds-muted">
                <DateText value={n.serviceDate} /> (written <Timestamp at={n.createdAt} withTime />) · {n.authorName}
                {staffKind(n.authorClinical) && ` (${staffKind(n.authorClinical)!.toLowerCase()})`} ·{" "}
                {CONTACT_RESULT_LABELS[n.contactResult].toLowerCase()}
                {n.serviceName && ` · ${n.serviceName}`}
                {workWords(n) && ` · ${workWords(n)}`} · {words(n.status)}
                {n.goalTitle && ` · for goal: ${n.goalCategoryName ? `${n.goalCategoryName}, ` : ""}${n.goalTitle}`}
                {n.contactDetails && ` · ${contactInWords(n.contactDetails)}`}
              </p>
              {n.clinicalForm && n.clinicalContent ? (
                <div className="mt-1">
                  <ClinicalNoteView form={n.clinicalForm} content={n.clinicalContent} />
                </div>
              ) : (
                <p className="whitespace-pre-wrap">{n.body}</p>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Care Plans" empty={doc.carePlans.length === 0}>
        <ul className="flex flex-col gap-3 text-sm">
          {doc.carePlans.map((c, i) => (
            <li key={i} className="break-inside-avoid">
              <p className="text-xs text-ds-muted">
                Written {day(c.createdAt)} · {words(c.status)}
                {c.approvedAt && (
                  <>
                    {" "}
                    · approved {day(c.approvedAt)} by {c.approvedByName}
                  </>
                )}
              </p>
              <p className="whitespace-pre-wrap">{c.goals}</p>
              {COVERAGE_ITEMS.some((k) => c.coverage[k]) && (
                <p className="mt-1 text-xs">
                  Covers: {COVERAGE_ITEMS.filter((k) => c.coverage[k] === "yes").map((k) => COVERAGE_LABELS[k]).join(", ") || "nothing marked"}
                  {COVERAGE_ITEMS.some((k) => c.coverage[k] === "not_needed") &&
                    `. Not needed: ${COVERAGE_ITEMS.filter((k) => c.coverage[k] === "not_needed").map((k) => COVERAGE_LABELS[k]).join(", ")}`}
                </p>
              )}
              {c.shares.map((s) => (
                <p key={s.id} className={`text-xs text-ds-muted${s.voidedAt ? " line-through" : ""}`}>
                  Shared <DateText value={s.sharedOn} /> with {s.recipients.map((r) => CARE_PLAN_RECIPIENT_LABELS[r].toLowerCase()).join(", ")}
                  {s.detail && ` · ${s.detail}`}
                  {s.voidReason && ` (void: ${s.voidReason})`}
                </p>
              ))}
              {c.goalList.length > 0 && (
                <ul className="mt-2 flex flex-col gap-1 pl-4">
                  {c.goalList.map((g) => (
                    <li key={g.id} className={g.voidedAt ? "text-ds-muted" : undefined}>
                      {g.categoryName && <span className="font-medium">{g.categoryName}: </span>}
                      {g.title}
                      <span className="text-xs text-ds-muted">
                        {" "}
                        · added {day(g.createdAt)}
                        {g.targetDate && <> · target <DateText value={g.targetDate} /></>}
                        {g.outcome && <> · {GOAL_OUTCOME_LABELS[g.outcome].toLowerCase()}, <DateText value={g.closedOn!} /></>}
                        {g.voidedAt && ` · voided: ${g.voidReason}`}
                        {g.noteCount > 0 && ` · ${g.noteCount} note${g.noteCount === 1 ? "" : "s"}`}
                      </span>
                      {g.detail && <p className="whitespace-pre-wrap text-xs">{g.detail}</p>}
                      {g.closingNote && <p className="whitespace-pre-wrap text-xs">{g.closingNote}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Forms and Assessments" empty={doc.assessments.length === 0}>
        {doc.assessments.map((a) => (
          <div key={a.id} className="mb-4 break-inside-avoid">
            <p className="text-sm font-medium">
              {a.formName} (version {a.versionNumber})
            </p>
            <p className="text-xs text-ds-muted">
              {ASSESSMENT_MODE_LABELS[a.mode]} · started {day(a.startedAt)} · {words(a.status)}
              {a.completedAt && <> {day(a.completedAt)}</>}
              {a.voidReason && ` — voided: ${a.voidReason}`}
            </p>
            {a.restricted ? (
              <p className="text-sm text-ds-muted">Clinical form: its answers are for clinical staff only.</p>
            ) : a.answers.length === 0 ? (
              <p className="text-sm text-ds-muted">No answers.</p>
            ) : (
              <dl className="mt-1 text-sm">
                {a.answers.map((x, i) => (
                  <div key={i} className="mt-1">
                    <dt className="text-ds-secondary">{x.question}</dt>
                    <dd className="whitespace-pre-wrap pl-3">{x.answer}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        ))}
      </Section>

      <Section
        title="Housing"
        empty={
          doc.housing.statuses.length + doc.housing.authorizations.length + doc.housing.services.length + doc.housing.tenancies.length + doc.housing.deposits.length === 0
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <div>
            <h3 className="font-medium">Housing Situation</h3>
            <ul>
              {doc.housing.statuses.map((s) => (
                <li key={s.id}>
                  <DateText value={s.effectiveDate} />: {HOUSING_SITUATION_LABELS[s.situation]}
                  {s.note && ` — ${s.note}`}
                  {s.voidedAt && ` [void: ${s.voidReason}]`}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="font-medium">Community Supports Authorizations</h3>
            <ul>
              {doc.housing.authorizations.map((a) => (
                <li key={a.id}>
                  {CS_SERVICE_LABELS[a.service]} {a.authorizationNumber ?? ""}: requested <DateText value={a.requestedDate} />, {a.status}
                  {a.startDate && (
                    <>
                      , <DateText value={a.startDate} /> to <DateText value={a.lastCoveredDay} />
                    </>
                  )}
                  {a.unitType && `, ${a.unitsUsed} of ${a.unitsAuthorized} ${CS_UNIT_LABELS[a.unitType]}`}
                  {a.amountAuthorized && `, ${money(a.amountPaid)} paid of ${money(a.amountAuthorized)}`}
                  {a.voidedAt && ` [void: ${a.voidReason}]`}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="font-medium">Housing Services</h3>
            <ul>
              {[...doc.housing.services].reverse().map((v) => (
                <li key={v.id} className="break-inside-avoid">
                  <DateText value={v.serviceDate} /> · {HOUSING_ACTIVITY_LABELS[v.activity]} · {v.minutes} min · {v.authorName}
                  {v.voidedAt && ` [void: ${v.voidReason}]`}
                  {/* Work written as a note is printed once, with the notes. */}
                  <span className="block whitespace-pre-wrap text-ds-secondary">
                    {v.noteId ? `The contact note of this day${v.serviceName ? ` for ${v.serviceName}` : ""} says what was done.` : v.note}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="font-medium">Homes</h3>
            <ul>
              {doc.housing.tenancies.map((t) => (
                <li key={t.id}>
                  {t.addressLine1}, {t.city} {t.state} {t.postalCode}: <DateText value={t.moveInDate} /> to {t.moveOutDate ? <DateText value={t.moveOutDate} /> : "now"}
                  {t.voidedAt && ` [void: ${t.voidReason}]`}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="font-medium">Deposits</h3>
            <ul>
              {doc.housing.deposits.map((d) => (
                <li key={d.id}>
                  {money(d.amount)} to {d.payee} ({DEPOSIT_PURPOSE_LABELS[d.purpose]}): {d.status}
                  {d.paidDate && (
                    <>
                      , paid <DateText value={d.paidDate} />
                    </>
                  )}
                  {d.voidedAt && ` [void: ${d.voidReason}]`}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Section>

      <Section title="Appointments" empty={doc.appointments.length === 0}>
        <ul className="text-sm">
          {doc.appointments.map((a) => (
            <li key={a.id} className="break-inside-avoid">
              <DateText value={a.appointmentDate} />
              {a.startTime && ` ${formatClockTime(a.startTime)}`} · {APPOINTMENT_KIND_LABELS[a.kind]} · {a.withWhom}
              {a.location && `, ${a.location}`}
              {a.outcome && ` · ${APPOINTMENT_OUTCOME_LABELS[a.outcome].toLowerCase()}`}
              {a.voidedAt && ` [void: ${a.voidReason}]`}
              {a.note && <span className="block whitespace-pre-wrap text-ds-secondary">{a.note}</span>}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Transportation" empty={doc.transportation.rides.length === 0}>
        <ul className="text-sm">
          {doc.transportation.rides.map((r) => (
            <li key={r.id} className="break-inside-avoid">
              <DateText value={r.rideDate} />
              {r.pickupTime && ` ${formatClockTime(r.pickupTime)}`} · {RIDE_KIND_LABELS[r.kind]}: {r.fromAddress} to {r.toAddress}
              {r.roundTrip && " and back"}
              {r.price && ` · ${money(r.price)}`}
              {r.outcome && ` · ${RIDE_OUTCOME_LABELS[r.outcome].toLowerCase()}`}
              {r.driverOrConfirmation && ` · ${r.driverOrConfirmation}`}
              {r.voidedAt && ` [void: ${r.voidReason}]`}
              {r.note && <span className="block whitespace-pre-wrap text-ds-secondary">{r.note}</span>}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Financial Assistance" empty={doc.financialAssistance.entries.length === 0}>
        <ul className="text-sm">
          {doc.financialAssistance.entries.map((f) => (
            <li key={f.id} className="break-inside-avoid">
              <DateText value={f.givenDate} /> · {FINANCIAL_ASSISTANCE_KIND_LABELS[f.kind]}: {money(f.amount)} to {f.paidTo} ·{" "}
              {PAYMENT_METHOD_LABELS[f.method].toLowerCase()}
              {f.reference && ` ${f.reference}`}
              {f.fundingSource && ` · funding: ${f.fundingSource}`}
              {f.voidedAt && ` [void: ${f.voidReason}]`}
              {f.note && <span className="block whitespace-pre-wrap text-ds-secondary">{f.note}</span>}
            </li>
          ))}
        </ul>
        <p className="mt-1 text-sm">Total: {money(doc.financialAssistance.total)}, not counting voided entries.</p>
      </Section>

      <Section title="Consent Forms" empty={doc.consents.length === 0}>
        <ul className="text-sm">
          {doc.consents.map((c) => (
            <li key={c.id}>
              {c.formName}: signed <DateText value={c.signedDate} />, expires <DateText value={c.expiresDate} /> · {c.status}
              {c.revokedReason && ` (revoked: ${c.revokedReason})`}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Referrals Out" empty={doc.referralsOut.length === 0}>
        <ul className="text-sm">
          {doc.referralsOut.map((r) => (
            <li key={r.id}>
              {day(r.referredAt)}: {r.partnerName} for {r.serviceType} · {words(r.status)}
              {r.outcomeNote && ` — ${r.outcomeNote}`}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Programs and Attendance" empty={doc.programs.length === 0}>
        {doc.programs.map((g, i) => (
          <div key={i} className="mb-3 break-inside-avoid text-sm">
            <p className="font-medium">
              {g.programName} — {g.cohortName} (from <DateText value={g.startDate} />) · {words(g.status)}
            </p>
            <p className="text-xs text-ds-muted">
              {ATTENDANCE_STATUSES.map((s) => `${g.attendance.filter((x) => x.status === s).length} ${s}`).join(" · ")}
            </p>
            <p className="text-xs">
              {g.attendance.length === 0
                ? "No classes recorded."
                : g.attendance.map((x, i) => (
                    <span key={i}>
                      {i > 0 && "; "}
                      <DateText value={x.date} /> {x.status}
                    </span>
                  ))}
            </p>
          </div>
        ))}
      </Section>

      <Section title="Follow-up Calls" empty={doc.followUpCalls.length === 0}>
        <ul className="text-sm">
          {doc.followUpCalls.map((c, i) => (
            <li key={i}>
              {c.milestoneMonths}-month call, {day(c.calledAt)} by {c.calledByName}: {words(c.outcome)}
              {c.note && ` — ${c.note}`}
              {c.servicesFeedback && ` · on services: ${c.servicesFeedback}`}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Documents on File" empty={doc.documents.length === 0}>
        <ul className="text-sm">
          {doc.documents.map((d, i) => (
            <li key={i}>
              {d.description}
              {d.originalFilename && ` (${d.originalFilename})`} · uploaded {day(d.uploadedAt)} by {d.uploadedByName ?? "the participant"}
              {d.status === "voided" && ` · voided${d.voidReason ? `: ${d.voidReason}` : ""}`}
            </li>
          ))}
        </ul>
      </Section>

      <section className="mt-8 border-t border-ds-control pt-3 text-xs text-ds-muted">
        <p className="font-medium">Not included in this export</p>
        <ul className="list-disc pl-5">
          {doc.omitted.map((o, i) => (
            <li key={i}>{o}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function ExportDetails({ details }: { details: RecordExport["participant"]["details"] }) {
  const rows = PARTICIPANT_DETAIL_FIELDS.filter((k) => details[k]).map((k) => [
    PARTICIPANT_DETAIL_LABELS[k],
    k.toLowerCase().includes("phone") ? formatPhone(details[k]) : details[k],
  ]);
  if (rows.length === 0) return <p className="mt-1 text-sm text-ds-muted">No contact or insurance details recorded.</p>;
  return (
    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ds-muted">{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
