/**
 * The one phone formatter every source goes through
 * (docs/designs/contact-docs.md §4.2).
 *
 *   raw ──strip "(smsfp)"──▶ libphonenumber-js(raw, region) ──isValid()──▶ E.164 ──Brazil: old 8-digit mobile──▶ 9-digit form
 *                                                              │                (full metadata decides)
 *                                                              └─ no ──▶ digits only, leading + kept
 *
 * Before this, Apple Contacts stored the local form (`5085551234`) and iMessage
 * stored E.164 (`+15085551234`), so the same number never matched across
 * sources. `isValid()` is not optional (D20.1): read with a US region, the
 * Brazilian local number `11912345678` parses as `+11912345678`, which is not a
 * real number. A number that fails is stored as its digits, and different
 * numbers can share digits (`555-1234` in two area codes), so consolidation
 * never merges two contacts on a digits-only value (src/index/consolidate.ts).
 * Import still joins an exact match on one.
 *
 * The region is the Mac's (`app.getLocaleCountryCode()` in main), passed in by
 * the caller. An empty region parses only numbers that start with `+`.
 */

import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { parsePhoneNumberFromString as parseWithFullMetadata } from 'libphonenumber-js/max';

/** An old 8-digit Brazilian mobile: +55, a two-digit area code, 8 digits starting 6–9. */
const BR_OLD_MOBILE = /^\+55([1-9][1-9])([6-9]\d{7})$/;

/**
 * Brazil added a ninth digit to every mobile (finished 2016); WhatsApp keeps
 * the old form for numbers registered before it (normalize-br-mobile-ninth-digit).
 * The 9-digit form is used when the full metadata calls it a valid mobile and
 * the old form not valid, so a fixed line or a still-valid 8-digit number is
 * never changed (D20.1).
 */
function withNinthDigit(e164: string): string {
  const old = BR_OLD_MOBILE.exec(e164);
  if (!old) return e164;
  const current = `+55${old[1]}9${old[2]}`;
  const full = parseWithFullMetadata(current);
  if (!full?.isValid() || full.getType() !== 'MOBILE') return e164;
  return parseWithFullMetadata(e164)?.isValid() ? e164 : current;
}

/**
 * The older forms a source row may still hold for a stored phone (normalize-br-mobile-ninth-digit): the 8-digit
 * Brazilian mobile `withNinthDigit` rewrites into it. Re-keying moved only Contact rows; a source row (a WhatsApp chat
 * member, a Messages participant) keeps its old value until the source writes it again. Each form is checked through
 * `storedPhone`, so this names exactly the values the formatter maps to `stored`, and lets a reader match them through
 * an index instead of `stored_phone()` on the column.
 */
export function legacyPhoneForms(stored: string): string[] {
  const nine = /^\+55([1-9][1-9])9(\d{8})$/.exec(stored);
  if (!nine) return [];
  const old = `+55${nine[1]}${nine[2]}`;
  return BR_OLD_MOBILE.test(old) && storedPhone(old, '') === stored ? [old] : [];
}

/** imsg appends a parenthetical to some SMS handles, e.g. `+16174318466(smsfp)`. */
const TRAILING_PARENTHETICAL = /\s*\([^()]*\)\s*$/;

function regionOrUndefined(region: string): CountryCode | undefined {
  const upper = region.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? (upper as CountryCode) : undefined;
}

function stripSuffix(raw: string): string {
  return raw.replace(TRAILING_PARENTHETICAL, '').trim();
}

/** E.164 for a valid number, or null. Never throws. */
export function toE164(raw: string, region: string): string | null {
  const text = stripSuffix(raw);
  if (text.length === 0) return null;
  try {
    const parsed = parsePhoneNumberFromString(text, regionOrUndefined(region));
    return parsed && parsed.isValid() ? withNinthDigit(parsed.number) : null;
  } catch {
    return null;
  }
}

/**
 * The stored form of a phone, used for lookups: E.164 when
 * valid, otherwise the digits with a leading `+` kept. Empty when the input has
 * no digits at all.
 */
export function storedPhone(raw: string, region: string): string {
  const e164 = toE164(raw, region);
  if (e164 !== null) return e164;
  const text = stripSuffix(raw);
  const digits = text.replace(/\D/g, '');
  if (digits.length === 0) return '';
  return text.startsWith('+') ? `+${digits}` : digits;
}

/** A stored phone as people read it: "+1 415 555 0100"; anything that does not parse, as stored. Never throws. */
export function phoneLabel(stored: string): string {
  try {
    return parsePhoneNumberFromString(stored)?.formatInternational() ?? stored;
  } catch {
    return stored;
  }
}

/**
 * How a stored phone is written into a contact document, so every way a person
 * types it finds them in search (D12): `+15085551234`, `(508) 555-1234` (a
 * hyphenated term becomes an exact phrase in qmd) and `5085551234` (a digit run
 * becomes a prefix term). A value that is not valid E.164 is written as stored.
 */
export function phoneDocForms(stored: string): string[] {
  if (!stored.startsWith('+')) return [stored];
  try {
    const parsed = parsePhoneNumberFromString(stored);
    if (!parsed || !parsed.isValid()) return [stored];
    const national = parsed.formatNational();
    // The digits of the national format, trunk prefix included (`02079460018` in the UK), as people type them.
    return [...new Set([parsed.number, national, national.replace(/\D/g, '')])];
  } catch {
    return [stored];
  }
}
