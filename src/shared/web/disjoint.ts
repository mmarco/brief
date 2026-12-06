/**
 * Merging tables whose keys must not collide: the IPC domains' handler
 * objects (src/main/ipc/registry.ts) and the db domains' reader reads
 * (src/db/readerReads.ts). A key given twice is a type error, because the
 * merged type becomes `{ duplicated: '<key>' }` and no longer fits where it is
 * used, and a runtime error naming the key.
 */

/** The keys two or more parts share. */
export type DuplicateKeys<T extends readonly object[], Seen extends PropertyKey = never> = T extends readonly [
  infer H extends object,
  ...infer R extends readonly object[],
]
  ? (keyof H & Seen) | DuplicateKeys<R, Seen | keyof H>
  : never;

/** The parts merged into one object, or, when a key appears twice, a type naming it. */
export type Merged<T extends readonly object[]> = [DuplicateKeys<T>] extends [never]
  ? UnionToIntersection<T[number]>
  : { readonly duplicated: DuplicateKeys<T> };

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;

/** Merge disjoint parts; `what` names the kind of key in the error (`IPC request`, `reader read`). */
export function mergeDisjoint<T extends readonly object[]>(what: string, ...parts: T): Merged<T> {
  const out: Record<string, unknown> = {};
  for (const part of parts)
    for (const [name, value] of Object.entries(part)) {
      if (Object.hasOwn(out, name)) throw new Error(`${what} ${name} is declared twice`);
      out[name] = value;
    }
  return out as Merged<T>;
}
