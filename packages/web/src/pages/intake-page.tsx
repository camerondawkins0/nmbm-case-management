import { useCallback, useEffect, useState } from "react";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../lib/api.js";
import type {
  AssignableWorker,
  IncomingReferralDetail,
  IntakeFormInUse,
  IntakeKioskCode,
  IntakeLink,
  IntakeUpload,
  Me,
} from "../lib/types.js";
import {
  PARTICIPANT_LABEL,
  PARTICIPANT_LABEL_PLURAL,
  ageOn,
  formatPhone,
  intakeSubmissionProblems,
  todayInOrg,
} from "@nmbm/shared";
import type { Answers, Payer } from "@nmbm/shared";
import {
  IntakeFormFields,
  intakeDocuments,
  intakeSignatureList,
  uploadIntakeFiles,
  type IntakeFiles,
  type IntakeSignatures,
} from "../components/intake-form-fields.js";
import { fileProblem } from "../lib/documents.js";
import { KioskHandover } from "../components/kiosk-handover.js";
import { LinkHandover } from "../components/participant-link.js";
import { SearchResults, useParticipantSearch } from "../components/participant-search.js";
import { PAYER_OPTIONS } from "../lib/labels.js";
import { DetailsFields, detailsPayload, emptyDetails, hiddenDetailsFor } from "../components/client-details.js";
import { DateText } from "../components/dates.js";
import { PageHeader } from "../components/page-header.js";

const PAYERS = PAYER_OPTIONS;

