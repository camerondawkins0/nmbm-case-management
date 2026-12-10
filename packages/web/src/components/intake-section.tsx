import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import type { IssuedKioskCode, IssuedLink, Me, ParticipantDetail, ParticipantIntake } from "../lib/types.js";
import { Timestamp } from "./dates.js";
import { Pill } from "./flags.js";
import { KioskHandover, KioskStatusLine } from "./kiosk-handover.js";
import { LinkHandover, LinkStatus } from "./participant-link.js";

// The intake forms for this person, one per stay. Every stay opened
// while an intake form is in use has one (Cameron, 2026-12-09: "An
// intake is always necessary"): finished at admission, or under way
// with the participant on the kiosk or a link, or with staff after a
// readmission. One under way says where it stands and can be finished
// here, with the participant, by whoever works the case.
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
  const [kiosk, setKiosk] = useState<IssuedKioskCode | null>(null);
  const [link, setLink] = useState<IssuedLink | null>(null);
  const load = useCallback(() => {
    api<ParticipantIntake[]>(`/api/participants/${record.id}/intakes`)
      .then(setIntakes)
      .catch((e) => onError(e instanceof ApiError ? e.message : "Could not load the intake forms"));
  }, [record.id, onError]);
  useEffect(load, [load]);

  const openStay = record.episodeStatus === "open" ? record.episodeId : null;
  const canFill = record.canWrite && (can(me, "participants.write") || can(me, "assessments.write"));
  const current = openStay && intakes ? intakes.find((i) => i.episodeId === openStay) : undefined;
  const missing = openStay && intakes && !current;
  const underWay = current && !current.completedAt ? current : null;

  return (
    <section className="nmbm-card nmbm-card--dense mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="ds-section-heading">Intake</h2>
        {(missing || underWay) && canFill && (
          <Link to={`/participants/${record.id}/intake`} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            {underWay?.mode === "self" ? "Finish it with them now" : "Complete the intake form"}
          </Link>
        )}
      </div>
      {missing && <p className="mt-2 text-sm text-state-warn">This stay has no intake form yet.</p>}
      {kiosk && <KioskHandover issued={kiosk} onDone={() => setKiosk(null)} />}
      {link && <LinkHandover issued={link} onDone={() => setLink(null)} />}
      {intakes === null ? null : intakes.length === 0 ? (
        !missing && <p className="mt-3 text-sm text-ds-muted">No intake form on file.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {intakes.map((i) => (
            <li key={i.id} className="ds-row flex flex-col gap-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <Link to={`/intakes/${i.id}`} className="font-medium text-ds-ink hover:underline">
                    {i.formName}
                  </Link>
                  <span className="text-xs text-ds-muted">
                    {" "}
                    · version {i.versionNumber} ·{" "}
                    {i.completedAt ? (
                      <>
                        <Timestamp at={i.completedAt} /> by {i.recordedByName ?? "the participant"}
                      </>
                    ) : (
                      <>
                        opened <Timestamp at={i.recordedAt} /> by {i.startedByName}
                      </>
                    )}
                    {i.episodeId !== openStay && " · an earlier stay"}
                  </span>
                </span>
                {i.completedAt ? (
                  <Link to={`/intakes/${i.id}`} className="text-xs text-ds-muted underline-offset-2 hover:underline">
                    View
                  </Link>
                ) : (
                  <Pill tone="warn">{i.mode === "self" ? "With the participant" : "Not finished"}</Pill>
                )}
              </div>
              {/* Where a hand-off stands, and a new code or link when the
                  old one is lost, ran out or locked. */}
              {!i.completedAt && i.episodeId === openStay && i.mode === "self" && (
                <>
                  {i.link && (
                    <LinkStatus
                      path={`/api/intakes/${i.id}`}
                      link={i.link}
                      canManage={canFill}
                      onIssued={(issued) => {
                        setLink(issued);
                        load();
                      }}
                      onChanged={load}
                      onError={onError}
                    />
                  )}
                  <KioskStatusLine
                    path={`/api/intakes/${i.id}`}
                    kiosk={i.kiosk}
                    hasLink={Boolean(i.link && i.link.state === "live")}
                    canManage={canFill}
                    onIssued={(issued) => {
                      setKiosk(issued);
                      load();
                    }}
                    onLinkIssued={(issued) => {
                      setLink(issued);
                      load();
                    }}
                    onChanged={load}
                    onError={onError}
                  />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
