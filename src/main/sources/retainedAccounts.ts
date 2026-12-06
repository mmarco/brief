import type { SourceStatusFacts } from '../../shared/web/sourceStatusMetadata';
import { statusRecordCount } from '../../db/source/sourceStatusMetadata';
/** The per-account rows Settings shows for a source with several accounts in one store (Apple Mail, Notes). */
import type { Db } from '../../db/index.js';
import { getSourceConnection } from '../../db/source/sourceAccounts.js';
import { liveSourceRecordCount } from '../../db/source/sourceRecords.js';
import type { ConnectorState } from '../../shared/web/types.js';

/** One row per account, with its live record count, whether it imports and whether its deletion is pending. */
export function retainedAccountRows(
  db: Db,
  accounts: ReadonlyArray<{ id: string; label: string }>,
  facts?: SourceStatusFacts,
): NonNullable<ConnectorState['retainedAccounts']> {
  return accounts.map(({ id, label }) => {
    const connection = getSourceConnection(db, id);
    const count = facts ? statusRecordCount(facts, id, true) : liveSourceRecordCount(db, id);
    return {
      id,
      label,
      count,
      enabled: !!connection.enabled,
      cleanup: connection.phase === 'deleting' ? ('pending' as const) : null,
    };
  });
}
