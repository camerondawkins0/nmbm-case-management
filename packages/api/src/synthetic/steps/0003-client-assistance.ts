import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import { assignments, episodes, participants, users } from "@nmbm/db";
import type { AppointmentKind, FinancialAssistanceKind, PaymentMethod } from "@nmbm/shared";
import * as assistance from "../../modules/client-assistance/service.js";
import { dayAgo, rng } from "../helpers.js";

// Appointments, transportation and financial assistance (migration 0047)
// on the demo data: every open client gets appointments behind and ahead of
// them, some with a ride, and some get help paying for something. Recorded
// by the client's own case manager, through the same service the app uses.

const DOMAIN = "nmbm.example.org";

// Invented places; the numbers are ones nobody has.
const PLACES: [kind: AppointmentKind, withWhom: string, location: string][] = [
  ["medical", "Harborview Example Clinic", "100 Example Ave, Long Beach, CA 90802"],
  ["dental", "Example Smiles Dental", "220 Sample St, Long Beach, CA 90813"],
  ["housing", "Example Housing Authority", "1500 Demo Blvd, Long Beach, CA 90806"],
  ["benefits", "Example County Benefits Office", "17 Placeholder Way, Compton, CA 90220"],
  ["id_documents", "DMV field office", "3000 Sample Ave, Long Beach, CA 90815"],
  ["legal", "Example Legal Aid", "Phone"],
];
const HELP: [kind: FinancialAssistanceKind, amount: string, paidTo: string, method: PaymentMethod, reference: string | null][] = [
  ["utilities", "142.18", "Example Power & Water", "check", "1042"],
  ["food", "75.00", "Sample Grocers", "gift_card", null],
  ["transportation", "50.00", "Example Transit", "card", null],
  ["id_documents", "33.00", "DMV", "card", null],
  ["rent", "600.00", "Placeholder Property Management", "check", "1043"],
];

export async function run(db: Db): Promise<string> {
  const r = rng(47);
  const counts: Record<string, number> = {};
  const bump = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);

  const open = await db
    .select({ participantId: participants.id, address: participants.addressLine1, city: participants.city, workerId: assignments.workerId })
    .from(participants)
    .innerJoin(episodes, and(eq(episodes.participantId, participants.id), eq(episodes.status, "open")))
    .innerJoin(assignments, and(eq(assignments.participantId, participants.id), isNull(assignments.endedAt)))
    .orderBy(asc(participants.clientNumber));
  // Nobody outside the demo: every account it writes as is the demo domain's.
  const staff = new Set(
    (await db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, [...new Set(open.map((o) => o.workerId)), "00000000-0000-0000-0000-000000000000"])))
      .filter((u) => u.email.endsWith(`@${DOMAIN}`))
      .map((u) => u.id),
  );

  for (const c of open) {
    if (!staff.has(c.workerId)) continue;
    const home = c.address ? `${c.address}, ${c.city ?? "Long Beach"}` : "1 Example Shelter Way, Long Beach, CA 90802";
    // One kept or missed, one gone by with nothing recorded, one ahead.
    for (const [daysAgo, outcome] of [
      [r.int(12, 30), r.chance(0.75) ? "kept" : "missed"],
      ...(r.chance(0.4) ? [[r.int(1, 5), null]] : []),
      [-r.int(1, 14), null],
    ] as [number, "kept" | "missed" | null][]) {
      const [kind, withWhom, location] = r.pick(PLACES);
      const appointment = await assistance.addAppointment(
        db,
        c.participantId,
        { kind, withWhom, location, appointmentDate: dayAgo(daysAgo), startTime: r.pick(["09:00", "10:30", "13:15", "15:00"]), outcome },
        c.workerId,
      );
      bump("appointments");
      if (location === "Phone" || !r.chance(0.6)) continue;
      const shared = r.chance(0.6);
      await assistance.addRide(
        db,
        c.participantId,
        {
          kind: shared ? "shared_ride" : "nmbm_vehicle",
          rideDate: appointment!.appointmentDate,
          pickupTime: "08:30",
          fromAddress: home,
          toAddress: location,
          roundTrip: r.chance(0.5),
          price: shared ? `${r.int(11, 38)}.${r.int(10, 99)}` : null,
          driverOrConfirmation: shared ? `EX-${r.int(10000, 99999)}` : "NMBM van",
          appointmentId: appointment!.id,
          outcome: outcome === "kept" ? "completed" : outcome === "missed" ? "no_show" : null,
        },
        c.workerId,
      );
      bump("rides");
    }
    if (r.chance(0.55)) {
      const [kind, amount, paidTo, method, reference] = r.pick(HELP);
      await assistance.addAssistance(
        db,
        c.participantId,
        { kind, amount, paidTo, method, reference, givenDate: dayAgo(r.int(2, 40)), fundingSource: r.chance(0.5) ? "Example Emergency Fund" : null },
        c.workerId,
      );
      bump("payments");
    }
  }

  return (
    Object.entries(counts)
      .map(([k, n]) => `${n} ${k}`)
      .join(", ") || "no open clients"
  );
}
