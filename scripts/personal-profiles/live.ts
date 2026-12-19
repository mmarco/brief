/**
 * The live profile of the personal test profiles (add-personal-test-profiles design D11 and D12).
 *
 * `makeLiveProfile` makes or refreshes `<owned root>/live`:
 * 1. Copy the source data into a staging directory in the owned root (copy.ts: the consistent database pair, the data
 *    folders; no `browser-profile/`, `slack/`, `whatsapp/`, caches or AI provider keys). SQLite never opens the source.
 * 2. Read the STAGED database: when a send, a Teams action or a reaction is not in a final state of its owner, stop and
 *    report the source kind and the count only. A copy of such a send could dispatch it a second time.
 * 3. Open the STAGED database with the app's `open` (this build's migrations) and store the file index policy "off"
 *    (fileIndexOff.ts).
 * 4. Replace only the copied entries of `live/` with the staged ones. The sign-ins that the contributor made on the live
 *    profile (`browser-profile/`, `slack/`, `whatsapp/`) stay. Write the profile marker.
 * A stop changes nothing in `live/` and removes the staging directory.
 *
 * `signInStep` starts the app on the live profile for the contributor, from a build with development switches (stock
 * Electron through e2e/helpers/stockElectronLaunch.ts). After the contributor quits the app, `recordProviderIds` reads
 * the live database and stores in the decisions file the provider id of each Slack or Teams member entry and of each
 * `self` entry (design D12: the guard then compares ids, never display names).
 */
import Database from 'better-sqlite3';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  PERSONAL_ROOT_ENV,
  personalRootFromEnv,
  writePersonalProfileMarker,
  type PersonalRootOptions,
} from '../../e2e/helpers/personalProfiles';
import { open as openDatabase, type Db } from '../../src/db/index';
import { EMAIL_ATTEMPT_FINAL_STATES } from '../../src/db/email-compose/types';
import { IMESSAGE_PART_FINAL_STATES } from '../../src/db/imessage/imessageSendAttempts';
import { REACTION_REQUEST_FINAL_STATES } from '../../src/db/reactions/reactionRequests';
import { SLACK_SEND_FINAL_STATES } from '../../src/db/slack/slackSendAttempts';
import { TEAMS_ATTEMPT_FINAL_STATES } from '../../src/db/teams/store';
import { teamsOwnMembers } from '../../src/db/teams/teamsDetailFacts';
import { WHATSAPP_OPERATION_FINAL_STATES } from '../../src/db/whatsapp/whatsappSendExecution';
import { normalizeAddress } from '../../src/main/liveTestGuard';
import { slackSelf, whatsappSelf } from '../../src/main/liveTestRecipients';
import { SLACKBOT_USER_ID } from '../../src/shared/web/slack';
import { COPIED_FILES, COPIED_FOLDERS, DATABASE_FILE, copyProfileData, type CopyOptions } from './copy';
import { NO_CLOUD_ASK_KEYS, writeFileIndexOff } from './fileIndexOff';
import { SELF, readDecisionsFile, writeDecisionsFile, type AllowlistEntry, type PersonalDecisions } from './decisions';

/** The live profile's folder in the owned root. */
export const LIVE_DIR = 'live';
/** The staging directory of a refresh: `<root>/live-work-<pid>-<time>`. */
export const STAGING_PREFIX = 'live-work-';

/** A stop of the live profile step. The message holds source kinds and counts, never a value. */
export class LiveProfileRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveProfileRefusal';
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Unfinished sends.

export interface UnfinishedSend {
  sourceKind: string;
  /** `send` for a message or a Teams action, `reaction` for a reaction request. */
  what: 'send' | 'reaction';
  count: number;
}

const placeholders = (values: readonly string[]): string => values.map(() => '?').join(',');

