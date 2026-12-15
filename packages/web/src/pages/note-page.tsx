import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { CLINICAL_NOTE_FORM_DEFS, PARTICIPANT_LABEL_PLURAL, noteAnswerProblems, todayInOrg, type Answers } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import type { Me, NoteDetail } from "../lib/types.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { PageLoading } from "../components/page-loading.js";
import { NoteBillingSection } from "../components/billing/billing-section.js";
import { Pill } from "../components/flags.js";
import { CategoryTag } from "../components/care-plan-goals.js";
import { DateText, Timestamp } from "../components/dates.js";
import { GoalSelect } from "../components/note-form.js";
import {
  ClinicalNoteFields,
  ClinicalNoteView,
  clinicalPayload,
  clinicalProblems,
  draftFromContent,
  riskFlagged,
  staffKind,
  type ClinicalDraft,
} from "../components/clinical-note.js";
import { BuiltNoteView, NoteTemplateFields, useTemplateVersion } from "../components/note-template-fields.js";

// One note, on a page of its own (/notes/:id). A SOAP, DAP or GIRP note is
// a dozen fields and several long sections: read in place on the record it
// pushed the rest of the contact history off the screen, and in a dialog it
// would be a scrolling box with no address. Here it has the width to be
// read, an address to send a supervisor, a Back button that works, a
// printout, and room for its author to revise it when it comes back.

// What the page calls a note: its form, or what kind of contact it was.
export function noteTitle(note: Pick<NoteDetail, "clinicalForm" | "contactResult"> & { templateVersionId?: string | null; templateName?: string | null }) {
  if (note.clinicalForm) return `${CLINICAL_NOTE_FORM_DEFS[note.clinicalForm].label} note`;
  if (note.templateVersionId && note.templateName) return note.templateName;
  return note.contactResult === "contacted" ? "Contact note" : "Missed contact";
}

