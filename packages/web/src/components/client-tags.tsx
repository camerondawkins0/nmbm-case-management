import { useState } from "react";
import { Link } from "react-router-dom";
import { CLIENT_TAG_STATE_LABELS, todayInOrg } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { useConfigLists } from "../lib/config.js";
import type { ClientTag, TagChip } from "../lib/types.js";
import { DateText } from "./dates.js";

// Client tags: the contract or funded program a client is served under.
// Chips on the Clients list and the record's heading; the dates and the
// changes on the record's Case tab.

export function TagChips({ tags, className = "" }: { tags: TagChip[]; className?: string }) {
  if (tags.length === 0) return null;
  return (
    <div className={`flex flex-wrap gap-1 ${className}`} aria-label="Tags">
      {tags.map((t) => (
        <span key={t.id} className="ds-tag">
          {t.label}
        </span>
      ))}
    </div>
  );
}

function Period({ tag }: { tag: Pick<ClientTag, "startsOn" | "endsOn"> }) {
  if (!tag.startsOn && !tag.endsOn) return <>No dates</>;
  return (
    <>
      {tag.startsOn ? (
        <>
          From <DateText value={tag.startsOn} />
        </>
      ) : (
        "Until"
      )}
      {tag.endsOn && (
        <>
          {tag.startsOn ? " to " : " "}
          <DateText value={tag.endsOn} />
        </>
      )}
    </>
  );
}

