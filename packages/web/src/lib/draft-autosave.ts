import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api.js";
import type { DraftSaveFields } from "./types.js";

/* ------------------------------------------------------------------ *
 * Autosave for the three builders — forms, intake forms and note
 * templates — which all edit a draft version as one list and save it
 * whole, and for a note being written (components/note-form.tsx). It
 * only ever saves a draft: publishing stays a button, with its own
 * confirmation, because publishing changes what staff and participants
 * are asked; and so does saving a note, which puts it on the record.
 *
 * Two tabs on one draft (one person's, or two people's) are the case
 * this is shaped around. Every save names the revision it was made
 * from, and the server refuses one made from a revision somebody else
 * has since saved over (api lib/draft-saves.ts). A tab with nothing
 * unsaved just picks the newer copy up; a tab with changes of its own
 * stops and asks, because either answer throws something away and only
 * the person can say which.
 * ------------------------------------------------------------------ */

export type AutosaveState =
  | { kind: "idle" }
  | { kind: "saved"; savedAt: string | null; caughtUp?: { savedByName: string | null; savedAt: string | null } }
  | { kind: "pending" }
  | { kind: "saving" }
  // The draft as it stands can't be saved — a question with no wording
  // yet. Not an error: it's the middle of typing.
  | { kind: "waiting"; problem: string }
  // `signedOut`: the session ended. Signing in from another tab is enough;
  // coming back to this one saves again.
  | { kind: "error"; message: string; retrying: boolean; signedOut?: boolean }
  | { kind: "conflict"; savedByName: string | null; savedAt: string | null }
  | { kind: "published"; publishedAt: string | null };

type Options = {
  // Null while loading, and for a published version, which has nothing to save.
  saveUrl: string | null;
  versionUrl: string | null;
  // What a save sends, less the revision. Compared as JSON with what
  // the server last took, so undoing a change back to it isn't a change.
  payload: object | null;
  // Why the payload can't be saved yet, in words for the builder.
  problem: string | null;
  // Reload the draft from the server: a clean tab catching up, or the
  // person choosing the other copy.
  reload: () => void;
};

// Long enough not to save on every letter, short enough that leaving
// the page straight after typing rarely leaves anything behind.
const PAUSE_MS = 1200;
// How often an open builder looks for saves from elsewhere. The other
// tab is usually found sooner, by focus or by the same browser saying so.
const CHECK_MS = 30_000;
const RETRY_MS = [3_000, 10_000, 30_000];
// Browsers cap a request that outlives its page (keepalive) at 64 KB.
const KEEPALIVE_MAX = 60_000;

type Latest = DraftSaveFields & { status: string; publishedAt?: string | null };

async function latest(versionUrl: string): Promise<Latest | null> {
  // Fetched directly, not through api(): api() sends a GET that meets an
  // ended session to the sign-in page, and this runs in the background
  // of a page that may hold unsaved work.
  try {
    const res = await fetch(versionUrl, { credentials: "include" });
    return res.ok ? ((await res.json()) as Latest) : null;
  } catch {
    return null;
  }
}

