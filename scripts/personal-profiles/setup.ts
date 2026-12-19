/**
 * The setup routine of the personal test profiles (add-personal-test-profiles design D1 to D9):
 *
 *   npm run test:personal:setup [-- --reconfigure] [-- --dry-run] [-- --list-keep] [-- --live-only] [-- --no-sign-in]
 *                               [-- --keep-failed] [-- --leak-details] [-- --recheck <failed fixture directory>]
 *
 * The routine does these phases in this order, and says each phase on stdout with counts only:
 *
 * 1. `claimPersonalRoot`: make or check the owned root `~/Library/Application Support/Brief-Validation/personal/`
 *    (mode 0700, owner marker, outside the checkout and the synced folders); then `assertTargetsIdle`: stop when an
 *    app runs on the fixture profile, the live profile or a run clone; then `removeStaleWorkDirs`: remove the work and
 *    staging directories that a stopped run left, and say the count.
 * 2. `collectDecisions`: read `decisions.json`, ask in the terminal only for the decisions that it does not have, and
 *    write it with mode 0600. `--reconfigure` asks every question again, with the recorded value as the default.
 * 3. `assertSourceProfile` and `assertSourceSchema`: stop when the source profile has no Brief database, when its
 *    schema is newer than this checkout, or when a table or column of the SOURCE schema has no column class
 *    (sourceSchema.ts reads the schema from the file bytes, so SQLite never opens the source). This is before any copy.
 * 4. The space report. `--dry-run` stops here.
 * 5. Copy the source into a work directory below `fixture/` in the owned root (copy.ts), and check the column classes
 *    again on the copy. Collect the leak check values from the copy before it changes (leakCheck.ts).
 * 6. Sample (sample.ts), anonymize (anonymize.ts), rebuild the search index (rebuild.ts).
 * 7. Leak check: search the work directory for the collected values.
 * 8. Freeze (freeze.ts): write the manifest, make the fixture read-only and put it at `fixture/frozen`. A failed leak
 *    check removes the work directory and the routine exits with an error.
 * Any failure after step 4 removes the work directory. The routine only reads the source.
 * 9. `liveProfileSteps` (live.ts, design D11): make or refresh `live/` from the source, stopped by a send of the source
 *    that is not in a final state; then the sign-in step starts the app on the live profile for the contributor and,
 *    after the contributor quits it, stores the provider ids of the Slack and Teams member entries and the `self`
 *    entries in the decisions file. `--no-sign-in` stops after the live profile. `--live-only` skips steps 5 to 8.
 *
 * `--list-keep` prints the `keep` column list for review and does nothing else.
 *
 * Diagnosis of a failed leak check (each prints where it writes; the files stay in the owned root):
 * - `--keep-failed`: a failed leak check keeps the work directory as `fixture/failed-<pid>-<time>` (mode 0700) and
 *   does not remove it. It can hold source values. The stale-directory cleanup of step 1 removes it at the next run
 *   without `--recheck`.
 * - `--leak-details`: writes `leak-details.jsonl` (mode 0600) into the owned root, one line per value and place: the
 *   value, its source column and class, the form that matched, the place, the offset or the row and column, and 48
 *   bytes of context on each side. The file holds source values and is for the contributor's eyes only. The routine
 *   also prints counts by place, column, form, length and shape, without a value.
 * - `--recheck <dir>`: for a kept `fixture/failed-*` directory, makes a fresh copy of the source as step 5 does,
 *   collects the leak check values from it, removes the copy, and runs the leak check on the kept directory with
 *   `--leak-details`. It does not sample, anonymize or freeze, and it keeps the failed directories. The exit code is 1
 *   when the check fails.
 */
import Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface, type Interface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { claimPersonalRoot, type PersonalRootOptions } from '../../e2e/helpers/personalProfiles';
import { LATEST_SCHEMA_VERSION, open as openDatabase, type Db } from '../../src/db/index';
import type { ChunkEmbedder } from '../../src/db/rag/embed';
import { loadSqliteVec } from '../../src/main/sqliteVecExtension';
import { SOURCE_KINDS } from '../../src/source/kinds';
import { isEntryModule } from '../lib/entryModule';
import { anonymizeProfile } from './anonymize';
import { assertColumnClasses, keepColumns } from './columnClasses';
import { copyProfileData, copySpace, formatBytes, freeSpace, type CopyOptions } from './copy';
import { LeakCheckFailure, freezeFixture, removeTree, type FixtureManifest } from './freeze';
import {
  collectLeakNeedles,
  formatLeakAggregate,
  formatLeakReport,
  generatedFileSamples,
  searchFixture,
  writeLeakDetails,
  type LeakNeedles,
  type LeakReport,
} from './leakCheck';
import { STAGING_PREFIX, makeLiveProfile, signInStep, type LiveLauncher } from './live';
import { formatScanExclusions, offerPreCommitHook, writeScanNeedles } from './scan';
import { rebuildSearchIndex } from './rebuild';
import { sampleProfile } from './sample';
import { sourceSchemaCoverage } from './sourceSchema';
import {
  DEFAULT_SAMPLE_FRACTION,
  DEFAULT_SEND_LIMIT,
  DECISION_FIELDS,
  DecisionsError,
  SELF,
  parseDecisions,
  readDecisionsFile,
  writeDecisionsFile,
  type AllowlistEntry,
  type DateWindow,
  type PartialDecisions,
  type PersonalDecisions,
} from './decisions';

