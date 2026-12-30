import { useState } from "react";
import { formatPhone, type SupportPeople, type SupportPerson } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import type { ParticipantConsent } from "../lib/types.js";
import { PhoneLink } from "./contact-links.js";
import { Timestamp } from "./dates.js";
import { Pill } from "./flags.js";

// The people a client wants involved in their care, each with the release
// that lets NMBM talk to them. The emergency contact, in the client's
// details, is who to call; it isn't permission to tell them anything.
export function SupportPeopleSection({
  participantId,
  support,
  consents,
  editable,
  onChanged,
}: {
  participantId: string;
  support: SupportPeople;
  consents: ParticipantConsent[];
  editable: boolean;
  onChanged: (message: string) => void;
}) {
  // "new", or the id of the one being changed.
  const [open, setOpen] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(url: string, method: string, body: unknown, message: string) {
    setBusy(true);
    setError(null);
    try {
      await api(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      setOpen(null);
      setRemoving(null);
      onChanged(message);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  const form = (person: SupportPerson | null) => (
    <PersonForm
      person={person}
      releases={consents.filter((c) => c.type === "release_of_information" && (c.status === "active" || c.id === person?.consentId))}
      busy={busy}
      onCancel={() => setOpen(null)}
      onSubmit={(body) =>
        person
          ? send(`/api/support-people/${person.id}`, "PATCH", body, `${person.name} saved.`)
          : send(`/api/participants/${participantId}/support-people`, "POST", body, "Support person added.")
      }
    />
  );

  return (
    <section className="nmbm-card nmbm-card--dense mt-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="ds-section-heading">Support People</h2>
        {editable && open !== "new" && (
          <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" onClick={() => setOpen("new")}>
            Add
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-ds-muted">Family or others the client wants involved, and the release that lets staff talk to them.</p>
      {error && <p className="mt-2 text-sm text-state-alert">{error}</p>}
      {open === "new" && form(null)}
      {support.people.length === 0 && open !== "new" && (
        <p className="mt-2 text-sm text-ds-muted">
          {support.noneRecordedAt ? (
            <>
              The client has nobody they want involved, as of <Timestamp at={new Date(support.noneRecordedAt).toISOString()} />.
            </>
          ) : (
            "Nobody listed."
          )}
          {editable && (
            <button
              type="button"
              className="ds-text-btn ml-2"
              disabled={busy}
              onClick={() =>
                void send(
                  `/api/participants/${participantId}/support-people/none`,
                  "PUT",
                  { none: !support.noneRecordedAt },
                  support.noneRecordedAt ? "Taken back." : "Recorded: nobody they want involved.",
                )
              }
            >
              {support.noneRecordedAt ? "Take that back" : "They have nobody they want involved"}
            </button>
          )}
        </p>
      )}
      <ul className="mt-2 flex flex-col">
        {support.people.map((p) => (
          <li key={p.id} className="border-t border-ds-border py-2 text-sm first:border-t-0">
            {open === p.id ? (
              form(p)
            ) : (
              <>
                <div className="ds-cols">
                  <span>
                    <span className="font-medium text-ds-ink">{p.name}</span>
                    {p.relationship && <span className="text-ds-secondary"> ({p.relationship})</span>}
                    {p.phone && (
                      <span className="block">
                        <PhoneLink value={p.phone} />
                      </span>
                    )}
                  </span>
                  {p.releaseCurrent === null ? (
                    <Pill tone="warn">No release</Pill>
                  ) : p.releaseCurrent ? (
                    <Pill tone="ok">Release current</Pill>
                  ) : (
                    <Pill tone="alert">Release ended</Pill>
                  )}
                </div>
                {editable && (
                  <span className="mt-1 flex gap-3">
                    <button type="button" className="ds-text-btn" onClick={() => setOpen(p.id)}>
                      Edit<span className="nmbm-sr"> {p.name}</span>
                    </button>
                    <button type="button" className="ds-text-btn" onClick={() => setRemoving(p.id)}>
                      Remove<span className="nmbm-sr"> {p.name}</span>
                    </button>
                  </span>
                )}
                {removing === p.id && (
                  <div className="nmbm-alert nmbm-alert--warn mt-2 flex-wrap items-center" role="alertdialog" aria-label={`Remove ${p.name}`}>
                    <p className="flex-1">Take {p.name} off this record? Their release stays under Forms & documents until it's revoked.</p>
                    <span className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void send(`/api/support-people/${p.id}/remove`, "POST", undefined, `${p.name} removed.`)}
                        className="nmbm-btn nmbm-btn--dark nmbm-btn--sm"
                      >
                        Remove
                      </button>
                      <button type="button" onClick={() => setRemoving(null)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                        Keep
                      </button>
                    </span>
                  </div>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function PersonForm({
  person,
  releases,
  busy,
  onCancel,
  onSubmit,
}: {
  person: SupportPerson | null;
  releases: ParticipantConsent[];
  busy: boolean;
  onCancel: () => void;
  onSubmit: (body: unknown) => void;
}) {
  const [name, setName] = useState(person?.name ?? "");
  const [relationship, setRelationship] = useState(person?.relationship ?? "");
  const [phone, setPhone] = useState(formatPhone(person?.phone ?? null));
  const [consentId, setConsentId] = useState(person?.consentId ?? "");
  return (
    <form
      className="mt-3 grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ name, relationship, phone, consentId });
      }}
    >
      <label className="ds-field">
        Name
        <input required maxLength={200} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} className="nmbm-control" />
      </label>
      <label className="ds-field">
        Relationship (optional)
        <input maxLength={100} autoComplete="off" value={relationship} onChange={(e) => setRelationship(e.target.value)} placeholder="e.g. sister" className="nmbm-control" />
      </label>
      <label className="ds-field">
        Phone (optional)
        <input type="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} className="nmbm-control" />
      </label>
      <label className="ds-field">
        Release of information
        <select value={consentId} onChange={(e) => setConsentId(e.target.value)} className="nmbm-control">
          <option value="">None yet</option>
          {releases.map((c) => (
            <option key={c.id} value={c.id}>
              {c.formName}, {c.status === "active" ? `until ${c.expiresDate}` : c.status}
            </option>
          ))}
        </select>
        {releases.length === 0 && (
          <span className="text-xs font-normal text-ds-muted">Record a release under Forms & documents first, then choose it here.</span>
        )}
      </label>
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={busy} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
          {busy ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onCancel} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
          Cancel
        </button>
      </div>
    </form>
  );
}
