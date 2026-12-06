/**
 * WhatsApp through real process death (add-whatsapp-source task 5.4): SIGKILL
 * around page commits and download publication, under node and inside a real
 * Electron utilityProcess owned by UtilityClient, then a rerun; and a disable
 * or delete from a second connection racing a running import.
 */
import { it, expect, beforeAll, afterAll } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../db';
import { activateWhatsapp, createPairingStore } from '../db/whatsapp/whatsappAccounts';
import { beginSourceDisconnect, removeSourceRecords } from '../db/source/sourceRetention';
import { getSourceConnection, setSourceEnabled } from '../db/source/sourceAccounts';
import { WacliClient } from '../connectors/whatsapp/wacli-client';
import { fakeWacli } from '../connectors/whatsapp/test-fixtures';
import { runWhatsappSpec, type WhatsappSourceSpec } from './whatsappSourceDriver';

const NOW = Date.UTC(2026, 8, 20);
const TOTAL = 1211;
let bundleDir: string;
beforeAll(async () => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, 'whatsapp-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/whatsappCrashChild.ts'),
      parent: resolve('src/main/testing/gmailCrashElectron.ts'),
    },
    outdir: bundleDir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    loader: { '.mjs': 'js' },
  });
});
afterAll(() => rmSync(bundleDir, { recursive: true, force: true }));

async function profile(): Promise<{ dir: string; db: Db; spec: WhatsappSourceSpec }> {
  const dir = mkdtempSync(join(tmpdir(), 'whatsapp-crash-'));
  const db = open(join(dir, 'db'));
  const store = createPairingStore(db, NOW);
  const storeDir = join(dir, 'stores', store.store_id);
  await new WacliClient({
    binaryPath: 'x',
    storeDir,
    spawnFn: fakeWacli({ WACLI_STUB_NOW: String(NOW), WACLI_STUB_QR_MS: '1' }).spawnFn,
  }).pair({});
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: 0,
    now: NOW,
  });
  return {
    dir,
    db,
    spec: {
      kind: 'whatsapp',
      sourceAccount: account,
      binaryPath: 'x',
      storeDir,
      storeEpoch: store.store_epoch,
      ownJid: '14155552699@s.whatsapp.net',
      backfillDays: 365,
      step: 'messages',
    },
  };
}
const opts = (dir: string, signal = new AbortController().signal) => ({
  region: 'US',
  signal,
  now: () => NOW,
  pageSize: 5,
  filesRoot: join(dir, 'files'),
  spawnFn: fakeWacli({ WACLI_STUB_NOW: String(NOW) }).spawnFn,
});
async function rerun(db: Db, dir: string, spec: WhatsappSourceSpec): Promise<void> {
  await runWhatsappSpec(db, { ...spec, sync: false }, opts(dir));
  await runWhatsappSpec(db, { ...spec, step: 'files' }, opts(dir));
}
const n = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
async function runChild(
  runtime: 'node' | 'utility',
  dir: string,
  spec: WhatsappSourceSpec,
  barrier: string,
): Promise<void> {
  const args = [dir, JSON.stringify(spec), barrier];
  const child =
    runtime === 'node'
      ? spawn(process.execPath, ['--import', 'tsx', resolve('src/main/testing/whatsappCrashChild.ts'), ...args], {
          stdio: ['ignore', 'ignore', 'pipe'],
        })
      : spawn(
          electronPath as unknown as string,
          [
            join(bundleDir, 'parent.mjs'),
            ...args,
            join(bundleDir, 'child.mjs'),
            `--user-data-dir=${join(dir, 'electron')}`,
          ],
          { stdio: ['ignore', 'ignore', 'pipe'] },
        );
  let errors = '';
  child.stderr.on('data', (data) => {
    errors += String(data);
  });
  const closed = new Promise<void>((r) => child.on('close', () => r()));
  const deadline = Date.now() + 25_000;
  while (!existsSync(join(dir, 'barrier')) && Date.now() < deadline && child.exitCode === null)
    await new Promise((r) => setTimeout(r, 20));
  if (!existsSync(join(dir, 'barrier'))) {
    if (child.exitCode === null) child.kill('SIGKILL');
    await closed;
    throw new Error(`no barrier: ${errors}`);
  }
  if (runtime === 'node') child.kill('SIGKILL');
  await closed;
  if (runtime === 'utility') expect(existsSync(join(dir, 'worker-exited')), errors).toBe(true);
}

