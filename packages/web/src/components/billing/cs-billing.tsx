import { useEffect, useState } from "react";
import { CS_LINE_STATE_LABELS, type CsLineState } from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { can } from "../../lib/use-me.js";
import type { CsAuthorizationRow, Me } from "../../lib/types.js";
import { Pill } from "../flags.js";
import { money } from "../housing-section.js";
import { DateText } from "../dates.js";
import { DiagnosisPicker } from "./diagnosis-picker.js";
import { PLACES, codeOf, diagnosisOptions } from "./billing-section.js";
import type { BillingContract, CsLine, CsWorkBilling } from "./types.js";

// Community Supports billing on the record's Housing section: which
// contract an authorization bills under, and the billing of each piece of
// logged work and each paid deposit. The code is chosen from DHCS's codes
// for the authorization's service; the units are the server's, from what
// was logged. Every button is checked again on the server.

const field = "nmbm-control";
const label = "ds-field";
const small = "nmbm-btn nmbm-btn--secondary nmbm-btn--sm";
const primary = "nmbm-btn nmbm-btn--dark nmbm-btn--sm";

export const CS_STATE_TONE: Record<CsLineState, "ok" | "warn" | "alert" | "muted" | "gold"> = {
  ready: "ok",
  no_contract: "alert",
  awaiting_note: "warn",
  invoiced: "gold",
  voided: "muted",
};

export function csLineLabel(l: Pick<CsLine, "state" | "invoiceNumber">) {
  return l.state === "invoiced" ? `Invoice ${l.invoiceNumber}` : CS_LINE_STATE_LABELS[l.state];
}

// The lines of the record's Community Supports billing, for the housing
// section to show beside each piece of work. Null when the person can't
// see billing, so nothing about it is shown.
export function useCsLines(participantId: string, me: Me) {
  const sees = can(me, "billing.view");
  const [lines, setLines] = useState<CsLine[] | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!sees) return;
    api<{ csLines: CsLine[] }>(`/api/participants/${participantId}/billing`)
      .then((b) => setLines(b.csLines))
      .catch(() => setLines(null));
  }, [participantId, sees, tick]);
  return { lines: sees ? lines : null, reload: () => setTick((t) => t + 1) };
}

