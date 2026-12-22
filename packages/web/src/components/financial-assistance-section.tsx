import { useRef, useState } from "react";
import {
  DOCUMENT_CONTENT_TYPES,
  FINANCIAL_ASSISTANCE_KIND_LABELS,
  FINANCIAL_ASSISTANCE_KINDS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  todayInOrg,
  type FinancialAssistanceKind,
  type PaymentMethod,
} from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { fileProblem, openDocument, uploadDocument } from "../lib/documents.js";
import { can } from "../lib/use-me.js";
import type { AssistanceRecord, AssistanceRow, Me, ParticipantDetail } from "../lib/types.js";
import { COL, DataTable, type Column } from "./data-table.js";
import { DateText } from "./dates.js";
import { Pill } from "./flags.js";
import { money } from "./housing-section.js";
import { useShowMore } from "./show-more.js";
import { LogFailed, LogForm, RowForm, RowTrail, useRecordLog, VoidForm } from "./record-log.js";

const COLUMNS: Column[] = [
  { label: "Given", width: COL.date },
  { label: "For and paid to" },
  { label: "Amount", width: COL.money },
  { label: "How it was paid", width: COL.staff },
  { label: "Receipt", width: COL.staff },
  { label: "Actions", width: COL.actions, hideLabel: true },
];

