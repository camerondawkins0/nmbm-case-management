import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ECM_EVENT_TYPE_LABELS,
  ECM_INVOICE_STATUS_LABELS,
  ECM_INVOICE_STATUSES,
  ECM_MODALITY_LABELS,
  ECM_STAFF_TYPE_LABELS,
  PAYER_LABELS,
  PAYERS,
  todayInOrg,
  addDays,
  type EcmInvoiceStatus,
  type Payer,
} from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import type { Me } from "../lib/types.js";
import { TabList, TabPanel, type TabDef } from "../components/tabs.js";
import { DateText, Timestamp } from "../components/dates.js";
import { Pill } from "../components/flags.js";
import { money } from "../components/housing-section.js";
import type { BillingContract, BillingProfile, BillingSetup, EcmInvoice, HcpcsCode } from "../components/billing/types.js";

const field = "nmbm-control";
const label = "ds-field";
const small = "nmbm-btn nmbm-btn--secondary nmbm-btn--sm";
const primary = "nmbm-btn nmbm-btn--dark nmbm-btn--sm";

const STATUS_TONE: Record<EcmInvoiceStatus, "ok" | "warn" | "alert" | "muted" | "gold"> = {
  submitted: "gold",
  paid: "ok",
  rejected: "alert",
  voided: "muted",
};

// Health plan billing (CalAIM ECM): raising invoices, and setting up the
// contracts and NMBM's billing details. Each tab is offered to whoever
// holds its permission; the server checks every request regardless.
export default function BillingPage({ me }: { me: Me }) {
  const [params, setParams] = useSearchParams();
  const tabs: TabDef[] = [
    ...(can(me, "billing.invoice") ? [{ id: "invoices", label: "Invoices" }] : []),
    ...(can(me, "billing.configure") ? [{ id: "setup", label: "Setup" }] : []),
  ];
  const asked = params.get("tab");
  const tab = tabs.some((t) => t.id === asked) ? asked! : (tabs[0]?.id ?? "invoices");
  const choose = (id: string) => setParams(id === tabs[0]?.id ? {} : { tab: id }, { replace: true });

  return (
    <div>
      <h1 className="ds-display">Billing</h1>
      <p className="mt-1 max-w-3xl text-sm text-ds-secondary">
        CalAIM Enhanced Care Management, billed to health plans. Clients are enrolled and notes are billed on the client's
        record; invoices are raised here.
      </p>
      {tabs.length > 1 && (
        <div className="mt-4">
          <TabList tabs={tabs} active={tab} onChange={choose} idPrefix="billing" label="Billing" />
        </div>
      )}
      {can(me, "billing.invoice") && (
        <TabPanel id="invoices" active={tab} idPrefix="billing">
          <Invoices me={me} />
        </TabPanel>
      )}
      {can(me, "billing.configure") && (
        <TabPanel id="setup" active={tab} idPrefix="billing">
          <Setup />
        </TabPanel>
      )}
    </div>
  );
}

