import { formatWhen } from "./dates.js";
import type { DraftAutosave } from "../lib/draft-autosave.js";

const by = (name: string | null) => (name ? ` by ${name}` : "");
const at = (when: string | null) => (when ? ` at ${formatWhen(when)}` : "");

// What a saved draft and an ended one are called. A note's says each time
// that the draft isn't the note: "All changes saved" there would read as
// the note being on the record.
type Words = { fresh: string; saved: (savedAt: string) => string; draft: string; ended: (publishedAt: string | null) => string };

const BUILDER_WORDS: Words = {
  fresh: "Changes save as you go",
  saved: (when) => `All changes saved${at(when)}`,
  draft: "This draft",
  ended: (when) =>
    `This version was published${at(when)} in another tab or window, so your latest changes here weren't saved and can't be. Copy anything you need, then reload to see what was published and start a new draft from it.`,
};

export const NOTE_WORDS: Words = {
  fresh: "Kept as a draft while you write",
  saved: (when) => `Draft saved${at(when)}. Only you can see it until you save the note.`,
  draft: "This note's draft",
  ended: () =>
    "This was already saved, or its draft was discarded, in another tab or window. Your latest changes here aren't saved. Copy anything you need, then reload.",
};

// Where a draft has got to, beside Publish in a builder and under a note
// being written: saved, saving, not saved yet and why, or another copy to
// sort out. Announced politely to a screen reader, so a clash is heard
// without moving focus. Its buttons say they aren't submit buttons, because
// under a note they sit inside the note's form.
export function AutosaveStatus({ autosave, words = BUILDER_WORDS }: { autosave: DraftAutosave; words?: Words }) {
  const { state } = autosave;

  let body: React.ReactNode = null;
  switch (state.kind) {
    case "idle":
      break;
    case "saved":
      body = (
        <span className="text-xs text-ds-muted">
          {state.caughtUp
            ? `Brought up to date with changes saved elsewhere${by(state.caughtUp.savedByName)}${at(state.caughtUp.savedAt)}`
            : state.savedAt
              ? words.saved(state.savedAt)
              : words.fresh}
        </span>
      );
      break;
    case "pending":
    case "saving":
      body = <span className="text-xs text-ds-muted">Saving…</span>;
      break;
    case "waiting":
      body = <span className="text-xs text-state-warn">Not saved yet: {state.problem}</span>;
      break;
    case "error":
      body = (
        <span className="flex flex-wrap items-center gap-2 text-xs text-state-alert">
          {state.signedOut ? (
            <span>
              Your latest changes aren't saved, because your session ended.{" "}
              <a href="/login" target="_blank" rel="noreferrer" className="ds-link">
                Sign in again in a new tab
              </a>
              , then come back here and they'll save.
            </span>
          ) : (
            `Not saved: ${state.message}${state.retrying ? " Trying again…" : ""}`
          )}
          <button type="button" onClick={autosave.retry} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            Try again now
          </button>
        </span>
      );
      break;
    case "conflict":
      body = (
        <div className="nmbm-alert nmbm-alert--warn flex w-full flex-col gap-2 text-sm">
          <p>
            {words.draft} was saved{by(state.savedByName)}
            {at(state.savedAt)} in another tab or window, after you opened it here. Your changes since then aren't saved,
            and nothing more will be until you choose.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={autosave.takeTheirs} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
              Load the other copy (lose my changes)
            </button>
            <button type="button" onClick={() => void autosave.keepMine()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
              Keep mine (replace the other copy)
            </button>
          </div>
        </div>
      );
      break;
    case "published":
      body = (
        <div className="nmbm-alert nmbm-alert--warn flex w-full flex-col gap-2 text-sm">
          <p>{words.ended(state.publishedAt)}</p>
          <div>
            <button type="button" onClick={autosave.takeTheirs} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
              Reload
            </button>
          </div>
        </div>
      );
      break;
  }
  return (
    // A clash takes the whole row of the bar it sits in, so its choices
    // aren't squeezed beside the buttons.
    <div role="status" aria-live="polite" className={state.kind === "conflict" || state.kind === "published" ? "basis-full" : ""}>
      {body}
    </div>
  );
}
