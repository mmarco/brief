/**
 * Names and identity keys for consolidated Contacts (canonical-contact-dedup).
 *
 * Three rules live here and nowhere else:
 *
 * - **The identity of a party.** An email or phone is its normalized value
 *   (`shared/node/identifiers.ts`, which is the one normalizer). A handle that
 *   reads as an email or a phone becomes that identity, so an iMessage Apple
 *   ID and a mail address are one person; anything else stays a handle and is
 *   never equated with an email or phone of the same text.
 * - **The best name.** A card's name beats a name observed in a record, which
 *   beats nothing. A record never renames a card (the standing carry-over),
 *   and a placeholder never replaces a real name (`isPlaceholderName`).
 * - **The name key**, which is the only name form `same-name` evidence may use:
 *   folded, at least two tokens, not generic. Two tokens is what keeps every
 *   "Ana" in a corpus from collapsing into one person.
 */
import { looksLikeEmail, looksLikePhone, normalizeIdentifier } from '../../shared/node/identifiers';
import { phoneDocForms, toE164 } from '../../shared/node/phone';

/** The name Apple Contacts gives a card with no name and no organization. */
export const NO_NAME = '(No name)';
/** The name the Contact projection gives a card that has none at all. */
export const UNNAMED_CARD = '(unnamed card)';

/**
 * A name is a placeholder when it is empty, Apple Contacts' "(No name)", the
 * projection's own "(unnamed card)", or one of the Contact's own identity
 * values in any letter case: a party named by its number or address. A
 * placeholder never replaces a real name and is never `same-name` evidence:
 * "(unnamed card)" folds to two tokens, and read as a name it once merged
 * every nameless card, and the people sharing an address with one, into one
 * Contact (migration 052 clears the names that left behind).
 */
export function isPlaceholderName(name: string, identifierValues: readonly string[]): boolean {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed === NO_NAME || trimmed === UNNAMED_CARD) return true;
  const lower = trimmed.toLowerCase();
  if (identifierValues.some((v) => v.toLowerCase() === lower)) return true;
  // Compare a phone-looking label with the number's own E.164 and national
  // forms. The stored E.164 value supplies country-specific formatting, so a
  // local label does not inherit an unrelated default region.
  if (!looksLikePhone(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7) return false;
  return identifierValues.some(
    (value) => value.startsWith('+') && phoneDocForms(value).some((form) => form.replace(/\D/g, '') === digits),
  );
}

/**
 * NFKD, marks removed, lowercased word tokens: "José" and "jose" fold alike.
 * The one folding rule; `personResolution.ts` re-exports it for the Ask tools.
 */
