import type { Db } from "@nmbm/db";
import { noteTemplateItems, noteTemplateVersions, noteTemplates, participantTags, roles, userRoles, users } from "@nmbm/db";
import { and, asc, desc, eq, inArray, isNull, ne, or, gte, lte } from "drizzle-orm";
import {
  CHOICE_TYPES,
  clinicalFormAsItems,
  isGridType,
  noteAnswerProblems,
  noteAnswersSchema,
  noteTemplatePublishProblems,
  renderTemplateNote,
  textTemplateAsItems,
  todayInOrg,
  type ContactResult,
  type NoteTemplateItem,
  type NoteTemplateItemInput,
  type Permission,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { checkPublishRevision, claimDraft, markPublished, notADraft } from "../../lib/draft-saves.js";

/* ------------------------------------------------------------------ *
 * Built note templates: versions and their items. Shaped like the
 * intake form's (modules/intake-forms/service.ts) on purpose — the same
 * draft, publish and new-version life — so an administrator who knows
 * one knows the other. The template row itself (name, service, outcome,
 * who it's offered to, retiring) is the same row every template has,
 * kept by config/service.ts.
 * ------------------------------------------------------------------ */

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === "23505";

export async function itemsFor(db: Db, versionId: string): Promise<NoteTemplateItem[]> {
  const rows = await db
    .select()
    .from(noteTemplateItems)
    .where(eq(noteTemplateItems.versionId, versionId))
    .orderBy(asc(noteTemplateItems.sortOrder));
  return rows.map((r) => ({
    stableId: r.stableId,
    sortOrder: r.sortOrder,
    kind: r.kind,
    questionType: r.questionType,
    title: r.title,
    body: r.body,
    placeholder: r.placeholder,
    required: r.required,
    options: r.options,
    subquestions: r.subquestions,
    showIf: (r.showIf as NoteTemplateItem["showIf"]) ?? null,
    defaultValue: r.defaultValue ?? null,
  }));
}

// The version new notes use: the highest published one. Derived, as for
// the forms and the intake, so there's no "current" marker to forget.
export async function currentVersion(db: Db, templateId: string) {
  const [row] = await db
    .select()
    .from(noteTemplateVersions)
    .where(and(eq(noteTemplateVersions.templateId, templateId), eq(noteTemplateVersions.status, "published")))
    .orderBy(desc(noteTemplateVersions.versionNumber))
    .limit(1);
  return row ?? null;
}

async function findBuilt(db: Db, templateId: string) {
  const [row] = await db.select().from(noteTemplates).where(eq(noteTemplates.id, templateId));
  if (!row) throw notFound("No such template");
  if (!row.built) throw unprocessable("Only a built template has fields and versions");
  return row;
}

function audit(db: Db, actorId: string, action: string, templateId: string, detail: string) {
  return writeAudit(db, { actorUserId: actorId, action, entityType: "note_template", entityId: templateId, detail });
}

export async function getBuilder(db: Db, templateId: string) {
  const template = await findBuilt(db, templateId);
  const versions = await db
    .select({
      id: noteTemplateVersions.id,
      versionNumber: noteTemplateVersions.versionNumber,
      status: noteTemplateVersions.status,
      publishedAt: noteTemplateVersions.publishedAt,
      publishedByName: users.displayName,
    })
    .from(noteTemplateVersions)
    .leftJoin(users, eq(users.id, noteTemplateVersions.publishedById))
    .where(eq(noteTemplateVersions.templateId, templateId))
    .orderBy(desc(noteTemplateVersions.versionNumber));
  return {
    id: template.id,
    name: template.name,
    description: template.description,
    retiredAt: template.retiredAt,
    versions,
  };
}

export async function getVersion(db: Db, versionId: string) {
  const [version] = await db
    .select({
      id: noteTemplateVersions.id,
      templateId: noteTemplateVersions.templateId,
      templateName: noteTemplates.name,
      versionNumber: noteTemplateVersions.versionNumber,
      status: noteTemplateVersions.status,
      publishedAt: noteTemplateVersions.publishedAt,
      revision: noteTemplateVersions.revision,
      savedAt: noteTemplateVersions.savedAt,
      savedByName: users.displayName,
    })
    .from(noteTemplateVersions)
    .innerJoin(noteTemplates, eq(noteTemplates.id, noteTemplateVersions.templateId))
    .leftJoin(users, eq(users.id, noteTemplateVersions.savedById))
    .where(eq(noteTemplateVersions.id, versionId));
  if (!version) throw notFound("Template version not found");
  return { ...version, items: await itemsFor(db, versionId) };
}

const PUBLISHED_TEMPLATE = "A published version can't be changed — start a new draft of the template instead";

async function requireDraft(db: Db, versionId: string) {
  const [version] = await db.select().from(noteTemplateVersions).where(eq(noteTemplateVersions.id, versionId));
  if (!version) throw notFound("Template version not found");
  // A published version is what notes were written on. Changing it would
  // put different questions beside answers already given.
  if (version.status !== "draft") throw notADraft(PUBLISHED_TEMPLATE);
  return version;
}

// A draft's rows are authoring state nobody has written a note on, so
// replacing them isn't deleting a record (as for the forms' builder).
async function writeItems(tx: Db, versionId: string, items: NoteTemplateItemInput[]) {
  await tx.delete(noteTemplateItems).where(eq(noteTemplateItems.versionId, versionId));
  if (items.length === 0) return;
  await tx.insert(noteTemplateItems).values(
    items.map((item, i) => {
      const question = item.kind === "question";
      const grid = question && isGridType(item.questionType);
      const choices = question && (CHOICE_TYPES.has(item.questionType ?? "") || grid);
      return {
        versionId,
        stableId: item.stableId,
        sortOrder: i,
        kind: item.kind,
        // Each kind keeps only what belongs to it, so a question turned
        // into a heading doesn't carry stale options or a default.
        questionType: question ? item.questionType! : null,
        title: item.title,
        body: item.body ?? null,
        placeholder: question ? (item.placeholder ?? null) : null,
        required: question ? item.required : false,
        options: choices ? item.options : [],
        subquestions: grid ? (item.subquestions ?? []) : [],
        showIf: item.showIf ?? null,
        defaultValue: question ? (item.defaultValue ?? null) : null,
      };
    }),
  );
}

function checkItems(items: NoteTemplateItemInput[]) {
  const ids = items.map((i) => i.stableId);
  if (new Set(ids).size !== ids.length) throw unprocessable("Two items have the same id");
  const missing = items.filter((i) => i.kind === "question" && !i.questionType);
  if (missing.length > 0) throw unprocessable(`${missing.map((i) => `"${i.title.slice(0, 60)}"`).join(", ")} needs a kind of answer`);
}

// A new built template's first draft, empty or from a starting point.
export async function startDraft(tx: Db, templateId: string, actorId: string, items: NoteTemplateItemInput[]) {
  checkItems(items);
  const [draft] = await tx.insert(noteTemplateVersions).values({ templateId, versionNumber: 1, createdById: actorId }).returning();
  await writeItems(tx, draft.id, items);
  return draft;
}

// Saved as the administrator types; see lib/draft-saves.ts for the
// revision, and for why a run of saves is one line in the audit log.
export async function saveDraftItems(db: Db, versionId: string, items: NoteTemplateItemInput[], actorId: string, revision?: number) {
  checkItems(items);
  await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const claimed = await claimDraft(tx, noteTemplateVersions, versionId, actorId, revision, {
      notFound: "Template version not found",
      published: PUBLISHED_TEMPLATE,
    });
    if (claimed.audit) {
      const [{ templateId }] = await tx.select({ templateId: noteTemplateVersions.templateId }).from(noteTemplateVersions).where(eq(noteTemplateVersions.id, versionId));
      await audit(tx, actorId, "config.template_draft_saved", templateId, `version ${claimed.versionNumber}`);
    }
    await writeItems(tx, versionId, items);
  });
  return getVersion(db, versionId);
}

