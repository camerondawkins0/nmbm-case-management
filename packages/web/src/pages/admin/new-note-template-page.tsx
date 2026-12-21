import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { NOTE_TEMPLATE_STARTS, NOTE_TEMPLATE_START_LABELS, type NoteTemplateStart } from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { forgetConfig } from "../../lib/config.js";
import { Breadcrumbs } from "../../components/breadcrumbs.js";
import { PageLoading } from "../../components/page-loading.js";
import { TemplateForm, type AdminConfig, type TemplateValues } from "./config-panels.js";
import { PageHeader } from "../../components/page-header.js";

// Adding a note template, on a page of its own (Cameron, 2026-12-15: "a
// button that opens the editor on its own page", not a fold-out at the
// foot of the list). A built template goes on to its questions; a text
// template is done here and goes back to the list.
const SETTINGS_TAB = "/admin/settings?tab=note-templates";

export default function NewNoteTemplatePage() {
  const navigate = useNavigate();
  const [config, setConfig] = useState<AdminConfig | null>(null);
  const [kind, setKind] = useState<"built" | "text">("built");
  const [startFrom, setStartFrom] = useState<NoteTemplateStart | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AdminConfig>("/api/admin/config")
      .then(setConfig)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the lists"));
  }, []);

  async function add(v: TemplateValues) {
    setBusy(true);
    setError(null);
    try {
      const made = await api<{ id: string }>("/api/admin/note-templates", {
        method: "POST",
        body: JSON.stringify(kind === "built" ? { ...v, built: true, ...(startFrom ? { startFrom } : {}) } : v),
      });
      forgetConfig();
      if (kind === "built") {
        navigate(`/admin/note-templates/${made.id}`, {
          replace: true,
          state: { notice: `Added "${v.name}". Lay out its questions, then publish it to offer it on the note form.` },
        });
      } else {
        navigate(SETTINGS_TAB, { replace: true, state: { notice: `Added "${v.name}".` } });
      }
    } catch (e) {
      // Kept on screen with what was typed.
      setError(e instanceof ApiError ? e.message : "That didn't go through. Nothing was added.");
      setBusy(false);
    }
  }

  if (!config) return error ? <p className="nmbm-alert nmbm-alert--alert">{error}</p> : <PageLoading />;

  return (
    <div className="ds-centered">
      <Breadcrumbs trail={[{ label: "Note templates", to: SETTINGS_TAB }, { label: "New template" }]} />
      <PageHeader
        title="New note template"
        intro={
          <>
            A template built from questions asks its own questions, some required, some shown only when an earlier
            answer calls for them. A text template fills in the start of a note's text. To start from an existing
            template instead, use Copy beside it in the list.
          </>
        }
      />

      <div className="nmbm-card nmbm-card--dense mt-6 flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2">
          <legend className="nmbm-label">Kind of template</legend>
          <label className="ds-check flex items-start">
            <input type="radio" className="mt-1" checked={kind === "built"} onChange={() => setKind("built")} />
            <span>
              Built from questions
              <span className="block text-xs text-ds-muted">You lay out its questions on the next page, then publish it.</span>
            </span>
          </label>
          <label className="ds-check flex items-start">
            <input type="radio" className="mt-1" checked={kind === "text"} onChange={() => setKind("text")} />
            <span>
              Starting text
              <span className="block text-xs text-ds-muted">Offered on the note form as soon as it's added.</span>
            </span>
          </label>
        </fieldset>

        {kind === "built" && (
          <label className="ds-field">
            Start from
            <select value={startFrom} onChange={(e) => setStartFrom(e.target.value as NoteTemplateStart | "")} className="nmbm-control">
              <option value="">A blank page</option>
              {NOTE_TEMPLATE_STARTS.map((f) => (
                <option key={f} value={f}>
                  {NOTE_TEMPLATE_START_LABELS[f]}
                </option>
              ))}
            </select>
          </label>
        )}

        {error && (
          <p className="nmbm-alert nmbm-alert--alert" role="alert">
            {error}
          </p>
        )}

        <TemplateForm
          key={kind}
          built={kind === "built"}
          choices={{ services: config.lists.note_services.items.filter((s) => !s.retiredAt), roles: config.roles, tags: config.lists.client_tags.items }}
          busy={busy}
          submitLabel={kind === "built" ? "Add and lay out its questions" : "Add template"}
          onSubmit={add}
          onCancel={() => navigate(SETTINGS_TAB)}
        />
      </div>
    </div>
  );
}
