/**
 * The retry of set-aside Outlook items (make-source-imports-resilient 8.3, D6). At the start of a run, before new
 * work, the connector reads up to 20 due items again: a thread and a message by id, a folder by its first page. A pass
 * stores the item and takes it off the list. A "not found" takes it off the list and puts a message id in the
 * checkpoint's verification list (D137); the retry itself deletes nothing.
 *
 * The real driver, the real connector and the browser client read the fixture Outlook web app in a test Chromium.
 */
import { describe, expect, it } from 'vitest';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import { useBrowserFixture } from '../../index/testing/browserResilienceHarness';
import type { ResilienceClock } from '../../index/testing/sourceItemResilience';
import type { JsonValue, SourceEnvelope } from '../../source/contract';
import { SourceItemError, type SetAsideItem } from '../../source/itemErrors';
import { OwaMailSourceConnector, type OwaMailPorts } from './owa-source-connector';
import type { OutlookMailSourceClient, OwaConversationPage, OwaConversationRead } from './source-client';
import { AppPageUnavailableError } from '../../shared/node/browser-session/webApp';
import type { GraphMessage } from './types';
import {
  liveRecords,
  OWA_FIXTURE_EMAIL,
  OWA_FIXTURE_HELD,
  owaFixtureSetup,
  setAsideRows,
} from './testing/owaFixtureRun';

const browser = useBrowserFixture();

const FAKE_NOW = Date.UTC(2026, 0, 1);
const INBOX = 'f-inbox';

/** 1 message of the Inbox, received 1 day before `FAKE_NOW`. */
const graphMessage = (id: string, over: Partial<GraphMessage> = {}): GraphMessage => ({
  id,
  changeKey: 'ck',
  conversationId: `conv-${id}`,
  internetMessageId: `<${id}@contoso.com>`,
  parentFolderId: INBOX,
  subject: 'Plan',
  bodyPreview: 'Short',
  body: { contentType: 'text', content: 'The full body.' },
  receivedDateTime: new Date(FAKE_NOW - 86_400_000).toISOString(),
  sentDateTime: null,
  isRead: true,
  isDraft: false,
  flag: { flagStatus: 'notFlagged' },
  categories: [],
  webLink: null,
  from: { emailAddress: { name: 'Ana', address: 'ana@contoso.com' } },
  sender: null,
  toRecipients: [{ emailAddress: { name: 'Me', address: 'me@contoso.com' } }],
  ccRecipients: [],
  bccRecipients: [],
  replyTo: [],
  internetMessageHeaders: [],
  hasAttachments: false,
  ...over,
});

/** A conversation entry of the Inbox list, with activity 1 day before `FAKE_NOW`. */
const conversation = (id: string) => ({ id, lastDeliveryMs: FAKE_NOW - 86_400_000 });

/**
 * The real connector on a fake client with 1 held folder (the Inbox). `pages` are the Inbox's conversation pages: the
 * cursor of a next page is its index. Each conversation holds 1 message `m-<conversation id>` by default.
 */
function fakeOwa(o: {
  pages: Array<OwaConversationPage | Error>;
  items?: (ids: readonly string[]) => OwaConversationRead[];
  message?: (id: string) => Promise<GraphMessage | null>;
  messageFolders?: (ids: readonly string[]) => Promise<Map<string, string | null>>;
  due?: Array<SetAsideItem & { tries: number }>;
  retainedInFolder?: OwaMailPorts['retainedInFolder'];
}) {
  let state: { checkpoint: JsonValue; sequence: number } = { checkpoint: null, sequence: -1 };
  const envelopes: Array<Extract<SourceEnvelope, { type: 'batch' }>> = [];
  const client: OutlookMailSourceClient = {
    me: async () => ({ id: 'me', userPrincipalName: 'me@contoso.com', mail: 'me@contoso.com', proxyAddresses: [] }),
    wellKnownFolderIds: async () => ({ inbox: INBOX }),
    folders: async () => [{ id: INBOX, parentFolderId: null, displayName: 'Inbox' }],
    message: o.message ?? (async (id) => graphMessage(id)),
    messageFolder: async () => INBOX,
    attachments: async () => [],
    downloadAttachment: async () => 0,
    conversationPage: async (_folder, cursor) => {
      const page = o.pages[cursor === null ? 0 : Number(cursor)]!;
      if (page instanceof Error) throw page;
      return page;
    },
    conversationItems: async (ids) =>
      o.items
        ? o.items(ids)
        : ids.map((id) => ({
            id,
            items: [{ message: graphMessage(`m-${id}`, { conversationId: id }), attachments: [] }],
            bad: [],
          })),
    messageFolders: o.messageFolders ?? (async (ids) => new Map(ids.map((id) => [id, INBOX]))),
    findByInternetMessageId: async () => [],
  };
  const ports: OwaMailPorts = {
    progress: () => state,
    retained: () => new Set(),
    retainedPage: () => [],
    applyTree: (folders) => folders.map((f) => ({ id: f.id, role: f.role, name: f.name, held: true, deltaLink: null })),
    retainedInFolder: o.retainedInFolder ?? (() => []),
    heldIdentities: () => [],
    dueSetAside: () => o.due ?? [],
  };
  const run = async (): Promise<void> => {
    const connector = new OwaMailSourceConnector({
      client,
      accountId: 'acct',
      address: 'me@contoso.com',
      generation: 1,
      operationId: 'op',
      ports,
      workDomains: [],
      now: () => FAKE_NOW,
    });
    await connector.initialize();
    for await (const envelope of connector.backfill()) {
      const batch = envelope as Extract<SourceEnvelope, { type: 'batch' }>;
      envelopes.push(batch);
      state = { checkpoint: structuredClone(batch.checkpoint), sequence: batch.sequence };
    }
  };
  const setAside = (): SetAsideItem[] => envelopes.flatMap((e) => e.setAside ?? []);
  return { run, envelopes, setAside, client, ports };
}

