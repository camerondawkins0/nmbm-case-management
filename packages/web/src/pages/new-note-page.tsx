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

// Writing a session note (SOAP, DAP, GIRP) on a page of its own. The
// record's "Log a contact attempt" box stays for the quick ones — a call
// that went to voicemail — and hands over to here when a clinical form is
// chosen, with the date, service and goal already picked carried in the
// address. Saved, the note opens on its own page, and Back from there
// goes to the record, not to an empty form.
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
    <div>
      <Breadcrumbs trail={trail} />
      <h1 className="ds-display">New note</h1>
      <p className="mt-1 text-sm text-ds-muted">
        <Link to={recordHref} className="ds-link">
          {client}
        </Link>
        {record.dateOfBirth && (
          <>
            {" "}
            · Born <DateText value={record.dateOfBirth} />
          </>
        )}
      </p>
      {canWrite ? (
        <div className="mt-6 max-w-3xl">
          <NoteForm
            participantId={record.id}
            episodeId={record.episodeId!}
            stayStarted={record.startDate}
            goals={openGoals}
            client={{ name: client, dateOfBirth: record.dateOfBirth }}
            lastDiagnosis={lastDiagnosis}
            initial={start}
            heading={null}
            onSaved={(message, noteId) => navigate(`/notes/${noteId}`, { replace: true, state: { notice: message } })}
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
