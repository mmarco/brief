import { accountStatusFacts, statusAccounts } from '../../../db/source/sourceStatusMetadata';
/**
 * Several Google accounts side by side (add-multiple-google-accounts), in
 * main: per-account run slots, rows, Connect/Add Google account, Cancel, boot
 * resume and revocation. The context is wired as src/main/index.ts wires it
 * (the real status setter and notifier over a fake window); the Google
 * credentials are a fake (./group is mocked); no network, no gog.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-google-accounts-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US' },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openExternal: vi.fn(async () => undefined) },
}));

/** Each Google account's stored credential scope; the fake sign-in's next answer. */
const google = vi.hoisted(() => ({
  scopes: new Map<string, string>(),
  pending: false,
  next: null as null | { account: string; scope: string },
  hasLegacy: false,
  forgotten: [] as string[],
  revoked: [] as string[],
  consentCalls: [] as Array<{ mode: 'add' | 'scope'; key?: string; scope?: string }>,
}));
vi.mock('./group', async () => {
  const status = await vi.importActual<typeof import('./status')>('./status');
  const auth = await vi.importActual<typeof import('../../../connectors/gmail/auth')>('../../../connectors/gmail/auth');
  const tokens = (key: string) => ({
    accessToken: `at-${key}`,
    refreshToken: `r-${key}`,
    expiresAtMs: Date.now() + 3_600_000,
    refreshTokenExpiresAtMs: null,
    scope: google.scopes.get(key)!,
  });
  const signIn = (key: string) => ({
    account: key,
    tokens: tokens(key),
    granted: auth.grantedScopes(tokens(key)),
    fresh: true,
    asked: true,
  });
  const connection = {
    needsConsentReview: () => false,
    ensurePermissions: async (key: string) => {
      google.consentCalls.push({ mode: 'scope', key, scope: 'gmailModify' });
      if (google.next) google.scopes.set(key, google.next.scope);
      return { ...signIn(key), fresh: false, asked: true };
    },
    exists: (key: string) => google.scopes.has(key),
    load: (key: string) => (google.scopes.has(key) ? tokens(key) : null),
    granted: (key: string) => (google.scopes.has(key) ? auth.grantedScopes(tokens(key)) : new Set()),
    forget: (key: string) => {
      google.forgotten.push(key);
      google.scopes.delete(key);
    },
    revoke: async (token: { refreshToken: string }) => {
      google.revoked.push(token.refreshToken);
      return true;
    },
    signInPending: () => google.pending,
    hasLegacy: () => google.hasLegacy,
    adoptLegacyAs: () => false,
    addAccount: async (_signal: AbortSignal, canConnect: (key: string | null) => boolean) => {
      google.consentCalls.push({ mode: 'add' });
      const next = google.next!;
      if (!canConnect(next.account)) throw Object.assign(new Error('cancelled'), { name: 'GmailAuthCancelledError' });
      const fresh = !google.scopes.has(next.account);
      google.scopes.set(next.account, next.scope);
      return { ...signIn(next.account), fresh };
    },
    ensureScope: async (key: string, scope: string) => {
      google.consentCalls.push({ mode: 'scope', key, scope });
      const next = google.next;
      if (next && next.account !== key)
        throw new (
          await vi.importActual<typeof import('../../google/googleConnection')>('../../google/googleConnection')
        ).GoogleAccountMismatchError();
      if (next) google.scopes.set(key, next.scope);
      return { ...signIn(key), fresh: false, asked: next !== null };
    },
  };
  return {
    GMAIL_NO_SAFE_STORAGE: status.GMAIL_NO_SAFE_STORAGE,
    GMAIL_NOT_CONFIGURED: status.GMAIL_NOT_CONFIGURED,
    resolveGogBinaryPath: () => '/fake/gog',
    gogHomeDir: () => '/fake/gog-home',
    gmailFixtureMode: () => undefined,
    gmailCredentials: () => ({ clientId: 'client', clientSecret: 'secret' }),
    gmailCipher: () => ({ encrypt: (s: string) => Buffer.from(s), decrypt: (b: Buffer) => b.toString() }),
    googleConnection: () => connection,
  };
});

