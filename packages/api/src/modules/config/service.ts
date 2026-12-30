import type { Db } from "@nmbm/db";
import { configListItems, noteTemplates, permissions, rolePermissions, roles } from "@nmbm/db";
import { and, asc, count, eq, inArray, isNull, max, sql, type SQL } from "drizzle-orm";
import {
  CONFIG_LISTS,
  CONSENT_TYPE_LABELS,
  CS_SERVICE_LABELS,
  HOUSING_ACTIVITY_LABELS,
  NOTE_HOUSING_SERVICES,
  EXIT_OUTCOME_COUNT_LABELS,
  isConfigListKey,
  listHasSubcategories,
  type ExitOutcomeCount,
  type ConfigItemCreate,
  type CsService,
  type HousingActivity,
  type ConfigItemUpdate,
  type ConfigListKey,
  type NoteTemplateInput,
  type NoteTemplateUpdate,
  ICD10_PATTERN,
  startingItems,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { logWaitingFor } from "../housing/work-notes.js";
import * as builder from "./note-template-builder.js";

// The lists other pages offer, and note templates, kept by NMBM's
// administrator. Nothing is deleted: retiring takes an item off the forms
// and leaves it naming what it named on every record that used it.

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === "23505";

export function assertListKey(key: string): ConfigListKey {
  // An unknown list is a page that doesn't exist, not a bad request.
  if (!isConfigListKey(key)) throw notFound("No such list");
  return key;
}

// What a service reads as wherever it's named: a subcategory with its
// service in front, "Housing: Rental search" (subcategoryName). Takes the
// id column spelled out with its table: a bare one would bind to this
// subquery's own.
export const serviceNameSql = (serviceIdColumn: SQL) =>
  sql<string | null>`(select coalesce(sp.label || ': ', '') || s.label from "config_list_items" s left join "config_list_items" sp on sp.id = s.parent_id where s.id = ${serviceIdColumn})`;

// Its service is retired, so a subcategory is off the forms too.
const parentRetired = sql<boolean>`exists (select 1 from "config_list_items" p where p.id = "config_list_items"."parent_id" and p.retired_at is not null)`;

const itemColumns = {
  id: configListItems.id,
  listKey: configListItems.listKey,
  parentId: configListItems.parentId,
  label: configListItems.label,
  description: configListItems.description,
  consentType: configListItems.consentType,
  exitCounts: configListItems.exitCounts,
  // Note services: whether notes for it count as housing work.
  housingServices: configListItems.housingServices,
  housingActivity: configListItems.housingActivity,
  sortOrder: configListItems.sortOrder,
  retiredAt: configListItems.retiredAt,
};

// What the forms offer: each list's active items, in the administrator's
// order. A retired service takes its subcategories off with it, without
// retiring them, so they come back when it does.
export async function activeLists(db: Db) {
  const rows = await db
    .select(itemColumns)
    .from(configListItems)
    .where(and(isNull(configListItems.retiredAt), sql`not ${parentRetired}`))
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
      // A service's counts take in its subcategories'.
      notesUsing: sql<number>`(select count(*)::int from "notes" n where n.service_id in (select u.id from "config_list_items" u where "config_list_items"."id" in (u.id, u.parent_id)))`,
      templatesUsing: sql<number>`(select count(*)::int from "note_templates" t where t.retired_at is null and t.service_id in (select u.id from "config_list_items" u where "config_list_items"."id" in (u.id, u.parent_id)))`,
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
  // The roles a template can be kept to, by name: the administrator
  // keeping templates needn't be the one who manages people.
  const roleList = await db
    .select({ id: roles.id, label: roles.label, active: roles.active })
    .from(roles)
    .orderBy(asc(roles.label));
  const templateList = await adminTemplates(db);
  return { lists, templates: templateList, roles: roleList, templateGaps: await templateGaps(db, templateList) };
}

// Roles that write notes but have no template to write some of them with.
// A note can't be written without one, so a template retired or kept to
// other roles can leave a role unable to record a contact at all, and
// nobody would hear of it until one of them tried. Counted on templates
// open to every client: one kept to a client tag doesn't cover the rest.
// A clinical form never records a missed contact, so a role offered only
// those has nothing to log one with.
async function templateGaps(db: Db, templateList: Awaited<ReturnType<typeof adminTemplates>>) {
  const writers = await db
    .select({
      id: roles.id,
      label: roles.label,
      clinical: sql<boolean>`bool_or(${permissions.code} = 'notes.clinical_staff')`,
    })
    .from(roles)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(eq(roles.active, true))
    .groupBy(roles.id, roles.label)
    .having(sql`bool_or(${permissions.code} = 'notes.write')`)
    .orderBy(asc(roles.label));
  const usable = templateList.filter((t) => !t.retiredAt && t.tagIds.length === 0 && (!t.built || t.currentVersionNumber !== null));
  return writers.flatMap((role) => {
    const offered = usable.filter(
      (t) => (!t.clinicalStaffOnly || role.clinical) && (t.roleIds.length === 0 || t.roleIds.includes(role.id)),
    );
    if (offered.some((t) => !t.form)) return [];
    return [{ roleId: role.id, role: role.label, missing: offered.length === 0 ? ("any" as const) : ("missed_contact" as const) }];
  });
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

// Whether notes for a service count as housing work (housing/work-notes.ts):
// what they'd be logged as, or null. Only on what a note can end up naming: a
// service with subcategories asks for one, so it's the subcategory that
// counts.
function housingWorkFor(key: ConfigListKey, given: ConfigItemCreate["housingWork"], current?: { housingServices: CsService[] | null; housingActivity: HousingActivity | null }) {
  if (given && key !== "note_services") throw unprocessable("Only a note service can count as housing work");
  if (given === undefined) return { housingServices: current?.housingServices ?? null, housingActivity: current?.housingActivity ?? null };
  // In the list's own order, so choosing the same two again changes nothing.
  return given
    ? { housingServices: NOTE_HOUSING_SERVICES.filter((s) => given.services.includes(s)) as CsService[], housingActivity: given.activity }
    : { housingServices: null, housingActivity: null };
}
const housingWords = (w: { housingServices: CsService[] | null; housingActivity: HousingActivity | null }) =>
  w.housingServices && w.housingActivity
    ? `counts as housing work (${w.housingServices.map((s) => CS_SERVICE_LABELS[s]).join(" or ")}: ${HOUSING_ACTIVITY_LABELS[w.housingActivity]})`
    : "doesn't count as housing work";

// The service a subcategory goes under: one of the same list's current
// ones, and not itself a subcategory. The database checks the last two.
async function parentFor(db: Db, key: ConfigListKey, parentId: string | null | undefined) {
  if (!parentId) return null;
  if (!listHasSubcategories(key)) throw unprocessable("Only a note service can have subcategories");
  const [parent] = await db.select().from(configListItems).where(eq(configListItems.id, parentId));
  if (!parent || parent.listKey !== key) throw unprocessable("Choose one of the note services");
  if (parent.parentId) throw unprocessable(`"${parent.label}" is a subcategory itself, so nothing can go under it`);
  if (parent.retiredAt) throw unprocessable(`"${parent.label}" is retired. Bring it back first.`);
  if (parent.housingServices) {
    throw unprocessable(`"${parent.label}" counts as housing work itself. Turn that off first, then mark the subcategories that do.`);
  }
  return parent;
}
const siblings = (key: ConfigListKey, parentId: string | null) =>
  and(eq(configListItems.listKey, key), parentId ? eq(configListItems.parentId, parentId) : isNull(configListItems.parentId));
const under = (parent: { label: string } | null) => (parent ? ` under "${parent.label}"` : "");

const taken = (key: ConfigListKey, label: string, parent: { label: string } | null) =>
  conflict(
    parent
      ? `There's already a subcategory called "${label}" under "${parent.label}"`
      : `There's already ${article(CONFIG_LISTS[key].item)} ${CONFIG_LISTS[key].item} called "${label}" in ${CONFIG_LISTS[key].label.toLowerCase()}`,
  );
const article = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");

// A diagnosis code's name is the code: capitals, and ICD-10's shape, so
// the billing form can offer it and the invoice can carry it as it is.
function labelFor(key: ConfigListKey, label: string) {
  if (key !== "diagnosis_codes") return label;
  const code = label.trim().toUpperCase();
  if (!ICD10_PATTERN.test(code)) throw unprocessable("A diagnosis code's name is the ICD-10 code itself, like F32.9");
  return code;
}

async function lastPlace(db: Db, key: ConfigListKey, parentId: string | null) {
  const [{ last }] = await db.select({ last: max(configListItems.sortOrder) }).from(configListItems).where(siblings(key, parentId));
  return last ?? 0;
}

export async function addItem(db: Db, key: ConfigListKey, raw: ConfigItemCreate, actorId: string) {
  const input = { ...raw, label: labelFor(key, raw.label) };
  const consentType = consentTypeFor(key, input.consentType);
  const exitCounts = exitCountsFor(key, input.exitCounts);
  const housing = housingWorkFor(key, input.housingWork);
  const parent = await parentFor(db, key, input.parentId);
  // New items go to the bottom, where an administrator adding one expects it.
  const last = await lastPlace(db, key, parent?.id ?? null);
  try {
    const [row] = await db
      .insert(configListItems)
      .values({
        listKey: key,
        parentId: parent?.id ?? null,
        label: input.label,
        description: input.description || null,
        consentType,
        exitCounts,
        ...housing,
        sortOrder: last + 1,
        createdById: actorId,
      })
      .returning();
    await writeAudit(db, {
      actorUserId: actorId,
      action: "config.item_added",
      entityType: "config_list_item",
      entityId: row.id,
      detail: `${CONFIG_LISTS[key].label}: "${row.label}"${under(parent)}${consentType ? ` (${CONSENT_TYPE_LABELS[consentType]})` : ""}${exitCounts ? ` (${countsWords(exitCounts)})` : ""}${housing.housingServices ? ` (${housingWords(housing)})` : ""}`,
    });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw taken(key, input.label, parent);
    throw e;
  }
}

export async function updateItem(db: Db, id: string, raw: ConfigItemUpdate, actorId: string) {
  const item = await findItem(db, id);
  const key = assertListKey(item.listKey);
  const input = raw.label === undefined ? raw : { ...raw, label: labelFor(key, raw.label) };
  if (item.retiredAt) throw conflict("This item is retired. Restore it before changing it.");
  const was = await parentOf(db, item);
  const moving = input.parentId !== undefined && (input.parentId ?? null) !== item.parentId;
  const parent = moving ? await parentFor(db, key, input.parentId) : was;
  if (moving && parent) {
    if (parent.id === id) throw unprocessable("A service can't go under itself");
    const [{ subs }] = await db.select({ subs: count() }).from(configListItems).where(eq(configListItems.parentId, id));
    if (subs > 0) throw unprocessable(`"${item.label}" has subcategories of its own, so it can't go under another service`);
  }
  const consentType = consentTypeFor(key, input.consentType, item.consentType);
  const exitCounts = exitCountsFor(key, input.exitCounts, item.exitCounts);
  const housing = housingWorkFor(key, input.housingWork, item);
  const housingChanged = housingWords(housing) !== housingWords(item);
  if (housingChanged && housing.housingServices) {
    const [{ subs }] = await db.select({ subs: count() }).from(configListItems).where(eq(configListItems.parentId, id));
    if (subs > 0) throw unprocessable(`"${item.label}" has subcategories, so the ones that count as housing work are marked instead`);
  }
  const changes: string[] = [];
  if (input.label !== undefined && input.label !== item.label) changes.push(`renamed "${item.label}" to "${input.label}"`);
  if (input.description !== undefined && (input.description || null) !== item.description) changes.push("description changed");
  // Moving a service moves every note that names it in the reports, as a
  // rename does, so the trail says where it was.
  if (moving) changes.push(`moved "${item.label}"${was ? ` from${under(was)}` : ""}${parent ? ` to${under(parent)}` : " to a service of its own"}`);
  if (consentType !== item.consentType && consentType) changes.push(`now ${CONSENT_TYPE_LABELS[consentType]}`);
  // What an outcome counts as changes the figures, so the trail says what
  // it was as well as what it is.
  if (exitCounts && [...exitCounts].sort().join() !== [...(item.exitCounts ?? [])].sort().join()) {
    changes.push(`was ${countsWords(item.exitCounts ?? [])}, now ${countsWords(exitCounts)}`);
  }
  // It decides what goes on the housing log, so the trail says both.
  if (housingChanged) changes.push(`"${item.label}" ${housingWords(item)}, now ${housingWords(housing)}`);
  if (changes.length === 0) return item;
  try {
    const [row] = await db
      .update(configListItems)
      .set({
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.description !== undefined ? { description: input.description || null } : {}),
        ...(moving ? { parentId: parent?.id ?? null, sortOrder: (await lastPlace(db, key, parent?.id ?? null)) + 1 } : {}),
        consentType,
        exitCounts,
        ...housing,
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
    if (housingChanged && housing.housingServices) await logWaitingFor(db, id, actorId);
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw taken(key, input.label ?? item.label, parent);
    throw e;
  }
}

async function parentOf(db: Db, item: { parentId: string | null }) {
  return item.parentId ? findItem(db, item.parentId) : null;
}

// The whole order of a list's active items, or of one service's
// subcategories, top first. All of them, or none: a partial order would
// leave two items fighting over a place.
export async function reorder(db: Db, key: ConfigListKey, ids: string[], parentId: string | null, actorId: string) {
  const parent = await parentFor(db, key, parentId);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const active = await tx
      .select({ id: configListItems.id })
      .from(configListItems)
      .where(and(siblings(key, parentId), isNull(configListItems.retiredAt)))
      .for("update");
    const want = new Set(active.map((r) => r.id));
    if (ids.length !== want.size || new Set(ids).size !== ids.length || ids.some((id) => !want.has(id))) {
      throw unprocessable(parent ? `Give every active subcategory${under(parent)}, each once` : "Give every active item in the list, each once");
    }
    for (const [i, id] of ids.entries()) {
      await tx.update(configListItems).set({ sortOrder: i + 1 }).where(eq(configListItems.id, id));
    }
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "config.list_reordered",
      entityType: "config_list",
      entityId: ids[0],
      detail: `${CONFIG_LISTS[key].label}${parent ? `:${under(parent)}` : ""}`,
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
    detail: `${CONFIG_LISTS[key].label}: "${item.label}"${under(await parentOf(db, item))}`,
  });
  return row;
}

export async function restoreItem(db: Db, id: string, actorId: string) {
  const item = await findItem(db, id);
  const key = assertListKey(item.listKey);
  if (!item.retiredAt) throw conflict("This item isn't retired");
  const parent = await parentOf(db, item);
  if (parent?.retiredAt) throw conflict(`"${parent.label}" is retired. Bring it back first.`);
  const last = await lastPlace(db, key, item.parentId);
  try {
    const [row] = await db
      .update(configListItems)
      .set({ retiredAt: null, retiredById: null, sortOrder: last + 1, updatedById: actorId, updatedAt: new Date() })
      .where(eq(configListItems.id, id))
      .returning();
    await writeAudit(db, {
      actorUserId: actorId,
      action: "config.item_restored",
      entityType: "config_list_item",
      entityId: id,
      detail: `${CONFIG_LISTS[key].label}: "${item.label}"${under(parent)}`,
    });
    return row;
  } catch (e) {
    // Another active item took the name while this one was retired.
    if (isUniqueViolation(e)) throw taken(key, item.label, parent);
    throw e;
  }
}

// A note's service, checked when the note is written: one of the note
// services, and one still offered. A retired service stays on the notes
// that already have it, but isn't taken for new ones, and neither are its
// subcategories. A service that has subcategories is still taken without
// one: the form asks for it, as it asks for the service itself.
export async function assertNoteService(db: Db, serviceId: string | null | undefined) {
  if (!serviceId) return null;
  const [row] = await db
    .select({ listKey: configListItems.listKey, retiredAt: configListItems.retiredAt, parentRetired })
    .from(configListItems)
    .where(eq(configListItems.id, serviceId));
  if (!row || row.listKey !== "note_services") throw unprocessable("Choose one of the note services");
  if (row.retiredAt || row.parentRetired) throw unprocessable("That service has been retired. Choose another.");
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
      serviceName: serviceNameSql(sql`"note_templates"."service_id"`),
      // A template whose service was retired still loads; the note form
      // leaves the service for the worker to choose.
      serviceRetired: sql<boolean>`(${configListItems.retiredAt} is not null or ${parentRetired})`,
      contactResult: noteTemplates.contactResult,
      form: noteTemplates.form,
      built: noteTemplates.built,
      description: noteTemplates.description,
      roleIds: noteTemplates.roleIds,
      tagIds: noteTemplates.tagIds,
      clinicalStaffOnly: noteTemplates.clinicalStaffOnly,
      goalRequired: noteTemplates.goalRequired,
      sortOrder: noteTemplates.sortOrder,
      retiredAt: noteTemplates.retiredAt,
      notesUsing: sql<number>`(select count(*)::int from "notes" n where n.template_id = "note_templates"."id")`,
    })
    .from(noteTemplates)
    .leftJoin(configListItems, eq(configListItems.id, noteTemplates.serviceId))
    .where(includeRetired ? undefined : isNull(noteTemplates.retiredAt))
    .orderBy(asc(noteTemplates.sortOrder), asc(noteTemplates.createdAt));
}

