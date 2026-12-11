import type { Db } from "@nmbm/db";
import { configListItems, noteTemplates } from "@nmbm/db";
import { and, asc, count, eq, isNull, max, sql } from "drizzle-orm";
import {
  CONFIG_LISTS,
  CONSENT_TYPE_LABELS,
  EXIT_OUTCOME_COUNT_LABELS,
  isConfigListKey,
  type ExitOutcomeCount,
  type ConfigItemCreate,
  type ConfigItemUpdate,
  type ConfigListKey,
  type NoteTemplateInput,
  type NoteTemplateUpdate,
  ICD10_PATTERN,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";

// The lists other pages offer, and note templates, kept by NMBM's
// administrator. Nothing is deleted: retiring takes an item off the forms
// and leaves it naming what it named on every record that used it.

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === "23505";

export function assertListKey(key: string): ConfigListKey {
  // An unknown list is a page that doesn't exist, not a bad request.
  if (!isConfigListKey(key)) throw notFound("No such list");
  return key;
}

const itemColumns = {
  id: configListItems.id,
  listKey: configListItems.listKey,
  label: configListItems.label,
  description: configListItems.description,
  consentType: configListItems.consentType,
  exitCounts: configListItems.exitCounts,
  sortOrder: configListItems.sortOrder,
  retiredAt: configListItems.retiredAt,
};

// What the forms offer: each list's active items, in the administrator's order.
export async function activeLists(db: Db) {
  const rows = await db
    .select(itemColumns)
    .from(configListItems)
    .where(isNull(configListItems.retiredAt))
    .orderBy(asc(configListItems.sortOrder), asc(configListItems.createdAt));
  const lists = Object.fromEntries(Object.keys(CONFIG_LISTS).map((k) => [k, [] as typeof rows])) as Record<ConfigListKey, typeof rows>;
  for (const row of rows) if (isConfigListKey(row.listKey)) lists[row.listKey].push(row);
  return lists;
}

// The administrator's view: every item, retired ones too, and for note
// services how many notes and templates use each, so retiring one is an
// informed choice.
export async function adminView(db: Db) {
  const items = await db
    .select({
      ...itemColumns,
      // Spelled out: inside a subquery Drizzle writes columns without their
      // table, and a bare "id" there is the note's, not the item's.
      notesUsing: sql<number>`(select count(*)::int from "notes" n where n.service_id = "config_list_items"."id")`,
      templatesUsing: sql<number>`(select count(*)::int from "note_templates" t where t.service_id = "config_list_items"."id" and t.retired_at is null)`,
      // Interim housing lists: how many stays name the item.
      // Goal categories: how many goals carry the item, voided ones aside.
      goalsUsing: sql<number>`(select count(*)::int from "care_plan_goals" g where g.category_id = "config_list_items"."id" and g.voided_at is null)`,
      // Client tags: how many clients carry the item now or did, removed ones aside.
      clientsUsing: sql<number>`(select count(distinct t.participant_id)::int from "participant_tags" t where t.tag_id = "config_list_items"."id" and t.removed_at is null)`,
      staysUsing: sql<number>`(select count(*)::int from "housing_stays" s where s.voided_at is null and "config_list_items"."id" in (s.agreement_id, s.referral_source_id, s.target_population_id, s.exit_outcome_id))`,
    })
    .from(configListItems)
    .orderBy(asc(configListItems.sortOrder), asc(configListItems.createdAt));
  const lists = Object.fromEntries(
    Object.entries(CONFIG_LISTS).map(([key, def]) => [key, { ...def, items: items.filter((i) => i.listKey === key) }]),
  );
  return { lists, templates: await templates(db, { includeRetired: true }) };
}

async function findItem(db: Db, id: string) {
  const [row] = await db.select().from(configListItems).where(eq(configListItems.id, id));
  if (!row) throw notFound("No such item");
  return row;
}

// A consent form has to say which kind of consent it is, and only a
// consent form can; the database checks the same.
function consentTypeFor(key: ConfigListKey, given: string | null | undefined, current?: string | null) {
  const value = given === undefined ? current ?? null : given;
  if (key === "consent_forms" && !value) throw unprocessable("Say which kind of consent this form is");
  if (key !== "consent_forms" && value) throw unprocessable("Only a consent form has a kind of consent");
  return value as ConfigItemCreate["consentType"] | null;
}

// A housing exit outcome says what it counts as in the figures, possibly
// nothing (an empty list); nothing else says anything. The database checks
// the same.
function exitCountsFor(key: ConfigListKey, given: ExitOutcomeCount[] | null | undefined, current?: string[] | null) {
  if (key !== "housing_exit_outcomes") {
    if (given && given.length > 0) throw unprocessable("Only a housing exit outcome counts as something");
    return null;
  }
  const value = given === undefined || given === null ? current ?? [] : given;
  return [...new Set(value)] as ExitOutcomeCount[];
}
const countsWords = (c: string[]) =>
  c.length === 0 ? "counts as nothing" : `counts as ${c.map((x) => EXIT_OUTCOME_COUNT_LABELS[x as ExitOutcomeCount].toLowerCase()).join(", ")}`;

const taken = (key: ConfigListKey, label: string) =>
  conflict(`There's already ${article(CONFIG_LISTS[key].item)} ${CONFIG_LISTS[key].item} called "${label}" in ${CONFIG_LISTS[key].label.toLowerCase()}`);
const article = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");

// A diagnosis code's name is the code: capitals, and ICD-10's shape, so
// the billing form can offer it and the invoice can carry it as it is.
function labelFor(key: ConfigListKey, label: string) {
  if (key !== "diagnosis_codes") return label;
  const code = label.trim().toUpperCase();
  if (!ICD10_PATTERN.test(code)) throw unprocessable("A diagnosis code's name is the ICD-10 code itself, like F32.9");
  return code;
}

export async function addItem(db: Db, key: ConfigListKey, raw: ConfigItemCreate, actorId: string) {
  const input = { ...raw, label: labelFor(key, raw.label) };
  const consentType = consentTypeFor(key, input.consentType);
  const exitCounts = exitCountsFor(key, input.exitCounts);
  // New items go to the bottom, where an administrator adding one expects it.
  const [{ last }] = await db
    .select({ last: max(configListItems.sortOrder) })
    .from(configListItems)
    .where(eq(configListItems.listKey, key));
  try {
    const [row] = await db
      .insert(configListItems)
      .values({
        listKey: key,
        label: input.label,
        description: input.description || null,
        consentType,
        exitCounts,
        sortOrder: (last ?? 0) + 1,
        createdById: actorId,
      })
      .returning();
    await writeAudit(db, {
      actorUserId: actorId,
      action: "config.item_added",
      entityType: "config_list_item",
      entityId: row.id,
      detail: `${CONFIG_LISTS[key].label}: "${row.label}"${consentType ? ` (${CONSENT_TYPE_LABELS[consentType]})` : ""}${exitCounts ? ` (${countsWords(exitCounts)})` : ""}`,
    });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw taken(key, input.label);
    throw e;
  }
}

export async function updateItem(db: Db, id: string, raw: ConfigItemUpdate, actorId: string) {
  const item = await findItem(db, id);
  const key = assertListKey(item.listKey);
  const input = raw.label === undefined ? raw : { ...raw, label: labelFor(key, raw.label) };
  if (item.retiredAt) throw conflict("This item is retired. Restore it before changing it.");
  const consentType = consentTypeFor(key, input.consentType, item.consentType);
  const exitCounts = exitCountsFor(key, input.exitCounts, item.exitCounts);
  const changes: string[] = [];
  if (input.label !== undefined && input.label !== item.label) changes.push(`renamed "${item.label}" to "${input.label}"`);
  if (input.description !== undefined && (input.description || null) !== item.description) changes.push("description changed");
  if (consentType !== item.consentType && consentType) changes.push(`now ${CONSENT_TYPE_LABELS[consentType]}`);
  // What an outcome counts as changes the figures, so the trail says what
  // it was as well as what it is.
  if (exitCounts && [...exitCounts].sort().join() !== [...(item.exitCounts ?? [])].sort().join()) {
    changes.push(`was ${countsWords(item.exitCounts ?? [])}, now ${countsWords(exitCounts)}`);
  }
  if (changes.length === 0) return item;
  try {
    const [row] = await db
      .update(configListItems)
      .set({
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.description !== undefined ? { description: input.description || null } : {}),
        consentType,
        exitCounts,
        updatedById: actorId,
        updatedAt: new Date(),
      })
      .where(eq(configListItems.id, id))
      .returning();
    // A rename reaches every note that names the service, because notes
    // point at the item rather than copying its name; the trail keeps
    // the old name.
    await writeAudit(db, {
      actorUserId: actorId,
      action: "config.item_changed",
      entityType: "config_list_item",
      entityId: id,
      detail: `${CONFIG_LISTS[key].label}: ${changes.join("; ")}`,
    });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw taken(key, input.label ?? item.label);
    throw e;
  }
}

