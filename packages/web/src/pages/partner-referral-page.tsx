import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { BrandMark } from "../components/brand-mark.js";
import { PAYER_OPTIONS } from "../lib/labels.js";

type Screen = "loading" | "form" | "gone" | "sent" | "offline";

const EMPTY = {
  firstName: "",
  lastName: "",
  dateOfBirth: "",
  phone: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  state: "",
  postalCode: "",
  additionalNeeds: "",
  insurancePlan: "",
  insuranceOther: "",
  referrerName: "",
  referrerPosition: "",
  referrerPhone: "",
  referrerEmail: "",
  website: "",
};
type Field = keyof typeof EMPTY | "needs" | "consent";
type NeedOption = { id: string; label: string; description: string | null };

// The plan the person is on. "other" opens a box for its name.
const OTHER = "other";

// Not lib/api: that one sends a 401 to the staff sign-in page, and nobody
// here has, or needs, a staff session.
async function call(token: string, init?: RequestInit) {
  const res = await fetch(`/api/partner-referrals/${encodeURIComponent(token)}`, {
    credentials: "omit",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  let body: Record<string, unknown> = {};
  try {
    body = await res.json();
  } catch {
    // The status says enough.
  }
  return { status: res.status, body };
}

// What a partner agency sees from the link NMBM gave them: one form, to
// send somebody's referral in. Nothing else of the system, and nothing
// that was sent before — a link held by the wrong person reveals no one.
export default function PartnerReferralPage() {
  const { token = "" } = useParams();
  const [screen, setScreen] = useState<Screen>("loading");
  const [partnerName, setPartnerName] = useState("");
  const [form, setForm] = useState(EMPTY);
  const [needOptions, setNeedOptions] = useState<NeedOption[]>([]);
  const [needIds, setNeedIds] = useState<string[]>([]);
  const [consent, setConsent] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setScreen("loading");
    try {
      const res = await call(token);
      if (res.status === 200) {
        setPartnerName(String(res.body.partnerName ?? ""));
        setNeedOptions(Array.isArray(res.body.needs) ? (res.body.needs as NeedOption[]) : []);
        setScreen("form");
      } else if (res.status === 404) {
        setMessage(String(res.body.message ?? ""));
        setScreen("gone");
      } else {
        setMessage(String(res.body.message ?? "Something went wrong. Please try again."));
        setScreen("offline");
      }
    } catch {
      setScreen("offline");
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const set = (key: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setMessage(null);
    setFieldErrors((errs) => ({ ...errs, [key]: undefined, ...(key === "additionalNeeds" ? { needs: undefined } : {}) }));
  };

  function toggleNeed(id: string) {
    setNeedIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
    setFieldErrors((errs) => ({ ...errs, needs: undefined }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    setFieldErrors({});
    const plan = form.insurancePlan === OTHER || form.insurancePlan === "" ? null : form.insurancePlan;
    try {
      const res = await call(token, {
        method: "POST",
        body: JSON.stringify({
          ...form,
          needIds,
          consent,
          insurancePlan: plan,
          insuranceOther: form.insurancePlan === OTHER ? form.insuranceOther : "",
        }),
      });
      if (res.status === 200) {
        setReference(String(res.body.reference ?? ""));
        // Gone from the page as soon as it's sent: on a shared computer
        // the next person shouldn't find it filled in.
        setForm(EMPTY);
        setNeedIds([]);
        setConsent(false);
        setScreen("sent");
        window.scrollTo(0, 0);
      } else if (res.status === 400 && res.body.fields) {
        setFieldErrors(res.body.fields as Partial<Record<Field, string>>);
        setMessage(String(res.body.message ?? "Some of the form needs another look."));
      } else if (res.status === 404) {
        setMessage(String(res.body.message ?? ""));
        setScreen("gone");
      } else {
        setMessage(String(res.body.message ?? "Something went wrong. Please try again."));
      }
    } catch {
      setMessage("We couldn't reach NMBM. Check your connection and send it again; nothing has been lost from the form.");
    } finally {
      setBusy(false);
    }
  }

  const input = (key: keyof typeof EMPTY, label: string, opts: { required?: boolean; type?: string; autoComplete?: string; className?: string; inputMode?: "numeric" | "tel" } = {}) => (
    <label className={`flex flex-col gap-1 text-sm ${opts.className ?? ""}`}>
      <span>
        {label}
        {opts.required && <span className="text-state-alert"> *</span>}
      </span>
      <input
        type={opts.type ?? "text"}
        required={opts.required}
        value={form[key]}
        onChange={set(key)}
        autoComplete={opts.autoComplete ?? "off"}
        inputMode={opts.inputMode}
        aria-invalid={fieldErrors[key] ? true : undefined}
        className="nmbm-control"
      />
      {fieldErrors[key] && <span className="text-xs text-state-alert">{fieldErrors[key]}</span>}
    </label>
  );

  return (
    <div className="min-h-screen bg-ds-surface px-4 py-8">
      <div className="mx-auto max-w-2xl">
        <div className="flex items-center gap-3">
          <BrandMark size={40} />
          <span className="text-lg font-semibold text-ds-ink">NMBM</span>
        </div>

        {screen === "loading" && <p className="mt-10 text-sm text-ds-muted">Loading…</p>}

        {screen === "gone" && (
          <div className="mt-10">
            <h1 className="ds-display">This link can't be used</h1>
            <p className="mt-2 text-sm text-ds-secondary">{message}</p>
          </div>
        )}

        {screen === "offline" && (
          <div className="mt-10">
            <h1 className="ds-display">We can't reach NMBM right now</h1>
            <p className="mt-2 text-sm text-ds-secondary">{message ?? "Check your internet connection and try again."}</p>
            <button onClick={() => void load()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md mt-4">
              Try again
            </button>
          </div>
        )}

        {screen === "sent" && (
          <div className="mt-10">
            <h1 className="ds-display">Referral received</h1>
            <p className="mt-2 text-sm text-ds-secondary">
              Thank you. NMBM's intake team will be in touch with the person you referred.
            </p>
            {reference && (
              <p className="mt-3 text-sm text-ds-secondary">
                If you call about it, quote reference <span className="font-mono font-semibold text-ds-ink">{reference}</span>.
              </p>
            )}
            <button
              onClick={() => {
                setReference(null);
                setMessage(null);
                setScreen("form");
              }}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--md mt-6"
            >
              Refer someone else
            </button>
          </div>
        )}

        {screen === "form" && (
          <form onSubmit={submit} className="mt-8" noValidate>
            <h1 className="ds-display">Refer someone to NMBM</h1>
            <p className="mt-1 text-sm text-ds-muted">
              {partnerName ? `For ${partnerName}. ` : ""}
              Fields marked <span className="text-state-alert">*</span> are needed. Once it's sent, it can't be seen from this
              page again.
            </p>

            <fieldset className="nmbm-card nmbm-card--dense mt-6">
              <legend className="ds-section-heading px-1">The person you're referring</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                {input("firstName", "First name", { required: true })}
                {input("lastName", "Last name", { required: true })}
                {input("dateOfBirth", "Date of birth", { required: true, type: "date" })}
                {input("phone", "Phone", { type: "tel", inputMode: "tel" })}
                {input("addressLine1", "Street address", { className: "sm:col-span-2" })}
                {input("addressLine2", "Apartment, unit or shelter", { className: "sm:col-span-2" })}
                {input("city", "City")}
                <div className="grid grid-cols-2 gap-3">
                  {input("state", "State")}
                  {input("postalCode", "ZIP code", { inputMode: "numeric" })}
                </div>
              </div>
            </fieldset>

            <fieldset className="nmbm-card nmbm-card--dense mt-4">
              <legend className="ds-section-heading px-1">What they need</legend>
              {needOptions.length > 0 && (
                <div role="group" aria-labelledby="needs-heading">
                  <p id="needs-heading" className="text-sm">
                    Needs or services<span className="text-state-alert"> *</span>
                    <span className="text-ds-muted"> (tick any that apply)</span>
                  </p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {needOptions.map((n) => (
                      <label key={n.id} className="flex items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={needIds.includes(n.id)}
                          onChange={() => toggleNeed(n.id)}
                          className="mt-0.5"
                        />
                        <span>
                          {n.label}
                          {n.description && <span className="block text-xs text-ds-muted">{n.description}</span>}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <label className={`flex flex-col gap-1 text-sm ${needOptions.length > 0 ? "mt-4" : ""}`}>
                <span>
                  {needOptions.length > 0 ? (
                    "Additional needs"
                  ) : (
                    <>
                      Needs or services<span className="text-state-alert"> *</span>
                    </>
                  )}
                </span>
                <textarea
                  rows={3}
                  value={form.additionalNeeds}
                  onChange={set("additionalNeeds")}
                  placeholder={needOptions.length > 0 ? "Anything not listed above" : "e.g. Housing navigation, food assistance, help with benefits"}
                  aria-invalid={fieldErrors.needs || fieldErrors.additionalNeeds ? true : undefined}
                  className="nmbm-control"
                />
                {fieldErrors.additionalNeeds && <span className="text-xs text-state-alert">{fieldErrors.additionalNeeds}</span>}
              </label>
              {fieldErrors.needs && <p className="mt-1 text-xs text-state-alert">{fieldErrors.needs}</p>}
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm">
                  Health insurance provider
                  <select value={form.insurancePlan} onChange={set("insurancePlan")} className="nmbm-control">
                    <option value="">Not sure, or none</option>
                    {PAYER_OPTIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                    <option value={OTHER}>Another plan</option>
                  </select>
                  {fieldErrors.insurancePlan && <span className="text-xs text-state-alert">{fieldErrors.insurancePlan}</span>}
                </label>
                {form.insurancePlan === OTHER && input("insuranceOther", "Which plan")}
              </div>
            </fieldset>

            <fieldset className="nmbm-card nmbm-card--dense mt-4">
              <legend className="ds-section-heading px-1">You</legend>
              <p className="mb-3 text-xs text-ds-muted">So NMBM can let you know what happened.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {input("referrerName", "Your name", { autoComplete: "name" })}
                {input("referrerPosition", "Position", { autoComplete: "organization-title" })}
                {input("referrerPhone", "Phone", { type: "tel", inputMode: "tel", autoComplete: "tel" })}
                {input("referrerEmail", "Email", { type: "email", autoComplete: "email" })}
              </div>
            </fieldset>

            <fieldset className="nmbm-card nmbm-card--dense mt-4">
              <legend className="ds-section-heading px-1">Consent</legend>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => {
                    setConsent(e.target.checked);
                    setFieldErrors((errs) => ({ ...errs, consent: undefined }));
                  }}
                  aria-invalid={fieldErrors.consent ? true : undefined}
                  className="mt-0.5"
                />
                <span>
                  The person agreed to be referred to NMBM and to these details being shared with them.
                  <span className="text-state-alert"> *</span>
                </span>
              </label>
              {fieldErrors.consent && <p className="mt-1 text-xs text-state-alert">{fieldErrors.consent}</p>}
            </fieldset>

            {/* Nobody fills this in: it's off the screen and out of the tab
                order. Something that fills in every box does, and what it
                sends is thrown away. */}
            <div className="absolute left-[-10000px] top-auto h-px w-px overflow-hidden" aria-hidden="true">
              <label>
                Website
                <input tabIndex={-1} autoComplete="off" value={form.website} onChange={set("website")} />
              </label>
            </div>

            {message && <p className="nmbm-alert nmbm-alert--alert mt-4">{message}</p>}
            <button type="submit" disabled={busy} className="nmbm-btn nmbm-btn--primary nmbm-btn--md mt-6">
              {busy ? "Sending…" : "Send referral"}
            </button>
            <p className="mt-6 text-xs text-ds-muted">On a shared computer, close this page when you've finished.</p>
          </form>
        )}
      </div>
    </div>
  );
}
