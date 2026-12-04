import { useState } from "react";
import { api } from "../../lib/api.js";
import type { StaffInvite } from "../../lib/types.js";
import { Pill } from "../../components/flags.js";
import { Timestamp } from "../../components/dates.js";

export type RoleChoice = { id: string; code: string; label: string; builtin: boolean };

type Draft = { email: string; displayName: string; roleCodes: string[] };

// Staff added before their first Google sign-in, with their roles chosen,
// so they land in a working account instead of the no-role holding page.
export function StaffInvites({
  invites,
  domain,
  roles,
  run,
}: {
  invites: StaffInvite[];
  domain: string | null;
  roles: RoleChoice[];
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <section className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="ds-section-heading">Waiting for their first sign-in</h2>
        {!adding && (
          <button
            onClick={() => {
              setEditing(null);
              setAdding(true);
            }}
            className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
          >
            Add staff
          </button>
        )}
      </div>
      <p className="mt-1 text-sm text-ds-muted">
        Add someone by their {domain ? `@${domain}` : "Workspace"} address and choose their roles. The first time they sign
        in with Google, their account is made with those roles already given. Nothing is sent to them, so tell them the
        address of this site.
      </p>

      {adding && (
        <InviteForm
          domain={domain}
          roles={roles}
          initial={{ email: "", displayName: "", roleCodes: [] }}
          submitLabel="Add"
          onCancel={() => setAdding(false)}
          onSubmit={async (draft) => {
            const ok = await run(() =>
              api("/api/admin/staff-invites", {
                method: "POST",
                body: JSON.stringify({ ...draft, displayName: draft.displayName || null }),
              }),
            );
            if (ok) setAdding(false);
          }}
        />
      )}

      {invites.length === 0 ? (
        !adding && <p className="mt-3 text-sm text-ds-muted">Nobody is waiting.</p>
      ) : (
        <ul className="ds-tiles ds-tiles--wide mt-3">
          {invites.map((invite) => (
            <li key={invite.id} className="nmbm-card nmbm-card--dense">
              {editing === invite.id ? (
                <InviteForm
                  domain={domain}
                  roles={roles}
                  initial={{
                    email: invite.email,
                    displayName: invite.displayName ?? "",
                    // A role retired since is left off: it can't be given,
                    // and saving can't add it back.
                    roleCodes: invite.roles.filter((r) => !r.retired).map((r) => r.code),
                  }}
                  submitLabel="Save"
                  bare
                  onCancel={() => setEditing(null)}
                  onSubmit={async (draft) => {
                    const ok = await run(() =>
                      api(`/api/admin/staff-invites/${invite.id}`, {
                        method: "PATCH",
                        body: JSON.stringify({ ...draft, displayName: draft.displayName || null }),
                      }),
                    );
                    if (ok) setEditing(null);
                  }}
                />
              ) : (
                <>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-medium text-ds-ink">{invite.displayName ?? invite.email}</span>
                      {invite.displayName && <span className="ml-2 text-sm text-ds-muted">{invite.email}</span>}
                    </div>
                    <Pill tone="muted">Not signed in yet</Pill>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {invite.roles.map((role) => (
                      <span
                        key={role.code}
                        className={`inline-flex items-center rounded px-2 py-0.5 text-xs ${
                          role.retired ? "bg-ds-subtle text-ds-muted line-through" : "bg-ds-subtle text-ds-ink"
                        }`}
                        title={role.retired ? "Retired since — won't be given" : undefined}
                      >
                        {role.label}
                      </span>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-ds-muted">
                      Added by {invite.createdByName}, <Timestamp at={invite.createdAt} />
                    </span>
                    <button
                      onClick={() => {
                        setAdding(false);
                        setEditing(invite.id);
                      }}
                      className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm ml-auto"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => run(() => api(`/api/admin/staff-invites/${invite.id}/withdraw`, { method: "POST" }))}
                      className="nmbm-btn nmbm-btn--danger nmbm-btn--sm"
                    >
                      Remove
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function InviteForm({
  domain,
  roles,
  initial,
  submitLabel,
  bare = false,
  onCancel,
  onSubmit,
}: {
  domain: string | null;
  roles: RoleChoice[];
  initial: Draft;
  submitLabel: string;
  bare?: boolean;
  onCancel: () => void;
  onSubmit: (draft: Draft) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const toggle = (code: string) =>
    setDraft((d) => ({
      ...d,
      roleCodes: d.roleCodes.includes(code) ? d.roleCodes.filter((c) => c !== code) : [...d.roleCodes, code],
    }));

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await onSubmit(draft);
        } finally {
          setBusy(false);
        }
      }}
      className={bare ? "" : "nmbm-card nmbm-card--dense mt-3"}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          Google address
          <input
            required
            type="email"
            autoComplete="off"
            value={draft.email}
            onChange={(e) => setDraft({ ...draft, email: e.target.value })}
            placeholder={domain ? `name@${domain}` : "name@…"}
            className="nmbm-control"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Name (optional, until Google gives theirs)
          <input
            value={draft.displayName}
            onChange={(e) => setDraft({ ...draft, displayName: e.target.value })}
            className="nmbm-control"
          />
        </label>
      </div>
      <fieldset className="mt-3">
        <legend className="text-sm">Roles they'll have</legend>
        {[true, false].map((builtin) => {
          const choices = roles.filter((r) => r.builtin === builtin);
          return (
            choices.length > 0 && (
              <div key={String(builtin)} className="mt-2">
                <p className="text-xs text-ds-muted">{builtin ? "Built-in roles" : "Added roles"}</p>
                <div className="mt-1 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                  {choices.map((r) => (
                    <label key={r.code} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={draft.roleCodes.includes(r.code)}
                        onChange={() => toggle(r.code)}
                        className="h-4 w-4"
                      />
                      {r.label}
                    </label>
                  ))}
                </div>
              </div>
            )
          );
        })}
      </fieldset>
      <div className="mt-3 flex gap-2">
        <button
          type="submit"
          disabled={busy || draft.roleCodes.length === 0}
          className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
        >
          {submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
          Cancel
        </button>
      </div>
    </form>
  );
}
