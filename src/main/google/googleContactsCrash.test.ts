import { beforeAll, afterAll, expect, it } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawnOwned as spawn } from '../../shared/node/ownedProcess';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../../db/index';
import { activateGoogleContacts } from '../../db/google/googleContactsAccounts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { runGoogleContactsSource } from '../googleContactsSourceDriver';

let bundleDir: string;
beforeAll(async () => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, 'google-contacts-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/googleContactsCrashChild.ts'),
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

const client = {
  readContactGroupsPage: async () => ({ contactGroups: [], nextPageToken: null }),
  listConnections: async ({ pageToken }: { pageToken?: string }) => {
    const index = Number(pageToken ?? 0);
    return {
      connections: Array.from({ length: 2 }, (_, i) => ({
        resourceName: `people/${index * 2 + i}`,
        names: [{ displayName: `Card ${index * 2 + i}` }],
        metadata: { sources: [{ type: 'CONTACT' }] },
      })),
      nextPageToken: index < 1 ? String(index + 1) : null,
      nextSyncToken: index === 1 ? 'sync' : null,
    };
  },
};
function start(runtime: 'node' | 'utility', dir: string, args: string[]) {
  return runtime === 'node'
    ? spawn(process.execPath, ['--import', 'tsx', resolve('src/main/testing/googleContactsCrashChild.ts'), ...args], {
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
}
async function waitFor(path: string, child: { exitCode: number | null }): Promise<boolean> {
  const deadline = Date.now() + (process.platform === 'win32' ? 20_000 : 10_000);
  while (!existsSync(path) && Date.now() < deadline && child.exitCode === null)
    await new Promise((resolve) => setTimeout(resolve, 20));
  return existsSync(path);
}
for (const runtime of ['node', 'utility'] as const)
  for (const barrier of ['before-commit', 'after-commit'] as const)
    it(
      `recovers after SIGKILL at ${barrier} (${runtime})`,
      async () => {
        const dir = mkdtempSync(join(tmpdir(), 'gcontacts-crash-'));
        const db = open(join(dir, 'db'));
        const account = activateGoogleContacts(db, 'crash@example.com');
        const child = start(runtime, dir, [dir, JSON.stringify(account), barrier]);
        let errors = '';
        child.stderr!.on('data', (data) => {
          errors += String(data);
        });
        const closed = new Promise<void>((resolve) => child.on('close', () => resolve()));
        try {
          expect(await waitFor(join(dir, 'barrier'), child), errors).toBe(true);
          if (runtime === 'node') child.kill('SIGKILL');
          await closed;
          if (runtime === 'utility') expect(existsSync(join(dir, 'worker-exited')), errors).toBe(true);
          expect(db.prepare('SELECT count(*) n FROM google_contacts_cards').get()).toEqual({
            n: barrier === 'before-commit' ? 0 : 2,
          });
          await runGoogleContactsSource(db, client, account, {
            phoneRegion: 'US',
            signal: new AbortController().signal,
          });
          expect(db.prepare('SELECT count(*) n FROM google_contacts_cards').get()).toEqual({ n: 4 });
          expect(db.prepare('SELECT max(revision) r FROM source_records WHERE account_id=?').get(account.id)).toEqual({
            r: 1,
          });
        } finally {
          if (child.exitCode === null) child.kill('SIGKILL');
          await closed;
          db.close();
          rmSync(dir, { recursive: true, force: true });
        }
      },
      process.platform === 'win32' ? 50_000 : 20_000,
    );

it(
  'rejects stale page writes after another connection disables the account',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gcontacts-race-'));
    const db = open(join(dir, 'db'));
    const account = activateGoogleContacts(db, 'race@example.com');
    const child = start('node', dir, [dir, JSON.stringify(account), 'disable-race']);
    let errors = '';
    child.stderr!.on('data', (data) => {
      errors += String(data);
    });
    const closed = new Promise<void>((resolve) => child.on('close', () => resolve()));
    try {
      expect(await waitFor(join(dir, 'barrier'), child), errors).toBe(true);
      const records = db.prepare('SELECT * FROM google_contacts_cards ORDER BY record_id').all();
      setSourceEnabled(db, account.id, false);
      writeFileSync(join(dir, 'go'), 'yes');
      expect(await waitFor(join(dir, 'result'), child), errors).toBe(true);
      await closed;
      expect(readFileSync(join(dir, 'result'), 'utf8')).not.toBe('completed');
      expect(db.prepare('SELECT * FROM google_contacts_cards ORDER BY record_id').all()).toEqual(records);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await closed;
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  process.platform === 'win32' ? 50_000 : 20_000,
);
