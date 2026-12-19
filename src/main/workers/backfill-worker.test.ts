/**
 * backfill-worker — the utilityProcess entry point, driven end to end.
 *
 * `BackfillClient` is tested against a FAKE worker (backfill-client.test.ts);
 * this is the other half. The worker owns the `BackfillSpec` → source driver
 * dispatch, its own SQLite connection, and the error mapping that turns a
 * driver throw into a status pill instead of a dead process. A bug in any of
 * those is invisible from the client side, which only sees `done` or `error`.
 *
 * HOW IT IS DRIVEN. The module registers `process.parentPort.on('message')` at
 * import time and `parentPort` exists only inside a real utilityProcess. So the
 * test installs a fake parentPort on `process` FIRST, then dynamic-imports the
 * module, and afterwards speaks the wire protocol to it directly. The spec
 * under test is Apple Contacts over an in-memory iCloud address book on a fake
 * page lease, which runs the real source driver in the worker with nothing on
 * disk but brief.db. (Until refactor-reliability-foundation this file drove the
 * legacy Apple Notes connector, which is gone.)
 *
 * ONE DB, ONE MODULE. `database()` memoizes its connection (`db ??= openDb`),
 * so every test shares one brief.db and asserts on deltas or its own ids.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open as openDb, type Db } from '../../db/index.js';

// Count the worker's own opens of brief.db: it must open once and reuse the
// connection (L3 review F3). The test's own opens go through `openIndex`,
// which is excluded by passing a marker option.
const workerOpens = vi.hoisted(() => ({ count: 0, db: undefined as Db | undefined }));
vi.mock('../../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../db/index.js')>();
  return {
    ...actual,
    open: (path: string, opts?: { test?: boolean }) => {
      const db = actual.open(path);
      if (!opts?.test) {
        workerOpens.count++;
        workerOpens.db = db;
      }
      return db;
    },
  };
});
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts.js';
import { markUpgradeStep } from '../../db/browser/browserUpgradeSteps.js';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins.js';
import type { IcloudContactsReads } from '../../connectors/apple-contacts/source-client.js';
import { appleRemovalStep } from '../browser-session/appleUpgrade.js';
import { LOCAL_CONTACTS_CARDS } from '../testing/appleContactsSeed.js';
import type { BackfillPaths, BackfillSpec, MainToWorker, WorkerToMain } from './backfill-protocol.js';

/** The in-memory iCloud address book's account; `error` fails its card read, `slow` answers after 2 seconds. */
const ADDRESS = 'ada@icloud.example';
type Scenario = 'default' | 'error' | 'slow';
vi.mock('./browserLeaseClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./browserLeaseClient.js')>()),
  withWorkerAccountPage: async (spec: { account: { accountKey: string } }, run: (page: unknown) => Promise<unknown>) =>
    run(spec.account.accountKey),
}));
vi.mock('../../connectors/apple-contacts/browser/client.js', () => ({
  createIcloudContactsBrowserClient: (page: string): IcloudContactsReads => {
    const [address, scenario] = page.split('#') as [string, Scenario];
    const tokens = { syncToken: 's1', prefToken: 'p1' };
    return {
      account: async () => address,
      cards: async () => {
        if (scenario === 'error') throw new Error('contacts-unavailable');
        if (scenario === 'slow') await new Promise((resolve) => setTimeout(resolve, 2_000));
        return { cards: [...LOCAL_CONTACTS_CARDS], listed: LOCAL_CONTACTS_CARDS.length, ...tokens };
      },
      removedSince: async () => ({ removed: [], ...tokens }),
    };
  },
}));

const DAY = 86_400_000;
const NOW = Date.now();

const posted: WorkerToMain[] = [];
let deliver: (msg: MainToWorker) => void = () => {
  throw new Error('worker never registered a message handler');
};

let root: string;
let paths: BackfillPaths;
let contactsSpec: (scenario?: Scenario, generation?: number) => BackfillSpec;

/** Send one message and resolve with the worker's reply for that id. */
function request(msg: MainToWorker, id: number): Promise<WorkerToMain> {
  const seen = posted.length;
  deliver(msg);
  return replyTo(id, seen);
}

