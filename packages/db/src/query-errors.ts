import { DrizzleQueryError } from "drizzle-orm/errors";
import { PgPreparedQuery } from "drizzle-orm/pg-core";

// Since 0.44, Drizzle wraps whatever Postgres refuses in an error whose
// message is the query and every value sent with it: a client's name, a
// date of birth, the text of a note. The server logs errors, so those
// would go to the log. The wrapper also hides the code and constraint the
// app reads to tell "already on the list" from a fault. So Postgres's own
// error is passed on instead, as it was before.
//
// Every query, in a transaction or not, goes through this one method.
// It's internal to Drizzle: query-errors.test.ts says so if it moves.
type Run = (this: unknown, ...args: unknown[]) => Promise<unknown>;
const prepared = PgPreparedQuery.prototype as unknown as { queryWithCache: Run };
const run = prepared.queryWithCache;
prepared.queryWithCache = async function (...args) {
  try {
    return await run.apply(this, args);
  } catch (e) {
    throw e instanceof DrizzleQueryError && e.cause ? e.cause : e;
  }
};
