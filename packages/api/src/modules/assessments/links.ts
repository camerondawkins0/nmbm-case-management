import crypto from "node:crypto";
import { promisify } from "node:util";
import type { Db } from "@nmbm/db";
import { assessmentForms, assessmentFormVersions, assessmentLinks, assessments, episodes, intakes } from "@nmbm/db";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  type Answers,
  type FormFileInput,
  todayInOrg,
  SELF_SERVE_IDLE_MINUTES,
  SELF_SERVE_MAX_ATTEMPTS,
  SELF_SERVE_PASSCODE_LENGTH,
} from "@nmbm/shared";
import { AppError, conflict } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { getSetting } from "../../lib/settings.js";
import * as service from "./service.js";
import * as files from "./files.js";
import * as intakeForms from "../intake-forms/service.js";
import type { StorageProvider } from "../../lib/storage.js";

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: string, len: number) => Promise<Buffer>;

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

function sameHex(a: string, b: string) {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Everything a participant can be told when a link doesn't work. Which
// of expired, revoked, used, locked or never-existed it was is for the
// case manager to see on the record, not for whoever holds the link.
const GONE = "This link isn't working any more. Ask your case manager for a new one.";
const gone = () => new AppError(404, "link_gone", GONE);
const needsPasscode = () =>
  new AppError(401, "passcode_required", "Enter your passcode to carry on.");

export type IssuedLink = { token: string; passcode: string; expiresAt: Date };
// A link opens a form or, since migration 0033, an intake: exactly one.
type LinkTarget = { assessmentId: string } | { intakeId: string };
const targetColumn = (target: LinkTarget) =>
  "assessmentId" in target
    ? eq(assessmentLinks.assessmentId, target.assessmentId)
    : eq(assessmentLinks.intakeId, target.intakeId);

/* ------------------------------------------------------------------ *
 * Staff side.
 * ------------------------------------------------------------------ */

// The link's secret and the passcode exist in plain form only in this
// response. The case manager passes them on; the database keeps hashes,
// so neither can be read back out of it later — a lost passcode means a
// new link.
async function issue(db: Db, target: LinkTarget, actorId: string): Promise<IssuedLink & LinkTarget> {
  const token = crypto.randomBytes(32).toString("base64url");
  const passcode = String(crypto.randomInt(0, 10 ** SELF_SERVE_PASSCODE_LENGTH)).padStart(
    SELF_SERVE_PASSCODE_LENGTH,
    "0",
  );
  const salt = crypto.randomBytes(16).toString("hex");
  const days = await getSetting(db, "self_serve_link_days");
  const expiresAt = new Date(Date.now() + days * 86_400_000);

  await db
    .update(assessmentLinks)
    .set({ revokedAt: new Date(), revokedById: actorId, accessHash: null })
    .where(and(targetColumn(target), isNull(assessmentLinks.revokedAt)));
  await db.insert(assessmentLinks).values({
    ...target,
    tokenHash: sha256(token),
    passcodeHash: (await scrypt(passcode, salt, 32)).toString("hex"),
    passcodeSalt: salt,
    createdById: actorId,
    expiresAt,
  });
  return { ...target, token, passcode, expiresAt };
}

export async function sendToParticipant(db: Db, participantId: string, formId: string, actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const row = await service.start(tx, participantId, { formId, mode: "self" }, actorId);
    const link = await issue(tx, { assessmentId: row.id }, actorId);
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "assessment.link_issued",
      entityType: "participant",
      entityId: participantId,
      detail: `expires ${todayInOrg(link.expiresAt)}`,
    });
    return link;
  });
}

// A new link and passcode for the same form — the participant lost the
// passcode, the link expired, or it locked. Answers given so far stay.
export async function reissue(db: Db, assessmentId: string, actorId: string) {
  const row = await service.find(db, assessmentId);
  if (row.mode !== "self") throw conflict("Only a form the participant fills in themselves has a link");
  if (row.status !== "in_progress") throw conflict("This form is no longer open");
  const [episode] = await db.select().from(episodes).where(eq(episodes.id, row.episodeId));
  if (episode?.status !== "open") throw conflict("The enrollment this form belongs to has closed");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const link = await issue(tx, { assessmentId }, actorId);
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "assessment.link_reissued",
      entityType: "participant",
      entityId: row.participantId,
      detail: `expires ${todayInOrg(link.expiresAt)}`,
    });
    return link;
  });
}

