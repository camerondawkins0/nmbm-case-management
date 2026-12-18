import { useEffect, useMemo, useState } from "react";
import {
  COMPLIANCE_ISSUES,
  COMPLIANCE_ISSUE_LABELS,
  CONSENT_EXPIRY_WARNING_DAYS,
  NOTE_REVIEW_LATE_DAYS,
  type ComplianceIssue,
  type ComplianceSummary,
} from "@nmbm/shared";
import { api } from "../lib/api.js";
import { PageLoading } from "../components/page-loading.js";
import { ParticipantLink, Pill } from "../components/flags.js";
import { DateText } from "../components/dates.js";

// The deadlines that cost the most to miss come first, as on the home
// screen: a missed-contact run ends in disenrollment, a consent that ran
// out means nothing authorizes the work.
const ALERT: ComplianceIssue[] = ["no_contact", "molina_letter_due", "care_plan_overdue", "consent_expired"];

// Which tab of the record each finding is fixed on.
const TAB: Partial<Record<ComplianceIssue, string>> = {
  care_plan_overdue: "care-plan",
  care_plan_review_overdue: "care-plan",
  care_plan_returned: "care-plan",
  consent_expired: "forms",
  consent_expiring: "forms",
  referral_no_outcome: "referrals",
};

const ALL = "all";

