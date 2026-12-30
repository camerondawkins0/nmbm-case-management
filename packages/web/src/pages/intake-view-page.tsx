import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { CONSENT_TYPE_LABELS, PARTICIPANT_LABEL_PLURAL, intakeAnswerText } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { useClientTab } from "../lib/tab-title.js";
import type { IntakeItem, IntakeRecord, ParticipantDetail } from "../lib/types.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { PageLoading } from "../components/page-loading.js";
import { DateText, Timestamp } from "../components/dates.js";
import { Pill } from "../components/flags.js";
import { IntakeText } from "../components/info-text.js";
import { PageHeader } from "../components/page-header.js";

// One intake as it was filled in, against the version it was filled in
// on: each answer next to the question as it was worded, each consent
// with the words agreed to, each file with whether it arrived. Read-only
// and printable.
export default function IntakeViewPage() {
  const { id } = useParams();
  const [intake, setIntake] = useState<IntakeRecord | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  useClientTab(clientId, "Intake form");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<IntakeRecord>(`/api/intakes/${id}`)
      .then((i) => {
        setIntake(i);
        return api<ParticipantDetail>(`/api/participants/${i.participantId}`).then((r) => {
          setName(`${r.firstName} ${r.lastName}`);
          setClientId(r.clientId);
        });
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the intake"));
  }, [id]);

  if (error && !intake) return <p className="nmbm-alert nmbm-alert--alert">{error}</p>;
  if (!intake) return <PageLoading />;

  // What was recorded, by section: an answer, a consent decision or a
  // file. Items with none were skipped by a rule or left blank, and are
  // left out rather than guessed at.
  const recorded = (item: IntakeItem) =>
    item.stableId in intake.answers || intake.documents.some((d) => d.itemId === item.stableId);
  const groups: { heading: string | null; items: IntakeItem[] }[] = [];
  for (const item of intake.items) {
    if (item.kind === "section") groups.push({ heading: item.title, items: [] });
    else if (item.kind !== "info" && recorded(item)) {
      if (groups.length === 0) groups.push({ heading: null, items: [] });
      groups[groups.length - 1].items.push(item);
    }
  }

  return (
    <div className="ds-centered">
      <Breadcrumbs
        trail={[
          { label: PARTICIPANT_LABEL_PLURAL, to: "/participants" },
          { label: name ?? "Record", to: `/participants/${intake.participantId}?tab=forms` },
          { label: "Intake form" },
        ]}
      />
      <PageHeader
        title={intake.formName}
        intro={
          <>
            {name && `${name} · `}version {intake.versionNumber} ·{" "}
            {intake.completedAt ? (
              <>
                finished <Timestamp at={intake.completedAt} withTime /> by{" "}
                {intake.recordedByName ?? "the participant, on the kiosk or their link"}
              </>
            ) : (
              <>
                opened <Timestamp at={intake.recordedAt} withTime />
                {intake.startedByName && ` by ${intake.startedByName}`} · not finished yet
              </>
            )}
          </>
        }
        actions={
          <button onClick={() => window.print()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md print:hidden">
            Print
          </button>
        }
      />

      <div className="mt-6 flex flex-col gap-4">
        {groups
          .filter((g) => g.items.length > 0)
          .map((g, i) => (
            <section key={i} className="nmbm-card nmbm-card--dense print:border-0 print:p-0">
              {g.heading && <h2 className="ds-section-heading">{g.heading}</h2>}
              <dl className="mt-2 flex flex-col gap-4">
                {g.items.map((item) => (
                  <div key={item.stableId}>
                    <dt className="text-sm font-medium text-ds-ink">{item.title}</dt>
                    <dd className="mt-1 whitespace-pre-wrap text-sm text-ds-secondary">
                      {item.kind === "question" && intakeAnswerText(item, intake.answers[item.stableId])}
                      {item.kind === "consent" && <ConsentRecorded item={item} intake={intake} />}
                      {item.kind === "document" && <FilesRecorded item={item} intake={intake} />}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        <p className="text-xs text-ds-muted">Questions the answers skipped, and ones left blank, aren't shown.</p>
      </div>
    </div>
  );
}

function ConsentRecorded({ item, intake }: { item: IntakeItem; intake: IntakeRecord }) {
  const agreed = intake.answers[item.stableId] === "agreed";
  const consent = intake.consents.find((c) => c.itemId === item.stableId);
  return (
    <div className="flex flex-col gap-2">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ds-ink">{agreed ? "Agreed" : "Declined"}</span>
        {item.consentType && <Pill tone="muted">{CONSENT_TYPE_LABELS[item.consentType]}</Pill>}
        {consent && (
          <>
            <Pill tone={consent.status === "active" ? "ok" : consent.status === "expired" ? "warn" : "alert"}>
              {consent.status}
            </Pill>
            <span className="text-xs text-ds-muted">
              signed <DateText value={consent.signedDate} /> · expires <DateText value={consent.expiresDate} />
            </span>
          </>
        )}
      </p>
      {consent?.revokedReason && <p className="text-xs text-state-alert">Revoked: {consent.revokedReason}</p>}
      <SignatureRecorded intake={intake} itemId={item.stableId} />
      <details className="rounded-md border border-ds-border p-2 print:border-0 print:p-0" open={false}>
        <summary className="cursor-pointer text-xs text-ds-muted print:hidden">
          The text {agreed ? "agreed to" : "declined"}
        </summary>
        <IntakeText text={item.body ?? ""} className="mt-2 text-sm" />
      </details>
    </div>
  );
}

function FilesRecorded({ item, intake }: { item: IntakeItem; intake: IntakeRecord }) {
  const files = intake.documents.filter((d) => d.itemId === item.stableId);
  return (
    <ul className="flex flex-col gap-1">
      {files.map((f) => (
        <li key={f.id} className="flex flex-wrap items-center gap-2">
          <span>{f.originalFilename}</span>
          {f.status === "uploaded" && <Pill tone="ok">received</Pill>}
          {f.status === "pending" && <Pill tone="warn">didn't arrive — add it again under Documents</Pill>}
          {f.status === "voided" && <Pill tone="alert">voided</Pill>}
        </li>
      ))}
    </ul>
  );
}

// The signature as given: the typed name in a hand, or the drawing.
function SignatureRecorded({ intake, itemId }: { intake: IntakeRecord; itemId: string }) {
  const sig = intake.signatures.find((s) => s.itemId === itemId);
  if (!sig) return null;
  return (
    <figure className="flex flex-col gap-1">
      {sig.kind === "typed" ? (
        <p className="max-w-sm border-b border-ds-border pb-1 font-serif text-2xl italic text-ds-ink">{sig.typedName}</p>
      ) : (
        <img
          src={sig.image ?? ""}
          alt="Drawn signature"
          className="h-24 max-w-sm rounded border border-ds-border bg-white object-contain"
        />
      )}
      <figcaption className="text-xs text-ds-muted">
        {sig.kind === "typed" ? "Typed signature" : "Drawn signature"} · <Timestamp at={sig.signedAt} withTime />
      </figcaption>
    </figure>
  );
}
