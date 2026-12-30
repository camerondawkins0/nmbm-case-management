import { useEffect, useState } from "react";
import type { AnswerValue, Answers, ContactResult, NoteDraftContent } from "@nmbm/shared";
import {
  CLIENT_CONTACT_METHODS,
  contactDetailsProblems,
  coveringAuthorizations,
  CS_SERVICE_LABELS,
  isAnswered,
  noteAnswerProblems,
  noteTemplateDefaults,
  SERVICE_CONTACT_METHOD_LABELS,
  todayInOrg,
} from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { DateText } from "./dates.js";
import type { CarePlanGoal, HousingRecord, NoteDetail, NoteDraft } from "../lib/types.js";
import { useDraftAutosave } from "../lib/draft-autosave.js";
import { AutosaveStatus, NOTE_WORDS } from "./autosave-status.js";
import { groupServices, useConfigLists, useNoteTemplates, type NoteTemplate } from "../lib/config.js";
import {
  ClinicalNoteFields,
  clinicalPayload,
  clinicalProblems,
  draftFromContent,
  emptyClinicalDraft,
  type ClinicalDraft,
} from "./clinical-note.js";
import { contactForm, ContactIncludedFields, contactPayload, ContactWhenHowFields, type ContactForm } from "./contact-details.js";
import { PageLoading } from "./page-loading.js";
import { NoteTemplateFields, useTemplateVersion } from "./note-template-fields.js";

// Where a note being written starts from: the template, and the date,
// service and goal, when a link already knows them. In the address of the
// new-note page, so a reload doesn't lose them.
// `work`: "housing" for a note started from Log housing work, which offers the
// services that count as it and goes back to the Housing tab.
export type NoteFormStart = { templateId?: string; serviceDate?: string; serviceId?: string; goalId?: string; work?: string };

const START_PARAMS = { work: "work", templateId: "template", serviceDate: "date", serviceId: "service", goalId: "goal" } as const;

export function newNoteHref(participantId: string, start: NoteFormStart) {
  const q = new URLSearchParams();
  for (const [key, param] of Object.entries(START_PARAMS)) {
    const value = start[key as keyof NoteFormStart];
    if (value) q.set(param, value);
  }
  const query = q.toString();
  return `/participants/${participantId}/notes/new${query ? `?${query}` : ""}`;
}

export function startFromSearch(params: URLSearchParams): NoteFormStart {
  const start: NoteFormStart = {};
  for (const [key, param] of Object.entries(START_PARAMS)) {
    const value = params.get(param);
    if (value) start[key as keyof NoteFormStart] = value;
  }
  return start;
}

// The page a new note was started from, to go back to when it's put down
// unsaved. In the history entry rather than the address, which is a link
// people share. Saving still goes to the record, where the note now is.
export type NewNoteState = { back: string };

// Back to an unfinished new note.
export const draftHref = (participantId: string, draftId: string, work?: string) =>
  `/participants/${participantId}/notes/new?${new URLSearchParams({ ...(work ? { work } : {}), draft: draftId })}`;