async function revokeOpen(db: Db, target: LinkTarget, actorId: string) {
  const revoked = await db
    .update(assessmentLinks)
    .set({ revokedAt: new Date(), revokedById: actorId, accessHash: null })
    .where(and(targetColumn(target), isNull(assessmentLinks.revokedAt), isNull(assessmentLinks.submittedAt)))
    .returning({ id: assessmentLinks.id });
  return revoked.length;
}

export async function revoke(db: Db, assessmentId: string, actorId: string) {
  const row = await service.find(db, assessmentId);
  if ((await revokeOpen(db, { assessmentId }, actorId)) === 0) throw conflict("There's no working link for this form");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "assessment.link_revoked",
    entityType: "participant",
    entityId: row.participantId,
  });
  return { revoked: true };
}

export type LinkState = "live" | "locked" | "expired" | "revoked" | "submitted";

// What the record shows about a self-serve form's link: whether the
// participant can still get in, and whether they have yet. Only the
// newest link counts — older ones were replaced.
export async function linkStates(db: Db, assessmentIds: string[]) {
  return statesBy(db, "assessmentId", assessmentIds);
}

export async function intakeLinkStates(db: Db, intakeIds: string[]) {
  return statesBy(db, "intakeId", intakeIds);
}

async function statesBy(db: Db, key: "assessmentId" | "intakeId", ids: string[]) {
  const result = new Map<string, { state: LinkState; expiresAt: Date; openedAt: Date | null }>();
  if (ids.length === 0) return result;
  const rows = await db
    .select()
    .from(assessmentLinks)
    .where(inArray(assessmentLinks[key], ids))
    .orderBy(desc(assessmentLinks.createdAt));
  const now = Date.now();
  for (const link of rows) {
    const id = link[key]!;
    if (result.has(id)) continue;
    const state: LinkState = link.submittedAt
      ? "submitted"
      : link.revokedAt
        ? "revoked"
        : link.lockedAt
          ? "locked"
          : link.expiresAt.getTime() <= now
            ? "expired"
            : "live";
    result.set(id, { state, expiresAt: link.expiresAt, openedAt: link.firstOpenedAt });
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * Staff side, for an intake.
 * ------------------------------------------------------------------ */

// Inside the admission or readmission that opened the intake.
export async function issueForIntake(tx: Db, intakeId: string, participantId: string, actorId: string) {
  const link = await issue(tx, { intakeId }, actorId);
  await writeAudit(tx, {
    actorUserId: actorId,
    action: "intake.link_issued",
    entityType: "participant",
    entityId: participantId,
    detail: `expires ${todayInOrg(link.expiresAt)}`,
  });
  return { token: link.token, passcode: link.passcode, expiresAt: link.expiresAt };
}

// A new link and passcode for an intake under way: lost passcode,
// expired, locked, or one started on the kiosk they'd rather finish at
// home. Answers so far stay.
export async function reissueForIntake(db: Db, intakeId: string, actorId: string) {
  const intake = await intakeForms.findIntake(db, intakeId);
  if (intake.completedAt) throw conflict("This intake has already been finished");
  const [episode] = await db.select().from(episodes).where(eq(episodes.id, intake.episodeId));
  if (episode?.status !== "open") throw conflict("The enrollment this intake belongs to has closed");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    if (intake.mode !== "self") await tx.update(intakes).set({ mode: "self" }).where(eq(intakes.id, intakeId));
    return issueForIntake(tx, intakeId, intake.participantId, actorId);
  });
}

export async function revokeForIntake(db: Db, intakeId: string, actorId: string) {
  const intake = await intakeForms.findIntake(db, intakeId);
  if ((await revokeOpen(db, { intakeId }, actorId)) === 0) throw conflict("There's no working link for this intake");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "intake.link_revoked",
    entityType: "participant",
    entityId: intake.participantId,
  });
  return { revoked: true };
}

// Staff finishing the intake themselves: the link stops working.
export async function revokeIntakeQuietly(tx: Db, intakeId: string, actorId: string) {
  return revokeOpen(tx, { intakeId }, actorId);
}

/* ------------------------------------------------------------------ *
 * The participant's side. Nothing here knows who is asking beyond the
 * link and the cookie the passcode earned, and nothing returns more
 * than the one form.
 * ------------------------------------------------------------------ */

