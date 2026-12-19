/**
 * Obsidian in main (add-obsidian-source tasks 6.1, 6.3–6.5): Connect by the
 * folder picker, vault access states, the per-vault context and keep/delete
 * Disconnect. The context is wired as src/main/index.ts wires it; the worker
 * is the real driver run in process against real temporary vaults.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db/index';
import { accountKinds, setAccountKind } from '../../../db/accountMode';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { obsidianVault, obsidianVaults } from '../../../db/obsidian/obsidian';
import { removeSourceRecords } from '../../../db/source/sourceRetention';
import { readRetrievalSource } from '../../../db/source/sourceRetrieval';
import { getSourceRecord } from '../../../db/source/sourceRecords';
import { indexAll } from '../../../db/rag/testing';
import type { ConnectorState } from '../../../shared/web/types';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from '../../connectorStatusNotifier';
import type { BackfillSpec } from '../../workers/backfill-protocol';
import { runObsidianRelabel, runObsidianSource } from '../../obsidianSourceDriver';
import { disconnectSource } from '../../sourceRetention';
import { retentionPortsFor } from '../registry';
import { RunSlots } from '../runSlots';
import type { SourceContext } from '../context';
import type { SourceModule } from '../module';
import { createObsidianSource, OBSIDIAN_MESSAGES, OBSIDIAN_PRIVACY_URL } from './module';

const canonicalPath = process.platform === 'win32' ? realpathSync.native : realpathSync;
const roots: string[] = [];
let db: Db | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function vaultAt(root: string, name: string, notes: Record<string, string> = {}): string {
  const path = join(root, name);
  mkdirSync(join(path, '.obsidian'), { recursive: true });
  writeFileSync(join(path, '.obsidian', 'app.json'), '{}');
  for (const [rel, text] of Object.entries(notes)) {
    mkdirSync(join(path, rel, '..'), { recursive: true });
    writeFileSync(join(path, rel), text);
  }
  return path;
}

function harness() {
  const root = canonicalPath(mkdtempSync(join(tmpdir(), 'brief-obsidian-module-')));
  roots.push(root);
  db = open(join(root, 'brief.db'));
  const database = db;
  const picked: { path: string | null } = { path: null };
  const connectorStatus = new Map<string, ConnectorState>();
  const backfill = vi.fn(async (spec: BackfillSpec, signal?: AbortSignal) => {
    if (spec.kind !== 'obsidian') throw new Error('unexpected spec');
    const o = { accountId: spec.sourceAccount.id, signal: signal ?? new AbortController().signal };
    return spec.step === 'relabel' ? runObsidianRelabel(database, o) : runObsidianSource(database, o);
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
    statusChanged: vi.fn(),
  };
  const source = createObsidianSource(ctx, { pickFolder: async () => picked.path });
  const settled = async () => {
    for (const key of runs.keys('obsidian:')) await runs.running(key);
  };
  const rows = () =>
    (source.module.statusExtras?.()?.accounts ?? []).map((r) => ({
      label: r.label,
      state: r.state,
      context: r.context,
      message: r.message ?? null,
      settingsUrl: r.settingsUrl ?? null,
    }));
  return { root, db: database, picked, source, backfill, settled, rows, ctx };
}

describe('6.1 Connect', () => {
  it('connects a vault named after its folder, returns before the import, and imports in the background', async () => {
    const h = harness();
    h.picked.path = vaultAt(h.root, 'Work Notes', { 'a.md': 'alpha' });
    const state = await h.source.module.connect({});
    expect(state.status).toBe('connected');
    expect(h.backfill).toHaveBeenCalledTimes(1);
    await h.settled();
    expect(h.rows()).toEqual([
      { label: 'Work Notes', state: 'connected', context: 'ambiguous', message: null, settingsUrl: null },
    ]);
    const vault = obsidianVaults(h.db)[0]!;
    const st = statSync(h.picked.path, { bigint: true });
    expect(vault).toMatchObject({
      path: canonicalPath(h.picked.path),
      device: String(st.dev),
      inode: String(st.ino),
      name: 'Work Notes',
    });
    expect(h.db.prepare('SELECT account_key FROM source_accounts WHERE id=?').pluck().get(vault.account_id)).toBe(
      `obsidian:${canonicalPath(h.picked.path)}`,
    );
  });
  it('refuses a folder that is not a vault, and changes nothing when the picker is dismissed', async () => {
    const h = harness();
    h.picked.path = join(h.root, 'plain');
    mkdirSync(h.picked.path);
    expect((await h.source.module.connect({})).error).toBe(OBSIDIAN_MESSAGES.notAVault);
    h.picked.path = null;
    await h.source.module.connect({});
    expect(obsidianVaults(h.db)).toEqual([]);
    expect(h.db.prepare("SELECT count(*) FROM source_accounts WHERE source='obsidian'").pluck().get()).toBe(0);
  });
  it('refuses a folder inside or containing a connected vault, naming it', async () => {
    const h = harness();
    const outer = vaultAt(h.root, 'Outer');
    h.picked.path = outer;
    await h.source.module.connect({});
    await h.settled();
    h.picked.path = vaultAt(outer, 'Nested');
    expect((await h.source.module.connect({})).error).toBe(OBSIDIAN_MESSAGES.overlap('Outer'));
    h.picked.path = vaultAt(join(h.root, 'Parent'), 'Child');
    await h.source.module.connect({});
    await h.settled();
    mkdirSync(join(h.root, 'Parent', '.obsidian'));
    h.picked.path = join(h.root, 'Parent');
    expect((await h.source.module.connect({})).error).toBe(OBSIDIAN_MESSAGES.overlap('Child'));
    expect(
      obsidianVaults(h.db)
        .map((v) => v.name)
        .sort(),
    ).toEqual(['Child', 'Outer']);
  });
  it('reconnects an already connected vault instead of adding a second account', async () => {
    const h = harness();
    h.picked.path = vaultAt(h.root, 'V');
    await h.source.module.connect({});
    await h.settled();
    await h.source.module.connect({});
    await h.settled();
    expect(obsidianVaults(h.db)).toHaveLength(1);
  });
  it('takes no path from the renderer: Connect options carry none', () => {
    // The IPC declaration refuses unknown keys; the module reads the path from the picker only.
    expect(
      Object.keys({ backfillDays: 1, accountKey: 'k', context: 'work' } satisfies Parameters<
        SourceModule['connect']
      >[0]),
    ).not.toContain('path');
  });
});

describe('6.3 access states', () => {
  it('returns a verified vault read outcome from a scheduled check', async () => {
    const h = harness();
    h.picked.path = vaultAt(h.root, 'V', { 'a.md': 'alpha' });
    await h.source.module.connect({});
    await h.settled();
    const accountId = obsidianVaults(h.db)[0]!.account_id;
    const generation = getSourceConnection(h.db, accountId).generation;
    const outcome = { accountId, generation, state: 'completed' as const, recoveryOperation: 'obsidian.vaultRead' };
    h.backfill.mockResolvedValueOnce({
      batchesProcessed: 1,
      contactsSeen: 0,
      contentSeen: 0,
      durationMs: 1,
      accountOutcomes: [outcome],
    });
    expect(await h.source.module.runScheduled!(accountId, generation, 'proof')).toMatchObject({
      state: 'completed',
      accountOutcomes: [outcome],
    });
  });
  it('shows permission needed with the System Settings link and keeps the notes', async () => {
    const h = harness();
    h.picked.path = vaultAt(h.root, 'V', { 'a.md': 'alpha' });
    await h.source.module.connect({});
    await h.settled();
    const accountId = obsidianVaults(h.db)[0]!.account_id;
    h.db
      .prepare("UPDATE obsidian_account_state SET access_state='permission-needed' WHERE account_id=?")
      .run(accountId);
    expect(h.rows()[0]).toMatchObject({
      state: 'permission-denied',
      message: OBSIDIAN_MESSAGES.permission,
      settingsUrl: OBSIDIAN_PRIVACY_URL,
    });
    expect(h.db.prepare('SELECT count(*) FROM obsidian_notes WHERE removed_at IS NULL').pluck().get()).toBe(1);
  });
  it('a missing folder is unavailable, retried, and recovers on its own; a replaced one waits for Reimport', async () => {
    const h = harness();
    const path = vaultAt(h.root, 'V', { 'a.md': 'alpha' });
    h.picked.path = path;
    await h.source.module.connect({});
    await h.settled();
    const accountId = obsidianVaults(h.db)[0]!.account_id;
    const generation = getSourceConnection(h.db, accountId).generation;
    renameSync(path, `${path}-away`);
    expect(await h.source.module.runScheduled!(accountId, generation, `obsidian:${accountId}`)).toEqual({
      state: 'failed',
      errorCode: 'obsidian-vault-unavailable',
    });
    expect(h.rows()[0]).toMatchObject({ state: 'unavailable', message: OBSIDIAN_MESSAGES.unavailable });
    expect(h.db.prepare('SELECT count(*) FROM obsidian_notes WHERE removed_at IS NULL').pluck().get()).toBe(1);
    renameSync(`${path}-away`, path);
    expect(await h.source.module.runScheduled!(accountId, generation, `obsidian:${accountId}`)).toMatchObject({
      state: 'completed',
    });
    expect(h.rows()[0]!.state).toBe('connected');
    renameSync(path, `${path}-old`);
    vaultAt(h.root, 'V', { 'b.md': 'other' });
    expect(await h.source.module.runScheduled!(accountId, generation, `obsidian:${accountId}`)).toEqual({
      state: 'blocked',
      reason: 'reconnect-required',
      errorCode: 'obsidian-vault-replaced',
    });
    expect(h.rows()[0]).toMatchObject({ state: 'replaced', message: OBSIDIAN_MESSAGES.replaced });
    expect(h.db.prepare("SELECT count(*) FROM obsidian_notes WHERE path='b.md'").pluck().get()).toBe(0);
    // Reimport: Connect the same path again binds the new folder and reads it.
    await h.source.module.connect({});
    await h.settled();
    expect(h.rows()[0]!.state).toBe('connected');
    expect(obsidianVault(h.db, accountId)!.inode).toBe(String(statSync(path, { bigint: true }).ino));
    expect(
      h.db.prepare("SELECT count(*) FROM obsidian_notes WHERE path='b.md' AND removed_at IS NULL").pluck().get(),
    ).toBe(1);
  });
});

describe('6.4 per-vault context', () => {
  it.each([
    ['work', 'work'],
    ['personal', 'personal'],
    [undefined, 'ambiguous'],
  ] as const)('Connect as %s labels notes %s', async (choice, label) => {
    const h = harness();
    h.picked.path = vaultAt(h.root, 'V', { 'a.md': 'alpha' });
    await h.source.module.connect(choice ? { context: choice } : {});
    await h.settled();
    const record = h.db.prepare("SELECT r.* FROM source_records r WHERE r.kind='obsidian'").get() as Parameters<
      typeof readRetrievalSource
    >[1];
    expect(readRetrievalSource(h.db, record)!.context).toBe(label);
  });
  it('relabels every stored note, removed ones too, reading no vault file and keeping chunks', async () => {
    const h = harness();
    const path = vaultAt(h.root, 'V', { 'a.md': 'alpha words here', 'b.md': 'bravo words' });
    h.picked.path = path;
    await h.source.module.connect({});
    await h.settled();
    rmSync(join(path, 'b.md'));
    const accountId = obsidianVaults(h.db)[0]!.account_id;
    await h.source.module.runScheduled!(
      accountId,
      getSourceConnection(h.db, accountId).generation,
      `obsidian:${accountId}`,
    );
    await indexAll(h.db);
    const chunks = h.db.prepare('SELECT id,record_id,seq,text FROM rag_chunks ORDER BY id').all();
    // Hide the vault: a relabel that read it would fail.
    renameSync(path, `${path}-hidden`);
    setAccountKind(h.db, accountId, 'personal');
    await h.source.setContext(accountId, 'work');
    await h.settled();
    expect(accountKinds(h.db).find((row) => row.accountId === accountId)).toMatchObject({ kind: 'work', chosen: true });
    expect(h.db.prepare('SELECT DISTINCT context FROM obsidian_notes').pluck().all()).toEqual(['work']);
    expect(h.db.prepare('SELECT count(*) FROM obsidian_notes WHERE removed_at IS NOT NULL').pluck().get()).toBe(1);
    await indexAll(h.db);
    // The same chunks and vectors (text_hash skip); only the document's label moved.
    expect(h.db.prepare('SELECT id,record_id,seq,text FROM rag_chunks ORDER BY id').all()).toEqual(chunks);
    expect(h.db.prepare('SELECT DISTINCT context FROM rag_documents').pluck().all()).toEqual(['work']);
    const live = h.db
      .prepare('SELECT r.* FROM source_records r JOIN obsidian_notes n ON n.record_id=r.id WHERE n.removed_at IS NULL')
      .get() as Parameters<typeof readRetrievalSource>[1];
    expect(readRetrievalSource(h.db, getSourceRecord(h.db, live.id)!)!.context).toBe('work');
    expect(h.rows()[0]!.context).toBe('work');
  });
  it('relabels once a check that held the vault ends, notes it wrote included', async () => {
    const h = harness();
    const path = vaultAt(h.root, 'V', { 'a.md': 'alpha' });
    h.picked.path = path;
    await h.source.module.connect({});
    await h.settled();
    const accountId = obsidianVaults(h.db)[0]!.account_id;
    writeFileSync(join(path, 'c.md'), 'charlie');
    const check = h.source.checkNow(accountId);
    // The check holds the vault, so this relabel is refused.
    await h.source.setContext(accountId, 'work');
    await check;
    await h.settled();
    expect(h.db.prepare('SELECT count(*) FROM obsidian_notes').pluck().get()).toBe(2);
    expect(h.db.prepare('SELECT DISTINCT context FROM obsidian_notes').pluck().all()).toEqual(['work']);
  });
  it('starts no relabel after a check of a vault being disconnected', async () => {
    const h = harness();
    h.picked.path = vaultAt(h.root, 'V', { 'a.md': 'alpha' });
    await h.source.module.connect({});
    await h.settled();
    const accountId = obsidianVaults(h.db)[0]!.account_id;
    h.db.prepare("UPDATE obsidian_vaults SET context='work' WHERE account_id=?").run(accountId);
    h.db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(accountId);
    h.backfill.mockClear();
    await h.source.checkNow(accountId);
    await h.settled();
    expect(h.backfill.mock.calls.map(([spec]) => (spec.kind === 'obsidian' ? spec.step : null))).toEqual(['check']);
  });
});

describe('6.5 Disconnect', () => {
  const snapshot = (dir: string): Array<[string, number, number, string]> => {
    const out: Array<[string, number, number, string]> = [];
    const walk = (rel: string): void => {
      for (const name of readdirSync(join(dir, rel)).sort()) {
        const p = join(dir, rel, name),
          s = statSync(p);
        if (s.isDirectory()) {
          out.push([join(rel, name) + '/', 0, s.mtimeMs, '']);
          walk(join(rel, name));
        } else
          out.push([join(rel, name), s.size, s.mtimeMs, createHash('sha256').update(readFileSync(p)).digest('hex')]);
      }
    };
    walk('');
    return out;
  };
  it.each(['keep', 'delete'] as const)(
    '%s leaves every vault file with the same bytes, times and names',
    async (mode) => {
      const h = harness();
      const path = vaultAt(h.root, 'V', { 'a.md': '[[b]] #t', 'b.md': 'bravo', 'Sub/c.md': 'c', '_att/x.png': 'png' });
      h.picked.path = path;
      await h.source.module.connect({});
      await h.settled();
      const accountId = obsidianVaults(h.db)[0]!.account_id;
      const before = snapshot(path);
      const modules = { obsidian: h.source.module } as unknown as Record<string, SourceModule>;
      const ports = retentionPortsFor(modules as never, {
        quiesceScheduled: async () => undefined,
        deleteRecords: async (source, id) => {
          removeSourceRecords(h.db, source, id);
        },
      });
      const result = await disconnectSource(h.db, 'obsidian', mode, ports, accountId);
      expect(result.cleanup).toBe('complete');
      expect(snapshot(path)).toEqual(before);
      const count = (t: string) => h.db.prepare(`SELECT count(*) FROM ${t}`).pluck().get();
      if (mode === 'delete') {
        expect([
          count('obsidian_notes'),
          count('obsidian_note_links'),
          count('obsidian_note_tags'),
          count('obsidian_files'),
        ]).toEqual([0, 0, 0, 0]);
        expect(obsidianVault(h.db, accountId)).toBeDefined();
      } else {
        expect(count('obsidian_notes')).toBe(3);
        expect(h.rows()[0]!.state).toBe('disconnected-retained');
      }
    },
  );
});

describe('coverage: Cancel', () => {
  it("stops a vault's running check and leaves it enabled", async () => {
    const h = harness();
    h.picked.path = vaultAt(h.root, 'V', { 'a.md': 'a' });
    await h.source.module.connect({});
    await h.settled();
    const accountId = obsidianVaults(h.db)[0]!.account_id;
    const abort = new AbortController();
    h.ctx.runs.hold(`obsidian:${accountId}`, abort);
    h.source.module.cancel!(accountId);
    expect(abort.signal.aborted).toBe(true);
    expect(getSourceConnection(h.db, accountId).enabled).toBe(1);
  });
});

it.skipIf(process.platform !== 'win32')(
  'canonical native picker paths keep case and short-path aliases in one vault account',
  async () => {
    const h = harness();
    const vault = vaultAt(h.root, 'Vault Ω & Notes', { 'Note.md': 'native bytes' });
    h.picked.path = vault;
    await h.source.module.connect({});
    await h.settled();
    const first = obsidianVaults(h.db)[0]!;
    h.picked.path = vault.toLowerCase();
    await h.source.module.connect({});
    await h.settled();
    expect(obsidianVaults(h.db)).toHaveLength(1);
    expect(obsidianVaults(h.db)[0]!.account_id).toBe(first.account_id);
    h.picked.path = vaultAt(vault, 'Child').toLowerCase();
    expect((await h.source.module.connect({})).error).toBe(OBSIDIAN_MESSAGES.overlap('Vault Ω & Notes'));
    expect(obsidianVaults(h.db)).toHaveLength(1);
  },
);