/** Resolve with the worker's final reply for `id` posted at or after index `seen`. */
function replyTo(id: number, seen: number): Promise<WorkerToMain> {
  return new Promise<WorkerToMain>((resolve, reject) => {
    const deadline = Date.now() + 20_000;
    const poll = (): void => {
      for (let i = seen; i < posted.length; i++) {
        const m = posted[i]!;
        if (
          m.id === id &&
          (m.type === 'done' ||
            m.type === 'error' ||
            m.type === 'storage-maintained' ||
            m.type === 'contacts-clustered')
        ) {
          resolve(m);
          return;
        }
      }
      if (Date.now() > deadline) {
        reject(new Error(`no reply for #${id}; got ${JSON.stringify(posted.slice(seen))}`));
        return;
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}

function openIndex(): Db {
  return (openDb as (path: string, opts: { test: boolean }) => Db)(paths.dbPath, { test: true });
}

const cardCount = (): number => {
  const db = openIndex();
  try {
    return (
      db.prepare(`SELECT count(*) n FROM source_records WHERE kind='apple-contacts' AND state='live'`).get() as {
        n: number;
      }
    ).n;
  } finally {
    db.close();
  }
};

const backfill = (id: number, spec: BackfillSpec, phoneRegion = 'US'): Promise<WorkerToMain> =>
  request({ id, type: 'backfill', spec, paths, windowStartMs: NOW - 365 * DAY, phoneRegion }, id);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'brief-backfill-worker-test-'));
  mkdirSync(join(root, 'state'), { recursive: true });
  paths = { dbPath: join(root, 'brief.db'), stateDir: join(root, 'state') };
  const db = openIndex();
  const account = ensureSourceAccount(db, 'apple-contacts', ADDRESS);
  const connection = setSourceEnabled(db, account.id, true);
  markUpgradeStep(db, appleRemovalStep('apple-contacts'), Date.now());
  db.close();
  // The fake lease hands the client the account key as its page; the scenario rides on it.
  contactsSpec = (scenario: Scenario = 'default', generation = connection.generation) => ({
    kind: 'apple-contacts',
    sourceModel: { accountId: account.id, generation },
    browser: {
      endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
      account: { provider: 'apple', accountKey: `${ADDRESS}#${scenario}` },
      origins: PROVIDER_ORIGINS.apple,
    },
  });

  // Install the fake port BEFORE importing the module under test — it wires
  // its listener at import time and `parentPort` is undefined outside a real
  // utilityProcess, so an unpatched import throws on the first line that runs.
  (process as unknown as { parentPort: unknown }).parentPort = {
    on(_event: 'message', cb: (e: { data: MainToWorker }) => void): void {
      deliver = (msg) => cb({ data: msg });
    },
    postMessage(msg: WorkerToMain): void {
      posted.push(msg);
    },
  };

  await import('./backfill-worker.js');
});

afterAll(() => {
  // This module keeps its worker connection alive; close that owned handle before removing its profile.
  workerOpens.db?.close();
  delete (process as unknown as { parentPort?: unknown }).parentPort;
  rmSync(root, { recursive: true, force: true });
});

