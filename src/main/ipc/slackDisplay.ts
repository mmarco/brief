import type { Db } from '../../db';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import type { ReaderPort } from '../workers/reader-protocol';
import type { SlackPicker } from '../../shared/web/slack';

/** Main retains picker acquisition/session state; only catalog display rows leave main. */
export async function readSlackPicker(
  deps: {
    db: () => Db | null | undefined;
    reader: () => ReaderPort;
    picker: (accountId: string, includeRows?: boolean) => SlackPicker | Promise<SlackPicker>;
    now: () => number;
  },
  accountId: string,
): Promise<SlackPicker> {
  const db = deps.db();
  if (!db) throw new Error('DB not open');
  const connection = () => {
    try {
      return getSourceConnection(db, accountId);
    } catch {
      return null;
    }
  };
  const before = connection();
  const metadata = await deps.picker(accountId, false);
  if (!before || before.phase === 'deleting') return { ...metadata, rows: [] };
  const rows = await deps.reader().read('slackPickerRows', accountId, deps.now());
  const after = connection();
  if (deps.db() !== db || !after || after.phase === 'deleting' || after.generation !== before.generation)
    return { ...metadata, rows: [] };
  return { ...metadata, rows };
}
