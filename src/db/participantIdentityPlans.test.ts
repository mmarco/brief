/**
 * Per-identity participant lookups must reach `idx_source_participant_identity`.
 * The index is partial (`self=0 AND resource=0`), so a lookup that leaves those
 * terms out scans every participant once per identity: the Contact page's
 * composition took 35 s for a 448-identity Contact and hit the reader's 30 s
 * deadline. The plan, not a timing, is what this pins.
 */
import { expect, it } from 'vitest';
import { open, type Db } from './index';
import { stepContactProjection } from './contacts/contactProjection';
import { getContactComposition } from './contacts/contactComposition';
import { findPeople } from './contacts/personResolution';
import { seedRecord } from './rag/testing';

/** Every statement `run` executes against source_participant_identifiers, with the arguments it ran with. */
function participantStatements(db: Db, run: () => void): Array<{ sql: string; args: unknown[] }> {
  const seen: Array<{ sql: string; args: unknown[] }> = [];
  const prepare = db.prepare.bind(db);
  const spy = (sql: string) => {
    const statement = prepare(sql);
    if (!sql.includes('source_participant_identifiers')) return statement;
    const record =
      (method: 'get' | 'all') =>
      (...args: unknown[]) => {
        seen.push({ sql, args });
        return (statement[method] as (...a: unknown[]) => unknown)(...args);
      };
    return Object.assign(Object.create(statement) as typeof statement, { get: record('get'), all: record('all') });
  };
  (db as unknown as { prepare: typeof spy }).prepare = spy;
  try {
    run();
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
  }
  return seen;
}
/** The plan lines that walk the whole participant table. */
function participantScans(db: Db, statements: Array<{ sql: string; args: unknown[] }>): string[] {
  return statements.flatMap(({ sql, args }) =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>)
      .map((row) => row.detail)
      .filter((detail) => /^SCAN (p|sp)\b/.test(detail)),
  );
}

it("reads a Contact's composition and find_people details through the identity index", async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    for (const key of ['m1', 'm2'])
      seedRecord(db, 'gmail', key, {
        edit: (p) => {
          if (p.source === 'gmail')
            p.participants = [{ role: 'sender', kind: 'email', value: 'ana@work.test', name: 'Ana Costa' }];
        },
      });
    for (let i = 0; i < 10; i++) await stepContactProjection(db, 'US');
    const contactId = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='ana@work.test'").get() as {
        contact_id: string;
      }
    ).contact_id;

    const composition = participantStatements(db, () => {
      expect(getContactComposition(db, contactId)?.identities[0]?.records).toBe(2);
    });
    expect(composition).not.toHaveLength(0);
    expect(participantScans(db, composition)).toEqual([]);

    const people = participantStatements(db, () => {
      expect(findPeople(db, 'Ana Costa', 'US').candidates[0]?.sources).toEqual(['gmail']);
    });
    expect(people).not.toHaveLength(0);
    expect(participantScans(db, people)).toEqual([]);
  } finally {
    db.close();
  }
});
