import { z } from "zod";
import { CONSENT_TYPES, CLIENT_CONTACT_RESULTS } from "./enums.js";
import { HOUSING_ACTIVITIES, NOTE_HOUSING_SERVICES } from "./housing.js";
import { EXIT_OUTCOME_COUNTS } from "./interim-housing.js";
import { CLINICAL_NOTE_FORMS } from "./clinical-notes.js";
import { NOTE_TEMPLATE_STARTS } from "./note-templates.js";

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
    description:
      "What a contact was for. Chosen when a contact is logged, and shown with the note in review and in the record export. A service can have subcategories: the note form then asks for one of them, and reports can break the service down by them.",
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
  // The tag on each care plan goal, so a plan reads at a glance.
  care_plan_goal_categories: {
    label: "Goal categories",
    item: "category",
    description: "The tag on each care plan goal: what the goal is about, at a glance. Chosen when a goal is added to a care plan.",
    usedOn: "Add a goal to a care plan",
  },
  // What a client is served under: a funding contract or a funded program
  // (client-tags.ts). Not the classes on the Programs page, which are
  // cohorts people attend.
  client_tags: {
    label: "Client tags",
    item: "tag",
    description:
      "The contracts and funded programs a client is served under. Added on a client's record, shown on the Clients list and filtered by there, and in reports. Not the classes on the Programs page.",
    usedOn: "A client's record (Case tab)",
  },
  // ICD-10 codes NMBM bills under, offered when a note is billed beside
  // the built-in social needs codes (SDOH_DIAGNOSIS_CODES). Each item's
  // name is the code itself; its description says what the code means.
  diagnosis_codes: {
    label: "Diagnosis codes",
    item: "code",
    description:
      "The ICD-10 codes NMBM bills under, beyond the social needs (Z59) codes that are always offered. The name is the code, like F32.9, and the description says what it means.",
    usedOn: "Billing a note (Health plan billing)",
  },
  // Interim housing: the placement dropdowns, and how a stay ended.
  housing_agreements: {
    label: "Housing agreements",
    item: "agreement",
    description: "What a resident is housed under. Chosen when somebody is placed in a bed.",
    usedOn: "Place somebody in a bed",
  },
  housing_referral_sources: {
    label: "Housing referral sources",
    item: "source",
    description: "Where a placement came from.",
    usedOn: "Place somebody in a bed",
  },
  housing_target_populations: {
    label: "Housing target populations",
    item: "population",
    description: "Which group a placement counts toward.",
    usedOn: "Place somebody in a bed",
  },
  housing_exit_outcomes: {
    label: "Housing exit outcomes",
    item: "outcome",
    description:
      "Where a resident went when they left. What each counts as is what the quarterly rates are summed over, so an outcome that counts as nothing counts toward nothing.",
    usedOn: "Record a resident's exit",
  },
  // What a partner agency can tick when they refer someone through their
  // link. Anything else goes in the form's "Additional needs" box.
  partner_referral_needs: {
    label: "Partner referral needs",
    item: "need",
    description:
      "The needs and services a partner agency can tick when they refer someone through their partner link. They can also write in anything that isn't listed.",
    usedOn: "A partner's referral form",
  },
} as const;

export type ConfigListKey = keyof typeof CONFIG_LISTS;
export const CONFIG_LIST_KEYS = Object.keys(CONFIG_LISTS) as ConfigListKey[];
export const isConfigListKey = (v: string): v is ConfigListKey => v in CONFIG_LISTS;

// Lists whose items can have subcategories, one level deep. The database
// checks the same (migration 0049), so another list needs a migration too.
export const listHasSubcategories = (key: ConfigListKey) => key === "note_services";

// A subcategory as it reads anywhere on its own: "Housing: Rental search".
export const subcategoryName = (parent: string, label: string) => `${parent}: ${label}`;

// What can be written about an item. A consent form says which kind of
// consent it is, and a housing exit outcome what it counts as; nothing
// else has either.
const label = z.string().trim().min(1, "Give it a name").max(120, "Keep the name under 120 characters");
const description = z.string().trim().max(300, "Keep the description under 300 characters").nullish();

