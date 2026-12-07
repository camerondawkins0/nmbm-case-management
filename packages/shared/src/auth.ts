import { z } from "zod";

// Why a sign-in was refused, carried back to the login page as
// `/login?error=<code>`. Declared once so the server can't send a code
// the page has no words for. Each maps to a different next step for the
// person at the screen, which is the reason they're distinguished at
// all — "sign-in failed" leaves them nowhere to go.
export const SIGN_IN_ERRORS = [
  "canceled", // they backed out at Google's account chooser
  "expired", // the attempt went stale, or was started in another tab
  "wrong_domain", // a Google account outside NMBM's Workspace
  "unverified", // Google hasn't verified the account's email
  "deactivated", // U9: the account exists here and has been switched off
  "not_configured", // the OAuth client isn't set up yet — docs/GOOGLE_SETUP.md
  "google_failed", // Google or the network didn't complete the exchange
] as const;
export type SignInError = (typeof SIGN_IN_ERRORS)[number];

// Signed out after this long without a request. A shared tablet left
// on a desk with a participant's record open is the case this exists
// for; long enough that a worker writing up a visit isn't thrown out
// mid-note. Overridable with SESSION_IDLE_MINUTES — NMBM haven't been
// asked what they want here.
export const DEFAULT_SESSION_IDLE_MINUTES = 60;

// A hard ceiling regardless of activity: one working day.
export const SESSION_MAX_HOURS = 10;

// Staff added before their first sign-in (the Staff page). The address
// is checked against the Workspace domain on the server, which knows it;
// here it only has to look like an address. Roles are role codes, and an
// invite with none would be pointless: signing in already gets you that.
const inviteEmail = z.string().trim().toLowerCase().email().max(254);
const inviteName = z.string().trim().max(120).nullish();
const inviteRoles = z.array(z.string().min(1).max(100)).min(1, "Choose at least one role").max(20);

export const staffInviteCreateSchema = z.object({
  email: inviteEmail,
  displayName: inviteName,
  roleCodes: inviteRoles,
});

export const staffInviteUpdateSchema = z
  .object({ email: inviteEmail.optional(), displayName: inviteName, roleCodes: inviteRoles.optional() })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });
