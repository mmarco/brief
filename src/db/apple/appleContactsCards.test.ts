import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../index';
import { ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { createContactsFixture } from '../../connectors/apple-contacts/test-fixtures';
import { APPLE_CONTACTS_FIXTURE_ACCOUNT, runAppleContactsSource } from '../../main/appleContactsSourceDriver';
import { beginAppleContactsDeletion } from './appleContactsLifecycle';
import { listAppleSourceCards, getAppleSourceCard } from './appleContactsCards';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
it('paginates committed source cards and hides a pending deletion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-card-read-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    const a = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT),
      c = setSourceEnabled(db, a.id, true);
    await runAppleContactsSource(db, {
      accountId: a.id,
      generation: c.generation,
      fixture: true,
      native: createContactsFixture(),
      phoneRegion: 'US',
      signal: new AbortController().signal,
    });
    const first = listAppleSourceCards(db, null, 2);
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const second = listAppleSourceCards(db, first.nextCursor, 2);
    expect(second.items).toHaveLength(2);
    const card = getAppleSourceCard(db, first.items[0]!.id);
    expect(card?.card.source).toBe('apple-contacts');
    const other = ensureSourceAccount(db, 'apple-contacts', 'other-device');
    setSourceEnabled(db, other.id, true);
    expect(listAppleSourceCards(db, null, 100, a.id).items.every((item) => item.accountId === a.id)).toBe(true);
    expect(listAppleSourceCards(db, null, 100, a.id).items.length).toBeGreaterThan(0);
    expect(listAppleSourceCards(db, null, 100, other.id).items).toEqual([]);
    expect(getAppleSourceCard(db, first.items[0]!.id, other.id)).toBeNull();
    beginAppleContactsDeletion(db);
    expect(listAppleSourceCards(db, null, 100).items).toEqual([]);
    expect(getAppleSourceCard(db, first.items[0]!.id)).toBeNull();
  } finally {
    db.close();
  }
});