// Housing exit outcomes only: what the outcome counts as in the figures.
const exitCounts = z.array(z.enum(EXIT_OUTCOME_COUNTS)).max(EXIT_OUTCOME_COUNTS.length).nullish();

// Note services only: notes for this service count as housing work, under
// either of these Community Supports, logged as this activity. Null turns
// it off.
const housingWork = z
  .object({
    services: z.array(z.enum(NOTE_HOUSING_SERVICES)).min(1, "Choose which Community Support it counts under").max(NOTE_HOUSING_SERVICES.length),
    activity: z.enum(HOUSING_ACTIVITIES),
  })
  .nullish();

export const configItemCreateSchema = z.object({
  label,
  description,
  consentType: z.enum(CONSENT_TYPES).nullish(),
  exitCounts,
  housingWork,
  // The service a new subcategory goes under.
  parentId: z.string().uuid().nullish(),
});
export type ConfigItemCreate = z.infer<typeof configItemCreateSchema>;

export const configItemUpdateSchema = z
  .object({
    label: label.optional(),
    description,
    consentType: z.enum(CONSENT_TYPES).nullish(),
    exitCounts,
    housingWork,
    // Moves an item under a service, or (null) out to be one of its own.
    parentId: z.string().uuid().nullish(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");
export type ConfigItemUpdate = z.infer<typeof configItemUpdateSchema>;

// The whole order of a list's active items, top first.
export const configReorderSchema = z.object({ ids: z.array(z.string().uuid()).min(1) });
// Or of one service's subcategories, when it's named.
export const configItemReorderSchema = configReorderSchema.extend({ parentId: z.string().uuid().nullish() });

// A note template: a named starting point for a note. Choosing one fills
// in the note's text, and the service and outcome when it has them; the
// worker still edits and saves the note as their own.
//
// A template can instead open one of the clinical forms (SOAP, DAP, GIRP:
// clinical-notes.ts): the note is then written section by section, and
// the template has no text of its own. Retiring it is how the
// administrator stops offering that form. The form is fixed when the
// template is made — a template that changed form would change what the
// notes started from it claim to be.
//
// A template can also be built from fields in Settings (note-templates.ts,
// migration 0040), with versions; it then has no text either. And any
// template can be offered only to some roles, on records with some client
// tags, or to clinical staff, and can require a care plan goal.
const templateFields = {
  name: z.string().trim().min(1, "Give the template a name").max(80, "Keep the name under 80 characters"),
  body: z.string().trim().max(4000, "Keep the text under 4,000 characters"),
  serviceId: z.string().uuid().nullish(),
  contactResult: z.enum(CLIENT_CONTACT_RESULTS).nullish(),
  description: z.string().trim().max(500, "Keep the description under 500 characters").nullish(),
  roleIds: z.array(z.string().uuid()).max(50).optional(),
  tagIds: z.array(z.string().uuid()).max(100).optional(),
  clinicalStaffOnly: z.boolean().optional(),
  goalRequired: z.boolean().optional(),
};
export const noteTemplateSchema = z
  .object({
    ...templateFields,
    body: templateFields.body.default(""),
    form: z.enum(CLINICAL_NOTE_FORMS).nullish(),
    built: z.boolean().optional(),
    // A built template can start as a copy of a clinical form's fields.
    startFrom: z.enum(NOTE_TEMPLATE_STARTS).nullish(),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (v.built) {
      if (v.form) issue("form", "A built template has its own fields, not a clinical form");
      if (v.body) issue("body", "A built template has its fields, not text");
      return;
    }
    if (v.startFrom) issue("startFrom", "Only a built template starts from a form's fields");
    if (!v.form && !v.body) issue("body", "A template needs some text");
    if (v.form && v.body) issue("body", "A clinical form template has its sections, not text");
    if (v.form && v.contactResult === "no_contact") issue("contactResult", "A clinical form is for a session that happened");
  });
export type NoteTemplateInput = z.infer<typeof noteTemplateSchema>;
export const noteTemplateUpdateSchema = z
  .object(templateFields)
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");
export type NoteTemplateUpdate = z.infer<typeof noteTemplateUpdateSchema>;