// The whole order of a list's active items, top first. All of them, or
// none: a partial order would leave two items fighting over a place.
export async function reorder(db: Db, key: ConfigListKey, ids: string[], actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const active = await tx
      .select({ id: configListItems.id })
      .from(configListItems)
      .where(and(eq(configListItems.listKey, key), isNull(configListItems.retiredAt)))
      .for("update");
    const want = new Set(active.map((r) => r.id));
    if (ids.length !== want.size || new Set(ids).size !== ids.length || ids.some((id) => !want.has(id))) {
      throw unprocessable("Give every active item in the list, each once");
    }
    for (const [i, id] of ids.entries()) {
      await tx.update(configListItems).set({ sortOrder: i + 1 }).where(eq(configListItems.id, id));
    }
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "config.list_reordered",
      entityType: "config_list",
      entityId: ids[0],
      detail: CONFIG_LISTS[key].label,
    });
    return { ok: true };
  });
}

export async function retireItem(db: Db, id: string, actorId: string) {
  const item = await findItem(db, id);
  const key = assertListKey(item.listKey);
  if (item.retiredAt) throw conflict("This item is already retired");
  const [row] = await db
    .update(configListItems)
    .set({ retiredAt: new Date(), retiredById: actorId })
    .where(and(eq(configListItems.id, id), isNull(configListItems.retiredAt)))
    .returning();
  if (!row) throw conflict("This item is already retired");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "config.item_retired",
    entityType: "config_list_item",
    entityId: id,
    detail: `${CONFIG_LISTS[key].label}: "${item.label}"`,
  });
  return row;
}

