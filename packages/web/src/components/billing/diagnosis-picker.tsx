import { useId, useMemo, useState } from "react";
import { isIcd10 } from "@nmbm/shared";

export type DiagnosisOption = { code: string; name: string | null };

const MAX = 10;

// Diagnosis codes for one billed note, in order: DHCS reads the first as
// the primary one, so the order is kept and can be changed. Picked from
// NMBM's list and the social needs codes; a code on neither can still be
// typed in whole, since no list can hold all of ICD-10.
export function DiagnosisPicker({
  value,
  onChange,
  options,
}: {
  value: string[];
  onChange: (codes: string[]) => void;
  options: DiagnosisOption[];
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const listId = useId();
  const nameOf = useMemo(() => new Map(options.map((o) => [o.code, o.name])), [options]);

  const typed = query.trim().toUpperCase();
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return options
      .filter((o) => !value.includes(o.code))
      .filter((o) => q === "" || o.code.toLowerCase().startsWith(q) || (o.name ?? "").toLowerCase().includes(q))
      .slice(0, 8);
  }, [options, query, value]);
  // A whole code nobody listed: offered as itself, never guessed at.
  const custom = isIcd10(typed) && !value.includes(typed) && !options.some((o) => o.code === typed) ? typed : null;
  const full = value.length >= MAX;

  const add = (code: string) => {
    if (full || value.includes(code)) return;
    onChange([...value, code]);
    setQuery("");
  };
  const move = (from: number, to: number) => {
    const next = [...value];
    const [code] = next.splice(from, 1);
    next.splice(to, 0, code);
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 && (
        <ol className="flex flex-col gap-1" aria-label="Diagnosis codes, primary first">
          {value.map((code, i) => (
            <li key={code} className="flex items-center gap-2 rounded border border-ds-border px-2 py-1 text-sm">
              <span className="w-5 text-xs text-ds-muted">{i + 1}.</span>
              <span className="font-mono">{code}</span>
              <span className="flex-1 truncate text-ds-secondary">{nameOf.get(code) ?? ""}</span>
              {i === 0 && <span className="text-xs text-ds-muted">Primary</span>}
              <button
                type="button"
                className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                onClick={() => move(i, i - 1)}
                disabled={i === 0}
                aria-label={`Move ${code} up`}
              >
                ↑
              </button>
              <button
                type="button"
                className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                onClick={() => onChange(value.filter((c) => c !== code))}
                aria-label={`Remove ${code}`}
              >
                ×
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="relative">
        <input
          className="nmbm-control w-full"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            // A listed code first: "Z59.0" is the start of Z59.00, not a
            // code to bill as typed.
            const pick = matches[0]?.code ?? custom;
            if (pick) add(pick);
          }}
          placeholder={full ? "Ten codes is the most DHCS takes" : "Search by code or name, like Z59 or homeless"}
          disabled={full}
          role="combobox"
          aria-label="Add a diagnosis code"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
        />
        {open && !full && (matches.length > 0 || custom) && (
          <ul
            id={listId}
            role="listbox"
            className="absolute z-10 mt-1 max-h-72 w-full overflow-y-auto rounded border border-ds-border bg-white shadow-md"
          >
            {matches.map((o) => (
              <li key={o.code} role="option" aria-selected={false}>
                <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-ds-surface" onMouseDown={() => add(o.code)}>
                  <span className="font-mono">{o.code}</span>
                  {o.name && <span className="text-ds-secondary"> · {o.name}</span>}
                </button>
              </li>
            ))}
            {custom && (
              <li role="option" aria-selected={false}>
                <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-ds-surface" onMouseDown={() => add(custom)}>
                  Add <span className="font-mono">{custom}</span> <span className="text-ds-muted">(not on a list)</span>
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
