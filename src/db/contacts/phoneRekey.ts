/**
 * normalize-br-mobile-ninth-digit D3: carry the user's own rows from a phone's
 * old form to the one the formatter writes now, before Contacts are re-derived.
 * contact_identity_holders is derived (066 triggers, clustering from
 * contact_shares) and is left alone. Runs once, in the recipe's invalidation
 * transaction; a second run finds nothing to map.
 */
import type { Db } from '../index';
import { storedPhone } from '../../shared/node/phone';
import { hasContactManagement } from './contactIdentities';

const rekey = (value: string): string => storedPhone(value, '') || value;
type Side = { kind: string; value: string };
const mapped = (s: Side): Side => (s.kind === 'phone' ? { kind: s.kind, value: rekey(s.value) } : s);
const before = (a: Side, b: Side): boolean => a.kind < b.kind || (a.kind === b.kind && a.value < b.value);

export function rekeyPhoneIdentities(db: Db): void {
  rekeyDecisions(db);
  rekeyNewestWins(db, 'contact_identity_kinds', 'kind', 'set_at');
  // Historical migration fixtures run the Contact pass before 066 (shares, labels, profiles) and 040 (own addresses).
  if (hasContactManagement(db)) {
    rekeyNewestWins(db, 'contact_share_labels', 'label', 'updated_at');
    rekeyShares(db);
    rekeyAnchors(db);
  }
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_own_addresses'").get())
    rekeyOwnAddresses(db);
}

/** Split and merge decisions: both sides, re-sorted (CHECK a<b); a pair that became one number is dropped; the newer decision wins. */
function rekeyDecisions(db: Db): void {
  const rows = db
    .prepare(
      "SELECT a_kind,a_value,b_kind,b_value,decision,created_at FROM contact_decisions WHERE a_kind='phone' OR b_kind='phone'",
    )
    .all() as Array<{
    a_kind: string;
    a_value: string;
    b_kind: string;
    b_value: string;
    decision: string;
    created_at: number;
  }>;
  const drop = db.prepare('DELETE FROM contact_decisions WHERE a_kind=? AND a_value=? AND b_kind=? AND b_value=?');
  const put = db.prepare(
    `INSERT INTO contact_decisions(a_kind,a_value,b_kind,b_value,decision,created_at) VALUES(?,?,?,?,?,?)
     ON CONFLICT(a_kind,a_value,b_kind,b_value) DO UPDATE SET decision=excluded.decision,created_at=excluded.created_at
     WHERE excluded.created_at>contact_decisions.created_at`,
  );
  for (const d of rows) {
    const a = mapped({ kind: d.a_kind, value: d.a_value }),
      b = mapped({ kind: d.b_kind, value: d.b_value });
    if (a.value === d.a_value && b.value === d.b_value) continue;
    drop.run(d.a_kind, d.a_value, d.b_kind, d.b_value);
    if (a.kind === b.kind && a.value === b.value) continue;
    const [x, y] = before(a, b) ? [a, b] : [b, a];
    put.run(x.kind, x.value, y.kind, y.value, d.decision, d.created_at);
  }
}

/** A table keyed on one identity with one user value: the person-or-service kind, a shared identity's label. The newer value wins. */
function rekeyNewestWins(
  db: Db,
  table: 'contact_identity_kinds' | 'contact_share_labels',
  column: 'kind' | 'label',
  time: 'set_at' | 'updated_at',
): void {
  const rows = db
    .prepare(`SELECT identity_value,${column} value,${time} at FROM ${table} WHERE identity_kind='phone'`)
    .all() as Array<{ identity_value: string; value: string; at: number }>;
  const drop = db.prepare(`DELETE FROM ${table} WHERE identity_kind='phone' AND identity_value=?`);
  const put = db.prepare(
    `INSERT INTO ${table}(identity_kind,identity_value,${column},${time}) VALUES('phone',?,?,?)
     ON CONFLICT(identity_kind,identity_value) DO UPDATE SET ${column}=excluded.${column},${time}=excluded.${time}
     WHERE excluded.${time}>${table}.${time}`,
  );
  for (const row of rows) {
    const value = rekey(row.identity_value);
    if (value === row.identity_value) continue;
    drop.run(row.identity_value);
    put.run(value, row.value, row.at);
  }
}

/** Shares: the shared identity and a phone holder. */
function rekeyShares(db: Db): void {
  const rows = db
    .prepare(
      "SELECT identity_kind,identity_value,holder_kind,holder_value,created_at FROM contact_shares WHERE identity_kind='phone' OR holder_kind='phone'",
    )
    .all() as Array<{
    identity_kind: string;
    identity_value: string;
    holder_kind: string;
    holder_value: string;
    created_at: number;
  }>;
  const drop = db.prepare(
    'DELETE FROM contact_shares WHERE identity_kind=? AND identity_value=? AND holder_kind=? AND holder_value=?',
  );
  const put = db.prepare(
    'INSERT OR IGNORE INTO contact_shares(identity_kind,identity_value,holder_kind,holder_value,created_at) VALUES(?,?,?,?,?)',
  );
  for (const s of rows) {
    const identity = mapped({ kind: s.identity_kind, value: s.identity_value }),
      holder = mapped({ kind: s.holder_kind, value: s.holder_value });
    if (identity.value === s.identity_value && holder.value === s.holder_value) continue;
    drop.run(s.identity_kind, s.identity_value, s.holder_kind, s.holder_value);
    // A number held by its own other form is one number: nothing is shared.
    if (identity.kind === holder.kind && identity.value === holder.value) continue;
    put.run(identity.kind, identity.value, holder.kind, holder.value, s.created_at);
  }
}

/** The user's details anchored to a phone. */
function rekeyAnchors(db: Db): void {
  const rows = db
    .prepare("SELECT local_id,anchor_value FROM contact_profiles WHERE anchor_kind='phone'")
    .all() as Array<{ local_id: string; anchor_value: string }>;
  const update = db.prepare('UPDATE contact_profiles SET anchor_value=? WHERE local_id=?');
  for (const p of rows) {
    const value = rekey(p.anchor_value);
    if (value !== p.anchor_value) update.run(value, p.local_id);
  }
}

/** Own addresses: only E.164 phones carry a leading +. */
function rekeyOwnAddresses(db: Db): void {
  const rows = db
    .prepare("SELECT address FROM contact_own_addresses WHERE address GLOB '+*'")
    .pluck()
    .all() as string[];
  const drop = db.prepare('DELETE FROM contact_own_addresses WHERE address=?');
  const put = db.prepare('INSERT OR IGNORE INTO contact_own_addresses(address) VALUES(?)');
  for (const address of rows) {
    const value = rekey(address);
    if (value === address) continue;
    drop.run(address);
    put.run(value);
  }
}
