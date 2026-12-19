/**
 * The live test send guard (add-personal-test-profiles design D12, specs/live-test-send-guard). Each send owner asks
 * it once, immediately before the provider dispatch, and returns its refusal through the owner's own failure path.
 *
 * The guard exists only in a build with development switches (./devSwitches.js); in every other build it reads
 * nothing and allows every send. In a build with them it is active when:
 *
 * - the profile directory is inside `Brief-Validation/personal/live` (physical paths: on-disk case and no links;
 *   without regard to case on macOS and Windows, by the shared rule of ../shared/node/pathContainment.ts that the
 *   launchers also use). The decisions file is then `personal/decisions.json`, and no environment value can turn the
 *   guard off: a `BRIEF_LIVE_TEST_GUARD` value that does not name that file makes the guard refuse every send; or
 * - the profile directory holds the live profile marker (../shared/node/personalProfileMarker.ts), or a marker file
 *   that is not valid, wherever the directory is: a copy or a rename of the live profile keeps its sign-ins, so it
 *   stays guarded. The decisions file is then `decisions.json` of the default owned root, else of the generated owned
 *   root below; when neither exists, the guard refuses every send. The environment rule is the same as above; or
 * - `BRIEF_LIVE_TEST_GUARD` names a decisions file; or
 * - the profile directory is inside `<BRIEF_PERSONAL_ROOT>/live`, for a generated owned root
 *   `Brief-Validation/personal` below the temporary folder only. The decisions file is then that root's
 *   `decisions.json`, by the same rule as the default live root. The value adds this one temporary root and never
 *   turns the guard off for the default live root.
 *
 * Residual risk: the guard knows a live profile by its path and its marker only. A copy of the live profile made
 * without the marker file, at another path, runs unguarded. The routine writes the marker into `live/` on each make
 * and refresh, and a copy of the directory takes the marker with it.
 *
 * An active guard fails closed: a missing, unreadable, malformed or empty allowlist refuses every send. It refuses each
 * send after the per-run limit of dispatched sends. Stored member lists of a conversation can be stale (the live
 * database is a copy), so the guard allows only these conversations (`LiveTestSend.conversation`):
 * - mail (`mail`): every to, cc and bcc recipient matches an allowlist entry of the same source kind;
 * - a direct chat (`direct`): exactly one other party, and that party matches an allowlist entry of the same source
 *   kind; or no other party (the account's own conversation) and a `self` entry of that source kind.
 * Every group conversation, and every conversation whose members the owner cannot tell, is refused (`group`).
 *
 * Recipient forms (one rule per source kind):
 * - mail (Gmail, Apple Mail, Outlook mail): the address without display name, in lower case, without a plus-tag;
 * - iMessage: an address by the mail rule, else a phone number;
 * - WhatsApp: a phone number; a user JID gives its digits; another JID matches only an entry's provider id;
 * - phone numbers: the digits with the country code. A recipient that the app gives must start with `+` or `00`
 *   (E.164 or international form), else it has no form and is refused: the guard never guesses a country code. An
 *   allowlist entry without `+` or `00` and with 10 digits is a North American number and gets the country code 1, so
 *   the entries `+1 202 555 0142` and `(202) 555-0142` both match the recipient `+12025550142`;
 * - Slack and Teams: the member's provider id, without regard to case. A name alone never matches;
 * - `self`: the account's own identity for that source kind, which the send owner gives.
 *
 * Actions that other members of a conversation see (a reaction, a Teams edit, delete or read mark) ask the guard
 * through `liveTestActionRefusal`: the same conversation rule, without the limit and without a count. Brief's own
 * mark-read jobs change local state only, and a provider draft save stays in the account's drafts and reaches no
 * recipient until a send, which this guard checks; neither asks the guard.
 *
 * Every decision writes one development-log line: the time, the source kind, `action` for an action, and the role
 * names or `refused` and the reason. A line never holds a recipient or message text.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { devSwitchesCompiled } from './devSwitches.js';
import { physicallyInside, physicallySame } from '../shared/node/pathContainment.js';
import { readPersonalProfileMarker } from '../shared/node/personalProfileMarker.js';
import {
  SELF,
  checkDecisionsFileFacts,
  decisionsFromText,
  type AllowlistEntry,
  type PersonalDecisions,
} from '../shared/node/liveTestDecisions.js';
import type { SourceKind } from '../shared/web/sourceDescriptors.js';
import type { LiveTestRefusal } from '../shared/web/liveTestRefusal.js';

export { LIVE_TEST_REFUSALS, isLiveTestRefusal, type LiveTestRefusal } from '../shared/web/liveTestRefusal.js';

/** The development name that names a decisions file for a profile that is not a live profile. */
export const LIVE_TEST_GUARD_ENV = 'BRIEF_LIVE_TEST_GUARD';
/**
 * The development name of a generated owned root in the temporary folder (e2e/helpers/personalProfiles.ts uses the
 * same name). It lets a test run the live specs on a generated live profile; a value outside the temporary folder has
 * no effect.
 */
