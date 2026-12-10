import { useState } from "react";
import { api, ApiError } from "../lib/api.js";
import type { IssuedKioskCode, IssuedLink, KioskStatus } from "../lib/types.js";

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

// Read aloud as two halves: "K7M, 4QP".
const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

// The kiosk code, shown this once. The worker reads it to the client at
// the tablet, or types it in themselves — or hands over the device
// they're holding, which signs them out first.
export function KioskHandover({
  issued,
  onDone,
}: {
  issued: IssuedKioskCode;
  onDone: () => void;
}) {
  const kioskUrl = `${window.location.origin}/kiosk`;

  function handOver() {
    if (
      !window.confirm(
        "Hand this device to the client? You'll be signed out here, and the kiosk opens with the code already in. Sign in again when you get it back.",
      )
    )
      return;
    // Replace, not push: the page with the record on it doesn't stay in
    // this tab's history. The code travels in the fragment, which never
    // reaches the server or its logs, and the kiosk page strips it from
    // the address at once. Entering it signs this browser out.
    window.location.replace(`/kiosk#code=${issued.code}`);
  }

  return (
    <div className="mt-3 nmbm-alert nmbm-alert--warn">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-ds-ink">Kiosk code</h3>
        <p
          className="mt-2 whitespace-nowrap font-mono text-3xl font-semibold tracking-[0.25em] text-ds-ink"
          aria-label={issued.code.split("").join(" ")}
        >
          {spaced(issued.code)}
        </p>
        <ul className="mt-3 list-disc pl-5 text-xs text-ds-muted">
          <li>
            On the kiosk tablet (<span className="font-mono">{kioskUrl}</span>),
            enter this code. The client then sees this one form and nothing
            else.
          </li>
          <li>
            Works once, until {time(issued.codeExpiresAt)}. Shown only now —
            make a new one if it's lost.
          </li>
          <li>
            The kiosk locks itself if left alone. Answers are kept; a new code
            carries on.
          </li>
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            onClick={onDone}
            className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
          >
            Done
          </button>
          <button
            onClick={handOver}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
          >
            Hand this device over instead
          </button>
        </div>
      </div>
    </div>
  );
}

const STATE_TEXT: Record<KioskStatus["state"], string> = {
  waiting: "Kiosk code waiting, until",
  code_expired: "Kiosk code ran out before it was used",
  in_use: "On the kiosk now",
  timed_out: "Kiosk locked after no activity · answers kept",
  ended: "Kiosk session ended · answers kept",
  submitted: "Sent in at the kiosk",
};

// Where a form stands on the kiosk, and what the worker can do: a new
// code, end the session, or — for a form the client is filling in
// themselves some other way — put it on the kiosk.
export function KioskStatusLine({
  path,
  kiosk,
  hasLink,
  canManage,
  onIssued,
  onLinkIssued,
  onChanged,
  onError,
}: {
  // The form's or intake's own route: /api/assessments/:id or
  // /api/intakes/:id. Both take the same kiosk and link actions.
  path: string;
  kiosk: KioskStatus | null;
  hasLink: boolean;
  canManage: boolean;
  onIssued: (issued: IssuedKioskCode) => void;
  onLinkIssued: (issued: IssuedLink) => void;
  onChanged: () => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }
  if (!kiosk && !canManage) return null;
  const live = kiosk?.state === "waiting" || kiosk?.state === "in_use";
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ds-muted">
      {kiosk && (
        <span>
          {STATE_TEXT[kiosk.state]}
          {kiosk.state === "waiting" && ` ${time(kiosk.codeExpiresAt)}`}
        </span>
      )}
      {canManage && kiosk?.state !== "submitted" && (
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              if (
                live &&
                !window.confirm(
                  "Make a new kiosk code? The current session or code will stop working.",
                )
              )
                return;
              onIssued(
                await api<IssuedKioskCode>(
                  `${path}/kiosk`,
                  { method: "POST" },
                ),
              );
            })
          }
          className="underline underline-offset-2 hover:text-ds-ink"
        >
          {kiosk ? "New kiosk code" : "Continue on the kiosk"}
        </button>
      )}
      {canManage && kiosk && !hasLink && kiosk.state !== "submitted" && (
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              onLinkIssued(
                await api<IssuedLink>(`${path}/link`, {
                  method: "POST",
                }),
              );
            })
          }
          className="underline underline-offset-2 hover:text-ds-ink"
        >
          Send a link to finish elsewhere
        </button>
      )}
      {canManage && live && (
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              if (
                !window.confirm(
                  "End this kiosk session? Answers given so far are kept.",
                )
              )
                return;
              await api(`${path}/kiosk/end`, {
                method: "POST",
              });
              onChanged();
            })
          }
          className="nmbm-btn nmbm-btn--danger nmbm-btn--md"
        >
          End kiosk session
        </button>
      )}
    </div>
  );
}
