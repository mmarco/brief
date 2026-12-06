/**
 * Slack through real process death (add-slack-source task 7.1): SIGKILL
 * around page commits and download publication, under node and inside a real
 * Electron utilityProcess owned by UtilityClient, then a rerun that finishes
 * with every message once and no extra revision.
 */
import { it, expect, beforeAll, afterAll } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../db';
import { activateSlack } from '../db/slack/slackAccounts';
import { setSlackSelection } from '../db/slack/slackConversations';
import { fakeSlacrawl, FIXTURE_SESSION } from '../connectors/slack/test-fixtures';
import { ENG_TOTAL, FIXTURE_CONVERSATIONS as C, FIXTURE_TEAMS } from '../connectors/slack/fixture-core.mjs';
import { runSlackSpec, type SlackSourceSpec } from './slackSourceDriver';

const NOW = Date.UTC(2026, 8, 20);
// D1 (2, plus Anna's new message the second sync brings), G1 (2), #design (7, plus the late reply
// in the old thread the user follows, through the followed-threads view), #eng (ENG_TOTAL).
const TOTAL = 3 + 2 + 8 + ENG_TOTAL;
let bundleDir: string;
beforeAll(async () => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, 'slack-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/slackCrashChild.ts'),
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

const opts = (dir: string) => ({
  region: 'US',
  signal: new AbortController().signal,
  now: () => NOW,
  pageSize: 50,
  filesRoot: join(dir, 'files'),
  spawnFn: fakeSlacrawl({ SLACRAWL_STUB_NOW: String(NOW) }).spawnFn,
  sleep: async () => {},
});
async function profile(): Promise<{ dir: string; db: Db; spec: SlackSourceSpec }> {
  const dir = mkdtempSync(join(tmpdir(), 'slack-crash-'));
  const db = open(join(dir, 'db'));
  const a = activateSlack(db, {
    teamId: FIXTURE_TEAMS.default.team,
    userId: FIXTURE_TEAMS.default.self,
    teamName: 'Fixture Co',
    teamUrl: 'https://fixture.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now: NOW,
  });
  const spec: SlackSourceSpec = {
    kind: 'slack',
    sourceAccount: { id: a.id, key: a.key, generation: a.generation },
    binaryPath: '/fake/slacrawl',
    storeDir: join(dir, 'store'),
    storeEpoch: a.storeEpoch,
    session: { ...FIXTURE_SESSION },
    step: 'catalog',
  };
  await runSlackSpec(db, spec, opts(dir));
  setSlackSelection(
    db,
    a.id,
    [
      { conversationId: C.design, selected: true },
      { conversationId: C.eng, selected: true },
    ],
    NOW,
  );
  return { dir, db, spec };
}
const n = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
async function runChild(
  runtime: 'node' | 'utility',
  dir: string,
  spec: SlackSourceSpec,
  barrier: string,
): Promise<void> {
  const args = [dir, JSON.stringify(spec), barrier];
  const child =
    runtime === 'node'
      ? spawn(process.execPath, ['--import', 'tsx', resolve('src/main/testing/slackCrashChild.ts'), ...args], {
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
        const committed = n(db, 'SELECT count(*) n FROM slack_messages');
        if (barrier === 'before-commit') expect(committed).toBe(0);
        else if (barrier === 'after-commit') expect(committed).toBeGreaterThan(0);
        // A killed download is never reported downloaded.
        expect(n(db, "SELECT count(*) n FROM slack_attachment_downloads WHERE state='downloaded'")).toBe(0);
        await runSlackSpec(db, { ...spec, step: 'check', maxConversations: 10 }, opts(dir));
        await runSlackSpec(db, { ...spec, step: 'check', maxConversations: 10 }, opts(dir));
        await runSlackSpec(db, { ...spec, step: 'files' }, opts(dir));
        expect(n(db, 'SELECT count(*) n FROM slack_messages')).toBe(TOTAL);
        expect(n(db, "SELECT count(*) n FROM source_records WHERE kind='slack' AND revision<>1")).toBe(0);
        // Only the recent mockup downloads by itself; the old moodboard waits on demand.
        expect(n(db, "SELECT count(*) n FROM slack_attachment_downloads WHERE state='downloaded'")).toBe(1);
        expect(n(db, 'SELECT count(*) n FROM slack_file_cleanup')).toBe(0);
        expect(readdirSync(join(dir, 'files', spec.sourceAccount.id))).toHaveLength(1);
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }, 60_000);
