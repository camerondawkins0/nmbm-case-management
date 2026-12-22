import crypto from "node:crypto";
import type { Db } from "@nmbm/db";
import { assessmentKioskSessions, assessments, episodes, intakes, kioskCodeMisses } from "@nmbm/db";
import { and, count, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  KIOSK_CODE_ALPHABET,
  KIOSK_CODE_LENGTH,
  KIOSK_LOCKOUT_MINUTES,
  KIOSK_MAX_MISSES_OVERALL,
  KIOSK_MAX_MISSES_PER_ADDRESS,
  type FormFileInput,
  type KioskState,
} from "@nmbm/shared";
import { AppError, conflict } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { getSetting } from "../../lib/settings.js";
import * as service from "./service.js";
import * as files from "./files.js";
import { formForParticipant } from "./links.js";
import * as intakeForms from "../intake-forms/service.js";
import type { StorageProvider } from "../../lib/storage.js";

/*
 * The kiosk (M13). A participant fills in one form on a tablet at NMBM.
 *
 * The isolation is the server's, not the screen's:
 *  - The tablet never holds a staff session. Entering a code signs out
 *    any staff session in that browser before anything else happens, so
 *    a worker who hands over their own device hands over nothing else.
 *  - The kiosk's routes read only their own cookie, scoped to /api/kiosk,
 *    whose hash names one session on one assessment. No route takes an
 *    id: there is nothing to point at another record with.
 *  - Nothing about the person crosses: the form's name, its questions
 *    and the answers so far (formForParticipant, shared with the link).
 *  - Submitting, the participant stopping, the worker ending it, a new
 *    code, or the tablet sitting idle all leave the cookie worthless.
 *
 * The form itself is an ordinary 'self' assessment, so the participant's
 * answers are theirs under exactly the rules a link follows: staff can't
 * edit them, and completing files them with no staff member named.
 *
 * A session can open an intake instead (migration 0033): the same code,
 * cookie and lockout, the intake form in place of the form. Exactly one
 * of assessment_id and intake_id is set.
 */

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

// Every way a code can fail looks the same at the tablet — mistyped,
// used, replaced, expired, or the form closed — so a guess learns
// nothing. The record tells the worker which.
const NO_SUCH_CODE =
  "That code isn't working. Check it with the staff member who gave it to you, or ask them for a new one.";
const codeRefused = () => new AppError(404, "kiosk_code", NO_SUCH_CODE);
const locked = () =>
  new AppError(401, "kiosk_locked", "This kiosk session has ended. Ask a staff member for a new code to carry on.");

function newCode() {
  let code = "";
  for (let i = 0; i < KIOSK_CODE_LENGTH; i++) code += KIOSK_CODE_ALPHABET[crypto.randomInt(KIOSK_CODE_ALPHABET.length)];
  return code;
}

export type IssuedKioskCode = { code: string; codeExpiresAt: Date };
type KioskTarget = { assessmentId: string } | { intakeId: string };

const targetColumn = (target: KioskTarget) =>
  "assessmentId" in target
    ? eq(assessmentKioskSessions.assessmentId, target.assessmentId)
    : eq(assessmentKioskSessions.intakeId, target.intakeId);

/* ------------------------------------------------------------------ *
 * Staff side.
 * ------------------------------------------------------------------ */

// The code exists in plain form only in this response. The worker reads
// it out or types it in; the database keeps a hash.
async function issue(db: Db, target: KioskTarget, actorId: string): Promise<IssuedKioskCode & KioskTarget> {
  const minutes = await getSetting(db, "kiosk_code_minutes");
  const codeExpiresAt = new Date(Date.now() + minutes * 60_000);
  await db
    .update(assessmentKioskSessions)
    .set({ endedAt: new Date(), endedById: actorId, accessHash: null })
    .where(
      and(targetColumn(target), isNull(assessmentKioskSessions.endedAt), isNull(assessmentKioskSessions.submittedAt)),
    );
  // A clash with another unused code is a 1-in-hundreds-of-millions
  // event; draw again rather than hand out a code that names two forms.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode();
    const inserted = await db
      .insert(assessmentKioskSessions)
      .values({ ...target, codeHash: sha256(code), createdById: actorId, codeExpiresAt })
      .onConflictDoNothing()
      .returning({ id: assessmentKioskSessions.id });
    if (inserted.length > 0) return { ...target, code, codeExpiresAt };
  }
  throw conflict("Couldn't make a kiosk code just now. Try again.");
}

