import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../../db';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { whatsappAccounts, whatsappStoreFor, unboundWhatsappStores } from '../../../db/whatsapp/whatsappAccounts';
import { fakeWacli } from '../../../connectors/whatsapp/test-fixtures';
import type { WhatsappPairingEvent } from '../../../shared/web/whatsappPairing';
import { pairWhatsapp, storeDirFor, type PairingDeps } from './pairing';

const NOW = Date.UTC(2026, 8, 20);
let dir: string;
let db: Db;
let events: WhatsappPairingEvent[];
let logs: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wa-pair-'));
  db = open(join(dir, 'brief.db'));
  events = [];
  logs = [];
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function deps(env: Record<string, string> = {}, over: Partial<PairingDeps> = {}): PairingDeps {
  return {
    db,
    binaryPath: 'x',
    storesRoot: join(dir, 'whatsapp', 'stores'),
    spawnFn: fakeWacli({ WACLI_STUB_NOW: String(NOW), WACLI_STUB_QR_MS: '20', ...env }).spawnFn,
    now: () => NOW,
    emit: (e) => events.push(e),
    log: (l) => logs.push(l),
    ...over,
  };
}
const pair = (d: PairingDeps, over: { expectedKey?: string; signal?: AbortSignal } = {}) =>
  pairWhatsapp(d, {
    pairingId: 'p1',
    signal: over.signal ?? new AbortController().signal,
    backfillDays: 365,
    ...(over.expectedKey ? { expectedKey: over.expectedKey } : {}),
  });
const stores = (): string[] => {
  const root = join(dir, 'whatsapp', 'stores');
  return existsSync(root) ? readdirSync(root).filter((name) => !name.endsWith('.brief-retiring')) : [];
};
const until = async (done: () => boolean, ms = 3000): Promise<void> => {
  for (const end = Date.now() + ms; !done(); await new Promise((r) => setTimeout(r, 10)))
    if (Date.now() > end) throw new Error('condition not reached');
};
const linkedEvent = (): boolean => events.some((e) => e.state === 'linked');

