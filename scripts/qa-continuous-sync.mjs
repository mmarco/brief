/**
 * Real-source acceptance for continuous source ingestion (tasks 5.1–5.3, 6.6 of
 * openspec/changes/archive/2026-09-21-continuous-source-ingestion). Opt-in and interactive:
 *
 *   BRIEF_CONTINUOUS_QA=1 node scripts/qa-continuous-sync.mjs prepare <runDir>
 *   BRIEF_CONTINUOUS_QA=1 node scripts/qa-continuous-sync.mjs connect <runDir> [source…]
 *   BRIEF_CONTINUOUS_QA=1 node scripts/qa-continuous-sync.mjs observe <runDir> <minutes> <label>
 *   BRIEF_CONTINUOUS_QA=1 node scripts/qa-continuous-sync.mjs checkpoint <runDir>
 *   BRIEF_CONTINUOUS_QA=1 node scripts/qa-continuous-sync.mjs mark <runDir> <source>
 *   BRIEF_CONTINUOUS_QA=1 node scripts/qa-continuous-sync.mjs finish <runDir>
 *
 * The run directory is created by `prepare`, owned (marker file, 0700) and
 * must not be, contain or sit inside a normal Brief profile. It holds the
 * isolated profile, the private expectation manifest, record snapshots and the
 * request log; `finish` deletes the profile and keeps only aggregates in
 * results.json. Nothing printed or kept in results.json contains a record id,
 * title, body, address, query text or credential.
 *
 * Launches only the unchanged shared Brief-Dev.app through LaunchServices
 * (e2e/helpers/launchServices.ts). Source originals are opened read-only.
 */
import { launchServices } from '../e2e/helpers/launchServices.ts';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import Database from 'better-sqlite3';

if (process.env.BRIEF_CONTINUOUS_QA !== '1')
  throw new Error('Set BRIEF_CONTINUOUS_QA=1: this reads real sources into an isolated profile');
const [cmd, runArg, ...rest] = process.argv.slice(2);
if (!cmd || !runArg) throw new Error('usage: <prepare|connect|observe|mark|finish> <runDir> …');

const HOME = homedir();
const APP_SUPPORT = join(HOME, 'Library', 'Application Support');
const BUNDLE = join(APP_SUPPORT, 'Brief-Dev', 'Brief-Dev.app');
const GOG = join(BUNDLE, 'Contents', 'Resources', 'gog', 'gog');
const MARKER = '.brief-qa-owned';
const LOCAL = ['imessage', 'apple-notes', 'apple-mail', 'apple-calendar', 'apple-contacts'];
const GOOGLE = ['gmail', 'google-calendar', 'google-contacts'];
const CARD_SOURCES = new Set(['apple-contacts', 'google-contacts']);
const SEARCH_WORDS = ['meeting', 'lunch', 'call', 'thanks', 'invoice', 'tomorrow'];
const ORIGINALS = {
  imessage: join(HOME, 'Library', 'Messages', 'chat.db'),
  'apple-notes': join(HOME, 'Library', 'Group Containers', 'group.com.apple.notes', 'NoteStore.sqlite'),
  'apple-mail': join(HOME, 'Library', 'Mail', 'V10', 'MailData', 'Envelope Index'),
  'apple-calendar': join(HOME, 'Library', 'Group Containers', 'group.com.apple.calendar', 'Calendar.sqlitedb'),
};

// ---- ownership and isolation guards -------------------------------------
function normalProfiles() {
  // Resolve the real profile folders instead of assuming a casing.
  return readdirSync(APP_SUPPORT)
    .filter((n) => /^brief(-dev)?$/i.test(n))
    .map((n) => realpathSync(join(APP_SUPPORT, n)));
}
function guardPath(dir) {
  // Resolve without creating anything: a new directory is judged by its existing parent.
  const real = existsSync(dir) ? realpathSync(dir) : join(realpathSync(dirname(dir)), dir.split(sep).pop());
  const allowed = [realpathSync(tmpdir())];
  if (!allowed.some((root) => real.startsWith(root + sep)))
    throw new Error('run directory must live under the temp directory');
  for (const p of normalProfiles())
    if (real === p || real.startsWith(p + sep) || p.startsWith(real + sep))
      throw new Error('run directory overlaps a normal Brief profile');
  if (/\/\.claude\/worktrees\/|\/\.codex\/worktrees\/|Dropbox|iCloud/i.test(real))
    throw new Error('run directory must be outside worktrees and sync folders');
  return real;
}
function owned(dir) {
  const real = guardPath(dir);
  const marker = join(real, MARKER);
  if (!existsSync(marker) || readFileSync(marker, 'utf8') !== real)
    throw new Error('run directory was not created by prepare');
  return real;
}

