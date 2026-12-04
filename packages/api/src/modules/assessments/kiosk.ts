import crypto from "node:crypto";
import type { Db } from "@nmbm/db";
import { assessmentKioskSessions, assessments, episodes, kioskCodeMisses } from "@nmbm/db";
import { and, count, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  KIOSK_CODE_ALPHABET,
  KIOSK_CODE_LENGTH,
  KIOSK_LOCKOUT_MINUTES,
  KIOSK_MAX_MISSES_OVERALL,
  KIOSK_MAX_MISSES_PER_ADDRESS,
  type KioskState,
} from "@nmbm/shared";
import { AppError, conflict } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { getSetting } from "../../lib/settings.js";
import * as service from "./service.js";
import { formForParticipant } from "./links.js";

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

export type IssuedKioskCode = { assessmentId: string; code: string; codeExpiresAt: Date };

/* ------------------------------------------------------------------ *
 * Staff side.
 * ------------------------------------------------------------------ */

// The code exists in plain form only in this response. The worker reads
// it out or types it in; the database keeps a hash.
async function issue(db: Db, assessmentId: string, actorId: string): Promise<IssuedKioskCode> {
  const minutes = await getSetting(db, "kiosk_code_minutes");
  const codeExpiresAt = new Date(Date.now() + minutes * 60_000);
  await db
    .update(assessmentKioskSessions)
    .set({ endedAt: new Date(), endedById: actorId, accessHash: null })
    .where(
      and(
        eq(assessmentKioskSessions.assessmentId, assessmentId),
        isNull(assessmentKioskSessions.endedAt),
        isNull(assessmentKioskSessions.submittedAt),
      ),
    );
  // A clash with another unused code is a 1-in-hundreds-of-millions
  // event; draw again rather than hand out a code that names two forms.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode();
    const inserted = await db
      .insert(assessmentKioskSessions)
      .values({ assessmentId, codeHash: sha256(code), createdById: actorId, codeExpiresAt })
      .onConflictDoNothing()
      .returning({ id: assessmentKioskSessions.id });
    if (inserted.length > 0) return { assessmentId, code, codeExpiresAt };
  }
  throw conflict("Couldn't make a kiosk code just now. Try again.");
}

export async function startOnKiosk(db: Db, participantId: string, formId: string, actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const row = await service.start(tx, participantId, { formId, mode: "self" }, actorId);
    const issued = await issue(tx, row.id, actorId);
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
    const issued = await issue(tx, assessmentId, actorId);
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

export async function end(db: Db, assessmentId: string, actorId: string) {
  const row = await service.find(db, assessmentId);
  const ended = await db
    .update(assessmentKioskSessions)
    .set({ endedAt: new Date(), endedById: actorId, accessHash: null })
    .where(
      and(
        eq(assessmentKioskSessions.assessmentId, assessmentId),
        isNull(assessmentKioskSessions.endedAt),
        isNull(assessmentKioskSessions.submittedAt),
      ),
    )
    .returning({ id: assessmentKioskSessions.id });
  if (ended.length === 0) throw conflict("This form isn't on the kiosk");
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
  const result = new Map<string, KioskStatus>();
  if (assessmentIds.length === 0) return result;
  const rows = await db
    .select()
    .from(assessmentKioskSessions)
    .where(inArray(assessmentKioskSessions.assessmentId, assessmentIds))
    .orderBy(desc(assessmentKioskSessions.createdAt));
  const now = Date.now();
  for (const s of rows) {
    if (result.has(s.assessmentId)) continue;
    result.set(s.assessmentId, { state: stateOf(s, now), codeExpiresAt: s.codeExpiresAt, startedAt: s.startedAt });
  }
  return result;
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

export async function redeem(db: Db, rawCode: string, address: string) {
  await guardMisses(db, address);
  const [row] = await db
    .select({ session: assessmentKioskSessions, assessment: assessments, episodeStatus: episodes.status })
    .from(assessmentKioskSessions)
    .innerJoin(assessments, eq(assessments.id, assessmentKioskSessions.assessmentId))
    .innerJoin(episodes, eq(episodes.id, assessments.episodeId))
    .where(
      and(
        eq(assessmentKioskSessions.codeHash, sha256(rawCode)),
        isNull(assessmentKioskSessions.startedAt),
        isNull(assessmentKioskSessions.endedAt),
        isNull(assessmentKioskSessions.submittedAt),
      ),
    );
  const usable =
    row &&
    row.session.codeExpiresAt.getTime() > Date.now() &&
    row.assessment.status === "in_progress" &&
    row.episodeStatus === "open";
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
    .where(and(eq(assessmentKioskSessions.id, row.session.id), isNull(assessmentKioskSessions.startedAt)))
    .returning({ id: assessmentKioskSessions.id });
  if (!taken) throw codeRefused();
  await writeAudit(db, {
    actorUserId: null,
    action: "assessment.kiosk_started",
    entityType: "participant",
    entityId: row.assessment.participantId,
  });
  return { access, idleMinutes: idle };
}

// The cookie names one open session on one open form, and is good for
// the idle window from its last use.
async function withAccess(db: Db, access: string | undefined) {
  if (!access) throw locked();
  const [row] = await db
    .select({ session: assessmentKioskSessions, assessment: assessments, episodeStatus: episodes.status })
    .from(assessmentKioskSessions)
    .innerJoin(assessments, eq(assessments.id, assessmentKioskSessions.assessmentId))
    .innerJoin(episodes, eq(episodes.id, assessments.episodeId))
    .where(eq(assessmentKioskSessions.accessHash, sha256(access)));
  if (
    !row ||
    row.session.endedAt ||
    row.session.submittedAt ||
    !row.session.accessExpiresAt ||
    row.session.accessExpiresAt.getTime() <= Date.now() ||
    row.assessment.status !== "in_progress" ||
    row.episodeStatus !== "open"
  ) {
    throw locked();
  }
  const idle = await getSetting(db, "kiosk_idle_minutes");
  await db
    .update(assessmentKioskSessions)
    .set({ accessExpiresAt: new Date(Date.now() + idle * 60_000) })
    .where(eq(assessmentKioskSessions.id, row.session.id));
  return { ...row, idleMinutes: idle };
}

export async function view(db: Db, access: string | undefined) {
  const { assessment, idleMinutes } = await withAccess(db, access);
  return { ...(await formForParticipant(db, assessment)), idleMinutes };
}

export async function save(db: Db, access: string | undefined, patch: Record<string, unknown>) {
  const { assessment } = await withAccess(db, access);
  const saved = await service.saveAnswers(db, assessment.id, patch, null);
  return { answers: saved.answers };
}

export async function submit(db: Db, access: string | undefined) {
  const { assessment, session } = await withAccess(db, access);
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
    .returning({ assessmentId: assessmentKioskSessions.assessmentId });
  if (ended) {
    const row = await service.find(db, ended.assessmentId);
    await writeAudit(db, {
      actorUserId: null,
      action: "assessment.kiosk_ended",
      entityType: "participant",
      entityId: row.participantId,
      detail: "stopped at the kiosk",
    });
  }
  return { ended: true };
}
