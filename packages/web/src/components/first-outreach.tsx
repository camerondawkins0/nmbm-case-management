import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  orgInstant,
  orgTime,
  OUTREACH_HOURS,
  OUTREACH_METHOD_LABELS,
  OUTREACH_METHODS,
  outreachLastWorkingDay,
  PLAN_FEED_LABELS,
  PLAN_FEEDS,
  REFERRAL_PRIORITIES,
  REFERRAL_PRIORITY_LABELS,
  spanInWords,
  todayInOrg,
  type PlanFeed,
  type OutreachAnswer,
  type OutreachAttempt,
  type OutreachMethod,
  type ReferralPriority,
} from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { Pill } from "./flags.js";
import { formatDay, Timestamp } from "./dates.js";
import { LogForm, VoidForm } from "./record-log.js";

// "Was this client reached out to within 72 hours?", the question the
// health plans' audit asks of every referral. The app answers it from the
// attempts logged and the contact notes written; a person only ever logs
// what they did, never whether it was in time.

/** The time now, looked at again every minute, for time left on a page left open. */
export function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long" });

export function OutreachPill({ outreach, now }: { outreach: Pick<OutreachAnswer, "state" | "dueAt">; now: Date }) {
  // The page may have been open since before the deadline passed.
  const left = new Date(outreach.dueAt).getTime() - now.getTime();
  if (outreach.state === "on_time") return <Pill tone="ok">Reached out in time</Pill>;
  if (outreach.state === "late") return <Pill tone="warn">Reached out late</Pill>;
  if (outreach.state === "ended_first") return <Pill tone="muted">Closed before outreach was due</Pill>;
  if (left < 0) return <Pill tone="alert">Outreach overdue by {spanInWords(left)}</Pill>;
  const today = todayInOrg(now);
  const due = formatDay(outreach.dueAt);
  if (due !== today && outreachLastWorkingDay(outreach.dueAt, now)) {
    // Due on the weekend: today is the last working day to do it.
    return <Pill tone="alert">Due {weekday.format(new Date(outreach.dueAt))}, reach out today</Pill>;
  }
  return <Pill tone={due === today ? "alert" : "warn"}>{spanInWords(left)} left to reach out</Pill>;
}

export function PriorityPill({ priority }: { priority: ReferralPriority | null }) {
  return priority === "urgent" ? <Pill tone="alert">Urgent</Pill> : null;
}