import { open, type Db } from '../../../db/index';
import { activateGmail } from '../../../db/gmail/gmailAccounts';
import { activateGoogleCalendar } from '../../../db/google/googleCalendarAccounts';
import { googleSourceAccounts, type GoogleSource } from '../../../db/google/googleAccounts';
import { getSourceConnection, setSourceEnabled } from '../../../db/source/sourceAccounts';
import { removeSourceRecords } from '../../../db/source/sourceRetention';
import { disconnectSources, type RetentionPorts } from '../../sourceRetention';
import { SOURCE_FACTS } from '../registry';
import { GOOGLE_SCOPES } from '../../../connectors/gmail/auth';
import { GoogleAccountMismatchError } from '../../google/googleConnection';
import type { ConnectorState } from '../../../shared/web/types';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from '../../connectorStatusNotifier';
import type { BackfillSpec, RunBackfillResult } from '../../workers/backfill-protocol';
import { RunSlots } from '../runSlots';
import type { SourceContext } from '../context';
import { GOOGLE_SIGN_IN_IN_PROGRESS } from './status';
import { createGoogleSources } from './sources';

const ME = 'me@gmail.com',
  WORK = 'me@work.com';
const withScopes = (...names: Array<keyof typeof GOOGLE_SCOPES>) =>
  [...names.map((n) => GOOGLE_SCOPES[n]), 'openid', 'email'].join(' ');
