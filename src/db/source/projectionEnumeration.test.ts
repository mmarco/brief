/**
 * Task 13.1: one enumeration mechanism for both projection targets (Contacts
 * and the rag index), a coverage repair cursor of its own, and one read per
 * projection job.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { enumerateRagAccounts, rebuildRagIndex, repairRagCoverage, RAG_RECIPE, RAG_TARGET } from '../rag/indexer';
import { CONTACT_TARGET, enumerateContactAccount } from '../contacts/contactProjection';
import {
  enumerateAccounts,
  ensureProjectionTarget,
  getProjectionTarget,
  type AccountEnumeration,
} from './sourceProjection';
import { replaySourceProjection, type SourceProjector } from './sourceProjector';
import { RETRIEVAL_REPOSITORIES } from './sourceRetrieval';
import { setSourceEnabled } from './sourceAccounts';

const opened: Db[] = [];
const db = (): Db => {
  const d = open(':memory:');
  opened.push(d);
  return d;
};
afterEach(() => {
  for (const d of opened.splice(0)) d.close();
});

const queued = (d: Db, target: string): string[] =>
  (
    d
      .prepare('SELECT record_id FROM source_projection_work WHERE target_id=? ORDER BY record_id')
      .all(target) as Array<{ record_id: string }>
  ).map((r) => r.record_id);
const clearQueue = (d: Db): void => {
  d.prepare('DELETE FROM source_projection_work').run();
};

describe('enumerateAccounts: the one enumeration', () => {
  /** A progress table in memory: every account listed once, in order. */
  function progress(
    accounts: Array<{ accountId: string; generation: number }>,
  ): AccountEnumeration & { cursors: Map<string, string>; done: Set<string> } {
    const cursors = new Map<string, string>(),
      done = new Set<string>();
    return {
      cursors,
      done,
      next: () => {
        const a = accounts.find((x) => !done.has(x.accountId));
        return a && { ...a, after: cursors.get(a.accountId) ?? '' };
      },
      advance: (_db, a, after, finished) => {
        cursors.set(a.accountId, after);
        if (finished) done.add(a.accountId);
      },
    };
  }

  it('walks one account a page at a time, then the next, and drains the target on the last page', () => {
    const d = db();
    ensureProjectionTarget(d, 'probe', 'v1');
    for (const key of ['a', 'b', 'c']) seedRecord(d, 'gmail', key);
    seedRecord(d, 'imessage', 'x');
    clearQueue(d);
    const [gmail, imessage] = ['gmail', 'imessage'].map(
      (s) =>
        d
          .prepare(
            'SELECT a.id,c.generation FROM source_accounts a JOIN source_connections c ON c.account_id=a.id WHERE a.source=?',
          )
          .get(s) as { id: string; generation: number },
    );
    const p = progress([
      { accountId: gmail!.id, generation: gmail!.generation },
      { accountId: imessage!.id, generation: imessage!.generation },
    ]);
    d.prepare("UPDATE source_projection_targets SET phase='ready' WHERE id='probe'").run();

    expect(enumerateAccounts(d, 'probe', p, 2)).toBe(true);
    expect(queued(d, 'probe')).toEqual(['gmail:a', 'gmail:b']);
    expect(getProjectionTarget(d, 'probe').phase).toBe('enumerating');
    expect(enumerateAccounts(d, 'probe', p, 2)).toBe(true);
    expect(queued(d, 'probe')).toEqual(['gmail:a', 'gmail:b', 'gmail:c']);
    expect(p.done.has(gmail!.id)).toBe(true);
    expect(getProjectionTarget(d, 'probe').phase).toBe('enumerating');
    // The page that finishes the last account moves the target to draining.
    expect(enumerateAccounts(d, 'probe', p, 2)).toBe(true);
    expect(queued(d, 'probe')).toContain('imessage:x');
    expect(getProjectionTarget(d, 'probe').phase).toBe('draining');
    expect(enumerateAccounts(d, 'probe', p, 2)).toBe(false);
  });

  it("includes a disconnected account's retained records", () => {
    const d = db();
    ensureProjectionTarget(d, 'probe', 'v1');
    const record = seedRecord(d, 'gmail', 'kept');
    setSourceEnabled(d, record.account_id, false);
    clearQueue(d);
    const generation = (
      d.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(record.account_id) as {
        generation: number;
      }
    ).generation;
    expect(enumerateAccounts(d, 'probe', progress([{ accountId: record.account_id, generation }]))).toBe(true);
    expect(queued(d, 'probe')).toEqual(['gmail:kept']);
  });

  it('Contacts and the rag index both enumerate per account, each record queued once per target', () => {
    const d = db();
    ensureProjectionTarget(d, RAG_TARGET, RAG_RECIPE);
    ensureProjectionTarget(d, CONTACT_TARGET, 'consolidated-identities-v2');
    for (const key of ['a', 'b']) seedRecord(d, 'gmail', key);
    seedRecord(d, 'apple-contacts', 'card');
    clearQueue(d);
    while (enumerateRagAccounts(d)) {
      /* page */
    }
    while (enumerateContactAccount(d)) {
      /* page */
    }
    expect(queued(d, RAG_TARGET)).toEqual(['apple-contacts:card', 'gmail:a', 'gmail:b']);
    expect(queued(d, CONTACT_TARGET)).toEqual(['apple-contacts:card', 'gmail:a', 'gmail:b']);
    for (const target of [RAG_TARGET, CONTACT_TARGET])
      expect(getProjectionTarget(d, target).phase).not.toBe('enumerating');
    // Nothing is left to walk until an account changes.
    expect(enumerateRagAccounts(d)).toBe(false);
    expect(enumerateContactAccount(d)).toBe(false);
  });
});