describe('backfill-worker — a source spec, end to end', () => {
  it('keeps a finished WhatsApp batch distinct from an interrupted page on an open walk', async () => {
    const { doneMessage } = await import('./backfill-worker.js');
    const result = {
      batchesProcessed: 1,
      contactsSeen: 0,
      contentSeen: 0,
      durationMs: 1,
      walkComplete: false,
      moreDue: true,
    };
    for (const step of ['messages', 'history'] as const) {
      const spec = { kind: 'whatsapp', step, sourceAccount: { id: 'account', generation: 1 } } as BackfillSpec;
      const reply = doneMessage(1, spec, result);
      expect(reply.result.accountOutcomes?.[0]?.state).toBe('yielded');
      expect(reply.result.yielded).toBeFalsy();
      expect(doneMessage(2, spec, { ...result, yielded: true }).result.yielded).toBe(true);
    }
  });

  it('runs the source driver from the spec and reports a done result', async () => {
    const reply = await backfill(1, contactsSpec());
    // Assert on the whole message when it is not `done`, so a regression
    // reports the worker's own error text instead of `'error' !== 'done'`.
    if (reply.type !== 'done') throw new Error(`expected done, got ${JSON.stringify(reply)}`);
    expect(reply.result.contactsSeen).toBeGreaterThanOrEqual(2);
    expect(reply.result.batchesProcessed).toBeGreaterThanOrEqual(1);
    expect(typeof reply.result.durationMs).toBe('number');
  });

  it('wrote the records into its OWN connection to the db at paths.dbPath', () => {
    // The worker has no `app` module and no handle from main: if it did not
    // open `paths.dbPath` itself, these rows would not be there.
    expect(existsSync(paths.dbPath)).toBe(true);
    expect(cardCount()).toBeGreaterThanOrEqual(2);
  });

  it('does not create a legacy Markdown corpus', () => {
    expect(existsSync(join(root, 'content-md'))).toBe(false);
  });

  it('reuses the one DB connection, and a repeated import does not duplicate records', async () => {
    const before = cardCount();
    const reply = await backfill(2, contactsSpec());
    expect(reply.type).toBe('done');
    expect(cardCount()).toBe(before);
    // Two requests so far, one open: `db ??= openDb(path)`.
    expect(workerOpens.count).toBe(1);
  });

  it('replies with the id it was given, so the client can multiplex', async () => {
    const reply = await backfill(77, contactsSpec());
    expect(reply.id).toBe(77);
  });

  it('reports the run as moving to main while it works, for the progress deadline (D9)', async () => {
    const seen = posted.length;
    const reply = await backfill(78, contactsSpec());
    expect(reply.type).toBe('done');
    const bare = posted
      .slice(seen)
      .filter((m) => m.id === 78 && m.type === 'progress' && m.source === 'unknown' && !m.accountOutcome);
    // At least one, and throttled: a short run sends its first and, before done, its final snapshot, not one per page.
    expect(bare.length).toBeGreaterThanOrEqual(1);
    expect(bare.length).toBeLessThanOrEqual(2);
    expect(bare[0]).toMatchObject({ id: 78, type: 'progress', source: 'unknown', contentSeen: 0 });
  });
});

// Value: protects=the last import progress a run noted reaches main before its done, so Settings never loses the final count to the throttle (show-import-progress D1); fails_when=the worker stops flushing before settling, or sends progress after done; why_new=progress carried no typed snapshot before; seam=none (in-memory iCloud Contacts run)
describe('backfill-worker — import progress', () => {
  it('sends a final snapshot before done', async () => {
    const seen = posted.length;
    const reply = await backfill(79, contactsSpec());
    expect(reply.type).toBe('done');
    const mine = posted.slice(seen).filter((m) => m.id === 79);
    const typed = mine.filter((m) => m.type === 'progress' && m.imports);
    expect(typed.length).toBeGreaterThan(0);
    const last = typed.at(-1) as Extract<WorkerToMain, { type: 'progress' }>;
    expect(last.imports?.[0]?.progress).toMatchObject({ step: 'reading', read: { noun: 'contacts' } });
    expect(last.imports?.[0]?.progress.read.count).toBeGreaterThan(0);
    expect(mine.at(-1)?.type).toBe('done');
    expect(mine.indexOf(last)).toBeLessThan(mine.length - 1);
  });
});

