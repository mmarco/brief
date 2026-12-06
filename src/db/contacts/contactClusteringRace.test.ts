/**
 * A clustering pass reads every identity, computes in memory and then writes.
 * Main writes the user's decisions while the backfill worker clusters, so a
 * decision committed between that read and that write must not be overwritten
 * by the older result: that computation writes nothing and the pass recomputes.
 */
// Value: protects=a merge, split, attach or share committed during a pass is applied by the next pass, never lost; fails_when=the pass writes its stale result and clears dirty; why_new=every clustering test runs on one connection, so no decision can commit mid-pass; seam=none
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { runContactClustering } from './contactClustering';

let dir: string;
let db: Db;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brief-cluster-race-'));
  db = open(join(dir, 'brief.db'));
  await stepContactProjection(db, 'US');
  for (const [key, sender] of [
    ['m1', 'ana@home.test'],
    ['m2', 'ana@work.test'],
  ] as const)
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: sender }];
      },
    });
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
  // A fresh connection, so the pass below prepares its statements through the hook.
  db.close();
  db = open(join(dir, 'brief.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const contacts = (): number =>
  db
    .prepare('SELECT count(DISTINCT contact_id) FROM contact_identities WHERE identity_kind=?')
    .pluck()
    .get('email') as number;

it('a decision committed while a pass computes is applied by a recomputation, not overwritten', () => {
  expect(contacts()).toBe(2);
  db.prepare('UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
  const other = new Database(join(dir, 'brief.db'));
  const prepare = db.prepare.bind(db);
  let committed = false;
  (db as unknown as { prepare: typeof prepare }).prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (!sql.includes("FROM contact_decisions WHERE decision='split'")) return statement;
    const all = statement.all.bind(statement);
    return Object.assign(Object.create(statement), {
      all: (...args: unknown[]) => {
        const row = all(...args);
        // After the pass has read every input (the split decisions come last), the user merges the two addresses on main.
        if (!committed) {
          committed = true;
          other
            .prepare(
              "INSERT INTO contact_decisions(a_kind,a_value,b_kind,b_value,decision,created_at) VALUES('email','ana@home.test','email','ana@work.test','merge',1)",
            )
            .run();
          other.prepare('UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
        }
        return row;
      },
    });
  }) as typeof prepare;
  try {
    // The stale computation writes nothing; the pass recomputes at once and applies the merge.
    expect(runContactClustering(db, 2).stale).toBeUndefined();
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
    other.close();
  }
  expect(committed).toBe(true);
  expect(contacts()).toBe(1);
  expect(db.prepare('SELECT dirty FROM contact_cluster_state WHERE id=1').pluck().get()).toBe(0);
});
