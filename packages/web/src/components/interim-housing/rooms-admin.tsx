import { useState } from "react";
import { HOUSING_BED_TYPE_LABELS, HOUSING_BED_TYPES, todayInOrg, type HousingBedType } from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { Pill } from "../flags.js";
import { money } from "../housing-section.js";
import { DateText } from "../dates.js";
import { roomBedType, type Setup, type SetupBed, type SetupRoom } from "./types.js";

type Send = (path: string, method: string, body: unknown, message: string) => Promise<boolean>;

const kindOf = (t: HousingBedType) => HOUSING_BED_TYPE_LABELS[t].toLowerCase();

// Emergency, transitional or interim. Placements count as the kind of bed
// they're in, so it's chosen every time rather than left to a default.
function BedTypeSelect({ value, onChange, label = "Type", allowBlank = false }: { value: HousingBedType | ""; onChange: (t: HousingBedType) => void; label?: string; allowBlank?: boolean }) {
  return (
    <label className="ds-field">
      <span>{label}</span>
      <select className="nmbm-control" value={value} required onChange={(e) => onChange(e.target.value as HousingBedType)}>
        {allowBlank && (
          <option value="" disabled>
            Choose…
          </option>
        )}
        {HOUSING_BED_TYPES.map((t) => (
          <option key={t} value={t}>
            {HOUSING_BED_TYPE_LABELS[t]}
          </option>
        ))}
      </select>
    </label>
  );
}