describe('the rag coverage repair has its own cursor', () => {
  it('enumeration never moves it, repair never moves enumeration, and it wraps', () => {
    const d = db();
    ensureProjectionTarget(d, RAG_TARGET, RAG_RECIPE);
    for (const key of ['a', 'b', 'c']) seedRecord(d, 'gmail', key);
    repairRagCoverage(d, 2);
    const cursor = getProjectionTarget(d, RAG_TARGET).repair_after_id;
    expect(cursor).toBe('gmail:b');
    const account = d
      .prepare(
        "SELECT after_id,enumerated FROM rag_account_state WHERE account_id=(SELECT id FROM source_accounts WHERE source='gmail')",
      )
      .get();
    while (enumerateRagAccounts(d, 1)) {
      /* page */
    }
    expect(getProjectionTarget(d, RAG_TARGET).repair_after_id).toBe(cursor);
    expect(
      d
        .prepare(
          "SELECT after_id,enumerated FROM rag_account_state WHERE account_id=(SELECT id FROM source_accounts WHERE source='gmail')",
        )
        .get(),
    ).not.toEqual(account);
    const walked = d.prepare('SELECT after_id FROM rag_account_state').all();
    repairRagCoverage(d, 2);
    expect(getProjectionTarget(d, RAG_TARGET).repair_after_id).toBe('');
    expect(d.prepare('SELECT after_id FROM rag_account_state').all()).toEqual(walked);
  });

  it('a rebuild restarts it', () => {
    const d = db();
    ensureProjectionTarget(d, RAG_TARGET, RAG_RECIPE);
    for (const key of ['a', 'b']) seedRecord(d, 'gmail', key);
    repairRagCoverage(d, 1);
    expect(getProjectionTarget(d, RAG_TARGET).repair_after_id).not.toBe('');
    rebuildRagIndex(d);
    expect(getProjectionTarget(d, RAG_TARGET).repair_after_id).toBe('');
  });
});

describe('one read per projection job', () => {
  const policy = { maxAttempts: 3, delayMs: 1, maxDelayMs: 10, budget: 10, now: Date.now };

  it('the projector reads a live record once and compute receives that read; a delete reads nothing', async () => {
    const d = db();
    ensureProjectionTarget(d, 'probe', 'v1');
    const record = seedRecord(d, 'gmail', 'once');
    const reads: object[] = [];
    const read = vi.fn((_db: Db, r: { id: string }) => {
      const value = { id: r.id };
      reads.push(value);
      return value;
    });
    const compute = vi.fn(async (value: { id: string } | null) => value);
    const projector: SourceProjector<{ id: string }> = {
      id: 'probe',
      recipe: 'v1',
      read,
      compute,
      publish: () => undefined,
    };
    await replaySourceProjection(d, RETRIEVAL_REPOSITORIES, projector, policy);
    expect(read).toHaveBeenCalledTimes(1);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(compute.mock.calls[0]![0]).toBe(reads[0]);

    d.prepare("UPDATE source_records SET state='deleted',revision=revision+1 WHERE id=?").run(record.id);
    const tombstone = d.prepare('SELECT * FROM source_records WHERE id=?').get(record.id) as typeof record;
    d.prepare(
      "INSERT INTO source_projection_work(id,record_id,revision,action,connection_generation,target_id,index_generation,recipe) SELECT 'w-del',id,revision,'delete',(SELECT generation FROM source_connections WHERE account_id=?),'probe',1,'v1' FROM source_records WHERE id=?",
    ).run(tombstone.account_id, record.id);
    await replaySourceProjection(d, RETRIEVAL_REPOSITORIES, projector, policy);
    expect(read).toHaveBeenCalledTimes(1);
    expect(compute).toHaveBeenLastCalledWith(null, expect.objectContaining({ action: 'delete' }));
  });
});