// Money already given for the client, kept as NMBM's own backup of it:
// what for, how much, who was paid, and the receipt. It doesn't approve or
// pay anything; Community Supports deposits, which are approved and billed,
// are on the Housing tab.
export function FinancialAssistanceSection({
  record,
  me,
  onChanged,
  onDocumentAdded,
}: {
  record: ParticipantDetail;
  me: Me;
  onChanged: (message: string) => void;
  onDocumentAdded: () => void;
}) {
  const log = useRecordLog<AssistanceRecord>(`/api/participants/${record.id}/financial-assistance`, onChanged);
  const [openError, setOpenError] = useState<string | null>(null);
  const writes = can(me, "financial_assistance.write") && record.canWrite;
  const uploads = can(me, "documents.write");
  const list = useShowMore(log.data?.entries ?? []);
  const data = log.data;

  // The receipt goes up first and the entry names it. If the entry is then
  // refused, the file is already on the record: the next try uses it again
  // rather than uploading a second copy.
  const uploaded = useRef<{ file: File; id: string } | null>(null);
  const submit = (method: "POST" | "PATCH", path: string, message: string) => (body: Record<string, unknown>, file: File | null) =>
    log.save(async () => {
      let documentId: string | undefined;
      if (file) {
        if (uploaded.current?.file !== file) {
          const description = `Receipt: ${FINANCIAL_ASSISTANCE_KIND_LABELS[body.kind as FinancialAssistanceKind]}, ${body.givenDate as string}`;
          uploaded.current = { file, id: await uploadDocument(record.id, file, description) };
          onDocumentAdded();
        }
        documentId = uploaded.current.id;
      }
      await api(path, { method, body: JSON.stringify({ ...body, ...(documentId ? { documentId } : {}) }) });
      uploaded.current = null;
    }, message);

  async function openReceipt(id: string) {
    setOpenError(null);
    try {
      await openDocument(id);
    } catch (e) {
      setOpenError(e instanceof ApiError ? e.message : "Could not open the receipt");
    }
  }

  return (
    <section aria-labelledby="assistance-heading" className="nmbm-card nmbm-card--dense">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="assistance-heading" className="ds-section-heading">
          Financial assistance
        </h2>
        {writes && record.episodeStatus === "open" && log.open !== "new" && (
          <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" onClick={() => log.setOpen("new")}>
            Add assistance
          </button>
        )}
      </div>
      {data && (data.entries.length > 0 || data.housingDepositsPaid !== "0.00") && (
        <p className="mt-1 text-sm text-ds-secondary">
          {money(data.total)} given in all
          {record.episodeStatus === "open" && data.total !== data.totalThisStay && `, ${money(data.totalThisStay)} of it this stay`}.
          {data.housingDepositsPaid !== "0.00" &&
            ` Another ${money(data.housingDepositsPaid)} in Community Supports deposits is on the Housing tab, not counted here.`}
        </p>
      )}
      {log.open === "new" && (
        <div className="mt-3">
          <AssistanceForm
            record={record}
            uploads={uploads}
            busy={log.busy}
            error={log.error}
            onCancel={() => log.setOpen(null)}
            onSubmit={submit("POST", `/api/participants/${record.id}/financial-assistance`, "Financial assistance added.")}
          />
        </div>
      )}
      {log.failed && <LogFailed onRetry={log.load} />}
      {openError && <p className="nmbm-alert nmbm-alert--alert mt-3">{openError}</p>}
      {data && data.entries.length === 0 && <p className="mt-3 text-sm text-ds-muted">None recorded.</p>}
      {list.shown.length > 0 && (
        <div className="mt-4 flex flex-col gap-2">
          <DataTable columns={writes ? COLUMNS : COLUMNS.slice(0, -1)}>
            {list.shown.flatMap((a) => {
              const isVoid = !!a.voidedAt;
              const struck = isVoid ? "text-ds-muted line-through" : "text-ds-ink";
              const form = log.open?.endsWith(`:${a.id}`) ? log.open.split(":")[0] : null;
              return [
                <tr key={a.id}>
                  <td className={struck}>
                    <DateText value={a.givenDate} />
                  </td>
                  <td>
                    <span className={`${struck} font-medium`}>{FINANCIAL_ASSISTANCE_KIND_LABELS[a.kind]}</span>
                    <span className={`block ${struck}`}>{a.paidTo}</span>
                    {a.fundingSource && <span className="mt-1 block text-xs text-ds-secondary">Funding: {a.fundingSource}</span>}
                    {a.note && <span className="mt-1 block whitespace-pre-wrap text-xs text-ds-secondary">{a.note}</span>}
                    <RowTrail row={a} />
                  </td>
                  <td className={struck}>{money(a.amount)}</td>
                  <td>
                    {PAYMENT_METHOD_LABELS[a.method]}
                    {a.reference && <span className="block text-xs text-ds-secondary">{a.reference}</span>}
                  </td>
                  <td>
                    {isVoid ? (
                      <Pill tone="muted">Void</Pill>
                    ) : a.receipt && !a.receipt.voided ? (
                      <button type="button" className="ds-text-btn" onClick={() => openReceipt(a.receipt!.id)}>
                        Open the receipt
                      </button>
                    ) : (
                      <span className="text-ds-muted">{a.receipt ? "Voided in Documents" : "None"}</span>
                    )}
                  </td>
                  {writes && (
                    <td>
                      {!isVoid && (
                        <span className="flex flex-wrap gap-x-3 gap-y-1">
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
                    {form === "edit" ? (
                      <AssistanceForm
                        entry={a}
                        record={record}
                        uploads={uploads}
                        busy={log.busy}
                        error={log.error}
                        onCancel={() => log.setOpen(null)}
                        onSubmit={submit("PATCH", `/api/financial-assistance/${a.id}`, "Financial assistance changed.")}
                      />
                    ) : (
                      <VoidForm
                        what="entry"
                        busy={log.busy}
                        error={log.error}
                        onCancel={() => log.setOpen(null)}
                        onSubmit={(reason) => log.send("POST", `/api/financial-assistance/${a.id}/void`, { reason }, "Financial assistance voided.")}
                      />
                    )}
                  </RowForm>
                ),
              ];
            })}
          </DataTable>
          {list.toggle}
        </div>
      )}
    </section>
  );
}

function AssistanceForm({
  entry,
  record,
  uploads,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  entry?: AssistanceRow;
  record: ParticipantDetail;
  uploads: boolean;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (body: Record<string, unknown>, file: File | null) => void;
}) {
  const [kind, setKind] = useState<FinancialAssistanceKind>(entry?.kind ?? "rent");
  const [givenDate, setDate] = useState(entry?.givenDate ?? todayInOrg());
  const [amount, setAmount] = useState(entry?.amount ?? "");
  const [paidTo, setPaidTo] = useState(entry?.paidTo ?? "");
  const [method, setMethod] = useState<PaymentMethod>(entry?.method ?? "check");
  const [reference, setReference] = useState(entry?.reference ?? "");
  const [fundingSource, setFunding] = useState(entry?.fundingSource ?? "");
  const [note, setNote] = useState(entry?.note ?? "");
  const [file, setFile] = useState<File | null>(null);
  const problem = fileProblem(file);
  // The contracts and programs the client is tagged with are the likely
  // sources; anything else can be typed.
  const sources = [...new Set(record.tags.map((t) => t.label))];
  const listId = `funding-${entry?.id ?? "new"}`;
  return (
    <LogForm
      busy={busy}
      error={error}
      blocked={!!problem}
      onCancel={onCancel}
      onSubmit={() => onSubmit({ kind, givenDate, amount, paidTo, method, reference, fundingSource, note }, file)}
    >
      <label className="ds-field">
        For
        <select className="nmbm-control" value={kind} onChange={(e) => setKind(e.target.value as FinancialAssistanceKind)}>
          {FINANCIAL_ASSISTANCE_KINDS.map((k) => (
            <option key={k} value={k}>
              {FINANCIAL_ASSISTANCE_KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </label>
      <label className="ds-field">
        Amount ($)
        <input
          required
          inputMode="decimal"
          pattern="\d{1,7}(\.\d{1,2})?"
          title="An amount in dollars, like 250 or 250.75"
          className="nmbm-control"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <label className="ds-field">
        Date given
        <input type="date" required className="nmbm-control" value={givenDate} max={todayInOrg()} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label className="ds-field">
        How it was paid
        <select className="nmbm-control" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
          {PAYMENT_METHODS.map((m) => (
            <option key={m} value={m}>
              {PAYMENT_METHOD_LABELS[m]}
            </option>
          ))}
        </select>
      </label>
      <label className="ds-field">
        Check or receipt number (optional)
        <input className="nmbm-control" value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />
      </label>
      <label className="ds-field min-w-[16rem] flex-1 basis-[calc(50%-0.75rem)]">
        Paid to
        <input required className="nmbm-control" value={paidTo} maxLength={200} placeholder="Landlord, store, or the client" onChange={(e) => setPaidTo(e.target.value)} />
      </label>
      <label className="ds-field min-w-[16rem] flex-1 basis-[calc(50%-0.75rem)]">
        Funding source (optional)
        <input list={listId} className="nmbm-control" value={fundingSource} maxLength={200} onChange={(e) => setFunding(e.target.value)} />
        <datalist id={listId}>
          {sources.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </label>
      <label className="ds-field w-full">
        Note (optional)
        <textarea rows={2} className="nmbm-control" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
      </label>
      {uploads && (
        <label className="ds-field w-full">
          {entry?.receipt && !entry.receipt.voided ? "Replace the receipt (optional)" : "Receipt (optional)"}
          <input type="file" accept={DOCUMENT_CONTENT_TYPES.join(",")} onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm normal-case tracking-normal" />
          <span className={problem ? "text-state-alert" : ""}>{problem ?? "PDF or photo, up to 10 MB. It's kept with the client's documents too."}</span>
        </label>
      )}
    </LogForm>
  );
}
