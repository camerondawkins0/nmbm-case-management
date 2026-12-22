import type { Db } from "@nmbm/db";
import { feedbackItems, feedbackRecipients, users } from "@nmbm/db";
import { and, asc, eq, isNull } from "drizzle-orm";
import { FEEDBACK_CATEGORY_LABELS, ORG_TIME_ZONE } from "@nmbm/shared";
import { MailError, type Mailer } from "../../lib/mail.js";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { workspaceDomain } from "../admin/invites.js";

type Log = { error: (obj: object, msg: string) => void };

const MAX_RECIPIENTS = 20;
const NOT_SET_UP = "Email isn't set up on this system yet, so nothing can be sent. The steps are in docs/DEPLOY.md.";

const standing = isNull(feedbackRecipients.removedAt);

async function addresses(db: Db) {
  const rows = await db.select({ email: feedbackRecipients.email }).from(feedbackRecipients).where(standing).orderBy(asc(feedbackRecipients.email));
  return rows.map((r) => r.email);
}

export async function listRecipients(db: Db, mailer: Mailer | null) {
  const recipients = await db
    .select({
      id: feedbackRecipients.id,
      email: feedbackRecipients.email,
      addedAt: feedbackRecipients.addedAt,
      addedByName: users.displayName,
    })
    .from(feedbackRecipients)
    .innerJoin(users, eq(users.id, feedbackRecipients.addedById))
    .where(standing)
    .orderBy(asc(feedbackRecipients.email));
  return { sender: mailer?.sender ?? null, domain: workspaceDomain(), recipients };
}

// Only NMBM's own addresses. A report is free text and can name a client,
// and mail inside the Workspace stays under NMBM's BAA with Google; mail
// to anywhere else doesn't.
export async function addRecipient(db: Db, email: string, actorId: string) {
  const domain = workspaceDomain();
  if (!domain) throw conflict("No Workspace domain is set (GOOGLE_WORKSPACE_DOMAIN), so there's no address to allow yet.");
  if (email.split("@")[1] !== domain) {
    throw unprocessable(`Only ${domain} addresses can be added. A report can name a client, and email to other addresses isn't covered by NMBM's agreement with Google.`);
  }
  if ((await addresses(db)).length >= MAX_RECIPIENTS) {
    throw conflict(`At most ${MAX_RECIPIENTS} addresses. Use a Google Group for more people.`);
  }
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.insert(feedbackRecipients).values({ email, addedById: actorId }).returning();
      await writeAudit(tx as unknown as Db, {
        actorUserId: actorId,
        action: "feedback_recipient.added",
        entityType: "feedback_recipient",
        entityId: row.id,
        detail: email,
      });
      return row;
    });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw conflict("That address is already on the list");
    throw e;
  }
}

export async function removeRecipient(db: Db, id: string, actorId: string) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(feedbackRecipients)
      .set({ removedAt: new Date(), removedById: actorId })
      .where(and(eq(feedbackRecipients.id, id), standing))
      .returning();
    if (!row) throw notFound("Address not found");
    await writeAudit(tx as unknown as Db, {
      actorUserId: actorId,
      action: "feedback_recipient.removed",
      entityType: "feedback_recipient",
      entityId: id,
      detail: row.email,
    });
    return row;
  });
}

const sentAt = new Intl.DateTimeFormat("en-US", { timeZone: ORG_TIME_ZONE, dateStyle: "full", timeStyle: "short" });

// The app's own address, from the one place it's configured.
function queueUrl() {
  const redirect = process.env.GOOGLE_OIDC_REDIRECT_URI;
  return redirect && URL.canParse(redirect) ? `${new URL(redirect).origin}/admin/feedback` : null;
}

type Item = typeof feedbackItems.$inferSelect;
type Person = { email: string; displayName: string };

export function feedbackMail(item: Item, from: Person) {
  const url = queueUrl();
  const category = FEEDBACK_CATEGORY_LABELS[item.category];
  return {
    // Answering the email answers the person who wrote.
    replyTo: from.email,
    subject: `[NMBM feedback] ${category}: ${item.subject}`,
    text: [
      `${from.displayName} (${from.email}) sent feedback from the case management system.`,
      "",
      `Category: ${category}`,
      `Subject: ${item.subject}`,
      `Sent: ${sentAt.format(item.createdAt)} (Pacific)`,
      "",
      item.description,
      "",
      "--",
      ...(url ? [`Open the feedback queue: ${url}`] : []),
      `Reply to this email to write to ${from.displayName}.`,
    ].join("\n"),
  };
}

// Sent before the submitter gets their answer, because Cloud Run stops
// the processor once a response has gone. Never lets a mail problem lose
// or refuse a report: that's already saved, and the queue shows whether
// its email went.
export async function emailFeedback(db: Db, mailer: Mailer | null, item: Item, from: Person, log: Log) {
  const to = await addresses(db);
  if (to.length === 0) return;
  let emailError: string | null = null;
  try {
    if (!mailer) throw new MailError(NOT_SET_UP);
    await mailer.send({ to, ...feedbackMail(item, from) });
  } catch (e) {
    emailError = e instanceof MailError ? e.message : "The email couldn't be sent.";
    log.error({ err: e, detail: e instanceof MailError ? e.detail : undefined, feedbackId: item.id }, "feedback email not sent");
  }
  await db
    .update(feedbackItems)
    .set(emailError ? { emailError } : { emailedAt: new Date() })
    .where(eq(feedbackItems.id, item.id));
}

export async function sendTest(db: Db, mailer: Mailer | null, from: Person, log: Log) {
  if (!mailer) throw conflict(NOT_SET_UP);
  const to = await addresses(db);
  if (to.length === 0) throw conflict("Add an address first");
  try {
    await mailer.send({
      to,
      subject: "[NMBM feedback] Test email",
      text: `${from.displayName} sent this test from Settings. When someone submits feedback in the case management system, it will arrive here like this.`,
    });
  } catch (e) {
    log.error({ err: e, detail: e instanceof MailError ? e.detail : undefined }, "test email not sent");
    throw conflict(e instanceof MailError ? e.message : "The email couldn't be sent.");
  }
  return { sentTo: to };
}
