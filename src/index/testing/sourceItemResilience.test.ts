/**
 * The proof of the resilience suite (make-source-imports-resilient task 3.1). 2 small fake connectors read the same
 * fake provider through the real ingestion and a real database. The first obeys the rule with `readEach` and passes
 * the suite. The second throws for 1 bad item, and the suite names the assertion that fails.
 */
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../../db';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../../db/source/sourceAccounts';
import { ensureProjectionTarget } from '../../db/source/sourceProjection';
import { setAsidePorts, SET_ASIDE_RETRY_LIMIT } from '../../db/source/sourceSetAside';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { ItemFaultTally, readEach } from '../../connectors/shared/itemGuard';
import { BrowserNeedsUpdateError } from '../../shared/node/browser-session/errors';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { failureScope } from '../../shared/web/sourceFailureCodes';
import type { SourceEnvelope, SourceMutation } from '../../source/contract';
import type { JsonValue } from '../../source/checks';
import { SourceItemError, type SetAsideItem } from '../../source/itemErrors';
import { SourceIngestion } from '../sourceIngestion';
import { acceptPages } from '../sourceStream';
import { fixturePayload, fixtureRepository } from './sourceFixture';
import {
  checkResilienceFault,
  resilienceCases,
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceFault,
  type ResilienceHarness,
  type ResilienceSetup,
} from './sourceItemResilience';

/** The fake provider holds 2 containers of 3 items each. */
const CONTAINERS: ReadonlyArray<{ key: string; items: readonly string[] }> = [
  { key: 'c1', items: ['a1', 'a2', 'a3'] },
  { key: 'c2', items: ['b1', 'b2', 'b3'] },
];
/** The item that the item faults touch. */
const FAULTY_ITEM = 'a2';
/** The container that the container and page faults touch. */
const FAULTY_CONTAINER = 'c2';
const FORM_CODE = 'gmail-message-id-mismatch';
const DEAD_CODE = 'outlook-mail-conversation-unavailable';
const CONTAINER_CODE = 'google-calendar-calendar-unavailable';
const STREAM = 'main';

const pacer: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };

/** A provider with 1 fault. `heal` makes the item of `item-returns` pass. */
class FakeProvider {
  healed = false;
  /** A held item whose next read fails (`held-refresh-fails`), and a walk of every container again. */
  refreshFail: string | null = null;
  rewalk = false;
  constructor(private readonly fault: ResilienceFault | 'none') {}

  list(container: string): readonly string[] {
    if (container === FAULTY_CONTAINER && this.fault === 'dead-container')
      throw new SourceItemError(CONTAINER_CODE, 'calendar', container);
    if (container === FAULTY_CONTAINER && this.fault === 'bad-page') throw new BrowserNeedsUpdateError('fake.list');
    return CONTAINERS.find((c) => c.key === container)?.items ?? [];
  }

  read(key: string, container: string): SourceMutation {
    if (key === this.refreshFail) throw new SourceItemError(DEAD_CODE, 'message', key, container);
    if (key === FAULTY_ITEM && this.fault === 'bad-item')
      throw new SourceItemError(FORM_CODE, 'message', key, container);
    if (key === FAULTY_ITEM && (this.fault === 'dead-item' || (this.fault === 'item-returns' && !this.healed)))
      throw new SourceItemError(DEAD_CODE, 'message', key, container);
    return { type: 'upsert', payload: fixturePayload(key, 'gmail') };
  }
}

interface Page {
  checkpoint: JsonValue;
  mutations: SourceMutation[];
  setAside: SetAsideItem[];
  restored: Array<{ kind: 'message'; key: string }>;
  terminal: boolean;
}

/**
 * The fake connector. It retries the due items first, then walks the containers from the committed checkpoint, 1 page
 * for each container. The last page is terminal. `guarded` reads through `readEach`; without it, every read error ends
 * the run.
 */
