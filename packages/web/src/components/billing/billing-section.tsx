import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  CS_SERVICE_LABELS,
  ECM_EVENT_TYPE_LABELS,
  ECM_MODALITIES,
  ECM_MODALITY_LABELS,
  ECM_POPULATION_LABELS,
  ECM_POPULATIONS,
  ENCOUNTER_STATE_LABELS,
  SDOH_DIAGNOSIS_CODES,
  addDays,
  todayInOrg,
  type EcmModality,
  type EncounterState,
} from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { can } from "../../lib/use-me.js";
import type { Me } from "../../lib/types.js";
import { DateText } from "../dates.js";
import { Pill } from "../flags.js";
import { money } from "../housing-section.js";
import { useShowMore } from "../show-more.js";
import type { BillingContract, EcmEncounter, EcmEnrollment, NoteBilling, NoteCode, ParticipantBilling } from "./types.js";
import { DiagnosisPicker, type DiagnosisOption } from "./diagnosis-picker.js";
import { CS_STATE_TONE, csLineLabel } from "./cs-billing.js";

// NMBM's own codes first (they're the ones chosen on purpose), then the
// social needs codes that come with the app, each code once.
export function diagnosisOptions(own: DiagnosisOption[]): DiagnosisOption[] {
  const seen = new Set(own.map((o) => o.code));
  return [...own, ...SDOH_DIAGNOSIS_CODES.filter(([code]) => !seen.has(code)).map(([code, name]) => ({ code, name }))];
}

const field = "nmbm-control";
const label = "ds-field";
const h3 = "nmbm-label";
const small = "nmbm-btn nmbm-btn--secondary nmbm-btn--sm";
const primary = "nmbm-btn nmbm-btn--dark nmbm-btn--sm";

export const STATE_TONE: Record<EncounterState, "ok" | "warn" | "alert" | "muted" | "gold"> = {
  ready: "ok",
  awaiting_note_approval: "warn",
  not_covered: "alert",
  invoiced: "gold",
  voided: "muted",
};

export function codeOf(e: Pick<EcmEncounter, "hcpcsCode" | "modifier">) {
  return `${e.hcpcsCode}${e.modifier ? `-${e.modifier.replace(/,/g, "-")}` : ""}`;
}

// The common CMS places of service; anything else is typed.
export const PLACES: [string, string][] = [
  ["12", "12 · Home"],
  ["11", "11 · Office"],
  ["02", "02 · Telehealth, not at home"],
  ["10", "10 · Telehealth, at home"],
  ["04", "04 · Homeless shelter"],
  ["16", "16 · Temporary lodging"],
  ["27", "27 · Outreach site or street"],
  ["99", "99 · Other place"],
];

