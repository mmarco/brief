import type { Db } from '../db/index';
import { TeamsConnector, type TeamsReadPort } from '../connectors/teams/connector';
import { TeamsStore } from '../db/teams/store';

export async function runTeamsSource(
  db: Db,
  accountKey: string,
  port: TeamsReadPort,
  options: {
    mode: 'backfill' | 'refresh';
    since?: Date;
    maxCommittedPages?: number;
    signal?: AbortSignal;
    afterCommit?: () => void | Promise<void>;
  },
): Promise<{ pagesCommitted: number; yielded: boolean }> {
  const limit = options.maxCommittedPages ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('teams-page-budget');
  if (options.signal?.aborted) throw new Error('teams-aborted');
  const store = new TeamsStore(db, accountKey);
  const connector = new TeamsConnector(accountKey, port);
  const pages =
    options.mode === 'backfill' ? connector.backfill(options.since ? { since: options.since } : {}) : connector.watch();
  const reader = pages[Symbol.asyncIterator]();
  let pagesCommitted = 0;
  try {
    while (true) {
      if (options.signal?.aborted) throw new Error('teams-aborted');
      const next = await reader.next();
      if (next.done) return { pagesCommitted, yielded: false };
      if (options.signal?.aborted) throw new Error('teams-aborted');
      if (!port.current()) throw new Error('teams-stale-account');
      db.transaction(() => {
        if (!port.current() || options.signal?.aborted) throw Error('teams-stale-account');
        store.commit(next.value);
      }).immediate();
      pagesCommitted++;
      await options.afterCommit?.();
      if (pagesCommitted === limit) return { pagesCommitted, yielded: true };
    }
  } finally {
    await reader.return(undefined);
  }
}