// The administrator's list: every template, and for a built one which
// version notes use now and whether a draft is waiting.
async function adminTemplates(db: Db) {
  const rows = await templates(db, { includeRetired: true });
  const builtIds = rows.filter((t) => t.built).map((t) => t.id);
  const [current, drafts] = await Promise.all([builder.currentVersions(db, builtIds), builder.draftVersions(db, builtIds)]);
  return rows.map((t) => ({
    ...t,
    currentVersionNumber: current.get(t.id)?.versionNumber ?? null,
    draftVersionId: drafts.get(t.id)?.id ?? null,
  }));
}

// What the note form offers this person: templates offered to their
// roles, to clinical staff if they are, and on this record's client tags
// when a record is named. A built template only once a version is
// published, with that version's questions.
export async function activeTemplates(db: Db, viewer: builder.TemplateViewer) {
  const rows = await templates(db, { includeRetired: false });
  const notOffered = await builder.offeredFilter(db, viewer);
  const offered = rows.filter((t) => notOffered(t) === null);
  const current = await builder.currentVersions(db, offered.filter((t) => t.built).map((t) => t.id));
  const items = await builder.itemsForVersions(db, [...current.values()].map((v) => v.id));
  return offered
    .filter((t) => !t.built || current.has(t.id))
    .map(({ roleIds: _r, tagIds: _t, notesUsing: _n, ...t }) => {
      const version = t.built ? current.get(t.id)! : null;
      return { ...t, versionId: version?.id ?? null, versionNumber: version?.versionNumber ?? null, items: version ? items.get(version.id)! : null };
    });
}

