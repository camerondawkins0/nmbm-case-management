import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { PARTICIPANT_LABEL_PLURAL } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { useClientTab } from "../lib/tab-title.js";
import { can } from "../lib/use-me.js";
import type { Me, NoteDraft, ParticipantDetail } from "../lib/types.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { PageLoading } from "../components/page-loading.js";
import { DateText } from "../components/dates.js";
import { draftHref, newNoteHref, NoteForm, startFromSearch, type NewNoteState } from "../components/note-form.js";
import { PageHeader } from "../components/page-header.js";

// Writing a note, on a page of its own: every note, a voicemail or a SOAP
// session alike. On the record's overview the form
// stood between the worker and the contact history, and a clinical form
// in it pushed the history screens down. One centered column, the width
// a form reads well at. Saved, it goes back to the record's overview,
// where the note now heads the contact history; the form is replaced in
// the history, so Back from the record doesn't reopen an empty form.
//
// The note is autosaved as it's written, and from the first save the
// address names the draft (`?draft=`), so a reload, or the link from Today
// or the record, carries on where it was left.
export default function NewNotePage({ me }: { me: Me }) {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [from] = useState(useLocation().state as NewNoteState | null);
  const [record, setRecord] = useState<ParticipantDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Read once: the form owns these from here on.
  const [start] = useState(() => startFromSearch(params));
  const [resumed] = useState(() => params.get("draft"));
  const [draftId, setDraftId] = useState(() => resumed ?? crypto.randomUUID());
  // Undefined while an earlier draft is being fetched.
  const [draft, setDraft] = useState<NoteDraft | null | undefined>(resumed ? undefined : null);
  // A new form for each copy loaded: the form owns what's typed once open.
  const [copy, setCopy] = useState(0);

  useEffect(() => {
    if (!id) return;
    api<ParticipantDetail>(`/api/participants/${id}`)
      .then(setRecord)
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "Could not load the record"));
  }, [id]);

  // `opening`: the page has nothing to show without it. Otherwise it's a
  // reload under a form somebody has typed into, and a failure leaves the
  // form where it is.
  const loadDraft = useCallback((opening: boolean) => {
    api<NoteDraft>(`/api/note-drafts/${draftId}`)
      .then((d) => {
        setDraft(d);
        setCopy((n) => n + 1);
      })
      .catch((e) => {
        if (!opening) return;
        setLoadError(
          e instanceof ApiError && e.status !== 404
            ? e.message
            : "That unfinished note can't be found. It may be about a client who isn't on your caseload any more.",
        );
      });
  }, [draftId]);
  useEffect(() => {
    if (resumed && resumed === draftId) loadDraft(true);
  }, [resumed, draftId, loadDraft]);

  useClientTab(record?.clientId, "New note");

  const nameDraft = useCallback(() => {
    if (id) navigate(draftHref(id, draftId, start.work), { replace: true, state: from });
  }, [id, draftId, start.work, from, navigate]);

  if (loadError) return <p className="nmbm-alert nmbm-alert--alert">{loadError}</p>;
  if (!record || draft === undefined) return <PageLoading />;

  const client = `${record.firstName} ${record.lastName}`;
  const recordHref = `/participants/${record.id}`;
  // Started from Log housing work: the same form and the same note, back to
  // the tab it was started from.
  const housing = start.work === "housing";
  const title = housing ? "Log housing work" : "New note";
  const doneHref = housing ? `${recordHref}?tab=housing` : recordHref;
  const trail = [
    { label: PARTICIPANT_LABEL_PLURAL, to: "/participants" },
    { label: client, to: recordHref },
    { label: title },
  ];
  const canWrite = can(me, "notes.write") && record.canWrite && record.episodeStatus === "open" && record.episodeId;
  const openGoals = record.goals.filter((g) => !g.voidedAt && !g.outcome);
  // A new clinical note starts from the diagnosis the last one gave.
  const lastDiagnosis = record.notes.find((n) => n.clinicalContent?.diagnosis)?.clinicalContent?.diagnosis ?? "";

  return (
    <div className="ds-centered">
      <Breadcrumbs trail={trail} />
      <PageHeader
        title={title}
        intro={
          <>
            <Link to={recordHref} className="ds-link">
              {client}
            </Link>
            {record.dateOfBirth && (
              <>
                {" "}
                · Born <DateText value={record.dateOfBirth} />
              </>
            )}
          </>
        }
      />
      {draft && draft.status !== "draft" ? (
        <div className="nmbm-alert nmbm-alert--info mt-6">
          <p>
            {draft.status === "submitted" ? "This note has been saved. " : "This draft was discarded. "}
            {draft.submittedNoteId && (
              <Link to={`/notes/${draft.submittedNoteId}`} className="ds-link">
                Open the note
              </Link>
            )}
            {draft.submittedNoteId && " or "}
            <button
              type="button"
              className="ds-text-btn"
              onClick={() => {
                setDraftId(crypto.randomUUID());
                setDraft(null);
                setCopy((n) => n + 1);
                navigate(newNoteHref(record.id, housing ? { work: "housing" } : {}), { replace: true });
              }}
            >
              {draft.submittedNoteId ? "start another" : "Start a new note"}
            </button>
          </p>
        </div>
      ) : canWrite ? (
        <div className="mt-6">
          <NoteForm
            key={copy}
            draftId={draftId}
            draft={draft}
            onDraftSaved={nameDraft}
            onReload={() => loadDraft(false)}
            participantId={record.id}
            episodeId={record.episodeId!}
            stayStarted={record.startDate}
            goals={openGoals}
            client={{ name: client, dateOfBirth: record.dateOfBirth }}
            lastDiagnosis={lastDiagnosis}
            initial={start}
            heading={null}
            onSaved={(message, noteId) => navigate(doneHref, { replace: true, state: { notice: message, noteId } })}
            onClose={(message) => navigate(from?.back ?? doneHref, { state: message ? { notice: message } : null })}
          />
        </div>
      ) : (
        <p className="nmbm-alert nmbm-alert--warn mt-6">
          Notes can't be written on this record: {record.episodeStatus === "open" ? "it isn't on your caseload." : "the case is closed."}{" "}
          <Link to={recordHref} className="ds-link">
            Back to the record
          </Link>
        </p>
      )}
    </div>
  );
}
