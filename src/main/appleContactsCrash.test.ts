import { beforeAll, afterAll, it, expect } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { open } from '../db';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import { createContactsFixture } from '../connectors/apple-contacts/test-fixtures';
import { APPLE_CONTACTS_FIXTURE_ACCOUNT, runAppleContactsSource } from './appleContactsSourceDriver';

let bundles: string;
beforeAll(async () => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  bundles = mkdtempSync(join(cache, 'apple-contacts-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/appleContactsCrashChild.ts'),
      parent: resolve('src/main/testing/gmailCrashElectron.ts'),
    },
    outdir: bundles,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  });
});
afterAll(() => rmSync(bundles, { recursive: true, force: true }));

for (const barrier of ['before-commit', 'after-commit'])
  it(`recovers Apple Contacts after actual utilityProcess SIGKILL at ${barrier}`, async () => {
    const dir = mkdtempSync(join(resolve('node_modules/.cache'), 'apple-contacts-crash-data-'));
    const db = open(join(dir, 'brief.db'));
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    const accountJson = JSON.stringify({ accountId: account.id, generation: connection.generation, fixture: true });
    const child = spawn(
      electronPath as unknown as string,
      [
        join(bundles, 'parent.mjs'),
        dir,
        accountJson,
        barrier,
        join(bundles, 'child.mjs'),
        `--user-data-dir=${join(dir, 'electron')}`,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let errors = '';
    child.stderr.on('data', (b) => (errors += String(b)));
    const closed = new Promise<void>((r) => child.on('close', () => r()));
    try {
      const deadline = Date.now() + 10000;
      while (!existsSync(join(dir, 'worker-exited')) && Date.now() < deadline && child.exitCode === null)
        await new Promise((r) => setTimeout(r, 20));
      expect(existsSync(join(dir, 'worker-exited')), errors).toBe(true);
      await closed;
      expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({
        n: barrier === 'before-commit' ? 0 : 5,
      });
      await runAppleContactsSource(db, {
        accountId: account.id,
        generation: connection.generation,
        fixture: true,
        native: createContactsFixture(),
        phoneRegion: 'US',
        signal: new AbortController().signal,
      });
      expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
      expect(db.prepare("SELECT max(revision) n FROM source_records WHERE kind='apple-contacts'").get()).toEqual({
        n: 1,
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await closed;
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);
