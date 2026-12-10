/**
 * Outlook stars through the browser session (add-browser-session-sources 7.6): star sync needs no consent, and each
 * write goes through the account's page writer.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../db';
import { upsertMicrosoftAccount } from '../../db/microsoft/microsoftAccounts';
import { activateOutlookMail } from '../../db/outlook-mail/outlookMailAccounts';
import { outlookStarSyncGranted, outlookStarWriter, type OutlookStarDeps } from './outlookStars';

const KEY = '11111111-1111-1111-1111-111111111111:me@contoso.com';
let db: Db;
let accountId: string;
beforeEach(() => {
  db = open(':memory:');
  upsertMicrosoftAccount(
    db,
    {
      key: KEY,
      address: 'me@contoso.com',
      tenantId: '11111111-1111-1111-1111-111111111111',
      type: 'work',
      tenantDomain: 'contoso.com',
    },
    [],
    1,
  );
  accountId = activateOutlookMail(db, KEY, 'me@contoso.com', 0).id;
});

describe('Outlook star sync through the browser session (7.6)', () => {
  it('needs no consent and writes through the page writer', async () => {
    const writes: Array<[string, string, boolean]> = [];
    const deps: OutlookStarDeps = {
      db: () => db,
      writer: (account) => ({
        write: async (target, starred) => {
          writes.push([account.key, target.nativeMessageId, starred]);
          return { ok: true };
        },
      }),
    };
    expect(outlookStarSyncGranted(deps, accountId)).toBe(true);
    const result = await outlookStarWriter(deps).write(
      { accountId, recordId: 'r', nativeMessageId: 'AAMk-1' } as never,
      true,
      new AbortController().signal,
    );
    expect(result).toEqual({ ok: true });
    expect(writes).toEqual([[KEY, 'AAMk-1', true]]);
  });

  it('an account Brief does not hold allows no star sync', () => {
    expect(
      outlookStarSyncGranted({ db: () => db, writer: () => ({ write: async () => ({ ok: true }) }) }, 'nope'),
    ).toBe(false);
  });

  it('a page writer that cannot be built asks for Reconnect', async () => {
    const deps: OutlookStarDeps = {
      db: () => db,
      writer: () => {
        throw new Error('reconnect-needed');
      },
    };
    expect(
      await outlookStarWriter(deps).write(
        { accountId, recordId: 'r', nativeMessageId: 'AAMk-1' } as never,
        true,
        new AbortController().signal,
      ),
    ).toEqual({ ok: false, failure: 'consent' });
  });
});
