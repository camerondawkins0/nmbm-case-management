import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  CHECK_RESULT_LABELS,
  complianceFilterSchema,
  filterReport,
  gapsInArea,
  isGap,
  REPORT_AREA_LABELS,
  REPORT_AREAS,
  REPORT_QUESTIONS,
  REPORT_TOPIC_INFO,
  tallyArea,
  tallyQuestion,
  type CheckResult,
  type ComplianceFilter,
  type ComplianceReport,
  type ReportArea,
  type ReportClient,
  type ReportQuestion,
  type ReportTally,
  type ReportTopic,
} from "@nmbm/shared";
import { api, ApiError, apiFile } from "../lib/api.js";
import { PAYER_OPTIONS, sectionTitle } from "../lib/labels.js";
import { can } from "../lib/use-me.js";
import type { Me } from "../lib/types.js";
import { COL, DataTable } from "./data-table.js";
import { DateText } from "./dates.js";
import { ParticipantLink, Pill } from "./flags.js";
import { useShowMore } from "./show-more.js";

// The compliance report (packages/shared/src/compliance-report.ts). There
// are 37 questions and every client has a result for each, so nothing here
// lists it all: eight areas, then an area's questions with gaps, then the
// clients behind one question, each a press away and each in the address,
// so Back steps out again and a link opens the same place. The printable
// page is where all 37 are laid out in order.

const TONE: Record<CheckResult, "ok" | "warn" | "alert" | "muted"> = {
  met: "ok",
  partly: "warn",
  not_met: "alert",
  na: "muted",
  not_checked: "muted",
};
export const ResultPill = ({ result }: { result: CheckResult }) => <Pill tone={TONE[result]}>{CHECK_RESULT_LABELS[result]}</Pill>;

export const score = (t: ReportTally) => (t.percent === null ? "—" : `${t.percent}%`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A reason, with its dates set the way every date is. */
export function Why({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <>
      {text.split(/(\d{4}-\d{2}-\d{2})/).map((part, i) => (i % 2 === 1 ? <DateText key={i} value={part} /> : part))}
    </>
  );
}

export function useComplianceReport(url: string) {
  const [data, setData] = useState<ComplianceReport | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<ComplianceReport>(url)
      .then(setData)
      .catch(() => setFailed(true));
  }, [url]);
  return { data, failed };
}

/** The filters in the address, dropping any that don't read as one. */
export function filterFrom(params: URLSearchParams): ComplianceFilter {
  const filter: Record<string, string> = {};
  for (const [key, schema] of Object.entries(complianceFilterSchema.shape)) {
    const value = params.get(key);
    if (value && schema.safeParse(value).success) filter[key] = value;
  }
  return filter as ComplianceFilter;
}

