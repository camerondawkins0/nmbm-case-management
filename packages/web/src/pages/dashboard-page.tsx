import { PageLoading } from "../components/page-loading.js";
import { useEffect, useState } from "react";
import { api } from "../lib/api.js";
import { Link } from "react-router-dom";
import type { Dashboard, Me, ParticipantRow, ReturnedNote } from "../lib/types.js";
import { can } from "../lib/use-me.js";
import { CarePlanPills, MolinaLetterPill, NoContactPill, ParticipantLink, Pill } from "../components/flags.js";
import { Timestamp } from "../components/dates.js";

// M9's framing, literally: an overdue plan turns up here rather than in
// a report nobody opens. Everything on this screen is something someone
// has to do today.
export default function DashboardPage({ me }: { me: Me }) {
  // Everything below is about clients. Someone who can't see any — an
  // outside maintainer — gets where they can go instead of a page that
  // waits forever for a list it will never be given.
  if (!can(me, "participants.read.own") && !can(me, "participants.read.all")) return <NoCaseloadHome me={me} />;
  return <CaseloadDashboard me={me} />;
}

function NoCaseloadHome({ me }: { me: Me }) {
  const places = [
    can(me, "feedback.manage") && { to: "/admin/feedback", label: "Feedback queue" },
    can(me, "assessments.manage") && { to: "/admin/forms", label: "Forms" },
    can(me, "admin.roles.manage") && { to: "/admin/permissions", label: "Permissions" },
    (can(me, "admin.audit.view") || can(me, "admin.settings.manage")) && { to: "/admin/audit", label: "Audit log" },
    can(me, "feedback.submit") && { to: "/feedback", label: "Report an issue" },
  ].filter((p): p is { to: string; label: string } => Boolean(p));
  return (
    <div>
      <h1 className="ds-display">Hello, {me.displayName.split(" ")[0]}</h1>
      <p className="mt-1 text-sm text-ds-muted">Your access doesn't include client records. You can go to:</p>
      <ul className="ds-list mt-4 max-w-md">
        {places.map((p) => (
          <li key={p.to}>
            <Link to={p.to} className="block px-3 py-2 text-ds-ink hover:underline">
              {p.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CaseloadDashboard({ me }: { me: Me }) {
  const [data, setData] = useState<Dashboard | null>(null);
  const [returned, setReturned] = useState<ReturnedNote[]>([]);

  useEffect(() => {
    api<Dashboard>("/api/dashboard").then(setData).catch(() => setData(null));
  }, []);

  // U6: a note sent back is the author's to fix. Without this list the
  // only place it showed was the record, which nobody reopens to check.
  useEffect(() => {
    if (!can(me, "notes.write")) return;
    api<ReturnedNote[]>("/api/notes/returned").then(setReturned).catch(() => setReturned([]));
  }, [me]);

  if (!data) return <PageLoading />;

  const firstName = me.displayName.split(" ")[0];
  const nothingDue =
    data.noContactWarnings.length === 0 &&
    data.carePlansMissing.length === 0 &&
    data.carePlanReviewsDue.length === 0 &&
    data.carePlansReturned.length === 0 &&
    data.referralsAwaitingOutcome.length === 0 &&
    data.awaitingReview.length === 0 &&
    returned.length === 0 &&
    !(data.followUps && data.followUps.overdue + data.followUps.due > 0) &&
    !data.reEnrollmentRequests;

  return (
    <div>
      <h1 className="ds-display">Good morning, {firstName}</h1>
      <div className="ds-stats mt-6">
        <Link to="/participants" className="ds-stat">
          <span className="ds-stat__label">On your caseload</span>
          <span className="ds-stat__value">{data.caseloadSize}</span>
        </Link>
        <div className={`ds-stat${data.needsAttention > 0 ? " ds-stat--warn" : ""}`}>
          <span className="ds-stat__label">Need attention</span>
          <span className="ds-stat__value">{data.needsAttention}</span>
        </div>
        {/* M12: QA's calls and the people who asked to come back, for the
            roles that act on them. The detail lives on /follow-ups. */}
        {data.followUps && data.followUps.overdue + data.followUps.due > 0 && (
          <Link to="/follow-ups" className={`ds-stat${data.followUps.overdue > 0 ? " ds-stat--alert" : ""}`}>
            <span className="ds-stat__label">Follow-up calls</span>
            <span className="ds-stat__value">{data.followUps.overdue + data.followUps.due}</span>
            <span className="ds-stat__note">
              {data.followUps.overdue > 0 && `${data.followUps.overdue} overdue`}
              {data.followUps.overdue > 0 && data.followUps.due > 0 && " · "}
              {data.followUps.due > 0 && `${data.followUps.due} due now`}
            </span>
          </Link>
        )}
        {!!data.reEnrollmentRequests && (
          <Link to="/follow-ups" className="ds-stat ds-stat--warn">
            <span className="ds-stat__label">Asked to come back</span>
            <span className="ds-stat__value">{data.reEnrollmentRequests}</span>
            <span className="ds-stat__note">
              former client{data.reEnrollmentRequests > 1 ? "s" : ""} waiting to be readmitted
            </span>
          </Link>
        )}
      </div>

      {nothingDue && (
        <p className="nmbm-alert nmbm-alert--ok mt-8">
          Nothing needs attention today.
        </p>
      )}

      {/* Each group is its own piece of work, so on a wide screen they sit
          side by side in columns instead of one long stack. */}
      <div className="ds-flow mt-10">
      {returned.length > 0 && (
        <section className="mt-10">
          <h2 className="ds-section-heading">
            Notes returned to you <span className="ds-count ds-count--warn">{returned.length}</span>
          </h2>
          <ul className="ds-list mt-3">
            {returned.map((note) => (
              <li key={note.id} className="px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link to={`/participants/${note.participantId}#note-${note.id}`} className="font-medium text-ds-ink hover:underline">
                    {note.firstName} {note.lastName}
                  </Link>
                  <span className="text-xs text-ds-muted">written <Timestamp at={note.createdAt} /></span>
                </div>
                {note.reviewNote && (
                  <p className="mt-1 rounded bg-state-warn-bg px-2 py-1 text-xs text-state-warn">Returned: {note.reviewNote}</p>
                )}
                <p className="mt-1 line-clamp-2 text-xs text-ds-muted">{note.body}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Section title="Missed contact" rows={data.noContactWarnings} kind="no-contact" />
      <Section title="Care plan not written yet" rows={data.carePlansMissing} kind="plan-missing" />
      <Section title="Care plan review due" rows={data.carePlanReviewsDue} kind="review-due" />
      <Section title="Returned for revision" rows={data.carePlansReturned} kind="returned" />

      {/* M17: a referral sent and never chased is the failure this is
          meant to prevent, so it gets its own heading rather than
          living inside a participant record nobody reopens. */}
      {data.referralsAwaitingOutcome.length > 0 && (
        <section className="mt-10">
          <h2 className="ds-section-heading">
            Referrals waiting on an outcome
            <span className="ds-count">{data.referralsAwaitingOutcome.length}</span>
          </h2>
          <ul className="ds-list mt-3">
            {data.referralsAwaitingOutcome.map((referral) => (
              <li
                key={referral.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
              >
                <span>
                  <Link
                    to={`/participants/${referral.participantId}?tab=referrals`}
                    className="ds-person hover:underline"
                  >
                    {referral.firstName} {referral.lastName}
                  </Link>
                  <span className="text-ds-muted">
                    {" "}
                    — {referral.serviceType}, {referral.partnerName}
                  </span>
                </span>
                <Pill tone={referral.overdue ? "warn" : "muted"}>
                  {referral.daysWaiting === 0
                    ? "sent today"
                    : `${referral.daysWaiting} days waiting`}
                </Pill>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.awaitingReview.length > 0 && (
        <section className="mt-10">
          <h2 className="ds-section-heading">
            Waiting for your approval
            <span className="ds-count">{data.awaitingReview.length}</span>
          </h2>
          <ul className="ds-list mt-3">
            {data.awaitingReview.map((plan) => (
              <li key={plan.id} className="flex items-center justify-between px-4 py-3 text-sm">
                <span className="font-medium text-ds-ink">
                  {plan.firstName} {plan.lastName}
                </span>
                <a href="/care-plans/review" className="text-ds-accent hover:underline">
                  Review plan
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      </div>
    </div>
  );
}

type SectionKind = "no-contact" | "plan-missing" | "review-due" | "returned";

// Someone with two problems legitimately appears under two headings —
// they are two pieces of work. Each row shows only the reason it is
// filed under, so the same person doesn't repeat an identical wall of
// pills twice.
function Section({
  title,
  rows,
  kind,
}: {
  title: string;
  rows: ParticipantRow[];
  kind: SectionKind;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="mt-10">
      <h2 className="ds-section-heading">
        {title}
        <span className={`ds-count${kind === "no-contact" ? " ds-count--alert" : ""}`}>{rows.length}</span>
      </h2>
      <ul className="ds-list mt-3">
        {rows.map((row) => (
          <li
            key={row.id}
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
          >
            <ParticipantLink
              id={row.id}
              firstName={row.firstName}
              lastName={row.lastName}
              tab={kind === "no-contact" ? undefined : "care-plan"}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              {kind === "no-contact" && (
                <>
                  <MolinaLetterPill flags={row.flags.noContact} />
                  <NoContactPill flags={row.flags.noContact} />
                </>
              )}
              {kind !== "no-contact" && <CarePlanPills flags={row.flags.carePlan} />}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
