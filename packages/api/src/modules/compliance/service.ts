import type { Db } from "@nmbm/db";
import {
  addDays,
  todayInOrg,
  emptyComplianceCounts,
  CONSENT_EXPIRY_WARNING_DAYS,
  NOTE_REVIEW_LATE_DAYS,
  type ComplianceCaseManager,
  type ComplianceClient,
  type ComplianceFinding,
  type ComplianceSummary,
} from "@nmbm/shared";
import type { CallerScope } from "../../lib/caseload.js";
import * as participantService from "../participants/service.js";
import * as referralService from "../referrals/service.js";
import * as repository from "./repository.js";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Days from a moment to the org's today, counted in Long Beach days so a
// note written at 5pm isn't a day older than one written at 3pm.
function ageInDays(at: Date, today: string) {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${todayInOrg(at)}T00:00:00Z`)) / 86_400_000);
}

// One pass over the clients the caller can see, active ones only, with
// the checks NMBM's own rules already make on the record and the home
// screen. Nothing new is decided here: a plan is overdue on this page
// exactly when it is overdue on the record (lib/rules.ts).
export async function summarize(db: Db, caller: CallerScope, today = todayInOrg()): Promise<ComplianceSummary> {
  const participants = await participantService.listVisibleParticipants(db, caller);
  const ids = participants.map((p) => p.id);

  const [consents, pendingNotes, referrals] = await Promise.all([
    repository.generalConsents(db, ids),
    repository.notesAwaitingReview(db, ids),
    referralService.listAwaitingOutcome(db, ids),
  ]);

  // The latest in-date general consent per client. Expired ones are
  // ignored: a client whose only consent ran out has none.
  const consentUntil = new Map<string, string>();
  for (const c of consents) {
    if (c.expiresDate < today) continue;
    const held = consentUntil.get(c.participantId);
    if (!held || c.expiresDate > held) consentUntil.set(c.participantId, c.expiresDate);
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
    if (carePlan.completionOverdue) {
      findings.push({ issue: "care_plan_overdue", detail: `Due ${carePlan.completionDueDate}`, date: carePlan.completionDueDate });
    }
    if (carePlan.reviewOverdue) {
      findings.push({ issue: "care_plan_review_overdue", detail: `Due ${carePlan.reviewDueDate}`, date: carePlan.reviewDueDate });
    }
    if (carePlan.needsRevision) {
      findings.push({ issue: "care_plan_returned", detail: "Sent back for changes", date: null });
    }

    const until = consentUntil.get(p.id);
    if (!until) {
      findings.push({ issue: "consent_missing", detail: "No in-date general services consent", date: null });
    } else if (until <= warnUntil) {
      findings.push({ issue: "consent_expiring", detail: `Runs out ${until}`, date: until });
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
