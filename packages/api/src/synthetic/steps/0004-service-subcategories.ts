import { and, asc, eq, inArray, isNull, like } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import { configListItems, notes, users } from "@nmbm/db";
import { addItem } from "../../modules/config/service.js";
import { rng } from "../helpers.js";

// Subcategories under some of the demo's note services (migration 0049),
// and most of the demo notes for those services put under one, so the
// form, Settings and a contacts report by subcategory all have something
// in them. Some notes stay at the service, as notes written before it was
// broken down do.

const DOMAIN = "nmbm.example.org";

const SUBCATEGORIES: Record<string, string[]> = {
  "Care coordination": ["Appointment scheduling", "Specialist follow-up", "Medication support", "Other"],
  "Benefits enrollment": ["Medi-Cal", "CalFresh", "SSI or SSDI", "Other"],
  "Housing navigation": ["Housing search", "Application help", "Landlord contact", "Other"],
};

export async function run(db: Db): Promise<string> {
  const r = rng(49);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, `admin@${DOMAIN}`));
  if (!admin) return "no demo administrator";
  // Nobody outside the demo: only notes its own accounts wrote.
  const staff = db.select({ id: users.id }).from(users).where(like(users.email, `%@${DOMAIN}`));

  let added = 0;
  let moved = 0;
  for (const [service, labels] of Object.entries(SUBCATEGORIES)) {
    // Only a service that's there and current: whoever uses staging may
    // have retired, renamed or already broken one down.
    const [parent] = await db
      .select()
      .from(configListItems)
      .where(and(eq(configListItems.listKey, "note_services"), eq(configListItems.label, service), isNull(configListItems.retiredAt), isNull(configListItems.parentId)));
    if (!parent) continue;
    const already = await db.select({ id: configListItems.id }).from(configListItems).where(eq(configListItems.parentId, parent.id));
    if (already.length > 0) continue;
    const ids: string[] = [];
    for (const label of labels) {
      ids.push((await addItem(db, "note_services", { label, parentId: parent.id }, admin.id)).id);
      added++;
    }
    const written = await db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.serviceId, parent.id), inArray(notes.authorId, staff)))
      .orderBy(asc(notes.serviceDate), asc(notes.createdAt), asc(notes.id));
    for (const note of written) {
      if (!r.chance(0.8)) continue;
      await db.update(notes).set({ serviceId: r.pick(ids) }).where(eq(notes.id, note.id));
      moved++;
    }
  }
  return `${added} subcategories, ${moved} notes`;
}