// A link that can still be used: not replaced, revoked, locked, spent
// or expired, on a form that's still open in an enrollment that is.
// `uploading`: the intake was just submitted through this link and its
// files are on their way, the one thing a finished intake's link is
// still good for.
async function usableLink(db: Db, token: string, uploading = false) {
  const [link] = await db.select().from(assessmentLinks).where(eq(assessmentLinks.tokenHash, sha256(token)));
  if (!link || link.revokedAt || link.lockedAt || link.submittedAt || link.expiresAt.getTime() <= Date.now()) {
    throw gone();
  }
  // Read through the link's own target column, so a link only ever
  // reaches the one thing it names.
  if (link.assessmentId) {
    const [row] = await db
      .select({ assessment: assessments, episodeStatus: episodes.status })
      .from(assessments)
      .innerJoin(episodes, eq(episodes.id, assessments.episodeId))
      .where(eq(assessments.id, link.assessmentId));
    if (!row || uploading || row.assessment.status !== "in_progress" || row.episodeStatus !== "open") throw gone();
    return { link, assessment: row.assessment, intake: null, participantId: row.assessment.participantId };
  }
  const [row] = await db
    .select({ intake: intakes, episodeStatus: episodes.status })
    .from(intakes)
    .innerJoin(episodes, eq(episodes.id, intakes.episodeId))
    .where(eq(intakes.id, link.intakeId!));
  const open = uploading ? row?.intake.completedAt != null : row?.intake.completedAt === null;
  if (!row || !open || row.episodeStatus !== "open") throw gone();
  return { link, assessment: null, intake: row.intake, participantId: row.intake.participantId };
}

export async function unlock(db: Db, token: string, passcode: string) {
  const { link, participantId, intake } = await usableLink(db, token);
  const given = (await scrypt(passcode, link.passcodeSalt, 32)).toString("hex");

  if (!sameHex(given, link.passcodeHash)) {
    // Counted in the database, not from the row read above, so a burst
    // of guesses in parallel can't each see the same low count.
    const [after] = await db
      .update(assessmentLinks)
      .set({
        failedAttempts: sql`${assessmentLinks.failedAttempts} + 1`,
        lockedAt: sql`case when ${assessmentLinks.failedAttempts} + 1 >= ${SELF_SERVE_MAX_ATTEMPTS} then now() else null end`,
      })
      .where(eq(assessmentLinks.id, link.id))
      .returning();
    if (after.lockedAt) {
      await writeAudit(db, {
        actorUserId: null,
        action: intake ? "intake.link_locked" : "assessment.link_locked",
        entityType: "participant",
        entityId: participantId,
        detail: `${SELF_SERVE_MAX_ATTEMPTS} wrong passcodes`,
      });
      throw new AppError(
        423,
        "link_locked",
        "That passcode was wrong too many times, so this link has been locked. Ask your case manager for a new one.",
      );
    }
    const left = SELF_SERVE_MAX_ATTEMPTS - after.failedAttempts;
    throw new AppError(
      401,
      "wrong_passcode",
      `That passcode isn't right. ${left} ${left === 1 ? "try" : "tries"} left before the link locks.`,
    );
  }

  // One browser at a time: entering the passcode somewhere new signs
  // the previous browser out of the form.
  const access = crypto.randomBytes(32).toString("base64url");
  await db
    .update(assessmentLinks)
    .set({
      failedAttempts: 0,
      accessHash: sha256(access),
      accessExpiresAt: new Date(Date.now() + SELF_SERVE_IDLE_MINUTES * 60_000),
      firstOpenedAt: link.firstOpenedAt ?? new Date(),
    })
    .where(eq(assessmentLinks.id, link.id));
  if (!link.firstOpenedAt) {
    await writeAudit(db, {
      actorUserId: null,
      action: intake ? "intake.link_opened" : "assessment.link_opened",
      entityType: "participant",
      entityId: participantId,
    });
  }
  return access;
}

// The link and the cookie together. The link alone gets the passcode
// screen; the cookie alone is for a different path and never sent.
async function withAccess(db: Db, token: string, access: string | undefined, uploading = false) {
  const row = await usableLink(db, token, uploading);
  const { link } = row;
  if (
    !access ||
    !link.accessHash ||
    !link.accessExpiresAt ||
    link.accessExpiresAt.getTime() <= Date.now() ||
    !sameHex(sha256(access), link.accessHash)
  ) {
    throw needsPasscode();
  }
  await db
    .update(assessmentLinks)
    .set({ accessExpiresAt: new Date(Date.now() + SELF_SERVE_IDLE_MINUTES * 60_000) })
    .where(eq(assessmentLinks.id, link.id));
  return row;
}

