/**
 * Keyed pseudonyms and the time shift of the personal fixture (add-personal-test-profiles design D5).
 *
 * Every output is a function of the 32-byte key of `personal/key`, the kind and the normalized input (HMAC-SHA256),
 * so one person gets one substitute in every table, and the output is useless for reversal without the key. Kinds
 * with a small output space (names, labels, phone numbers) also keep a registry of the outputs that they gave,
 * so two inputs never share one output: a key column stays unique. The registry makes the output of a colliding input
 * depend on the order of the calls; the anonymize step walks tables in a fixed order, so one sample and one key give
 * one fixture.
 *
 * Forms:
 * - email: `<local>@d<domain>.example.com`. One input domain gives one pseudonym domain, so colleagues stay colleagues.
 * - phone: `+1 NPA 555-01XX` in E.164 (`+1NPA55501XX`). NANPA reserves 555-0100 to 555-0199 for fictional use in
 *   every area code. NPA runs over 201 to 989 with a middle digit of 0 to 8 and without the N11 codes: 712 area codes,
 *   so 71,200 distinct numbers. A build that needs more stops (PseudonymRefusal) instead of reusing a number.
 * - name: one synthetic capitalized word per word of the input (at most 4), from fixed syllables.
 * - opaque (provider ids, hashes, keys): the same length, separators and alphabet class (digits, hex, letters, case)
 *   per part, through a keyed format-preserving permutation (a Feistel network), so two parts never share an output. The
 *   constant ids of PROVIDER_CONSTANTS stay. Parts of 1 or 2 characters and the structural parts in STRUCTURE_PARTS stay, so a Teams or WhatsApp
 *   address keeps its form. The digits of a WhatsApp phone address get the phone pseudonym. A Slack time stamp
 *   (`1700000000.000100`) is a time and gets the time shift.
 * - url: `https://example.invalid/` with the same path depth and file extension; `mailto:` and `tel:` targets get the
 *   email and phone forms.
 */
import { createCipheriv, createHmac, type Cipheriv } from 'node:crypto';
import { storedPhone } from '../../src/shared/node/phone';
import { SLACKBOT_USER_ID } from '../../src/shared/web/slack';
import { TEAMS_NOTES_ID } from '../../src/shared/web/teamsSource';
import { foldTokens } from '../../src/db/contacts/contactIdentityNames';
import { historyStream, streamConversation } from '../../src/source/teamsHistoryStreams';
import type { PseudonymKind } from './columnClasses';

export class PseudonymRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PseudonymRefusal';
  }
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const ZERO_IV = Buffer.alloc(16);
const ZERO_BLOCK = Buffer.alloc(256);
/** Parts of opaque ids that the cache holds before it starts again. */
const PART_CACHE = 200_000;
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const HEX_LETTERS = 'abcdef';
const DIGITS = '0123456789';
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** Parts of an opaque id that stay as they are: the structure of provider addresses, never a personal value. */
export const STRUCTURE_PARTS: ReadonlySet<string> = new Set([
  'thread',
  // A Google Contacts key is `people/<id>` (src/source/payloads/google-contacts.ts checks the form).
  'people',
  'skype',
  'orgid',
  'live',
  'teamsvisitor',
  'tacv2',
  'spaces',
  'meeting',
  'whatsapp',
  'net',
  'lid',
  'broadcast',
  'newsletter',
  'status',
  'unq',
  'gbl',
]);

/**
 * Whole ids that the providers give to their own fixed objects, the same in every account: the default and trash
 * folders of Apple Notes, the Slackbot user and the Teams chat with oneself (the app reads the last two by these ids).
 * They name no person, and they stay as whole values only, so that a table and a JSON key that hold one still agree.
 * The other fixed ids stay by their own rules: WhatsApp's `status@broadcast` and `0@s.whatsapp.net` by
 * STRUCTURE_PARTS, Gmail's system labels by the `mailLabel` kind. The leak check (leakCheck.ts) takes a value that
 * the opaque rule keeps, and a whole word that is one of these ids in any letter case, as no evidence.
 */
export const PROVIDER_CONSTANTS: readonly string[] = [
  'DefaultFolder-CloudKit',
  'TrashFolder-CloudKit',
  SLACKBOT_USER_ID,
  TEAMS_NOTES_ID,
];
const PROVIDER_CONSTANT_SET: ReadonlySet<string> = new Set(PROVIDER_CONSTANTS);