export function ClientTagsSection({
  participantId,
  tags,
  editable,
  isAdmin,
  onChanged,
}: {
  participantId: string;
  tags: ClientTag[];
  // participants.tag, and the record the caller's to change.
  editable: boolean;
  // Can keep the list in Settings: told where, when it's empty.
  isAdmin: boolean;
  onChanged: (message: string) => void;
}) {
  const options = useConfigLists(editable)?.client_tags ?? [];
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = tags.filter((t) => t.state !== "ended");
  const ended = tags.filter((t) => t.state === "ended");

  async function remove(tag: ClientTag) {
    setError(null);
    try {
      await api(`/api/participant-tags/${tag.id}/remove`, { method: "POST" });
      setRemoving(null);
      onChanged(`"${tag.label}" removed.`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not remove the tag");
    }
  }

  const row = (tag: ClientTag) => (
    <li key={tag.id} className="border-t border-ds-border py-2 first:border-t-0">
      {editing === tag.id ? (
        <TagForm
          tag={tag}
          options={options}
          submitLabel="Save dates"
          onCancel={() => setEditing(null)}
          onSubmit={async (body) => {
            await api(`/api/participant-tags/${tag.id}`, {
              method: "PATCH",
              body: JSON.stringify({ startsOn: body.startsOn, endsOn: body.endsOn }),
            });
            setEditing(null);
            onChanged(`Dates changed on "${tag.label}".`);
          }}
        />
      ) : (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <span className={tag.state === "current" ? "ds-tag" : "ds-tag ds-tag--none"}>{tag.label}</span>
            {tag.state !== "current" && (
              <span className="nmbm-pill nmbm-pill--muted ml-2">{CLIENT_TAG_STATE_LABELS[tag.state]}</span>
            )}
            {tag.tagRetired && <span className="ml-2 text-xs text-ds-muted">(retired in Settings)</span>}
            <p className="mt-1 text-xs text-ds-secondary">
              <Period tag={tag} />
              {tag.addedByName && ` · added by ${tag.addedByName}`}
            </p>
          </div>
          {editable && (
            <span className="flex gap-1.5">
              <button type="button" onClick={() => setEditing(tag.id)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                Dates<span className="nmbm-sr"> for {tag.label}</span>
              </button>
              <button type="button" onClick={() => setRemoving(tag.id)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                Remove<span className="nmbm-sr"> {tag.label}</span>
              </button>
            </span>
          )}
          {removing === tag.id && (
            <div className="nmbm-alert nmbm-alert--warn mt-2 w-full flex-wrap items-center" role="alertdialog" aria-label={`Remove ${tag.label}`}>
              <p className="flex-1">
                Remove “{tag.label}”? It comes off the record and out of reports. If the client was under it and it has ended, give it an end date
                instead.
              </p>
              <span className="flex gap-2">
                <button type="button" onClick={() => remove(tag)} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
                  Remove
                </button>
                <button type="button" onClick={() => setRemoving(null)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                  Keep
                </button>
              </span>
            </div>
          )}
        </div>
      )}
    </li>
  );

  return (
    <section className="nmbm-card nmbm-card--dense">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="ds-section-heading">Contracts and programs</h2>
        {editable && !adding && options.length > 0 && (
          <button type="button" onClick={() => setAdding(true)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            Add a tag
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-ds-muted">What the client is served under. Not the classes on the Programs page.</p>
      {error && <p className="mt-2 text-sm text-state-alert">{error}</p>}
      {adding && (
        <TagForm
          options={options}
          submitLabel="Add tag"
          onCancel={() => setAdding(false)}
          onSubmit={async (body) => {
            await api(`/api/participants/${participantId}/tags`, { method: "POST", body: JSON.stringify(body) });
            setAdding(false);
            onChanged(`"${options.find((o) => o.id === body.tagId)?.label ?? "Tag"}" added.`);
          }}
        />
      )}
      {editable && options.length === 0 && (
        <p className="mt-2 text-sm text-ds-muted">
          No tags have been set up yet.{" "}
          {isAdmin ? (
            <Link to="/admin/settings?tab=client-tags" className="underline underline-offset-2">
              Add them in Settings
            </Link>
          ) : (
            "An administrator adds them in Settings."
          )}
        </p>
      )}
      {live.length > 0 ? (
        <ul className="mt-2 text-sm">{live.map(row)}</ul>
      ) : (
        !adding && <p className="mt-2 text-sm text-ds-muted">No current tags.</p>
      )}
      {ended.length > 0 && (
        <div className="mt-2">
          <button type="button" onClick={() => setShowEnded((v) => !v)} className="text-xs text-ds-muted underline underline-offset-2">
            {showEnded ? "Hide" : "Show"} {ended.length} ended
          </button>
          {showEnded && <ul className="mt-1 text-sm">{ended.map(row)}</ul>}
        </div>
      )}
    </section>
  );
}

type TagBody = { tagId: string; startsOn: string | null; endsOn: string | null };

function TagForm({
  tag,
  options,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  // Set when changing an existing tag's dates; the tag itself is fixed.
  tag?: ClientTag;
  options: { id: string; label: string; description: string | null }[];
  submitLabel: string;
  onSubmit: (body: TagBody) => Promise<void>;
  onCancel: () => void;
}) {
  const [tagId, setTagId] = useState(tag?.tagId ?? "");
  const [startsOn, setStartsOn] = useState(tag?.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(tag?.endsOn ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = options.find((o) => o.id === tagId);

  return (
    <form
      className="ds-inset mt-3 flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await onSubmit({ tagId, startsOn: startsOn || null, endsOn: endsOn || null });
        } catch (err) {
          setError(err instanceof ApiError ? err.message : "Could not save the tag");
        } finally {
          setBusy(false);
        }
      }}
    >
      {tag ? (
        <p className="text-sm font-medium">{tag.label}</p>
      ) : (
        <label className="ds-field">
          Tag
          <select required value={tagId} onChange={(e) => setTagId(e.target.value)} className="nmbm-control">
            <option value="">Choose a tag…</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          {chosen?.description && <span className="text-xs font-normal text-ds-muted">{chosen.description}</span>}
        </label>
      )}
      <div className="flex flex-wrap gap-3">
        <label className="ds-field w-fit">
          Starts (optional)
          <input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} className="nmbm-control" />
        </label>
        <label className="ds-field w-fit">
          Ends (optional)
          <input type="date" value={endsOn} min={startsOn || undefined} onChange={(e) => setEndsOn(e.target.value)} className="nmbm-control" />
        </label>
      </div>
      <p className="text-xs text-ds-muted">
        Leave the dates blank if the contract has no term. A tag counts as current from its start to its end, both days included
        {startsOn && startsOn > todayInOrg() ? "; this one will show as upcoming until it starts." : "."}
      </p>
      {error && <p className="text-sm text-state-alert">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy || !tagId} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
          {busy ? "Saving…" : submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
          Cancel
        </button>
      </div>
    </form>
  );
}