// ---- small helpers ----------------------------------------------------
const sha = (s) => createHash('sha256').update(s).digest('hex');
const cdhash = () =>
  /CDHash=([0-9a-f]+)/.exec(spawnSync('codesign', ['-dvvv', BUNDLE], { encoding: 'utf8' }).stderr ?? '')?.[1] ?? '';
const bundleVersion = () =>
  spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleVersion', join(BUNDLE, 'Contents', 'Info.plist')], {
    encoding: 'utf8',
  }).stdout.trim();
const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const writePrivate = (p, v) => {
  writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v, null, 2), { mode: 0o600 });
  chmodSync(p, 0o600);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A cleanly closed WAL database has no -shm, which a read-only open cannot create.
// Only for the owned isolated profile with no app running: a query_only
// connection recreates it without writing data. Source originals stay read-only.
function openRo(path, owned = false) {
  try {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    db.prepare('SELECT 1').get();
    return db;
  } catch (e) {
    if (e.code !== 'SQLITE_CANTOPEN' || !owned) throw e;
    const db = new Database(path, { fileMustExist: true });
    db.pragma('query_only=1');
    return db;
  }
}
const ro = (path, sql, ...params) => {
  const db = openRo(path, path.endsWith(join('profile', 'brief.db')));
  try {
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
};
function statSig(path) {
  try {
    const s = statSync(path);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return 'absent';
  }
}
function result(run, section, value) {
  const p = join(run, 'results.json');
  const all = readJson(p, {});
  all[section] = value;
  writePrivate(p, all);
  console.log(JSON.stringify({ [section]: value }, null, 1));
}
function profileSignature() {
  // Metadata only: size and mtime of each normal profile's database files.
  const out = {};
  for (const p of normalProfiles())
    for (const f of ['brief.db', 'brief.db-wal', 'preferences.json'])
      out[`${p.split(sep).pop()}/${f}`] = statSig(join(p, f));
  return out;
}

// ---- private expectation manifest (read-only originals) ----------------
function manifest() {
  const now = Math.floor(Date.now() / 1000),
    cf = now - 978307200,
    m = {};
  const count = (src, sql, ...p) => {
    try {
      return ro(ORIGINALS[src], sql, ...p)[0]?.n ?? null;
    } catch (e) {
      return `unreadable:${e.code ?? 'error'}`;
    }
  };
  m.imessage = {
    messages90d: count(
      'imessage',
      'SELECT count(*) n FROM message WHERE date/1000000000+978307200>?',
      now - 90 * 86400,
    ),
    sampleGuidDigests: (() => {
      try {
        return ro(
          ORIGINALS.imessage,
          'SELECT guid FROM message WHERE date/1000000000+978307200>? ORDER BY date DESC LIMIT 5',
          now - 90 * 86400,
        ).map((r) => sha(r.guid));
      } catch {
        return [];
      }
    })(),
  };
  m['apple-notes'] = {
    notes: count(
      'apple-notes',
      'SELECT count(*) n FROM ZICCLOUDSYNCINGOBJECT WHERE ZNOTEDATA IS NOT NULL AND coalesce(ZMARKEDFORDELETION,0)=0',
    ),
  };
  m['apple-mail'] = {
    messages: count('apple-mail', 'SELECT count(*) n FROM messages'),
    received365d: count('apple-mail', 'SELECT count(*) n FROM messages WHERE date_received>?', now - 365 * 86400),
  };
  m['apple-calendar'] = {
    itemsInWindow: count(
      'apple-calendar',
      'SELECT count(*) n FROM CalendarItem WHERE start_date>? AND start_date<?',
      cf - 730 * 86400,
      cf + 365 * 86400,
    ),
    recurringInWindow: count(
      'apple-calendar',
      'SELECT count(*) n FROM CalendarItem WHERE has_recurrences>0 AND start_date>? AND start_date<?',
      cf - 730 * 86400,
      cf + 365 * 86400,
    ),
  };
  let cards = 0;
  const abRoot = join(APP_SUPPORT, 'AddressBook', 'Sources');
  try {
    for (const s of readdirSync(abRoot)) {
      const f = join(abRoot, s, 'AddressBook-v22.abcddb');
      if (existsSync(f))
        cards += ro(
          f,
          "SELECT count(*) n FROM ZABCDRECORD WHERE Z_ENT=(SELECT Z_ENT FROM Z_PRIMARYKEY WHERE Z_NAME='ABCDContact')",
        )[0].n;
    }
  } catch {
    cards = null;
  }
  m['apple-contacts'] = { cards };
  for (const g of GOOGLE)
    m[g] = {
      note: 'no pre-retrieval inventory without a provider call; the first completed run is frozen as the expectation for later runs',
    };
  return m;
}

// ---- isolated profile inspection --------------------------------------
function profileDb(run) {
  return join(run, 'profile', 'brief.db');
}
function snapshot(run) {
  if (!existsSync(profileDb(run))) return {};
  const rows = ro(
    profileDb(run),
    `SELECT r.id,r.account_id,a.source,r.revision,r.payload_hash,r.state FROM source_records r JOIN source_accounts a ON a.id=r.account_id`,
  );
  const snap = {};
  for (const r of rows) snap[r.id] = { a: r.account_id, s: r.source, v: r.revision, h: r.payload_hash, st: r.state };
  return snap;
}
function diff(before, after) {
  const out = {};
  for (const [id, r] of Object.entries(after)) {
    const o = (out[r.s] ??= {
      records: 0,
      added: 0,
      revised: 0,
      unchangedPayloadRevised: 0,
      deleted: 0,
      ids: { added: [], revised: [] },
    });
    o.records++;
    const b = before[id];
    if (!b) {
      o.added++;
      o.ids.added.push(id);
      continue;
    }
    if (r.v !== b.v) {
      o.revised++;
      o.ids.revised.push(id);
      if (r.h === b.h) o.unchangedPayloadRevised++;
    }
    if (r.st === 'deleted' && b.st !== 'deleted') o.deleted++;
  }
  for (const [id, b] of Object.entries(before))
    if (!after[id]) {
      const o = (out[b.s] ??= {
        records: 0,
        added: 0,
        revised: 0,
        unchangedPayloadRevised: 0,
        deleted: 0,
        ids: { added: [], revised: [] },
      });
      o.vanished = (o.vanished ?? 0) + 1;
    }
  return out;
}
function schedule(run) {
  if (!existsSync(profileDb(run))) return [];
  return ro(
    profileDb(run),
    `SELECT s.account_id,a.source,s.last_attempt_at,s.last_success_at,s.next_eligible_at,s.failure_count,s.error_code,s.blocked_reason
    FROM source_sync_schedule s JOIN source_accounts a ON a.id=s.account_id`,
  );
}
function requests(run, from, to) {
  const p = join(run, 'requests.log');
  if (!existsSync(p)) return {};
  const out = {};
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const [t, src, kind] = line.split(' ');
    const ms = Number(t);
    if (!src || !(ms >= from && ms <= to)) continue;
    const key = `${src}:${kind === 'gog' ? 'gog-invocation' : 'http'}`;
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}
function processTree(run) {
  const ps = spawnSync('ps', ['-ax', '-o', 'pid=,ppid=,time=,rss=,args='], { encoding: 'utf8' }).stdout.split('\n');
  const rows = ps
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter(Boolean)
    .map((m) => ({ pid: +m[1], ppid: +m[2], cpu: m[3], rss: +m[4], args: m[5] }));
  const profile = join(run, 'profile');
  const root = rows.find(
    (r) =>
      r.args.includes('Brief-Dev.app/Contents/MacOS/Brief-Dev') &&
      r.args.includes(profile) &&
      !r.args.includes('--type='),
  );
  if (!root) return null;
  const tree = new Set([root.pid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows)
      if (!tree.has(r.pid) && tree.has(r.ppid)) {
        tree.add(r.pid);
        grew = true;
      }
  }
  const secs = (t) => {
    const p = t.split(':').map(Number);
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  };
  const members = rows.filter((r) => tree.has(r.pid));
  return {
    cpuSeconds: members.reduce((s, r) => s + secs(r.cpu), 0),
    rssMb: Math.round(members.reduce((s, r) => s + r.rss, 0) / 1024),
    processes: members.length,
  };
}
const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]);
};

