import type { Db } from "@nmbm/db";
import { roles, staffInviteRoles, staffInvites, userRoles, users } from "@nmbm/db";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { conflict, notFound } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { assertActorHoldsRole } from "./permissions.js";
import { openOutsideEntry, workspaceDomain } from "../../lib/outside-accounts.js";

// Staff added before their first sign-in, so they arrive with their roles
// instead of on the no-role holding page waiting for an administrator to
// notice them. Until this, an account only existed once its owner had
// signed in, and roles could only be given after that.
//
// The invite carries no secret and sends nothing: Google sign-in on the
// Workspace domain is still the only way in. All it decides is what an
// account gets the first time that address signs in.

type InviteInput = { email: string; displayName?: string | null; roleCodes: string[] };

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === "23505";
const ONE_OPEN = "That address already has an invite waiting. Edit that one instead.";

// Sign-in only ever lets in an address Google vouches for on this
// domain, or one on the outside list, so an invite for any other address
// could never be used — and would sit on the Staff page looking as if it
// might.
async function assertCanSignIn(db: Db, email: string) {
  if (await openOutsideEntry(db, email)) return;
  const domain = workspaceDomain();
  if (!domain) {
    throw conflict(
      "Google sign-in has no Workspace domain set (GOOGLE_WORKSPACE_DOMAIN), so there's no address anyone could sign in with yet.",
    );
  }
  if (email.split("@")[1] !== domain) {
    throw conflict(
      `Only ${domain} addresses can sign in, so only they can be added. Someone outside NMBM needs adding to the outside accounts list first.`,
    );
  }
}

