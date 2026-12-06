import { accountStatusFacts, statusAccounts } from '../../../db/source/sourceStatusMetadata';
/**
 * Task 14.10 (TODOS P0, "Apple Calendar Connect: silent refusal"): every
 * Connect that does not connect says why, in words the Content e2e
 * (`e2e/apple-calendar-source-content.spec.ts`) recognises. Driven through the
 * module with the binding, the macOS prompt and the worker faked: no EventKit,
 * no real Calendar store.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-calendar-refusal-'));
});
const binding = vi.hoisted(() => ({ load: (): unknown => ({}) }));
const access = vi.hoisted(() => ({ state: 'granted' as string, status: 'fullAccess' as string }));
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US' },
  shell: { openExternal: vi.fn(async () => undefined) },
}));
vi.mock('../../../connectors/apple-calendar/native/index.js', () => ({ loadNative: () => binding.load() }));
vi.mock('../../../connectors/apple-calendar/permission.js', () => ({
  requestCalendarAccess: async () => ({ state: access.state, status: access.status }),
}));

import { rmSync } from 'node:fs';
import { open, type Db } from '../../../db/index';
import { AppleCalendarSourceError } from '../../../connectors/apple-calendar/errors';
import type { BackfillSpec } from '../../workers/backfill-protocol';
import type { SourceContext } from '../context';
import { RunSlots } from '../runSlots';
import { isCalendarRefusalReason } from './status';
import { createAppleCalendarSource, type CalendarDiscovery } from './module';

const ACCOUNT = { sourceIdentifier: 'SRC-1', title: 'Fixture account', calendars: 1 };
let db: Db;
beforeEach(() => {
  db = open(':memory:');
  // Load the host SQLite binary first; only the mocked Apple permission flow sees macOS.
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  access.state = 'granted';
  access.status = 'fullAccess';
  binding.load = () => ({});
});
afterEach(() => {
  vi.unstubAllGlobals();
  db.close();
});
afterAll(() => rmSync(userData, { recursive: true, force: true }));

function connectWith(
  list: () => Promise<CalendarDiscovery>,
  walk: (spec: BackfillSpec) => Promise<unknown> = async () => ({}),
) {
  const ctx = {
    db,
    runs: new RunSlots(),
    connectorStatus: new Map(),
    setStatus: (id: string, status: string, error?: string) => (error ? { id, status, error } : { id, status }),
    backfill: vi.fn(walk),
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
  } as unknown as SourceContext;
  const module = createAppleCalendarSource(ctx, { listAccounts: list }).module;
  return module.connect({}).then((value) => {
    const facts = Object.fromEntries(statusAccounts(db).map((a) => [a.id, accountStatusFacts(db, a)]));
    expect(module.statusExtras?.(facts)).toEqual(module.statusExtras?.());
    return value;
  });
}
const found = async (): Promise<CalendarDiscovery> => ({ status: 'fullAccess', accounts: [ACCOUNT] });

function expectReason(state: { status: string; error?: string }, status: 'error' | 'permission-denied'): void {
  expect(state.status).toBe(status);
  expect(state.error ?? '').not.toBe('');
  expect(isCalendarRefusalReason(state.error), state.error).toBe(true);
}

describe('isCalendarRefusalReason', () => {
  it('knows no empty, missing or foreign text', () => {
    for (const text of [undefined, '', 'Calendar', 'Calendar import failed (not-a-code)', 'connected'])
      expect(isCalendarRefusalReason(text), String(text)).toBe(false);
  });
});

describe('Apple Calendar Connect never refuses silently', () => {
  it('the binding does not load', async () => {
    binding.load = () => {
      throw new Error('module not found');
    };
    // First in the file: the module caches a binding once one loads.
    expectReason(await connectWith(found), 'error');
  });

  for (const status of ['writeOnly', 'denied', 'restricted', 'notDetermined'])
    it(`the macOS prompt ends ${status}`, async () => {
      access.state = status === 'notDetermined' ? 'unprompted' : 'denied';
      access.status = status;
      expectReason(await connectWith(found), 'permission-denied');
    });

  it('the Mac exposes no calendar account', async () => {
    expectReason(await connectWith(async () => ({ status: 'fullAccess', accounts: [] })), 'error');
  });

  for (const [code, status] of [
    ['apple-calendar-access-denied', 'permission-denied'],
    ['apple-calendar-binding-unavailable', 'error'],
    ['apple-calendar-read-failed', 'error'],
    ['apple-calendar-empty-read', 'error'],
    ['apple-calendar-account-unavailable', 'error'],
    ['apple-calendar-something-new', 'error'],
  ] as const) {
    it(`discovery fails with ${code}`, async () => {
      expectReason(
        await connectWith(async () => {
          throw new AppleCalendarSourceError(code as never, 'detail');
        }),
        status,
      );
    });
    it(`the walk fails with ${code}`, async () => {
      expectReason(
        await connectWith(found, async () => {
          throw new AppleCalendarSourceError(code as never, 'detail');
        }),
        status,
      );
    });
  }

  it('a failure with no code at all', async () => {
    expectReason(
      await connectWith(found, async () => {
        throw new Error('');
      }),
      'error',
    );
  });
});
