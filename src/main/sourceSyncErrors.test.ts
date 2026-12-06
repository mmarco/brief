import { describe, expect, it } from 'vitest';
import { composeErrorCode, describeSyncError, errorOrigin, safeSyncError } from './sourceSyncErrors';
import { blockedReasonFor } from './sourceSyncRuntime';
import { SlacrawlError, SlackSessionLostError } from '../connectors/slack/slacrawl-client';
import { SlackStoreError } from '../connectors/slack/store-reader';
import { OutlookGraphError, OutlookTokenExpiredError } from '../connectors/outlook-mail/graph-client';
import { MicrosoftAuthError } from './microsoft/authPort';
import {
  GmailApiError,
  GmailNotFoundError,
  GmailRateLimitError,
  GogBinaryMissingError,
  GogProcessError,
} from '../connectors/gmail/gog-process';
import { GmailDraftInputError } from '../connectors/gmail/gog-writer';
import { GmailAuthRevokedError } from '../connectors/gmail/auth';

describe('worker sync error envelope', () => {
  it('keeps allowlisted categories and retry delays without carrying provider text or secrets', () => {
    expect(
      safeSyncError({
        name: 'GoogleCalendarError',
        code: 'google-calendar-rate-limited',
        message: 'Bearer private-token',
        retryAfterMs: 7000,
      }),
    ).toEqual({
      category: 'rate-limited',
      code: 'google-calendar-rate-limited',
      name: 'GoogleCalendarError',
      message: 'google-calendar-rate-limited',
      retryAfterMs: 7000,
      origin: { className: 'GoogleCalendarError', frame: 'unknown' },
    });
    const redacted = safeSyncError({
      name: 'InjectedBearerSecret',
      code: 'gmail-token-private-token',
      message: 'Bearer private-token',
      retryAfterMs: 1e20,
    });
    expect(JSON.stringify(redacted)).not.toContain('private-token');
    expect(redacted.retryAfterMs).toBeNull();
  });
  it('blocks local permission loss and disabled provider APIs without transient retry loops', () => {
    expect(safeSyncError({ code: 'EACCES' }).category).toBe('permission');
    expect(safeSyncError({ code: 'contacts-authorization-incomplete' }).category).toBe('permission');
    expect(safeSyncError({ code: 'google-contacts-api-disabled' }).category).toBe('unavailable');
  });
  it('preserves the owned cleanup fault marker without admitting arbitrary SQLite text', () => {
    expect(safeSyncError(new Error('fixture-cleanup-failed')).code).toBe('fixture-cleanup-failed');
    expect(safeSyncError(new Error('private record body')).code).toBe('source-check-failed');
  });
  it('preserves fixed Drive API errors without carrying provider response text', () => {
    const drive = safeSyncError({ name: 'GoogleDriveError', code: 'api-disabled', message: 'Bearer private-token' });
    expect(drive).toMatchObject({
      name: 'GoogleDriveError',
      code: 'google-drive-api-disabled',
      category: 'unavailable',
    });
    expect(JSON.stringify(drive)).not.toContain('private-token');
    expect(safeSyncError({ name: 'GoogleDriveError', code: 'unavailable' }).category).toBe('transient');
    expect(safeSyncError(new Error('stale-google-drive-request'))).toMatchObject({
      code: 'stale-google-drive-request',
      category: 'cancelled',
    });
  });
});
describe('worker sync error categories', () => {
  it('maps cancellation, credential loss, rate limits, invalid data and unknown faults to distinct categories', () => {
    expect(safeSyncError({ name: 'AbortError' }).category).toBe('cancelled');
    expect(safeSyncError({ code: 'google-calendar-cancelled' }).category).toBe('cancelled');
    expect(safeSyncError({ name: 'GmailAuthRevokedError', message: 'invalid_grant token=x' })).toMatchObject({
      category: 'credential',
      message: 'Reconnect needed',
    });
    expect(safeSyncError({ name: 'GmailRateLimitError', retryAfterMs: 5000 })).toMatchObject({
      category: 'rate-limited',
      retryAfterMs: 5000,
    });
    expect(safeSyncError({ code: 'google-calendar-invalid-response' }).category).toBe('invalid-source');
    expect(safeSyncError({ name: 'GogBinaryMissingError' }).category).toBe('unavailable');
    expect(safeSyncError({ code: 'mail-store-reimport-required' }).category).toBe('unavailable');
    expect(safeSyncError(null)).toMatchObject({
      category: 'transient',
      code: 'source-check-failed',
      name: 'Error',
      retryAfterMs: null,
    });
    expect(safeSyncError({ retryAfterMs: -1 }).retryAfterMs).toBeNull();
  });
});
describe('worker sync error classification for continuous checks', () => {
  it('keeps run-stalled, a run main ended for making no progress, as a transient failure (D9)', () => {
    expect(safeSyncError(Object.assign(new Error('run-stalled'), { code: 'run-stalled' }))).toMatchObject({
      code: 'run-stalled',
      category: 'transient',
      message: 'run-stalled',
    });
  });
  it('backs off on provider network/5xx failures instead of blocking the account', () => {
    for (const code of [
      'google-calendar-unavailable',
      'google-contacts-unavailable',
      'google-calendar-calendar-unavailable',
      'contacts-unavailable',
    ])
      expect(safeSyncError({ code }).category, code).toBe('transient');
    for (const code of [
      'apple-calendar-account-unavailable',
      'mail-account-unavailable',
      'note-account-unavailable',
      'imessage-store-unavailable',
      'mail-store-reimport-required',
      'notestore-reimport-required',
      'google-calendar-api-disabled',
      'apple-calendar-binding-unavailable',
    ])
      expect(safeSyncError({ code }).category, code).toBe('unavailable');
  });
  it('treats a run superseded by a newer Reimport as cancelled, not a failure to retry', () => {
    for (const code of ['stale-mail-control', 'stale-note-control', 'stale-imessage-request', 'stale-gmail-request'])
      expect(safeSyncError(new Error(code)).category, code).toBe('cancelled');
  });
  it('keeps real source codes and maps permission text to a fixed code without the text', () => {
    for (const code of [
      'apple-calendar-read-failed',
      'google-calendar-account-mismatch',
      'gmail-account-mismatch',
      'imessage-page-stalled',
      'imessage-invalid-row',
    ])
      expect(safeSyncError({ code }).code, code).toBe(code);
    const denied = safeSyncError(
      new Error('imsg error 23: authorization denied at /Users/me/Library/Messages/chat.db'),
    );
    expect(denied).toMatchObject({ category: 'permission', code: 'permission-denied', message: 'permission-denied' });
    expect(JSON.stringify(denied)).not.toContain('/Users/me');
  });
  it('carries an EventKit status only as its fixed enum', () => {
    expect(
      safeSyncError({ name: 'AppleCalendarSourceError', code: 'apple-calendar-access-denied', detail: 'writeOnly' })
        .detail,
    ).toBe('writeOnly');
    expect(safeSyncError({ code: 'apple-calendar-access-denied', detail: 'someone@example.test' })).not.toHaveProperty(
      'detail',
    );
  });
});