async function findTemplate(db: Db, id: string) {
  const [row] = await db.select().from(noteTemplates).where(eq(noteTemplates.id, id));
  if (!row) throw notFound("No such template");
  return row;
}

// The template a new note says it was started from: an offered one, to
// this author on this record. A retired clinical form is one the
// administrator stopped offering. A built one comes with the version
// the note is written on: the latest published.
export async function assertNoteTemplate(db: Db, templateId: string | null | undefined, viewer: builder.TemplateViewer) {
  if (!templateId) throw unprocessable("Choose a template to write the note from");
  const [row] = await db
    .select({
      id: noteTemplates.id,
      name: noteTemplates.name,
      form: noteTemplates.form,
      built: noteTemplates.built,
      retiredAt: noteTemplates.retiredAt,
      roleIds: noteTemplates.roleIds,
      tagIds: noteTemplates.tagIds,
      clinicalStaffOnly: noteTemplates.clinicalStaffOnly,
      goalRequired: noteTemplates.goalRequired,
    })
    .from(noteTemplates)
    .where(eq(noteTemplates.id, templateId));
  if (!row) throw unprocessable("Choose one of the note templates");
  if (row.retiredAt) throw unprocessable("That template is no longer offered. Choose another.");
  const why = (await builder.offeredFilter(db, viewer))(row);
  if (why) throw unprocessable(`${why}. Choose another.`);
  const version = row.built ? await builder.currentVersion(db, row.id) : null;
  if (row.built && !version) throw unprocessable("That template isn't published yet. Choose another.");
  return { ...row, version: version ? { id: version.id, templateName: row.name } : null };
}

