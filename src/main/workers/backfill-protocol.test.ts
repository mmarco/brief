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
import type { BackfillSpec } from './backfill-protocol.js';
import type { GmailCredentials, GmailTokens } from '../../connectors/gmail/auth.js';

const NOW = Date.UTC(2026, 8, 12, 12, 0, 0); // 2026-09-12T12:00:00Z
const DAY = 86_400_000;

const CREDENTIALS: GmailCredentials = { clientId: 'cid', clientSecret: 'secret' };
const TOKENS: GmailTokens = {
  accessToken: 'at',
  refreshToken: 'rt',
  expiresAtMs: NOW + 3_600_000,
  refreshTokenExpiresAtMs: null,
  scope: 'https://www.googleapis.com/auth/gmail.readonly',
};

function gmail(over: Partial<Extract<BackfillSpec, { kind: 'gmail' }>> = {}): BackfillSpec {
  return {
    kind: 'gmail',
    credentials: CREDENTIALS,
    tokens: TOKENS,
    gogBinaryPath: '/tmp/gog',
    gogHome: '/tmp/gog-home',
    workDomains: [],
    sourceAccount: { id: 'acct', key: 'me@example.test', generation: 1 },
    ...over,
  };
}

describe('specWindowStartMs — specs that carry a user-chosen window', () => {
  it('honors the backfillDays an Apple Mail spec was configured with', () => {
    const spec: BackfillSpec = {
      kind: 'apple-mail',
      mailIndexPath: '/tmp/Envelope Index',
      backfillDays: 730,
      workDomains: [],
      sourceModel: { activate: false, controlGeneration: 1 },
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
      {
        kind: 'apple-notes',
        noteStorePath: '/tmp/NoteStore.sqlite',
        sourceModel: { activate: false, controlGeneration: 1 },
      },
    ],
    ['apple-contacts', { kind: 'apple-contacts', sourceModel: { accountId: 'acct', generation: 1, fixture: true } }],
    [
      'apple-calendar',
      { kind: 'apple-calendar', sourceAccount: { id: 'acct', key: 'calendar-account:x', label: null, generation: 1 } },
    ],
  ])('%s falls back to the shared default', (_label, spec) => {
    expect(specWindowStartMs(spec, NOW)).toBe(NOW - DEFAULT_BACKFILL_DAYS * DAY);
  });

  it('a windowed spec that simply omits backfillDays also gets the default', () => {
    const spec: BackfillSpec = {
      kind: 'apple-mail',
      mailIndexPath: '/tmp/Envelope Index',
      workDomains: [],
      sourceModel: { activate: false, controlGeneration: 1 },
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
      sourceModel: { accountId: 'acct', generation: 1, fixture: true },
    };
    const before = Date.now();
    const got = specWindowStartMs(spec);
    const after = Date.now();
    expect(got).toBeGreaterThanOrEqual(before - DEFAULT_BACKFILL_DAYS * DAY);
    expect(got).toBeLessThanOrEqual(after - DEFAULT_BACKFILL_DAYS * DAY);
  });

  it('returns a timestamp in the past, never in the future', () => {
    const specs: BackfillSpec[] = [
      { kind: 'apple-notes', noteStorePath: '/tmp/n.sqlite', sourceModel: { activate: false, controlGeneration: 1 } },
      { kind: 'apple-contacts', sourceModel: { accountId: 'acct', generation: 1, fixture: true } },
      { kind: 'apple-calendar', sourceAccount: { id: 'acct', key: 'calendar-account:x', label: null, generation: 1 } },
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
      sourceModel: { accountId: 'acct', generation: 1, fixture: true },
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
    fixture: true,
    accessToken: 'at',
    expiresAtMs: NOW + 3_600_000,
    workDomains: ['contoso.example'],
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
