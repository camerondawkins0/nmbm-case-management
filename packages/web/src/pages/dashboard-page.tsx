import { PageLoading } from "../components/page-loading.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "../lib/api.js";
import { Link } from "react-router-dom";
import {
  addDays,
  APPOINTMENT_KIND_LABELS,
  APPOINTMENT_OUTCOME_LABELS,
  formatClockTime,
  greetingAt,
  RIDE_KIND_LABELS,
  todayInOrg,
  type AppointmentOutcome,
  type FirstOutreachRow,
} from "@nmbm/shared";
import type { Dashboard, Me, ParticipantRow, ReferralAwaitingOutcome, ReturnedNote, ScheduledAppointment, UnfinishedNote, UpcomingAppointment } from "../lib/types.js";
import { can } from "../lib/use-me.js";
import { CarePlanPills, MolinaLetterPill, NoContactPill, ParticipantLink, Pill } from "../components/flags.js";
import { DateText, Timestamp } from "../components/dates.js";
import { PageHeader } from "../components/page-header.js";
import { OutcomeForm } from "../components/appointments-section.js";
import { newNoteHref, type NewNoteState } from "../components/note-form.js";
import { OutreachForm, OutreachPill, PriorityPill, useNow } from "../components/first-outreach.js";
import { UnfinishedNoteText, unfinishedHref } from "../components/unfinished-notes.js";

// A card shows this many rows until asked for the rest, so every card in
// a row of the grid stays about the same size however large the caseload
// gets, and nothing below it is pushed off the screen.
const ROWS_SHOWN = 5;