describe('backfill-worker — failures are reported, never thrown', () => {
  it('a driver failure becomes a typed error message', async () => {
    // An error the worker can catch must come back as a message, or the
    // client's pending promise hangs until the process happens to die.
    const reply = await backfill(4, contactsSpec('error'));
    expect(reply.type).toBe('error');
    if (reply.type !== 'error') return;
    expect(reply.message.length).toBeGreaterThan(0);
    // `name` is carried so main can map the failure onto a status pill.
    expect(typeof reply.name).toBe('string');
    expect(reply.name.length).toBeGreaterThan(0);
  });

  it('a driver failure carries its origin: a class and a frame in the worker-side code, never the message', async () => {
    const reply = await backfill(60, contactsSpec('error'));
    expect(reply.type).toBe('error');
    if (reply.type !== 'error') return;
    expect(reply.origin?.className).toMatch(/^[A-Za-z_$][\w$]*$/);
    // Under Vitest the worker's code is under src/; the frame is the part after it.
    expect(reply.origin?.frame).toMatch(/^(main|connectors|db|index|source|shared)\/[\w./-]+\.ts:\d+:\d+$/);
  });

  it('a spec for a stale generation is refused as an error, not a crash', async () => {
    const db = openIndex();
    const accountId = (contactsSpec() as Extract<BackfillSpec, { kind: 'apple-contacts' }>).sourceModel.accountId;
    const generation = getSourceConnection(db, accountId).generation;
    db.close();
    const reply = await backfill(5, contactsSpec('default', generation + 99));
    expect(reply.type).toBe('error');
  });

  it('a failed request does not poison the next one', async () => {
    // `aborts.delete(id)` lives in a finally block; if the catch path left
    // state behind, the following request would fail too.
    const reply = await backfill(6, contactsSpec());
    expect(reply.type).toBe('done');
  });
});

