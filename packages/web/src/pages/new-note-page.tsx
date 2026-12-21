import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { PARTICIPANT_LABEL_PLURAL } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import type { Me, ParticipantDetail } from "../lib/types.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { PageLoading } from "../components/page-loading.js";
import { DateText } from "../components/dates.js";
import { NoteForm, startFromSearch } from "../components/note-form.js";
import { PageHeader } from "../components/page-header.js";

// Writing a note, on a page of its own: every note, a voicemail or a SOAP
// session alike. On the record's overview the form
// stood between the worker and the contact history, and a clinical form
// in it pushed the history screens down. One centered column, the width
// a form reads well at. Saved, it goes back to the record's overview,
// where the note now heads the contact history; the form is replaced in
// the history, so Back from the record doesn't reopen an empty form.
export default function NewNotePage({ me }: { me: Me }) {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [record, setRecord] = useState<ParticipantDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Read once: the form owns these from here on.
  const [start] = useState(() => startFromSearch(params));

  useEffect(() => {
    if (!id) return;
    api<ParticipantDetail>(`/api/participants/${id}`)
      .then(setRecord)
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "Could not load the record"));
  }, [id]);

  if (loadError) return <p className="nmbm-alert nmbm-alert--alert">{loadError}</p>;
  if (!record) return <PageLoading />;

  const client = `${record.firstName} ${record.lastName}`;
  const recordHref = `/participants/${record.id}`;
  const trail = [
    { label: PARTICIPANT_LABEL_PLURAL, to: "/participants" },
    { label: client, to: recordHref },
    { label: "New note" },
  ];
  const canWrite = can(me, "notes.write") && record.canWrite && record.episodeStatus === "open" && record.episodeId;
  const openGoals = record.goals.filter((g) => !g.voidedAt && !g.outcome);
  // A new clinical note starts from the diagnosis the last one gave.
  const lastDiagnosis = record.notes.find((n) => n.clinicalContent?.diagnosis)?.clinicalContent?.diagnosis ?? "";

  return (
    <div className="ds-centered">
      <Breadcrumbs trail={trail} />
      <PageHeader
        title="New note"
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
      {canWrite ? (
        <div className="mt-6">
          <NoteForm
            participantId={record.id}
            episodeId={record.episodeId!}
            stayStarted={record.startDate}
            goals={openGoals}
            client={{ name: client, dateOfBirth: record.dateOfBirth }}
            lastDiagnosis={lastDiagnosis}
            initial={start}
            heading={null}
            onSaved={(message, noteId) => navigate(recordHref, { replace: true, state: { notice: message, noteId } })}
            cancel={
              <Link to={recordHref} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
                Cancel
              </Link>
            }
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
