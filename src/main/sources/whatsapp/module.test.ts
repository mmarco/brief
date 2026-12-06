import { accountStatusFacts, statusAccounts } from '../../../db/source/sourceStatusMetadata';
/**
 * WhatsApp in main (add-whatsapp-source): Add WhatsApp account, two numbers
 * side by side, a revoked link, boot resume, release on Disconnect and boot
 * housekeeping. The context is wired as src/main/index.ts wires it; the
 * worker is the real driver run in process over the in-process wacli fake.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-whatsapp-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
}));

import { open, type Db } from '../../../db/index';
import {
  createPairingStore,
  whatsappAccounts,
  whatsappStoreFor,
  unboundWhatsappStores,
} from '../../../db/whatsapp/whatsappAccounts';
import { getSourceConnection, setSourceEnabled } from '../../../db/source/sourceAccounts';
import { changeWhatsappFile, requestWhatsappFile } from '../../../db/whatsapp/whatsappFiles';
import type { ConnectorState } from '../../../shared/web/types';
import type { WhatsappPairingEvent } from '../../../shared/web/whatsappPairing';
import { fakeWacli } from '../../../connectors/whatsapp/test-fixtures';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from '../../connectorStatusNotifier';
import type { BackfillSpec } from '../../workers/backfill-protocol';
import { runWhatsappSpec } from '../../whatsappSourceDriver';
import { WhatsappOwnershipPendingError } from '../../workers/whatsappWorkOwnership';
import { RunSlots } from '../runSlots';
import type { SourceContext } from '../context';
import { createWhatsappSource } from './module';
import { WHATSAPP_LINK_LOST, WHATSAPP_UNLINK_UNCONFIRMED } from './status';
import { createReactionWriterRegistry, type ReactionWriterRegistry } from '../../reactions/reactionWriters';
import { acceptReactionRequest, reactionRequest } from '../../../db/reactions/reactionRequests';

const NOW = Date.UTC(2026, 8, 20);
const roots: string[] = [];
let db: Db | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  rmSync(join(userData, 'connector-state'), { recursive: true, force: true });
});
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});

function harness(
  options: {
    mirrorReceipts?: () => Promise<number>;
    reactionWriters?: ReactionWriterRegistry;
    reactWork?: NonNullable<Parameters<typeof createWhatsappSource>[1]['reactWork']>;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'brief-whatsapp-module-'));
  roots.push(root);
  db = open(join(root, 'brief.db'));
  const database = db;
  const env: Record<string, string> = { WACLI_STUB_NOW: String(NOW), WACLI_STUB_QR_MS: '5' };
  const commands: string[] = [];
  const spawnFn: ReturnType<typeof fakeWacli>['spawnFn'] = (file, args, options) => {
    commands.push(args.join(' '));
    return fakeWacli({ ...env }).spawnFn(file, args, options);
  };
  const connectorStatus = new Map<string, ConnectorState>();
  const statusChanged = vi.fn();
  const gate: { history: Promise<void> | null } = { history: null };
  const backfill = vi.fn(async (spec: BackfillSpec, signal?: AbortSignal) => {
    if (spec.kind !== 'whatsapp') throw new Error('unexpected spec');
    if (spec.step === 'history' && gate.history) await gate.history;
    return runWhatsappSpec(database, spec, {
      signal: signal ?? new AbortController().signal,
      region: 'US',
      filesRoot: join(root, 'source-files', 'whatsapp'),
      spawnFn,
      now: () => NOW,
    });
  });
  const runs = new RunSlots();
  const ctx: SourceContext = {
    get db() {
      return database;
    },
    runs,
    connectorStatus,
    setStatus: createConnectorStatusSetter(
      connectorStatus,
      createConnectorStatusNotifier(() => undefined),
    ),
    backfill: backfill as unknown as SourceContext['backfill'],
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
    statusChanged,
  };
  const events: WhatsappPairingEvent[] = [];
  const storesRoot = join(root, 'whatsapp', 'stores');
  const source = createWhatsappSource(ctx, {
    sendPairing: (e) => events.push(e),
    helper: () => ({ binaryPath: 'x', storesRoot, spawnFn }),
    mirrorReceipts: options.mirrorReceipts ?? (async () => 0),
    recoverAccount: async () => undefined,
    ...(options.reactionWriters ? { reactionWriters: options.reactionWriters } : {}),
    ...(options.reactWork ? { reactWork: options.reactWork } : {}),
  });
  const rows = () => {
    const original = source.module.statusExtras?.();
    const facts = Object.fromEntries(statusAccounts(database).map((a) => [a.id, accountStatusFacts(database, a)]));
    expect(source.module.statusExtras?.(facts)).toEqual(original);
    return (original?.accounts ?? []).map((r) => [r.key, r.state, r.message ?? null]);
  };
  const idle = async () => {
    for (let i = 0; i < 200 && runs.keys('whatsapp:').length; i++) await new Promise((r) => setTimeout(r, 10));
  };
  return {
    source,
    rows,
    events,
    env,
    commands,
    backfill,
    runs,
    db: database,
    storesRoot,
    statusChanged,
    idle,
    root,
    gate,
  };
}
const count = (db: Db, sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;

function acceptedSend(db: Db, accountId: string, jid: string, generation: number, storeBinding: string) {
  db.prepare(
    `INSERT INTO whatsapp_send_batches
    (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,
     target_jid,snapshot_json,created_at,recipient_proofs_json,recipient_target_kind)
    VALUES('held-batch',?,'discarded-draft',1,'send',?,?,?,
      '14155552671@s.whatsapp.net','{}',1,'[]','existing-conversation')`,
  ).run(accountId, jid, generation, storeBinding);
  db.prepare(
    `INSERT INTO whatsapp_send_operations
    (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
    VALUES('held-operation','held-batch',0,'text','digest','{}','uncertain',1,1)`,
  ).run();
}

describe('WhatsApp in main', () => {
  it('Add WhatsApp account links, imports, then fetches older history and media in the background', async () => {
    const t = harness();
    const state = await t.source.module.connect({});
    expect(state.status).toBe('connected');
    expect(t.events.map((e) => e.state)).toEqual(['starting', 'code', 'code', 'connected', 'linked']);
    const codes = t.events.filter((e): e is Extract<WhatsappPairingEvent, { state: 'code' }> => e.state === 'code');
    expect(codes).toHaveLength(2);
    expect(
      codes.every((e) => e.modules.length > 20 && e.modules.every((row) => row.every((m) => typeof m === 'boolean'))),
    ).toBe(true);
    expect(JSON.stringify(t.events)).not.toContain('fixture-qr');
    const [linked] = whatsappAccounts(t.db);
    expect(readdirSync(t.storesRoot)).toEqual([whatsappStoreFor(t.db, linked!.id)!.store_id]);
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_messages')).toBeGreaterThan(1200);
    await t.idle();
    expect(count(t.db, "SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='downloaded'")).toBe(2);
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_chat_coverage')).toBeGreaterThan(0);
    expect(t.rows()).toEqual([['whatsapp:+14155552699', 'connected', null]]);
  });

  it('media downloads while older history is still waiting on the phone', async () => {
    const t = harness();
    let release!: () => void;
    t.gate.history = new Promise<void>((r) => {
      release = r;
    });
    await t.source.module.connect({});
    for (
      let i = 0;
      i < 200 && count(t.db, "SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='downloaded'") < 2;
      i++
    )
      await new Promise((r) => setTimeout(r, 10));
    expect(count(t.db, "SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='downloaded'")).toBe(2);
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_chat_coverage')).toBe(0);
    release();
    await t.idle();
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_chat_coverage')).toBeGreaterThan(0);
  });

  it('a message deleted in WhatsApp keeps its downloaded media copy (retained, Deleted at source)', async () => {
    const t = harness();
    await t.source.module.connect({});
    await t.idle();
    const path = (
      t.db
        .prepare(
          `SELECT d.relative_path p FROM whatsapp_attachment_downloads d JOIN whatsapp_attachments a ON a.id=d.attachment_id
      JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id='ana-photo'`,
        )
        .get() as { p: string }
    ).p;
    const file = join(t.root, 'source-files', 'whatsapp', path);
    expect(existsSync(file)).toBe(true);
    expect(count(t.db, "SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='pending'")).toBe(0);
    const Database = (await import('better-sqlite3')).default;
    const store = new Database(join(t.storesRoot, readdirSync(t.storesRoot)[0]!, 'wacli.db'));
    store
      .prepare(
        "UPDATE messages SET revoked=1,deleted_at=?,deletion_reason='whatsapp-revoke',text='' WHERE msg_id='ana-photo'",
      )
      .run(Math.floor(NOW / 1000));
    store.close();
    const account = whatsappAccounts(t.db)[0]!;
    await t.source.module.runScheduled!(account.id, getSourceConnection(t.db, account.id).generation, 'k');
    await t.idle();
    expect(
      count(t.db, "SELECT count(*) n FROM whatsapp_messages WHERE message_id='ana-photo' AND deleted_at IS NOT NULL"),
    ).toBe(1);
    expect(existsSync(file)).toBe(true);
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_file_cleanup')).toBe(0);
  });

  it('a scheduled check that cannot reach WhatsApp fails for backoff instead of reporting success', async () => {
    const t = harness();
    await t.source.module.connect({});
    await t.idle();
    const account = whatsappAccounts(t.db)[0]!;
    t.env.WACLI_STUB_SCENARIO = 'offline';
    await expect(
      t.source.module.runScheduled!(account.id, getSourceConnection(t.db, account.id).generation, 'k'),
    ).rejects.toMatchObject({ code: 'whatsapp-unreachable' });
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_messages')).toBeGreaterThan(1200);
  });

  it('uses the saved import window and returns yielded without starting reconciliation or history', async () => {
    const t = harness();
    await t.source.module.connect({ backfillDays: 90 });
    await t.idle();
    const account = whatsappAccounts(t.db)[0]!;
    const imported = t.backfill.mock.calls.find(([spec]) => spec.kind === 'whatsapp' && spec.step === 'messages');
    expect(imported?.[0]).toMatchObject({ backfillDays: 90, sync: false });
    t.backfill.mockClear();
    t.backfill.mockImplementation(async () => ({ yielded: true }) as Awaited<ReturnType<typeof runWhatsappSpec>>);
    expect(
      await t.source.module.runScheduled!(account.id, getSourceConnection(t.db, account.id).generation, 'yield'),
    ).toMatchObject({ state: 'yielded', reconciliationDueAt: expect.any(Number) });
    expect(t.backfill.mock.calls).toHaveLength(25);
    expect(t.backfill.mock.calls.every(([spec]) => spec.kind === 'whatsapp' && spec.step === 'messages')).toBe(true);
    expect(t.backfill.mock.calls[0]?.[0]).toMatchObject({ backfillDays: 90, sync: true });
    expect(t.backfill.mock.calls.slice(1).every(([spec]) => spec.kind === 'whatsapp' && spec.sync === false)).toBe(
      true,
    );
    expect(t.backfill.mock.calls.every((call) => (call as unknown as unknown[])[3] === 1)).toBe(true);
  });

  it('automatically downloads recent media, then retries requested older and expired media through the file drain', async () => {
    const t = harness();
    await t.source.module.connect({ backfillDays: 730 });
    await t.idle();
    const account = whatsappAccounts(t.db)[0]!;
    const file = (
      messageId: string,
    ): { id: string; state: string; error_code: string | null; relative_path: string | null } =>
      t.db
        .prepare(
          `SELECT d.attachment_id id,d.state,d.error_code,d.relative_path FROM whatsapp_attachment_downloads d
        JOIN whatsapp_attachments a ON a.id=d.attachment_id JOIN whatsapp_messages m ON m.record_id=a.record_id
        WHERE m.message_id=?`,
        )
        .get(messageId) as { id: string; state: string; error_code: string | null; relative_path: string | null };
    expect(file('ana-photo').state).toBe('downloaded');
    expect(file('ana-voice').state).toBe('downloaded');
    expect(file('book-0000').state).toBe('on-demand');
    expect(file('ana-expired')).toMatchObject({ state: 'unavailable', error_code: 'whatsapp-media-expired' });

    t.env.WACLI_STUB_SCENARIO = 'phone-silent';
    expect(requestWhatsappFile(t.db, file('book-0000').id, NOW)).toBe(true);
    t.source.retryDownloads(account.id);
    await t.idle();
    expect(file('book-0000')).toMatchObject({ state: 'failed', error_code: 'whatsapp-phone-no-response' });
    delete t.env.WACLI_STUB_SCENARIO;
    changeWhatsappFile(t.db, file('book-0000').id, 'retry');
    expect(requestWhatsappFile(t.db, file('book-0000').id, NOW)).toBe(true);
    // The fixture marks this copy gone on the phone; clear that local fact to model an expired server copy the phone retains.
    const Database = (await import('better-sqlite3')).default;
    const store = new Database(join(t.storesRoot, whatsappStoreFor(t.db, account.id)!.store_id, 'wacli.db'));
    store
      .prepare("UPDATE messages SET media_unavailable_at=NULL,ts=? WHERE msg_id='ana-expired'")
      .run(Math.floor((NOW - 35 * 86_400_000) / 1000));
    store.close();
    expect(requestWhatsappFile(t.db, file('ana-expired').id, NOW)).toBe(true);
    t.source.retryDownloads(account.id);
    await t.idle();
    expect(file('book-0000').state).toBe('downloaded');
    const retried = file('ana-expired');
    expect(retried.state).toBe('downloaded');
    expect(readFileSync(join(t.root, 'source-files', 'whatsapp', retried.relative_path!), 'utf8')).toContain(
      'fixture-reuploaded:ana-expired',
    );
    expect(t.commands.some((command) => command.includes('media retry'))).toBe(true);
  });

  it('boot resumes an enabled linked account using the saved window', async () => {
    const t = harness();
    await t.source.module.connect({ backfillDays: 180 });
    await t.idle();
    t.backfill.mockClear();
    await t.source.module.resume?.([]);
    await t.idle();
    expect(
      t.backfill.mock.calls.some(
        ([spec]) => spec.kind === 'whatsapp' && spec.step === 'messages' && spec.sync && spec.backfillDays === 180,
      ),
    ).toBe(true);
    expect(t.backfill.mock.calls.some(([spec]) => spec.kind === 'whatsapp' && spec.step === 'history')).toBe(true);
  });

  it.each(['keep', 'delete'] as const)(
    'Disconnect %s attempts logout and deletes the complete helper store',
    async (mode) => {
      const t = harness();
      await t.source.module.connect({});
      await t.idle();
      const account = whatsappAccounts(t.db)[0]!;
      const store = whatsappStoreFor(t.db, account.id)!;
      const dir = join(t.storesRoot, store.store_id);
      expect(existsSync(join(dir, 'session.db'))).toBe(true);
      expect(existsSync(join(dir, 'wacli.db'))).toBe(true);
      setSourceEnabled(t.db, account.id, false);
      t.commands.length = 0;
      await t.source.module.retention.release(mode, false, {
        accountIds: [account.id],
        allAccounts: false,
        accountKeys: [account.account_key],
      });
      expect(t.commands.some((command) => command.includes('auth logout'))).toBe(true);
      expect(existsSync(dir)).toBe(false);
      expect(whatsappStoreFor(t.db, account.id)).toBeUndefined();
    },
  );

  it('mirrors retained evidence before logout can mutate the old helper store', async () => {
    let t!: ReturnType<typeof harness>;
    let logoutSeenAtMirror = true;
    t = harness({
      mirrorReceipts: async () => {
        logoutSeenAtMirror = t.commands.some((command) => command.includes('auth logout'));
        return 0;
      },
    });
    await t.source.module.connect({});
    await t.idle();
    const account = whatsappAccounts(t.db)[0]!;
    setSourceEnabled(t.db, account.id, false);
    t.commands.length = 0;
    await t.source.module.retention.release('keep', false, {
      accountIds: [account.id],
      allAccounts: false,
      accountKeys: [account.account_key],
    });
    expect(logoutSeenAtMirror).toBe(false);
    expect(t.commands.some((command) => command.includes('auth logout'))).toBe(true);
  });

  it('keeps the old binding and store pending when Keep receipt preservation fails', async () => {
    let mirrorCalls = 0;
    const t = harness({
      mirrorReceipts: async () => {
        mirrorCalls++;
        throw new Error('mirror-failed');
      },
    });
    await t.source.module.connect({});
    await t.idle();
    const account = whatsappAccounts(t.db)[0]!;
    const store = whatsappStoreFor(t.db, account.id)!;
    acceptedSend(t.db, account.id, store.own_jid!, getSourceConnection(t.db, account.id).generation, store.store_epoch);
    setSourceEnabled(t.db, account.id, false);
    await expect(
      t.source.module.retention.release('keep', false, {
        accountIds: [account.id],
        allAccounts: false,
        accountKeys: [account.account_key],
      }),
    ).rejects.toThrow('mirror-failed');
    expect(mirrorCalls).toBe(1);
    expect(whatsappStoreFor(t.db, account.id)?.store_id).toBe(store.store_id);
    expect(existsSync(join(t.storesRoot, store.store_id))).toBe(true);
    expect(getSourceConnection(t.db, account.id).enabled).toBe(0);
  });

  it('does not activate a new epoch when the old store cannot be preserved', async () => {
    const t = harness({
      mirrorReceipts: async () => {
        throw new Error('mirror-failed');
      },
    });
    await t.source.module.connect({});
    await t.idle();
    const account = whatsappAccounts(t.db)[0]!;
    const old = whatsappStoreFor(t.db, account.id)!;
    acceptedSend(t.db, account.id, old.own_jid!, getSourceConnection(t.db, account.id).generation, old.store_epoch);
    t.env.WACLI_STUB_SCENARIO = 'logged-out';
    await t.source.module.runScheduled!(account.id, getSourceConnection(t.db, account.id).generation, 'k');
    delete t.env.WACLI_STUB_SCENARIO;
    await t.source.module.connect({ accountKey: account.account_key });
    await t.idle();
    expect(whatsappStoreFor(t.db, account.id)?.store_id).toBe(old.store_id);
    expect(getSourceConnection(t.db, account.id).enabled).toBe(0);
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_send_batches WHERE account_id=?', account.id)).toBe(1);
  });

  it('reports an unconfirmed child launch to retention instead of declaring the store quiet', async () => {
    const t = harness();
    await t.source.module.connect({});
    await t.idle();
    const account = whatsappAccounts(t.db)[0]!;
    const store = whatsappStoreFor(t.db, account.id)!;
    const sidecar = join(t.storesRoot, `${store.store_id}.brief-children`);
    mkdirSync(sidecar);
    writeFileSync(join(sidecar, 'unconfirmed.json'), '{');
    await expect(t.source.module.retention.quiesce(account.id)).rejects.toBeInstanceOf(WhatsappOwnershipPendingError);
    expect(whatsappStoreFor(t.db, account.id)).toBeDefined();
  });

  it('two numbers import side by side; a revoked link shows Link again for that number only', async () => {
    const t = harness();
    await t.source.module.connect({});
    t.env.WACLI_STUB_ACCOUNT = 'work';
    await t.source.module.connect({});
    delete t.env.WACLI_STUB_ACCOUNT;
    await t.idle();
    const [work, personal] = whatsappAccounts(t.db);
    expect(work?.account_key).toBe('whatsapp:+14155552698');
    t.env.WACLI_STUB_SCENARIO = 'logged-out';
    const result = await t.source.module.runScheduled!(
      personal!.id,
      getSourceConnection(t.db, personal!.id).generation,
      `whatsapp:${personal!.id}`,
    );
    expect(result).toMatchObject({ state: 'blocked', reason: 'reconnect-required', errorCode: 'whatsapp-link-lost' });
    delete t.env.WACLI_STUB_SCENARIO;
    expect(t.rows()).toEqual([
      ['whatsapp:+14155552698', 'connected', null],
      ['whatsapp:+14155552699', 'link-lost', WHATSAPP_LINK_LOST],
    ]);
    // A revoked account runs no further checks; the other still does.
    expect(
      await t.source.module.runScheduled!(personal!.id, getSourceConnection(t.db, personal!.id).generation, 'k'),
    ).toMatchObject({ state: 'blocked' });
    expect(
      await t.source.module.runScheduled!(work!.id, getSourceConnection(t.db, work!.id).generation, 'k2'),
    ).toMatchObject({ state: 'completed' });
    // Messages stay browsable: nothing was deleted.
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_messages WHERE account_id=?', personal!.id)).toBeGreaterThan(
      1200,
    );
    await t.idle();
  });

  it('Link again with the right phone reconnects through a new store; boot resumes only enabled, linked accounts', async () => {
    const t = harness();
    await t.source.module.connect({});
    await t.idle();
    const [account] = whatsappAccounts(t.db);
    const before = whatsappStoreFor(t.db, account!.id)!;
    t.env.WACLI_STUB_SCENARIO = 'logged-out';
    await t.source.module.runScheduled!(account!.id, getSourceConnection(t.db, account!.id).generation, 'k');
    delete t.env.WACLI_STUB_SCENARIO;
    const records = count(t.db, 'SELECT count(*) n FROM whatsapp_messages');
    await t.source.module.connect({ accountKey: account!.account_key });
    await t.idle();
    const after = whatsappStoreFor(t.db, account!.id)!;
    expect(after).toMatchObject({ link_state: 'linked' });
    expect(after.store_id).not.toBe(before.store_id);
    expect(readdirSync(t.storesRoot).filter((name) => !name.endsWith('.brief-retiring'))).toEqual([after.store_id]);
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_messages')).toBeGreaterThanOrEqual(records);
    expect(
      count(
        t.db,
        'SELECT count(*) n FROM (SELECT chat_jid,message_id FROM whatsapp_messages GROUP BY 1,2 HAVING count(*)>1)',
      ),
    ).toBe(0);
    t.backfill.mockClear();
    setSourceEnabled(t.db, account!.id, false);
    await t.source.module.resume?.([]);
    expect(t.backfill).not.toHaveBeenCalled();
  });

  // Value: protects=after Link again the row says importing while WhatsApp's first sync still runs, and nothing else
  // claims the store the pairing helper holds; fails_when=the row keeps "Link again" until the sync ends, a scheduled
  // check queues behind the helper, or a Disconnect waits for the whole first sync.
  it('Link again shows the account importing during the first sync; checks defer and Disconnect stops it', async () => {
    const t = harness();
    await t.source.module.connect({});
    await t.idle();
    const [account] = whatsappAccounts(t.db);
    t.env.WACLI_STUB_SCENARIO = 'logged-out';
    await t.source.module.runScheduled!(account!.id, getSourceConnection(t.db, account!.id).generation, 'k');
    delete t.env.WACLI_STUB_SCENARIO;
    expect(t.rows()).toEqual([['whatsapp:+14155552699', 'link-lost', WHATSAPP_LINK_LOST]]);
    t.env.WACLI_STUB_BOOTSTRAP_MS = '5000';
    t.statusChanged.mockClear();
    t.events.splice(0);
    const relink = t.source.module.connect({ accountKey: account!.account_key });
    for (let i = 0; i < 300 && !t.events.some((e) => e.state === 'linked'); i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(t.rows()).toEqual([['whatsapp:+14155552699', 'importing', null]]);
    expect(t.statusChanged).toHaveBeenCalled();
    const check = await t.source.module.runScheduled!(
      account!.id,
      getSourceConnection(t.db, account!.id).generation,
      'during-sync',
    );
    expect(check).toMatchObject({ state: 'deferred' });
    const started = Date.now();
    await t.source.module.retention.quiesce(account!.id);
    expect(Date.now() - started).toBeLessThan(3000);
    delete t.env.WACLI_STUB_BOOTSTRAP_MS;
    expect((await relink).status).toBe('connected');
    await t.idle();
  });

  it('Disconnect releases the device and deletes the whole store in either mode; offline unlink is reported', async () => {
    const t = harness();
    await t.source.module.connect({});
    await t.idle();
    const [account] = whatsappAccounts(t.db);
    const store = whatsappStoreFor(t.db, account!.id)!;
    const dir = join(t.storesRoot, store.store_id);
    expect(existsSync(join(dir, 'session.db'))).toBe(true);
    setSourceEnabled(t.db, account!.id, false);
    t.env.WACLI_STUB_SCENARIO = 'offline';
    await t.source.module.retention.release('keep', false, {
      accountIds: [account!.id],
      allAccounts: false,
      accountKeys: [account!.account_key],
    });
    expect(existsSync(dir)).toBe(false);
    expect(whatsappStoreFor(t.db, account!.id)).toBeUndefined();
    expect(count(t.db, 'SELECT count(*) n FROM whatsapp_messages')).toBeGreaterThan(1200);
    expect(t.rows()).toEqual([['whatsapp:+14155552699', 'disconnected-retained', WHATSAPP_UNLINK_UNCONFIRMED]]);
  });

  it('refuses a second pairing while one runs, and boot removes stores a crash left pairing', async () => {
    const t = harness();
    t.env.WACLI_STUB_SCENARIO = 'pair-timeout';
    const first = t.source.module.connect({});
    await new Promise((r) => setTimeout(r, 30));
    const second = await t.source.module.connect({});
    expect(second.error).toMatch(/Another WhatsApp account is being linked/);
    t.source.module.cancel?.();
    expect((await first).status).toBe('not-connected');
    const orphan = createPairingStore(t.db, NOW);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(t.storesRoot, orphan.store_id), { recursive: true });
    delete t.env.WACLI_STUB_SCENARIO;
    await t.source.module.afterReplay?.();
    expect(unboundWhatsappStores(t.db)).toEqual([]);
    expect(readdirSync(t.storesRoot).filter((name) => !name.endsWith('.brief-retiring'))).toEqual([]);
  });
});

// add-emoji-reactions-and-picker 6.6: the WhatsApp reaction writer is registered while the source runs, launch
// recovery settles a request never claimed, and a completed check settles the account's not-confirmed requests.
describe('WhatsApp reactions in main', () => {
  it('registers the writer, recovers at launch and settles not-confirmed requests after a completed check', async () => {
    const registry = createReactionWriterRegistry({ announce: () => undefined });
    const reactWork = vi.fn(async () => ({ outcome: 'unchanged' as const, ingested: false }));
    const t = harness({ reactionWriters: registry, reactWork });
    expect(registry.writer('whatsapp')).not.toBeNull();
    await t.source.module.connect({});
    await t.idle();
    const account = whatsappAccounts(t.db)[0]!;
    const recordId = (
      t.db.prepare("SELECT record_id FROM whatsapp_messages WHERE message_id='ana-1'").get() as { record_id: string }
    ).record_id;
    const accept = (id: string, emoji: string, createdAt: number) =>
      acceptReactionRequest(t.db, {
        id,
        source: 'whatsapp',
        account_id: account.id,
        generation: getSourceConnection(t.db, account.id).generation,
        record_id: recordId,
        emoji,
        action: 'add',
        authorization_id: `auth-${id}`,
        request_digest: 'd',
        created_at: createdAt,
      });
    accept('before-launch', '👍', 1);
    await t.source.module.afterReplay?.();
    for (let i = 0; i < 50 && reactionRequest(t.db, 'before-launch')?.state === 'accepted'; i++)
      await new Promise((r) => setTimeout(r, 10));
    // Never claimed, so never sent: it settles at once, with no helper work.
    expect(reactionRequest(t.db, 'before-launch')).toMatchObject({ state: 'failed', reason: 'not-dispatched' });
    expect(reactWork).not.toHaveBeenCalled();

    accept('not-confirmed', '😂', Date.now());
    t.db.prepare("UPDATE message_reaction_requests SET state='unconfirmed' WHERE id='not-confirmed'").run();
    expect(
      await t.source.module.runScheduled!(account.id, getSourceConnection(t.db, account.id).generation, 'k'),
    ).toMatchObject({ state: 'completed' });
    await t.source.reactions.quiesce();
    expect(reactWork).toHaveBeenCalledTimes(1);
    expect(reactWork).toHaveBeenCalledWith(
      { action: 'settle', requestId: 'not-confirmed' },
      expect.objectContaining({ accountId: account.id, region: expect.any(String) }),
      expect.any(AbortSignal),
    );
    await t.source.module.stop?.();
    expect(registry.writer('whatsapp')).toBeNull();
  });
});
