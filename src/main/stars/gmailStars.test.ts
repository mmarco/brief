/**
 * Gmail stars (add-browser-session-sources task 5.4): no star-sync grant, and each write runs in the account's page
 * only for a connected account.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import { gmailStarSyncGranted, gmailStarWriter } from './gmailStars';
import { gmailBrowserStarWriter, type GoogleBrowserPort } from '../sources/google/browserGmail';

const KEY = 'ana@example.com';
let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-gmail-stars-'));
  db = open(join(dir, 'brief.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Gmail stars', () => {
  it('needs no star-sync grant, only a held Gmail account', () => {
    const account = activateGmail(db, KEY, 0);
    const deps = { db: () => db, writer: () => ({ write: async () => ({ ok: true as const }) }) };
    expect(gmailStarSyncGranted(deps, account.id)).toBe(true);
    expect(gmailStarSyncGranted(deps, 'unknown-account')).toBe(false);
  });

  it('writes in the account page for a connected account, and refuses one that needs sign-in', async () => {
    const account = activateGmail(db, KEY, 0);
    let state: 'connected' | 'sign-in-needed' = 'sign-in-needed';
    const pages: string[] = [];
    const port: GoogleBrowserPort = {
      signIn: async () => ({ kind: 'closed' }),
      spec: async () => {
        throw new Error('not used');
      },
      withAccountPage: async (accountKey) => {
        pages.push(accountKey);
        return { ok: true } as never;
      },
      state: () => state,
    };
    const writer = gmailStarWriter({
      db: () => db,
      writer: (key, signal) => gmailBrowserStarWriter(port, key, signal),
    });
    const target = { recordId: 'r', accountId: account.id, source: 'gmail', nativeMessageId: '18c1' } as never;
    expect(await writer.write(target, true, new AbortController().signal)).toEqual({ ok: false, failure: 'consent' });
    expect(pages).toEqual([]);
    state = 'connected';
    expect(await writer.write(target, true, new AbortController().signal)).toEqual({ ok: true });
    expect(pages).toEqual([KEY]);
  });
});
