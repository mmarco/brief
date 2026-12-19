import { expect, it } from 'vitest';
import { open } from '../../db';
import { browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { ensureSourceAccount, setSourceEnabled } from '../../db/source/sourceAccounts';
import { listSourceSyncHealth } from '../../db/source/sourceSyncSchedule';
import { BrowserNeedsUpdateError } from '../../shared/node/browser-session/errors';
import { recordBrowserFailure } from './repairIpc';
import { recordBrowserRunStop } from './runFailure';

it('keeps a browser identity connected when one source page changes', () => {
  const db = open(':memory:');
  try {
    const account = ensureSourceAccount(db, 'gmail', 'one@example.test');
    const connection = setSourceEnabled(db, account.id, true);
    const identity = { provider: 'google' as const, accountKey: account.account_key };
    setBrowserAccountState(db, identity, 'connected', 1);
    const stop = recordBrowserRunStop(
      db,
      'gmail',
      account.id,
      connection.generation,
      new BrowserNeedsUpdateError('gmail.list'),
    );
    expect(stop).toMatchObject({ category: 'source-needs-update' });
    expect(recordBrowserFailure(db, identity, stop!.category, 2)).toBe(false);
    expect(browserAccountState(db, identity)).toBe('connected');
    expect(listSourceSyncHealth(db)).toEqual([]);
  } finally {
    db.close();
  }
});

it('does not stop a replacement binding from a late source failure', () => {
  const db = open(':memory:');
  try {
    const account = ensureSourceAccount(db, 'gmail', 'one@example.test');
    const old = setSourceEnabled(db, account.id, true);
    setSourceEnabled(db, account.id, false);
    setSourceEnabled(db, account.id, true);
    expect(
      recordBrowserRunStop(db, 'gmail', account.id, old.generation, new BrowserNeedsUpdateError('gmail.list')),
    ).toBeNull();
    expect(listSourceSyncHealth(db)).toEqual([]);
  } finally {
    db.close();
  }
});