export async function startOnKiosk(db: Db, participantId: string, formId: string, actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const row = await service.start(tx, participantId, { formId, mode: "self" }, actorId);
    const issued = await issue(tx, { assessmentId: row.id }, actorId);
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "assessment.kiosk_code_issued",
      entityType: "participant",
      entityId: participantId,
    });
    return issued;
  });
}

// A new code for a form the participant is already filling in — the
// tablet locked, they want to carry on later, or a link-started form
// they'd rather finish here. Answers so far stay.
export async function reissue(db: Db, assessmentId: string, actorId: string) {
  const row = await service.find(db, assessmentId);
  if (row.mode !== "self") throw conflict("Only a form the participant fills in themselves can go on the kiosk");
  if (row.status !== "in_progress") throw conflict("This form is no longer open");
  const [episode] = await db.select().from(episodes).where(eq(episodes.id, row.episodeId));
  if (episode?.status !== "open") throw conflict("The enrollment this form belongs to has closed");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const issued = await issue(tx, { assessmentId }, actorId);
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "assessment.kiosk_code_issued",
      entityType: "participant",
      entityId: row.participantId,
      detail: "to carry on",
    });
    return issued;
  });
}

// Ends whatever kiosk session the target has open; how many it ended.
async function endOpen(db: Db, target: KioskTarget, actorId: string) {
  const ended = await db
    .update(assessmentKioskSessions)
    .set({ endedAt: new Date(), endedById: actorId, accessHash: null })
    .where(and(targetColumn(target), isNull(assessmentKioskSessions.endedAt), isNull(assessmentKioskSessions.submittedAt)))
    .returning({ id: assessmentKioskSessions.id });
  return ended.length;
}

export async function end(db: Db, assessmentId: string, actorId: string) {
  const row = await service.find(db, assessmentId);
  if ((await endOpen(db, { assessmentId }, actorId)) === 0) throw conflict("This form isn't on the kiosk");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "assessment.kiosk_ended",
    entityType: "participant",
    entityId: row.participantId,
  });
  return { ended: true };
}

export type KioskStatus = { state: KioskState; codeExpiresAt: Date; startedAt: Date | null };

function stateOf(s: typeof assessmentKioskSessions.$inferSelect, now: number): KioskState {
  if (s.submittedAt) return "submitted";
  if (s.endedAt) return "ended";
  if (!s.startedAt) return s.codeExpiresAt.getTime() <= now ? "code_expired" : "waiting";
  return s.accessHash && s.accessExpiresAt && s.accessExpiresAt.getTime() > now ? "in_use" : "timed_out";
}

// What the record shows about a form's kiosk session — only the newest
// counts; older ones were replaced.
export async function kioskStates(db: Db, assessmentIds: string[]) {
  return statesBy(db, "assessmentId", assessmentIds);
}

export async function intakeKioskStates(db: Db, intakeIds: string[]) {
  return statesBy(db, "intakeId", intakeIds);
}

