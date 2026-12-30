import { PageLoading } from "../components/page-loading.js";
import { SlidingIndicator } from "../components/sliding-indicator.js";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { api } from "../lib/api.js";
import type { ClosedParticipantRow, ParticipantRow } from "../lib/types.js";
import { caseManagersOn, PARTICIPANT_LABEL_PLURAL, sortRows, worksCase, type SortValue } from "@nmbm/shared";
import { ParticipantLink } from "../components/flags.js";
import { StatusSummary, statusSortValue } from "../components/status-summary.js";
import { CLOSURE_REASON_LABELS, PAYER_LABELS } from "../lib/labels.js";
import { ClientIds, parseSearch, SearchResults, useParticipantSearch } from "../components/participant-search.js";
import { DateText } from "../components/dates.js";
import { TagChips } from "../components/client-tags.js";
import type { TagChip } from "../lib/types.js";
import { COL, DataTable, type Column } from "../components/data-table.js";
import { PageHeader } from "../components/page-header.js";

// The tags on these rows, once each, in the order they first appear (which
// is the administrator's order, as the server sends each row's chips).
function tagsIn(rows: { tags: TagChip[] }[]) {
  const seen = new Map<string, string>();
  for (const r of rows) for (const t of r.tags) if (!seen.has(t.id)) seen.set(t.id, t.label);
  return [...seen].map(([id, label]) => ({ id, label }));
}

type View = "active" | "closed";

// What each list can be sorted by. `blanksAreLeast`: with nobody reached
// yet, a client is as overdue for a contact as anyone, so they head the
// list that starts with the longest ago.
type Sort<T> = { label: string; value: (row: T) => SortValue; blanksAreLeast?: boolean };
type Named = { firstName: string; lastName: string; clientId: string; payer: ParticipantRow["payer"]; startDate: string | null; workerName: string | null };
const SHARED_SORTS = {
  name: { label: "Name", value: (r: Named) => `${r.lastName} ${r.firstName}` },
  id: { label: "ID", value: (r: Named) => r.clientId },
  plan: { label: "Plan", value: (r: Named) => r.payer && (PAYER_LABELS[r.payer] ?? r.payer) },
  enrolled: { label: "Enrolled", value: (r: Named) => r.startDate },
  worker: { label: "Case manager", value: (r: Named) => r.workerName },
};
const ACTIVE_SORTS: Record<string, Sort<ParticipantRow>> = {
  ...SHARED_SORTS,
  contact: { label: "Last contact", value: (r) => r.lastContactDate, blanksAreLeast: true },
  status: { label: "Status", value: (r) => statusSortValue(r.flags.noContact, r.flags.carePlan) },
};
const { plan: _, worker, ...CLOSED_SHARED } = SHARED_SORTS;
const closedSorts = (seesAll: boolean): Record<string, Sort<ClosedParticipantRow>> => ({
  ...CLOSED_SHARED,
  born: { label: "Born", value: (r) => r.dateOfBirth },
  closed: { label: "Closed", value: (r) => r.endDate },
  reason: { label: "Reason", value: (r) => r.closureReason && CLOSURE_REASON_LABELS[r.closureReason] },
  ...(seesAll ? { worker } : { until: { label: "Visible until", value: (r: ClosedParticipantRow) => r.accessUntil } }),
});

