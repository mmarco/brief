/**
 * The one acceptance suite for item resilience (make-source-imports-resilient D13, spec source-item-resilience
 * "Every source passes the same proof"). Each source gives a harness: its real connector on fixture data, the real
 * ingestion and a database, with 5 fault switches. The suite runs each fault and asserts its outcome:
 *
 * - `bad-item`, `dead-item`: the run does not fail, the other records are stored, 1 item is set aside, and the account
 *   stays connected.
 * - `dead-container`: the run completes, the other containers' records are stored, and 1 container is set aside. A
 *   source with no container skips this fault with its reason.
 * - `bad-page`: the run stops only the source, preserves committed pages and their checkpoint, and sets nothing aside.
 * - `item-returns`: after the wait, the healed item is stored and leaves the set-aside list.
 *
 * 2 optional faults run only for a harness that names them in `optional` (review of 2026-12-09):
 *
 * - `item-still-fails`: after the wait, the due item fails again. It stays in the list with 2 tries, the run does not
 *   fail, and the account stays connected.
 * - `held-refresh-fails`: a held record whose next read fails stays as it is, and is not marked deleted.
 *
 * Each source has 1 file `src/connectors/<kind>/<kind>.resilience.test.ts` that calls the suite. The registry test
 * (`sourceItemResilienceRegistry.test.ts`) checks that the file exists.
 */
import { describe, expect, it } from 'vitest';
import type { Db } from '../../db';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import { sourceSetAsideList } from '../../db/source/sourceSetAsideReads';
import { failureScope } from '../../shared/web/sourceFailureCodes';
import type { SourceKind } from '../../source/contract';
import type { SetAsideKind } from '../../source/itemErrors';

export type ResilienceFault = 'bad-item' | 'dead-item' | 'dead-container' | 'bad-page' | 'item-returns';

/** The faults that a harness runs only when it names them in `optional`. */
export type OptionalResilienceFault = 'item-still-fails' | 'held-refresh-fails';

/** The 5 faults that every harness runs, in the order that the suite runs them. */
export const RESILIENCE_FAULTS: readonly ResilienceFault[] = [
  'bad-item',
  'dead-item',
  'dead-container',
  'bad-page',
  'item-returns',
];

/** The optional faults, in the order that the suite runs them after the 5 faults. */
export const OPTIONAL_RESILIENCE_FAULTS: readonly OptionalResilienceFault[] = [
  'item-still-fails',
  'held-refresh-fails',
];

/** The suite's clock. The harness gives it to the ingestion and to `setAsidePorts`, so that the suite can move it. */
export interface ResilienceClock {
  now(): number;
}

/** 1 fault, ready to run. */
export interface ResilienceSetup {
  db: Db;
  accountId: string;
  /** 1 run of the real connector through the real ingestion. A failure is returned, not thrown. */
  run(): Promise<{ state: 'completed' | 'yielded' | 'failed'; errorCode?: string }>;
  /** After `item-returns`: makes the provider give the item. */
  heal?(): void;
  /**
   * After the first run of `held-refresh-fails`: makes the next read of 1 held record fail, so that the next run reads
   * it again and sets it aside. Gives the native key of the record.
   */
  refreshFails?(): string;
  /** Whether the account's browser state is stopped, for a source that has a browser account. */
  accountStopped?(): boolean;
  /** Releases the database and the fixture. The suite calls it after each fault. */
  close?(): void;
  /**
   * `stored`: the live records of the account after the first run. `kind`: the kind of the faulty item.
   * `containerKind`: the kind of the faulty container, for a source that has containers.
   */
  expected: { stored: number; kind: SetAsideKind; containerKind?: SetAsideKind };
}

export interface ResilienceHarness {
  source: SourceKind;
  /** `true`, or the reason why the source has no container. */
  containers: true | { none: string };
  /**
   * The optional faults that the source runs, each with its own setup, or the reason why the source cannot run it. A
   * fault that is not named is skipped as not yet given (the registry test lists the sources of each optional fault).
   */
  optional?: Partial<Record<OptionalResilienceFault, OptionalSetup | { none: string }>>;
  setup(fault: ResilienceFault, clock: ResilienceClock): Promise<ResilienceSetup>;
}

/** The setup of 1 optional fault. */
export interface OptionalSetup {
  setup(clock: ResilienceClock): Promise<ResilienceSetup>;
}

const isOptional = (fault: string): fault is OptionalResilienceFault =>
  (OPTIONAL_RESILIENCE_FAULTS as readonly string[]).includes(fault);

/** The time at which the suite's clock starts. */
const START = Date.UTC(2026, 0, 1);

