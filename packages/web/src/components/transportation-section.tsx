import { useEffect, useState } from "react";
import {
  APPOINTMENT_KIND_LABELS,
  RIDE_KIND_LABELS,
  RIDE_KINDS,
  RIDE_OUTCOME_LABELS,
  RIDE_OUTCOMES,
  addDays,
  daysBetween,
  nextFreeWeek,
  sameAppointmentOn,
  todayInOrg,
  type RideKind,
  type RideOutcome,
} from "@nmbm/shared";
import { api } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import type { AppointmentRow, Me, ParticipantDetail, RideRow, RidesRecord } from "../lib/types.js";
import { COL, DataTable, type Column } from "./data-table.js";
import { Pill } from "./flags.js";
import { money } from "./housing-section.js";
import { useShowMore } from "./show-more.js";
import { DayAndTime, LogFailed, LogForm, RepeatFields, RowForm, RowTrail, stillOpen, useRecordLog, useRepeat, VoidForm, type AddBody } from "./record-log.js";

const STATE: Record<RideRow["state"], { tone: "ok" | "warn" | "alert" | "muted"; label: string }> = {
  upcoming: { tone: "muted", label: "Coming up" },
  today: { tone: "ok", label: "Today" },
  outcome_due: { tone: "warn", label: "Outcome not recorded" },
  completed: { tone: "ok", label: RIDE_OUTCOME_LABELS.completed },
  no_show: { tone: "alert", label: RIDE_OUTCOME_LABELS.no_show },
  canceled: { tone: "muted", label: RIDE_OUTCOME_LABELS.canceled },
  void: { tone: "muted", label: "Void" },
};

const COLUMNS: Column[] = [
  { label: "When", width: COL.date },
  { label: "From and to" },
  { label: "Type", width: COL.staff },
  { label: "Price", width: COL.money },
  { label: "Outcome", width: COL.staff },
  { label: "Actions", width: COL.actions, hideLabel: true },
];

const PRICE = "\\d{1,7}(\\.\\d{1,2})?";

