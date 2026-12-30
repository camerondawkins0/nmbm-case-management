import type { Db } from "@nmbm/db";
import { assignments } from "@nmbm/db";
import {
  todayInOrg,
  PARTICIPANT_DETAIL_LABELS,
  withoutFields,
  type ParticipantCreate,
  type ParticipantDetails,
  type ParticipantListQuery,
  type ParticipantSearch,
} from "@nmbm/shared";
import { notFound, conflict, forbidden } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import {
  caseloadParticipantIds,
  canSeeParticipant,
  canWriteParticipant,
  formerCaseload,
  type CallerScope,
} from "../../lib/caseload.js";
import { participantFlags, needsAttention } from "../../lib/rules.js";
import * as repository from "./repository.js";
import * as consentService from "../consents/service.js";
import * as referralService from "../referrals/service.js";
import * as programService from "../programs/service.js";
import * as followUpService from "../follow-ups/service.js";
import * as incomingReferralService from "../incoming-referrals/service.js";
import * as goalService from "../care-plans/goals.js";
import * as coverageService from "../care-plans/coverage.js";
import * as supportPeople from "./support-people.js";
import * as tagService from "../client-tags/service.js";

function decorate(row: Awaited<ReturnType<typeof repository.findById>>) {
  const flags = participantFlags(row);
  return { ...row, flags, needsAttention: needsAttention(flags) };
}

export async function listVisibleParticipants(db: Db, caller: CallerScope) {
  // Active only (R10) — the repository decides that, not this layer.
  const rows = caller.canReadAll
    ? await repository.listAll(db)
    : await repository.listForParticipantIds(db, await caseloadParticipantIds(db, caller.id));
  return withTags(db, rows.map((r) => withoutFields(decorate(r), caller.hiddenDetails)));
}

// One client's row as it stands on that list, for a caller already
// checked against their caseload. Nothing for a closed record.
export async function activeByIds(db: Db, caller: CallerScope, ids: string[]) {
  const rows = await repository.listForParticipantIds(db, ids);
  return withTags(db, rows.map((r) => withoutFields(decorate(r), caller.hiddenDetails)));
}

// The tags current today, as chips on a list. Looked up for the rows
// already chosen, so they can't widen what the list shows.
async function withTags<T extends { id: string }>(db: Db, rows: T[]) {
  const tags = await tagService.currentFor(db, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, tags: tags.get(r.id) ?? [] }));
}

// R10: closed records are reached by asking for them. Intake (and
// anyone who reads all) sees every closed record, to find a returning
// participant. A front-line worker sees only the ones they were the
// last worker on, for the configured window — with the date that
// access ends, so it doesn't just vanish.
export async function listClosedParticipants(db: Db, caller: CallerScope) {
  const rows = (await repository.listClosed(db)).map((r) => withoutFields(r, caller.hiddenDetails));
  if (caller.canReadClosed) return withTags(db, rows.map((r) => ({ ...r, accessUntil: null as string | null })));
  const former = await formerCaseload(db, caller.id);
  const until = new Map(former.map((f) => [f.participantId, f.accessUntil]));
  return withTags(
    db,
    rows
      .filter((r) => until.has(r.id))
      // The Long Beach day access ends, not the UTC one, which ran a day late
      // for a window ending after 4pm there.
      .map((r) => ({ ...r, accessUntil: todayInOrg(until.get(r.id)!) as string | null })),
  );
}

export async function listParticipants(db: Db, caller: CallerScope, query: ParticipantListQuery) {
  return query.status === "closed"
    ? listClosedParticipants(db, caller)
    : listVisibleParticipants(db, caller);
}

