import { and, asc, eq, isNull, like, sql } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import { assignments, episodes, incomingReferrals, participants, referralOutreach, users } from "@nmbm/db";
import { orgInstant, todayInOrg, type OutreachMethod, type ReferralPriority } from "@nmbm/shared";
import { dayAgo } from "../helpers.js";

// First outreach on health plan referrals (migration 0053): referrals in
// every state the 72 hours can be in, some still in the queue and some now
// clients, so Referrals in, Today and the monthly count all have something
// to show. Written directly, because the app won't take a time gone by for
// an attempt it wasn't told about.

const DOMAIN = "nmbm.example.org";

type Demo = {
  name: [string, string];
  daysAgo: number;
  time: string;
  priority?: ReferralPriority;
  // Hours after it came in.
  attempts?: { after: number; method: OutreachMethod; reached: boolean; note?: string }[];
  late?: string;
  /** Now a client with an open stay. */
  client?: boolean;
  closed?: "declined" | "unable_to_reach" | "referred_elsewhere";
};

const PLANS = [
  { sourceName: "Molina care management", payer: "molina" as const },
  { sourceName: "Health Net care management", payer: "la_health_net" as const },
];

const DEMO: Demo[] = [
  // Waiting now: in time, urgent, and gone past.
  { name: ["Rosalind", "Achterberg"], daysAgo: 1, time: "09:15" },
  { name: ["Emeka", "Lindqvist"], daysAgo: 2, time: "13:40", priority: "urgent" },
  { name: ["Ottilie", "Barrow"], daysAgo: 5, time: "10:05" },
  // In hand.
  { name: ["Tobias", "Mwangi"], daysAgo: 3, time: "11:20", attempts: [{ after: 20, method: "phone", reached: false, note: "Left a voicemail." }, { after: 45, method: "text", reached: true, note: "Asked to be called on Friday." }] },
  // Ended.
  { name: ["Clementine", "Osei"], daysAgo: 26, time: "15:30", closed: "unable_to_reach", attempts: [{ after: 26, method: "phone", reached: false }, { after: 74, method: "in_person", reached: false, note: "Nobody at the address on file." }, { after: 190, method: "mail", reached: false }] },
  { name: ["Gideon", "Farrow"], daysAgo: 33, time: "09:50", closed: "declined", attempts: [{ after: 4, method: "phone", reached: true }] },
  { name: ["Philippa", "Nakagawa"], daysAgo: 38, time: "16:10", closed: "declined", late: "The phone number the plan sent was disconnected.", attempts: [{ after: 98, method: "in_person", reached: true }] },
  { name: ["Anselm", "Duarte"], daysAgo: 41, time: "08:45", closed: "referred_elsewhere", attempts: [{ after: 30, method: "phone", reached: true }] },
  // Clients now.
  { name: ["", ""], daysAgo: 2, time: "10:30", client: true },
  { name: ["", ""], daysAgo: 6, time: "14:00", client: true, attempts: [{ after: 22, method: "phone", reached: true, note: "Agreed to an intake." }] },
  { name: ["", ""], daysAgo: 34, time: "09:30", client: true, attempts: [{ after: 50, method: "email", reached: false }, { after: 60, method: "phone", reached: true }] },
];

export async function run(db: Db): Promise<string> {
  const [intake] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(like(users.email, `%@${DOMAIN}`), sql`exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = "users"."id" and r.code = 'intake_specialist')`))
    .orderBy(asc(users.email))
    .limit(1);
  if (!intake) return "no demo intake specialist";

  // Open clients no referral is behind yet, whose case manager is the demo's.
  const clients = await db
    .select({ participantId: participants.id, episodeId: episodes.id, firstName: participants.firstName, lastName: participants.lastName, workerId: assignments.workerId })
    .from(participants)
    .innerJoin(episodes, and(eq(episodes.participantId, participants.id), eq(episodes.status, "open")))
    .innerJoin(assignments, and(eq(assignments.participantId, participants.id), isNull(assignments.endedAt)))
    .innerJoin(users, and(eq(users.id, assignments.workerId), like(users.email, `%@${DOMAIN}`)))
    .where(sql`not exists (select 1 from incoming_referrals ir where ir.participant_id = "participants"."id")`)
    .orderBy(asc(participants.clientNumber));

  let referrals = 0;
  let attempts = 0;
  for (const [i, d] of DEMO.entries()) {
    const client = d.client ? clients.shift() : null;
    if (d.client && !client) continue;
    const receivedAt = orgInstant(dayAgo(d.daysAgo), d.time);
    const made = (d.attempts ?? []).map((a) => ({ ...a, attemptedAt: new Date(receivedAt.getTime() + a.after * 3_600_000) })).filter((a) => a.attemptedAt < new Date());
    const by = client?.workerId ?? intake.id;
    const ended = made.at(-1)?.attemptedAt ?? receivedAt;
    const [row] = await db
      .insert(incomingReferrals)
      .values({
        receivedDate: todayInOrg(receivedAt),
        receivedAt,
        priority: d.priority ?? "routine",
        planReferralDate: dayAgo(d.daysAgo + 4),
        planAssignedDate: dayAgo(d.daysAgo + 1),
        sourceType: "health_plan",
        ...PLANS[i % PLANS.length]!,
        firstName: client?.firstName ?? d.name[0],
        lastName: client?.lastName ?? d.name[1],
        reason: "Authorized for Enhanced Care Management.",
        status: client ? "admitted" : d.closed ? "closed" : made.length > 0 ? "contacting" : "new",
        recordedById: intake.id,
        createdAt: receivedAt,
        ...(client && { participantId: client.participantId, episodeId: client.episodeId, admittedById: intake.id, admittedAt: new Date(receivedAt.getTime() + 3_600_000) }),
        ...(d.closed && { closeReason: d.closed, closedById: intake.id, closedAt: ended }),
        ...(d.late && { lateReason: d.late, lateReasonById: by, lateReasonAt: ended }),
      })
      .returning({ id: incomingReferrals.id });
    referrals += 1;
    for (const a of made) {
      await db.insert(referralOutreach).values({
        referralId: row!.id,
        attemptedAt: a.attemptedAt,
        method: a.method,
        reached: a.reached,
        note: a.note ?? null,
        recordedById: by,
        createdAt: a.attemptedAt,
      });
      attempts += 1;
    }
  }
  return `${referrals} health plan referrals, ${attempts} outreach attempts`;
}
