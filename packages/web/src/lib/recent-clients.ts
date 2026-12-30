import { RECENT_CLIENTS_SHOWN } from "@nmbm/shared";

// The last few records this person opened in this browser, newest first.
// Ids only, under their own user id: what's kept on a shared computer names
// nobody, and the next person to sign in there doesn't get their list. Who
// the ids are is asked of the server each time the list is shown, which
// leaves out anyone no longer theirs to open.
const key = (meId: string) => `nmbm-recent-clients:${meId}`;

export function recentClientIds(meId: string): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key(meId)) ?? "[]");
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string").slice(0, RECENT_CLIENTS_SHOWN) : [];
  } catch {
    return [];
  }
}

export function rememberClient(meId: string, id: string) {
  try {
    const next = [id, ...recentClientIds(meId).filter((other) => other !== id)].slice(0, RECENT_CLIENTS_SHOWN);
    localStorage.setItem(key(meId), JSON.stringify(next));
  } catch {
    // Storage blocked: there's just no list.
  }
}
