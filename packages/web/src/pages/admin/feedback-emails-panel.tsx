import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import { Timestamp } from "../../components/dates.js";

type Recipients = {
  // The address mail goes out from; null until email is set up.
  sender: string | null;
  domain: string | null;
  recipients: { id: string; email: string; addedAt: string; addedByName: string }[];
};

// Who is emailed when somebody uses "Report an issue".
export function FeedbackEmailsPanel() {
  const [data, setData] = useState<Recipients | null>(null);
  const [email, setEmail] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "alert"; text: string } | null>(null);

  const load = useCallback(async () => {
    setData(await api<Recipients>("/api/admin/feedback-recipients"));
  }, []);
  useEffect(() => {
    load().catch((e) => setMessage({ tone: "alert", text: e instanceof ApiError ? e.message : "Could not load the addresses" }));
  }, [load]);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      const text = await fn();
      await load();
      setMessage({ tone: "ok", text });
      return true;
    } catch (e) {
      setMessage({ tone: "alert", text: e instanceof ApiError ? e.message : "That didn't work. Try again." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const address = email.trim().toLowerCase();
    const ok = await run(async () => {
      await api("/api/admin/feedback-recipients", { method: "POST", body: JSON.stringify({ email: address }) });
      return `${address} will be emailed each new report.`;
    });
    if (ok) setEmail("");
  }

  return (
    <section className="nmbm-card nmbm-card--dense max-w-3xl">
      <h2 className="ds-section-heading">Feedback emails</h2>
      <p className="mt-1 text-sm text-ds-muted">
        When someone sends a report from "Report an issue", these addresses get an email with who sent it, the category, the
        subject and everything they wrote. Replying to it writes to that person.
        {data?.domain && ` Only @${data.domain} addresses can be added, because a report can name a client.`}
      </p>

      {data && !data.sender && (
        <p className="nmbm-alert nmbm-alert--warn mt-3">
          Email isn't set up on this system yet, so nothing is sent. Addresses added here start receiving reports once it is.
          Reports still reach the feedback queue.
        </p>
      )}
      {message && (
        <p role={message.tone === "alert" ? "alert" : "status"} className={`nmbm-alert nmbm-alert--${message.tone} mt-3`}>
          {message.text}
        </p>
      )}

      {data && (
        <>
          {data.recipients.length === 0 ? (
            <p className="mt-3 text-sm text-ds-muted">Nobody is emailed yet.</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-2">
              {data.recipients.map((r) => (
                <li key={r.id} className="ds-row flex flex-wrap items-center gap-3">
                  <span className="min-w-0 flex-1 break-words">
                    <span className="block text-sm font-medium text-ds-ink">{r.email}</span>
                    <span className="block text-xs text-ds-muted">
                      Added by {r.addedByName}, <Timestamp at={r.addedAt} />
                    </span>
                  </span>
                  {removing === r.id ? (
                    <span className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          await run(async () => {
                            await api(`/api/admin/feedback-recipients/${r.id}/remove`, { method: "POST" });
                            return `${r.email} won't be emailed any more.`;
                          });
                          setRemoving(null);
                        }}
                        className="nmbm-btn nmbm-btn--danger nmbm-btn--sm"
                      >
                        Yes, stop emailing them
                      </button>
                      <button type="button" onClick={() => setRemoving(null)} className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm">
                        Keep
                      </button>
                    </span>
                  ) : (
                    <button type="button" onClick={() => setRemoving(r.id)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                      Remove<span className="nmbm-sr"> {r.email}</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          <form onSubmit={add} className="mt-4 flex flex-wrap items-end gap-3">
            <label className="ds-field min-w-0 flex-1">
              Email address
              <input
                type="email"
                required
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={data.domain ? `name@${data.domain}` : undefined}
                className="nmbm-control"
              />
            </label>
            <button type="submit" disabled={busy} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
              Add
            </button>
          </form>

          {data.sender && data.recipients.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const { sentTo } = await api<{ sentTo: string[] }>("/api/admin/feedback-recipients/test", { method: "POST" });
                    return `Test sent to ${sentTo.join(", ")}.`;
                  })
                }
                className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
              >
                Send a test email
              </button>
              <span className="text-xs text-ds-muted">Sent from {data.sender}</span>
            </div>
          )}
        </>
      )}
    </section>
  );
}