const templateTaken = (name: string) => conflict(`There's already a template called "${name}"`);

// Roles and client tags a template is offered to. Keeping one it already
// names is fine even once it's retired; naming one anew needs it current.
async function assertAvailability(
  db: Db,
  input: { roleIds?: string[]; tagIds?: string[] },
  kept: { roleIds: string[]; tagIds: string[] } = { roleIds: [], tagIds: [] },
) {
  const roleIds = input.roleIds === undefined ? undefined : [...new Set(input.roleIds)];
  const tagIds = input.tagIds === undefined ? undefined : [...new Set(input.tagIds)];
  if (roleIds?.length) {
    const found = await db.select({ id: roles.id, active: roles.active }).from(roles).where(inArray(roles.id, roleIds));
    if (found.length !== roleIds.length) throw unprocessable("Choose roles from the list");
    if (found.some((r) => !r.active && !kept.roleIds.includes(r.id))) throw unprocessable("That role has been retired. Choose another.");
  }
  if (tagIds?.length) {
    const found = await db
      .select({ id: configListItems.id, listKey: configListItems.listKey, retiredAt: configListItems.retiredAt })
      .from(configListItems)
      .where(inArray(configListItems.id, tagIds));
    if (found.length !== tagIds.length || found.some((t) => t.listKey !== "client_tags")) throw unprocessable("Choose client tags from the list");
    if (found.some((t) => t.retiredAt && !kept.tagIds.includes(t.id))) throw unprocessable("That client tag has been retired. Choose another.");
  }
  return { roleIds, tagIds };
}

