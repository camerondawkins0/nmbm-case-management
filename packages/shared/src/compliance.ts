// The compliance page (contract scope: "quality assurance and compliance
// monitoring"). Every check here is one of NMBM's own rules that the app
// already enforces or shows somewhere else; this only collects them in
// one place, by case manager, for whoever reviews the work.

// A consent that runs out within this many days is listed before it does,
// so somebody can get it re-signed in time.
//
// Only consents on file are checked, each kind on its own: one that ran
// out with nothing newer of that kind, or one about to. A client with no
// consent of some kind isn't listed, because which forms every client
// must sign is still open (M15, DISCOVERY_FOLLOWUP.md). Cameron's call,
// December 2026: a flag on every client would teach staff to ignore it.
export const CONSENT_EXPIRY_WARNING_DAYS = 30;

// A note still waiting for sign-off this many days after it was written
// is listed as late.
export const NOTE_REVIEW_LATE_DAYS = 7;

export const COMPLIANCE_ISSUES = [
  "no_contact",
  "molina_letter_due",
  "outreach_missed",
  "care_plan_overdue",
  "care_plan_review_overdue",
  "care_plan_returned",
  "consent_expired",
  "consent_expiring",
  "note_review_late",
  "referral_no_outcome",
] as const;
export type ComplianceIssue = (typeof COMPLIANCE_ISSUES)[number];

export const COMPLIANCE_ISSUE_LABELS: Record<ComplianceIssue, string> = {
  no_contact: "Missed contact",
  molina_letter_due: "Molina letter not sent",
  // No first outreach by the 72-hour deadline, or a late one nobody has
  // explained (outreach.ts). Late with a reason is history, not work: it
  // stays in the monthly count.
  outreach_missed: "First outreach missed",
  care_plan_overdue: "Care plan past due",
  care_plan_review_overdue: "Care plan review overdue",
  care_plan_returned: "Care plan sent back",
  consent_expired: "Consent ran out",
  consent_expiring: "Consent running out",
  note_review_late: "Notes waiting for sign-off",
  referral_no_outcome: "Referral with no outcome",
};

export type ComplianceFinding = {
  issue: ComplianceIssue;
  // A short, plain line about this client: "3 missed in a row",
  // "due Dec 2", "2 notes, oldest 9 days".
  detail: string;
  // The date the finding is counted from or due on, when there is one,
  // so the page can sort oldest first.
  date: string | null;
};

export type ComplianceClient = {
  participantId: string;
  clientId: string | null;
  firstName: string;
  lastName: string;
  workerId: string | null;
  workerName: string | null;
  findings: ComplianceFinding[];
};

export type ComplianceCaseManager = {
  workerId: string | null;
  workerName: string | null;
  caseload: number;
  clientsWithFindings: number;
  counts: Record<ComplianceIssue, number>;
};

export type ComplianceSummary = {
  asOf: string;
  activeClients: number;
  clientsWithFindings: number;
  counts: Record<ComplianceIssue, number>;
  caseManagers: ComplianceCaseManager[];
  clients: ComplianceClient[];
};

export function emptyComplianceCounts(): Record<ComplianceIssue, number> {
  return Object.fromEntries(COMPLIANCE_ISSUES.map((i) => [i, 0])) as Record<ComplianceIssue, number>;
}

// Access review (contract: least privilege, access termination). An
// active account nobody has signed in to for this long is marked on the
// staff screen as one to ask about: somebody who left, or changed jobs,
// may still hold access nobody meant them to keep.
export const STALE_ACCOUNT_DAYS = 60;
