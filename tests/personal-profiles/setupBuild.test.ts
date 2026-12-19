/**
 * add-personal-test-profiles task 5.4: the whole setup routine on a generated source profile, with the owned root, the
 * home folder and the checkout in the temporary folder. No case reads a real profile or the real owned root.
 */
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { expectFileIndexOff } from './fileIndexPolicy';
import { claimPersonalRoot, defaultPersonalRoot, PERSONAL_OWNER_MARKER } from '../../e2e/helpers/personalProfiles';
import { LATEST_SCHEMA_VERSION, open } from '../../src/db/index';
import { openAt } from '../../src/db/testing/openAt';
import { SOURCE_KINDS } from '../../src/source/kinds';
import { keepColumns } from '../../scripts/personal-profiles/columnClasses';
import { writeDecisionsFile, type PersonalDecisions } from '../../scripts/personal-profiles/decisions';
import { MANIFEST_FILE, makeWritable, verifyFixture } from '../../scripts/personal-profiles/freeze';
import { LEAK_DETAILS_FILE, type LeakDetail } from '../../scripts/personal-profiles/leakCheck';
import { LIVE_DIR } from '../../scripts/personal-profiles/live';
import { SCAN_NEEDLES_FILE } from '../../scripts/personal-profiles/scan';
import {
  DECISIONS_FILE,
  FAILED_PREFIX,
  FIXTURE_DIR,
  FROZEN_DIR,
  KEY_FILE,
  parseSetupArgs,
  removeStaleWorkDirs,
  runSetup,
  runSetupCli,
  type SetupIO,
} from '../../scripts/personal-profiles/setup';
import { PERSON, SOURCE_WORD, makeGeneratedProfile } from './generatedProfile';

let template = '';
const made: string[] = [];

beforeAll(async () => {
  template = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-build-template-')));
  await makeGeneratedProfile(join(template, 'profile'));
}, 60_000);

afterEach(() => {
  for (const dir of made.splice(0)) {
    makeWritable(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});
afterAll(() => {
  if (template) rmSync(template, { recursive: true, force: true });
});

/** A fake home and checkout, a copy of the generated profile as the source, and a complete decisions file. */
function sandbox(): { base: string; home: string; checkout: string; source: string; root: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-build-')));
  made.push(base);
  const home = join(base, 'home');
  const checkout = join(base, 'checkout');
  const source = join(base, 'source-profile');
  cpSync(join(template, 'profile'), source, { recursive: true });
  mkdirSync(checkout);
  const root = defaultPersonalRoot(home);
  claimPersonalRoot({ root, home, checkout });
  const decisions: PersonalDecisions = {
    version: 1,
    sourceProfile: source,
    sampleFraction: 0.4,
    fixtureSourceKinds: [...SOURCE_KINDS],
    liveSendSourceKinds: ['gmail'],
    allowlist: [{ role: 'email', sourceKind: 'gmail', value: 'recipient@example.com' }],
    sendLimit: 5,
  };
  writeDecisionsFile(join(root, DECISIONS_FILE), decisions);
  return { base, home, checkout, source, root };
}

function recorder(): SetupIO & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    ask: (question) => Promise.reject(Error(`Unexpected question: ${question}`)),
    say: (line) => {
      lines.push(line);
    },
  };
}

/** Every file under `dir` with its size and modification time. */
function snapshot(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => {
      const info = statSync(path);
      return `${relative(dir, path)}:${info.isDirectory() ? 'dir' : info.size}:${info.mtimeMs}`;
    });
}

