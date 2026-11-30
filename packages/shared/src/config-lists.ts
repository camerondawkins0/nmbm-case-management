import { z } from "zod";
import { CONSENT_TYPES, CONTACT_RESULTS } from "./enums.js";

// The lists other pages offer as choices, kept by NMBM's administrator
// rather than in code: what a contact was for, what a client is referred
// for and to whom, which consent forms NMBM uses. Each is declared here so
// the server, the admin page and the forms agree on what a list is for.
//
// Lists that drive a rule are not here. A payer decides whether Molina's
// warning letter is owed; a closure reason decides whether the missed-
// contact count applies; a release of information is what lets a referral
// go out; the housing services and units are DHCS's. Changing one of those
// from a screen would change what the app enforces, so they stay in code
// and the admin page shows them, read-only, with the reason.
export const CONFIG_LISTS = {
  note_services: {
    label: "Note services",
    item: "service",
    description: "What a contact was for. Chosen when a contact is logged, and shown with the note in review and in the record export.",
    usedOn: "Log a contact attempt",
  },
  referral_services: {
    label: "Referral services",
    item: "service",
    description: "What a client is referred out for.",
    usedOn: "Refer out",
  },
  referral_partners: {
    label: "Partner agencies",
    item: "agency",
    description: "The organizations NMBM refers clients to.",
    usedOn: "Refer out",
  },
  consent_forms: {
    label: "Consent forms",
    item: "form",
    description: "The signed forms NMBM keeps on file. Each counts as one kind of consent; a release of information is what lets a referral go out.",
    usedOn: "Record a signed form",
  },
} as const;

export type ConfigListKey = keyof typeof CONFIG_LISTS;
export const CONFIG_LIST_KEYS = Object.keys(CONFIG_LISTS) as ConfigListKey[];
export const isConfigListKey = (v: string): v is ConfigListKey => v in CONFIG_LISTS;

// What can be written about an item. A consent form says which kind of
// consent it is; nothing else does.
const label = z.string().trim().min(1, "Give it a name").max(120, "Keep the name under 120 characters");
const description = z.string().trim().max(300, "Keep the description under 300 characters").nullish();

export const configItemCreateSchema = z.object({
  label,
  description,
  consentType: z.enum(CONSENT_TYPES).nullish(),
});
export type ConfigItemCreate = z.infer<typeof configItemCreateSchema>;

export const configItemUpdateSchema = z
  .object({ label: label.optional(), description, consentType: z.enum(CONSENT_TYPES).nullish() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");
export type ConfigItemUpdate = z.infer<typeof configItemUpdateSchema>;

// The whole order of a list's active items, top first.
export const configReorderSchema = z.object({ ids: z.array(z.string().uuid()).min(1) });

// A note template: a named starting point for a note. Choosing one fills
// in the note's text, and the service and outcome when it has them; the
// worker still edits and saves the note as their own.
export const noteTemplateSchema = z.object({
  name: z.string().trim().min(1, "Give the template a name").max(80, "Keep the name under 80 characters"),
  body: z.string().trim().min(1, "A template needs some text").max(4000, "Keep the text under 4,000 characters"),
  serviceId: z.string().uuid().nullish(),
  contactResult: z.enum(CONTACT_RESULTS).nullish(),
});
export type NoteTemplateInput = z.infer<typeof noteTemplateSchema>;
export const noteTemplateUpdateSchema = noteTemplateSchema
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");
