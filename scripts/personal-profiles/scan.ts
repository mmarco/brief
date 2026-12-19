/**
 * The tracked-file check of the personal test profiles (add-personal-test-profiles design D13):
 *
 *   npm run test:personal:scan
 *
 * It searches the tracked files of the checkout (`git ls-files`, as they are on disk) and the staged content
 * (`git diff --cached`, as it is in the index) for:
 * - the allowlist values of the decisions file (each value but `self`, each provider id, and the digits of a phone
 *   number); and
 * - the identity values of the source that the leak check of the last fixture build collected (leakCheck.ts), through
 *   the needle file `scan-needles.json` that the build writes into the owned root. So the check never opens the source
 *   profile. The file holds only values of class `pseudonym` that identify a person or an account
 *   (`isScanIdentityValue`): a person name of 2 or more words or of 8 or more letters, an email address, a phone number
 *   of 10 or more digits, a handle, a domain that is not a public mail or chat provider, and a workspace or account
 *   label. Free-text words and opaque ids are not in it: they occur in ordinary code and text.
 * The file also leaves out the values that are no person's because they are the vocabulary of the app or of a
 * provider, and counts them by reason (SCAN_EXCLUSIONS): the names of the source kinds, brands and apps and the
 * provider constants (`app-vocabulary`); the names that the providers give to their own mailboxes, folders, labels and
 * calendars (`provider-default`); reserved example domains (`example-domain`) and public mail domains
 * (`public-domain`); and one dictionary word as a label, a handle or a person name (`dictionary-word`, the `common`
 * rule of the leak check). A person name of one word stays only with 8 or more letters (`short-name`).
 * Each value has its kind (SCAN_KINDS: phone, email, person-name, handle, domain, label, provider-id), which is safe
 * to print. The search ignores the case of the letters A to Z. A find counts only as a whole word or a whole value, by
 * the rule of the leak check: no letter, digit or `_` touches an edge of the value that is one. It prints the file,
 * the line and the kind of each find, grouped by kind and by top folder, then a table of the counts by kind; it never
 * prints the value. `--summary` prints the table only. It exits with 1 when it finds one. Without a decisions file it
 * exits with 0 and says that it checked nothing. A needle file of version 1 (the earlier rule, which filed every word
 * of the source) or of version 2 (no kinds, fewer exclusions) is still read: its finds have the kind `unknown`, and
 * the check says that the fixture must be built again.
 *
 * The needle file holds no plain value. For each value it holds a keyed 32-bit hash of the value's first WINDOW bytes
 * with the value's length, the first 8 bytes of an HMAC-SHA-256 of the whole value, and (version 3) the number of its
 * kind. Both keys come from the fixture
 * key (`personal/key`), so the file without the key tells nothing; the file has mode 0600 in the owned root. The search
 * rolls a hash over each window of a file, checks the keyed window hash in a bit filter, and computes the HMAC only for
 * the lengths filed under a matching window.
 *
 * `offerPreCommitHook` (the setup routine calls it) installs a local `pre-commit` hook that runs this check, only after
 * a yes. It appends to an existing hook and keeps its lines.
 */
import { PROVIDER_CONSTANTS } from './pseudonym';
import { SYNC_LABELS } from '../../src/connectors/gmail/browser/shapes';
import { classifyAppleMailMailbox } from '../../src/db/apple/appleMailMailboxRole';
import { SOURCE_BRANDS } from '../../src/shared/web/sourceBrands';
import { SOURCE_DESCRIPTORS, SOURCE_DESCRIPTOR_KINDS } from '../../src/shared/web/sourceDescriptors';
import { SOURCE_KINDS } from '../../src/source/kinds';
import { OUTLOOK_FOLDER_ROLES } from '../../src/source/payloads/outlook-mail';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { assertPersonalRoot, defaultPersonalRoot, type PersonalRootOptions } from '../../e2e/helpers/personalProfiles';
import { isEntryModule } from '../lib/entryModule';
import { resolveColumn } from './columnClasses';
import { SELF, readDecisionsFile } from './decisions';
import { commonWords, isCommonWord, type LeakNeedles, type NeedleOrigin } from './leakCheck';

export const SCAN_NEEDLES_FILE = 'scan-needles.json';
const DECISIONS_FILE = 'decisions.json';
const KEY_FILE = 'key';
const WINDOW = 6;
/** The longest value in bytes, as in leakCheck.ts: a longer value is searched by its first bytes. */
const MAX_VALUE_BYTES = 128;
/** Allowlist values shorter than this occur by chance; the check counts them as skipped. */
const MIN_ALLOWLIST_CHARS = 5;
const FILTER_BITS = 24;
const HASH_BYTES = 8;
const HASH_BASE = 0x01000193;

/** The line in a hook that shows that the check is installed. */
export const HOOK_MARK = '# brief-personal-scan (add-personal-test-profiles D13)';
const HOOK_LINES = [
  HOOK_MARK,
  'if [ -f scripts/personal-profiles/scan.ts ]; then npm run --silent test:personal:scan || exit 1; fi',
];

type Origin = 'allowlist' | 'source';

/** The kind of an identity value: a find prints it in place of the value. Its number is its place in this list. */
export const SCAN_KINDS = ['phone', 'email', 'person-name', 'handle', 'domain', 'label', 'provider-id'] as const;
export type ScanKind = (typeof SCAN_KINDS)[number];
/** A find has the kind `unknown` when its needle file has no kinds (versions 1 and 2). */
export type FindKind = ScanKind | 'unknown';
const FIND_KINDS: readonly FindKind[] = [...SCAN_KINDS, 'unknown'];

/** Why a source value of the leak check is not in the needle file (see the module comment). */
export const SCAN_EXCLUSIONS = [
  'not-identity',
  'short-name',
  'short-phone',
  'public-domain',
  'example-domain',
  'app-vocabulary',
  'provider-default',
  'dictionary-word',
] as const;
export type ScanExclusion = (typeof SCAN_EXCLUSIONS)[number];

const FOLD = new Uint8Array(256).map((_, byte) => (byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte));
function fold(bytes: Buffer): Buffer {
  for (let i = 0; i < bytes.length; i++) bytes[i] = FOLD[bytes[i]!]!;
  return bytes;
}

let windowFactor = 1;
for (let i = 1; i < WINDOW; i++) windowFactor = Math.imul(windowFactor, HASH_BASE);

function windowHash(bytes: Buffer, at: number): number {
  let h = 0;
  for (let i = 0; i < WINDOW; i++) h = (Math.imul(h, HASH_BASE) + bytes[at + i]!) | 0;
  return h;
}

