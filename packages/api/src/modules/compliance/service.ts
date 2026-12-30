import type { Db } from "@nmbm/db";
import {
  addDays,
  todayInOrg,
  emptyComplianceCounts,
  CONSENT_EXPIRY_WARNING_DAYS,
  CONSENT_TYPE_LABELS,
  NOTE_REVIEW_LATE_DAYS,
  type ComplianceCaseManager,
  type ComplianceClient,
  type ComplianceFinding,
  type ComplianceSummary,
} from "@nmbm/shared";
import type { CallerScope } from "../../lib/caseload.js";
import * as participantService from "../participants/service.js";
import * as referralService from "../referrals/service.js";
import { onOpenStays } from "../incoming-referrals/outreach.js";
import * as repository from "./repository.js";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Days from a moment to the org's today, counted in Long Beach days so a
// note written at 5pm isn't a day older than one written at 3pm.
function ageInDays(at: Date, today: string) {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${todayInOrg(at)}T00:00:00Z`)) / 86_400_000);
}

// "General services, ran out 2026-11-30", or for more than one kind
// "General services and other, first ran out 2026-11-02": the date last,
// so the page can show it as a date, and the earliest, so it sorts there.
function consentFinding(
  issue: "consent_expired" | "consent_expiring",
  verb: string,
  kinds: [string, string][],
): ComplianceFinding {
  const date = kinds.map(([, until]) => until).sort()[0]!;
  const names = kinds.map(([kind], i) => {
    const label = CONSENT_TYPE_LABELS[kind as keyof typeof CONSENT_TYPE_LABELS] ?? kind;
    return i === 0 ? label : label.toLowerCase();
  });
  const named = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return { issue, detail: `${named}, ${names.length === 1 ? "" : "first "}${verb} ${date}`, date };
}

// One pass over the clients the caller can see, active ones only, with
// the checks NMBM's own rules already make on the record and the home
// screen. Nothing new is decided here: a plan is overdue on this page
// exactly when it is overdue on the record (lib/rules.ts).
export async function summarize(db: Db, caller: CallerScope, today = todayInOrg()): Promise<ComplianceSummary> {
  const participants = await participantService.listVisibleParticipants(db, caller);
  const ids = participants.map((p) => p.id);

  const [consents, pendingNotes, referrals, outreach] = await Promise.all([
    repository.consentsOnFile(db, ids),
    repository.notesAwaitingReview(db, ids),
    referralService.listAwaitingOutcome(db, ids),
    onOpenStays(db, ids),
  ]);

  // The latest expiry of each kind of consent per client. A newer one of
  // the same kind replaces an old one, so a re-signed form clears it.
  const latestByKind = new Map<string, Map<string, string>>();
  for (const c of consents) {
    const kinds = latestByKind.get(c.participantId) ?? new Map<string, string>();
    const held = kinds.get(c.type);
    if (!held || c.expiresDate > held) kinds.set(c.type, c.expiresDate);
    latestByKind.set(c.participantId, kinds);
  }

  const notesByClient = new Map<string, Date[]>();
  for (const n of pendingNotes) {
    const list = notesByClient.get(n.participantId) ?? [];
    list.push(n.createdAt);
    notesByClient.set(n.participantId, list);
  }

  const lateReferrals = new Map<string, typeof referrals>();
  for (const r of referrals) {
    if (!r.overdue) continue;
    const list = lateReferrals.get(r.participantId) ?? [];
    list.push(r);
    lateReferrals.set(r.participantId, list);
  }

  const warnUntil = addDays(today, CONSENT_EXPIRY_WARNING_DAYS);
  const clients: ComplianceClient[] = [];

  for (const p of participants) {
    const findings: ComplianceFinding[] = [];
    const { noContact, carePlan } = p.flags;

    if (noContact.warning) {
      findings.push({
        issue: "no_contact",
        detail: noContact.disenrollmentEligible
          ? `${plural(noContact.count, "missed contact")} in a row, may be disenrolled`
          : `${plural(noContact.count, "missed contact")} in a row`,
        date: null,
      });
    }
    if (noContact.molinaLetterRequired) {
      findings.push({ issue: "molina_letter_due", detail: "Warning letter not recorded", date: null });
    }
    // Missed: nobody has tried. Late: somebody did, and the audit asks why.
    // Either is cleared on the record, by logging the attempt or the reason.
    for (const o of outreach) {
      if (o.participantId !== p.id || o.lateReason !== null) continue;
      if (o.state !== "missed" && o.state !== "late") continue;
      const due = todayInOrg(new Date(o.dueAt));
      findings.push({
        issue: "outreach_missed",
        detail: o.state === "missed" ? `None logged, due ${due}` : `Late with no reason given, due ${due}`,
        date: due,
      });
      break;
    }
    if (carePlan.completionOverdue) {
      findings.push({ issue: "care_plan_overdue", detail: `Due ${carePlan.completionDueDate}`, date: carePlan.completionDueDate });
    }
    if (carePlan.reviewOverdue) {
      findings.push({ issue: "care_plan_review_overdue", detail: `Due ${carePlan.reviewDueDate}`, date: carePlan.reviewDueDate });
    }
    if (carePlan.needsRevision) {
      findings.push({ issue: "care_plan_returned", detail: "Sent back for changes", date: null });
    }

    // Each kind on its own, as the referral gate checks a release on its
    // own. Nothing of a kind on file isn't listed (shared/compliance.ts).
    const expired: [string, string][] = [];
    const expiring: [string, string][] = [];
    for (const [kind, until] of latestByKind.get(p.id) ?? []) {
      if (until < today) expired.push([kind, until]);
      else if (until <= warnUntil) expiring.push([kind, until]);
    }
    if (expired.length > 0) {
      findings.push(consentFinding("consent_expired", "ran out", expired));
    }
    if (expiring.length > 0) {
      findings.push(consentFinding("consent_expiring", "runs out", expiring));
    }

    const waiting = notesByClient.get(p.id) ?? [];
    const late = waiting.filter((at) => ageInDays(at, today) >= NOTE_REVIEW_LATE_DAYS);
    if (late.length > 0) {
      const oldest = late.reduce((a, b) => (a < b ? a : b));
      findings.push({
        issue: "note_review_late",
        detail: `${plural(late.length, "note")}, oldest ${plural(ageInDays(oldest, today), "day")}`,
        date: todayInOrg(oldest),
      });
    }

    const open = lateReferrals.get(p.id) ?? [];
    if (open.length > 0) {
      const oldest = open.reduce((a, b) => (a.referredAt < b.referredAt ? a : b));
      findings.push({
        issue: "referral_no_outcome",
        detail: `${plural(open.length, "referral")}, oldest ${plural(oldest.daysWaiting, "day")}`,
        date: todayInOrg(oldest.referredAt),
      });
    }

    if (findings.length > 0) {
      clients.push({
        participantId: p.id,
        clientId: p.clientId,
        firstName: p.firstName,
        lastName: p.lastName,
        workerId: p.workerId,
        workerName: p.workerName,
        findings,
      });
    }
  }

  // By case manager: everyone with active clients the caller can see,
  // including the ones with nothing to fix, so a clean caseload shows as
  // clean rather than missing.
  const byWorker = new Map<string, ComplianceCaseManager>();
  const keyOf = (workerId: string | null) => workerId ?? "unassigned";
  for (const p of participants) {
    const key = keyOf(p.workerId);
    const row = byWorker.get(key) ?? {
      workerId: p.workerId,
      workerName: p.workerName,
      caseload: 0,
      clientsWithFindings: 0,
      counts: emptyComplianceCounts(),
    };
    row.caseload += 1;
    byWorker.set(key, row);
  }
  const counts = emptyComplianceCounts();
  for (const c of clients) {
    const row = byWorker.get(keyOf(c.workerId))!;
    row.clientsWithFindings += 1;
    for (const f of c.findings) {
      row.counts[f.issue] += 1;
      counts[f.issue] += 1;
    }
  }

  const caseManagers = [...byWorker.values()].sort(
    (a, b) => b.clientsWithFindings - a.clientsWithFindings || (a.workerName ?? "").localeCompare(b.workerName ?? ""),
  );

  return {
    asOf: today,
    activeClients: participants.length,
    clientsWithFindings: clients.length,
    counts,
    caseManagers,
    clients,
  };
}
