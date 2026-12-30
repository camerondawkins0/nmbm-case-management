import { useMemo } from "react";
import type { SetURLSearchParams } from "react-router-dom";
import { CONTACT_RESULT_LABELS, CONTACT_RESULTS, authorsOn, filterHistory, servicesOn, type HistoryFilter } from "@nmbm/shared";
import type { ParticipantNote } from "../lib/types.js";

// The address's names for the filters. They're in the address so opening a
// note and coming back finds the same list, not the whole history again.
const PARAMS = { result: "contact", service: "service", author: "author" } as const;

export function useHistoryFilter(notes: ParticipantNote[], params: URLSearchParams, setParams: SetURLSearchParams) {
  const result = params.get(PARAMS.result) ?? "";
  const service = params.get(PARAMS.service) ?? "";
  const author = params.get(PARAMS.author) ?? "";
  const filter = useMemo<HistoryFilter>(() => ({ result, service, author }), [result, service, author]);
  const found = useMemo(() => filterHistory(notes, filter), [notes, filter]);
  const change = (next: Partial<HistoryFilter>) => {
    const p = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      const name = PARAMS[key as keyof HistoryFilter];
      if (value) p.set(name, value);
      else p.delete(name);
    }
    setParams(p, { replace: true });
  };
  return { notes, filter, found, change };
}

// Over the contact history. Each filter is offered only where it has two
// things to choose between, or is on, so a new client's record isn't headed
// by three boxes that do nothing.
export function HistoryFilters({ history }: { history: ReturnType<typeof useHistoryFilter> }) {
  const { notes, filter, found, change } = history;
  const services = servicesOn(notes);
  const authors = authorsOn(notes);
  const results = new Set(notes.map((n) => n.contactResult)).size;
  const on = Boolean(filter.result || filter.service || filter.author);
  if (!on && services.length < 2 && authors.length < 2 && results < 2) return null;

  return (
    <div className="mt-2 flex flex-wrap items-end gap-x-4 gap-y-2" role="group" aria-label="Filter the contact history">
      {(results > 1 || filter.result) && (
        <label className="ds-field">
          Contact
          <select className="nmbm-control w-auto" value={filter.result} onChange={(e) => change({ result: e.target.value })}>
            <option value="">Any</option>
            {/* On their behalf only where there is some: most records have none. */}
            {CONTACT_RESULTS.filter((r) => r !== "on_behalf" || filter.result === r || notes.some((n) => n.contactResult === r)).map((r) => (
              <option key={r} value={r}>
                {CONTACT_RESULT_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
      )}
      {(services.length > 1 || filter.service) && (
        <label className="ds-field min-w-0">
          Service
          <select className="nmbm-control w-auto max-w-[16rem]" value={filter.service} onChange={(e) => change({ service: e.target.value })}>
            <option value="">Any service</option>
            {filter.service && !services.some((s) => s.id === filter.service) && <option value={filter.service}>A service with no notes here</option>}
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {(authors.length > 1 || filter.author) && (
        <label className="ds-field min-w-0">
          Written by
          <select className="nmbm-control w-auto max-w-[16rem]" value={filter.author} onChange={(e) => change({ author: e.target.value })}>
            <option value="">Anyone</option>
            {filter.author && !authors.some((a) => a.id === filter.author) && <option value={filter.author}>Somebody with no notes here</option>}
            {authors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {on && (
        <p className="flex min-h-8 items-center gap-3 text-sm text-ds-secondary">
          <span role="status">
            {found.length} of {notes.length} notes
          </span>
          <button type="button" className="ds-text-btn" onClick={() => change({ result: "", service: "", author: "" })}>
            Show all
          </button>
        </p>
      )}
    </div>
  );
}
