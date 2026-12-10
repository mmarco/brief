import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, type Db } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { setBrowserAccountState } from '../../db/browser/browserAccounts';
import { accountLimit } from './limits';
import { runBrowserSignIn } from './signIn';

let db: Db;
beforeEach(() => {
  db = openAt(':memory:', LATEST_SCHEMA_VERSION);
});
afterEach(() => db.close());

const number = { provider: 'whatsapp' as const, accountKey: 'whatsapp:+15550001' };
const apple = { provider: 'apple' as const, accountKey: 'ada@icloud.com' };

describe('accountLimit', () => {
  it('limits WhatsApp and Apple to 1 connected account and names it', () => {
    // Spec: "The one profile holds one WhatsApp number and one Apple Account".
    expect(accountLimit(db, 'whatsapp')).toEqual({ kind: 'allowed' });
    setBrowserAccountState(db, number, 'connected', 1, { label: '+15550001', signedInAt: 1 });
    setBrowserAccountState(db, apple, 'sign-in-needed', 1, { label: 'ada@icloud.com', signedInAt: 1 });
    expect(accountLimit(db, 'whatsapp')).toEqual({ kind: 'limit', connectedLabel: '+15550001' });
    expect(accountLimit(db, 'apple')).toEqual({ kind: 'limit', connectedLabel: 'ada@icloud.com' });
    // Reconnect of the held account itself is allowed.
    expect(accountLimit(db, 'whatsapp', number)).toEqual({ kind: 'allowed' });
  });

  it('allows several accounts of the other providers', () => {
    for (const provider of ['google', 'microsoft', 'slack'] as const) {
      setBrowserAccountState(db, { provider, accountKey: `${provider}-1` }, 'connected', 1);
      expect(accountLimit(db, provider)).toEqual({ kind: 'allowed' });
    }
  });

  it('does not count a number that is disconnected with its data kept, or one that waits for Sign in again', () => {
    // Spec: scenario "A disconnected account does not block a new one". Disconnect deletes the browser account row.
    expect(accountLimit(db, 'whatsapp')).toEqual({ kind: 'allowed' });
    setBrowserAccountState(db, number, 'sign-in-again', 1);
    setBrowserAccountState(db, { provider: 'whatsapp', accountKey: 'whatsapp:+15550002' }, 'sign-in-again', 1);
    expect(accountLimit(db, 'whatsapp', number)).toEqual({ kind: 'allowed' });
    setBrowserAccountState(db, number, 'connected', 2);
    expect(accountLimit(db, 'whatsapp', { provider: 'whatsapp', accountKey: 'whatsapp:+15550002' })).toEqual({
      kind: 'limit',
      connectedLabel: '+15550001',
    });
  });
});

describe('runBrowserSignIn with a limit', () => {
  it('refuses Connect of a second WhatsApp number and a second Apple Account before any window opens', async () => {
    // Spec: scenarios "Second WhatsApp number is refused", "Second Apple Account is refused".
    setBrowserAccountState(db, number, 'connected', 1, { label: '+15550001', signedInAt: 1 });
    setBrowserAccountState(db, apple, 'connected', 1, { label: 'ada@icloud.com', signedInAt: 1 });
    let sessions = 0;
    const deps = {
      db,
      now: () => 2,
      session: async () => {
        sessions += 1;
        throw new Error('no window may open');
      },
    };
    expect(await runBrowserSignIn({ provider: 'whatsapp', mode: 'connect' }, deps)).toEqual({
      kind: 'limit',
      connectedLabel: '+15550001',
    });
    expect(await runBrowserSignIn({ provider: 'apple', mode: 'connect' }, deps)).toEqual({
      kind: 'limit',
      connectedLabel: 'ada@icloud.com',
    });
    expect(sessions).toBe(0);
  });
});
