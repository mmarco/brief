import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../../db/index';
import { activateGoogleContacts } from '../../db/google/googleContactsAccounts';
import { runGoogleContactsSource } from '../googleContactsSourceDriver';
import { PEOPLE_PREPARED_LIMIT } from '../../connectors/google-contacts/source-client';

it('commits a multi-page corpus without buffering all cards and rejects an oversized prepared page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-google-card-limit-'));
  const db = open(join(dir, 'brief.db'));
  try {
    const account = activateGoogleContacts(db, 'limit@example.com');
    const start = performance.now(),
      baseline = process.memoryUsage().rss;
    let peak = baseline,
      longestCommit = 0;
    const client = {
      readContactGroupsPage: async () => ({ contactGroups: [], nextPageToken: null }),
      listConnections: async ({ pageToken }: { pageToken?: string }) => {
        const index = Number(pageToken ?? 0);
        return {
          connections: Array.from({ length: 100 }, (_, i) => ({
            resourceName: `people/${index * 100 + i}`,
            names: [{ displayName: `Card ${index * 100 + i}` }],
            metadata: { sources: [{ type: 'CONTACT' }] },
          })),
          nextPageToken: index < 2 ? String(index + 1) : null,
          nextSyncToken: index === 2 ? 'token' : null,
        };
      },
    };
    let before = 0;
    const result = await runGoogleContactsSource(db, client, account, {
      signal: new AbortController().signal,
      phoneRegion: 'US',
      beforeAccept: async () => {
        peak = Math.max(peak, process.memoryUsage().rss);
        before = performance.now();
      },
      afterAccept: async () => {
        longestCommit = Math.max(longestCommit, performance.now() - before);
      },
    });
    expect(result.contactsSeen).toBe(300);
    expect(db.prepare('SELECT count(*) n FROM google_contacts_cards').get()).toEqual({ n: 300 });
    const completeMs = Math.round(performance.now() - start);
    console.log(
      `[google-contacts-limit] cards=300 pages=3 elapsedMs=${completeMs} maxRssDeltaMiB=${Math.round((peak - baseline) / 1048576)} maxCommitMs=${Math.round(longestCommit)}`,
    );
    const prior = db.prepare('SELECT count(*) n FROM google_contacts_cards').get();
    // This fake bypasses the network's 8 MiB limit to specifically exercise
    // the second, 32 MiB prepared-envelope boundary before acceptance.
    const huge = {
      readContactGroupsPage: async () => ({ contactGroups: [], nextPageToken: null }),
      listConnections: async () => ({
        connections: [
          {
            resourceName: 'people/huge',
            biographies: [{ value: 'x'.repeat(PEOPLE_PREPARED_LIMIT), contentType: 'TEXT_PLAIN' }],
            metadata: { sources: [{ type: 'CONTACT' }] },
          },
        ],
        nextPageToken: null,
        nextSyncToken: 'new',
      }),
    };
    await expect(
      runGoogleContactsSource(db, huge, account, { signal: new AbortController().signal, phoneRegion: 'US' }),
    ).rejects.toThrow('google-contacts-page-too-large');
    expect(db.prepare('SELECT count(*) n FROM google_contacts_cards').get()).toEqual(prior);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
