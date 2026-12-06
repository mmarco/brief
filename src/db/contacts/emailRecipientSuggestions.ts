/**
 * A mail composer's recipient suggestions (edit-email-recipients D5): the email identities Brief already holds from
 * contact cards and held mail, matched by address, observed name, the Contact's name or the folded search key. Local
 * reads only; no account scoping, because an address is the same person whatever account sends to it.
 */
import type { Db } from '../index';
import { cleanTextOrNull } from '../source/inspectionHelpers';
import { contactName } from '../../shared/web/sourceInspection';
import type { EmailRecipientQuery, EmailRecipientSuggestion } from '../../shared/web/emailCompose';
import { foldTokens } from './contactIdentityNames';
import { contactHiddenSql } from './contactProfiles';
import { contactByIdentity } from './recordContacts';

export const EMAIL_RECIPIENT_SUGGESTION_LIMIT = 8;

const foldRegistered = new WeakSet<Db>();
/** SQL `email_recipient_fold(text)`: a name folded as the search key folds it (foldTokens), so "Émile" reads "emile". */
function foldSql(db: Db): void {
  if (foldRegistered.has(db)) return;
  db.function('email_recipient_fold', { deterministic: true }, (text: unknown) =>
    typeof text === 'string' ? foldTokens(text).join(' ') : null,
  );
  foldRegistered.add(db);
}

/**
 * Up to 8 suggestions for `query`, persons before services, then those whose name or address starts with the text,
 * then by name and address. An address in `exclude` (any letter case) is left out, and so is an address only a hidden
 * Contact holds, as People leaves it out.
 */
export function emailRecipientSuggestions(db: Db, request: EmailRecipientQuery): EmailRecipientSuggestion[] {
  if (request.query.length > 256 || request.exclude.length > 200) throw new Error('invalid-email-recipient-query');
  const query = request.query.trim().toLowerCase();
  if (query.length < 2) return [];
  // The search key holds the folded name words and the whole address (searchKeyFor), so folded text finds "José" as
  // "jose". A key the upgrade fill has not written yet falls back to the observed name.
  const folded = foldTokens(query).join(' ');
  // Email identities are stored lowercase (normalizeIdentifier), so the address is compared as it is. Names are
  // compared folded, as the search key holds them. Every test reads only columns of the identity row; the Contact's
  // name is folded once per Contact, not once per identity.
  foldSql(db);
  const rows = db
    .prepare(
      `WITH named AS (SELECT id FROM contacts WHERE @folded<>'' AND instr(email_recipient_fold(display_name),@folded)>0)
    SELECT i.identity_value address,i.display_name name,i.entity_kind kind,
     (SELECT display_name FROM contacts WHERE id=i.contact_id) contact_name
    FROM contact_identities i
    WHERE i.identity_kind='email'
     AND (instr(i.identity_value,@query)>0
      OR (i.search_key IS NOT NULL AND @folded<>'' AND instr(i.search_key,@folded)>0)
      OR (i.search_key IS NULL AND @folded<>'' AND instr(email_recipient_fold(i.display_name),@folded)>0)
      OR i.contact_id IN named)
     AND i.identity_value NOT IN (SELECT value FROM json_each(@exclude))
     AND EXISTS(SELECT 1 FROM contact_identity_holders h JOIN contacts hc ON hc.id=h.contact_id
      WHERE h.identity_kind=i.identity_kind AND h.identity_value=i.identity_value AND NOT ${contactHiddenSql('hc')})
    ORDER BY i.entity_kind='service',
     CASE WHEN substr(i.identity_value,1,length(@query))=@query
      OR (@folded<>'' AND (substr(email_recipient_fold(i.display_name),1,length(@folded))=@folded
       OR substr(email_recipient_fold(contact_name),1,length(@folded))=@folded)) THEN 0 ELSE 1 END,
     contact_name COLLATE NOCASE,i.identity_value
    LIMIT ${EMAIL_RECIPIENT_SUGGESTION_LIMIT}`,
    )
    .all({
      query,
      folded,
      exclude: JSON.stringify(request.exclude.map((address) => address.toLowerCase())),
    }) as Array<{ address: string; name: string | null; kind: EmailRecipientSuggestion['kind'] }>;
  // Named as Inbox names a party: a verified Contact's name, else the name seen with the address.
  return rows.map((row) => {
    const contact = contactByIdentity(db, row.address);
    return {
      address: row.address,
      name: contactName(contact) ?? cleanTextOrNull(row.name),
      contactId: contact?.id ?? null,
      kind: row.kind,
    };
  });
}