// M9's framing, literally: an overdue plan turns up here rather than in
// a report nobody opens. Everything on this screen is something someone
// has to do today.
export default function DashboardPage({ me }: { me: Me }) {
  const [data, setData] = useState<Dashboard | null>(null);
  const [returned, setReturned] = useState<ReturnedNote[]>([]);
  const [unfinished, setUnfinished] = useState<UnfinishedNote[]>([]);
  // Outcomes recorded since the page opened. Their rows stay where they
  // are, saying so and offering the note, instead of vanishing from under
  // the pointer; the next visit to the page leaves them out.
  const [outcomes, setOutcomes] = useState<Record<string, AppointmentOutcome>>({});
  // First attempts logged since the page opened, kept in place the same way.
  const [logged, setLogged] = useState<string[]>([]);
  const workRef = useRef<HTMLDivElement>(null);
  const greeting = useGreeting();

  useEffect(() => {
    api<Dashboard>("/api/dashboard").then(setData).catch(() => setData(null));
  }, []);

  // U6: a note sent back is the author's to fix. Without this list the
  // only place it showed was the record, which nobody reopens to check.
  useEffect(() => {
    if (!can(me, "notes.write")) return;
    api<ReturnedNote[]>("/api/notes/returned").then(setReturned).catch(() => setReturned([]));
    api<UnfinishedNote[]>("/api/note-drafts").then(setUnfinished).catch(() => setUnfinished([]));
  }, [me]);

  if (!data) return <PageLoading />;

  const keepOutcome = (id: string, outcome: AppointmentOutcome | null) =>
    setOutcomes(({ [id]: _, ...rest }) => (outcome ? { ...rest, [id]: outcome } : rest));
  const settled = (items: ScheduledAppointment[]) => items.filter((item) => outcomes[item.id]).length;
  const appointment = (item: ScheduledAppointment & { rides?: UpcomingAppointment["rides"] }) => (
    <AppointmentItem
      key={item.id}
      item={item}
      rides={item.rides}
      me={me}
      outcome={outcomes[item.id] ?? null}
      onOutcome={(outcome) => keepOutcome(item.id, outcome)}
    />
  );
  const notes = can(me, "notes.write");

  const firstName = me.displayName.split(" ")[0];

  // Ordered by how much it costs to leave each one: a missed-contact run
  // ends in disenrollment and an unwritten plan is past a deadline, so
  // those come first; then work someone sent back or is waiting on; then
  // the slower clocks. Cards are always shown (with a quiet empty line)
  // rather than hidden when empty, so each one is in the same place every
  // day. The two that only mean something to some roles are left out for
  // everyone else rather than sitting permanently empty.
  const cards: CardSpec[] = [
    // The one clock counted in hours, so it's ahead of the ones in days.
    ...(data.firstOutreach
      ? [{
          key: "first-outreach",
          title: "First Outreach Due",
          tone: "alert" as const,
          empty: "Everyone a health plan referred has been reached out to.",
          rows: data.firstOutreach.map((row) => (
            <FirstOutreachItem
              key={row.referralId}
              row={row}
              me={me}
              logged={logged.includes(row.referralId)}
              onLogged={() => setLogged((had) => [...had, row.referralId])}
            />
          )),
          settled: data.firstOutreach.filter((row) => logged.includes(row.referralId)).length,
        }]
      : []),
    {
      key: "missed-contact",
      title: "Missed Contact",
      tone: "alert",
      empty: "No one has missed contact.",
      rows: [...data.noContactWarnings].sort(byNoContactUrgency).map((row) => (
        <ParticipantRowItem key={row.id} row={row} kind="no-contact" notes={notes} />
      )),
    },
    {
      key: "plan-missing",
      title: "Care Plans Due",
      empty: "Every care plan is written.",
      rows: [...data.carePlansMissing].sort(byCompletionDue).map((row) => (
        <ParticipantRowItem key={row.id} row={row} kind="plan-missing" notes={notes} />
      )),
    },
    // Side by side: the week ahead, and what came and went unrecorded.
    ...(data.schedule
      ? [{
          key: "upcoming-appointments",
          title: (
            <>
              Upcoming Appointments{" "}
              <span className="whitespace-nowrap font-normal text-ds-secondary">
                <DateText value={data.schedule.from} /> to <DateText value={data.schedule.to} />
              </span>
            </>
          ),
          empty: "No upcoming appointments.",
          ahead: true,
          rows: data.schedule.upcoming.map(appointment),
          settled: settled(data.schedule.upcoming),
        },
        {
          key: "past-appointments",
          title: "Past Appointments",
          tone: "warn" as const,
          empty: "No past appointments waiting on an outcome.",
          rows: data.schedule.past.map(appointment),
          settled: settled(data.schedule.past),
        }]
      : []),
    ...(can(me, "notes.write")
      ? [{
          key: "notes-returned",
          title: "Returned Notes",
          tone: "warn" as const,
          empty: "No notes sent back.",
          rows: returned.map((note) => <ReturnedNoteItem key={note.id} note={note} />),
        },
        // A contact somebody started writing up and didn't save is on no
        // record and counts toward nothing until they do.
        {
          key: "notes-unfinished",
          title: "Unfinished Notes",
          tone: "warn" as const,
          empty: "No unfinished notes.",
          rows: unfinished.map((note) => (
            <li key={note.id} className="ds-today-card__row">
              <div className="ds-cols ds-cols--wide">
                <Link to={unfinishedHref(note)} className="ds-person hover:underline">
                  {note.firstName} {note.lastName}
                </Link>
                <span className="text-xs text-ds-muted">
                  last typed <Timestamp at={note.savedAt} />
                </span>
              </div>
              <UnfinishedNoteText note={note} />
            </li>
          )),
        }]
      : []),
    {
      key: "plans-returned",
      title: "Returned Care Plans",
      empty: "No care plans sent back.",
      rows: data.carePlansReturned.map((row) => <ParticipantRowItem key={row.id} row={row} kind="returned" notes={notes} />),
    },
    ...(can(me, "care_plans.approve")
      ? [{
          key: "awaiting-approval",
          title: "Care Plans Awaiting Approval",
          empty: "No care plans waiting for you.",
          rows: data.awaitingReview.map((plan) => (
            <li key={plan.id} className="ds-today-card__row ds-cols ds-cols--wide">
              <span className="ds-person">{plan.firstName} {plan.lastName}</span>
              <Link to="/care-plans/review" className="ds-link text-sm">
                Review plan
              </Link>
            </li>
          )),
        }]
      : []),
    {
      key: "review-due",
      title: "Care Plan Reviews Due",
      empty: "No reviews due.",
      rows: [...data.carePlanReviewsDue].sort(byReviewDue).map((row) => (
        <ParticipantRowItem key={row.id} row={row} kind="review-due" notes={notes} />
      )),
    },
    // M17: a referral sent and never chased is the failure this is meant
    // to prevent, so it gets its own card rather than living inside a
    // participant record nobody reopens.
    {
      key: "referrals",
      title: "Referrals Awaiting Outcome",
      empty: "Every referral has an outcome.",
      rows: [...data.referralsAwaitingOutcome]
        .sort((a, b) => b.daysWaiting - a.daysWaiting)
        .map((referral) => <ReferralItem key={referral.id} referral={referral} notes={notes} />),
    },
  ];

  // Next week's appointments don't need anything today; today's do.
  const nothingDue =
    cards.every((card) => card.ahead || waiting(card) === 0) &&
    !data.schedule?.upcoming.some((item) => item.day === todayInOrg() && !outcomes[item.id]) &&
    !(data.followUps && data.followUps.overdue + data.followUps.due > 0) &&
    !data.reEnrollmentRequests;

  // "Need attention" takes you to the first card with something in it —
  // the most urgent work — and hands it focus, so the jump is announced
  // and the next Tab lands inside it.
  function jumpToWork() {
    const target =
      workRef.current?.querySelector<HTMLElement>(".ds-today-card:not(.is-empty):not([data-ahead])") ??
      workRef.current?.querySelector<HTMLElement>(".ds-today-card");
    if (!target) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    target.focus({ preventScroll: true });
    target.classList.remove("is-flashing");
    void target.offsetWidth;
    target.classList.add("is-flashing");
  }

  return (
    <div>
      <PageHeader title={<>{greeting}, {firstName}</>} />
      <div className="ds-stats mt-6">
        <Link to="/participants" className="ds-stat">
          <span className="ds-stat__label">On your caseload</span>
          <span className="ds-stat__value">{data.caseloadSize}</span>
        </Link>
        <button
          type="button"
          onClick={jumpToWork}
          className={`ds-stat${data.needsAttention > 0 ? " ds-stat--warn" : ""}`}
        >
          <span className="ds-stat__label">Need attention</span>
          <span className="ds-stat__value">{data.needsAttention}</span>
          <span className="ds-stat__note">{data.needsAttention > 0 ? "Go to the most urgent" : "All clear"}</span>
        </button>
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
            <span className="ds-stat__label">Readmission requests</span>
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

      <div className="ds-today mt-10" ref={workRef}>
        <div className="ds-today__grid">
          {cards.map((card) => (
            <TodayCard key={card.key} card={card} />
          ))}
        </div>
      </div>
    </div>
  );
}