// Writing a note, and its author changing one already submitted (`note`):
// one form, so everything that can be written can be changed.
//
// What's typed is saved as it's typed (lib/draft-autosave.ts), as a draft
// only its author sees, so a closed tab or the idle sign-out doesn't lose
// it. Saving the note is still the button's: a draft is on nobody's
// record, and counts toward nothing.
export function NoteForm({
  participantId,
  episodeId,
  stayStarted,
  goals,
  client,
  lastDiagnosis,
  onSaved,
  note = null,
  initial = {},
  heading = null,
  draftId,
  draft,
  onDraftSaved,
  onReload,
  onClose,
}: {
  participantId: string;
  episodeId: string;
  stayStarted: string | null;
  goals: CarePlanGoal[];
  client: { name: string; dateOfBirth: string | null };
  lastDiagnosis: string;
  onSaved: (message: string, noteId: string) => void;
  // The note being changed; null when writing a new one.
  note?: NoteDetail | null;
  // What was already chosen before the form opened on a page of its own.
  initial?: NoteFormStart;
  // None on the new-note page, whose own heading says it already.
  heading?: string | null;
  // A new note's draft, named by the page before anything is saved. A
  // changed note's goes by the note.
  draftId?: string;
  // What was autosaved before, to carry on from.
  draft: NoteDraft | null;
  // The first autosave: the page can now be reloaded without losing it.
  onDraftSaved?: () => void;
  // Read the draft again: another tab has gone past this one.
  onReload: () => void;
  // Leaving without saving the note, with whatever there is to say about it.
  onClose: (message?: string) => void;
}) {
  const kept = draft?.content ?? null;
  const [contactResult, setContactResult] = useState<ContactResult>(kept?.contactResult ?? note?.contactResult ?? "contacted");
  const [body, setBody] = useState(kept?.body ?? note?.body ?? "");
  const [serviceDate, setServiceDate] = useState(kept?.serviceDate ?? note?.serviceDate ?? initial.serviceDate ?? todayInOrg());
  const [pickedService, setServiceId] = useState(kept?.serviceId ?? note?.serviceId ?? initial.serviceId ?? "");
  // Housing work's own: how long it took, how it was done, and which
  // authorization it goes on when more than one covers the day.
  const [workMinutes, setWorkMinutes] = useState(kept?.workMinutes ?? note?.workMinutes?.toString() ?? "");
  const [workMethod, setWorkMethod] = useState<string>(
    kept?.workMethod ?? (note?.workMethod && note.workMethod !== "collateral" ? note.workMethod : ""),
  );
  const [pickedAuth, setPickedAuth] = useState(kept?.authorizationId ?? note?.housingAuthorizationId ?? "");
  const [goalId, setGoalId] = useState(() => {
    // A goal closed since the draft was saved isn't offered any more, and
    // the server would refuse a note that still named it.
    if (kept) return kept.goalId === (note?.goalId ?? "") || goals.some((g) => g.id === kept.goalId) ? kept.goalId : "";
    return note?.goalId ?? initial.goalId ?? "";
  });
  const [contact, setContact] = useState<ContactForm>(kept?.contact ?? contactForm(note?.contactDetails));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // NMBM's note services and templates (Settings). Services don't show until
  // the administrator has made some.
  const allServices = useConfigLists()?.note_services ?? [];
  const housingOnly = initial.work === "housing";
  const services = housingOnly
    ? allServices.filter((s) => s.housingServices || allServices.some((x) => x.parentId === s.id && x.housingServices))
    : allServices;
  const serviceGroups = groupServices(services);
  // With one service there to choose, it's chosen: usually Housing, leaving
  // only the subcategory to say.
  const serviceId = pickedService || (housingOnly && serviceGroups.length === 1 ? serviceGroups[0]!.service.id : "");
  // One choice is kept, the subcategory once there is one: its service is
  // read back through it, so the two boxes can't disagree.
  const serviceGroup = serviceGroups.find((g) => g.service.id === serviceId || g.subcategories.some((s) => s.id === serviceId)) ?? null;
  // The service the note being changed names, if it's since been retired:
  // it can stay, though nothing new can take it.
  const keptService = note?.serviceId && note.serviceId === serviceId && !serviceGroup ? note : null;
  const offered = useNoteTemplates(participantId);
  const templates = offered ?? [];
  const [templateId, setTemplateId] = useState(kept?.templateId ?? note?.templateId ?? initial.templateId ?? "");
  // A template chosen over text already typed waits for a yes: a visit
  // note is hard to write twice.
  const [pending, setPending] = useState<NoteTemplate | null>(null);
  // The template the note being changed was written from, as it was then:
  // its own version's questions, even once the template is retired, has
  // moved on, or isn't offered here. Notes from before every note had a
  // template stay as text, without one.
  const writtenOn = useTemplateVersion(note?.templateVersionId ?? null);
  const original: NoteTemplate | null = note && {
    id: note.templateId ?? "",
    name: note.templateName ?? "No template (as written)",
    body: note.body,
    serviceId: null,
    serviceName: null,
    serviceRetired: false,
    contactResult: null,
    form: note.clinicalForm,
    built: note.templateVersionId !== null,
    versionId: note.templateVersionId,
    items: writtenOn,
    description: null,
    goalRequired: templates.find((t) => t.id === note.templateId)?.goalRequired ?? false,
  };
  // A template with a clinical form (SOAP, DAP, GIRP) turns the note into
  // that form. What's typed into it is kept when switching between
  // templates and back.
  const onOriginal = original !== null && templateId === original.id;
  const chosen = onOriginal ? original : (templates.find((t) => t.id === templateId) ?? null);
  const form = chosen?.form ?? null;
  const [clinical, setClinical] = useState<ClinicalDraft>(() =>
    kept ? { ...emptyClinicalDraft(), ...kept.clinical } : note?.clinicalContent ? draftFromContent(note.clinicalContent) : emptyClinicalDraft(lastDiagnosis),
  );
  const textTemplates = templates.filter((t) => !t.form && t.id !== original?.id);
  const formTemplates = templates.filter((t) => t.form && t.id !== original?.id);
  // A built template's answers, by question. Kept across switching
  // templates (each question has its own id), and only the chosen
  // template's are sent.
  const builtItems = chosen?.built ? (chosen.items ?? []) : null;
  const [answers, setAnswers] = useState<Answers>(kept?.answers ?? note?.templateAnswers ?? {});
  const builtAnswers = builtItems
    ? Object.fromEntries(Object.entries(answers).filter(([id]) => builtItems.some((i) => i.stableId === id)))
    : {};
  const goalRequired = chosen?.goalRequired ?? false;
  // A note from an earlier stay keeps its goal: the ones offered are the
  // current stay's.
  const sameStay = !note || note.episodeId === note.participant.episodeId;
  const keptGoal = note?.goalId ? { id: note.goalId, title: note.goalTitle } : null;

  // Housing work (Settings says which services are). A note already saying
  // how long it took still does while it keeps its service, even once that
  // has stopped counting: the server's rule (housing/work-notes.ts).
  const housingWork = allServices.find((s) => s.id === serviceId)?.housingServices ?? null;
  const isWork = housingWork !== null || (note !== null && note.workMinutes !== null && note.serviceId === serviceId);
  const asksWork = isWork && contactResult !== "no_contact";
  // A note from before minutes were asked for isn't held up for them.
  const workRequired =
    !note || note.workMinutes !== null || note.serviceId !== serviceId || note.contactResult !== contactResult;
  // Housing work with the client says how in its own box, so the contact's
  // isn't asked beside it. An older note answering neither keeps its own.
  const asksHow = asksWork && contactResult === "contacted" && (workRequired || workMethod !== "");
  const housing = useHousing(participantId, asksWork);
  const covering =
    asksWork && housing && serviceDate && !note?.housingOffReason
      ? coveringAuthorizations(housing.authorizations, { episodeId, serviceDate, services: housingWork ?? [] })
      : [];
  const authorizationId = covering.some((a) => a.id === pickedAuth) ? pickedAuth : "";
  const outcomes: ContactResult[] = form ? ["contacted"] : isWork || housingOnly ? ["contacted", "on_behalf", "no_contact"] : ["contacted", "no_contact"];

  function chooseService(id: string) {
    setServiceId(id);
    // Only housing work is done on somebody's behalf.
    if (contactResult === "on_behalf" && !housingOnly && !allServices.find((s) => s.id === id)?.housingServices) setContactResult("contacted");
  }

  const draftUrl = note ? `/api/notes/${note.id}/draft` : `/api/note-drafts/${draftId}`;
  const content: NoteDraftContent = { templateId, contactResult, serviceDate, serviceId, goalId, body, clinical, answers, contact, workMinutes, workMethod, authorizationId: pickedAuth };
  const payload = note ? { content } : { participantId, content };
  const payloadJson = JSON.stringify(payload);
  const [onServer, setOnServer] = useState(draft !== null);
  const autosave = useDraftAutosave({
    saveUrl: draftUrl,
    // A new note is nowhere to be read until its first save.
    versionUrl: note || onServer ? draftUrl : null,
    payload,
    problem: null,
    reload: onReload,
  });
  // Opening the page, or picking a template, isn't writing: a draft starts
  // at the first thing typed or answered, or looking at a template and
  // leaving would list an empty note as unfinished. Changing a submitted
  // note, any change is one worth keeping.
  const defaults: Answers = Object.assign({}, ...templates.map((t) => noteTemplateDefaults(t.items ?? [])));
  const written =
    note !== null ||
    (body.trim() !== "" && !templates.some((t) => t.body === body)) ||
    contact.attendees.trim() !== "" ||
    Object.entries(answers).some(([id, v]) => isAnswered(v) && JSON.stringify(v) !== JSON.stringify(defaults[id])) ||
    JSON.stringify(clinical) !== JSON.stringify(emptyClinicalDraft(lastDiagnosis));
  const { reset } = autosave;
  useEffect(() => {
    // From here on, changes to this are saved.
    reset({ status: "draft", revision: draft?.revision ?? 0, savedAt: draft?.savedAt ?? null, savedByName: null }, payload);
    // Once, as the form opens: the page gives a reloaded draft a new form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!onServer && !written) reset({ status: "draft", revision: 0, savedAt: null, savedByName: null }, payload);
    // `payload` is new on every render; its JSON is what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payloadJson, onServer, written, reset]);
  const firstSaved = !onServer && autosave.state.kind === "saved" && autosave.state.savedAt !== null;
  useEffect(() => {
    if (!firstSaved) return;
    setOnServer(true);
    onDraftSaved?.();
  }, [firstSaved, onDraftSaved]);

  const [discarding, setDiscarding] = useState(false);
  const [leaving, setLeaving] = useState(false);

  async function finishLater() {
    setLeaving(true);
    try {
      await autosave.flush();
      onClose();
    } catch {
      // Not saved, and the line beside the button says why. Staying put is
      // the only way not to lose it.
      setLeaving(false);
    }
  }

  async function discardDraft() {
    setLeaving(true);
    setError(null);
    const held = await autosave.pause();
    try {
      if (held.revision > 0) {
        // A changed note's draft is found by the note; throwing it away
        // goes by its own id.
        const id = note ? (await api<NoteDraft>(draftUrl)).id : draftId;
        await api(`/api/note-drafts/${id}/discard`, { method: "POST" });
      }
      onClose(note ? "Your unsaved changes were discarded." : "Draft discarded.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not discard the draft");
      held.resume();
      setLeaving(false);
      setDiscarding(false);
    }
  }

  // The template a draft was started from can be retired, or kept to other
  // roles, before it's finished. Only once some templates have loaded: a
  // failed load isn't a retired template.
  const templateGone = kept !== null && templates.length > 0 && templateId !== "" && !chosen;

  function answer(id: string, value: AnswerValue | null) {
    setAnswers((a) => {
      const next = { ...a };
      if (value === null) delete next[id];
      else next[id] = value;
      return next;
    });
  }

  // A template's service is used only while it's still offered, and never
  // over the one a note being changed already has.
  function takeService(t: NoteTemplate) {
    if (note && serviceId) return;
    if (t.serviceId && !t.serviceRetired && services.some((s) => s.id === t.serviceId)) chooseService(t.serviceId);
  }

  function apply(t: NoteTemplate) {
    setBody(t.body);
    takeService(t);
    if (t.contactResult) setContactResult(t.contactResult);
    setPending(null);
  }

  function chooseTemplate(id: string) {
    setTemplateId(id);
    setPending(null);
    if (original && id === original.id) {
      // Back to the note as it was written.
      if (!original.form && !original.built) setBody(original.body);
      if (original.form) setContactResult("contacted");
      return;
    }
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    if (t.built) {
      // Its starting answers, under whatever was already given.
      setAnswers((a) => ({ ...noteTemplateDefaults(t.items ?? []), ...a }));
      takeService(t);
      if (t.contactResult) setContactResult(t.contactResult);
      return;
    }
    if (t.form) {
      // A clinical note records a session that happened.
      setContactResult("contacted");
      takeService(t);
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
    if (builtItems) {
      const { problems } = noteAnswerProblems(builtItems, builtAnswers, { contactResult });
      if (problems.length) {
        setError(problems.join(". "));
        return;
      }
    }
    const contactDetails = contactPayload(contact, { contactResult, session: form !== null, work: asksHow });
    const missing = contactDetailsProblems(contactDetails, { reached: contactResult === "contacted", hasSessionTime: form !== null, hasMethod: asksHow });
    if (missing.length) {
      setError(missing.join(". "));
      return;
    }
    setSaving(true);
    setError(null);
    // Nothing autosaves past this point, or a save landing after the note
    // would leave a draft of it behind.
    const held = await autosave.pause();
    // Sent as nothing where it isn't housing work, whatever was typed while
    // the service was: the boxes aren't on screen to say otherwise.
    const work = {
      workMinutes: asksWork && workMinutes ? Number(workMinutes) : null,
      workMethod: !asksWork ? null : contactResult === "on_behalf" ? "collateral" : workMethod || null,
      ...(covering.length > 1 && authorizationId ? { authorizationId } : {}),
    };
    const said = form ? { clinical: clinicalPayload(form, clinical) } : builtItems ? { answers: builtAnswers } : { body };
    if (note) {
      try {
        const saved = await api<SavedNote>(`/api/notes/${note.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            contactResult,
            contactDetails,
            ...said,
            ...work,
            // Named only when it changes: left out, a built note stays on
            // the version it was written on.
            ...(onOriginal ? {} : { templateId }),
            serviceDate,
            serviceId: serviceId || null,
            ...(sameStay ? { goalId: goalId || null } : {}),
          }),
        });
        onSaved(savedMessage(note, saved), note.id);
      } catch (err) {
        setError(saveError(err));
        setSaving(false);
        held.resume();
      }
      return;
    }
    try {
      const result = await api<{ note: { id: string }; noContact: { count: number; attemptsUntilDisenrollment: number }; housing: HousingLogged }>(
        "/api/notes",
        {
          method: "POST",
          body: JSON.stringify({
            participantId,
            episodeId,
            contactResult,
            contactDetails,
            ...said,
            ...work,
            draftId,
            templateId,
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
      setAnswers({});
      setContact(contactForm(null));
      setClinical(emptyClinicalDraft(form ? clinical.diagnosis : lastDiagnosis));
      // Telling the worker where the ladder now stands is the whole
      // point of returning the count from the write.
      onSaved(
        contactResult === "no_contact"
          ? `Logged. ${result.noContact.count} consecutive missed ${result.noContact.count === 1 ? "attempt" : "attempts"}.`
          : form
          ? `Session note saved.${loggedWords(result.housing)}`
          : contactResult === "on_behalf"
          ? `Work saved.${loggedWords(result.housing)}`
          : `Contact logged.${loggedWords(result.housing)}`,
        result.note.id,
      );
    } catch (err) {
      // Kept on screen with what was typed: a visit note is hard to
      // write twice.
      setError(saveError(err));
      held.resume();
    } finally {
      setSaving(false);
    }
  }

  if (!offered) return <PageLoading />;
  // Every note is written from a template, so with none offered there is
  // nothing to write one with: said, with who can put it right.
  if (!note && offered.length === 0) {
    return (
      <div className="nmbm-alert nmbm-alert--warn">
        <p>
          No note template is offered to you for this client, so a note can't be written yet. An administrator offers them in Settings, under
          Note templates. If you've written notes here before, reload the page first.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="nmbm-card nmbm-card--dense" aria-label={heading ?? undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading && <h2 className="ds-section-heading">{heading}</h2>}
        {(templates.length > 0 || original) && (
          <label className="ds-field">
            Template
            <select required={!original || !chosen} value={chosen ? templateId : ""} onChange={(e) => chooseTemplate(e.target.value)} className="nmbm-control">
              {(!original || !chosen) && <option value="">Choose a template…</option>}
              {original && <option value={original.id}>{original.name}</option>}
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
      {chosen?.description && <p className="mt-1 text-sm text-ds-muted">{chosen.description}</p>}
      {templateGone && (
        <p className="nmbm-alert nmbm-alert--warn mt-3 text-sm" role="note">
          The template you started this from isn't offered to you for this client any more. Choose another to finish it: text you typed is kept,
          but answers to the old template's own questions don't carry over.
        </p>
      )}
      {pending && (
        <div className="nmbm-alert nmbm-alert--warn mt-3 flex-wrap items-center" role="alert">
          <p className="flex-1">Replace what you've written with the “{pending.name}” template?</p>
          <span className="flex gap-2">
            <button type="button" onClick={() => apply(pending)} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
              Replace
            </button>
            <button
              type="button"
              onClick={() => setPending(null)}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            >
              Keep mine
            </button>
          </span>
        </div>
      )}
      {original && !onOriginal && !pending && (
        <p className="mt-1 text-sm text-ds-muted">What the note says now is kept with it, under Earlier versions.</p>
      )}
      <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-3">
        {/* A clinical form is a session that happened: no "Could not reach". */}
        <div className={`flex flex-wrap gap-x-6 gap-y-3 ${outcomes.length > 2 ? "w-full" : ""}`}>
          {outcomes.map((value) => (
            <label key={value} className="ds-check">
              <input
                type="radio"
                checked={contactResult === value}
                onChange={() => setContactResult(value)}
              />
              {OUTCOME_WORDS[value]}
            </label>
          ))}
        </div>
        <label className="ds-field">
          Date of service
          <input
            type="date"
            required
            value={serviceDate}
            max={todayInOrg()}
            onChange={(e) => setServiceDate(e.target.value)}
            className="nmbm-control"
          />
        </label>
        <ContactWhenHowFields value={contact} onChange={setContact} session={form !== null} work={asksHow} />
      </div>
      {note && form && (
        <p className="mt-1 text-sm text-ds-muted">
          This form is for a session that happened. If you didn't reach them, choose another template.
        </p>
      )}
      {/* Any earlier day is allowed, before the stay too: clients came over
          part way through their work. Said, not refused, because a slip of
          the year is the likelier reason for a date that far back. */}
      {stayStarted && serviceDate && serviceDate < stayStarted && (
        <p className="text-right text-sm text-ds-muted">
          That's before this stay began (<DateText value={stayStarted} />).
        </p>
      )}
      {services.length > 0 && (
        <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <label className="ds-field">
            Service
            {/* Required on the form once NMBM lists its services; the API takes
                a note without one, for notes written elsewhere. A note being
                changed isn't asked for what it never had: one from before
                services, or before their subcategories, can have its outcome
                put right without them. */}
            <select
              required={!note || note.serviceId !== null}
              value={serviceGroup?.service.id ?? keptService?.serviceId ?? ""}
              onChange={(e) => chooseService(e.target.value)}
              className="nmbm-control"
            >
              <option value="">Choose a service…</option>
              {keptService && <option value={keptService.serviceId!}>{keptService.serviceName} (retired)</option>}
              {serviceGroups.map(({ service }) => (
                <option key={service.id} value={service.id}>
                  {service.label}
                </option>
              ))}
            </select>
          </label>
          {/* Only for a service that has them, and required then: a note left
              at the service would be missing from the breakdown. */}
          {serviceGroup && serviceGroup.subcategories.length > 0 && (
            <label className="ds-field">
              Subcategory
              <select
                required={note?.serviceId !== serviceId}
                value={serviceId === serviceGroup.service.id ? "" : serviceId}
                onChange={(e) => chooseService(e.target.value || serviceGroup.service.id)}
                className="nmbm-control"
              >
                <option value="">Choose a subcategory…</option>
                {serviceGroup.subcategories.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {asksWork && (
        <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <label className="ds-field">
            Minutes{!workRequired && " (optional)"}
            <input
              type="number"
              min={1}
              max={720}
              required={workRequired || workMethod !== ""}
              value={workMinutes}
              onChange={(e) => setWorkMinutes(e.target.value)}
              className="nmbm-control"
            />
          </label>
          {contactResult === "contacted" && (
            <label className="ds-field">
              How{!workRequired && " (optional)"}
              <select
                required={workRequired || workMinutes !== ""}
                value={workMethod}
                onChange={(e) => setWorkMethod(e.target.value)}
                className="nmbm-control"
              >
                <option value="">Choose how…</option>
                {CLIENT_CONTACT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {SERVICE_CONTACT_METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {covering.length > 1 && (
            <label className="ds-field sm:col-span-2">
              Authorization
              <select required value={authorizationId} onChange={(e) => setPickedAuth(e.target.value)} className="nmbm-control">
                <option value="">More than one covers this date. Choose one…</option>
                {covering.map((a) => (
                  <option key={a.id} value={a.id}>
                    {CS_SERVICE_LABELS[a.service]} · {a.authorizationNumber}
                  </option>
                ))}
              </select>
            </label>
          )}
          {housing && housingWork && covering.length < 2 && (
            <p className="text-sm text-ds-muted sm:col-span-2">
              {note?.housingOffReason
                ? "This note was taken off the housing log. It can be put back on the Housing tab."
                : covering.length === 1
                  ? `Goes on the housing log under ${CS_SERVICE_LABELS[covering[0]!.service]} ${covering[0]!.authorizationNumber ?? ""}.`
                  : "No approved authorization covers this date yet. The note waits on the Housing tab, and goes on the log when one is approved."}
            </p>
          )}
        </div>
      )}
      {/* Optional, unless the template asks for one: plenty of contacts
          aren't about any one goal. */}
      {sameStay && (goals.length > 0 || keptGoal) && (
        <label className="ds-field mt-3">
          {goalRequired ? "Care plan goal" : "Care plan goal (optional)"}
          <GoalSelect goals={goals} value={goalId} onChange={setGoalId} required={goalRequired} keep={keptGoal} />
        </label>
      )}
      {goalRequired && goals.length === 0 && !keptGoal && (
        <p className="nmbm-alert nmbm-alert--warn mt-3 text-sm">
          The “{chosen!.name}” template names a care plan goal, and this client's plan has no open goals. Add a goal to the plan first, or
          choose another template.
        </p>
      )}
      {!chosen ? (
        <p className="mt-3 text-sm text-ds-muted">Choose a template to write the note.</p>
      ) : form ? (
        <ClinicalNoteFields form={form} value={clinical} onChange={setClinical} client={client} />
      ) : chosen.built && !chosen.items ? (
        <PageLoading />
      ) : builtItems ? (
        <NoteTemplateFields items={builtItems} answers={builtAnswers} onAnswer={answer} contactResult={contactResult} />
      ) : (
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          required
          rows={note ? 8 : 3}
          placeholder="What happened?"
          aria-label="What happened"
          className="nmbm-control nmbm-textarea mt-3 w-full"
        />
      )}
      {chosen && contactResult === "contacted" && <ContactIncludedFields value={contact} onChange={setContact} />}
      {error && <p className="mt-1 text-sm text-state-alert">{error}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="submit" disabled={saving || (chosen?.built && !chosen.items)} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
          {saving ? "Saving…" : !note ? "Save note" : note.status === "needs_revision" ? "Resubmit for review" : "Save changes"}
        </button>
        {onServer ? (
          <>
            <button type="button" disabled={saving || leaving} onClick={() => void finishLater()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Finish later
            </button>
            <button type="button" disabled={saving || leaving} onClick={() => setDiscarding(true)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Discard draft
            </button>
          </>
        ) : (
          <button type="button" disabled={saving || leaving} onClick={() => void finishLater()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
            Cancel
          </button>
        )}
      </div>
      {discarding && (
        <div className="nmbm-alert nmbm-alert--warn mt-3 flex-wrap items-center" role="alert">
          <p className="flex-1">
            {note ? "Discard these changes? The note stays as it was." : "Discard this draft? You won't be able to get it back."}
          </p>
          <span className="flex gap-2">
            <button type="button" disabled={leaving} onClick={() => void discardDraft()} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
              Discard
            </button>
            <button type="button" disabled={leaving} onClick={() => setDiscarding(false)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
              Keep writing
            </button>
          </span>
        </div>
      )}
      <div className="mt-2">
        <AutosaveStatus autosave={autosave} words={NOTE_WORDS} />
      </div>
    </form>
  );
}

const OUTCOME_WORDS: Record<ContactResult, string> = {
  contacted: "Reached them",
  on_behalf: "On their behalf (landlord, agency)",
  no_contact: "Could not reach",
};

function saveError(err: unknown) {
  if (!(err instanceof ApiError)) return "Could not save the note";
  // The usual advice, to copy it all first, isn't needed here.
  if (err.status === 401) return "Your session has ended. Sign in again in a new tab, then come back here and save the note.";
  return err.message;
}

type HousingLogged = { state: "logged" | "waiting" | null; authorizationNumber: string | null; overAuthorized: boolean };
type SavedNote = { status: NoteDetail["status"]; changed: boolean; billingVoided: boolean; housing: HousingLogged | null };

// Where housing work went.
function loggedWords(housing: HousingLogged | null | undefined) {
  if (housing?.state === "waiting") return " It's waiting on the Housing tab until an authorization covers its date.";
  if (housing?.state !== "logged") return "";
  return ` It's on the housing log${housing.authorizationNumber ? ` under ${housing.authorizationNumber}` : ""}.${
    housing.overAuthorized ? " That's more work than was authorized, so ask the plan for more before it's billed." : ""
  }`;
}

// The client's authorizations, asked for once the note is housing work.
function useHousing(participantId: string, wanted: boolean) {
  const [housing, setHousing] = useState<HousingRecord | null>(null);
  useEffect(() => {
    if (!wanted || housing) return;
    // Without it the form just can't say where the work goes; the server does.
    api<HousingRecord>(`/api/participants/${participantId}/housing`).then(setHousing, () => undefined);
  }, [participantId, wanted, housing]);
  return housing;
}

// What saving a change did, for the note's page to say.
function savedMessage(note: NoteDetail, saved: SavedNote) {
  const billing =
    (saved.billingVoided ? " Its billing was voided, because after this change it no longer bills as it did." : "") +
    // Said when it moved, not on every correction of a typo.
    ((saved.housing?.state === "logged") !== (note.housingAuthorizationId !== null) ? loggedWords(saved.housing) : "");
  if (note.status === "needs_revision") return `Note revised and sent back for review.${billing}`;
  if (!saved.changed) return "Nothing was changed.";
  if (note.status === "approved" && saved.status === "pending_review") return `Changes saved. The note is back in review.${billing}`;
  return `Changes saved.${billing}`;
}

// The open goals, by category then title, as "Category: goal". A note being
// revised keeps the goal it names even after that goal closes.
export function GoalSelect({
  goals,
  value,
  onChange,
  keep = null,
  required = false,
}: {
  goals: CarePlanGoal[];
  value: string;
  onChange: (id: string) => void;
  keep?: { id: string; title: string | null } | null;
  required?: boolean;
}) {
  const sorted = [...goals].sort(
    (a, b) => (a.categoryName ?? "~").localeCompare(b.categoryName ?? "~") || a.title.localeCompare(b.title),
  );
  return (
    <select value={value} required={required} onChange={(e) => onChange(e.target.value)} className="nmbm-control">
      <option value="">{required ? "Choose a goal…" : "Not for a particular goal"}</option>
      {keep && !goals.some((g) => g.id === keep.id) && <option value={keep.id}>{keep.title}</option>}
      {sorted.map((g) => (
        <option key={g.id} value={g.id}>
          {g.categoryName ? `${g.categoryName}: ${g.title}` : g.title}
        </option>
      ))}
    </select>
  );
}