// The form and the answers so far — and deliberately nothing about the
// person, the case manager or the record. Whoever has the link and
// passcode learns only which form it is.
export async function participantView(db: Db, token: string, access: string | undefined) {
  const { assessment, intake } = await withAccess(db, token, access);
  if (intake) return intakeForms.participantForm(db, intake);
  return { kind: "form" as const, ...(await formForParticipant(db, assessment!)) };
}

// Shared with the kiosk, so the two ways a participant reaches a form
// can't come to disclose different things.
export async function formForParticipant(
  db: Db,
  assessment: { id: string; versionId: string; answers: Answers; completedAt: Date | null },
) {
  const [version] = await db
    .select({ formName: assessmentForms.name })
    .from(assessmentFormVersions)
    .innerJoin(assessmentForms, eq(assessmentForms.id, assessmentFormVersions.formId))
    .where(eq(assessmentFormVersions.id, assessment.versionId));
  const full = await service.getVersion(db, assessment.versionId);
  return {
    formName: version.formName,
    questions: full.questions.map((q) => ({
      stableId: q.stableId,
      sortOrder: q.sortOrder,
      kind: q.kind,
      type: q.type,
      prompt: q.prompt,
      helpText: q.helpText,
      section: q.section,
      required: q.required,
      options: q.options,
      subquestions: q.subquestions,
      showIf: q.showIf,
    })),
    answers: assessment.answers,
    // What they've uploaded on this form so far, by the name it had on
    // their own device. Nothing else on the record.
    files: (await files.listFor(db, assessment)).map(({ status: _s, ...f }) => f),
  };
}

export async function participantSave(
  db: Db,
  token: string,
  access: string | undefined,
  patch: Record<string, unknown>,
) {
  const { assessment, intake } = await withAccess(db, token, access);
  if (intake) return intakeForms.participantSave(db, intake, patch);
  const saved = await service.saveAnswers(db, assessment!.id, patch, null);
  return { answers: saved.answers };
}

// A file on the participant's own form: a waiting row and a signed link,
// then checked in once it's in storage. An intake's go with its submit.
export async function participantRequestFile(
  db: Db,
  storage: StorageProvider,
  token: string,
  access: string | undefined,
  input: FormFileInput,
) {
  const { assessment } = await withAccess(db, token, access);
  if (!assessment) throw notThisKind();
  return files.requestUpload(db, storage, assessment.id, input, null);
}

export async function participantConfirmFile(
  db: Db,
  storage: StorageProvider,
  token: string,
  access: string | undefined,
  documentId: string,
) {
  const { assessment } = await withAccess(db, token, access);
  if (!assessment) throw notThisKind();
  const { status: _s, ...file } = await files.confirmUpload(db, storage, assessment.id, documentId, null);
  return file;
}

export async function participantRemoveFile(db: Db, token: string, access: string | undefined, documentId: string) {
  const { assessment } = await withAccess(db, token, access);
  if (!assessment) throw notThisKind();
  return files.remove(db, assessment.id, documentId, null);
}

const notThisKind = () => conflict("This link isn't for that. Ask your case manager for help.");

// An intake is finished in two steps, as on the kiosk: submit files it
// and hands back upload links, the browser sends the files, then
// finishIntake checks them in and spends the link.
export async function participantSubmitIntake(
  db: Db,
  storage: StorageProvider,
  token: string,
  access: string | undefined,
  body: Parameters<typeof intakeForms.participantSubmit>[3],
) {
  const { intake } = await withAccess(db, token, access);
  if (!intake) throw notThisKind();
  return intakeForms.participantSubmit(db, storage, intake, body, "by the participant from a link");
}

export async function participantFinishIntake(db: Db, storage: StorageProvider, token: string, access: string | undefined) {
  const { intake, link } = await withAccess(db, token, access, true);
  // Only an intake just submitted gets this far (withAccess with
  // `uploading`): a form's session or link is refused there.
  const result = await intakeForms.participantFinishUploads(db, storage, intake!.id);
  await db
    .update(assessmentLinks)
    .set({ submittedAt: new Date(), accessHash: null })
    .where(eq(assessmentLinks.id, link.id));
  return { submitted: true, ...result };
}

export async function participantSubmit(db: Db, token: string, access: string | undefined) {
  const { assessment, link } = await withAccess(db, token, access);
  if (!assessment) throw notThisKind();
  await service.complete(db, assessment.id, null);
  // Spent: the link stops working the moment the form is in.
  await db
    .update(assessmentLinks)
    .set({ submittedAt: new Date(), accessHash: null })
    .where(eq(assessmentLinks.id, link.id));
  return { submitted: true };
}

