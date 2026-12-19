/**
 * `specWindowStartMs` — the ONE definition of how far back an ingest reaches.
 *
 * It is a four-line function and that is exactly why it needs locking down:
 * both arms of `backfillConnector` (the utilityProcess and the in-process
 * fallback) call it, `BackfillClient.run` falls back to it when a caller omits
 * `windowStartMs`, and `upsertBatch`'s `withinWindow` uses whatever it returns
 * as the authoritative cutoff. Get it wrong by a factor and a user who chose
 * "24 months" in Settings silently gets three, or the index throws away mail
 * the connector already paid to fetch — with no error anywhere, which is how
 * the leak this guard replaced went unnoticed across four connectors (measured:
 * 2,711 of 5,838 iMessage rows out of window).
 *
 * `now` is injected on every assertion here. The 2026-05-10 lesson from
 * `briefs/worker.test.ts` applies: a test that pins a date but lets the code
 * read the wall clock passes until the fixture ages out.
 */

import { describe, expect, it } from 'vitest';
import { specWindowStartMs } from './backfill-protocol.js';
import { specPhase } from '../sourceDispatch.js';
import { DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow.js';
import type { BackfillSpec, BrowserSessionSpec, MainLeaseMessage, WorkerLeaseMessage } from './backfill-protocol.js';
import { parseMainLeaseMessage, parseWorkerLeaseMessage } from './backfill-protocol.js';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins.js';

const NOW = Date.UTC(2026, 8, 12, 12, 0, 0); // 2026-09-12T12:00:00Z
const DAY = 86_400_000;
/** The Apple Account's page in the one Brief-owned Chrome: Apple Mail and Apple Notes run on it. */
const APPLE_BROWSER = {
  endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
  account: { provider: 'apple', accountKey: 'me@icloud.example' },
  origins: PROVIDER_ORIGINS.apple,
} as const;

function gmail(over: Partial<Extract<BackfillSpec, { kind: 'gmail' }>> = {}): BackfillSpec {
  return {
    kind: 'gmail',
    workDomains: [],
    sourceAccount: { id: 'acct', key: 'me@example.test', generation: 1 },
    browser: {
      endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
      account: { provider: 'google', accountKey: 'me@example.test' },
      origins: PROVIDER_ORIGINS.google,
    },
    ...over,
  };
}

describe('specWindowStartMs — specs that carry a user-chosen window', () => {
  it('honors the backfillDays an Apple Mail spec was configured with', () => {
    const spec: BackfillSpec = {
      kind: 'apple-mail',
      backfillDays: 730,
      workDomains: [],
      sourceModel: { activate: false, controlGeneration: 1 },
      browser: APPLE_BROWSER,
    };
    expect(specWindowStartMs(spec, NOW)).toBe(NOW - 730 * DAY);
  });

  it('honors an iMessage spec configured to the narrowest window Settings offers', () => {
    const spec: BackfillSpec = {
      kind: 'imessage',
      sourceAccount: { id: 'acct', key: 'fixture:imsg-stub', generation: 1 },
      binaryPath: '/tmp/imsg',
      chatDbPath: '/tmp/chat.db',
      attachmentsRoot: '/tmp/Attachments',
      backfillDays: 90,
    };
    expect(specWindowStartMs(spec, NOW)).toBe(NOW - 90 * DAY);
  });

  it('honors a Gmail spec configured to a wide window', () => {
    expect(specWindowStartMs(gmail({ backfillDays: 730 }), NOW)).toBe(NOW - 730 * DAY);
  });
});

describe('specWindowStartMs — specs with no user-facing window', () => {
  it.each<[string, BackfillSpec]>([
    [
      'apple-notes',
      { kind: 'apple-notes', sourceModel: { activate: false, controlGeneration: 1 }, browser: APPLE_BROWSER },
    ],
    [
      'apple-contacts',
      { kind: 'apple-contacts', sourceModel: { accountId: 'acct', generation: 1 }, browser: APPLE_BROWSER },
    ],
    [
      'apple-calendar',
      {
        kind: 'apple-calendar',
        sourceAccount: { id: 'acct', key: 'me@icloud.example', label: null, generation: 1 },
        browser: APPLE_BROWSER,
      },
    ],
  ])('%s falls back to the shared default', (_label, spec) => {
    expect(specWindowStartMs(spec, NOW)).toBe(NOW - DEFAULT_BACKFILL_DAYS * DAY);
  });

  it('a windowed spec that simply omits backfillDays also gets the default', () => {
    const spec: BackfillSpec = {
      kind: 'apple-mail',
      workDomains: [],
      sourceModel: { activate: false, controlGeneration: 1 },
      browser: APPLE_BROWSER,
    };
    expect(specWindowStartMs(spec, NOW)).toBe(NOW - DEFAULT_BACKFILL_DAYS * DAY);
  });
});

describe('specWindowStartMs — defensive arithmetic', () => {
  it('a zero-day window is honored, not treated as "unset"', () => {
    // `0` is falsy. A `spec.backfillDays || DEFAULT` spelling would silently
    // widen this to a year; the `typeof === 'number'` check is what stops it.
    const spec: BackfillSpec = {
      kind: 'imessage',
      sourceAccount: { id: 'acct', key: 'fixture:imsg-stub', generation: 1 },
      binaryPath: '/tmp/imsg',
      chatDbPath: '/tmp/chat.db',
      attachmentsRoot: '/tmp/Attachments',
      backfillDays: 0,
    };
    expect(specWindowStartMs(spec, NOW)).toBe(NOW);
  });

  it('defaults `now` to the wall clock, within a second of Date.now()', () => {
    const spec: BackfillSpec = {
      kind: 'apple-contacts',
      sourceModel: { accountId: 'acct', generation: 1 },
      browser: APPLE_BROWSER,
    };
    const before = Date.now();
    const got = specWindowStartMs(spec);
    const after = Date.now();
    expect(got).toBeGreaterThanOrEqual(before - DEFAULT_BACKFILL_DAYS * DAY);
    expect(got).toBeLessThanOrEqual(after - DEFAULT_BACKFILL_DAYS * DAY);
  });

  it('returns a timestamp in the past, never in the future', () => {
    const specs: BackfillSpec[] = [
      { kind: 'apple-notes', sourceModel: { activate: false, controlGeneration: 1 }, browser: APPLE_BROWSER },
      { kind: 'apple-contacts', sourceModel: { accountId: 'acct', generation: 1 }, browser: APPLE_BROWSER },
      {
        kind: 'apple-calendar',
        sourceAccount: { id: 'acct', key: 'me@icloud.example', label: null, generation: 1 },
        browser: APPLE_BROWSER,
      },
      {
        kind: 'imessage',
        sourceAccount: { id: 'acct', key: 'fixture:imsg-stub', generation: 1 },
        binaryPath: '/tmp/imsg',
        chatDbPath: '/tmp/chat.db',
        attachmentsRoot: '/tmp/Attachments',
        backfillDays: 365,
      },
      gmail({ backfillDays: 180 }),
    ];
    for (const spec of specs) {
      expect(specWindowStartMs(spec, NOW)).toBeLessThanOrEqual(NOW);
    }
  });

  it('the default is a year, not a month — the unit is days, not something else', () => {
    // Guards the `* 86_400_000` literal. A units slip here (hours, seconds)
    // would not throw; it would quietly shrink every connector's reach.
    const spec: BackfillSpec = {
      kind: 'apple-contacts',
      sourceModel: { accountId: 'acct', generation: 1 },
      browser: APPLE_BROWSER,
    };
    const spanDays = (NOW - specWindowStartMs(spec, NOW)) / DAY;
    expect(spanDays).toBe(DEFAULT_BACKFILL_DAYS);
    expect(spanDays).toBeGreaterThanOrEqual(365);
  });
});

describe('the outlook-mail spec (add-microsoft-outlook-mail)', () => {
  const outlook = (step?: 'metadata' | 'files'): BackfillSpec => ({
    kind: 'outlook-mail',
    sourceAccount: { id: 'acct', key: 'tenant:me@outlook.com', generation: 2 },
    address: 'me@outlook.com',
    workDomains: ['contoso.example'],
    browser: {
      endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
      account: { provider: 'microsoft', accountKey: 'tenant:me@outlook.com' },
      origins: { signIn: 'http://signin.microsoft.localhost:9', app: {}, siteDataDomains: [] },
    },
    backfillDays: 90,
    ...(step ? { step } : {}),
    ...(step === 'files' ? { maxFileJobs: 1 } : {}),
  });
  it('round-trips through structured clone, as it crosses to the worker', () => {
    for (const spec of [outlook(), outlook('metadata'), outlook('files')]) expect(structuredClone(spec)).toEqual(spec);
  });
  it('a files step is a file batch; any other is a metadata walk', () => {
    expect(specPhase(outlook('files'))).toBe('files');
    expect(specPhase(outlook('metadata'))).toBe('metadata');
    expect(specPhase(outlook())).toBe('metadata');
  });
});

describe('the browser page-lease messages (add-browser-session-sources D1)', () => {
  const account = { provider: 'google' as const, accountKey: 'me@example.test' };
  const workerMessages: WorkerLeaseMessage[] = [
    { type: 'browser-lease-request', requestId: 'r1', account, feature: 'gmail.sync' },
    { type: 'browser-lease-request', requestId: 'r2', account, feature: 'gmail.sync', purpose: 'check' },
    { type: 'browser-lease-release', requestId: 'r1' },
  ];
  const mainMessages: MainLeaseMessage[] = [
    { type: 'browser-lease-grant', requestId: 'r1', targetId: 'T1', endpoint: 'ws://127.0.0.1:9/devtools/browser/x' },
    { type: 'browser-lease-denied', requestId: 'r1', reason: 'not-usable' },
    { type: 'browser-lease-denied', requestId: 'r1', reason: 'aborted' },
  ];

  it('round-trips each worker message through structured clone', () => {
    for (const msg of workerMessages) expect(parseWorkerLeaseMessage(structuredClone(msg))).toEqual(msg);
  });

  it('rejects invalid purposes and cross-provider feature keys', () => {
    expect(
      parseWorkerLeaseMessage({ type: 'browser-lease-request', requestId: 'r1', account, purpose: 'write' }),
    ).toBeNull();
    for (const feature of [undefined, 'teams.history', 'google', 'verify', 'gmail.send']) {
      expect(parseWorkerLeaseMessage({ type: 'browser-lease-request', requestId: 'bad', account, feature })).toBeNull();
    }
  });

  it('round-trips each main message through structured clone', () => {
    for (const msg of mainMessages) expect(parseMainLeaseMessage(structuredClone(msg))).toEqual(msg);
  });

  it('refuses a malformed lease message', () => {
    for (const raw of [
      null,
      'browser-lease-request',
      { type: 'browser-lease-request', requestId: 'r1' },
      { type: 'browser-lease-request', requestId: 'r1', account: { provider: 'icq', accountKey: 'x' } },
      { type: 'browser-lease-release' },
      { type: 'gmail-read-hold', accountKey: 'a', untilMs: 0 },
    ])
      expect(parseWorkerLeaseMessage(raw)).toBeNull();
    for (const raw of [
      { type: 'browser-lease-grant', requestId: 'r1', targetId: 'T1' },
      { type: 'browser-lease-denied', requestId: 'r1', reason: 'other' },
    ])
      expect(parseMainLeaseMessage(raw)).toBeNull();
  });

  it('carries a browser session spec through structured clone', () => {
    const spec: BrowserSessionSpec = {
      endpoint: 'ws://127.0.0.1:9/devtools/browser/x',
      account,
      origins: { signIn: 'https://accounts.example', app: { mail: 'https://mail.example' }, siteDataDomains: ['x'] },
    };
    expect(structuredClone(spec)).toEqual(spec);
  });
});
