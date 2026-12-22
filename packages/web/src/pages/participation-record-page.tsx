import { PageLoading } from "../components/page-loading.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, ApiError } from "../lib/api.js";
import type { ParticipationRecord } from "../lib/types.js";
import { BrandMark } from "../components/brand-mark.js";
import { DateText } from "../components/dates.js";
import { COL, DataTable } from "../components/data-table.js";

const STATUS_LABELS = {
  present: "Present",
  late: "Present (late)",
  excused: "Excused absence",
  absent: "Absent",
} as const;

// M14: "The PO's or whomever, will need proof the person participated in
// the class." This is that page — dated rows with who recorded each one,
// not a summary figure somebody could have typed. It's laid out to be
// printed and handed over.
export default function ParticipationRecordPage() {
  const { id } = useParams<{ id: string }>();
  const [record, setRecord] = useState<ParticipationRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    api<ParticipationRecord>(`/api/enrollments/${id}/participation`)
      .then(setRecord)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load record"));
  }, [id]);

  if (error) return <p className="text-sm text-state-alert">{error}</p>;
  if (!record) return <PageLoading />;

  const { enrollment } = record;
  const outcomeLine = {
    met: `Completed: attended ${record.attended} of the ${enrollment.requiredSessions} sessions required.`,
    short: `Did not complete: attended ${record.attended} of the ${enrollment.requiredSessions} sessions required.`,
    in_progress: `In progress: attended ${record.attended} of ${record.sessionsHeld} sessions held so far; ${enrollment.requiredSessions} are required to complete.`,
    no_requirement: `Attended ${record.attended} of ${record.sessionsHeld} sessions held.`,
  }[record.outcome];

  return (
    <div className="ds-centered">
      <Breadcrumbs
        trail={[
          { label: "Programs", to: "/programs" },
          { label: enrollment.cohortName, to: `/cohorts/${enrollment.cohortId}` },
          { label: `${enrollment.firstName} ${enrollment.lastName}, record of participation` },
        ]}
      />
      <div className="mb-4 flex justify-end print:hidden">
        <button
          onClick={() => window.print()}
          className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
        >
          Print
        </button>
      </div>

      <article className="nmbm-card nmbm-card--dense">
        <header className="flex items-center gap-3 border-b border-ds-border pb-4">
          <BrandMark size={44} />
          <div>
            <p className="font-semibold tracking-wide text-ds-ink">NMBM</p>
            {/* The document's title, so it reads as one to a screen reader
                as well as on paper. */}
            <h1 className="nmbm-label">
              Record of participation
            </h1>
          </div>
        </header>

        <dl className="ds-answers mt-4">
          <dt>Participant</dt>
          <dd>
            {enrollment.firstName} {enrollment.lastName}
          </dd>
          <dt>Date of birth</dt>
          <dd>{enrollment.dateOfBirth}</dd>
          <dt>Program</dt>
          <dd>{enrollment.programName}</dd>
          <dt>Cohort</dt>
          <dd>{enrollment.cohortName}</dd>
          <dt>Enrollment</dt>
          <dd>{enrollment.status}</dd>
        </dl>

        <p className="mt-4 rounded bg-ds-subtle px-3 py-2 text-sm text-ds-ink">{outcomeLine}</p>

        <div className="mt-4">
          <DataTable
            columns={[
              { label: "Date", width: COL.date },
              { label: "Session" },
              { label: "Attendance", width: COL.short },
              { label: "Recorded by", width: COL.staff },
            ]}
          >
            {record.sessions.map((session) => (
              <tr key={`${session.sessionDate}-${session.recordedAt}`}>
                <td className="text-ds-ink">
                  <DateText value={session.sessionDate} />
                </td>
                <td className="text-ds-secondary">{session.topic ?? "—"}</td>
                <td className="text-ds-ink">{STATUS_LABELS[session.status]}</td>
                <td className="text-ds-secondary">{session.recordedByName}</td>
              </tr>
            ))}
          </DataTable>
        </div>

        <p className="mt-4 text-xs text-ds-muted">
          Counted as attending {record.attended} · excused {record.excused} · absent {record.absent} ·
          of {record.sessionsHeld} sessions held. {countingRule(record.countedStatuses)} Each mark
          above was recorded by the named facilitator at the time of the class.
        </p>
      </article>
    </div>
  );
}

// The program's own rule, in words, because the reader is outside NMBM
// and "attended 9" means nothing without knowing what counted.
function countingRule(counted: ParticipationRecord["countedStatuses"]) {
  const words = counted.map((s) => (s === "present" ? "present" : s === "late" ? "late" : "excused"));
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
  return `For this program, ${list} marks count as attending.`;
}