export async function restoreItem(db: Db, id: string, actorId: string) {
  const item = await findItem(db, id);
  const key = assertListKey(item.listKey);
  if (!item.retiredAt) throw conflict("This item isn't retired");
  const [{ last }] = await db
    .select({ last: max(configListItems.sortOrder) })
    .from(configListItems)
    .where(eq(configListItems.listKey, key));
  try {
    const [row] = await db
      .update(configListItems)
      .set({ retiredAt: null, retiredById: null, sortOrder: (last ?? 0) + 1, updatedById: actorId, updatedAt: new Date() })
      .where(eq(configListItems.id, id))
      .returning();
    await writeAudit(db, {
      actorUserId: actorId,
      action: "config.item_restored",
      entityType: "config_list_item",
      entityId: id,
      detail: `${CONFIG_LISTS[key].label}: "${item.label}"`,
    });
    return row;
  } catch (e) {
    // Another active item took the name while this one was retired.
    if (isUniqueViolation(e)) throw taken(key, item.label);
    throw e;
  }
}

// A note's service, checked when the note is written: one of the note
// services, and one still offered. A retired service stays on the notes
// that already have it, but isn't taken for new ones.
export async function assertNoteService(db: Db, serviceId: string | null | undefined) {
  if (!serviceId) return null;
  const [row] = await db
    .select({ listKey: configListItems.listKey, retiredAt: configListItems.retiredAt })
    .from(configListItems)
    .where(eq(configListItems.id, serviceId));
  if (!row || row.listKey !== "note_services") throw unprocessable("Choose one of the note services");
  if (row.retiredAt) throw unprocessable("That service has been retired. Choose another.");
  return serviceId;
}

// --- Note templates

async function templates(db: Db, { includeRetired }: { includeRetired: boolean }) {
  return db
    .select({
      id: noteTemplates.id,
      name: noteTemplates.name,
      body: noteTemplates.body,
      serviceId: noteTemplates.serviceId,
      serviceName: configListItems.label,
      // A template whose service was retired still loads; the note form
      // leaves the service for the worker to choose.
      serviceRetired: sql<boolean>`${configListItems.retiredAt} is not null`,
      contactResult: noteTemplates.contactResult,
      form: noteTemplates.form,
      sortOrder: noteTemplates.sortOrder,
      retiredAt: noteTemplates.retiredAt,
    })
    .from(noteTemplates)
    .leftJoin(configListItems, eq(configListItems.id, noteTemplates.serviceId))
    .where(includeRetired ? undefined : isNull(noteTemplates.retiredAt))
    .orderBy(asc(noteTemplates.sortOrder), asc(noteTemplates.createdAt));
}

export const activeTemplates = (db: Db) => templates(db, { includeRetired: false });

async function findTemplate(db: Db, id: string) {
  const [row] = await db.select().from(noteTemplates).where(eq(noteTemplates.id, id));
  if (!row) throw notFound("No such template");
  return row;
}

// The template a new note says it was started from: an offered one. A
// retired clinical form is one the administrator stopped offering.
export async function assertNoteTemplate(db: Db, templateId: string | null | undefined) {
  if (!templateId) return null;
  const [row] = await db
    .select({ id: noteTemplates.id, form: noteTemplates.form, retiredAt: noteTemplates.retiredAt })
    .from(noteTemplates)
    .where(eq(noteTemplates.id, templateId));
  if (!row) throw unprocessable("Choose one of the note templates");
  if (row.retiredAt) throw unprocessable("That template is no longer offered. Choose another.");
  return row;
}