async function* fakeConnector(o: {
  provider: FakeProvider;
  guarded: boolean;
  checkpoint: JsonValue;
  due: Array<SetAsideItem & { tries: number }>;
  /** A wrong connector: it marks the record of each set-aside item deleted. */
  deletesAside?: boolean;
}): AsyncGenerator<Page> {
  const tally = new ItemFaultTally();
  const readAll = async <I, R>(items: readonly I[], read: (item: I) => R) => {
    if (o.guarded) {
      const { results, setAside } = await readEach(items, async (item) => read(item), { tally, pacer });
      return { values: results.map((r) => ({ item: r.item, value: r.value })), setAside };
    }
    return { values: items.map((item) => ({ item, value: read(item) })), setAside: [] as SetAsideItem[] };
  };
  const start = o.provider.rewalk ? 0 : ((o.checkpoint as { next?: number } | null)?.next ?? 0);
  o.provider.rewalk = false;
  const due = o.due.filter((item) => item.kind === 'message');
  const walked = start >= CONTAINERS.length;
  if (due.length > 0 || walked) {
    tally.read('message', due.length);
    const read = await readAll(due, (item) => o.provider.read(item.key, item.containerKey ?? ''));
    tally.check();
    yield {
      checkpoint: { next: start },
      mutations: read.values.map((v) => v.value),
      setAside: read.setAside,
      restored: read.values.map((v) => ({ kind: 'message', key: v.item.key })),
      terminal: walked,
    };
  }
  for (let index = start; index < CONTAINERS.length; index++) {
    const container = CONTAINERS[index]!.key;
    tally.read('calendar');
    const listed = await readAll([container], (key) => o.provider.list(key));
    const page: Page = {
      checkpoint: { next: index + 1 },
      mutations: [],
      setAside: listed.setAside,
      restored: [],
      terminal: index === CONTAINERS.length - 1,
    };
    const keys = listed.values[0]?.value ?? [];
    tally.read('message', keys.length);
    const read = await readAll(keys, (key) => o.provider.read(key, container));
    page.mutations = read.values.map((v) => v.value);
    page.setAside.push(...read.setAside);
    if (o.deletesAside)
      for (const item of read.setAside)
        page.mutations.push({ type: 'delete', nativeKey: fixturePayload(item.key, 'gmail').nativeKey });
    tally.check();
    yield page;
  }
}

/** Turns each page of the connector into a batch envelope of the current operation. */
async function* envelopes(db: Db, accountId: string, pages: AsyncGenerator<Page>): AsyncGenerator<SourceEnvelope> {
  const c = getSourceConnection(db, accountId);
  let sequence = 0;
  for await (const page of pages) {
    yield {
      contractVersion: 1,
      source: 'gmail',
      accountId,
      streamId: STREAM,
      ingestionOperationId: c.ingestion_operation_id!,
      generation: c.generation,
      batchId: `b-${sequence}`,
      sequence: sequence++,
      checkpoint: page.checkpoint,
      type: 'batch',
      terminal: page.terminal,
      mutations: page.mutations,
      ...(page.setAside.length > 0 ? { setAside: page.setAside } : {}),
      ...(page.restored.length > 0 ? { restored: page.restored } : {}),
    };
  }
}