// Contract scope: "quality assurance and compliance monitoring". One
// screen for whoever reviews the work: where each case manager's
// clients stand against NMBM's own deadlines, and which clients to look
// at. It changes nothing; every fix is made on the record.
export default function CompliancePage() {
  const [data, setData] = useState<ComplianceSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const [issue, setIssue] = useState<ComplianceIssue | typeof ALL>(ALL);
  const [worker, setWorker] = useState<string>(ALL);

  useEffect(() => {
    api<ComplianceSummary>("/api/compliance")
      .then(setData)
      .catch(() => setFailed(true));
  }, []);

  const clients = useMemo(() => {
    if (!data) return [];
    return data.clients.filter(
      (c) =>
        (worker === ALL || (c.workerId ?? "unassigned") === worker) &&
        (issue === ALL || c.findings.some((f) => f.issue === issue)),
    );
  }, [data, issue, worker]);

  if (failed) return <p className="nmbm-alert nmbm-alert--alert">The compliance page didn't load. Try again in a moment.</p>;
  if (!data) return <PageLoading />;

  return (
    <div>
      <h1 className="ds-display">Compliance</h1>
      <p className="mt-1 text-sm text-ds-muted">
        {data.clientsWithFindings === 0
          ? `All ${data.activeClients} active clients are up to date as of ${data.asOf}.`
          : `${data.clientsWithFindings} of ${data.activeClients} active clients need something, as of ${data.asOf}.`}
      </p>

      <div className="ds-stats mt-6">
        {COMPLIANCE_ISSUES.map((key) => {
          const n = data.counts[key];
          const tone = n === 0 ? "" : ALERT.includes(key) ? " ds-stat--alert" : " ds-stat--warn";
          return (
            <button
              key={key}
              type="button"
              aria-pressed={issue === key}
              onClick={() => setIssue(issue === key ? ALL : key)}
              className={`ds-stat text-left${tone}`}
            >
              <span className="ds-stat__label">{COMPLIANCE_ISSUE_LABELS[key]}</span>
              <span className="ds-stat__value">{n}</span>
              {issue === key && <span className="ds-stat__note">Showing these below</span>}
            </button>
          );
        })}
      </div>

      <h2 className="ds-section-heading mt-8">By case manager</h2>
      <div className="ds-panel mt-3">
        <div className="ds-panel__scroll">
          <table className="ds-table w-full min-w-[720px] text-sm">
            <thead>
              <tr>
                <th>Case manager</th>
                <th>Active clients</th>
                <th>Need something</th>
                <th>Missed contact</th>
                <th>Plans past due</th>
                <th>Reviews overdue</th>
                <th>Consents</th>
                <th>Notes late</th>
              </tr>
            </thead>
            <tbody>
              {data.caseManagers.map((m) => {
                const key = m.workerId ?? "unassigned";
                return (
                  <tr key={key}>
                    <td>
                      <button
                        type="button"
                        className="ds-person hover:underline"
                        aria-pressed={worker === key}
                        onClick={() => setWorker(worker === key ? ALL : key)}
                      >
                        {m.workerName ?? "No case manager"}
                      </button>
                    </td>
                    <td>{m.caseload}</td>
                    <td>{m.clientsWithFindings}</td>
                    <td>{m.counts.no_contact}</td>
                    <td>{m.counts.care_plan_overdue}</td>
                    <td>{m.counts.care_plan_review_overdue}</td>
                    <td>{m.counts.consent_expired + m.counts.consent_expiring}</td>
                    <td>{m.counts.note_review_late}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="mt-8 flex flex-wrap items-end justify-between gap-4">
        <h2 className="ds-section-heading">Clients to look at</h2>
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex flex-col gap-1 text-xs text-ds-secondary">
            Case manager
            <select className="nmbm-control" value={worker} onChange={(e) => setWorker(e.target.value)}>
              <option value={ALL}>Everyone</option>
              {data.caseManagers.map((m) => (
                <option key={m.workerId ?? "unassigned"} value={m.workerId ?? "unassigned"}>
                  {m.workerName ?? "No case manager"}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-ds-secondary">
            Finding
            <select className="nmbm-control" value={issue} onChange={(e) => setIssue(e.target.value as ComplianceIssue | typeof ALL)}>
              <option value={ALL}>Any</option>
              {COMPLIANCE_ISSUES.map((key) => (
                <option key={key} value={key}>
                  {COMPLIANCE_ISSUE_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {clients.length === 0 ? (
        <p className="mt-3 text-sm text-ds-muted">Nothing to look at here.</p>
      ) : (
        <div className="ds-panel mt-3">
          <div className="ds-panel__scroll">
            {/* One card per client on a phone: the findings are the column
                that matters, and a fixed width pushed them off the screen. */}
            <table className="ds-table ds-table--stack w-full text-sm">
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Case manager</th>
                  <th>What needs doing</th>
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => (
                  <tr key={c.participantId}>
                    <td>
                      <ParticipantLink
                        id={c.participantId}
                        firstName={c.firstName}
                        lastName={c.lastName}
                        tab={TAB[c.findings[0]!.issue]}
                      />
                      {c.clientId && <span className="ml-2 text-xs text-ds-muted">{c.clientId}</span>}
                    </td>
                    <td className="text-ds-secondary">{c.workerName ?? "No case manager"}</td>
                    <td>
                      <ul className="flex flex-col gap-1">
                        {c.findings
                          .filter((f) => issue === ALL || f.issue === issue)
                          .map((f) => (
                            <li key={f.issue} className="flex flex-wrap items-center gap-2">
                              <Pill tone={ALERT.includes(f.issue) ? "alert" : "warn"}>{COMPLIANCE_ISSUE_LABELS[f.issue]}</Pill>
                              <span className="text-ds-secondary">
                                {f.date && f.detail.endsWith(f.date) ? (
                                  <>
                                    {f.detail.slice(0, -f.date.length)}
                                    <DateText value={f.date} />
                                  </>
                                ) : (
                                  f.detail
                                )}
                              </span>
                            </li>
                          ))}
                      </ul>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <p className="mt-6 text-xs text-ds-muted">
        Active clients you can see. A consent is listed {CONSENT_EXPIRY_WARNING_DAYS} days before it runs out, and a note
        once it has waited {NOTE_REVIEW_LATE_DAYS} days for sign-off. Every fix is made on the client's record.
      </p>
    </div>
  );
}