// Case-insensitive, as sign-in matches: Jane.Doe@ and jane.doe@ are one
// person to Google.
async function accountFor(db: Db, email: string) {
  const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`);
  return user;
}

async function assertNoAccount(db: Db, email: string) {
  const user = await accountFor(db, email);
  if (user) {
    throw conflict(
      user.active
        ? `${user.email} already has an account. Give them roles on their row below.`
        : `${user.email} already has an account, which is deactivated. Reactivate it below.`,
    );
  }
}

// Every role named must exist, be in use, and carry nothing the person
// giving it can't do themselves — the same rule as giving a role to
// someone who has already signed in.
async function resolveRoles(db: Db, codes: string[], actorId: string) {
  const unique = [...new Set(codes)];
  const found = await db.select().from(roles).where(inArray(roles.code, unique));
  for (const code of unique) {
    const role = found.find((r) => r.code === code);
    if (!role) throw notFound(`Role not found: ${code}`);
    if (!role.active) throw conflict(`${role.label} has been retired`);
  }
  for (const role of found) await assertActorHoldsRole(db, actorId, role.id, role.label);
  return found;
}

async function loadOpenInvite(db: Db, id: string) {
  const [invite] = await db.select().from(staffInvites).where(eq(staffInvites.id, id));
  if (!invite) throw notFound("Invite not found");
  if (invite.acceptedAt) throw conflict("They've already signed in. Change their roles on their row instead.");
  if (invite.withdrawnAt) throw conflict("That invite was removed");
  return invite;
}

async function rolesOfInvite(db: Db, inviteId: string) {
  return db
    .select({ id: roles.id, code: roles.code, label: roles.label, active: roles.active })
    .from(staffInviteRoles)
    .innerJoin(roles, eq(roles.id, staffInviteRoles.roleId))
    .where(eq(staffInviteRoles.inviteId, inviteId))
    .orderBy(asc(roles.label));
}

const labels = (rs: { label: string }[]) => rs.map((r) => r.label).join(", ");

// Only the ones still waiting: a used invite is an account on the page
// already, and a removed one is in the trail.
export async function listInvites(db: Db) {
  const rows = await db
    .select({
      id: staffInvites.id,
      email: staffInvites.email,
      displayName: staffInvites.displayName,
      createdAt: staffInvites.createdAt,
      createdByName: users.displayName,
      roleCode: roles.code,
      roleLabel: roles.label,
      roleActive: roles.active,
    })
    .from(staffInvites)
    .innerJoin(users, eq(users.id, staffInvites.createdById))
    .leftJoin(staffInviteRoles, eq(staffInviteRoles.inviteId, staffInvites.id))
    .leftJoin(roles, eq(roles.id, staffInviteRoles.roleId))
    .where(and(isNull(staffInvites.acceptedAt), isNull(staffInvites.withdrawnAt)))
    .orderBy(asc(staffInvites.email), asc(roles.label));

  const byId = new Map<string, {
    id: string;
    email: string;
    displayName: string | null;
    createdAt: Date;
    createdByName: string;
    roles: { code: string; label: string; retired: boolean }[];
  }>();
  for (const row of rows) {
    const invite = byId.get(row.id) ?? {
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      createdAt: row.createdAt,
      createdByName: row.createdByName,
      roles: [],
    };
    // A role retired since the invite was made stays listed, marked, so
    // the page doesn't quietly show fewer roles than were chosen. It
    // isn't given at sign-in.
    if (row.roleCode && row.roleLabel) {
      invite.roles.push({ code: row.roleCode, label: row.roleLabel, retired: !row.roleActive });
    }
    byId.set(row.id, invite);
  }
  return { domain: workspaceDomain(), invites: [...byId.values()] };
}

export async function createInvite(db: Db, input: InviteInput, actorId: string) {
  await assertCanSignIn(db, input.email);
  await assertNoAccount(db, input.email);
  const chosen = await resolveRoles(db, input.roleCodes, actorId);

  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      const [invite] = await tx
        .insert(staffInvites)
        .values({ email: input.email, displayName: input.displayName || null, createdById: actorId })
        .returning();
      await tx.insert(staffInviteRoles).values(chosen.map((r) => ({ inviteId: invite.id, roleId: r.id })));
      await writeAudit(tx, {
        actorUserId: actorId,
        action: "staff_invite.created",
        entityType: "staff_invite",
        entityId: invite.id,
        detail: `${invite.email}, before first sign-in: ${labels(chosen)}`,
      });
      return { id: invite.id, email: invite.email };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(ONE_OPEN);
    throw e;
  }
}

export async function updateInvite(
  db: Db,
  id: string,
  input: Partial<InviteInput>,
  actorId: string,
) {
  const invite = await loadOpenInvite(db, id);
  const changes: string[] = [];

  const email = input.email ?? invite.email;
  if (email !== invite.email) {
    await assertCanSignIn(db, email);
    await assertNoAccount(db, email);
    changes.push(`address ${invite.email} → ${email}`);
  }
  const displayName = input.displayName === undefined ? invite.displayName : input.displayName || null;
  if (displayName !== invite.displayName) changes.push("name");

  const current = await rolesOfInvite(db, id);
  let added: { id: string; label: string }[] = [];
  let removed: { id: string; label: string }[] = [];
  if (input.roleCodes) {
    const wanted = new Set(input.roleCodes);
    removed = current.filter((r) => !wanted.has(r.code));
    const toAdd = [...wanted].filter((code) => !current.some((r) => r.code === code));
    // Held to the giving rule only for what's being added: taking a role
    // off an invite gives nobody anything, as with revoking one.
    added = toAdd.length > 0 ? await resolveRoles(db, toAdd, actorId) : [];
    if (added.length) changes.push(`added ${labels(added)}`);
    if (removed.length) changes.push(`removed ${labels(removed)}`);
  }
  if (changes.length === 0) return { id, email: invite.email };

  try {
    await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      await tx
        .update(staffInvites)
        .set({ email, displayName, updatedById: actorId, updatedAt: new Date() })
        .where(eq(staffInvites.id, id));
      if (removed.length) {
        // The rows say what the invite will give, nothing more; what it
        // used to say is in the trail below.
        await tx.delete(staffInviteRoles).where(
          and(eq(staffInviteRoles.inviteId, id), inArray(staffInviteRoles.roleId, removed.map((r) => r.id))),
        );
      }
      if (added.length) {
        await tx.insert(staffInviteRoles).values(added.map((r) => ({ inviteId: id, roleId: r.id })));
      }
      await writeAudit(tx, {
        actorUserId: actorId,
        action: "staff_invite.updated",
        entityType: "staff_invite",
        entityId: id,
        detail: `${email}: ${changes.join("; ")}`,
      });
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(ONE_OPEN);
    throw e;
  }
  return { id, email };
}

export async function withdrawInvite(db: Db, id: string, actorId: string) {
  const invite = await loadOpenInvite(db, id);
  await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    await tx
      .update(staffInvites)
      .set({ withdrawnAt: new Date(), withdrawnById: actorId })
      .where(eq(staffInvites.id, id));
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "staff_invite.withdrawn",
      entityType: "staff_invite",
      entityId: id,
      detail: invite.email,
    });
  });
  return { withdrawn: invite.email };
}

/* ------------------------------------------------------------------ *
 * At sign-in. Called by the auth plugin, Google and dev sign-in both,
 * once the address is known to be one that may sign in.
 * ------------------------------------------------------------------ */

export async function findOrProvisionUser(db: Db, rawEmail: string, displayName: string) {
  const email = rawEmail.trim().toLowerCase();
  const existing = await accountFor(db, email);
  if (existing) return { user: existing, created: false };

  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    // Locked, so two first sign-ins at once can't both use it: the
    // second waits, then finds it taken and the account already made.
    const [invite] = await tx
      .select()
      .from(staffInvites)
      .where(and(eq(staffInvites.email, email), isNull(staffInvites.acceptedAt), isNull(staffInvites.withdrawnAt)))
      .for("update");

    const [created] = await tx
      .insert(users)
      .values({ email: rawEmail, displayName: displayName || invite?.displayName || rawEmail })
      .onConflictDoNothing({ target: users.email })
      .returning();
    if (!created) {
      const [raced] = await tx.select().from(users).where(eq(users.email, rawEmail));
      return { user: raced, created: false };
    }

    if (!invite) {
      // Anyone in NMBM's Workspace can get this far, and arrives with no
      // role and therefore no access. They see a holding page until an
      // administrator gives them one — see the Staff page.
      await writeAudit(tx, {
        actorUserId: created.id,
        action: "user.provisioned",
        entityType: "user",
        entityId: created.id,
        detail: "first sign-in; no role assigned",
      });
      return { user: created, created: true };
    }

    const inviteRoles = await rolesOfInvite(tx, invite.id);
    // A role retired after the invite was made gives nothing now, as it
    // would give nothing to someone already holding it.
    const given = inviteRoles.filter((r) => r.active);
    const skipped = inviteRoles.filter((r) => !r.active);
    if (given.length) {
      await tx.insert(userRoles).values(given.map((r) => ({ userId: created.id, roleId: r.id })));
    }
    await tx
      .update(staffInvites)
      .set({ acceptedAt: new Date(), acceptedUserId: created.id })
      .where(eq(staffInvites.id, invite.id));

    await writeAudit(tx, {
      actorUserId: created.id,
      action: "user.provisioned",
      entityType: "user",
      entityId: created.id,
      detail:
        `first sign-in; roles from the invite: ${given.length ? labels(given) : "none"}` +
        (skipped.length ? ` (not given, retired since: ${labels(skipped)})` : ""),
    });
    // Each grant in the trail under whoever last settled the invite's
    // roles, so "who gave them this role" has an answer of the same kind
    // as for a grant made on their row.
    for (const role of given) {
      await writeAudit(tx, {
        actorUserId: invite.updatedById ?? invite.createdById,
        action: "user.role_granted",
        entityType: "user",
        entityId: created.id,
        detail: `${role.label} given to ${created.email} (added before first sign-in)`,
      });
    }
    await writeAudit(tx, {
      actorUserId: created.id,
      action: "staff_invite.accepted",
      entityType: "staff_invite",
      entityId: invite.id,
      detail: created.email,
    });
    return { user: created, created: true };
  });
}
