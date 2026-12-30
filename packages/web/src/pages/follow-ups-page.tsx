import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import type { FollowUpQueue, FollowUpQueueItem, Me, ReEnrollmentRequest } from "../lib/types.js";
import { CLOSURE_REASON_LABELS } from "../lib/labels.js";
import { PhoneLink } from "../components/contact-links.js";
import { Pill } from "../components/flags.js";
import { FollowUpCallForm } from "../components/follow-up-call-form.js";
import { DateText, Timestamp } from "../components/dates.js";
import { PageHeader } from "../components/page-header.js";

// M12: "someone do follow up calls to reach out to participants to see
// how they are doing ... This may lead to re-enrollment or the client is
// successful." QA works the calls; intake sees who asked to come back.
export default function FollowUpsPage({ me }: { me: Me }) {
  const makesCalls = can(me, "follow_ups.record");
  const [queue, setQueue] = useState<FollowUpQueue | null>(null);
  const [requests, setRequests] = useState<ReEnrollmentRequest[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(() => {
    if (makesCalls) api<FollowUpQueue>("/api/follow-ups").then(setQueue).catch(() => setQueue(null));
    api<ReEnrollmentRequest[]>("/api/follow-ups/re-enrollment-requests")
      .then(setRequests)
      .catch(() => setRequests([]));
  }, [makesCalls]);

  useEffect(load, [load]);

  const saved = (message: string) => {
    setOpen(null);
    setNotice(message);
    load();
  };

  return (
    <div>
      <PageHeader
        title="Follow-up calls"
        intro={
          <>
            Calls to former clients at 3, 5, 9 and 12 months after their case closed — to see how they're doing and how
            NMBM's services were received. Upcoming calls appear a month ahead.
          </>
        }
      />

      {notice && (
        <p className="nmbm-alert nmbm-alert--ok mt-4">
          {notice}
        </p>
      )}

      {/* Two columns on a wide screen: who asked to come back, and the
          calls to make. A grid, not flowing columns, so opening a call's
          form grows its own column without reshuffling the other. */}
      <div className={makesCalls && queue ? "ds-split ds-split--even mt-8" : "mt-8"}>
      <section>
        <h2 className="ds-section-heading">
          Readmission Requests {requests && <span className="text-ds-muted">({requests.length})</span>}
        </h2>
        <p className="mt-1 text-xs text-ds-muted">
          Each leaves this list on its own once the person is readmitted.
        </p>
        <ul className="ds-list mt-2">
          {requests?.map((r) => (
            <li key={r.callId} className="ds-cols ds-cols--wide px-4 py-3 text-sm">
              <div>
                <Link to={`/participants/${r.participantId}`} className="ds-person hover:underline">
                  {r.firstName} {r.lastName}
                </Link>
                <CallNumber phone={r.phone} />
                <span className="block text-xs text-ds-muted">born <DateText value={r.dateOfBirth} /></span>
                {r.note && <p className="mt-1 text-ds-secondary">{r.note}</p>}
                <p className="mt-1 text-xs text-ds-muted">
                  {r.milestoneMonths}-month call by {r.calledByName} on{" "}
                  <Timestamp at={r.calledAt} />
                </p>
              </div>
              <Link
                to={`/participants/${r.participantId}`}
                className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
              >
                Open record to readmit
              </Link>
            </li>
          ))}
          {requests?.length === 0 && <li className="px-4 py-3 text-sm text-ds-muted">Nobody waiting.</li>}
        </ul>
      </section>

      {makesCalls && queue && (
        <div className="ds-col">
          <QueueSection title="Overdue" tone="alert" items={queue.overdue} open={open} setOpen={setOpen} onSaved={saved} />
          <QueueSection title="Due Now" tone="warn" items={queue.due} open={open} setOpen={setOpen} onSaved={saved} />
          <QueueSection title="Upcoming" tone="muted" items={queue.upcoming} open={open} setOpen={setOpen} onSaved={saved} />
        </div>
      )}
      </div>
    </div>
  );
}

function QueueSection({
  title,
  tone,
  items,
  open,
  setOpen,
  onSaved,
}: {
  title: string;
  tone: "alert" | "warn" | "muted";
  items: FollowUpQueueItem[];
  open: string | null;
  setOpen: (key: string | null) => void;
  onSaved: (message: string) => void;
}) {
  return (
    <section className="mt-8">
      <h2 className="ds-section-heading">
        {title} <span className="text-ds-muted">({items.length})</span>
      </h2>
      <ul className="ds-list mt-2">
        {items.map((item) => {
          const key = `${item.episodeId}:${item.months}`;
          const callable = item.state !== "upcoming";
          return (
            <li key={key} className="px-4 py-3 text-sm">
              <div className="ds-cols ds-cols--wide">
                <div>
                  <Link to={`/participants/${item.participantId}`} className="ds-person hover:underline">
                    {item.firstName} {item.lastName}
                  </Link>
                  <CallNumber phone={item.phone} />
                  <p className="mt-1 text-xs text-ds-muted">
                    Closed <DateText value={item.endDate} />
                    {item.closureReason && ` — ${CLOSURE_REASON_LABELS[item.closureReason]}`}
                    {item.attempts > 0 && ` · ${item.attempts} unanswered attempt${item.attempts > 1 ? "s" : ""}`}
                    {item.state === "overdue" && (
                      <>
                        {" "}
                        · drops off on <DateText value={item.lapsesOn} />
                      </>
                    )}
                  </p>
                </div>
                <div className="flex flex-col items-start gap-2">
                  <Pill tone={tone}>{item.months}-month call · due <DateText value={item.dueDate} /></Pill>
                  {callable && open !== key && (
                    <button
                      onClick={() => setOpen(key)}
                      className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                    >
                      Record call
                    </button>
                  )}
                </div>
              </div>
              {open === key && (
                <FollowUpCallForm
                  episodeId={item.episodeId}
                  months={item.months}
                  onSaved={(m) => onSaved(`${item.firstName} ${item.lastName}: ${m}`)}
                  onCancel={() => setOpen(null)}
                />
              )}
            </li>
          );
        })}
        {items.length === 0 && <li className="px-4 py-3 text-sm text-ds-muted">None.</li>}
      </ul>
    </section>
  );
}

// The number to ring, or that there isn't one, so nobody opens the record
// to look for it.
function CallNumber({ phone }: { phone: string | null }) {
  return <span className="block">{phone ? <PhoneLink value={phone} /> : <span className="text-xs text-ds-muted">No phone number on file</span>}</span>;
}