describe('backfill-worker — cancel', () => {
  it('a cancel for an unknown id is ignored, not a throw', async () => {
    // A late Cancel click arrives for an id that already settled; an uncaught
    // throw here would take down the worker with every in-flight backfill.
    expect(() => deliver({ id: 9_999, type: 'cancel' })).not.toThrow();
    const reply = await backfill(7, contactsSpec());
    expect(reply.type).toBe('done');
  });

  it('a cancel for a request still running aborts it and reports the abort', async () => {
    // The slow address book waits two seconds before it answers the card read.
    const seen = posted.length;
    deliver({
      id: 9,
      type: 'backfill',
      spec: contactsSpec('slow'),
      paths,
      windowStartMs: NOW - 365 * DAY,
      phoneRegion: 'US',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(posted.slice(seen).some((m) => m.id === 9 && (m.type === 'done' || m.type === 'error'))).toBe(false);
    deliver({ id: 9, type: 'cancel' });
    const reply = await request({ id: 9, type: 'cancel' } as MainToWorker, 9);
    expect(reply.type).toBe('error');
    if (reply.type === 'error') expect(reply.name).toBe('AbortError');
  });

  it('a cancel arriving after the request settled is also harmless', async () => {
    const reply = await backfill(8, contactsSpec());
    expect(reply.type).toBe('done');
    expect(() => deliver({ id: 8, type: 'cancel' })).not.toThrow();
  });
});

describe('backfill-worker — storage maintenance (reclaim-profile-storage)', () => {
  it('a routine pass replies with the facts before and after on its own connection', async () => {
    const reply = await request({ id: 30, type: 'maintain-storage', mode: 'routine', paths }, 30);
    expect(reply.type).toBe('storage-maintained');
    if (reply.type !== 'storage-maintained') return;
    // The worker's profile was created by this build, so it is incremental and holds little free space.
    expect(reply.result).toMatchObject({ mode: 'routine', outcome: 'not-needed', pruned: 0 });
    expect(reply.result.before.mode).toBe('incremental');
    expect(reply.result.after.pageCount).toBeGreaterThan(0);
  });

  it('a compact pass never rewrites an incremental profile, whatever the threshold', async () => {
    const reply = await request(
      { id: 31, type: 'maintain-storage', mode: 'compact', freeDiskBytes: Number.MAX_SAFE_INTEGER, minBytes: 1, paths },
      31,
    );
    expect(reply.type === 'storage-maintained' && reply.result.outcome).toBe('not-needed');
  });

  it('prunes receipts no operation can replay, and does not poison the next request', async () => {
    const db = openIndex();
    const account = (db.prepare('SELECT account_id id FROM source_connections LIMIT 1').get() as { id: string }).id;
    db.prepare("INSERT INTO source_batch_receipts VALUES(?,'an-earlier-operation','old',?,0,'{}')").run(account, 'd');
    db.close();
    const reply = await request({ id: 32, type: 'maintain-storage', mode: 'routine', paths }, 32);
    expect(reply.type === 'storage-maintained' && reply.result.pruned).toBe(1);
    expect((await backfill(33, contactsSpec())).type).toBe('done');
  });

  it('a routine pass with many steps lets an import requested meanwhile run between them', async () => {
    const db = openIndex();
    db.exec('CREATE TABLE IF NOT EXISTS filler(x)');
    const insert = db.prepare('INSERT INTO filler VALUES(?)');
    const chunk = 'x'.repeat(1024 * 1024);
    db.transaction(() => {
      for (let i = 0; i < 192; i++) insert.run(chunk);
    })();
    db.exec('DELETE FROM filler');
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const routine = request({ id: 40, type: 'maintain-storage', mode: 'routine', paths }, 40);
    const seen = posted.length;
    const imported = await backfill(41, contactsSpec());
    expect(imported.type).toBe('done');
    // The import's reply arrived while the reclaim was still stepping, not after it.
    expect(posted.slice(seen).some((m) => m.id === 40)).toBe(false);
    const reply = await routine;
    expect(reply.type === 'storage-maintained' && reply.result.outcome).toBe('reclaimed');
  });
});

describe("backfill-worker — a Contact decision's clustering pass (refactoring-roadmap-2026-10 D8)", () => {
  const owed = (): number => {
    const db = openIndex();
    try {
      return db.prepare('SELECT dirty FROM contact_cluster_state WHERE id=1').pluck().get() as number;
    } finally {
      db.close();
    }
  };
  const markOwed = (): void => {
    const db = openIndex();
    db.prepare('UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
    db.close();
  };

  it('runs the pass a decision owes on its own connection and replies with counts only', async () => {
    markOwed();
    const reply = await request({ id: 70, type: 'contact-cluster', work: {}, paths }, 70);
    if (reply.type !== 'contacts-clustered')
      throw new Error(`expected contacts-clustered, got ${JSON.stringify(reply)}`);
    expect(reply.result).toMatchObject({ refused: false, stale: false });
    expect(Object.keys(reply.result).sort()).toEqual(['contacts', 'ms', 'refused', 'stale']);
    expect(owed()).toBe(0);
  });

  // Value: protects=a decision made during an import regroups before the import's next page (contact-consolidation delta); fails_when=the pass is queued behind the worker's pending pages or the sync coordinator's lanes; why_new=the pass moved off main; seam=the worker's wire protocol with a page waiting
  it('answers before an import page that was already waiting in the worker', async () => {
    const seen = posted.length;
    // The slow address book waits two seconds before it answers the card read: a page that is queued, not yet committed.
    deliver({
      id: 71,
      type: 'backfill',
      spec: contactsSpec('slow'),
      paths,
      windowStartMs: NOW - 365 * DAY,
      phoneRegion: 'US',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    markOwed();
    const reply = await request({ id: 72, type: 'contact-cluster', work: {}, paths }, 72);
    expect(reply.type).toBe('contacts-clustered');
    expect(owed()).toBe(0);
    const order = posted
      .slice(seen)
      .filter((m) => m.type !== 'progress')
      .map((m) => m.id);
    expect(order).toEqual([72]);
    // The import then finishes as usual.
    expect((await replyTo(71, seen)).type).toBe('done');
    expect(
      posted
        .slice(seen)
        .filter((m) => m.type !== 'progress')
        .map((m) => m.id),
    ).toEqual([72, 71]);
  });
});

describe('backfill-worker — the Gmail read hold (D10)', () => {
  it("applies a gmail-read-hold message to this process's registry, and untilMs 0 lifts it", async () => {
    const { waitForGmailReads } = await import('../../shared/node/gmailReadHold.js');
    deliver({ type: 'gmail-read-hold', accountKey: 'held-account', untilMs: Date.now() + 60_000 });
    let passed = false;
    const waiting = waitForGmailReads('held-account').then(() => (passed = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(passed).toBe(false);
    await expect(waitForGmailReads('other-account')).resolves.toBeUndefined();
    deliver({ type: 'gmail-read-hold', accountKey: 'held-account', untilMs: 0 });
    await waiting;
    expect(passed).toBe(true);
  });
});
