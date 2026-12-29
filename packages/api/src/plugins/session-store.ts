import { createHash } from "node:crypto";
import type { SessionStore } from "@fastify/session";
import type { Session } from "fastify";
import type { Db } from "@nmbm/db";
import { sessions } from "@nmbm/db";
import { and, eq, lt, sql } from "drizzle-orm";

// Stored under a hash so the table can't be read back into working
// session ids — see migration 0009. A cookie carries two ids, signed: this
// one, which stays the same for the life of the session, and a second that
// is replaced at sign-in. The second is in the row's data in plain, where
// the plugin looks for it, and is no use without the first.
function key(sessionId: string) {
  return createHash("sha256").update(sessionId).digest("hex");
}

const PRUNE_EVERY_MS = 15 * 60_000;

// Sessions in Postgres, so every Cloud Run instance sees the same ones
// and a restart or deploy doesn't sign anyone out. At ten users the
// write on each request (the idle timer) costs nothing worth caching.
export class PostgresSessionStore implements SessionStore {
  private lastPrune = 0;

  constructor(
    private readonly db: Db,
    // Used only if a session somehow has no cookie expiry; every session
    // this app creates has one.
    private readonly fallbackTtlMs: number,
  ) {}

  private row(session: Session) {
    const expiresAt = session.cookie?.expires
      ? new Date(session.cookie.expires)
      : new Date(Date.now() + this.fallbackTtlMs);
    // The Session object carries its store and request on symbols;
    // JSON keeps only the data and the cookie, which is what restoring
    // needs.
    return { data: JSON.parse(JSON.stringify(session)), expiresAt };
  }

  set(sessionId: string, session: Session, callback: (err?: unknown) => void) {
    const { data, expiresAt } = this.row(session);
    this.db
      .insert(sessions)
      .values({ idHash: key(sessionId), data, expiresAt })
      .onConflictDoUpdate({ target: sessions.idHash, set: { data, expiresAt } })
      .then(() => this.pruneOccasionally())
      .then(() => callback(), callback);
  }

  // How every session already in the table is saved: only if it's still
  // there, and still the one this request read. A request that was running
  // while the person signed out, or signed in again, then writes nothing,
  // where a plain write would bring the ended session back. One statement,
  // so there's no gap between checking and writing.
  compareAndSet(sessionId: string, expected: string, session: Session, callback: (err?: unknown) => void) {
    // Rows from before the plugin kept a generation have none; it reads
    // their own id as one, so people signed in then stay signed in.
    const generation = sql`coalesce(${sessions.data} #>> '{__fastifySessionMetadata,generation}', ${sessionId}::text)`;
    this.db
      .update(sessions)
      .set(this.row(session))
      .where(and(eq(sessions.idHash, key(sessionId)), sql`${generation} = ${expected}`))
      .returning({ idHash: sessions.idHash })
      .then(async (written) => {
        // The code is how the plugin knows to drop the cookie, not fail.
        if (written.length === 0) throw Object.assign(new Error("The session has ended or changed"), { code: "ENOENT" });
        await this.pruneOccasionally();
      })
      .then(() => callback(), callback);
  }

  get(sessionId: string, callback: (err: unknown, session?: Session | null) => void) {
    this.db
      .select({ data: sessions.data })
      .from(sessions)
      // Compared with the app's clock, the one that set expiresAt and that
      // prunes; mixing it with the database's now() made one decision rest on
      // two clocks (and tests that hold the app's clock could never sign in).
      .where(sql`${sessions.idHash} = ${key(sessionId)} and ${sessions.expiresAt} > ${new Date().toISOString()}::timestamptz`)
      .then(([row]) => callback(null, (row?.data as Session | undefined) ?? null), (err) => callback(err));
  }

  destroy(sessionId: string, callback: (err?: unknown) => void) {
    this.db
      .delete(sessions)
      .where(eq(sessions.idHash, key(sessionId)))
      .then(() => callback(), callback);
  }

  // Expired rows are already ignored by get(); this only stops the table
  // growing. Piggybacks on writes rather than running a timer, so there's
  // no background job to keep alive on an instance that scales to zero.
  private async pruneOccasionally() {
    const now = Date.now();
    if (now - this.lastPrune < PRUNE_EVERY_MS) return;
    this.lastPrune = now;
    await this.db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  }
}