describe('Outlook Mail messages that the mapper refuses (review M6)', () => {
  const fallback = 'x'.repeat(255);
  const items = (odd: Partial<GraphMessage>) => (ids: readonly string[]) =>
    ids.map((id) => ({
      id,
      items: [
        { message: graphMessage(`m-${id}`, { conversationId: id, ...(id === 'c1' ? odd : {}) }), attachments: [] },
      ],
      bad: [],
    }));

  it('stops a body read on a lost browser request without blaming a message', async () => {
    const failure = new AppPageUnavailableError('App request expired');
    const h = fakeOwa({
      pages: [{ conversations: [conversation('c1')], next: null }],
      items: items({ bodyEvidence: 'truncated' }),
      message: async () => {
        throw failure;
      },
    });
    await expect(h.run()).rejects.toBe(failure);
    expect(h.setAside()).toEqual([]);
  });

  it('sets aside only the requested conversation when its repeated detail answer names another id', async () => {
    const h = fakeOwa({
      pages: [{ conversations: [conversation('c1'), conversation('c2')], next: null }],
      items: (ids) => items({})(ids).map((answer) => (answer.id === 'c1' ? { ...answer, id: 'wrong' } : answer)),
    });
    await h.run();
    expect(h.setAside()).toEqual([{ kind: 'thread', key: 'c1', code: 'outlook-mail-conversation-unreadable' }]);
    expect(h.envelopes.at(-1)?.terminal).toBe(true);
    expect(
      h.envelopes.flatMap((batch) => batch.mutations).map((m) => m.type === 'upsert' && m.payload.nativeKey),
    ).toEqual(['m-c2']);
  });

  it('sets aside 1 message whose body is only the preview, and commits the page', async () => {
    const h = fakeOwa({
      pages: [{ conversations: [conversation('c1'), conversation('c2')], next: null }],
      items: items({ bodyPreview: fallback, body: { contentType: 'text', content: fallback } }),
    });
    await h.run();
    expect(h.envelopes.at(-1)?.terminal).toBe(true);
    expect(h.setAside()).toEqual([
      { kind: 'message', key: 'm-c1', containerKey: 'c1', code: 'outlook-mail-body-fallback' },
    ]);
    const stored = h.envelopes.flatMap((e) => e.mutations).map((m) => (m.type === 'upsert' ? m.payload.nativeKey : ''));
    expect(stored).toEqual(['m-c2']);
  });

  it('sets aside a due message whose body is still only the preview, and goes on', async () => {
    const h = fakeOwa({
      pages: [{ conversations: [], next: null }],
      due: [{ kind: 'message', key: 'm-old', code: 'outlook-mail-body-fallback', tries: 1 }],
      message: async (id) =>
        graphMessage(id, { bodyPreview: fallback, body: { contentType: 'text', content: fallback } }),
    });
    await h.run();
    expect(h.envelopes.at(-1)?.terminal).toBe(true);
    expect(h.setAside()).toEqual([{ kind: 'message', key: 'm-old', code: 'outlook-mail-body-fallback' }]);
    expect(h.envelopes.flatMap((e) => e.restored ?? [])).toEqual([]);
  });
});