export const PERSONAL_ROOT_ENV = 'BRIEF_PERSONAL_ROOT';

/**
 * The conversation of a send or an action: `mail` for a mail message; `direct` for a chat conversation with one other
 * party, or with the account alone (its own conversation); `group` for every other chat conversation and for one whose
 * members the owner cannot tell. The guard refuses every `group`.
 */
export type LiveTestConversation = 'mail' | 'direct' | 'group';

/** One send as its owner is about to dispatch it. */
export interface LiveTestSend {
  sourceKind: SourceKind;
  conversation: LiveTestConversation;
  /**
   * `mail`: every to, cc and bcc recipient. `direct`: the other party, as the owner stores it; the list can also hold
   * the account's own identity. `group`: not read.
   */
  recipients: readonly string[];
  /** The account's own identities for this source kind (address, phone number, member id). */
  self: readonly string[];
}

/** The guard's state, by counts only: it never holds an allowlist value. */
export interface LiveTestGuardState {
  active: boolean;
  allowlistValid: boolean;
  /** The number of allowlist entries by source kind. */
  entries: Partial<Record<SourceKind, number>>;
  limit: number | null;
  /** The sends dispatched in this app run. */
  dispatched: number;
}

export interface LiveTestGuardOptions {
  /** Whether the build has development switches; false makes the guard a no-op. */
  compiled: boolean;
  /** The app's profile directory. */
  userData: string;
  env: NodeJS.ProcessEnv;
  /** The live profile directory; `defaultLiveTestRoot()` by default. Tests give a temporary directory. */
  liveRoot?: string;
  /** The temporary folder that a `BRIEF_PERSONAL_ROOT` value must be in; `os.tmpdir()` by default. */
  tempRoot?: string;
  now?: () => Date;
  /** The development log; console.log by default (src/main/devBoot.ts writes it to the log file). */
  log?: (line: string) => void;
}

export interface LiveTestGuard {
  state(): LiveTestGuardState;
  /** Null allows the send and counts it as dispatched; a refusal does not count. */
  check(send: LiveTestSend): LiveTestRefusal | null;
  /**
   * An action in a conversation that other members see (a reaction, an edit, a delete, a read mark): the same
   * conversation rule, without the limit and without a count.
   */
  checkAction(action: LiveTestSend): LiveTestActionRefusal | null;
}

/** An action has no limit, so it is refused only for its members or for the allowlist. */
export type LiveTestActionRefusal = Exclude<LiveTestRefusal, 'live-test-send-limit'>;

/** `~/Library/Application Support/Brief-Validation/personal/live` (design D1). */
export function defaultLiveTestRoot(home: string = homedir()): string {
  return join(home, 'Library', 'Application Support', 'Brief-Validation', 'personal', 'live');
}

