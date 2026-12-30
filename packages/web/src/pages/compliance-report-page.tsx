import { useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { filterReport, isGap, PARTICIPANT_LABEL_PLURAL, REPORT_AREA_LABELS, REPORT_QUESTIONS, tallyQuestion } from "@nmbm/shared";
import { useClientTab } from "../lib/tab-title.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { filterFrom, filterInWords, ResultPill, score, useComplianceReport, Why } from "../components/compliance-report.js";
import { COL, DataTable } from "../components/data-table.js";
import { DateText } from "../components/dates.js";
import { PageHeader } from "../components/page-header.js";
import { PageLoading } from "../components/page-loading.js";

const PrintButton = () => (
  <button type="button" onClick={() => window.print()} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
    Print or save as PDF
  </button>
);
const Failed = () => <p className="nmbm-alert nmbm-alert--alert">The report didn't load. Try again in a moment.</p>;

// The whole report on paper: every question in the audit's own order, for
// the clients the filters on the Compliance page left. It names nobody
// until somebody asks for the names, since a printout travels further than
// a screen does.
export function ComplianceReportPage() {
  const { data, failed } = useComplianceReport("/api/compliance/report");
  const [params] = useSearchParams();
  const [names, setNames] = useState(false);
  if (failed) return <Failed />;
  if (!data) return <PageLoading />;
  const filter = filterFrom(params);
  const clients = filterReport(data.clients, filter);
  const back = new URLSearchParams({ tab: "report", ...(filter as Record<string, string>) });
  return (
    <div>
      <div className="print:hidden">
        <Breadcrumbs trail={[{ label: "Compliance", to: `/compliance?${back}` }, { label: "Printable report" }]} />
      </div>
      <PageHeader
        title="Compliance report"
        intro={
          <>
            NMBM · as of <DateText value={data.asOf} /> · {clients.length} {clients.length === 1 ? "client" : "clients"}:{" "}
            {filterInWords(data.clients, filter)}
          </>
        }
        actions={
          <span className="print:hidden">
            <PrintButton />
          </span>
        }
      />
      <label className="ds-check mt-4 print:hidden">
        <input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} />
        Include client names and what each is missing
      </label>
      <div className="mt-4">
        <DataTable
          columns={[
            { label: "No.", width: "4rem" },
            { label: "Question" },
            { label: "Met", width: "5rem" },
            { label: "Partly met", width: "5.5rem" },
            { label: "Not met", width: "5rem" },
            { label: "N/A", width: "5rem" },
            { label: "Score", width: "5.5rem" },
          ]}
          stack={false}
        >
          {REPORT_QUESTIONS.map((q, i) => {
            const t = tallyQuestion(clients, q.no);
            const missing = names ? clients.filter((c) => isGap(c.checks[q.no]!.result)) : [];
            return [
              REPORT_QUESTIONS[i - 1]?.area !== q.area && (
                <tr key={q.area}>
                  <td colSpan={7} className="font-semibold text-ds-ink">
                    {REPORT_AREA_LABELS[q.area]}
                  </td>
                </tr>
              ),
              <tr key={q.no} className="break-inside-avoid">
                <td>{q.no}</td>
                <td>
                  <span className="font-medium text-ds-ink">{q.label}</span>
                  <span className="block text-xs text-ds-muted">{q.meets}</span>
                  {missing.length > 0 && (
                    <ul className="mt-1.5 flex flex-col gap-0.5 text-xs text-ds-secondary">
                      {missing.map((c) => (
                        <li key={c.participantId}>
                          {c.firstName} {c.lastName} ({c.clientId}): <Why text={c.checks[q.no]!.why} />
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                {clients.length > 0 && t.not_checked === clients.length ? (
                  <td colSpan={5} className="text-ds-muted">
                    Not checked yet
                  </td>
                ) : (
                  <>
                    <td>{t.met}</td>
                    <td>{q.partial ? t.partly : "—"}</td>
                    <td>{t.not_met}</td>
                    <td>{t.na}</td>
                    <td className="font-medium text-ds-ink">{score(t)}</td>
                  </>
                )}
              </tr>,
            ];
          })}
        </DataTable>
      </div>
      <Method />
    </div>
  );
}

// One client's results, all 37 in order.
export function ClientComplianceReportPage() {
  const { id } = useParams<{ id: string }>();
  const { data, failed } = useComplianceReport(`/api/participants/${id}/compliance`);
  const client = data?.clients[0];
  useClientTab(client?.clientId, "Compliance report");
  if (failed) return <Failed />;
  if (!data) return <PageLoading />;
  const name = client ? `${client.firstName} ${client.lastName}` : "Record";
  return (
    <div>
      <div className="print:hidden">
        <Breadcrumbs
          trail={[{ label: PARTICIPANT_LABEL_PLURAL, to: "/participants" }, { label: name, to: `/participants/${id}?tab=compliance` }, { label: "Compliance report" }]}
        />
      </div>
      <PageHeader
        title="Compliance report"
        intro={
          client ? (
            <>
              {name} · <span className="font-mono">{client.clientId}</span> · as of <DateText value={data.asOf} />
              {client.workerName && ` · ${client.workerName}`}
            </>
          ) : (
            "Only an open case is checked."
          )
        }
        actions={
          <span className="print:hidden">
            <PrintButton />
          </span>
        }
      />
      {client && (
        <div className="mt-6">
          <DataTable
            columns={[
              { label: "No.", width: "4rem" },
              { label: "Question" },
              { label: "Result", width: COL.short },
              { label: "Why", width: COL.dateRange },
            ]}
            stack={false}
          >
            {REPORT_QUESTIONS.map((q) => (
              <tr key={q.no} className="break-inside-avoid">
                <td>{q.no}</td>
                <td>
                  <span className="font-medium text-ds-ink">{q.label}</span>
                  <span className="block text-xs text-ds-muted">{q.meets}</span>
                </td>
                <td>
                  <ResultPill result={client.checks[q.no]!.result} />
                </td>
                <td className="text-ds-secondary">
                  <Why text={client.checks[q.no]!.why} />
                </td>
              </tr>
            ))}
          </DataTable>
        </div>
      )}
      <Method />
    </div>
  );
}

const Method = () => (
  <p className="mt-6 text-xs text-ds-muted">
    Worked out from what's on the record. A score is 2 points for met, 1 for partly met and none for not met; what doesn't apply, isn't due yet
    or isn't checked is left out.
  </p>
);
