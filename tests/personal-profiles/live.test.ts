/**
 * add-personal-test-profiles tasks 6.1 and 6.2: the live profile step and the sign-in step (design D11, D12), on
 * generated profiles in the temporary folder. No case reads a real profile, launches an app or signs in anywhere.
 */
import Database from 'better-sqlite3';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  claimPersonalRoot,
  defaultPersonalRoot,
  isPersonalProfile,
  PERSONAL_PROFILE_MARKER,
} from '../../e2e/helpers/personalProfiles';
import { open } from '../../src/db/index';
import {
  readDecisionsFile,
  writeDecisionsFile,
  type PersonalDecisions,
} from '../../scripts/personal-profiles/decisions';
import {
  LIVE_DIR,
  LiveProfileRefusal,
  devSwitchBuild,
  liveAppEnv,
  makeLiveProfile,
  recordProviderIds,
  resolveProviderIds,
  signInStep,
  unfinishedSends,
} from '../../scripts/personal-profiles/live';
import { NO_CLOUD_ASK_KEYS } from '../../scripts/personal-profiles/fileIndexOff';
import { expectFileIndexOff } from './fileIndexPolicy';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function put(path: string, content: string | Buffer = 'x'): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

/** A fake home, checkout and owned root, and a source profile made by the project's migrations. */
function sandbox(): { base: string; home: string; checkout: string; root: string; source: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-live-')));
  made.push(base);
  const home = join(base, 'home');
  const checkout = join(base, 'checkout');
  mkdirSync(checkout);
  const root = defaultPersonalRoot(home);
  claimPersonalRoot({ root, home, checkout });
  const source = join(base, 'source-profile');
  mkdirSync(source);
  open(join(source, 'brief.db')).close();
  put(join(source, 'preferences.json'), '{"version":1}');
  put(join(source, 'source-files', 'gmail', 'account-1', 'report.pdf'), Buffer.alloc(512, 1));
  put(join(source, 'connector-state', 'ask-keys.bin'), 'encrypted');
  put(join(source, 'browser-profile', 'Default', 'Cookies'), 'source sign-in');
  put(join(source, 'slack', 'stores', 'store.json'), '{}');
  put(join(source, 'whatsapp', 'stores', 'store.db'), 'db');
  return { base, home, checkout, root, source };
}

/** Writes rows into the source database with foreign keys off: the tests need the rows, not their parents. */
function withSource(source: string, write: (db: Database.Database) => void): void {
  const db = new Database(join(source, 'brief.db'));
  db.pragma('foreign_keys = OFF');
  try {
    write(db);
  } finally {
    db.close();
  }
}

function account(db: Database.Database, id: string, source: string, key: string): void {
  db.prepare('INSERT INTO source_accounts(id, source, account_key) VALUES(?,?,?)').run(id, source, key);
}

