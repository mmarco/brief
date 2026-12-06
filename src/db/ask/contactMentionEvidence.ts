import type { Db } from '../index.js';
import { accountModeSql } from '../accountMode.js';
import { resolveContactId } from '../contacts/contactClustering.js';
import { contactNameOwners } from '../contacts/contactEvidenceOwners.js';
import { contactRecognitionOf, officialContactDisplayName } from '../contacts/contactRecognition.js';
import { sourceEligibleSql } from '../source/sourceRetrieval.js';

export function contactMentionId(db: Db, requested: string): string | null {
  const id = resolveContactId(db, requested);
  return db.prepare('SELECT 1 FROM contacts WHERE id=?').get(id) ? id : null;
}

/** Read the official name and its source visibility in the same dispatch snapshot. */
export function contactMentionIdentity(db: Db, requested: string) {
  return db.transaction(() => {
    const contactId = resolveContactId(db, requested);
    const row = db
      .prepare<[string], { display_name: string }>('SELECT display_name FROM contacts WHERE id=?')
      .get(contactId);
    if (!row) return null;
    const recognition = contactRecognitionOf(db, [contactId]).get(contactId);
    const name = officialContactDisplayName(db, contactId, row.display_name, recognition);
    const owners = contactNameOwners(db, contactId, row.display_name, recognition);
    if (!owners.length) return { contactId, name };

    const mode = accountModeSql(db, 'r.account_id');
    const visible = db
      .prepare(
        `
      SELECT count(*) FROM json_each(?) j
      JOIN source_records r ON r.id=j.value
      JOIN source_connections c ON c.account_id=r.account_id
      WHERE ${sourceEligibleSql('r', 'c', 'active', db)}
        AND ${sourceEligibleSql('r', 'c', 'retrieval', db)}${mode ? ` AND ${mode.sql}` : ''}
    `,
      )
      .pluck()
      .get(JSON.stringify(owners), ...(mode?.params ?? []));
    return { contactId, name: visible === owners.length ? name : null };
  })();
}
