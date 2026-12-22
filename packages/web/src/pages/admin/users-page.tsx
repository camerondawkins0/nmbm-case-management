import { PageLoading } from "../../components/page-loading.js";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../../lib/api.js";
import type { AdminUser, StaffInvite } from "../../lib/types.js";
import { Pill } from "../../components/flags.js";
import { StaffInvites, type RoleChoice as Role } from "./staff-invites.js";
import { StaffExtras } from "./staff-extras.js";
import { STALE_ACCOUNT_DAYS, todayInOrg } from "@nmbm/shared";
import { formatDay } from "../../components/dates.js";
import { PageHeader } from "../../components/page-header.js";

// Whole days since a sign-in, in NMBM's own day.
function daysSince(at: string) {
  return Math.round((Date.parse(`${todayInOrg()}T00:00:00Z`) - Date.parse(`${formatDay(at)}T00:00:00Z`)) / 86_400_000);
}

// Access review: an active account nobody has used in a while is one to
// ask about. Somebody who left may still hold access nobody meant them
// to keep; deactivating ends it at once.
function isStale(user: AdminUser) {
  return user.active && user.lastSignedInAt !== null && daysSince(user.lastSignedInAt) >= STALE_ACCOUNT_DAYS;
}

// M31: "Dayna and myself until we get an IT." Until this screen, the
// only way to give someone a role was to run a seed script against the
// database — not something NMBM can do for themselves.
export default function AdminUsersPage() {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<Record<string, string>>({});
  const [invites, setInvites] = useState<{ domain: string | null; invites: StaffInvite[] }>({ domain: null, invites: [] });
  const [meId, setMeId] = useState<string | null>(null);

  const load = useCallback(() => {
    api<AdminUser[]>("/api/admin/users").then(setUsers).catch(() => setUsers([]));
    api<Role[]>("/api/admin/roles").then(setRoles).catch(() => setRoles([]));
    api<{ domain: string | null; invites: StaffInvite[] }>("/api/admin/staff-invites")
      .then(setInvites)
      .catch(() => setInvites({ domain: null, invites: [] }));
  }, []);

  useEffect(load, [load]);
  // Nobody changes their own extras; the server refuses it, and the card
  // says so rather than offering it.
  useEffect(() => {
    api<{ id: string }>("/api/me").then((me) => setMeId(me.id)).catch(() => setMeId(null));
  }, []);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      load();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Action failed");
      return false;
    }
  }

  if (!users) return <PageLoading />;

  return (
    <div>
      <PageHeader
        title="Staff and roles"
        intro={
          <>
            Accounts are created the first time someone signs in with Google. Roles decide what they can see and do. Add
            someone before then to have their roles ready when they arrive. When one person needs something their role
            doesn't give, without giving it to everyone in the role, add it as an extra permission on their card. An
            active account nobody has signed in to for {STALE_ACCOUNT_DAYS} days is marked, so you can check whether
            that person still needs it.
          </>
        }
      />

      {error && (
        <p className="nmbm-alert nmbm-alert--alert mt-4">
          {error}
        </p>
      )}

      <StaffInvites invites={invites.invites} domain={invites.domain} roles={roles} run={run} />

      <h2 className="ds-section-heading mt-10">Accounts</h2>

      <ul className="ds-tiles ds-tiles--wide mt-3">
        {users.map((user) => (
          <li key={user.id} className="nmbm-card nmbm-card--dense">
            <div className="ds-cols">
              <div>
                <span className="font-medium text-ds-ink">{user.displayName}</span>
                <span className="block text-sm text-ds-muted">{user.email}</span>
                <span className="block text-xs text-ds-muted">
                  {user.lastSignedInAt ? `Last signed in ${formatDay(user.lastSignedInAt)}` : "Has never signed in"}
                </span>
              </div>
              <span className="flex flex-wrap gap-1.5">
                {isStale(user) && (
                  <Pill tone="warn">Not signed in for {daysSince(user.lastSignedInAt!)} days</Pill>
                )}
                {user.extras.some((e) => e.state === "current") && (
                  <Pill tone="warn">
                    {user.extras.filter((e) => e.state === "current").length} extra{" "}
                    {user.extras.filter((e) => e.state === "current").length === 1 ? "permission" : "permissions"}
                  </Pill>
                )}
                {user.active ? (
                  <Pill tone="ok">Active</Pill>
                ) : (
                  <Pill tone="muted">Deactivated</Pill>
                )}
              </span>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {user.roles.length === 0 && (
                <span className="text-sm text-ds-muted">
                  No role — this account can sign in but can't do anything yet.
                </span>
              )}
              {user.roles.map((role) => (
                <span
                  key={role.code}
                  className="inline-flex items-center gap-1 rounded bg-ds-subtle px-2 py-0.5 text-xs text-ds-ink"
                >
                  {role.label}
                  <button
                    title={`Remove ${role.label}`}
                    onClick={() =>
                      run(() =>
                        api(`/api/admin/users/${user.id}/roles/${role.code}`, {
                          method: "DELETE",
                        }),
                      )
                    }
                    className="nmbm-btn nmbm-btn--danger nmbm-btn--md"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select
                value={adding[user.id] ?? ""}
                onChange={(e) => setAdding({ ...adding, [user.id]: e.target.value })}
                className="nmbm-control nmbm-select"
              >
                <option value="">Add a role…</option>
                {[true, false].map((builtin) => {
                  const choices = roles.filter((r) => r.builtin === builtin && !user.roles.some((ur) => ur.code === r.code));
                  return (
                    choices.length > 0 && (
                      <optgroup key={String(builtin)} label={builtin ? "Built-in roles" : "Added roles"}>
                        {choices.map((r) => (
                          <option key={r.code} value={r.code}>
                            {r.label}
                          </option>
                        ))}
                      </optgroup>
                    )
                  );
                })}
              </select>
              <button
                disabled={!adding[user.id]}
                onClick={() =>
                  run(() =>
                    api(`/api/admin/users/${user.id}/roles`, {
                      method: "POST",
                      body: JSON.stringify({ roleCode: adding[user.id] }),
                    }),
                  )
                }
                className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
              >
                Add
              </button>

              {user.active ? (
                <button
                  onClick={() =>
                    run(() => api(`/api/admin/users/${user.id}/deactivate`, { method: "POST" }))
                  }
                  className="nmbm-btn nmbm-btn--danger nmbm-btn--sm ml-auto"
                >
                  Deactivate
                </button>
              ) : (
                <button
                  onClick={() =>
                    run(() => api(`/api/admin/users/${user.id}/reactivate`, { method: "POST" }))
                  }
                  className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm ml-auto"
                >
                  Reactivate
                </button>
              )}
            </div>

            <StaffExtras user={user} isSelf={user.id === meId} run={run} />
          </li>
        ))}
      </ul>
    </div>
  );
}