/** What the filters leave, in words, for the head of a printout. */
export function filterInWords(all: ReportClient[], f: ComplianceFilter): string {
  const parts = [
    f.worker && (f.worker === "unassigned" ? "no case manager" : (all.find((c) => c.workerId === f.worker)?.workerName ?? "one case manager")),
    f.payer && PAYER_OPTIONS.find((o) => o.value === f.payer)?.label,
    f.tag && (all.flatMap((c) => c.tags).find((t) => t.id === f.tag)?.label ?? "one tag"),
    f.ecm && "ECM clients only",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "every active client";
}

// Whoever set the forms up is the only one who can choose them, so anyone
// else is told who to ask.
function NotSetUp({ topics, me }: { topics: ReportTopic[]; me: Me }) {
  if (topics.length === 0) return null;
  return (
    <div className="nmbm-alert nmbm-alert--info mt-6" role="note">
      <p>
        <strong>{plural(topics.length, "part")} of the report {topics.length === 1 ? "isn't" : "aren't"} set up:</strong>{" "}
        {topics.map((t) => REPORT_TOPIC_INFO[t].label).join(", ")}. Until somebody chooses which of NMBM's forms answers each, its questions
        aren't checked.{" "}
        {can(me, "admin.settings.manage") ? (
          <Link to="/admin/settings?tab=compliance" className="ds-link">
            Choose them in Settings
          </Link>
        ) : (
          "An administrator chooses them in Settings."
        )}
      </p>
    </div>
  );
}

export function ComplianceReportTab({ me }: { me: Me }) {
  const { data, failed } = useComplianceReport("/api/compliance/report");
  const [params, setParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (failed) return <p className="nmbm-alert nmbm-alert--alert mt-4">The report didn't load. Try again in a moment.</p>;
  if (!data) return <p className="mt-4 text-sm text-ds-muted">Checking every record…</p>;

  const filter = filterFrom(params);
  const clients = filterReport(data.clients, filter);
  const question = REPORT_QUESTIONS.find((q) => String(q.no) === params.get("q")) ?? null;
  const area = question?.area ?? REPORT_AREAS.find((a) => a === params.get("area")) ?? null;

  // Going in or out of the report is a step Back undoes; a filter isn't.
  function open(next: { area?: ReportArea; q?: number }) {
    const p = new URLSearchParams(params);
    p.delete("area");
    p.delete("q");
    if (next.area) p.set("area", next.area);
    if (next.q) p.set("q", String(next.q));
    setParams(p);
  }
  function choose(key: keyof ComplianceFilter, value: string) {
    const p = new URLSearchParams(params);
    if (value) p.set(key, value);
    else p.delete(key);
    setParams(p, { replace: true });
  }
  async function download() {
    setBusy(true);
    setError(null);
    try {
      const { blob } = await apiFile("/api/compliance/report/export", { method: "POST", body: JSON.stringify(filter) });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `compliance-report-${data!.asOf}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not download");
    } finally {
      setBusy(false);
    }
  }

  const workers = [...new Map(data.clients.map((c) => [c.workerId ?? "unassigned", c.workerName ?? "No case manager"]))].sort((a, b) =>
    a[1].localeCompare(b[1]),
  );
  const tags = [...new Map(data.clients.flatMap((c) => c.tags).map((t) => [t.id, t.label]))].sort((a, b) => a[1].localeCompare(b[1]));
  const printable = new URLSearchParams(filter as Record<string, string>).toString();

  return (
    <>
      <NotSetUp topics={data.notSetUp} me={me} />
      <div className="mt-6 flex flex-wrap items-end gap-x-5 gap-y-3">
        <label className="ds-field">
          Case manager
          <select className="nmbm-control" value={filter.worker ?? ""} onChange={(e) => choose("worker", e.target.value)}>
            <option value="">Everyone</option>
            {workers.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="ds-field">
          Health plan
          <select className="nmbm-control" value={filter.payer ?? ""} onChange={(e) => choose("payer", e.target.value)}>
            <option value="">Any</option>
            {PAYER_OPTIONS.filter((o) => data.clients.some((c) => c.payer === o.value)).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {tags.length > 0 && (
          <label className="ds-field">
            Client tag
            <select className="nmbm-control" value={filter.tag ?? ""} onChange={(e) => choose("tag", e.target.value)}>
              <option value="">Any</option>
              {tags.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="ds-check mb-2">
          <input type="checkbox" checked={!!filter.ecm} onChange={(e) => choose("ecm", e.target.checked ? "only" : "")} />
          ECM clients only
        </label>
        <span className="ml-auto flex flex-wrap gap-2">
          <Link to={`/compliance/report${printable ? `?${printable}` : ""}`} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
            Printable report
          </Link>
          {can(me, "reports.export") && (
            <button type="button" disabled={busy} onClick={() => void download()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              {busy ? "Preparing…" : "Download spreadsheet"}
            </button>
          )}
        </span>
      </div>
      {error && <p className="nmbm-alert nmbm-alert--alert mt-4">{error}</p>}

      {clients.length === 0 ? (
        <p className="mt-6 text-sm text-ds-muted">No active clients match these filters.</p>
      ) : question ? (
        <QuestionClients key={question.no} question={question} clients={clients} onBack={() => open({ area: question.area })} />
      ) : area ? (
        <AreaQuestions area={area} clients={clients} onBack={() => open({})} onOpen={(q) => open({ q })} />
      ) : (
        <Areas clients={clients} onOpen={(a) => open({ area: a })} />
      )}

      <p className="mt-6 text-xs text-ds-muted">
        Worked out from the records as of <DateText value={data.asOf} />, for the active clients you can see. A score is 2 points for met, 1 for
        partly met and none for not met; what doesn't apply, isn't due yet or isn't checked is left out. Every fix is made on the client's
        record.
      </p>
    </>
  );
}

const Back = ({ onClick, children }: { onClick: () => void; children: React.ReactNode }) => (
  <button type="button" className="ds-text-btn mt-6" onClick={onClick}>
    ← {children}
  </button>
);

function Areas({ clients, onOpen }: { clients: ReportClient[]; onOpen: (area: ReportArea) => void }) {
  return (
    <>
      <h2 className="ds-section-heading mt-6">Audit Areas</h2>
      <p className="mt-1 text-sm text-ds-muted">{plural(clients.length, "client")}. Open an area to see what's missing.</p>
      <div className="mt-3">
        <DataTable
          columns={[
            { label: "Area" },
            { label: "Score", width: COL.number },
            { label: "Questions with gaps", width: COL.status },
            { label: "Clients with gaps", width: COL.status },
          ]}
          stack={false}
        >
          {REPORT_AREAS.map((area) => {
            const t = tallyArea(clients, area);
            const all = REPORT_QUESTIONS.filter((q) => q.area === area);
            const gaps = gapsInArea(clients, area).length;
            const people = clients.filter((c) => all.some((q) => isGap(c.checks[q.no]!.result))).length;
            return (
              <tr key={area}>
                <td>
                  <button type="button" className="ds-person text-left hover:underline" onClick={() => onOpen(area)}>
                    {REPORT_AREA_LABELS[area]}
                  </button>
                </td>
                {all.every((q) => q.notChecked) ? (
                  <td colSpan={3} className="text-ds-muted">
                    Not checked yet
                  </td>
                ) : (
                  <>
                    <td className="font-medium text-ds-ink">{score(t)}</td>
                    <td>{gaps === 0 ? <Pill tone="ok">None</Pill> : `${gaps} of ${all.length}`}</td>
                    <td>{people === 0 ? "None" : `${people} of ${clients.length}`}</td>
                  </>
                )}
              </tr>
            );
          })}
        </DataTable>
      </div>
    </>
  );
}

function AreaQuestions({
  area,
  clients,
  onBack,
  onOpen,
}: {
  area: ReportArea;
  clients: ReportClient[];
  onBack: () => void;
  onOpen: (no: number) => void;
}) {
  const gaps = gapsInArea(clients, area);
  const rest = REPORT_QUESTIONS.filter((q) => q.area === area && !gaps.some((g) => g.question.no === q.no)).map((question) => ({
    question,
    tally: tallyQuestion(clients, question.no),
  }));
  const unchecked = rest.filter((r) => r.tally.not_checked === clients.length);
  const fine = rest.filter((r) => r.tally.not_checked < clients.length);
  return (
    <>
      <Back onClick={onBack}>All areas</Back>
      <h2 className="ds-section-heading mt-3">{sectionTitle(REPORT_AREA_LABELS[area])}</h2>
      {gaps.length === 0 ? (
        <p className="mt-2 text-sm text-ds-muted">{fine.length > 0 ? "Nothing missing in this area." : "None of this area is checked yet."}</p>
      ) : (
        <div className="mt-3">
          <DataTable
            columns={[
              { label: "Question" },
              { label: "Score", width: COL.number },
              { label: "Not met", width: COL.number },
              { label: "Partly met", width: COL.number },
              { label: "Met", width: COL.number },
              { label: "Doesn't apply", width: COL.short },
            ]}
            stack={false}
          >
            {gaps.map(({ question, tally }) => (
              <tr key={question.no}>
                <td>
                  <button type="button" className="ds-person text-left hover:underline" onClick={() => onOpen(question.no)}>
                    {question.label}
                  </button>
                </td>
                <td className="font-medium text-ds-ink">{score(tally)}</td>
                <td>{tally.not_met}</td>
                <td>{question.partial ? tally.partly : "—"}</td>
                <td>{tally.met}</td>
                <td>{tally.na}</td>
              </tr>
            ))}
          </DataTable>
        </div>
      )}
      <Folded title={`Nothing Missing (${fine.length})`} show={fine.length > 0}>
        {fine.map(({ question, tally }) => (
          <li key={question.no}>
            {question.label}
            <span className="text-ds-muted">
              {" "}
              · {tally.met > 0 ? `met by ${tally.met}` : "applies to nobody yet"}
              {tally.met > 0 && tally.na > 0 && `, doesn't apply to ${tally.na}`}
            </span>
          </li>
        ))}
      </Folded>
      <Folded title={`Not Checked Yet (${unchecked.length})`} show={unchecked.length > 0}>
        {unchecked.map(({ question }) => (
          <li key={question.no}>
            {question.label}
            <span className="text-ds-muted"> · {clients[0]!.checks[question.no]!.why}</span>
          </li>
        ))}
      </Folded>
    </>
  );
}

