import { useCallback, useEffect, useRef, useState } from "react";
import { NOTIFICATION_POLL_SECONDS, type NotificationFeed, type NotificationItem } from "@nmbm/shared";

const EMPTY: NotificationFeed = { unread: 0, items: [] };
// The same thing happening again keeps its id and gets a new time.
const keyOf = (item: NotificationItem) => `${item.id} ${item.createdAt}`;

// The signed-in person's notifications, kept current while the page is
// open and in view. A tab in the background asks for nothing, and catches
// up the moment it's looked at.
//
// Its own fetch rather than lib/api.ts: that one goes to the sign-in page
// when the session has ended, which is right for something the person
// asked for. This asks on its own, so a session ending has to pass
// quietly, or it would take a half-written note with it.
export function useNotifications() {
  const [feed, setFeed] = useState<NotificationFeed>(EMPTY);
  // What arrived since the page was opened, for the pop-up.
  const [arrived, setArrived] = useState<NotificationItem[]>([]);
  const known = useRef<Set<string> | null>(null);
  // Answers can come back out of order; only the latest question counts.
  const asked = useRef(0);

  const take = useCallback((next: NotificationFeed) => {
    const seen = known.current;
    // What was already waiting at sign-in is the bell's to show, not a
    // stack of pop-ups.
    if (seen) {
      const fresh = next.items.filter((i) => !i.read && !seen.has(keyOf(i)));
      if (fresh.length > 0) setArrived((shown) => [...fresh, ...shown.filter((s) => !fresh.some((f) => f.id === s.id))]);
    }
    known.current = new Set([...(seen ?? []), ...next.items.map(keyOf)]);
    setFeed(next);
  }, []);

  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;

    async function ask() {
      window.clearTimeout(timer);
      if (stopped || document.visibilityState !== "visible") return;
      const turn = ++asked.current;
      try {
        const res = await fetch("/api/notifications", { credentials: "include" });
        if (res.status === 401) {
          stopped = true;
          return;
        }
        if (res.ok) {
          const next = (await res.json()) as NotificationFeed;
          if (!stopped && turn === asked.current) take(next);
        }
      } catch {
        // Offline, or a deploy in progress: the next turn tries again.
      }
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(ask, NOTIFICATION_POLL_SECONDS * 1000);
    }

    void ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [take]);

  const markRead = useCallback(
    async (ids?: string[]) => {
      const turn = ++asked.current;
      try {
        const res = await fetch("/api/notifications/read", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          // Finishes even when the click also opens another page.
          keepalive: true,
          body: JSON.stringify(ids ? { ids } : {}),
        });
        if (!res.ok) return;
        const next = (await res.json()) as NotificationFeed;
        if (turn === asked.current) take(next);
      } catch {
        // Still unread, which is the truth of it.
      }
    },
    [take],
  );

  const clearArrived = useCallback(() => setArrived([]), []);
  return { feed, arrived, clearArrived, markRead };
}
