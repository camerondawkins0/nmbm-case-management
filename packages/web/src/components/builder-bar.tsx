import type { ReactNode } from "react";

// The bar at the foot of the form, intake and note template builders:
// what can be added, then publishing and whether it's saved, then what
// still stops it being published. One component, so the three can't
// drift apart; it stays in view while a long form scrolls behind it.
export function BuilderBar<K extends string>({
  kinds,
  labels,
  onAdd,
  problems,
  children,
}: {
  kinds: readonly K[];
  labels: Record<K, string>;
  onAdd: (kind: K) => void;
  problems: { message: string }[];
  // The Publish button and the save status.
  children: ReactNode;
}) {
  return (
    <div className="ds-builderbar">
      <div className="ds-builderbar__row">
        <span className="nmbm-label">Add</span>
        {kinds.map((kind) => (
          <button key={kind} type="button" onClick={() => onAdd(kind)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            {labels[kind]}
          </button>
        ))}
      </div>
      <div className="ds-builderbar__row">{children}</div>
      {problems.length > 0 && (
        <div className="ds-builderbar__problems">
          <p>Before this can be published:</p>
          <ul className="ml-4 list-disc">
            {problems.map((p, k) => (
              <li key={k}>{p.message}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