export const DECISIONS_FILE = 'decisions.json';
/** The secret of the replacements (design D5): 32 random bytes, mode 0600. */
export const KEY_FILE = 'key';
const KEY_BYTES = 32;
/** The fixture's folder in the owned root: `frozen/` and the work directories of builds. */
export const FIXTURE_DIR = 'fixture';
export const FROZEN_DIR = 'frozen';
/** The work directory of a build: `fixture/work-<pid>-<time>`. */
const WORK_PREFIX = 'work-';
/** A work directory that a failed leak check kept (`--keep-failed`): `fixture/failed-<pid>-<time>`. */
export const FAILED_PREFIX = 'failed-';
/** The Brief database file of a profile directory. */
const DATABASE_FILE = 'brief.db';
/** This checkout: the sign-in step starts the app from its `out/`. */
const CHECKOUT = fileURLToPath(new URL('../..', import.meta.url));
/** The browser-session sources (design D11): the live tier sends from these. */
const LIVE_TIER_HINT = ['gmail', 'outlook-mail', 'teams', 'slack', 'whatsapp'];

/** The terminal, or scripted answers in a test. */
export interface SetupIO {
  ask(question: string): Promise<string>;
  say(line: string): void;
}

export interface SetupOptions extends PersonalRootOptions {
  io: SetupIO;
  /** Ask every question again. */
  reconfigure?: boolean;
  /** Stop after the schema check and the space report, before any copy. */
  dryRun?: boolean;
  /** The embedding runtime of the rebuild. Default: none, so the fixture has no vectors (design D8). */
  embedder?: ChunkEmbedder | null;
  /** The copy method; tests force one. */
  copyMethod?: CopyOptions['method'];
  /** Make or refresh only the live profile and sign in; no fixture build. */
  liveOnly?: boolean;
  /** Start the app for the sign-in after the live profile (default true). */
  signIn?: boolean;
  /** The app start of the sign-in step; tests give a fake. */
  launchLiveApp?: LiveLauncher;
  /** Test hooks between phases. */
  hooks?: { afterAnonymize?: (workDir: string) => void | Promise<void> };
  /** A failed leak check keeps the work directory as `fixture/failed-<pid>-<time>`. */
  keepFailed?: boolean;
  /** Write `leak-details.jsonl` (source values, mode 0600) and print the counts by place. */
  leakDetails?: boolean;
  /** Check a kept failed fixture again (see the module comment); no build. */
  recheck?: string;
}

export interface SetupResult {
  root: string;
  decisions: PersonalDecisions;
  /** The manifest of the frozen fixture; absent after a dry run, with `liveOnly` and with `recheck`. */
  manifest?: FixtureManifest;
  /** The leak report of `recheck`. */
  recheck?: LeakReport;
}

export interface SetupArgs {
  reconfigure: boolean;
  dryRun: boolean;
  listKeep: boolean;
  liveOnly: boolean;
  signIn: boolean;
  keepFailed: boolean;
  leakDetails: boolean;
  recheck?: string;
}

const USAGE =
  'The arguments are --reconfigure, --dry-run, --list-keep, --live-only, --no-sign-in, --keep-failed, ' +
  '--leak-details and --recheck <failed fixture directory>.';

/** A stop of the routine. The message says what to do; it never holds a value of the decisions. */
export class SetupRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupRefusal';
  }
}

export function parseSetupArgs(args: readonly string[]): SetupArgs {
  const out: SetupArgs = {
    reconfigure: false,
    dryRun: false,
    listKeep: false,
    liveOnly: false,
    signIn: true,
    keepFailed: false,
    leakDetails: false,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--reconfigure') out.reconfigure = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--list-keep') out.listKeep = true;
    else if (arg === '--live-only') out.liveOnly = true;
    else if (arg === '--no-sign-in') out.signIn = false;
    else if (arg === '--keep-failed') out.keepFailed = true;
    else if (arg === '--leak-details') out.leakDetails = true;
    else if (arg.startsWith('--recheck=')) out.recheck = arg.slice('--recheck='.length);
    else if (arg === '--recheck') {
      const dir = args[++i];
      if (dir === undefined || dir.startsWith('--'))
        throw new SetupRefusal(`--recheck needs the failed fixture directory. ${USAGE}`);
      out.recheck = dir;
    } else throw new SetupRefusal(`Unknown argument: ${arg}. ${USAGE}`);
  }
  if (out.recheck !== undefined && out.recheck === '')
    throw new SetupRefusal(`--recheck needs the failed fixture directory. ${USAGE}`);
  return out;
}

