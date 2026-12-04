import { useState } from "react";
import { api } from "../../lib/api.js";
import type { OutsideAccount } from "../../lib/types.js";
import { Pill } from "../../components/flags.js";
import { Timestamp } from "../../components/dates.js";

// People who aren't NMBM staff, one exact address at a time — someone
// who looks after the system. Whatever roles they're given, the server
// lets them do only work that shows no client information.
export function OutsideAccounts({
  accounts,
  run,
}: {
  accounts: OutsideAccount[];
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  const open = accounts.filter((a) => !a.revokedAt);
  const removed = accounts.filter((a) => a.revokedAt);

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="ds-section-heading">Outside accounts</h2>
        {!adding && (
          <button onClick={() => setAdding(true)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
            Allow an outside account
          </button>
        )}
      </div>
      <p className="mt-1 text-sm text-ds-muted">
        People who aren't NMBM staff, such as a developer who looks after the system, by their exact address — usually
        an NMBM account made for them. Whatever roles they're given, they can only work the feedback queue, build forms,
        change permissions and read the audit log, with client details hidden. They can never see a client's record,
        manage staff or let anyone else in, and removing them here stops their access on their next click. Give them the
        Outside Maintainer role, here or by adding them above before they sign in.
      </p>

      {adding && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(() =>
              api("/api/admin/outside-accounts", { method: "POST", body: JSON.stringify({ email, note }) }),
            );
            if (ok) {
              setAdding(false);
              setEmail("");
              setNote("");
            }
          }}
          className="nmbm-card nmbm-card--dense mt-3"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              Their address
              <input
                required
                type="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@…"
                className="nmbm-control"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Who they are and why
              <input
                required
                minLength={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Developer, looks after the system"
                className="nmbm-control"
              />
            </label>
          </div>
          <div className="mt-3 flex gap-2">
            <button type="submit" className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
              Allow
            </button>
            <button type="button" onClick={() => setAdding(false)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Cancel
            </button>
          </div>
        </form>
      )}

      {open.length === 0 ? (
        !adding && <p className="mt-3 text-sm text-ds-muted">Nobody outside NMBM is listed.</p>
      ) : (
        <ul className="ds-list mt-3">
          {open.map((a) => (
            <Row key={a.id} account={a} run={run} />
          ))}
        </ul>
      )}

      {removed.length > 0 && (
        <div className="mt-3">
          <button onClick={() => setShowRemoved(!showRemoved)} className="text-sm text-ds-muted underline underline-offset-2">
            {showRemoved ? "Hide" : "Show"} removed ({removed.length})
          </button>
          {showRemoved && (
            <ul className="ds-list mt-2">
              {removed.map((a) => (
                <Row key={a.id} account={a} run={run} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function Row({ account: a, run }: { account: OutsideAccount; run: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
      <div className="min-w-0 flex-1">
        <span className="font-medium text-ds-ink">{a.email}</span>
        <span className="ml-2 text-sm text-ds-muted">{a.note}</span>
        <div className="text-xs text-ds-muted">
          Allowed by {a.createdByName}, <Timestamp at={a.createdAt} />
          {a.revokedAt && (
            <>
              {" "}
              · removed by {a.revokedByName}, <Timestamp at={a.revokedAt} />
            </>
          )}
        </div>
      </div>
      {a.revokedAt ? (
        <Pill tone="muted">Can't sign in</Pill>
      ) : (
        <>
          <Pill tone={a.signedIn ? "ok" : "muted"}>{a.signedIn ? "Has signed in" : "Not signed in yet"}</Pill>
          <button
            onClick={() => run(() => api(`/api/admin/outside-accounts/${a.id}/revoke`, { method: "POST" }))}
            className="nmbm-btn nmbm-btn--danger nmbm-btn--sm"
          >
            Remove
          </button>
        </>
      )}
    </li>
  );
}