export async function getParticipant(db: Db, caller: CallerScope, id: string) {
  if (!(await canSeeParticipant(db, caller, id))) {
    // Deliberately the same shape as a genuine miss: confirming that an
    // id exists but belongs to someone else's caseload is itself a leak.
    throw notFound("Participant not found");
  }
  const row = await repository.findById(db, id);
  if (!row) throw notFound("Participant not found");
  const [canWrite, details, episodes, notes, consents, referrals, programs, followUps, referralsIn, tags, support] = await Promise.all([
    canWriteParticipant(db, caller, id),
    repository.findDetails(db, id),
    repository.listEpisodes(db, id),
    repository.listNotes(db, id),
    consentService.listForParticipant(db, id),
    referralService.listForParticipant(db, id),
    programService.listEnrollmentsForParticipant(db, id),
    followUpService.scheduleForParticipant(db, id),
    incomingReferralService.listForParticipant(db, id),
    tagService.listForParticipant(db, id),
    supportPeople.listFor(db, [id]),
  ]);
  // The current stay's plan's goals; a closed record has no current plan.
  const [goals, shares] = row.carePlanId
    ? await Promise.all([goalService.listForPlan(db, row.carePlanId), coverageService.listShares(db, [row.carePlanId])])
    : [[], []];
  // canWrite tells the page which buttons to show; the server checks
  // again on every write, so it's a convenience, not the control.
  return {
    ...withoutFields(decorate(row), caller.hiddenDetails),
    canWrite,
    details: details && withoutFields(details, caller.hiddenDetails),
    episodes,
    notes,
    goals,
    carePlanShares: shares,
    supportPeople: support.get(id) ?? { people: [], noneRecordedAt: null },
    consents,
    referrals,
    programs,
    followUps,
    referralsIn,
    tags,
  };
}

export const CIN_IN_USE =
  "A record with this Medi-Cal CIN already exists. If this is a returning client, find them and readmit them; otherwise check the number.";

// A CIN names one person, so a second record with it is refused. The
// unique index decides; this turns its refusal into something to act on.
export function isCinConflict(e: unknown) {
  return (e as { code?: string; constraint_name?: string }).code === "23505" &&
    (e as { constraint_name?: string }).constraint_name === "participants_medi_cal_cin";
}

// Phones change and people move. Only what's sent changes, and the
// audit line names the fields, never their values: those are PHI.
export async function updateDetails(
  db: Db,
  id: string,
  input: Partial<ParticipantDetails>,
  actorId: string,
  hidden: CallerScope["hiddenDetails"] = [],
) {
  assertMayWriteDetails(input, hidden);
  const current = await repository.findDetails(db, id);
  if (!current) throw notFound("Participant not found");
  const changed = (Object.keys(input) as (keyof ParticipantDetails)[]).filter(
    (k) => (input[k] ?? null) !== (current[k] ?? null),
  );
  if (changed.length === 0) return withoutFields(current, hidden);
  const values = Object.fromEntries(changed.map((k) => [k, input[k] ?? null])) as Partial<ParticipantDetails>;
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    let row;
    try {
      row = await repository.updateDetails(tx, id, values);
    } catch (e) {
      if (isCinConflict(e)) throw conflict(CIN_IN_USE);
      throw e;
    }
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "participant.details_updated",
      entityType: "participant",
      entityId: id,
      detail: `Changed: ${changed.map((k) => PARTICIPANT_DETAIL_LABELS[k]).join(", ")}`,
    });
    return row && withoutFields(row, hidden);
  });
}

// A restricted detail can't be written by someone who can't see it: they
// couldn't check what they were replacing, or what they'd typed after.
// Sent blank counts too, since clearing it is a change.
export function assertMayWriteDetails(input: Partial<Record<string, unknown>>, hidden: CallerScope["hiddenDetails"]) {
  const sent = hidden.filter((k) => input[k] !== undefined);
  if (sent.length > 0) {
    throw forbidden(`You can't see ${sent.map((k) => PARTICIPANT_DETAIL_LABELS[k]).join(" or ")}, so you can't change it`);
  }
}