/** The profile directories that the routine writes. An app that runs on one of them must stop first. */
function targetProfiles(root: string): string[] {
  const runs = join(root, 'runs');
  const clones = existsSync(runs)
    ? readdirSync(runs, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(runs, entry.name))
    : [];
  return [join(root, 'fixture', 'frozen'), join(root, 'live'), ...clones];
}

/** Step 2. Chromium keeps the `SingletonLock` link, which points at no file, while an app runs on the profile. */
export function assertTargetsIdle(root: string): void {
  for (const profile of targetProfiles(root))
    if (lstatSync(join(profile, 'SingletonLock'), { throwIfNoEntry: false }))
      throw new SetupRefusal(`An app runs on ${profile}. Quit that app, then run the setup again.`);
}

/** True when a process with `pid` runs. A process of another user (EPERM) runs too. */
function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The directories of `dir` whose name is `<prefix><pid>-<time>`, with the pid. Links are not followed. */
function runDirectories(dir: string, prefix: string): Array<{ path: string; pid: number }> {
  if (!existsSync(dir)) return [];
  const pattern = new RegExp(`^${prefix}(\\d+)-\\d+$`);
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const pid = entry.isDirectory() ? Number(pattern.exec(entry.name)?.[1] ?? 0) : 0;
    return pid > 0 ? [{ path: join(dir, entry.name), pid }] : [];
  });
}

/**
 * Step 1. A stopped run leaves its work directory (`fixture/work-<pid>-<time>`) or its staging directory
 * (`live-work-<pid>-<time>`) with source data in it, and `--keep-failed` leaves `fixture/failed-<pid>-<time>`.
 * Removes each one whose process does not run, and returns the count. `fixture/frozen`, `live` and `runs/` never match
 * the names.
 */
export function removeStaleWorkDirs(root: string): number {
  let removed = 0;
  for (const { path, pid } of [
    ...runDirectories(join(root, FIXTURE_DIR), WORK_PREFIX),
    ...runDirectories(join(root, FIXTURE_DIR), FAILED_PREFIX),
    ...runDirectories(root, STAGING_PREFIX),
  ])
    if (!processRuns(pid)) {
      removeTree(path);
      removed++;
    }
  return removed;
}

/** Step 4. The routine only checks that the database exists; it changes nothing in the source. */
export function assertSourceProfile(sourceProfile: string): void {
  if (!existsSync(join(sourceProfile, DATABASE_FILE)))
    throw new SetupRefusal(
      `The source profile ${sourceProfile} has no Brief database (${DATABASE_FILE}). ` +
        'Run npm run test:personal:setup -- --reconfigure and name a Brief profile directory.',
    );
}

/** Asks `question` until `parse` accepts the answer. A refusal names the reason, never the answer. */
async function askUntilValid<T>(io: SetupIO, question: string, parse: (answer: string) => T): Promise<T> {
  for (;;) {
    const answer = (await io.ask(question)).trim();
    try {
      return parse(answer);
    } catch (error) {
      if (!(error instanceof DecisionsError)) throw error;
      io.say(`Not accepted (${error.reason}). Try again.`);
    }
  }
}

function withDefault(question: string, current: string | undefined): string {
  return current === undefined || current === '' ? `${question}: ` : `${question} [${current}]: `;
}

function kindList(answer: string): string[] {
  return answer.split(/[\s,]+/).filter((kind) => kind !== '');
}

function formatWindow(window: DateWindow | undefined): string | undefined {
  return window ? `${window.from ?? ''}..${window.to ?? ''}` : undefined;
}

/** Reads `from..to`, where either side can be empty. Any other form is refused as `date-window-invalid`. */
function parseWindow(answer: string): DateWindow {
  const parts = answer.split('..').map((part) => part.trim());
  const [from, to] = parts;
  const window = parts.length === 2 ? { ...(from ? { from } : {}), ...(to ? { to } : {}) } : { from: answer };
  return parseDecisions({ dateWindow: window }, { partial: true }).dateWindow!;
}