// "Billed under" on an authorization, and changing it for whoever enrolls.
export function CsContractControl({
  auth,
  me,
  canWrite,
  onChanged,
  onError,
}: {
  auth: CsAuthorizationRow;
  me: Me;
  canWrite: boolean;
  onChanged: (message: string) => void;
  onError: (message: string) => void;
}) {
  const sees = can(me, "billing.view") || can(me, "billing.enroll");
  const enrolls = can(me, "billing.enroll") && canWrite && auth.state !== "void" && auth.status === "approved";
  const [contracts, setContracts] = useState<BillingContract[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState(auth.contractId ?? "");
  useEffect(() => {
    if (sees) api<BillingContract[]>("/api/billing/contracts").then(setContracts).catch(() => setContracts([]));
  }, [sees]);
  if (!sees || auth.status !== "approved" || !contracts) return null;
  const current = contracts.find((c) => c.id === auth.contractId);

  async function save() {
    try {
      await api(`/api/cs-authorizations/${auth.id}/contract`, {
        method: "PUT",
        body: JSON.stringify({ contractId: choice || null }),
      });
      setEditing(false);
      onChanged(choice ? "Billing contract saved." : "Taken off its billing contract.");
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not save");
    }
  }

  if (editing) {
    return (
      <div className="mt-1 flex flex-wrap items-end gap-2">
        <label className={label}>
          Billed under
          <select className={field} value={choice} onChange={(e) => setChoice(e.target.value)}>
            <option value="">No contract yet</option>
            {contracts
              .filter((c) => c.active || c.id === auth.contractId)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </label>
        <button className={primary} onClick={save}>
          Save
        </button>
        <button className={small} onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
    );
  }
  return (
    <p className="mt-1 text-xs text-ds-muted">
      Billed under {current ? <span className="text-ds-ink">{current.name}</span> : <span className="text-state-alert">no contract yet</span>}
      {enrolls && (
        <button className="ds-text-btn ml-2" onClick={() => setEditing(true)}>
          {current ? "change" : "choose"}
        </button>
      )}
    </p>
  );
}

// Beside a piece of work: what it billed, or a button to bill it.
export function CsWorkBillingInline({
  kind,
  workId,
  line,
  billable,
  canWrite,
  me,
  onChanged,
  onError,
}: {
  kind: "service" | "deposit";
  workId: string;
  line: CsLine | null;
  // Whether this work can be billed at all now (not voided; a deposit paid).
  billable: boolean;
  canWrite: boolean;
  me: Me;
  onChanged: (message: string) => void;
  onError: (message: string) => void;
}) {
  const records = can(me, "billing.encounters.record") && canWrite;
  const voids = can(me, "billing.encounters.void") && canWrite;
  const [open, setOpen] = useState(false);
  if (!can(me, "billing.view")) return null;

  async function voidLine(l: CsLine) {
    const reason = window.prompt(
      l.invoiceNumber
        ? `This is on invoice ${l.invoiceNumber}. Why is it being withdrawn? It stays on the record, marked void.`
        : "Why is this billing being voided? It stays on the record, marked void.",
    );
    if (!reason?.trim()) return;
    try {
      await api(`/api/cs-billing-lines/${l.id}/void`, { method: "POST", body: JSON.stringify({ reason }) });
      onChanged("Billing voided.");
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not void");
    }
  }

  return (
    <div className="mt-1">
      {line ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-ds-secondary">
            Billed {codeOf(line)} · {line.unitCount.replace(/\.00$/, "")} × {money(line.unitCost)} = {money(line.chargeAmount)}
          </span>
          <Pill tone={CS_STATE_TONE[line.state]}>{csLineLabel(line)}</Pill>
          {records && !line.invoiceId && !open && (
            <button className="ds-text-btn" onClick={() => setOpen(true)}>
              correct
            </button>
          )}
          {voids && (
            <button className="ds-text-btn" onClick={() => voidLine(line)}>
              void billing
            </button>
          )}
        </div>
      ) : (
        records &&
        billable &&
        !open && (
          <button className={small} onClick={() => setOpen(true)}>
            Bill
          </button>
        )
      )}
      {open && (
        <CsBillingForm
          kind={kind}
          workId={workId}
          line={line}
          onCancel={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            onChanged("Billing saved.");
          }}
        />
      )}
    </div>
  );
}