export async function addTemplate(db: Db, input: NoteTemplateInput, actorId: string) {
  const serviceId = await assertNoteService(db, input.serviceId);
  const { roleIds, tagIds } = await assertAvailability(db, input);
  const [{ last }] = await db.select({ last: max(noteTemplates.sortOrder) }).from(noteTemplates);
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      const [row] = await tx
        .insert(noteTemplates)
        .values({
          name: input.name,
          body: input.built ? "" : input.body,
          form: input.built ? null : (input.form ?? null),
          built: input.built ?? false,
          description: input.description ?? null,
          roleIds: roleIds ?? [],
          tagIds: tagIds ?? [],
          clinicalStaffOnly: input.clinicalStaffOnly ?? false,
          goalRequired: input.goalRequired ?? false,
          serviceId,
          contactResult: input.contactResult ?? null,
          sortOrder: (last ?? 0) + 1,
          createdById: actorId,
        })
        .returning();
      // A built template starts with a draft: empty, or a copy of a
      // clinical form's fields to change.
      const draft = row.built
        ? await builder.startDraft(tx, row.id, actorId, input.startFrom ? startingItems(input.startFrom) : [])
        : null;
      await writeAudit(tx, { actorUserId: actorId, action: "config.template_added", entityType: "note_template", entityId: row.id, detail: `"${row.name}"` });
      return { ...row, draftVersionId: draft?.id ?? null };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw templateTaken(input.name);
    throw e;
  }
}

