import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { CLINICAL_NOTE_FORM_DEFS, CONTACT_ACTIVITY_LABELS, contactWhenAndHow, PARTICIPANT_LABEL_PLURAL } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { useClientTab } from "../lib/tab-title.js";
import { can } from "../lib/use-me.js";
import type { Me, NoteDetail, NoteRevision } from "../lib/types.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { PageLoading } from "../components/page-loading.js";
import { NoteBillingSection } from "../components/billing/billing-section.js";
import { ContactPill, Pill } from "../components/flags.js";
import { CategoryTag } from "../components/care-plan-goals.js";
import { DateText, Timestamp } from "../components/dates.js";
import { NoteForm } from "../components/note-form.js";
import { contactInWords } from "../components/contact-details.js";
import { ClinicalNoteView, riskFlagged, staffKind } from "../components/clinical-note.js";
import { BuiltNoteView, useTemplateVersion } from "../components/note-template-fields.js";
import { PageHeader } from "../components/page-header.js";
import { workWords } from "../lib/labels.js";

// One note, on a page of its own (/notes/:id). A SOAP, DAP or GIRP note is
// a dozen fields and several long sections: read in place on the record it
// pushed the rest of the contact history off the screen, and in a dialog it
// would be a scrolling box with no address. Here it has the width to be
// read, an address to send a supervisor, a Back button that works, a
// printout, and room for its author to change it.

// What the page calls a note: its form, or what kind of contact it was.
export function noteTitle(note: Pick<NoteDetail, "clinicalForm" | "contactResult"> & { templateVersionId?: string | null; templateName?: string | null }) {
  if (note.clinicalForm) return `${CLINICAL_NOTE_FORM_DEFS[note.clinicalForm].label} note`;
  if (note.templateVersionId && note.templateName) return note.templateName;
  return note.contactResult === "contacted" ? "Contact note" : note.contactResult === "on_behalf" ? "Work on their behalf" : "Missed contact";
}

