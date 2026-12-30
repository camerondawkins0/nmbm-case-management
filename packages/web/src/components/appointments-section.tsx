import { useState } from "react";
import {
  APPOINTMENT_KIND_LABELS,
  APPOINTMENT_KINDS,
  APPOINTMENT_OUTCOME_LABELS,
  APPOINTMENT_OUTCOMES,
  nextFreeWeek,
  sameAppointmentOn,
  todayInOrg,
  type AppointmentKind,
  type AppointmentOutcome,
} from "@nmbm/shared";
import { can } from "../lib/use-me.js";
import type { AppointmentRow, Me, ParticipantDetail } from "../lib/types.js";
import { COL, DataTable, type Column } from "./data-table.js";
import { Pill } from "./flags.js";
import { useShowMore } from "./show-more.js";
import { DayAndTime, LogFailed, LogForm, RepeatFields, RowForm, RowTrail, stillOpen, useRecordLog, useRepeat, VoidForm, type AddBody } from "./record-log.js";

const STATE: Record<AppointmentRow["state"], { tone: "ok" | "warn" | "alert" | "muted"; label: string }> = {
  upcoming: { tone: "muted", label: "Coming up" },
  today: { tone: "ok", label: "Today" },
  outcome_due: { tone: "warn", label: "Outcome not recorded" },
  kept: { tone: "ok", label: APPOINTMENT_OUTCOME_LABELS.kept },
  missed: { tone: "alert", label: APPOINTMENT_OUTCOME_LABELS.missed },
  canceled: { tone: "muted", label: APPOINTMENT_OUTCOME_LABELS.canceled },
  void: { tone: "muted", label: "Void" },
};

const COLUMNS: Column[] = [
  { label: "When", width: COL.date },
  { label: "Who with and where" },
  { label: "Type", width: COL.person },
  { label: "Outcome", width: COL.staff },
  { label: "Actions", width: COL.actions, hideLabel: true },
];

