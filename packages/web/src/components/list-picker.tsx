import { useId, useState } from "react";
import type { ConfigItem } from "../lib/config.js";

const OTHER = "__other";

// A choice from one of NMBM's lists, kept as the words chosen, with
// "Other…" for something the list doesn't have yet. With nothing listed it
// is a text box, as these fields were before the lists existed, so a new
// organization isn't stuck waiting on its administrator.
export function ListPicker({
  label,
  items,
  value,
  onChange,
  placeholder,
  className = "ds-field flex-1",
}: {
  label: string;
  items: ConfigItem[];
  value: string;
  onChange: (text: string, item: ConfigItem | null) => void;
  placeholder?: string;
  className?: string;
}) {
  const match = items.find((i) => i.label === value) ?? null;
  // "Other" stays chosen while its box is being typed into, even when the
  // box is empty, so the box doesn't vanish under the cursor.
  const [other, setOther] = useState(value !== "" && !match);
  const otherId = useId();

  if (items.length === 0) {
    return (
      <label className={className}>
        {label}
        <input value={value} onChange={(e) => onChange(e.target.value, null)} placeholder={placeholder} className="nmbm-control" />
      </label>
    );
  }

  return (
    <div className={className}>
      <label className="ds-field">
        {label}
        <select
          value={other ? OTHER : match?.id ?? ""}
          onChange={(e) => {
            if (e.target.value === OTHER) {
              setOther(true);
              onChange("", null);
              return;
            }
            setOther(false);
            const item = items.find((i) => i.id === e.target.value) ?? null;
            onChange(item?.label ?? "", item);
          }}
          className="nmbm-control"
        >
          <option value="">Choose…</option>
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.label}
            </option>
          ))}
          <option value={OTHER}>Other…</option>
        </select>
      </label>
      {other && (
        <input
          aria-label={`${label}, not on the list`}
          id={otherId}
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value, null)}
          placeholder={placeholder ?? "Type it"}
          className="nmbm-control mt-2"
        />
      )}
    </div>
  );
}
