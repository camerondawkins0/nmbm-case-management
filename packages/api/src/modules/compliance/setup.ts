import type { Db } from "@nmbm/db";
import {
  assessmentForms,
  assessmentFormVersions,
  assessmentQuestions,
  complianceSources,
  configListItems,
  intakeForms,
  intakeFormVersions,
  intakeItems,
} from "@nmbm/db";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  formSections,
  isQuestionItem,
  REPORT_TOPICS,
  REPORT_TOPIC_INFO,
  type ReportSetup,
  type ReportSource,
  type ReportTopic,
} from "@nmbm/shared";
import { unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";

// Which of NMBM's own forms, questions and referral services the
// compliance report reads (Settings, Compliance report). Kept apart from
// the forms: choosing a question takes no new version, and counts every
// answer already given.

export async function liveSources(db: Db) {
  return db.select().from(complianceSources).where(isNull(complianceSources.removedAt)).orderBy(asc(complianceSources.addedAt));
}

const plain = (s: Awaited<ReturnType<typeof liveSources>>[number]): ReportSource => ({
  formId: s.formId,
  intakeFormId: s.intakeFormId,
  questionId: s.questionId,
  serviceId: s.serviceId,
});

// The questions of each form as last published, sections beside them. A
// form never published has none, and nothing filled in to read.
async function formsToChooseFrom(db: Db): Promise<ReportSetup["forms"]> {
  const [forms, versions, intakes, intakeVersions] = await Promise.all([
    db.select({ id: assessmentForms.id, name: assessmentForms.name }).from(assessmentForms).where(eq(assessmentForms.active, true)).orderBy(asc(assessmentForms.name)),
    db.select().from(assessmentFormVersions).where(eq(assessmentFormVersions.status, "published")),
    db.select({ id: intakeForms.id, name: intakeForms.name }).from(intakeForms).where(eq(intakeForms.active, true)).orderBy(asc(intakeForms.name)),
    db.select().from(intakeFormVersions).where(eq(intakeFormVersions.status, "published")),
  ]);
  const latest = <V extends { id: string; formId: string; versionNumber: number }>(all: V[], formId: string) =>
    all.filter((v) => v.formId === formId).sort((a, b) => b.versionNumber - a.versionNumber)[0]?.id;
  const formVersion = new Map(forms.map((f) => [f.id, latest(versions, f.id)]));
  const intakeVersion = new Map(intakes.map((f) => [f.id, latest(intakeVersions, f.id)]));
  const ids = (m: Map<string, string | undefined>) => [...m.values()].filter((v): v is string => !!v);
  const [questions, items] = await Promise.all([
    ids(formVersion).length
      ? db.select().from(assessmentQuestions).where(inArray(assessmentQuestions.versionId, ids(formVersion))).orderBy(asc(assessmentQuestions.sortOrder))
      : [],
    ids(intakeVersion).length
      ? db.select().from(intakeItems).where(inArray(intakeItems.versionId, ids(intakeVersion))).orderBy(asc(intakeItems.sortOrder))
      : [],
  ]);
  return [
    ...forms.flatMap((f) => {
      const version = formVersion.get(f.id);
      if (!version) return [];
      return {
        ...f,
        kind: "form" as const,
        questions: formSections(questions.filter((q) => q.versionId === version)).flatMap((s) =>
          s.items.filter((q) => isQuestionItem(q)).map((q) => ({ id: q.stableId, prompt: q.prompt, section: s.heading })),
        ),
      };
    }),
    ...intakes.flatMap((f) => {
      const version = intakeVersion.get(f.id);
      if (!version) return [];
      let section: string | null = null;
      const own: ReportSetup["forms"][number]["questions"] = [];
      for (const i of items.filter((x) => x.versionId === version)) {
        if (i.kind === "section") section = i.title;
        else if (i.kind === "question") own.push({ id: i.stableId, prompt: i.title, section });
      }
      return { ...f, kind: "intake" as const, questions: own };
    }),
  ];
}

export async function readSetup(db: Db): Promise<ReportSetup> {
  const [live, forms, services] = await Promise.all([
    liveSources(db),
    formsToChooseFrom(db),
    db
      .select({ id: configListItems.id, label: configListItems.label })
      .from(configListItems)
      .where(and(eq(configListItems.listKey, "referral_services"), isNull(configListItems.retiredAt)))
      .orderBy(asc(configListItems.label)),
  ]);
  return {
    sources: Object.fromEntries(REPORT_TOPICS.map((t) => [t, live.filter((s) => s.topic === t).map(plain)])) as ReportSetup["sources"],
    forms,
    services,
  };
}

const keyOf = (s: ReportSource) => [s.formId, s.intakeFormId, s.questionId, s.serviceId].map((x) => x ?? "").join("|");

/** Replaces what a topic reads with the list given. What's taken off is kept, marked. */
export async function chooseSources(db: Db, topic: ReportTopic, sources: ReportSource[], actorId: string) {
  const setup = await readSetup(db);
  const { picks, label } = REPORT_TOPIC_INFO[topic];
  const had = new Map(setup.sources[topic].map((s) => [keyOf(s), s]));
  const wanted = new Map(sources.map((s) => [keyOf(s), s]));
  for (const [key, s] of wanted) {
    // Already chosen is fine to keep, even once its form is retired.
    if (had.has(key)) continue;
    const form = setup.forms.find((f) => f.id === (s.formId ?? s.intakeFormId) && (f.kind === "form") === !!s.formId);
    const oneThing = [s.formId, s.intakeFormId, s.serviceId].filter(Boolean).length === 1;
    const fits =
      picks === "service"
        ? !s.questionId && setup.services.some((x) => x.id === s.serviceId)
        : picks === "form"
          ? form?.kind === "form" && !s.questionId
          : !!form?.questions.some((q) => q.id === s.questionId);
    if (!oneThing || !fits) {
      throw unprocessable(`Choose ${picks === "service" ? "a referral service" : picks === "form" ? "one of NMBM's forms" : "a question on one of NMBM's forms"} for ${label.toLowerCase()}`);
    }
  }
  const added = [...wanted].filter(([key]) => !had.has(key)).map(([, s]) => s);
  const removed = (await liveSources(db)).filter((s) => s.topic === topic && !wanted.has(keyOf(plain(s))));
  if (added.length === 0 && removed.length === 0) return;
  await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    if (removed.length > 0) {
      await tx
        .update(complianceSources)
        .set({ removedAt: new Date(), removedById: actorId })
        .where(inArray(complianceSources.id, removed.map((s) => s.id)));
    }
    if (added.length > 0) {
      // Two people choosing the same one at once: one row, whoever was first.
      await tx.insert(complianceSources).values(added.map((s) => ({ ...s, topic, addedById: actorId }))).onConflictDoNothing();
    }
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "compliance.setup_changed",
      entityType: "user",
      entityId: actorId,
      detail: `${label}: ${added.length} added, ${removed.length} removed`,
    });
  });
}