describe('WhatsApp sync errors', () => {
  it('keep their codes and land in the right category', () => {
    expect(
      safeSyncError(
        Object.assign(new Error('whatsapp-link-lost'), { name: 'WhatsappLinkLostError', code: 'whatsapp-link-lost' }),
      ),
    ).toMatchObject({ code: 'whatsapp-link-lost', category: 'credential' });
    expect(
      safeSyncError(Object.assign(new Error('x'), { name: 'WacliError', code: 'whatsapp-unreachable' })),
    ).toMatchObject({ code: 'whatsapp-unreachable', category: 'transient' });
    expect(
      safeSyncError(
        Object.assign(new Error('whatsapp-schema-drift'), {
          name: 'SourceContractError',
          code: 'whatsapp-schema-drift',
        }),
      ),
    ).toMatchObject({ category: 'unavailable' });
    expect(safeSyncError(Object.assign(new Error('stale'), { code: 'stale-whatsapp-request' }))).toMatchObject({
      category: 'cancelled',
    });
  });
});

describe('error origin for the log (log-failure-origins D1)', () => {
  const thrown = (fn: () => void): unknown => {
    try {
      fn();
    } catch (e) {
      return e;
    }
    throw new Error('did not throw');
  };
  it('names a TypeError thrown from Brief code and its first frame under src/', () => {
    const err = thrown(() => {
      (null as unknown as { x: () => void }).x();
    });
    const origin = errorOrigin(err);
    expect(origin.className).toBe('TypeError');
    expect(origin.frame).toMatch(/^main\/sourceSyncErrors\.test\.ts:\d+:\d+$/);
    expect(safeSyncError(err).origin).toEqual(origin);
    expect(describeSyncError(err)).toBe(`source-check-failed (TypeError at ${origin.frame})`);
  });
  it('renders a built bundle frame after /out/', () => {
    const err = Object.assign(new Error('x'), {
      stack:
        'Error: x\n    at run (/Users/me/Brief.app/Contents/Resources/app.asar/out/main/index.js:88:21)\n    at /x/out/main/other.js:1:2',
    });
    expect(errorOrigin(err)).toEqual({ className: 'Error', frame: 'main/index.js:88:21' });
  });
  it('reports unknown when every frame is inside node_modules or Node itself', () => {
    const err = Object.assign(new Error('x'), {
      stack: [
        'Error: x',
        '    at f (/repo/node_modules/better-sqlite3/src/database.js:10:5)',
        '    at /repo/node_modules/pkg/out/index.js:3:4',
        '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
      ].join('\n'),
    });
    expect(errorOrigin(err).frame).toBe('unknown');
    expect(errorOrigin({}).frame).toBe('unknown');
    expect(errorOrigin(null)).toEqual({ className: 'Error', frame: 'unknown' });
  });
  it('keeps only identifier class names', () => {
    class Weird extends Error {}
    Object.defineProperty(Weird, 'name', { value: 'not an identifier!' });
    expect(errorOrigin(new Weird('x')).className).toBe('Error');
    expect(errorOrigin({ name: 'Bearer secret-token value' }).className).toBe('Error');
    class ForgotName extends Error {}
    expect(errorOrigin(new ForgotName('x')).className).toBe('ForgotName');
  });
  it('prefers an origin the error already carries, and validates it', () => {
    const carried = Object.assign(new Error('source-check-failed'), {
      origin: { className: 'RangeError', frame: 'main/backfill-worker.js:12:3' },
    });
    expect(errorOrigin(carried)).toEqual({ className: 'RangeError', frame: 'main/backfill-worker.js:12:3' });
    const forged = Object.assign(new Error('x'), { origin: { className: 'Error', frame: 'private body text:1:1' } });
    expect(errorOrigin(forged).frame).not.toContain('private');
  });
  it('never carries the message text, even a message that imitates a frame', () => {
    const sentinel = 'SENTINEL-private-body';
    const err = new Error(`${sentinel}\n    at /repo/src/${sentinel}.ts:1:1`);
    const line = describeSyncError(err);
    expect(line).not.toContain(sentinel);
    expect(line).toMatch(/^source-check-failed \(Error at main\/sourceSyncErrors\.test\.ts:\d+:\d+\)$/);
    expect(JSON.stringify(safeSyncError(err))).not.toContain(sentinel);
  });
});
describe('Slack check failures (add-slack-source)', () => {
  // Value: protects=a lost Slack session, a missing credential and a session secure storage will not open block for Sign in again and a pinned-schema drift blocks as unavailable, while offline/stall/pause back off; fails_when=a Slack code leaves its branch (slack-invalid-auth reads invalid-source and is retried every 30 s; slack-session-unreadable is retried with backoff forever, asking secure storage each time); why_new=no test classified Slack codes (slack-session-unreadable moved to Sign in again in the 5f1584cb review); seam=none
  it('blocks a lost session for sign-in and a drifted store as unavailable; offline, stalls and pauses only back off', () => {
    expect(safeSyncError(new SlackSessionLostError())).toMatchObject({
      name: 'SlackSessionLostError',
      code: 'slack-invalid-auth',
      category: 'credential',
    });
    expect(safeSyncError(new SlacrawlError('slack-rate-paused', 'xoxc-secret token'))).toMatchObject({
      name: 'SlacrawlError',
      code: 'slack-rate-paused',
      category: 'rate-limited',
    });
    expect(JSON.stringify(safeSyncError(new SlacrawlError('slack-offline', 'd=secret-cookie')))).not.toContain(
      'secret',
    );
    expect(safeSyncError(new SlackStoreError('slack-schema-drift'))).toMatchObject({
      name: 'SlackStoreError',
      code: 'slack-schema-drift',
      category: 'unavailable',
    });
    const blocks: Record<string, string | null> = {
      'slack-invalid-auth': 'reconnect-required',
      'slack-session-missing': 'reconnect-required',
      'slack-session-unreadable': 'reconnect-required',
      'slack-schema-drift': 'unavailable',
      'slack-helper-missing': 'unavailable',
      'slack-store-missing': 'unavailable',
      'slack-offline': null,
      'slack-helper-stalled': null,
      'slack-rate-paused': null,
      'slack-helper-malformed': null,
    };
    for (const [code, reason] of Object.entries(blocks)) expect(blockedReasonFor(code), code).toBe(reason);
    expect(safeSyncError(new Error('stale-slack-request')).category).toBe('cancelled');
  });
});

