import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inspect } from "node:util";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { users } from "@nmbm/db";
import { sql } from "drizzle-orm";
import { startApp } from "./support/app.js";
import { staff } from "./support/fixtures.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => ({ app, db } = await startApp()));
afterAll(async () => app?.close());

// What the server would write to the log: the error with everything on it.
const logged = (e: unknown) => inspect(e, { depth: 5, showHidden: false });
const failure = (p: Promise<unknown>) => p.then(() => expect.unreachable("the query should fail"), (e: unknown) => e);

describe("a query Postgres refuses", () => {
  const name = "Marisol Example-Name";

  it("fails with Postgres's own error, its code and constraint readable", async () => {
    const user = await staff(db, "community_health_worker");
    const e = await failure(db.insert(users).values({ email: user.email, displayName: name }));
    expect(e).toMatchObject({ code: "23505", constraint_name: expect.stringContaining("email") });
  });

  it("never carries the values sent with it, in a transaction or not", async () => {
    const bad = (on: Pick<Db, "execute">) => on.execute(sql`select ${name}::text, 1 / ${0}::int`);
    for (const e of [await failure(bad(db)), await failure(db.transaction((tx) => bad(tx)))]) {
      expect(e).toMatchObject({ code: "22012" });
      expect(logged(e)).not.toContain(name);
    }
  });
});