export async function publish(db: Db, versionId: string, actorId: string, revision?: number) {
  const version = await requireDraft(db, versionId);
  checkPublishRevision(version, revision);
  const items = await itemsFor(db, versionId);
  const problems = noteTemplatePublishProblems(items);

  // Answers key on stable ids across versions: a question that was a
  // date and is now a choice would put two kinds of answer under one
  // key, and an old note would read one as the other.
  const earlier = await db
    .select({ stableId: noteTemplateItems.stableId, kind: noteTemplateItems.kind, questionType: noteTemplateItems.questionType })
    .from(noteTemplateItems)
    .innerJoin(noteTemplateVersions, eq(noteTemplateVersions.id, noteTemplateItems.versionId))
    .where(and(eq(noteTemplateVersions.templateId, version.templateId), ne(noteTemplateVersions.id, versionId)));
  const was = new Map(earlier.map((e) => [e.stableId, `${e.kind}:${e.questionType ?? ""}`]));
  for (const item of items) {
    const before = was.get(item.stableId);
    if (before && before !== `${item.kind}:${item.questionType ?? ""}`) {
      problems.push({ stableId: item.stableId, message: `"${item.title.slice(0, 60)}" changed kind since an earlier version — add it as a new item instead` });
    }
  }
  if (problems.length > 0) throw unprocessable(`This version can't be published yet: ${problems.map((p) => p.message).join("; ")}`);

  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const published = await markPublished(tx, noteTemplateVersions, versionId, version.revision, actorId);
    await audit(tx, actorId, "config.template_published", version.templateId, `version ${version.versionNumber}`);
    return published;
  });
}

