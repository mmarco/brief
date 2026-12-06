/** Throw at an exhaustive dispatch's unreachable boundary. */
export function assertNever(value: never): never {
  throw new Error(`Unexpected source kind: ${String(value)}`);
}
