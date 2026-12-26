import { isIPv6 } from "node:net";
import type { FastifyRequest } from "fastify";

// How many proxies stand between a visitor and this server: Cloud Run's
// front end, and nothing else. It adds the address it was called from to
// the end of X-Forwarded-For and keeps whatever the caller had already
// written there, so only the last entry is Google's word. Trusting the
// whole header (`trustProxy: true`) takes the first entry, which the
// caller chooses: a new made-up address on every request, and no
// per-address limit ever fills. A load balancer or CDN put in front of
// Cloud Run later is one more hop, and this has to go up with it.
export const PROXY_HOPS = 1;

// The key the per-address limits count under. An IPv6 customer is handed
// at least a /64, and can send each request from a different address in
// it, so the whole /64 counts as one visitor. IPv4 stands as it is.
export function clientAddress(request: Pick<FastifyRequest, "ip">): string {
  return addressKey(request.ip);
}

export function addressKey(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const address = ip.split("%")[0];
  if (!isIPv6(address)) return ip;
  const [head, tail] = address.split("::");
  const left = head ? head.split(":") : [];
  // Without "::" the address is written out in full.
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}
