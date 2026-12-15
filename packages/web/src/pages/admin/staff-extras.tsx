import { useEffect, useMemo, useRef, useState } from "react";
import { EXTRA_PERMISSION_EFFECTS, PERMISSION_INFO, PERMISSIONS, todayInOrg, type Permission } from "@nmbm/shared";
import { api } from "../../lib/api.js";
import type { AdminUser, PermissionExtra } from "../../lib/types.js";
import { Pill } from "../../components/flags.js";
import { formatDay } from "../../components/dates.js";

// Extra permissions for one person, on top of their roles (Cameron,
// 2026-12-15). Shown on every card, so a role is never mistaken for
// everything somebody can do. Locked until Edit, and every change read
// back and confirmed before it's sent, as on the Permissions page: an
// extra changes what somebody can see about clients on their next click.
export function StaffExtras({
  user,
  isSelf,
  run,
}: {
  user: AdminUser;
  isSelf: boolean;
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [showPast, setShowPast] = useState(false);
  const current = user.extras.filter((e) => e.state === "current");
  const ended = user.extras.filter((e) => e.state === "ended");
  const removed = user.extras.filter((e) => e.state === "removed");
  // One line per permission among the ended ones: given again, the old
  // row is "removed" and the new one is what counts.
  const shown = [...current, ...ended.filter((e) => !current.some((c) => c.permission === e.permission))];

  return (
    <div className="mt-3 border-t border-ds-border pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium text-ds-ink">
          Extra permissions
          <span className="font-normal text-ds-muted"> · on top of their roles, for this person only</span>
        </h3>
        {user.active && !isSelf && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm">
            Edit extras
          </button>
        )}
      </div>

      {shown.length === 0 && !editing && <p className="mt-1 text-sm text-ds-muted">None. Their roles are everything they can do.</p>}

      {shown.length > 0 && (
        <ul className="mt-2 flex flex-col gap-2">
          {shown.map((extra) => (
            <ExtraRow key={extra.id} extra={extra} userName={user.displayName} editing={editing} run={run} />
          ))}
        </ul>
      )}

      {editing && (
        <GiveExtra user={user} run={run} onDone={() => setEditing(false)} />
      )}

      {removed.length > 0 && (
        <div className="mt-2">
          <button type="button" onClick={() => setShowPast((s) => !s)} className="text-xs text-ds-muted underline">
            {showPast ? "Hide" : "Show"} removed ({removed.length})
          </button>
          {showPast && (
            <ul className="mt-1 flex flex-col gap-1 text-xs text-ds-muted">
              {removed.map((e) => (
                <li key={e.id}>
                  {e.label}: given by {e.grantedByName} on {formatDay(e.grantedAt)} ({e.reason}); removed by {e.revokedByName} on{" "}
                  {formatDay(e.revokedAt!)}
                  {e.revokeReason ? ` (${e.revokeReason})` : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {isSelf && current.length > 0 && (
        <p className="mt-2 text-xs text-ds-muted">Somebody else changes your own extra permissions.</p>
      )}
    </div>
  );
}

function ExtraRow({
  extra,
  userName,
  editing,
  run,
}: {
  extra: PermissionExtra;
  userName: string;
  editing: boolean;
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const confirmButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (removing) confirmButton.current?.focus();
  }, [removing]);

  return (
    <li className="rounded border border-ds-border px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`font-medium ${extra.state === "ended" ? "text-ds-muted line-through" : "text-ds-ink"}`}>{extra.label}</span>
        {extra.state === "current" ? (
          extra.expiresOn ? (
            <Pill tone={daysUntil(extra.expiresOn) <= 7 ? "warn" : "muted"}>through {extra.expiresOn}</Pill>
          ) : (
            <Pill tone="muted">no end date</Pill>
          )
        ) : (
          <Pill tone="muted">ended {extra.expiresOn}</Pill>
        )}
        {editing && extra.state === "current" && !removing && (
          <button type="button" onClick={() => setRemoving(true)} className="nmbm-btn nmbm-btn--danger nmbm-btn--sm ml-auto">
            Remove…
          </button>
        )}
      </div>
      <p className="mt-0.5 text-xs text-ds-muted">
        {extra.reason} · given by {extra.grantedByName} on {formatDay(extra.grantedAt)}
      </p>
      {removing && (
        <div className="nmbm-alert nmbm-alert--warn mt-2 flex-col !items-stretch !gap-2" role="alertdialog" aria-label={`Remove ${extra.label}`}>
          <p className="font-medium">
            Take "{extra.label}" from {userName}? It stops on their next click unless one of their roles gives it.
          </p>
          <label className="flex flex-col text-xs text-ds-muted">
            Why (optional, kept in the audit log)
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className="nmbm-control mt-1" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              ref={confirmButton}
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const ok = await run(() =>
                  api(`/api/admin/permission-extras/${extra.id}/revoke`, { method: "POST", body: JSON.stringify({ reason }) }),
                );
                setBusy(false);
                if (ok) setRemoving(false);
              }}
              className="nmbm-btn nmbm-btn--danger nmbm-btn--md"
            >
              {busy ? "Removing…" : "Yes, remove it"}
            </button>
            <button type="button" disabled={busy} onClick={() => setRemoving(false)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Go back
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function GiveExtra({
  user,
  run,
  onDone,
}: {
  user: AdminUser;
  run: (fn: () => Promise<unknown>) => Promise<boolean>;
  onDone: () => void;
}) {
  const [permission, setPermission] = useState<Permission | "">("");
  const [reason, setReason] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [step, setStep] = useState<"form" | "confirming" | "saving">("form");
  const confirmButton = useRef<HTMLButtonElement>(null);
  const today = todayInOrg();
  useEffect(() => {
    if (step === "confirming") confirmButton.current?.focus();
  }, [step]);

  // Only what an extra would add: what their roles give already is left out.
  const groups = useMemo(() => {
    const byGroup = new Map<string, Permission[]>();
    for (const code of PERMISSIONS) {
      if (user.rolePermissions.includes(code)) continue;
      const g = PERMISSION_INFO[code].group;
      byGroup.set(g, [...(byGroup.get(g) ?? []), code]);
    }
    return [...byGroup.entries()];
  }, [user.rolePermissions]);

  const standing = user.extras.find((e) => e.permission === permission && e.state !== "removed");
  const info = permission ? PERMISSION_INFO[permission] : null;
  const effect = permission ? EXTRA_PERMISSION_EFFECTS[permission] : undefined;
  const ready = Boolean(permission && reason.trim().length >= 3 && (!expiresOn || expiresOn >= today));

  async function save() {
    setStep("saving");
    const ok = await run(() =>
      api(`/api/admin/users/${user.id}/permission-extras`, {
        method: "POST",
        body: JSON.stringify({ permission, reason, expiresOn: expiresOn || null }),
      }),
    );
    if (ok) {
      setPermission("");
      setReason("");
      setExpiresOn("");
      setStep("form");
    } else {
      setStep("confirming");
    }
  }

  return (
    <div className="ds-editbar is-editing mt-3 flex-col !items-stretch">
      {step === "form" ? (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col text-xs text-ds-muted">
              Permission
              <select
                value={permission}
                onChange={(e) => setPermission(e.target.value as Permission | "")}
                className="nmbm-control nmbm-select mt-1"
              >
                <option value="">Choose…</option>
                {groups.map(([group, codes]) => (
                  <optgroup key={group} label={group}>
                    {codes.map((code) => (
                      <option key={code} value={code}>
                        {PERMISSION_INFO[code].label}
                        {user.extras.some((e) => e.permission === code && e.state === "current") ? " (has it: give again)" : ""}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <label className="flex min-w-[16rem] flex-1 flex-col text-xs text-ds-muted">
              Why this person needs it
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={300}
                placeholder="e.g. Covering intake while Sam is on leave"
                className="nmbm-control mt-1"
              />
            </label>
            <label className="flex flex-col text-xs text-ds-muted">
              Last day (optional)
              <input type="date" min={today} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} className="nmbm-control mt-1" />
            </label>
          </div>
          {info && (
            <p className="text-xs text-ds-secondary">
              {info.description}
              {effect && <strong className="mt-1 block text-ds-ink">{effect}</strong>}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!ready} onClick={() => setStep("confirming")} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
              Review
            </button>
            <button type="button" onClick={onDone} className="nmbm-btn nmbm-btn--quiet nmbm-btn--md">
              Done
            </button>
          </div>
        </>
      ) : (
        <div className="nmbm-alert nmbm-alert--warn flex-col !items-stretch !gap-2" role="alertdialog" aria-labelledby={`give-${user.id}`}>
          <p id={`give-${user.id}`} className="font-medium">
            Give {user.displayName} "{info!.label}" on top of their roles, {expiresOn ? `through ${expiresOn}` : "with no end date"}?
          </p>
          <p className="text-sm">
            It applies on their next click, for them only, and is recorded in the audit log with you and the reason: "{reason.trim()}".
            {standing && ` This replaces the one given on ${formatDay(standing.grantedAt)}${standing.expiresOn ? ` (through ${standing.expiresOn})` : ""}.`}
          </p>
          {effect && <p className="text-sm font-medium">{effect}</p>}
          {!expiresOn && <p className="text-sm">With no end date it stays until somebody removes it. Check the Permissions page now and then for extras still needed.</p>}
          <div className="flex flex-wrap gap-2">
            <button ref={confirmButton} type="button" disabled={step === "saving"} onClick={save} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
              {step === "saving" ? "Saving…" : "Yes, give it"}
            </button>
            <button type="button" disabled={step === "saving"} onClick={() => setStep("form")} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Go back
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function daysUntil(day: string) {
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${todayInOrg()}T00:00:00Z`)) / 86_400_000);
}
