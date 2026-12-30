import { ORG_TIME_ZONE } from "./participant-details.js";

const hour = new Intl.DateTimeFormat("en-US", { timeZone: ORG_TIME_ZONE, hour: "numeric", hourCycle: "h23" });

/**
 * Today's greeting, by the clock in Long Beach like every other time on
 * screen. The small hours are still the evening before to whoever is up.
 */
export function greetingAt(now = new Date()): string {
  const h = Number(hour.format(now));
  if (h >= 5 && h < 12) return "Good morning";
  if (h >= 12 && h < 17) return "Good afternoon";
  return "Good evening";
}