// Rides NMBM arranged for the client: how, from where to where, and what
// they cost. A log, not a booking.
export function TransportationSection({ record, me, onChanged }: { record: ParticipantDetail; me: Me; onChanged: (message: string) => void }) {
  const log = useRecordLog<RidesRecord>(`/api/participants/${record.id}/rides`, onChanged);
  const writes = can(me, "transportation.write") && record.canWrite;
  const rows = log.data?.rides ?? [];
  // Soonest first, so one overdue for an answer is at the top.
  const scheduled = rows.filter((r) => stillOpen(r.state)).reverse();
  const adds = writes && record.episodeStatus === "open";
  const add = (body: AddBody) =>
    log.send("POST", `/api/participants/${record.id}/rides`, body, body.repeat ? `${body.repeat.times} rides added.` : "Ride added.");
  // The days already down for the same trip, so repeating it starts after them.
  const daysOf = (r: RideRow) =>
    rows.filter((x) => x.state !== "void" && x.fromAddress === r.fromAddress && x.toAddress === r.toAddress).map((x) => x.rideDate);
  const past = useShowMore(rows.filter((r) => !stillOpen(r.state)));

  const table = (list: RideRow[]) => (
    <DataTable columns={writes ? COLUMNS : COLUMNS.slice(0, -1)}>
      {list.flatMap((r) => {
        const isVoid = r.state === "void";
        const form = log.open?.endsWith(`:${r.id}`) ? log.open.split(":")[0] : null;
        return [
          <tr key={r.id}>
            <td>
              <DayAndTime day={r.rideDate} time={r.pickupTime} struck={isVoid} />
            </td>
            <td>
              <span className={isVoid ? "text-ds-muted line-through" : "text-ds-ink"}>
                <span className="block">
                  <span className="text-ds-muted">From</span> {r.fromAddress}
                </span>
                <span className="block">
                  <span className="text-ds-muted">To</span> {r.toAddress}
                  {r.roundTrip && " and back"}
                </span>
              </span>
              {r.appointment && (
                <span className="mt-1 block text-xs text-ds-secondary">
                  For the appointment with {r.appointment.withWhom} · {APPOINTMENT_KIND_LABELS[r.appointment.kind]}
                </span>
              )}
              {r.note && <span className="mt-1 block whitespace-pre-wrap text-xs text-ds-secondary">{r.note}</span>}
              <RowTrail row={r}>{r.driverOrConfirmation && `Driver or confirmation: ${r.driverOrConfirmation} · `}</RowTrail>
            </td>
            <td>{RIDE_KIND_LABELS[r.kind]}</td>
            <td className={isVoid ? "text-ds-muted line-through" : ""}>{r.price ? money(r.price) : <span className="text-ds-muted">None</span>}</td>
            <td>
              <Pill tone={STATE[r.state].tone}>{STATE[r.state].label}</Pill>
              {r.outcomeByName && !isVoid && <span className="mt-0.5 block text-xs text-ds-muted">{r.outcomeByName}</span>}
            </td>
            {writes && (
              <td>
                {!isVoid && (
                  <span className="flex flex-wrap gap-x-3 gap-y-1">
                    <button type="button" className="ds-text-btn" onClick={() => log.setOpen(`outcome:${r.id}`)}>
                      Outcome
                    </button>
                    <button type="button" className="ds-text-btn" onClick={() => log.setOpen(`edit:${r.id}`)}>
                      Edit
                    </button>
                    {adds && (
                      <button type="button" className="ds-text-btn" onClick={() => log.setOpen(`repeat:${r.id}`)}>
                        Repeat
                      </button>
                    )}
                    <button type="button" className="ds-text-btn" onClick={() => log.setOpen(`void:${r.id}`)}>
                      Void
                    </button>
                  </span>
                )}
              </td>
            )}
          </tr>,
          form && (
            <RowForm key={`${r.id}-form`} columns={COLUMNS.length}>
              {form === "edit" && (
                <RideForm
                  ride={r}
                  record={record}
                  busy={log.busy}
                  error={log.error}
                  onCancel={() => log.setOpen(null)}
                  onSubmit={(body) => log.send("PATCH", `/api/rides/${r.id}`, body, "Ride changed.")}
                />
              )}
              {/* A new one like this, a week on: everything but the day is typed already. */}
              {form === "repeat" && (
                <RideForm
                  like={r}
                  firstDay={nextFreeWeek(r.rideDate, daysOf(r), todayInOrg())}
                  record={record}
                  busy={log.busy}
                  error={log.error}
                  onCancel={() => log.setOpen(null)}
                  onSubmit={add}
                />
              )}
              {form === "outcome" && (
                <OutcomeForm
                  ride={r}
                  busy={log.busy}
                  error={log.error}
                  onCancel={() => log.setOpen(null)}
                  onSubmit={(body) => log.send("POST", `/api/rides/${r.id}/outcome`, body, body.outcome ? "Outcome recorded." : "Outcome taken back.")}
                />
              )}
              {form === "void" && (
                <VoidForm
                  what="ride"
                  busy={log.busy}
                  error={log.error}
                  onCancel={() => log.setOpen(null)}
                  onSubmit={(reason) => log.send("POST", `/api/rides/${r.id}/void`, { reason }, "Ride voided.")}
                />
              )}
            </RowForm>
          ),
        ];
      })}
    </DataTable>
  );

  return (
    <section aria-labelledby="transportation-heading" className="nmbm-card nmbm-card--dense">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="transportation-heading" className="ds-section-heading">
          Transportation
        </h2>
        {adds && log.open !== "new" && (
          <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" onClick={() => log.setOpen("new")}>
            Add a ride
          </button>
        )}
      </div>
      {rows.length > 0 && (
        <p className="mt-1 text-sm text-ds-secondary">
          {money(log.data!.spent)} spent on rides so far. Rides still to come aren't counted.
        </p>
      )}
      {log.open === "new" && (
        <div className="mt-3">
          <RideForm
            record={record}
            busy={log.busy}
            error={log.error}
            onCancel={() => log.setOpen(null)}
            onSubmit={add}
          />
        </div>
      )}
      {log.failed && <LogFailed onRetry={log.load} />}
      {log.data && rows.length === 0 && <p className="mt-3 text-sm text-ds-muted">No rides yet.</p>}
      {scheduled.length > 0 && (
        <div className="mt-4 flex flex-col gap-2">
          <h3 className="nmbm-label">Scheduled</h3>
          {table(scheduled)}
        </div>
      )}
      {past.shown.length > 0 && (
        <div className="mt-5 flex flex-col gap-2">
          <h3 className="nmbm-label">Past</h3>
          {table(past.shown)}
          {past.toggle}
        </div>
      )}
    </section>
  );
}