async function launch(run) {
  const env = {
    BRIEF_QA_REQUEST_LOG: join(run, 'requests.log'),
    BRIEF_GOG_BINARY: join(run, 'gog-counter.sh'),
    BRIEF_GMAIL_OAUTH_TIMEOUT_MS: '600000',
    BRIEF_GMAIL_FIXTURE: '',
    BRIEF_IMESSAGE_FIXTURE: '',
    BRIEF_CONTACTS_FIXTURE: '',
    BRIEF_APPLE_MAIL_FIXTURE: '',
    BRIEF_APPLE_NOTES_FIXTURE: '',
  };
  const app = await launchServices(join(run, 'profile'), env);
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief, null, { timeout: 30_000 });
  return { app, page };
}
async function permissions(page) {
  const connectors = await page.evaluate(() => window.brief.listConnectorStatus());
  return {
    fda: await page.evaluate(() => window.brief.probeFda()),
    connectors: Object.fromEntries(
      connectors.map((c) => [c.id, { status: c.status, scopeMissing: c.scopeMissing ?? null }]),
    ),
  };
}

// ---- phases -------------------------------------------------------------
async function prepare() {
  const dir = resolve(runArg);
  const run = guardPath(dir);
  if (existsSync(run) && readdirSync(run).length) throw new Error('run directory must be new or empty');
  mkdirSync(run, { mode: 0o700 });
  chmodSync(run, 0o700);
  writePrivate(join(run, MARKER), run);
  mkdirSync(join(run, 'profile'), { mode: 0o700 });
  // Counts gog invocations (never its arguments) and runs the bundle's helper.
  writeFileSync(
    join(run, 'gog-counter.sh'),
    `#!/bin/sh\nprintf '%s gmail gog\\n' "$(($(date +%s)*1000))" >> '${join(run, 'requests.log')}'\nexec '${GOG}' "$@"\n`,
    { mode: 0o700 },
  );
  const sha1 = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const dirty = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' })
    .stdout.trim()
    .split('\n')
    .filter(Boolean).length;
  const electron = JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version;
  const m = manifest();
  writePrivate(join(run, 'manifest.json'), m);
  const baseline = {
    at: new Date().toISOString(),
    gitSha: sha1,
    uncommittedFiles: dirty,
    electron,
    bundleVersion: bundleVersion(),
    cdhash: cdhash(),
    outBuiltAt: statSync('out/main/index.js').mtime.toISOString(),
    normalProfiles: normalProfiles().length,
    originalsPresent: Object.fromEntries(Object.entries(ORIGINALS).map(([k, p]) => [k, existsSync(p)])),
    manifestDigest: sha(JSON.stringify(m)),
    manifestCounts: Object.fromEntries(
      Object.entries(m).map(([k, v]) => [
        k,
        Object.fromEntries(Object.entries(v).filter(([f]) => f !== 'sampleGuidDigests')),
      ]),
    ),
  };
  writePrivate(join(run, 'profile-signature.json'), profileSignature());
  result(run, 'baseline', baseline);
  if (!baseline.cdhash) throw new Error('bundle CDHash unreadable');
}

