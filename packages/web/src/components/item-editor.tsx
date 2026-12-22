import {
  CHOICE_TYPES,
  CONSENT_ANSWER_OPTIONS,
  CONSENT_TYPES,
  CONSENT_TYPE_LABELS,
  INTAKE_SIGNATURE_LABELS,
  INTAKE_SIGNATURE_OPTIONS,
  YES_NO_OPTIONS,
  isGridType,
  type IntakeItemKind,
  type QuestionOption,
  type QuestionType,
  type ShowIf,
  type ShowIfCondition,
} from "@nmbm/shared";
import type { IntakeItem } from "../lib/types.js";
import { QUESTION_TYPE_LABELS, QUESTION_TYPE_ORDER } from "../lib/labels.js";
import { ChoiceEditor, choicesSummary, startingChoices } from "./choice-editor.js";
import { Pill } from "./flags.js";
import { IntakeText } from "./info-text.js";

// One item of a form being built: a section, question, document,
// consent or information, with its rule. The intake builder and the form
// builder share it, so a section or an upload is made the same way in
// both (the form builder doesn't offer consents, which open with a stay).

const inputClass = "nmbm-control";

export const ITEM_KIND_LABELS: Record<IntakeItemKind, string> = {
  section: "Section",
  question: "Question",
  document: "Document upload",
  consent: "Consent",
  info: "Information",
};

const TITLE_LABELS: Record<IntakeItemKind, string> = {
  section: "Section heading",
  question: "Question",
  document: "Document to upload",
  consent: "Name of the consent",
  info: "Heading",
};

// What a rule can follow.
export type Target = { id: string; label: string; type: QuestionType; options: QuestionOption[] };

// Any question or consent before an item. An intake adds its admission
// fields in front.
export function targetsBefore(items: IntakeItem[], index: number): Target[] {
  const earlier: Target[] = [];
  for (const x of items.slice(0, index)) {
    if (x.kind === "consent")
      earlier.push({
        id: x.stableId,
        label: x.title || "untitled consent",
        type: "single_choice",
        options: CONSENT_ANSWER_OPTIONS,
      });
    if (
      x.kind === "question" &&
      x.questionType &&
      (x.questionType === "yes_no" || x.questionType === "number" || CHOICE_TYPES.has(x.questionType))
    ) {
      earlier.push({
        id: x.stableId,
        label: x.title || "untitled question",
        type: x.questionType,
        options: x.questionType === "yes_no" ? YES_NO_OPTIONS : x.options,
      });
    }
  }
  return earlier;
}

const OP_WORDS: Record<string, string> = { eq: "is", ne: "is not", lt: "is under", gt: "is over", in: "is", not_in: "is not" };

function describeRule(rule: ShowIf, targets: Target[], kind: IntakeItemKind) {
  const parts = rule.conditions.map((c) => {
    const t = targets.find((x) => x.id === c.questionId);
    if (!t) return "something that isn't before it";
    if (c.op === "answered") return `“${t.label}” is answered`;
    if (c.op === "not_answered") return `“${t.label}” isn't answered`;
    const label = (v: string | number) => t.options.find((o) => o.value === String(v))?.label ?? String(v);
    const value = Array.isArray(c.value) ? c.value.map(label).join(" or ") : label(c.value ?? "");
    return `“${t.label}” ${OP_WORDS[c.op]} ${value}`;
  });
  return `${kind === "section" ? "Asked only when" : "Shown only when"} ${parts.join(rule.mode === "any" ? " or " : " and ")}`;
}