// Setting the house up, and putting it right afterward. A room is made
// with its beds in one go, since a room with no beds holds nobody. Rooms,
// beds and the house are retired rather than removed — a retired bed
// leaves the board and the placements recorded in it stay as they were,
// which is why the server refuses to retire one with somebody in it.
export function RoomsAdmin({ setup, onChanged }: { setup: Setup; onChanged: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [form, setForm] = useState<{ name: string; beds: string; rent: string; bedType: HousingBedType | "" }>({ name: "", beds: "A, B", rent: "", bedType: "" });
  const [houseName, setHouseName] = useState<string | null>(null);

  const send: Send = async (path, method, body, message) => {
    setBusy(true);
    setProblem(null);
    try {
      await api(path, { method, body: JSON.stringify(body) });
      onChanged(message);
      return true;
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "That didn't go through. Nothing was changed.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const labels = form.beds.split(",").map((s) => s.trim()).filter(Boolean);
  const activeBeds = setup.rooms.filter((r) => r.active).flatMap((r) => r.beds.filter((b) => b.active)).length;

  return (
    <div className="flex max-w-4xl flex-col gap-5">
      {problem && (
        <p className="nmbm-alert nmbm-alert--alert" role="alert">
          {problem}
        </p>
      )}

      <section className="nmbm-card nmbm-card--dense">
        <div className="flex flex-wrap items-center gap-2">
          {houseName === null ? (
            <>
              <h2 className="ds-section-heading">{setup.site.name}</h2>
              <span className="text-sm text-ds-muted">
                · <span className="ds-num">{activeBeds}</span> bed{activeBeds === 1 ? "" : "s"}
              </span>
              <span className="flex-1" />
              <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setHouseName(setup.site.name)}>
                Rename
              </button>
              <button
                type="button"
                className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
                disabled={busy}
                onClick={() => void send(`/api/housing/sites/${setup.site.id}`, "PATCH", { active: !setup.site.active }, setup.site.active ? `${setup.site.name} retired.` : `${setup.site.name} brought back.`)}
              >
                {setup.site.active ? "Retire the house" : "Bring it back"}
              </button>
            </>
          ) : (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await send(`/api/housing/sites/${setup.site.id}`, "PATCH", { name: houseName.trim() }, "House renamed.")) setHouseName(null);
              }}
            >
              <label className="ds-field">
                <span>House name</span>
                <input className="nmbm-control" value={houseName} onChange={(e) => setHouseName(e.target.value)} autoFocus />
              </label>
              <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" disabled={busy || !houseName.trim()}>
                Save
              </button>
              <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setHouseName(null)}>
                Cancel
              </button>
            </form>
          )}
        </div>

        <h3 className="nmbm-label mt-4">Add a room</h3>
        <p className="text-xs text-ds-muted">
          Rooms and beds are what the occupancy figures are worked out from, so set the house up as it is. The rent is the room's standard rate:
          it fills in a new placement and doesn't change what anybody already living there agreed to pay. The type is what each placement in
          these beds counts as; a bed can be changed on its own afterward.
        </p>
        <form
          className="mt-2 flex flex-wrap items-end gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await send(
              "/api/housing/rooms",
              "POST",
              { siteId: setup.site.id, name: form.name.trim(), bedLabels: labels, monthlyRent: form.rent.trim() || null, bedType: form.bedType },
              `Room ${form.name.trim()} added with ${labels.length} ${form.bedType ? kindOf(form.bedType) : ""} bed${labels.length === 1 ? "" : "s"}.`,
            );
            if (ok) setForm({ name: "", beds: "A, B", rent: "", bedType: "" });
          }}
        >
          <label className="ds-field w-28">
            <span>Room</span>
            <input className="nmbm-control" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="11" />
          </label>
          <label className="ds-field w-32">
            <span>Rent a month</span>
            <input className="nmbm-control is-mono" inputMode="decimal" value={form.rent} onChange={(e) => setForm((f) => ({ ...f, rent: e.target.value }))} placeholder="450" />
          </label>
          <label className="ds-field min-w-[10rem] flex-1">
            <span>Beds in it</span>
            <input className="nmbm-control" value={form.beds} onChange={(e) => setForm((f) => ({ ...f, beds: e.target.value }))} placeholder="A, B, C" />
          </label>
          <BedTypeSelect value={form.bedType} allowBlank onChange={(bedType) => setForm((f) => ({ ...f, bedType }))} />
          <button className="nmbm-btn nmbm-btn--dark nmbm-btn--md" disabled={busy || !form.name.trim() || labels.length === 0 || !form.bedType}>
            Add room with {labels.length} bed{labels.length === 1 ? "" : "s"}
          </button>
        </form>
      </section>

      <section className="flex flex-col gap-2">
        {setup.rooms.length === 0 ? (
          <p className="text-sm text-ds-muted">No rooms yet.</p>
        ) : (
          setup.rooms.map((r) => <RoomRow key={r.id} room={r} busy={busy} send={send} />)
        )}
      </section>
    </div>
  );
}

