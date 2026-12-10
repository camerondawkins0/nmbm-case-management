import { PageLoading } from "../components/page-loading.js";
import { SlidingIndicator } from "../components/sliding-indicator.js";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { api } from "../lib/api.js";
import type { ClosedParticipantRow, ParticipantRow } from "../lib/types.js";
import { PARTICIPANT_LABEL_PLURAL } from "@nmbm/shared";
import { ParticipantLink } from "../components/flags.js";
import { StatusSummary } from "../components/status-summary.js";
import { CLOSURE_REASON_LABELS, PAYER_LABELS } from "../lib/labels.js";
import { ClientIds, parseSearch, SearchResults, useParticipantSearch } from "../components/participant-search.js";
import { DateText } from "../components/dates.js";
import { TagChips } from "../components/client-tags.js";
import type { TagChip } from "../lib/types.js";

// The tags on these rows, once each, in the order they first appear (which
// is the administrator's order, as the server sends each row's chips).
function tagsIn(rows: { tags: TagChip[] }[]) {
  const seen = new Map<string, string>();
  for (const r of rows) for (const t of r.tags) if (!seen.has(t.id)) seen.set(t.id, t.label);
  return [...seen].map(([id, label]) => ({ id, label }));
}

type View = "active" | "closed";

// U5: the active list is already only the caller's own caseload — the
// server decides that, so there's no "show everyone" toggle to get
// wrong. R10: it is also only people with an open episode. Closed
// records are a separate tab, and the server decides which: all of
// them for intake and supervisors, or a front-line worker's own former
// clients for a limited time.
export default function ParticipantsPage({
  meId,
  canAdmit,
  seesAllClosed,
}: {
  meId: string;
  canAdmit: boolean;
  seesAllClosed: boolean;
}) {
  const location = useLocation();
  // Set by the record page after an episode closes and the record has
  // left the caller's caseload — otherwise they'd land here wondering
  // where the person went.
  const notice = (location.state as { notice?: string } | null)?.notice ?? null;
  const [view, setView] = useState<View>("active");
  const [rows, setRows] = useState<ParticipantRow[] | null>(null);
  const [closed, setClosed] = useState<ClosedParticipantRow[] | null>(null);
  const [onlyAttention, setOnlyAttention] = useState(false);
  // In the address, so "everyone under this contract" can be bookmarked
  // or sent to a colleague.
  const [params, setParams] = useSearchParams();
  const tagFilter = params.get("tag") ?? "";
  function chooseTag(id: string) {
    const p = new URLSearchParams(params);
    if (id) p.set("tag", id);
    else p.delete("tag");
    setParams(p, { replace: true });
  }
  const [searchText, setSearchText] = useState("");
  const searchQuery = parseSearch(searchText);
  const searchResults = useParticipantSearch(searchQuery);

  useEffect(() => {
    api<ParticipantRow[]>("/api/participants").then(setRows).catch(() => setRows([]));
  }, []);

  useEffect(() => {
    if (view !== "closed" || closed) return;
    api<ClosedParticipantRow[]>("/api/participants?status=closed")
      .then(setClosed)
      .catch(() => setClosed([]));
  }, [view, closed]);

  if (!rows) return <PageLoading />;

  const byTag = <T extends { tags: TagChip[] }>(list: T[]) => (tagFilter ? list.filter((r) => r.tags.some((t) => t.id === tagFilter)) : list);
  const visible = byTag(onlyAttention ? rows.filter((r) => r.needsAttention) : rows);
  // Offered from the tags on the clients in this view: a list of tags with
  // nobody under them would only lead to empty tables.
  const tagOptions = tagsIn(view === "active" ? rows : (closed ?? []));
  const tagName = tagOptions.find((t) => t.id === tagFilter)?.label;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="ds-display">{PARTICIPANT_LABEL_PLURAL}</h1>
        <div className="flex flex-wrap items-center gap-4">
          {canAdmit && (
            <Link
              to="/participants/new"
              className="nmbm-btn nmbm-btn--primary nmbm-btn--md"
            >
              New intake
            </Link>
          )}
        </div>
      </div>

      {notice && (
        <p className="nmbm-alert nmbm-alert--ok mt-4">
          {notice}
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
      <input
        type="search"
        value={searchText}
        onChange={(e) => setSearchText(e.target.value)}
        placeholder="Find by name, client ID, external ID or birth date"
        aria-label="Find a client by name, client ID, external ID or date of birth"
        className="nmbm-control w-full max-w-md"
      />
      {/* The filter sits with the search it narrows, not beside New intake. */}
      {view === "active" && !searchQuery && (
        <label className="ds-check">
          <input type="checkbox" checked={onlyAttention} onChange={(e) => setOnlyAttention(e.target.checked)} />
          Needs attention only
        </label>
      )}
      {!searchQuery && (tagOptions.length > 0 || tagFilter) && (
        <label className="flex items-center gap-2 text-sm">
          Tag
          <select value={tagFilter} onChange={(e) => chooseTag(e.target.value)} className="nmbm-control w-auto" aria-label="Show only clients with this tag">
            <option value="">Any tag</option>
            {tagFilter && !tagName && <option value={tagFilter}>A tag nobody here has</option>}
            {tagOptions.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
      )}
      </div>

      {searchQuery ? (
        <div className="mt-4">
          {searchResults ? <SearchResults results={searchResults} /> : <p className="text-sm text-ds-muted">Searching…</p>}
        </div>
      ) : (
      <>
      <div role="tablist" className="ds-tabs mt-6">
        {(["active", "closed"] as View[]).map((v) => (
          <button
            key={v}
            role="tab"
            aria-selected={view === v}
            onClick={() => setView(v)}
            className="ds-tab"
          >
            {v === "active" ? `Active (${rows.length})` : seesAllClosed ? "Closed" : "Recently closed"}
          </button>
        ))}
        <SlidingIndicator selector='[aria-selected="true"]' axis="x" className="ds-tabs__indicator" />
      </div>

      {view === "active" ? (
        <div className="ds-panel mt-4"><div className="ds-panel__scroll">
          <table className="ds-table min-w-[720px]">
            <thead>
              <tr>
                <th>Name</th>
                <th>ID</th>
                <th>Plan</th>
                <th>Enrolled</th>
                <th>Tags</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.id}>
                  <td>
                    <ParticipantLink id={row.id} firstName={row.firstName} lastName={row.lastName} />
                    {/* On this list because they share it, not hold it. */}
                    {row.secondaryWorkerId === meId && (
                      <span
                        className="nmbm-pill nmbm-pill--muted ml-2"
                        title={row.workerName ? `${row.workerName} is the case manager` : undefined}
                      >
                        Secondary
                      </span>
                    )}
                  </td>
                  <td><ClientIds clientId={row.clientId} externalId={row.externalId} /></td>
                  <td className="text-ds-secondary">
                    {row.payer ? (PAYER_LABELS[row.payer] ?? row.payer) : "—"}
                  </td>
                  <td className="text-ds-secondary">{row.startDate ? <DateText value={row.startDate} /> : "—"}</td>
                  <td>{row.tags.length > 0 ? <TagChips tags={row.tags} /> : <span className="text-ds-muted">—</span>}</td>
                  <td>
                    <StatusSummary noContact={row.flags.noContact} carePlan={row.flags.carePlan} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {visible.length === 0 && (
            <p className="ds-panel__empty">{tagName ? `Nobody on this list is tagged ${tagName} right now.` : "Nothing to show."}</p>
          )}
        </div>
      ) : (
        <ClosedTable rows={closed && byTag(closed)} seesAll={seesAllClosed} />
      )}
      </>
      )}
    </div>
  );
}

function ClosedTable({ rows, seesAll }: { rows: ClosedParticipantRow[] | null; seesAll: boolean }) {
  if (!rows) return <p className="mt-4 text-sm text-ds-muted">Loading…</p>;
  return (
    <div className="mt-4">
      <p className="mb-3 text-sm text-ds-muted">
        {seesAll
          ? `Former ${PARTICIPANT_LABEL_PLURAL.toLowerCase()}, most recently closed first. Nothing here counts toward anyone's caseload; open a record to see its history or readmit.`
          : `${PARTICIPANT_LABEL_PLURAL} whose case closed while you were their worker. You can still open their records, read-only, until the date shown.`}
      </p>
      <div className="ds-panel"><div className="ds-panel__scroll">
      <table className="ds-table min-w-[720px]">
        <thead>
          <tr>
            <th>Name</th>
            <th>ID</th>
            <th>Born</th>
            <th>Enrolled</th>
            <th>Closed</th>
            <th>Reason</th>
            <th>Tags</th>
            {!seesAll && <th>Visible until</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <ParticipantLink id={row.id} firstName={row.firstName} lastName={row.lastName} />
              </td>
              <td><ClientIds clientId={row.clientId} externalId={row.externalId} /></td>
              <td className="text-ds-secondary"><DateText value={row.dateOfBirth} /></td>
              <td className="text-ds-secondary"><DateText value={row.startDate} /></td>
              <td className="text-ds-secondary">{row.endDate ? <DateText value={row.endDate} /> : "—"}</td>
              <td className="text-ds-secondary">
                {row.closureReason ? CLOSURE_REASON_LABELS[row.closureReason] : "—"}
              </td>
              <td>{row.tags.length > 0 ? <TagChips tags={row.tags} /> : <span className="text-ds-muted">—</span>}</td>
              {!seesAll && <td className="text-ds-secondary"><DateText value={row.accessUntil} /></td>}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {rows.length === 0 && <p className="ds-panel__empty">No closed records.</p>}
      </div>
    </div>
  );
}