describe('the setup routine', () => {
  it('builds a frozen fixture whose manifest matches, from a generated profile, in less than 60 seconds', async () => {
    const box = sandbox();
    const before = snapshot(box.source);
    const io = recorder();
    const started = Date.now();
    const result = await runSetup({ root: box.root, home: box.home, checkout: box.checkout, io });
    expect(Date.now() - started).toBeLessThan(60_000);

    const frozen = join(box.root, FIXTURE_DIR, FROZEN_DIR);
    const manifest = verifyFixture(frozen);
    expect(result.manifest).toEqual(manifest);
    const db = new Database(join(frozen, 'brief.db'), { readonly: true });
    const rows = Object.fromEntries(
      (
        db.prepare('SELECT kind, count(*) AS n FROM source_records GROUP BY kind').all() as Array<{
          kind: string;
          n: number;
        }>
      ).map((row) => [row.kind, row.n]),
    );
    expect(db.prepare('SELECT count(*) AS n FROM rag_documents').get()).toEqual({
      n: expect.any(Number) as number,
    });
    expect((db.prepare('SELECT count(*) AS n FROM rag_documents').get() as { n: number }).n).toBeGreaterThan(0);
    db.close();
    // The fixture stores the file index policy "off": an app on a clone sends no file page to a cloud vendor.
    expectFileIndexOff(join(frozen, 'brief.db'));
    expect(manifest.rowsBySourceKind).toEqual(rows);
    expect(manifest.vectors).toBe(false);
    expect(manifest.fileIndex).toBe(false);
    expect(manifest.fileIndexReason).toBe('no-file-index-runtime');
    expect(manifest.shapes.length).toBeGreaterThan(0);
    expect(manifest.leakCheck.checked).toBeGreaterThan(0);
    // The fixture holds no sign-in, and the source is unchanged.
    expect(existsSync(join(frozen, 'browser-profile'))).toBe(false);
    expect(snapshot(box.source)).toEqual(before);
    // No work directory stays; the root holds the marker, the decisions, the key, the fixture and the live profile.
    expect(readdirSync(join(box.root, FIXTURE_DIR))).toEqual([FROZEN_DIR]);
    expect(readdirSync(box.root).sort()).toEqual(
      [PERSONAL_OWNER_MARKER, DECISIONS_FILE, FIXTURE_DIR, KEY_FILE, LIVE_DIR, SCAN_NEEDLES_FILE].sort(),
    );
    expect(existsSync(join(box.root, LIVE_DIR, 'brief.db'))).toBe(true);
    expect(existsSync(join(box.root, LIVE_DIR, 'browser-profile'))).toBe(false);
    expect(statSync(join(box.root, KEY_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(join(box.root, SCAN_NEEDLES_FILE)).mode & 0o777).toBe(0o600);
    // Progress by phase, with counts only.
    const text = io.lines.join('\n');
    for (const phase of [
      'root',
      'decisions',
      'schema',
      'space',
      'copy',
      'sample',
      'anonymize',
      'rebuild',
      'freeze',
      'scan',
      'live',
    ])
      expect(text).toContain(`Phase ${phase}:`);
    expect(text).toMatch(/Leak check: passed/);
    expect(text).toMatch(/Phase scan: \d+ identity values of the source .*; left out: /);
    expect(text).not.toContain(PERSON(1));
    expect(text).not.toContain(SOURCE_WORD);
    // The fake checkout has no build, so the sign-in step names the build command and starts no app.
    expect(text).toMatch(/npm run build:test/);
    expect(text).toContain('Phase sign-in: not done.');
    expect(JSON.stringify(manifest)).not.toContain(SOURCE_WORD);
    expect(existsSync(join(frozen, MANIFEST_FILE))).toBe(true);
  }, 60_000);

  it('migrates its copy, not the source, when an older build wrote the source profile', async () => {
    const box = sandbox();
    // A source at the schema before the newest migration: the file index tables of the newest one are absent.
    rmSync(join(box.source, 'brief.db'), { force: true });
    for (const tail of ['-wal', '-shm']) rmSync(join(box.source, `brief.db${tail}`), { force: true });
    openAt(join(box.source, 'brief.db'), LATEST_SCHEMA_VERSION - 1).close();
    const versionOf = (file: string): number => {
      const db = new Database(file, { readonly: true });
      try {
        return (db.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number }).v;
      } finally {
        db.close();
      }
    };
    const before = versionOf(join(box.source, 'brief.db'));
    expect(before).toBe(LATEST_SCHEMA_VERSION - 1);
    let seen: number | null = null;
    await runSetup({
      root: box.root,
      home: box.home,
      checkout: box.checkout,
      io: recorder(),
      hooks: {
        afterAnonymize: (workDir) => {
          seen = versionOf(join(workDir, 'brief.db'));
        },
      },
    });
    expect(seen).toBe(LATEST_SCHEMA_VERSION);
    expect(versionOf(join(box.source, 'brief.db'))).toBe(before);
  });

  it('removes the work directory and exits non-zero when the leak check finds a source value', async () => {
    const box = sandbox();
    const io = recorder();
    const code = await runSetupCli([], io, {
      root: box.root,
      home: box.home,
      checkout: box.checkout,
      hooks: {
        afterAnonymize: (workDir) =>
          writeFileSync(join(workDir, 'preferences.json'), JSON.stringify({ note: SOURCE_WORD })),
      },
    });
    expect(code).toBe(1);
    expect(readdirSync(join(box.root, FIXTURE_DIR))).toEqual([]);
    const text = io.lines.join('\n');
    expect(text).toMatch(/leak check found source values/i);
    // The report is printed once (in the failure message), not twice.
    expect(text.match(/found in preferences\.json/g)).toHaveLength(1);
    expect(text).not.toContain(SOURCE_WORD);
  }, 60_000);

  it('keeps a failed fixture with --keep-failed, writes the details with --leak-details, and checks it again with --recheck', async () => {
    const box = sandbox();
    const plant = (workDir: string): void =>
      writeFileSync(join(workDir, 'preferences.json'), JSON.stringify({ note: SOURCE_WORD }));
    const io = recorder();
    const code = await runSetupCli(['--keep-failed', '--leak-details'], io, {
      root: box.root,
      home: box.home,
      checkout: box.checkout,
      hooks: { afterAnonymize: plant },
    });
    expect(code).toBe(1);
    const kept = readdirSync(join(box.root, FIXTURE_DIR));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(new RegExp(`^${FAILED_PREFIX}${process.pid}-\\d+$`));
    const failedDir = join(box.root, FIXTURE_DIR, kept[0]!);
    expect(statSync(failedDir).mode & 0o777).toBe(0o700);
    const text = io.lines.join('\n');
    expect(text).toContain(`Kept the failed fixture at ${failedDir}`);
    expect(text).toMatch(/kept the failed fixture at .*: it can hold source values/);
    expect(text.match(/found in preferences\.json/g)).toHaveLength(1);
    // The terminal gets counts only; the details file gets the values, with mode 0600.
    expect(text).toMatch(/for your eyes only/);
    expect(text).toMatch(/ {2}preferences\.json: 1 values/);
    expect(text).toMatch(/by form: plain 1/);
    expect(text).not.toContain(SOURCE_WORD);
    const detailsFile = join(box.root, LEAK_DETAILS_FILE);
    expect(statSync(detailsFile).mode & 0o777).toBe(0o600);
    const details = readFileSync(detailsFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as LeakDetail);
    const planted = details.find((detail) => detail.place === 'preferences.json' && !detail.excluded);
    expect(planted).toMatchObject({
      value: SOURCE_WORD,
      class: 'text',
      form: 'plain',
      pass: 'raw',
      file: 'preferences.json',
      offset: 9,
      before: '{"note":"',
      match: SOURCE_WORD,
      after: '"}',
    });
    expect(planted?.origin).toMatch(/^[a-z_]+\.[a-z_]+$/);

    // The recheck copies the source again, keeps the failed fixture and freezes nothing.
    const again = recorder();
    expect(
      await runSetupCli(['--recheck', failedDir], again, { root: box.root, home: box.home, checkout: box.checkout }),
    ).toBe(1);
    expect(readdirSync(join(box.root, FIXTURE_DIR))).toEqual(kept);
    const recheckText = again.lines.join('\n');
    expect(recheckText).toMatch(/Phase copy:/);
    expect(recheckText).toMatch(/Phase recheck: FAILED on .*nothing was frozen/);
    expect(recheckText).not.toMatch(/Phase (sample|anonymize|freeze):/);
    expect(recheckText).not.toContain(SOURCE_WORD);
    expect(readFileSync(detailsFile, 'utf8')).toContain(SOURCE_WORD);

    // A recheck refuses a directory that is not a kept failed fixture.
    const refused = recorder();
    expect(
      await runSetupCli(['--recheck', box.source], refused, { root: box.root, home: box.home, checkout: box.checkout }),
    ).toBe(1);
    expect(refused.lines.join('\n')).toMatch(/--recheck needs a failed fixture/);

    // A run without --recheck removes a failed fixture whose process has ended.
    const ended = spawnSync('true').pid;
    const stale = join(box.root, FIXTURE_DIR, `${FAILED_PREFIX}${ended}-1`);
    mkdirSync(stale);
    expect(removeStaleWorkDirs(box.root)).toBe(1);
    expect(existsSync(stale)).toBe(false);
  }, 120_000);

  it('reads the diagnosis arguments and refuses a --recheck without a directory', () => {
    expect(parseSetupArgs(['--keep-failed', '--leak-details', '--recheck', '/x/failed-1-2'])).toMatchObject({
      keepFailed: true,
      leakDetails: true,
      recheck: '/x/failed-1-2',
    });
    expect(parseSetupArgs(['--recheck=/x/failed-1-2']).recheck).toBe('/x/failed-1-2');
    expect(() => parseSetupArgs(['--recheck'])).toThrow(/needs the failed fixture directory/);
    expect(() => parseSetupArgs(['--bogus'])).toThrow(/--keep-failed, --leak-details and --recheck/);
  });

  it('stops after the schema check and the space report with --dry-run', async () => {
    const box = sandbox();
    const io = recorder();
    expect(await runSetupCli(['--dry-run'], io, { root: box.root, home: box.home, checkout: box.checkout })).toBe(0);
    expect(io.lines.join('\n')).toMatch(/Phase space: database \d+\.\d MB/);
    expect(io.lines.join('\n')).toMatch(/Dry run/);
    expect(readdirSync(box.root).sort()).toEqual([PERSONAL_OWNER_MARKER, DECISIONS_FILE].sort());
  }, 60_000);

  it('stops before any copy when the source has a table that the current migrations do not make', async () => {
    const box = sandbox();
    const db = open(join(box.source, 'brief.db'));
    db.exec('CREATE TABLE legacy_threads(id TEXT PRIMARY KEY, subject TEXT)');
    db.close();
    const io = recorder();
    expect(await runSetupCli([], io, { root: box.root, home: box.home, checkout: box.checkout })).toBe(1);
    const text = io.lines.join('\n');
    expect(text).toMatch(/before any copy/);
    expect(text).toMatch(/legacy_threads/);
    expect(existsSync(join(box.root, FIXTURE_DIR))).toBe(false);
    expect(existsSync(join(box.root, KEY_FILE))).toBe(false);
  }, 60_000);

  it('makes only the live profile with --live-only, and stops before the sign-in with --no-sign-in', async () => {
    const box = sandbox();
    const io = recorder();
    let launched = 0;
    const code = await runSetupCli(['--live-only', '--no-sign-in'], io, {
      root: box.root,
      home: box.home,
      checkout: box.checkout,
      launchLiveApp: () => {
        launched++;
        return Promise.resolve();
      },
    });
    expect(code).toBe(0);
    expect(launched).toBe(0);
    expect(existsSync(join(box.root, FIXTURE_DIR))).toBe(false);
    expect(existsSync(join(box.root, LIVE_DIR, 'brief.db'))).toBe(true);
    expect(io.lines.join('\n')).toMatch(/Sign-in: skipped \(--no-sign-in\)/);
  }, 60_000);

  it('removes the work and staging directories of a stopped run, and keeps the others', () => {
    const box = sandbox();
    // A process that has ended: its pid names no running process.
    const ended = spawnSync('true').pid;
    const fixture = join(box.root, FIXTURE_DIR);
    const dirs = {
      staleWork: join(fixture, `work-${ended}-1`),
      ownWork: join(fixture, `work-${process.pid}-2`),
      staleStaging: join(box.root, `live-work-${ended}-3`),
      ownStaging: join(box.root, `live-work-${process.pid}-4`),
      frozen: join(fixture, FROZEN_DIR),
      live: join(box.root, LIVE_DIR),
      run: join(box.root, 'runs', `${ended}-5`),
    };
    for (const dir of Object.values(dirs)) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'brief.db'), 'x');
    }
    expect(removeStaleWorkDirs(box.root)).toBe(2);
    expect(existsSync(dirs.staleWork)).toBe(false);
    expect(existsSync(dirs.staleStaging)).toBe(false);
    for (const dir of [dirs.ownWork, dirs.ownStaging, dirs.frozen, dirs.live, dirs.run])
      expect(existsSync(dir), dir).toBe(true);
  });

  it('says how many leftover work directories it removed at the start', async () => {
    const box = sandbox();
    const ended = spawnSync('true').pid;
    mkdirSync(join(box.root, FIXTURE_DIR, `work-${ended}-1`), { recursive: true });
    const io = recorder();
    expect(await runSetupCli(['--dry-run'], io, { root: box.root, home: box.home, checkout: box.checkout })).toBe(0);
    expect(io.lines.join('\n')).toMatch(/removed 1 leftover work director/);
    expect(readdirSync(join(box.root, FIXTURE_DIR))).toEqual([]);
  }, 60_000);

  it('prints the keep list with --list-keep', async () => {
    const io = recorder();
    expect(await runSetupCli(['--list-keep'], io)).toBe(0);
    expect(io.lines).toEqual(keepColumns());
  });
});
