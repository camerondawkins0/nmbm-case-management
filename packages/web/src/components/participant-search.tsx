import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api.js";
import type { SearchResult } from "../lib/types.js";
import { DateText } from "./dates.js";
import { clientNumberFromSearch } from "@nmbm/shared";

// Accepts what people actually type for a birthday: 1981-04-03, or
// 4/3/1981 as it's written on US forms. Anything else is a name, a
// client ID or an external ID, which the server tells apart; a client ID
// may be a single digit.
export function parseSearch(text: string): { q?: string; dob?: string } | null {
  const trimmed = text.trim();
  const iso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return { dob: trimmed };
  const us = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return { dob: `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}` };
  return trimmed.length >= 2 || clientNumberFromSearch(trimmed) !== null ? { q: trimmed } : null;
}

// The client ID, and the external ID under it when there is one.
export function ClientIds({ clientId, externalId }: { clientId: string; externalId?: string | null }) {
  return (
    <span className="whitespace-nowrap">
      <span className="font-mono text-sm">{clientId}</span>
      {externalId && (
        <span className="block text-xs text-ds-muted" title="External ID">
          Ext. {externalId}
        </span>
      )}
    </span>
  );
}

// R10 readmission search. The server returns only records the person
// searching could open, so what's shown here is never a leak.
export function useParticipantSearch(query: { q?: string; dob?: string } | null) {
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const key = query ? `${query.q ?? ""}|${query.dob ?? ""}` : "";

  useEffect(() => {
    if (!query) {
      setResults(null);
      return;
    }
    let canceled = false;
    // Drop the previous answer at once. Left on screen while the new
    // search runs, its buttons act on whoever matched the last thing
    // typed — on a roster, that enrolls the wrong person.
    setResults(null);
    // Wait for a pause in typing rather than querying every keystroke.
    const timer = setTimeout(() => {
      const params = new URLSearchParams();
      if (query.q) params.set("q", query.q);
      if (query.dob) params.set("dob", query.dob);
      api<SearchResult[]>(`/api/participants/search?${params}`)
        .then((rows) => !canceled && setResults(rows))
        .catch(() => !canceled && setResults([]));
    }, 250);
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return results;
}

export function SearchResults({
  results,
  compact = false,
  onOpen,
}: {
  results: SearchResult[];
  compact?: boolean;
  /** Pressing a name, for a list that should get out of the way. */
  onOpen?: () => void;
}) {
  if (results.length === 0) {
    return <p className="py-3 text-sm text-ds-muted">No matching records you can open.</p>;
  }
  return (
    <ul className="ds-list">
      {results.map((r) => (
        <li key={r.id} className={`ds-cols ds-cols--wide px-4 ${compact ? "py-2" : "py-3"} text-sm`}>
          <span>
            <Link to={`/participants/${r.id}`} onClick={onOpen} className="ds-person hover:underline">
              {r.firstName} {r.lastName}
            </Link>
            <span className="block text-xs text-ds-muted">
              <span className="font-mono">{r.clientId}</span>
              {r.externalId && <> · Ext. {r.externalId}</>} · born <DateText value={r.dateOfBirth} />
            </span>
          </span>
          <span className="text-xs text-ds-muted">
            {r.active ? (
              `Active${r.workerName ? ` · ${r.workerName}` : ""}`
            ) : (
              <>
                Closed <DateText value={r.lastEndDate} /> · open to readmit
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
