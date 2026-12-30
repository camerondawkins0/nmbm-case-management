import type { ContactResult } from "./enums.js";

// The filters over a record's contact history, here so the tests can reach
// them. The record already has every note, so nothing more is asked for.

export type HistoryNote = {
  contactResult: ContactResult;
  authorId: string;
  authorName: string;
  serviceId: string | null;
  serviceName: string | null;
  // Set when the service is a subcategory: the service it's under.
  serviceParentId: string | null;
  serviceParentName: string | null;
};

/** Ids, or "" for any. */
export type HistoryFilter = { service: string; author: string; result: string };

/** The service choice for notes from before services were listed. */
export const NO_SERVICE = "none";

/**
 * The services these notes were for, by name, a service's subcategories
 * after it. A service nobody noted directly is offered only where it takes in
 * more than one subcategory; over a single one it would change nothing.
 */
export function servicesOn(notes: HistoryNote[]): { id: string; label: string }[] {
  const names = new Map<string, string>();
  const under = new Map<string, Set<string>>();
  for (const n of notes) {
    if (!n.serviceId || !n.serviceName) continue;
    names.set(n.serviceId, n.serviceName);
    if (n.serviceParentId) under.set(n.serviceParentId, (under.get(n.serviceParentId) ?? new Set()).add(n.serviceId));
  }
  for (const n of notes) {
    if (n.serviceParentId && n.serviceParentName && under.get(n.serviceParentId)!.size > 1) names.set(n.serviceParentId, n.serviceParentName);
  }
  const list = [...names].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
  if (list.length > 0 && notes.some((n) => !n.serviceId)) list.push({ id: NO_SERVICE, label: "No service recorded" });
  return list;
}

/** Everyone who wrote one of these notes, once each, by name. */
export function authorsOn(notes: HistoryNote[]): { id: string; name: string }[] {
  return [...new Map(notes.map((n) => [n.authorId, n.authorName]))]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function filterHistory<T extends HistoryNote>(notes: T[], filter: HistoryFilter): T[] {
  return notes.filter(
    (n) =>
      (!filter.result || n.contactResult === filter.result) &&
      (!filter.author || n.authorId === filter.author) &&
      (!filter.service ||
        (filter.service === NO_SERVICE ? !n.serviceId : n.serviceId === filter.service || n.serviceParentId === filter.service)),
  );
}
