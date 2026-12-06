/**
 * The account fence shared by the Chat and Inbox domains: a reader reply about accounts is refused when one of
 * them stops being readable, or is removed and connected again (a new generation), while the reader answered.
 * Each domain supplies its own visibility check and refusal code.
 */
import type { Db } from '../../db/index';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import type { ReaderPort, ReadName, ReadArgs, ReadResult } from '../workers/reader-protocol';

export interface AccountFence {
  need: () => Db;
  reader: () => ReaderPort;
  /** Throws when an account may not be read now (removing, invisible, another domain's). */
  check: (accountIds: string[]) => void;
  /** The code a generation change or a closed database refuses with. */
  removing: string;
}

export async function fencedRead<K extends ReadName>(
  fence: AccountFence,
  accountIds: string[],
  name: K,
  ...args: ReadArgs<K>
): Promise<ReadResult<K>> {
  const db = fence.need();
  fence.check(accountIds);
  const generations = new Map(accountIds.map((id) => [id, getSourceConnection(db, id).generation]));
  const result = await fence.reader().read(name, ...args);
  fence.check(accountIds);
  for (const [id, generation] of generations) {
    if (fence.need() !== db || getSourceConnection(db, id).generation !== generation) throw new Error(fence.removing);
  }
  return result;
}