// Intake in one screen: the record, the episode that starts the 30-day
// care plan clock, and the named worker. M3 — what a funder
// additionally requires at intake — is still unanswered, so contact,
// address, insurance and emergency contact are asked for but optional.
export default function IntakePage({ me }: { me: Me }) {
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
  const hiddenDetails = hiddenDetailsFor(me);

  // The intake form NMBM built in Settings, if there is one: the default
  // first. Answers and files are kept by item, so switching forms or
  // reloading a newer version keeps whatever carries over.
  const [intakeForms, setIntakeForms] = useState<IntakeFormInUse[] | null>(null);
  const [intakeFormId, setIntakeFormId] = useState("");
  const [answers, setAnswers] = useState<Answers>({});
  const [files, setFiles] = useState<IntakeFiles>({});
  const [signatures, setSignatures] = useState<IntakeSignatures>({});
  // Who fills in the intake form: staff with the participant now, or the
  // participant on the kiosk or from a link (Cameron, 2026-12-09).
  const [filler, setFiller] = useState<"staff" | "kiosk" | "link">("staff");
  // Admitted, with the intake handed over: the code or link, shown once,
  // before going on to the record.
  const [handover, setHandover] = useState<{
    kiosk: IntakeKioskCode | null;
    link: IntakeLink | null;
    next: () => void;
    who: string;
  } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [uploading, setUploading] = useState<{ done: number; of: number } | null>(null);
  const intakeForm = intakeForms?.find((f) => f.id === intakeFormId) ?? null;
  const core = { payer: form.payer || null, age: form.dateOfBirth ? ageOn(form.dateOfBirth, form.startDate) : null };

  const loadIntakeForms = useCallback(async (keep?: string) => {
    try {
      const offered = await api<IntakeFormInUse[]>("/api/intake-forms/in-use");
      setIntakeForms(offered);
      setIntakeFormId((current) => {
        const want = keep ?? current;
        return offered.some((f) => f.id === want) ? want : (offered.find((f) => f.isDefault) ?? offered[0])?.id ?? "";
      });
    } catch {
      // Without the list the page still admits, as it did before there
      // was an intake form.
      setIntakeForms([]);
    }
  }, []);
  useEffect(() => {
    void loadIntakeForms();
  }, [loadIntakeForms]);
  // What was missing is said again on the next try, not left up while
  // somebody fixes it.
  useEffect(() => setProblems([]), [answers, files, signatures, intakeFormId, filler]);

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
    setError(null);
    // The server decides the same way; checked here so everything missing
    // is listed before anyone waits on a request.
    const withStaff = filler === "staff";
    const sent = intakeForm && withStaff ? intakeDocuments(intakeForm.version.items, answers, core, files) : [];
    const signed = intakeForm && withStaff ? intakeSignatureList(intakeForm.version.items, answers, core, signatures) : [];
    if (intakeForm && withStaff) {
      const found = intakeSubmissionProblems(
        intakeForm.version.items,
        { answers, documents: sent.map((d) => d.meta), signatures: signed },
        core,
      ).problems;
      const badFiles = sent.filter((d) => fileProblem(d.file)).map((d) => `${d.file.name}: ${fileProblem(d.file)}`);
      setProblems([...found, ...badFiles]);
      if (found.length + badFiles.length > 0) return;
    }
    setSaving(true);
    try {
      const result = await api<{
        participant: { id: string; clientId: string };
        intake: { id: string; uploads: IntakeUpload[]; kiosk: IntakeKioskCode | null; link: IntakeLink | null } | null;
      }>("/api/participants/intake", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          ...detailsPayload(details, hiddenDetails),
          payer: form.payer === "" ? undefined : form.payer,
          secondaryWorkerId: form.secondaryWorkerId || undefined,
          confirmNotDuplicate: confirmedDifferent || undefined,
          incomingReferralId: referral?.id,
          intakeForm:
            intakeForm && withStaff
              ? { versionId: intakeForm.version.id, answers, documents: sent.map((d) => d.meta), signatures: signed }
              : undefined,
          intakeHandoff: intakeForm && !withStaff ? { formId: intakeForm.id, to: filler } : undefined,
        }),
      });
      // Admitted: now the files, each straight to storage. One that
      // fails doesn't undo the admission; the notice says which to add
      // again from the record.
      let failed: string[] = [];
      if (result.intake && result.intake.uploads.length > 0) {
        setUploading({ done: 0, of: result.intake.uploads.length });
        failed = await uploadIntakeFiles(result.intake.id, result.intake.uploads, sent, (done) =>
          setUploading({ done, of: result.intake!.uploads.length }),
        );
      }
      const missing =
        failed.length > 0
          ? ` ${failed.length === 1 ? "One file" : `${failed.length} files`} didn't upload (${failed.join(", ")}): add ${failed.length === 1 ? "it" : "them"} under Forms & documents on the record.`
          : "";
      // Admitted onto somebody else's caseload, the record is one intake
      // can't open — say it worked rather than landing on "not found".
      const id = result.participant.id;
      const worker = workers.find((w) => w.id === form.assignedWorkerId)?.displayName ?? "their case manager";
      const notice = `${form.firstName} ${form.lastName} admitted as ${result.participant.clientId} and assigned to ${worker}.${missing}`;
      const next = async () => {
        try {
          await api(`/api/participants/${id}`);
          navigate(`/participants/${id}`, missing ? { state: { notice } } : undefined);
        } catch {
          navigate(referral ? "/referrals-in" : "/participants", { state: { notice } });
        }
      };
      if (result.intake?.kiosk || result.intake?.link) {
        setSaving(false);
        setHandover({
          kiosk: result.intake.kiosk,
          link: result.intake.link,
          next: () => void next(),
          who: `${form.firstName} ${form.lastName}`,
        });
        window.scrollTo(0, 0);
        return;
      }
      await next();
    } catch (e) {
      if (e instanceof ApiError && e.code === "possible_duplicate") {
        setPossibleDuplicate(e.message);
      } else if (e instanceof ApiError && e.code === "intake_version_changed") {
        await loadIntakeForms(intakeFormId);
        setError(e.message);
      } else {
        setError(e instanceof ApiError ? e.message : "Could not complete intake");
      }
      setSaving(false);
      setUploading(null);
    }
  }

  const field = "nmbm-control";
  const label = "ds-field";

  if (handover) {
    return (
      <div>
        <Breadcrumbs trail={[{ label: PARTICIPANT_LABEL_PLURAL, to: "/participants" }, { label: `New ${PARTICIPANT_LABEL.toLowerCase()}` }]} />
        <PageHeader
          title={<>{handover.who} admitted</>}
          intro={
            <>
              Their intake form is waiting for them. The record shows it as under way until they send it, and you can
              make a new code or link from there.
            </>
          }
        />
        <div className="max-w-xl">
          {handover.kiosk && <KioskHandover issued={handover.kiosk} onDone={handover.next} />}
          {handover.link && <LinkHandover issued={handover.link} onDone={handover.next} />}
        </div>
      </div>
    );
  }

  return (
    <div>
      <Breadcrumbs trail={[{ label: PARTICIPANT_LABEL_PLURAL, to: "/participants" }, { label: `New ${PARTICIPANT_LABEL.toLowerCase()}` }]} />
      <PageHeader
        title={<>New {PARTICIPANT_LABEL.toLowerCase()}</>}
        intro="Opens an episode and starts the 30-day care plan countdown."
      />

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
        <div className="nmbm-card nmbm-card--dense flex flex-col gap-4">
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

        <div className="nmbm-card nmbm-card--dense">
          <DetailsFields value={details} onChange={setDetails} hidden={hiddenDetails} />
        </div>
        </div>

        {intakeForms && intakeForms.length > 0 && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="ds-section-heading">Intake Form</h2>
                <p className="text-xs text-ds-muted">
                  {intakeForm?.description ??
                    "Sections and questions appear as earlier answers are given. Consents agreed to go on the record."}
                </p>
              </div>
              {intakeForms.length > 1 && filler === "staff" && (
                <label className={label}>
                  Form
                  <select value={intakeFormId} onChange={(e) => setIntakeFormId(e.target.value)} className={field}>
                    {intakeForms.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                        {f.isDefault ? " (default)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <fieldset className="nmbm-card nmbm-card--dense flex flex-col gap-2">
              <legend className="sr-only">Who fills in the intake form</legend>
              <p className="text-sm font-medium text-ds-ink">Who fills it in?</p>
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                {(
                  [
                    ["staff", "You, now, with the participant"],
                    ["kiosk", "The participant, on the kiosk"],
                    ["link", "The participant, from a link"],
                  ] as const
                ).map(([value, text]) => (
                  <label key={value} className="ds-check flex">
                    <input type="radio" name="intake-filler" checked={filler === value} onChange={() => setFiller(value)} />
                    {text}
                  </label>
                ))}
              </div>
              {filler !== "staff" && (
                <div className="flex flex-col gap-2">
                  {intakeForms.length > 1 && (
                    <label className={label}>
                      Form
                      <select value={intakeFormId} onChange={(e) => setIntakeFormId(e.target.value)} className={field}>
                        {intakeForms.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                            {f.isDefault ? " (default)" : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <p className="text-xs text-ds-muted">
                    {filler === "kiosk"
                      ? "After admitting, you'll get a code for the kiosk tablet. They answer, upload their ID and sign the consents there."
                      : "After admitting, you'll get a link and a passcode to pass on. They answer, upload their ID and sign the consents on their own phone or computer."}{" "}
                    Health plan and age rules are applied for them, without showing either.
                  </p>
                </div>
              )}
            </fieldset>
            {intakeForm && filler === "staff" && (
              <IntakeFormFields
                items={intakeForm.version.items}
                answers={answers}
                onAnswer={(id, v) =>
                  setAnswers((a) => {
                    const next = { ...a };
                    if (v === null) delete next[id];
                    else next[id] = v;
                    return next;
                  })
                }
                files={files}
                onFiles={(id, list) => setFiles((f) => ({ ...f, [id]: list }))}
                signatures={signatures}
                onSignature={(id, v) =>
                  setSignatures((all) => {
                    const next = { ...all };
                    if (v === null) delete next[id];
                    else next[id] = v;
                    return next;
                  })
                }
                core={core}
                disabled={saving}
              />
            )}
          </div>
        )}

        {problems.length > 0 && (
          <div className="nmbm-alert nmbm-alert--alert" role="alert">
            <div>
              <p className="font-medium">The intake form isn't complete yet:</p>
              <ul className="ml-5 mt-1 list-disc text-sm">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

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
            <label className="ds-check mt-3 flex">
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
          {uploading ? `Uploading files (${uploading.done} of ${uploading.of})…` : saving ? "Saving…" : "Complete intake"}
        </button>
      </form>
    </div>
  );
}