async function statesBy(db: Db, key: "assessmentId" | "intakeId", ids: string[]) {
  const result = new Map<string, KioskStatus>();
  if (ids.length === 0) return result;
  const rows = await db
    .select()
    .from(assessmentKioskSessions)
    .where(inArray(assessmentKioskSessions[key], ids))
    .orderBy(desc(assessmentKioskSessions.createdAt));
  const now = Date.now();
  for (const s of rows) {
    const id = s[key]!;
    if (result.has(id)) continue;
    result.set(id, { state: stateOf(s, now), codeExpiresAt: s.codeExpiresAt, startedAt: s.startedAt });
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * Staff side, for an intake.
 * ------------------------------------------------------------------ */

// Inside the admission or readmission that opened the intake.
export async function issueForIntake(tx: Db, intakeId: string, participantId: string, actorId: string) {
  const issued = await issue(tx, { intakeId }, actorId);
  await writeAudit(tx, {
    actorUserId: actorId,
    action: "intake.kiosk_code_issued",
    entityType: "participant",
    entityId: participantId,
  });
  return { code: issued.code, codeExpiresAt: issued.codeExpiresAt };
}

async function openIntake(db: Db, intakeId: string) {
  const intake = await intakeForms.findIntake(db, intakeId);
  if (intake.completedAt) throw conflict("This intake has already been finished");
  const [episode] = await db.select().from(episodes).where(eq(episodes.id, intake.episodeId));
  if (episode?.status !== "open") throw conflict("The enrollment this intake belongs to has closed");
  return intake;
}

// A new code for an intake under way: the tablet locked, or one sent as
// a link they'd rather finish here. Answers so far stay.
export async function reissueForIntake(db: Db, intakeId: string, actorId: string) {
  const intake = await openIntake(db, intakeId);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    if (intake.mode !== "self") await tx.update(intakes).set({ mode: "self" }).where(eq(intakes.id, intakeId));
    return issueForIntake(tx, intakeId, intake.participantId, actorId);
  });
}

export async function endForIntake(db: Db, intakeId: string, actorId: string) {
  const intake = await intakeForms.findIntake(db, intakeId);
  if ((await endOpen(db, { intakeId }, actorId)) === 0) throw conflict("This intake isn't on the kiosk");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "intake.kiosk_ended",
    entityType: "participant",
    entityId: intake.participantId,
  });
  return { ended: true };
}

// Staff finishing the intake themselves: the tablet stops working on it.
export async function endIntakeQuietly(tx: Db, intakeId: string, actorId: string) {
  return endOpen(tx, { intakeId }, actorId);
}

/* ------------------------------------------------------------------ *
 * The tablet's side. Nothing here knows who is asking beyond the code,
 * then the cookie the code earned.
 * ------------------------------------------------------------------ */

// Codes are short enough to type, so guessing is held back by counting
// misses — per address, and overall so that many addresses gain
// nothing. Overall can lock the kiosk for everyone for a while: a worker
// can still sit with the client and fill the form in with them, which is
// a better failure than a guessed code landing on somebody's record.
async function guardMisses(db: Db, address: string) {
  const since = sql`now() - make_interval(mins => ${KIOSK_LOCKOUT_MINUTES})`;
  const [mine] = await db
    .select({ n: count() })
    .from(kioskCodeMisses)
    .where(and(eq(kioskCodeMisses.address, address), gt(kioskCodeMisses.at, since)));
  const [all] = await db.select({ n: count() }).from(kioskCodeMisses).where(gt(kioskCodeMisses.at, since));
  if (mine.n >= KIOSK_MAX_MISSES_PER_ADDRESS || all.n >= KIOSK_MAX_MISSES_OVERALL) {
    throw new AppError(
      429,
      "kiosk_too_many",
      `Too many codes that didn't work. Wait ${KIOSK_LOCKOUT_MINUTES} minutes, or ask a staff member to help you fill in the form with them.`,
    );
  }
}

