import { z } from "zod";

// Settings NMBM can change from the app, without a deploy. Each one is
// declared here with its default and its bounds, so the server, the
// admin page and the seed can't disagree about what's allowed.
export const APP_SETTINGS = {
  // R10: after a case closes, the last assigned worker keeps read
  // access for this long. NMBM: "they should still see them, especially
  // if they are the last assigned case manager. Cap it at 90 days and
  // make it adjustable." 90 is the ceiling, not only the default: the
  // administrator can shorten the window, never extend it.
  former_worker_access_days: {
    label: "Former case manager access (days)",
    description:
      "How long the last assigned worker can still open a client's record after the case closes. At most 90 days; 0 removes access at closure.",
    default: 90,
    min: 0,
    max: 90,
  },
  // M13: how long a form link handed to a participant keeps working.
  // Long enough for somebody to get round to it; short enough that a
  // link sitting in an old inbox stops being a way into the form.
  self_serve_link_days: {
    label: "Participant form link lifetime (days)",
    description:
      "How long a form link and passcode given to a participant keep working, if the form isn't submitted first. 1 to 30 days.",
    default: 7,
    min: 1,
    max: 30,
  },
  // The kiosk (M13): how long a code a worker reads out stays good for
  // being typed into the tablet. Long enough to walk the client to it;
  // short enough that a code jotted down and left behind is dead by the
  // time anyone else finds it.
  kiosk_code_minutes: {
    label: "Kiosk code lifetime (minutes)",
    description:
      "How long a kiosk code works before it's typed in. It works once either way. 5 to 120 minutes.",
    default: 30,
    min: 5,
    max: 120,
  },
  // A tablet set down in a waiting room locks itself after this long
  // without a touch, so the next person to pick it up finds the code
  // screen, not somebody's half-finished answers.
  kiosk_idle_minutes: {
    label: "Kiosk idle lock (minutes)",
    description:
      "Minutes without a touch before the kiosk locks. Answers so far are kept; carrying on needs a new code. 2 to 30 minutes.",
    default: 10,
    min: 2,
    max: 30,
  },
  // Housing: how far ahead an authorization coming to its end is
  // flagged, so a renewal can be asked for before services lapse.
  cs_authorization_warning_days: {
    label: "Community Supports renewal notice (days)",
    description:
      "An approved authorization is flagged for renewal this many days before its end date. 0 to 90 days.",
    default: 30,
    min: 0,
    max: 90,
  },
  // The compliance report: how often an ECM client's assessment is done
  // again. The plans ask for reassessment without saying how often, so
  // this is NMBM's to set.
  ecm_reassessment_days: {
    label: "ECM reassessment (days)",
    description:
      "How long after an ECM client's assessment the next one is due. The compliance report counts it as a gap after that. 30 to 365 days.",
    default: 180,
    min: 30,
    max: 365,
  },
  // Partner links: a link is a way in that needs no sign-in, so how
  // many referrals one takes in an hour is capped. A partner sending a
  // busy discharge list stays well under it; a leaked link pasted into
  // a script doesn't fill the queue.
  partner_referral_hourly_limit: {
    label: "Hourly referrals per partner link",
    description:
      "After this many in an hour, a partner link refuses more until the hour has passed. 1 to 200.",
    default: 20,
    min: 1,
    max: 200,
  },
} as const;

export type AppSettingKey = keyof typeof APP_SETTINGS;
export const APP_SETTING_KEYS = Object.keys(APP_SETTINGS) as AppSettingKey[];

export const appSettingUpdateSchema = z.object({
  value: z.number().int(),
});
export type AppSettingUpdate = z.infer<typeof appSettingUpdateSchema>;
