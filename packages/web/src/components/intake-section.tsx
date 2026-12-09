import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import type { Me, ParticipantDetail, ParticipantIntake } from "../lib/types.js";
import { Timestamp } from "./dates.js";

// The intake forms filled in for this person, one per stay. A stay
// admitted without one (readmitted, or from before the intake form) can
// have it completed here by whoever works the case.
export function IntakeSection({
  record,
  me,
  onError,
}: {
  record: ParticipantDetail;
  me: Me;
  onError: (message: string) => void;
}) {
  const [intakes, setIntakes] = useState<ParticipantIntake[] | null>(null);
  useEffect(() => {
    api<ParticipantIntake[]>(`/api/participants/${record.id}/intakes`)
      .then(setIntakes)
      .catch((e) => onError(e instanceof ApiError ? e.message : "Could not load the intake forms"));
  }, [record.id, onError]);

  const openStay = record.episodeStatus === "open" ? record.episodeId : null;
  const canFill = record.canWrite && (can(me, "participants.write") || can(me, "assessments.write"));
  const missing = openStay && intakes && !intakes.some((i) => i.episodeId === openStay);

  return (
    <section className="nmbm-card nmbm-card--dense mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="ds-section-heading">Intake</h2>
        {missing && canFill && (
          <Link to={`/participants/${record.id}/intake`} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            Complete the intake form
          </Link>
        )}
      </div>
      {intakes === null ? null : intakes.length === 0 ? (
        <p className="mt-3 text-sm text-ds-muted">No intake form on file.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {intakes.map((i) => (
            <li key={i.id} className="ds-row flex flex-wrap items-center justify-between gap-2">
              <span>
                <Link to={`/intakes/${i.id}`} className="font-medium text-ds-ink hover:underline">
                  {i.formName}
                </Link>
                <span className="text-xs text-ds-muted">
                  {" "}
                  · version {i.versionNumber} · <Timestamp at={i.recordedAt} /> by {i.recordedByName}
                  {i.episodeId !== openStay && " · an earlier stay"}
                </span>
              </span>
              <Link to={`/intakes/${i.id}`} className="text-xs text-ds-muted underline-offset-2 hover:underline">
                View
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