/** The faults that a harness runs, with the reason for a skipped fault. */
export function resilienceCases(
  harness: ResilienceHarness,
): Array<{ fault: ResilienceFault | OptionalResilienceFault; skip?: string }> {
  const required = RESILIENCE_FAULTS.map((fault) =>
    fault === 'dead-container' && harness.containers !== true ? { fault, skip: harness.containers.none } : { fault },
  );
  const optional = OPTIONAL_RESILIENCE_FAULTS.map((fault) => {
    const given = harness.optional?.[fault];
    return given && 'setup' in given
      ? { fault }
      : { fault, skip: given?.none ?? 'the source does not give this fault yet' };
  });
  return [...required, ...optional];
}

function liveRecords(db: Db, accountId: string): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM source_records WHERE account_id=? AND state='live'")
    .get(accountId) as { n: number };
  return row.n;
}

/** The durable position of each stream, including a page committed before a later page fails. */
function checkpoints(db: Db, accountId: string): Array<{ stream_id: string; checkpoint_json: string }> {
  return db
    .prepare('SELECT stream_id, checkpoint_json FROM source_checkpoints WHERE account_id=? ORDER BY stream_id')
    .all(accountId) as Array<{ stream_id: string; checkpoint_json: string }>;
}

/**
 * The kinds of the set-aside items of the account, sorted, as Settings reads them: the shared table and the source's
 * own store (Slack keeps its refused conversations and threads in its own columns, D8). `now` is the suite's clock.
 */
function setAsideKinds(db: Db, accountId: string, now: number): string[] {
  return sourceSetAsideList(db, accountId, accountSource(db, accountId) ?? '', now)
    .map((entry) => entry.kind)
    .sort();
}

/** The tries of the set-aside items of 1 kind of the account, sorted. */
function setAsideTries(db: Db, accountId: string, kind: SetAsideKind): number[] {
  return (
    db
      .prepare('SELECT tries FROM source_set_aside_items WHERE account_id=? AND kind=? ORDER BY tries')
      .pluck()
      .all(accountId, kind) as number[]
  ).map(Number);
}

/** The state and revision of 1 record of the account, or null. */
function heldRecord(db: Db, accountId: string, nativeKey: string): { state: string; revision: number } | null {
  return (
    (db
      .prepare('SELECT state, revision FROM source_records WHERE account_id=? AND native_key=?')
      .get(accountId, nativeKey) as { state: string; revision: number } | undefined) ?? null
  );
}

function accountSource(db: Db, accountId: string): string | undefined {
  const row = db.prepare('SELECT source FROM source_accounts WHERE id=?').get(accountId) as
    { source: string } | undefined;
  return row?.source;
}

/**
 * Runs 1 fault of the harness and asserts its outcome. Each assertion names the source, the fault and the rule, so a
 * failure says which rule the connector broke.
 */