// Health plan billing on a client's record: which contract they're
// enrolled under for ECM, and what their notes billed. Every button is
// checked again on the server.
export function BillingSection({
  participantId,
  canWrite,
  me,
  onChanged,
  onError,
}: {
  participantId: string;
  canWrite: boolean;
  me: Me;
  onChanged: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [data, setData] = useState<ParticipantBilling | null>(null);
  const [contracts, setContracts] = useState<BillingContract[]>([]);
  const [open, setOpen] = useState<"enroll" | { end: string } | { change: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const enrolls = can(me, "billing.enroll") && canWrite;
  const voids = can(me, "billing.encounters.void") && canWrite;

  const load = useCallback(() => {
    api<ParticipantBilling>(`/api/participants/${participantId}/billing`)
      .then(setData)
      .catch(() => setData(null));
  }, [participantId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (enrolls) api<BillingContract[]>("/api/billing/contracts").then(setContracts).catch(() => setContracts([]));
  }, [enrolls]);
  const encounters = useShowMore(data?.encounters ?? []);
  const csLines = useShowMore(data?.csLines ?? []);

  if (!data) return null;

  async function send(url: string, body: unknown, message: string, method = "POST") {
    setBusy(true);
    try {
      await api(url, { method, body: JSON.stringify(body) });
      setOpen(null);
      onChanged(message);
      load();
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }
  function voidEncounter(e: EcmEncounter) {
    const reason = window.prompt(
      e.invoiceNumber
        ? `This is on invoice ${e.invoiceNumber}. Why is it being withdrawn? It stays on the record, marked void.`
        : "Why is this billing being voided? It stays on the record, marked void.",
    );
    if (reason?.trim()) void send(`/api/ecm-encounters/${e.id}/void`, { reason }, "Billing voided.");
  }

  const today = todayInOrg();
  // The one covering today. A new enrollment can be recorded to start
  // tomorrow while the ended one still covers today, and the heading
  // shouldn't name the new one before it begins.
  const current = data.enrollments.find(
    (e) => e.enrollmentDate <= today && (!e.disenrollmentDate || e.disenrollmentDate >= today),
  );
  // An ended enrollment still covers its last day, and only one covers any
  // day, so the next one starts the day after. Ending one today and
  // enrolling again with both dates left at today was refused as "already
  // enrolled", about an enrollment marked ended.
  const lastCovered = data.enrollments.reduce<string | null>(
    (latest, e) => (e.disenrollmentDate && (!latest || e.disenrollmentDate > latest) ? e.disenrollmentDate : latest),
    null,
  );
  const live = data.encounters.filter((e) => e.state !== "voided");
  const owed = live.filter((e) => e.state === "ready" || e.state === "awaiting_note_approval");

  return (
    <section aria-labelledby="billing-heading" className="nmbm-card nmbm-card--dense mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="billing-heading" className="ds-section-heading">
          Health Plan Billing
        </h2>
        <span className="text-sm text-ds-ink">
          {current ? (
            <>
              ECM under {current.contractName}
              <span className="text-ds-muted"> · since <DateText value={current.enrollmentDate} /></span>
            </>
          ) : (
            <span className="text-ds-muted">Not enrolled in ECM</span>
          )}
        </span>
      </div>

      <div className="mt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={h3}>ECM enrollments</h3>
          {enrolls && open !== "enroll" && (
            <button className={small} onClick={() => setOpen("enroll")}>
              Enroll
            </button>
          )}
        </div>
        {open === "enroll" && (
          <EnrollForm
            contracts={contracts.filter((c) => c.active)}
            lastCovered={lastCovered}
            busy={busy}
            onCancel={() => setOpen(null)}
            onSubmit={(body) => send(`/api/participants/${participantId}/ecm-enrollments`, body, "Enrolled in ECM.")}
          />
        )}
        {data.enrollments.length === 0 ? (
          <p className="mt-2 text-sm text-ds-muted">
            None recorded. A note can be billed once the plan has authorized ECM and the enrollment is recorded here.
          </p>
        ) : (
          <ul className="ds-list mt-2">
            {data.enrollments.map((e) => (
              <li key={e.id} className="px-3 py-2 text-sm">
                <div className="ds-cols">
                  <span className="font-medium text-ds-ink">{e.contractName}</span>
                  {e.enrollmentDate > today ? (
                    <Pill tone="muted">upcoming</Pill>
                  ) : !e.disenrollmentDate ? (
                    <Pill tone="ok">current</Pill>
                  ) : e.disenrollmentDate >= today ? (
                    <Pill tone="warn">ending</Pill>
                  ) : (
                    <Pill tone="muted">ended</Pill>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-ds-muted">
                  <DateText value={e.enrollmentDate} />
                  {e.disenrollmentDate ? (
                    <>
                      {" "}to <DateText value={e.disenrollmentDate} /> · {e.disenrollmentReason}
                    </>
                  ) : (
                    " onward"
                  )}
                  {(e.population || e.populationOfFocus) && <> · {e.population ? ECM_POPULATION_LABELS[e.population] : e.populationOfFocus}</>}
                  {e.recordedByName && <> · recorded by {e.recordedByName}</>}
                </p>
                <p className="mt-0.5 text-xs text-ds-muted">
                  {e.planNotifiedOn ? (
                    <>
                      Plan told of enrollment <DateText value={e.planNotifiedOn} />
                    </>
                  ) : (
                    "No date the plan was told of the enrollment"
                  )}
                  {e.disenrollmentDate &&
                    (e.endNotifiedOn ? (
                      <>
                        {" "}· told it ended <DateText value={e.endNotifiedOn} />
                      </>
                    ) : (
                      " · no date the plan was told it ended"
                    ))}
                </p>
                {enrolls &&
                  (typeof open === "object" && open && "change" in open && open.change === e.id ? (
                    <ChangeForm
                      enrollment={e}
                      busy={busy}
                      onCancel={() => setOpen(null)}
                      onSubmit={(body) => send(`/api/ecm-enrollments/${e.id}`, body, "Enrollment changed.", "PATCH")}
                    />
                  ) : (
                    <button className="ds-text-btn mr-3 mt-1" onClick={() => setOpen({ change: e.id })}>
                      Population and plan dates
                    </button>
                  ))}
                {enrolls && !e.disenrollmentDate && (
                  typeof open === "object" && open && "end" in open && open.end === e.id ? (
                    <EndForm
                      busy={busy}
                      onCancel={() => setOpen(null)}
                      onSubmit={(body) => send(`/api/ecm-enrollments/${e.id}/disenroll`, body, "Enrollment ended.")}
                    />
                  ) : (
                    <button className="ds-text-btn mt-1" onClick={() => setOpen({ end: e.id })}>
                      End enrollment
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className={h3}>Billed notes</h3>
          {owed.length > 0 && (
            <span className="text-xs text-ds-muted">
              {owed.length} not yet invoiced · {money(sumOf(owed))}
            </span>
          )}
        </div>
        {data.encounters.length === 0 ? (
          <p className="mt-2 text-sm text-ds-muted">
            None. Billing is added from a contact note's page, under Health plan billing.
          </p>
        ) : (
          <>
            <ul className="ds-list mt-2">
              {encounters.shown.map((e) => (
                <li key={e.id} className="px-3 py-2 text-sm">
                  <div className="ds-cols">
                    <span className={e.state === "voided" ? "text-ds-muted line-through" : "font-medium text-ds-ink"}>
                      <Link to={`/notes/${e.noteId}`} className="underline-offset-2 hover:underline">
                        <DateText value={e.serviceDate} />
                      </Link>{" "}
                      · {codeOf(e)} · {money(e.chargeAmount)}
                    </span>
                    <Pill tone={STATE_TONE[e.state]}>
                      {e.state === "invoiced" ? `Invoice ${e.invoiceNumber}` : ENCOUNTER_STATE_LABELS[e.state]}
                    </Pill>
                  </div>
                  <p className="mt-0.5 text-xs text-ds-muted">
                    {ECM_EVENT_TYPE_LABELS[e.eventType]}, {ECM_MODALITY_LABELS[e.modality].toLowerCase()} · {e.renderedByName}
                    {e.contractName && <> · {e.contractName}</>}
                    {e.voidedAt && <> · void: {e.voidReason}</>}
                  </p>
                  {voids && !e.voidedAt && (
                    <button className="ds-text-btn mt-1" onClick={() => voidEncounter(e)}>
                      Void billing
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {encounters.toggle}
          </>
        )}
      </div>

      {data.csLines.length > 0 && (
        <div className="mt-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className={h3}>Billed Community Supports</h3>
            {(() => {
              const csOwed = data.csLines.filter((l) => l.state === "ready" || l.state === "no_contract" || l.state === "awaiting_note");
              return csOwed.length > 0 ? (
                <span className="text-xs text-ds-muted">
                  {csOwed.length} not yet invoiced · {money(sumOf(csOwed))}
                </span>
              ) : null;
            })()}
          </div>
          <ul className="ds-list mt-2">
            {csLines.shown.map((l) => (
              <li key={l.id} className="px-3 py-2 text-sm">
                <div className="ds-cols">
                  <span className={l.state === "voided" ? "text-ds-muted line-through" : "font-medium text-ds-ink"}>
                    <DateText value={l.serviceDate} /> · {codeOf(l)} · {money(l.chargeAmount)}
                  </span>
                  <Pill tone={CS_STATE_TONE[l.state]}>{csLineLabel(l)}</Pill>
                </div>
                <p className="mt-0.5 text-xs text-ds-muted">
                  {CS_SERVICE_LABELS[l.csService]}
                  {l.depositId ? ", deposit paid" : l.minutes !== null ? `, ${l.minutes} min` : ""} · {l.renderedByName}
                  {l.authorizationNumber && <> · authorization {l.authorizationNumber}</>}
                  {l.contractName && <> · {l.contractName}</>}
                  {l.voidedAt && <> · void: {l.voidReason}</>}
                </p>
              </li>
            ))}
          </ul>
          {csLines.toggle}
          <p className="mt-1 text-xs text-ds-muted">Billed, corrected and voided beside the work, in the Housing section.</p>
        </div>
      )}
    </section>
  );
}

export function sumOf(rows: { chargeAmount: string }[]) {
  const cents = rows.reduce((sum, r) => {
    const [whole, frac = ""] = r.chargeAmount.split(".");
    return sum + Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  }, 0);
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function EnrollForm({
  contracts,
  lastCovered,
  busy,
  onCancel,
  onSubmit,
}: {
  contracts: BillingContract[];
  lastCovered: string | null;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (body: unknown) => void;
}) {
  const [contractId, setContractId] = useState(contracts[0]?.id ?? "");
  const firstFree = lastCovered ? addDays(lastCovered, 1) : null;
  const [enrollmentDate, setDate] = useState(() => {
    const today = todayInOrg();
    return firstFree && firstFree > today ? firstFree : today;
  });
  const [population, setPopulation] = useState("");
  const [planNotifiedOn, setPlanNotifiedOn] = useState("");
  if (contracts.length === 0) {
    return (
      <p className="mt-2 text-sm text-ds-muted">
        No health plan contracts are set up yet. They're added on the Billing page, under Setup.
      </p>
    );
  }
  return (
    <form
      className="mt-2 grid gap-3 rounded-md border border-ds-line p-3 sm:grid-cols-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ contractId, enrollmentDate, population, planNotifiedOn });
      }}
    >
      <label className={label}>
        Contract
        <select className={field} value={contractId} onChange={(e) => setContractId(e.target.value)} required>
          {contracts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label className={label}>
        Authorized from
        <input
          type="date"
          className={field}
          value={enrollmentDate}
          min={firstFree ?? undefined}
          onChange={(e) => setDate(e.target.value)}
          required
        />
        {firstFree && (
          <span className="text-xs text-ds-muted">
            The last enrollment covered them through <DateText value={lastCovered} />, so this one starts{" "}
            <DateText value={firstFree} /> or later.
          </span>
        )}
      </label>
      <label className={`${label} sm:col-span-full`}>
        Population of focus
        <PopulationSelect value={population} onChange={setPopulation} />
      </label>
      <label className={label}>
        Plan told they enrolled
        <input type="date" className={field} value={planNotifiedOn} max={todayInOrg()} onChange={(e) => setPlanNotifiedOn(e.target.value)} />
        <span className="text-xs text-ds-muted">Leave blank until it has been</span>
      </label>
      <div className="flex gap-2 sm:col-span-3">
        <button className={primary} disabled={busy}>
          {busy ? "Saving…" : "Record enrollment"}
        </button>
        <button type="button" className={small} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function PopulationSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select className={field} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Not chosen</option>
      {ECM_POPULATIONS.map((p) => (
        <option key={p} value={p}>
          {ECM_POPULATION_LABELS[p]}
        </option>
      ))}
    </select>
  );
}

// What an enrollment didn't say when it was recorded. Its dates and contract
// decide what bills, so they aren't changed here.
function ChangeForm({
  enrollment: e,
  busy,
  onCancel,
  onSubmit,
}: {
  enrollment: EcmEnrollment;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (body: unknown) => void;
}) {
  const [population, setPopulation] = useState<string>(e.population ?? "");
  const [planNotifiedOn, setPlanNotifiedOn] = useState(e.planNotifiedOn ?? "");
  const [endNotifiedOn, setEndNotifiedOn] = useState(e.endNotifiedOn ?? "");
  return (
    <form
      className="mt-2 grid gap-3 rounded-md border border-ds-line p-3 sm:grid-cols-2"
      onSubmit={(ev) => {
        ev.preventDefault();
        onSubmit({ population, planNotifiedOn, ...(e.disenrollmentDate ? { endNotifiedOn } : {}) });
      }}
    >
      <label className={`${label} sm:col-span-full`}>
        Population of focus
        <PopulationSelect value={population} onChange={setPopulation} />
        {!e.population && e.populationOfFocus && <span className="text-xs text-ds-muted">Written before: {e.populationOfFocus}</span>}
      </label>
      <label className={label}>
        Plan told they enrolled
        <input type="date" className={field} value={planNotifiedOn} max={todayInOrg()} onChange={(ev) => setPlanNotifiedOn(ev.target.value)} />
      </label>
      {e.disenrollmentDate && (
        <label className={label}>
          Plan told it ended
          <input type="date" className={field} value={endNotifiedOn} max={todayInOrg()} onChange={(ev) => setEndNotifiedOn(ev.target.value)} />
        </label>
      )}
      <div className="flex gap-2 sm:col-span-full">
        <button className={primary} disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
        <button type="button" className={small} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function EndForm({ busy, onCancel, onSubmit }: { busy: boolean; onCancel: () => void; onSubmit: (body: unknown) => void }) {
  const [disenrollmentDate, setDate] = useState(todayInOrg());
  const [disenrollmentReason, setReason] = useState("");
  const [endNotifiedOn, setEndNotifiedOn] = useState("");
  return (
    <form
      className="mt-2 grid gap-3 rounded-md border border-ds-line p-3 sm:grid-cols-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ disenrollmentDate, disenrollmentReason, endNotifiedOn });
      }}
    >
      <label className={label}>
        Last day covered
        <input type="date" className={field} value={disenrollmentDate} onChange={(e) => setDate(e.target.value)} required />
      </label>
      <label className={`${label} sm:col-span-2`}>
        Why it ended
        <input className={field} value={disenrollmentReason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
      </label>
      <label className={label}>
        Plan told it ended (if it has been)
        <input type="date" className={field} value={endNotifiedOn} max={todayInOrg()} onChange={(e) => setEndNotifiedOn(e.target.value)} />
      </label>
      <div className="flex gap-2 sm:col-span-3">
        <button className={primary} disabled={busy}>
          {busy ? "Saving…" : "End enrollment"}
        </button>
        <button type="button" className={small} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// On a note's own page: what the note billed, or the form to bill it.
// The code isn't chosen here; it's shown after saving, as the server
// worked it out.
export function NoteBillingSection({
  noteId,
  contactResult,
  housingWork,
  canWrite,
  me,
}: {
  noteId: string;
  contactResult: string;
  // It's on the housing log, or could be, which bills on the Housing tab.
  housingWork: boolean;
  canWrite: boolean;
  me: Me;
}) {
  const [data, setData] = useState<NoteBilling | null>(null);
  const [editing, setEditing] = useState<EcmEncounter | "new" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const records = can(me, "billing.encounters.record") && canWrite;

  const load = useCallback(() => {
    api<NoteBilling>(`/api/notes/${noteId}/billing`)
      .then(setData)
      .catch(() => setData(null));
  }, [noteId]);
  useEffect(load, [load]);
  if (!data) return null;
  // Work without the client is never ECM: nothing to say, unless it was once
  // billed as it.
  if (contactResult === "on_behalf" && data.encounters.length === 0) return null;

  const live = data.encounters.find((e) => !e.voidedAt) ?? null;
  const voided = data.encounters.filter((e) => e.voidedAt);

  async function save(body: unknown) {
    setError(null);
    try {
      if (editing === "new") await api(`/api/notes/${noteId}/billing`, { method: "POST", body: JSON.stringify(body) });
      else if (editing) await api(`/api/ecm-encounters/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) });
      setEditing(null);
      setNotice("Billing saved.");
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    }
  }

  return (
    <section aria-labelledby="note-billing-heading" className="nmbm-card nmbm-card--dense mt-6">
      <h2 id="note-billing-heading" className="ds-section-heading">
        Health Plan Billing
      </h2>
      {notice && <p className="mt-2 text-sm text-state-ok">{notice}</p>}
      {error && <p className="mt-2 text-sm text-state-alert">{error}</p>}
      {editing ? (
        <EncounterForm
          initial={editing === "new" ? null : editing}
          contactResult={contactResult}
          rate={data.covering?.unitRate ?? null}
          codes={data.codes}
          diagnosisOptions={diagnosisOptions(data.diagnosisCodes)}
          onCancel={() => setEditing(null)}
          onSubmit={save}
        />
      ) : live ? (
        <EncounterSummary
          encounter={live}
          onEdit={records && !live.invoiceId ? () => setEditing(live) : null}
        />
      ) : data.covering ? (
        <div className="mt-2 text-sm">
          <p className="text-ds-secondary">
            Not billed. The client was enrolled in ECM under {data.covering.contractName} on this day.
          </p>
          {housingWork && (
            <p className="mt-1 text-ds-muted">This note is housing work. Bill it here as ECM or on the Housing tab as Community Supports, not both.</p>
          )}
          {records && data.codes.length > 0 && (
            <button className={`${small} mt-2`} onClick={() => setEditing("new")}>
              Add billing
            </button>
          )}
        </div>
      ) : (
        <p className="mt-2 text-sm text-ds-muted">
          {housingWork
            ? "This note is housing work, billed on the Housing tab as Community Supports. It can't be billed as ECM: the client had no ECM enrollment on this day."
            : "The client had no ECM enrollment on this day, so this note can't be billed. Enrollments are recorded on the client's Case tab."}
        </p>
      )}
      {voided.length > 0 && (
        <details className="mt-3 text-xs text-ds-secondary">
          <summary className="cursor-pointer">Voided billing ({voided.length})</summary>
          <ul className="mt-1 flex flex-col gap-1">
            {voided.map((e) => (
              <li key={e.id} className="text-ds-muted">
                <span className="line-through">
                  {codeOf(e)} · {money(e.chargeAmount)}
                </span>{" "}
                · void: {e.voidReason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function EncounterSummary({ encounter: e, onEdit }: { encounter: EcmEncounter; onEdit: (() => void) | null }) {
  return (
    <div className="mt-2 text-sm">
      <div className="ds-cols">
        <span className="font-medium text-ds-ink">
          {codeOf(e)} · {e.unitCount} × {money(e.unitCost)} = {money(e.chargeAmount)}
        </span>
        <Pill tone={STATE_TONE[e.state]}>
          {e.state === "invoiced" ? `Invoice ${e.invoiceNumber}` : ENCOUNTER_STATE_LABELS[e.state]}
        </Pill>
      </div>
      <p className="mt-1 text-xs text-ds-muted">
        {e.codeDescription} · place of service {e.placeOfService}
        {e.homelessnessIndicator && " · homeless"}
        {e.diagnosisCodes.length > 0 && <> · {e.diagnosisCodes.join(", ")}</>}
        {e.contractName && <> · {e.contractName}</>}
      </p>
      {e.state === "awaiting_note_approval" && (
        <p className="mt-1 text-xs text-ds-muted">It goes on an invoice once this note is approved.</p>
      )}
      {onEdit && (
        <button className={`${small} mt-2`} onClick={onEdit}>
          Correct billing
        </button>
      )}
    </div>
  );
}

function EncounterForm({
  initial,
  contactResult,
  rate,
  codes,
  diagnosisOptions,
  onCancel,
  onSubmit,
}: {
  initial: EcmEncounter | null;
  contactResult: string;
  rate: string | null;
  codes: NoteCode[];
  diagnosisOptions: DiagnosisOption[];
  onCancel: () => void;
  onSubmit: (body: unknown) => void;
}) {
  const missed = contactResult === "no_contact";
  // The code a correction starts from is the one already billed; a new one
  // starts from the first that fits (outreach, for a missed contact).
  const startCode =
    (initial && codes.find((c) => c.hcpcsCode === initial.hcpcsCode && c.modifier === initial.modifier)) ??
    codes.find((c) => c.eventType === (missed ? "outreach" : "core_service")) ??
    codes[0];
  const [codeId, setCodeId] = useState(startCode?.id ?? "");
  const code = codes.find((c) => c.id === codeId) ?? null;
  // A team conference's code says nothing about delivery, but DHCS's
  // invoice still asks; it's kept from the last choice.
  const [conferenceModality, setConferenceModality] = useState<EcmModality>(initial?.modality ?? "in_person");
  const [placeOfService, setPlace] = useState(initial?.placeOfService ?? "12");
  const [unitCount, setUnits] = useState(initial?.unitCount.replace(/\.00$/, "") ?? "1");
  const [unitCost, setCost] = useState(initial?.unitCost ?? rate ?? "");
  const [homelessnessIndicator, setHomeless] = useState(initial?.homelessnessIndicator ?? false);
  const [diagnoses, setDiagnoses] = useState<string[]>(initial?.diagnosisCodes ?? []);
  const [busy, setBusy] = useState(false);

  if (codes.length === 0) {
    return (
      <p className="mt-3 text-sm text-ds-muted">
        No billing code fits this note: it was written before notes recorded whether clinical staff wrote them.{" "}
        <button type="button" className={small} onClick={onCancel}>
          Close
        </button>
      </p>
    );
  }

  return (
    <form
      className="mt-3 grid gap-3 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!code?.eventType) return;
        setBusy(true);
        await onSubmit({
          // The server works the code out again from these and the note,
          // so what's billed never rests on the browser's choice.
          eventType: code.eventType,
          modality: code.modality ?? conferenceModality,
          placeOfService: placeOfService.trim(),
          unitCount: unitCount.trim(),
          unitCost: unitCost.trim() === "" ? null : unitCost.trim(),
          homelessnessIndicator,
          diagnosisCodes: diagnoses,
        });
        setBusy(false);
      }}
    >
      <label className={`${label} sm:col-span-2`}>
        Billing code
        <select className={field} value={codeId} onChange={(e) => setCodeId(e.target.value)} required>
          {codes.map((c) => (
            <option key={c.id} value={c.id}>
              {codeOf(c)} · {c.description}
              {c.unit ? ` (${c.unit.toLowerCase()})` : ""}
            </option>
          ))}
        </select>
        <span className="text-xs font-normal text-ds-muted">
          {missed
            ? "A missed contact bills only as outreach that didn't reach them."
            : "Only the codes for this note's writer are offered: DHCS codes clinical and non-clinical staff apart."}
        </span>
      </label>
      {code?.eventType === "team_conference" && (
        <label className={label}>
          Conference held
          <select className={field} value={conferenceModality} onChange={(e) => setConferenceModality(e.target.value as EcmModality)}>
            {ECM_MODALITIES.map((m) => (
              <option key={m} value={m}>
                {ECM_MODALITY_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className={label}>
        Place of service
        <select className={field} value={PLACES.some(([v]) => v === placeOfService) ? placeOfService : "other"} onChange={(e) => setPlace(e.target.value === "other" ? "" : e.target.value)}>
          {PLACES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
          <option value="other">Another code…</option>
        </select>
        {!PLACES.some(([v]) => v === placeOfService) && (
          <input className={field} value={placeOfService} onChange={(e) => setPlace(e.target.value)} placeholder="Two digits" maxLength={2} required />
        )}
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className={label}>
          Units
          <input className={field} inputMode="decimal" value={unitCount} onChange={(e) => setUnits(e.target.value)} required />
        </label>
        <label className={label}>
          Cost per unit
          <input className={field} inputMode="decimal" value={unitCost} onChange={(e) => setCost(e.target.value)} placeholder={rate ? undefined : "e.g. 127.50"} required={!rate} />
        </label>
      </div>
      <div className="flex flex-col gap-1 sm:col-span-2">
        <span className={label}>Diagnosis codes (ICD-10, up to ten, primary first)</span>
        <DiagnosisPicker value={diagnoses} onChange={setDiagnoses} options={diagnosisOptions} />
      </div>
      <label className="ds-check flex sm:col-span-2">
        <input type="checkbox" checked={homelessnessIndicator} onChange={(e) => setHomeless(e.target.checked)} />
        Experiencing homelessness (the invoice says HOMELESS in place of their address)
      </label>
      <div className="flex gap-2 sm:col-span-2">
        <button className={primary} disabled={busy}>
          {busy ? "Saving…" : initial ? "Save correction" : "Save billing"}
        </button>
        <button type="button" className={small} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
