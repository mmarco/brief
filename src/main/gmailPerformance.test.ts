import { it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../db';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { GogGmailClient } from '../connectors/gmail/gog-client';
import { gogFixtureSpawn } from '../../tests/fixtures/helper-spawn';
import { fixtureTokens, FIXTURE_SELF_EMAIL } from '../connectors/gmail/test-fixtures';
import { runGmailSource } from './gmailSourceDriver';
it('measures a declared 125-message corpus through actual spawned helpers and five pages', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gmail-performance-')),
    db = open(join(dir, 'db'));
  let peak = process.memoryUsage().rss;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 10);
  try {
    writeFileSync(join(dir, 'knobs.sh'), 'GOG_STUB_MESSAGE_COUNT=125\n');
    const client = new GogGmailClient({
      binaryPath: resolve('seeds/gog-fixture/gog-stub.sh'),
      gogHome: dir,
      credentials: { clientId: 'c', clientSecret: 's' },
      tokens: fixtureTokens(),
      ...(process.platform === 'win32' ? { spawnFn: gogFixtureSpawn } : {}),
    });
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0),
      start = performance.now();
    await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
    const ms = Math.round(performance.now() - start),
      processes = readFileSync(join(dir, 'stub-state', 'invocations')).length;
    expect(db.prepare('SELECT count(*) n FROM gmail_messages').get()).toEqual({ n: 125 });
    // The early mute read adds one thread-list helper and repeats the read-only
    // profile verification before publishing preferences.
    expect(processes).toBe(134);
    console.log(
      JSON.stringify({
        gmailFixtureBenchmark: {
          messages: 125,
          listPages: 5,
          helperProcesses: processes,
          elapsedMs: ms,
          rowsPerSecond: Math.round(125000 / ms),
          hostPeakRssMiB: Math.round(peak / 1024 / 1024),
          helper:
            process.platform === 'win32' ? 'native Node fixture, not pinned gog' : 'shell fixture, not pinned gog',
        },
      }),
    );
  } finally {
    clearInterval(timer);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