function Folded({ title, show, children }: { title: string; show: boolean; children: React.ReactNode }) {
  if (!show) return null;
  return (
    <details className="nmbm-card nmbm-card--dense mt-4">
      <summary className="ds-section-heading cursor-pointer">{title}</summary>
      <ul className="mt-3 flex flex-col gap-1.5 text-sm text-ds-ink">{children}</ul>
    </details>
  );
}

function QuestionClients({ question, clients, onBack }: { question: ReportQuestion; clients: ReportClient[]; onBack: () => void }) {
  const tally = tallyQuestion(clients, question.no);
  // Not met before partly met, then by case manager's own list order.
  const missing = clients
    .filter((c) => isGap(c.checks[question.no]!.result))
    .sort(
      (a, b) =>
        a.checks[question.no]!.result.localeCompare(b.checks[question.no]!.result) ||
        a.lastName.localeCompare(b.lastName) ||
        a.firstName.localeCompare(b.firstName),
    );
  const list = useShowMore(missing, 25);
  return (
    <>
      <Back onClick={onBack}>{REPORT_AREA_LABELS[question.area]}</Back>
      <h2 className="ds-section-heading mt-3">{sectionTitle(question.label)}</h2>
      <p className="mt-1 text-sm text-ds-muted">
        Question {question.no}. {question.meets}
      </p>
      <p className="mt-2 text-sm text-ds-ink">
        {[
          tally.not_met > 0 && `${tally.not_met} not met`,
          tally.partly > 0 && `${tally.partly} partly met`,
          `${tally.met} met`,
          tally.na > 0 && `doesn't apply to ${tally.na}`,
          tally.not_checked > 0 && `${tally.not_checked} not checked`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {missing.length === 0 ? (
        <p className="mt-3 text-sm text-ds-muted">Nobody is missing this.</p>
      ) : (
        <div className="mt-3">
          <DataTable
            columns={[
              { label: "Client", width: COL.person },
              { label: "ID", width: COL.id },
              { label: "Case manager", width: COL.staff },
              { label: "Result", width: COL.short },
              { label: "What's missing" },
            ]}
          >
            {list.shown.map((c) => (
              <tr key={c.participantId}>
                <td>
                  <ParticipantLink id={c.participantId} firstName={c.firstName} lastName={c.lastName} tab={c.checks[question.no]!.fix ?? question.fix} />
                </td>
                <td className="ds-num text-ds-secondary">{c.clientId}</td>
                <td className="text-ds-secondary">{c.workerName ?? "No case manager"}</td>
                <td>
                  <ResultPill result={c.checks[question.no]!.result} />
                </td>
                <td className="text-ds-secondary">
                  <Why text={c.checks[question.no]!.why} />
                </td>
              </tr>
            ))}
          </DataTable>
          {list.toggle}
        </div>
      )}
    </>
  );
}

const FIX_LABELS: Record<ReportQuestion["fix"], string> = {
  overview: "Overview",
  "care-plan": "Care plan",
  forms: "Forms & documents",
  referrals: "Referrals & programs",
  case: "Case",
};

// The same report for one client, on their record: what's missing, by area,
// each with the tab it's fixed on. The rest is folded away.
export function ClientCompliance({ participantId, me, onTab }: { participantId: string; me: Me; onTab: (tab: string) => void }) {
  const { data, failed } = useComplianceReport(`/api/participants/${participantId}/compliance`);
  if (failed) return <p className="nmbm-alert nmbm-alert--alert mt-4">This didn't load. Try again in a moment.</p>;
  if (!data) return <p className="mt-4 text-sm text-ds-muted">Checking the record…</p>;
  const client = data.clients[0];
  if (!client) return <p className="mt-4 text-sm text-ds-muted">Only an open case is checked.</p>;
  const having = (results: CheckResult[]) => REPORT_QUESTIONS.filter((q) => results.includes(client.checks[q.no]!.result));
  const gaps = having(["not_met", "partly"]);
  const met = having(["met"]);
  const na = having(["na"]);
  const unchecked = having(["not_checked"]);
  return (
    <>
      <div className="mt-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="ds-section-heading">Compliance Gaps</h2>
          <p className="mt-1 text-sm text-ds-muted">
            {gaps.length === 0
              ? "Nothing is missing from what a health plan's audit checks."
              : `${gaps.length} of the ${gaps.length + met.length} audit questions that apply need something.`}
          </p>
        </div>
        <Link to={`/participants/${participantId}/compliance`} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
          Printable report
        </Link>
      </div>
      {gaps.length > 0 && (
        <div className="mt-3">
          <DataTable
            columns={[
              { label: "Area", width: COL.status },
              { label: "Question", width: COL.dateRange },
              { label: "Result", width: COL.short },
              { label: "What's missing" },
              { label: "Fix it on", width: COL.person },
            ]}
          >
            {gaps.map((q, i) => (
              <tr key={q.no}>
                {/* Said once per area; the rows under it are the same one. */}
                <td className="text-ds-secondary">
                  {gaps[i - 1]?.area === q.area ? <span className="nmbm-sr">{REPORT_AREA_LABELS[q.area]}</span> : REPORT_AREA_LABELS[q.area]}
                </td>
                <td className="font-medium text-ds-ink">{q.label}</td>
                <td>
                  <ResultPill result={client.checks[q.no]!.result} />
                </td>
                <td className="text-ds-secondary">
                  <Why text={client.checks[q.no]!.why} />
                </td>
                <td>
                  <button type="button" className="ds-text-btn" onClick={() => onTab(client.checks[q.no]!.fix ?? q.fix)}>
                    {FIX_LABELS[client.checks[q.no]!.fix ?? q.fix]}
                  </button>
                </td>
              </tr>
            ))}
          </DataTable>
        </div>
      )}
      <Folded title={`Met (${met.length})`} show={met.length > 0}>
        {met.map((q) => (
          <li key={q.no}>{q.label}</li>
        ))}
      </Folded>
      <Folded title={`Doesn't Apply or Not Due Yet (${na.length})`} show={na.length > 0}>
        {na.map((q) => (
          <li key={q.no}>
            {q.label}
            <span className="text-ds-muted">
              {" "}
              · <Why text={client.checks[q.no]!.why} />
            </span>
          </li>
        ))}
      </Folded>
      <Folded title={`Not Checked Yet (${unchecked.length})`} show={unchecked.length > 0}>
        {unchecked.map((q) => (
          <li key={q.no}>
            {q.label}
            <span className="text-ds-muted"> · {client.checks[q.no]!.why}</span>
          </li>
        ))}
      </Folded>
      {data.notSetUp.length > 0 && can(me, "admin.settings.manage") && (
        <p className="mt-3 text-sm">
          <Link to="/admin/settings?tab=compliance" className="ds-link">
            Choose which forms answer these, in Settings
          </Link>
        </p>
      )}
    </>
  );
}
