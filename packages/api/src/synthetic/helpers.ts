import { addDays, todayInOrg, visibleIntakeItems, visibleQuestionIds, type Answers, type IntakeCoreValues, type IntakeItem } from "@nmbm/shared";

// The same invented data on every fresh database, so a screenshot or a
// bug report from one staging rebuild matches the next.
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
    chance: (p: number) => next() < p,
  };
}
export type Rng = ReturnType<typeof rng>;

// Long Beach's day n days back, as the server decides every date.
export const dayAgo = (n: number) => addDays(todayInOrg(), -n);

// An instant n days back, mid-morning Pacific, so a timestamp never
// lands on the day before its own date in the org's time zone.
export function at(n: number, hour = 10) {
  const d = new Date(`${dayAgo(n)}T00:00:00-08:00`);
  d.setUTCHours(d.getUTCHours() + hour);
  return d;
}

// A 1×1 PNG, for a consent that only takes a drawn signature.
const DOT_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

type Choice = { value: string; label: string };
type Answerable = { stableId: string; title: string; type: string; options: Choice[] };

function answerFor(q: Answerable, r: Rng, person: { first: string; last: string }) {
  switch (q.type) {
    case "short_text":
      if (/language/i.test(q.title)) return r.pick(["Tagalog", "Khmer", "Vietnamese"]);
      if (/name/i.test(q.title)) return /guardian|parent/i.test(q.title) ? `Pat ${person.last}` : person.first;
      return r.pick(["With a cousin on 7th Street", "Car, near the park", "Friend's couch this week"]);
    case "long_text":
      return r.pick([
        "Talked it through at intake. Nothing more to add for now.",
        "Would like help with the bus pass and a food bank closer to home.",
        "Prefers calls after 3pm; works mornings.",
      ]);
    case "single_choice":
      return r.pick(q.options).value;
    case "multi_choice": {
      const picked = q.options.filter(() => r.chance(0.4));
      return (picked.length > 0 ? picked : [r.pick(q.options)]).map((o) => o.value);
    }
    case "yes_no":
      return r.chance(0.5) ? "yes" : "no";
    case "date":
      return dayAgo(r.int(20, 400));
    case "number":
      return r.int(1, 5);
    default:
      return undefined;
  }
}

// A filled-in intake for the given form, answered the way a person at
// the desk might: in order, so a rule sees the answers before it, and
// never into an upload it requires (the demo can't attach a real file).
export function fillIntake(
  items: IntakeItem[],
  core: IntakeCoreValues,
  person: { first: string; last: string },
  r: Rng,
) {
  const answers: Answers = {};
  const signatures: { itemId: string; kind: "typed" | "drawn"; typedName?: string; image?: string }[] = [];
  const ordered = [...items].sort((a, b) => a.sortOrder - b.sortOrder);
  const requiredUploadShowing = (a: Answers) => {
    const visible = visibleIntakeItems(items, a, core);
    return items.some((i) => i.kind === "document" && i.required && visible.has(i.stableId));
  };
  for (const item of ordered) {
    if (!visibleIntakeItems(items, answers, core).has(item.stableId)) continue;
    if (item.kind === "question") {
      let value = answerFor({ ...item, type: item.questionType! }, r, person);
      // A "yes" that asks for a file it requires becomes a "no".
      if (item.questionType === "yes_no" && value === "yes" && requiredUploadShowing({ ...answers, [item.stableId]: "yes" })) value = "no";
      if (value !== undefined && (item.required || r.chance(0.8))) answers[item.stableId] = value;
    }
    if (item.kind === "consent") {
      const agreed = item.required || r.chance(0.8);
      answers[item.stableId] = agreed ? "agreed" : "declined";
      const option = item.signature ?? "none";
      if (agreed && option !== "none") {
        signatures.push(
          option === "drawn"
            ? { itemId: item.stableId, kind: "drawn", image: DOT_PNG }
            : { itemId: item.stableId, kind: "typed", typedName: `${person.first} ${person.last}` },
        );
      }
    }
  }
  if (requiredUploadShowing(answers)) {
    throw new Error("The default intake form requires an upload no answer avoids; the demo can't attach a file.");
  }
  return { answers, signatures };
}

// The same for an assessment form's questions.
export function fillAssessment(
  questions: { stableId: string; sortOrder: number; kind?: string; type: string | null; prompt: string; options: Choice[]; showIf?: unknown }[],
  person: { first: string; last: string },
  r: Rng,
) {
  const answers: Answers = {};
  for (const q of [...questions].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (!q.type || !visibleQuestionIds(questions, answers).has(q.stableId)) continue;
    const value = answerFor({ ...q, type: q.type, title: q.prompt }, r, person);
    if (value !== undefined) answers[q.stableId] = value;
  }
  return answers;
}
