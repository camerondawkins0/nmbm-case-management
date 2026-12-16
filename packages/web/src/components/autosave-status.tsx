import { formatWhen } from "./dates.js";
import type { DraftAutosave } from "../lib/draft-autosave.js";

// Where a builder's draft has got to, beside Publish: saved, saving,
// not saved yet and why, or another copy to sort out. Announced politely
// to a screen reader, so a clash is heard without moving focus.
export function AutosaveStatus({ autosave }: { autosave: DraftAutosave }) {
  const { state } = autosave;
  const by = (name: string | null) => (name ? ` by ${name}` : "");
  const at = (when: string | null) => (when ? ` at ${formatWhen(when)}` : "");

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
              ? `All changes saved${at(state.savedAt)}`
              : "Changes save as you go"}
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
          Not saved: {state.message}
          {state.retrying ? " Trying again…" : ""}
          <button onClick={autosave.retry} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            Try again now
          </button>
        </span>
      );
      break;
    case "conflict":
      body = (
        <div className="nmbm-alert nmbm-alert--warn flex w-full flex-col gap-2 text-sm">
          <p>
            This draft was saved{by(state.savedByName)}
            {at(state.savedAt)} in another tab or window, after you opened it here. Your changes since then aren't saved,
            and nothing more will be until you choose.
          </p>
          <div className="flex flex-wrap gap-2">
            <button onClick={autosave.takeTheirs} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
              Load the other copy (lose my changes)
            </button>
            <button onClick={() => void autosave.keepMine()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
              Keep mine (replace the other copy)
            </button>
          </div>
        </div>
      );
      break;
    case "published":
      body = (
        <div className="nmbm-alert nmbm-alert--warn flex w-full flex-col gap-2 text-sm">
          <p>
            This version was published{at(state.publishedAt)} in another tab or window, so your latest changes here weren't
            saved and can't be. Copy anything you need, then reload to see what was published and start a new draft from it.
          </p>
          <div>
            <button onClick={autosave.takeTheirs} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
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
