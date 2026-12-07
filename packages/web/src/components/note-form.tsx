import { useState, type ReactNode } from "react";
import type { ContactResult } from "@nmbm/shared";
import { todayInOrg } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import type { CarePlanGoal } from "../lib/types.js";
import { useConfigLists, useNoteTemplates, type NoteTemplate } from "../lib/config.js";
import {
  ClinicalNoteFields,
  clinicalPayload,
  clinicalProblems,
  emptyClinicalDraft,
  type ClinicalDraft,
} from "./clinical-note.js";

// Where a note being written starts from: the template, and the date,
// service and goal already picked. In the address of the new-note page, so
// a reload doesn't lose them.
export type NoteFormStart = { templateId?: string; serviceDate?: string; serviceId?: string; goalId?: string };

const START_PARAMS = { templateId: "template", serviceDate: "date", serviceId: "service", goalId: "goal" } as const;

export function newNoteHref(participantId: string, start: NoteFormStart) {
  const q = new URLSearchParams();
  for (const [key, param] of Object.entries(START_PARAMS)) {
    const value = start[key as keyof NoteFormStart];
    if (value) q.set(param, value);
  }
  return `/participants/${participantId}/notes/new?${q}`;
}

export function startFromSearch(params: URLSearchParams): NoteFormStart {
  const start: NoteFormStart = {};
  for (const [key, param] of Object.entries(START_PARAMS)) {
    const value = params.get(param);
    if (value) start[key as keyof NoteFormStart] = value;
  }
  return start;
}