function RoomRow({ room, busy, send }: { room: SetupRoom; busy: boolean; send: Send }) {
  const [edit, setEdit] = useState<"rename" | "rent" | "bed" | "type" | null>(null);
  const [value, setValue] = useState("");
  const common = roomBedType(room.beds);
  const [kind, setKind] = useState<HousingBedType>(common ?? "interim");
  const [openBed, setOpenBed] = useState<string | null>(null);
  const start = (what: "rename" | "rent" | "bed" | "type", initial: string) => {
    setEdit(what);
    setValue(initial);
    setKind(common ?? "interim");
  };
  return (
    <div className="nmbm-card nmbm-card--dense">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`font-semibold ${room.active ? "" : "text-ds-muted"}`}>Room {room.name}</span>
        {!room.active && <Pill tone="muted">retired</Pill>}
        <Pill tone="muted">{common ? HOUSING_BED_TYPE_LABELS[common] : "Mixed types"}</Pill>
        <span className="ds-num text-sm text-ds-muted">{room.monthlyRent ? `${money(room.monthlyRent)}/mo` : "No rate set"}</span>
        <span className="flex-1" />
        <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => start("type", "")}>
          Type
        </button>
        <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => start("rent", room.monthlyRent ?? "")}>
          Rent
        </button>
        <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => start("rename", room.name)}>
          Rename
        </button>
        <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => start("bed", "")}>
          Add a bed
        </button>
        <button
          type="button"
          className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
          disabled={busy}
          onClick={() => void send(`/api/housing/rooms/${room.id}`, "PATCH", { active: !room.active }, room.active ? `Room ${room.name} retired.` : `Room ${room.name} brought back.`)}
        >
          {room.active ? "Retire" : "Bring back"}
        </button>
      </div>

      {edit && (
        <form
          className="mt-2 flex flex-wrap items-end gap-2 border-t border-[var(--app-line)] pt-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok =
              edit === "type"
                ? await send(
                    `/api/housing/rooms/${room.id}`,
                    "PATCH",
                    { bedType: kind },
                    `Every bed in room ${room.name} is now ${kindOf(kind)}. Anybody in one now counts as ${kindOf(kind)} from here; past stays keep their type.`,
                  )
                : edit === "rename"
                ? await send(`/api/housing/rooms/${room.id}`, "PATCH", { name: value.trim() }, `Room renamed to ${value.trim()}.`)
                : edit === "rent"
                  ? await send(`/api/housing/rooms/${room.id}`, "PATCH", { monthlyRent: value.trim() || null }, `Room ${room.name}'s rate changed. Nobody living there now is affected.`)
                  : await send(`/api/housing/rooms/${room.id}/beds`, "POST", { label: value.trim(), bedType: kind }, `${HOUSING_BED_TYPE_LABELS[kind]} bed ${room.name}${value.trim()} added.`);
            if (ok) setEdit(null);
          }}
        >
          {edit !== "type" && (
            <label className="ds-field">
              <span>{edit === "rename" ? "Room" : edit === "rent" ? "Rent a month" : "New bed"}</span>
              <input className={`nmbm-control w-32 ${edit === "rent" ? "is-mono" : ""}`} inputMode={edit === "rent" ? "decimal" : undefined} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
            </label>
          )}
          {(edit === "type" || edit === "bed") && <BedTypeSelect value={kind} onChange={setKind} label={edit === "type" ? "Every bed in this room" : "Type"} />}
          <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" disabled={busy || (edit !== "rent" && edit !== "type" && !value.trim()) || (edit === "type" && kind === common)}>
            Save
          </button>
          <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setEdit(null)}>
            Cancel
          </button>
          {edit === "rent" && <p className="w-full text-xs text-ds-muted">The rate offered when somebody is placed in this room. Nobody already living here changes.</p>}
          {edit === "type" && (
            <p className="w-full text-xs text-ds-muted">Sets every bed in use here. Anybody in one now counts as the new type from here on; stays that have ended keep the type they had.</p>
          )}
        </form>
      )}

      <div className="mt-2 flex flex-wrap gap-1.5">
        {room.beds.map((b) => (
          <button
            key={b.id}
            type="button"
            aria-expanded={openBed === b.id}
            className={`nmbm-btn nmbm-btn--sm ${b.active ? "nmbm-btn--secondary" : "nmbm-btn--quiet"} ds-num`}
            onClick={() => setOpenBed(openBed === b.id ? null : b.id)}
          >
            {room.name}
            {b.label}
            {!common && b.active && <span className="font-sans font-normal"> · {HOUSING_BED_TYPE_LABELS[b.bedType]}</span>}
            {!b.active && " (retired)"}
            {b.outages.some((o) => o.startsOn <= todayInOrg()) && " · out"}
          </button>
        ))}
      </div>
      {room.beds.map((b) => (openBed === b.id ? <BedPanel key={b.id} room={room} bed={b} busy={busy} send={send} /> : null))}
    </div>
  );
}