// The next version, starting as a copy of the latest. The stable ids
// carry over, which is what lets answers line up across versions.
export async function newDraft(db: Db, templateId: string, actorId: string) {
  const template = await findBuilt(db, templateId);
  if (template.retiredAt) throw conflict("This template is retired. Bring it back before changing it.");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const [latest] = await tx
      .select()
      .from(noteTemplateVersions)
      .where(eq(noteTemplateVersions.templateId, templateId))
      .orderBy(desc(noteTemplateVersions.versionNumber))
      .limit(1);
    if (latest?.status === "draft") throw conflict("There's already a draft of this template");
    try {
      const [draft] = await tx
        .insert(noteTemplateVersions)
        .values({ templateId, versionNumber: (latest?.versionNumber ?? 0) + 1, createdById: actorId })
        .returning();
      if (latest) await writeItems(tx, draft.id, await itemsFor(tx, latest.id));
      await audit(tx, actorId, "config.template_draft_started", templateId, `version ${draft.versionNumber}`);
      return draft;
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict("There's already a draft of this template");
      throw e;
    }
  });
}

// What a copy of a template starts with, as built fields: a built
// template's latest version, a clinical form's sections, or a text
// template's text as the starting answer of one paragraph.
export async function itemsToCopy(db: Db, template: { id: string; built: boolean; form: string | null; body: string }) {
  if (template.built) {
    const [latest] = await db
      .select({ id: noteTemplateVersions.id })
      .from(noteTemplateVersions)
      .where(eq(noteTemplateVersions.templateId, template.id))
      .orderBy(desc(noteTemplateVersions.versionNumber))
      .limit(1);
    // A copy is a new template: its questions get new ids, so nothing
    // ties its answers to the original's in a report.
    const items = latest ? await itemsFor(db, latest.id) : [];
    const ids = new Map(items.map((i) => [i.stableId, crypto.randomUUID()]));
    return items.map(({ sortOrder: _s, ...i }) => ({
      ...i,
      stableId: ids.get(i.stableId)!,
      showIf: i.showIf
        ? { ...i.showIf, conditions: i.showIf.conditions.map((c) => ({ ...c, questionId: ids.get(c.questionId) ?? c.questionId })) }
        : null,
    }));
  }
  if (template.form) return clinicalFormAsItems(template.form as "soap" | "dap" | "girp");
  return textTemplateAsItems(template.body);
}

/* ------------------------------------------------------------------ *
 * Who a template is offered to.
 * ------------------------------------------------------------------ */

export type TemplateViewer = { userId: string; held: Set<Permission>; participantId?: string | null };

type Availability = { roleIds: string[]; tagIds: string[]; clinicalStaffOnly: boolean };

async function viewerFacts(db: Db, viewer: TemplateViewer) {
  const roleRows = await db
    .select({ id: roles.id })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(eq(userRoles.userId, viewer.userId), eq(roles.active, true)));
  let tagIds: Set<string> | null = null;
  if (viewer.participantId) {
    const today = todayInOrg();
    // Current tags only: a contract that ended last month, or starts
    // next month, isn't what this contact is under.
    const tagRows = await db
      .select({ tagId: participantTags.tagId })
      .from(participantTags)
      .where(
        and(
          eq(participantTags.participantId, viewer.participantId),
          isNull(participantTags.removedAt),
          or(isNull(participantTags.startsOn), lte(participantTags.startsOn, today)),
          or(isNull(participantTags.endsOn), gte(participantTags.endsOn, today)),
        ),
      );
    tagIds = new Set(tagRows.map((r) => r.tagId));
  }
  return { roleIds: new Set(roleRows.map((r) => r.id)), clinical: viewer.held.has("notes.clinical_staff"), tagIds };
}

// Why a template isn't offered to this person on this record, or null.
// Without a record, tags aren't checked: the list then says what the
// person could be offered somewhere.
function notOfferedBecause(t: Availability, facts: Awaited<ReturnType<typeof viewerFacts>>): string | null {
  if (t.clinicalStaffOnly && !facts.clinical) return "That template is for clinical staff only";
  if (t.roleIds.length > 0 && !t.roleIds.some((id) => facts.roleIds.has(id))) return "That template isn't offered to your role";
  if (t.tagIds.length > 0 && facts.tagIds && !t.tagIds.some((id) => facts.tagIds!.has(id))) {
    return "That template is only for clients with a client tag this client doesn't have today";
  }
  return null;
}

