import { PageLoading } from "../../components/page-loading.js";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../../lib/api.js";
import type { AssessmentFormSummary } from "../../lib/types.js";
import { Pill } from "../../components/flags.js";
import { PageHeader } from "../../components/page-header.js";

// M11/M13: NMBM's own forms, set up here rather than in code, because
// the registration form and the needs assessment are theirs to change.
export default function FormsPage() {
  const navigate = useNavigate();
  const [forms, setForms] = useState<AssessmentFormSummary[] | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [clinical, setClinical] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<AssessmentFormSummary[]>("/api/assessment-forms")
      .then(setForms)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load forms"));
  }, []);
  useEffect(load, [load]);

  async function create() {
    setError(null);
    try {
      const form = await api<{ id: string }>("/api/assessment-forms", {
        method: "POST",
        body: JSON.stringify({ name, description: description || null, clinical }),
      });
      navigate(`/admin/forms/${form.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not create the form");
    }
  }

  if (error && !forms) return <p className="text-sm text-state-alert">{error}</p>;
  if (!forms) return <PageLoading />;

  return (
    <div>
      <PageHeader
        title="Forms"
        intro={
          <>
            The forms staff fill in on a participant's record. A published version never changes — editing a form makes
            a new version, and everything already filled in stays with the wording it was answered against.
          </>
        }
        actions={
          !creating && (
            <button onClick={() => setCreating(true)} className="nmbm-btn nmbm-btn--primary nmbm-btn--md">
              New form
            </button>
          )
        }
      />

      {error && (
        <p className="nmbm-alert nmbm-alert--alert mt-4">
          {error}
        </p>
      )}

      {creating && (
        <div className="nmbm-card nmbm-card--dense mt-4 max-w-3xl">
          <label className="ds-field">
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Comprehensive needs assessment"
              className="nmbm-control"
            />
          </label>
          <label className="ds-field mt-3">
            Description (optional)
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="nmbm-control"
            />
          </label>
          <label className="mt-3 ds-check flex items-start">
            <input type="checkbox" checked={clinical} onChange={(e) => setClinical(e.target.checked)} className="mt-0.5" />
            <span>
              Clinical form
              <span className="block text-xs text-ds-muted">
                Only clinical staff can fill it in, send it to a participant, or open what's filled in. Everyone
                else who can see the record sees that it was done, and when, but not the answers.
              </span>
            </span>
          </label>
          <div className="mt-3 flex gap-2">
            <button
              disabled={!name.trim()}
              onClick={create}
              className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
            >
              Create and add questions
            </button>
            <button
              onClick={() => setCreating(false)}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {forms.length === 0 && !creating && (
        <p className="mt-6 text-sm text-ds-muted">No forms yet.</p>
      )}
      {forms.length > 0 && (
      <ul className="ds-list mt-6">
        {forms.map((f) => (
          <li key={f.id} className="px-4 py-3">
            <div className="ds-cols ds-cols--wide">
              <Link
                to={`/admin/forms/${f.id}`}
                className="font-medium text-ds-ink underline-offset-2 hover:underline"
              >
                {f.name}
              </Link>
              <div className="flex flex-wrap gap-1.5">
                {!f.active && <Pill tone="alert">retired</Pill>}
                {f.clinical && <Pill tone="muted">clinical</Pill>}
                {f.currentVersionNumber ? (
                  <Pill tone="ok">v{f.currentVersionNumber} live</Pill>
                ) : (
                  <Pill tone="warn">not published</Pill>
                )}
                {f.draftVersionId && f.currentVersionNumber && <Pill tone="warn">draft in progress</Pill>}
              </div>
            </div>
            {f.description && <p className="mt-0.5 text-xs text-ds-muted">{f.description}</p>}
          </li>
        ))}
      </ul>
      )}
    </div>
  );
}