export async function checkResilienceFault(
  harness: ResilienceHarness,
  fault: ResilienceFault | OptionalResilienceFault,
): Promise<void> {
  const where = `${harness.source} ${fault}`;
  if (fault === 'dead-container' && harness.containers !== true)
    throw new Error(`${where}: the source has no container (${harness.containers.none})`);
  const optional = isOptional(fault) ? harness.optional?.[fault] : undefined;
  if (isOptional(fault) && !(optional && 'setup' in optional))
    throw new Error(`${where}: the source does not give this fault`);
  let time = START;
  const clock: ResilienceClock = { now: () => time };
  const s = isOptional(fault) ? await (optional as OptionalSetup).setup(clock) : await harness.setup(fault, clock);
  try {
    const { db, accountId, expected } = s;
    expect(accountSource(db, accountId), `${where}: the account belongs to the source`).toBe(harness.source);
    const first = await s.run();

    switch (fault) {
      case 'bad-item':
      case 'dead-item': {
        expect(first.state, `${where}: the run does not fail`).not.toBe('failed');
        expect(liveRecords(db, accountId), `${where}: the other records are stored`).toBe(expected.stored);
        expect(setAsideKinds(db, accountId, time), `${where}: 1 ${expected.kind} is set aside`).toEqual([
          expected.kind,
        ]);
        if (s.accountStopped) expect(s.accountStopped(), `${where}: the account stays connected`).toBe(false);
        break;
      }
      case 'dead-container': {
        expect(expected.containerKind, `${where}: the harness names the container kind`).toBeDefined();
        expect(first.state, `${where}: the run completes`).toBe('completed');
        expect(liveRecords(db, accountId), `${where}: the other containers' records are stored`).toBe(expected.stored);
        expect(setAsideKinds(db, accountId, time), `${where}: 1 ${expected.containerKind} is set aside`).toEqual([
          expected.containerKind,
        ]);
        if (s.accountStopped) expect(s.accountStopped(), `${where}: the account stays connected`).toBe(false);
        break;
      }
      case 'bad-page': {
        expect(first.state, `${where}: the run fails`).toBe('failed');
        expect(first.errorCode, `${where}: the run gives a failure code`).toBeDefined();
        expect(failureScope(first.errorCode ?? ''), `${where}: the failure stops only the source`).toBe('source');
        expect(liveRecords(db, accountId), `${where}: nothing of the page is stored and nothing is lost`).toBe(
          expected.stored,
        );
        expect(setAsideKinds(db, accountId, time), `${where}: nothing is set aside`).toEqual([]);
        if (s.accountStopped) expect(s.accountStopped(), `${where}: sibling readers stay eligible`).toBe(false);
        if (expected.stored > 0)
          expect(
            checkpoints(db, accountId).length,
            `${where}: the earlier page kept its committed checkpoint`,
          ).toBeGreaterThan(0);
        break;
      }
      case 'item-returns': {
        expect(first.state, `${where}: the first run does not fail`).not.toBe('failed');
        expect(setAsideKinds(db, accountId, time), `${where}: the first run sets 1 ${expected.kind} aside`).toEqual([
          expected.kind,
        ]);
        expect(liveRecords(db, accountId), `${where}: the first run stores the other records`).toBe(expected.stored);
        expect(s.heal, `${where}: the harness can heal the item`).toBeTypeOf('function');
        // Past the longest wait, so that the item is due at the next run.
        time += SET_ASIDE_MAX_WAIT_MS + 1;
        s.heal?.();
        const second = await s.run();
        expect(second.state, `${where}: the second run does not fail`).not.toBe('failed');
        expect(liveRecords(db, accountId), `${where}: the second run stores the item`).toBe(expected.stored + 1);
        expect(setAsideKinds(db, accountId, time), `${where}: the item leaves the set-aside list`).toEqual([]);
        break;
      }
      case 'item-still-fails': {
        expect(first.state, `${where}: the first run does not fail`).not.toBe('failed');
        expect(
          setAsideTries(db, accountId, expected.kind),
          `${where}: the first run sets 1 ${expected.kind} aside`,
        ).toEqual([1]);
        // Past the longest wait, so that the item is due at the next run. It still fails.
        time += SET_ASIDE_MAX_WAIT_MS + 1;
        const second = await s.run();
        expect(second.state, `${where}: the second run does not fail`).not.toBe('failed');
        expect(setAsideTries(db, accountId, expected.kind), `${where}: the item stays set aside with 2 tries`).toEqual([
          2,
        ]);
        expect(liveRecords(db, accountId), `${where}: the other records stay stored`).toBe(expected.stored);
        if (s.accountStopped) expect(s.accountStopped(), `${where}: the account stays connected`).toBe(false);
        break;
      }
      case 'held-refresh-fails': {
        expect(first.state, `${where}: the first run does not fail`).not.toBe('failed');
        expect(s.refreshFails, `${where}: the harness can make the read of a held record fail`).toBeTypeOf('function');
        const nativeKey = s.refreshFails!();
        const before = heldRecord(db, accountId, nativeKey);
        expect(before?.state, `${where}: the record is held before its refresh`).toBe('live');
        time += SET_ASIDE_MAX_WAIT_MS + 1;
        const second = await s.run();
        expect(second.state, `${where}: the run with the failed refresh does not fail`).not.toBe('failed');
        expect(setAsideKinds(db, accountId, time), `${where}: the held record's item is set aside`).toContain(
          expected.kind,
        );
        expect(
          heldRecord(db, accountId, nativeKey),
          `${where}: the held record stays as it is and is not marked deleted`,
        ).toEqual(before);
        if (s.accountStopped) expect(s.accountStopped(), `${where}: the account stays connected`).toBe(false);
        break;
      }
    }
  } finally {
    s.close?.();
  }
}

/**
 * A case runs the real connector, driver and ingestion 2 or 3 times, for some sources on a real page. Alone it takes
 * about 1 s; in a run of many files at the same time 2 cases passed the default 5 s (2026-12-09).
 */
const CASE_TIMEOUT_MS = 30_000;

/** Registers 1 test for each fault of the harness. A source with no container skips the container fault. */
export function sourceItemResilienceSuite(harness: ResilienceHarness): void {
  describe(`source item resilience: ${harness.source}`, () => {
    for (const { fault, skip } of resilienceCases(harness)) {
      if (skip !== undefined) it.skip(`${fault} (no container: ${skip})`, () => {});
      else it(fault, () => checkResilienceFault(harness, fault), CASE_TIMEOUT_MS);
    }
  });
}
