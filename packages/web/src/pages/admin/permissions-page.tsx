import { PageLoading } from "../../components/page-loading.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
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
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Locked until Edit, as on the Settings page: ticking a box changes
  // what people can do the moment it's saved, and a grid that saved on
  // every click made a stray click on a long list a real change. Boxes
  // ticked while editing are a draft, nothing is sent until the changes
  // have been read back and confirmed, and Cancel throws them away.
  const [mode, setMode] = useState<"locked" | "editing" | "confirming" | "saving">("locked");
  // "role:permission" → what the box should become, only where that
  // differs from what's saved.
  const [draft, setDraft] = useState<Map<string, boolean>>(new Map());
  const editButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);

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

  const load = useCallback(
    () =>
      api<PermissionGrid>("/api/admin/permissions")
        .then(setGrid)
        .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load permissions")),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);

  // Unsaved boxes are lost on leaving; the browser asks first.
  useEffect(() => {
    if (draft.size === 0) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft.size]);

  // Focus follows the step, as on Settings.
  useEffect(() => {
    if (mode === "confirming") confirmButton.current?.focus();
  }, [mode]);

  const say = (ok: string | null, bad: string | null = null) => {
    setNotice(ok);
    setError(bad);
  };

  function startEditing() {
    say(null);
    setDraft(new Map());
    setMode("editing");
  }

  function cancel() {
    setDraft(new Map());
    setError(null);
    setMode("locked");
    requestAnimationFrame(() => editButton.current?.focus());
  }

  function toggle(role: GridRole, permission: GridPermission, granted: boolean) {
    if (mode !== "editing" || !grid) return;
    const key = `${role.code}:${permission.code}`;
    const saved = grid.grants[role.code]?.includes(permission.code) ?? false;
    setDraft((d) => {
      const next = new Map(d);
      if (granted === saved) next.delete(key);
      else next.set(key, granted);
      return next;
    });
  }

  // Sent one at a time, gains before removals: moving a permission that
  // keeps the system administrable from one role to another only works
  // if the new holder has it before the old one loses it. The server
  // checks each one; the first it refuses stops the rest, and whatever
  // wasn't sent stays in the draft to be fixed or dropped.
  async function saveAll() {
    if (!grid) return;
    setMode("saving");
    const ordered = changeList(grid, draft).sort((a, b) => Number(b.granted) - Number(a.granted));
    let done = 0;
    for (const c of ordered) {
      try {
        await api(`/api/admin/roles/${c.role.code}/permissions/${c.permission.code}`, {
          method: "PUT",
          body: JSON.stringify({ granted: c.granted }),
        });
        done++;
        setDraft((d) => {
          const next = new Map(d);
          next.delete(`${c.role.code}:${c.permission.code}`);
          return next;
        });
      } catch (e) {
        await load();
        const why = e instanceof ApiError ? e.message : "Could not save.";
        say(
          null,
          `${done > 0 ? `${done} of ${ordered.length} changes saved. ` : "Nothing was saved. "}` +
            `${c.granted ? "Giving" : "Taking"} "${c.permission.label}" ${c.granted ? "to" : "from"} ${c.role.label} was refused: ${why} ` +
            `The changes not saved are still ticked below; change them or cancel.`,
        );
        setMode("editing");
        return;
      }
    }
    await load();
    say(`Saved ${ordered.length} ${ordered.length === 1 ? "change" : "changes"}. They apply to everyone with those roles now.`);
    setMode("locked");
    requestAnimationFrame(() => editButton.current?.focus());
  }

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (p: GridPermission) =>
      (!area || p.group === area) &&
      (!q || p.label.toLowerCase().includes(q) || p.description.toLowerCase().includes(q));
  }, [search, area]);

  if (error && !grid) return <p className="text-sm text-state-alert">{error}</p>;
  if (!grid) return <PageLoading />;

  // What the boxes show: what's saved, with the draft laid over it.
  const shownGrid = draft.size === 0 ? grid : withDraft(grid, draft);
  const unsaved = (role: string, permission: Permission) => draft.has(`${role}:${permission}`);
  const editing = mode === "editing";
  const changes = changeList(grid, draft);
  const groups = [...new Set(grid.permissions.map((p) => p.group))];
  const selected = grid.roles.find((r) => r.code === params.get("role")) ?? grid.roles[0];
  const changeOf = (role: string, permission: Permission) =>
    grid.changes.find((c) => c.role === role && c.permission === permission);
  const has = (role: string, permission: Permission) => shownGrid.grants[role]?.includes(permission) ?? false;
  const filtersOn = Boolean(search || area || onlyHeld || onlyChanged || onlyDiffer);

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="ds-display">Permissions</h1>
          <p className="mt-1 max-w-3xl text-sm text-ds-muted">
            What each role can do. Press Edit to change it; nothing is saved until you've checked your changes and
            confirmed them. Saved changes apply straight away to everyone with that role, stay in place through updates to
            the system, and are recorded in the audit log.
          </p>
        </div>
        <button
          onClick={() => setCreating((c) => !c)}
          className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
        >
          New role
        </button>
      </div>

      <EditBar
        mode={mode}
        count={changes.length}
        editButton={editButton}
        onEdit={startEditing}
        onReview={() => {
          setError(null);
          setMode("confirming");
        }}
        onCancel={cancel}
      />

      {(mode === "confirming" || mode === "saving") && (
        <Confirmation
          changes={changes}
          saving={mode === "saving"}
          confirmButton={confirmButton}
          onConfirm={saveAll}
          onBack={() => setMode("editing")}
        />
      )}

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
      </div>

      {view === "role" && selected && (
        <div className="mt-4 grid gap-6 md:grid-cols-[15rem_1fr]">
          <RoleList grid={shownGrid} selected={selected.code} onSelect={selectRole} />
          <RoleDetail
            key={selected.code}
            grid={shownGrid}
            editing={editing}
            unsaved={unsaved}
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
          grid={shownGrid}
          editing={editing}
          unsaved={unsaved}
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

      <ExtrasList grid={grid} />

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
            {extraHolders(grid, role.code) > 0 && ` · ${extraHolders(grid, role.code)} with extras`}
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
  editing: unlocked,
  unsaved,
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
  editing: boolean;
  unsaved: (role: string, permission: Permission) => boolean;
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
  // People in this role who can do more than it says, by extra
  // permissions given to them alone (Staff page).
  const extras = grid.extras.filter((e) => e.roles.includes(role.code));
  const extraNames = (permission: Permission) =>
    [...new Set(extras.filter((e) => e.permission === permission).map((e) => e.displayName))];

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

      {extras.length > 0 && (
        <div className="nmbm-alert nmbm-alert--info mt-4 flex-col !items-stretch !gap-1">
          <p className="font-medium">
            {new Set(extras.map((e) => e.userId)).size === 1 ? "One person" : `${new Set(extras.map((e) => e.userId)).size} people`} with
            this role can do more than it says, through extra permissions given to them alone:
          </p>
          <ul className="list-disc pl-5 text-sm">
            {extras.map((e) => (
              <li key={e.id}>
                {e.displayName}: {PERMISSION_INFO[e.permission].label}, {e.expiresOn ? `through ${e.expiresOn}` : "no end date"}
              </li>
            ))}
          </ul>
          <p className="text-xs">
            Changed on the <Link to="/admin/users" className="underline">Staff page</Link>. A change to this role doesn't touch them.
          </p>
        </div>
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
                    const pending = unsaved(role.code, permission.code);
                    const Row = unlocked ? "label" : "div";
                    return (
                      <Row
                        key={permission.code}
                        className={`flex items-start gap-3 px-3 py-2${unlocked ? " cursor-pointer hover:bg-ds-subtle" : ""}`}
                      >
                        <Box
                          checked={granted}
                          locked={!unlocked}
                          unsaved={pending}
                          label={permission.label}
                          onChange={(on) => onToggle(role, permission, on)}
                          className="mt-0.5"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2 text-sm font-medium text-ds-ink">
                            {permission.label}
                            <ChangedDot change={changeOf(role.code, permission.code)} />
                            {pending && <span className="text-xs font-normal text-ds-muted">Not saved yet</span>}
                          </span>
                          <span className="block text-xs text-ds-muted">{permission.description}</span>
                          {!granted && extraNames(permission.code).length > 0 && (
                            <span className="mt-0.5 block text-xs text-ds-ink">
                              Also given as an extra to {extraNames(permission.code).join(", ")}
                            </span>
                          )}
                        </span>
                      </Row>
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
  editing: unlocked,
  unsaved,
  groups,
  hidden,
  setHidden,
  rows,
  onToggle,
  changeOf,
  onOpen,
}: {
  grid: PermissionGrid;
  editing: boolean;
  unsaved: (role: string, permission: Permission) => boolean;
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
                              <label
                                className={`relative inline-flex items-center justify-center p-1${unlocked ? " cursor-pointer" : ""}`}
                              >
                                <Box
                                  checked={granted}
                                  locked={!unlocked}
                                  unsaved={unsaved(role.code, permission.code)}
                                  label={`${permission.label} — ${role.label}`}
                                  onChange={(on) => onToggle(role, permission, on)}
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

// One permission for one role, as the draft would change it.
type Change = { role: GridRole; permission: GridPermission; granted: boolean };

function changeList(grid: PermissionGrid, draft: Map<string, boolean>): Change[] {
  const out: Change[] = [];
  for (const role of grid.roles) {
    for (const permission of grid.permissions) {
      const want = draft.get(`${role.code}:${permission.code}`);
      if (want !== undefined) out.push({ role, permission, granted: want });
    }
  }
  return out;
}

function withDraft(grid: PermissionGrid, draft: Map<string, boolean>): PermissionGrid {
  const grants: PermissionGrid["grants"] = {};
  for (const role of grid.roles) {
    const held = new Set(grid.grants[role.code] ?? []);
    for (const permission of grid.permissions) {
      const want = draft.get(`${role.code}:${permission.code}`);
      if (want === true) held.add(permission.code);
      if (want === false) held.delete(permission.code);
    }
    grants[role.code] = [...held];
  }
  return { ...grid, grants };
}

// A permission box: the checkbox while editing, and while locked a mark
// in the same place that reads as fixed — a disabled checkbox greys out
// and is hard to read across a whole grid.
function Box({
  checked,
  locked,
  unsaved,
  label,
  onChange,
  className = "",
}: {
  checked: boolean;
  locked: boolean;
  unsaved: boolean;
  label: string;
  onChange: (on: boolean) => void;
  className?: string;
}) {
  if (locked) {
    return (
      <span role="img" aria-label={`${label}: ${checked ? "yes" : "no"}`} className={`ds-mark${checked ? " is-on" : ""} ${className}`}>
        {checked && (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
    );
  }
  return (
    <input
      type="checkbox"
      aria-label={label}
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className={`h-4 w-4 shrink-0${unsaved ? " ds-unsaved" : ""} ${className}`}
    />
  );
}

function EditBar({
  mode,
  count,
  editButton,
  onEdit,
  onReview,
  onCancel,
}: {
  mode: "locked" | "editing" | "confirming" | "saving";
  count: number;
  editButton: React.RefObject<HTMLButtonElement>;
  onEdit: () => void;
  onReview: () => void;
  onCancel: () => void;
}) {
  if (mode === "locked") {
    return (
      <div className="ds-editbar mt-4">
        <LockIcon />
        <p className="flex-1 text-sm text-ds-secondary">Locked, so a stray click can't change anyone's access.</p>
        <button ref={editButton} type="button" onClick={onEdit} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
          Edit permissions
        </button>
      </div>
    );
  }
  return (
    <div className="ds-editbar is-editing mt-4">
      <p className="flex-1 text-sm text-ds-ink" aria-live="polite">
        {count === 0
          ? "Editing. Tick or untick boxes, then save."
          : `${count} ${count === 1 ? "change" : "changes"} not saved yet.`}
      </p>
      {mode === "editing" && (
        <>
          <button type="button" onClick={onReview} disabled={count === 0} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
            Review and save
          </button>
          <button type="button" onClick={onCancel} className="nmbm-btn nmbm-btn--quiet nmbm-btn--md">
            Cancel
          </button>
        </>
      )}
    </div>
  );
}

// Every change read back before anything is sent, by role, with taking
// away an administration permission called out: that one can leave
// someone unable to do their job, or to undo the change.
function Confirmation({
  changes,
  saving,
  confirmButton,
  onConfirm,
  onBack,
}: {
  changes: Change[];
  saving: boolean;
  confirmButton: React.RefObject<HTMLButtonElement>;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const roles = [...new Map(changes.map((c) => [c.role.code, c.role])).values()];
  return (
    <div className="nmbm-alert nmbm-alert--warn mt-3 flex-col !items-stretch !gap-3" role="alertdialog" aria-labelledby="permissions-confirm">
      <p id="permissions-confirm" className="font-medium">
        Save these {changes.length === 1 ? "change" : `${changes.length} changes`}? They apply straight away to everyone with
        {roles.length === 1 ? " that role" : " those roles"}.
      </p>
      <ul className="flex flex-col gap-2">
        {roles.map((role) => {
          const theirs = changes.filter((c) => c.role.code === role.code);
          const given = theirs.filter((c) => c.granted);
          const taken = theirs.filter((c) => !c.granted);
          return (
            <li key={role.code}>
              <p className="font-semibold">
                {role.label}
                <span className="font-normal text-ds-muted">
                  {" "}
                  · {role.people} {role.people === 1 ? "person" : "people"}
                </span>
              </p>
              <ul className="mt-0.5 list-disc pl-5">
                {given.map((c) => (
                  <li key={c.permission.code}>Can now: {c.permission.label}</li>
                ))}
                {taken.map((c) => (
                  <li key={c.permission.code}>
                    No longer: {c.permission.label}
                    {c.permission.group === "Administration" && (
                      <strong> — anyone whose access depends on it loses it</strong>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button ref={confirmButton} type="button" onClick={onConfirm} disabled={saving} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
          {saving ? "Saving…" : "Yes, save the changes"}
        </button>
        <button type="button" onClick={onBack} disabled={saving} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
          Go back
        </button>
      </div>
    </div>
  );
}

function extraHolders(grid: PermissionGrid, role: string) {
  return new Set(grid.extras.filter((e) => e.roles.includes(role)).map((e) => e.userId)).size;
}

// Every extra that applies today, soonest to end first: what a review of
// who can do more than their role says starts from. Ones with no end date
// last, since nothing will end them but somebody deciding to.
function ExtrasList({ grid }: { grid: PermissionGrid }) {
  const roleLabel = (code: string) => grid.roles.find((r) => r.code === code)?.label ?? code;
  return (
    <section className="mt-10" aria-labelledby="extras-heading">
      <h2 id="extras-heading" className="ds-section-heading">
        Extra permissions given to individuals
      </h2>
      <p className="mt-1 max-w-3xl text-sm text-ds-muted">
        Things one person can do on top of their roles, given on the Staff page with a reason. They apply until their last
        day or until somebody removes them. Review the ones with no end date now and then.
      </p>
      {grid.extras.length === 0 ? (
        <p className="mt-3 text-sm text-ds-muted">None. Everyone can do exactly what their roles say.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="ds-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">Person</th>
                <th className="text-left">Their roles</th>
                <th className="text-left">Extra</th>
                <th className="text-left">Through</th>
                <th className="text-left">Why</th>
                <th className="text-left">Given by</th>
              </tr>
            </thead>
            <tbody>
              {grid.extras.map((e) => (
                <tr key={e.id}>
                  <td>{e.displayName}</td>
                  <td>{e.roles.length === 0 ? "None" : e.roles.map(roleLabel).join(", ")}</td>
                  <td>{PERMISSION_INFO[e.permission].label}</td>
                  <td className="ds-num whitespace-nowrap">{e.expiresOn ?? "No end date"}</td>
                  <td>{e.reason}</td>
                  <td>
                    {e.grantedByName}, {formatDay(e.grantedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-sm">
        <Link to="/admin/users" className="underline">
          Give or remove extras on the Staff page
        </Link>
      </p>
    </section>
  );
}

function LockIcon() {
  return (
    <svg className="h-4 w-4 shrink-0 text-ds-muted" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}
