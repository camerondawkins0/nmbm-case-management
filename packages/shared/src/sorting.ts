// The Clients page's sorting, here so the tests can reach it.

export type SortValue = string | number | null;

/**
 * Rows in order of one value each. Rows that tie stay as they came, so the
 * order underneath (by name) still shows through a sort by case manager.
 *
 * A row with no value goes last whichever way the list runs: a gap isn't
 * the smallest anything. `blanksAreLeast` is for a value whose absence does
 * mean something, like nobody having reached the client yet.
 */
export function sortRows<T>(rows: T[], value: (row: T) => SortValue, descending: boolean, blanksAreLeast = false): T[] {
  const way = descending ? -1 : 1;
  return rows
    .map((row) => ({ row, v: value(row) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) {
        if (a.v === b.v) return 0;
        const blankFirst = blanksAreLeast && !descending;
        return (a.v === null) === blankFirst ? -1 : 1;
      }
      if (typeof a.v === "number" && typeof b.v === "number") return (a.v - b.v) * way;
      // Numbers inside text by their size: NMBM-9999 before NMBM-10000.
      return String(a.v).localeCompare(String(b.v), "en", { numeric: true, sensitivity: "base" }) * way;
    })
    .map(({ row }) => row);
}