/** A deterministic byte stream from the key and a seed: AES-256-CTR under a key that HMAC derives from the seed. */
export class KeyedStream {
  private readonly cipher: Cipheriv;
  private block = Buffer.alloc(0);
  private at = 0;
  constructor(key: Buffer, seed: string) {
    this.cipher = createCipheriv('aes-256-ctr', createHmac('sha256', key).update(seed).digest(), ZERO_IV);
  }
  byte(): number {
    if (this.at >= this.block.length) {
      this.block = this.cipher.update(ZERO_BLOCK);
      this.at = 0;
    }
    return this.block[this.at++]!;
  }
  /** A number in [0, n) for n up to 65536. */
  below(n: number): number {
    if (n <= 256) return Math.floor((this.byte() / 256) * n);
    return Math.floor((((this.byte() << 8) | this.byte()) / 65536) * n);
  }
  pick<T>(list: readonly T[]): T {
    return list[this.below(list.length)]!;
  }
}

const CONSONANTS = 'bcdfghjklmnprstvz';
const VOWELS = 'aeiou';
const CONSONANT_COUNT = CONSONANTS.length;
const VOWEL_COUNT = VOWELS.length;

/** A pronounceable lowercase word of exactly `length` letters. */
export function syllableWord(stream: KeyedStream, length: number): string {
  let out = '';
  let vowel = stream.below(3) === 0;
  while (out.length < length) {
    out += vowel ? VOWELS[stream.below(VOWEL_COUNT)] : CONSONANTS[stream.below(CONSONANT_COUNT)];
    vowel = !vowel;
  }
  return out;
}

const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** The time shift of one fixture: a whole number of weeks back, from 1 to 52, keyed. */
export class TimeShift {
  readonly offsetMs: number;
  readonly offsetDays: number;
  constructor(key: Buffer) {
    const weeks = 1 + (createHmac('sha256', key).update('time-shift').digest().readUInt32BE(0) % 52);
    this.offsetMs = -weeks * WEEK_MS;
    this.offsetDays = -weeks * 7;
  }

  /** A number by its magnitude: seconds, milliseconds or microseconds since 1970. Other numbers stay. */
  number(value: number): number {
    const size = Math.abs(value);
    if (size >= 1e8 && size < 1e11) return value + this.offsetMs / 1000;
    if (size >= 1e11 && size < 1e14) return value + this.offsetMs;
    if (size >= 1e14 && size < 1e17) return value + this.offsetMs * 1000;
    return value;
  }

  private date(ymd: string, separator: string): string {
    const [y, m, d] =
      ymd.split(separator).length === 3 ? ymd.split(separator) : [ymd.slice(0, 4), ymd.slice(4, 6), ymd.slice(6, 8)];
    const shifted = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)) + this.offsetDays * DAY_MS);
    return shifted.toISOString().slice(0, 10).replace(/-/g, separator);
  }

  /**
   * A time written as text, in its own form, or null when the text is no known time form. The forms: an integer of
   * 10, 13, 16 or 19 digits (seconds, milliseconds, microseconds, nanoseconds), a Slack time stamp, an ISO date or
   * date-time, and the basic iCalendar date or date-time. The offset is whole days, so only the date part changes.
   */
  text(value: string): string | null {
    const s = value.trim();
    let m: RegExpExecArray | null;
    if ((m = /^(-?)(\d{10}|\d{13}|\d{16}|\d{19})$/.exec(s))) {
      const scale = { 10: 1n, 13: 1000n, 16: 1_000_000n, 19: 1_000_000_000n }[m[2]!.length as 10 | 13 | 16 | 19];
      return (BigInt(s) + (BigInt(this.offsetMs) * scale) / 1000n).toString();
    }
    if ((m = /^(\d{9,10})\.(\d{6})$/.exec(s))) return `${Number(m[1]) + this.offsetMs / 1000}.${m[2]}`;
    if ((m = /^(\d{4}-\d{2}-\d{2})((?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)$/.exec(s)))
      return `${this.date(m[1]!, '-')}${m[2]}`;
    if ((m = /^(\d{8})((?:T\d{6}Z?)?)$/.exec(s))) return `${this.date(m[1]!, '')}${m[2]}`;
    return null;
  }
}

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
const PHONE_CHARS_RE = /^\+?[\d() .\-/]+$/;