// "contact", or "-contact" for the other way round. One the list hasn't got
// (the other tab's, or typed) is that list's own order.
function sortFrom<T>(param: string | null, sorts: Record<string, Sort<T>>, usual: string) {
  const chosen = param && Object.hasOwn(sorts, param.replace(/^-/, "")) ? param : usual;
  return { key: chosen.replace(/^-/, ""), descending: chosen.startsWith("-") };
}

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
  // In the address, so "everyone under this contract" or one case
  // manager's clients can be bookmarked or sent to a colleague.
  const [params, setParams] = useSearchParams();
  const tagFilter = params.get("tag") ?? "";
  const workerFilter = params.get("worker") ?? "";
  function chooseFilter(name: "tag" | "worker", id: string) {
    const p = new URLSearchParams(params);
    if (id) p.set(name, id);
    else p.delete(name);
    setParams(p, { replace: true });
  }
  // In the address with the filters. Pressing the heading a list is sorted
  // by turns it round.
  const sorts: Record<string, Sort<never>> = view === "active" ? ACTIVE_SORTS : closedSorts(seesAllClosed);
  const sort = sortFrom(params.get("sort"), sorts, view === "active" ? "name" : "-closed");
  function chooseSort(key: string, descending = sort.key === key && !sort.descending) {
    const p = new URLSearchParams(params);
    p.set("sort", `${descending ? "-" : ""}${key}`);
    setParams(p, { replace: true });
  }
  const sorted = <T,>(list: T[]) => {
    const by = sorts[sort.key] as unknown as Sort<T>;
    return sortRows(list, by.value, sort.descending, by.blanksAreLeast);
  };
  const heading = (key: string): Pick<Column, "label" | "sort"> => ({
    label: sorts[key]!.label,
    sort: {
      running: sort.key !== key ? null : sort.descending ? "descending" : "ascending",
      onSort: () => chooseSort(key),
    },
  });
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
  const byWorker = <T extends ParticipantRow | ClosedParticipantRow>(list: T[]) =>
    workerFilter ? list.filter((r) => worksCase(r, workerFilter)) : list;
  const visible = sorted(byWorker(byTag(onlyAttention ? rows.filter((r) => r.needsAttention) : rows)));
  // Offered from the tags on the clients in this view: a list of tags with
  // nobody under them would only lead to empty tables.
  const tagOptions = tagsIn(view === "active" ? rows : (closed ?? []));
  const tagName = tagOptions.find((t) => t.id === tagFilter)?.label;
  const workerOptions = caseManagersOn(view === "active" ? rows : (closed ?? []));
  // Still named on the tab where they have nobody.
  const workerElsewhere =
    workerFilter && !workerOptions.some((w) => w.id === workerFilter)
      ? (caseManagersOn([...rows, ...(closed ?? [])]).find((w) => w.id === workerFilter)?.name ?? "Somebody with no clients here")
      : null;
  const emptyText = workerFilter
    ? "Nobody on this list matches these filters."
    : tagName
      ? `Nobody on this list is tagged ${tagName} right now.`
      : null;

  return (
    <div>
      <PageHeader
        title={PARTICIPANT_LABEL_PLURAL}
        actions={
          canAdmit && (
            <Link to="/participants/new" className="nmbm-btn nmbm-btn--primary nmbm-btn--md">
              New intake
            </Link>
          )
        }
      />

      {notice && (
        <p className="nmbm-alert nmbm-alert--ok mt-4">
          {notice}
        </p>
      )}

      <div className="mt-6 flex flex-wrap items-end gap-x-5 gap-y-3">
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
        <label className="ds-check min-h-8">
          <input type="checkbox" checked={onlyAttention} onChange={(e) => setOnlyAttention(e.target.checked)} />
          Needs attention only
        </label>
      )}
      {/* With one name to choose, as on most front-line workers' own lists,
          the filter would change nothing. */}
      {!searchQuery && (workerOptions.length > 1 || workerFilter) && (
        <label className="ds-field">
          Case manager
          <select
            value={workerFilter}
            onChange={(e) => chooseFilter("worker", e.target.value)}
            className="nmbm-control w-auto"
            aria-label="Show only clients with this case manager"
          >
            <option value="">Any case manager</option>
            {workerElsewhere && <option value={workerFilter}>{workerElsewhere}</option>}
            {workerOptions.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {!searchQuery && (tagOptions.length > 0 || tagFilter) && (
        <label className="ds-field">
          Tag
          <select value={tagFilter} onChange={(e) => chooseFilter("tag", e.target.value)} className="nmbm-control w-auto" aria-label="Show only clients with this tag">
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
      {/* The headings sort too, but where the list shows as cards there are
          no headings to press. */}
      {!searchQuery && (
        <div className="flex items-end gap-2">
          <label className="ds-field">
            Sort by
            <select value={sort.key} onChange={(e) => chooseSort(e.target.value, false)} className="nmbm-control w-auto">
              {Object.entries(sorts).map(([key, s]) => (
                <option key={key} value={key}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            style={{ height: 32 }}
            onClick={() => chooseSort(sort.key, !sort.descending)}
            aria-label={`Sorted ${sort.descending ? "descending" : "ascending"}. Reverse the order`}
          >
            {sort.descending ? "Descending" : "Ascending"}
          </button>
        </div>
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
        <div className="mt-4">
          <DataTable
            columns={[
              { ...heading("name"), width: COL.person },
              { ...heading("id"), width: COL.id },
              { ...heading("enrolled"), width: COL.date },
              {
                ...heading("contact"),
                width: COL.date,
                title: "The last day anyone reached them this stay. Attempts that failed don't count.",
              },
              { ...heading("worker"), width: COL.staff },
              { label: "Tags" },
              { ...heading("status"), width: COL.status },
            ]}
            footer={
              visible.length === 0 && <p className="ds-panel__empty">{emptyText ?? "Nothing to show."}</p>
            }
          >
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
                  {/* Here rather than in a column: one more and the list
                      would be cards, not a table, on a 1440px laptop. */}
                  {row.payer && <span className="block text-xs text-ds-muted">{PAYER_LABELS[row.payer] ?? row.payer}</span>}
                </td>
                <td>
                  <ClientIds clientId={row.clientId} externalId={row.externalId} />
                </td>
                <td className="text-ds-secondary">{row.startDate ? <DateText value={row.startDate} /> : "—"}</td>
                <td className="text-ds-secondary">
                  {row.lastContactDate ? <DateText value={row.lastContactDate} /> : <span className="text-ds-muted">None yet</span>}
                </td>
                <td className="text-ds-secondary">
                  {row.workerName ?? "—"}
                  {row.secondaryWorkerName && (
                    <span className="block text-xs text-ds-muted">Secondary: {row.secondaryWorkerName}</span>
                  )}
                </td>
                <td>{row.tags.length > 0 ? <TagChips tags={row.tags} /> : <span className="text-ds-muted">—</span>}</td>
                <td>
                  <StatusSummary noContact={row.flags.noContact} carePlan={row.flags.carePlan} />
                </td>
              </tr>
            ))}
          </DataTable>
        </div>
      ) : (
        <ClosedTable rows={closed && sorted(byWorker(byTag(closed)))} heading={heading} seesAll={seesAllClosed} emptyText={emptyText} />
      )}
      </>
      )}
    </div>
  );
}

function ClosedTable({
  rows,
  heading,
  seesAll,
  emptyText,
}: {
  rows: ClosedParticipantRow[] | null;
  heading: (key: string) => Pick<Column, "label" | "sort">;
  seesAll: boolean;
  emptyText: string | null;
}) {
  if (!rows) return <p className="mt-4 text-sm text-ds-muted">Loading…</p>;
  return (
    <div className="mt-4">
      <p className="mb-3 text-sm text-ds-muted">
        {seesAll
          ? `Former ${PARTICIPANT_LABEL_PLURAL.toLowerCase()}. Nothing here counts toward anyone's caseload; open a record to see its history or readmit.`
          : `${PARTICIPANT_LABEL_PLURAL} whose case closed while you were their worker. You can still open their records, read-only, until the date shown.`}
      </p>
      <DataTable
        columns={[
          { ...heading("name"), width: COL.person },
          { ...heading("id"), width: COL.id },
          { ...heading("born"), width: COL.date },
          { ...heading("enrolled"), width: COL.date },
          { ...heading("closed"), width: COL.date },
          { ...heading("reason"), width: COL.staff },
          // Somebody's own former clients were all theirs: the last case
          // manager is the only one the window is for.
          ...(seesAll ? [{ ...heading("worker"), width: COL.staff, title: "The last one, before the case closed" }] : []),
          { label: "Tags" },
          ...(seesAll ? [] : [{ ...heading("until"), width: COL.date }]),
        ]}
        footer={rows.length === 0 && <p className="ds-panel__empty">{emptyText ?? "No closed records."}</p>}
      >
        {rows.map((row) => (
          <tr key={row.id}>
            <td>
              <ParticipantLink id={row.id} firstName={row.firstName} lastName={row.lastName} />
            </td>
            <td>
              <ClientIds clientId={row.clientId} externalId={row.externalId} />
            </td>
            <td className="text-ds-secondary">
              <DateText value={row.dateOfBirth} />
            </td>
            <td className="text-ds-secondary">
              <DateText value={row.startDate} />
            </td>
            <td className="text-ds-secondary">{row.endDate ? <DateText value={row.endDate} /> : "—"}</td>
            <td className="text-ds-secondary">{row.closureReason ? CLOSURE_REASON_LABELS[row.closureReason] : "—"}</td>
            {seesAll && <td className="text-ds-secondary">{row.workerName ?? "—"}</td>}
            <td>{row.tags.length > 0 ? <TagChips tags={row.tags} /> : <span className="text-ds-muted">—</span>}</td>
            {!seesAll && (
              <td className="text-ds-secondary">
                <DateText value={row.accessUntil} />
              </td>
            )}
          </tr>
        ))}
      </DataTable>
    </div>
  );
}
