/**
 * Classify an iMessage handle for entity resolution
 * (docs/designs/contact-docs.md §4.2, §4.7).
 *
 *   +14155551234          iMessage with an E.164 phone      → phone
 *   (415) 555-1234        SMS via iPhone relay, local form  → phone, read with the Mac's region
 *   +16174318466(smsfp)   SMS handle with an imsg suffix    → phone, suffix stripped
 *   alice@example.com     iMessage-via-email                → email, lowercased
 *   anything else                                           → unknown, handle kept as is
 *
 * Phones go through the one formatter, src/shared/node/phone.ts, so the value
 * handed to findContactsByPhone and stored as the handle identifier is exactly
 * what upsertContact stores for the same number from any other source. This
 * module used to carry its own US-only rules (10 digits → +1), which is how
 * the same number came to be stored two ways.
 */

import { toE164 } from '../../shared/node/phone.js';

export type NormalizedHandle =
  | { kind: 'phone'; value: string } // E.164, leading "+"
  | { kind: 'email'; value: string } // lowercase
  | { kind: 'unknown'; value: string }; // original

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeHandleToE164(handle: string, region: string): NormalizedHandle {
  const trimmed = handle.trim();
  if (trimmed.length === 0) return { kind: 'unknown', value: handle };

  // Email path takes precedence: a local part that starts with digits would
  // otherwise read as a phone number.
  if (EMAIL_RE.test(trimmed)) {
    return { kind: 'email', value: trimmed.toLowerCase() };
  }

  const e164 = toE164(trimmed, region);
  return e164 ? { kind: 'phone', value: e164 } : { kind: 'unknown', value: handle };
}