describe('Outlook Mail due folders (review S8)', () => {
  const dueFolder = [{ kind: 'folder' as const, key: INBOX, code: 'outlook-mail-folder-unavailable', tries: 1 }];

  it('keeps a due folder in the list when a later page of its walk fails in the same run', async () => {
    const h = fakeOwa({
      due: dueFolder,
      pages: [
        { conversations: [conversation('c1')], next: '1' },
        new SourceItemError('outlook-mail-folder-unavailable', 'folder', INBOX),
      ],
    });
    await h.run();
    expect(h.envelopes.flatMap((e) => e.restored ?? [])).toEqual([]);
    expect(h.setAside()).toEqual([{ kind: 'folder', key: INBOX, code: 'outlook-mail-folder-unavailable' }]);
    expect(h.envelopes.at(-1)?.terminal).toBe(true);
  });

  it('takes a due folder off the list once its walk of the run ends with no failure', async () => {
    const h = fakeOwa({
      due: dueFolder,
      pages: [
        { conversations: [conversation('c1')], next: '1' },
        { conversations: [conversation('c2')], next: null },
      ],
    });
    await h.run();
    expect(h.envelopes.flatMap((e) => e.restored ?? [])).toEqual([{ kind: 'folder', key: INBOX }]);
    expect(h.setAside()).toEqual([]);
  });
});

// Review S7: the reads of the verify phase count in the run's tally, so a changed GetItem form stops the account.
describe('Outlook Mail verify reads (review S7)', () => {
  const held = Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, nativeKey: `h${i}` }));
  const verifying = (message: (id: string) => Promise<GraphMessage | null>) =>
    fakeOwa({
      pages: [{ conversations: [], next: null }],
      retainedInFolder: (_folder, _lower, after) => (after === '' ? held : []),
      message,
    });

  it('stops the account when most verify reads of a run have another form', async () => {
    const h = verifying(async (id) => {
      throw new SourceItemError('outlook-mail-message-unreadable', 'message', id);
    });
    await expect(h.run()).rejects.toMatchObject({ name: 'BrowserNeedsUpdateError' });
  });

  it('keeps going when 1 verify read of 6 fails, and reads it again later', async () => {
    const h = verifying(async (id) => {
      if (id === 'h0') throw new SourceItemError('outlook-mail-message-unreadable', 'message', id);
      return graphMessage(id);
    });
    await h.run();
    expect(h.envelopes.at(-1)?.terminal).toBe(true);
    expect((h.envelopes.at(-1)?.checkpoint as { verifyLater?: string[] }).verifyLater).toEqual(['h0']);
  });
});

// Review S5: a conversation entry with no id gets the same key at every run for the same place of its folder's list.
it('gives a conversation entry with no id the same key at every run', async () => {
  const h = fakeOwa({ pages: [{ conversations: [conversation('c1')], next: null, bad: [null] }] });
  await h.run();
  await h.run();
  const keys = h.setAside().map((i) => i.key);
  expect(keys).toEqual(['page:outlook-mail:f-inbox:0:0', 'page:outlook-mail:f-inbox:0:0']);
});

describe('Outlook Mail tally (review M1)', () => {
  it('keeps the account going when 4 of 50 conversation entries of a page have another form', async () => {
    const ids = Array.from({ length: 46 }, (_, i) => `c${i}`);
    const h = fakeOwa({ pages: [{ conversations: ids.map(conversation), next: null, bad: ['b1', 'b2', 'b3', 'b4'] }] });
    await h.run();
    expect(h.envelopes.at(-1)?.terminal).toBe(true);
    expect(h.setAside().map((i) => [i.kind, i.key])).toEqual([
      ['thread', 'b1'],
      ['thread', 'b2'],
      ['thread', 'b3'],
      ['thread', 'b4'],
    ]);
  });

  it('still stops the account when most conversation entries of a page have another form', async () => {
    const h = fakeOwa({ pages: [{ conversations: [conversation('c1')], next: null, bad: ['b1', 'b2', 'b3', 'b4'] }] });
    await expect(h.run()).rejects.toMatchObject({ name: 'BrowserNeedsUpdateError' });
  });
});

