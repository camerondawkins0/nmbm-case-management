import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api.js";
import { recentClientIds } from "../lib/recent-clients.js";
import type { SearchResult } from "../lib/types.js";
import { Dialog } from "./dialog.js";
import { parseSearch, SearchResults, useParticipantSearch } from "./participant-search.js";

// The client search, from any page. A dialog rather than a list in the side
// navigation, so clients' names aren't on screen the whole day, and so it is
// the same box from the full navigation, the folded rail and a phone.
export function FindClientDialog({ meId, onClose }: { meId: string; onClose: () => void }) {
  const [text, setText] = useState("");
  const query = parseSearch(text);
  const results = useParticipantSearch(query);
  const [recent, setRecent] = useState<SearchResult[]>([]);

  // Ready to type into. Done after the dialog has opened (its own effect
  // runs first), because opening moves focus to its Close button.
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current?.focus(), []);

  useEffect(() => {
    const ids = recentClientIds(meId);
    if (ids.length === 0) return;
    let canceled = false;
    api<SearchResult[]>(`/api/participants/recent?ids=${ids.join(",")}`)
      .then((rows) => !canceled && setRecent(rows))
      // The search still works without it.
      .catch(() => {});
    return () => {
      canceled = true;
    };
  }, [meId]);

  return (
    <Dialog title="Find a Client" labelId="find-client-title" onClose={onClose}>
      <div className="ds-find">
        <input
          type="search"
          ref={box}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Name, client ID, external ID or birth date"
          aria-label="Find a client by name, client ID, external ID or date of birth"
          className="nmbm-control w-full"
        />
        <div className="mt-4" aria-live="polite">
          {query ? (
            results ? (
              <SearchResults results={results} compact onOpen={onClose} />
            ) : (
              <p className="py-3 text-sm text-ds-muted">Searching…</p>
            )
          ) : recent.length > 0 ? (
            <>
              <h3 className="nmbm-label mb-2">Recently opened</h3>
              <SearchResults results={recent} compact onOpen={onClose} />
            </>
          ) : (
            <p className="py-3 text-sm text-ds-muted">Clients you open will be listed here.</p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