describe('pairing a WhatsApp account', () => {
  it('shows each code as a matrix, links the number, enables its account and binds a private store', async () => {
    const outcome = await pair(deps());
    expect(outcome).toMatchObject({ ok: true, number: '+14155552699' });
    expect(events.map((e) => e.state)).toEqual(['starting', 'code', 'code', 'connected', 'linked']);
    const codes = events.filter((e): e is Extract<WhatsappPairingEvent, { state: 'code' }> => e.state === 'code');
    expect(codes[0]!.modules.length).toBeGreaterThan(20);
    expect(JSON.stringify(events) + logs.join('\n')).not.toContain('fixture-qr');
    const [account] = whatsappAccounts(db);
    expect(account?.account_key).toBe('whatsapp:+14155552699');
    expect(getSourceConnection(db, account!.id).enabled).toBeTruthy();
    const store = whatsappStoreFor(db, account!.id)!;
    expect(store).toMatchObject({ link_state: 'linked', own_jid: '14155552699@s.whatsapp.net' });
    expect(existsSync(join(storeDirFor(deps(), store.store_id), 'wacli.db'))).toBe(true);
  });

  it('cancel stops the helper, removes the unpaired store and creates no account', async () => {
    const abort = new AbortController();
    const running = pair(deps({ WACLI_STUB_SCENARIO: 'pair-timeout' }), { signal: abort.signal });
    await new Promise((r) => setTimeout(r, 80));
    abort.abort();
    expect(await running).toEqual({ ok: false, error: 'cancelled' });
    expect(events.at(-1)).toEqual({ pairingId: 'p1', state: 'cancelled' });
    expect(whatsappAccounts(db)).toEqual([]);
    expect(unboundWhatsappStores(db)).toEqual([]);
    expect(stores()).toEqual([]);
  });

  it.each([
    [{ WACLI_STUB_SCENARIO: 'pair-timeout' }, 'timeout'],
    [{ WACLI_STUB_SCENARIO: 'passkey' }, 'passkey-required'],
  ] as const)('%j fails with %s and leaves nothing', async (env, error) => {
    expect(
      await pair(
        deps(env, { scanTimeoutMs: process.platform === 'win32' && error === 'passkey-required' ? 1500 : 150 }),
      ),
    ).toMatchObject({ ok: false, error });
    expect(events.at(-1)).toMatchObject({ state: 'failed', error });
    expect(whatsappAccounts(db)).toEqual([]);
    expect(stores()).toEqual([]);
  });

  it('a Disconnect that started during the scan wins: the new device is unlinked and nothing is enabled', async () => {
    const outcome = await pair(deps({}, { isCurrent: () => false }));
    expect(outcome).toEqual({ ok: false, error: 'cancelled' });
    expect(whatsappAccounts(db)).toEqual([]);
    expect(stores()).toEqual([]);
  });

  it('a failed window write after the phone linked unlinks the device and enables nothing', async () => {
    const outcome = await pair(
      deps(
        {},
        {
          recordWindow: () => {
            throw new Error('disk full');
          },
        },
      ),
    );
    expect(outcome).toMatchObject({ ok: false, error: 'failed' });
    expect(whatsappAccounts(db)).toEqual([]);
    expect(stores()).toEqual([]);
  });

  it('reports a missing helper', async () => {
    const { spawnFn: _unused, ...real } = deps({}, { binaryPath: join(dir, 'no-such-wacli') });
    expect(await pair(real)).toMatchObject({ ok: false, error: 'helper-missing' });
  });

  it('Link again with a phone on another number is refused; the account and its store are untouched', async () => {
    const first = await pair(deps());
    if (!first.ok) throw new Error('first link failed');
    const outcome = await pair(deps({ WACLI_STUB_ACCOUNT: 'work' }), { expectedKey: 'whatsapp:+14155552699' });
    expect(outcome).toEqual({ ok: false, error: 'account-mismatch', expectedNumber: '+14155552699' });
    expect(whatsappAccounts(db)).toHaveLength(1);
    expect(whatsappStoreFor(db, first.account.id)?.store_id).toBe(first.store.store_id);
    expect(stores()).toEqual([first.store.store_id]);
  });

  it('linking the same number again reconnects its account through a new store and removes the old one', async () => {
    const first = await pair(deps());
    const second = await pair(deps());
    if (!first.ok || !second.ok) throw new Error('link failed');
    expect(second.account.id).toBe(first.account.id);
    expect(second.store.store_epoch).not.toBe(first.store.store_epoch);
    expect(stores()).toEqual([second.store.store_id]);
    expect(whatsappAccounts(db)).toHaveLength(1);
  });

  // Value: protects=Link again shows the account importing as soon as the phone links (spec: Successful pairing);
  // fails_when=the new store is bound only after WhatsApp's first history sync ends, so the row reads the old,
  // logged-out store and says "Link again" for up to 10 minutes.
  it('Link again binds the new store and enables the account as soon as the phone links, during the first sync', async () => {
    const first = await pair(deps());
    if (!first.ok) throw new Error('first link failed');
    events = [];
    const bound: string[] = [];
    let settled = false;
    const running = pair(deps({ WACLI_STUB_BOOTSTRAP_MS: '1500' }, { onBound: (a) => bound.push(a.id) }), {
      expectedKey: 'whatsapp:+14155552699',
    }).finally(() => (settled = true));
    await until(linkedEvent);
    expect(settled).toBe(false);
    const store = whatsappStoreFor(db, first.account.id)!;
    expect(store.store_id).not.toBe(first.store.store_id);
    expect(store.link_state).toBe('linked');
    expect(getSourceConnection(db, first.account.id).enabled).toBeTruthy();
    expect(bound).toEqual([first.account.id]);
    expect(await running).toMatchObject({ ok: true, number: '+14155552699', bootstrapComplete: true });
    expect(events.map((e) => e.state)).toEqual(['starting', 'code', 'code', 'connected', 'linked']);
  });

  it('a phone on another number is refused while the first sync runs: the helper stops and the new store goes', async () => {
    const first = await pair(deps());
    if (!first.ok) throw new Error('first link failed');
    const started = Date.now();
    const outcome = await pair(deps({ WACLI_STUB_ACCOUNT: 'work', WACLI_STUB_BOOTSTRAP_MS: '5000' }), {
      expectedKey: 'whatsapp:+14155552699',
    });
    expect(outcome).toEqual({ ok: false, error: 'account-mismatch', expectedNumber: '+14155552699' });
    expect(Date.now() - started).toBeLessThan(4000);
    expect(whatsappStoreFor(db, first.account.id)?.store_id).toBe(first.store.store_id);
    expect(stores()).toEqual([first.store.store_id]);
  });

  it('a cancel after the phone linked ends the first sync early and keeps the link', async () => {
    const abort = new AbortController();
    const running = pair(deps({ WACLI_STUB_BOOTSTRAP_MS: '5000' }), { signal: abort.signal });
    await until(linkedEvent);
    abort.abort();
    const outcome = await running;
    expect(outcome).toMatchObject({ ok: true, number: '+14155552699', bootstrapComplete: false });
    expect(events.map((e) => e.state)).not.toContain('cancelled');
    if (!outcome.ok) throw new Error('unreachable');
    expect(getSourceConnection(db, outcome.account.id).enabled).toBeTruthy();
    expect(stores()).toEqual([outcome.store.store_id]);
  });

  it('a second number is a second account', async () => {
    await pair(deps());
    await pair(deps({ WACLI_STUB_ACCOUNT: 'work' }));
    expect(whatsappAccounts(db).map((a) => a.account_key)).toEqual(['whatsapp:+14155552698', 'whatsapp:+14155552699']);
  });
});