function Invoices({ me }: { me: Me }) {
  const [invoices, setInvoices] = useState<EcmInvoice[] | null>(null);
  const [contracts, setContracts] = useState<BillingContract[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const seesEveryone = can(me, "participants.read.all");

  const load = useCallback(() => {
    api<EcmInvoice[]>("/api/billing/invoices")
      .then(setInvoices)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load invoices"));
    api<BillingContract[]>("/api/billing/contracts").then(setContracts).catch(() => setContracts([]));
  }, []);
  useEffect(load, [load]);

  async function setStatus(invoice: EcmInvoice, status: EcmInvoiceStatus) {
    if (status === "voided" && !window.confirm(`Void invoice ${invoice.invoiceNumber}? Its ${invoice.encounterCount} billed notes go back to be invoiced again. This can't be undone.`)) return;
    setError(null);
    try {
      await api(`/api/billing/invoices/${invoice.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      setNotice(`Invoice ${invoice.invoiceNumber} marked ${ECM_INVOICE_STATUS_LABELS[status].toLowerCase()}.`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    }
  }

  async function download(invoice: EcmInvoice) {
    setError(null);
    try {
      const res = await fetch(`/api/billing/invoices/${invoice.id}/file`, { method: "POST", credentials: "include" });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message ?? "Could not download");
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `ecm-invoice-${invoice.invoiceNumber}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not download");
    }
  }

  return (
    <div className="mt-4 flex flex-col gap-6">
      {notice && <p className="nmbm-alert nmbm-alert--ok">{notice}</p>}
      {error && <p className="nmbm-alert nmbm-alert--alert">{error}</p>}
      {seesEveryone ? (
        <NewInvoice
          contracts={contracts.filter((c) => c.active)}
          onMade={(invoice) => {
            setNotice(`Invoice ${invoice.invoiceNumber} raised: ${invoice.encounterCount} billed notes, ${money(invoice.totalAmount)}. Download it to send to the plan.`);
            load();
          }}
        />
      ) : (
        <p className="nmbm-alert nmbm-alert--warn">
          An invoice covers every client under the contract, so raising one needs See every client as well.
        </p>
      )}

      <section className="nmbm-card nmbm-card--dense">
        <h2 className="ds-section-heading">Invoices</h2>
        {!invoices ? (
          <p className="mt-2 text-sm text-ds-muted">Loading…</p>
        ) : invoices.length === 0 ? (
          <p className="mt-2 text-sm text-ds-muted">None raised yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="ds-table w-full text-sm">
              <thead>
                <tr>
                  <th className="text-left">Invoice</th>
                  <th className="text-left">Contract</th>
                  <th className="text-left">Period</th>
                  <th className="text-right">Notes</th>
                  <th className="text-right">Total</th>
                  <th className="text-left">Status</th>
                  <th className="text-left">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <span className="font-mono">{i.invoiceNumber}</span>
                      <span className="block text-xs text-ds-muted">
                        <DateText value={i.invoiceDate} /> · {i.generatedByName}
                      </span>
                    </td>
                    <td>{i.contractName}</td>
                    <td>
                      <DateText value={i.periodStart} /> to <DateText value={i.periodEnd} />
                    </td>
                    <td className="text-right">{i.encounterCount}</td>
                    <td className="text-right">{money(i.totalAmount)}</td>
                    <td>
                      <Pill tone={STATUS_TONE[i.status]}>{ECM_INVOICE_STATUS_LABELS[i.status]}</Pill>
                      {i.statusChangedAt && (
                        <span className="block text-xs text-ds-muted">
                          <Timestamp at={i.statusChangedAt} />
                        </span>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-2">
                        {seesEveryone && (
                          <button className={small} onClick={() => download(i)}>
                            Download
                          </button>
                        )}
                        {i.status !== "voided" && (
                          <select
                            className={`${field} w-auto`}
                            aria-label={`Status of invoice ${i.invoiceNumber}`}
                            value=""
                            onChange={(e) => e.target.value && setStatus(i, e.target.value as EcmInvoiceStatus)}
                          >
                            <option value="">Mark as…</option>
                            {ECM_INVOICE_STATUSES.filter((s) => s !== i.status).map((s) => (
                              <option key={s} value={s}>
                                {ECM_INVOICE_STATUS_LABELS[s]}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-ds-muted">
          Each download is recorded in the audit log. Voiding an invoice sends its billed notes back to be invoiced again;
          the file stays here as it was sent.
        </p>
      </section>
    </div>
  );
}

// The calendar month before today, Long Beach's day.
function lastMonth() {
  const today = todayInOrg();
  const firstOfThis = `${today.slice(0, 8)}01`;
  const end = addDays(firstOfThis, -1);
  return { start: `${end.slice(0, 8)}01`, end };
}

function NewInvoice({ contracts, onMade }: { contracts: BillingContract[]; onMade: (invoice: EcmInvoice) => void }) {
  const month = lastMonth();
  const [contractId, setContractId] = useState("");
  const [periodStart, setStart] = useState(month.start);
  const [periodEnd, setEnd] = useState(month.end);
  const [preview, setPreview] = useState<{ encounterCount: number; totalAmount: string; awaitingNoteApproval: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = contractId || contracts[0]?.id || "";

  useEffect(() => {
    setPreview(null);
    if (!chosen || !periodStart || !periodEnd || periodEnd < periodStart) return;
    let canceled = false;
    api<{ encounterCount: number; totalAmount: string; awaitingNoteApproval: number }>("/api/billing/invoices/preview", {
      method: "POST",
      body: JSON.stringify({ contractId: chosen, periodStart, periodEnd }),
    })
      .then((p) => !canceled && setPreview(p))
      .catch(() => undefined);
    return () => {
      canceled = true;
    };
  }, [chosen, periodStart, periodEnd]);

  if (contracts.length === 0) {
    return (
      <section className="nmbm-card nmbm-card--dense">
        <h2 className="ds-section-heading">Raise an invoice</h2>
        <p className="mt-2 text-sm text-ds-muted">No health plan contracts are set up yet. They're added under Setup.</p>
      </section>
    );
  }

  return (
    <form
      className="nmbm-card nmbm-card--dense"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const made = await api<EcmInvoice>("/api/billing/invoices", {
            method: "POST",
            body: JSON.stringify({ contractId: chosen, periodStart, periodEnd }),
          });
          onMade(made);
          setPreview(null);
        } catch (err) {
          setError(err instanceof ApiError ? err.message : "Could not raise the invoice");
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2 className="ds-section-heading">Raise an invoice</h2>
      <p className="mt-1 text-xs text-ds-muted">
        Every billed note on the contract in the period whose note is approved and isn't on an invoice yet, in DHCS's
        invoice layout. Raising it marks it submitted.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-4">
        <label className={`${label} sm:col-span-2`}>
          Contract
          <select className={field} value={chosen} onChange={(e) => setContractId(e.target.value)}>
            {contracts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          From
          <input type="date" className={field} value={periodStart} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label className={label}>
          To
          <input type="date" className={field} value={periodEnd} onChange={(e) => setEnd(e.target.value)} required />
        </label>
      </div>
      <p className="mt-3 text-sm text-ds-secondary" aria-live="polite">
        {preview ? (
          <>
            {preview.encounterCount === 0
              ? "Nothing ready to invoice in this period."
              : `${preview.encounterCount} billed note${preview.encounterCount === 1 ? "" : "s"}, ${money(preview.totalAmount)}.`}
            {preview.awaitingNoteApproval > 0 && (
              <span className="text-ds-muted">
                {" "}
                {preview.awaitingNoteApproval} more {preview.awaitingNoteApproval === 1 ? "is" : "are"} waiting on note approval and
                will be left out.
              </span>
            )}
          </>
        ) : (
          " "
        )}
      </p>
      {error && <p className="mt-2 text-sm text-state-alert">{error}</p>}
      <button className={`${primary} mt-3`} disabled={busy || !preview || preview.encounterCount === 0}>
        {busy ? "Raising…" : "Raise invoice"}
      </button>
    </form>
  );
}

function Setup() {
  const [setup, setSetup] = useState<BillingSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback(() => {
    api<BillingSetup>("/api/billing/setup")
      .then(setSetup)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load billing setup"));
  }, []);
  useEffect(load, [load]);
  const saved = (message: string) => {
    setError(null);
    setNotice(message);
    load();
  };
  const failed = (e: unknown) => setError(e instanceof ApiError ? e.message : "Could not save");

  if (!setup) return error ? <p className="mt-4 nmbm-alert nmbm-alert--alert">{error}</p> : <p className="mt-4 text-sm text-ds-muted">Loading…</p>;

  return (
    <div className="mt-4 flex flex-col gap-6">
      {notice && <p className="nmbm-alert nmbm-alert--ok">{notice}</p>}
      {error && <p className="nmbm-alert nmbm-alert--alert">{error}</p>}
      <ProfileForm profile={setup.profile} onSaved={() => saved("NMBM's billing details saved.")} onError={failed} />
      <Contracts contracts={setup.contracts} onSaved={saved} onError={failed} />
      <StaffNpis staff={setup.staff} onSaved={saved} onError={failed} />
      <EcmCodes codes={setup.codes.filter((c) => c.program === "ecm")} />
      <CommunitySupportsCodes codes={setup.codes.filter((c) => c.program === "community_supports")} />
    </div>
  );
}

function codeText(c: HcpcsCode) {
  return c.hcpcsCode + (c.modifier ? `-${c.modifier.replace(/,/g, "-")}` : "");
}

function EcmCodes({ codes }: { codes: HcpcsCode[] }) {
  return (
    <section className="nmbm-card nmbm-card--dense">
      <h2 className="ds-section-heading">DHCS codes: Enhanced Care Management</h2>
      <p className="mt-1 text-xs text-ds-muted">
        What a billed note is coded as, worked out from its kind, how it was delivered and whether clinical staff wrote
        it. From DHCS's HCPCS coding guidance; changed only when DHCS changes it.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="ds-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">Code</th>
              <th className="text-left">Kind</th>
              <th className="text-left">Delivered</th>
              <th className="text-left">Staff</th>
              <th className="text-left">Unit</th>
              <th className="text-left">Guidance</th>
            </tr>
          </thead>
          <tbody>
            {codes.map((c) => (
              <tr key={c.id} className={c.active ? "" : "text-ds-muted line-through"}>
                <td className="font-mono">{codeText(c)}</td>
                <td>{c.eventType ? ECM_EVENT_TYPE_LABELS[c.eventType] : "—"}</td>
                <td>{c.modality ? ECM_MODALITY_LABELS[c.modality] : "Either"}</td>
                <td>{c.staffType ? ECM_STAFF_TYPE_LABELS[c.staffType] : "Anyone"}</td>
                <td>{c.unit ?? "Set by the contract"}</td>
                <td>{c.dhcsGuidanceVersion}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// Reference only for now: nothing is billed under these yet, so the table
// says so rather than looking like something to choose from.
function CommunitySupportsCodes({ codes }: { codes: HcpcsCode[] }) {
  const services = [...new Set(codes.map((c) => c.service))];
  return (
    <section className="nmbm-card nmbm-card--dense">
      <h2 className="ds-section-heading">DHCS codes: Community Supports</h2>
      <p className="mt-1 text-xs text-ds-muted">
        Every Community Supports code in DHCS's HCPCS coding guidance, for reference. Billing here is ECM only for now, so
        none of these is put on an invoice yet.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="ds-table w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">Code</th>
              <th className="text-left">Description</th>
              <th className="text-left">Unit</th>
              <th className="text-left">DHCS asks for</th>
              <th className="text-left">Guidance</th>
            </tr>
          </thead>
          {services.map((service) => (
            <tbody key={service}>
              <tr>
                <th colSpan={5} className="pt-4 text-left font-semibold">
                  {service}
                </th>
              </tr>
              {codes
                .filter((c) => c.service === service)
                .map((c) => (
                  <tr key={c.id} className={c.active ? "" : "text-ds-muted line-through"}>
                    <td className="font-mono whitespace-nowrap">{codeText(c)}</td>
                    <td>{c.description}</td>
                    <td>{c.unit ?? "Not given"}</td>
                    <td>{c.billingNote ?? ""}</td>
                    <td>{c.dhcsGuidanceVersion}</td>
                  </tr>
                ))}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}

function ProfileForm({ profile, onSaved, onError }: { profile: BillingProfile | null; onSaved: () => void; onError: (e: unknown) => void }) {
  const blank = { legalName: "", npi: "", tin: "", phone: "", address: "", city: "", state: "CA", zip: "" };
  const [form, setForm] = useState(profile ? { ...blank, ...profile } : blank);
  const [busy, setBusy] = useState(false);
  const input = (key: keyof typeof blank, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input className={field} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} required {...props} />
  );
  return (
    <form
      className="nmbm-card nmbm-card--dense"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const { legalName, npi, tin, phone, address, city, state, zip } = form;
          await api("/api/billing/profile", { method: "PUT", body: JSON.stringify({ legalName, npi, tin, phone, address, city, state, zip }) });
          onSaved();
        } catch (err) {
          onError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2 className="ds-section-heading">NMBM's billing details</h2>
      <p className="mt-1 text-xs text-ds-muted">The billing provider at the top of every invoice line.</p>
      {!profile && <p className="mt-2 text-sm text-state-warn">Not set up yet: no invoice can be raised until it is.</p>}
      <div className="mt-3 grid gap-3 sm:grid-cols-6">
        <label className={`${label} sm:col-span-3`}>Legal name{input("legalName")}</label>
        <label className={`${label} sm:col-span-3`}>Phone{input("phone", { type: "tel" })}</label>
        <label className={`${label} sm:col-span-3`}>
          NPI{input("npi", { inputMode: "numeric", pattern: "\\d{10}", title: "Ten digits" })}
        </label>
        <label className={`${label} sm:col-span-3`}>
          TIN{input("tin", { pattern: "\\d{2}-?\\d{7}", title: "Nine digits, like 12-3456789" })}
        </label>
        <label className={`${label} sm:col-span-6`}>Address{input("address")}</label>
        <label className={`${label} sm:col-span-3`}>City{input("city")}</label>
        <label className={`${label} sm:col-span-1`}>State{input("state", { maxLength: 2 })}</label>
        <label className={`${label} sm:col-span-2`}>ZIP code{input("zip", { inputMode: "numeric" })}</label>
      </div>
      <button className={`${primary} mt-3`} disabled={busy}>
        {busy ? "Saving…" : "Save billing details"}
      </button>
    </form>
  );
}

type ContractForm = { name: string; payer: Payer; invoicePayerName: string; invoicePayerId: string; unitRate: string };

function Contracts({ contracts, onSaved, onError }: { contracts: BillingContract[]; onSaved: (m: string) => void; onError: (e: unknown) => void }) {
  const [editing, setEditing] = useState<BillingContract | "new" | null>(null);
  const blank: ContractForm = { name: "", payer: "kaiser", invoicePayerName: "", invoicePayerId: "", unitRate: "" };
  const formOf = (c: BillingContract): ContractForm => ({
    name: c.name,
    payer: c.payer ?? "kaiser",
    invoicePayerName: c.invoicePayerName ?? "",
    invoicePayerId: c.invoicePayerId ?? "",
    unitRate: c.unitRate ?? "",
  });
  async function save(form: ContractForm) {
    try {
      if (editing === "new") await api("/api/billing/contracts", { method: "POST", body: JSON.stringify(form) });
      else if (editing) await api(`/api/billing/contracts/${editing.id}`, { method: "PATCH", body: JSON.stringify(form) });
      setEditing(null);
      onSaved(`Contract "${form.name}" saved.`);
    } catch (e) {
      onError(e);
    }
  }
  async function setActive(c: BillingContract, active: boolean) {
    try {
      await api(`/api/billing/contracts/${c.id}`, { method: "PATCH", body: JSON.stringify({ active }) });
      onSaved(active ? `"${c.name}" restored.` : `"${c.name}" retired. It stays on its enrollments and invoices.`);
    } catch (e) {
      onError(e);
    }
  }
  return (
    <section className="nmbm-card nmbm-card--dense">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="ds-section-heading">Health plan contracts</h2>
        {!editing && (
          <button className={small} onClick={() => setEditing("new")}>
            Add a contract
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-ds-muted">
        A health plan NMBM bill ECM under, who the invoice goes to (the plan, or FCHN billing for it), and the rate for a
        unit.
      </p>
      {editing && (
        <ContractEditor initial={editing === "new" ? blank : formOf(editing)} onCancel={() => setEditing(null)} onSubmit={save} />
      )}
      {contracts.length === 0 ? (
        <p className="mt-2 text-sm text-ds-muted">None yet.</p>
      ) : (
        <ul className="ds-list mt-3">
          {contracts.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className={c.active ? "text-ds-ink" : "text-ds-muted"}>
                <span className="font-medium">{c.name}</span>
                <span className="block text-xs text-ds-muted">
                  {c.payer ? PAYER_LABELS[c.payer] : "No plan"} · invoiced to {c.invoicePayerName ?? "nobody yet"}
                  {c.invoicePayerId && ` (${c.invoicePayerId})`} · {c.unitRate ? `${money(c.unitRate)} a unit` : "no rate"}
                  {!c.active && " · retired"}
                </span>
              </span>
              <span className="flex gap-2">
                <button className={small} onClick={() => setEditing(c)}>
                  Edit
                </button>
                <button className={small} onClick={() => setActive(c, !c.active)}>
                  {c.active ? "Retire" : "Restore"}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ContractEditor({ initial, onCancel, onSubmit }: { initial: ContractForm; onCancel: () => void; onSubmit: (f: ContractForm) => void }) {
  const [form, setForm] = useState(initial);
  return (
    <form
      className="mt-3 grid gap-3 rounded-md border border-ds-line p-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(form);
      }}
    >
      <label className={label}>
        Name
        <input className={field} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={120} placeholder="e.g. Kaiser Medi-Cal ECM" />
      </label>
      <label className={label}>
        Members' health plan
        <select className={field} value={form.payer} onChange={(e) => setForm({ ...form, payer: e.target.value as Payer })}>
          {PAYERS.map((p) => (
            <option key={p} value={p}>
              {PAYER_LABELS[p]}
            </option>
          ))}
        </select>
      </label>
      <label className={label}>
        Invoice goes to
        <input className={field} value={form.invoicePayerName} onChange={(e) => setForm({ ...form, invoicePayerName: e.target.value })} required maxLength={200} placeholder="e.g. Full Circle Health Network" />
      </label>
      <label className={label}>
        Their payer ID (optional)
        <input className={field} value={form.invoicePayerId} onChange={(e) => setForm({ ...form, invoicePayerId: e.target.value })} maxLength={40} />
      </label>
      <label className={label}>
        Rate for a unit (optional)
        <input className={field} inputMode="decimal" value={form.unitRate} onChange={(e) => setForm({ ...form, unitRate: e.target.value })} placeholder="e.g. 127.50" />
      </label>
      <div className="flex items-end gap-2">
        <button className={primary}>Save contract</button>
        <button type="button" className={small} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function StaffNpis({ staff, onSaved, onError }: { staff: BillingSetup["staff"]; onSaved: (m: string) => void; onError: (e: unknown) => void }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  async function save(id: string, name: string) {
    try {
      await api(`/api/billing/staff/${id}/npi`, { method: "PUT", body: JSON.stringify({ npi: drafts[id] ?? "" }) });
      setDrafts((d) => {
        const { [id]: _, ...rest } = d;
        return rest;
      });
      onSaved(`${name}'s NPI saved.`);
    } catch (e) {
      onError(e);
    }
  }
  return (
    <section className="nmbm-card nmbm-card--dense">
      <h2 className="ds-section-heading">Staff NPIs</h2>
      <p className="mt-1 text-xs text-ds-muted">
        The rendering provider on an invoice line is the note's author. Staff without an NPI go on the invoice without one.
      </p>
      <ul className="ds-list mt-3">
        {staff.map((s) => {
          const value = drafts[s.id] ?? s.npi ?? "";
          const changed = drafts[s.id] !== undefined && drafts[s.id] !== (s.npi ?? "");
          return (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className={s.active ? "text-ds-ink" : "text-ds-muted"}>
                {s.displayName}
                {!s.active && " (deactivated)"}
              </span>
              <span className="flex items-center gap-2">
                <input
                  className={`${field} w-36 font-mono`}
                  aria-label={`${s.displayName}'s NPI`}
                  inputMode="numeric"
                  maxLength={10}
                  value={value}
                  placeholder="No NPI"
                  onChange={(e) => setDrafts({ ...drafts, [s.id]: e.target.value })}
                />
                {changed && (
                  <button className={small} onClick={() => save(s.id, s.displayName)}>
                    Save
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