// What a session opens, with whether it's still open to the
// participant: a form in progress, or an intake not yet finished, in a
// stay that's open. Read through the session's own target column, so a
// session can only ever reach the one thing it names.
async function targetOf(db: Db, session: typeof assessmentKioskSessions.$inferSelect) {
  if (session.assessmentId) {
    const [row] = await db
      .select({ assessment: assessments, episodeStatus: episodes.status })
      .from(assessments)
      .innerJoin(episodes, eq(episodes.id, assessments.episodeId))
      .where(eq(assessments.id, session.assessmentId));
    if (!row) return null;
    return {
      assessment: row.assessment,
      intake: null,
      participantId: row.assessment.participantId,
      open: row.assessment.status === "in_progress" && row.episodeStatus === "open",
    };
  }
  const [row] = await db
    .select({ intake: intakes, episodeStatus: episodes.status })
    .from(intakes)
    .innerJoin(episodes, eq(episodes.id, intakes.episodeId))
    .where(eq(intakes.id, session.intakeId!));
  if (!row) return null;
  return {
    assessment: null,
    intake: row.intake,
    participantId: row.intake.participantId,
    open: row.intake.completedAt === null && row.episodeStatus === "open",
  };
}

export async function redeem(db: Db, rawCode: string, address: string) {
  await guardMisses(db, address);
  const [session] = await db
    .select()
    .from(assessmentKioskSessions)
    .where(
      and(
        eq(assessmentKioskSessions.codeHash, sha256(rawCode)),
        isNull(assessmentKioskSessions.startedAt),
        isNull(assessmentKioskSessions.endedAt),
        isNull(assessmentKioskSessions.submittedAt),
      ),
    );
  const target = session ? await targetOf(db, session) : null;
  const usable = session && target && session.codeExpiresAt.getTime() > Date.now() && target.open;
  if (!usable) {
    await db.insert(kioskCodeMisses).values({ address });
    throw codeRefused();
  }

  const access = crypto.randomBytes(32).toString("base64url");
  const idle = await getSetting(db, "kiosk_idle_minutes");
  // Conditional on still being unused: two tablets typing the same code
  // at once get one session between them, not one each.
  const [taken] = await db
    .update(assessmentKioskSessions)
    .set({
      startedAt: new Date(),
      accessHash: sha256(access),
      accessExpiresAt: new Date(Date.now() + idle * 60_000),
    })
    .where(and(eq(assessmentKioskSessions.id, session.id), isNull(assessmentKioskSessions.startedAt)))
    .returning({ id: assessmentKioskSessions.id });
  if (!taken) throw codeRefused();
  await writeAudit(db, {
    actorUserId: null,
    action: target.intake ? "intake.kiosk_started" : "assessment.kiosk_started",
    entityType: "participant",
    entityId: target.participantId,
  });
  return { access, idleMinutes: idle };
}

// The cookie names one open session on one open form or intake, and is
// good for the idle window from its last use. `uploading`: the intake was
// just submitted from this session and its files are on their way, the
// one thing a finished intake's session is still good for.
async function withAccess(db: Db, access: string | undefined, uploading = false) {
  if (!access) throw locked();
  const [session] = await db
    .select()
    .from(assessmentKioskSessions)
    .where(eq(assessmentKioskSessions.accessHash, sha256(access)));
  const target = session ? await targetOf(db, session) : null;
  const stillOpen = uploading ? target?.intake?.completedAt != null : target?.open;
  if (
    !session ||
    !target ||
    !stillOpen ||
    session.endedAt ||
    session.submittedAt ||
    !session.accessExpiresAt ||
    session.accessExpiresAt.getTime() <= Date.now()
  ) {
    throw locked();
  }
  const idle = await getSetting(db, "kiosk_idle_minutes");
  await db
    .update(assessmentKioskSessions)
    .set({ accessExpiresAt: new Date(Date.now() + idle * 60_000) })
    .where(eq(assessmentKioskSessions.id, session.id));
  return { session, ...target, idleMinutes: idle };
}

export async function view(db: Db, access: string | undefined) {
  const { assessment, intake, idleMinutes } = await withAccess(db, access);
  if (intake) return { ...(await intakeForms.participantForm(db, intake)), idleMinutes };
  return { kind: "form" as const, ...(await formForParticipant(db, assessment!)), idleMinutes };
}