// The buttons that add to the end of the list, one for each kind.
export function AddItemBar<K extends IntakeItemKind>({ kinds, onAdd }: { kinds: readonly K[]; onAdd: (kind: K) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-ds-muted">Add:</span>
      {kinds.map((kind) => (
        <button key={kind} type="button" onClick={() => onAdd(kind)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
          {ITEM_KIND_LABELS[kind]}
        </button>
      ))}
    </div>
  );
}

export function PublishProblems({ problems }: { problems: { message: string }[] }) {
  if (problems.length === 0) return null;
  return (
    <div className="text-xs text-ds-muted">
      <p>Before this can be published:</p>
      <ul className="ml-4 list-disc">
        {problems.map((p, k) => (
          <li key={k}>{p.message}</li>
        ))}
      </ul>
    </div>
  );
}

export function ItemSummary({ item, targets }: { item: IntakeItem; targets: Target[] }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={item.kind === "section" ? "gold" : "muted"}>{ITEM_KIND_LABELS[item.kind]}</Pill>
        <span className="text-sm font-medium text-ds-ink">
          {item.title}
          {item.required && <span className="text-state-alert"> *</span>}
        </span>
      </div>
      {item.kind === "question" && item.questionType && (
        <p className="text-xs text-ds-muted">
          {QUESTION_TYPE_LABELS[item.questionType]}
          {item.options.length > 0 && `: ${choicesSummary({ ...item, type: item.questionType })}`}
        </p>
      )}
      {item.kind === "consent" && item.consentType && (
        <p className="text-xs text-ds-muted">
          {CONSENT_TYPE_LABELS[item.consentType]} · {INTAKE_SIGNATURE_LABELS[item.signature]}
        </p>
      )}
      {(item.kind === "consent" || item.kind === "info") && item.body && (
        <details className="text-xs text-ds-secondary">
          <summary className="cursor-pointer text-ds-muted">The text</summary>
          <IntakeText text={item.body} className="mt-1" />
        </details>
      )}
      {item.showIf && <p className="text-xs text-ds-muted">{describeRule(item.showIf, targets, item.kind)}</p>}
    </div>
  );
}

