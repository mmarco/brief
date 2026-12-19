import { useState } from 'react';

/**
 * Virtuoso's `firstItemIndex` for a history whose rows are not its messages (messaging-polish D3). Virtuoso needs the
 * index to fall by exactly the rows that join above. The history window counts messages, and an album draws several
 * messages in 1 row (a pending send adds a row with no message). So the index follows the rows: when the first row
 * changes, the earlier first row's new position is the count that joined above it. Worked out while rendering, so
 * Virtuoso never sees the new rows with the old index. A history whose rows are its messages keeps `messageFirstIndex`.
 * Only the first row's key and the message index are compared, so a new but equal list renders once.
 */
export function useRowFirstIndex<T>(rows: readonly T[], keyOf: (row: T) => string, messageFirstIndex: number): number {
  const anchor = rows[0] === undefined ? null : keyOf(rows[0]);
  const [shift, setShift] = useState(() => ({ base: messageFirstIndex, correction: 0, anchor }));
  if (shift.anchor === anchor && shift.base === messageFirstIndex) return messageFirstIndex + shift.correction;
  const now = shift.anchor === null ? -1 : rows.findIndex((row) => keyOf(row) === shift.anchor);
  // An unknown earlier first row means a replaced window: the message index starts over.
  const correction = now < 0 ? 0 : shift.correction + (shift.base - messageFirstIndex) - now;
  setShift({ base: messageFirstIndex, correction, anchor });
  return messageFirstIndex + correction;
}
