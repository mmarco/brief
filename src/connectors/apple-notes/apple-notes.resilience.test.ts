/**
 * Apple Notes in the item resilience suite (make-source-imports-resilient 14.2, D13). The real driver
 * (`runAppleNotesSource`), the real connector and the browser client read the fixture iCloud Notes app in a test
 * Chromium, and the real ingestion commits to a database in memory.
 *
 * The account has 5 notes in 1 zone. The item faults touch the second note. Notes are read from 1 zone, so the source
 * has no container.
 */
import { describe, expect, it } from 'vitest';
import { open } from '../../db';
import { appleNotesControlGeneration, bindAppleNotesStore, selectIcloudNotesAccount } from '../../db/apple/appleNotes';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import { systemClock } from '../../shared/node/browser-session/clock';
import { createPacer } from '../../shared/node/browser-session/pacing';
import { createIcloudSessionFixture } from '../../shared/node/browser-session/testing/icloudFixture';
import {
  browserAccountStopped,
  connectBrowserAccount,
  resilienceRun,
  useBrowserFixture,
} from '../../index/testing/browserResilienceHarness';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceFault,
  type ResilienceSetup,
} from '../../index/testing/sourceItemResilience';
import { icloudNotesBinding, runAppleNotesSource } from '../../main/appleNotesSourceDriver';
import { createIcloudNotesBrowserClient, ICLOUD_NOTES_CALLS } from './browser/client';
import { ICLOUD_NOTES_STREAM } from './browser/connector';
import { createNotesWebFixture, type NoteFault, type NotesWebFixture } from './browser/__fixtures__/notesWeb';

const ME = 'ada@icloud.example';
/** The note that the item faults touch. */
const FAULTY = 'note-2';
/** Every note of the account. */
const HELD = 5;

const browser = useBrowserFixture();

/** 5 notes, 3 of them in the folder Projects. */
function zone(fixture: NotesWebFixture): void {
  fixture.folder('folder-1', 'Projects');
  for (let i = 1; i <= HELD; i++)
    fixture.note({
      key: `note-${i}`,
      title: `Note ${i}`,
      text: `Body ${i}`,
      ...(i <= 3 ? { folder: 'folder-1' } : {}),
    });
}

/**
 * 1 Apple Notes account on the fixture pages. `prepare` gives the fixture its faults. Each run of the setup is 1 run
 * of the driver at the clock's time.
 */
async function appleNotesSetup(
  clock: ResilienceClock,
  prepare: (fixture: NotesWebFixture) => void = () => {},
): Promise<ResilienceSetup & { fixture: NotesWebFixture }> {
  const fixture = createNotesWebFixture();
  zone(fixture);
  prepare(fixture);
  const session = createIcloudSessionFixture({ account: () => ME });
  browser.serve(async (request) => (await session.route(request)) ?? fixture.route(request));
  const page = await browser.newPage();
  const db = open(':memory:');
  const store = bindAppleNotesStore(db, icloudNotesBinding(ME), true);
  const [account] = selectIcloudNotesAccount(db, store, ME, true);
  const signal = new AbortController().signal;
  const browserAccount = { db, source: 'apple-notes' as const, accountId: account!.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    fixture,
    db,
    accountId: account!.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(
        () =>
          runAppleNotesSource(db, {
            client: createIcloudNotesBrowserClient(page, {
              origins: browser.origins('apple'),
              pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
              signal,
              account: ME,
            }),
            activate: false,
            controlGeneration: appleNotesControlGeneration(db),
            signal,
            now: clock.now,
          }),
        browserAccount,
      ),
    heal: () => fixture.heal(),
    // A held note changes, so the zone gives it again, and its record has another form.
    refreshFails: () => {
      fixture.note({ key: FAULTY, title: 'Note 2', text: 'Body 2 changed', folder: 'folder-1' });
      fixture.setNoteFault(FAULTY, 'field-type');
      return FAULTY;
    },
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    // The item faults lose 1 of 5 notes.
    expected: { stored: HELD - 1, kind: 'note' },
  };
}

/** The fixture fault of each item fault of the suite. */
const FAULTS: Record<Exclude<ResilienceFault, 'bad-page' | 'dead-container'>, NoteFault> = {
  'bad-item': 'field-type',
  'dead-item': 'asset-500',
  'item-returns': 'server-error-code',
};

sourceItemResilienceSuite({
  source: 'apple-notes',
  containers: { none: 'notes are read from 1 zone' },
  optional: {
    // The note's record answers with a per-record error for ever: its due record lookup sets it aside again.
    'item-still-fails': {
      setup: (clock) => appleNotesSetup(clock, (f) => f.setNoteFault(FAULTY, 'server-error-code')),
    },
    'held-refresh-fails': {
      setup: async (clock) => {
        const s = await appleNotesSetup(clock);
        return { ...s, expected: { ...s.expected, stored: HELD } };
      },
    },
  },
  async setup(fault, clock) {
    if (fault === 'bad-page') {
      // The zone answer has another form: nothing is stored.
      const s = await appleNotesSetup(clock, (f) => f.breakZone());
      return { ...s, expected: { ...s.expected, stored: 0 } };
    }
    if (fault === 'dead-container') throw new Error('Apple Notes has no container');
    return appleNotesSetup(clock, (f) => f.setNoteFault(FAULTY, FAULTS[fault]));
  },
});