/** Log an attempt: when, how, and whether they were reached. */
export function OutreachForm({
  url,
  outreach,
  onSaved,
  onCancel,
}: {
  /** Where it's saved: the queue's route, or the client record's. */
  url: string;
  outreach: OutreachAnswer | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(() => ({
    attemptedDate: todayInOrg(),
    attemptedTime: orgTime(new Date()),
    method: "phone" as OutreachMethod,
    reached: "" as "" | "yes" | "no",
    note: "",
    lateReason: "",
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm({ ...form, [key]: e.target.value });

  // Asked only of a first attempt made after the deadline. The server
  // decides; this only saves being told afterwards.
  const at = form.attemptedDate && form.attemptedTime ? orgInstant(form.attemptedDate, form.attemptedTime) : null;
  const askWhy =
    !!outreach &&
    !outreach.lateReason &&
    !!at &&
    at > new Date(outreach.dueAt) &&
    (!outreach.firstAt || at < new Date(outreach.firstAt));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(url, {
        method: "POST",
        body: JSON.stringify({ ...form, reached: form.reached === "yes", lateReason: askWhy ? form.lateReason : null }),
      });
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <LogForm busy={busy} error={error} submitLabel="Log attempt" onCancel={onCancel} onSubmit={() => void save()}>
      <label className="ds-field">
        Date
        <input type="date" required className="nmbm-control" value={form.attemptedDate} max={todayInOrg()} onChange={set("attemptedDate")} />
      </label>
      <label className="ds-field">
        Time
        <input type="time" required className="nmbm-control" value={form.attemptedTime} onChange={set("attemptedTime")} />
      </label>
      <label className="ds-field">
        How
        <select className="nmbm-control" value={form.method} onChange={set("method")}>
          {OUTREACH_METHODS.map((m) => (
            <option key={m} value={m}>
              {OUTREACH_METHOD_LABELS[m]}
            </option>
          ))}
        </select>
      </label>
      <label className="ds-field">
        Were they reached?
        <select required className="nmbm-control" value={form.reached} onChange={set("reached")}>
          <option value="">Choose</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      </label>
      <label className="ds-field w-full">
        Note (optional)
        <input className="nmbm-control" value={form.note} maxLength={2000} placeholder="e.g. Left a voicemail" onChange={set("note")} />
      </label>
      {askWhy && (
        <label className="ds-field w-full">
          Why was the first attempt late?
          <input required className="nmbm-control" value={form.lateReason} maxLength={500} onChange={set("lateReason")} />
          <span>
            It was due by <Timestamp at={outreach.dueAt} withTime />.
          </span>
        </label>
      )}
    </LogForm>
  );
}

/** The answer in words, with what it rests on. */
export function OutreachAnswerText({ outreach, now, noteLinks = true }: { outreach: OutreachAnswer; now: Date; noteLinks?: boolean }) {
  const due = new Date(outreach.dueAt);
  if (!outreach.firstAt) {
    if (outreach.state === "ended_first") return <>No attempt was logged. The referral was closed before one was due.</>;
    return (
      <>
        {now > due ? "No. Nothing was logged by " : "Not yet. Due by "}
        <Timestamp at={outreach.dueAt} withTime />.
      </>
    );
  }
  return (
    <>
      {outreach.state === "on_time" ? "Yes. " : "No, it was late. "}
      {outreach.firstNoteId ? (
        <>
          First contact by {outreach.firstByName} on <Timestamp at={outreach.firstAt} />, from{" "}
          {noteLinks ? (
            <Link to={`/notes/${outreach.firstNoteId}`} className="ds-link">
              their contact note
            </Link>
          ) : (
            "their contact note"
          )}
          .
        </>
      ) : (
        <>
          First attempt by {outreach.firstByName} on <Timestamp at={outreach.firstAt} withTime /> (
          {OUTREACH_METHOD_LABELS[outreach.firstMethod!].toLowerCase()}).
        </>
      )}{" "}
      {outreach.state === "late" && (
        <>
          It was due by <Timestamp at={outreach.dueAt} withTime />.{" "}
        </>
      )}
      {outreach.reachedAt ? (
        outreach.reachedAt === outreach.firstAt ? (
          "They were reached."
        ) : (
          <>
            They were first reached on <Timestamp at={outreach.reachedAt} />.
          </>
        )
      ) : (
        "They haven't been reached yet."
      )}
    </>
  );
}

function AttemptItem({ attempt, onVoid }: { attempt: OutreachAttempt; onVoid?: () => void }) {
  const isVoid = attempt.voidedAt !== null;
  // Typed in on a later day than it was made: said, because an auditor
  // reading the times would otherwise take it as written at the time.
  const addedLater = formatDay(attempt.createdAt) !== formatDay(attempt.attemptedAt);
  return (
    <li className="ds-row">
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1${isVoid ? " text-ds-muted line-through" : ""}`}>
        <Timestamp at={attempt.attemptedAt} withTime />
        <span>{OUTREACH_METHOD_LABELS[attempt.method]}</span>
        <Pill tone={isVoid ? "muted" : attempt.reached ? "ok" : "warn"}>{attempt.reached ? "Reached" : "Not reached"}</Pill>
      </div>
      {attempt.note && <p className="mt-1 whitespace-pre-wrap">{attempt.note}</p>}
      <p className="mt-0.5 text-xs text-ds-muted">
        {attempt.recordedByName}
        {addedLater && (
          <>
            {" "}
            · entered <Timestamp at={attempt.createdAt} withTime />
          </>
        )}
        {attempt.voidReason && ` · void: ${attempt.voidReason}`}
        {onVoid && !isVoid && (
          <>
            {" "}
            ·{" "}
            <button type="button" className="ds-text-btn" onClick={onVoid}>
              Void
            </button>
          </>
        )}
      </p>
    </li>
  );
}

/**
 * The question, the answer, every attempt, and a button to log one. On the
 * referral, and on the client's record once they're admitted.
 */
export function FirstOutreach({
  outreach,
  attempts,
  priority,
  logUrl,
  reason: reasonAt,
  canVoid,
  onChanged,
}: {
  outreach: OutreachAnswer | null;
  attempts: OutreachAttempt[];
  priority: ReferralPriority | null;
  /** Null for somebody who can only read it. */
  logUrl: string | null;
  /** Where a late reason is saved with no new attempt to say it on. */
  reason: { url: string; method: "POST" | "PATCH" } | null;
  canVoid: (attempt: OutreachAttempt) => boolean;
  onChanged: (message: string) => void;
}) {
  const now = useNow();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  async function save(url: string, method: "POST" | "PATCH", body: unknown, message: string) {
    setBusy(true);
    setError(null);
    try {
      await api(url, { method, body: JSON.stringify(body) });
      setOpen(null);
      onChanged(message);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }
  const show = (form: string | null) => {
    setError(null);
    setOpen(form);
  };
  const waiting = outreach && !outreach.firstAt && outreach.state !== "ended_first";
  const unexplained = outreach && (outreach.state === "late" || outreach.state === "missed") && !outreach.lateReason;

  return (
    <>
      {outreach && (
        <div className="mt-2 flex flex-col gap-1.5 text-sm">
          <p className="font-medium text-ds-ink">Was this client reached out to within {OUTREACH_HOURS} hours?</p>
          <div className="flex flex-wrap items-center gap-2">
            <OutreachPill outreach={outreach} now={now} />
            <PriorityPill priority={priority} />
          </div>
          <p className="text-ds-secondary">
            <OutreachAnswerText outreach={outreach} now={now} />
          </p>
          {outreach.lateReason && (outreach.state === "late" || outreach.state === "missed") && (
            <p className="text-ds-secondary">Why it was late: {outreach.lateReason}</p>
          )}
        </div>
      )}
      {open !== "log" && logUrl && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={`nmbm-btn nmbm-btn--sm ${waiting ? "nmbm-btn--dark" : "nmbm-btn--secondary"}`} onClick={() => show("log")}>
            Log an attempt
          </button>
          {unexplained && reasonAt && open !== "reason" && (
            <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" onClick={() => show("reason")}>
              Say why it was late
            </button>
          )}
        </div>
      )}
      {open === "log" && logUrl && (
        <div className="mt-3">
          <OutreachForm
            url={logUrl}
            outreach={outreach}
            onCancel={() => show(null)}
            onSaved={() => {
              show(null);
              onChanged("Attempt logged.");
            }}
          />
        </div>
      )}
      {open === "reason" && reasonAt && (
        <div className="mt-3">
          <LogForm busy={busy} error={error} onCancel={() => show(null)} onSubmit={() => void save(reasonAt.url, reasonAt.method, { lateReason: reason }, "Reason recorded.")}>
            <label className="ds-field min-w-[14rem] flex-1">
              Why was the first attempt late?
              <input required autoFocus className="nmbm-control" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </label>
          </LogForm>
        </div>
      )}
      {attempts.length > 0 && (
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {attempts.map((a) =>
            open === `void:${a.id}` ? (
              <li key={a.id}>
                <VoidForm
                  what="attempt"
                  busy={busy}
                  error={error}
                  onCancel={() => show(null)}
                  onSubmit={(why) => void save(`/api/referral-outreach/${a.id}/void`, "POST", { reason: why }, "Attempt voided.")}
                />
              </li>
            ) : (
              <AttemptItem key={a.id} attempt={a} onVoid={canVoid(a) ? () => show(`void:${a.id}`) : undefined} />
            ),
          )}
        </ul>
      )}
    </>
  );
}

/** When it came in, how urgent, and the plan's own dates: shown, and corrected. */
export function ReferralTiming({
  referral,
  onSaved,
}: {
  referral: {
    id: string;
    receivedAt: string | null;
    partnerLinkId: string | null;
    priority: ReferralPriority | null;
    planReferralDate: string | null;
    planAssignedDate: string | null;
    planFeed: PlanFeed | null;
  };
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    receivedDate: referral.receivedAt ? formatDay(referral.receivedAt) : "",
    receivedTime: referral.receivedAt ? orgTime(referral.receivedAt) : "",
    priority: referral.priority ?? ("routine" as ReferralPriority),
    planReferralDate: referral.planReferralDate ?? "",
    planAssignedDate: referral.planAssignedDate ?? "",
    planFeed: referral.planFeed ?? "",
  });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm({ ...form, [key]: e.target.value });
  // The partner's form recorded the moment; an older referral has none.
  const canMoveTime = referral.receivedAt !== null && !referral.partnerLinkId;

  async function save() {
    // Only what was changed is sent, so the audit line says what moved.
    const was = {
      priority: referral.priority ?? "routine",
      planReferralDate: referral.planReferralDate ?? "",
      planAssignedDate: referral.planAssignedDate ?? "",
      planFeed: referral.planFeed ?? "",
    };
    const body: Record<string, string | null> = {};
    if (canMoveTime && (form.receivedDate !== formatDay(referral.receivedAt!) || form.receivedTime !== orgTime(referral.receivedAt!))) {
      body.receivedDate = form.receivedDate;
      body.receivedTime = form.receivedTime;
    }
    for (const key of ["priority", "planReferralDate", "planAssignedDate", "planFeed"] as const) {
      if (form[key] !== was[key]) body[key] = form[key] || null;
    }
    if (Object.keys(body).length === 0) return setEditing(false);
    setBusy(true);
    setError(null);
    try {
      await api(`/api/incoming-referrals/${referral.id}`, { method: "PATCH", body: JSON.stringify(body) });
      setEditing(false);
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <button type="button" className="ds-text-btn mt-3" onClick={() => setEditing(true)}>
        Change the dates or priority
      </button>
    );
  }
  return (
    <div className="mt-3">
      <LogForm busy={busy} error={error} onCancel={() => setEditing(false)} onSubmit={() => void save()}>
        {canMoveTime && (
          <>
            <label className="ds-field">
              Received
              <input type="date" required className="nmbm-control" value={form.receivedDate} max={todayInOrg()} onChange={set("receivedDate")} />
            </label>
            <label className="ds-field">
              At
              <input type="time" required className="nmbm-control" value={form.receivedTime} onChange={set("receivedTime")} />
            </label>
          </>
        )}
        <label className="ds-field">
          Priority
          <select className="nmbm-control" value={form.priority} onChange={set("priority")}>
            {REFERRAL_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {REFERRAL_PRIORITY_LABELS[p]}
              </option>
            ))}
          </select>
        </label>
        <label className="ds-field">
          Plan's referral date
          <input type="date" className="nmbm-control" value={form.planReferralDate} onChange={set("planReferralDate")} />
        </label>
        <label className="ds-field">
          Plan's assignment date
          <input type="date" className="nmbm-control" value={form.planAssignedDate} onChange={set("planAssignedDate")} />
        </label>
        <label className="ds-field">
          How the plan sent it
          <select className="nmbm-control" value={form.planFeed} onChange={set("planFeed")}>
            <option value="">Not recorded</option>
            {PLAN_FEEDS.map((f) => (
              <option key={f} value={f}>
                {PLAN_FEED_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
      </LogForm>
    </div>
  );
}
