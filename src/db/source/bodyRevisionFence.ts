import type { Db } from '../index';
import { readSourceRecords } from './sourceRecords';

/** Pin the identities observed before an asynchronous read or commit barrier. */
export function bodyRevisionFence(db: Db, account: string, keys: readonly string[]) {
  const before = readSourceRecords(db, account, keys);
  return () => {
    const current = readSourceRecords(db, account, keys);
    return keys.every((key) => {
      const old = before.get(key),
        next = current.get(key);
      return old?.id === next?.id && old?.state === next?.state && old?.revision === next?.revision;
    });
  };
}