/** MurmurHash3's finalizer: a bijection of 32 bits that spreads the salted window hash. */
function mix(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The keys of the check, derived from the fixture key; a random key when there is none (allowlist only). */
interface ScanKeys {
  hmac: Buffer;
  salt: number;
}
function scanKeys(key: Buffer): ScanKeys {
  const derive = (label: string): Buffer => createHmac('sha256', key).update(label).digest();
  return { hmac: derive('brief-personal-scan:value'), salt: derive('brief-personal-scan:window').readUInt32BE(0) };
}

/** The values to find, by keyed hash only. */
class Needles {
  private readonly filter = new Uint32Array(1 << (FILTER_BITS - 5));
  private readonly lengths = new Map<number, number[]>();
  private readonly hashes = new Map<string, { origin: Origin; kind: FindKind }>();
  readonly counts: Record<Origin, number> = { allowlist: 0, source: 0 };

  constructor(private readonly keys: ScanKeys) {}

  keyedWindow(unkeyed: number): number {
    return mix(unkeyed ^ this.keys.salt);
  }

  valueHash(bytes: Buffer): string {
    return createHmac('sha256', this.keys.hmac).update(bytes).digest().subarray(0, HASH_BYTES).toString('hex');
  }

  addHashed(window: number, length: number, hash: string, origin: Origin, kind: FindKind): void {
    if (this.hashes.has(hash)) return;
    this.hashes.set(hash, { origin, kind });
    this.counts[origin] += 1;
    const filed = this.lengths.get(window) ?? [];
    if (!filed.includes(length)) filed.push(length);
    this.lengths.set(window, filed);
    const bit = window >>> (32 - FILTER_BITS);
    this.filter[bit >>> 5]! |= 1 << (bit & 31);
  }

  /** Adds a value; false when it is too short to search. */
  addValue(value: string, origin: Origin, kind: FindKind): boolean {
    const bytes = fold(Buffer.from(value, 'utf8')).subarray(0, MAX_VALUE_BYTES);
    if (bytes.length < WINDOW) return false;
    this.addHashed(this.keyedWindow(windowHash(bytes, 0)), bytes.length, this.valueHash(bytes), origin, kind);
    return true;
  }

  /** The offset, origin and kind of each whole-word find in `content` (which this folds in place). */
  search(content: Buffer): Array<{ offset: number; origin: Origin; kind: FindKind }> {
    const out: Array<{ offset: number; origin: Origin; kind: FindKind }> = [];
    const bytes = fold(content);
    if (bytes.length < WINDOW) return out;
    const shift = 32 - FILTER_BITS;
    let h = windowHash(bytes, 0);
    for (let i = 0; ; i++) {
      const keyed = this.keyedWindow(h);
      const bit = keyed >>> shift;
      if ((this.filter[bit >>> 5]! & (1 << (bit & 31))) !== 0)
        for (const length of this.lengths.get(keyed) ?? []) {
          if (i + length > bytes.length) continue;
          const filed = this.hashes.get(this.valueHash(bytes.subarray(i, i + length)));
          if (filed && wholeWord(bytes, i, length)) out.push({ offset: i, ...filed });
        }
      if (i + WINDOW >= bytes.length) break;
      h = (Math.imul((h - Math.imul(bytes[i]!, windowFactor)) | 0, HASH_BASE) + bytes[i + WINDOW]!) | 0;
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Whole words.

const WORD_CHAR_RE = /^[\p{L}\p{N}_]$/u;

/** The UTF-8 character that starts at `at`, or null at the end or inside a character. */
function charAt(bytes: Buffer, at: number): string | null {
  if (at >= bytes.length) return null;
  const lead = bytes[at]!;
  if (lead < 0x80) return String.fromCharCode(lead);
  const size = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 0;
  return size && at + size <= bytes.length ? bytes.subarray(at, at + size).toString('utf8') : null;
}

/** The UTF-8 character that ends just before `at`, or null at the start. */
function charBefore(bytes: Buffer, at: number): string | null {
  let start = at - 1;
  while (start > 0 && start > at - 4 && (bytes[start]! & 0xc0) === 0x80) start--;
  return start < 0 ? null : charAt(bytes, start);
}

const isWordChar = (char: string | null): boolean => char !== null && WORD_CHAR_RE.test(char);

/**
 * True when the find of `length` bytes at `at` is a whole word or a whole value (leakCheck.ts `strictWhole`): no letter,
 * digit or `_` touches an edge of the value that is one. A value of MAX_VALUE_BYTES bytes can be cut, so its end is
 * not checked.
 */
function wholeWord(bytes: Buffer, at: number, length: number): boolean {
  if (isWordChar(charAt(bytes, at)) && isWordChar(charBefore(bytes, at))) return false;
  if (length >= MAX_VALUE_BYTES) return true;
  return !(isWordChar(charBefore(bytes, at + length)) && isWordChar(charAt(bytes, at + length)));
}

// ---------------------------------------------------------------------------------------------------------------
// The needle file.

/** Mail, chat and cloud providers whose domains many people share: a domain of these is not filed. */
const PUBLIC_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'google.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'microsoft.com',
  'onmicrosoft.com',
  'office365.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'apple.com',
  'yahoo.com',
  'ymail.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'gmx.com',
  'gmx.net',
  'gmx.de',
  'mail.com',
  'zoho.com',
  'yandex.com',
  'yandex.ru',
  'fastmail.com',
  'hey.com',
  'uol.com.br',
  'bol.com.br',
  'terra.com.br',
  'slack.com',
  'whatsapp.net',
  'whatsapp.com',
]);

const isPublicDomain = (domain: string): boolean => {
  const parts = domain.toLowerCase().replace(/\.$/, '').split('.');
  for (let i = 0; i < parts.length - 1; i++) if (PUBLIC_DOMAINS.has(parts.slice(i).join('.'))) return true;
  return false;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE = /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const PHONE_RE = /^\+?[\d\s().\-/]+$/;
const digitsOf = (value: string): number => value.match(/\d/g)?.length ?? 0;

/**
 * The identity kind of a value of a column whose kind comes from the row (`identity`) or from the value (`auto`), by
 * its form: an email address, a phone number, a domain, else a name.
 */
function kindOfValue(value: string): 'email' | 'phone' | 'domain' | 'name' {
  if (EMAIL_RE.test(value)) return 'email';
  if (PHONE_RE.test(value) && digitsOf(value) >= 7) return 'phone';
  if (DOMAIN_RE.test(value)) return 'domain';
  return 'name';
}

/** Second-level domains and top-level domains that are reserved for examples and tests (RFC 2606, RFC 6761). */
const RESERVED_DOMAINS: ReadonlySet<string> = new Set(['example.com', 'example.org', 'example.net']);
const RESERVED_TLDS: ReadonlySet<string> = new Set(['example', 'test', 'invalid', 'localhost']);

const isReservedDomain = (domain: string): boolean => {
  const parts = domain.toLowerCase().replace(/\.$/, '').split('.');
  if (RESERVED_TLDS.has(parts[parts.length - 1]!)) return true;
  return parts.length >= 2 && RESERVED_DOMAINS.has(parts.slice(-2).join('.'));
};

/** A value in the form that the lists below use: trimmed, one space between words, lower case. */
const normalName = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The names that the app gives to the sources: the source kinds, the names and labels of each kind, the brands, each
 * brand with each of its apps (`Google Calendar`), and the provider constants (pseudonym.ts) with Slackbot.
 */
const APP_VOCABULARY: ReadonlySet<string> = new Set(
  [
    ...SOURCE_KINDS,
    ...SOURCE_DESCRIPTOR_KINDS.flatMap((kind) => {
      const descriptor = SOURCE_DESCRIPTORS[kind];
      return [
        descriptor.displayName,
        descriptor.contentLabel,
        descriptor.rowLabel,
        descriptor.connectorLabel,
        descriptor.brandApp,
      ];
    }),
    ...SOURCE_BRANDS.flatMap((brand) => [brand.label, ...brand.apps.map((app) => `${brand.label} ${app.app}`)]),
    ...PROVIDER_CONSTANTS,
    'Slackbot',
  ].map(normalName),
);

/** Gmail's system labels (`INBOX`, `CATEGORY_SOCIAL`), which the `mailLabel` rule of the anonymizer keeps. */
const GMAIL_SYSTEM_LABELS: ReadonlySet<string> = new Set(Object.values(SYNC_LABELS).map(normalName));
const OUTLOOK_ROLES: ReadonlySet<string> = new Set(OUTLOOK_FOLDER_ROLES);
/**
 * The names that Apple, Google and Microsoft give to the calendars, folders and lists that they make in each account.
 * The mailbox names are in the lists of the app (GMAIL_SYSTEM_LABELS, OUTLOOK_ROLES, classifyAppleMailMailbox).
 */
const PROVIDER_DEFAULT_NAMES: ReadonlySet<string> = new Set(
  [
    'Inbox',
    'All Mail',
    'Junk',
    'Junk Email',
    'Spam',
    'Archive',
    'Outbox',
    'Starred',
    'Important',
    'Conversation History',
    'Calendar',
    'Calendars',
    'Home',
    'Work',
    'Birthdays',
    'Contacts',
    'Reminders',
    'Scheduled Reminders',
    'Siri Suggestions',
    'Found in Mail',
    'Found in Natural Language',
    'Tasks',
    'My Tasks',
    'All Contacts',
    'My Contacts',
    'Other Contacts',
    'Notes',
    'Recently Deleted',
  ].map(normalName),
);
/** The holiday calendars of Google (`Holidays in Brazil`) and Apple (`US Holidays`). */
const HOLIDAYS_RE = /^(?:holidays in [\p{L} .'-]+|[a-z]{2,3} holidays)$/u;

/** True when a name is one that a provider gives to its own mailbox, folder, label or calendar. */
function isProviderDefault(value: string): boolean {
  const name = normalName(value);
  if (PROVIDER_DEFAULT_NAMES.has(name) || GMAIL_SYSTEM_LABELS.has(name) || HOLIDAYS_RE.test(name)) return true;
  if (OUTLOOK_ROLES.has(name.replace(/[\s-]/g, ''))) return true;
  // The anonymizer's test of an Apple Mail role mailbox (shapeText.ts `mailbox`) reads a mailbox URL.
  return classifyAppleMailMailbox(`imap://scan/${encodeURIComponent(name)}`) !== null;
}

/** The kind of the needle file of each pseudonym kind that can identify a person or an account. */
const SCAN_KIND_OF: Partial<Record<string, ScanKind>> = {
  name: 'person-name',
  nameKey: 'person-name',
  email: 'email',
  phone: 'phone',
  handle: 'handle',
  label: 'label',
  domain: 'domain',
};

/**
 * The kind of a source value that the leak check collected and that goes into the needle file, or the reason that it
 * does not (see the module comment). Only values of class `pseudonym` that identify a person or an account go in:
 * free text, opaque ids, links, mail labels and Teams stream names do not. `vocabulary` holds the common words of the
 * leak check (lower case).
 */
export function scanIdentity(
  value: string,
  origin: NeedleOrigin,
  vocabulary: ReadonlySet<string>,
): { kind: ScanKind } | { excluded: ScanExclusion } {
  const leave = (excluded: ScanExclusion) => ({ excluded });
  if (origin.class !== 'pseudonym') return leave('not-identity');
  const rule = resolveColumn(origin.table, origin.column);
  if (rule?.class !== 'pseudonym') return leave('not-identity');
  const text = value.trim();
  const kind = SCAN_KIND_OF[rule.kind === undefined || rule.kind === 'auto' ? kindOfValue(text) : rule.kind];
  switch (kind) {
    case undefined:
      return leave('not-identity');
    case 'email':
      return EMAIL_RE.test(text) ? { kind } : leave('not-identity');
    case 'phone':
      return digitsOf(text) >= 10 || /^\d{10,15}@(?:s\.whatsapp\.net|c\.us)$/.test(text)
        ? { kind }
        : leave('short-phone');
    case 'domain':
      if (isPublicDomain(text)) return leave('public-domain');
      return isReservedDomain(text) ? leave('example-domain') : { kind };
    default: {
      // A person name, a handle or a label.
      if (APP_VOCABULARY.has(normalName(text))) return leave('app-vocabulary');
      if (isProviderDefault(text)) return leave('provider-default');
      if (isCommonWord(text, vocabulary)) return leave('dictionary-word');
      if (kind !== 'person-name') return { kind };
      const words = text.split(/\s+/).filter((word) => /\p{L}/u.test(word));
      return words.length >= 2 || (text.match(/\p{L}/gu)?.length ?? 0) >= 8 ? { kind } : leave('short-name');
    }
  }
}

/** True when a source value that the leak check collected goes into the needle file (`scanIdentity`). */
export function isScanIdentityValue(
  value: string,
  origin: NeedleOrigin,
  vocabulary: ReadonlySet<string> = new Set(),
): boolean {
  return 'kind' in scanIdentity(value, origin, vocabulary);
}

interface NeedleFile {
  tool: 'brief-personal-scan';
  /**
   * 3: identity values with their kinds, without the vocabulary of the app and the providers (scanIdentity). 2: the
   * identity values without kinds. 1: every value of the leak check, the earlier rule.
   */
  version: 1 | 2 | 3;
  window: number;
  values: number;
  /**
   * Base64 of the records: keyed window hash (4 bytes), length (1 byte), value hash (HASH_BYTES bytes) and, in version
   * 3, the number of the kind in SCAN_KINDS (1 byte).
   */
  records: string;
}
const NEEDLE_FILE_VERSION = 3;
const OLD_RECORD_BYTES = 4 + 1 + HASH_BYTES;
const RECORD_BYTES = OLD_RECORD_BYTES + 1;

export interface ScanNeedlesResult {
  /** The values in the needle file. */
  values: number;
  /** The source values of the leak check that are not in it, by reason. */
  excluded: Record<ScanExclusion, number>;
}

export interface ScanNeedlesOptions {
  /** The common words (lower case). Default: those of the leak check's collection, else the system word list. */
  dictionary?: ReadonlySet<string>;
}

/**
 * Writes the needle file of the identity values among the source values that the leak check collected (design D9 and
 * D13, `scanIdentity`), with their kinds, keyed by `key`, into the owned root with mode 0600. Returns the number of
 * values and the number of values left out by reason.
 */
export function writeScanNeedles(
  root: string,
  needles: LeakNeedles,
  key: Buffer,
  options: ScanNeedlesOptions = {},
): ScanNeedlesResult {
  const vocabulary = options.dictionary ? commonWords(options.dictionary) : (needles.vocabulary ?? commonWords());
  const scan = new Needles(scanKeys(key));
  const excluded = Object.fromEntries(SCAN_EXCLUSIONS.map((reason) => [reason, 0])) as Record<ScanExclusion, number>;
  const records: Buffer[] = [];
  const seen = new Set<number>();
  for (const form of needles.firstForms()) {
    // The first form of each value is its UTF-8 form (leakCheck.ts `needleForms`), folded and cut as here. The phone
    // forms that match only a whole digit run are not in the list.
    if (seen.has(form.needle)) continue;
    seen.add(form.needle);
    const origin = needles.origins[needles.needleOrigin[form.needle]!];
    if (!origin) continue;
    const verdict = scanIdentity(needles.values[form.needle]!, origin, vocabulary);
    if ('excluded' in verdict) {
      excluded[verdict.excluded]++;
      continue;
    }
    const bytes = form.bytes.subarray(0, MAX_VALUE_BYTES);
    if (bytes.length < WINDOW) continue;
    const record = Buffer.alloc(RECORD_BYTES);
    record.writeUInt32BE(scan.keyedWindow(windowHash(bytes, 0)), 0);
    record.writeUInt8(bytes.length, 4);
    Buffer.from(scan.valueHash(bytes), 'hex').copy(record, 5);
    record.writeUInt8(SCAN_KINDS.indexOf(verdict.kind), OLD_RECORD_BYTES);
    records.push(record);
  }
  const file: NeedleFile = {
    tool: 'brief-personal-scan',
    version: NEEDLE_FILE_VERSION,
    window: WINDOW,
    values: records.length,
    records: Buffer.concat(records).toString('base64'),
  };
  const path = join(root, SCAN_NEEDLES_FILE);
  const next = `${path}.${process.pid}.tmp`;
  rmSync(next, { force: true });
  writeFileSync(next, `${JSON.stringify(file)}\n`, { flag: 'wx', mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
  return { values: records.length, excluded };
}

/** One line for the setup routine: the values in the needle file and the values left out, by reason. Counts only. */
export function formatScanExclusions(result: ScanNeedlesResult): string {
  const left = SCAN_EXCLUSIONS.filter((reason) => result.excluded[reason] > 0).map(
    (reason) => `${result.excluded[reason]} ${reason}`,
  );
  return (
    `${result.values} identity values of the source for npm run test:personal:scan; ` +
    `left out: ${left.length ? left.join(', ') : 'none'}.`
  );
}

/** Reads a needle file into `into`; returns its version. */
function readNeedleFile(path: string, into: Needles): 1 | 2 | 3 {
  const info = lstatSync(path);
  if (info.isSymbolicLink() || !info.isFile() || (info.mode & 0o777) !== 0o600)
    throw new Error(`The needle file ${path} must be a file with mode 0600.`);
  const file = JSON.parse(readFileSync(path, 'utf8')) as Partial<NeedleFile>;
  if (
    file.tool !== 'brief-personal-scan' ||
    (file.version !== 1 && file.version !== 2 && file.version !== 3) ||
    file.window !== WINDOW ||
    !file.records
  )
    throw new Error(`The needle file ${path} is not valid. Run npm run test:personal:setup to build it again.`);
  const records = Buffer.from(file.records, 'base64');
  const size = file.version === 3 ? RECORD_BYTES : OLD_RECORD_BYTES;
  for (let at = 0; at + size <= records.length; at += size)
    into.addHashed(
      records.readUInt32BE(at),
      records.readUInt8(at + 4),
      records.subarray(at + 5, at + OLD_RECORD_BYTES).toString('hex'),
      'source',
      file.version === 3 ? (SCAN_KINDS[records.readUInt8(at + OLD_RECORD_BYTES)] ?? 'unknown') : 'unknown',
    );
  return file.version;
}

function readKey(root: string): Buffer | null {
  const path = join(root, KEY_FILE);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return null;
  if (info.isSymbolicLink() || !info.isFile() || (info.mode & 0o777) !== 0o600)
    throw new Error(`The key file ${path} must be a file with mode 0600.`);
  return readFileSync(path);
}

/** A value that names a provider's own fixed user (Slack's built-in bot): it is in the code and is not personal. */
function isProviderConstant(value: string): boolean {
  const key = value.toLowerCase();
  return key === 'slackbot' || PROVIDER_CONSTANTS.some((constant) => constant.toLowerCase() === key);
}

/** The kind of an allowlist value, by its form. */
function allowlistKind(value: string): ScanKind {
  const text = value.trim();
  const kind = kindOfValue(text);
  if (kind !== 'name') return kind;
  return /\s/.test(text) ? 'person-name' : 'handle';
}

/**
 * The allowlist values to search, with their kinds: each value but `self` and the provider constants, each provider
 * id, and the digits of a phone number.
 */
export function allowlistNeedles(
  entries: ReadonlyArray<{ value: string; providerId?: string }>,
): Array<{ value: string; kind: ScanKind }> {
  const values = new Map<string, ScanKind>();
  const add = (value: string, kind: ScanKind): void => {
    if (!values.has(value)) values.set(value, kind);
  };
  for (const entry of entries) {
    if (entry.value !== SELF && !isProviderConstant(entry.value)) add(entry.value, allowlistKind(entry.value));
    if (entry.providerId && !isProviderConstant(entry.providerId)) add(entry.providerId, 'provider-id');
    if (/^[\d\s()+.\-/]+$/.test(entry.value) && entry.value.replace(/\D/g, '').length >= 8)
      add(entry.value.replace(/\D/g, ''), 'phone');
  }
  return [...values].map(([value, kind]) => ({ value, kind }));
}

/** The allowlist values to search (`allowlistNeedles` without the kinds). */
export function allowlistValues(entries: ReadonlyArray<{ value: string; providerId?: string }>): string[] {
  return allowlistNeedles(entries).map((entry) => entry.value);
}

// ---------------------------------------------------------------------------------------------------------------
// The check.

export interface ScanOptions extends PersonalRootOptions {
  /** The git checkout to check. */
  repo: string;
  /** Print the table of the counts by kind only (`--summary`). */
  summary?: boolean;
  say?: (line: string) => void;
}

export interface ScanFind {
  file: string;
  line: number;
  staged: boolean;
  origin: Origin;
  kind: FindKind;
}

function git(repo: string, args: string[]): Buffer {
  return execFileSync('git', ['-C', repo, ...args], {
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function paths(output: Buffer): string[] {
  return output
    .toString('utf8')
    .split('\0')
    .filter((path) => path !== '');
}

/** The 1-based line of each offset. */
function linesOf(content: Buffer, offsets: number[]): number[] {
  const sorted = [...new Set(offsets)].sort((a, b) => a - b);
  const lines = new Map<number, number>();
  let line = 1;
  let at = 0;
  for (const offset of sorted) {
    for (; at < offset; at++) if (content[at] === 0x0a) line++;
    lines.set(offset, line);
  }
  return offsets.map((offset) => lines.get(offset)!);
}

/** The top folder of a path, with `/`, or `.` for a file at the top of the checkout. */
const topFolder = (file: string): string => (file.includes('/') ? `${file.slice(0, file.indexOf('/'))}/` : '.');

/**
 * The finds by kind, then by top folder, then by file and line: a heading per kind and per folder, and
 * `<file>:<line>: <kind>` per find (an allowlist find adds `(allowlist)`). No line holds a value.
 */
function findLines(finds: readonly ScanFind[]): string[] {
  const out: string[] = [];
  for (const kind of FIND_KINDS) {
    const ofKind = finds.filter((find) => find.kind === kind);
    if (ofKind.length === 0) continue;
    out.push(`${kind}: ${ofKind.length} finds in ${new Set(ofKind.map((find) => find.file)).size} files`);
    const folders = [...new Set(ofKind.map((find) => topFolder(find.file)))].sort();
    for (const folder of folders) {
      const inFolder = ofKind
        .filter((find) => topFolder(find.file) === folder)
        .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
      out.push(`  ${folder}: ${inFolder.length}`);
      for (const find of inFolder)
        out.push(
          `    ${find.file}:${find.line}${find.staged ? ' (staged)' : ''}: ${find.kind}` +
            (find.origin === 'allowlist' ? ' (allowlist)' : ''),
        );
    }
  }
  return out;
}

/** The table of the counts by kind: source finds, allowlist finds and files. */
function summaryTable(finds: readonly ScanFind[]): string[] {
  const rows: string[][] = [['kind', 'source', 'allowlist', 'files']];
  const row = (label: string, subset: readonly ScanFind[]): string[] => [
    label,
    String(subset.filter((find) => find.origin === 'source').length),
    String(subset.filter((find) => find.origin === 'allowlist').length),
    String(new Set(subset.map((find) => find.file)).size),
  ];
  for (const kind of FIND_KINDS) {
    const ofKind = finds.filter((find) => find.kind === kind);
    if (ofKind.length > 0) rows.push(row(kind, ofKind));
  }
  rows.push(row('total', finds));
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((cells) => cells[column]!.length)));
  return rows.map((cells) =>
    cells
      .map((cell, column) => (column === 0 ? cell.padEnd(widths[column]!) : cell.padStart(widths[column]!)))
      .join('  '),
  );
}

/** Runs the check; returns the exit code. Every line goes to `say`; no line holds a value. */
export function runScanCli(options: ScanOptions): number {
  const say = options.say ?? ((line: string) => console.log(line));
  try {
    const home = resolve(options.home ?? homedir());
    const root = resolve(options.root ?? defaultPersonalRoot(home));
    if (!existsSync(join(root, DECISIONS_FILE))) {
      say('test:personal:scan: no decisions file; checked nothing.');
      return 0;
    }
    assertPersonalRoot(options);
    const decisions = readDecisionsFile(join(root, DECISIONS_FILE), { partial: true });
    const key = readKey(root);
    const needles = new Needles(scanKeys(key ?? randomBytes(32)));
    let short = 0;
    for (const { value, kind } of allowlistNeedles(decisions.allowlist ?? []))
      if (value.length < MIN_ALLOWLIST_CHARS || !needles.addValue(value, 'allowlist', kind)) short++;
    const needleFile = join(root, SCAN_NEEDLES_FILE);
    const hasNeedles = existsSync(needleFile);
    if (hasNeedles) {
      if (!key) throw new Error(`The needle file ${needleFile} has no key file beside it.`);
      const version = readNeedleFile(needleFile, needles);
      if (version === 1)
        say(
          'test:personal:scan: the needle file was written by an earlier rule that filed every word of the source, so ' +
            'ordinary words can be finds, and its finds have the kind unknown. Run npm run test:personal:setup to ' +
            'build the fixture again.',
        );
      else if (version === 2)
        say(
          'test:personal:scan: the needle file is of version 2: it has no kinds, so its finds have the kind unknown, ' +
            'and it still holds the names of the app and the providers. Run npm run test:personal:setup to build the ' +
            'fixture again.',
        );
    }

    const repo = resolve(options.repo);
    const finds: ScanFind[] = [];
    const check = (file: string, content: Buffer, staged: boolean): void => {
      const found = needles.search(Buffer.from(content));
      if (found.length === 0) return;
      const lines = linesOf(
        content,
        found.map((find) => find.offset),
      );
      const seen = new Set<string>();
      found.forEach((find, index) => {
        const key = `${lines[index]}:${find.origin}:${find.kind}`;
        if (seen.has(key)) return;
        seen.add(key);
        finds.push({ file, line: lines[index]!, staged, origin: find.origin, kind: find.kind });
      });
    };
    const tracked = paths(git(repo, ['ls-files', '-z']));
    let trackedFiles = 0;
    for (const file of tracked) {
      const path = join(repo, file);
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info?.isFile()) continue;
      trackedFiles++;
      check(file, readFileSync(path), false);
    }
    const staged = paths(git(repo, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']));
    for (const file of staged) check(file, git(repo, ['show', `:${file}`]), true);

    const checked =
      `${needles.counts.allowlist} allowlist values${short ? ` (${short} too short to search)` : ''} and ` +
      `${needles.counts.source} source values` +
      (hasNeedles
        ? ''
        : ' (no needle file: build the fixture with npm run test:personal:setup to add the source values)');
    if (finds.length > 0) {
      if (!options.summary) for (const line of findLines(finds)) say(line);
      for (const line of summaryTable(finds)) say(line);
      say(
        `test:personal:scan: ${finds.length} finds in ${new Set(finds.map((find) => find.file)).size} of ` +
          `${trackedFiles} tracked and ${staged.length} staged files; checked ${checked}. ` +
          'Remove each value from the file, then stage the file again.',
      );
      return 1;
    }
    say(
      `test:personal:scan: no find in ${trackedFiles} tracked and ${staged.length} staged files; checked ${checked}.`,
    );
    return 0;
  } catch (error) {
    say(`test:personal:scan: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The pre-commit hook.

/** The hooks folder of `repo` (core.hooksPath and worktrees included), or null outside a git repository. */
function hooksDir(repo: string): string | null {
  try {
    if (git(repo, ['rev-parse', '--is-inside-work-tree']).toString().trim() !== 'true') return null;
    return resolve(repo, git(repo, ['rev-parse', '--git-path', 'hooks']).toString().trim());
  } catch {
    return null;
  }
}

/** Installs the check in the `pre-commit` hook of `repo`: appends to an existing hook, keeps its lines. */
export function installPreCommitHook(repo: string): 'installed' | 'present' {
  const dir = hooksDir(repo);
  if (!dir) throw new Error(`${repo} is not a git checkout.`);
  const hook = join(dir, 'pre-commit');
  const existing = existsSync(hook) ? readFileSync(hook, 'utf8') : null;
  if (existing?.includes(HOOK_MARK)) return 'present';
  mkdirSync(dirname(hook), { recursive: true });
  const block = `${HOOK_LINES.join('\n')}\n`;
  if (existing === null) writeFileSync(hook, `#!/bin/sh\n${block}`, { mode: 0o755 });
  else writeFileSync(hook, `${existing}${existing.endsWith('\n') ? '' : '\n'}${block}`);
  chmodSync(hook, statSync(hook).mode | 0o111);
  return 'installed';
}

/** Asks once, and installs the hook only on a yes. Asks nothing outside a git repository or with the hook present. */
export async function offerPreCommitHook(
  io: { ask(question: string): Promise<string>; say(line: string): void },
  repo: string,
): Promise<'installed' | 'declined' | 'present' | 'no-repo'> {
  const dir = hooksDir(repo);
  if (!dir) return 'no-repo';
  const hook = join(dir, 'pre-commit');
  if (existsSync(hook) && readFileSync(hook, 'utf8').includes(HOOK_MARK)) return 'present';
  const answer = (
    await io.ask(
      'Install a local pre-commit hook that runs npm run test:personal:scan before each commit? It adds two lines ' +
        'to an existing hook and keeps its content. (yes/no) [no]: ',
    )
  )
    .trim()
    .toLowerCase();
  if (answer !== 'yes' && answer !== 'y') {
    io.say('Pre-commit hook: not installed. Run npm run test:personal:scan before a commit.');
    return 'declined';
  }
  installPreCommitHook(repo);
  io.say(`Pre-commit hook: installed in ${hook}.`);
  return 'installed';
}

function checkoutOf(cwd: string): string {
  try {
    return git(cwd, ['rev-parse', '--show-toplevel']).toString().trim();
  } catch {
    return cwd;
  }
}

if (isEntryModule(import.meta.url, process.argv[1]))
  process.exitCode = runScanCli({ repo: checkoutOf(process.cwd()), summary: process.argv.includes('--summary') });