export async function offeredFilter(db: Db, viewer: TemplateViewer) {
  const facts = await viewerFacts(db, viewer);
  return (t: Availability) => notOfferedBecause(t, facts);
}

/* ------------------------------------------------------------------ *
 * Writing a note from a built template.
 * ------------------------------------------------------------------ */

export async function builtNoteContent(
  db: Db,
  version: { id: string; templateName: string },
  sent: { body?: string; clinical?: unknown; answers?: unknown },
  contactResult: ContactResult,
) {
  if (sent.clinical !== undefined) throw unprocessable("Only a clinical form takes sections");
  if (sent.answers === undefined) throw unprocessable("Fill in the template's questions");
  const parsed = noteAnswersSchema.safeParse(sent.answers);
  if (!parsed.success) throw unprocessable([...new Set(parsed.error.issues.map((i) => i.message))].join(". "));
  const items = await itemsFor(db, version.id);
  const core = { contactResult };
  // Said all at once, so the worker fixes everything in one pass.
  const { problems, answers } = noteAnswerProblems(items, parsed.data, core);
  if (problems.length > 0) throw unprocessable(problems.join(". "));
  return {
    body: renderTemplateNote(version.templateName, items, answers, core),
    templateVersionId: version.id,
    templateAnswers: answers,
  };
}

// The version a note says it was written on, with its template's name
// as it was published under — the name now, which is what the note page
// shows too.
export async function versionForNote(db: Db, versionId: string) {
  const [row] = await db
    .select({ id: noteTemplateVersions.id, templateName: noteTemplates.name })
    .from(noteTemplateVersions)
    .innerJoin(noteTemplates, eq(noteTemplates.id, noteTemplateVersions.templateId))
    .where(eq(noteTemplateVersions.id, versionId));
  return row ?? null;
}

// Items for several versions at once: the record's notes and the
// template list name a handful of versions between them.
export async function itemsForVersions(db: Db, versionIds: string[]) {
  const unique = [...new Set(versionIds)];
  const out = new Map<string, NoteTemplateItem[]>();
  if (unique.length === 0) return out;
  const rows = await db
    .select()
    .from(noteTemplateItems)
    .where(inArray(noteTemplateItems.versionId, unique))
    .orderBy(asc(noteTemplateItems.sortOrder));
  for (const id of unique) out.set(id, []);
  for (const r of rows) {
    out.get(r.versionId)!.push({
      stableId: r.stableId,
      sortOrder: r.sortOrder,
      kind: r.kind,
      questionType: r.questionType,
      title: r.title,
      body: r.body,
      placeholder: r.placeholder,
      required: r.required,
      options: r.options,
      subquestions: r.subquestions,
      showIf: (r.showIf as NoteTemplateItem["showIf"]) ?? null,
      defaultValue: r.defaultValue ?? null,
    });
  }
  return out;
}

// The highest published version of each built template, at once.
export async function currentVersions(db: Db, templateIds: string[]) {
  const out = new Map<string, { id: string; versionNumber: number }>();
  if (templateIds.length === 0) return out;
  const rows = await db
    .select({ id: noteTemplateVersions.id, templateId: noteTemplateVersions.templateId, versionNumber: noteTemplateVersions.versionNumber, status: noteTemplateVersions.status })
    .from(noteTemplateVersions)
    .where(inArray(noteTemplateVersions.templateId, templateIds));
  for (const r of rows) {
    if (r.status !== "published") continue;
    const had = out.get(r.templateId);
    if (!had || had.versionNumber < r.versionNumber) out.set(r.templateId, { id: r.id, versionNumber: r.versionNumber });
  }
  return out;
}

export async function draftVersions(db: Db, templateIds: string[]) {
  const out = new Map<string, { id: string; versionNumber: number }>();
  if (templateIds.length === 0) return out;
  const rows = await db
    .select({ id: noteTemplateVersions.id, templateId: noteTemplateVersions.templateId, versionNumber: noteTemplateVersions.versionNumber })
    .from(noteTemplateVersions)
    .where(and(inArray(noteTemplateVersions.templateId, templateIds), eq(noteTemplateVersions.status, "draft")));
  for (const r of rows) out.set(r.templateId, { id: r.id, versionNumber: r.versionNumber });
  return out;
}

