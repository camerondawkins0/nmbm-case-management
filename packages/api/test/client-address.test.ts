import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { kioskCodeMisses } from "@nmbm/db";
import { KIOSK_MAX_MISSES_PER_ADDRESS } from "@nmbm/shared";
import { eq } from "drizzle-orm";
import { addressKey } from "../src/lib/client-address.js";
import { PARTNER_REQUESTS_PER_ADDRESS } from "../src/modules/partner-links/public-routes.js";
import { startApp } from "./support/app.js";

// As Cloud Run delivers it: the connection is Google's own, and the
// visitor's address is the last entry of X-Forwarded-For, after whatever
// the visitor wrote there.
const GOOGLE = "169.254.169.126";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => ({ app, db } = await startApp({ TRUST_PROXY: "true" })));
afterAll(async () => app?.close());

let made = 0;
const madeUp = () => `10.9.${Math.floor(made / 250)}.${(made++ % 250) + 1}`;

describe("the per-address limits behind Cloud Run", () => {
  const guessLink = async (forwardedFor: string) =>
    (
      await app.inject({
        method: "GET",
        url: `/api/partner-referrals/guess-${made}`,
        remoteAddress: GOOGLE,
        headers: { "x-forwarded-for": forwardedFor },
      })
    ).statusCode;
  const guessCode = async (forwardedFor: string) =>
    (
      await app.inject({
        method: "POST",
        url: "/api/kiosk/start",
        remoteAddress: GOOGLE,
        headers: { "x-forwarded-for": forwardedFor },
        payload: { code: "ZZZZZZ" },
      })
    ).statusCode;

  it("counts a partner-link visitor by the address Google saw, not one they made up", async () => {
    const visitor = "198.51.100.1";
    const statuses: number[] = [];
    for (let i = 0; i <= PARTNER_REQUESTS_PER_ADDRESS; i += 1) statuses.push(await guessLink(`${madeUp()}, ${visitor}`));
    expect(statuses.slice(0, -1).every((s) => s === 404)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // Pretending to be behind more proxies doesn't help either.
    expect(await guessLink(`${madeUp()}, ${madeUp()}, ${GOOGLE}, ${visitor}`)).toBe(429);
    // Nor can they use up somebody else's allowance by naming them.
    expect(await guessLink("198.51.100.2")).toBe(404);
  });

  it("counts kiosk code misses the same way", async () => {
    const visitor = "198.51.100.3";
    for (let i = 0; i < KIOSK_MAX_MISSES_PER_ADDRESS; i += 1) expect(await guessCode(`${madeUp()}, ${visitor}`)).toBe(404);
    expect(await guessCode(`${madeUp()}, ${visitor}`)).toBe(429);
    expect(await guessCode("198.51.100.4")).toBe(404);
    const kept = await db.select().from(kioskCodeMisses).where(eq(kioskCodeMisses.address, visitor));
    expect(kept).toHaveLength(KIOSK_MAX_MISSES_PER_ADDRESS);
  });

  it("counts an IPv6 network as one visitor, however many addresses it sends from", async () => {
    for (let i = 0; i < KIOSK_MAX_MISSES_PER_ADDRESS; i += 1) {
      expect(await guessCode(`2001:db8:5:7:${(i + 1).toString(16)}::${i}`)).toBe(404);
    }
    expect(await guessCode("2001:db8:5:7:ffff::1")).toBe(429);
    expect(await guessCode("2001:db8:5:8::1")).toBe(404);
  });
});

describe("addressKey", () => {
  it.each([
    ["203.0.113.9", "203.0.113.9"],
    ["::ffff:203.0.113.9", "203.0.113.9"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002::1", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    // Not an address at all still counts as something.
    ["unknown", "unknown"],
  ])("%s counts as %s", (ip, key) => expect(addressKey(ip)).toBe(key));
});
