import {
  CLIENT_PROGRESS_OPTIONS,
  CLINICAL_NOTE_FORM_DEFS,
  DANGER_TO_OPTIONS,
  MENTAL_STATUS,
  MENTAL_STATUS_AREAS,
  SESSION_TYPE_OPTIONS,
  TREATMENT_RESPONSE_OPTIONS,
  clinicalHeaderLines,
  mentalStatusLines,
  type ClinicalNoteContent,
  type ClinicalNoteForm,
  type ClinicalSection,
  type MentalStatusArea,
} from "@nmbm/shared";
import { DateText } from "./dates.js";
import { Pill } from "./flags.js";

// SOAP, DAP and GIRP notes (clinical-notes.ts in @nmbm/shared): the form
// a clinician fills in, and the note read back in the form's order.

// What the form holds while it's being filled in. Every field is here, so
// switching between forms keeps what's typed: the opening page is the
// same in all three, and SOAP and DAP share Assessment and Plan.
export type ClinicalDraft = {
  sessionType: string;
  startTime: string;
  endTime: string;
  diagnosis: string;
  dangerTo: string[];
  progress: string;
  response: string[];
  changes: string;
  mentalStatus: Partial<Record<MentalStatusArea, string[]>>;
  sections: Record<string, string>;
};

export function emptyClinicalDraft(diagnosis = ""): ClinicalDraft {
  return { sessionType: "individual", startTime: "", endTime: "", diagnosis, dangerTo: [], progress: "", response: [], changes: "", mentalStatus: {}, sections: {} };
}

export function draftFromContent(c: ClinicalNoteContent): ClinicalDraft {
  return {
    sessionType: c.sessionType,
    startTime: c.startTime,
    endTime: c.endTime,
    diagnosis: c.diagnosis ?? "",
    dangerTo: [...c.dangerTo],
    progress: c.progress ?? "",
    response: [...(c.response ?? [])],
    changes: c.changes ?? "",
    mentalStatus: { ...(c.mentalStatus ?? {}) },
    sections: { ...c.sections },
  };
}

// What's sent: this form's sections only, and nothing left blank that the
// server would read as an answer.
export function clinicalPayload(form: ClinicalNoteForm, d: ClinicalDraft) {
  return {
    sessionType: d.sessionType,
    startTime: d.startTime,
    endTime: d.endTime,
    diagnosis: d.diagnosis.trim() || undefined,
    dangerTo: d.dangerTo,
    progress: d.progress || null,
    response: d.response,
    changes: d.changes.trim() || undefined,
    mentalStatus: d.mentalStatus,
    sections: Object.fromEntries(CLINICAL_NOTE_FORM_DEFS[form].sections.map((s) => [s.key, d.sections[s.key] ?? ""])),
  };
}

// The same checks the server makes, so the Save button can say what's
// missing before a round trip. The server's are the ones that count.
export function clinicalProblems(form: ClinicalNoteForm, d: ClinicalDraft) {
  const problems: string[] = [];
  if (!d.startTime || !d.endTime) problems.push("Give the session's start and end times");
  else if (d.endTime <= d.startTime) problems.push("The session has to end after it starts");
  if (d.dangerTo.length === 0) problems.push("Complete the risk assessment (tick None if there is no danger)");
  for (const s of CLINICAL_NOTE_FORM_DEFS[form].sections) {
    if (!d.sections[s.key]?.trim()) problems.push(`Write the ${s.label} section`);
  }
  return problems;
}

const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