for (const runtime of ['node', 'utility'] as const)
  for (const barrier of ['before-commit', 'after-commit', 'after-write', 'after-rename'])
    it(`recovers after SIGKILL at ${barrier} (${runtime})`, async () => {
      const { dir, db, spec } = await profile();
      try {
        await runChild(runtime, dir, spec, barrier);
        const committed = n(db, 'SELECT count(*) n FROM whatsapp_messages');
        if (barrier === 'before-commit') expect(committed).toBe(0);
        else if (barrier === 'after-commit') expect(committed).toBeGreaterThan(0);
        else expect(committed).toBe(TOTAL);
        // A killed download is never reported downloaded.
        expect(n(db, "SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='downloaded'")).toBe(0);
        await rerun(db, dir, spec);
        expect(n(db, 'SELECT count(*) n FROM whatsapp_messages')).toBe(TOTAL);
        expect(n(db, 'SELECT count(*) n FROM source_records WHERE revision<>1')).toBe(0);
        expect(n(db, "SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='downloaded'")).toBe(2);
        expect(n(db, 'SELECT count(*) n FROM whatsapp_file_cleanup')).toBe(0);
        // Only the two published files remain: orphaned temps, staging folders and unacknowledged renames were reclaimed.
        expect(readdirSync(join(dir, 'files', spec.sourceAccount.id))).toHaveLength(2);
        const ops = db
          .prepare(
            'SELECT operation_id op,count(*) c,min(sequence) lo,max(sequence) hi,count(DISTINCT sequence) d FROM source_batch_receipts GROUP BY operation_id',
          )
          .all() as Array<{ c: number; lo: number; hi: number; d: number }>;
        for (const o of ops) expect(o).toMatchObject({ lo: 0, hi: o.c - 1, d: o.c });
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);

it('a disable from a second connection fences the running import; a reconnect finishes cleanly', async () => {
  const { dir, db, spec } = await profile();
  const other = open(join(dir, 'db'));
  try {
    let pages = 0,
      fencedAt = -1;
    await expect(
      runWhatsappSpec(
        db,
        { ...spec, sync: false },
        {
          ...opts(dir),
          afterAccept: async (e) => {
            if (e.type === 'batch' && e.mutations.length && ++pages === 2) {
              setSourceEnabled(other, spec.sourceAccount.id, false);
              fencedAt = n(db, 'SELECT count(*) n FROM whatsapp_messages');
            }
          },
        },
      ),
    ).rejects.toThrow(/disabled-account|stale/);
    expect(n(db, 'SELECT count(*) n FROM whatsapp_messages')).toBe(fencedAt);
    const store = db.prepare('SELECT store_id FROM whatsapp_stores').get() as { store_id: string };
    const again = activateWhatsapp(db, {
      e164: '+14155552699',
      storeId: store.store_id,
      ownJid: spec.ownJid,
      lowerBound: 0,
      now: NOW,
    });
    expect(again.generation).toBeGreaterThan(spec.sourceAccount.generation);
    await runWhatsappSpec(db, { ...spec, sourceAccount: again, sync: false }, opts(dir));
    expect(n(db, 'SELECT count(*) n FROM whatsapp_messages')).toBe(TOTAL);
    expect(n(db, 'SELECT count(*) n FROM source_records WHERE revision<>1')).toBe(0);
  } finally {
    other.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

it('a delete from a second connection mid-import removes everything and nothing is resurrected', async () => {
  const { dir, db, spec } = await profile();
  const other = open(join(dir, 'db'));
  try {
    let pages = 0;
    await expect(
      runWhatsappSpec(
        db,
        { ...spec, sync: false },
        {
          ...opts(dir),
          afterAccept: async (e) => {
            if (e.type === 'batch' && e.mutations.length && ++pages === 2) {
              beginSourceDisconnect(other, 'whatsapp', 'delete');
              removeSourceRecords(other, 'whatsapp', spec.sourceAccount.id);
            }
          },
        },
      ),
    ).rejects.toThrow();
    expect(n(db, 'SELECT count(*) n FROM whatsapp_messages')).toBe(0);
    expect(n(db, "SELECT count(*) n FROM source_records WHERE state='live'")).toBe(0);
    expect(getSourceConnection(db, spec.sourceAccount.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
  } finally {
    other.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