export default function NotePage({ me }: { me: Me }) {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const [note, setNote] = useState<NoteDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Arriving from writing the note, or from revising it here.
  const [notice, setNotice] = useState<string | null>((location.state as { notice?: string } | null)?.notice ?? null);
  const [revising, setRevising] = useState(false);

  const load = useCallback(() => {
    if (!id) return;
    api<NoteDetail>(`/api/notes/${id}`)
      .then(setNote)
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "Could not load the note"));
  }, [id]);
  useEffect(load, [load]);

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
  // Only the author revises, only once it's been sent back, and only while
  // the client is still theirs to write on. The server checks all three.
  const canRevise = note.status === "needs_revision" && note.authorId === me.id && note.participant.canWrite;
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
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="ds-display">{title}</h1>
          <p className="mt-1 text-sm text-ds-muted">
            <Link to={recordHref} className="ds-link">
              {client}
            </Link>{" "}
            · <DateText value={note.serviceDate} />
            {note.serviceName && ` · ${note.serviceName}`}
          </p>
        </div>
        <div className="ds-note-page__actions flex flex-wrap gap-2">
          {canRevise && !revising && (
            <button type="button" onClick={() => setRevising(true)} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
              Revise and resubmit
            </button>
          )}
          <button type="button" onClick={() => window.print()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
            Print
          </button>
        </div>
      </div>

      {notice && (
        <p className="nmbm-alert nmbm-alert--ok mt-4" role="status">
          {notice}
        </p>
      )}
      {/* U6: the author has to be able to see why it bounced. */}
      {note.status === "needs_revision" && (
        <div className="nmbm-alert nmbm-alert--warn mt-4" role="note">
          <p>
            <strong>Returned for revision.</strong> {note.reviewNote}
            {!canRevise && note.authorId !== me.id && ` ${note.authorName} can revise and resubmit it.`}
          </p>
        </div>
      )}

      <div className="ds-note-page">
        <div className="nmbm-card">
          {revising ? (
            <RevisionForm
              note={note}
              onCancel={() => setRevising(false)}
              onSaved={() => {
                setRevising(false);
                setNotice("Note revised and sent back for review.");
                load();
              }}
            />
          ) : note.clinicalForm && note.clinicalContent ? (
            <ClinicalNoteView form={note.clinicalForm} content={note.clinicalContent} />
          ) : note.templateVersionId && note.templateAnswers ? (
            <BuiltNote note={note} />
          ) : (
            <p className="whitespace-pre-wrap text-sm text-ds-ink">{note.body}</p>
          )}
        </div>

        <aside className="nmbm-card nmbm-card--dense" aria-label="About this note">
          <dl className="ds-note-page__facts">
            <div>
              <dt>Contact</dt>
              <dd className="flex flex-wrap gap-1.5">
                <Pill tone={note.contactResult === "contacted" ? "ok" : "warn"}>
                  {note.contactResult === "contacted" ? "Reached" : "No contact"}
                </Pill>
                {note.clinicalContent && riskFlagged(note.clinicalContent) && <Pill tone="alert">Risk noted</Pill>}
              </dd>
            </div>
            <div>
              <dt>Date of service</dt>
              <dd>
                <DateText value={note.serviceDate} />
              </dd>
            </div>
            {note.serviceName && (
              <div>
                <dt>Service</dt>
                <dd>{note.serviceName}</dd>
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
      {can(me, "billing.view") && (
        <NoteBillingSection
          noteId={note.id}
          contactResult={note.contactResult}
          canWrite={note.participant.canWrite}
          me={me}
        />
      )}
    </div>
  );
}

// The author's revision of a note a reviewer sent back: the same fields it
// was written with, the date of service, and the goal if it's on the
// current stay.
function RevisionForm({ note, onCancel, onSaved }: { note: NoteDetail; onCancel: () => void; onSaved: () => void }) {
  const [body, setBody] = useState(note.body);
  const [serviceDate, setServiceDate] = useState(note.serviceDate);
  const [goalId, setGoalId] = useState(note.goalId ?? "");
  // A clinical note is revised section by section.
  const [clinical, setClinical] = useState<ClinicalDraft | null>(note.clinicalContent ? draftFromContent(note.clinicalContent) : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openGoals = note.goals.filter((g) => !g.voidedAt && !g.outcome);
  const sameStay = note.episodeId === note.participant.episodeId;
  const clinicalForm = note.clinicalForm && clinical ? note.clinicalForm : null;
  // A built note is revised answer by answer, on the version it was
  // written on.
  const builtItems = useTemplateVersion(note.templateVersionId);
  const [answers, setAnswers] = useState<Answers>(note.templateAnswers ?? {});
  const built = note.templateVersionId ? builtItems : null;

  const unchanged = body === note.body && serviceDate === note.serviceDate && goalId === (note.goalId ?? "");
  const disabled =
    saving ||
    (note.templateVersionId && !built) ||
    (clinicalForm
      ? clinicalProblems(clinicalForm, clinical!).length > 0
      : built
        ? noteAnswerProblems(built, answers, { contactResult: note.contactResult }).problems.length > 0
        : !body.trim() || unchanged);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api(`/api/notes/${note.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...(clinicalForm ? { clinical: clinicalPayload(clinicalForm, clinical!) } : built ? { answers } : { body }),
          serviceDate,
          goalId: goalId || null,
        }),
      });
      onSaved();
    } catch (err) {
      // Kept on screen with what was typed.
      setError(err instanceof ApiError ? err.message : "Could not save the revision");
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label="Revise the note">
      <h2 className="ds-section-heading">Revise and resubmit</h2>
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2 text-sm text-ds-secondary">
          Date of service
          <input
            type="date"
            required
            value={serviceDate}
            max={todayInOrg()}
            onChange={(e) => setServiceDate(e.target.value)}
            className="nmbm-control"
          />
        </label>
        {sameStay && (openGoals.length > 0 || note.goalId) && (
          <label className="flex items-center gap-2 text-sm text-ds-secondary">
            Goal
            <GoalSelect goals={openGoals} value={goalId} onChange={setGoalId} keep={note.goalId ? { id: note.goalId, title: note.goalTitle } : null} />
          </label>
        )}
      </div>
      {clinicalForm ? (
        <ClinicalNoteFields
          form={clinicalForm}
          value={clinical!}
          onChange={setClinical}
          client={{ name: `${note.participant.firstName} ${note.participant.lastName}`, dateOfBirth: note.participant.dateOfBirth }}
        />
      ) : note.templateVersionId ? (
        built ? (
          <NoteTemplateFields
            items={built}
            answers={answers}
            contactResult={note.contactResult}
            onAnswer={(sid, v) =>
              setAnswers((a) => {
                const next = { ...a };
                if (v === null) delete next[sid];
                else next[sid] = v;
                return next;
              })
            }
          />
        ) : (
          <PageLoading />
        )
      ) : (
        <textarea
          aria-label="Revised note"
          rows={8}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          className="nmbm-control nmbm-textarea"
        />
      )}
      {error && (
        <p className="text-sm text-state-alert" role="alert">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button disabled={disabled} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
          {saving ? "Sending…" : "Resubmit for review"}
        </button>
        <button type="button" onClick={onCancel} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
          Cancel
        </button>
      </div>
    </form>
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