async function askAllowlist(
  io: SetupIO,
  live: PersonalDecisions['liveSendSourceKinds'],
  current: AllowlistEntry[] | undefined,
): Promise<AllowlistEntry[]> {
  io.say(
    `Allowlist: the only recipients that live tests can send to. Give one entry per line as "role source-kind value". ` +
      `The value is an address, a phone number, a Slack or Teams member id, "slackbot", or "${SELF}" for the ` +
      "account's own conversation. A Slack member is found by its member id or address, never by its name.",
  );
  const entries: AllowlistEntry[] = [];
  for (;;) {
    const keep = entries.length === 0 && current !== undefined && current.length > 0;
    const end = keep ? `empty line keeps the ${current.length} recorded entries` : 'empty line to finish';
    const entry = await askUntilValid<AllowlistEntry | AllowlistEntry[]>(
      io,
      `Allowlist entry ${entries.length + 1} (${end}): `,
      (answer) => {
        if (answer === '') {
          if (keep)
            return parseDecisions({ liveSendSourceKinds: live, allowlist: current }, { partial: true }).allowlist!;
          return parseDecisions({ liveSendSourceKinds: live, allowlist: entries }, { partial: true }).allowlist!;
        }
        const [role, sourceKind, ...value] = answer.split(/\s+/);
        const candidate = { role, sourceKind, ...(value.length ? { value: value.join(' ') } : {}) };
        return parseDecisions(
          { liveSendSourceKinds: live, allowlist: [...entries, candidate] },
          { partial: true },
        ).allowlist!.slice(-1)[0]!;
      },
    );
    if (Array.isArray(entry)) return entry;
    entries.push(entry);
  }
}

/**
 * Step 3. Asks only for what the decisions file does not have, or everything with `reconfigure`, and writes the file
 * when it asked something. With no file, it also asks for the optional date window.
 */
export async function collectDecisions(
  file: string,
  io: SetupIO,
  options: { reconfigure: boolean; home: string },
): Promise<PersonalDecisions> {
  let recorded: PartialDecisions | null = null;
  if (existsSync(file) || lstatSync(file, { throwIfNoEntry: false })) {
    try {
      recorded = readDecisionsFile(file, { partial: true });
    } catch (error) {
      if (!(error instanceof DecisionsError)) throw error;
      if (!options.reconfigure)
        throw new SetupRefusal(
          `The decisions file ${file} is not valid (${error.message}). ` +
            'Run npm run test:personal:setup -- --reconfigure to answer the questions again.',
        );
      io.say(`The decisions file is not valid (${error.reason}). The routine asks every question again.`);
    }
  }
  const askAll = options.reconfigure || recorded === null;
  const current: PartialDecisions = recorded ?? {};
  const next: PartialDecisions = { ...current, version: 1 };
  const asks = (field: (typeof DECISION_FIELDS)[number]): boolean => askAll || current[field] === undefined;
  let asked = false;

  if (asks('sourceProfile')) {
    asked = true;
    const suggestion = current.sourceProfile ?? join(options.home, 'Library', 'Application Support', 'brief');
    next.sourceProfile = await askUntilValid(io, withDefault('Source profile directory', suggestion), (answer) => {
      const path = answer === '' ? suggestion : answer.startsWith('~/') ? join(options.home, answer.slice(2)) : answer;
      return parseDecisions({ sourceProfile: path }, { partial: true }).sourceProfile!;
    });
  }
  if (asks('sampleFraction')) {
    asked = true;
    const fallback = current.sampleFraction ?? DEFAULT_SAMPLE_FRACTION;
    next.sampleFraction = await askUntilValid(
      io,
      withDefault('Sample fraction of the source rows, more than 0 and at most 1', fallback.toFixed(2)),
      (answer) =>
        parseDecisions({ sampleFraction: answer === '' ? fallback : Number(answer) }, { partial: true })
          .sampleFraction!,
    );
  }
  if (askAll) {
    asked = true;
    const window = await askUntilValid(
      io,
      withDefault(
        'Date window as YYYY-MM-DD..YYYY-MM-DD, either side can be empty ("none" for no window)',
        formatWindow(current.dateWindow),
      ),
      (answer) => (answer === 'none' ? undefined : answer === '' ? current.dateWindow : parseWindow(answer)),
    );
    if (window) next.dateWindow = window;
    else delete next.dateWindow;
  }
  if (asks('fixtureSourceKinds')) {
    asked = true;
    const fallback = current.fixtureSourceKinds ?? [...SOURCE_KINDS];
    io.say(`Source kinds: ${SOURCE_KINDS.join(', ')}.`);
    next.fixtureSourceKinds = await askUntilValid(
      io,
      withDefault('Source kinds to keep in the fixture', fallback.join(',')),
      (answer) =>
        parseDecisions({ fixtureSourceKinds: answer === '' ? fallback : kindList(answer) }, { partial: true })
          .fixtureSourceKinds!,
    );
  }
  if (asks('liveSendSourceKinds')) {
    asked = true;
    const fallback = current.liveSendSourceKinds;
    next.liveSendSourceKinds = await askUntilValid(
      io,
      withDefault(
        `Source kinds that live tests can send from (for example ${LIVE_TIER_HINT.join(',')})`,
        fallback?.join(','),
      ),
      (answer) => {
        const kinds = answer === '' ? (fallback ?? []) : kindList(answer);
        if (kinds.length === 0) throw new DecisionsError('source-kinds-empty', 'liveSendSourceKinds');
        return parseDecisions({ liveSendSourceKinds: kinds }, { partial: true }).liveSendSourceKinds!;
      },
    );
  }
  if (asks('allowlist')) {
    asked = true;
    next.allowlist = await askAllowlist(io, next.liveSendSourceKinds!, current.allowlist);
  }
  if (asks('sendLimit')) {
    asked = true;
    const fallback = current.sendLimit ?? DEFAULT_SEND_LIMIT;
    next.sendLimit = await askUntilValid(
      io,
      withDefault('Limit of sends per app run', String(fallback)),
      (answer) =>
        parseDecisions({ sendLimit: answer === '' ? fallback : Number(answer) }, { partial: true }).sendLimit!,
    );
  }

  let decisions: PersonalDecisions;
  try {
    decisions = parseDecisions(next);
  } catch (error) {
    if (!(error instanceof DecisionsError)) throw error;
    throw new SetupRefusal(
      `The decisions are not complete (${error.message}). Run npm run test:personal:setup -- --reconfigure.`,
    );
  }
  if (asked) {
    writeDecisionsFile(file, decisions);
    io.say(`The decisions are recorded in ${file}.`);
  }
  return decisions;
}