async function connect() {
  const run = owned(runArg);
  const wanted = rest.length ? rest : [...LOCAL, 'gmail'];
  const { app, page } = await launch(run);
  const out = { permissionsBefore: await permissions(page), sources: {} };
  try {
    for (const source of wanted) {
      const started = Date.now();
      if (source === 'gmail')
        console.log('CONSENT: complete the read-only Google sign-in in the browser Brief just opened.');
      const opts = source === 'imessage' || source === 'gmail' ? { backfillDays: 90 } : undefined;
      const state = await page.evaluate(([id, o]) => window.brief.connectConnector(id, o), [source, opts]);
      out.sources[source] = {
        connectStatus: state.status,
        connectReturnMs: Date.now() - started,
        error: state.status === 'connected' ? null : state.status,
      };
      console.log(`[connect] ${source}: ${state.status} in ${Date.now() - started} ms`);
    }
    // Google Calendar/Contacts share the one sign-in; connect any the consent did not enable.
    if (wanted.includes('gmail'))
      for (const g of ['google-calendar', 'google-contacts']) {
        const status = (await page.evaluate(() => window.brief.listSourceSyncStatus())).find(
          (s) => s.source === g && s.enabled,
        );
        if (!status) {
          const t = Date.now();
          const state = await page.evaluate((id) => window.brief.connectConnector(id), g);
          out.sources[g] = { connectStatus: state.status, connectReturnMs: Date.now() - t, viaSharedSignIn: false };
        } else out.sources[g] = { connectStatus: 'connected', viaSharedSignIn: true };
      }
    // Wait for each enabled account's first completed check, files and projection (bounded).
    const t0 = Date.now(),
      deadline = t0 + 45 * 60_000,
      firstSuccess = {};
    let snap = [];
    while (Date.now() < deadline) {
      snap = await page.evaluate(() => window.brief.listSourceSyncStatus());
      for (const s of snap)
        if (s.enabled && s.lastSuccessAt && !firstSuccess[s.accountId])
          firstSuccess[s.accountId] = { source: s.source, ms: Date.now() - t0 };
      const settled = snap
        .filter((s) => s.enabled)
        .every(
          (s) =>
            (s.lastSuccessAt || ['permission-required', 'reconnect-required', 'unavailable'].includes(s.status)) &&
            s.projectionPending === 0,
        );
      if (settled) break;
      await sleep(5000);
    }
    const files = Date.now();
    let filesDrainedMs = null;
    while (Date.now() < files + 20 * 60_000) {
      snap = await page.evaluate(() => window.brief.listSourceSyncStatus());
      if (snap.every((s) => s.filePending === 0)) {
        filesDrainedMs = Date.now() - files;
        break;
      }
      await sleep(5000);
    }
    out.accounts = snap.map((s) => ({
      source: s.source,
      enabled: s.enabled,
      status: s.status,
      errorCode: s.errorCode,
      filePending: s.filePending,
      fileFailed: s.fileFailed,
      projectionPending: s.projectionPending,
      projectionFailed: s.projectionFailed,
      firstSuccessAfterConnectsMs: firstSuccess[s.accountId]?.ms ?? null,
    }));
    out.filesDrainedAfterMetadataMs = filesDrainedMs;
    out.permissionsAfter = await permissions(page);
  } finally {
    await app.close();
  }
  const s = snapshot(run);
  writePrivate(join(run, 'snapshot-connect.json'), s);
  writePrivate(join(run, 'snapshot-latest.json'), s);
  const d = diff({}, s);
  out.records = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.records]));
  out.requests = requests(run, 0, Date.now());
  result(run, `connect-${Date.now()}`, out);
}

