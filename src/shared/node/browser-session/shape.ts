/**
 * Shape validation and response classes (add-browser-session-sources D7). Each collector validates the form of
 * every response before it emits an envelope. A response whose form is wrong throws `BrowserNeedsUpdateError`, so
 * nothing from it is stored and a short or malformed read never counts as evidence of deletion.
 */
import type { z } from 'zod';
import { BrowserNeedsUpdateError } from './errors';
import type { InPageResponse } from './observe';

/** How a provider shows that its session is gone. */
export interface SignedOutSignals {
  /** HTTP statuses that mean the session is gone. Default: 401. */
  statuses?: readonly number[];
  /** A JSON error field, as Slack's `error`, and the values that mean "signed out" or "slow down". */
  jsonError?: { field: string; signedOut: readonly string[]; throttled?: readonly string[] };
  /** Texts that the provider's sign-in or challenge page shows. */
  pageTexts?: readonly string[];
}

export type ResponseClass = 'ok' | 'sign-in-needed' | 'throttled' | 'transient';

/**
 * The value when it has the form of `schema`. Otherwise throws `BrowserNeedsUpdateError` for `where`, a code label.
 * The error holds no part of the value and no validation detail, because both can hold page content.
 */
export function parseShape<T>(
  schema: z.ZodType<T>,
  value: unknown,
  where: string,
  scope: 'account' | 'source' = 'source',
): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BrowserNeedsUpdateError(where, scope);
  return result.data;
}

/** The usable id that `key` reads from a raw element, or null. A key reader that throws gives null. */
function safeKey(key: (raw: unknown) => string | null, raw: unknown): string | null {
  try {
    const value = key(raw);
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * A list answer checked in 2 steps (make-source-imports-resilient D2). The frame of the answer (the list exists, the
 * paging fields are present) is checked first: a frame of another form throws `BrowserNeedsUpdateError`, as
 * `parseShape` does. Then each element that `items` finds is checked on its own. A bad element does not throw: it is
 * returned in `bad` with its index and the id that `key` reads from it, or null. The caller counts the bad elements in
 * the run's `ItemFaultTally`, which decides when the page itself changed.
 */
export function parseItems<F, T>(
  o: { frame: z.ZodType<F>; items(frame: F): unknown[]; item: z.ZodType<T>; key(raw: unknown): string | null },
  value: unknown,
  where: string,
): { frame: F; items: T[]; bad: Array<{ index: number; key: string | null }> } {
  const frame = parseShape(o.frame, value, where);
  const raws = o.items(frame);
  if (!Array.isArray(raws)) throw new BrowserNeedsUpdateError(where);
  const items: T[] = [];
  const bad: Array<{ index: number; key: string | null }> = [];
  raws.forEach((raw, index) => {
    const result = o.item.safeParse(raw);
    if (result.success) items.push(result.data);
    else bad.push({ index, key: safeKey(o.key, raw) });
  });
  return { frame, items, bad };
}

function jsonErrorValue(json: unknown, field: string): string | null {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return null;
  const value = (json as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : null;
}

/**
 * The class of a provider response. `ok` says only that the session answered: the shape check decides whether
 * the body is usable. A status of 0 means that no response came.
 */
export function classifyResponse(response: InPageResponse, signedOut: SignedOutSignals): ResponseClass {
  const { status } = response;
  if ((signedOut.statuses ?? [401]).includes(status)) return 'sign-in-needed';
  if (status === 429) return 'throttled';
  if (signedOut.jsonError) {
    const value = jsonErrorValue(response.json, signedOut.jsonError.field);
    if (value !== null && signedOut.jsonError.signedOut.includes(value)) return 'sign-in-needed';
    if (value !== null && signedOut.jsonError.throttled?.includes(value)) return 'throttled';
  }
  const text = response.text;
  if (text !== null && signedOut.pageTexts?.some((marker) => text.includes(marker))) return 'sign-in-needed';
  if (status === 0 || status === 408 || status >= 500) return 'transient';
  if (status >= 400) return 'transient';
  return 'ok';
}