/**
 * Phase 3, before any copy. The schema comes from the file bytes (sourceSchema.ts), so the source stays as it is. A
 * table that the current migrations do not make (a table of an older or a newer build) stops the build: the
 * contributor decides what to do with it.
 */
export function assertSourceSchema(sourceProfile: string): number | null {
  const coverage = sourceSchemaCoverage(join(sourceProfile, DATABASE_FILE));
  if (!coverage.briefDatabase)
    throw new SetupRefusal(
      `The source profile ${sourceProfile} has no Brief database (${DATABASE_FILE} has no record table).`,
    );
  if (coverage.version !== null && coverage.version > LATEST_SCHEMA_VERSION)
    throw new SetupRefusal(
      `The source profile has schema version ${coverage.version}; this checkout knows versions up to ${LATEST_SCHEMA_VERSION}. ` +
        'Update the checkout, then run the setup again. Nothing was copied.',
    );
  const problems: string[] = [];
  if (coverage.unknownTables.length > 0)
    problems.push(
      `the source has tables that the current migrations do not make: ${coverage.unknownTables.join(', ')}. ` +
        'Decide for each table: classify its columns in scripts/personal-profiles/columnClasses.ts and give it a ' +
        'rule in scripts/personal-profiles/sampleRules.ts, or remove it from the source with the build that made it',
    );
  const known = coverage.unclassifiedColumns.filter(
    (column) => !coverage.unknownTables.includes(column.slice(0, column.indexOf('.'))),
  );
  if (known.length > 0)
    problems.push(
      `these columns have no class: ${known.join(', ')}. Add each to scripts/personal-profiles/columnClasses.ts`,
    );
  if (coverage.unreadableTables.length > 0)
    problems.push(`the columns of these tables cannot be read: ${coverage.unreadableTables.join(', ')}`);
  if (problems.length > 0) throw new SetupRefusal(`The build stops before any copy: ${problems.join('; ')}.`);
  return coverage.version;
}

/** Reads the fixture key, or makes it on the first build: 32 random bytes, mode 0600. Refuses a link or another mode. */
export function readOrCreateKey(root: string): Buffer {
  const path = join(root, KEY_FILE);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) {
    const key = randomBytes(KEY_BYTES);
    writeFileSync(path, key, { flag: 'wx', mode: 0o600 });
    chmodSync(path, 0o600);
    return key;
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new SetupRefusal(`The key file ${path} must be a file.`);
  if ((info.mode & 0o777) !== 0o600) throw new SetupRefusal(`The key file ${path} must have mode 0600.`);
  const key = readFileSync(path);
  if (key.length !== KEY_BYTES) throw new SetupRefusal(`The key file ${path} must hold ${KEY_BYTES} bytes.`);
  return key;
}

/**
 * Step 9 (design D11): make or refresh the live profile, then, unless `signIn` is false, the sign-in step. A send of the
 * source that is not in a final state stops the step (LiveProfileRefusal) before `live/` changes.
 */