async function observe() {
  const run = owned(runArg);
  const minutes = Number(rest[0] ?? 10),
    label = rest[1] ?? 'observe';
  const before = readJson(join(run, 'snapshot-latest.json'), {});
  const t0 = Date.now();
  const { app, page } = await launch(run);
  const launchMs = Date.now() - t0;
  const out = { label, minutes, launchMs };
  const cycles = {},
    seen = {},
    search = { idle: [], busy: [] },
    cpu = [],
    firstChange = {};
  const sched0 = Object.fromEntries(schedule(run).map((r) => [r.account_id, r]));
  let prevProc = processTree(run),
    prevAt = Date.now();
  const end = Date.now() + minutes * 60_000;
  let lastSearch = 0;
  try {
    while (Date.now() < end) {
      const status = await page.evaluate(() => window.brief.listSourceSyncStatus());
      const busy = status.some((s) => s.status === 'checking');
      for (const r of schedule(run)) {
        const prev = seen[r.account_id] ?? sched0[r.account_id];
        if (prev && r.last_success_at && r.last_success_at !== prev.last_success_at) {
          const c = (cycles[r.source] ??= { completed: 0, durationsMs: [], errors: {} });
          c.completed++;
          if (r.last_attempt_at && r.last_attempt_at <= r.last_success_at)
            c.durationsMs.push(r.last_success_at - r.last_attempt_at);
        }
        if (prev && r.error_code && r.last_attempt_at !== prev.last_attempt_at) {
          const c = (cycles[r.source] ??= { completed: 0, durationsMs: [], errors: {} });
          c.errors[r.error_code] = (c.errors[r.error_code] ?? 0) + 1;
        }
        seen[r.account_id] = r;
      }
      // Arrival detection: first moment a source's record set differs from the phase start.
      const now = snapshot(run),
        d = diff(before, now);
      for (const [src, v] of Object.entries(d))
        if ((v.added || v.revised) && !firstChange[src]) firstChange[src] = Date.now();
      if (Date.now() - lastSearch >= 30_000) {
        lastSearch = Date.now();
        for (const w of SEARCH_WORDS) {
          const t = performance.now();
          await page.evaluate((q) => window.brief.search(q + ' '), w);
          (busy ? search.busy : search.idle).push(performance.now() - t);
        }
      }
      const proc = processTree(run);
      if (proc && prevProc) {
        const dt = (Date.now() - prevAt) / 1000;
        cpu.push({ pct: (100 * (proc.cpuSeconds - prevProc.cpuSeconds)) / dt, rssMb: proc.rssMb, busy });
      }
      prevProc = proc;
      prevAt = Date.now();
      await sleep(10_000);
    }
    const after = snapshot(run),
      d = diff(before, after);
    // Navigation to updated Content: open each changed record's detail page.
    const nav = {};
    for (const [src, v] of Object.entries(d)) {
      const ids = [...v.ids.revised, ...v.ids.added].slice(0, 5);
      if (!ids.length) continue;
      if (CARD_SOURCES.has(src)) {
        nav[src] = 'cards: no Content detail route';
        continue;
      }
      let ok = 0;
      for (const id of ids) {
        const detail = await page.evaluate((i) => window.brief.inspectContent(i), id).catch(() => null);
        await page.evaluate((i) => {
          location.hash = `#/content/${encodeURIComponent(i)}`;
        }, id);
        const shown = await page
          .getByTestId('content-detail')
          .waitFor({ timeout: 15_000 })
          .then(
            () => true,
            () => false,
          );
        if (detail && shown) ok++;
      }
      nav[src] = `${ok}/${ids.length}`;
    }
    const marks = readJson(join(run, 'marks.json'), []).filter((m) => m.at >= t0 - 30 * 60_000);
    out.changes = Object.fromEntries(
      Object.entries(d).map(([k, v]) => [
        k,
        {
          records: v.records,
          added: v.added,
          revised: v.revised,
          revisedWithSamePayload: v.unchangedPayloadRevised,
          deleted: v.deleted,
          vanished: v.vanished ?? 0,
        },
      ]),
    );
    out.navigationToChanged = nav;
    out.arrival = Object.fromEntries(
      marks.map((m) => [
        m.source,
        {
          markedAgoAtStartS: Math.round((t0 - m.at) / 1000),
          detectedAfterMarkS: firstChange[m.source] ? Math.round((firstChange[m.source] - m.at) / 1000) : null,
        },
      ]),
    );
    out.firstChangeAfterLaunchS = Object.fromEntries(
      Object.entries(firstChange).map(([k, v]) => [k, Math.round((v - t0) / 1000)]),
    );
    out.cycles = Object.fromEntries(
      Object.entries(cycles).map(([k, c]) => [
        k,
        { completed: c.completed, medianMs: pct(c.durationsMs, 0.5), maxMs: pct(c.durationsMs, 1), errors: c.errors },
      ]),
    );
    out.searchMs = {
      idle: {
        n: search.idle.length,
        p50: pct(search.idle, 0.5),
        p95: pct(search.idle, 0.95),
        max: pct(search.idle, 1),
      },
      duringCheck: {
        n: search.busy.length,
        p50: pct(search.busy, 0.5),
        p95: pct(search.busy, 0.95),
        max: pct(search.busy, 1),
      },
    };
    const idle = cpu.filter((c) => !c.busy),
      busyCpu = cpu.filter((c) => c.busy);
    out.process = {
      idleCpuPctP50: pct(
        idle.map((c) => c.pct),
        0.5,
      ),
      idleCpuPctP95: pct(
        idle.map((c) => c.pct),
        0.95,
      ),
      busyCpuPctP50: pct(
        busyCpu.map((c) => c.pct),
        0.5,
      ),
      peakRssMb: Math.max(0, ...cpu.map((c) => c.rssMb)),
      samples: cpu.length,
    };
    out.finalStatus = (await page.evaluate(() => window.brief.listSourceSyncStatus())).map((s) => ({
      source: s.source,
      status: s.status,
      errorCode: s.errorCode,
      filePending: s.filePending,
      projectionPending: s.projectionPending,
    }));
    out.semantic = await page
      .evaluate(() => window.brief.sourceSemanticStatus())
      .then((c) => c.map((x) => ({ source: x.source, state: x.state ?? x.status ?? null })))
      .catch(() => 'unavailable');
    writePrivate(join(run, `snapshot-${label}.json`), after);
    writePrivate(join(run, 'snapshot-latest.json'), after);
  } finally {
    await app.close();
  }
  out.requests = requests(run, t0, Date.now());
  result(run, `observe-${label}`, out);
}

