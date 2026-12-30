import type { Db } from "@nmbm/db";
import { sql } from "drizzle-orm";

// Holds the client's row for the rest of the transaction, so two people
// changing the same client's billing, authorizations or housing log at once
// take turns and each sees what the other did.
//
// No key update, not update: every row about a client takes a share of
// this one as it's written, and a plain "for update" would wait on those.
// Two transactions that had each written a note and then came here would
// wait on each other for good.
export async function lockClient(t: Db, participantId: string) {
  await t.execute(sql`select 1 from "participants" where "id" = ${participantId}::uuid for no key update`);
}