async function liveProfileSteps(
  root: string,
  decisions: PersonalDecisions,
  options: SetupOptions,
  phase: (name: string, line: string) => void,
): Promise<void> {
  const { io } = options;
  const home = resolve(options.home ?? homedir());
  const live = makeLiveProfile({
    root,
    sourceProfile: decisions.sourceProfile,
    rootOptions: { root, home, ...(options.checkout ? { checkout: options.checkout } : {}) },
    ...(options.copyMethod ? { method: options.copyMethod } : {}),
    say: io.say,
  });
  phase('live', `${live.refreshed ? 'refreshed' : 'made'} ${live.dir}.`);
  if (options.signIn === false) {
    io.say('Sign-in: skipped (--no-sign-in). Run npm run test:personal:setup -- --live-only to sign in later.');
    return;
  }
  const signedIn = await signInStep({
    root,
    checkout: resolve(options.checkout ?? CHECKOUT),
    decisionsFile: join(root, DECISIONS_FILE),
    decisions,
    say: io.say,
    ...(options.launchLiveApp ? { launch: options.launchLiveApp } : {}),
  });
  phase('sign-in', signedIn ? 'the provider ids are recorded in the decisions file.' : 'not done.');
}

function sumValues(values: Record<string, number>): number {
  return Object.values(values).reduce((a, b) => a + b, 0);
}

/**
 * Step 5: copies the source into `workDir` and collects the leak check values from the copy. The copy is the first
 * database that SQLite opens: the classes are checked again (a change only in the source's log after the file read),
 * and the values are collected before the copy changes.
 */
function copyAndCollect(
  workDir: string,
  key: Buffer,
  decisions: PersonalDecisions,
  options: SetupOptions,
  phase: (name: string, line: string) => void,
): LeakNeedles {
  const { io } = options;
  const copied = copyProfileData({
    source: decisions.sourceProfile,
    target: workDir,
    say: io.say,
    ...(options.copyMethod ? { method: options.copyMethod } : {}),
  });
  phase('copy', `${copied.copied.length} entries by ${copied.method} after ${copied.attempts} attempt(s).`);
  // A source that an older build wrote has an older schema. The copy, never the source, gets this build's migrations,
  // so that every later step works on the tables and columns that the column classes and the sample rules name.
  openDatabase(join(workDir, DATABASE_FILE)).close();
  const db = new Database(join(workDir, DATABASE_FILE), { readonly: true, fileMustExist: true }) as Db;
  try {
    loadSqliteVec(db);
    assertColumnClasses(db);
    return collectLeakNeedles(db, { key, say: io.say });
  } finally {
    db.close();
  }
}

/** Writes the details file (source values, mode 0600) and prints the counts by place, without a value. */
function reportLeakDetails(root: string, leak: LeakReport, io: SetupIO): void {
  if (!leak.details) return;
  const path = writeLeakDetails(root, leak.details);
  io.say(
    `Leak details: ${leak.details.length} entries in ${path} (mode 0600). The file holds source values: it is for ` +
      'your eyes only. Do not share, attach or commit it, and remove it when the diagnosis is done.',
  );
  for (const line of formatLeakAggregate(leak.details)) io.say(line);
}

/** `--keep-failed`: moves the work directory of a failed leak check to `fixture/failed-<pid>-<time>`, mode 0700. */
function keepFailedFixture(fixtureRoot: string, workDir: string, io: SetupIO): string {
  const kept = join(fixtureRoot, `${FAILED_PREFIX}${process.pid}-${Date.now()}`);
  renameSync(workDir, kept);
  chmodSync(kept, 0o700);
  io.say(
    `Kept the failed fixture at ${kept} (mode 0700). It can hold source values. Check it again with ` +
      `npm run test:personal:setup -- --recheck ${kept}; the next run without --recheck removes it.`,
  );
  return kept;
}