function CsBillingForm({
  kind,
  workId,
  line,
  onCancel,
  onSaved,
}: {
  kind: "service" | "deposit";
  workId: string;
  line: CsLine | null;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [data, setData] = useState<CsWorkBilling | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [codeId, setCodeId] = useState(line?.hcpcsCodeId ?? "");
  const [placeOfService, setPlace] = useState(line?.placeOfService ?? "12");
  const [unitCost, setCost] = useState<string | null>(null);
  const [homeless, setHomeless] = useState<boolean | null>(line?.homelessnessIndicator ?? null);
  const [diagnoses, setDiagnoses] = useState<string[]>(line?.diagnosisCodes ?? []);
  const [busy, setBusy] = useState(false);
  const base = kind === "service" ? `/api/housing-services/${workId}` : `/api/housing-deposits/${workId}`;

  useEffect(() => {
    api<CsWorkBilling>(`${base}/billing`)
      .then((d) => {
        setData(d);
        // A correction starts from the code already billed; a new one from
        // the first code that bills this work at all.
        setCodeId((c) => c || d.codes.find((x) => x.unitCount)?.id || d.codes[0]?.id || "");
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load"));
  }, [base]);

  if (error && !data) return <p className="mt-2 text-sm text-state-alert">{error}</p>;
  if (!data) return <p className="mt-2 text-sm text-ds-muted">Loading…</p>;
  const code = data.codes.find((c) => c.id === codeId) ?? null;
  // A cost typed here wins; otherwise the line's own (when correcting the
  // same code) or the contract's rate.
  const cost = unitCost ?? (line && line.hcpcsCodeId === codeId ? line.unitCost : (code?.rate ?? ""));
  const isHomeless = homeless ?? data.homelessSuggested;

  async function submit() {
    setBusy(true);
    setError(null);
    const common = { placeOfService: placeOfService.trim(), homelessnessIndicator: isHomeless, diagnosisCodes: diagnoses };
    const body =
      kind === "deposit"
        ? common
        : { ...common, hcpcsCodeId: codeId, unitCost: cost.trim() === "" ? null : cost.trim() };
    try {
      if (line) {
        await api(`/api/cs-billing-lines/${line.id}`, { method: "PATCH", body: JSON.stringify(body) });
      } else {
        await api(`${base}/billing`, { method: "POST", body: JSON.stringify(body) });
      }
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="mt-2 grid gap-3 rounded-md border border-ds-line p-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="text-xs text-ds-muted sm:col-span-2">
        {data.contractName ? (
          <>Billed under {data.contractName}</>
        ) : (
          <span className="text-state-alert">
            This authorization isn't under a contract yet, so it can be billed but not invoiced until one is chosen.
          </span>
        )}
        {data.authorizationNumber && <> · authorization {data.authorizationNumber}</>}
        {data.serviceDate && (
          <>
            {" "}
            · <DateText value={data.serviceDate} />
          </>
        )}
        {kind === "service" && data.minutes !== null && <> · {data.minutes} minutes logged</>}
      </p>
      {kind === "service" ? (
        <label className={`${label} sm:col-span-2`}>
          Billing code
          <select className={field} value={codeId} onChange={(e) => {
            setCodeId(e.target.value);
            setCost(null);
          }} required>
            {data.codes.map((c) => (
              <option key={c.id} value={c.id} disabled={!c.unitCount}>
                {codeOf(c)} · {c.description} ({c.unit?.toLowerCase() ?? "no unit"})
                {c.unitCount ? ` · ${c.unitCount} unit${c.unitCount === "1" ? "" : "s"}` : " · too short to bill"}
              </option>
            ))}
          </select>
          <span className="text-xs font-normal text-ds-muted">
            DHCS's codes for this service. Units come from the minutes logged: 15-minute codes count a unit for each
            15 minutes, and one more for 8 minutes or more left over; per-day codes bill once a day.
          </span>
        </label>
      ) : (
        <p className="text-sm sm:col-span-2">
          {data.codes[0] ? `${codeOf(data.codes[0])} · ${data.codes[0].description}` : "No live DHCS code for deposits"} · 1
          unit of {money(data.amount)}, the amount paid
        </p>
      )}
      <label className={label}>
        Place of service
        <select
          className={field}
          value={PLACES.some(([v]) => v === placeOfService) ? placeOfService : "other"}
          onChange={(e) => setPlace(e.target.value === "other" ? "" : e.target.value)}
        >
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
      {kind === "service" && (
        <label className={label}>
          Cost per unit
          <input
            className={field}
            inputMode="decimal"
            value={cost}
            onChange={(e) => setCost(e.target.value)}
            placeholder={code?.rate ? undefined : "No rate on the contract"}
            required
          />
          {code?.unitCount && cost && /^\d+(\.\d{1,2})?$/.test(cost.trim()) && (
            <span className="text-xs font-normal text-ds-muted">
              {code.unitCount} × {money(cost.trim())}
            </span>
          )}
        </label>
      )}
      <div className="flex flex-col gap-1 sm:col-span-2">
        <span className={label}>Diagnosis codes (ICD-10, at least one, primary first)</span>
        <DiagnosisPicker value={diagnoses} onChange={setDiagnoses} options={diagnosisOptions(data.diagnosisCodes)} />
      </div>
      <label className="ds-check flex sm:col-span-2">
        <input type="checkbox" checked={isHomeless} onChange={(e) => setHomeless(e.target.checked)} />
        Experiencing homelessness (the invoice says HOMELESS in place of their address)
        {homeless === null && data.homelessSuggested && <span className="text-xs text-ds-muted">· from their housing situation</span>}
      </label>
      {error && <p className="text-sm text-state-alert sm:col-span-2">{error}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <button className={primary} disabled={busy || diagnoses.length === 0}>
          {busy ? "Saving…" : line ? "Save correction" : "Save billing"}
        </button>
        <button type="button" className={small} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
