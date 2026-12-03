import { PageLoading } from "../../components/page-loading.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useRef } from "react";
import { permissionWarnings, PERMISSION_INFO, type Permission } from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import type { GridRole, PermissionGrid } from "../../lib/types.js";
import { Pill } from "../../components/flags.js";
import { formatDay } from "../../components/dates.js";

type GridPermission = PermissionGrid["permissions"][number];

// NMBM decide who can do what. The defaults in the code are a starting
// point; every box here is theirs to change, takes effect on the next
// click anyone makes, survives deploys, and is logged.
//
// One role at a time by default: nine roles by twenty-five permissions
// in one table was more than anyone could read. The full table is still
// there for comparing, narrowed to the roles and rows asked for.
export default function PermissionsPage() {
  const [grid, setGrid] = useState<PermissionGrid | null>(null);
  const [saveState, setSaveState] = useState<{ state: "idle" | "saving" | "saved" | "failed"; said: string }>({
    state: "idle",
    said: "",
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // View and role live in the address, so a link or a reload lands on
  // the same role.
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "compare" ? "compare" : "role";
  const setView = (v: "role" | "compare") =>
    setParams((p) => {
      p.set("view", v);
      return p;
    });
  const selectRole = (code: string) =>
    setParams((p) => {
      p.set("view", "role");
      p.set("role", code);
      return p;
    });

  const [search, setSearch] = useState("");
  const [area, setArea] = useState("");
  const [onlyHeld, setOnlyHeld] = useState(false);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [onlyDiffer, setOnlyDiffer] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  // Boxes being saved, and a count that a reload checks before it lands.
  // A reload that began before a click has finished, or while another box
  // is still saving, would put back boxes the person has already changed:
  // they'd flick back for a moment and then forward again.
  const pending = useRef(new Set<string>());
  const loads = useRef(0);
  // Whether any box in the current run of clicks was refused, so a later
  // box saving doesn't cover it with "All changes saved".
  const refused = useRef(false);
  const load = useCallback(() => {
    const ticket = ++loads.current;
    api<PermissionGrid>("/api/admin/permissions")
      .then((g) => {
        if (ticket === loads.current && pending.current.size === 0) setGrid(g);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load permissions"));
  }, []);
  useEffect(load, [load]);

  const say = (ok: string | null, bad: string | null = null) => {
    setNotice(ok);
    setError(bad);
  };

  async function toggle(role: GridRole, permission: GridPermission, granted: boolean) {
    if (
      !granted &&
      permission.group === "Administration" &&
      !window.confirm(
        `Remove "${permission.label}" from ${role.label}? Anyone whose access depends on it loses it straight away.`,
      )
    )
      return;
    // A second click on a box still saving would race the first to the
    // server; the box already shows what the first one asked for.
    const key = `${role.code}:${permission.code}`;
    if (pending.current.has(key)) return;
    if (pending.current.size === 0) {
      // A fresh run of clicks: the last refusal has been read.
      refused.current = false;
      setError(null);
    }
    pending.current.add(key);
    loads.current++;
    setSaveState({ state: "saving", said: "" });
    // Show the box as clicked straight away. Nothing else on the page
    // changes while it saves: no box is disabled (a disabled box turns
    // grey, so the whole grid blinked on every click) and the message
    // above the grid isn't cleared and put back (which moved the grid down
    // and up again).
    const set = (on: boolean) =>
      setGrid(
        (g) =>
          g && {
            ...g,
            grants: {
              ...g.grants,
              [role.code]: on
                ? [...new Set([...(g.grants[role.code] ?? []), permission.code])]
                : (g.grants[role.code] ?? []).filter((c) => c !== permission.code),
            },
          },
      );
    set(granted);
    try {
      await api(`/api/admin/roles/${role.code}/permissions/${permission.code}`, {
        method: "PUT",
        body: JSON.stringify({ granted }),
      });
      // "All changes saved" only once nothing else is still on its way.
      setSaveState({
        state: refused.current ? "failed" : pending.current.size > 1 ? "saving" : "saved",
        said: `${permission.label} ${granted ? "given to" : "removed from"} ${role.label}.`,
      });
    } catch (e) {
      set(!granted);
      refused.current = true;
      setError(e instanceof ApiError ? e.message : "Could not save");
      setSaveState({ state: "failed", said: `${permission.label} was not changed for ${role.label}.` });
    } finally {
      pending.current.delete(key);
      // Once the last box has saved, fetch the grid for what only the
      // server knows: the gold dots and the counts beside each role.
      if (pending.current.size === 0) load();
    }
  }

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (p: GridPermission) =>
      (!area || p.group === area) &&
      (!q || p.label.toLowerCase().includes(q) || p.description.toLowerCase().includes(q));
  }, [search, area]);

  if (error && !grid) return <p className="text-sm text-state-alert">{error}</p>;
  if (!grid) return <PageLoading />;

  const groups = [...new Set(grid.permissions.map((p) => p.group))];
  const selected = grid.roles.find((r) => r.code === params.get("role")) ?? grid.roles[0];
  const changeOf = (role: string, permission: Permission) =>
    grid.changes.find((c) => c.role === role && c.permission === permission);
  const has = (role: string, permission: Permission) => grid.grants[role]?.includes(permission) ?? false;
  const filtersOn = Boolean(search || area || onlyHeld || onlyChanged || onlyDiffer);

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="ds-display">Permissions</h1>
          <p className="mt-1 max-w-3xl text-sm text-ds-muted">
            What each role can do. Changes apply straight away to everyone with that role, stay in place through updates
            to the system, and are recorded in the audit log.
          </p>
        </div>
        <button
          onClick={() => setCreating((c) => !c)}
          className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
        >
          New role
        </button>
      </div>

      {creating && (
        <NewRoleForm
          roles={grid.roles}
          onCancel={() => setCreating(false)}
          onCreated={(role) => {
            setCreating(false);
            say(`${role.label} created. Choose what it can do below, then give it to people on the Staff page.`);
            load();
            selectRole(role.code);
          }}
        />
      )}

      {notice && (
        <p className="nmbm-alert nmbm-alert--ok mt-4">
          {notice}
        </p>
      )}
      {error && (
        <p className="nmbm-alert nmbm-alert--alert mt-4">
          {error}
        </p>
      )}

      <div className="mt-6 flex flex-wrap items-end gap-3 border-b border-ds-border pb-4">
        <div className="inline-flex rounded border border-ds-control p-0.5 text-sm" role="tablist">
          {(["role", "compare"] as const).map((v) => (
            <button
              key={v}
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={`rounded px-3 py-1 ${view === v ? "bg-nmbm-ink text-nmbm-paper" : "text-ds-secondary"}`}
            >
              {v === "role" ? "By role" : "Compare roles"}
            </button>
          ))}
        </div>
        <label className="flex flex-col text-xs text-ds-muted">
          Search
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="e.g. notes, export"
            className="nmbm-control mt-1 w-52"
          />
        </label>
        <label className="flex flex-col text-xs text-ds-muted">
          Area
          <select
            value={area}
            onChange={(e) => setArea(e.target.value)}
            className="nmbm-control nmbm-select mt-1"
          >
            <option value="">All areas</option>
            {groups.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-x-4 gap-y-1 pb-1 text-sm text-ds-secondary">
          {view === "role" && (
            <Check checked={onlyHeld} onChange={setOnlyHeld}>
              Only what it can do
            </Check>
          )}
          {view === "compare" && (
            <Check checked={onlyDiffer} onChange={setOnlyDiffer}>
              Only where they differ
            </Check>
          )}
          {/* A custom role has no starting setup to differ from. */}
          {(view === "compare" || selected?.builtin) && (
            <Check checked={onlyChanged} onChange={setOnlyChanged}>
              Only changes from the starting setup
            </Check>
          )}
        </div>
        {filtersOn && (
          <button
            onClick={() => {
              setSearch("");
              setArea("");
              setOnlyHeld(false);
              setOnlyChanged(false);
              setOnlyDiffer(false);
            }}
            className="pb-1 text-sm text-ds-muted underline"
          >
            Clear filters
          </button>
        )}
        {/* Always on the page, so the words changing never moves the grid. */}
        <p className="ml-auto pb-1 text-right text-xs text-ds-muted" aria-live="polite" title={saveState.said || undefined}>
          {saveState.state === "saving"
            ? "Saving…"
            : saveState.state === "failed"
              ? "Not saved"
              : saveState.state === "saved"
                ? "All changes saved"
                : "Changes save as you click"}
          {saveState.said && <span className="sr-only"> {saveState.said}</span>}
        </p>
      </div>

      {view === "role" && selected && (
        <div className="mt-4 grid gap-6 md:grid-cols-[15rem_1fr]">
          <RoleList grid={grid} selected={selected.code} onSelect={selectRole} />
          <RoleDetail
            key={selected.code}
            grid={grid}
            role={selected}
            groups={groups}
            rows={grid.permissions.filter(
              (p) =>
                matches(p) &&
                (!onlyHeld || has(selected.code, p.code)) &&
                (!onlyChanged || !selected.builtin || changeOf(selected.code, p.code)),
            )}
            onToggle={toggle}
            changeOf={changeOf}
            onChanged={(message) => {
              say(message);
              load();
            }}
            onRetired={(label) => {
              say(`${label} retired.`);
              setParams((p) => {
                p.delete("role");
                return p;
              });
              load();
            }}
            onError={(message) => say(null, message)}
          />
        </div>
      )}

      {view === "compare" && (
        <CompareView
          grid={grid}
          groups={groups}
          hidden={hidden}
          setHidden={setHidden}
          rows={(shown) =>
            grid.permissions.filter(
              (p) =>
                matches(p) &&
                (!onlyDiffer || new Set(shown.map((r) => has(r.code, p.code))).size > 1) &&
                (!onlyChanged || shown.some((r) => changeOf(r.code, p.code))),
            )
          }
          onToggle={toggle}
          changeOf={changeOf}
          onOpen={selectRole}
        />
      )}

      <p className="mt-6 max-w-3xl text-xs text-ds-muted">
        The system won't let a change leave nobody active who can manage staff or change permissions, because nobody
        could then undo it from here. Someone who can manage staff but not change permissions can only give out roles
        that do nothing they can't do themselves. A role's staff are assigned on the Staff page.
      </p>
    </div>
  );
}

function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4" />
      {children}
    </label>
  );
}

