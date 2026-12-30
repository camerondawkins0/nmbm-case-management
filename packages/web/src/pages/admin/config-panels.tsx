import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  CLINICAL_NOTE_FORMS,
  CLINICAL_NOTE_FORM_DEFS,
  type ClinicalNoteForm,
  CONSENT_TYPE_LABELS,
  CONSENT_TYPES,
  CS_SERVICE_LABELS,
  type CsService,
  HOUSING_ACTIVITIES,
  type HousingActivity,
  NOTE_HOUSING_SERVICES,
  CS_UNIT_LABELS,
  DEPOSIT_PURPOSE_LABELS,
  EXIT_OUTCOME_COUNT_LABELS,
  EXIT_OUTCOME_COUNTS,
  type ExitOutcomeCount,
  FOLLOW_UP_OUTCOME_LABELS,
  HOUSING_ACTIVITY_LABELS,
  HOUSING_SITUATION_LABELS,
  PAYER_LABELS,
  SERVICE_CONTACT_METHOD_LABELS,
  SUBSIDY_LABELS,
  type ConfigListKey,
  type ConsentType,
  type ContactResult,
  listHasSubcategories,
  subcategoryName,
} from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { forgetConfig, serviceChoices } from "../../lib/config.js";
import { CLOSURE_REASON_LABELS, REFERRAL_SOURCE_LABELS, sectionTitle } from "../../lib/labels.js";

// The administrator's view of a list (GET /api/admin/config).
export type AdminItem = {
  id: string;
  // Note services only: the service this is a subcategory of.
  parentId: string | null;
  label: string;
  description: string | null;
  consentType: ConsentType | null;
  exitCounts: ExitOutcomeCount[] | null;
  housingServices: CsService[] | null;
  housingActivity: HousingActivity | null;
  retiredAt: string | null;
  notesUsing: number;
  templatesUsing: number;
  staysUsing: number;
  goalsUsing: number;
  clientsUsing: number;
};
export type AdminList = { label: string; item: string; description: string; usedOn: string; items: AdminItem[] };
export type AdminTemplate = {
  id: string;
  name: string;
  body: string;
  serviceId: string | null;
  serviceName: string | null;
  serviceRetired: boolean;
  contactResult: ContactResult | null;
  form: ClinicalNoteForm | null;
  built: boolean;
  description: string | null;
  roleIds: string[];
  tagIds: string[];
  clinicalStaffOnly: boolean;
  goalRequired: boolean;
  // A built template: the version notes use now, and a draft waiting.
  currentVersionNumber: number | null;
  draftVersionId: string | null;
  notesUsing: number;
  retiredAt: string | null;
};
export type AdminRole = { id: string; label: string; active: boolean };
// A role that writes notes but has no template for some of them: none at
// all, or none that can record a missed contact.
export type TemplateGap = { roleId: string; role: string; missing: "any" | "missed_contact" };
export type AdminConfig = { lists: Record<ConfigListKey, AdminList>; templates: AdminTemplate[]; roles: AdminRole[]; templateGaps: TemplateGap[] };

// Every change: send it, tell the forms their copy is stale, reload this
// page's view, and say what happened, or why not, beside the list.
function useChange(onChanged: () => Promise<void>, notice: string | null = null) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "alert"; text: string } | null>(notice ? { tone: "ok", text: notice } : null);
  // `then` gets what the server answered, for a change that goes on to
  // another page (a new built template opens its builder).
  async function change(path: string, method: string, body: unknown, done: string, then?: (result: unknown) => void) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      forgetConfig();
      await onChanged();
      setMessage({ tone: "ok", text: done });
      then?.(result);
      return true;
    } catch (e) {
      setMessage({ tone: "alert", text: e instanceof ApiError ? e.message : "That didn't go through. Nothing was changed." });
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, message, change };
}

function Message({ message }: { message: { tone: "ok" | "alert"; text: string } | null }) {
  if (!message) return null;
  return (
    <p className={`nmbm-alert nmbm-alert--${message.tone} mt-3`} role={message.tone === "ok" ? "status" : "alert"}>
      {message.text}
    </p>
  );
}

function moved<T>(list: T[], from: number, to: number) {
  const next = [...list];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x);
  return next;
}

