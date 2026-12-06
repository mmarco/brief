import { createHash } from 'node:crypto';
import { assertJson, type JsonValue } from './contract';
/** Canonical JSON: object key order is immaterial, array order is authoritative. */
export function canonical(value: unknown): string {
  assertJson(value);
  const sorted = (v: JsonValue): JsonValue =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sorted(v[k]!)]),
          )
        : v;
  return JSON.stringify(sorted(value));
}
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