function ChangedDot({ change }: { change: PermissionGrid["changes"][number] | undefined }) {
  if (!change) return null;
  return (
    <span
      title={`Changed from the starting setup by ${change.changedByName} on ${formatDay(change.changedAt)}`}
      className="inline-block h-2 w-2 shrink-0 rounded-full bg-nmbm-gold"
    >
      <span className="sr-only">Changed from the starting setup</span>
    </span>
  );
}

function RoleList({
  grid,
  selected,
  onSelect,
}: {
  grid: PermissionGrid;
  selected: string;
  onSelect: (code: string) => void;
}) {
  const builtin = grid.roles.filter((r) => r.builtin);
  const custom = grid.roles.filter((r) => !r.builtin);
  const item = (role: GridRole) => {
    const changed = grid.changes.some((c) => c.role === role.code);
    return (
      <li key={role.code}>
        <button
          onClick={() => onSelect(role.code)}
          aria-current={role.code === selected ? "true" : undefined}
          className={`w-full rounded px-3 py-2 text-left ${
            role.code === selected ? "bg-nmbm-ink text-nmbm-paper" : "text-ds-ink hover:bg-ds-subtle"
          }`}
        >
          <span className="flex items-center gap-2 text-sm font-medium">
            {role.label}
            {changed && (
              <span className="h-1.5 w-1.5 rounded-full bg-nmbm-gold" title="Changed from the starting setup" />
            )}
          </span>
          <span className={`block text-xs ${role.code === selected ? "text-nmbm-paper/70" : "text-ds-muted"}`}>
            {role.people} {role.people === 1 ? "person" : "people"} · {grid.grants[role.code]?.length ?? 0} of{" "}
            {grid.permissions.length}
          </span>
        </button>
      </li>
    );
  };
  return (
    <>
      {/* On a phone the full list would push the permissions off screen. */}
      <label className="flex flex-col text-xs text-ds-muted md:hidden">
        Role
        <select
          value={selected}
          onChange={(e) => onSelect(e.target.value)}
          className="nmbm-control nmbm-select mt-1"
        >
          <optgroup label="Built-in roles">
            {builtin.map((r) => (
              <option key={r.code} value={r.code}>
                {r.label}
              </option>
            ))}
          </optgroup>
          {custom.length > 0 && (
            <optgroup label="Added roles">
              {custom.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      <nav aria-label="Roles" className="hidden flex-col gap-4 md:flex">
        <div>
          <h2 className="nmbm-label px-3">Built-in roles</h2>
          <ul className="mt-1 flex flex-col gap-0.5">{builtin.map(item)}</ul>
        </div>
        <div>
          <h2 className="nmbm-label px-3">Added roles</h2>
          {custom.length === 0 ? (
            <p className="mt-1 px-3 text-xs text-ds-muted">None yet. "New role" adds one.</p>
          ) : (
            <ul className="mt-1 flex flex-col gap-0.5">{custom.map(item)}</ul>
          )}
        </div>
      </nav>
    </>
  );
}

function RoleDetail({
  grid,
  role,
  groups,
  rows,
  onToggle,
  changeOf,
  onChanged,
  onRetired,
  onError,
}: {
  grid: PermissionGrid;
  role: GridRole;
  groups: string[];
  rows: GridPermission[];
  onToggle: (role: GridRole, permission: GridPermission, granted: boolean) => void;
  changeOf: (role: string, permission: Permission) => PermissionGrid["changes"][number] | undefined;
  onChanged: (message: string) => void;
  onRetired: (label: string) => void;
  onError: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const held = grid.grants[role.code] ?? [];
  const warnings = permissionWarnings(held);

  async function retire() {
    if (
      !window.confirm(
        `Retire ${role.label}? It can't be given to anyone afterward. Past records that mention it keep its name.`,
      )
    )
      return;
    try {
      await api(`/api/admin/roles/${role.code}/retire`, { method: "POST" });
      onRetired(role.label);
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not retire the role");
    }
  }

  return (
    <section aria-label={role.label} className="min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-ds-ink">
            {role.label}
            <Pill tone="muted">{role.builtin ? "Built-in" : "Custom"}</Pill>
          </h2>
          {role.description && <p className="mt-0.5 text-sm text-ds-secondary">{role.description}</p>}
          <p className="mt-0.5 text-xs text-ds-muted">
            {role.people} active {role.people === 1 ? "person has" : "people have"} this role · {held.length} of{" "}
            {grid.permissions.length} permissions
            {role.builtin && " · gold dots mark changes from the starting setup"}
          </p>
        </div>
        {!role.builtin && !editing && (
          <div className="flex gap-2">
            <button onClick={() => setEditing(true)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
              Rename
            </button>
            <button
              onClick={retire}
              disabled={role.people > 0}
              title={role.people > 0 ? "Take this role from everyone on the Staff page first" : undefined}
              className="nmbm-btn nmbm-btn--danger nmbm-btn--sm"
            >
              Retire
            </button>
          </div>
        )}
      </div>

      {editing && (
        <RoleNameForm
          initial={{ label: role.label, description: role.description ?? "" }}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async (body) => {
            await api(`/api/admin/roles/${role.code}`, {
              method: "PATCH",
              body: JSON.stringify(body),
            });
            setEditing(false);
            onChanged(`${body.label} saved.`);
          }}
        />
      )}

      {warnings.length > 0 && (
        <div className="nmbm-alert nmbm-alert--warn mt-4">
          <p className="font-medium">Some of what this role has won't work on its own:</p>
          <ul className="mt-1 list-disc pl-5">
            {warnings.map((w) => (
              <li key={w.permission}>
                {PERMISSION_INFO[w.permission].label} also needs{" "}
                {w.needs.map((n) => `"${PERMISSION_INFO[n].label}"`).join(" or ")}, because {w.why}.
              </li>
            ))}
          </ul>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="mt-6 text-sm text-ds-muted">No permissions match these filters.</p>
      ) : (
        groups
          .filter((g) => rows.some((p) => p.group === g))
          .map((group) => (
            <fieldset key={group} className="mt-5">
              <legend className="nmbm-label">{group}</legend>
              <div className="ds-list mt-1">
                {rows
                  .filter((p) => p.group === group)
                  .map((permission) => {
                    const granted = held.includes(permission.code);
                    return (
                      <label
                        key={permission.code}
                        className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-ds-subtle"
                      >
                        <input
                          type="checkbox"
                          checked={granted}
                          onChange={(e) => onToggle(role, permission, e.target.checked)}
                          className="mt-0.5 h-4 w-4 shrink-0"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2 text-sm font-medium text-ds-ink">
                            {permission.label}
                            <ChangedDot change={changeOf(role.code, permission.code)} />
                          </span>
                          <span className="block text-xs text-ds-muted">{permission.description}</span>
                        </span>
                      </label>
                    );
                  })}
              </div>
            </fieldset>
          ))
      )}
    </section>
  );
}

function CompareView({
  grid,
  groups,
  hidden,
  setHidden,
  rows,
  onToggle,
  changeOf,
  onOpen,
}: {
  grid: PermissionGrid;
  groups: string[];
  hidden: Set<string>;
  setHidden: (s: Set<string>) => void;
  rows: (shown: GridRole[]) => GridPermission[];
  onToggle: (role: GridRole, permission: GridPermission, granted: boolean) => void;
  changeOf: (role: string, permission: Permission) => PermissionGrid["changes"][number] | undefined;
  onOpen: (code: string) => void;
}) {
  const shown = grid.roles.filter((r) => !hidden.has(r.code));
  const visible = rows(shown);
  const flip = (code: string) => {
    const next = new Set(hidden);
    if (next.has(code)) next.delete(code);
    else next.add(code);
    setHidden(next);
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <span className="mr-1 text-xs text-ds-muted">Roles shown:</span>
        {grid.roles.map((r) => (
          <button
            key={r.code}
            onClick={() => flip(r.code)}
            aria-pressed={!hidden.has(r.code)}
            className={`rounded-full border px-2.5 py-0.5 text-xs ${
              hidden.has(r.code) ? "border-ds-control text-ds-muted" : "border-nmbm-ink bg-nmbm-ink text-nmbm-paper"
            }`}
          >
            {r.label}
          </button>
        ))}
        {hidden.size > 0 && (
          <button onClick={() => setHidden(new Set())} className="ml-1 text-xs text-ds-muted underline">
            Show all
          </button>
        )}
        {hidden.size === 0 && grid.roles.length > 2 && (
          <button
            onClick={() => setHidden(new Set(grid.roles.map((r) => r.code)))}
            className="ml-1 text-xs text-ds-muted underline"
          >
            Hide all
          </button>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="mt-6 text-sm text-ds-muted">Pick the roles to compare.</p>
      ) : visible.length === 0 ? (
        <p className="mt-6 text-sm text-ds-muted">No permissions match these filters.</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded border border-ds-border">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-ds-border align-bottom">
                <th className="sticky left-0 z-10 min-w-[14rem] bg-ds-surface px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-ds-muted">
                  Permission
                </th>
                {shown.map((role) => (
                  <th
                    key={role.code}
                    className="w-24 px-1 py-2 text-center text-xs font-medium leading-tight text-ds-secondary"
                  >
                    <button onClick={() => onOpen(role.code)} className="hover:underline" title={`Open ${role.label}`}>
                      {role.label}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            {groups
              .filter((g) => visible.some((p) => p.group === g))
              .map((group) => (
                <tbody key={group}>
                  <tr>
                    <th
                      colSpan={shown.length + 1}
                      className="bg-ds-subtle px-3 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-ds-muted"
                    >
                      {group}
                    </th>
                  </tr>
                  {visible
                    .filter((p) => p.group === group)
                    .map((permission) => (
                      <tr key={permission.code} className="border-t border-ds-border">
                        <td className="sticky left-0 z-10 bg-ds-surface px-3 py-2" title={permission.description}>
                          <span className="font-medium text-ds-ink">{permission.label}</span>
                        </td>
                        {shown.map((role) => {
                          const granted = grid.grants[role.code]?.includes(permission.code) ?? false;
                          const change = changeOf(role.code, permission.code);
                          return (
                            <td key={role.code} className="px-1 py-2 text-center">
                              <label className="relative inline-flex cursor-pointer items-center justify-center p-1">
                                <input
                                  type="checkbox"
                                  aria-label={`${permission.label} — ${role.label}`}
                                  checked={granted}
                                          onChange={(e) => onToggle(role, permission, e.target.checked)}
                                  className="h-4 w-4"
                                />
                                {change && (
                                  <span className="absolute -right-0.5 -top-0.5">
                                    <ChangedDot change={change} />
                                  </span>
                                )}
                              </label>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                </tbody>
              ))}
          </table>
        </div>
      )}
    </div>
  );
}

function NewRoleForm({
  roles,
  onCancel,
  onCreated,
}: {
  roles: GridRole[];
  onCancel: () => void;
  onCreated: (role: { code: string; label: string }) => void;
}) {
  const [copyFrom, setCopyFrom] = useState("");
  return (
    <RoleNameForm
      initial={{ label: "", description: "" }}
      title="New role"
      submitLabel="Create role"
      onCancel={onCancel}
      extra={
        <label className="flex flex-col text-xs text-ds-muted">
          Start from
          <select
            value={copyFrom}
            onChange={(e) => setCopyFrom(e.target.value)}
            className="nmbm-control nmbm-select mt-1"
          >
            <option value="">Nothing — I'll choose each permission</option>
            {roles.map((r) => (
              <option key={r.code} value={r.code}>
                A copy of {r.label}
              </option>
            ))}
          </select>
        </label>
      }
      onSubmit={async (body) => {
        const role = await api<{ code: string; label: string }>("/api/admin/roles", {
          method: "POST",
          body: JSON.stringify({ ...body, copyFrom: copyFrom || null }),
        });
        onCreated(role);
      }}
    />
  );
}

// Shared by making a role and renaming one: the same two fields, and
// the server's refusal (a name already taken) shown where it was typed.
function RoleNameForm({
  initial,
  title,
  submitLabel,
  extra,
  onCancel,
  onSubmit,
}: {
  initial: { label: string; description: string };
  title?: string;
  submitLabel: string;
  extra?: React.ReactNode;
  onCancel: () => void;
  onSubmit: (body: { label: string; description: string | null }) => Promise<void>;
}) {
  const [label, setLabel] = useState(initial.label);
  const [description, setDescription] = useState(initial.description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        label: label.trim(),
        description: description.trim() || null,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="ds-inset mt-4">
      {title && <h2 className="text-sm font-semibold text-ds-ink">{title}</h2>}
      <div className="mt-2 flex flex-wrap items-end gap-3">
        <label className="flex flex-col text-xs text-ds-muted">
          Name
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            required
            minLength={2}
            maxLength={80}
            autoFocus
            className="nmbm-control mt-1 w-56"
          />
        </label>
        <label className="flex min-w-[16rem] flex-1 flex-col text-xs text-ds-muted">
          What it's for (optional)
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={300}
            className="nmbm-control mt-1"
          />
        </label>
        {extra}
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={busy || label.trim().length < 2}
            className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
          >
            {submitLabel}
          </button>
          <button type="button" onClick={onCancel} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
            Cancel
          </button>
        </div>
      </div>
      {error && <p className="mt-2 text-sm text-state-alert">{error}</p>}
    </form>
  );
}
