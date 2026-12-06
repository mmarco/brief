/** Test-only process: production driver with fake read-only People pages. */
import Database from 'better-sqlite3';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGoogleContactsSource } from '../googleContactsSourceDriver';

const [dir, accountJson, barrier] = (
  process.env.BRIEF_CRASH_ARGS ? JSON.parse(process.env.BRIEF_CRASH_ARGS) : process.argv.slice(2)
) as [string, string, string];
const db = new Database(join(dir, 'db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
const client = {
  readContactGroupsPage: async () => ({ contactGroups: [], nextPageToken: null }),
  listConnections: async ({ pageToken }: { pageToken?: string }) => {
    const index = Number(pageToken ?? 0);
    return {
      connections: Array.from({ length: 2 }, (_, i) => ({
        resourceName: `people/${index * 2 + i}`,
        names: [{ displayName: `Card ${index * 2 + i}` }],
        metadata: { sources: [{ type: 'CONTACT' }] },
      })),
      nextPageToken: index < 1 ? String(index + 1) : null,
      nextSyncToken: index === 1 ? 'sync' : null,
    };
  },
};
const block = async () => {
  writeFileSync(join(dir, 'barrier'), barrier);
  await new Promise(() => undefined);
};
const waitForParent = async () => {
  writeFileSync(join(dir, 'barrier'), barrier);
  while (!existsSync(join(dir, 'go'))) await new Promise((resolve) => setTimeout(resolve, 10));
};
const timer = setInterval(() => undefined, 1000);
let pages = 0;
try {
  await runGoogleContactsSource(db, client, JSON.parse(accountJson), {
    phoneRegion: 'US',
    signal: new AbortController().signal,
    beforeAccept: async (envelope) => {
      if (barrier === 'before-commit' && envelope.type === 'batch' && envelope.mutations.length) await block();
    },
    afterAccept: async (envelope) => {
      if (envelope.type !== 'batch' || !envelope.mutations.length) return;
      pages++;
      if (barrier === 'after-commit') await block();
      if (barrier === 'disable-race' && pages === 1) await waitForParent();
    },
  });
  writeFileSync(join(dir, 'result'), 'completed');
} catch (error) {
  writeFileSync(join(dir, 'result'), (error as Error).message);
} finally {
  clearInterval(timer);
  db.close();
}