/** Freezes the current record set as the expectation for the next phase (e.g. after an interrupted connect). */
function checkpoint() {
  const run = owned(runArg);
  const s = snapshot(run);
  writePrivate(join(run, 'snapshot-latest.json'), s);
  const d = diff({}, s);
  result(run, `checkpoint-${Date.now()}`, {
    records: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.records])),
    schedule: schedule(run).map((r) => ({
      source: r.source,
      checked: r.last_success_at !== null,
      firstCheckMs: r.last_success_at && r.last_attempt_at ? r.last_success_at - r.last_attempt_at : null,
      errorCode: r.error_code,
      blocked: r.blocked_reason,
    })),
    requests: requests(run, 0, Date.now()),
  });
}

function mark() {
  const run = owned(runArg);
  const source = rest[0];
  if (![...LOCAL, ...GOOGLE].includes(source)) throw new Error('unknown source');
  const marks = readJson(join(run, 'marks.json'), []);
  marks.push({ source, at: Date.now() });
  writePrivate(join(run, 'marks.json'), marks);
  console.log(`marked ${source}`);
}

async function finish() {
  const run = owned(runArg);
  const results = readJson(join(run, 'results.json'), {});
  const before = readJson(join(run, 'profile-signature.json'), {}),
    after = profileSignature();
  const out = {
    cdhash: cdhash(),
    cdhashUnchanged: cdhash() === results.baseline?.cdhash,
    bundleVersion: bundleVersion(),
    normalProfileFilesUnchanged: Object.keys(before).every((k) => before[k] === after[k]),
    normalProfileFilesChanged: Object.keys(before).filter((k) => before[k] !== after[k]),
  };
  const connects = Object.entries(results)
    .filter(([k]) => k.startsWith('connect-'))
    .map(([, v]) => v);
  const first = connects[0]?.permissionsBefore,
    last = connects.at(-1)?.permissionsAfter;
  out.fdaBeforeAfter = [first?.fda ?? null, last?.fda ?? null];
  // The profile holds private imported data and an encrypted Google token; remove it.
  rmSync(join(run, 'profile'), { recursive: true, force: true });
  for (const f of readdirSync(run))
    if (f.startsWith('snapshot-') || f === 'requests.log' || f === 'manifest.json')
      rmSync(join(run, f), { force: true });
  out.privateFilesRemoved = true;
  result(run, 'finish', out);
}

const phase = { prepare, connect, observe, checkpoint, mark, finish }[cmd];
if (!phase) throw new Error(`unknown command ${cmd}`);
await phase();