export function NoteForm({
  participantId,
  episodeId,
  stayStarted,
  goals,
  client,
  lastDiagnosis,
  onSaved,
  initial = {},
  onClinicalChosen,
  heading = "Log a contact attempt",
  cancel = null,
}: {
  participantId: string;
  episodeId: string;
  stayStarted: string | null;
  goals: CarePlanGoal[];
  client: { name: string; dateOfBirth: string | null };
  lastDiagnosis: string;
  onSaved: (message: string, noteId: string) => void;
  // What was already chosen before the form opened on a page of its own.
  initial?: NoteFormStart;
  // On the record, a clinical form isn't written in this small box: a
  // SOAP, DAP or GIRP note runs to a dozen fields and several long
  // sections, and opened here it pushed the contact history a few
  // screens down. Choosing one hands over to the note's own page, with
  // what was already chosen.
  onClinicalChosen?: (start: NoteFormStart) => void;
  // None on a page of its own, whose heading says it already.
  heading?: string | null;
  cancel?: ReactNode;
}) {
  const [contactResult, setContactResult] = useState<ContactResult>("contacted");
  const [body, setBody] = useState("");
  const [serviceDate, setServiceDate] = useState(initial.serviceDate ?? todayInOrg());
  const [serviceId, setServiceId] = useState(initial.serviceId ?? "");
  const [goalId, setGoalId] = useState(initial.goalId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // NMBM's note services and templates (Settings). Neither shows until the
  // administrator has made some.
  const services = useConfigLists()?.note_services ?? [];
  const templates = useNoteTemplates() ?? [];
  const [templateId, setTemplateId] = useState(initial.templateId ?? "");
  // A template chosen over text already typed waits for a yes: a visit
  // note is hard to write twice.
  const [pending, setPending] = useState<NoteTemplate | null>(null);
  // A template with a clinical form (SOAP, DAP, GIRP) turns the note into
  // that form. What's typed into it is kept when switching between forms,
  // or back to a plain note and again.
  const form = templates.find((t) => t.id === templateId)?.form ?? null;
  const [clinical, setClinical] = useState<ClinicalDraft>(() => emptyClinicalDraft(lastDiagnosis));
  const textTemplates = templates.filter((t) => !t.form);
  const formTemplates = templates.filter((t) => t.form);

  function apply(t: NoteTemplate) {
    setBody(t.body);
    // A template's service is used only while it's still offered.
    if (t.serviceId && !t.serviceRetired && services.some((s) => s.id === t.serviceId)) setServiceId(t.serviceId);
    if (t.contactResult) setContactResult(t.contactResult);
    setPending(null);
  }

  function chooseTemplate(id: string) {
    const t = templates.find((x) => x.id === id);
    if (t?.form && onClinicalChosen) {
      const templateService = t.serviceId && !t.serviceRetired && services.some((s) => s.id === t.serviceId) ? t.serviceId : null;
      onClinicalChosen({ templateId: t.id, serviceDate, serviceId: templateService ?? serviceId, goalId });
      return;
    }
    setTemplateId(id);
    setPending(null);
    if (!t) return;
    if (t.form) {
      // A clinical note records a session that happened.
      setContactResult("contacted");
      if (t.serviceId && !t.serviceRetired && services.some((s) => s.id === t.serviceId)) setServiceId(t.serviceId);
      // The diagnosis from the last clinical note, until somebody types one.
      if (!clinical.diagnosis && lastDiagnosis) setClinical({ ...clinical, diagnosis: lastDiagnosis });
      return;
    }
    if (body.trim() && body !== t.body) setPending(t);
    else apply(t);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (form) {
      const problems = clinicalProblems(form, clinical);
      if (problems.length) {
        setError(problems.join(". "));
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      const result = await api<{ note: { id: string }; noContact: { count: number; attemptsUntilDisenrollment: number } }>(
        "/api/notes",
        {
          method: "POST",
          body: JSON.stringify({
            participantId,
            episodeId,
            contactResult,
            ...(form ? { clinical: clinicalPayload(form, clinical) } : { body }),
            templateId: templateId || null,
            serviceDate,
            serviceId: serviceId || null,
            goalId: goalId || null,
          }),
        },
      );
      setBody("");
      setServiceDate(todayInOrg());
      setServiceId("");
      setGoalId("");
      setTemplateId("");
      setClinical(emptyClinicalDraft(form ? clinical.diagnosis : lastDiagnosis));
      // Telling the worker where the ladder now stands is the whole
      // point of returning the count from the write.
      onSaved(
        contactResult === "no_contact"
          ? `Logged. ${result.noContact.count} consecutive missed attempts.`
          : form
          ? "Session note saved."
          : "Contact logged.",
        result.note.id,
      );
    } catch (err) {
      // Kept on screen with what was typed: a visit note is hard to
      // write twice.
      setError(err instanceof ApiError ? err.message : "Could not save the note");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className={heading ? "nmbm-card nmbm-card--dense mt-6" : "nmbm-card"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading ? <h2 className="ds-section-heading">{heading}</h2> : <span />}
        {templates.length > 0 && (
          <label className="flex items-center gap-2 text-sm text-ds-secondary">
            Template
            <select value={templateId} onChange={(e) => chooseTemplate(e.target.value)} className="nmbm-control">
              <option value="">None (plain note)</option>
              {textTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              {formTemplates.length > 0 && (
                <optgroup label="Clinical forms">
                  {formTemplates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
        )}
      </div>
      {pending && (
        <div className="nmbm-alert nmbm-alert--warn mt-3 flex-wrap items-center" role="alert">
          <p className="flex-1">Replace what you've written with the “{pending.name}” template?</p>
          <span className="flex gap-2">
            <button type="button" onClick={() => apply(pending)} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
              Replace
            </button>
            <button
              type="button"
              onClick={() => {
                setPending(null);
                setTemplateId("");
              }}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            >
              Keep mine
            </button>
          </span>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-4 text-sm">
        {/* A clinical form is a session that happened: no "Could not reach". */}
        {(form ? (["contacted"] as ContactResult[]) : (["contacted", "no_contact"] as ContactResult[])).map((value) => (
          <label key={value} className="flex items-center gap-2">
            <input
              type="radio"
              checked={contactResult === value}
              onChange={() => setContactResult(value)}
            />
            {value === "contacted" ? "Reached them" : "Could not reach"}
          </label>
        ))}
        <label className="ml-auto flex items-center gap-2 text-ds-secondary">
          Date of service
          <input
            type="date"
            required
            value={serviceDate}
            min={stayStarted ?? undefined}
            max={todayInOrg()}
            onChange={(e) => setServiceDate(e.target.value)}
            className="nmbm-control"
          />
        </label>
      </div>
      {services.length > 0 && (
        <label className="ds-field mt-3">
          Service
          {/* Required on the form once NMBM lists its services; the API takes
              a note without one, for notes written elsewhere. */}
          <select required value={serviceId} onChange={(e) => setServiceId(e.target.value)} className="nmbm-control">
            <option value="">Choose a service…</option>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {/* Optional, always: plenty of contacts aren't about any one goal. */}
      {goals.length > 0 && (
        <label className="ds-field mt-3">
          Care plan goal (optional)
          <GoalSelect goals={goals} value={goalId} onChange={setGoalId} />
        </label>
      )}
      {form ? (
        <ClinicalNoteFields form={form} value={clinical} onChange={setClinical} client={client} />
      ) : (
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          required
          rows={3}
          placeholder="What happened?"
          aria-label="What happened"
          className="nmbm-control nmbm-textarea mt-3 w-full"
        />
      )}
      {error && <p className="mt-1 text-sm text-state-alert">{error}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="submit" disabled={saving} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
          {saving ? "Saving…" : "Save"}
        </button>
        {cancel}
      </div>
    </form>
  );
}

// The open goals, by category then title, as "Category: goal". A note being
// revised keeps the goal it names even after that goal closes.
export function GoalSelect({
  goals,
  value,
  onChange,
  keep = null,
}: {
  goals: CarePlanGoal[];
  value: string;
  onChange: (id: string) => void;
  keep?: { id: string; title: string | null } | null;
}) {
  const sorted = [...goals].sort(
    (a, b) => (a.categoryName ?? "~").localeCompare(b.categoryName ?? "~") || a.title.localeCompare(b.title),
  );
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className="nmbm-control">
      <option value="">Not for a particular goal</option>
      {keep && !goals.some((g) => g.id === keep.id) && <option value={keep.id}>{keep.title}</option>}
      {sorted.map((g) => (
        <option key={g.id} value={g.id}>
          {g.categoryName ? `${g.categoryName}: ${g.title}` : g.title}
        </option>
      ))}
    </select>
  );
}

