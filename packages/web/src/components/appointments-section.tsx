import { useState } from "react";
import {
  APPOINTMENT_KIND_LABELS,
  APPOINTMENT_KINDS,
  APPOINTMENT_OUTCOME_LABELS,
  APPOINTMENT_OUTCOMES,
  todayInOrg,
  type AppointmentKind,
  type AppointmentOutcome,
} from "@nmbm/shared";
import { can } from "../lib/use-me.js";
import type { AppointmentRow, Me, ParticipantDetail } from "../lib/types.js";
import { COL, DataTable, type Column } from "./data-table.js";
import { Pill } from "./flags.js";
import { useShowMore } from "./show-more.js";
import { DayAndTime, LogFailed, LogForm, RowForm, RowTrail, stillOpen, useRecordLog, VoidForm } from "./record-log.js";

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
        {writes && record.episodeStatus === "open" && log.open !== "new" && (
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
            onSubmit={(body) => log.send("POST", `/api/participants/${record.id}/appointments`, body, "Appointment added.")}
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

function AppointmentForm({
  appointment,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  appointment?: AppointmentRow;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (body: object) => void;
}) {
  const [kind, setKind] = useState<AppointmentKind>(appointment?.kind ?? "medical");
  const [appointmentDate, setDate] = useState(appointment?.appointmentDate ?? todayInOrg());
  const [startTime, setTime] = useState(appointment?.startTime ?? "");
  const [withWhom, setWith] = useState(appointment?.withWhom ?? "");
  const [location, setLocation] = useState(appointment?.location ?? "");
  const [note, setNote] = useState(appointment?.note ?? "");
  const [outcome, setOutcome] = useState<AppointmentOutcome | "">("");
  // Logging one that has already been: say how it went in the same go.
  const asksOutcome = !appointment && appointmentDate <= todayInOrg();
  return (
    <LogForm
      busy={busy}
      error={error}
      onCancel={onCancel}
      onSubmit={() =>
        onSubmit({ kind, appointmentDate, startTime, withWhom, location, note, ...(asksOutcome && outcome ? { outcome } : {}) })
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
          What happened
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
    </LogForm>
  );
}
