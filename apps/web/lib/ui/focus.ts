/**
 * Pure focus logic for the ledger (roving tabindex) and the phone comparison.
 */

/** Index of the row to focus after a key press; -1 when the ledger is empty. No wrapping at the ends. */
export function nextRowIndex(current: number, key: string, count: number): number {
  if (count <= 0) return -1;
  const last = count - 1;
  const at = Math.min(Math.max(current, 0), last);
  switch (key) {
    case "ArrowDown":
      return current < 0 ? 0 : Math.min(at + 1, last);
    case "ArrowUp":
      return current < 0 ? 0 : Math.max(at - 1, 0);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return at;
  }
}

/** Keeps the selection when it is still visible after a filter change; otherwise the first visible row. */
export function rowAfterFilter(
  selected: string | undefined,
  rows: readonly { key: string }[],
): string | undefined {
  if (selected !== undefined && rows.some((r) => r.key === selected)) return selected;
  return rows[0]?.key;
}

/** The row that gets focus back when the phone comparison closes: the opener, else the first row. */
export function restoreTarget(
  openerKey: string | undefined,
  rows: readonly { key: string }[],
): string | undefined {
  return rowAfterFilter(openerKey, rows);
}
