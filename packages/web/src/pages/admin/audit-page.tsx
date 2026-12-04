import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import type { AuditEntry } from "../../lib/types.js";
import { Timestamp } from "../../components/dates.js";
import { PageLoading } from "../../components/page-loading.js";

// The server caps a read at 500; past that, the answer is a report, not
// a longer page.
const FIRST_PAGE = 100;
const MOST = 500;

const actionLabel = (action: string) => action.replace(/[._]/g, " ");

// M30: nothing is deleted, so the trail is the answer to "who changed
// this". It was a dozen lines under Staff, which tied reading it to
// managing accounts; on its own page it can be granted on its own.
export default function AuditPage() {
  const [limit, setLimit] = useState(FIRST_PAGE);
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let current = true;
    api<AuditEntry[]>(`/api/admin/audit?limit=${limit}`)
      .then((rows) => current && setEntries(rows))
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "The audit log couldn't be loaded."));
    return () => {
      current = false;
    };
  }, [limit]);

  // Only what is already loaded is searched: the search narrows the page,
  // it doesn't reach further back than "Show older entries" has.
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!entries || words.length === 0) return entries ?? [];
    return entries.filter((entry) => {
      const text = [entry.actorName, entry.actorEmail, actionLabel(entry.action), entry.detail]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [entries, search]);

  if (error && !entries) return <p className="nmbm-alert nmbm-alert--alert">{error}</p>;
  if (!entries) return <PageLoading />;

  const more = entries.length === limit && limit < MOST;

  return (
    <div>
      <h1 className="ds-display">Audit log</h1>
      <p className="mt-1 text-sm text-ds-muted">
        Who did what, newest first. Entries are written by the action itself and can't be edited or removed.
      </p>
      {error && <p className="nmbm-alert nmbm-alert--alert mt-4">{error}</p>}

      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Find by person, action or detail"
          aria-label="Search the audit log"
          className="nmbm-control w-full max-w-md"
        />
        <span className="text-sm text-ds-muted" aria-live="polite">
          {search.trim()
            ? `${shown.length} of the latest ${entries.length} ${entries.length === 1 ? "entry" : "entries"}`
            : `The latest ${entries.length} ${entries.length === 1 ? "entry" : "entries"}`}
        </span>
      </div>

      <div className="ds-panel mt-4">
        <div className="ds-panel__scroll">
          <table className="ds-table ds-table--stack">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((entry) => (
                <tr key={entry.id} className="align-top">
                  <td className="whitespace-nowrap text-ds-muted">
                    <Timestamp at={entry.createdAt} withTime />
                  </td>
                  <td>
                    {/* No actor means the participant did it, through their own link. */}
                    <div className="font-medium text-ds-ink">{entry.actorName ?? "Participant (own link)"}</div>
                    {entry.actorEmail && <div className="text-xs text-ds-muted">{entry.actorEmail}</div>}
                  </td>
                  <td className="text-ds-ink">{actionLabel(entry.action)}</td>
                  <td className="max-w-md text-ds-muted">
                    {entry.redacted ? <em>Hidden: about a client</em> : entry.detail}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {shown.length === 0 && (
          <p className="ds-panel__empty">
            {entries.length === 0 ? "Nothing has been recorded yet." : "No entries match that search."}
          </p>
        )}
      </div>

      {more && (
        <button
          type="button"
          onClick={() => setLimit(MOST)}
          className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm mt-4"
        >
          Show older entries
        </button>
      )}
    </div>
  );
}
