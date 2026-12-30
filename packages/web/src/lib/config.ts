import { useEffect, useState } from "react";
import { CONFIG_LIST_KEYS, subcategoryName, type ClinicalNoteForm, type ConfigListKey, type ConsentType, type ContactResult, type CsService, type HousingActivity, type NoteTemplateItem } from "@nmbm/shared";
import { api } from "./api.js";

// The lists NMBM's administrator keeps (Settings), as the forms offer
// them: active items only, in the administrator's order.
export type ConfigItem = {
  id: string;
  // Note services only: the service this is a subcategory of.
  parentId: string | null;
  label: string;
  description: string | null;
  consentType: ConsentType | null;
  exitCounts: string[] | null;
  // Note services only: notes for it count as housing work, under one of
  // these Community Supports, logged as this activity.
  housingServices: CsService[] | null;
  housingActivity: HousingActivity | null;
};
export type ConfigLists = Record<ConfigListKey, ConfigItem[]>;
export type NoteTemplate = {
  id: string;
  name: string;
  body: string;
  serviceId: string | null;
  serviceName: string | null;
  serviceRetired: boolean;
  contactResult: ContactResult | null;
  // A clinical form (SOAP, DAP, GIRP): the note is written section by
  // section, and the template has no text.
  form: ClinicalNoteForm | null;
  // Built from fields in Settings: the version new notes are written on
  // and its questions. Null for text and clinical form templates.
  built: boolean;
  versionId: string | null;
  items: NoteTemplateItem[] | null;
  description: string | null;
  // A note from it names a care plan goal.
  goalRequired: boolean;
};

type ServiceItem = { id: string; parentId: string | null; label: string };

// Services in the administrator's order, each with its subcategories.
export function groupServices<T extends ServiceItem>(items: T[]): { service: T; subcategories: T[] }[] {
  return items.filter((i) => !i.parentId).map((service) => ({ service, subcategories: items.filter((i) => i.parentId === service.id) }));
}

// One flat list for a single dropdown, each service followed by its own.
export function serviceChoices(items: ServiceItem[]): { id: string; name: string }[] {
  return groupServices(items).flatMap(({ service, subcategories }) => [
    { id: service.id, name: service.label },
    ...subcategories.map((s) => ({ id: s.id, name: subcategoryName(service.label, s.label) })),
  ]);
}

const emptyLists = () => Object.fromEntries(CONFIG_LIST_KEYS.map((k) => [k, []])) as unknown as ConfigLists;

// Fetched once per visit and shared by every form on the page; the
// administrator's page drops the copy when it changes a list. A failed
// fetch leaves the lists empty, and each form falls back to typing.
let lists: Promise<ConfigLists> | null = null;
// Per record: a template can be kept to clients with some client tags.
const templates = new Map<string, Promise<NoteTemplate[]>>();

export function forgetConfig() {
  lists = null;
  templates.clear();
}

function useShared<T>(load: () => Promise<T>, fallback: T) {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    load().then(
      (v) => live && setValue(v),
      () => live && setValue(fallback),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return value;
}

// `enabled` false for someone who can't fill in the form: no request, and
// the form (which they won't see) gets empty lists.
export function useConfigLists(enabled = true) {
  return useShared(
    () => (enabled ? (lists ??= api<ConfigLists>("/api/config/lists").catch(() => emptyLists())) : Promise.resolve(emptyLists())),
    emptyLists(),
  );
}

// The templates offered to the signed-in person on this record: the
// server leaves out those kept to other roles, to clinical staff, or to
// clients with tags this one doesn't have today.
export function useNoteTemplates(participantId: string, enabled = true) {
  return useShared(() => {
    if (!enabled) return Promise.resolve([] as NoteTemplate[]);
    let pending = templates.get(participantId);
    if (!pending) {
      pending = api<NoteTemplate[]>(`/api/note-templates?participantId=${encodeURIComponent(participantId)}`).catch(() => []);
      templates.set(participantId, pending);
    }
    return pending;
  }, [] as NoteTemplate[]);
}
