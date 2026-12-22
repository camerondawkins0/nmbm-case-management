import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../../lib/api.js";
import type { IntakeFormSummary } from "../../lib/types.js";
import { Pill } from "../../components/flags.js";
import { PageLoading } from "../../components/page-loading.js";
import { DateText } from "../../components/dates.js";
import { PageHeader } from "../../components/page-header.js";

const ABOUT = `What a new client is asked at intake, beside the name, birthday and case manager: questions that appear or sections that are skipped depending on earlier answers, the documents to upload, and the consents they agree to. A published version never changes; editing makes a new version, and every intake keeps the version it was filled in on.`;

// NMBM's intake forms: which exist, which version is live, which one the
// new-client page opens with. A page of its own, and a tab in
// Settings, where the page's title is already said.
export function IntakeFormsPanel({ page = false }: { page?: boolean }) {
  const navigate = useNavigate();
  const [forms, setForms] = useState<IntakeFormSummary[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [fromExample, setFromExample] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<IntakeFormSummary[]>("/api/intake-forms")
      .then(setForms)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the intake forms"));
  }, []);
  useEffect(load, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const form = await api<{ id: string }>("/api/intake-forms", {
        method: "POST",
        body: JSON.stringify({ name, fromExample }),
      });
      navigate(`/admin/intake/${form.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not create the intake form");
    }
  }

  if (error && !forms) return <p className="nmbm-alert nmbm-alert--alert">{error}</p>;
  if (!forms) return <PageLoading />;

  const newForm = !creating && (
    <button onClick={() => setCreating(true)} className="nmbm-btn nmbm-btn--primary nmbm-btn--md">
      New intake form
    </button>
  );

  return (
    <div>
      {page ? (
        <PageHeader title="Intake forms" intro={ABOUT} actions={newForm} />
      ) : (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <p className="max-w-2xl text-sm text-ds-muted">{ABOUT}</p>
          {newForm}
        </div>
      )}
      <div className="flex flex-col gap-4">
        {error && <p className="nmbm-alert nmbm-alert--alert">{error}</p>}
        {creating && (
          <form onSubmit={create} className="nmbm-card nmbm-card--dense flex flex-col gap-3">
            <label className="ds-field">
              Name
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="nmbm-control"
                placeholder="Standard intake"
              />
            </label>
            <label className="ds-check flex">
              <input type="checkbox" checked={fromExample} onChange={(e) => setFromExample(e.target.checked)} />
              Start from the example (one of every kind of item and rule, with placeholder consent wording to replace)
            </label>
            <div className="flex gap-2">
              <button type="submit" className="nmbm-btn nmbm-btn--primary nmbm-btn--md">
                Create and edit
              </button>
              <button type="button" onClick={() => setCreating(false)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
                Cancel
              </button>
            </div>
          </form>
        )}
        {forms.length === 0 ? (
          <p className="nmbm-card nmbm-card--dense text-sm text-ds-muted">
            No intake form yet. Until one is published, the new-client page asks only for the admission details.
          </p>
        ) : (
          <ul className="ds-list">
            {forms.map((f) => (
              <li key={f.id} className="ds-cols ds-cols--middle ds-cols--wide px-4 py-3">
                <div>
                  <Link to={`/admin/intake/${f.id}`} className="font-medium text-ds-ink hover:underline">
                    {f.name}
                  </Link>
                  <p className="text-xs text-ds-muted">
                    {f.currentVersionNumber ? (
                      <>
                        Version {f.currentVersionNumber} live since <DateText value={f.publishedAt?.slice(0, 10)} />
                      </>
                    ) : (
                      "Not published yet"
                    )}
                    {f.draftVersionId && f.currentVersionNumber && " · a new version is in draft"}
                    {` · ${f.intakesRecorded} intake${f.intakesRecorded === 1 ? "" : "s"} recorded`}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {f.isDefault && <Pill tone="gold">default</Pill>}
                  {!f.active && <Pill tone="alert">retired</Pill>}
                  {f.active && !f.currentVersionId && <Pill tone="muted">draft</Pill>}
                  <Link to={`/admin/intake/${f.id}`} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                    {f.draftVersionId ? "Edit draft" : "Open"}
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export default function IntakeFormsPage() {
  return (
    <div className="ds-record">
      <IntakeFormsPanel page />
    </div>
  );
}
