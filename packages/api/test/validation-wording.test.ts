import { describe, it, expect } from "vitest";
import { documentUploadSchema, partnerReferralSubmitSchema, staffInviteCreateSchema } from "@nmbm/shared";
import type { z } from "zod";

// Words for a refused form come from the schema, or from
// shared/zod-wording.ts when it has none — never from Zod, which rewords
// its own between versions and lists types and codes at people.
const said = (schema: z.ZodType, value: unknown) =>
  Object.fromEntries((schema.safeParse(value).error?.issues ?? []).map((i) => [i.path.join("."), i.message]));

describe("what a refused form says", () => {
  it("keeps the app's own words", () => {
    expect(said(documentUploadSchema, { filename: "", contentType: "text/html", sizeBytes: 1.5 })).toMatchObject({
      filename: "String must contain at least 1 character(s)",
      contentType: "Upload a PDF or a photo (JPEG, PNG, HEIC or WebP)",
      sizeBytes: "Expected integer, received float",
    });
    expect(said(documentUploadSchema, {})).toMatchObject({ filename: "Required", sizeBytes: "Required" });
    expect(said(staffInviteCreateSchema, { email: "not an address", roleCodes: ["x"] })).toMatchObject({ email: "Invalid email" });
    expect(said(partnerReferralSubmitSchema, {})).toMatchObject({ firstName: "Enter their first name", consent: "Confirm the person agreed to be referred" });
  });
});
