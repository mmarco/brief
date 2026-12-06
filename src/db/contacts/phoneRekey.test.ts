/**
 * normalize-br-mobile-ninth-digit D3: the user's own rows on an old Brazilian
 * mobile follow it to its 9-digit form before Contacts are re-derived.
 */
import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { rekeyPhoneIdentities } from './phoneRekey';

const OLD = '+554499098085',
  NEW = '+5544999098085',
  OTHER = '+14155552671';
const all = (db: Db, sql: string) => db.prepare(sql).all();

function seeded(): Db {
  const db = open(':memory:');
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
  // A split between the old form and another number (OTHER sorts first), a merge between the two forms of one number,
  // and an older decision already keyed on the new form that the old one must replace.
  run("INSERT INTO contact_decisions VALUES('phone',?,'phone',?,'split',10)", OTHER, OLD);
  run("INSERT INTO contact_decisions VALUES('phone',?,'phone',?,'merge',20)", OLD, NEW);
  run("INSERT INTO contact_decisions VALUES('email','a@example.test','phone',?,'merge',5)", NEW);
  run("INSERT INTO contact_decisions VALUES('email','a@example.test','phone',?,'split',30)", OLD);
  run("INSERT INTO contact_identity_kinds VALUES('phone',?,'service',40)", NEW);
  run("INSERT INTO contact_identity_kinds VALUES('phone',?,'person',50)", OLD);
  run("INSERT INTO contact_identity_kinds VALUES('email','a@example.test','person',1)");
  run("INSERT INTO contact_shares VALUES('phone',?,'local','me-1',60)", OLD);
  run("INSERT INTO contact_shares VALUES('email','a@example.test','phone',?,61)", OLD);
  // The bare old number attached to a Contact anchored by its 9-digit form: one number, so nothing is shared.
  run("INSERT INTO contact_shares VALUES('phone',?,'phone',?,62)", OLD, NEW);
  run("INSERT INTO contact_share_labels VALUES('phone',?,'Home',70)", OLD);
  run(
    "INSERT INTO contact_profiles(local_id,origin,anchor_kind,anchor_value,created_at,updated_at) VALUES('p1','edited','phone',?,1,1)",
    OLD,
  );
  run('INSERT INTO contact_own_addresses VALUES(?)', OLD);
  run("INSERT INTO contact_own_addresses VALUES('me@example.test')");
  run("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('c1','Stale',1,1)");
  run("INSERT INTO contact_identity_holders VALUES('phone',?,'c1',0)", OLD);
  return db;
}

it('carries every user choice on an old Brazilian mobile to its 9-digit form', () => {
  const db = seeded();
  try {
    rekeyPhoneIdentities(db);
    expect(all(db, 'SELECT * FROM contact_decisions ORDER BY a_kind,a_value,b_value')).toEqual([
      { a_kind: 'email', a_value: 'a@example.test', b_kind: 'phone', b_value: NEW, decision: 'split', created_at: 30 },
      { a_kind: 'phone', a_value: OTHER, b_kind: 'phone', b_value: NEW, decision: 'split', created_at: 10 },
    ]);
    expect(
      all(db, 'SELECT identity_kind,identity_value,kind,set_at FROM contact_identity_kinds ORDER BY identity_kind'),
    ).toEqual([
      { identity_kind: 'email', identity_value: 'a@example.test', kind: 'person', set_at: 1 },
      { identity_kind: 'phone', identity_value: NEW, kind: 'person', set_at: 50 },
    ]);
    expect(
      all(
        db,
        'SELECT identity_kind,identity_value,holder_kind,holder_value FROM contact_shares ORDER BY identity_kind',
      ),
    ).toEqual([
      { identity_kind: 'email', identity_value: 'a@example.test', holder_kind: 'phone', holder_value: NEW },
      { identity_kind: 'phone', identity_value: NEW, holder_kind: 'local', holder_value: 'me-1' },
    ]);
    expect(all(db, 'SELECT identity_value,label FROM contact_share_labels')).toEqual([
      { identity_value: NEW, label: 'Home' },
    ]);
    expect(all(db, 'SELECT anchor_value FROM contact_profiles')).toEqual([{ anchor_value: NEW }]);
    expect(all(db, 'SELECT address FROM contact_own_addresses ORDER BY address')).toEqual([
      { address: NEW },
      { address: 'me@example.test' },
    ]);
    // A derived primary holder is the identity's own; the trigger and the clustering pass keep it.
    expect(all(db, 'SELECT identity_value FROM contact_identity_holders')).toEqual([{ identity_value: OLD }]);
  } finally {
    db.close();
  }
});

it('changes nothing on a second run', () => {
  const db = seeded();
  try {
    rekeyPhoneIdentities(db);
    const dump = () =>
      [
        'contact_decisions',
        'contact_identity_kinds',
        'contact_shares',
        'contact_share_labels',
        'contact_profiles',
        'contact_own_addresses',
      ].map((t) => all(db, `SELECT * FROM ${t} ORDER BY 1`));
    const once = dump();
    rekeyPhoneIdentities(db);
    expect(dump()).toEqual(once);
  } finally {
    db.close();
  }
});
