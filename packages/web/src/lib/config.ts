import { useEffect, useState } from "react";
import { CONFIG_LIST_KEYS, type ClinicalNoteForm, type ConfigListKey, type ConsentType, type ContactResult } from "@nmbm/shared";
import { api } from "./api.js";

// The lists NMBM's administrator keeps (Settings), as the forms offer
// them: active items only, in the administrator's order.
export type ConfigItem = { id: string; label: string; description: string | null; consentType: ConsentType | null; exitCounts: string[] | null };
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
};

const emptyLists = () => Object.fromEntries(CONFIG_LIST_KEYS.map((k) => [k, []])) as unknown as ConfigLists;

// Fetched once per visit and shared by every form on the page; the
// administrator's page drops the copy when it changes a list. A failed
// fetch leaves the lists empty, and each form falls back to typing.
let lists: Promise<ConfigLists> | null = null;
let templates: Promise<NoteTemplate[]> | null = null;

export function forgetConfig() {
  lists = null;
  templates = null;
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

export function useNoteTemplates(enabled = true) {
  return useShared(
    () => (enabled ? (templates ??= api<NoteTemplate[]>("/api/note-templates").catch(() => [])) : Promise.resolve([])),
    [] as NoteTemplate[],
  );
}
