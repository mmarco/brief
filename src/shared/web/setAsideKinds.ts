/**
 * The kinds of item and container that a source can set aside (make-source-imports-resilient D4). They live in shared
 * web code, because the renderer counts and names them too. `src/source/itemErrors.ts` re-exports them.
 */
export const SET_ASIDE_KINDS = [
  'message',
  'thread',
  'event',
  'series',
  'contact',
  'file',
  'note',
  'attachment',
  'calendar',
  'drive',
  'folder',
  'conversation',
  'chat',
] as const;
export type SetAsideKind = (typeof SET_ASIDE_KINDS)[number];

export function isSetAsideKind(value: unknown): value is SetAsideKind {
  return typeof value === 'string' && (SET_ASIDE_KINDS as readonly string[]).includes(value);
}

/** 1 row of the set-aside list that Settings reads (D5): its kind, its reason and its times. It holds no key. */
export interface SetAsideEntry {
  kind: SetAsideKind;
  /** The failure code; a page shows its text (sourceFailureCopy), never the code. */
  reasonCode: string;
  firstFailedAt: number;
  /** Null for an item with no usable id: it is never tried again, and it leaves the list after 30 days. */
  nextTryAt: number | null;
}
