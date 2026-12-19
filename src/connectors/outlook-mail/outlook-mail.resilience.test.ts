/**
 * Outlook Mail in the item resilience suite (make-source-imports-resilient 8.1, 8.2, D13). The real driver
 * (`runOutlookMailSource`), the real connector and the browser client read the fixture Outlook web app in a test
 * Chromium, and the real ingestion commits to a database in memory (`testing/owaFixtureRun.ts`).
 *
 * The fixture mailbox is the personal corpus of `owaWeb.ts`. The item faults touch the conversation `conv-build`, which
 * has 1 message (`fx-p-in-2`) in the Inbox. The container fault touches the folder Clients, which holds 1 message.
 */
import { describe, expect, it } from 'vitest';
import { useBrowserFixture } from '../../index/testing/browserResilienceHarness';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceFault,
} from '../../index/testing/sourceItemResilience';
import type { OwaWebFixture } from './browser/__fixtures__/owaWeb';
import {
  liveRecords,
  OWA_FIXTURE_EMAIL,
  OWA_FIXTURE_HELD,
  owaFixtureSetup,
  setAsideRows,
} from './testing/owaFixtureRun';

/** The conversation that the item faults touch, and its 1 message. */
const FAULTY_CONVERSATION = 'conv-build';
const FAULTY_MESSAGE = 'fx-p-in-2';
/** The folder that the container fault touches. It holds 1 message. */
const FAULTY_FOLDER = 'fx-p-clients';

const browser = useBrowserFixture();

/** The fault of the fixture for each fault of the suite. `bad-page` serves every conversation list in another form. */
function applyFault(fixture: OwaWebFixture, fault: ResilienceFault): void {
  if (fault === 'bad-item') fixture.changeMessageForm(FAULTY_MESSAGE);
  else if (fault === 'dead-item' || fault === 'item-returns')
    fixture.refuseConversation(FAULTY_CONVERSATION, Number.POSITIVE_INFINITY);
  else if (fault === 'dead-container') fixture.refuseFolder(FAULTY_FOLDER, Number.POSITIVE_INFINITY);
  else fixture.setMalformed('conversations');
}

sourceItemResilienceSuite({
  source: 'outlook-mail',
  containers: true,
  optional: {
    // Outlook refuses the conversation for ever: the due read of the thread by id sets it aside again.
    'item-still-fails': {
      setup: (clock) =>
        owaFixtureSetup(browser, clock, (f) => f.refuseConversation(FAULTY_CONVERSATION, Number.POSITIVE_INFINITY)),
    },
    'held-refresh-fails': {
      async setup(clock) {
        const s = await owaFixtureSetup(browser, clock);
        return {
          ...s,
          // A new message in the held conversation makes the next catch-up read the conversation again, and Outlook
          // refuses it for ever.
          refreshFails: () => {
            s.fixture.add(OWA_FIXTURE_EMAIL, {
              id: 'fx-p-in-2-reply',
              folder: 'inbox',
              subject: 'Re: build',
              conversationId: FAULTY_CONVERSATION,
              receivedMs: clock.now() + 3_600_000,
            });
            s.fixture.refuseConversation(FAULTY_CONVERSATION, Number.POSITIVE_INFINITY);
            return FAULTY_MESSAGE;
          },
          expected: { ...s.expected, stored: OWA_FIXTURE_HELD },
        };
      },
    },
  },
  async setup(fault, clock) {
    const s = await owaFixtureSetup(browser, clock, (fixture) => applyFault(fixture, fault));
    // A message of another form is set aside as 1 message. A changed page stores nothing.
    if (fault === 'bad-item') return { ...s, expected: { ...s.expected, kind: 'message' } };
    if (fault === 'bad-page') return { ...s, expected: { ...s.expected, stored: 0 } };
    return s;
  },
});

describe('Outlook Mail item faults (make-source-imports-resilient 8.2)', () => {
  const clock: ResilienceClock = { now: () => Date.UTC(2026, 0, 1) };

  it('stores every held message of the window when nothing fails', async () => {
    const s = await owaFixtureSetup(browser, clock);
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(liveRecords(s)).toBe(OWA_FIXTURE_HELD);
      expect(setAsideRows(s)).toEqual([]);
    } finally {
      s.close?.();
    }
  });

  it.each([
    [
      'a conversation that Outlook refuses twice',
      (f: OwaWebFixture) => f.refuseConversation(FAULTY_CONVERSATION, 2),
      { kind: 'thread', key: FAULTY_CONVERSATION, code: 'outlook-mail-conversation-unavailable' },
    ],
    [
      'a message of another form',
      (f: OwaWebFixture) => f.changeMessageForm(FAULTY_MESSAGE),
      { kind: 'message', key: FAULTY_MESSAGE, code: 'outlook-mail-message-unreadable' },
    ],
    [
      'a folder whose list Outlook refuses',
      (f: OwaWebFixture) => f.refuseFolder(FAULTY_FOLDER, Number.POSITIVE_INFINITY),
      { kind: 'folder', key: FAULTY_FOLDER, code: 'outlook-mail-folder-unavailable' },
    ],
  ] as const)('sets aside 1 item for %s, commits the page and stores the others', async (_name, fault, item) => {
    const s = await owaFixtureSetup(browser, clock, fault);
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([item]);
      expect(liveRecords(s)).toBe(OWA_FIXTURE_HELD - 1);
    } finally {
      s.close?.();
    }
  });

  it('reads a conversation that Outlook refused once again alone, and sets nothing aside', async () => {
    const s = await owaFixtureSetup(browser, clock, (f) => f.refuseConversation(FAULTY_CONVERSATION, 1));
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([]);
      expect(liveRecords(s)).toBe(OWA_FIXTURE_HELD);
    } finally {
      s.close?.();
    }
  });

  it('ends the run as an Outlook outage after 5 refused conversations in a row, and sets none aside', async () => {
    const s = await owaFixtureSetup(browser, clock, (f) => {
      for (let n = 0; n < 6; n++) {
        f.add(OWA_FIXTURE_EMAIL, {
          id: `fx-dead-${n}`,
          folder: 'inbox',
          subject: `Dead ${n}`,
          conversationId: `conv-dead-${n}`,
          receivedMs: clock.now() - (n + 1) * 60_000,
        });
        f.refuseConversation(`conv-dead-${n}`, Number.POSITIVE_INFINITY);
      }
    });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'outlook-mail-unavailable' });
      expect(setAsideRows(s)).toEqual([]);
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most messages of a run have another form, and sets none aside', async () => {
    // 5 of the 7 messages of the Inbox page have another form. The folders before the Inbox have none.
    const s = await owaFixtureSetup(browser, clock, (f) => {
      for (let n = 0; n < 4; n++) {
        f.add(OWA_FIXTURE_EMAIL, {
          id: `fx-changed-${n}`,
          folder: 'inbox',
          subject: `Changed ${n}`,
          receivedMs: clock.now() - (n + 1) * 60_000,
        });
        f.changeMessageForm(`fx-changed-${n}`);
      }
      f.changeMessageForm(FAULTY_MESSAGE);
    });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(setAsideRows(s)).toEqual([]);
      // Nothing of the Inbox page is stored: only the 3 messages of Archive, Clients and Drafts.
      expect(liveRecords(s)).toBe(3);
    } finally {
      s.close?.();
    }
  });
});