export function useDraftAutosave(options: Options) {
  const [state, setState] = useState<AutosaveState>({ kind: "idle" });
  const o = useRef(options);
  o.current = options;

  const json = options.payload ? JSON.stringify(options.payload) : null;
  const current = useRef(json);
  current.current = json;
  // What the server has, as JSON, and at which revision. Null baseline:
  // nothing loaded, or not a draft.
  const baseline = useRef<string | null>(null);
  const revision = useRef(0);
  const savedAt = useRef<string | null>(null);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const retries = useRef(0);
  // Set on a clash or a publish elsewhere: nothing more is sent until
  // the person decides, or every pause would ask the same question.
  const stopped = useRef(false);
  // Set while the page finishes with the draft (a note being saved or
  // thrown away), so no autosave lands after it and brings the draft back.
  const paused = useRef(false);
  const failed = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  // Whose save a clean tab just picked up, said once after the reload.
  const caughtUp = useRef<{ savedByName: string | null; savedAt: string | null } | null>(null);

  const isDirty = () => baseline.current !== null && current.current !== null && current.current !== baseline.current;

  // A version has been loaded (or reloaded): that's now what the server has.
  const reset = useCallback((version: (DraftSaveFields & { status: string }) | null, payload: object | null) => {
    window.clearTimeout(timer.current);
    stopped.current = false;
    failed.current = false;
    retries.current = 0;
    if (!version || version.status !== "draft" || !payload) {
      baseline.current = null;
      setState({ kind: "idle" });
      return;
    }
    baseline.current = JSON.stringify(payload);
    revision.current = version.revision;
    savedAt.current = version.savedAt;
    setState({ kind: "saved", savedAt: version.savedAt, caughtUp: caughtUp.current ?? undefined });
    caughtUp.current = null;
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    // One save at a time, the latest content each time. The loop and the
    // assignment after it have no await between them, so two callers
    // can't both get through.
    while (inFlight.current) await inFlight.current;
    const body = current.current;
    const url = o.current.saveUrl;
    if (!url || body === null || baseline.current === null || stopped.current || paused.current) return false;
    if (body === baseline.current) return true;
    if (o.current.problem) {
      setState({ kind: "waiting", problem: o.current.problem });
      return false;
    }
    window.clearTimeout(timer.current);
    setState({ kind: "saving" });
    const attempt = (async () => {
      try {
        const saved = await api<DraftSaveFields>(url, {
          method: "PUT",
          body: JSON.stringify({ ...JSON.parse(body), revision: revision.current }),
        });
        revision.current = saved.revision;
        savedAt.current = saved.savedAt;
        baseline.current = body;
        retries.current = 0;
        failed.current = false;
        channel.current?.postMessage({ revision: saved.revision });
        if (current.current !== body) {
          setState({ kind: "pending" });
          timer.current = window.setTimeout(() => void save(), PAUSE_MS);
        } else {
          setState({ kind: "saved", savedAt: saved.savedAt });
        }
        return true;
      } catch (e) {
        const err = e instanceof ApiError ? e : null;
        if (err?.code === "draft_changed") {
          stopped.current = true;
          const theirs = o.current.versionUrl ? await latest(o.current.versionUrl) : null;
          setState({ kind: "conflict", savedByName: theirs?.savedByName ?? null, savedAt: theirs?.savedAt ?? null });
        } else if (err?.code === "not_a_draft") {
          stopped.current = true;
          const theirs = o.current.versionUrl ? await latest(o.current.versionUrl) : null;
          setState({ kind: "published", publishedAt: theirs?.publishedAt ?? null });
        } else if (err && err.status >= 400 && err.status < 500) {
          // Refused as it stands (or the session ended): saying it again
          // won't help. The next change tries again.
          failed.current = true;
          setState({ kind: "error", message: err.message, retrying: false, signedOut: err.status === 401 });
        } else {
          // The network or the server: worth trying again on its own.
          const wait = RETRY_MS[Math.min(retries.current, RETRY_MS.length - 1)];
          retries.current += 1;
          failed.current = true;
          setState({ kind: "error", message: err?.message ?? "The server couldn't be reached", retrying: true });
          timer.current = window.setTimeout(() => void save(), wait);
        }
        return false;
      } finally {
        inFlight.current = null;
      }
    })();
    inFlight.current = attempt;
    return attempt;
  }, []);

  // Every change: wait for a pause, then save.
  useEffect(() => {
    if (baseline.current === null || json === null || stopped.current || paused.current) return;
    window.clearTimeout(timer.current);
    if (json === baseline.current) {
      // Changed back to what's saved. Only an unsaved state needs
      // clearing; a "saved" one may be saying whose changes came in.
      if (!inFlight.current) {
        setState((s) => (s.kind === "pending" || s.kind === "waiting" || s.kind === "error" ? { kind: "saved", savedAt: savedAt.current } : s));
      }
      return;
    }
    if (options.problem) {
      setState({ kind: "waiting", problem: options.problem });
      return;
    }
    setState((s) => (s.kind === "saving" ? s : { kind: "pending" }));
    timer.current = window.setTimeout(() => void save(), PAUSE_MS);
  }, [json, options.problem, save]);

  // Has anybody saved this draft since this tab last did?
  const check = useCallback(async () => {
    const url = o.current.versionUrl;
    if (!url || baseline.current === null || stopped.current || paused.current || inFlight.current) return;
    const theirs = await latest(url);
    if (!theirs || baseline.current === null || stopped.current || paused.current || inFlight.current) return;
    if (theirs.status !== "draft") {
      if (isDirty()) {
        stopped.current = true;
        window.clearTimeout(timer.current);
        setState({ kind: "published", publishedAt: theirs.publishedAt ?? null });
      } else {
        o.current.reload();
      }
      return;
    }
    if (theirs.revision <= revision.current) return;
    if (isDirty()) {
      stopped.current = true;
      window.clearTimeout(timer.current);
      setState({ kind: "conflict", savedByName: theirs.savedByName, savedAt: theirs.savedAt });
    } else {
      // Nothing here to lose: take theirs, and say so.
      caughtUp.current = { savedByName: theirs.savedByName, savedAt: theirs.savedAt };
      o.current.reload();
    }
  }, []);

  // Looking for saves from elsewhere: the same browser's other tabs say
  // so at once; another person's are found on coming back to the tab or
  // every half minute.
  const versionUrl = options.versionUrl;
  useEffect(() => {
    if (!versionUrl) return;
    const bc = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(`nmbm-draft:${versionUrl}`);
    channel.current = bc;
    if (bc) bc.onmessage = () => void check();
    // Coming back after a save that didn't go through, usually from signing
    // in again in another tab: try it again before anything else.
    const onFocus = () => {
      if (failed.current && isDirty()) void save();
      else void check();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") onFocus();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    const every = window.setInterval(() => {
      if (document.visibilityState === "visible") void check();
    }, CHECK_MS);
    return () => {
      bc?.close();
      channel.current = null;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(every);
    };
  }, [versionUrl, check, save]);

  // Leaving with something unsaved: the browser asks first.
  const unsaved = state.kind !== "idle" && state.kind !== "saved";
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  // Leaving inside the app (a breadcrumb, the menu) mid-pause: send what
  // there is. Nothing waits for the answer; a refusal is the same as the
  // next tab's clash, found when the draft is opened again.
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      const url = o.current.saveUrl;
      const body = current.current;
      if (!url || body === null || !isDirty() || stopped.current || paused.current || o.current.problem || inFlight.current) return;
      const sent = JSON.stringify({ ...JSON.parse(body), revision: revision.current });
      void fetch(url, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: sent,
        keepalive: sent.length < KEEPALIVE_MAX,
      }).catch(() => undefined);
    },
    [],
  );

  // Before publishing, or switching to another version: everything typed
  // saved first, and the revision that was saved. Throws when it can't
  // be, so publishing never goes ahead on a copy the person hasn't seen.
  const flush = useCallback(async (): Promise<number | undefined> => {
    if (baseline.current === null) return undefined;
    window.clearTimeout(timer.current);
    if (stopped.current) throw new ApiError(409, "Sort out the other copy of this draft first: see the message beside Publish.");
    if (isDirty() && o.current.problem) throw new ApiError(422, `Your latest changes can't be saved yet: ${o.current.problem}`);
    if (!(await save())) throw new ApiError(409, "Your latest changes couldn't be saved, so nothing else was done. See the message beside Publish.");
    return revision.current;
  }, [save]);

  // The clash: keep this tab's copy (saving it over theirs), or take theirs.
  const keepMine = useCallback(async () => {
    const url = o.current.versionUrl;
    const theirs = url ? await latest(url) : null;
    if (!theirs) {
      setState({ kind: "error", message: "The server couldn't be reached", retrying: false });
      return;
    }
    if (theirs.status !== "draft") {
      setState({ kind: "published", publishedAt: theirs.publishedAt ?? null });
      return;
    }
    revision.current = theirs.revision;
    stopped.current = false;
    await save();
  }, [save]);

  // Still stopped until the other copy has loaded (reset): what's typed here
  // must not go out on the way.
  const takeTheirs = useCallback(() => {
    o.current.reload();
  }, []);

  const retry = useCallback(() => {
    retries.current = 0;
    void save();
  }, [save]);

  // Hold autosaving while the page ends the draft itself: once this
  // resolves nothing is on its way to the server. Returns what the server
  // holds (0 when it was never saved) and a way to carry on if ending it
  // didn't work.
  const pause = useCallback(async () => {
    paused.current = true;
    window.clearTimeout(timer.current);
    while (inFlight.current) await inFlight.current;
    window.clearTimeout(timer.current);
    return {
      revision: revision.current,
      resume: () => {
        paused.current = false;
        if (isDirty() && !stopped.current) void save();
      },
    };
  }, [save]);

  return { state, reset, flush, pause, keepMine, takeTheirs, retry };
}

export type DraftAutosave = ReturnType<typeof useDraftAutosave>;

// The first reason a builder's list can't be saved yet, from the same
// schema the server checks it against, in the builder's words. `nameOf`
// says what the item at an index is called on the page.
export function saveProblem(
  result: { success: true } | { success: false; error: { issues: { path: (string | number)[]; message: string }[] } },
  nameOf: (index: number) => string,
): string | null {
  if (result.success) return null;
  const issue = result.error.issues[0];
  const at = issue.path.findIndex((p) => typeof p === "number");
  if (at < 0) return issue.message;
  const name = nameOf(issue.path[at] as number);
  const field = issue.path.slice(at + 1).join(".");
  if (field === "prompt" || field === "title") return `${name} needs its wording`;
  const option = /^options\.(\d+)\./.exec(field);
  if (option) return `option ${Number(option[1]) + 1} of ${name} needs a label`;
  if (field.startsWith("showIf")) return `the rule on ${name} isn't finished`;
  return `${name}: ${issue.message}`;
}
