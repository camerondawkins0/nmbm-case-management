import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { INCOMING_REFERRAL_SOURCES, todayInOrg, type IncomingReferralSource } from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { REFERRAL_SOURCE_LABELS } from "../../lib/labels.js";
import type { IssuedPartnerLink, PartnerLink } from "../../lib/types.js";
import { PageLoading } from "../../components/page-loading.js";
import { Pill } from "../../components/flags.js";
import { DateText, Timestamp } from "../../components/dates.js";
import { CopyLine } from "../../components/participant-link.js";

// A partner is somebody else by definition.
const SOURCES = INCOMING_REFERRAL_SOURCES.filter((s) => s !== "self");

const EMPTY = { partnerName: "", sourceType: "clinic" as IncomingReferralSource, partnerContact: "", expiresOn: "" };

// The links partner agencies use to send referrals in without signing in.
// Each referral sent through one lands in Referrals in, marked as from
// that partner. A link's secret is shown once, when it's made.
export default function PartnerLinksPage() {
  const [links, setLinks] = useState<PartnerLink[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [issued, setIssued] = useState<IssuedPartnerLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showEnded, setShowEnded] = useState(false);

  const load = useCallback(() => {
    api<PartnerLink[]>("/api/partner-links")
      .then(setLinks)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the partner links"));
  }, []);
  useEffect(load, [load]);

  async function run(fn: () => Promise<IssuedPartnerLink | unknown>) {
    setBusy(true);
    setError(null);
    try {
      const result = await fn();
      if (result && typeof result === "object" && "token" in result) setIssued(result as IssuedPartnerLink);
      load();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const ok = await run(() =>
      api<IssuedPartnerLink>("/api/partner-links", {
        method: "POST",
        body: JSON.stringify({
          partnerName: form.partnerName,
          sourceType: form.sourceType,
          partnerContact: form.partnerContact,
          expiresOn: form.expiresOn,
        }),
      }),
    );
    if (ok) {
      setForm(EMPTY);
      setAdding(false);
    }
  }

  if (error && !links) return <p className="nmbm-alert nmbm-alert--alert">{error}</p>;
  if (!links) return <PageLoading />;

  const live = links.filter((l) => l.state === "live");
  const ended = links.filter((l) => l.state !== "live");
  const set = (key: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm({ ...form, [key]: e.target.value });

  return (
    <div className="ds-record">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="ds-display">Partner links</h1>
        {!adding && !issued && (
          <button onClick={() => setAdding(true)} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
            New partner link
          </button>
        )}
      </div>
      <p className="mt-1 text-sm text-ds-muted">
        A link a partner agency uses to refer someone to NMBM without signing in. What they send lands in{" "}
        <Link to="/referrals-in" className="underline underline-offset-2">
          Referrals in
        </Link>{" "}
        for intake to work, marked as from that partner. Anyone holding a link can send referrals with it, so give each partner
        their own, and revoke one that goes somewhere it shouldn't.
      </p>

      {error && <p className="nmbm-alert nmbm-alert--alert mt-4">{error}</p>}

      {issued && <Handover issued={issued} onDone={() => setIssued(null)} />}

      {adding && (
        <form onSubmit={create} className="nmbm-card nmbm-card--dense mt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              Partner
              <input required value={form.partnerName} onChange={set("partnerName")} placeholder="e.g. Harbor Community Clinic" className="nmbm-control" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Counts as
              <select value={form.sourceType} onChange={set("sourceType")} className="nmbm-control">
                {SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {REFERRAL_SOURCE_LABELS[s]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Who to tell what happened (optional)
              <input value={form.partnerContact} onChange={set("partnerContact")} placeholder="Name, phone or email" className="nmbm-control" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Last day it works (optional)
              <input type="date" min={todayInOrg()} value={form.expiresOn} onChange={set("expiresOn")} className="nmbm-control" />
            </label>
          </div>
          <div className="mt-3 flex gap-2">
            <button type="submit" disabled={busy} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
              Make the link
            </button>
            <button type="button" onClick={() => setAdding(false)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Cancel
            </button>
          </div>
        </form>
      )}

      <section className="mt-6">
        <h2 className="ds-section-heading">Working</h2>
        {live.length === 0 ? (
          <p className="mt-2 text-sm text-ds-muted">No partner has a working link.</p>
        ) : (
          <ul className="ds-list mt-2">
            {live.map((l) => (
              <LinkRow key={l.id} link={l} busy={busy} run={run} />
            ))}
          </ul>
        )}
      </section>

      {ended.length > 0 && (
        <section className="mt-6">
          <button onClick={() => setShowEnded(!showEnded)} className="ds-section-heading underline-offset-2 hover:underline">
            {showEnded ? "Hide" : "Show"} revoked and expired ({ended.length})
          </button>
          {showEnded && (
            <ul className="ds-list mt-2">
              {ended.map((l) => (
                <LinkRow key={l.id} link={l} busy={busy} run={run} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function LinkRow({
  link: l,
  busy,
  run,
}: {
  link: PartnerLink;
  busy: boolean;
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
}) {
  return (
    <li className="px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-ds-ink">{l.partnerName}</span>
        {l.state === "live" && <Pill tone="ok">{l.expiresOn ? <>works through <DateText value={l.expiresOn} /></> : "working"}</Pill>}
        {l.state === "expired" && <Pill tone="muted">expired</Pill>}
        {l.state === "revoked" && <Pill tone="muted">revoked</Pill>}
      </div>
      <p className="mt-0.5 text-xs text-ds-muted">
        {REFERRAL_SOURCE_LABELS[l.sourceType]}
        {l.partnerContact && ` · ${l.partnerContact}`} · made by {l.createdByName} on <Timestamp at={l.createdAt} />
        {l.revokedAt && (
          <>
            {" "}
            · revoked <Timestamp at={l.revokedAt} />
          </>
        )}
      </p>
      <p className="mt-0.5 text-xs text-ds-secondary">
        {l.referralCount === 0 ? (
          "No referrals sent yet."
        ) : (
          <>
            {l.referralCount} referral{l.referralCount === 1 ? "" : "s"} sent, the last on <Timestamp at={l.lastReferralAt!} />.
          </>
        )}
      </p>
      {l.state !== "revoked" && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Make a new link for ${l.partnerName}? The one they have now stops working straight away.`)) return;
              void run(() => api(`/api/partner-links/${l.id}/replace`, { method: "POST" }));
            }}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
          >
            Replace link
          </button>
          <button
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Revoke ${l.partnerName}'s link? It stops working straight away, and can't be turned back on.`)) return;
              void run(() => api(`/api/partner-links/${l.id}/revoke`, { method: "POST" }));
            }}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
          >
            Revoke
          </button>
        </div>
      )}
    </li>
  );
}

// The link, shown this once. The database keeps only a hash of it.
function Handover({ issued, onDone }: { issued: IssuedPartnerLink; onDone: () => void }) {
  const url = `${window.location.origin}/refer/${issued.token}`;
  return (
    <div className="nmbm-alert nmbm-alert--warn mt-4">
      {/* One column inside the alert, which otherwise lays its children
          out side by side and squeezes the link to a few characters. */}
      <div className="w-full">
      <h2 className="text-sm font-semibold text-ds-ink">Send this to {issued.link.partnerName}</h2>
      <p className="mt-1 text-sm text-ds-secondary">
        Shown once: it can't be looked up again. If it's lost, replace it, and the old one stops working.
      </p>
      <div className="mt-3">
        <CopyLine label="Referral link" value={url} />
      </div>
      <ul className="mt-3 list-disc pl-5 text-xs text-ds-muted">
        <li>Send it from your NMBM account to the person at the partner who makes referrals.</li>
        <li>
          {issued.link.expiresOn ? (
            <>
              Works through <DateText value={issued.link.expiresOn} />, or until it's revoked.
            </>
          ) : (
            "Works until it's revoked."
          )}
        </li>
      </ul>
      <button onClick={onDone} className="nmbm-btn nmbm-btn--dark nmbm-btn--md mt-4">
        I've copied it
      </button>
      </div>
    </div>
  );
}