const templateTaken = (name: string) => conflict(`There's already a template called "${name}"`);

export async function addTemplate(db: Db, input: NoteTemplateInput, actorId: string) {
  const serviceId = await assertNoteService(db, input.serviceId);
  const [{ last }] = await db.select({ last: max(noteTemplates.sortOrder) }).from(noteTemplates);
  try {
    const [row] = await db
      .insert(noteTemplates)
      .values({
        name: input.name,
        body: input.body,
        form: input.form ?? null,
        serviceId,
        contactResult: input.contactResult ?? null,
        sortOrder: (last ?? 0) + 1,
        createdById: actorId,
      })
      .returning();
    await writeAudit(db, { actorUserId: actorId, action: "config.template_added", entityType: "note_template", entityId: row.id, detail: `"${row.name}"` });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw templateTaken(input.name);
    throw e;
  }
}

export async function updateTemplate(db: Db, id: string, input: NoteTemplateUpdate, actorId: string) {
  const template = await findTemplate(db, id);
  if (template.retiredAt) throw conflict("This template is retired. Restore it before changing it.");
  // What a template is — text, or one of the clinical forms — is fixed.
  if (template.form) {
    if (input.body) throw unprocessable("A clinical form template has its sections, not text");
    if (input.contactResult === "no_contact") throw unprocessable("A clinical form is for a session that happened");
  } else if (input.body !== undefined && !input.body) {
    throw unprocessable("A template needs some text");
  }
  // Keeping a service the template already has is fine even once it's
  // retired; choosing one anew has to be a current service.
  const serviceId =
    input.serviceId === undefined || input.serviceId === template.serviceId
      ? template.serviceId
      : await assertNoteService(db, input.serviceId);
  try {
    const [row] = await db
      .update(noteTemplates)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.contactResult !== undefined ? { contactResult: input.contactResult ?? null } : {}),
        serviceId,
        updatedById: actorId,
        updatedAt: new Date(),
      })
      .where(eq(noteTemplates.id, id))
      .returning();
    await writeAudit(db, {
      actorUserId: actorId,
      action: "config.template_changed",
      entityType: "note_template",
      entityId: id,
      detail: input.name && input.name !== template.name ? `renamed "${template.name}" to "${input.name}"` : `"${template.name}"`,
    });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw templateTaken(input.name ?? template.name);
    throw e;
  }
}

export async function retireTemplate(db: Db, id: string, actorId: string) {
  const template = await findTemplate(db, id);
  if (template.retiredAt) throw conflict("This template is already retired");
  const [row] = await db
    .update(noteTemplates)
    .set({ retiredAt: new Date(), retiredById: actorId })
    .where(and(eq(noteTemplates.id, id), isNull(noteTemplates.retiredAt)))
    .returning();
  if (!row) throw conflict("This template is already retired");
  await writeAudit(db, { actorUserId: actorId, action: "config.template_retired", entityType: "note_template", entityId: id, detail: `"${template.name}"` });
  return row;
}

export async function restoreTemplate(db: Db, id: string, actorId: string) {
  const template = await findTemplate(db, id);
  if (!template.retiredAt) throw conflict("This template isn't retired");
  const [{ last }] = await db.select({ last: max(noteTemplates.sortOrder) }).from(noteTemplates);
  try {
    const [row] = await db
      .update(noteTemplates)
      .set({ retiredAt: null, retiredById: null, sortOrder: (last ?? 0) + 1, updatedById: actorId, updatedAt: new Date() })
      .where(eq(noteTemplates.id, id))
      .returning();
    await writeAudit(db, { actorUserId: actorId, action: "config.template_restored", entityType: "note_template", entityId: id, detail: `"${template.name}"` });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw templateTaken(template.name);
    throw e;
  }
}

export async function reorderTemplates(db: Db, ids: string[], actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const active = await tx.select({ id: noteTemplates.id }).from(noteTemplates).where(isNull(noteTemplates.retiredAt)).for("update");
    const want = new Set(active.map((r) => r.id));
    if (ids.length !== want.size || new Set(ids).size !== ids.length || ids.some((id) => !want.has(id))) {
      throw unprocessable("Give every active template, each once");
    }
    for (const [i, id] of ids.entries()) {
      await tx.update(noteTemplates).set({ sortOrder: i + 1 }).where(eq(noteTemplates.id, id));
    }
    await writeAudit(tx, { actorUserId: actorId, action: "config.templates_reordered", entityType: "note_template", entityId: ids[0] });
    return { ok: true };
  });
}

// For tests and the seed: how many active items a list has.
export async function activeCount(db: Db, key: ConfigListKey) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(configListItems)
    .where(and(eq(configListItems.listKey, key), isNull(configListItems.retiredAt)));
  return n;
}
