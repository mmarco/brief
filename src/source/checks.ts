/**
 * The checks the source contract shares: the envelope's (`contract.ts`) and
 * every payload module's (`payloads/`). `contract.ts` re-exports the public
 * ones (`SourceContractError`, `requireSource`, `assertJson`, `JsonValue`);
 * the rest are for the validators only.
 */
import { allDayKey } from '../shared/web/allDayDate';
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | {
      [key: string]: JsonValue;
    };
/** A payload after its envelope-level checks: a plain JSON object. */
export type PayloadFields = Record<string, unknown>;
export class SourceContractError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'SourceContractError';
  }
}
export function requireSource(condition: unknown, code: string): asserts condition {
  if (!condition) throw new SourceContractError(code);
}
/** An all-day date's key, or null for an impossible date (refused as invalid time). */
export function allDayKeyOrNull(date: string): number | null {
  try {
    return allDayKey(date);
  } catch {
    return null;
  }
}
export function object(value: unknown): asserts value is Record<string, unknown> {
  requireSource(
    value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
    'invalid-object',
  );
}
export function text(value: unknown): asserts value is string {
  requireSource(typeof value === 'string', 'invalid-text');
}
export function key(value: unknown): void {
  text(value);
  requireSource(value.length > 0, 'empty-key');
}
export function date(value: unknown): void {
  requireSource(
    typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 8640000000000000,
    'invalid-date',
  );
}
export function optionalDate(value: unknown): void {
  if (value !== null) date(value);
}
export function nullableText(value: unknown): void {
  if (value !== null) text(value);
}
export function list(value: unknown): asserts value is unknown[] {
  requireSource(Array.isArray(value), 'invalid-list');
}
export function assertJson(value: unknown, depth = 0): asserts value is JsonValue {
  requireSource(depth <= 32, 'json-depth');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    requireSource(Number.isFinite(value), 'invalid-number');
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) assertJson(item, depth + 1);
    return;
  }
  object(value);
  for (const item of Object.values(value)) assertJson(item, depth + 1);
}
