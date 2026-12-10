/**
 * Per-source invariants for iCloud Contacts (task 11.5 of refactor-reliability-foundation), pinned on the current
 * driver before the source-module refactor moves it:
 *
 *   (A) an empty walk over stored records deletes and marks nothing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import type { RawContact } from '../connectors/apple-contacts/rawContact';
import type { IcloudContactsReads } from '../connectors/apple-contacts/source-client';
import { runAppleContactsSource } from './appleContactsSourceDriver';
import { LOCAL_CONTACTS_CARDS } from './testing/appleContactsSeed';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Every source record of one kind, with its state and revision. */
function records(db: Db, kind: string): Array<{ native_key: string; state: string; revision: number }> {
  return db
    .prepare('SELECT native_key,state,revision FROM source_records WHERE kind=? ORDER BY account_id,native_key')
    .all(kind) as Array<{ native_key: string; state: string; revision: number }>;
}

describe('Apple Contacts source invariants', () => {
  it('A: an empty iCloud read over stored cards deletes and marks nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-invariants-'));
    dirs.push(dir);
    const db = open(join(dir, 'brief.db'));
    try {
      const address = 'ada@icloud.example';
      const account = ensureSourceAccount(db, 'apple-contacts', address);
      const connection = setSourceEnabled(db, account.id, true);
      const tokens = { syncToken: 's1', prefToken: 'p1' };
      const client = (cards: readonly RawContact[]): IcloudContactsReads => ({
        account: async () => address,
        cards: async () => ({ cards: [...cards], listed: cards.length, ...tokens }),
        removedSince: async () => ({ removed: [], ...tokens }),
      });
      const options = {
        accountId: account.id,
        generation: connection.generation,
        phoneRegion: 'US',
        signal: new AbortController().signal,
      };
      await runAppleContactsSource(db, { ...options, client: client(LOCAL_CONTACTS_CARDS) });
      const before = records(db, 'apple-contacts');
      expect(before).toHaveLength(5);
      expect(before.every((r) => r.state === 'live')).toBe(true);

      // Only the change set's removals delete; an empty read is never deletion authority.
      await runAppleContactsSource(db, { ...options, client: client([]) });

      expect(records(db, 'apple-contacts')).toEqual(before);
      expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
    } finally {
      db.close();
    }
  });
});
