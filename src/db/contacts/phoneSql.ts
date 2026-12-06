/**
 * `stored_phone(value)` in SQL: a stored E.164 in the one formatter's current
 * form (normalize-br-mobile-ninth-digit), so a join from a value a source
 * stored before a formatter change still meets its identity. Anything that is
 * not an E.164 comes back unchanged. Registered once per connection.
 */
import type { Db } from '../index';
import { storedPhone } from '../../shared/node/phone';

const registered = new WeakSet<Db>();

export function withStoredPhoneSql(db: Db): Db {
  if (!registered.has(db)) {
    db.function('stored_phone', { deterministic: true }, (value: unknown) =>
      typeof value === 'string' && value.startsWith('+') ? storedPhone(value, '') || value : value,
    );
    registered.add(db);
  }
  return db;
}
