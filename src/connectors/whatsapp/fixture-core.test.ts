/**
 * The WhatsApp fixture's gate files (complete-uat-ws08-compose-sending D8): a
 * file in the store directory changes the next helper call once, then is
 * removed, so a running app can lose its link or see a quote revoked mid-session.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { wacliFixtureOptions } from '../../../tests/fixtures/helper-spawn';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WacliClient } from './wacli-client';
import { buildBriefReactionRequest } from './send-protocol';
import { WacliStoreReader } from './store-reader';
import { fakeWacli } from './test-fixtures';
import { FIXTURE_JIDS, FIXTURE_NEW_RECIPIENT, FIXTURE_NUMBERS, runWacliFixture } from './fixture-core.mjs';
import Database from 'better-sqlite3';
import { PassThrough } from 'node:stream';

const STUB = resolve('seeds/wacli-fixture/wacli-stub.sh');
const NOW = String(Date.UTC(2026, 8, 20));
const dirs: string[] = [];
const store = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'wa-gates-'));
  dirs.push(d);
  return join(d, 'store');
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const fixtureState = (dir: string): { linked: boolean; briefChecks?: number } =>
  JSON.parse(readFileSync(join(dir, '.fixture-state.json'), 'utf8')) as { linked: boolean; briefChecks?: number };

describe('the WhatsApp fixture gate files', () => {
  it('logout gate drops the link on the next call', async () => {
    // A sync: the link drops as the logged-out scenario reports it, once.
    const fake = fakeWacli({ WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '1' });
    const dir = store();
    const client = new WacliClient({ ...wacliFixtureOptions, binaryPath: 'x', storeDir: dir, spawnFn: fake.spawnFn });
    await client.pair({});
    await client.syncOnce();
    const gate = join(dir, '.fixture-logout');
    writeFileSync(gate, '');
    await expect(client.syncOnce()).rejects.toMatchObject({ code: 'whatsapp-link-lost' });
    expect(existsSync(gate)).toBe(false);
    expect(await client.status()).toEqual({ authenticated: false });

    // A Brief command after relinking (the spawned stub, which has stdin): refused as link lost, nothing checked.
    const spawned = new WacliClient({
      ...wacliFixtureOptions,
      binaryPath: STUB,
      storeDir: store(),
      fixtureEnv: { WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '10' },
    });
    await spawned.pair({});
    const request = {
      protocolVersion: 1 as const,
      accountJid: `${FIXTURE_NUMBERS.personal}@s.whatsapp.net`,
      storeBinding: 'fixture-binding',
      phone: '14155551234',
    };
    expect(await spawned.verifyRecipients(request)).toMatchObject({ verified: true });
    const spawnedGate = join(spawned.storeDir, '.fixture-logout');
    writeFileSync(spawnedGate, '');
    await expect(spawned.verifyRecipients(request)).rejects.toMatchObject({ code: 'whatsapp-link-lost' });
    expect(existsSync(spawnedGate)).toBe(false);
    expect(fixtureState(spawned.storeDir)).toMatchObject({ linked: false, briefChecks: 1 });
    expect(await spawned.status()).toEqual({ authenticated: false });
  }, 30_000);

  it('revoke gate tombstones the named message on the next sync', async () => {
    const fake = fakeWacli({ WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '1' });
    const dir = store();
    const client = new WacliClient({ ...wacliFixtureOptions, binaryPath: 'x', storeDir: dir, spawnFn: fake.spawnFn });
    await client.pair({});
    await client.syncOnce();
    const revoked = (): string[] => {
      const reader = WacliStoreReader.open(dir);
      try {
        return reader
          .tombstones()
          .filter((t) => t.deletion_reason === 'whatsapp-revoke')
          .map((t) => t.msg_id);
      } finally {
        reader.close();
      }
    };
    expect(revoked()).not.toContain('ana-1');
    const gate = join(dir, '.fixture-revoke');
    writeFileSync(gate, 'ana-1\n');
    await client.syncOnce();
    expect(existsSync(gate)).toBe(false);
    expect(revoked()).toContain('ana-1');
    const reader = WacliStoreReader.open(dir);
    try {
      expect(reader.message(FIXTURE_JIDS.ana, 'ana-1')).toMatchObject({ revoked: 1 });
      // Only the named message: its neighbour stays live.
      expect(reader.message(FIXTURE_JIDS.ana, 'ana-2')).toMatchObject({ revoked: 0 });
    } finally {
      reader.close();
    }
  });

  it('revoke gate warns only for an ID that matches nothing', async () => {
    const fake = fakeWacli({ WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '1' });
    const dir = store();
    const client = new WacliClient({ ...wacliFixtureOptions, binaryPath: 'x', storeDir: dir, spawnFn: fake.spawnFn });
    await client.pair({});
    await client.syncOnce();
    const sync = async (): Promise<string> => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const chunks: Buffer[] = [];
      stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
      stdout.resume();
      const code = await runWacliFixture(
        ['sync', '--store', dir, '--json'],
        { WACLI_STUB_NOW: NOW },
        { stdout, stderr },
        Database,
      );
      expect(code).toBe(0);
      return Buffer.concat(chunks).toString('utf8');
    };
    writeFileSync(join(dir, '.fixture-revoke'), 'ana-1\n');
    expect(await sync()).not.toContain('fixture-revoke-unmatched');
    writeFileSync(join(dir, '.fixture-revoke'), 'no-such-message\n');
    expect(await sync()).toContain('fixture-revoke-unmatched');
  });

  // add-emoji-reactions-and-picker 6.5: the kind `reaction` of `brief execute`, as the fork brief-v0.19.0.6 runs it.
  describe('the reaction kind', () => {
    const ME = `${FIXTURE_NUMBERS.personal}@s.whatsapp.net`;
    const linkedStub = async (fixtureEnv: Record<string, string> = {}): Promise<WacliClient> => {
      const client = new WacliClient({
        ...wacliFixtureOptions,
        platform: 'darwin',
        binaryPath: STUB,
        storeDir: store(),
        fixtureEnv: { WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '10', ...fixtureEnv },
      });
      await client.pair({});
      return client;
    };
    let op = 0;
    const reaction = (targetJid: string, messageId: string, emoji: string, senderJid: string | null = null) =>
      buildBriefReactionRequest({
        protocolVersion: 1,
        operationId: `react-op-${++op}`,
        authorizationId: `react-auth-${op}`,
        accountJid: ME,
        storeBinding: 'fixture-binding',
        targetJid,
        reaction: { messageId, senderJid, emoji },
      });
    /** The user's own reaction rows on a message, in (ts, rowid) order. */
    const ownRows = (dir: string, chat: string, target: string) => {
      const reader = WacliStoreReader.open(dir);
      try {
        return reader
          .reactions(chat)
          .filter((r) => r.reaction_to_id === target && r.from_me === 1)
          .map((r) => ({ emoji: r.emoji, sender: r.sender_jid }));
      } finally {
        reader.close();
      }
    };
    const reacts = (dir: string): number =>
      (JSON.parse(readFileSync(join(dir, '.fixture-state.json'), 'utf8')) as { briefReactions?: number })
        .briefReactions ?? 0;

    it('adds, replaces and removes the own reaction row, with the reaction named in the envelope', async () => {
      const client = await linkedStub();
      const add = await client.executeOperation(reaction(FIXTURE_JIDS.ana, 'ana-1', '👍'));
      expect(add).toMatchObject({ state: 'acknowledged', nativeId: expect.any(String) });
      expect(add.envelope).toMatchObject({
        kind: 'reaction',
        accountJid: ME,
        chatJid: FIXTURE_JIDS.ana,
        nativeId: add.nativeId,
        stored: true,
        reaction: { emoji: '👍', senderJid: null, targetMessageId: 'ana-1' },
      });
      await client.executeOperation(reaction(FIXTURE_JIDS.ana, 'ana-1', '😂'));
      await client.executeOperation(reaction(FIXTURE_JIDS.ana, 'ana-1', ''));
      expect(ownRows(client.storeDir, FIXTURE_JIDS.ana, 'ana-1')).toEqual([
        { emoji: '👍', sender: ME },
        { emoji: '😂', sender: ME },
        { emoji: '', sender: ME },
      ]);
      expect(reacts(client.storeDir)).toBe(3);
      // operation-status reports the kind from the ledger, the envelope included.
      const lookup = {
        protocolVersion: 1 as const,
        operationId: 'react-op-1',
        accountJid: ME,
        storeBinding: 'fixture-binding',
      };
      expect(await client.operationStatus(lookup)).toMatchObject({ state: 'acknowledged', nativeId: add.nativeId });
    }, 30_000);

    it('needs the held sender of a group message, and refuses a target the store does not hold live', async () => {
      const client = await linkedStub();
      expect(
        await client.executeOperation(reaction(FIXTURE_JIDS.family, 'fam-2', '❤️', FIXTURE_JIDS.ben)),
      ).toMatchObject({ state: 'acknowledged' });
      expect(ownRows(client.storeDir, FIXTURE_JIDS.family, 'fam-2')).toEqual([{ emoji: '❤️', sender: ME }]);
      for (const request of [
        reaction(FIXTURE_JIDS.family, 'fam-2', '❤️', FIXTURE_JIDS.ana), // another sender
        reaction(FIXTURE_JIDS.ana, 'no-such-message', '👍'),
        reaction(FIXTURE_JIDS.ana, 'ana-gone', '👍'), // revoked
        reaction(FIXTURE_JIDS.ana, 'ana-react-1', '👍'), // itself a reaction
      ])
        expect(await client.executeOperation(request)).toMatchObject({
          state: 'failed-before-dispatch',
          reason: 'target-unavailable',
        });
      expect(reacts(client.storeDir)).toBe(1);
    }, 30_000);

    it('WACLI_STUB_REACT=refuse refuses before dispatch, and =unstored acknowledges without the own row', async () => {
      const refused = await linkedStub({ WACLI_STUB_REACT: 'refuse' });
      expect(await refused.executeOperation(reaction(FIXTURE_JIDS.ana, 'ana-1', '👍'))).toMatchObject({
        state: 'failed-before-dispatch',
        reason: 'target-unavailable',
      });
      expect(ownRows(refused.storeDir, FIXTURE_JIDS.ana, 'ana-1')).toEqual([]);
      expect(reacts(refused.storeDir)).toBe(0);

      const unstored = await linkedStub({ WACLI_STUB_REACT: 'unstored' });
      const outcome = await unstored.executeOperation(reaction(FIXTURE_JIDS.ana, 'ana-1', '👍'));
      expect(outcome).toMatchObject({ state: 'acknowledged', envelope: { stored: false } });
      expect(ownRows(unstored.storeDir, FIXTURE_JIDS.ana, 'ana-1')).toEqual([]);
      expect(reacts(unstored.storeDir)).toBe(1);
    }, 30_000);

    it('WACLI_STUB_REACT=lost dispatches and answers nothing; =lost-after-ack leaves an acknowledged ledger row', async () => {
      const lost = await linkedStub({ WACLI_STUB_REACT: 'lost' });
      const request = reaction(FIXTURE_JIDS.ana, 'ana-1', '👍');
      await expect(lost.executeOperation(request)).rejects.toBeDefined();
      const lookup = (operationId: string) => ({
        protocolVersion: 1 as const,
        operationId,
        accountJid: ME,
        storeBinding: 'fixture-binding',
      });
      expect(await lost.operationStatus(lookup(request.operationId))).toMatchObject({
        state: 'uncertain',
        requestDigest: request.requestDigest,
      });
      expect(ownRows(lost.storeDir, FIXTURE_JIDS.ana, 'ana-1')).toEqual([]);
      expect(reacts(lost.storeDir)).toBe(1);

      const acked = await linkedStub({ WACLI_STUB_REACT: 'lost-after-ack' });
      const second = reaction(FIXTURE_JIDS.ana, 'ana-1', '😂');
      await expect(acked.executeOperation(second)).rejects.toBeDefined();
      expect(await acked.operationStatus(lookup(second.operationId))).toMatchObject({
        state: 'acknowledged',
        envelope: { kind: 'reaction', stored: true },
      });
      expect(ownRows(acked.storeDir, FIXTURE_JIDS.ana, 'ana-1')).toEqual([{ emoji: '😂', sender: ME }]);
      // A replay of the same operation answers from the ledger and sends nothing more.
      expect(await acked.executeOperation(second)).toMatchObject({ state: 'acknowledged' });
      expect(reacts(acked.storeDir)).toBe(1);
    }, 30_000);
  });

  it('verifies the fixture new recipient, who no held chat holds', async () => {
    const spawned = new WacliClient({
      ...wacliFixtureOptions,
      binaryPath: STUB,
      storeDir: store(),
      fixtureEnv: { WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '10' },
    });
    await spawned.pair({});
    const request = {
      protocolVersion: 1 as const,
      accountJid: `${FIXTURE_NUMBERS.personal}@s.whatsapp.net`,
      storeBinding: 'fixture-binding',
      phone: FIXTURE_NEW_RECIPIENT,
    };
    expect(await spawned.verifyRecipients(request)).toMatchObject({
      verified: true,
      targetJid: `${FIXTURE_NEW_RECIPIENT}@s.whatsapp.net`,
    });
    expect(Object.values(FIXTURE_JIDS)).not.toContain(`${FIXTURE_NEW_RECIPIENT}@s.whatsapp.net`);
    const reader = WacliStoreReader.open(spawned.storeDir);
    try {
      expect(reader.message(`${FIXTURE_NEW_RECIPIENT}@s.whatsapp.net`, 'ana-1')).toBeUndefined();
    } finally {
      reader.close();
    }
    // An unregistered number still does not verify.
    expect(await spawned.verifyRecipients({ ...request, phone: '14155550143' })).toMatchObject({ verified: false });
  }, 30_000);
});