// A new built template as a copy of any template: a built one's latest
// version, a clinical form's sections, or a text template's text. The
// copy is offered to the same people, starts as a draft, and goes on the
// note form only once it's published; the original is left as it is.
export async function duplicateTemplate(db: Db, id: string, name: string, actorId: string) {
  const source = await findTemplate(db, id);
  const items = await builder.itemsToCopy(db, source);
  const [{ last }] = await db.select({ last: max(noteTemplates.sortOrder) }).from(noteTemplates);
  // A retired service isn't carried onto a new template.
  const serviceId = source.serviceId ? await assertNoteService(db, source.serviceId).catch(() => null) : null;
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      const [row] = await tx
        .insert(noteTemplates)
        .values({
          name,
          body: "",
          built: true,
          description: source.description,
          roleIds: source.roleIds,
          tagIds: source.tagIds,
          clinicalStaffOnly: source.clinicalStaffOnly,
          goalRequired: source.goalRequired,
          serviceId,
          contactResult: source.contactResult,
          sortOrder: (last ?? 0) + 1,
          createdById: actorId,
        })
        .returning();
      const draft = await builder.startDraft(tx, row.id, actorId, items);
      await writeAudit(tx, {
        actorUserId: actorId,
        action: "config.template_added",
        entityType: "note_template",
        entityId: row.id,
        detail: `"${row.name}", copied from "${source.name}"`,
      });
      return { ...row, draftVersionId: draft.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw templateTaken(name);
    throw e;
  }
}

