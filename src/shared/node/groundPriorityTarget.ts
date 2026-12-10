export interface PriorityHistoryTurn {
  itemId: string;
  text: string;
  outgoing: boolean;
}

/** The budget counts UTF-8 bytes, including JSON quoting. Local IDs never reach the provider. */
export function groundPriorityTarget(target: string, history: readonly PriorityHistoryTurn[], budget: number) {
  const pack = (rows: PriorityHistoryTurn[]) =>
    JSON.stringify({
      earlier: rows.map((row) => ({ direction: row.outgoing ? 'sent' : 'incoming', text: row.text })),
      target,
    });
  let used: PriorityHistoryTurn[] = [];
  let state = target;
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i]!;
    const next = [row, ...used];
    const packed = row.text.length <= budget ? pack(next) : '';
    if (packed && Buffer.byteLength(packed) <= budget) {
      used = next;
      state = packed;
      continue;
    }
    if (!used.length) {
      let low = 1,
        high = Math.min(row.text.length, budget);
      while (low <= high) {
        const end = Math.floor((low + high) / 2);
        const prefix = row.text.slice(0, end).replace(/[\uD800-\uDBFF]$/, '');
        const excerpt = [{ ...row, text: prefix + ' [excerpt]' }];
        const candidate = pack(excerpt);
        if (Buffer.byteLength(candidate) <= budget) {
          used = excerpt;
          state = candidate;
          low = end + 1;
        } else high = end - 1;
      }
    }
    break;
  }
  return { state, used };
}
