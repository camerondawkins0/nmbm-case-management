import {
  CONTACT_ACTIVITIES,
  CONTACT_ACTIVITY_LABELS,
  contactWhenAndHow,
  OUTREACH_METHOD_LABELS,
  OUTREACH_METHODS,
  type ContactActivity,
  type ContactResult,
  type NoteContactDetails,
  type OutreachMethod,
} from "@nmbm/shared";

// When and how a contact was made, and what it covered. A plan's audit asks
// each of these of somebody's record, and nobody writing a note would think
// to say them in it.

export type ContactForm = { time: string; method: string; activities: string[]; attendees: string };

export const contactForm = (d: NoteContactDetails | null | undefined): ContactForm => ({
  time: d?.time ?? "",
  method: d?.method ?? "",
  activities: d?.activities ?? [],
  attendees: d?.attendees ?? "",
});

/** As it's sent: only what the chosen form and outcome asked for. */
export function contactPayload(v: ContactForm, { contactResult, session, work }: { contactResult: ContactResult; session: boolean; work: boolean }): NoteContactDetails {
  const activities = contactResult === "contacted" ? CONTACT_ACTIVITIES.filter((a) => v.activities.includes(a)) : [];
  return {
    time: session ? null : v.time || null,
    method: (work ? null : v.method || null) as OutreachMethod | null,
    activities,
    attendees: activities.includes("case_conference") ? v.attendees.trim() || null : null,
  };
}

/** Beside the date of service. A clinical form asks for its session's own times, and housing work (`work`) for its own method. */
export function ContactWhenHowFields({
  value,
  onChange,
  session,
  work,
}: {
  value: ContactForm;
  onChange: (v: ContactForm) => void;
  session: boolean;
  work: boolean;
}) {
  return (
    <>
      {!session && (
        <label className="ds-field">
          Time (optional)
          <input type="time" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} className="nmbm-control" />
        </label>
      )}
      {!work && (
        <label className="ds-field">
          Method (optional)
          <select value={value.method} onChange={(e) => onChange({ ...value, method: e.target.value })} className="nmbm-control">
            <option value="">Not recorded</option>
            {OUTREACH_METHODS.map((m) => (
              <option key={m} value={m}>
                {OUTREACH_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

export function ContactIncludedFields({ value, onChange }: { value: ContactForm; onChange: (v: ContactForm) => void }) {
  const toggle = (a: ContactActivity) =>
    onChange({ ...value, activities: value.activities.includes(a) ? value.activities.filter((x) => x !== a) : [...value.activities, a] });
  return (
    <fieldset className="mt-3">
      <legend className="nmbm-label">This contact included (optional)</legend>
      <div className="mt-1.5 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        {CONTACT_ACTIVITIES.map((a) => (
          <label key={a} className="ds-check">
            <input type="checkbox" checked={value.activities.includes(a)} onChange={() => toggle(a)} />
            {CONTACT_ACTIVITY_LABELS[a]}
          </label>
        ))}
      </div>
      {value.activities.includes("case_conference") && (
        <label className="ds-field mt-3">
          Who was at the case conference
          <textarea
            rows={2}
            required
            maxLength={1000}
            value={value.attendees}
            onChange={(e) => onChange({ ...value, attendees: e.target.value })}
            placeholder="Each person's name and part, like: Dr. Lee, primary care"
            className="nmbm-control nmbm-textarea w-full"
          />
        </label>
      )}
    </fieldset>
  );
}

/** "2:30 PM, phone call · Medication review · With: …", or nothing. */
export function contactInWords(d: NoteContactDetails | null | undefined): string {
  if (!d) return "";
  return [contactWhenAndHow(d), ...d.activities.map((a) => CONTACT_ACTIVITY_LABELS[a]), d.attendees && `Attended by: ${d.attendees}`]
    .filter(Boolean)
    .join(" · ");
}
