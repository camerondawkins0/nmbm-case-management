import { and, asc, eq, inArray, isNull, like, sql } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import { assignments, configListItems, csAuthorizations, ecmHcpcsCodes, episodes, housingServices, noteTemplates, users } from "@nmbm/db";
import { addDays, CS_TIME_SERVICES, lastCoveredDay, todayInOrg, type ConfigItemCreate, type NoteCreate } from "@nmbm/shared";
import { updateItem } from "../../modules/config/service.js";
import { recordNote } from "../../modules/notes/service.js";
import { approve } from "../../modules/notes/review.js";
import { requestAuthorization } from "../../modules/housing/service.js";
import * as cs from "../../modules/billing/community-supports.js";
import { getPermissions } from "../../plugins/authorize.js";

// Housing work written as notes (migration 0055): the housing subcategories
// marked in Settings, notes for them on the log of clients whose
// authorization covers today, one billed, and a client whose notes wait for
// a request the plan hasn't decided, so approving it on staging shows them
// go on the log.

const DOMAIN = "nmbm.example.org";

const COUNTS_AS: Record<string, NonNullable<ConfigItemCreate["housingWork"]>> = {
  "Housing search": { services: ["housing_transition_navigation"], activity: "housing_search" },
  "Application help": { services: ["housing_transition_navigation"], activity: "application_assistance" },
  "Landlord contact": { services: ["housing_transition_navigation", "housing_tenancy_sustaining"], activity: "landlord_engagement" },
};

type Written = Pick<NoteCreate, "contactResult" | "body" | "workMinutes" | "workMethod"> & { service: string; ago: number };
const NOTES: Written[] = [
  { service: "Landlord contact", ago: 9, contactResult: "on_behalf", workMinutes: 25, workMethod: "collateral", body: "Called the property manager on Atlantic Ave about the income requirement. They take vouchers and want two pay stubs." },
  { service: "Housing search", ago: 6, contactResult: "contacted", workMinutes: 75, workMethod: "in_person", body: "Viewed two units together. Liked the second; needs the application by the end of the week." },
  { service: "Landlord contact", ago: 2, contactResult: "contacted", workMinutes: 20, workMethod: "phone", body: "Went over what to ask the landlord about repairs before signing, then called them together." },
];

export async function run(db: Db): Promise<string> {
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, `admin@${DOMAIN}`));
  if (!admin) return "no demo administrator";
  const staff = await db.select({ id: users.id, email: users.email }).from(users).where(like(users.email, `%@${DOMAIN}`));
  const demo = new Set(staff.map((s) => s.id));

  // Only subcategories that are there and current: whoever uses staging may
  // have renamed, retired or already marked them.
  const services = new Map<string, string>();
  for (const [label, housingWork] of Object.entries(COUNTS_AS)) {
    const [item] = await db
      .select()
      .from(configListItems)
      .where(and(eq(configListItems.listKey, "note_services"), eq(configListItems.label, label), isNull(configListItems.retiredAt), sql`"config_list_items"."parent_id" is not null`));
    if (!item) continue;
    if (!item.housingServices) await updateItem(db, item.id, { housingWork }, admin.id);
    services.set(label, item.id);
  }
  const [template] = await db
    .select({ id: noteTemplates.id })
    .from(noteTemplates)
    .where(
      and(
        isNull(noteTemplates.retiredAt), isNull(noteTemplates.form), eq(noteTemplates.built, false), eq(noteTemplates.clinicalStaffOnly, false),
        eq(noteTemplates.goalRequired, false), sql`cardinality(${noteTemplates.roleIds}) = 0`, sql`cardinality(${noteTemplates.tagIds}) = 0`,
      ),
    )
    .orderBy(asc(noteTemplates.sortOrder))
    .limit(1);
  if (services.size < 3 || !template) return `${services.size} subcategories marked, no notes`;

  const today = todayInOrg();
  const open = await db
    .select({ participantId: episodes.participantId, episodeId: episodes.id, workerId: assignments.workerId })
    .from(episodes)
    .innerJoin(assignments, and(eq(assignments.participantId, episodes.participantId), isNull(assignments.endedAt)))
    .where(and(eq(episodes.status, "open"), inArray(assignments.workerId, [...demo])))
    .orderBy(asc(episodes.participantId));
  const auths = await db.select().from(csAuthorizations).where(isNull(csAuthorizations.voidedAt)).orderBy(asc(csAuthorizations.createdAt), asc(csAuthorizations.id));
  const reviewers = await Promise.all(staff.map(async (s) => ({ id: s.id, held: await getPermissions(db, s.id) })));

  let logged = 0;
  let waiting = 0;
  let billed = 0;
  async function write(p: (typeof open)[number], n: Written, authorizationId: string | null) {
    const held = reviewers.find((r) => r.id === p.workerId)!.held;
    const { note, housing } = await recordNote(
      db,
      {
        participantId: p.participantId, episodeId: p.episodeId, templateId: template!.id, serviceId: services.get(n.service)!,
        contactResult: n.contactResult, body: n.body, serviceDate: addDays(today, -n.ago), workMinutes: n.workMinutes, workMethod: n.workMethod,
        authorizationId,
      },
      p.workerId,
      held,
    );
    if (housing.state === "logged") logged++;
    if (housing.state === "waiting") waiting++;
    return note;
  }

  // Up to three clients with an authorization that has covered them since
  // before the first of these notes.
  const covered = (p: (typeof open)[number]) =>
    auths.find(
      (a) =>
        a.episodeId === p.episodeId && a.status === "approved" && a.service === "housing_transition_navigation" &&
        a.startDate! <= addDays(today, -NOTES[0]!.ago) && lastCoveredDay(a)! >= today,
    );
  const onLog = open.filter(covered).slice(0, 3);
  for (const p of onLog) {
    const auth = covered(p)!;
    for (const [i, n] of NOTES.entries()) {
      const note = await write(p, n, auth.id);
      if (i > 0) continue;
      // The oldest signed off and billed; the others left to choose from.
      const reviewer = reviewers.find((r) => r.id !== p.workerId && r.held.has(note.clinicalReview ? "notes.approve.clinical" : "notes.approve"));
      if (reviewer && note.status !== "approved") await approve(db, note.id, reviewer.id, reviewer.held);
      const [entry] = await db.select().from(housingServices).where(and(eq(housingServices.noteId, note.id), isNull(housingServices.voidedAt)));
      const [code] = await db.select().from(ecmHcpcsCodes).where(and(eq(ecmHcpcsCodes.hcpcsCode, "H2016"), eq(ecmHcpcsCodes.modifier, "U6"), eq(ecmHcpcsCodes.active, true)));
      if (!entry || !code || !auth.contractId) continue;
      await cs.recordLine(
        db,
        { kind: "service", id: entry.id },
        { hcpcsCodeId: code.id, placeOfService: "11", homelessnessIndicator: false, diagnosisCodes: ["Z59.811"], unitCost: "110.00" },
        p.workerId,
      );
      billed++;
    }
  }

  // And one with a request the plan is still deciding.
  const none = open.find((p) => !auths.some((a) => a.episodeId === p.episodeId && CS_TIME_SERVICES.includes(a.service)));
  if (none) {
    await requestAuthorization(db, none.participantId, { service: "housing_transition_navigation", requestedDate: addDays(today, -10), plan: "kaiser" }, none.workerId);
    for (const n of NOTES) await write(none, n, null);
  }
  return `${services.size} subcategories marked, ${logged} notes on the log, ${waiting} waiting, ${billed} billed`;
}