function OutcomeForm({
  ride,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  ride: RideRow;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (body: { outcome: RideOutcome | null; price: string }) => void;
}) {
  const early = ride.rideDate > todayInOrg();
  const choices = RIDE_OUTCOMES.filter((o) => !early || o === "canceled");
  const first = ride.outcome ?? choices[0]!;
  const [outcome, setOutcome] = useState<RideOutcome | "">(first);
  // A ride that didn't happen usually wasn't charged; the price agreed for
  // it shouldn't go on counting as spent because nobody cleared the box.
  const priceFor = (o: RideOutcome | "") => (o === ride.outcome || o === "completed" || o === "" ? (ride.price ?? "") : "");
  const [price, setPrice] = useState(priceFor(first));
  return (
    <LogForm busy={busy} error={error} onCancel={onCancel} onSubmit={() => onSubmit({ outcome: outcome || null, price })}>
      <label className="ds-field">
        What happened
        <select
          className="nmbm-control"
          value={outcome}
          onChange={(e) => {
            const next = e.target.value as RideOutcome | "";
            setOutcome(next);
            setPrice(priceFor(next));
          }}
        >
          {choices.map((o) => (
            <option key={o} value={o}>
              {RIDE_OUTCOME_LABELS[o]}
            </option>
          ))}
          {ride.outcome && <option value="">Nothing yet (take the outcome back)</option>}
        </select>
      </label>
      <label className="ds-field">
        {outcome === "canceled" || outcome === "no_show" ? "Charged anyway ($, optional)" : "Final price ($, optional)"}
        <input inputMode="decimal" pattern={PRICE} title="An amount in dollars, like 18 or 18.50" className="nmbm-control" value={price} onChange={(e) => setPrice(e.target.value)} />
      </label>
    </LogForm>
  );
}