function tableExists(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

/**
 * The sends in `db` that are not in a final state of their owner, by source kind. The final states come from each
 * owner's db module. A row that a successor replaced (a retry or a repeat) does not count; its successor does.
 */
export function unfinishedSends(db: Database.Database): UnfinishedSend[] {
  const rows: UnfinishedSend[] = [];
  const add = (sourceKind: string, what: UnfinishedSend['what'], count: number): void => {
    if (count > 0) rows.push({ sourceKind, what, count });
  };
  const counted = (sql: string, params: readonly string[]): Array<{ kind: string; n: number }> =>
    db.prepare(sql).all(...params) as Array<{ kind: string; n: number }>;
  const one = (sql: string, params: readonly string[]): number => (db.prepare(sql).get(...params) as { n: number }).n;

  if (tableExists(db, 'email_compose_attempts'))
    for (const row of counted(
      `SELECT a.source kind, count(*) n FROM email_compose_attempts t JOIN source_accounts a ON a.id=t.account_id
       WHERE t.state NOT IN (${placeholders(EMAIL_ATTEMPT_FINAL_STATES)}) GROUP BY a.source`,
      EMAIL_ATTEMPT_FINAL_STATES,
    ))
      add(row.kind, 'send', row.n);
  if (tableExists(db, 'imessage_send_parts'))
    add(
      'imessage',
      'send',
      one(
        `SELECT count(*) n FROM imessage_send_parts p WHERE p.state NOT IN (${placeholders(IMESSAGE_PART_FINAL_STATES)})
         AND NOT EXISTS (SELECT 1 FROM imessage_send_parts c WHERE c.predecessor_id=p.id)`,
        IMESSAGE_PART_FINAL_STATES,
      ),
    );
  if (tableExists(db, 'slack_send_attempts'))
    add(
      'slack',
      'send',
      one(
        `SELECT count(*) n FROM slack_send_attempts s WHERE s.state NOT IN (${placeholders(SLACK_SEND_FINAL_STATES)})
         AND NOT EXISTS (SELECT 1 FROM slack_send_attempts c WHERE c.predecessor_id=s.id)`,
        SLACK_SEND_FINAL_STATES,
      ),
    );
  if (tableExists(db, 'whatsapp_send_operations'))
    add(
      'whatsapp',
      'send',
      one(
        `SELECT count(*) n FROM whatsapp_send_operations o
         WHERE o.state NOT IN (${placeholders(WHATSAPP_OPERATION_FINAL_STATES)})
         ${tableExists(db, 'whatsapp_send_successors') ? 'AND NOT EXISTS (SELECT 1 FROM whatsapp_send_successors s WHERE s.parent_operation_id=o.id)' : ''}`,
        WHATSAPP_OPERATION_FINAL_STATES,
      ),
    );
  if (tableExists(db, 'teams_attempts'))
    add(
      'teams',
      'send',
      one(
        `SELECT count(*) n FROM teams_attempts WHERE state NOT IN (${placeholders(TEAMS_ATTEMPT_FINAL_STATES)})`,
        TEAMS_ATTEMPT_FINAL_STATES,
      ),
    );
  if (tableExists(db, 'message_reaction_requests'))
    for (const row of counted(
      `SELECT source kind, count(*) n FROM message_reaction_requests
       WHERE state NOT IN (${placeholders(REACTION_REQUEST_FINAL_STATES)}) GROUP BY source`,
      REACTION_REQUEST_FINAL_STATES,
    ))
      add(row.kind, 'reaction', row.n);
  return rows.sort((a, b) => a.sourceKind.localeCompare(b.sourceKind) || a.what.localeCompare(b.what));
}

function formatUnfinished(rows: readonly UnfinishedSend[]): string {
  return rows.map((row) => `${row.sourceKind} ${row.count}${row.what === 'reaction' ? ' (reactions)' : ''}`).join(', ');
}

// ---------------------------------------------------------------------------------------------------------------
// The live profile.

export interface LiveProfileOptions {
  /** The owned root; the caller checked it (claimPersonalRoot). */
  root: string;
  sourceProfile: string;
  /** The root options for the profile check; default: `root` with the real home folder and this checkout. */
  rootOptions?: PersonalRootOptions;
  method?: CopyOptions['method'];
  say?: (line: string) => void;
}

export interface LiveProfileResult {
  dir: string;
  /** True when a live profile existed before: its sign-ins stayed. */
  refreshed: boolean;
  copied: string[];
}

/** Makes or refreshes `<root>/live` from the source (see the module comment). */
export function makeLiveProfile(options: LiveProfileOptions): LiveProfileResult {
  const say = options.say ?? (() => {});
  const live = join(options.root, LIVE_DIR);
  const staging = join(options.root, `${STAGING_PREFIX}${process.pid}-${Date.now()}`);
  try {
    const copy = copyProfileData({
      source: options.sourceProfile,
      target: staging,
      say,
      ...(options.method ? { method: options.method } : {}),
    });
    // The staged copy is the only database that SQLite opens. A read-only open of a WAL pair makes a shared-memory
    // file in the staging directory; it goes before the move.
    const db = new Database(join(staging, DATABASE_FILE), { readonly: true, fileMustExist: true });
    let open: UnfinishedSend[];
    try {
      open = unfinishedSends(db);
    } finally {
      db.close();
    }
    rmSync(join(staging, `${DATABASE_FILE}-shm`), { force: true });
    if (open.length > 0)
      throw new LiveProfileRefusal(
        `The source has sends that are not in a final state: ${formatUnfinished(open)}. A copy could send them again. ` +
          'Let them finish (or cancel them) in the app on the source profile, quit it, then run the setup again. ' +
          `The live profile ${existsSync(live) ? 'stays as it was' : 'was not made'}.`,
      );
    if (lstatSync(join(live, 'SingletonLock'), { throwIfNoEntry: false }))
      throw new LiveProfileRefusal(`An app runs on ${live}. Quit that app, then run the setup again.`);
    // The staged copy gets this build's migrations and the file index policy "off" (fileIndexOff.ts): an app on the
    // live profile must not send the contributor's files to a cloud vendor a second time.
    const staged = openDatabase(join(staging, DATABASE_FILE));
    try {
      writeFileIndexOff(staged);
    } finally {
      staged.close();
    }

    const refreshed = existsSync(live);
    mkdirSync(live, { recursive: true, mode: 0o700 });
    // Replace only what the copy holds; the live sign-ins and the live app's own state stay.
    for (const name of [
      DATABASE_FILE,
      `${DATABASE_FILE}-wal`,
      `${DATABASE_FILE}-shm`,
      ...COPIED_FILES,
      ...COPIED_FOLDERS,
    ])
      rmSync(join(live, name), { recursive: true, force: true });
    for (const name of readdirSync(staging)) renameSync(join(staging, name), join(live, name));
    writePersonalProfileMarker(live, 'live', options.rootOptions ?? { root: options.root });
    say(
      `Live profile: ${refreshed ? 'refreshed; the sign-ins on it stay' : 'made; each source on it needs a sign-in'} ` +
        `(${copy.copied.length} entries by ${copy.method}).`,
    );
    return { dir: live, refreshed, copied: copy.copied };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The provider ids of the sign-in.

/**
 * `not-resolved`: more than one member matches, or only a name matches. `changed`: the lookup found another id than
 * the stored one; the stored id stays.
 */
export type ProviderIdOutcome = 'resolved' | 'kept' | 'changed' | 'not-found' | 'not-resolved' | 'not-applicable';

/** The words of each outcome in the routine's output. */
const OUTCOME_TEXT: Record<ProviderIdOutcome, string> = {
  resolved: 'resolved',
  kept: 'kept',
  changed: 'changed; run --reconfigure',
  'not-found': 'not found',
  'not-resolved': 'not resolved',
  'not-applicable': 'not applicable',
};

export interface ProviderIdResult {
  role: string;
  sourceKind: string;
  outcome: ProviderIdOutcome;
}

const MAIL_KINDS = new Set(['gmail', 'apple-mail', 'outlook-mail']);

function accounts(db: Db, source: string): Array<{ id: string; key: string }> {
  return db.prepare('SELECT id, account_key key FROM source_accounts WHERE source=? ORDER BY id').all(source) as Array<{
    id: string;
    key: string;
  }>;
}

function distinct(values: Iterable<string | null | undefined>): string[] {
  return [...new Set([...values].filter((value): value is string => !!value))];
}

/** The account's own identity for a `self` entry: the ids that the send owners give the guard as `self`. */
function selfIds(db: Db, kind: string): string[] | null {
  if (kind === 'slack') return distinct(accounts(db, kind).flatMap((a) => slackSelf(db, a.id)));
  // The JID first: the guard reads a user JID as its phone number.
  if (kind === 'whatsapp') return distinct(accounts(db, kind).map((a) => whatsappSelf(db, a.id)[0]));
  if (kind === 'teams') return distinct(accounts(db, kind).flatMap((a) => [...teamsOwnMembers(db, a.id)]));
  if (MAIL_KINDS.has(kind)) return distinct(accounts(db, kind).map((a) => normalizeAddress(a.key)));
  return null;
}

/**
 * The provider id of a member entry, or `name-only` when only a handle or a name matches. Slack: the member whose id is
 * the value, or whose address is the value (without regard to case); `slackbot` (any case, with or without `@`) is
 * Slack's own bot user, `USLACKBOT`. A handle, a real name or a display name never resolves: a coworker can have the
 * same name. Teams: a member id as it is, else the member whose verified address is the value.
 */
function memberIds(db: Db, kind: string, value: string): string[] | 'name-only' | null {
  const trimmed = value.trim();
  const key = trimmed.toLowerCase();
  if (kind === 'slack') {
    if (key === 'slackbot' || key === '@slackbot' || trimmed === SLACKBOT_USER_ID) return [SLACKBOT_USER_ID];
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='slack_profiles'").get()) return [];
    const ids = distinct(
      db
        .prepare('SELECT DISTINCT user_id FROM slack_profiles WHERE user_id=? OR lower(email)=?')
        .pluck()
        .all(trimmed, key) as string[],
    );
    if (ids.length > 0) return ids;
    const handle = key.startsWith('@') ? key.slice(1) : key;
    const named = db
      .prepare('SELECT 1 FROM slack_profiles WHERE lower(handle)=? OR lower(real_name)=? OR lower(display_name)=?')
      .get(handle, key, key);
    return named ? 'name-only' : [];
  }
  if (kind === 'teams') {
    if (/^\d+:/.test(value.trim())) return [value.trim()];
    return distinct(
      db.prepare('SELECT DISTINCT member FROM teams_verified_emails WHERE lower(email)=?').pluck().all(key) as string[],
    );
  }
  return null;
}

/**
 * The allowlist with the provider id of each Slack and Teams member entry and each `self` entry that the live database
 * names once. An id that the database does not name, or names more than once, or only by a name, is not stored; an
 * earlier stored id then stays (`kept`). A stored id is never replaced: another id from the lookup is `changed`. The
 * results name roles and outcomes only.
 */
export function resolveProviderIds(
  db: Db,
  allowlist: readonly AllowlistEntry[],
): { allowlist: AllowlistEntry[]; outcomes: ProviderIdResult[] } {
  const outcomes: ProviderIdResult[] = [];
  const next = allowlist.map((entry) => {
    const ids = entry.value === SELF ? selfIds(db, entry.sourceKind) : memberIds(db, entry.sourceKind, entry.value);
    let outcome: ProviderIdOutcome;
    let result: AllowlistEntry = entry;
    if (ids === null) outcome = 'not-applicable';
    else if (ids !== 'name-only' && ids.length === 1) {
      if (entry.providerId && entry.providerId !== ids[0]) outcome = 'changed';
      else {
        outcome = 'resolved';
        result = { ...entry, providerId: ids[0]! };
      }
    } else if (entry.providerId) outcome = 'kept';
    else outcome = ids !== 'name-only' && ids.length === 0 ? 'not-found' : 'not-resolved';
    outcomes.push({ role: entry.role, sourceKind: entry.sourceKind, outcome });
    return result;
  });
  return { allowlist: next, outcomes };
}

/** Reads the live database after the sign-in and stores the provider ids in the decisions file. */
export function recordProviderIds(options: {
  profileDir: string;
  decisionsFile: string;
  say?: (line: string) => void;
}): ProviderIdResult[] {
  const say = options.say ?? (() => {});
  const decisions = readDecisionsFile(options.decisionsFile);
  const path = join(options.profileDir, DATABASE_FILE);
  if (!existsSync(path)) throw new LiveProfileRefusal(`The live profile ${options.profileDir} has no database.`);
  const db = new Database(path, { readonly: true, fileMustExist: true }) as Db;
  let resolved: ReturnType<typeof resolveProviderIds>;
  try {
    resolved = resolveProviderIds(db, decisions.allowlist);
  } finally {
    db.close();
  }
  writeDecisionsFile(options.decisionsFile, { ...decisions, allowlist: resolved.allowlist });
  for (const result of resolved.outcomes)
    if (result.outcome !== 'not-applicable') say(`Provider id of ${result.role}: ${OUTCOME_TEXT[result.outcome]}.`);
  const missing = resolved.outcomes.filter((r) => r.outcome === 'not-found' || r.outcome === 'not-resolved');
  if (missing.length > 0)
    say(
      `The guard refuses sends to ${missing.map((r) => r.role).join(', ')} until each has one provider id. ` +
        'Sign in to that source and let it import, or name the member by its address or member id, then run ' +
        'npm run test:personal:setup -- --live-only.',
    );
  return resolved.outcomes;
}

// ---------------------------------------------------------------------------------------------------------------
// The sign-in step.

/**
 * Whether `<checkout>/out/main` was built with development switches: the build replaces the define of
 * src/main/devSwitches.ts with a literal, so the bundle holds `devSwitchesFrom(true)` or `devSwitchesFrom(false)`.
 */
export function devSwitchBuild(checkout: string): 'on' | 'off' | 'missing' {
  const main = join(checkout, 'out', 'main');
  if (!existsSync(join(main, 'index.js'))) return 'missing';
  const files = readdirSync(main, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => join(entry.parentPath, entry.name));
  let seen: 'on' | 'off' | 'missing' = 'missing';
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (text.includes('devSwitchesFrom(true)')) return 'on';
    if (text.includes('devSwitchesFrom(false)')) seen = 'off';
  }
  return seen;
}

/** Starts the app on `profileDir` and resolves when the contributor quits it. */
export type LiveLauncher = (profileDir: string) => Promise<void>;

/**
 * The environment changes of the live app: every `BRIEF_*` name of `env` is left out (undefined), so no fixture or
 * guard name of the shell reaches the app; the guard is on by the profile path (design D12). `BRIEF_PERSONAL_ROOT`
 * stays when it names a generated owned root in the temporary folder: the app's guard then finds that live profile
 * during the sign-in step of a test. The app accepts the name only there.
 * Each cloud Ask key name gets an empty value (fileIndexOff.ts `NO_CLOUD_ASK_KEYS`), so the sign-in app has no cloud
 * key from the shell or from the checkout's `.env` file.
 */
export function liveAppEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  let generatedRoot = false;
  try {
    generatedRoot = personalRootFromEnv(env).root !== undefined;
  } catch {
    // A value outside the temporary folder is left out.
  }
  return {
    ...Object.fromEntries(
      Object.keys(env)
        .filter((name) => name.startsWith('BRIEF_'))
        .map((name) => [name, name === PERSONAL_ROOT_ENV && generatedRoot ? env[name] : undefined]),
    ),
    ...NO_CLOUD_ASK_KEYS,
  };
}

/** Stock Electron from this checkout's `out/` on the live profile, with the environment of `liveAppEnv`. */
export const launchLiveApp: LiveLauncher = async (profileDir) => {
  const { launchStockElectron } = await import('../../e2e/helpers/stockElectronLaunch');
  const env = liveAppEnv();
  const app = await launchStockElectron(profileDir, env, { liveProfile: true });
  const electron = app.electronApp;
  if (!electron) throw new LiveProfileRefusal('The sign-in step needs stock Electron (macOS or Linux).');
  await new Promise<void>((resolve) => electron.once('close', () => resolve()));
};

export interface SignInOptions {
  root: string;
  checkout: string;
  decisionsFile: string;
  decisions: PersonalDecisions;
  say: (line: string) => void;
  /** The app start; tests give a fake. */
  launch?: LiveLauncher;
}

/** Returns true after the sign-in and the id record; false when the build cannot start the live app. */
export async function signInStep(options: SignInOptions): Promise<boolean> {
  const { say } = options;
  const build = devSwitchBuild(options.checkout);
  if (build !== 'on') {
    say(
      `Sign-in: the live profile needs a build with development switches; this checkout's out/ is ${
        build === 'missing' ? 'missing' : 'a build without them'
      }. Run npm run build:test, then npm run test:personal:setup -- --live-only.`,
    );
    return false;
  }
  const live = join(options.root, LIVE_DIR);
  say(
    `Sign-in: Brief starts on the live profile. Sign in to these sources: ${options.decisions.liveSendSourceKinds.join(', ')}.`,
  );
  if (options.decisions.liveSendSourceKinds.includes('whatsapp'))
    say('WhatsApp shows the live profile as one more linked device.');
  say('Brief refuses every send outside the allowlist on this profile. Quit Brief when the sign-in is complete.');
  await (options.launch ?? launchLiveApp)(live);
  recordProviderIds({ profileDir: live, decisionsFile: options.decisionsFile, say });
  return true;
}
