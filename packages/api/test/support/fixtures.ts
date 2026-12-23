import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import { users, roles, userRoles, notes, assignments, episodes, permissions, rolePermissions, intakeForms, noteTemplates } from "@nmbm/db";
import { addDays, todayInOrg, type Payer, type Permission, type Role, type ContactResult } from "@nmbm/shared";
import { admitParticipant } from "../../src/modules/participants/intake.js";

// Every test builds the people it needs, with names nobody else uses, so
// tests don't depend on each other or on the demo seed.
let counter = 0;
export function unique(prefix = "t") {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
}

// Days counted from Long Beach's today, the day the server decides every
// date by. Counting from UTC's, "today" was already tomorrow there from 4pm
// (5pm in summer), and tests that used it failed every evening.
export function isoDaysAgo(days: number) {
  return addDays(todayInOrg(), -days);
}

export async function staff(db: Db, role: Role | null, displayName?: string) {
  const handle = unique(role ?? "norole");
  const [user] = await db
    .insert(users)
    .values({ email: `${handle}@nmbm.example.org`, displayName: displayName ?? handle })
    .returning();
  if (role) {
    const [roleRow] = await db.select().from(roles).where(eq(roles.code, role));
    await db.insert(userRoles).values({ userId: user.id, roleId: roleRow.id });
  }
  return user;
}

// Through the real intake service: the record, the open episode and the
// assignment in one transaction, as the app creates them.
export async function admit(
  db: Db,
  opts: { workerId: string; actorId: string; payer?: Payer; startDate?: string },
) {
  const { participant, episode } = await admitParticipant(
    db,
    {
      // Unique first and last names: the intake duplicate check matches on
      // date of birth plus either name, so shared ones would trip it.
      firstName: unique("F"),
      lastName: unique("P"),
      dateOfBirth: "1980-01-01",
      payer: opts.payer ?? "medi_cal",
      assignedWorkerId: opts.workerId,
      startDate: opts.startDate ?? isoDaysAgo(10),
    },
    opts.actorId,
  );
  // The template comes with the ids because every note needs one: spread
  // into a note's body, it writes a plain text note.
  return { participantId: participant.id, episodeId: episode.id, templateId: await textTemplate(db, opts.actorId) };
}

// A text template offered to everyone who writes notes, made once: for
// tests about something other than templates.
export async function textTemplate(db: Db, createdById: string) {
  const name = "Test contact note";
  const [had] = await db.select().from(noteTemplates).where(and(eq(noteTemplates.name, name), isNull(noteTemplates.retiredAt)));
  if (had) return had.id;
  const [made] = await db.insert(noteTemplates).values({ name, body: "What happened:", createdById }).returning();
  return made!.id;
}

// Contact attempts in order, a minute apart, so "consecutive" is
// unambiguous. Inserted directly because the order is the point.
export async function contacts(
  db: Db,
  target: { participantId: string; episodeId: string; authorId: string },
  results: ContactResult[],
) {
  const base = Date.now() - results.length * 60_000 - 60_000;
  for (const [i, result] of results.entries()) {
    await db.insert(notes).values({
      participantId: target.participantId,
      episodeId: target.episodeId,
      authorId: target.authorId,
      contactResult: result,
      body: `attempt ${i + 1}`,
      createdAt: new Date(base + i * 60_000),
    });
  }
}

// Moves when an assignment ended, to put a closure N days in the past
// without waiting for it.
export async function backdateAssignmentEnd(db: Db, participantId: string, daysAgo: number) {
  await db
    .update(assignments)
    .set({ endedAt: new Date(Date.now() - daysAgo * 86_400_000) })
    .where(eq(assignments.participantId, participantId));
}

// Moves when an episode ended, to put a closure months in the past.
export async function backdateEpisodeEnd(db: Db, episodeId: string, endDate: string) {
  await db.update(episodes).set({ endDate }).where(eq(episodes.id, episodeId));
}

// Somebody holding exactly these permissions, through a role made for
// the test. For rules no seeded role reaches — grants are NMBM's to
// change, so a check that the defaults happen to satisfy still needs
// proving.
export async function staffWith(db: Db, codes: Permission[]) {
  const [role] = await db.insert(roles).values({ code: unique("custom"), label: unique("Test role ") }).returning();
  for (const code of codes) {
    const [perm] = await db.select().from(permissions).where(eq(permissions.code, code));
    await db.insert(rolePermissions).values({ roleId: role.id, permissionId: perm.id });
  }
  const user = await staff(db, null);
  await db.insert(userRoles).values({ userId: user.id, roleId: role.id });
  return user;
}

// Files share one database and run in turn. Once an intake form is in
// use every admission and readmission has to come with an intake, so a
// file that publishes one retires them all when it's done, and the next
// file admits with the fixed fields as before.
export async function retireIntakeForms(db: Db) {
  await db.update(intakeForms).set({ isDefault: false });
  await db.update(intakeForms).set({ active: false });
}
