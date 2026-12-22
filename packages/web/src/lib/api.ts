import { PARTICIPANT_DETAIL_LABELS } from "@nmbm/shared";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    // The API's machine-readable reason, e.g. "possible_duplicate", for
    // the few places a page does something different depending on it.
    public code?: string,
  ) {
    super(message);
  }
}

function describeIssues(issues: { path?: (string | number)[]; message?: string }[]) {
  return issues
    .map((i) => {
      const key = String(i.path?.[0] ?? "");
      const name = (PARTICIPANT_DETAIL_LABELS as Record<string, string>)[key];
      return name ? `${name}: ${i.message}` : i.message;
    })
    .join(". ");
}

// Every call is same-origin with the session cookie.
async function send(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, {
    credentials: "include",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  if (res.status === 401) {
    const method = (init?.method ?? "GET").toUpperCase();
    // The session ended while the page was open — idle timeout, a
    // sign-out in another tab. Loading something: go back through
    // sign-in and return here. Saving something: stay put. Navigating
    // away would throw out whatever the worker just typed, which is
    // usually a visit note they can't reconstruct.
    if (method === "GET") {
      const here = window.location.pathname + window.location.search;
      window.location.assign(`/login?session=ended&returnTo=${encodeURIComponent(here)}`);
    }
    throw new ApiError(
      401,
      "Your session has ended. Copy anything you've typed, then sign in again.",
    );
  }
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    try {
      const body = await res.json();
      // The API sends the rule that was violated in `message` — showing
      // that to the worker is the whole point of the gates.
      if (body?.message) message = body.message;
      // A rejected form: the server says which box and why, in words
      // meant for the person who typed it.
      else if (Array.isArray(body?.issues) && body.issues.length > 0) message = describeIssues(body.issues);
      if (typeof body?.error === "string") code = body.error;
    } catch {
      // Non-JSON error body; the status-based message stands.
    }
    throw new ApiError(res.status, message, code);
  }
  return res;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  return (await send(path, init)).json() as Promise<T>;
}

export type FetchedFile = { blob: Blob; filename: string };

/** A file rather than JSON, with the name the server gave it. */
export async function apiFile(path: string, init?: RequestInit): Promise<FetchedFile> {
  const res = await send(path, init);
  const named = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "");
  return { blob: await res.blob(), filename: named ? decodeURIComponent(named[1]) : "document" };
}