// The client's appointments, whoever they're with: the clinic, the housing
// authority, the court. A log NMBM keep, not a calendar that books.
export function AppointmentsSection({ record, me, onChanged }: { record: ParticipantDetail; me: Me; onChanged: (message: string) => void }) {
  const log = useRecordLog<AppointmentRow[]>(`/api/participants/${record.id}/appointments`, onChanged);
  const writes = can(me, "appointments.write") && record.canWrite;
  const rows = log.data ?? [];
  // Still wanting something: to come, or gone by with nothing said. Soonest
  // first, so what's overdue for an answer is at the top.
  const scheduled = rows.filter((r) => stillOpen(r.state)).reverse();
  const adds = writes && record.episodeStatus === "open";
  const add = (body: AddBody) =>
    log.send("POST", `/api/participants/${record.id}/appointments`, body, body.repeat ? `${body.repeat.times} appointments added.` : "Appointment added.");
  // The days already down for the same appointment, so repeating it starts
  // after them.
  const daysOf = (a: AppointmentRow) => rows.filter((r) => sameAppointmentOn([r], a, r.appointmentDate)).map((r) => r.appointmentDate);
  const past = useShowMore(rows.filter((r) => !stillOpen(r.state)));

  const table = (list: AppointmentRow[]) => (
    <DataTable columns={writes ? COLUMNS : COLUMNS.slice(0, -1)}>
      {list.flatMap((a) => {
        const isVoid = a.state === "void";
        const form = log.open?.endsWith(`:${a.id}`) ? log.open.split(":")[0] : null;
        return [
          <tr key={a.id}>
            <td>
              <DayAndTime day={a.appointmentDate} time={a.startTime} struck={isVoid} />
            </td>
            <td>
              <span className={isVoid ? "text-ds-muted line-through" : "font-medium text-ds-ink"}>{a.withWhom}</span>
              {a.location && <span className="block text-ds-secondary">{a.location}</span>}
              {a.note && <span className="mt-1 block whitespace-pre-wrap text-xs text-ds-secondary">{a.note}</span>}
              <RowTrail row={a} />
            </td>
            <td>{APPOINTMENT_KIND_LABELS[a.kind]}</td>
            <td>
              <Pill tone={STATE[a.state].tone}>{STATE[a.state].label}</Pill>
              {a.outcomeByName && !isVoid && <span className="mt-0.5 block text-xs text-ds-muted">{a.outcomeByName}</span>}
            </td>
            {writes && (
              <td>
                {!isVoid && (
                  <span className="flex flex-wrap gap-x-3 gap-y-1">
                    <button type="button" className="ds-text-btn" onClick={() => log.setOpen(`outcome:${a.id}`)}>
                      Outcome
                    </button>
                    <button type="button" className="ds-text-btn" onClick={() => log.setOpen(`edit:${a.id}`)}>
                      Edit
                    </button>
                    {adds && (
                      <button type="button" className="ds-text-btn" onClick={() => log.setOpen(`repeat:${a.id}`)}>
                        Repeat
                      </button>
                    )}
                    <button type="button" className="ds-text-btn" onClick={() => log.setOpen(`void:${a.id}`)}>
                      Void
                    </button>
                  </span>
                )}
              </td>
            )}
          </tr>,
          form && (
            <RowForm key={`${a.id}-form`} columns={COLUMNS.length}>
              {form === "edit" && (
                <AppointmentForm
                  appointment={a}
                  busy={log.busy}
                  error={log.error}
                  onCancel={() => log.setOpen(null)}
                  onSubmit={(body) => log.send("PATCH", `/api/appointments/${a.id}`, body, "Appointment changed.")}
                />
              )}
              {/* A new one like this, a week on: everything but the day is typed already. */}
              {form === "repeat" && (
                <AppointmentForm
                  like={a}
                  firstDay={nextFreeWeek(a.appointmentDate, daysOf(a), todayInOrg())}
                  busy={log.busy}
                  error={log.error}
                  onCancel={() => log.setOpen(null)}
                  onSubmit={add}
                />
              )}
              {form === "outcome" && (
                <OutcomeForm
                  appointment={a}
                  busy={log.busy}
                  error={log.error}
                  onCancel={() => log.setOpen(null)}
                  onSubmit={(outcome) => log.send("POST", `/api/appointments/${a.id}/outcome`, { outcome }, outcome ? "Outcome recorded." : "Outcome taken back.")}
                />
              )}
              {form === "void" && (
                <VoidForm
                  what="appointment"
                  busy={log.busy}
                  error={log.error}
                  onCancel={() => log.setOpen(null)}
                  onSubmit={(reason) => log.send("POST", `/api/appointments/${a.id}/void`, { reason }, "Appointment voided.")}
                />
              )}
            </RowForm>
          ),
        ];
      })}
    </DataTable>
  );

  return (
    <section aria-labelledby="appointments-heading" className="nmbm-card nmbm-card--dense">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="appointments-heading" className="ds-section-heading">
          Appointments
        </h2>
        {adds && log.open !== "new" && (
          <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" onClick={() => log.setOpen("new")}>
            Add an appointment
          </button>
        )}
      </div>
      {log.open === "new" && (
        <div className="mt-3">
          <AppointmentForm
            busy={log.busy}
            error={log.error}
            onCancel={() => log.setOpen(null)}
            onSubmit={add}
          />
        </div>
      )}
      {log.failed && <LogFailed onRetry={log.load} />}
      {log.data && rows.length === 0 && <p className="mt-3 text-sm text-ds-muted">No appointments yet.</p>}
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

// Here and on Today, where the same question is asked in the list.
export function OutcomeForm({
  appointment,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  appointment: Pick<AppointmentRow, "appointmentDate" | "outcome">;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (outcome: AppointmentOutcome | null) => void;
}) {
  // Before its day, the only thing that can have happened is calling it off.
  const early = appointment.appointmentDate > todayInOrg();
  const choices = APPOINTMENT_OUTCOMES.filter((o) => !early || o === "canceled");
  const [outcome, setOutcome] = useState<AppointmentOutcome | "">(appointment.outcome ?? choices[0]!);
  return (
    <LogForm busy={busy} error={error} onCancel={onCancel} onSubmit={() => onSubmit(outcome || null)}>
      <label className="ds-field">
        What happened
        <select className="nmbm-control" value={outcome} onChange={(e) => setOutcome(e.target.value as AppointmentOutcome | "")}>
          {choices.map((o) => (
            <option key={o} value={o}>
              {APPOINTMENT_OUTCOME_LABELS[o]}
            </option>
          ))}
          {appointment.outcome && <option value="">Nothing yet (take the outcome back)</option>}
        </select>
      </label>
    </LogForm>
  );
}

// Changing one (`appointment`), or adding one: from nothing, or from one
// that's already here (`like`).
function AppointmentForm({
  appointment,
  like = appointment,
  firstDay,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  appointment?: AppointmentRow;
  like?: AppointmentRow;
  firstDay?: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (body: AddBody) => void;
}) {
  const [kind, setKind] = useState<AppointmentKind>(like?.kind ?? "medical");
  const [appointmentDate, setDate] = useState(appointment?.appointmentDate ?? firstDay ?? todayInOrg());
  const [startTime, setTime] = useState(like?.startTime ?? "");
  const [withWhom, setWith] = useState(like?.withWhom ?? "");
  const [location, setLocation] = useState(like?.location ?? "");
  const [note, setNote] = useState(like?.note ?? "");
  const [outcome, setOutcome] = useState<AppointmentOutcome | "">("");
  const repeat = useRepeat();
  // Logging one that has already been: say how it went in the same go.
  const asksOutcome = !appointment && appointmentDate <= todayInOrg();
  return (
    <LogForm
      busy={busy}
      error={error}
      onCancel={onCancel}
      onSubmit={() =>
        onSubmit({
          kind,
          appointmentDate,
          startTime,
          withWhom,
          location,
          note,
          ...(asksOutcome && outcome ? { outcome } : {}),
          ...(appointment ? {} : { repeat: repeat.read }),
        })
      }
    >
      <label className="ds-field">
        Type
        <select className="nmbm-control" value={kind} onChange={(e) => setKind(e.target.value as AppointmentKind)}>
          {APPOINTMENT_KINDS.map((k) => (
            <option key={k} value={k}>
              {APPOINTMENT_KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </label>
      <label className="ds-field">
        Date
        <input type="date" required className="nmbm-control" value={appointmentDate} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label className="ds-field">
        Time (optional)
        <input type="time" className="nmbm-control" value={startTime} onChange={(e) => setTime(e.target.value)} />
      </label>
      {asksOutcome && (
        <label className="ds-field">
          {repeat.every ? "What happened at the first" : "What happened"}
          <select className="nmbm-control" value={outcome} onChange={(e) => setOutcome(e.target.value as AppointmentOutcome | "")}>
            <option value="">Not known yet</option>
            {APPOINTMENT_OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {APPOINTMENT_OUTCOME_LABELS[o]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="ds-field min-w-[14rem] flex-1">
        Who with
        <input required className="nmbm-control" value={withWhom} maxLength={200} placeholder="Clinic, agency or person" onChange={(e) => setWith(e.target.value)} />
      </label>
      <label className="ds-field min-w-[14rem] flex-1">
        Where (optional)
        <input className="nmbm-control" value={location} maxLength={300} placeholder="Address, phone or video" onChange={(e) => setLocation(e.target.value)} />
      </label>
      <label className="ds-field w-full">
        Note (optional)
        <textarea rows={2} className="nmbm-control" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
      </label>
      {!appointment && <RepeatFields first={appointmentDate} repeat={repeat} />}
    </LogForm>
  );
}
