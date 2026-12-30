import { Link } from "react-router-dom";
import { CONTACT_RESULT_LABELS, type ContactResult } from "@nmbm/shared";
import type { CarePlanFlags, NoContactFlags } from "../lib/types.js";
import { DateText } from "./dates.js";

// The design system's StatusPill: words carry the meaning, color only
// reinforces it. "gold" is a rare milestone, never a warning.
export function Pill({
  tone,
  children,
}: {
  tone: "alert" | "warn" | "ok" | "muted" | "gold";
  children: React.ReactNode;
}) {
  return <span className={`nmbm-pill nmbm-pill--${tone}`}>{sentenceCase(children)}</span>;
}

// A status starts with a capital wherever it is shown. Many come straight
// from a stored value ("active", "awaiting decision"), so it is done here
// once rather than remembered at each of them. A version ("v2") is left be.
function sentenceCase(children: React.ReactNode): React.ReactNode {
  if (typeof children === "string") {
    return /^[a-z]{2}/.test(children) ? children[0]!.toUpperCase() + children.slice(1) : children;
  }
  if (Array.isArray(children) && typeof children[0] === "string") {
    return [sentenceCase(children[0]), ...children.slice(1)];
  }
  return children;
}

const CONTACT_TONES: Record<ContactResult, "ok" | "warn" | "muted"> = { contacted: "ok", no_contact: "warn", on_behalf: "muted" };

// What came of a contact, the same words and color wherever a note is shown.
export function ContactPill({ result }: { result: ContactResult }) {
  return <Pill tone={CONTACT_TONES[result]}>{CONTACT_RESULT_LABELS[result]}</Pill>;
}

// M6: the count on its own doesn't tell a worker what to do next, so
// the pill says where they are on the ladder.
export function NoContactPill({ flags }: { flags: NoContactFlags }) {
  if (flags.count === 0) return null;
  if (flags.disenrollmentEligible) {
    return <Pill tone="alert">{flags.count} missed · disenrollment allowed</Pill>;
  }
  if (flags.warning) {
    return (
      <Pill tone="warn">
        {flags.count} missed · {flags.attemptsUntilDisenrollment} more before disenrollment
      </Pill>
    );
  }
  return <Pill tone="muted">{flags.count} missed</Pill>;
}

export function MolinaLetterPill({ flags }: { flags: NoContactFlags }) {
  if (!flags.molinaLetterRequired) return null;
  return <Pill tone="alert">Molina letter due</Pill>;
}

// M9: both clocks can be saying something at once, so this renders a
// list rather than picking a single "worst" status.
export function CarePlanPills({ flags }: { flags: CarePlanFlags }) {
  const pills: React.ReactNode[] = [];

  if (flags.missing) {
    if (flags.completionOverdue) {
      pills.push(
        <Pill key="overdue" tone="alert">
          No care plan · <DateText value={flags.completionDueDate} /> passed
        </Pill>,
      );
    } else if (flags.daysUntilCompletionDue !== null) {
      pills.push(
        <Pill key="due" tone="warn">
          Care plan due in {flags.daysUntilCompletionDue} days
        </Pill>,
      );
    }
  } else {
    if (flags.awaitingApproval) pills.push(<Pill key="review" tone="muted">Awaiting approval</Pill>);
    if (flags.needsRevision) pills.push(<Pill key="revise" tone="warn">Returned for revision</Pill>);
    if (flags.reviewOverdue) pills.push(<Pill key="rev" tone="warn">Review due</Pill>);
    if (!flags.awaitingApproval && !flags.needsRevision && !flags.reviewOverdue) {
      pills.push(<Pill key="ok" tone="ok">Plan current</Pill>);
    }
  }

  return <div className="flex flex-wrap gap-1.5">{pills}</div>;
}

// `tab` opens the record on the tab the work is on: a care plan that is
// due goes to Care plan, not to the overview a tab away from it.
export function ParticipantLink({
  id,
  firstName,
  lastName,
  tab,
}: {
  id: string;
  firstName: string;
  lastName: string;
  tab?: string;
}) {
  return (
    <Link to={`/participants/${id}${tab ? `?tab=${tab}` : ""}`} className="ds-person hover:underline">
      {firstName} {lastName}
    </Link>
  );
}