// One of NMBM's lists: in order, each item renamed, moved or retired in
// place, a new one added at the bottom, and the retired ones kept below
// to bring back. Nothing is deleted: a retired item still names what it
// named on the records that used it. A note service's subcategories are
// kept under it, the same way.
export function ListEditor({ listKey, list, onChanged }: { listKey: ConfigListKey; list: AdminList; onChanged: () => Promise<void> }) {
  const { busy, message, change } = useChange(onChanged);
  const nested = listHasSubcategories(listKey);
  const active = list.items.filter((i) => !i.retiredAt && !i.parentId);
  const subcategories = (item: AdminItem) => list.items.filter((i) => i.parentId === item.id && !i.retiredAt);
  const parentOf = (item: AdminItem) => list.items.find((i) => i.id === item.parentId) ?? null;
  const fullName = (item: AdminItem) => (item.parentId ? subcategoryName(parentOf(item)?.label ?? "", item.label) : item.label);
  // A retired service brings its subcategories back with it, so they
  // aren't listed to bring back on their own.
  const retired = list.items.filter((i) => i.retiredAt && !parentOf(i)?.retiredAt);
  const [editing, setEditing] = useState<string | null>(null);
  const [addingTo, setAddingTo] = useState<string | null>(null);
  // Which services show their subcategories. None to start with: a page
  // of every subcategory is a long one to find a service in.
  const [opened, setOpened] = useState<string[]>([]);
  const show = (id: string) => setOpened((now) => (now.includes(id) ? now : [...now, id]));
  const withSubcategories = active.filter((i) => subcategories(i).length > 0);
  const allOpen = withSubcategories.every((i) => opened.includes(i.id));
  const [retiring, setRetiring] = useState<string | null>(null);
  const isForms = listKey === "consent_forms";
  const isOutcomes = listKey === "housing_exit_outcomes";
  const isHousing = listKey.startsWith("housing_");
  const noun = list.item;
  const countsWords = (c: ExitOutcomeCount[] | null) =>
    c && c.length > 0 ? `counts as ${c.map((x) => EXIT_OUTCOME_COUNT_LABELS[x].toLowerCase()).join(", ")}` : "counts toward nothing";
  const usedOn = (item: AdminItem) =>
    [
      item.notesUsing > 0 && `on ${item.notesUsing} note${item.notesUsing === 1 ? "" : "s"}`,
      item.staysUsing > 0 && `on ${item.staysUsing} placement${item.staysUsing === 1 ? "" : "s"}`,
      item.goalsUsing > 0 && `on ${item.goalsUsing} goal${item.goalsUsing === 1 ? "" : "s"}`,
      item.clientsUsing > 0 && `on ${item.clientsUsing} client${item.clientsUsing === 1 ? "" : "s"}`,
    ].filter(Boolean);

  const reorder = (group: AdminItem[], from: number, to: number) =>
    change(
      `/api/admin/config/lists/${listKey}/order`,
      "PUT",
      { ids: moved(group, from, to).map((i) => i.id), ...(nested ? { parentId: group[from].parentId } : {}) },
      `Moved "${group[from].label}".`,
    );

  // An item's name, and what there is to say about it.
  const words = (item: AdminItem) => {
    const n = subcategories(item).length;
    const about = [
      n > 0 && `${n} subcategor${n === 1 ? "y" : "ies"}`,
      item.consentType && CONSENT_TYPE_LABELS[item.consentType],
      isOutcomes && countsWords(item.exitCounts),
      item.housingServices &&
        item.housingActivity &&
        `counts as housing work: ${item.housingServices.map((s) => CS_SERVICE_LABELS[s]).join(" or ")}, ${HOUSING_ACTIVITY_LABELS[item.housingActivity].toLowerCase()}`,
      item.description,
      ...usedOn(item),
    ].filter(Boolean);
    return (
      <>
        <span className="block text-sm font-medium text-ds-ink">{item.label}</span>
        {about.length > 0 && <span className="block text-xs text-ds-muted">{about.join(" · ")}</span>}
      </>
    );
  };

  // One item, with its subcategories under it when it's a service that
  // has some. `group` is the items it's ordered among.
  const row = (item: AdminItem, i: number, group: AdminItem[]) =>
    editing === item.id ? (
      <li key={item.id} className="p-3">
        <ItemForm
          isForms={isForms}
          isOutcomes={isOutcomes}
          noun={item.parentId ? "subcategory" : noun}
          initial={item}
          // One level deep: a service with subcategories stays where it is.
          parents={
            nested && !list.items.some((x) => x.parentId === item.id) ? active.filter((x) => x.id !== item.id && !x.housingServices) : undefined
          }
          // A service that's broken down is marked on its subcategories.
          isNoteService={nested && !list.items.some((x) => x.parentId === item.id)}
          busy={busy}
          submitLabel="Save"
          onCancel={() => setEditing(null)}
          onSubmit={async (v) => {
            if (await change(`/api/admin/config/items/${item.id}`, "PATCH", v, `Saved "${v.label}".`)) {
              setEditing(null);
              // Moved under a service: opened, so it isn't seen to vanish.
              if (v.parentId && v.parentId !== item.parentId) show(v.parentId);
            }
          }}
        />
        {under(item)}
      </li>
    ) : (
      <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <span className="ds-num w-6 text-right text-xs text-ds-muted">{i + 1}</span>
        {subcategories(item).length > 0 ? (
          <button
            type="button"
            aria-expanded={opened.includes(item.id)}
            onClick={() => setOpened(opened.includes(item.id) ? opened.filter((x) => x !== item.id) : [...opened, item.id])}
            className="flex min-w-40 flex-1 items-center gap-2 text-left"
          >
            <Chevron open={opened.includes(item.id)} />
            <span className="min-w-0">{words(item)}</span>
          </button>
        ) : (
          // Its name lines up with those that have the arrow.
          <span className={`min-w-40 flex-1 ${!item.parentId && withSubcategories.length > 0 ? "pl-6" : ""}`}>{words(item)}</span>
        )}
        <span className="flex flex-wrap gap-1">
          <button
            type="button"
            disabled={busy || i === 0}
            onClick={() => reorder(group, i, i - 1)}
            className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
            aria-label={`Move "${item.label}" up`}
          >
            ↑
          </button>
          <button
            type="button"
            disabled={busy || i === group.length - 1}
            onClick={() => reorder(group, i, i + 1)}
            className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
            aria-label={`Move "${item.label}" down`}
          >
            ↓
          </button>
          {nested && !item.parentId && (
            <button
              type="button"
              disabled={busy}
              aria-expanded={addingTo === item.id}
              onClick={() => {
                setAddingTo(addingTo === item.id ? null : item.id);
                // What's there already, beside the form for one more.
                show(item.id);
              }}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            >
              Add subcategory<span className="nmbm-sr"> under {item.label}</span>
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => setEditing(item.id)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            Edit<span className="nmbm-sr"> {item.label}</span>
          </button>
          <button type="button" disabled={busy} onClick={() => setRetiring(item.id)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            Retire<span className="nmbm-sr"> {item.label}</span>
          </button>
        </span>
        {retiring === item.id && (
          <div className="nmbm-alert nmbm-alert--warn mt-2 w-full flex-wrap items-center" role="alertdialog" aria-label={`Retire ${item.label}`}>
            <p className="flex-1">
              Retire “{item.label}”? It comes off the form{subcategories(item).length > 0 && ", and its subcategories with it"}.
              {item.notesUsing > 0 && ` The ${item.notesUsing} note${item.notesUsing === 1 ? "" : "s"} that name it keep it.`}
              {item.staysUsing > 0 && ` The ${item.staysUsing} placement${item.staysUsing === 1 ? "" : "s"} that name it keep it.`}
              {item.goalsUsing > 0 && ` The ${item.goalsUsing} goal${item.goalsUsing === 1 ? "" : "s"} tagged with it keep it.`}
              {item.clientsUsing > 0 &&
                ` The ${item.clientsUsing} client${item.clientsUsing === 1 ? "" : "s"} tagged with it keep it, and it can't be put on anyone new.`}
              {item.templatesUsing > 0 && ` ${item.templatesUsing} template${item.templatesUsing === 1 ? " uses" : "s use"} it and will leave the service for the worker to choose.`}
              {" "}You can bring it back later.
            </p>
            <span className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (await change(`/api/admin/config/items/${item.id}/retire`, "POST", undefined, `Retired "${item.label}".`)) setRetiring(null);
                }}
                className="nmbm-btn nmbm-btn--dark nmbm-btn--sm"
              >
                Yes, retire it
              </button>
              <button type="button" onClick={() => setRetiring(null)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                Keep it
              </button>
            </span>
          </div>
        )}
        {under(item)}
      </li>
    );

  // A service's subcategories, in their own order, and the form for one more.
  const under = (item: AdminItem) => {
    const subs = subcategories(item);
    const open = subs.length > 0 && opened.includes(item.id);
    if (item.parentId || (!open && addingTo !== item.id)) return null;
    return (
      <div className="mt-1 w-full pl-3 sm:pl-9">
        {open && (
          <ol className="ds-list" aria-label={`Subcategories of ${item.label}`}>
            {subs.map((sub, i) => row(sub, i, subs))}
          </ol>
        )}
        {addingTo === item.id && (
          <div className="ds-inset mt-2">
            {/* Stays open after each one: a service is usually broken down in one go. */}
            <ItemForm
              key={list.items.length}
              isForms={false}
              isNoteService
              noun="subcategory"
              busy={busy}
              submitLabel="Add subcategory"
              onCancel={() => setAddingTo(null)}
              onSubmit={(v) =>
                change(`/api/admin/config/lists/${listKey}/items`, "POST", { ...v, parentId: item.id }, `Added "${v.label}" under "${item.label}".`)
              }
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="nmbm-card nmbm-card--dense" aria-labelledby={`list-${listKey}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`list-${listKey}`} className="ds-section-heading">
          {sectionTitle(list.label)}
        </h2>
        {withSubcategories.length > 1 && (
          <button
            type="button"
            onClick={() => setOpened(allOpen ? [] : withSubcategories.map((i) => i.id))}
            className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
          >
            {allOpen ? "Close all" : "Open all"}
          </button>
        )}
      </div>
      <p className="mt-1 text-sm text-ds-muted">
        {list.description} Offered on: {list.usedOn}.
      </p>
      <Message message={message} />

      {active.length === 0 ? (
        <p className="mt-3 text-sm text-ds-muted">
          {isOutcomes
            ? "None yet. Until there are some, nobody's exit from a bed can be recorded."
            : isHousing
              ? "None yet. Until there are some, the placement form leaves this unset."
              : "None yet. Until there are some, the form asks for this as typed text."}
        </p>
      ) : (
        <ol className="ds-list mt-3">
          {active.map((item, i) => row(item, i, active))}
        </ol>
      )}

      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium text-ds-ink">Add {article(noun)} {noun}</summary>
        <div className="mt-2">
          <ItemForm
            isNoteService={nested}
            key={list.items.length}
            isForms={isForms}
            isOutcomes={isOutcomes}
            noun={noun}
            busy={busy}
            submitLabel={`Add ${noun}`}
            onSubmit={(v) => change(`/api/admin/config/lists/${listKey}/items`, "POST", v, `Added "${v.label}".`)}
          />
        </div>
      </details>

      {retired.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-ds-secondary">Retired ({retired.length})</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {retired.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2 text-sm text-ds-muted">
                <span>
                  {[fullName(item), ...usedOn(item)].join(" · ")}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => change(`/api/admin/config/items/${item.id}/restore`, "POST", undefined, `Brought back "${item.label}".`)}
                  className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
                >
                  Bring back<span className="nmbm-sr"> {item.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={`h-4 w-4 shrink-0 text-ds-muted transition-transform ${open ? "rotate-90" : ""}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

const article = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");

function ItemForm({
  isForms,
  isOutcomes = false,
  isNoteService = false,
  noun,
  initial,
  parents,
  busy,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  isForms: boolean;
  isOutcomes?: boolean;
  // Notes can name it, so it can count as housing work.
  isNoteService?: boolean;
  noun: string;
  initial?: AdminItem;
  // The services an existing one can go under, where that's possible.
  parents?: AdminItem[];
  busy: boolean;
  submitLabel: string;
  onSubmit: (v: {
    label: string;
    description: string | null;
    consentType?: ConsentType;
    exitCounts?: ExitOutcomeCount[];
    housingWork?: { services: CsService[]; activity: HousingActivity } | null;
    parentId?: string | null;
  }) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [consentType, setConsentType] = useState<ConsentType>(initial?.consentType ?? "release_of_information");
  const [exitCounts, setExitCounts] = useState<ExitOutcomeCount[]>(initial?.exitCounts ?? []);
  const [parentId, setParentId] = useState(initial?.parentId ?? "");
  // "" for not housing work; else the Community Supports, joined.
  const [housing, setHousing] = useState(initial?.housingServices?.join() ?? "");
  const [activity, setActivity] = useState<HousingActivity | "">(initial?.housingActivity ?? "");
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit({
          label: label.trim(),
          description: description.trim() || null,
          ...(isForms ? { consentType } : {}),
          ...(isOutcomes ? { exitCounts } : {}),
          ...(isNoteService
            ? { housingWork: housing && activity ? { services: housing.split(",") as CsService[], activity } : null }
            : {}),
          ...(parents ? { parentId: parentId || null } : {}),
        });
      }}
    >
      <label className="ds-field">
        Name
        <input required maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} className="nmbm-control" placeholder={`The ${noun}'s name`} />
      </label>
      {parents && parents.length > 0 && (
        <label className="ds-field">
          Goes under
          <select value={parentId} onChange={(e) => setParentId(e.target.value)} className="nmbm-control">
            <option value="">Nothing, it's a service of its own</option>
            {parents.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          {parentId !== (initial?.parentId ?? "") && (initial?.notesUsing ?? 0) > 0 && (
            <span className="text-xs text-ds-muted">
              The {initial!.notesUsing} note{initial!.notesUsing === 1 ? "" : "s"} that name it move with it in reports.
            </span>
          )}
        </label>
      )}
      {isForms && (
        <label className="ds-field">
          Kind of consent
          <select value={consentType} onChange={(e) => setConsentType(e.target.value as ConsentType)} className="nmbm-control">
            {CONSENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {CONSENT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
      )}
      {isOutcomes && (
        // What the outcome counts as is what the quarterly rates are summed
        // over, so it's asked here, every time, rather than left to a later edit.
        <fieldset className="ds-field sm:col-span-2">
          <legend>Counts as</legend>
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            {EXIT_OUTCOME_COUNTS.map((c) => (
              <label key={c} className="ds-check">
                <input
                  type="checkbox"
                  checked={exitCounts.includes(c)}
                  onChange={(e) => setExitCounts((now) => (e.target.checked ? [...now, c] : now.filter((x) => x !== c)))}
                />
                {EXIT_OUTCOME_COUNT_LABELS[c]}
              </label>
            ))}
          </span>
        </fieldset>
      )}
      {isNoteService && (
        <label className="ds-field">
          Counts as housing work
          <select value={housing} onChange={(e) => setHousing(e.target.value)} className="nmbm-control">
            <option value="">No</option>
            {NOTE_HOUSING_SERVICES.map((s) => (
              <option key={s} value={s}>
                Yes, {CS_SERVICE_LABELS[s]}
              </option>
            ))}
            <option value={NOTE_HOUSING_SERVICES.join()}>Yes, either of them</option>
          </select>
        </label>
      )}
      {isNoteService && housing && (
        <label className="ds-field">
          Logged as
          <select required value={activity} onChange={(e) => setActivity(e.target.value as HousingActivity)} className="nmbm-control">
            <option value="">Choose an activity…</option>
            {HOUSING_ACTIVITIES.map((a) => (
              <option key={a} value={a}>
                {HOUSING_ACTIVITY_LABELS[a]}
              </option>
            ))}
          </select>
        </label>
      )}
      {isNoteService && housing && (
        <p className="text-xs text-ds-muted sm:col-span-2">
          Notes for it ask how long the work took and how it was done, and go on the client's housing log under an approved authorization that
          covers their date. Until there is one, they wait on the Housing tab.
        </p>
      )}
      <label className="ds-field sm:col-span-2">
        Description (optional)
        <input maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} className="nmbm-control" />
      </label>
      <span className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={busy || !label.trim()} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            Cancel
          </button>
        )}
      </span>
    </form>
  );
}

// Note templates. Three kinds: a named starting text; one of the clinical
// forms (SOAP, DAP, GIRP), offered and stopped from the box at the top;
// and templates built from fields, laid out on a page of their own with
// versions. Any of them can be kept to some roles, to clinical staff, or
// to clients with some client tags, and can require a care plan goal.
export function TemplateEditor({
  templates,
  services,
  roles,
  tags,
  gaps,
  onChanged,
  notice = null,
}: {
  templates: AdminTemplate[];
  services: AdminItem[];
  roles: AdminRole[];
  tags: AdminItem[];
  gaps: TemplateGap[];
  onChanged: () => Promise<void>;
  // Said on arriving back from adding a template on its own page.
  notice?: string | null;
}) {
  const { busy, message, change } = useChange(onChanged, notice);
  const navigate = useNavigate();
  const active = templates.filter((t) => !t.retiredAt);
  const retired = templates.filter((t) => t.retiredAt);
  const [editing, setEditing] = useState<string | null>(null);
  const [copying, setCopying] = useState<{ id: string; name: string } | null>(null);
  const current = services.filter((s) => !s.retiredAt);
  const choices = { services: current, roles, tags };

  const reorder = (from: number, to: number) =>
    change("/api/admin/note-templates/order", "PUT", { ids: moved(active, from, to).map((t) => t.id) }, `Moved "${active[from].name}".`);

  const openBuilder = (body: unknown) => {
    const made = body as { id?: string } | null;
    if (made?.id) navigate(`/admin/note-templates/${made.id}`);
  };

  return (
    <section className="nmbm-card nmbm-card--dense" aria-labelledby="templates-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="templates-heading" className="ds-section-heading">
          Note Templates
        </h2>
        <Link to="/admin/note-templates/new" className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
          Add a template
        </Link>
      </div>
      <p className="mt-1 text-sm text-ds-muted">
        Every note is written from one of these. A text template fills in the note's text; a built template asks its own questions, some required, some
        shown only when an earlier answer calls for them. Either can fill in the service and outcome, and be offered only to some roles,
        clinical staff, or clients with a client tag.
      </p>
      <Message message={message} />
      {gaps.length > 0 && (
        <div className="nmbm-alert nmbm-alert--warn mt-3" role="note">
          <div>
            <p className="font-semibold">Some roles are missing a template they need.</p>
            <ul className="mt-1 list-disc pl-5">
              {gaps.map((g) => (
                <li key={g.roleId}>
                  {g.missing === "any"
                    ? `${g.role}: no template that covers every client, so there are notes they can't write.`
                    : `${g.role}: only clinical forms, so they can't log a missed contact.`}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <ClinicalForms templates={templates} busy={busy} change={change} />

      {active.length === 0 ? (
        <p className="mt-3 text-sm text-ds-muted">None yet. Notes can't be written until there is one.</p>
      ) : (
        <ol className="ds-list mt-3">
          {active.map((t, i) =>
            editing === t.id ? (
              <li key={t.id} className="p-3">
                <TemplateForm
                  initial={t}
                  choices={choices}
                  busy={busy}
                  submitLabel="Save"
                  onCancel={() => setEditing(null)}
                  onSubmit={async (v) => {
                    if (await change(`/api/admin/note-templates/${t.id}`, "PATCH", v, `Saved "${v.name}".`)) setEditing(null);
                  }}
                />
              </li>
            ) : (
              <li key={t.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2">
                <span className="ds-num w-6 pt-0.5 text-right text-xs text-ds-muted">{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ds-ink">
                    {t.name}
                    {t.built &&
                      (t.currentVersionNumber ? (
                        <span className="nmbm-pill nmbm-pill--ok">Built · v{t.currentVersionNumber}</span>
                      ) : (
                        <span className="nmbm-pill nmbm-pill--warn">Draft, not offered yet</span>
                      ))}
                    {t.built && t.currentVersionNumber && t.draftVersionId && <span className="nmbm-pill nmbm-pill--muted">Draft waiting</span>}
                  </span>
                  <span className="block text-xs text-ds-muted">
                    {[
                      t.serviceName && `${t.serviceName}${t.serviceRetired ? " (retired)" : ""}`,
                      t.contactResult && (t.contactResult === "contacted" ? "Reached" : "No contact"),
                    ]
                      .filter(Boolean)
                      .join(" · ") || "No service or outcome set"}
                  </span>
                  <span className="block text-xs text-ds-secondary">{availabilityWords(t, roles, tags)}</span>
                  {!t.built && (
                    <span className="mt-1 block truncate text-xs text-ds-secondary">
                      {t.form
                        ? `${CLINICAL_NOTE_FORM_DEFS[t.form].label} form: ${CLINICAL_NOTE_FORM_DEFS[t.form].sections.map((s) => s.label).join(", ")}`
                        : t.body}
                    </span>
                  )}
                  {copying?.id === t.id && (
                    <form
                      className="mt-2 flex flex-wrap items-end gap-2"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        await change(
                          `/api/admin/note-templates/${t.id}/duplicate`,
                          "POST",
                          { name: copying.name.trim() },
                          `Copied "${t.name}" as "${copying.name.trim()}". Change it, then publish it to offer it.`,
                          openBuilder,
                        );
                      }}
                    >
                      <label className="ds-field">
                        Name of the copy
                        <input
                          autoFocus
                          required
                          maxLength={80}
                          value={copying.name}
                          onChange={(e) => setCopying({ ...copying, name: e.target.value })}
                          className="nmbm-control"
                        />
                      </label>
                      <button disabled={busy || !copying.name.trim()} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
                        Make the copy
                      </button>
                      <button type="button" onClick={() => setCopying(null)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                        Cancel
                      </button>
                    </form>
                  )}
                </span>
                <span className="flex flex-wrap gap-1">
                  <button type="button" disabled={busy || i === 0} onClick={() => reorder(i, i - 1)} className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" aria-label={`Move "${t.name}" up`}>
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={busy || i === active.length - 1}
                    onClick={() => reorder(i, i + 1)}
                    className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
                    aria-label={`Move "${t.name}" down`}
                  >
                    ↓
                  </button>
                  {t.built && (
                    <Link to={`/admin/note-templates/${t.id}`} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
                      Fields<span className="nmbm-sr"> of {t.name}</span>
                    </Link>
                  )}
                  <button type="button" disabled={busy} onClick={() => setEditing(t.id)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                    Settings<span className="nmbm-sr"> of {t.name}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCopying({ id: t.id, name: `${t.name} (copy)`.slice(0, 80) })}
                    className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                    title="Make a built template from this one, to change"
                  >
                    Copy<span className="nmbm-sr"> {t.name}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => change(`/api/admin/note-templates/${t.id}/retire`, "POST", undefined, `Retired "${t.name}". Notes written from it are unchanged.`)}
                    className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                  >
                    Retire<span className="nmbm-sr"> {t.name}</span>
                  </button>
                </span>
              </li>
            ),
          )}
        </ol>
      )}

      {retired.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-ds-secondary">Retired ({retired.length})</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {retired.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-2 text-sm text-ds-muted">
                <span>{t.name}</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => change(`/api/admin/note-templates/${t.id}/restore`, "POST", undefined, `Brought back "${t.name}".`)}
                  className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm"
                >
                  Bring back<span className="nmbm-sr"> {t.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

// Who a template is offered to, in words.
function availabilityWords(t: AdminTemplate, roles: AdminRole[], tags: AdminItem[]) {
  const parts: string[] = [];
  if (t.clinicalStaffOnly) parts.push("Clinical staff only");
  if (t.roleIds.length) parts.push(`Roles: ${t.roleIds.map((id) => roles.find((r) => r.id === id)?.label ?? "a removed role").join(", ")}`);
  if (t.tagIds.length) parts.push(`Clients tagged ${t.tagIds.map((id) => tags.find((x) => x.id === id)?.label ?? "a removed tag").join(" or ")}`);
  if (t.goalRequired) parts.push("Names a care plan goal");
  return parts.length ? parts.join(" · ") : "Offered to everyone who writes notes, on every client";
}

// SOAP, DAP and GIRP, each offered on the note form or not. Offering one
// makes a template for it (or brings back the one retired); stopping it
// retires every template that opens it. Notes already written keep their
// form either way.
function ClinicalForms({
  templates,
  busy,
  change,
}: {
  templates: AdminTemplate[];
  busy: boolean;
  change: (url: string, method: string, body: unknown, success: string) => Promise<boolean>;
}) {
  async function stop(form: ClinicalNoteForm) {
    for (const t of templates.filter((x) => x.form === form && !x.retiredAt)) {
      if (!(await change(`/api/admin/note-templates/${t.id}/retire`, "POST", undefined, `Stopped offering the ${CLINICAL_NOTE_FORM_DEFS[form].label} form. Notes already written keep it.`))) return;
    }
  }
  return (
    <div className="ds-inset mt-3">
      <h3 className="ds-section-heading">Clinical Note Forms</h3>
      <p className="mt-0.5 text-xs text-ds-muted">
        Structured session notes from the clinicians' templates. Each opens with the client, session times, risk assessment, progress and mental
        status, then its own sections. Offered to clinical staff only, unless you change that in its Settings.
      </p>
      <ul className="mt-2 flex flex-col gap-2">
        {CLINICAL_NOTE_FORMS.map((form) => {
          const def = CLINICAL_NOTE_FORM_DEFS[form];
          const offered = templates.filter((t) => t.form === form && !t.retiredAt);
          const retired = templates.find((t) => t.form === form && t.retiredAt);
          return (
            <li key={form} className="ds-offer text-sm">
              <span className="font-medium text-ds-ink">{def.label}</span>
              <span className="min-w-0 flex-1 text-xs text-ds-secondary">{def.sections.map((s) => s.label).join(" · ")}</span>
              {offered.length > 0 ? (
                <>
                  <span className="nmbm-pill nmbm-pill--ok">Offered{offered.length > 1 ? ` (${offered.length} templates)` : ""}</span>
                  <button type="button" disabled={busy} onClick={() => void stop(form)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                    Stop offering<span className="nmbm-sr"> {def.label}</span>
                  </button>
                </>
              ) : (
                <>
                  <span className="nmbm-pill nmbm-pill--muted">Not offered</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      retired
                        ? change(`/api/admin/note-templates/${retired.id}/restore`, "POST", undefined, `Offering the ${def.label} form again as "${retired.name}".`)
                        : change("/api/admin/note-templates", "POST", { name: def.name, form, clinicalStaffOnly: true }, `Offering the ${def.label} form as "${def.name}", to clinical staff. Settings beside it can change who sees it.`)
                    }
                    className="nmbm-btn nmbm-btn--dark nmbm-btn--sm"
                  >
                    Offer<span className="nmbm-sr"> {def.label}</span>
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export type TemplateValues = {
  name: string;
  body?: string;
  description: string | null;
  serviceId: string | null;
  contactResult: ContactResult | null;
  roleIds: string[];
  tagIds: string[];
  clinicalStaffOnly: boolean;
  goalRequired: boolean;
};

export function TemplateForm({
  initial,
  built: builtNew = false,
  choices,
  busy,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: AdminTemplate;
  // A new built template: no text here, its questions are laid out next.
  built?: boolean;
  choices: { services: AdminItem[]; roles: AdminRole[]; tags: AdminItem[] };
  busy: boolean;
  submitLabel: string;
  onSubmit: (v: TemplateValues) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  // A template can keep a service that has since been retired; it is shown
  // as such, and choosing another replaces it.
  const [serviceId, setServiceId] = useState(initial?.serviceId ?? "");
  const [contactResult, setContactResult] = useState<ContactResult | "">(initial?.contactResult ?? "");
  const [roleIds, setRoleIds] = useState<string[]>(initial?.roleIds ?? []);
  const [tagIds, setTagIds] = useState<string[]>(initial?.tagIds ?? []);
  const [clinicalStaffOnly, setClinicalStaffOnly] = useState(initial?.clinicalStaffOnly ?? false);
  const [goalRequired, setGoalRequired] = useState(initial?.goalRequired ?? false);
  const keptRetired = initial?.serviceId && initial.serviceRetired ? initial : null;
  // A clinical form template: no text, and always a session that happened.
  const form = initial?.form ?? null;
  const built = initial?.built ?? builtNew;
  const hasText = !form && !built;
  // Roles and tags offered: current ones, and any retired one it already names.
  const roleChoices = choices.roles.filter((r) => r.active || roleIds.includes(r.id));
  const tagChoices = choices.tags.filter((t) => !t.retiredAt || tagIds.includes(t.id));
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));

  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit({
          name: name.trim(),
          ...(hasText ? { body: body.trim() } : {}),
          description: description.trim() || null,
          serviceId: serviceId || null,
          contactResult: contactResult || null,
          roleIds,
          tagIds,
          clinicalStaffOnly,
          goalRequired,
        });
      }}
    >
      <label className="ds-field sm:col-span-2">
        Name
        <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} className="nmbm-control" placeholder="e.g. Home visit" />
      </label>
      <label className="ds-field sm:col-span-2">
        Description (optional)
        <input
          maxLength={500}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="nmbm-control"
          placeholder="Shown under the template's name on the note form, e.g. For in-person visits at home or in the field"
        />
      </label>
      <label className="ds-field">
        Fills in the service
        <select value={serviceId} onChange={(e) => setServiceId(e.target.value)} className="nmbm-control">
          <option value="">No — the worker chooses</option>
          {keptRetired && <option value={keptRetired.serviceId!}>{keptRetired.serviceName} (retired)</option>}
          {serviceChoices(choices.services).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="ds-field">
        Fills in the outcome
        <select value={contactResult} onChange={(e) => setContactResult(e.target.value as ContactResult | "")} className="nmbm-control">
          <option value="">No — the worker chooses</option>
          <option value="contacted">Reached them</option>
          {!form && <option value="no_contact">Could not reach</option>}
        </select>
      </label>
      {form ? (
        <p className="text-xs text-ds-muted sm:col-span-2">
          Opens the {CLINICAL_NOTE_FORM_DEFS[form].label} form: {CLINICAL_NOTE_FORM_DEFS[form].sections.map((s) => s.label).join(", ")}.
        </p>
      ) : built ? (
        <p className="text-xs text-ds-muted sm:col-span-2">
          Its questions are laid out on its own page, with versions: {initial ? "use Fields beside it." : "you'll go there next."}
        </p>
      ) : (
        <label className="ds-field sm:col-span-2">
          Text
          <textarea
            required
            maxLength={4000}
            rows={5}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="nmbm-control"
            placeholder={"e.g.\nVisited at: \nDiscussed: \nNext step: "}
          />
        </label>
      )}

      <fieldset className="ds-inset flex flex-col gap-2 sm:col-span-2">
        <legend className="nmbm-label">Availability</legend>
        <p className="text-xs text-ds-muted">
          Leave everything unticked to offer it to everyone who writes notes, on every client. Ticking narrows it; the server refuses a note
          from it to anyone else.
        </p>
        <label className="ds-check flex">
          <input type="checkbox" checked={clinicalStaffOnly} onChange={(e) => setClinicalStaffOnly(e.target.checked)} />
          Clinical staff only (people with the Clinical staff permission)
        </label>
        {roleChoices.length > 0 && (
          <div>
            <p className="text-xs font-medium text-ds-secondary">Only these roles</p>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              {roleChoices.map((r) => (
                <label key={r.id} className="ds-check flex">
                  <input type="checkbox" checked={roleIds.includes(r.id)} onChange={(e) => setRoleIds(toggle(roleIds, r.id, e.target.checked))} />
                  {r.label}
                  {!r.active && " (retired)"}
                </label>
              ))}
            </div>
          </div>
        )}
        {tagChoices.length > 0 && (
          <div>
            <p className="text-xs font-medium text-ds-secondary">Only clients with one of these client tags today</p>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              {tagChoices.map((t) => (
                <label key={t.id} className="ds-check flex">
                  <input type="checkbox" checked={tagIds.includes(t.id)} onChange={(e) => setTagIds(toggle(tagIds, t.id, e.target.checked))} />
                  {t.label}
                  {t.retiredAt && " (retired)"}
                </label>
              ))}
            </div>
          </div>
        )}
        <label className="ds-check flex">
          <input type="checkbox" checked={goalRequired} onChange={(e) => setGoalRequired(e.target.checked)} />
          A note from it has to name the care plan goal it was for
        </label>
      </fieldset>

      <span className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={busy || !name.trim() || (hasText && !body.trim())} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            Cancel
          </button>
        )}
      </span>
    </form>
  );
}

// Lists the app's rules read. Shown so an administrator can see every
// choice the forms offer, and why these can't be changed from here.
const FIXED: { label: string; why: string; values: string[] }[] = [
  { label: "Payers", why: "Molina's disenrollment warning letter, and which plan a Community Supports authorization is with, are decided by the payer.", values: Object.values(PAYER_LABELS) },
  { label: "Closure reasons", why: "Closing for no contact needs the missed-contact count first; the others close straight away.", values: Object.values(CLOSURE_REASON_LABELS) },
  { label: "Kinds of consent", why: "A release of information is what lets a referral go out. NMBM's own forms are listed under Consent forms, each as one of these.", values: Object.values(CONSENT_TYPE_LABELS) },
  { label: "Referral sources", why: "Whether the referrer is owed word of what happened depends on where the referral came from.", values: Object.values(REFERRAL_SOURCE_LABELS) },
  { label: "Follow-up call outcomes", why: "An outcome decides whether a call settles its milestone or asks for the client to be readmitted.", values: Object.values(FOLLOW_UP_OUTCOME_LABELS) },
  { label: "Community Supports services", why: "DHCS defines the housing Community Supports; authorizations and billing follow them.", values: Object.values(CS_SERVICE_LABELS) },
  { label: "Units authorized", why: "How the plan counts an authorization: DHCS's units.", values: Object.values(CS_UNIT_LABELS) },
  { label: "Housing activities", why: "The housing work log is reported to the plan in these terms.", values: Object.values(HOUSING_ACTIVITY_LABELS) },
  { label: "Housing contact methods", why: "Reported with each piece of housing work.", values: Object.values(SERVICE_CONTACT_METHOD_LABELS) },
  { label: "Housing situations", why: "Reported to the plan; also what a move-in records.", values: Object.values(HOUSING_SITUATION_LABELS) },
  { label: "Deposit purposes", why: "What Housing Deposits may pay for, under DHCS's definition.", values: Object.values(DEPOSIT_PURPOSE_LABELS) },
  { label: "Subsidy types", why: "Reported with a tenancy.", values: Object.values(SUBSIDY_LABELS) },
];

export function FixedLists() {
  return (
    <section className="nmbm-card nmbm-card--dense" aria-labelledby="fixed-heading">
      <h2 id="fixed-heading" className="ds-section-heading">
        System Lists
      </h2>
      <p className="mt-1 text-sm text-ds-muted">
        These choices drive rules the system enforces or what it reports, so they are changed with the system rather than from here. Ask for a
        change through “Report an issue”.
      </p>
      <dl className="mt-3 grid gap-4 sm:grid-cols-2">
        {FIXED.map((f) => (
          <div key={f.label} className="ds-inset">
            <dt className="text-sm font-medium text-ds-ink">{f.label}</dt>
            <dd className="mt-1 text-xs text-ds-muted">{f.why}</dd>
            <dd className="mt-2 text-sm text-ds-secondary">{f.values.join(" · ")}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