function slackAttempt(db: Database.Database, id: string, state: string, predecessor: string | null = null): void {
  db.prepare(
    `INSERT INTO slack_send_attempts(id, account_id, team_id, self_id, generation, draft_id, draft_revision, predecessor_id,
       conversation_id, body, payload, payload_digest, client_message_id, state, created_at, updated_at)
     VALUES(?, 'acct-slack', 'T1', 'U1', 1, ?, 1, ?, 'C1', 'Message text 555-0101', '{}', 'd', ?, ?, 1, 1)`,
  ).run(id, `draft-${predecessor ?? id}`, predecessor, `client-${id}`, state);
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

describe('the live profile step', () => {
  it('clones the source data without sign-ins into <root>/live, writes the profile marker, and changes no source file', () => {
    const box = sandbox();
    const before = snapshot(box.source);
    const result = makeLiveProfile({ root: box.root, sourceProfile: box.source, method: 'plain' });
    const live = join(box.root, LIVE_DIR);
    expect(result.dir).toBe(live);
    expect(result.refreshed).toBe(false);
    expect(existsSync(join(live, 'brief.db'))).toBe(true);
    expect(readFileSync(join(live, 'source-files', 'gmail', 'account-1', 'report.pdf')).length).toBe(512);
    for (const absent of ['browser-profile', 'slack', 'whatsapp', join('connector-state', 'ask-keys.bin')])
      expect(existsSync(join(live, absent)), absent).toBe(false);
    expect(existsSync(join(live, PERSONAL_PROFILE_MARKER))).toBe(true);
    expect(isPersonalProfile(live, { root: box.root, home: box.home, checkout: box.checkout })).toBe(true);
    expect(statSync(live).mode & 0o777).toBe(0o700);
    // No staging directory stays in the root.
    expect(readdirSync(box.root).filter((name) => name.startsWith('live-'))).toEqual([]);
    expect(snapshot(box.source)).toEqual(before);
  });

  it('turns the file index off in the live profile, over the cloud policy of the source', () => {
    const box = sandbox();
    withSource(box.source, (db) =>
      db
        .prepare("INSERT INTO file_index_config VALUES(1, ?, '{}', 'recipe-1')")
        .run(JSON.stringify({ excluded: [], paused: false, vendor: 'anthropic', model: 'm', allowance: 1000 })),
    );
    makeLiveProfile({ root: box.root, sourceProfile: box.source, method: 'plain' });
    expectFileIndexOff(join(box.root, LIVE_DIR, 'brief.db'));
    // The source keeps its own policy.
    const source = new Database(join(box.source, 'brief.db'), { readonly: true });
    expect(source.prepare('SELECT policy FROM file_index_config').pluck().get()).toContain('anthropic');
    source.close();
  });

  it('keeps the live sign-ins on a refresh and replaces the data with the current source data', () => {
    const box = sandbox();
    makeLiveProfile({ root: box.root, sourceProfile: box.source, method: 'plain' });
    const live = join(box.root, LIVE_DIR);
    put(join(live, 'browser-profile', 'Default', 'Cookies'), 'live sign-in');
    put(join(live, 'whatsapp', 'stores', 'store.db'), 'live store');
    withSource(box.source, (db) => account(db, 'acct-new', 'gmail', 'owner@example.com'));
    const result = makeLiveProfile({ root: box.root, sourceProfile: box.source, method: 'plain' });
    expect(result.refreshed).toBe(true);
    expect(readFileSync(join(live, 'browser-profile', 'Default', 'Cookies'), 'utf8')).toBe('live sign-in');
    expect(readFileSync(join(live, 'whatsapp', 'stores', 'store.db'), 'utf8')).toBe('live store');
    const db = new Database(join(live, 'brief.db'), { readonly: true });
    try {
      expect(db.prepare("SELECT count(*) n FROM source_accounts WHERE id='acct-new'").get()).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  it('stops with the source kind and the count when a send in the source is not final, and keeps the live profile', () => {
    const box = sandbox();
    makeLiveProfile({ root: box.root, sourceProfile: box.source, method: 'plain' });
    const live = join(box.root, LIVE_DIR);
    put(join(live, 'browser-profile', 'Default', 'Cookies'), 'live sign-in');
    const liveBefore = snapshot(live);
    withSource(box.source, (db) => {
      account(db, 'acct-slack', 'slack', 'slack:T1:U1');
      slackAttempt(db, 'a1', 'dispatching');
      slackAttempt(db, 'a2', 'waiting');
    });
    const sourceBefore = snapshot(box.source);
    let error: unknown;
    try {
      makeLiveProfile({ root: box.root, sourceProfile: box.source, method: 'plain' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(LiveProfileRefusal);
    const message = (error as Error).message;
    expect(message).toMatch(/slack 2/);
    expect(message).not.toMatch(/555-0101|Message text|T1|U1/);
    expect(snapshot(live)).toEqual(liveBefore);
    expect(snapshot(box.source)).toEqual(sourceBefore);
    expect(readdirSync(box.root).filter((name) => name.startsWith('live-'))).toEqual([]);
  });

  it('does not make a first live profile while a send is not final', () => {
    const box = sandbox();
    withSource(box.source, (db) => {
      account(db, 'acct-teams', 'teams', 'teams-key');
      db.prepare(
        "INSERT INTO teams_attempts(account_id, id, operation, digest, state, updated_at) VALUES('acct-teams','t1','send','d','pending',1)",
      ).run();
    });
    expect(() => makeLiveProfile({ root: box.root, sourceProfile: box.source, method: 'plain' })).toThrow(/teams 1/);
    expect(existsSync(join(box.root, LIVE_DIR))).toBe(false);
  });
});

describe('unfinishedSends', () => {
  it('counts each owner by the final states of its own module, and skips a row that a successor replaced', () => {
    const box = sandbox();
    withSource(box.source, (db) => {
      account(db, 'acct-gmail', 'gmail', 'owner@example.com');
      account(db, 'acct-outlook', 'outlook-mail', 'owner@example.org');
      account(db, 'acct-slack', 'slack', 'slack:T1:U1');
      account(db, 'acct-wa', 'whatsapp', 'wa');
      account(db, 'acct-im', 'imessage', 'im');
      const mail = db.prepare(
        `INSERT INTO email_compose_attempts(id, account_id, draft_id, local_revision, snapshot_json, authorization_id, state,
           created_at, updated_at) VALUES(?, ?, 'd', 1, '{}', ?, ?, 1, 1)`,
      );
      mail.run('m1', 'acct-gmail', 'auth-1', 'accepted');
      mail.run('m2', 'acct-gmail', 'auth-2', 'sent-confirmed');
      mail.run('m3', 'acct-outlook', 'auth-3', 'unknown');
      mail.run('m4', 'acct-outlook', 'auth-4', 'not-sent');
      // Slack: an uncertain attempt that a resend replaced, the resend acknowledged, and one rejected attempt.
      slackAttempt(db, 's1', 'uncertain');
      slackAttempt(db, 's2', 'acknowledged', 's1');
      slackAttempt(db, 's3', 'rejected');
      db.prepare(
        `INSERT INTO imessage_send_batches(id, account_id, draft_id, draft_revision, account_generation, store_identity,
           snapshot_json, snapshot_digest, body_digest, created_at) VALUES('b1','acct-im','d',1,1,'s','{}','x','y',1)`,
      ).run();
      const part = db.prepare(
        `INSERT INTO imessage_send_parts(id, batch_id, part_index, predecessor_id, kind, part_json, state, created_at, updated_at)
         VALUES(?, 'b1', ?, ?, 'text', '{}', ?, 1, 1)`,
      );
      part.run('p1', 0, null, 'uncertain');
      part.run('p2', 0, 'p1', 'observed');
      part.run('p3', 1, null, 'failed-before-dispatch');
      const batch = db.prepare(
        `INSERT INTO whatsapp_send_batches(id, account_id, draft_id, draft_revision, action, account_jid, account_generation,
           store_binding, snapshot_json, created_at) VALUES(?, 'acct-wa', ?, 1, 'send', 'j', 1, 'b', '{}', 1)`,
      );
      batch.run('wb1', 'd1');
      batch.run('wb2', 'd2');
      const operation = db.prepare(
        `INSERT INTO whatsapp_send_operations(id, batch_id, part_index, kind, request_digest, part_json, state, created_at,
           updated_at) VALUES(?, ?, ?, 'text', 'r', '{}', ?, 1, 1)`,
      );
      // An uncertain operation that a repeat replaced, the repeat sent, and a part that still waits for its dispatch.
      operation.run('o1', 'wb1', 0, 'uncertain');
      operation.run('o2', 'wb2', 0, 'sent');
      db.prepare(
        `INSERT INTO whatsapp_send_successors(successor_operation_id, successor_batch_id, account_id, root_operation_id,
           parent_operation_id, request_id, attempt_ordinal, origin_draft_id, origin_draft_revision, duplicate_risk_approved,
           created_at) VALUES('o2','wb2','acct-wa','o1','o1','req',1,'d1',1,1,1)`,
      ).run();
      operation.run('o3', 'wb1', 1, 'prepared');
      const reaction = db.prepare(
        `INSERT INTO message_reaction_requests(id, source, account_id, generation, record_id, emoji, action,
           authorization_id, request_digest, state, created_at, updated_at)
         VALUES(?, 'slack', 'acct-slack', 1, 'r', 'party', 'add', ?, 'd', ?, 1, 1)`,
      );
      reaction.run('x1', 'ra1', 'accepted');
      reaction.run('x2', 'ra2', 'failed');
    });
    const db = new Database(join(box.source, 'brief.db'), { readonly: true });
    try {
      expect(unfinishedSends(db)).toEqual([
        { sourceKind: 'gmail', what: 'send', count: 1 },
        { sourceKind: 'imessage', what: 'send', count: 1 },
        { sourceKind: 'outlook-mail', what: 'send', count: 1 },
        { sourceKind: 'slack', what: 'reaction', count: 1 },
        { sourceKind: 'whatsapp', what: 'send', count: 1 },
      ]);
    } finally {
      db.close();
    }
  });
});

/** A live database with the identities that the sign-in records. */
function identityDb(dir: string): Database.Database {
  open(join(dir, 'brief.db')).close();
  const db = new Database(join(dir, 'brief.db'));
  db.pragma('foreign_keys = OFF');
  account(db, 'acct-slack', 'slack', 'slack:T1:U0001');
  db.prepare(
    `INSERT INTO slack_accounts(account_id, epoch, team_id, user_id, team_name, team_url, window_days, created_at)
     VALUES('acct-slack','e','T1','U0001','Team','https://team.example.com',30,1)`,
  ).run();
  const profile = db.prepare(
    `INSERT INTO slack_profiles(record_id, account_id, team_id, user_id, handle, real_name, display_name, email, bot,
       deactivated, external, is_self, context, body, body_format, body_status, normalized_body, normalized_preview,
       normalized_status) VALUES(?, 'acct-slack', 'T1', ?, ?, ?, ?, ?, 0, 0, 0, 0, 'work', '', 'text', 'ok', '', '', 'ok')`,
  );
  profile.run('r1', 'U0001', 'owner', 'Owner Example', 'Owner', 'owner@example.com');
  profile.run('r2', 'U0002', 'colleague', 'Colleague Example', 'Coll', 'colleague@example.com');
  profile.run('r3', 'U0003', 'sam.one', 'Sam Example', 'Sam', null);
  profile.run('r4', 'U0004', 'sam.two', 'Sam Example', 'Sam', null);
  account(db, 'acct-wa', 'whatsapp', 'wa');
  db.prepare(
    "INSERT INTO whatsapp_stores(account_id, epoch, own_jid, own_lid, link_state, created_at) VALUES('acct-wa','e','12025550101@s.whatsapp.net','99@lid','linked',1)",
  ).run();
  account(db, 'acct-teams', 'teams', 'teams-key');
  db.prepare(
    "INSERT INTO teams_conversations(account_id, conversation, kind, name, accessible) VALUES('acct-teams','19:chat','group','Chat',1)",
  ).run();
  const message = db.prepare(
    `INSERT INTO teams_messages(record_id, account_id, conversation, message, timestamp, revision, direction, mentions_self,
       context, normalized_body, normalized_preview, normalized_status, payload)
     VALUES(?, 'acct-teams', '19:chat', ?, 1, 1, ?, 0, 'work', '', '', 'ok', ?)`,
  );
  message.run('tm1', 'm1', 'outgoing', JSON.stringify({ message: { author: '8:orgid:own-member' } }));
  message.run('tm2', 'm2', 'incoming', JSON.stringify({ message: { author: '8:orgid:peer-member' } }));
  db.prepare(
    "INSERT INTO teams_verified_emails(account_id, conversation, member, email) VALUES('acct-teams','19:chat','8:orgid:peer-member','peer@example.com')",
  ).run();
  account(db, 'acct-gmail', 'gmail', 'Owner@Example.com');
  return db;
}

const DECISIONS: PersonalDecisions = {
  version: 1,
  sourceProfile: '/Users/example/Library/Application Support/brief',
  sampleFraction: 0.1,
  fixtureSourceKinds: ['gmail'],
  liveSendSourceKinds: ['slack', 'whatsapp', 'teams', 'gmail', 'imessage'],
  allowlist: [
    { role: 'slack-self', sourceKind: 'slack', value: 'self' },
    { role: 'slack-colleague', sourceKind: 'slack', value: 'colleague@example.com' },
    { role: 'slack-handle', sourceKind: 'slack', value: '@colleague' },
    { role: 'slack-sam', sourceKind: 'slack', value: 'Sam Example' },
    { role: 'slack-gone', sourceKind: 'slack', value: 'nobody', providerId: 'U0999' },
    { role: 'slack-id', sourceKind: 'slack', value: 'U0002' },
    { role: 'slack-display', sourceKind: 'slack', value: 'Coll' },
    { role: 'slack-bot', sourceKind: 'slack', value: 'Slackbot' },
    { role: 'slack-changed', sourceKind: 'slack', value: 'colleague@example.com', providerId: 'U0777' },
    { role: 'whatsapp-self', sourceKind: 'whatsapp', value: 'self' },
    { role: 'teams-self', sourceKind: 'teams', value: 'self' },
    { role: 'teams-peer', sourceKind: 'teams', value: 'peer@example.com' },
    { role: 'mail-self', sourceKind: 'gmail', value: 'self' },
    { role: 'imessage-self', sourceKind: 'imessage', value: 'self' },
  ],
  sendLimit: 5,
};

describe('the provider ids of the sign-in step', () => {
  it('resolves Slack members and the self entries from the live database, and names the outcome by role only', () => {
    const box = sandbox();
    const dir = join(box.base, 'live-db');
    mkdirSync(dir);
    const db = identityDb(dir);
    try {
      const { allowlist, outcomes } = resolveProviderIds(db, DECISIONS.allowlist);
      const id = (role: string) => allowlist.find((entry) => entry.role === role)?.providerId;
      expect(id('slack-self')).toBe('U0001');
      expect(id('slack-colleague')).toBe('U0002');
      // A handle, a real name or a display name never resolves: a coworker can have the same name.
      expect(id('slack-handle')).toBeUndefined();
      expect(id('slack-sam')).toBeUndefined();
      expect(id('slack-display')).toBeUndefined();
      expect(id('slack-gone')).toBe('U0999');
      expect(id('slack-id')).toBe('U0002');
      expect(id('slack-bot')).toBe('USLACKBOT');
      // A stored id stays when the lookup finds another one.
      expect(id('slack-changed')).toBe('U0777');
      expect(id('whatsapp-self')).toBe('12025550101@s.whatsapp.net');
      expect(id('teams-self')).toBe('8:orgid:own-member');
      expect(id('teams-peer')).toBe('8:orgid:peer-member');
      expect(id('mail-self')).toBe('owner@example.com');
      expect(id('imessage-self')).toBeUndefined();
      const outcome = (role: string) => outcomes.find((entry) => entry.role === role)?.outcome;
      expect(outcome('slack-sam')).toBe('not-resolved');
      expect(outcome('slack-handle')).toBe('not-resolved');
      expect(outcome('slack-display')).toBe('not-resolved');
      expect(outcome('slack-changed')).toBe('changed');
      expect(outcome('slack-gone')).toBe('kept');
      expect(outcome('imessage-self')).toBe('not-applicable');
      expect(outcome('slack-self')).toBe('resolved');
      expect(JSON.stringify(outcomes)).not.toMatch(/U000|example\.com|orgid|whatsapp\.net/);
    } finally {
      db.close();
    }
  });

  it('stores the ids in the decisions file with mode 0600 and says no value', () => {
    const box = sandbox();
    const live = join(box.root, LIVE_DIR);
    mkdirSync(live);
    identityDb(live).close();
    const file = join(box.root, 'decisions.json');
    writeDecisionsFile(file, DECISIONS);
    const lines: string[] = [];
    recordProviderIds({ profileDir: live, decisionsFile: file, say: (line) => lines.push(line) });
    const stored = readDecisionsFile(file);
    expect(stored.allowlist.find((entry) => entry.role === 'slack-self')?.providerId).toBe('U0001');
    expect(stored.allowlist.find((entry) => entry.role === 'teams-peer')?.providerId).toBe('8:orgid:peer-member');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = lines.join('\n');
    expect(text).toMatch(/slack-self: resolved/);
    expect(text).toMatch(/slack-sam: not resolved/);
    expect(text).toMatch(/slack-changed: changed; run --reconfigure/);
    expect(text).not.toMatch(/U000|example\.com|orgid|whatsapp\.net/);
  });
});

describe('the sign-in step', () => {
  function build(checkout: string, literal: string | null): void {
    if (literal === null) return;
    put(join(checkout, 'out', 'main', 'index.js'), 'import "./chunks/a.js";\n');
    put(join(checkout, 'out', 'main', 'chunks', 'a.js'), `const on = ${literal};\n`);
  }

  it('reads whether the build has development switches', () => {
    const box = sandbox();
    expect(devSwitchBuild(box.checkout)).toBe('missing');
    build(box.checkout, 'devSwitchesFrom(false)');
    expect(devSwitchBuild(box.checkout)).toBe('off');
    build(box.checkout, 'devSwitchesFrom(true)');
    expect(devSwitchBuild(box.checkout)).toBe('on');
  });

  it('names the build command and starts no app when the build has no development switches', async () => {
    const box = sandbox();
    build(box.checkout, 'devSwitchesFrom(false)');
    const file = join(box.root, 'decisions.json');
    writeDecisionsFile(file, DECISIONS);
    const lines: string[] = [];
    let launched = 0;
    const done = await signInStep({
      root: box.root,
      checkout: box.checkout,
      decisionsFile: file,
      decisions: DECISIONS,
      say: (line) => lines.push(line),
      launch: () => {
        launched++;
        return Promise.resolve();
      },
    });
    expect(done).toBe(false);
    expect(launched).toBe(0);
    expect(lines.join('\n')).toMatch(/npm run build:test/);
    expect(lines.join('\n')).toMatch(/--live-only/);
  });

  it('starts the app on the live profile, waits for it to quit, then stores the ids', async () => {
    const box = sandbox();
    build(box.checkout, 'devSwitchesFrom(true)');
    const live = join(box.root, LIVE_DIR);
    mkdirSync(live);
    const file = join(box.root, 'decisions.json');
    writeDecisionsFile(file, DECISIONS);
    const lines: string[] = [];
    const launched: string[] = [];
    const done = await signInStep({
      root: box.root,
      checkout: box.checkout,
      decisionsFile: file,
      decisions: DECISIONS,
      say: (line) => lines.push(line),
      launch: (profile) => {
        launched.push(profile);
        // The contributor signs in: the app writes the account identities, then quits.
        identityDb(profile).close();
        return Promise.resolve();
      },
    });
    expect(done).toBe(true);
    expect(launched).toEqual([live]);
    expect(readDecisionsFile(file).allowlist.find((entry) => entry.role === 'whatsapp-self')?.providerId).toBe(
      '12025550101@s.whatsapp.net',
    );
    expect(lines.join('\n')).toMatch(/Sign in to these sources: slack, whatsapp, teams, gmail, imessage/);
  });
});

describe('the environment of the live app', () => {
  it('leaves out every BRIEF_ name, but keeps BRIEF_PERSONAL_ROOT when it names a root in the temporary folder', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-env-')));
    made.push(base);
    const root = join(base, 'Brief-Validation', 'personal');
    mkdirSync(root, { recursive: true });
    const env = liveAppEnv({ BRIEF_PERSONAL_ROOT: root, BRIEF_FIXTURE: 'x', PATH: '/usr/bin' });
    expect(env).toEqual({ BRIEF_PERSONAL_ROOT: root, BRIEF_FIXTURE: undefined, ...NO_CLOUD_ASK_KEYS });
    // A root outside the temporary folder, or of another form, is left out.
    expect(liveAppEnv({ BRIEF_PERSONAL_ROOT: '/Users/example/Brief-Validation/personal' })).toEqual({
      BRIEF_PERSONAL_ROOT: undefined,
      ...NO_CLOUD_ASK_KEYS,
    });
    expect(liveAppEnv({ BRIEF_PERSONAL_ROOT: base })).toEqual({ BRIEF_PERSONAL_ROOT: undefined, ...NO_CLOUD_ASK_KEYS });
  });

  it('gives each cloud Ask key an empty value, so neither the shell nor the .env file gives the app a key', () => {
    const env = liveAppEnv({ ANTHROPIC_API_KEY: 'sk-test-value', OPENAI_API_KEY: 'sk-test-value' });
    expect(env).toEqual(NO_CLOUD_ASK_KEYS);
    expect(Object.values(env).every((value) => value === '')).toBe(true);
  });
});