// Looked at again every minute: people leave Today open from morning on.
function useGreeting() {
  const [greeting, setGreeting] = useState(() => greetingAt());
  useEffect(() => {
    const timer = setInterval(() => setGreeting(greetingAt()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return greeting;
}

type CardSpec = {
  key: string;
  title: ReactNode;
  tone?: "alert" | "warn";
  empty: string;
  // What's coming rather than what's owed: never "the most urgent".
  ahead?: boolean;
  rows: ReactNode[];
  // How many of the rows have been dealt with since the page opened: still
  // listed, no longer counted.
  settled?: number;
};
const waiting = (card: CardSpec) => card.rows.length - (card.settled ?? 0);

// One piece of work: a heading with how many, the first few rows, and
// the rest on request. Cards in the same row of the grid share their top
// edge and height, so headings line up across the page instead of
// drifting as one list grows faster than its neighbor.
function TodayCard({ card }: { card: CardSpec }) {
  const [expanded, setExpanded] = useState(false);
  const count = card.rows.length;
  const shown = expanded ? card.rows : card.rows.slice(0, ROWS_SHOWN);
  const headingId = `today-${card.key}`;
  // The count chip only takes the card's color when there is something
  // in it; an empty card's "0" stays quiet.
  const left = waiting(card);
  const countTone = left > 0 && card.tone ? ` ds-count--${card.tone}` : "";

  return (
    <section
      id={`today-${card.key}-card`}
      aria-labelledby={headingId}
      tabIndex={-1}
      data-ahead={card.ahead || undefined}
      className={`ds-today-card${count === 0 ? " is-empty" : ""}`}
    >
      <header className="ds-today-card__head">
        <h2 id={headingId} className="ds-section-heading">
          {card.title}
          <span className={`ds-count${countTone}`}>{left}</span>
        </h2>
      </header>
      {count === 0 ? (
        <p className="ds-today-card__empty">{card.empty}</p>
      ) : (
        <ul className="ds-today-card__list">{shown}</ul>
      )}
      {count > ROWS_SHOWN && (
        <button
          type="button"
          className="ds-today-card__more"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? "Show fewer" : `View all ${count}`}
        </button>
      )}
    </section>
  );
}

type RowKind = "no-contact" | "plan-missing" | "review-due" | "returned";

// Someone with two problems legitimately appears in two cards — they are
// two pieces of work. Each row shows only the reason it is filed under,
// so the same person doesn't repeat an identical wall of pills twice.
function ParticipantRowItem({ row, kind, notes }: { row: ParticipantRow; kind: RowKind; notes: boolean }) {
  return (
    <li className="ds-today-card__row ds-cols ds-cols--wide">
      <span className="min-w-0">
        <ParticipantLink
          id={row.id}
          firstName={row.firstName}
          lastName={row.lastName}
          tab={kind === "no-contact" ? undefined : "care-plan"}
        />
        {notes && (
          <span className="mt-1 block">
            <NoteLink participantId={row.id} client={`${row.firstName} ${row.lastName}`} />
          </span>
        )}
      </span>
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
  );
}

// Everyone on Today is on the reader's caseload with an open stay, so
// anyone who writes notes can write one here; the page it opens checks.
function NoteLink({ participantId, client, serviceDate }: { participantId: string; client: string; serviceDate?: string }) {
  return (
    <Link
      to={newNoteHref(participantId, { serviceDate })}
      state={{ back: "/" } satisfies NewNoteState}
      aria-label={`Add a note for ${client}`}
      className="ds-text-btn"
    >
      Add a note
    </Link>
  );
}

// Somebody a plan referred whom nobody has tried to reach, with how long is
// left. Logged right here: it's one phone call and one line.
function FirstOutreachItem({ row, me, logged, onLogged }: { row: FirstOutreachRow; me: Me; logged: boolean; onLogged: () => void }) {
  const [asking, setAsking] = useState(false);
  const now = useNow();
  const name = `${row.firstName} ${row.lastName}`;
  // The queue's page for whoever works the queue, else the client's record.
  const queue = can(me, "incoming_referrals.manage");
  const outreach = { state: row.state, dueAt: row.dueAt, firstAt: null, firstByName: null, firstMethod: null, firstNoteId: null, reachedAt: null, lateReason: null };
  return (
    <li className="ds-today-card__row">
      <div className="ds-cols ds-cols--wide">
        <span className="min-w-0">
          <Link to={queue ? `/referrals-in/${row.referralId}` : `/participants/${row.participantId}?tab=referrals`} className="ds-person hover:underline">
            {name}
          </Link>
          <span className="block text-xs text-ds-muted">
            {row.sourceName ?? "Health plan"} · received <Timestamp at={row.receivedAt} withTime />
          </span>
          {row.workerName && row.workerId !== me.id && (
            <span className="block text-xs text-ds-muted">Case manager: {row.workerName}</span>
          )}
          {!logged && !asking && (
            <button type="button" className="ds-text-btn mt-1" aria-label={`Log an attempt to reach ${name}`} onClick={() => setAsking(true)}>
              Log an attempt
            </button>
          )}
        </span>
        <span className="flex flex-wrap items-center gap-1.5" role="status">
          {logged ? (
            <Pill tone="ok">Attempt logged</Pill>
          ) : (
            <>
              <PriorityPill priority={row.priority} />
              <OutreachPill outreach={outreach} now={now} />
            </>
          )}
        </span>
      </div>
      {asking && !logged && (
        <div className="mt-2">
          <OutreachForm
            url={
              queue
                ? `/api/incoming-referrals/${row.referralId}/outreach`
                : `/api/participants/${row.participantId}/referrals-in/${row.referralId}/outreach`
            }
            outreach={outreach}
            onCancel={() => setAsking(false)}
            onSaved={() => {
              setAsking(false);
              onLogged();
            }}
          />
        </div>
      )}
    </li>
  );
}

function ReturnedNoteItem({ note }: { note: ReturnedNote }) {
  return (
    <li className="ds-today-card__row">
      <div className="ds-cols ds-cols--wide">
        <Link to={`/notes/${note.id}`} className="ds-person hover:underline">
          {note.firstName} {note.lastName}
        </Link>
        <span className="text-xs text-ds-muted">written <Timestamp at={note.createdAt} /></span>
      </div>
      {note.reviewNote && (
        <p className="mt-1 rounded bg-state-warn-bg px-2 py-1 text-xs text-state-warn">Returned: {note.reviewNote}</p>
      )}
      <p className="mt-1 line-clamp-2 text-xs text-ds-muted">{note.body}</p>
    </li>
  );
}

function ReferralItem({ referral, notes }: { referral: ReferralAwaitingOutcome; notes: boolean }) {
  return (
    <li className="ds-today-card__row ds-cols ds-cols--wide">
      <span className="min-w-0">
        <Link to={`/participants/${referral.participantId}?tab=referrals`} className="ds-person hover:underline">
          {referral.firstName} {referral.lastName}
        </Link>
        <span className="block text-xs text-ds-muted">{referral.serviceType}, {referral.partnerName}</span>
        {notes && (
          <span className="mt-1 block">
            <NoteLink participantId={referral.participantId} client={`${referral.firstName} ${referral.lastName}`} />
          </span>
        )}
      </span>
      <Pill tone={referral.overdue ? "warn" : "muted"}>
        {referral.daysWaiting === 0 ? "Sent today" : `${referral.daysWaiting} days waiting`}
      </Pill>
    </li>
  );
}

// An appointment: who, with whom and where, and when. From its day on, what
// happened is recorded here, and the note about it starts with its date.
function AppointmentItem({
  item,
  rides = [],
  me,
  outcome,
  onOutcome,
}: {
  item: ScheduledAppointment;
  rides?: UpcomingAppointment["rides"];
  me: Me;
  outcome: AppointmentOutcome | null;
  onOutcome: (outcome: AppointmentOutcome | null) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const client = `${item.firstName} ${item.lastName}`;

  async function record(next: AppointmentOutcome | null) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/appointments/${item.id}/outcome`, { method: "POST", body: JSON.stringify({ outcome: next }) });
      onOutcome(next);
      setAsking(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  const today = todayInOrg();
  const past = item.day < today;
  const happened = item.day <= today;
  return (
    <li className="ds-today-card__row">
      <div className="ds-cols ds-cols--wide">
        <span className="min-w-0">
          <Link to={`/participants/${item.participantId}?tab=appointments`} className="ds-person hover:underline">
            {item.firstName} {item.lastName}
          </Link>
          <span className="block text-xs text-ds-muted">
            {item.withWhom} · {APPOINTMENT_KIND_LABELS[item.kind]}
          </span>
          {/* Where it was no longer helps anyone get there. */}
          {item.location && !past && <span className="block text-xs text-ds-muted">{item.location}</span>}
          {rides.map((ride) => (
            <span key={ride.id} className="block text-xs text-ds-secondary">
              Ride{ride.day !== item.day && <> <DateText value={ride.day} /></>}
              {ride.time && ` at ${formatClockTime(ride.time)}`} · {RIDE_KIND_LABELS[ride.kind]}
            </span>
          ))}
          {/* Whose client, when it isn't the reader's own. */}
          {item.workerName && item.workerId !== me.id && (
            <span className="block text-xs text-ds-muted">Case manager: {item.workerName}</span>
          )}
          <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {happened && !asking && (
              <button
                type="button"
                className="ds-text-btn"
                aria-label={`${outcome ? "Change" : "Record"} the outcome of ${client}'s appointment`}
                onClick={() => setAsking(true)}
              >
                {outcome ? "Change outcome" : "Record outcome"}
              </button>
            )}
            {can(me, "notes.write") && (
              <NoteLink participantId={item.participantId} client={client} serviceDate={happened ? item.day : undefined} />
            )}
          </span>
        </span>
        <span className="text-xs text-ds-secondary">
          {item.day === today ? (
            <Pill tone="ok">Today</Pill>
          ) : item.day === addDays(today, 1) ? (
            <Pill tone="muted">Tomorrow</Pill>
          ) : (
            <DateText value={item.day} />
          )}
          {item.time && <span className="mt-0.5 block">{formatClockTime(item.time)}</span>}
          {(past || outcome) && (
            <span className="mt-1 block" role="status">
              {outcome ? (
                <Pill tone={outcome === "kept" ? "ok" : outcome === "missed" ? "alert" : "muted"}>{APPOINTMENT_OUTCOME_LABELS[outcome]}</Pill>
              ) : (
                <Pill tone="warn">Outcome not recorded</Pill>
              )}
            </span>
          )}
        </span>
      </div>
      {asking && (
        <div className="mt-2">
          <OutcomeForm
            appointment={{ appointmentDate: item.day, outcome }}
            busy={busy}
            error={error}
            onCancel={() => {
              setError(null);
              setAsking(false);
            }}
            onSubmit={(next) => void record(next)}
          />
        </div>
      )}
    </li>
  );
}

// With only the first few rows showing, the order decides who gets seen.
// Closest to disenrollment first: eligible now, then a Molina letter
// owed, then by how many attempts have gone unanswered.
function byNoContactUrgency(a: ParticipantRow, b: ParticipantRow) {
  const x = a.flags.noContact;
  const y = b.flags.noContact;
  return (
    Number(y.disenrollmentEligible) - Number(x.disenrollmentEligible) ||
    Number(y.molinaLetterRequired) - Number(x.molinaLetterRequired) ||
    y.count - x.count ||
    byName(a, b)
  );
}

// Overdue plans first, then the nearest deadline.
function byCompletionDue(a: ParticipantRow, b: ParticipantRow) {
  const x = a.flags.carePlan;
  const y = b.flags.carePlan;
  return (
    Number(y.completionOverdue) - Number(x.completionOverdue) ||
    (x.daysUntilCompletionDue ?? Infinity) - (y.daysUntilCompletionDue ?? Infinity) ||
    byName(a, b)
  );
}

// The longest-overdue review first. Dates are YYYY-MM-DD, so they sort as text.
function byReviewDue(a: ParticipantRow, b: ParticipantRow) {
  return (a.flags.carePlan.reviewDueDate ?? "").localeCompare(b.flags.carePlan.reviewDueDate ?? "") || byName(a, b);
}

function byName(a: ParticipantRow, b: ParticipantRow) {
  return a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName);
}