/** An address without display name, in lower case, without a plus-tag; null when the value has no address form. */
export function normalizeAddress(value: string): string | null {
  const angle = /<([^<>]*)>\s*$/.exec(value);
  const address = (angle ? angle[1]! : value)
    .trim()
    .toLowerCase()
    .replace(/^mailto:/, '');
  const at = address.lastIndexOf('@');
  if (at <= 0 || at === address.length - 1 || /\s/.test(address)) return null;
  const local = address.slice(0, at);
  const plus = local.indexOf('+');
  return `${plus > 0 ? local.slice(0, plus) : local}@${address.slice(at + 1)}`;
}

/**
 * The digits of a phone number of an allowlist entry with its country code (see the module comment); null for too few
 * or too many. A number without `+` or `00` and with 10 digits gets the country code 1.
 */
export function normalizePhone(value: string): string | null {
  const trimmed = value.trim();
  let digits = trimmed.replace(/\D/g, '');
  const international = trimmed.startsWith('+') || trimmed.startsWith('00');
  if (trimmed.startsWith('00')) digits = digits.slice(2);
  if (!international && digits.length === 10) digits = `1${digits}`;
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/**
 * The digits of a phone number that the app gives as a recipient: only a number with `+` or `00`, so its digits hold
 * the country code. A number without one has no form, and the guard refuses it instead of guessing a country code.
 */
export function normalizeRecipientPhone(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.startsWith('+') || trimmed.startsWith('00') ? normalizePhone(trimmed) : null;
}

const MAIL_KINDS: ReadonlySet<SourceKind> = new Set(['gmail', 'apple-mail', 'outlook-mail']);
const MEMBER_KINDS: ReadonlySet<SourceKind> = new Set(['slack', 'teams']);
const WHATSAPP_USER = /^(\d+)(?::\d+)?@(?:s\.whatsapp\.net|c\.us)$/i;

/**
 * The comparison key of a value, by the rule of its source kind; null when it has no form. `recipient` is a value that
 * the app gives (strict phone rule); `entry` is a value of the contributor's allowlist.
 */
function recipientKey(kind: SourceKind, value: string, side: 'recipient' | 'entry' = 'recipient'): string | null {
  const phone = side === 'recipient' ? normalizeRecipientPhone : normalizePhone;
  if (MAIL_KINDS.has(kind)) return normalizeAddress(value);
  if (kind === 'imessage') return value.includes('@') ? normalizeAddress(value) : phone(value);
  if (kind === 'whatsapp') {
    const user = WHATSAPP_USER.exec(value.trim());
    if (user) return normalizePhone(`+${user[1]!}`);
    if (value.includes('@')) return `jid:${value.trim().toLowerCase()}`;
    return phone(value);
  }
  if (MEMBER_KINDS.has(kind)) return value.trim() ? `member:${value.trim().toLowerCase()}` : null;
  return null;
}

/** The keys that an allowlist entry matches. Slack and Teams entries match by provider id only. */
function entryKeys(entry: AllowlistEntry): string[] {
  const keys: string[] = [];
  if (MEMBER_KINDS.has(entry.sourceKind)) {
    if (entry.providerId) keys.push(`member:${entry.providerId.toLowerCase()}`);
    return keys;
  }
  const own = recipientKey(entry.sourceKind, entry.value, 'entry');
  if (own) keys.push(own);
  if (entry.providerId) {
    const provider = recipientKey(entry.sourceKind, entry.providerId, 'entry');
    if (provider) keys.push(provider);
  }
  return keys;
}

/** Whether `path` is `root` or inside it, by the shared physical rule (case ignored on macOS and Windows). */
function inside(path: string, root: string): boolean {
  return physicallyInside(root, path);
}

type Allowlist = { valid: true; decisions: PersonalDecisions } | { valid: false };

function readAllowlist(path: string): Allowlist {
  try {
    checkDecisionsFileFacts(lstatSync(path));
    return { valid: true, decisions: decisionsFromText(readFileSync(path, 'utf8')) };
  } catch {
    return { valid: false };
  }
}

/**
 * The live directory of a generated owned root that `BRIEF_PERSONAL_ROOT` names, or null. The value counts only when
 * it is a `Brief-Validation/personal` directory below the temporary folder (real paths), so it can only add a
 * temporary live profile and never moves or replaces the default live root.
 */
function generatedLiveRoot(options: LiveTestGuardOptions): string | null {
  const value = options.env[PERSONAL_ROOT_ENV]?.trim();
  if (!value) return null;
  const root = resolve(value);
  if (`${basename(dirname(root))}${sep}${basename(root)}` !== `Brief-Validation${sep}personal`) return null;
  const temp = options.tempRoot ?? tmpdir();
  if (!inside(root, temp) || inside(temp, root)) return null;
  return join(root, 'live');
}

/** The decisions file of the owned root of a live directory. */
function ownedDecisions(liveRoot: string): string {
  return join(dirname(resolve(liveRoot)), 'decisions.json');
}

/**
 * The owned decisions file of the profile when it is a live profile: by path, or by its marker. Null for a profile
 * that is not a live profile; `missing` for a marked profile when no owned root has a decisions file.
 */
function liveDecisionsFile(options: LiveTestGuardOptions): string | 'missing' | null {
  const roots = [options.liveRoot ?? defaultLiveTestRoot(), generatedLiveRoot(options)].filter(
    (root): root is string => root !== null,
  );
  const liveRoot = roots.find((root) => inside(options.userData, root));
  if (liveRoot) return ownedDecisions(liveRoot);
  // A copy or a rename of the live profile, wherever it is. A marker file that is not valid also counts (fail closed).
  const marker = readPersonalProfileMarker(options.userData);
  if (marker !== 'live' && marker !== 'invalid') return null;
  return (
    roots.map(ownedDecisions).find((file) => lstatSync(file, { throwIfNoEntry: false }) !== undefined) ?? 'missing'
  );
}

/** How the guard starts: inactive, or active with the allowlist it read at start. */
function startGuard(options: LiveTestGuardOptions): { active: false } | { active: true; allowlist: Allowlist } {
  if (!options.compiled) return { active: false };
  const named = options.env[LIVE_TEST_GUARD_ENV];
  const owned = liveDecisionsFile(options);
  if (owned === 'missing') return { active: true, allowlist: { valid: false } };
  if (owned !== null) {
    // On a live profile the owned file is the only allowlist; any other value is an attempt to replace it.
    if (named !== undefined && !(named.trim() !== '' && physicallySame(named, owned)))
      return { active: true, allowlist: { valid: false } };
    return { active: true, allowlist: readAllowlist(owned) };
  }
  if (named === undefined || named.trim() === '') return { active: false };
  return { active: true, allowlist: readAllowlist(resolve(named)) };
}

export function createLiveTestGuard(options: LiveTestGuardOptions): LiveTestGuard {
  const started = startGuard(options);
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((line: string) => console.log(line));
  let dispatched = 0;
  const decisions = started.active && started.allowlist.valid ? started.allowlist.decisions : null;
  const record = (kind: SourceKind, result: string): void => {
    log(`[live-test-guard] ${now().toISOString()} ${kind} ${result}`);
  };
  /**
   * The role names that cover every party other than the account, or null when the conversation is refused: a group,
   * a conversation that does not fit the source kind, a chat with more than one other party, or a party outside the
   * allowlist.
   */
  const allowedRoles = (allowlist: AllowlistEntry[], send: LiveTestSend): string | null => {
    const kind = send.sourceKind;
    const mail = MAIL_KINDS.has(kind);
    if (send.conversation !== (mail ? 'mail' : 'direct')) return null;
    const entries = allowlist.filter((entry) => entry.sourceKind === kind);
    const selfEntry = entries.find((entry) => entry.value === SELF);
    const selfKeys = new Set(
      [
        ...send.self.map((value) => recipientKey(kind, value)),
        ...(selfEntry?.providerId ? [recipientKey(kind, selfEntry.providerId, 'entry')] : []),
      ].filter((key): key is string => key !== null),
    );
    const keys = send.recipients.map((value) => recipientKey(kind, value));
    if (keys.length === 0 || keys.some((key) => key === null)) return null;
    const others = [...new Set((keys as string[]).filter((key) => !selfKeys.has(key)))];
    // A chat reaches every member of its conversation: only one other party is allowed.
    if (!mail && others.length > 1) return null;
    const roles = new Set<string>();
    if (others.length === 0) {
      // The account's own conversation needs a `self` entry of this source kind.
      if (!selfEntry) return null;
      roles.add(selfEntry.role);
    }
    for (const key of others) {
      const entry = entries.find((candidate) => candidate.value !== SELF && entryKeys(candidate).includes(key));
      if (!entry) return null;
      roles.add(entry.role);
    }
    return [...roles].join(',');
  };
  /** One decision: `counted` sends obey the limit and count when allowed; actions do neither. */
  const decide = (send: LiveTestSend, counted: boolean): LiveTestRefusal | null => {
    if (!started.active) return null;
    const kind = send.sourceKind;
    const prefix = counted ? '' : 'action ';
    const refuse = (reason: LiveTestRefusal): LiveTestRefusal => {
      record(kind, `${prefix}refused ${reason}`);
      return reason;
    };
    if (!decisions) return refuse('live-test-allowlist-invalid');
    if (counted && dispatched >= decisions.sendLimit) return refuse('live-test-send-limit');
    const roles = allowedRoles(decisions.allowlist, send);
    if (roles === null) return refuse('live-test-recipient-refused');
    if (counted) dispatched += 1;
    record(kind, `${prefix}allowed ${roles}`);
    return null;
  };
  return {
    state() {
      const entries: Partial<Record<SourceKind, number>> = {};
      for (const entry of decisions?.allowlist ?? []) entries[entry.sourceKind] = (entries[entry.sourceKind] ?? 0) + 1;
      return {
        active: started.active,
        allowlistValid: decisions !== null,
        entries,
        limit: decisions?.sendLimit ?? null,
        dispatched,
      };
    },
    check: (send) => decide(send, true),
    checkAction: (action) => decide(action, false) as LiveTestActionRefusal | null,
  };
}

const INACTIVE: LiveTestGuardState = { active: false, allowlistValid: false, entries: {}, limit: null, dispatched: 0 };
let installed: LiveTestGuard | null = null;
const EXPOSED = '__briefLiveTestGuard';

/**
 * Starts the guard of this app run; main's start calls it once with the profile directory. In a build with
 * development switches, `globalThis.__briefLiveTestGuard()` returns the state, so a Playwright test can read it
 * through `electronApp.evaluate` (design D12: the live tests confirm the guard before the first test).
 */
export function installLiveTestGuard(
  options: Omit<LiveTestGuardOptions, 'compiled'> & { compiled?: boolean },
): LiveTestGuard {
  const compiled = options.compiled ?? devSwitchesCompiled();
  const guard = createLiveTestGuard({ ...options, compiled });
  installed = guard;
  if (compiled) (globalThis as Record<string, unknown>)[EXPOSED] = () => guard.state();
  return guard;
}

/** Removes the installed guard; for tests. */
export function uninstallLiveTestGuard(): void {
  installed = null;
  delete (globalThis as Record<string, unknown>)[EXPOSED];
}

/** The send owners' one call: null dispatches the send, a refusal stops it. No installed guard allows every send. */
export function liveTestSendRefusal(send: LiveTestSend): LiveTestRefusal | null {
  return installed?.check(send) ?? null;
}

/**
 * The one call of an owner of an action that other members of a conversation see: null lets it run, a refusal stops
 * it. It never counts against the send limit. No installed guard allows every action.
 */
export function liveTestActionRefusal(action: LiveTestSend): LiveTestActionRefusal | null {
  return installed?.checkAction(action) ?? null;
}

export function liveTestGuardState(): LiveTestGuardState {
  return installed?.state() ?? INACTIVE;
}