function Checkboxes({
  legend,
  options,
  value,
  onChange,
}: {
  legend: string;
  options: readonly { value: string; label: string }[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="text-xs font-medium text-ds-secondary">{legend}</legend>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {options.map((o) => (
          <label key={o.value} className="flex items-center gap-1.5">
            <input type="checkbox" checked={value.includes(o.value)} onChange={() => onChange(toggle(value, o.value))} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function MentalStatusFields({ value, onChange }: { value: ClinicalDraft["mentalStatus"]; onChange: (next: ClinicalDraft["mentalStatus"]) => void }) {
  return (
    <fieldset className="ds-inset">
      <legend className="text-sm font-medium text-ds-ink">Mental status</legend>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        {MENTAL_STATUS_AREAS.map((area) => (
          <Checkboxes
            key={area}
            legend={MENTAL_STATUS[area].label}
            options={MENTAL_STATUS[area].options}
            value={value[area] ?? []}
            onChange={(next) => onChange({ ...value, [area]: next })}
          />
        ))}
      </div>
    </fieldset>
  );
}

// `children` sits between the section's help and its narrative: SOAP's
// mental status checkboxes are part of Objective.
function SectionField({
  section,
  value,
  onChange,
  children,
}: {
  section: ClinicalSection;
  value: string;
  onChange: (v: string) => void;
  children?: React.ReactNode;
}) {
  const id = `clinical-${section.key}`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-ds-ink">
        <span className="ds-num mr-1.5 text-ds-muted">{section.letter}</span>
        {section.label}
      </label>
      <p id={`${id}-help`} className="text-xs text-ds-muted">
        {section.help}
      </p>
      {children}
      {/* The clinician's example is a placeholder, never content: left in a
          note it would read as something the client said. */}
      <textarea
        id={id}
        aria-describedby={`${id}-help`}
        rows={3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={`e.g. ${section.example}`}
        className="nmbm-control nmbm-textarea w-full"
      />
    </div>
  );
}

// The form itself. The client's name and date of birth come from the
// record and the session date is the note's date of service, so neither
// is typed here.
export function ClinicalNoteFields({
  form,
  value,
  onChange,
  client,
}: {
  form: ClinicalNoteForm;
  value: ClinicalDraft;
  onChange: (next: ClinicalDraft) => void;
  client: { name: string; dateOfBirth: string | null };
}) {
  const def = CLINICAL_NOTE_FORM_DEFS[form];
  const set = <K extends keyof ClinicalDraft>(key: K, v: ClinicalDraft[K]) => onChange({ ...value, [key]: v });
  const mental = <MentalStatusFields value={value.mentalStatus} onChange={(v) => set("mentalStatus", v)} />;

  return (
    <div className="mt-3 flex flex-col gap-4">
      <fieldset className="ds-inset">
        <legend className="text-sm font-medium text-ds-ink">Client information</legend>
        <p className="mt-1 text-sm text-ds-secondary">
          {client.name}
          {client.dateOfBirth && (
            <>
              {" "}
              · born <DateText value={client.dateOfBirth} />
            </>
          )}
          <span className="text-ds-muted"> · the session date is the date of service above</span>
        </p>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          <label className="ds-field">
            Start time
            <input type="time" required value={value.startTime} onChange={(e) => set("startTime", e.target.value)} className="nmbm-control" />
          </label>
          <label className="ds-field">
            End time
            <input type="time" required value={value.endTime} onChange={(e) => set("endTime", e.target.value)} className="nmbm-control" />
          </label>
          <fieldset>
            <legend className="text-xs font-medium text-ds-secondary">Type of note</legend>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm">
              {SESSION_TYPE_OPTIONS.map((o) => (
                <label key={o.value} className="flex items-center gap-1.5">
                  <input type="radio" name="sessionType" checked={value.sessionType === o.value} onChange={() => set("sessionType", o.value)} />
                  {o.label}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="ds-field sm:col-span-3">
            Diagnosis
            <input maxLength={300} value={value.diagnosis} onChange={(e) => set("diagnosis", e.target.value)} className="nmbm-control" placeholder="e.g. F41.1 Generalized anxiety disorder" />
          </label>
        </div>
      </fieldset>

      <fieldset className="ds-inset">
        <legend className="text-sm font-medium text-ds-ink">Safety / risk assessment</legend>
        {/* None says somebody asked; it can't sit beside anything else. */}
        <Checkboxes
          legend="Danger to"
          options={DANGER_TO_OPTIONS}
          value={value.dangerTo}
          onChange={(next) => {
            const added = next.find((v) => !value.dangerTo.includes(v));
            set("dangerTo", added === "none" ? ["none"] : added ? next.filter((v) => v !== "none") : next);
          }}
        />
      </fieldset>

      <fieldset className="ds-inset">
        <legend className="text-sm font-medium text-ds-ink">Status / progress</legend>
        <div className="mt-1 grid gap-3 sm:grid-cols-2">
          <fieldset>
            <legend className="text-xs font-medium text-ds-secondary">Status</legend>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {CLIENT_PROGRESS_OPTIONS.map((o) => (
                <label key={o.value} className="flex items-center gap-1.5">
                  {/* A second click clears it: status is optional. */}
                  <input
                    type="radio"
                    name="progress"
                    checked={value.progress === o.value}
                    onChange={() => set("progress", o.value)}
                    onClick={() => value.progress === o.value && set("progress", "")}
                  />
                  {o.label}
                </label>
              ))}
            </div>
          </fieldset>
          <Checkboxes legend="Response to treatment" options={TREATMENT_RESPONSE_OPTIONS} value={value.response} onChange={(v) => set("response", v)} />
        </div>
        <label className="ds-field mt-3">
          Notable changes since last session
          <textarea
            rows={2}
            maxLength={4000}
            value={value.changes}
            onChange={(e) => set("changes", e.target.value)}
            placeholder="e.g. changes in living situation, relationships, employment, symptoms or medications"
            className="nmbm-control nmbm-textarea"
          />
        </label>
      </fieldset>

      {def.mentalStatusIn === "header" && mental}

      <fieldset className="flex flex-col gap-4">
        <legend className="ds-section-heading">{def.name}</legend>
        {def.sections.map((s) => (
          <SectionField key={s.key} section={s} value={value.sections[s.key] ?? ""} onChange={(v) => set("sections", { ...value.sections, [s.key]: v })}>
            {def.mentalStatusIn === s.key && mental}
          </SectionField>
        ))}
      </fieldset>
    </div>
  );
}

// Who wrote a note, as recorded when it was written (the author's
// "Clinical staff" permission). Notes from before that was recorded say
// nothing rather than guess.
export const staffKind = (authorClinical: boolean | null) =>
  authorClinical === null ? null : authorClinical ? "Clinical staff" : "Non-clinical staff";

// Anything ticked but None is what a reader has to see first.
export const riskFlagged = (c: ClinicalNoteContent) => c.dangerTo.some((d) => d !== "none");

function Lines({ lines }: { lines: { label: string; value: string }[] }) {
  return (
    <dl className="grid gap-x-3 gap-y-0.5 text-sm sm:grid-cols-[max-content_1fr]">
      {lines.map((l) => (
        <div key={l.label} className="contents">
          <dt className="text-ds-muted">{l.label}</dt>
          <dd className="whitespace-pre-wrap text-ds-ink">{l.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// A clinical note read back: the opening page, then each section under
// its name, in the form's order.
export function ClinicalNoteView({ form, content }: { form: ClinicalNoteForm; content: ClinicalNoteContent }) {
  const def = CLINICAL_NOTE_FORM_DEFS[form];
  const mental = mentalStatusLines(content);
  const mentalBlock = mental.length > 0 && (
    <div>
      <h4 className="text-xs font-medium uppercase tracking-wide text-ds-muted">Mental status</h4>
      <Lines lines={mental} />
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className={riskFlagged(content) ? "rounded border border-state-alert/40 p-2" : undefined}>
        <Lines lines={clinicalHeaderLines(content)} />
      </div>
      {def.mentalStatusIn === "header" && mentalBlock}
      {def.sections.map((s) => (
        <div key={s.key}>
          <h4 className="text-sm font-medium text-ds-ink">
            <span className="ds-num mr-1.5 text-ds-muted">{s.letter}</span>
            {s.label}
          </h4>
          {def.mentalStatusIn === s.key && <div className="mt-1">{mentalBlock}</div>}
          <p className="mt-1 whitespace-pre-wrap text-sm text-ds-ink">{content.sections[s.key]}</p>
        </div>
      ))}
    </div>
  );
}

// The line a clinical note shows in a list before it's opened.
export function ClinicalNoteSummary({ form, content }: { form: ClinicalNoteForm; content: ClinicalNoteContent }) {
  const lines = clinicalHeaderLines(content);
  const session = lines[0];
  const danger = lines.find((l) => l.label === "Danger to");
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 align-middle">
      <Pill tone="gold">{CLINICAL_NOTE_FORM_DEFS[form].label}</Pill>
      <span className="text-ds-ink">{session.value}</span>
      {danger && (
        <Pill tone={riskFlagged(content) ? "alert" : "muted"}>Danger to: {danger.value}</Pill>
      )}
    </span>
  );
}