describe('Outlook Mail retry of set-aside items (make-source-imports-resilient 8.3)', () => {
  let time = Date.UTC(2026, 0, 1);
  const clock: ResilienceClock = { now: () => time };
  /** Moves the clock past the longest wait, so that every set-aside item is due. */
  const later = (): void => {
    time += SET_ASIDE_MAX_WAIT_MS + 1;
  };

  it('reads a refused conversation again by its id, and stores it once Outlook gives it', async () => {
    const s = await owaFixtureSetup(browser, clock, (f) => f.refuseConversation('conv-build', Infinity));
    try {
      await s.run();
      expect(setAsideRows(s)).toEqual([
        { kind: 'thread', key: 'conv-build', code: 'outlook-mail-conversation-unavailable' },
      ]);
      // Due, and still refused: it stays in the list.
      later();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s).map((r) => r.key)).toEqual(['conv-build']);
      later();
      s.heal?.();
      const before = s.fixture.actionsOf(OWA_FIXTURE_EMAIL).length;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([]);
      expect(liveRecords(s)).toBe(OWA_FIXTURE_HELD);
      // The retry asked for the conversation by its id.
      expect(s.fixture.actionsOf(OWA_FIXTURE_EMAIL).slice(before)).toContain('GetConversationItems');
    } finally {
      s.close?.();
    }
  });

  it('reads a message of another form again by its id, and stores it once it has its form again', async () => {
    const s = await owaFixtureSetup(browser, clock, (f) => f.changeMessageForm('fx-p-in-2'));
    try {
      await s.run();
      later();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([{ kind: 'message', key: 'fx-p-in-2', code: 'outlook-mail-message-unreadable' }]);
      later();
      s.heal?.();
      const before = s.fixture.actionsOf(OWA_FIXTURE_EMAIL).length;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([]);
      expect(liveRecords(s)).toBe(OWA_FIXTURE_HELD);
      // The catch-up walk does not read the quiet conversation again: the message came from its read by id.
      expect(s.fixture.actionsOf(OWA_FIXTURE_EMAIL).slice(before)).toContain('GetItem');
    } finally {
      s.close?.();
    }
  });

  it('reads a set-aside folder again by its first page, and takes it off the list once Outlook lists it', async () => {
    const s = await owaFixtureSetup(browser, clock, (f) => f.refuseFolder('fx-p-clients', Infinity));
    try {
      await s.run();
      expect(setAsideRows(s).map((r) => [r.kind, r.key])).toEqual([['folder', 'fx-p-clients']]);
      later();
      s.heal?.();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([]);
      expect(liveRecords(s)).toBe(OWA_FIXTURE_HELD);
    } finally {
      s.close?.();
    }
  });

  it('takes a message that Outlook no longer has off the list, puts it in the verification list and deletes nothing', async () => {
    const envelopes: SourceEnvelope[] = [];
    const s = await owaFixtureSetup(browser, clock, (f) => f.changeMessageForm('fx-p-in-2'), {
      beforeAccept: async (envelope) => void envelopes.push(envelope),
    });
    try {
      await s.run();
      s.fixture.destroy(OWA_FIXTURE_EMAIL, 'fx-p-in-2');
      later();
      envelopes.length = 0;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([]);
      const retry = envelopes.find((e) => e.type === 'batch' && e.restored?.length);
      expect(retry?.type === 'batch' && retry.restored).toEqual([{ kind: 'message', key: 'fx-p-in-2' }]);
      expect(retry?.type === 'batch' && retry.mutations).toEqual([]);
      expect((retry?.checkpoint as { verifyPending?: string[] } | null)?.verifyPending).toContain('fx-p-in-2');
      expect(liveRecords(s)).toBe(OWA_FIXTURE_HELD - 1);
    } finally {
      s.close?.();
    }
  });

  it('takes a conversation that no longer exists off the list', async () => {
    const s = await owaFixtureSetup(browser, clock, (f) => f.refuseConversation('conv-build', Infinity));
    try {
      await s.run();
      s.fixture.destroy(OWA_FIXTURE_EMAIL, 'fx-p-in-2');
      later();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([]);
      expect(liveRecords(s)).toBe(OWA_FIXTURE_HELD - 1);
    } finally {
      s.close?.();
    }
  });
});

// Value: protects=full item retry; fails_when=truncated conversation dropped; why_new=missing body; seam=read port
it('asks once for an authoritative full body before committing an incomplete conversation', async () => {
  let reads = 0;
  const h = fakeOwa({
    pages: [{ conversations: [conversation('c')], next: null }],
    items: () => [
      { id: 'c', items: [{ message: graphMessage('m', { bodyEvidence: 'truncated' }), attachments: [] }], bad: [] },
    ],
    message: async (id) => {
      reads++;
      return graphMessage(id, { bodyEvidence: 'full' });
    },
  });
  await h.run();
  expect(reads).toBe(1);
  expect(h.envelopes.flatMap((b) => b.mutations)).toContainEqual(
    expect.objectContaining({ type: 'upsert', payload: expect.objectContaining({ body: 'The full body.' }) }),
  );
});

// Value: protects=identity fence; fails_when=missing keys match; why_new=full read; seam=OWA response
it.each([null, 'different'])('refuses a full response without a matching known revision (%s)', async (changeKey) => {
  const h = fakeOwa({
    pages: [{ conversations: [conversation('c')], next: null }],
    items: () => [
      {
        id: 'c',
        items: [
          {
            message: graphMessage('m', { bodyEvidence: 'missing', changeKey: changeKey === null ? null : 'ck' }),
            attachments: [],
          },
        ],
        bad: [],
      },
    ],
    message: async (id) => graphMessage(id, { bodyEvidence: 'full', changeKey }),
  });
  await h.run();
  expect(h.envelopes.flatMap((b) => b.mutations).filter((m) => m.type === 'upsert')).toHaveLength(0);
});