export async function updateTemplate(db: Db, id: string, input: NoteTemplateUpdate, actorId: string) {
  const template = await findTemplate(db, id);
  if (template.retiredAt) throw conflict("This template is retired. Restore it before changing it.");
  // What a template is — text, a clinical form, or built — is fixed.
  if (template.form) {
    if (input.body) throw unprocessable("A clinical form template has its sections, not text");
    if (input.contactResult === "no_contact") throw unprocessable("A clinical form is for a session that happened");
  } else if (template.built) {
    if (input.body) throw unprocessable("A built template has its fields, not text");
  } else if (input.body !== undefined && !input.body) {
    throw unprocessable("A template needs some text");
  }
  // Keeping a service the template already has is fine even once it's
  // retired; choosing one anew has to be a current service.
  const serviceId =
    input.serviceId === undefined || input.serviceId === template.serviceId
      ? template.serviceId
      : await assertNoteService(db, input.serviceId);
  const { roleIds, tagIds } = await assertAvailability(db, input, template);
  try {
    const [row] = await db
      .update(noteTemplates)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.body !== undefined && !template.built && !template.form ? { body: input.body } : {}),
        ...(input.contactResult !== undefined ? { contactResult: input.contactResult ?? null } : {}),
        ...(input.description !== undefined ? { description: input.description || null } : {}),
        ...(roleIds !== undefined ? { roleIds } : {}),
        ...(tagIds !== undefined ? { tagIds } : {}),
        ...(input.clinicalStaffOnly !== undefined ? { clinicalStaffOnly: input.clinicalStaffOnly } : {}),
        ...(input.goalRequired !== undefined ? { goalRequired: input.goalRequired } : {}),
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