const ALL = withScopes('gmail', 'calendar', 'contacts');
const GOOGLE_GROUP = SOURCE_FACTS.gmail.group;
const roots: string[] = [];
let db: Db | undefined;
beforeEach(() => {
  vi.stubEnv('BRIEF_DEV_PROJECT_DIR', '');
  vi.stubEnv('BRIEF_GMAIL_FIXTURE', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  db?.close();
  db = undefined;
  google.scopes.clear();
  google.pending = false;
  google.next = null;
  google.hasLegacy = false;
  google.forgotten.length = 0;
  google.revoked.length = 0;
  google.consentCalls.length = 0;
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});

/** A backfill the test finishes by hand, per source account. */
interface Pending {
  spec: BackfillSpec;
  signal: AbortSignal;
  resolve(r: RunBackfillResult): void;
  reject(e: unknown): void;
}
const done: RunBackfillResult = { batchesProcessed: 1, contentSeen: 1, contactsSeen: 0, durationMs: 1, yielded: false };

function harness() {
  const root = mkdtempSync(join(tmpdir(), 'brief-google-accounts-'));
  roots.push(root);
  db = open(join(root, 'brief.db'));
  const database = db;
  const connectorStatus = new Map<string, ConnectorState>();
  const notifier = createConnectorStatusNotifier(() => undefined);
  const statusChanged = vi.fn();
  const pending: Pending[] = [];
  const backfill = vi.fn(
    (spec: BackfillSpec, signal?: AbortSignal) =>
      new Promise<RunBackfillResult>((resolve, reject) => {
        pending.push({ spec, signal: signal!, resolve, reject });
        // As the worker does: an aborted request rejects.
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }),
  );
  const runs = new RunSlots();
  const ctx: SourceContext = {
    get db() {
      return database;
    },
    runs,
    connectorStatus,
    setStatus: createConnectorStatusSetter(connectorStatus, notifier),
    backfill: backfill as unknown as SourceContext['backfill'],
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
    statusChanged,
  };
  const sources = createGoogleSources(ctx);
  const rows = (kind: 'gmail' | 'google-calendar' | 'google-contacts') => {
    const original = sources.modules[kind].statusExtras?.();
    const facts = Object.fromEntries(statusAccounts(database).map((a) => [a.id, accountStatusFacts(database, a)]));
    expect(sources.modules[kind].statusExtras?.(facts)).toEqual(original);
    return (original?.accounts ?? []).map((r) => [r.key, r.state]);
  };
  const run = (kind: string, key: string) =>
    pending.find((p) => p.spec.kind === kind && 'sourceAccount' in p.spec && p.spec.sourceAccount.key === key);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { sources, rows, run, pending, backfill, runs, settle, statusChanged, db: database };
}

function retentionPorts(t: ReturnType<typeof harness>): RetentionPorts {
  return {
    quiesce: (source, accountId) => t.sources.modules[source as GoogleSource].retention.quiesce(accountId),
    release: (source, mode, replay, scope) =>
      t.sources.modules[source as GoogleSource].retention.release(mode, replay, scope),
    deleteRecords: async (source, accountId) => {
      removeSourceRecords(t.db, source, accountId);
    },
    cleanupFiles: (source, accountId) => t.sources.modules[source as GoogleSource].retention.cleanupFiles(accountId),
  };
}

function pendingGmailAttachment(t: ReturnType<typeof harness>, accountId: string, suffix: string): void {
  const recordId = `record-${suffix}`;
  const attachmentId = `attachment-${suffix}`;
  t.db
    .prepare(
      "INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES(?,?,?,'gmail',1,'hash',1,'hash','live')",
    )
    .run(recordId, accountId, suffix);
  t.db
    .prepare(
      "INSERT INTO gmail_messages(record_id,account_id,message_id,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status) VALUES(?,?,?,'personal','','text','ok','','','ok')",
    )
    .run(recordId, accountId, suffix);
  t.db
    .prepare(
      "INSERT INTO gmail_attachments(id,record_id,part_key,filename,mime_type,fingerprint) VALUES(?,?,?,'file.txt','text/plain','fingerprint')",
    )
    .run(attachmentId, recordId, suffix);
  t.db
    .prepare(
      "INSERT INTO gmail_attachment_downloads(attachment_id,account_id,fingerprint,generation,state,updated_at) VALUES(?,?, 'fingerprint',?, 'pending',0)",
    )
    .run(attachmentId, accountId, getSourceConnection(t.db, accountId).generation);
}

describe('Google accounts side by side in main', () => {
  it('routes an explicit account permission review through interactive bundled consent', async () => {
    const t = harness();
    activateGmail(t.db, ME, 0);
    activateGmail(t.db, WORK, 0);
    google.scopes.set(ME, ALL);
    google.scopes.set(WORK, ALL);
    google.next = { account: ME, scope: ALL };
    await t.sources.modules.gmail.connect({ accountKey: ME, googlePermissions: true });
    expect(google.consentCalls).toEqual([{ mode: 'scope', key: ME, scope: 'gmailModify' }]);
    expect(google.scopes.get(WORK)).toBe(ALL);
    for (const p of t.pending) p.resolve(done);
    await t.settle();
  });
  it('boot resumes each enabled account with its own credential, and not a paused or credential-less one', async () => {
    const t = harness();
    activateGmail(t.db, ME, 0);
    activateGmail(t.db, WORK, 0);
    const paused = activateGmail(t.db, 'paused@example.com', 0);
    setSourceEnabled(t.db, paused.id, false);
    activateGmail(t.db, 'lost@example.com', 0);
    google.scopes.set(ME, ALL);
    google.scopes.set(WORK, withScopes('gmail'));
    google.scopes.set('paused@example.com', ALL);
    const booting = t.sources.modules.gmail.resume?.([]);
    await t.settle();
    expect(
      t.pending.map((p) => [
        'sourceAccount' in p.spec && p.spec.sourceAccount.key,
        'tokens' in p.spec && p.spec.tokens.refreshToken,
      ]),
    ).toEqual([
      [ME, `r-${ME}`],
      [WORK, `r-${WORK}`],
    ]);
    expect(t.rows('gmail')).toEqual([
      ['lost@example.com', 'reconnect-needed'],
      [ME, 'importing'],
      [WORK, 'importing'],
      ['paused@example.com', 'paused'],
    ]);
    for (const p of t.pending) p.resolve(done);
    await booting;
    expect(t.rows('gmail')).toEqual([
      ['lost@example.com', 'reconnect-needed'],
      [ME, 'connected'],
      [WORK, 'connected'],
      ['paused@example.com', 'paused'],
    ]);
    expect(t.statusChanged).toHaveBeenCalled();
  });

  it('lists a missing scope per account: WORK lacks Calendar while ME has it', async () => {
    const t = harness();
    activateGmail(t.db, ME, 0);
    activateGoogleCalendar(t.db, ME);
    activateGmail(t.db, WORK, 0);
    google.scopes.set(ME, ALL);
    google.scopes.set(WORK, withScopes('gmail'));
    expect(t.rows('google-calendar')).toEqual([
      [ME, 'connected'],
      [WORK, 'scope-missing'],
    ]);
    expect(t.rows('google-contacts')).toEqual([
      [ME, 'available'],
      [WORK, 'scope-missing'],
    ]);
  });

  it("cancelling one account's Gmail aborts only its slot and leaves it paused; quit aborts every slot", async () => {
    const t = harness();
    const me = activateGmail(t.db, ME, 0),
      work = activateGmail(t.db, WORK, 0);
    google.scopes.set(ME, ALL);
    google.scopes.set(WORK, ALL);
    void t.sources.modules.gmail.resume?.([]);
    await t.settle();
    t.sources.modules.gmail.cancel?.(work.id);
    await t.settle();
    expect(t.run('gmail', WORK)!.signal.aborted).toBe(true);
    expect(t.run('gmail', ME)!.signal.aborted).toBe(false);
    expect(getSourceConnection(t.db, work.id).enabled).toBe(0);
    expect(getSourceConnection(t.db, me.id).enabled).toBe(1);
    expect(t.rows('gmail')).toEqual([
      [ME, 'importing'],
      [WORK, 'paused'],
    ]);
    expect(t.runs.keys('gmail:')).toEqual([`gmail:${me.id}`]);
    t.runs.abortAll();
    expect(t.run('gmail', ME)!.signal.aborted).toBe(true);
  });

  it("a revoked credential stops that account's three sources and no other", async () => {
    const t = harness();
    activateGmail(t.db, ME, 0);
    const work = activateGmail(t.db, WORK, 0);
    activateGoogleCalendar(t.db, WORK);
    google.scopes.set(ME, ALL);
    google.scopes.set(WORK, ALL);
    void t.sources.modules.gmail.resume?.([]);
    await t.settle();
    t.run('gmail', WORK)!.reject(Object.assign(new Error('revoked'), { name: 'GmailAuthRevokedError' }));
    await t.settle();
    expect(google.scopes.has(WORK)).toBe(false);
    expect(google.scopes.has(ME)).toBe(true);
    expect(getSourceConnection(t.db, work.id).enabled).toBe(0);
    expect(getSourceConnection(t.db, googleSourceAccounts(t.db, WORK)['google-calendar']!.id).enabled).toBe(0);
    for (const kind of ['gmail', 'google-calendar', 'google-contacts'] as const)
      expect(t.rows(kind).find(([key]) => key === WORK)?.[1]).toBe('reconnect-needed');
    expect(t.run('gmail', ME)!.signal.aborted).toBe(false);
  });

  it('Add Google account enables every granted source of the new account and leaves the first one running', async () => {
    const t = harness();
    const me = activateGmail(t.db, ME, 0);
    google.scopes.set(ME, ALL);
    void t.sources.modules.gmail.resume?.([]);
    await t.settle();
    const meGeneration = getSourceConnection(t.db, me.id).generation;
    google.next = { account: WORK, scope: withScopes('gmail', 'calendar') };
    await t.sources.modules['google-calendar'].connect({});
    expect(google.consentCalls).toEqual([{ mode: 'add' }]);
    await t.settle();
    const work = googleSourceAccounts(t.db, WORK);
    expect(Object.keys(work).sort()).toEqual(['gmail', 'google-calendar']);
    expect(t.run('gmail', WORK)).toBeDefined();
    expect(t.run('google-calendar', WORK)).toBeDefined();
    expect(getSourceConnection(t.db, me.id)).toMatchObject({ enabled: 1, generation: meGeneration });
    expect(t.run('gmail', ME)!.signal.aborted).toBe(false);
    expect(t.rows('google-contacts')).toEqual([
      [ME, 'available'],
      [WORK, 'scope-missing'],
    ]);
  });

  it('picking an account Brief already holds reconnects it rather than adding a second', async () => {
    const t = harness();
    const me = activateGmail(t.db, ME, 0);
    setSourceEnabled(t.db, me.id, false);
    google.scopes.set(ME, withScopes('gmail'));
    google.next = { account: ME, scope: withScopes('gmail') };
    await t.sources.modules.gmail.connect({});
    expect(google.consentCalls).toEqual([{ mode: 'add' }]);
    expect(getSourceConnection(t.db, me.id).enabled).toBe(1);
    expect(Object.keys(googleSourceAccounts(t.db, ME))).toEqual(['gmail']);
  });

  it('adds Calendar for the second account only, through that account', async () => {
    const t = harness();
    activateGmail(t.db, ME, 0);
    activateGmail(t.db, WORK, 0);
    google.scopes.set(ME, withScopes('gmail'));
    google.scopes.set(WORK, withScopes('gmail'));
    google.next = { account: WORK, scope: withScopes('gmail', 'calendar') };
    await t.sources.modules['google-calendar'].connect({ accountKey: WORK });
    expect(google.consentCalls).toEqual([{ mode: 'scope', key: WORK, scope: 'calendar' }]);
    expect(googleSourceAccounts(t.db, WORK)['google-calendar']).toBeDefined();
    expect(googleSourceAccounts(t.db, ME)['google-calendar']).toBeUndefined();
    expect(t.run('google-calendar', WORK)).toBeDefined();
  });

  // Regression (2026-10-11): after an expiry stopped every source, Drive was
  // connected first; Grant access to all then left Calendar and Contacts off.
  it('Grant access to all turns on every granted source, including ones a revoked credential stopped', async () => {
    const t = harness();
    const gmail = activateGmail(t.db, ME, 0);
    const calendar = activateGoogleCalendar(t.db, ME);
    setSourceEnabled(t.db, calendar.id, false);
    google.scopes.set(ME, withScopes('gmail', 'calendar'));
    google.next = { account: ME, scope: withScopes('gmail', 'calendar', 'contacts', 'drive') };
    const state = await t.sources.modules['google-drive'].connect({ accountKey: ME });
    expect(google.consentCalls).toEqual([{ mode: 'scope', key: ME, scope: 'drive' }]);
    expect(state.error).toBeUndefined();
    const accounts = googleSourceAccounts(t.db, ME);
    expect(Object.keys(accounts).sort()).toEqual(['gmail', 'google-calendar', 'google-contacts', 'google-drive']);
    expect(t.run('google-drive', ME)).toBeDefined();
    expect(t.run('google-contacts', ME)).toBeDefined();
    expect(getSourceConnection(t.db, calendar.id).enabled).toBe(1);
    expect(t.run('google-calendar', ME)).toBeDefined();
    expect(getSourceConnection(t.db, gmail.id).enabled).toBe(1);
  });

  it('turns on what Google granted and reports the named source it withheld', async () => {
    const t = harness();
    activateGmail(t.db, ME, 0);
    google.scopes.set(ME, withScopes('gmail'));
    google.next = { account: ME, scope: withScopes('gmail', 'contacts') };
    const state = await t.sources.modules['google-calendar'].connect({ accountKey: ME });
    expect(state.status).toBe('error');
    expect(state.error).toBe('Google did not grant Google Calendar access. Grant access again and approve it.');
    expect(t.run('google-contacts', ME)).toBeDefined();
    expect(googleSourceAccounts(t.db, ME)['google-calendar']).toBeUndefined();
  });

  it('refuses a second sign-in while one is waiting for the browser, and imports continue', async () => {
    const t = harness();
    activateGmail(t.db, ME, 0);
    google.scopes.set(ME, ALL);
    void t.sources.modules.gmail.resume?.([]);
    await t.settle();
    google.pending = true;
    const state = await t.sources.modules.gmail.connect({});
    expect(state.error).toBe(GOOGLE_SIGN_IN_IN_PROGRESS);
    expect(t.run('gmail', ME)!.signal.aborted).toBe(false);
    expect(google.consentCalls).toEqual([]);
  });

  it('refuses the wrong account on a keyed Connect without changing either source account', async () => {
    const t = harness();
    const me = activateGmail(t.db, ME, 0);
    const work = activateGmail(t.db, WORK, 0);
    google.scopes.set(ME, ALL);
    google.scopes.set(WORK, withScopes('gmail'));
    google.next = { account: ME, scope: ALL };
    const before = [getSourceConnection(t.db, me.id), getSourceConnection(t.db, work.id)];
    const state = await t.sources.modules['google-calendar'].connect({ accountKey: WORK });
    expect(google.consentCalls).toEqual([{ mode: 'scope', key: WORK, scope: 'calendar' }]);
    expect(state.status).toBe('error');
    expect(state.error).toBe(new GoogleAccountMismatchError().message);
    expect([getSourceConnection(t.db, me.id), getSourceConnection(t.db, work.id)]).toEqual(before);
    expect(google.scopes.get(WORK)).toBe(withScopes('gmail'));
  });

  it('retries Gmail files under each account credential and joins that account file slot', async () => {
    const t = harness();
    const me = activateGmail(t.db, ME, 0);
    const work = activateGmail(t.db, WORK, 0);
    google.scopes.set(ME, ALL);
    google.scopes.set(WORK, ALL);
    pendingGmailAttachment(t, me.id, 'me');
    pendingGmailAttachment(t, work.id, 'work');
    t.sources.retryGmailFiles(me.id);
    t.sources.retryGmailFiles(me.id);
    t.sources.retryGmailFiles(work.id);
    await t.settle();
    expect(
      t.pending.map((p) => [
        p.spec.kind,
        'step' in p.spec && p.spec.step,
        'sourceAccount' in p.spec && p.spec.sourceAccount.key,
        'tokens' in p.spec && p.spec.tokens.refreshToken,
      ]),
    ).toEqual([
      ['gmail', 'files', ME, `r-${ME}`],
      ['gmail', 'files', WORK, `r-${WORK}`],
    ]);
    expect(t.runs.keys('gmail:files:')).toEqual([`gmail:files:${me.id}`, `gmail:files:${work.id}`]);
    for (const p of t.pending) p.resolve(done);
    await t.settle();
    expect(t.runs.keys('gmail:files:')).toEqual([]);
  });

  for (const mode of ['keep', 'delete'] as const)
    it(`group ${mode} disables siblings before releasing only that account's credential`, async () => {
      const t = harness();
      const me = activateGmail(t.db, ME, 0);
      const calendar = activateGoogleCalendar(t.db, ME);
      const work = activateGmail(t.db, WORK, 0);
      google.scopes.set(ME, ALL);
      google.scopes.set(WORK, ALL);
      const seen: number[][] = [];
      const ports = retentionPorts(t);
      const release = ports.release;
      ports.release = (source, retentionMode, replay, scope) => {
        seen.push([getSourceConnection(t.db, me.id).enabled, getSourceConnection(t.db, calendar.id).enabled]);
        return release(source, retentionMode, replay, scope);
      };
      expect(await disconnectSources(t.db, GOOGLE_GROUP, mode, ports, { accountKey: ME })).toEqual({
        cleanup: 'complete',
      });
      expect(seen.every((flags) => flags.join() === '0,0')).toBe(true);
      expect(google.forgotten).toEqual([ME]);
      expect(google.revoked).toEqual([`r-${ME}`]);
      expect(google.scopes.has(WORK)).toBe(true);
      expect(getSourceConnection(t.db, work.id).enabled).toBe(1);
      expect(getSourceConnection(t.db, me.id).enabled).toBe(0);
      expect(getSourceConnection(t.db, calendar.id).enabled).toBe(0);
    });

  it('keeps a credential for an enabled Calendar sibling, then releases a Calendar-only account on group Disconnect', async () => {
    const t = harness();
    const calendar = activateGoogleCalendar(t.db, ME);
    google.scopes.set(ME, withScopes('calendar'));
    await t.sources.modules.gmail.retention.release('keep', false, {
      accountIds: [],
      allAccounts: false,
      accountKeys: [ME],
    });
    expect(google.forgotten).toEqual([]);
    expect(await disconnectSources(t.db, GOOGLE_GROUP, 'keep', retentionPorts(t), { accountKey: ME })).toEqual({
      cleanup: 'complete',
    });
    expect(getSourceConnection(t.db, calendar.id).enabled).toBe(0);
    expect(google.forgotten).toEqual([ME]);
    expect(google.revoked).toEqual([`r-${ME}`]);
  });

  it("a scheduled check reads only its own account's credential and window, and its revocation leaves the other account running", async () => {
    const t = harness();
    const me = activateGmail(t.db, ME, 0),
      work = activateGmail(t.db, WORK, 0);
    google.scopes.set(ME, ALL);
    google.scopes.set(WORK, ALL);
    const { writeGmailWindow } = await import('../../../connectors/gmail/config');
    const { connectorStateDir } = await import('../../env');
    writeGmailWindow(connectorStateDir(), 730, ME);
    writeGmailWindow(connectorStateDir(), 90, WORK);
    const check = t.sources.modules.gmail.runScheduled!(
      work.id,
      getSourceConnection(t.db, work.id).generation,
      `gmail:${work.id}`,
    );
    await t.settle();
    const spec = t.run('gmail', WORK)!.spec;
    expect(spec).toMatchObject({ tokens: { refreshToken: `r-${WORK}` }, backfillDays: 90 });
    t.run('gmail', WORK)!.reject(Object.assign(new Error('revoked'), { name: 'GmailAuthRevokedError' }));
    expect(await check).toMatchObject({ state: 'blocked', errorCode: 'google-credential-revoked' });
    expect(getSourceConnection(t.db, work.id).enabled).toBe(0);
    expect(getSourceConnection(t.db, me.id).enabled).toBe(1);
    expect(google.scopes.has(ME)).toBe(true);
  });
});