export async function createParticipant(
  db: Db,
  input: ParticipantCreate,
  createdById: string,
) {
  const participant = await repository.insert(db, input);
  // M4: every participant belongs to a named worker.
  if (input.assignedWorkerId) {
    await db.insert(assignments).values({
      participantId: participant.id,
      workerId: input.assignedWorkerId,
      assignedById: createdById,
    });
  }
  return participant;
}

// Out of reach answers exactly as missing does — same status, same
// words — so a request can't be used to learn that an id exists on
// somebody else's caseload. `what` is the thing the id in the request
// names (a note, a consent), so the refusal matches that thing's own
// "not found".
export async function assertCanSee(db: Db, caller: CallerScope, participantId: string, what = "Participant") {
  if (!(await canSeeParticipant(db, caller, participantId))) {
    throw notFound(`${what} not found`);
  }
}

// Every write to a record goes through this rather than assertCanSee:
// seeing a closed record (the former worker's window, intake) doesn't
// make it yours to change. See canWriteParticipant.
export async function assertCanWrite(db: Db, caller: CallerScope, participantId: string, what = "Participant") {
  if (!(await canWriteParticipant(db, caller, participantId))) {
    throw notFound(`${what} not found`);
  }
}

// Readmission search. Only returns what the person searching could open
// anyway — the same three rules as the record itself (U5 caseload, R10
// closed records for intake, the last worker's window) — so a search
// can't be used to learn that someone is on another worker's caseload.
export async function searchParticipants(db: Db, caller: CallerScope, input: ParticipantSearch) {
  // Someone who can't see External IDs can't find a client by one
  // either: a match would tell them the number.
  const byExternalId = !caller.hiddenDetails.includes("externalId");
  return onlyOpenable(db, caller, await repository.search(db, input, { byExternalId }));
}

// The clients the caller opened last, in the order asked for. The browser
// sends the ids, so they prove nothing: whoever has left the caller's
// reach since is dropped, as a search would drop them.
export async function recentParticipants(db: Db, caller: CallerScope, ids: string[]) {
  const rows = await onlyOpenable(db, caller, await repository.findRowsByIds(db, ids));
  return rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}

async function onlyOpenable(db: Db, caller: CallerScope, found: Awaited<ReturnType<typeof repository.search>>) {
  const candidates = found.map((c) => withoutFields(c, caller.hiddenDetails));
  if (caller.canReadAll) return candidates;
  const [caseload, former] = await Promise.all([
    caseloadParticipantIds(db, caller.id),
    formerCaseload(db, caller.id),
  ]);
  const visible = new Set([...caseload, ...former.map((f) => f.participantId)]);
  return candidates
    .filter((c) => visible.has(c.id) || (caller.canReadClosed && !c.active && c.lastEndDate !== null))
    .map((c) => (visible.has(c.id) ? c : { ...c, workerName: null }));
}

// One note on its own page. A note on a record the caller can't see
// answers exactly as a note that doesn't exist, for the same reason the
// record does. Who the note is about comes with it, for the page's
// heading and its way back; the current stay's goals come with it so its
// author can revise it there.
export async function getNote(db: Db, caller: CallerScope, noteId: string) {
  const note = await repository.findNote(db, noteId);
  if (!note || !(await canSeeParticipant(db, caller, note.participantId))) throw notFound("Note not found");
  const participantId = note.participantId;
  const row = await repository.findById(db, participantId);
  if (!row) throw notFound("Note not found");
  const [canWrite, goals] = await Promise.all([
    canWriteParticipant(db, caller, participantId),
    row.carePlanId ? goalService.listForPlan(db, row.carePlanId) : Promise.resolve([]),
  ]);
  return {
    ...note,
    participant: {
      id: row.id,
      clientId: row.clientId,
      firstName: row.firstName,
      lastName: row.lastName,
      dateOfBirth: row.dateOfBirth,
      episodeId: row.episodeId,
      episodeStatus: row.episodeStatus,
      canWrite,
    },
    goals,
  };
}