export function foldTokens(text: string): string[] {
  return (
    text
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLocaleLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/**
 * The words the people resolver matches typed text against, for one identity
 * (read-contacts-through-identities): the folded words of the name observed
 * for it, plus, by kind,
 * - email: the whole address and the folded words of its local part. Domain
 *   words are left out, so typing a company name does not list everyone who
 *   works there;
 * - phone: the digits of each form a person types (E.164, and the national
 *   number with its trunk prefix), via `phoneDocForms`, the one phone owner;
 * - handle: the handle and its folded words;
 * - card: its name only (the card's addresses are identities of their own).
 * Space-delimited and space-padded, so `LIKE '% word%'` is a word prefix.
 */
export function searchKeyFor(identity: IdentityKey, displayName: string | null): string {
  // A placeholder is not a name anyone types: "(No name)" must not match "name".
  const named = displayName !== null && !isPlaceholderName(displayName, []);
  const words = new Set<string>(named ? foldTokens(displayName) : []);
  if (identity.kind === 'email') {
    const address = identity.value.toLowerCase(),
      at = address.indexOf('@');
    words.add(address);
    for (const word of foldTokens(at > 0 ? address.slice(0, at) : address)) words.add(word);
  } else if (identity.kind === 'phone') {
    for (const form of phoneDocForms(identity.value)) {
      const digits = form.replace(/\D/g, '');
      if (digits) words.add(digits);
    }
  } else if (identity.kind === 'handle') {
    words.add(identity.value.toLowerCase());
    for (const word of foldTokens(identity.value)) words.add(word);
  }
  return ` ${[...words].filter((word) => !/\s/.test(word)).join(' ')} `;
}

/**
 * `local` is Brief's own identity for a Contact the user created or gave
 * details to (add-contact-management, D123): no source carries it, and it is
 * never shown as an identity.
 */
export type IdentityKind = 'email' | 'phone' | 'handle' | 'card' | 'local';
export interface IdentityKey {
  kind: IdentityKind;
  value: string;
}

/**
 * Folded names that are never evidence: a household or role word two people
 * can both carry, and the standard machine senders. Single-token names are
 * already excluded by the two-token rule, so these are the multi-word ones.
 */
export const GENERIC_NAME_KEYS: ReadonlySet<string> = new Set([
  'no reply',
  'do not reply',
  'donot reply',
  'no name',
  'not provided',
  'mail delivery subsystem',
  'mail delivery system',
  'mailer daemon',
  'postmaster general',
  'customer service',
  'customer support',
  'customer care',
  'technical support',
  'support team',
  'the team',
  'our team',
  'account services',
  'billing department',
  'human resources',
  'family home',
  'home phone',
  'work phone',
  'mobile phone',
  'main line',
  'front desk',
]);

/** The identity a party or card identifier belongs to, or null when unusable. */
export function identityFor(kind: 'email' | 'phone' | 'handle', value: string, region: string): IdentityKey | null {
  if (kind === 'handle') {
    const raw = value.trim();
    if (looksLikeEmail(raw)) {
      const email = normalizeIdentifier('email', raw, region);
      return email ? { kind: 'email', value: email } : null;
    }
    if (looksLikePhone(raw) && (raw.match(/\d/g)?.length ?? 0) >= 7) {
      const e164 = toE164(raw, region);
      if (e164) return { kind: 'phone', value: e164 };
    }
    const handle = normalizeIdentifier('handle', raw, region);
    return handle ? { kind: 'handle', value: handle } : null;
  }
  const normalized = normalizeIdentifier(kind, value, region);
  return normalized ? { kind, value: normalized } : null;
}

/** The identity node of a card record, so a card with no address still has one. */
export function cardIdentity(recordId: string): IdentityKey {
  return { kind: 'card', value: recordId };
}

/**
 * The folded name usable as `same-name` evidence, or null. `identityValues`
 * are the identity's own values, so a "name" that is really the address is
 * rejected by the placeholder rule.
 */
export function nameKeyFor(name: string | null, identityValues: readonly string[] = []): string | null {
  if (!name) return null;
  if (isPlaceholderName(name, identityValues)) return null;
  const tokens = foldTokens(name);
  if (tokens.length < 2) return null;
  const key = tokens.join(' ');
  return GENERIC_NAME_KEYS.has(key) ? null : key;
}

/** `user`: the name the user gave a Contact (add-contact-management); it outranks every other. */
export type NameSource = 'card' | 'record' | 'none' | 'user';
export interface ObservedName {
  name: string | null;
  source: NameSource;
}

/**
 * Which of two observations names the identity. A card wins over a record
 * whatever their order; between two of the same origin the candidate wins,
 * because it is the more recent sighting. A placeholder never wins.
 */
export function preferName(
  current: ObservedName,
  candidate: ObservedName,
  identityValues: readonly string[] = [],
): ObservedName {
  const usable =
    candidate.name !== null && candidate.name.trim().length > 0 && !isPlaceholderName(candidate.name, identityValues);
  if (!usable) return current;
  if (current.source === 'card' && candidate.source !== 'card') return current;
  return { name: candidate.name!.trim(), source: candidate.source };
}

/** What a Contact with no observed name is called: its own identity. */
export function fallbackTitle(identity: IdentityKey, cardName?: string | null): string {
  if (identity.kind === 'card') return cardName?.trim() || UNNAMED_CARD;
  // A Brief-local identity has no value worth showing; its Contact is named by the user or by another identity.
  if (identity.kind === 'local') return NO_NAME;
  if (identity.kind !== 'phone') return identity.value;
  const digits = identity.value;
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(digits);
  return match ? `(${match[1]}) ${match[2]}-${match[3]}` : digits;
}