// One bed: its label, whether it's in the house, and when it's out.
function BedPanel({ room, bed, busy, send }: { room: SetupRoom; bed: SetupBed; busy: boolean; send: Send }) {
  const [label, setLabel] = useState(bed.label);
  const [kind, setKind] = useState<HousingBedType>(bed.bedType);
  const [outage, setOutage] = useState({ startsOn: todayInOrg(), endsOn: "", reason: "" });
  const name = `${room.name}${bed.label}`;
  return (
    <div className="mt-2 flex flex-col gap-3 border-t border-[var(--app-line)] pt-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="ds-field">
          <span>Bed</span>
          <input className="nmbm-control w-24" value={label} onChange={(e) => setLabel(e.target.value)} aria-label={`Relabel bed ${name}`} />
        </label>
        <button
          type="button"
          className="nmbm-btn nmbm-btn--dark nmbm-btn--sm"
          disabled={busy || !label.trim() || label.trim() === bed.label}
          onClick={() => void send(`/api/housing/beds/${bed.id}`, "PATCH", { label: label.trim() }, `Bed ${name} relabeled.`)}
        >
          Relabel
        </button>
        <button
          type="button"
          className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
          disabled={busy}
          onClick={() => void send(`/api/housing/beds/${bed.id}`, "PATCH", { active: !bed.active }, bed.active ? `Bed ${name} retired.` : `Bed ${name} brought back.`)}
        >
          {bed.active ? "Retire this bed" : "Bring the bed back"}
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <BedTypeSelect value={kind} onChange={setKind} />
        <button
          type="button"
          className="nmbm-btn nmbm-btn--dark nmbm-btn--sm"
          disabled={busy || kind === bed.bedType}
          onClick={() =>
            void send(`/api/housing/beds/${bed.id}`, "PATCH", { bedType: kind }, `Bed ${name} is now ${kindOf(kind)}. Anybody in it now counts as ${kindOf(kind)} from here; past stays keep their type.`)
          }
        >
          Change type
        </button>
      </div>

      {bed.outages.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {bed.outages.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-2">
              <Pill tone="muted">out</Pill>
              <span>
                from <DateText value={o.startsOn} />
                {o.endsOn ? (
                  <>
                    , back <DateText value={o.endsOn} />
                  </>
                ) : (
                  ", no date back yet"
                )}
                {o.reason && <span className="text-ds-muted"> · {o.reason}</span>}
              </span>
              <span className="flex-1" />
              {!o.endsOn && (
                <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" disabled={busy} onClick={() => void send(`/api/housing/outages/${o.id}/end`, "POST", { endsOn: todayInOrg() }, `Bed ${name} is back in service.`)}>
                  Back in service today
                </button>
              )}
              <button
                type="button"
                className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
                disabled={busy}
                onClick={() => {
                  const reason = window.prompt("Why is this outage being voided? It stays on file, marked void.");
                  if (reason?.trim()) void send(`/api/housing/outages/${o.id}/void`, "POST", { reason }, "Outage voided.");
                }}
              >
                Void
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          await send(`/api/housing/beds/${bed.id}/outages`, "POST", { startsOn: outage.startsOn, endsOn: outage.endsOn || null, reason: outage.reason || null }, `Bed ${name} marked out of service.`);
        }}
      >
        <label className="ds-field">
          <span>Out of service from</span>
          <input type="date" required className="nmbm-control" value={outage.startsOn} onChange={(e) => setOutage((o) => ({ ...o, startsOn: e.target.value }))} />
        </label>
        <label className="ds-field">
          <span>Back on</span>
          <input type="date" className="nmbm-control" value={outage.endsOn} min={outage.startsOn} onChange={(e) => setOutage((o) => ({ ...o, endsOn: e.target.value }))} />
        </label>
        <label className="ds-field min-w-[10rem] flex-1">
          <span>Reason</span>
          <input className="nmbm-control" value={outage.reason} onChange={(e) => setOutage((o) => ({ ...o, reason: e.target.value }))} placeholder="Window repair" />
        </label>
        <button className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" disabled={busy}>
          Record the outage
        </button>
      </form>
    </div>
  );
}
