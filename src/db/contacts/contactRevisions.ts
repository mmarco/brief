/**
 * The stale-detection pieces Contact writes share (complete-uat-ws04, D3): a
 * digest of the identity's holders and of the Contact's local profiles. Name
 * review (contactNameReviews.ts) and Reset/Delete (contactProfiles.ts) both
 * read them; they live here so neither module imports the other.
 */
import { createHash } from 'node:crypto';
import type { ContactIdentityKey } from '../../shared/web/contactComposition';
import type { Db } from '../index';
import { stmt } from '../statements';

export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function heldIdentity(db: Db, identity: ContactIdentityKey): Array<{ contact_id: string; shared: number }> {
  return stmt(
    db,
    `SELECT contact_id,shared FROM contact_identity_holders
     WHERE identity_kind=? AND identity_value=? ORDER BY contact_id,shared`,
  ).all(identity.kind, identity.value) as Array<{ contact_id: string; shared: number }>;
}

export function holderFingerprint(db: Db, identity: ContactIdentityKey): string {
  return digest(heldIdentity(db, identity));
}

export function localProfileRevision(db: Db, contactId: string): string {
  const rows = stmt(
    db,
    `SELECT p.local_id,p.name,p.known_by_user,p.attention_override,p.relationship,p.hidden,p.updated_at
     FROM contact_identity_holders h JOIN contact_profiles p ON p.local_id=h.identity_value
     WHERE h.contact_id=? AND h.identity_kind='local' ORDER BY p.local_id`,
  ).all(contactId);
  return digest(rows);
}
