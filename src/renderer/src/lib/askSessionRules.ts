import type { ChatToolCall } from '../../../shared/web/types.js';

/** Main sends text deltas by offset; a gap needs a fresh live getChat read. */
export function applyDelta(current: string, delta: { offset: number; text: string }): { text: string; gap: boolean } {
  if (delta.offset === current.length) return { text: current + delta.text, gap: false };
  if (delta.offset < current.length) return { text: current, gap: false };
  return { text: current, gap: true };
}

/** Insert or replace a tool call without changing its start order. */
export function upsertToolCall(calls: readonly ChatToolCall[], call: ChatToolCall): ChatToolCall[] {
  const at = calls.findIndex((current) => current.id === call.id);
  if (at === -1) return [...calls, call];
  const next = [...calls];
  next[at] = call;
  return next;
}