export function looksLikeAddress(value: string): boolean {
  return EMAIL_RE.test(value);
}
export function looksLikePhoneNumber(value: string): boolean {
  return PHONE_CHARS_RE.test(value) && (value.match(/\d/g)?.length ?? 0) >= 7;
}
const looksLikeUrl = (value: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(value);

/** The parts of an opaque id: runs of letters and digits, and the separators between them. */
const PARTS_RE = /[A-Za-z0-9]+|[^A-Za-z0-9]+/g;
const PHONE_JID_RE = /(\d{6,15})@(s\.whatsapp\.net|c\.us)\b/g;

const NPA_COUNT = 712;
const PHONE_CAPACITY = NPA_COUNT * 100;
const NPAS: readonly number[] = (() => {
  const out: number[] = [];
  for (let n = 2; n <= 9; n++)
    for (let x = 0; x <= 8; x++) for (let y = 0; y <= 9; y++) if (!(x === 1 && y === 1)) out.push(n * 100 + x * 10 + y);
  return out;
})();

/** One-pixel images for a `data:` URI of the same media type (made with sharp). */
const DATA_URI_IMAGES: Readonly<Record<string, string>> = {
  'image/png':
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWP4//8/AAX+Av5Y8msOAAAAAElFTkSuQmCC',
  'image/gif': 'R0lGODlhAQABAIAAAExpcf///yH5BAUAAAAALAAAAAABAAEAAAICTAEAOw==',
  'image/webp': 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/vz0AAA=',
  'image/jpeg':
    '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKpAB//Z',
  'image/svg+xml': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>').toString('base64'),
};
/** The link schemes that the link rule keeps; any other scheme becomes `https`. */
export const KEPT_URL_SCHEMES: readonly string[] = [
  'http',
  'https',
  'ftp',
  'webcal',
  'slack',
  'msteams',
  'whatsapp',
  'message',
  'obsidian',
  'mailto',
  'tel',
  'cid',
  'data',
];

/** The run markers of the Teams history read (src/db/teams/store.ts putRunMarker): Brief's own names. */
const TEAMS_RUN_MARKERS: ReadonlySet<string> = new Set(['read-safety', 'history-pass']);

export interface PseudonymOptions {
  /** The region of numbers without a country code (the profile's phone region); default US. */
  region?: string;
}

export class Pseudonymizer {
  readonly time: TimeShift;
  private readonly region: string;
  /** Registry of the small spaces: output -> input, per space. */
  private readonly taken = new Map<string, Map<string, string>>();
  /** Cache of the registry kinds: input -> output, per space. */
  private readonly given = new Map<string, Map<string, string>>();
  /** The round cipher of the opaque permutation (AES-256-ECB under a key derived from the fixture key). */
  private readonly rounds: Cipheriv;
  private readonly tweaks = new Map<string, Buffer>();
  private readonly partCache = new Map<string, string>();

  constructor(
    private readonly key: Buffer,
    options: PseudonymOptions = {},
  ) {
    this.time = new TimeShift(key);
    this.rounds = createCipheriv('aes-256-ecb', this.hmac('fpe-key', ''), null).setAutoPadding(false);
    this.region = options.region ?? 'US';
  }

  private hmac(label: string, input: string): Buffer {
    return createHmac('sha256', this.key).update(`${label}\u0000${input}`).digest();
  }
  private base32(label: string, input: string, length: number): string {
    const bytes = this.hmac(label, input);
    let out = '';
    for (let i = 0; out.length < length; i++) out += BASE32[bytes[i % bytes.length]! % 32];
    return out;
  }
  /** A keyed byte stream for one seed, for the text rule of shapeText.ts. */
  stream(label: string, input: string): KeyedStream {
    return new KeyedStream(this.key, `${label}\u0000${input}`);
  }

  /**
   * Gives `input` one output of `space`; `make(attempt)` proposes an output for each attempt. An output that another
   * input of the space holds, or that `reject` refuses, makes the next attempt.
   */
  private unique(
    space: string,
    input: string,
    make: (attempt: number) => string,
    reject?: (out: string) => boolean,
  ): string {
    const given = this.given.get(space) ?? new Map<string, string>();
    this.given.set(space, given);
    const known = given.get(input);
    if (known !== undefined) return known;
    const taken = this.taken.get(space) ?? new Map<string, string>();
    this.taken.set(space, taken);
    for (let attempt = 0; attempt < 10_000; attempt++) {
      const out = make(attempt);
      const holder = taken.get(out);
      if ((holder === undefined || holder === input) && !reject?.(out)) {
        taken.set(out, input);
        given.set(input, out);
        return out;
      }
    }
    throw new PseudonymRefusal(`The pseudonym space ${space} is full.`);
  }

  /** The substitute of `input` for `kind`. Empty text stays empty. */
  value(kind: PseudonymKind, input: string): string {
    if (input === '') return input;
    switch (kind) {
      case 'name':
        return this.name(input);
      case 'nameKey':
        return foldTokens(this.name(input)).join(' ');
      case 'email':
        return this.email(input);
      case 'phone':
        return this.phone(input);
      case 'handle':
        return this.handle(input);
      case 'opaque':
        return this.opaque(input);
      case 'label':
        return this.label(input);
      case 'domain':
        return this.domain(input);
      case 'url':
        return this.url(input);
      case 'auto':
        return this.auto(input);
      case 'mailLabel':
        return /^[A-Z][A-Z0-9_]*$/.test(input) ? input : this.opaque(input);
      case 'teamsStream':
        return this.teamsStream(input);
    }
  }

  /**
   * A Teams checkpoint stream (src/db/teams/store.ts): a run marker stays; `history:<conversation id>` keeps its prefix
   * and the id gets the opaque pseudonym of the conversation column, so the checkpoint join of teamsSourceAccounts.ts
   * still matches. Any other stream is a conversation id and gets the same opaque pseudonym.
   */
  private teamsStream(input: string): string {
    if (TEAMS_RUN_MARKERS.has(input)) return input;
    const conversation = streamConversation(input);
    return conversation === null ? this.opaque(input) : historyStream(this.opaque(conversation));
  }

  /** The substitute of an identity value whose kind another column gives (contact and participant identities). */
  identity(identityKind: string | null, input: string): string {
    switch (identityKind) {
      case 'card':
      case 'local':
      case 'record':
        return input; // Brief's own ids.
      case 'email':
        return this.value('email', input);
      case 'phone':
        return this.value('phone', input);
      case 'handle':
        return this.value('handle', input);
      case 'native':
        return this.value('opaque', input);
      case 'url':
        return this.value('url', input);
      default:
        return this.value('auto', input);
    }
  }

  private auto(input: string): string {
    const s = input.trim();
    if (/^(mailto|tel):/i.test(s) || looksLikeUrl(s)) return this.url(s);
    const inner = /^<(.*)>$/.exec(s)?.[1] ?? s;
    if (looksLikeAddress(inner)) return this.email(input);
    if (looksLikePhoneNumber(s)) return this.phone(s);
    return this.opaque(input);
  }

  private email(input: string): string {
    // Surrounding spaces go; a `mailto:` prefix and angle brackets stay around the substitute.
    const match = /^\s*(mailto:)?(<?)(.*?)(>?)\s*$/i.exec(input)!;
    const [, mailto = '', open = '', address = '', close = ''] = match;
    const normalized = address.trim().toLowerCase();
    const at = normalized.lastIndexOf('@');
    if (at <= 0) return this.opaque(input);
    const local = `p${this.base32('email', normalized, 11)}`;
    return `${mailto ? 'mailto:' : ''}${open}${local}@${this.domain(normalized.slice(at + 1))}${close}`;
  }

  private domain(input: string): string {
    const normalized = input.trim().toLowerCase().replace(/^@/, '');
    return `d${this.base32('domain', normalized, 8)}.example.com`;
  }

  private phone(input: string): string {
    const normalized = storedPhone(input, this.region) || input.trim();
    const digitsOnly = /^\d+$/.test(input.trim());
    const start = this.hmac('phone', normalized).readUInt32BE(0) % PHONE_CAPACITY;
    const ownDigits = normalized.replace(/\D/g, '');
    const out = this.unique(
      'phone',
      normalized,
      (attempt) => {
        if (attempt >= PHONE_CAPACITY) throw new PseudonymRefusal('More distinct phone numbers than 555-01xx numbers.');
        const n = (start + attempt) % PHONE_CAPACITY;
        return `+1${NPAS[Math.floor(n / 100)]}55501${String(n % 100).padStart(2, '0')}`;
      },
      (candidate) => candidate.slice(1) === ownDigits,
    );
    return digitsOnly ? out.slice(1) : out;
  }

  private handle(input: string): string {
    const s = input.trim();
    if (looksLikeAddress(s)) return this.email(s);
    if (looksLikePhoneNumber(s)) return this.phone(s);
    return this.opaque(s.normalize('NFC').toLowerCase());
  }

  private name(input: string): string {
    const s = input.trim();
    if (looksLikeAddress(s)) return this.email(s);
    if (looksLikePhoneNumber(s)) return this.phone(s);
    const tokens = foldTokens(s);
    const normalized = tokens.join(' ');
    const words = Math.max(1, Math.min(4, tokens.length));
    const own = new Set(tokens);
    return this.unique(
      'name',
      normalized,
      (attempt) => {
        const stream = this.stream('name', `${normalized}\u0000${attempt}`);
        return Array.from({ length: words }, () => capitalize(syllableWord(stream, 3 + stream.below(5)))).join(' ');
      },
      (out) => foldTokens(out).some((word) => own.has(word)),
    );
  }

  private label(input: string): string {
    const s = input.trim();
    if (looksLikeAddress(s)) return this.email(s);
    if (looksLikePhoneNumber(s)) return this.phone(s);
    if (looksLikeUrl(s)) return this.url(s);
    const normalized = foldTokens(s).join(' ');
    const own = new Set(foldTokens(s));
    return this.unique(
      'label',
      normalized,
      (attempt) => {
        const stream = this.stream('label', `${normalized}\u0000${attempt}`);
        return `${capitalize(syllableWord(stream, 5 + stream.below(4)))} ${capitalize(syllableWord(stream, 4 + stream.below(5)))}`;
      },
      (out) => foldTokens(out).some((word) => own.has(word)),
    );
  }

  /**
   * `bits` keyed pseudo-random bits for one Feistel round: one AES-256 block for a half of at most 64 bits, else HMAC
   * blocks.
   */
  private roundBits(tweak: string, round: number, half: bigint, bits: number): bigint {
    if (bits <= 64) {
      let tag = this.tweaks.get(tweak);
      if (!tag) {
        tag = this.hmac('fpe-tweak', tweak).subarray(0, 6);
        this.tweaks.set(tweak, tag);
      }
      const block = Buffer.alloc(16);
      block[0] = round;
      tag.copy(block, 2);
      block.writeBigUInt64BE(half, 8);
      return this.rounds.update(block).readBigUInt64BE(0) & ((1n << BigInt(bits)) - 1n);
    }
    let out = 0n;
    for (let block = 0; block * 256 < bits; block++)
      out =
        (out << 256n) |
        BigInt(
          `0x${this.hmac('fpe', `${tweak}\u0000${round}\u0000${block}\u0000${half.toString(36)}`).toString('hex')}`,
        );
    return out & ((1n << BigInt(bits)) - 1n);
  }

  /**
   * A keyed permutation of [0, size): a balanced Feistel network over the next even bit length, with cycle-walking
   * back into the range. One permutation per tweak (the alphabet pattern), so the map is injective by construction.
   */
  private permute(value: bigint, size: bigint, tweak: string): bigint {
    let bits = (size - 1n).toString(2).length;
    if (bits % 2 === 1) bits++;
    const half = bits / 2;
    const mask = (1n << BigInt(half)) - 1n;
    let n = value;
    do {
      let left = n >> BigInt(half);
      let right = n & mask;
      for (let round = 0; round < 6; round++) [left, right] = [right, left ^ this.roundBits(tweak, round, right, half)];
      n = (left << BigInt(half)) | right;
    } while (n >= size);
    return n;
  }

  /**
   * One part of an opaque id: the same length, case and alphabet class (digits, hex letters, letters), through a keyed
   * format-preserving permutation. Two parts never share an output, whatever the order of the calls.
   */
  private part(token: string): string {
    if (token.length <= 2 || STRUCTURE_PARTS.has(token.toLowerCase())) return token;
    const known = this.partCache.get(token);
    if (known !== undefined) return known;
    if (this.partCache.size >= PART_CACHE) this.partCache.clear();
    const out = this.permutedPart(token);
    this.partCache.set(token, out);
    return out;
  }

  private permutedPart(token: string): string {
    const lower = token.toLowerCase();
    const hex = /^[0-9a-f]+$/.test(lower) && /[a-f]/.test(lower);
    const letters = hex ? HEX_LETTERS : LOWER;
    const alphabets = [...lower].map((char) => (/\d/.test(char) ? DIGITS : letters));
    let value = 0n;
    let size = 1n;
    for (let i = 0; i < lower.length; i++) {
      const radix = BigInt(alphabets[i]!.length);
      value = value * radix + BigInt(alphabets[i]!.indexOf(lower[i]!));
      size *= radix;
    }
    const tweak = alphabets.map((alphabet) => (alphabet === DIGITS ? 'd' : hex ? 'h' : 'l')).join('');
    let n = this.permute(value, size, tweak);
    const mapped: string[] = [];
    for (let i = lower.length - 1; i >= 0; i--) {
      const radix = BigInt(alphabets[i]!.length);
      mapped[i] = alphabets[i]![Number(n % radix)]!;
      n /= radix;
    }
    return mapped.map((char, i) => (token[i] !== lower[i] ? char.toUpperCase() : char)).join('');
  }

  private opaque(input: string): string {
    if (PROVIDER_CONSTANT_SET.has(input)) return input;
    const shifted = /^\d{9,10}\.\d{6}$/.test(input) ? this.time.text(input) : null;
    if (shifted !== null) return shifted;
    const phones: Array<[number, number, string]> = [];
    for (const m of input.matchAll(PHONE_JID_RE))
      phones.push([m.index, m.index + m[1]!.length, this.phone(`+${m[1]}`).slice(1)]);
    let out = '';
    let at = 0;
    for (const [start, end, digits] of phones) {
      out += this.parts(input.slice(at, start)) + digits;
      at = end;
    }
    return out + this.parts(input.slice(at));
  }

  private parts(text: string): string {
    return text.replace(PARTS_RE, (part) => (/^[A-Za-z0-9]/.test(part) ? this.part(part) : part));
  }

  private url(input: string): string {
    const s = input.trim();
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s)?.[1]?.toLowerCase();
    if (scheme === 'mailto') return `mailto:${this.email(decodeURIComponent(s.slice(7).split('?')[0] ?? ''))}`;
    if (scheme === 'tel') return `tel:${this.phone(decodeURIComponent(s.slice(4)))}`;
    if (scheme === 'cid') return `cid:${this.opaque(s.slice(4))}`;
    if (scheme === 'data') {
      // A generated content of the same media type: no byte of the source data stays.
      const type = (/^data:([^;,]*)/i.exec(s)?.[1] ?? '').toLowerCase();
      const image = DATA_URI_IMAGES[type];
      if (image !== undefined) return `data:${type};base64,${image}`;
      return type.startsWith('image/') ? `data:${type};base64,` : `data:${type},`;
    }
    let parsed: URL;
    try {
      parsed = new URL(s);
    } catch {
      return `https://example.invalid/${this.token(s, s.length)}`;
    }
    const outScheme = scheme && KEPT_URL_SCHEMES.includes(scheme) ? scheme : 'https';
    const segments = parsed.pathname.split('/');
    const path = segments
      .map((segment, i) => {
        if (segment === '') return segment;
        const ext = i === segments.length - 1 ? /\.([A-Za-z0-9]{1,5})$/.exec(segment)?.[1] : undefined;
        const stem = ext ? segment.slice(0, -(ext.length + 1)) : segment;
        return `${this.token(stem, stem.length)}${ext ? `.${ext.toLowerCase()}` : ''}`;
      })
      .join('/');
    const query = parsed.search ? `?q=${this.token(parsed.search, 6)}` : '';
    const fragment = parsed.hash ? `#${this.token(parsed.hash, 6)}` : '';
    return `${outScheme}://example.invalid${path.startsWith('/') ? path : `/${path}`}${query}${fragment}`;
  }

  /** A lowercase token for a part of a link: 3 to 12 characters by the length of the part. */
  private token(input: string, length: number): string {
    return this.base32('url', input, Math.max(3, Math.min(12, length)));
  }
}