export async function save(db: Db, access: string | undefined, patch: Record<string, unknown>) {
  const { assessment, intake } = await withAccess(db, access);
  if (intake) return intakeForms.participantSave(db, intake, patch);
  const saved = await service.saveAnswers(db, assessment!.id, patch, null);
  return { answers: saved.answers };
}

// Files on a form, as on the link (links.ts).
export async function requestFile(db: Db, storage: StorageProvider, access: string | undefined, input: FormFileInput) {
  const { assessment } = await withAccess(db, access);
  if (!assessment) throw notThisKind();
  return files.requestUpload(db, storage, assessment.id, input, null);
}

export async function confirmFile(db: Db, storage: StorageProvider, access: string | undefined, documentId: string) {
  const { assessment } = await withAccess(db, access);
  if (!assessment) throw notThisKind();
  const { status: _s, ...file } = await files.confirmUpload(db, storage, assessment.id, documentId, null);
  return file;
}

export async function removeFile(db: Db, access: string | undefined, documentId: string) {
  const { assessment } = await withAccess(db, access);
  if (!assessment) throw notThisKind();
  return files.remove(db, assessment.id, documentId, null);
}

const notThisKind = () => conflict("This kiosk session isn't for that. Ask a staff member for help.");

// An intake is finished in two steps: submit files it and hands back
// upload links, the tablet sends the files, then finishUploads checks
// them in and ends the session.
export async function submitIntake(
  db: Db,
  storage: StorageProvider,
  access: string | undefined,
  body: Parameters<typeof intakeForms.participantSubmit>[3],
) {
  const { intake } = await withAccess(db, access);
  if (!intake) throw notThisKind();
  return intakeForms.participantSubmit(db, storage, intake, body, "by the participant on the kiosk");
}

export async function finishIntake(db: Db, storage: StorageProvider, access: string | undefined) {
  const { intake, session } = await withAccess(db, access, true);
  // Only an intake just submitted gets this far (withAccess with
  // `uploading`): a form's session or link is refused there.
  const result = await intakeForms.participantFinishUploads(db, storage, intake!.id);
  await db
    .update(assessmentKioskSessions)
    .set({ submittedAt: new Date(), accessHash: null })
    .where(eq(assessmentKioskSessions.id, session.id));
  return { submitted: true, ...result };
}

export async function submit(db: Db, access: string | undefined) {
  const { assessment, session } = await withAccess(db, access);
  if (!assessment) throw notThisKind();
  await service.complete(db, assessment.id, null);
  await db
    .update(assessmentKioskSessions)
    .set({ submittedAt: new Date(), accessHash: null })
    .where(eq(assessmentKioskSessions.id, session.id));
  return { submitted: true };
}

// The participant stops partway, or the tablet locks itself. Answers so
// far are kept; carrying on takes a new code from the worker. Refusing
// nothing: stopping a session that's already over is still stopped.
export async function leave(db: Db, access: string | undefined) {
  if (!access) return { ended: true };
  const [ended] = await db
    .update(assessmentKioskSessions)
    .set({ endedAt: new Date(), accessHash: null })
    .where(
      and(
        eq(assessmentKioskSessions.accessHash, sha256(access)),
        isNull(assessmentKioskSessions.endedAt),
        isNull(assessmentKioskSessions.submittedAt),
      ),
    )
    .returning({ assessmentId: assessmentKioskSessions.assessmentId, intakeId: assessmentKioskSessions.intakeId });
  if (ended) {
    const participantId = ended.assessmentId
      ? (await service.find(db, ended.assessmentId)).participantId
      : (await intakeForms.findIntake(db, ended.intakeId!)).participantId;
    await writeAudit(db, {
      actorUserId: null,
      action: ended.intakeId ? "intake.kiosk_ended" : "assessment.kiosk_ended",
      entityType: "participant",
      entityId: participantId,
      detail: "stopped at the kiosk",
    });
  }
  return { ended: true };
}