// Changing one (`ride`), or adding one: from nothing, or from one that's
// already here (`like`).
function RideForm({
  ride,
  like = ride,
  firstDay,
  record,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  ride?: RideRow;
  like?: RideRow;
  firstDay?: string;
  record: ParticipantDetail;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (body: AddBody) => void;
}) {
  const { addressLine1, addressLine2, city, state, postalCode } = record.details;
  const home = addressLine1 ? [addressLine1, addressLine2, city, [state, postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "";
  const [kind, setKind] = useState<RideKind>(like?.kind ?? "shared_ride");
  const [rideDate, setDate] = useState(ride?.rideDate ?? firstDay ?? todayInOrg());
  const [pickupTime, setTime] = useState(like?.pickupTime ?? "");
  // Most rides start from home; it's there to change.
  const [fromAddress, setFrom] = useState(like?.fromAddress ?? home);
  const [toAddress, setTo] = useState(like?.toAddress ?? "");
  const [roundTrip, setRoundTrip] = useState(like?.roundTrip ?? false);
  const [price, setPrice] = useState(like?.price ?? "");
  // Not brought over from the one it's like: a booking's number is its own.
  const [driverOrConfirmation, setDriver] = useState(ride?.driverOrConfirmation ?? "");
  const [appointmentId, setAppointment] = useState(ride?.appointmentId ?? "");
  const [note, setNote] = useState(like?.note ?? "");
  const [outcome, setOutcome] = useState<RideOutcome | "">("");
  const repeat = useRepeat();
  const [appointments, setAppointments] = useState<AppointmentRow[]>([]);
  useEffect(() => {
    api<AppointmentRow[]>(`/api/participants/${record.id}/appointments`)
      .then((all) => {
        const live = all.filter((a) => a.state !== "void");
        setAppointments(live);
        // Repeating a ride to an appointment: for that week's turn of it.
        const was = live.find((a) => a.id === like?.appointmentId);
        if (!ride && like && was) {
          const day = addDays(was.appointmentDate, daysBetween(like.rideDate, rideDate));
          setAppointment(sameAppointmentOn(live, was, day)?.id ?? "");
        }
      })
      .catch(() => setAppointments([]));
    // Once, as the form opens: from then on the choice is the person's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.id]);

  // Choosing the appointment fills in its day and place, where nothing has
  // been typed for the place yet.
  function chooseAppointment(id: string) {
    setAppointment(id);
    const a = appointments.find((x) => x.id === id);
    if (!a || ride) return;
    setDate(a.appointmentDate);
    if (!toAddress && a.location) setTo(a.location);
  }
  const asksOutcome = !ride && rideDate <= todayInOrg();
  // One linked before it was voided isn't offered again, nor sent back.
  const linkable = appointmentId === "" || appointments.some((a) => a.id === appointmentId);

  return (
    <LogForm
      busy={busy}
      error={error}
      onCancel={onCancel}
      onSubmit={() =>
        onSubmit({
          kind,
          rideDate,
          pickupTime,
          fromAddress,
          toAddress,
          roundTrip,
          price,
          driverOrConfirmation,
          note,
          ...(linkable ? { appointmentId: appointmentId || null } : {}),
          ...(asksOutcome && outcome ? { outcome } : {}),
          ...(ride ? {} : { repeat: repeat.read }),
        })
      }
    >
      <label className="ds-field">
        Type
        <select className="nmbm-control" value={kind} onChange={(e) => setKind(e.target.value as RideKind)}>
          {RIDE_KINDS.map((k) => (
            <option key={k} value={k}>
              {RIDE_KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </label>
      {appointments.length > 0 && (
        <label className="ds-field min-w-0 max-w-full">
          For an appointment (optional)
          <select className="nmbm-control max-w-full" value={linkable ? appointmentId : ""} onChange={(e) => chooseAppointment(e.target.value)}>
            <option value="">No</option>
            {appointments.map((a) => (
              <option key={a.id} value={a.id}>
                {a.appointmentDate} · {a.withWhom}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="ds-field">
        Date
        <input type="date" required className="nmbm-control" value={rideDate} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label className="ds-field">
        Pickup time (optional)
        <input type="time" className="nmbm-control" value={pickupTime} onChange={(e) => setTime(e.target.value)} />
      </label>
      <label className="ds-field">
        Price ($, optional)
        <input inputMode="decimal" pattern={PRICE} title="An amount in dollars, like 18 or 18.50" className="nmbm-control" value={price} onChange={(e) => setPrice(e.target.value)} />
      </label>
      {asksOutcome && (
        <label className="ds-field">
          {repeat.every ? "What happened on the first" : "What happened"}
          <select className="nmbm-control" value={outcome} onChange={(e) => setOutcome(e.target.value as RideOutcome | "")}>
            <option value="">Not known yet</option>
            {RIDE_OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {RIDE_OUTCOME_LABELS[o]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="ds-field min-w-[16rem] flex-1 basis-[calc(50%-0.75rem)]">
        Starting address
        <input required className="nmbm-control" value={fromAddress} maxLength={300} onChange={(e) => setFrom(e.target.value)} />
      </label>
      <label className="ds-field min-w-[16rem] flex-1 basis-[calc(50%-0.75rem)]">
        Destination address
        <input required className="nmbm-control" value={toAddress} maxLength={300} onChange={(e) => setTo(e.target.value)} />
      </label>
      <label className="flex w-full items-center gap-2 text-sm text-ds-ink">
        <input type="checkbox" checked={roundTrip} onChange={(e) => setRoundTrip(e.target.checked)} />
        Round trip (the price covers both ways)
      </label>
      <label className="ds-field min-w-[16rem] flex-1 basis-[calc(50%-0.75rem)]">
        Driver or confirmation number (optional)
        <input className="nmbm-control" value={driverOrConfirmation} maxLength={200} onChange={(e) => setDriver(e.target.value)} />
      </label>
      <label className="ds-field min-w-[16rem] flex-1 basis-[calc(50%-0.75rem)]">
        Note (optional)
        <input className="nmbm-control" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
      </label>
      {!ride && (
        <RepeatFields first={rideDate} repeat={repeat}>
          {appointmentId && <p>Each ride goes with that week's appointment, where there is one.</p>}
          {driverOrConfirmation && <p>The driver or confirmation number is kept on the first ride only.</p>}
          {price && <p>The price is for each ride.</p>}
        </RepeatFields>
      )}
    </LogForm>
  );
}