describe('Apple Notes item faults (make-source-imports-resilient 14.2)', () => {
  const clock: ResilienceClock = { now: () => Date.UTC(2026, 0, 1) };
  const rows = (s: ResilienceSetup) =>
    s.db
      .prepare('SELECT kind,item_key key,reason_code code FROM source_set_aside_items WHERE account_id=? ORDER BY 2')
      .all(s.accountId) as Array<{ kind: string; key: string; code: string }>;
  const stored = (s: ResilienceSetup): number =>
    s.db
      .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
      .pluck()
      .get(s.accountId) as number;
  const token = (s: ResilienceSetup): unknown =>
    (sourceCheckpoint(s.db, s.accountId, ICLOUD_NOTES_STREAM) as { syncToken?: unknown } | null)?.syncToken;
  /** Adds `n` notes, each with the fault. */
  const more = (f: NotesWebFixture, n: number, fault: NoteFault): void => {
    for (let i = 0; i < n; i++) {
      f.note({ key: `more-${i + 1}`, title: `More ${i + 1}`, text: 'more' });
      f.setNoteFault(`more-${i + 1}`, fault);
    }
  };

  it.each([
    ['a record with a per-record server error', 'server-error-code', 'apple-notes-note-unreadable'],
    ['a note with no content field', 'no-content', 'apple-notes-note-unreadable'],
    ['a title field that is not encrypted bytes', 'field-type', 'apple-notes-note-unreadable'],
    ['a body asset that answers 403', 'asset-403', 'apple-notes-note-unreadable'],
    ['a body asset that answers 404', 'asset-404', 'apple-notes-note-unreadable'],
    ['a body asset that answers 410', 'asset-410', 'apple-notes-note-unreadable'],
    ['a body asset that answers 500 for ever', 'asset-500', 'apple-notes-note-unavailable'],
  ] as const)('sets aside 1 note for %s, stores the others and moves the sync token', async (_name, fault, code) => {
    const s = await appleNotesSetup(clock, (f) => f.setNoteFault(FAULTY, fault));
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(rows(s)).toEqual([{ kind: 'note', key: FAULTY, code }]);
      expect(stored(s)).toBe(HELD - 1);
      // The page committed with the token after it: the next run does not read the note's change again.
      expect(token(s)).toBe('tok-6');
      expect(
        s.db.prepare('SELECT phase FROM apple_notes_cutover_state WHERE account_id=?').pluck().get(s.accountId),
      ).toBe('complete');
    } finally {
      s.close?.();
    }
  });

  it('reads a due note again by record lookup, and stores it once iCloud gives it', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const s = await appleNotesSetup(later, (f) => f.setNoteFault(FAULTY, 'asset-404'));
    try {
      await s.run();
      // Due, but still refused: it stays in the list.
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      const before = s.fixture.calls().length;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(s.fixture.calls().slice(before)).toContain(ICLOUD_NOTES_CALLS[1]);
      expect(rows(s).map((r) => r.code)).toEqual(['apple-notes-note-unreadable']);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      s.heal?.();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(rows(s)).toEqual([]);
      expect(stored(s)).toBe(HELD);
    } finally {
      s.close?.();
    }
  });

  it('takes a due note that iCloud no longer has off the list, and deletes nothing', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const s = await appleNotesSetup(later, (f) => f.setNoteFault('note-5', 'no-content'));
    try {
      await s.run();
      expect(rows(s).map((r) => r.key)).toEqual(['note-5']);
      // The lookup answers NOT_FOUND for a key that the fixture does not hold.
      s.db.prepare("UPDATE source_set_aside_items SET item_key='note-gone' WHERE account_id=?").run(s.accountId);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(rows(s)).toEqual([]);
      expect(stored(s)).toBe(HELD - 1);
    } finally {
      s.close?.();
    }
  });

  it('ends the run as an iCloud outage after 5 dead note bodies in a row, and sets none aside', async () => {
    const s = await appleNotesSetup(clock, (f) => more(f, 5, 'asset-500'));
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'icloud-unavailable' });
      expect(rows(s)).toEqual([]);
      expect(stored(s)).toBe(0);
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most notes of a run have another form, and sets none aside', async () => {
    // 4 of the 9 notes of the page have another form.
    const s = await appleNotesSetup(clock, (f) => more(f, 4, 'field-type'));
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(rows(s)).toEqual([]);
      expect(stored(s)).toBe(0);
    } finally {
      s.close?.();
    }
  });
});
