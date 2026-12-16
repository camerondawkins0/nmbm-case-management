import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isIcd10 } from "@nmbm/shared";

export type DiagnosisOption = { code: string; name: string | null };

const MAX = 10;
// Seven rows and a bit: enough to scan, and the cut-off row says the list
// scrolls. The list is also never taller than the room the window has.
const LIST_MAX = 272;
const LIST_MIN = 140;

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
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<{ above: boolean; height: number }>({ above: false, height: LIST_MAX });
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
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
  const choices = custom ? [...matches.map((o) => o.code), custom] : matches.map((o) => o.code);
  const showing = open && !full && choices.length > 0;

  // A new search, or a code just added, starts at the top: Enter then
  // takes the best match, as it always has.
  useEffect(() => setActive(0), [query, value.length]);

  // The billing card sits near the foot of the note page, so a list that
  // only ever dropped down ran past the card and off the window. When the
  // whole list won't fit below, it opens toward whichever side has more
  // room, and stops at the window's edge.
  useLayoutEffect(() => {
    if (!showing || !inputRef.current) return;
    const box = inputRef.current.getBoundingClientRect();
    const below = window.innerHeight - box.bottom - 12;
    const above = box.top - 12;
    const up = below < LIST_MAX && above > below;
    setPlace({ above: up, height: Math.max(LIST_MIN, Math.min(LIST_MAX, up ? above : below)) });
  }, [showing, choices.length]);

  useEffect(() => {
    if (!showing) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, showing]);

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
          ref={inputRef}
          className="nmbm-control w-full"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!open) return setOpen(true);
              const step = e.key === "ArrowDown" ? 1 : -1;
              setActive((i) => (choices.length === 0 ? 0 : (i + step + choices.length) % choices.length));
              return;
            }
            if (e.key === "Escape" && open) {
              e.preventDefault();
              setOpen(false);
              return;
            }
            if (e.key !== "Enter") return;
            e.preventDefault();
            // A listed code first: "Z59.0" is the start of Z59.00, not a
            // code to bill as typed. The custom code is always last.
            const pick = choices[active] ?? choices[0];
            if (pick) add(pick);
          }}
          placeholder={full ? "Ten codes is the most DHCS takes" : "Search by code or name, like Z59 or homeless"}
          disabled={full}
          role="combobox"
          aria-label="Add a diagnosis code"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showing ? `${listId}-${active}` : undefined}
        />
        {showing && (
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Diagnosis codes"
            className={`ds-listbox ${place.above ? "ds-listbox--above" : "ds-listbox--below"}`}
            style={{ maxHeight: place.height }}
          >
            {matches.map((o, i) => (
              <li
                key={o.code}
                id={`${listId}-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === active}
                className={`ds-listbox__option${i === active ? " is-active" : ""}`}
                onMouseEnter={() => setActive(i)}
                // Mouse down, not click: the box's blur would close the
                // list before a click landed.
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(o.code);
                }}
              >
                <span className="font-mono">{o.code}</span>
                {o.name && <span className="ds-listbox__hint"> · {o.name}</span>}
              </li>
            ))}
            {custom && (
              <li
                id={`${listId}-${matches.length}`}
                data-index={matches.length}
                role="option"
                aria-selected={matches.length === active}
                className={`ds-listbox__option${matches.length === active ? " is-active" : ""}`}
                onMouseEnter={() => setActive(matches.length)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(custom);
                }}
              >
                Add <span className="font-mono">{custom}</span> <span className="ds-listbox__hint">(not on a list)</span>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