export default function NotePage({ me }: { me: Me }) {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const [note, setNote] = useState<NoteDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Arriving from writing the note, or from changing it here.
  const [notice, setNotice] = useState<string | null>((location.state as { notice?: string } | null)?.notice ?? null);
  const [editing, setEditing] = useState(false);
  // A new form for each copy loaded: the form owns what's typed once open.
  const [copy, setCopy] = useState(0);

  // `under`: reloading beneath a form somebody has typed into, where a
  // failure leaves the form as it is.
  const load = useCallback((under = false) => {
    if (!id) return;
    api<NoteDetail>(`/api/notes/${id}`)
      .then((n) => {
        setNote(n);
        setCopy((c) => c + 1);
      })
      .catch((e) => {
        if (!under) setLoadError(e instanceof ApiError ? e.message : "Could not load the note");
      });
  }, [id]);
  useEffect(() => load(), [load]);
  useClientTab(note?.participant.clientId, `Note ${note?.serviceDate}`);

  // The notice rode in on the history entry; once shown, a reload or a
  // return to this entry shouldn't say it again.
  useEffect(() => {
    if ((location.state as { notice?: string } | null)?.notice) navigate(location.pathname, { replace: true, state: null });
  }, [location.state, location.pathname, navigate]);

  if (loadError) {
    return (
      <div>
        <Breadcrumbs trail={[{ label: PARTICIPANT_LABEL_PLURAL, to: "/participants" }, { label: "Note" }]} />
        <p className="nmbm-alert nmbm-alert--alert">{loadError}</p>
      </div>
    );
  }
  if (!note) return <PageLoading />;

  const client = `${note.participant.firstName} ${note.participant.lastName}`;
  const recordHref = `/participants/${note.participant.id}`;
  const title = noteTitle(note);
  // Only the author changes a note, whatever its review says, and only
  // while the client is still theirs to write on. The server checks both.
  const canEdit = note.authorId === me.id && note.participant.canWrite && can(me, "notes.write");
  const returned = note.status === "needs_revision";
  const unfinished = canEdit && note.draft !== null;
  // Somebody who signs off this kind of note signs their own changes too.
  const signsOwn = can(me, note.clinicalReview ? "notes.approve.clinical" : "notes.approve");
  const kind = staffKind(note.authorClinical);

  return (
    <div>
      <Breadcrumbs
        trail={[
          { label: PARTICIPANT_LABEL_PLURAL, to: "/participants" },
          { label: client, to: recordHref },
          { label: `${title}, ${note.serviceDate}` },
        ]}
      />
      <PageHeader
        title={title}
        intro={
          <>
            <Link to={recordHref} className="ds-link">
              {client}
            </Link>{" "}
            · <DateText value={note.serviceDate} />
            {note.serviceName && ` · ${note.serviceName}`}
          </>
        }
        actions={
          <>
            {canEdit && !editing && (
              <button
                type="button"
                onClick={() => {
                  setNotice(null);
                  setEditing(true);
                }}
                className={returned || unfinished ? "nmbm-btn nmbm-btn--dark nmbm-btn--md" : "nmbm-btn nmbm-btn--secondary nmbm-btn--md"}
              >
                {unfinished ? "Continue your changes" : returned ? "Revise and resubmit" : "Edit note"}
              </button>
            )}
            <button type="button" onClick={() => window.print()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Print
            </button>
          </>
        }
      />

      {notice && (
        <p className="nmbm-alert nmbm-alert--ok mt-4" role="status">
          {notice}
        </p>
      )}
      {unfinished && !editing && (
        <p className="nmbm-alert nmbm-alert--info mt-4" role="note">
          You started changing this note and haven't saved it. Below is the note as it stands; only you can see your changes.
        </p>
      )}
      {/* U6: the author has to be able to see why it bounced. */}
      {returned && (
        <div className="nmbm-alert nmbm-alert--warn mt-4" role="note">
          <p>
            <strong>Returned for revision.</strong> {note.reviewNote}
            {note.authorId !== me.id && ` ${note.authorName} can revise and resubmit it.`}
          </p>
        </div>
      )}

      {editing && note.status === "approved" && !signsOwn && (
        <p className="nmbm-alert nmbm-alert--info mt-4" role="note">
          This note is approved. Changing it sends it back for review, and the approved version is kept with it.
        </p>
      )}

      <div className="ds-note-page">
        {editing ? (
          <NoteForm
            key={copy}
            note={note}
            draft={note.draft}
            onReload={() => load(true)}
            participantId={note.participant.id}
            episodeId={note.episodeId}
            stayStarted={null}
            goals={note.goals.filter((g) => !g.voidedAt && !g.outcome)}
            client={{ name: client, dateOfBirth: note.participant.dateOfBirth }}
            lastDiagnosis=""
            heading={returned ? "Revise and Resubmit" : "Edit Note"}
            onSaved={(message) => {
              setEditing(false);
              setNotice(message);
              load();
            }}
            onClose={(message) => {
              setEditing(false);
              setNotice(message ?? null);
              load();
            }}
          />
        ) : (
          <div className="nmbm-card nmbm-card--dense">
            {note.clinicalForm && note.clinicalContent ? (
              <ClinicalNoteView form={note.clinicalForm} content={note.clinicalContent} />
            ) : note.templateVersionId && note.templateAnswers ? (
              <BuiltNote note={note} />
            ) : (
              <p className="whitespace-pre-wrap text-sm text-ds-ink">{note.body}</p>
            )}
          </div>
        )}

        <aside className="nmbm-card nmbm-card--dense" aria-label="About this note">
          <dl className="ds-note-page__facts">
            <div>
              <dt>Contact</dt>
              <dd className="flex flex-wrap gap-1.5">
                <ContactPill result={note.contactResult} />
                {note.clinicalContent && riskFlagged(note.clinicalContent) && <Pill tone="alert">Risk noted</Pill>}
              </dd>
            </div>
            <div>
              <dt>Date of service</dt>
              <dd>
                <DateText value={note.serviceDate} />
              </dd>
            </div>
            {contactWhenAndHow(note.contactDetails) && (
              <div>
                <dt>Time and method</dt>
                <dd>{contactWhenAndHow(note.contactDetails)}</dd>
              </div>
            )}
            {note.contactDetails && note.contactDetails.activities.length > 0 && (
              <div>
                <dt>This contact included</dt>
                <dd>
                  <ul>
                    {note.contactDetails.activities.map((a) => (
                      <li key={a}>{CONTACT_ACTIVITY_LABELS[a]}</li>
                    ))}
                  </ul>
                </dd>
              </div>
            )}
            {note.contactDetails?.attendees && (
              <div>
                <dt>At the case conference</dt>
                <dd className="whitespace-pre-wrap">{note.contactDetails.attendees}</dd>
              </div>
            )}
            {note.serviceName && (
              <div>
                <dt>Service</dt>
                <dd>{note.serviceName}</dd>
              </div>
            )}
            {workWords(note) && (
              <div>
                <dt>Housing work</dt>
                <dd>{workWords(note)}</dd>
              </div>
            )}
            {workWords(note) && (
              <div>
                <dt>Housing log</dt>
                <dd>
                  {note.housingAuthorizationId
                    ? `Logged under ${note.housingAuthorizationNumber ?? "its authorization"}`
                    : note.housingOffReason
                      ? `Taken off: ${note.housingOffReason}`
                      : note.housingCounts
                        ? "Waiting for an authorization that covers its date"
                        : "Not logged"}
                  {" · "}
                  <Link to={`${recordHref}?tab=housing`} className="ds-link">
                    Housing tab
                  </Link>
                </dd>
              </div>
            )}
            {note.goalId && (
              <div>
                <dt>Care plan goal</dt>
                <dd className="flex flex-wrap items-center gap-1.5">
                  <CategoryTag name={note.goalCategoryName} />
                  <span>{note.goalTitle}</span>
                </dd>
              </div>
            )}
            <div>
              <dt>Written by</dt>
              <dd>
                {note.authorName}
                {kind && <span className="text-ds-muted"> ({kind.toLowerCase()})</span>}
              </dd>
            </div>
            <div>
              <dt>Written</dt>
              <dd>
                <Timestamp at={note.createdAt} withTime />
              </dd>
            </div>
            {note.templateName && (
              <div>
                <dt>Template</dt>
                <dd>{note.templateName}</dd>
              </div>
            )}
            <div>
              <dt>Review</dt>
              <dd>
                {note.status === "approved" ? (
                  <>
                    Approved{note.approvedAt && <> <Timestamp at={note.approvedAt} /></>}
                  </>
                ) : note.status === "pending_review" ? (
                  "Awaiting review"
                ) : (
                  "Returned for revision"
                )}
                {note.clinicalReview && <span className="text-ds-muted"> · clinical review</span>}
              </dd>
            </div>
            {note.participant.episodeId !== note.episodeId && (
              <div>
                <dt>Stay</dt>
                <dd>An earlier episode</dd>
              </div>
            )}
          </dl>
          <p className="ds-note-page__actions mt-4 border-t border-ds-border pt-3 text-sm">
            <Link to={recordHref} className="ds-link">
              All of {client}'s contact history
            </Link>
          </p>
        </aside>
      </div>
      <EarlierVersions versions={note.earlierVersions} />
      {can(me, "billing.view") && (
        <NoteBillingSection
          // Read again after a change: the note's day and outcome are its
          // billing's too.
          key={`${note.serviceDate}-${note.contactResult}-${note.status}`}
          noteId={note.id}
          contactResult={note.contactResult}
          housingWork={note.workMinutes !== null}
          canWrite={note.participant.canWrite}
          me={me}
        />
      )}
    </div>
  );
}

// What the note said before each change, latest first, folded away until
// somebody asks. As text: a clinical or built note's text says all of it.
function EarlierVersions({ versions }: { versions: NoteRevision[] }) {
  if (versions.length === 0) return null;
  return (
    <details className="nmbm-card nmbm-card--dense mt-6 print:hidden">
      <summary className="ds-section-heading cursor-pointer">Earlier Versions ({versions.length})</summary>
      <ol className="mt-3 flex flex-col gap-4">
        {versions.map((v) => (
          <li key={v.id} className="border-t border-ds-border pt-3">
            <p className="text-xs text-ds-muted">
              Changed by {v.replacedByName} on <Timestamp at={v.replacedAt} withTime />
              {v.approvedByName && ` · had been approved by ${v.approvedByName}`}
              {v.status === "needs_revision" && " · had been returned for revision"}
            </p>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ds-secondary">
              <ContactPill result={v.contactResult} />
              <span>
                <DateText value={v.serviceDate} />
                {v.serviceName && ` · ${v.serviceName}`}
                {workWords(v) && ` · ${workWords(v)}`}
                {v.goalTitle && ` · Goal: ${v.goalTitle}`}
                {v.templateName && ` · ${v.templateName}`}
                {v.contactDetails && ` · ${contactInWords(v.contactDetails)}`}
              </span>
            </p>
            <p className="mt-2 whitespace-pre-wrap text-sm text-ds-ink">{v.body}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}

// A note from a built template, question by question, read against the
// version it was written on. Until that loads, and if it can't, the
// note's own text says the same thing.
function BuiltNote({ note }: { note: NoteDetail }) {
  const items = useTemplateVersion(note.templateVersionId);
  if (!items) return <p className="whitespace-pre-wrap text-sm text-ds-ink">{note.body}</p>;
  return <BuiltNoteView items={items} answers={note.templateAnswers ?? {}} contactResult={note.contactResult} />;
}
