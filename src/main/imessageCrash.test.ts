import { it, expect, beforeAll, afterAll } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readdirSync, mkdirSync, cpSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../db';
import { activateImessage, IMESSAGE_FIXTURE_STORE, type ImessageSourceAccount } from '../db/imessage/imessageAccounts';
import { beginSourceDisconnect, removeSourceRecords } from '../db/source/sourceRetention';
import { getSourceConnection, setSourceEnabled } from '../db/source/sourceAccounts';
import { ImsgClient } from '../connectors/imessage/imsg-client';
import { createImessageFixture, DEFAULT_ATTACHMENTS_ROOT } from '../connectors/imessage/test-fixtures';
import { runImessageSource } from './imessageSourceDriver';

const NOW = Date.parse('2026-09-19T12:00:00.000Z');
const TOTAL = 42;
let bundleDir: string;
beforeAll(async () => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, 'imessage-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/imessageCrashChild.ts'),
      parent: resolve('src/main/testing/gmailCrashElectron.ts'),
    },
    outdir: bundleDir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  });
});
afterAll(() => rmSync(bundleDir, { recursive: true, force: true }));

function profile(): { dir: string; db: Db; account: ImessageSourceAccount } {
  const dir = mkdtempSync(join(tmpdir(), 'imessage-crash-'));
  cpSync(DEFAULT_ATTACHMENTS_ROOT, join(dir, 'Attachments'), { recursive: true });
  const db = open(join(dir, 'db'));
  return { dir, db, account: activateImessage(db, IMESSAGE_FIXTURE_STORE, 0) };
}
function rerun(db: Db, dir: string, account: ImessageSourceAccount) {
  const fixture = createImessageFixture({ now: NOW, attachmentsRoot: join(dir, 'Attachments') });
  const client = new ImsgClient({
    binaryPath: '/unused',
    capabilities: ['read'] as const,
    spawnFn: fixture.spawnFn,
    respawn: false,
    stderr: () => {},
  });
  return runImessageSource(db, client, account, {
    region: 'US',
    signal: new AbortController().signal,
    now: () => NOW,
    pageSize: 5,
    filesRoot: join(dir, 'files'),
    attachmentsRoot: join(dir, 'Attachments'),
  });
}
const n = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
async function runChild(
  runtime: 'node' | 'utility',
  dir: string,
  account: ImessageSourceAccount,
  barrier: string,
): Promise<string> {
  const args = [dir, JSON.stringify(account), barrier];
  const child =
    runtime === 'node'
      ? spawn(process.execPath, ['--import', 'tsx', resolve('src/main/testing/imessageCrashChild.ts'), ...args], {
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
  const deadline = Date.now() + 20_000;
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
  return errors;
}

for (const runtime of ['node', 'utility'] as const)
  for (const barrier of ['before-commit', 'after-commit', 'after-write', 'after-rename'])
    it(`recovers after SIGKILL at ${barrier} (${runtime})`, async () => {
      const { dir, db, account } = profile();
      try {
        await runChild(runtime, dir, account, barrier);
        const committed = n(db, 'SELECT count(*) n FROM imessage_messages');
        if (barrier === 'before-commit') expect(committed).toBe(0);
        else if (barrier === 'after-commit') expect(committed).toBeGreaterThan(0);
        else expect(committed).toBe(TOTAL);
        // A killed copy is never reported copied.
        expect(n(db, "SELECT count(*) n FROM imessage_attachment_copies WHERE state='copied'")).toBe(0);
        await rerun(db, dir, account);
        expect(n(db, 'SELECT count(*) n FROM imessage_messages')).toBe(TOTAL);
        expect(n(db, 'SELECT count(*) n FROM source_records WHERE revision<>1')).toBe(0);
        expect(n(db, "SELECT count(*) n FROM imessage_attachment_copies WHERE state='copied'")).toBe(2);
        expect(n(db, 'SELECT count(*) n FROM imessage_file_cleanup')).toBe(0);
        // Only the two published copies remain: orphaned temps and renamed-but-unacknowledged files were reclaimed.
        expect(readdirSync(join(dir, 'files', account.id))).toHaveLength(2);
        // Each operation's receipts run 0..n with no gap or duplicate.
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
    }, 30_000);

it('a disable from a second connection fences the running import: nothing lands after it, and a reconnect finishes cleanly', async () => {
  const { dir, db, account } = profile();
  const other = open(join(dir, 'db'));
  try {
    const fixture = createImessageFixture({ now: NOW, attachmentsRoot: join(dir, 'Attachments') });
    const client = new ImsgClient({
      binaryPath: '/unused',
      capabilities: ['read'] as const,
      spawnFn: fixture.spawnFn,
      respawn: false,
      stderr: () => {},
    });
    let pages = 0,
      fencedAt = -1;
    await expect(
      runImessageSource(db, client, account, {
        region: 'US',
        signal: new AbortController().signal,
        now: () => NOW,
        pageSize: 5,
        afterAccept: async (e) => {
          if (e.type === 'batch' && e.mutations.length && ++pages === 2) {
            setSourceEnabled(other, account.id, false);
            fencedAt = n(db, 'SELECT count(*) n FROM imessage_messages');
          }
        },
      }),
    ).rejects.toThrow(/disabled-account|stale/);
    expect(n(db, 'SELECT count(*) n FROM imessage_messages')).toBe(fencedAt);
    const again = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
    expect(again.generation).toBeGreaterThan(account.generation);
    await runImessageSource(db, client, again, {
      region: 'US',
      signal: new AbortController().signal,
      now: () => NOW,
      pageSize: 5,
    });
    expect(n(db, 'SELECT count(*) n FROM imessage_messages')).toBe(TOTAL);
    expect(n(db, 'SELECT count(*) n FROM source_records WHERE revision<>1')).toBe(0);
  } finally {
    other.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('a delete from a second connection mid-import removes everything and nothing is resurrected', async () => {
  const { dir, db, account } = profile();
  const other = open(join(dir, 'db'));
  try {
    const fixture = createImessageFixture({ now: NOW, attachmentsRoot: join(dir, 'Attachments') });
    const client = new ImsgClient({
      binaryPath: '/unused',
      capabilities: ['read'] as const,
      spawnFn: fixture.spawnFn,
      respawn: false,
      stderr: () => {},
    });
    let pages = 0;
    await expect(
      runImessageSource(db, client, account, {
        region: 'US',
        signal: new AbortController().signal,
        now: () => NOW,
        pageSize: 5,
        afterAccept: async (e) => {
          if (e.type === 'batch' && e.mutations.length && ++pages === 2) {
            beginSourceDisconnect(other, 'imessage', 'delete');
            removeSourceRecords(other, 'imessage', account.id);
          }
        },
      }),
    ).rejects.toThrow();
    expect(n(db, 'SELECT count(*) n FROM imessage_messages')).toBe(0);
    expect(n(db, "SELECT count(*) n FROM source_records WHERE state='live'")).toBe(0);
    expect(getSourceConnection(db, account.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
  } finally {
    other.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const barrier of ['benchmark-import', 'benchmark-copy'])
  it(`measures ${barrier} in the actual utility worker`, async () => {
    const { dir, db, account } = profile();
    try {
      await runChild('utility', dir, account, barrier);
      const metrics = JSON.parse(readFileSync(join(dir, 'metrics.json'), 'utf8')) as {
        elapsedMs: number;
        workerPeakRssKiB: number;
        messages: number;
      };
      if (barrier === 'benchmark-copy')
        expect(n(db, "SELECT max(byte_count) n FROM imessage_attachment_copies WHERE state='copied'")).toBe(
          512 * 1024 * 1024,
        );
      else expect(n(db, 'SELECT count(*) n FROM imessage_messages')).toBe(TOTAL + 5000);
      console.log(JSON.stringify({ [barrier]: metrics }));
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
