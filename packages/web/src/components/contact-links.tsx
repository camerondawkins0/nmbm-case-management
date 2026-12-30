import { formatPhone } from "@nmbm/shared";
import type { ClientDetails } from "../lib/types.js";

// A phone number, an email address and a street address as things to press:
// on a phone they start the call, open the mail app and open the map.

export function PhoneLink({ value }: { value: string | null | undefined }) {
  if (!value) return null;
  // Stored as ten digits. Anything else is from before that was checked,
  // and dialing a guess at it could ring a stranger.
  if (!/^\d{10}$/.test(value)) return <>{value}</>;
  return (
    <a href={`tel:+1${value}`} className="ds-link whitespace-nowrap">
      {formatPhone(value)}
    </a>
  );
}

export function EmailLink({ value }: { value: string | null | undefined }) {
  if (!value) return null;
  return (
    <a href={`mailto:${encodeURIComponent(value).replace("%40", "@")}`} className="ds-link break-words">
      {value}
    </a>
  );
}

// Google Maps is told the street address and nothing else: not whose it is,
// not the unit or shelter written on the second line, and (noreferrer) not
// which page of this app it was opened from. Nothing is sent until it's
// pressed.
export function DirectionsLink({ details }: { details: Pick<ClientDetails, "addressLine1" | "city" | "state" | "postalCode"> }) {
  // A city alone is nowhere to go.
  if (!details.addressLine1) return null;
  const place = [details.addressLine1, details.city, [details.state, details.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return (
    <a
      href={`https://www.google.com/maps/dir/?${new URLSearchParams({ api: "1", destination: place })}`}
      target="_blank"
      rel="noopener noreferrer"
      className="ds-link print:hidden"
    >
      Get directions
    </a>
  );
}