/** A harness for the fake connector, with the real ingestion and a database in memory. */
function fakeHarness(guarded: boolean, o: { deletesAside?: boolean } = {}): ResilienceHarness {
  const harness: ResilienceHarness = {
    source: 'gmail',
    containers: true,
    optional: {
      // A dead item never heals: its retry fails again.
      'item-still-fails': { setup: (clock) => harness.setup('dead-item', clock) },
      'held-refresh-fails': { setup: (clock) => setup('none', clock) },
    },
    setup: (fault, clock) => setup(fault, clock),
  };
  return harness;

  async function setup(fault: ResilienceFault | 'none', clock: ResilienceClock): Promise<ResilienceSetup> {
    const db = open(':memory:');
    const repo = fixtureRepository(db, 'gmail');
    ensureProjectionTarget(db, 'fixture', 'v1');
    const accountId = ensureSourceAccount(db, 'gmail', 'fixture').id;
    setSourceEnabled(db, accountId, true);
    const provider = new FakeProvider(fault);
    const ports = setAsidePorts(db, accountId, () => clock.now());
    let stopped = false;
    return {
      db,
      accountId,
      async run() {
        try {
          const current = getSourceConnection(db, accountId);
          if (current.ingestion_status !== 'active' || current.stream_id !== STREAM)
            beginSourceOperation(db, accountId, STREAM);
          const ingest = new SourceIngestion(
            db,
            { gmail: repo },
            { limits: { records: 100, bytes: 1_000_000 }, now: () => clock.now() },
          );
          const pages = fakeConnector({
            provider,
            guarded,
            checkpoint: sourceCheckpoint(db, accountId, STREAM),
            due: ports.dueSetAside(SET_ASIDE_RETRY_LIMIT),
            ...(o.deletesAside ? { deletesAside: true } : {}),
          });
          const result = await acceptPages(ingest, envelopes(db, accountId, pages), {
            signal: new AbortController().signal,
          });
          return { state: result.yielded ? ('yielded' as const) : ('completed' as const) };
        } catch (error) {
          const code = (error as { code?: unknown }).code;
          const errorCode = typeof code === 'string' ? code : 'source-check-failed';
          // The runtime stops the browser account for an account failure; the fake does the same.
          if (failureScope(errorCode) === 'account') stopped = true;
          return { state: 'failed' as const, errorCode };
        }
      },
      heal: () => {
        provider.healed = true;
      },
      refreshFails: () => {
        provider.refreshFail = 'a1';
        provider.rewalk = true;
        return fixturePayload('a1', 'gmail').nativeKey;
      },
      accountStopped: () => stopped,
      close: () => db.close(),
      expected: {
        // The item faults lose 1 of 6 items; the container and page faults lose the 3 items of the second container.
        stored: fault === 'bad-page' || fault === 'dead-container' ? 3 : fault === 'none' ? 6 : 5,
        kind: 'message',
        containerKind: 'calendar',
      },
    };
  }
}

// The connector that obeys the rule passes every fault of the suite.
sourceItemResilienceSuite(fakeHarness(true));

describe('the resilience suite', () => {
  it('finds a connector that throws for 1 bad item and names the failed assertion', async () => {
    await expect(checkResilienceFault(fakeHarness(false), 'bad-item')).rejects.toThrow(
      'gmail bad-item: the run does not fail',
    );
  });

  it('skips the container fault, with its reason, for a source with no container', () => {
    const harness: ResilienceHarness = { ...fakeHarness(true), containers: { none: 'an address book has no parts' } };
    expect(resilienceCases(harness)).toEqual([
      { fault: 'bad-item' },
      { fault: 'dead-item' },
      { fault: 'dead-container', skip: 'an address book has no parts' },
      { fault: 'bad-page' },
      { fault: 'item-returns' },
      { fault: 'item-still-fails' },
      { fault: 'held-refresh-fails' },
    ]);
  });

  // Value: protects=a source that has not given the optional faults yet still runs the 5 faults, and says why it skips
  // the others; fails_when=an optional fault fails every older suite file; why_new=review (acceptance suite);
  // seam=resilienceCases
  it('skips an optional fault that a source does not give, with its reason', () => {
    const { optional: _optional, ...plain } = fakeHarness(true);
    expect(resilienceCases(plain).slice(5)).toEqual([
      { fault: 'item-still-fails', skip: 'the source does not give this fault yet' },
      { fault: 'held-refresh-fails', skip: 'the source does not give this fault yet' },
    ]);
    const none: ResilienceHarness = {
      ...plain,
      optional: { 'held-refresh-fails': { none: 'no held record is read again' } },
    };
    expect(resilienceCases(none).at(-1)).toEqual({ fault: 'held-refresh-fails', skip: 'no held record is read again' });
  });

  it('finds a connector that marks a held record deleted when its refresh fails', async () => {
    await expect(checkResilienceFault(fakeHarness(true, { deletesAside: true }), 'held-refresh-fails')).rejects.toThrow(
      'gmail held-refresh-fails: the held record stays as it is and is not marked deleted',
    );
  });

  it('asks a source with no browser account to stop the source, not the account, for a page of another form', async () => {
    const harness: ResilienceHarness = {
      ...fakeHarness(true),
      pageStop: { scope: 'source', reason: 'the source is its account' },
    };
    await expect(checkResilienceFault(harness, 'bad-page')).rejects.toThrow(
      'gmail bad-page: the failure stops the source',
    );
  });

  it('refuses the container fault for a source with no container', async () => {
    const harness: ResilienceHarness = { ...fakeHarness(true), containers: { none: 'notes are read from 1 zone' } };
    await expect(checkResilienceFault(harness, 'dead-container')).rejects.toThrow('has no container');
  });
});
