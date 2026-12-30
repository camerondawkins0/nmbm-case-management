import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { OUTREACH_HOURS, type OutreachCompliance } from "@nmbm/shared";
import { api } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import type { Me } from "../lib/types.js";
import { COL, DataTable } from "./data-table.js";
import { Timestamp } from "./dates.js";
import { ParticipantLink, Pill } from "./flags.js";
import { PriorityPill } from "./first-outreach.js";
import { useShowMore } from "./show-more.js";

// "2027-01" as "January 2027". Read as UTC because a month has no zone.
const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });

// How NMBM is doing on the plans' 72 hours: the count for each month, which
// is what an auditor asks for, and every referral behind a miss.
export function OutreachComplianceTab({ me }: { me: Me }) {
  const [data, setData] = useState<OutreachCompliance | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<OutreachCompliance>("/api/compliance/outreach")
      .then(setData)
      .catch(() => setFailed(true));
  }, []);
  const problems = useShowMore(data?.problems ?? [], 25);

  if (failed) return <p className="nmbm-alert nmbm-alert--alert mt-4">This didn't load. Try again in a moment.</p>;
  if (!data) return <p className="mt-4 text-sm text-ds-muted">Loading…</p>;
  if (data.months.length === 0) {
    return (
      <p className="mt-4 text-sm text-ds-muted">
        No health plan referrals to check yet. A referral is checked once it's recorded with the time it came in.
      </p>
    );
  }
  const queue = can(me, "incoming_referrals.manage");

  return (
    <>
      <h2 className="ds-section-heading mt-6">Referrals by Month</h2>
      <p className="mt-1 text-sm text-ds-muted">
        Health plan referrals, by the month they came in. A first attempt is due within {OUTREACH_HOURS} hours, or for an
        urgent one by the end of the second business day if
        that's sooner.
      </p>
      <div className="mt-3">
        <DataTable
          columns={[
            { label: "Month", width: COL.dateRange },
            { label: "Referrals", width: COL.number },
            { label: "On time", width: COL.number },
            { label: "Late", width: COL.number },
            { label: "No attempt", width: COL.number },
            { label: "Not due yet", width: COL.number },
            { label: "Percent on time", width: COL.short },
          ]}
          stack={false}
        >
          {data.months.map((m) => (
            <tr key={m.month}>
              <td className="font-medium text-ds-ink">{monthName(m.month)}</td>
              <td>{m.referrals}</td>
              <td>{m.onTime}</td>
              <td>{m.late}</td>
              <td>{m.missed}</td>
              <td>{m.due}</td>
              <td>{m.percentOnTime === null ? "None due yet" : `${m.percentOnTime}%`}</td>
            </tr>
          ))}
        </DataTable>
      </div>
      {data.months.some((m) => m.endedFirst > 0) && (
        <p className="mt-2 text-xs text-ds-muted">
          Referrals closed before outreach was due, with no attempt, count under Referrals only.
        </p>
      )}

      <h2 className="ds-section-heading mt-8">Late or Missed Outreach</h2>
      {data.problems.length === 0 ? (
        <p className="mt-2 text-sm text-ds-muted">None in these months.</p>
      ) : (
        <div className="mt-3">
          <DataTable
            columns={[
              { label: "Person", width: COL.person },
              { label: "Received", width: COL.dateTime },
              { label: "Due by", width: COL.dateTime },
              { label: "First attempt", width: COL.dateTime },
              { label: "Why" },
            ]}
          >
            {problems.shown.map((p) => (
              <tr key={p.referralId}>
                <td>
                  {p.firstName === null ? (
                    <span className="text-ds-muted">Not a client yet</span>
                  ) : queue ? (
                    <Link to={`/referrals-in/${p.referralId}`} className="ds-person hover:underline">
                      {p.firstName} {p.lastName}
                    </Link>
                  ) : (
                    <ParticipantLink id={p.participantId!} firstName={p.firstName} lastName={p.lastName ?? ""} tab="referrals" />
                  )}
                  {p.clientId && <span className="ds-num block text-xs text-ds-muted">{p.clientId}</span>}
                  {p.workerName && <span className="block text-xs text-ds-muted">Case manager: {p.workerName}</span>}
                  <span className="mt-1 block empty:hidden">
                    <PriorityPill priority={p.priority} />
                  </span>
                </td>
                <td>
                  <Timestamp at={p.receivedAt} withTime />
                </td>
                <td>
                  <Timestamp at={p.dueAt} withTime />
                </td>
                <td>{p.firstAt ? <Timestamp at={p.firstAt} withTime /> : <Pill tone="alert">None yet</Pill>}</td>
                <td className="text-ds-secondary">{p.lateReason ?? "No reason given"}</td>
              </tr>
            ))}
          </DataTable>
          {problems.toggle}
        </div>
      )}
    </>
  );
}
