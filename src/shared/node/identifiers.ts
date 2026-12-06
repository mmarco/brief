/**
 * The one identifier normalizer (increment 12, metadata-aware retrieval).
 *
 * The Contact projection matches cards with it, and the question interpreter's
 * person filters use it (the keyword projection's `search_identifiers`, which
 * also did, was removed with basic-rag-search). Before it, stored values were
 * whatever each source wrote (Apple Mail kept mixed case) while filters used
 * `toE164` and Contacts used `storedPhone`, so the same person could miss.
 *
 * - email: trimmed and lowercased; dots and plus tags are kept (never collapsed).
 * - phone: `storedPhone` from phone.ts (E.164 when valid, else digits).
 * - handle: trimmed, NFC and lowercased.
 *
 * Returns '' when nothing usable remains; callers skip empty values.
 */
import { storedPhone } from './phone';

export type IdentifierKind = 'email' | 'phone' | 'handle';

export function normalizeIdentifier(kind: IdentifierKind, value: string, region: string): string {
  switch (kind) {
    case 'email': {
      const email = value.trim().toLowerCase();
      return email.includes('@') ? email : '';
    }
    case 'phone':
      return storedPhone(value, region);
    case 'handle':
      return value.normalize('NFC').trim().toLowerCase();
  }
}

/**
 * A typed email address, whole text (after trimming). Shared by Search's
 * "don't interpret a lone identifier" check and person resolution.
 */
export function looksLikeEmail(text: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.trim());
}

/** Only phone characters (digits, `+`, parentheses, spaces, dots, dashes). Callers add digit counts. */
export function looksLikePhone(text: string): boolean {
  return /^[+\d() .-]+$/.test(text.trim());
}
