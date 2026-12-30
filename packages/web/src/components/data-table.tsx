// Every table that shows data. Its column widths are declared, never worked
// out from what happens to be in the rows, so a column starts at the same
// place whoever is on the list, whichever filter is on, and from one tab to
// the next. Everything is set from the left, headings and numbers included.
//
// A table someone fills in (a grid question, the permissions grid) is a
// form, not this: its columns may fit their contents.

/** One width per kind of value, so a date is as wide in every table. */
export const COL = {
  person: "11rem",
  staff: "10rem",
  id: "8.5rem",
  code: "7.5rem",
  date: "7.5rem",
  dateTime: "11.5rem",
  dateRange: "14rem",
  number: "7rem",
  money: "7rem",
  short: "8.5rem",
  status: "12.5rem",
  actions: "8.5rem",
} as const;

export type Column = {
  label: string;
  /** Left out, the column takes the room the others leave. */
  width?: string;
  /** For a column of buttons: read out, not shown. */
  hideLabel?: boolean;
  title?: string;
  /** Pressing the heading sorts by it: which way it runs now, if it's the one. */
  sort?: { running: "ascending" | "descending" | null; onSort: () => void };
};

/** The least a column with no width of its own is squeezed to. */
const FREE_REM = 9.5;

export function DataTable({
  columns,
  stack = true,
  tight = false,
  footer,
  children,
}: {
  columns: Column[];
  /**
   * Where the columns don't fit, a card per row with each value beside or
   * under its column's name, rather than a table to swipe across with its
   * last column (the status, usually) out of sight. Off for a grid of
   * figures or marks, which is read down as well as across.
   */
  stack?: boolean;
  /** Narrower gutters, for a grid with a column per class date. */
  tight?: boolean;
  /** Said under the rows, inside the panel: "Nothing to show." */
  footer?: React.ReactNode;
  /** The rows. */
  children: React.ReactNode;
}) {
  const least = columns.reduce((sum, c) => sum + (c.width ? parseFloat(c.width) : FREE_REM), 0);
  // Which width the cards take over at (components.css): a container query
  // can't compare against the sum itself.
  const size = least > 68 ? " ds-table--widest" : least > 60 ? " ds-table--wider" : least > 46 ? " ds-table--wide" : "";
  // The stacked layout names each value from these (components.css): the
  // cells don't have to repeat their column's name one by one.
  const names = Object.fromEntries(columns.map((c, i) => [`--col-${i + 1}`, c.hideLabel ? '""' : JSON.stringify(c.label)]));
  return (
    <div className="ds-panel">
      <div className="ds-panel__scroll">
        <table
          className={`ds-table${stack ? ` ds-table--stack${size}` : ""}${tight ? " ds-table--tight" : ""}`}
          style={{ "--least": `${least}rem`, ...names } as React.CSSProperties}
        >
          <colgroup>
            {columns.map((c, i) => (
              <col key={i} style={c.width ? { width: c.width } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={i} scope="col" title={c.title} aria-sort={c.sort?.running ?? undefined}>
                  {c.hideLabel ? (
                    <span className="nmbm-sr">{c.label}</span>
                  ) : c.sort ? (
                    <button type="button" className="ds-table__sort" onClick={c.sort.onSort}>
                      {c.label}
                      <span aria-hidden="true" className="ds-table__sort-mark">
                        {c.sort.running === "ascending" ? "▲" : c.sort.running === "descending" ? "▼" : "↕"}
                      </span>
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {footer}
    </div>
  );
}