/** Phases 5 to 8 in a work directory below the owned root. Any failure removes the work directory. */
async function buildFixture(
  root: string,
  decisions: PersonalDecisions,
  options: SetupOptions,
  phase: (name: string, line: string) => void,
): Promise<FixtureManifest> {
  const { io } = options;
  const key = readOrCreateKey(root);
  const fixtureRoot = join(root, FIXTURE_DIR);
  mkdirSync(fixtureRoot, { recursive: true, mode: 0o700 });
  const workDir = join(fixtureRoot, `${WORK_PREFIX}${process.pid}-${Date.now()}`);
  try {
    const needles = copyAndCollect(workDir, key, decisions, options, phase);

    const sample = sampleProfile(workDir, {
      fraction: decisions.sampleFraction,
      key,
      sourceKinds: decisions.fixtureSourceKinds,
      ...(decisions.dateWindow ? { dateWindow: decisions.dateWindow } : {}),
      say: io.say,
    });
    phase('sample', `kept ${sample.keptRows} of ${sample.sourceRows} records; removed ${sample.removedFiles} files.`);

    const anonymized = await anonymizeProfile(workDir, { key, say: io.say });
    phase(
      'anonymize',
      `${anonymized.rows} rows in ${anonymized.tables} tables; ${anonymized.files.generated} files generated.`,
    );
    await options.hooks?.afterAnonymize?.(workDir);

    const rebuild = await rebuildSearchIndex(workDir, { embedder: options.embedder ?? null, say: io.say });
    phase(
      'rebuild',
      `${rebuild.documents} documents; vectors ${rebuild.vectors ? 'built' : `absent (${rebuild.vectorsReason})`}; ` +
        `file index absent (${rebuild.fileIndexReason}).`,
    );
    if (!rebuild.vectors) io.say('The personal specs that need vectors skip on this fixture.');
    io.say('The personal specs that need the file index of images and PDF pages skip on this fixture.');

    const leak = searchFixture(needles, workDir, {
      say: io.say,
      generated: await generatedFileSamples(),
      details: options.leakDetails === true,
    });
    reportLeakDetails(root, leak, io);
    // A failed check prints its report once, in the message of LeakCheckFailure.
    if (leak.passed) for (const line of formatLeakReport(leak)) io.say(line);
    else if (options.keepFailed) throw new LeakCheckFailure(leak, keepFailedFixture(fixtureRoot, workDir, io));
    const manifest = freezeFixture({
      workDir,
      frozenDir: join(fixtureRoot, FROZEN_DIR),
      leak,
      sample,
      rebuild,
      sampleFraction: decisions.sampleFraction,
      ...(decisions.dateWindow ? { dateWindow: decisions.dateWindow } : {}),
      sourceKinds: decisions.fixtureSourceKinds,
      say: io.say,
    });
    phase(
      'freeze',
      `${sumValues(manifest.rowsBySourceKind)} records in ${Object.keys(manifest.rowsBySourceKind).length} source kinds; ` +
        `shapes: ${manifest.shapes.join(', ') || 'none'}.`,
    );
    // The tracked-file check (design D13) searches for the same source values, by keyed hash, without the source.
    phase('scan', formatScanExclusions(writeScanNeedles(root, needles, key)));
    return manifest;
  } catch (error) {
    removeTree(workDir);
    throw error;
  }
}

/** The kept failed fixture that `--recheck` names: a `fixture/failed-<pid>-<time>` directory of the owned root. */
function failedFixtureDir(root: string, given: string): string {
  const dir = resolve(given);
  const info = lstatSync(dir, { throwIfNoEntry: false });
  if (
    dirname(dir) !== join(root, FIXTURE_DIR) ||
    !new RegExp(`^${FAILED_PREFIX}\\d+-\\d+$`).test(basename(dir)) ||
    !info?.isDirectory() ||
    !existsSync(join(dir, DATABASE_FILE))
  )
    throw new SetupRefusal(
      `--recheck needs a failed fixture that --keep-failed kept: ${join(root, FIXTURE_DIR, `${FAILED_PREFIX}<pid>-<time>`)}.`,
    );
  return dir;
}

/**
 * `--recheck`: collects the leak check values from a fresh copy of the source (step 5, the copy is removed after) and
 * searches the kept failed fixture, with the details. Nothing is sampled, anonymized or frozen.
 */
async function recheckFailedFixture(
  root: string,
  failedDir: string,
  decisions: PersonalDecisions,
  options: SetupOptions,
  phase: (name: string, line: string) => void,
): Promise<LeakReport> {
  const { io } = options;
  const key = readOrCreateKey(root);
  const workDir = join(root, FIXTURE_DIR, `${WORK_PREFIX}${process.pid}-${Date.now()}`);
  let needles: LeakNeedles;
  try {
    needles = copyAndCollect(workDir, key, decisions, options, phase);
  } finally {
    removeTree(workDir);
  }
  const leak = searchFixture(needles, failedDir, {
    say: io.say,
    generated: await generatedFileSamples(),
    details: true,
  });
  reportLeakDetails(root, leak, io);
  for (const line of formatLeakReport(leak)) io.say(line);
  phase('recheck', `${leak.passed ? 'passed' : 'FAILED'} on ${failedDir}; nothing was frozen.`);
  return leak;
}

