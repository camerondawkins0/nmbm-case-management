import { useEffect, useState } from "react";
import { REPORT_TOPIC_INFO, REPORT_TOPICS, type ReportSetup, type ReportSource, type ReportTopic } from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { sectionTitle } from "../../lib/labels.js";

// Which of NMBM's own forms, questions and referral services the compliance
// report reads. The forms are NMBM's to build, so nothing here can guess
// that "Whole Person Assessment" is the one a plan means. Answers already
// given count as soon as their question is chosen.
export function ComplianceSetupPanel() {
  const [setup, setSetup] = useState<ReportSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<ReportSetup>("/api/compliance/setup")
      .then(setSetup)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load"));
  }, []);
  if (error) return <p className="nmbm-alert nmbm-alert--alert">{error}</p>;
  if (!setup) return <p className="text-sm text-ds-muted">Loading…</p>;
  return (
    <>
      <p className="text-sm text-ds-muted">
        Say which of NMBM's forms answers each of these, and the compliance report checks them. Forms already filled in count as soon as they're
        chosen.
      </p>
      <ul className="ds-tiles ds-tiles--wide mt-4">
        {REPORT_TOPICS.map((topic) => (
          <TopicCard key={topic} topic={topic} setup={setup} onSaved={setSetup} />
        ))}
      </ul>
    </>
  );
}

const same = (a: ReportSource, b: ReportSource) =>
  (a.formId ?? null) === (b.formId ?? null) &&
  (a.intakeFormId ?? null) === (b.intakeFormId ?? null) &&
  (a.questionId ?? null) === (b.questionId ?? null) &&
  (a.serviceId ?? null) === (b.serviceId ?? null);

type Choice = { source: ReportSource; label: string; under: string | null };

// What a topic can be pointed at, in the order the forms have them.
function choicesFor(topic: ReportTopic, setup: ReportSetup): Choice[] {
  const { picks } = REPORT_TOPIC_INFO[topic];
  if (picks === "service") return setup.services.map((s) => ({ source: { serviceId: s.id }, label: s.label, under: null }));
  if (picks === "form") return setup.forms.filter((f) => f.kind === "form").map((f) => ({ source: { formId: f.id }, label: f.name, under: null }));
  return setup.forms.flatMap((f) =>
    f.questions.map((q) => ({
      source: { ...(f.kind === "form" ? { formId: f.id } : { intakeFormId: f.id }), questionId: q.id },
      label: q.prompt,
      under: f.name,
    })),
  );
}

function TopicCard({ topic, setup, onSaved }: { topic: ReportTopic; setup: ReportSetup; onSaved: (s: ReportSetup) => void }) {
  const info = REPORT_TOPIC_INFO[topic];
  const chosen = setup.sources[topic];
  const [draft, setDraft] = useState<ReportSource[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = choicesFor(topic, setup);
  const groups = [...new Set(choices.map((c) => c.under))];

  async function save() {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api<ReportSetup>(`/api/compliance/setup/${topic}`, { method: "PUT", body: JSON.stringify({ sources: draft }) }));
      setDraft(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }
  const box = (c: Choice) => {
    const on = draft!.some((s) => same(s, c.source));
    return (
      <label key={JSON.stringify(c.source)} className="ds-check flex">
        <input type="checkbox" checked={on} onChange={() => setDraft(on ? draft!.filter((s) => !same(s, c.source)) : [...draft!, c.source])} />
        {c.label}
      </label>
    );
  };

  return (
    <li className="nmbm-card nmbm-card--dense">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="ds-section-heading">{sectionTitle(info.label)}</h2>
          <p className="mt-1 text-sm text-ds-muted">{info.description}</p>
        </div>
        {!draft && (
          <button type="button" onClick={() => setDraft(chosen)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            {chosen.length > 0 ? "Change" : "Choose"}
            <span className="nmbm-sr"> for {info.label}</span>
          </button>
        )}
      </div>
      {!draft && (
        <ul className="mt-3 flex flex-col gap-1 text-sm">
          {chosen.length === 0 && <li className="text-ds-muted">Nothing chosen, so this isn't checked.</li>}
          {chosen.map((s) => {
            const c = choices.find((x) => same(x.source, s));
            return (
              <li key={JSON.stringify(s)} className="text-ds-ink">
                {c ? c.label : "A question or form no longer offered"}
                {c?.under && <span className="text-ds-muted"> · {c.under}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {draft && (
        <div className="mt-3">
          {choices.length === 0 && (
            <p className="text-sm text-ds-muted">
              {info.picks === "service" ? "No referral services are listed yet. Add them under Referrals." : "No forms are published yet."}
            </p>
          )}
          {info.picks === "question" ? (
            // Closed unless something in it is chosen: a form can run to a
            // hundred questions.
            groups.map((g) => {
              const own = choices.filter((c) => c.under === g);
              const count = own.filter((c) => draft.some((s) => same(s, c.source))).length;
              return (
                <details key={g} className="border-t border-ds-border py-2" open={own.some((c) => chosen.some((s) => same(s, c.source)))}>
                  <summary className="cursor-pointer text-sm font-medium text-ds-ink">
                    {g}
                    {count > 0 && <span className="font-normal text-ds-muted"> · {count} chosen</span>}
                  </summary>
                  <div className="mt-2 flex flex-col gap-1.5 pl-3">{own.map(box)}</div>
                </details>
              );
            })
          ) : (
            <div className="flex flex-col gap-1.5">{choices.map(box)}</div>
          )}
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={busy} onClick={() => void save()} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
              {busy ? "Saving…" : "Save"}
            </button>
            <button type="button" onClick={() => setDraft(null)} className="nmbm-btn nmbm-btn--quiet nmbm-btn--md">
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-state-alert">{error}</p>}
    </li>
  );
}
