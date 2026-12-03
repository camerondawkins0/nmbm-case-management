import { Link } from "react-router-dom";
import { HOUSING_BED_TYPE_LABELS } from "@nmbm/shared";
import { Pill } from "../flags.js";
import { money } from "../housing-section.js";
import { DateText } from "../dates.js";
import { bedName, personName, type BedRow } from "./types.js";

// The board: every bed in the house, taken or not. Occupancy is read off
// the placement dates on the server, so a bed can never show as free
// while somebody is living in it.
export function BedBoard({ beds, onPick, canPlace }: { beds: BedRow[]; onPick: (bed: BedRow) => void; canPlace: boolean }) {
  if (beds.length === 0) {
    return <p className="nmbm-card nmbm-card--dense text-sm text-ds-muted">No rooms or beds are set up yet. They're added on the Rooms and beds tab, and the board fills in.</p>;
  }
  const rooms = new Map<string, { name: string; beds: BedRow[] }>();
  for (const b of beds) {
    const room = rooms.get(b.roomId) ?? { name: b.roomName, beds: [] };
    room.beds.push(b);
    rooms.set(b.roomId, room);
  }
  return (
    <div className="flex flex-col gap-2.5">
      {[...rooms.entries()].map(([id, room]) => (
        <div key={id} className="ds-bed-room">
          <span className="ds-bed-room__name">Room {room.name}</span>
          {room.beds.map((b) => (
            <BedTile key={b.bedId} bed={b} onPick={onPick} canPlace={canPlace} />
          ))}
        </div>
      ))}
    </div>
  );
}

function BedTile({ bed, onPick, canPlace }: { bed: BedRow; onPick: (bed: BedRow) => void; canPlace: boolean }) {
  // Out of service first: a bed out for repair isn't a place to put
  // anybody, whatever its occupancy would otherwise say.
  const kind = bed.offline ? "offline" : bed.occupancy;
  // A free bed is an invitation to place somebody; a taken one is a record
  // to open. Somebody else's client's bed opens nothing.
  const actionable = !bed.offline && (bed.occupancy === "vacant" ? canPlace : !bed.hidden);
  const state = bed.offline ? "out of service" : bed.occupancy === "vacant" ? "vacant" : bed.occupancy === "on_hold" ? "held" : "occupied";
  return (
    <button
      type="button"
      className={`ds-bed ds-bed--${kind}`}
      disabled={!actionable}
      onClick={() => onPick(bed)}
      aria-label={`Bed ${bedName(bed)}, ${HOUSING_BED_TYPE_LABELS[bed.bedType].toLowerCase()}, ${state}${bed.hidden ? "" : bed.participantId ? `, ${personName(bed)}` : ""}`}
    >
      <span className="flex items-center gap-1.5">
        <span className="ds-bed__label">{bedName(bed)}</span>
        <span className="text-xs text-ds-muted">{HOUSING_BED_TYPE_LABELS[bed.bedType]}</span>
        <span className="flex-1" />
        {bed.offline && <Pill tone="muted">out</Pill>}
        {!bed.offline && bed.occupancy === "on_hold" && <Pill tone="warn">held</Pill>}
      </span>
      {bed.offline ? (
        <span className="text-ds-muted">{bed.offlineReason ?? "Out of service"}</span>
      ) : bed.hidden ? (
        <span className="text-ds-muted">Occupied</span>
      ) : bed.participantId ? (
        <>
          <span className="ds-person truncate">{personName(bed)}</span>
          <span className="text-xs text-ds-muted">
            <span className="ds-num">{bed.nights}</span> night{bed.nights === 1 ? "" : "s"} · since <DateText value={bed.entryDate} />
          </span>
          {/* What they pay, on the tile: "who owes rent this month" is a
              question asked of the whole board at once. */}
          {bed.monthlyRent && <span className="ds-num text-xs text-ds-muted">{money(bed.monthlyRent)}/mo</span>}
        </>
      ) : (
        <span className="text-ds-muted">Vacant{bed.roomMonthlyRent ? ` · ${money(bed.roomMonthlyRent)}/mo` : ""}</span>
      )}
    </button>
  );
}

// The line above the board: what's free right now, and what isn't.
export function BoardSummary({ beds }: { beds: BedRow[] }) {
  const offline = beds.filter((b) => b.offline).length;
  const occupied = beds.filter((b) => !b.offline && b.occupancy === "occupied").length;
  const held = beds.filter((b) => !b.offline && b.occupancy === "on_hold").length;
  const vacant = beds.length - offline - occupied - held;
  const inService = occupied + held + vacant;
  return (
    <div className="ds-stats" role="region" aria-label="Occupancy now">
      <Stat label="Occupied" value={occupied} />
      <Stat label="Vacant" value={vacant} />
      {held > 0 && <Stat label="Held" value={held} />}
      {offline > 0 && <Stat label="Out of service" value={offline} />}
      <Stat label="Occupancy" value={inService > 0 ? `${Math.round((occupied / inService) * 100)}%` : "—"} />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="ds-stat">
      <span className="ds-stat__label">{label}</span>
      <span className="ds-stat__value">{value}</span>
    </div>
  );
}

export function PersonLink({ p, tab = "housing" }: { p: { participantId: string; firstName: string | null; lastName: string | null }; tab?: string }) {
  return (
    <Link to={`/participants/${p.participantId}?tab=${tab}`} className="ds-person hover:underline">
      {personName(p)}
    </Link>
  );
}