export function ItemEditor({
  item,
  index,
  count,
  targets,
  onChange,
  onMove,
  onRemove,
}: {
  item: IntakeItem;
  index: number;
  count: number;
  targets: Target[];
  onChange: (patch: Partial<IntakeItem>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Pill tone={item.kind === "section" ? "gold" : "muted"}>{ITEM_KIND_LABELS[item.kind]}</Pill>
        <div className="flex gap-1 text-xs">
          <button
            disabled={index === 0}
            onClick={() => onMove(-1)}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            aria-label="Move up"
          >
            ↑
          </button>
          <button
            disabled={index === count - 1}
            onClick={() => onMove(1)}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            aria-label="Move down"
          >
            ↓
          </button>
          <button onClick={onRemove} className="nmbm-btn nmbm-btn--danger nmbm-btn--sm">
            Remove
          </button>
        </div>
      </div>

      <label className="ds-field">
        {TITLE_LABELS[item.kind]}
        <input value={item.title} onChange={(e) => onChange({ title: e.target.value })} className={inputClass} />
      </label>

      {item.kind === "question" && (
        <label className="ds-field">
          Answer
          <select
            value={item.questionType ?? "short_text"}
            onChange={(e) => {
              const type = e.target.value as QuestionType;
              onChange({ questionType: type, ...startingChoices(type, item) });
            }}
            className={inputClass}
          >
            {QUESTION_TYPE_ORDER.map((t) => (
              <option key={t} value={t}>
                {QUESTION_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
      )}

      {item.kind === "consent" && (
        <label className="ds-field">
          Kind of consent
          <select
            value={item.consentType ?? "general_services"}
            onChange={(e) => onChange({ consentType: e.target.value as IntakeItem["consentType"] })}
            className={inputClass}
          >
            {CONSENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {CONSENT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <span className="text-xs text-ds-muted">
            Agreeing records this consent on the client's record, expiring a year after enrollment. A release of information is
            what lets staff refer them out.
          </span>
        </label>
      )}

      {item.kind === "consent" && (
        <label className="ds-field">
          Signature
          <select
            value={item.signature}
            onChange={(e) => onChange({ signature: e.target.value as IntakeItem["signature"] })}
            className={inputClass}
          >
            {INTAKE_SIGNATURE_OPTIONS.map((o) => (
              <option key={o} value={o}>
                {INTAKE_SIGNATURE_LABELS[o]}
              </option>
            ))}
          </select>
          <span className="text-xs text-ds-muted">
            Asked for once they agree. Typed is their full name; drawn is signed on the screen with a finger, stylus or mouse.
          </span>
        </label>
      )}

      {item.kind !== "section" && (
        <label className="ds-field">
          {item.kind === "consent" ? "The consent's text" : item.kind === "info" ? "Text" : "Help text (optional)"}
          {item.kind === "consent" || item.kind === "info" ? (
            <textarea
              rows={item.kind === "consent" ? 8 : 3}
              value={item.body ?? ""}
              onChange={(e) => onChange({ body: e.target.value || null })}
              className={inputClass}
            />
          ) : (
            <input value={item.body ?? ""} onChange={(e) => onChange({ body: e.target.value || null })} className={inputClass} />
          )}
          {(item.kind === "consent" || item.kind === "info") && (
            <span className="text-xs text-ds-muted">
              A blank line starts a new paragraph; lines starting with “- ” make a list.
            </span>
          )}
        </label>
      )}

      {item.kind === "question" && (
        <ChoiceEditor type={item.questionType} options={item.options} subquestions={item.subquestions} onChange={onChange} />
      )}

      {(item.kind === "question" || item.kind === "document" || item.kind === "consent") && (
        <label className="ds-check flex">
          <input type="checkbox" checked={item.required} onChange={(e) => onChange({ required: e.target.checked })} />
          {item.kind === "consent"
            ? "Required for admission (must be agreed to)"
            : item.kind === "document"
              ? "Required (when shown): a file must be chosen"
              : isGridType(item.questionType)
                ? "Required (when shown): every question in the grid answered"
                : "Required (when shown)"}
        </label>
      )}

      <RuleEditor item={item} targets={targets} onChange={(showIf) => onChange({ showIf })} />
    </div>
  );
}

// The rule the builder writes: one condition on an earlier answer or an
// admission field. The engine takes more (several conditions, any/all);
// a rule like that is shown read-only with a way to remove it.
function RuleEditor({
  item,
  targets,
  onChange,
}: {
  item: IntakeItem;
  targets: Target[];
  onChange: (showIf: ShowIf | null) => void;
}) {
  const rule = item.showIf;
  if (!rule && targets.length === 0) return null;
  if (rule && rule.conditions.length !== 1) {
    return (
      <p className="text-xs text-ds-muted">
        {describeRule(rule, targets, item.kind)}.{" "}
        <button onClick={() => onChange(null)} className="ds-text-btn">
          Remove the rule
        </button>
      </p>
    );
  }
  const c: ShowIfCondition | null = rule?.conditions[0] ?? null;
  const target = c ? (targets.find((t) => t.id === c.questionId) ?? null) : null;
  const set = (next: ShowIfCondition) => onChange({ mode: "all", conditions: [next] });
  const numeric = target?.type === "number";

  return (
    <div className="flex flex-col gap-1.5 rounded bg-ds-subtle p-2 text-sm">
      <span className="text-xs text-ds-muted">
        {rule && target ? describeRule(rule, targets, item.kind) : item.kind === "section" ? "Always asked" : "Always shown"}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs">{item.kind === "section" ? "Skip this section unless" : "Only show when"}</span>
        <select
          aria-label="Depends on"
          value={c?.questionId ?? ""}
          onChange={(e) => {
            const t = targets.find((x) => x.id === e.target.value);
            if (!t) return onChange(null);
            set(
              t.type === "number"
                ? { questionId: t.id, op: "lt", value: 18 }
                : { questionId: t.id, op: "eq", value: t.options[0]?.value ?? "" },
            );
          }}
          className={`${inputClass} max-w-[14rem]`}
        >
          <option value="">{item.kind === "section" ? "— always ask —" : "— always show —"}</option>
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        {c && target && (
          <>
            <select
              aria-label="Condition"
              value={c.op}
              onChange={(e) => set({ ...c, op: e.target.value as ShowIfCondition["op"] })}
              className={inputClass}
            >
              {(numeric ? (["lt", "gt", "eq"] as const) : (["eq", "ne"] as const)).map((op) => (
                <option key={op} value={op}>
                  {OP_WORDS[op]}
                </option>
              ))}
            </select>
            {numeric ? (
              <input
                aria-label="Number"
                type="number"
                value={typeof c.value === "number" ? c.value : Number(c.value ?? 0)}
                onChange={(e) => set({ ...c, value: Number(e.target.value) })}
                className={`${inputClass} w-24`}
              />
            ) : (
              <select
                aria-label="Answer"
                value={String(c.value ?? "")}
                onChange={(e) => set({ ...c, value: e.target.value })}
                className={`${inputClass} max-w-[12rem]`}
              >
                {target.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label || "(blank option)"}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
      </div>
    </div>
  );
}