export async function runSetup(options: SetupOptions): Promise<SetupResult> {
  const { io } = options;
  const phase = (name: string, line: string): void => io.say(`Phase ${name}: ${line}`);
  const home = resolve(options.home ?? homedir());
  const root = claimPersonalRoot(options);
  assertTargetsIdle(root);
  const failedDir = options.recheck === undefined ? null : failedFixtureDir(root, options.recheck);
  // A recheck keeps the failed fixtures; any other run removes them with the other leftovers.
  const removed = failedDir ? 0 : removeStaleWorkDirs(root);
  phase(
    'root',
    'the owned root is ready and no app runs on a target profile' +
      (removed > 0
        ? `; removed ${removed} leftover work director${removed === 1 ? 'y' : 'ies'} of a stopped or failed run.`
        : '.'),
  );
  const firstRun = options.reconfigure === true || !lstatSync(join(root, DECISIONS_FILE), { throwIfNoEntry: false });
  const decisions = await collectDecisions(join(root, DECISIONS_FILE), io, {
    reconfigure: options.reconfigure ?? false,
    home,
  });
  phase('decisions', `${decisions.fixtureSourceKinds.length} source kinds for the fixture.`);
  // Design D13: the routine offers the local check only when it asks its questions, so a later run asks nothing.
  if (firstRun) await offerPreCommitHook(io, resolve(options.checkout ?? CHECKOUT));
  assertSourceProfile(decisions.sourceProfile);
  const version = assertSourceSchema(decisions.sourceProfile);
  phase('schema', `the source schema (version ${version ?? 'none'}) has a class for every column.`);
  const space = copySpace(decisions.sourceProfile);
  phase(
    'space',
    `database ${formatBytes(space.database)}, data ${formatBytes(space.data)}. A copy on a volume without clones needs ` +
      `about ${formatBytes(space.plainCopy)}; the volume of the owned root has ${formatBytes(freeSpace(root))} free. ` +
      'A clone on APFS uses almost none.',
  );
  if (options.dryRun) {
    io.say('Dry run: the routine stops before the copy.');
    return { root, decisions };
  }
  if (failedDir)
    return { root, decisions, recheck: await recheckFailedFixture(root, failedDir, decisions, options, phase) };
  if (options.liveOnly) {
    await liveProfileSteps(root, decisions, options, phase);
    return { root, decisions };
  }
  const manifest = await buildFixture(root, decisions, options, phase);
  await liveProfileSteps(root, decisions, options, phase);
  return { root, decisions, manifest };
}

/** The command: returns the exit code. A refusal and a failed leak check print their message and return 1. */
export async function runSetupCli(
  args: readonly string[],
  io: SetupIO,
  options: Omit<SetupOptions, 'io'> = {},
): Promise<number> {
  try {
    const parsed = parseSetupArgs(args);
    if (parsed.listKeep) {
      for (const column of keepColumns()) io.say(column);
      return 0;
    }
    const result = await runSetup({
      ...options,
      reconfigure: parsed.reconfigure,
      dryRun: parsed.dryRun,
      liveOnly: parsed.liveOnly,
      signIn: options.signIn !== false && parsed.signIn,
      keepFailed: options.keepFailed === true || parsed.keepFailed,
      leakDetails: options.leakDetails === true || parsed.leakDetails,
      ...(parsed.recheck !== undefined ? { recheck: parsed.recheck } : {}),
      io,
    });
    return result.recheck && !result.recheck.passed ? 1 : 0;
  } catch (error) {
    io.say(`test:personal:setup: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

/**
 * The questions of the terminal. A question that standard input cannot answer never settles, and Node then exits with
 * code 0; so a question rejects when the input has ended, also a question asked after the end.
 */
export function askUntilInputEnds(terminal: Interface): (question: string) => Promise<string> {
  let ended = false;
  const endError = (): Error =>
    new Error('The routine needs an answer, and standard input has ended. Run it in a terminal.');
  const inputEnded = new Promise<never>((_, reject) =>
    terminal.once('close', () => {
      ended = true;
      reject(endError());
    }),
  );
  inputEnded.catch(() => undefined);
  return (question) => (ended ? Promise.reject(endError()) : Promise.race([terminal.question(question), inputEnded]));
}

async function main(): Promise<void> {
  // The server of vite-node ends the process with code 0 when standard input ends. Without a terminal, that occurs at
  // the first pause of a long run, and the routine stops with no message and leaves its work directory. The routine
  // owns its input, so it removes that listener before it makes its own.
  if (!process.stdin.isTTY) process.stdin.removeAllListeners('end');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const ask = askUntilInputEnds(terminal);
  let finished = false;
  process.on('beforeExit', () => {
    if (finished) return;
    console.error('test:personal:setup: the routine stopped before it finished. Run it again.');
    process.exitCode = 1;
  });
  try {
    process.exitCode = await runSetupCli(process.argv.slice(2), {
      ask,
      say: (line) => console.log(line),
    });
    finished = true;
  } catch (error) {
    finished = true;
    console.error(`test:personal:setup: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    terminal.close();
  }
}

if (isEntryModule(import.meta.url, process.argv[1])) await main();
