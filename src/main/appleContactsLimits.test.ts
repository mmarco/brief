import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { open } from '../db';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import type { RawContact } from '../connectors/apple-contacts/rawContact';
import type { IcloudContactsReads } from '../connectors/apple-contacts/source-client';
import { CONTACTS_SNAPSHOT_MAX_CARDS } from '../connectors/apple-contacts/browser/connector';
import { runAppleContactsSource } from './appleContactsSourceDriver';
import { LOCAL_CONTACTS_CARDS } from './testing/appleContactsSeed';

const ADDRESS = 'ada@icloud.example';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('publishes the configured card boundary while readers keep reading', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-limit-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db'),
    db = open(path);
  const reader = new Worker(
    `const {parentPort,workerData}=require('node:worker_threads');
   const Database=require('better-sqlite3');const db=new Database(workerData);
   let calls=0,maxMs=0;const timer=setInterval(()=>{const start=performance.now();db.prepare('SELECT count(*) n FROM apple_contacts_cards').get();maxMs=Math.max(maxMs,performance.now()-start);calls++;},5);
   parentPort.on('message',()=>{clearInterval(timer);db.close();parentPort.postMessage({calls,maxMs});});`,
    { eval: true, workerData: path },
  );
  try {
    const sample = LOCAL_CONTACTS_CARDS[0]!;
    const cards: RawContact[] = Array.from({ length: CONTACTS_SNAPSHOT_MAX_CARDS }, (_, i) => ({
      ...sample,
      identifier: `BENCH-${i.toString().padStart(5, '0')}`,
      givenName: `Person ${i}`,
      emailAddresses: [{ label: 'work', value: `p${i}@example.test` }],
      phoneNumbers: [],
    }));
    const tokens = { syncToken: 's1', prefToken: 'p1' };
    const client: IcloudContactsReads = {
      account: async () => ADDRESS,
      cards: async () => ({ cards, listed: cards.length, ...tokens }),
      removedSince: async () => ({ removed: [], ...tokens }),
    };
    const account = ensureSourceAccount(db, 'apple-contacts', ADDRESS),
      connection = setSourceEnabled(db, account.id, true);
    const started = performance.now();
    const result = await runAppleContactsSource(db, {
      accountId: account.id,
      generation: connection.generation,
      client,
      phoneRegion: 'US',
      signal: new AbortController().signal,
    });
    const durationMs = Math.round(performance.now() - started);
    expect(result.contactsSeen).toBe(CONTACTS_SNAPSHOT_MAX_CARDS);
    expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: CONTACTS_SNAPSHOT_MAX_CARDS });
    const read = await new Promise<{ calls: number; maxMs: number }>((resolve) => {
      reader.once('message', resolve);
      reader.postMessage('stop');
    });
    expect(read.calls).toBeGreaterThan(0);
    // Synthetic corpus metrics only. No real names or identifiers are logged.
    console.log(
      `[contacts-limit] cards=${CONTACTS_SNAPSHOT_MAX_CARDS} durationMs=${durationMs} maxRSS=${process.resourceUsage().maxRSS} readCalls=${read.calls} maxReadMs=${read.maxMs.toFixed(1)}`,
    );
  } finally {
    await reader.terminate();
    db.close();
  }
}, 120_000);
