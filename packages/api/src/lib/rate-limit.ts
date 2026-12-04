// A count of requests per key over a fixed window, held in this
// instance's memory. It is a speed bump, not the control: Cloud Run may
// run several instances, each with its own count, and a restart forgets
// them all. What actually bounds a public route is checked in the
// database (a partner link's hourly cap); this only stops one address
// hammering an instance — guessing at links, or flooding one it has.
export function fixedWindowLimiter({ max, windowMs }: { max: number; windowMs: number }) {
  const windows = new Map<string, { startedAt: number; count: number }>();
  return {
    // True when the request is allowed. Seconds until the window ends
    // otherwise, for Retry-After.
    hit(key: string, now = Date.now()): true | number {
      // Expired windows are cleared out as they're passed, so the map
      // can't grow without bound under a spread of addresses.
      if (windows.size > 10_000) {
        for (const [k, w] of windows) if (now - w.startedAt >= windowMs) windows.delete(k);
      }
      const current = windows.get(key);
      if (!current || now - current.startedAt >= windowMs) {
        windows.set(key, { startedAt: now, count: 1 });
        return true;
      }
      current.count += 1;
      if (current.count <= max) return true;
      return Math.ceil((current.startedAt + windowMs - now) / 1000);
    },
  };
}