describe('Outlook Mail codes', () => {
  it.each([
    [new OutlookGraphError('outlook-mail-rate-limited', 429, 30_000), 'rate-limited', 'outlook-mail-rate-limited'],
    [
      new OutlookGraphError('outlook-mail-credential-rejected', 403, null),
      'credential',
      'outlook-mail-credential-rejected',
    ],
    [new OutlookGraphError('outlook-mail-unavailable', 503, null), 'transient', 'outlook-mail-unavailable'],
    [
      new OutlookGraphError('outlook-mail-invalid-response', 400, null),
      'invalid-source',
      'outlook-mail-invalid-response',
    ],
    [new OutlookTokenExpiredError(), 'transient', 'outlook-mail-token-expired'],
    [new Error('stale-outlook-mail-request'), 'cancelled', 'stale-outlook-mail-request'],
  ] as const)('%s', (error, category, code) => expect(safeSyncError(error)).toMatchObject({ category, code }));
  it('keeps the Outlook class names', () => {
    expect(safeSyncError(new OutlookGraphError('outlook-mail-unavailable', 503, null)).name).toBe('OutlookGraphError');
    expect(safeSyncError(new OutlookTokenExpiredError()).name).toBe('OutlookTokenExpiredError');
    expect(safeSyncError(new MicrosoftAuthError('AADSTS90094')).name).toBe('MicrosoftAuthError');
  });
  // plan-contract.md "Error codes": every one is safe to log as itself.
  it.each([
    'outlook-mail-account-mismatch',
    'outlook-mail-token-expired',
    'outlook-mail-credential-rejected',
    'outlook-mail-rate-limited',
    'outlook-mail-unavailable',
    'outlook-mail-request-refused',
    'outlook-mail-invalid-response',
    'outlook-mail-body-fallback',
    'outlook-mail-repeated-page',
    'outlook-mail-delta-expired',
    'outlook-mail-missing-received-time',
    'outlook-mail-recovery-exhausted',
    'stale-outlook-mail-request',
    'outlook-mail-import-already-running',
    'outlook-mail-not-configured',
    'microsoft-sign-in-in-progress',
    'microsoft-consent-required',
  ])('allowlists %s', (code) => expect(safeSyncError(new Error(code)).code).toBe(code));
  it('logs a code and an origin, never a message', () => {
    const line = describeSyncError(new MicrosoftAuthError('AADSTS90094'));
    expect(line).not.toContain('AADSTS');
    expect(line).toMatch(/^source-check-failed \(MicrosoftAuthError at /);
  });
});

describe('compose error codes (add-gmail-compose)', () => {
  const SECRET = 'ana@private.example Lunch on Friday /Users/ana/secret.pdf';
  const cases: [string, Error, string][] = [
    ['a missing draft', new GmailNotFoundError(`drafts get ${SECRET}`, { error: { message: SECRET } }), 'draft-gone'],
    ['a bare 404', new GmailApiError(404, { error: { message: SECRET } }, SECRET), 'draft-gone'],
    ['a 403', new GmailApiError(403, { error: { message: SECRET } }, SECRET), 'compose-not-allowed'],
    ['a 429', new GmailApiError(429, { error: { message: SECRET } }, SECRET), 'rate-limited'],
    ['retries given up', new GmailRateLimitError(SECRET, SECRET), 'rate-limited'],
    ['a missing helper', new GogBinaryMissingError(`/Users/ana/${SECRET}`), 'helper-unavailable'],
    ['a helper exit', new GogProcessError(SECRET, 1, SECRET), 'helper-unavailable'],
    // R16: a writer's single-spawn 401 adds no code; the service refreshes and offers Retry or Send again.
    ['a writer 401', new GmailApiError(401, { error: { message: SECRET } }, SECRET), 'helper-unavailable'],
    ['a 500', new GmailApiError(500, { error: { message: SECRET } }, SECRET), 'helper-unavailable'],
    ['a revoked grant', new GmailAuthRevokedError(`invalid_grant ${SECRET}`), 'reconnect-needed'],
    ['a blank subject', new GmailDraftInputError('subject-required'), 'subject-required'],
    ['a blank body', new GmailDraftInputError('body-required'), 'body-required'],
    ['an uncarriable path', new GmailDraftInputError('attachments-invalid'), 'attachments-invalid'],
    ['anything else', new Error(SECRET), 'helper-unavailable'],
  ];

  it.each(cases)('maps %s to its compose code', (_label, error, code) => {
    expect(composeErrorCode(error)).toBe(code);
  });

  it.each(cases)('logs %s without its message text', (_label, error) => {
    const line = describeSyncError(error);
    for (const word of ['ana', 'private', 'Lunch', 'Friday', 'secret', 'invalid_grant'])
      expect(line).not.toContain(word);
    expect(line).toMatch(new RegExp(`\\(${error.name} at `));
  });

  it('logs a draft input refusal by its code', () => {
    expect(describeSyncError(new GmailDraftInputError('body-required'))).toMatch(
      /^body-required \(GmailDraftInputError at /,
    );
  });

  it('passes through a compose code an error already carries, and nothing else', () => {
    expect(composeErrorCode(Object.assign(new Error(SECRET), { code: 'account-removed' }))).toBe('account-removed');
    expect(composeErrorCode(Object.assign(new Error(SECRET), { code: 'gmail-paused' }))).toBe('helper-unavailable');
    expect(composeErrorCode(null)).toBe('helper-unavailable');
    expect(composeErrorCode('draft-gone')).toBe('helper-unavailable');
  });

  it.each([
    'compose-not-allowed',
    'draft-gone',
    'rate-limited',
    'helper-unavailable',
    'send-outcome-unknown',
    'reconnect-needed',
    'attachments-too-large',
    'invalid-address',
    'account-removed',
    'subject-required',
    'body-required',
    'attachments-invalid',
  ])('allowlists the compose code %s', (code) => {
    expect(safeSyncError(Object.assign(new Error('x'), { code })).code).toBe(code);
  });

  // Value: protects=the read path's logs keep their own codes now that compose codes are allowlisted: a sync 403 never
  // reads as a compose refusal; fails_when=describeSyncError maps GmailApiError through composeErrorCode; why_new=final
  // fix wave F1; seam=describeSyncError
  it('a Gmail 403 on the read path keeps its read-path code, never a compose code', () => {
    const line = describeSyncError(new GmailApiError(403, { error: { message: SECRET } }, SECRET));
    expect(line).toMatch(/^source-check-failed \(GmailApiError at /);
    for (const code of ['compose-not-allowed', 'draft-gone', 'rate-limited', 'helper-unavailable'])
      expect(line.startsWith(code)).toBe(false);
  });

  it('keeps a Drive rate limit under its own code', () => {
    expect(safeSyncError({ name: 'GoogleDriveError', code: 'rate-limited' }).code).toBe('google-drive-rate-limited');
  });
});

describe('Gmail worker failures keep actionable safe codes', () => {
  it('retains helper availability without leaking its path', () => {
    const safe = safeSyncError(new GogBinaryMissingError('/private-token/helper'));
    expect(safe).toMatchObject({
      code: 'gmail-helper-missing',
      message: 'gmail-helper-missing',
      category: 'unavailable',
    });
    expect(JSON.stringify(safe)).not.toContain('private-token');
  });
  it('retains rate limiting without leaking the provider response', () => {
    const safe = safeSyncError(new GmailRateLimitError('getProfile', 'Bearer private-token provider response'));
    expect(safe).toMatchObject({ code: 'gmail-rate-limited', message: 'gmail-rate-limited', category: 'rate-limited' });
    expect(JSON.stringify(safe)).not.toContain('private-token');
  });
});

it('retains validated Gmail facts through sanitization and excludes hostile fields', () => {
  const raw = Object.assign(new Error('PRIVATE_BODY_SENTINEL'), {
    name: 'GmailTransientError',
    gmailDiagnostic: {
      status: 503,
      exitCode: 8,
      operation: 'getProfile',
      reason: 'server-error',
      attempts: 2,
      retryAfterMs: 60000,
      body: 'TOKEN_SENTINEL',
      account: 'me@example.test',
      url: 'https://private.test',
    },
  });
  const safe = safeSyncError(raw);
  expect(safe).toMatchObject({
    code: 'gmail-unavailable',
    category: 'transient',
    gmailDiagnostic: { status: 503, operation: 'getProfile', attempts: 2, retryAfterMs: 60000 },
  });
  expect(JSON.stringify(safe)).not.toMatch(/PRIVATE_BODY_SENTINEL|TOKEN_SENTINEL|me@example|private.test/);
  const again = safeSyncError(Object.assign(new Error(safe.message), structuredClone(safe)));
  expect(again).toEqual(safe);
});

it('drops malformed or identifier-bearing Gmail diagnostic operations', () => {
  const bad = Object.assign(new Error('private'), {
    name: 'GmailRateLimitError',
    gmailDiagnostic: {
      status: 429,
      exitCode: 7,
      operation: 'getProfile me@example.test',
      reason: 'rate-limit',
      attempts: 1,
      retryAfterMs: 0,
    },
  });
  expect(safeSyncError(bad)).not.toHaveProperty('gmailDiagnostic');
});
