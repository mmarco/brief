/** A tagged decimal stays TEXT even in SQLite INTEGER-affinity columns. Mac IDs retain their existing numbers. */
export type FileNodeId = number | `win32:${string}`;
const UINT64_MAX = (1n << 64n) - 1n;
export function fileNodeId(value: bigint, platform: string = process.platform): FileNodeId {
  if (value < 0n || value > UINT64_MAX) throw new Error('file-unverified');
  if (platform === 'win32') return `win32:${value}`;
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error('file-unverified');
  return number;
}
export function exactNodeId(value: FileNodeId): bigint {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('file-unverified');
    return BigInt(value);
  }
  if (!/^win32:(0|[1-9][0-9]*)$/.test(value)) throw new Error('file-unverified');
  const exact = BigInt(value.slice(6));
  if (exact > UINT64_MAX) throw new Error('file-unverified');
  return exact;
}
export function nodeIdMatches(actual: bigint, expected: FileNodeId): boolean {
  try {
    return actual === exactNodeId(expected);
  } catch {
    return false;
  }
}

export function nodeIdsEqual(a: FileNodeId | null | undefined, b: FileNodeId | null | undefined): boolean {
  if (a == null || b == null) return false;
  if (process.platform !== 'win32' && typeof a === 'number' && typeof b === 'number') return a === b;
  try {
    return exactNodeId(a) === exactNodeId(b);
  } catch {
    return false;
  }
}

/** Validate both legacy safe integers and precise Windows persistence tokens. */
export function validFileNodeId(value: unknown, minimum = 0n): value is FileNodeId {
  if (typeof value !== 'number' && typeof value !== 'string') return false;
  try {
    return exactNodeId(value as FileNodeId) >= minimum;
  } catch {
    return false;
  }
}
