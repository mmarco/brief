import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReadName, ReadArgs, ReaderPort } from '../workers/reader-protocol';
import { open, type Db } from '../../db';
import { createContentIpc, type ContentIpcDeps } from './content';
import { registered, withForwards } from './testing/registered';
import { inProcessReader } from './testing/reader';
import { IpcArgumentError } from './registry';
import type { RequestName } from '../../shared/web/ipc/contract';
import { seedRecord } from '../../db/rag/testing';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import type { SlackAttachment, WhatsappAttachment } from '../../source/contract';
import type { OutlookMailAttachment } from '../../source/payloads/outlook-mail';
import { catalogEntry, party, slackHarness, slackMessage, slackTs } from '../../db/testing/slack';
import { setConversationAttention } from '../../db/inbox/attentionConversationRules';
import { setDefaultLevels } from '../../db/contacts/contactGroups';

let db: Db;
let revealed: string[];
let retries: string[];
beforeEach(() => {
  db = open(':memory:');
  revealed = [];
  retries = [];
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

it('reads both Content detail snapshots through the readonly port around file verification', async () => {
  const record = seedRecord(db, 'gmail', 'readonly-detail');
  const reads: string[] = [];
  const port = inProcessReader(() => db);
  const handlers = createContentIpc({
    db: () => db,
    reader: () => ({
      read: async (name, ...args) => {
        reads.push(name);
        return port.read(name, ...args);
      },
    }),
    filesRoot: () => '/tmp/brief-test',
    reveal: () => {},
    summary: (s) => s,
    retry: {
      appleMail: () => {},
      gmail: () => {},
      imessage: () => {},
      whatsapp: () => {},
      slack: () => {},
      outlookMail: () => {},
    },
  });
  const detail = await handlers.inspectContent({} as never, record.id);
  expect(detail?.id).toBe(record.id);
  expect(reads).toEqual(['inspectContent', 'inspectContent']);
});
const invoke = (overrides: Partial<ContentIpcDeps> = {}) =>
  registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => inProcessReader(() => db),
      filesRoot: (source) => `/tmp/brief-test/${source}`,
      reveal: (path) => revealed.push(path),
      summary: (s) => ({ ...s, label: `${s.label}!` }),
      retry: {
        appleMail: () => retries.push('apple-mail'),
        gmail: (id) => retries.push(`gmail:${id}`),
        imessage: () => retries.push('imessage'),
        whatsapp: (id) => retries.push(`whatsapp:${id}`),
        slack: (id) => retries.push(`slack:${id}`),
        outlookMail: (id) => retries.push(`outlook-mail:${id}`),
      },
      ...overrides,
    }),
  );
it('passes the authorized summary model to a waiting-page read and drops stale wording when the model changes in flight', async () => {
  let model = 'model-a';
  const read = vi.fn(async () => {
    model = 'model-b';
    return { rows: [], cachedSummaries: [{ id: 'r', version: 'v', summary: 'Saved wording' }] };
  });
  const call = invoke({ summaryModelKey: () => model, reader: () => ({ read }) as unknown as ReaderPort });
  const request = { mode: 'prioritized', bucket: 'attention', limit: 25 };
  const page = await call('listInboxConversations', request);
  expect(read).toHaveBeenCalledWith('listInboxConversations', request, 'model-a');
  expect(page).not.toHaveProperty('cachedSummaries');
  await call('listInboxConversations', { limit: 25 });
  expect(read).toHaveBeenLastCalledWith('listInboxConversations', { limit: 25 });
});

it('Prioritized opens promoted held Slack through its reader while Standard keeps it outside', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(1_700_000_200_000);
  setDefaultLevels(db, { unknown: 'usual' }, 1);
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([slackMessage({ conversation: 'C1', ts: slackTs(1700000000), from: party('U1') })]);
  const r = h.record('message:C1:1700000000.000100');
  const { setMessageAttention } = await import('../../db/inbox/inboxAttention');
  setMessageAttention(db, 'broadcasts', 'slack', 'always');
  db.prepare(
    `INSERT INTO slack_chat_mentions SELECT m.record_id,m.account_id,m.conversation_id,m.ts,r.revision,r.input_hash,1,1,1 FROM slack_messages m JOIN source_records r ON r.id=m.record_id WHERE m.record_id=?`,
  ).run(r.id);
  // Keep the promoted channel in Needs your attention under the current Always rules.
  setConversationAttention(
    db,
    { source: 'slack', accountId: h.account, identity: { kind: 'native', id: 'C1' } },
    'always',
    Date.now(),
  );
  const call = invoke();
  await expect(call('inspectInboxContent', r.id)).resolves.toMatchObject({ state: 'outside', contentAvailable: true });
  await expect(call('inspectInboxContent', r.id, 'prioritized')).resolves.toMatchObject({
    state: 'available',
    detail: { id: r.id },
  });
  await expect(call('inboxAttentionCounts')).resolves.toMatchObject([{ count: 1, muted: 0 }]);
  expect(retries).toEqual([]);
});
// Value: protects=Prioritized counts and pages finish while sources change (refactoring-roadmap-2026-10 D4): a check that commits while a read is queued or running no longer rejects it; the result carries the generation of the snapshot it was read from; fails_when=main compares the scope before and after again, or the generation is read outside the read's snapshot; seam=IPC response over the in-process reader
it('returns each Inbox list and count read with the older generation when a source check commits during it', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(1_700_000_200_000);
  setDefaultLevels(db, { unknown: 'usual' }, 1);
  const first = seedRecord(db, 'gmail', 'first', { accountKey: 'first@example.test' });
  const h = slackHarness([catalogEntry('D1', 'im')], db);
  h.send([slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(1700000000), from: party('U1') })]);
  setConversationAttention(
    db,
    { source: 'slack', accountId: h.account, identity: { kind: 'native', id: 'D1' } },
    'always',
    Date.now(),
  );
  let ts = 1700000100;
  // A scheduled Slack check commits a page, and the account's generation moves, after the reader read and before main answers.
  const check = () => {
    h.send([slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(ts++), from: party('U1') })]);
  };
  const reader = inProcessReader(() => db);
  const call = registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => ({
        read: async (name, ...args) => {
          const value = await reader.read(name, ...args);
          check();
          return value;
        },
      }),
      filesRoot: () => '/tmp/brief-test',
      reveal: () => {},
      summary: (s) => s,
      retry: {
        appleMail: () => {},
        gmail: () => {},
        imessage: () => {},
        whatsapp: () => {},
        slack: () => {},
        outlookMail: () => {},
      },
    }),
  );
  const fresh = registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => reader,
      filesRoot: () => '/tmp/brief-test',
      reveal: () => {},
      summary: (s) => s,
      retry: {
        appleMail: () => {},
        gmail: () => {},
        imessage: () => {},
        whatsapp: () => {},
        slack: () => {},
        outlookMail: () => {},
      },
    }),
  );
  const generations = async (name: RequestName, ...args: unknown[]): Promise<[string, string]> => {
    const read = await call<Promise<{ generation?: string } | Array<{ generation: string }>>>(name, ...args);
    const after = await fresh<Promise<{ generation?: string } | Array<{ generation: string }>>>(name, ...args);
    const of = (value: { generation?: string } | Array<{ generation: string }>) =>
      Array.isArray(value) ? value[0]!.generation : value.generation!;
    return [of(read), of(after)];
  };
  for (const [name, args] of [
    ['inboxAttentionCounts', []],
    ['listInboxFeed', [{ limit: 50, mode: 'prioritized' }]],
    [
      'listInboxSource',
      [{ source: 'gmail', accountId: first.account_id, limit: 50, mode: 'prioritized', bucket: 'muted' }],
    ],
    ['listInboxConversations', [{ mode: 'prioritized', bucket: 'attention', limit: 50 }]],
    // Standard pages too: unfenced like every other paged list, with the visible accounts' committed generations.
    ['listInboxFeed', [{ limit: 50 }]],
    ['listInboxSource', [{ source: 'slack', accountId: h.account, limit: 50 }]],
    ['listInboxConversations', [{ limit: 50 }]],
  ] as const) {
    const [read, after] = await generations(name, ...args);
    expect(read, name).toMatch(/^[a-f0-9]{64}$/);
    expect(after, name).not.toBe(read);
  }
  // The Slack rows a check added meanwhile are counted by the next read, not refused in this one.
  const counts = await call<Promise<Array<{ source: string; count: number }>>>('inboxAttentionCounts', {
    source: 'slack',
  });
  expect(counts[0]!.count).toBeGreaterThan(0);
  // A page of an account the check did not touch keeps its generation.
  const gmail = { source: 'gmail', accountId: first.account_id, limit: 50 };
  expect((await call<Promise<{ generation: string }>>('listInboxSource', gmail)).generation).toBe(
    (await fresh<Promise<{ generation: string }>>('listInboxSource', gmail)).generation,
  );
});
it('answers a late Prioritized page after an account begins deletion; the change event refreshes it', async () => {
  const r = seedRecord(db, 'gmail', 'held');
  let release: (value: unknown) => void = () => {};
  const call = registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => ({
        read: ((name: ReadName, ...args: ReadArgs<ReadName>) =>
          name === 'listInboxFeed'
            ? new Promise((resolve) => {
                release = resolve as never;
              })
            : inProcessReader(() => db).read(name, ...args)) as ReaderPort['read'],
      }),
      filesRoot: () => '/tmp/brief-test',
      reveal: () => {},
      summary: (s) => s,
      retry: {
        appleMail: () => {},
        gmail: () => {},
        imessage: () => {},
        whatsapp: () => {},
        slack: () => {},
        outlookMail: () => {},
      },
    }),
  );
  const pending = call('listInboxFeed', { limit: 50, mode: 'prioritized' });
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(r.account_id);
  release({ rows: [{ id: r.id }], nextCursor: null, generation: 'g1' });
  await expect(pending).resolves.toEqual({ rows: [{ id: r.id }], nextCursor: null, generation: 'g1' });
  // Opening it afterwards still checks the account's phase on main.
  await expect(call('inspectInboxContent', r.id, 'prioritized')).resolves.toEqual({ state: 'missing' });
});

it('refuses a path or a source name in a file request: nothing revealed, retried or read', async () => {
  const call = invoke();
  for (const id of ['/etc/passwd', '../../source-files/gmail/a/b', 'gmail', 'imessage:abc'])
    expect(() => call('attachmentAction', id, 'reveal'), id).toThrow(IpcArgumentError);
  expect(() => call('attachmentAction', 'a'.repeat(64), 'delete')).toThrow(IpcArgumentError);
  await expect(call('attachmentAction', 'a'.repeat(64), 'retry')).rejects.toThrow('Attachment was removed');
  expect(revealed).toEqual([]);
  expect(retries).toEqual([]);
});

it('lists every source through the summary hook, read by the reader', async () => {
  const reads: string[] = [];
  const call = registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => inProcessReader(() => db, reads as never),
      filesRoot: (source) => `/tmp/brief-test/${source}`,
      reveal: () => undefined,
      summary: (s) => ({ ...s, label: `${s.label}!` }),
      retry: {
        appleMail: () => undefined,
        gmail: () => undefined,
        imessage: () => undefined,
        whatsapp: () => undefined,
        slack: () => undefined,
        outlookMail: () => undefined,
      },
    }),
  );
  const summaries = await call<Promise<Array<{ source: string; label: string }>>>('inspectionSummaries');
  expect(reads).toEqual(['inspectionSummaries']);
  expect(summaries.map((s) => s.source)).toEqual(
    expect.arrayContaining(['gmail', 'apple-mail', 'imessage', 'apple-notes', 'apple-calendar', 'google-calendar']),
  );
  expect(summaries.every((s) => s.label.endsWith('!'))).toBe(true);
});

it('refuses a list request for an unknown source or an oversize page', async () => {
  const call = invoke();
  expect(() => call('listInspectedContent', { source: 'outlook', limit: 10 })).toThrow(IpcArgumentError);
  expect(() => call('listInspectedContent', { source: 'gmail', limit: 5000 })).toThrow(IpcArgumentError);
  await expect(call('listInspectedContent', { source: 'gmail', limit: 10 })).resolves.toMatchObject({
    rows: [],
    nextCursor: null,
  });
  expect(() => call('listInboxSource', { source: 'apple-notes', limit: 10 })).toThrow(IpcArgumentError);
  expect(() => call('listInboxSource', { source: 'gmail', accountId: '', limit: 10 })).toThrow(IpcArgumentError);
  expect(() => call('listInboxSource', { source: 'gmail', limit: 5000 })).toThrow(IpcArgumentError);
  await expect(call('listInboxSource', { source: 'gmail', limit: 10, cursor: 'invalid' })).rejects.toThrow();
  await expect(call('listInboxSource', { source: 'gmail', limit: 10 })).resolves.toMatchObject({
    rows: [],
    nextCursor: null,
  });
  await expect(call('inboxAccountCounts')).resolves.toEqual([]);
});

// Value: protects=the Unread filter crosses IPC as a validated boolean and is read by the reader worker, never main; fails_when=the zod shapes drop `unread` (strict objects refuse it) or a handler reads in main; why_new=the filter is new; seam=IPC registry + in-process reader
it('reads the Inbox Unread filter and its counts through the reader, refusing a filter that is not a boolean', async () => {
  const { account_id: accountId } = seedRecord(db, 'gmail', 'fresh', {
    edit: (p) => {
      if (p.source === 'gmail') p.labels = ['INBOX', 'UNREAD'];
    },
  });
  seedRecord(db, 'gmail', 'seen');
  const reads: string[] = [];
  const call = registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => inProcessReader(() => db, reads as never),
      filesRoot: (source) => `/tmp/brief-test/${source}`,
      reveal: () => undefined,
      summary: (s) => s,
      retry: {
        appleMail: () => undefined,
        gmail: () => undefined,
        imessage: () => undefined,
        whatsapp: () => undefined,
        slack: () => undefined,
        outlookMail: () => undefined,
      },
    }),
  );
  for (const bad of ['yes', 1, null]) {
    expect(() => call('listInboxSource', { source: 'gmail', limit: 10, unread: bad })).toThrow(IpcArgumentError);
    expect(() => call('listInboxFeed', { limit: 10, unread: bad })).toThrow(IpcArgumentError);
    expect(() => call('inboxAccountCounts', { unread: bad })).toThrow(IpcArgumentError);
  }
  expect(() => call('inboxAccountCounts', { unread: true, read: false })).toThrow(IpcArgumentError);
  await expect(call('listInboxSource', { source: 'gmail', accountId, limit: 10, unread: true })).resolves.toMatchObject(
    { rows: [{ id: 'gmail:fresh', unread: true }] },
  );
  await expect(call('listInboxFeed', { limit: 10, unread: true })).resolves.toMatchObject({
    rows: [{ id: 'gmail:fresh' }],
    nextCursor: null,
  });
  await expect(call('inboxAccountCounts', { unread: true })).resolves.toMatchObject([{ source: 'gmail', count: 1 }]);
  await expect(call('inboxAccountCounts')).resolves.toMatchObject([{ source: 'gmail', count: 2 }]);
  expect(reads).toEqual(['listInboxSource', 'listInboxFeed', 'inboxAccountCounts', 'inboxAccountCounts']);
});

it('refuses coverage and list reads before the database opens, without asking the reader', async () => {
  const reader = vi.fn(() => inProcessReader(() => db));
  const call = registered(
    withForwards(createContentIpc, {
      db: () => null,
      reader,
      filesRoot: (source) => `/tmp/brief-test/${source}`,
      reveal: () => undefined,
      summary: (s) => s,
      retry: {
        appleMail: () => undefined,
        gmail: () => undefined,
        imessage: () => undefined,
        whatsapp: () => undefined,
        slack: () => undefined,
        outlookMail: () => undefined,
      },
    }),
  );
  expect(() => call('listInspectedContent', { source: 'gmail', limit: 10 })).toThrow('DB not open');
  await expect(call('inspectionSummaries')).rejects.toThrow('DB not open');
  expect(reader).not.toHaveBeenCalled();
});
it('guards Inbox detail before and after inspection while Content remains readable', async () => {
  const eligible = seedRecord(db, 'gmail', 'eligible');
  const sent = seedRecord(db, 'gmail', 'sent', {
    edit: (p) => {
      if (p.source === 'gmail') p.labels = ['SENT'];
    },
  });
  const call = invoke();
  await expect(call('inspectInboxContent', eligible.id)).resolves.toMatchObject({
    state: 'available',
    detail: { id: eligible.id },
  });
  await expect(call('inspectInboxContent', sent.id)).resolves.toEqual({ state: 'outside', contentAvailable: true });
  await expect(call('inspectContent', sent.id)).resolves.toMatchObject({ id: sent.id });
  await expect(call('inspectInboxContent', 'missing')).resolves.toEqual({ state: 'missing' });
  const moving = registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => inProcessReader(() => db),
      filesRoot: (source) => `/tmp/brief-test/${source}`,
      reveal: () => undefined,
      summary: (s) => s,
      detail: (detail) => {
        db.prepare('DELETE FROM gmail_message_labels WHERE record_id=? AND label=?').run(eligible.id, 'INBOX');
        return detail;
      },
      retry: {
        appleMail: () => undefined,
        gmail: () => undefined,
        imessage: () => undefined,
        whatsapp: () => undefined,
        slack: () => undefined,
        outlookMail: () => undefined,
      },
    }),
  );
  await expect(moving('inspectInboxContent', eligible.id)).resolves.toEqual({
    state: 'outside',
    contentAvailable: true,
  });
});

it('WhatsApp media: Retry starts the account downloads, never for media over the helper limit', async () => {
  const call = invoke();
  const media = (size: number, unavailableAt: number | null): WhatsappAttachment => ({
    key: 'media',
    mediaType: 'image',
    mimeType: 'image/jpeg',
    filename: null,
    size,
    caption: null,
    downloadable: true,
    unavailableAt,
  });
  const expired = seedRecord(db, 'whatsapp', 'expired', {
    edit: (p) => {
      if (p.source === 'whatsapp') p.attachments = [media(10, 5)];
    },
  });
  seedRecord(db, 'whatsapp', 'huge', {
    edit: (p) => {
      if (p.source === 'whatsapp') p.attachments = [media(200 * 1024 * 1024, null)];
    },
  });
  setSourceEnabled(db, expired.account_id, true);
  const id = (key: string) =>
    (
      db
        .prepare(
          `SELECT a.id FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id=?`,
        )
        .get(key) as { id: string }
    ).id;
  await call('attachmentAction', id('expired'), 'retry');
  expect(retries).toEqual([`whatsapp:${expired.account_id}`]);
  await expect(call('attachmentAction', id('huge'), 'retry')).rejects.toThrow(/larger than WhatsApp allows/);
  await expect(call('attachmentAction', id('expired'), 'reveal')).rejects.toThrow(/Local file missing/);
  expect(revealed).toEqual([]);
});

it('WhatsApp Download queues the selected media and starts the transfer', async () => {
  const call = invoke();
  const photo: WhatsappAttachment = {
    key: 'media',
    mediaType: 'image',
    mimeType: 'image/jpeg',
    filename: null,
    size: 10,
    caption: null,
    downloadable: true,
    unavailableAt: null,
  };
  const record = seedRecord(db, 'whatsapp', 'old', {
    edit: (p) => {
      if (p.source === 'whatsapp') p.attachments = [photo];
    },
  });
  setSourceEnabled(db, record.account_id, true);
  const id = (
    db
      .prepare(
        "SELECT a.id FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id='old'",
      )
      .get() as { id: string }
  ).id;
  db.prepare("UPDATE whatsapp_attachment_downloads SET state='on-demand' WHERE attachment_id=?").run(id);
  await call('attachmentAction', id, 'fetch');
  expect(
    db
      .prepare(
        'SELECT state,requested_at IS NOT NULL requested FROM whatsapp_attachment_downloads WHERE attachment_id=?',
      )
      .get(id),
  ).toEqual({ state: 'pending', requested: 1 });
  expect(retries).toEqual([`whatsapp:${record.account_id}`]);
  // Nothing more to queue: no second start.
  db.prepare("UPDATE whatsapp_attachment_downloads SET state='downloaded' WHERE attachment_id=?").run(id);
  await call('attachmentAction', id, 'fetch');
  expect(retries).toHaveLength(1);
  await expect(call('attachmentAction', 'b'.repeat(64), 'fetch')).rejects.toThrow(/Attachment was removed/);
});
// Value: protects=D120 over IPC: choosing Download queues the Slack file and starts that workspace's downloads; a link is never retried; fails_when=the Slack branch is dropped (fetch hits the WhatsApp refusal), a fetch starts no download, or Retry queues a link; why_new=content.test.ts covered WhatsApp only; seam=none
it('Slack Download queues the selected workspace file and refuses a linked file', async () => {
  const call = invoke();
  const t = slackHarness([catalogEntry('C1', 'channel')], db);
  const file = (key: string, downloadable: boolean): SlackAttachment => ({
    key,
    name: `${key}.png`,
    title: null,
    mimeType: 'image/png',
    size: 10,
    mode: downloadable ? 'hosted' : 'external',
    downloadable,
    externalUrl: downloadable ? null : 'https://docs.google.com/document/d/abc/edit',
  });
  t.send([
    slackMessage({
      conversation: 'C1',
      ts: slackTs(1_700_000_000),
      from: party('U1ANA', 'Anna'),
      attachments: [file('F1OLD', true), file('F2LINK', false)],
    }),
  ]);
  const id = (key: string) =>
    db.prepare('SELECT id FROM slack_attachments WHERE attachment_key=?').pluck().get(key) as string;
  const row = (key: string) =>
    db
      .prepare(
        'SELECT state, requested_at IS NOT NULL requested, last_viewed_at IS NOT NULL viewed FROM slack_attachment_downloads WHERE attachment_id=?',
      )
      .get(id(key));
  db.prepare("UPDATE slack_attachment_downloads SET state='on-demand' WHERE attachment_id=?").run(id('F1OLD'));
  await call('attachmentAction', id('F1OLD'), 'fetch');
  expect(row('F1OLD')).toEqual({ state: 'pending', requested: 1, viewed: 1 });
  expect(retries).toEqual([`slack:${t.account}`]);
  // A link has no bytes: opening it queues nothing and starts nothing; Retry is refused.
  await call('attachmentAction', id('F2LINK'), 'fetch');
  expect(row('F2LINK')).toMatchObject({ state: 'unavailable', requested: 0 });
  await expect(call('attachmentAction', id('F2LINK'), 'retry')).rejects.toThrow(/Slack has no file to download/);
  expect(row('F2LINK')).toMatchObject({ state: 'unavailable', requested: 0 });
  expect(retries).toHaveLength(1);
  await expect(call('attachmentAction', id('F1OLD'), 'reveal')).rejects.toThrow(/Local file missing/);
  expect(revealed).toEqual([]);
  // Retry of a failed copy queues it first, whatever its message's age, and starts the downloads.
  db.prepare(
    "UPDATE slack_attachment_downloads SET state='failed', error_code='download-failed', requested_at=NULL WHERE attachment_id=?",
  ).run(id('F1OLD'));
  await call('attachmentAction', id('F1OLD'), 'retry');
  expect(row('F1OLD')).toMatchObject({ state: 'pending', requested: 1 });
  expect(retries).toEqual([`slack:${t.account}`, `slack:${t.account}`]);
});
it('marks only a downloaded Slack file viewed without queueing or retrying it', async () => {
  const call = invoke();
  const t = slackHarness([catalogEntry('C1', 'channel')], db);
  t.send([
    slackMessage({
      conversation: 'C1',
      ts: slackTs(1_700_000_000),
      from: party('U1ANA', 'Anna'),
      attachments: [
        {
          key: 'F1VIEW',
          name: 'view.png',
          title: null,
          mimeType: 'image/png',
          size: 10,
          mode: 'hosted',
          downloadable: true,
          externalUrl: null,
        },
      ],
    }),
  ]);
  const id = db.prepare("SELECT id FROM slack_attachments WHERE attachment_key='F1VIEW'").pluck().get() as string;
  db.prepare(
    "UPDATE slack_attachment_downloads SET state='downloaded',relative_path='owned/view.png',digest=?,byte_count=10 WHERE attachment_id=?",
  ).run('a'.repeat(64), id);
  await call('attachmentAction', id, 'view');
  expect(
    db
      .prepare('SELECT state,requested_at,last_viewed_at FROM slack_attachment_downloads WHERE attachment_id=?')
      .get(id),
  ).toEqual({
    state: 'downloaded',
    requested_at: null,
    last_viewed_at: expect.any(Number),
  });
  expect(retries).toEqual([]);
});
it('Reveal names a verified retained copy locally and sends only its resulting path to Finder', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, basename } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const dir = mkdtempSync(join(tmpdir(), 'brief-ipc-names-'));
  try {
    const record = seedRecord(db, 'gmail', 'named', {
      edit: (p) => {
        if (p.source === 'gmail')
          p.attachments = [
            {
              partKey: '1',
              attachmentId: 'p',
              filename: 'invoice.pdf',
              mimeType: 'application/pdf',
              size: 3,
              disposition: 'attachment',
              contentId: null,
              bodyFormat: null,
              charset: null,
              inlineData: null,
            },
          ];
      },
    });
    const id = (db.prepare('SELECT id FROM gmail_attachments WHERE record_id=?').get(record.id) as { id: string }).id;
    const relative = record.account_id + '/' + id + '-legacy';
    mkdirSync(join(dir, 'gmail', record.account_id), { recursive: true });
    writeFileSync(join(dir, 'gmail', relative), 'pdf');
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=3,digest=? WHERE attachment_id=?",
    ).run(relative, createHash('sha256').update('pdf').digest('hex'), id);
    const call = registered(
      withForwards(createContentIpc, {
        db: () => db,
        reader: () => inProcessReader(() => db),
        filesRoot: (source) => join(dir, source),
        reveal: (path) => revealed.push(path),
        summary: (s) => s,
        retry: {
          appleMail: () => {},
          gmail: () => {},
          imessage: () => {},
          whatsapp: () => {},
          slack: () => {},
          outlookMail: () => {},
        },
      }),
    );
    symlinkSync(
      dir,
      join(dir, 'gmail', record.account_id, 'invoice.pdf'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await expect(call('attachmentAction', id, 'reveal')).rejects.toThrow('unsafe-file-symlink');
    expect(revealed).toEqual([]);
    rmSync(join(dir, 'gmail', record.account_id, 'invoice.pdf'));
    await call('attachmentAction', id, 'reveal');
    expect(basename(revealed[0]!)).toBe('invoice.pdf');
    expect(revealed[0]!.replaceAll('\\', '/').split('/').at(-2)).toBe(record.account_id);
    expect(retries).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it('Save a copy uses a native destination over a stored ID, returns no paths/bytes and fences deletion after the dialog', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-export-ipc-owned-')));
  try {
    const record = seedRecord(db, 'gmail', 'export', {
      edit: (p) => {
        if (p.source === 'gmail')
          p.attachments = [
            {
              partKey: '1',
              attachmentId: 'p',
              filename: 'invoice.pdf',
              mimeType: 'application/pdf',
              size: 3,
              disposition: 'attachment',
              contentId: null,
              bodyFormat: null,
              charset: null,
              inlineData: null,
            },
          ];
      },
    });
    const id = (db.prepare('SELECT id FROM gmail_attachments WHERE record_id=?').get(record.id) as { id: string }).id,
      relative = record.account_id + '/' + id + '-legacy';
    mkdirSync(join(dir, 'gmail', record.account_id), { recursive: true });
    writeFileSync(join(dir, 'gmail', relative), 'pdf');
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=3,digest=? WHERE attachment_id=?",
    ).run(relative, createHash('sha256').update('pdf').digest('hex'), id);
    let cancel = true,
      deleting = false;
    const destination = join(dir, 'chosen.pdf'),
      chooser = vi.fn(async (_e: unknown, filename: string) => {
        expect(filename).toBe('invoice.pdf');
        if (deleting)
          db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
        return cancel ? null : { path: destination, overwriteConfirmed: false };
      });
    const call = registered(
      withForwards(createContentIpc, {
        db: () => db,
        reader: () => inProcessReader(() => db),
        filesRoot: (source) => join(dir, source),
        reveal: (path) => revealed.push(path),
        summary: (s) => s,
        chooseExport: chooser,
        retry: {
          appleMail: () => {},
          gmail: () => {},
          imessage: () => {},
          whatsapp: () => {},
          slack: () => {},
          outlookMail: () => {},
        },
      }),
    );
    expect(() => call('saveSourceFileCopy', '/native/path')).toThrow(IpcArgumentError);
    expect(() => call('saveSourceFileCopy', id, destination)).toThrow(IpcArgumentError);
    expect(await call('saveSourceFileCopy', id)).toBeUndefined();
    cancel = false;
    expect(await call('saveSourceFileCopy', id)).toBeUndefined();
    expect(readFileSync(destination, 'utf8')).toBe('pdf');
    expect(retries).toEqual([]);
    expect(revealed).toEqual([]);
    deleting = true;
    await expect(call('saveSourceFileCopy', id)).rejects.toThrow('file-export-failed');
    expect(readFileSync(destination, 'utf8')).toBe('pdf');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Value: protects=UAT R02-f: two attachments sharing the readable name report.pdf, with unequal bytes, each reveal and
// save exactly their own verified copy by stored ID; fails_when=either action resolves the other attachment's file;
// why_new=complete-uat-ws07 task 2.3
it("Reveal and Save a copy of same-name attachments act on each attachment's own bytes", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-ipc-pair-')));
  try {
    const part = (partKey: string) => ({
      partKey,
      attachmentId: `pair-${partKey}`,
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      size: 6,
      disposition: 'attachment' as const,
      contentId: null,
      bodyFormat: null,
      charset: null,
      inlineData: null,
    });
    const record = seedRecord(db, 'gmail', 'pair', {
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [part('1'), part('2')];
      },
    });
    const ids = (
      db.prepare('SELECT id FROM gmail_attachments WHERE record_id=? ORDER BY part_key').all(record.id) as Array<{
        id: string;
      }>
    ).map((r) => r.id);
    mkdirSync(join(dir, 'gmail', record.account_id), { recursive: true });
    const bytes = ['copy-A', 'copy-B'];
    const names = ['report.pdf', 'report 2026-10-23 15.30.pdf'];
    ids.forEach((id, i) => {
      const relative = `${record.account_id}/${names[i]}`;
      writeFileSync(join(dir, 'gmail', relative), bytes[i]!);
      db.prepare(
        "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=6,digest=? WHERE attachment_id=?",
      ).run(relative, createHash('sha256').update(bytes[i]!).digest('hex'), id);
    });
    const destinations = [join(dir, 'saved-0.pdf'), join(dir, 'saved-1.pdf')];
    let next = 0;
    const call = registered(
      withForwards(createContentIpc, {
        db: () => db,
        reader: () => inProcessReader(() => db),
        filesRoot: (source) => join(dir, source),
        reveal: (path) => revealed.push(path),
        summary: (s) => s,
        chooseExport: async () => ({ path: destinations[next++]!, overwriteConfirmed: false }),
        retry: {
          appleMail: () => {},
          gmail: () => {},
          imessage: () => {},
          whatsapp: () => {},
          slack: () => {},
          outlookMail: () => {},
        },
      }),
    );
    for (const [i, id] of ids.entries()) {
      await call('attachmentAction', id, 'reveal');
      expect(readFileSync(revealed.at(-1)!, 'utf8')).toBe(bytes[i]);
      await call('saveSourceFileCopy', id);
      expect(readFileSync(destinations[i]!, 'utf8')).toBe(bytes[i]);
    }
    expect(new Set(revealed.slice(-2)).size).toBe(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('reads grouped Inbox and checks context detail without loosening legacy direct-link membership', async () => {
  const attention = seedRecord(db, 'gmail', 'attention', {
    edit: (p) => {
      if (p.source === 'gmail') p.threadId = 't';
    },
  });
  const context = seedRecord(db, 'gmail', 'context', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = 't';
        p.labels = ['SENT'];
        p.timestamp = 200;
      }
    },
  });
  const call = invoke();
  const page = (await call('listInboxConversations', {
    limit: 50,
  })) as import('../../shared/web/inboxConversations').InboxConversationPage;
  expect(page.rows[0]?.representative.id).toBe(context.id);
  expect(page.rows[0]?.targetId).toBe(attention.id);
  await expect(
    call('inspectInboxContext', {
      scope: {},
      recordId: context.id,
      conversation: page.rows[0]!.conversation,
      context: true,
    }),
  ).resolves.toMatchObject({ id: context.id });
  await expect(call('inspectInboxContent', context.id)).resolves.toMatchObject({ state: 'outside' });
  expect(() => call('listInboxConversations', { limit: 51 })).toThrow(IpcArgumentError);
  expect(retries).toEqual([]);
});
it.each([false, true])('requalifies context after a commit and bounds continuous churn (%s)', async (continuous) => {
  const record = seedRecord(db, 'gmail', 'context-commit');
  const conversation = (
    (await invoke()('listInboxConversations', {
      limit: 50,
    })) as import('../../shared/web/inboxConversations').InboxConversationPage
  ).rows[0]!.conversation;
  const reads: string[] = [];
  let overlays = 0;
  const call = registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => inProcessReader(() => db, reads as never),
      filesRoot: () => '/tmp/brief-test',
      reveal: () => {},
      summary: (s) => s,
      detail: (detail) => {
        if (continuous || overlays === 0)
          db.prepare('UPDATE inbox_attention_accounts SET revision=revision+1 WHERE account_id=?').run(
            record.account_id,
          );
        overlays++;
        return detail;
      },
      retry: {
        appleMail: () => {},
        gmail: () => {},
        imessage: () => {},
        whatsapp: () => {},
        slack: () => {},
        outlookMail: () => {},
      },
    }),
  );
  const result = call('inspectInboxContext', { scope: {}, recordId: record.id, conversation, context: true });
  if (continuous) await expect(result).rejects.toThrow('inbox-conversations-changed');
  else await expect(result).resolves.toMatchObject({ id: record.id });
  expect(reads).toEqual(Array(continuous ? 6 : 4).fill('inboxContextDetail'));
});
it('drops a context detail when its account begins deletion during detail verification', async () => {
  const selected = seedRecord(db, 'gmail', 'selected', {
    edit: (p) => {
      if (p.source === 'gmail') p.threadId = 'thread';
    },
  });
  const context = seedRecord(db, 'gmail', 'context', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = 'thread';
        p.labels = ['SENT'];
      }
    },
  });
  const conversation = (
    (await invoke()('listInboxConversations', {
      limit: 50,
    })) as import('../../shared/web/inboxConversations').InboxConversationPage
  ).rows[0]!.conversation;
  const reads: string[] = [];
  const call = registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => inProcessReader(() => db, reads as never),
      filesRoot: () => '/tmp/brief-test',
      reveal: () => {},
      summary: (s) => s,
      detail: (detail) => {
        expect(detail.id).toBe(context.id);
        db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(selected.account_id);
        return detail;
      },
      retry: {
        appleMail: () => {},
        gmail: () => {},
        imessage: () => {},
        whatsapp: () => {},
        slack: () => {},
        outlookMail: () => {},
      },
    }),
  );
  await expect(
    call('inspectInboxContext', { scope: {}, recordId: context.id, conversation, context: true }),
  ).resolves.toBeNull();
  expect(reads).toEqual(['inboxContextDetail', 'inboxContextDetail', 'inboxContextDetail']);
});
it('answers a grouped page read before a committed membership change; its generation names its snapshot', async () => {
  const r = seedRecord(db, 'gmail', 'grouped');
  let release: (value: unknown) => void = () => {};
  const call = registered(
    withForwards(createContentIpc, {
      db: () => db,
      reader: () => ({
        read: () =>
          new Promise((resolve) => {
            release = resolve as never;
          }),
      }),
      filesRoot: () => '/tmp/brief-test',
      reveal: () => {},
      summary: (s) => s,
      retry: {
        appleMail: () => {},
        gmail: () => {},
        imessage: () => {},
        whatsapp: () => {},
        slack: () => {},
        outlookMail: () => {},
      },
    }),
  );
  const pending = call('listInboxConversations', { limit: 50 });
  db.prepare('UPDATE gmail_messages SET provider_inbox=0 WHERE record_id=?').run(r.id);
  release({ rows: [], nextCursor: null, conversationCount: 0, messageCount: 0, generation: 'g1' });
  await expect(pending).resolves.toMatchObject({ generation: 'g1' });
});

// add-microsoft-outlook-mail task 10.3: Outlook attachments on the same terms as Gmail's.
const outlookAttachment = (
  attachmentId: string,
  kind: OutlookMailAttachment['kind'],
  filename: string,
  mimeType: string,
  link: string | null = null,
): OutlookMailAttachment => ({
  attachmentId,
  kind,
  filename,
  mimeType,
  size: 3,
  isInline: false,
  contentId: null,
  link,
});
/** One Outlook message with a PDF, an attached email and a cloud link, on its own enabled account. */
function seedOutlook(key: string, address: string) {
  const record = seedRecord(db, 'outlook-mail', key, {
    accountKey: `tenant:${address}`,
    edit: (p) => {
      if (p.source === 'outlook-mail')
        p.attachments = [
          outlookAttachment('pdf', 'file', 'invoice.pdf', 'application/pdf'),
          outlookAttachment('mail', 'item', 'Forwarded.eml', 'message/rfc822'),
          outlookAttachment(
            'link',
            'reference',
            'Plan',
            'application/octet-stream',
            'https://contoso.sharepoint.com/plan',
          ),
        ];
    },
  });
  setSourceEnabled(db, record.account_id, true);
  const id = (attachmentKey: string): string =>
    db
      .prepare('SELECT id FROM outlook_mail_attachments WHERE record_id=? AND attachment_key=?')
      .pluck()
      .get(record.id, attachmentKey) as string;
  return { record, id };
}
const outlookState = (id: string): string =>
  db.prepare('SELECT state FROM outlook_mail_attachment_downloads WHERE attachment_id=?').pluck().get(id) as string;

it('Outlook: explicit Download requests a withheld file once and starts its account', async () => {
  const { record, id } = seedOutlook('large', 'large@example.test');
  db.prepare('UPDATE outlook_mail_attachments SET declared_size=25000000 WHERE id=?').run(id('pdf'));
  const call = invoke();
  await call('attachmentAction', id('pdf'), 'fetch');
  expect(
    db.prepare('SELECT state,requested_at FROM outlook_mail_attachment_downloads WHERE attachment_id=?').get(id('pdf')),
  ).toMatchObject({
    state: 'pending',
    requested_at: expect.any(Number),
  });
  expect(retries).toEqual([`outlook-mail:${record.account_id}`]);
  await expect(call('attachmentAction', id('pdf'), 'fetch')).rejects.toThrow();
  await call('attachmentAction', id('pdf'), 'cancel');
  expect(outlookState(id('pdf'))).toBe('cancelled');
});
it('Outlook: Download resumes an automatic copy stopped at the actual-size cutoff', async () => {
  const { record, id } = seedOutlook('overrun', 'overrun@example.test');
  db.prepare(
    "UPDATE outlook_mail_attachment_downloads SET state='failed',error_code='attachment-auto-size-limit' WHERE attachment_id=?",
  ).run(id('pdf'));
  await invoke()('attachmentAction', id('pdf'), 'fetch');
  expect(
    db
      .prepare('SELECT state,requested_at,error_code FROM outlook_mail_attachment_downloads WHERE attachment_id=?')
      .get(id('pdf')),
  ).toMatchObject({
    state: 'pending',
    requested_at: expect.any(Number),
    error_code: 'attachment-auto-size-limit',
  });
  expect(retries).toEqual([`outlook-mail:${record.account_id}`]);
});

// Value: protects=Outlook Reveal and Save a copy go through main's owned-copy resolution by stored ID, with the bytes checked, like Gmail's; fails_when=sourceFileResolution has no outlook-mail factory (Reveal throws "Attachment was removed"), or a changed or missing copy is still revealed or exported; why_new=no Outlook file action existed in main; seam=none
it('Outlook: Reveal and Save a copy resolve a file attachment or attached email by its ID and refuse a changed or missing copy', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, basename } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-outlook-ipc-')));
  try {
    const { record, id } = seedOutlook('named', 'a@example.test');
    mkdirSync(join(dir, 'outlook-mail', record.account_id), { recursive: true });
    for (const [key, body] of [
      ['pdf', 'pdf'],
      ['mail', 'eml'],
    ] as const) {
      const relative = `${record.account_id}/${id(key)}-legacy`;
      writeFileSync(join(dir, 'outlook-mail', relative), body);
      db.prepare(
        "UPDATE outlook_mail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=3,digest=? WHERE attachment_id=?",
      ).run(relative, createHash('sha256').update(body).digest('hex'), id(key));
    }
    const destination = join(dir, 'chosen.eml');
    const call = registered(
      withForwards(createContentIpc, {
        db: () => db,
        reader: () => inProcessReader(() => db),
        filesRoot: (source) => join(dir, source),
        reveal: (path) => revealed.push(path),
        summary: (s) => s,
        chooseExport: async () => ({ path: destination, overwriteConfirmed: false }),
        retry: {
          appleMail: () => {},
          gmail: () => {},
          imessage: () => {},
          whatsapp: () => {},
          slack: () => {},
          outlookMail: (accountId) => retries.push(`outlook-mail:${accountId}`),
        },
      }),
    );
    await call('attachmentAction', id('pdf'), 'reveal');
    await call('attachmentAction', id('mail'), 'reveal');
    expect(revealed.map((path) => basename(path))).toEqual(['invoice.pdf', 'Forwarded.eml']);
    expect(revealed.every((path) => path.replaceAll('\\', '/').split('/').at(-2) === record.account_id)).toBe(true);
    expect(await call('saveSourceFileCopy', id('mail'))).toBeUndefined();
    expect(readFileSync(destination, 'utf8')).toBe('eml');
    // A copy whose bytes changed on disk is refused for both actions; so is a copy that is gone.
    writeFileSync(revealed[0]!, 'changed');
    await expect(call('attachmentAction', id('pdf'), 'reveal')).rejects.toThrow();
    await expect(call('saveSourceFileCopy', id('pdf'))).rejects.toThrow('file-export-failed');
    rmSync(revealed[1]!);
    await expect(call('attachmentAction', id('mail'), 'reveal')).rejects.toThrow();
    expect(revealed).toHaveLength(2);
    expect(retries).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Value: protects=Outlook Retry and Cancel act on the one file and its own account, and Retry starts that account's downloads; fails_when=the outlook-mail arm is missing (both throw "Attachment was removed"), Retry starts no download or another account's, or either changes another account's file; why_new=no Outlook file action existed in main; seam=none
it("Outlook: Retry re-queues a failed download and starts its account's files; Cancel stops an in-flight one; another account is untouched", async () => {
  const call = invoke();
  const a = seedOutlook('a', 'a@example.test'),
    b = seedOutlook('b', 'b@example.test');
  const set = db.prepare('UPDATE outlook_mail_attachment_downloads SET state=? WHERE attachment_id=?');
  for (const o of [a, b]) {
    set.run('failed', o.id('pdf'));
    set.run('downloading', o.id('mail'));
  }
  await call('attachmentAction', a.id('pdf'), 'retry');
  expect([outlookState(a.id('pdf')), outlookState(b.id('pdf'))]).toEqual(['pending', 'failed']);
  expect(retries).toEqual([`outlook-mail:${a.record.account_id}`]);
  await call('attachmentAction', a.id('mail'), 'cancel');
  expect([outlookState(a.id('mail')), outlookState(b.id('mail'))]).toEqual(['cancelled', 'downloading']);
  expect(retries).toHaveLength(1);
  // A queued copy has nothing to reveal yet.
  await expect(call('attachmentAction', a.id('pdf'), 'reveal')).rejects.toThrow(/Local file missing/);
  expect(revealed).toEqual([]);
});

// Value: protects=a cloud link attachment has no file action at all (spec: never downloaded); fails_when=Retry re-queues a link (its row settles as missing, which the shared engine treats as retryable), or any action reaches a file path; why_new=no Outlook file action existed in main; seam=none
it('Outlook: a cloud link attachment has no file action: no Reveal, Retry, Cancel, fetch or Save a copy', async () => {
  const call = invoke();
  const { id } = seedOutlook('link', 'a@example.test');
  for (const action of ['reveal', 'retry', 'cancel', 'fetch'] as const)
    await expect(call('attachmentAction', id('link'), action), action).rejects.toThrow(/cloud link/);
  await expect(call('saveSourceFileCopy', id('link'))).rejects.toThrow('file-export-failed');
  expect(outlookState(id('link'))).toBe('missing');
  expect(retries).toEqual([]);
  expect(revealed).toEqual([]);
});

// Value: protects=Delete from Brief crosses IPC as stored IDs and a token only, previews in the reader and is accepted
// by main's one owner; fails_when=a handler deletes through the db directly, a path/payload/extra field passes, a stale
// token is accepted or the preview reads on main; seam=IPC registry + in-process reader + real acceptRecordPurge.
it('Delete from Brief: readonly preview in the reader, acceptance by main’s owner, stale tokens and payloads refused', async () => {
  const { acceptRecordPurge } = await import('../recordPurge');
  const { runRecordPurgePages } = await import('../../db/source/sourceRecordPurge');
  const record = seedRecord(db, 'gmail', 'delete-ipc');
  const reads: string[] = [];
  const evidence: unknown[] = [];
  const accepted: unknown[] = [];
  const retried: string[] = [];
  const announced: string[] = [];
  const call = registered(
    withForwards(createContentIpc, {
      db: () => db,
      announceSourceChange: (accountId) => announced.push(accountId),
      reader: () => inProcessReader(() => db, reads as never),
      filesRoot: (source) => `/tmp/brief-test/${source}`,
      reveal: () => undefined,
      summary: (s) => s,
      retry: {
        appleMail: () => undefined,
        gmail: () => undefined,
        imessage: () => undefined,
        whatsapp: () => undefined,
        slack: () => undefined,
        outlookMail: () => undefined,
      },
      recordPurge: {
        accept: (preview) => {
          accepted.push(preview);
          return acceptRecordPurge(db, preview, {
            runPages: async (jobId) => runRecordPurgePages(db, jobId),
            cleanupFiles: async () => undefined,
            invalidateEvidence: (change) => evidence.push(change),
          });
        },
        retry: async (jobId) => {
          retried.push(jobId);
          return null;
        },
      },
    }),
  );
  const preview = await call<Promise<{ recordId: string; token: string; versionCount: number }>>(
    'sourceRecordDeletePreview',
    { recordId: record.id },
  );
  expect(reads).toEqual(['sourceRecordDeletePreview']);
  expect(preview).toMatchObject({ recordId: record.id, source: 'gmail' });

  // Only the stored ID and the token cross; a path, a payload or a missing token never reaches the owner.
  for (const bad of [
    { recordId: record.id },
    { recordId: record.id, token: preview.token, path: '/etc/passwd' },
    { recordId: record.id, token: preview.token, payload: { body: 'x' } },
    { recordId: 42, token: preview.token },
  ])
    expect(() => call('sourceRecordDelete', bad), JSON.stringify(bad)).toThrow(IpcArgumentError);
  expect(() => call('sourceRecordDeletePreview', { recordId: record.id, extra: 1 })).toThrow(IpcArgumentError);
  expect(accepted).toEqual([]);

  await expect(call('sourceRecordDelete', { recordId: record.id, token: 'not-the-token' })).rejects.toThrow(
    'stale-delete-preview',
  );
  expect(evidence).toEqual([]);
  const job = await call<Promise<{ id: string; recordId: string }>>('sourceRecordDelete', {
    recordId: record.id,
    token: preview.token,
  });
  expect(job.recordId).toBe(record.id);
  expect(accepted).toEqual([
    { recordId: record.id, token: 'not-the-token' },
    { recordId: record.id, token: preview.token },
  ]);
  expect(evidence).toEqual([{ recordIds: [record.id], accountIds: [] }]);
  expect(announced).toEqual([record.account_id]);
  // A second confirmation of the same preview finds nothing left to delete.
  await expect(call('sourceRecordDeletePreview', { recordId: record.id })).resolves.toBeNull();

  await expect(call('sourceRecordPurgeProgress', { recordId: record.id })).resolves.toMatchObject({ jobId: job.id });
  expect(() => call('retrySourceRecordPurge', { jobId: '../x' })).toThrow(IpcArgumentError);
  await call('retrySourceRecordPurge', { jobId: job.id });
  expect(retried).toEqual([job.id]);
  await expect(call('sourceVersionBackfillStatus')).resolves.toMatchObject({ complete: expect.any(Boolean) });
});

// Value: protects=an accepted Delete from Brief is never reported as "Nothing was removed"; fails_when=a throw after the
// acceptance commit (the list re-read announcement) rejects the IPC; seam=IPC registry + real acceptRecordPurge.
it('Delete from Brief resolves with the job even when the list re-read announcement throws after acceptance', async () => {
  const { acceptRecordPurge } = await import('../recordPurge');
  const { runRecordPurgePages } = await import('../../db/source/sourceRecordPurge');
  const record = seedRecord(db, 'gmail', 'delete-ipc-announce');
  const evidence: unknown[] = [];
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const call = registered(
      withForwards(createContentIpc, {
        db: () => db,
        announceSourceChange: () => {
          throw new Error('window destroyed');
        },
        reader: () => inProcessReader(() => db),
        filesRoot: (source) => `/tmp/brief-test/${source}`,
        reveal: () => undefined,
        summary: (s) => s,
        retry: {
          appleMail: () => undefined,
          gmail: () => undefined,
          imessage: () => undefined,
          whatsapp: () => undefined,
          slack: () => undefined,
          outlookMail: () => undefined,
        },
        recordPurge: {
          accept: (preview) =>
            acceptRecordPurge(db, preview, {
              runPages: async (jobId) => runRecordPurgePages(db, jobId),
              cleanupFiles: async () => undefined,
              invalidateEvidence: (change) => evidence.push(change),
            }),
          retry: async () => null,
        },
      }),
    );
    const preview = await call<Promise<{ token: string }>>('sourceRecordDeletePreview', { recordId: record.id });
    const job = await call<Promise<{ recordId: string }>>('sourceRecordDelete', {
      recordId: record.id,
      token: preview.token,
    });
    expect(job.recordId).toBe(record.id);
    expect(evidence).toEqual([{ recordIds: [record.id], accountIds: [] }]);
    expect(warn.mock.calls.map((c) => c.join(' ')).join('\n')).toMatch(/\[purge\] list re-read failed/);
  } finally {
    warn.mockRestore();
  }
});

// native-email-rendering D2, D8: the original view of a mail body, with its open and image uses recorded.
it('prepares HTML mail for the original view, records one open per call, and returns null otherwise', async () => {
  const begun: Array<{ window: number; recordId: string }> = [];
  const released: string[] = [];
  const releasedWindows: number[] = [];
  const images = {
    begin: (window: number, recordId: string) => {
      begun.push({ window, recordId });
      let n = 0;
      return {
        grant: 'a'.repeat(64),
        frameName: 'brief-email-test',
        remoteSlot: () => `brief-email-image://${'a'.repeat(64)}/r${n++}`,
        inlineSlot: () => null,
        urlHashes: () => ['h1'],
      };
    },
    release: (_window: number, grant: string) => released.push(grant),
    releaseWindow: (window: number) => releasedWindows.push(window),
  };
  const handlers = createContentIpc({
    db: () => db,
    reader: () => inProcessReader(() => db),
    filesRoot: () => '/tmp/brief-test',
    reveal: () => {},
    summary: (s) => s,
    emailImages: images as never,
    retry: {
      appleMail: () => {},
      gmail: () => {},
      imessage: () => {},
      whatsapp: () => {},
      slack: () => {},
      outlookMail: () => {},
    },
  });
  const emitter = Object.assign(new EventEmitter(), { id: 7 });
  const sender = { sender: emitter } as never;
  const html = seedRecord(db, 'gmail', 'html-mail');
  const text = seedRecord(db, 'gmail', 'text-mail');
  const pending = seedRecord(db, 'gmail', 'pending-mail');
  db.prepare("UPDATE gmail_messages SET body=?, body_format='html', body_status='ok' WHERE record_id=?").run(
    '<p>Hello <img src="https://cdn.example/logo.png"></p>',
    html.id,
  );
  db.prepare("UPDATE gmail_messages SET body_format='text' WHERE record_id=?").run(text.id);
  db.prepare("UPDATE gmail_messages SET body_format='html', body_status='not-downloaded' WHERE record_id=?").run(
    pending.id,
  );
  const opens = (id: string) =>
    (db.prepare('SELECT count(*) n FROM email_record_opens WHERE record_id=?').get(id) as { n: number }).n;

  const result = await handlers.emailOriginal(sender, html.id);
  expect(result?.html).toContain('Hello');
  expect(result?.html).toContain(`brief-email-image://${'a'.repeat(64)}/r0`);
  expect(result?.html).not.toContain('cdn.example');
  expect(result?.grant).toBe('a'.repeat(64));
  expect(begun).toEqual([{ window: 7, recordId: html.id }]);
  expect(opens(html.id)).toBe(1);
  expect(db.prepare('SELECT url_hash FROM email_image_uses WHERE record_id=?').all(html.id)).toEqual([
    { url_hash: 'h1' },
  ]);
  await handlers.emailOriginal(sender, html.id);
  expect(opens(html.id)).toBe(1);
  expect(begun).toHaveLength(2);

  for (const id of [text.id, pending.id, 'unknown']) {
    expect(await handlers.emailOriginal(sender, id)).toBeNull();
    expect(opens(id)).toBe(0);
  }
  expect(begun).toHaveLength(2);
  await handlers.releaseEmailOriginal(sender, 'a'.repeat(64));
  expect(released).toEqual(['a'.repeat(64)]);
  // Code review: the window's grants go with its page (reload, crash, close).
  emitter.emit('did-start-navigation', {}, 'http://x/', true, true);
  expect(releasedWindows).toEqual([]);
  emitter.emit('did-start-navigation', {}, 'http://x/', false, true);
  emitter.emit('destroyed');
  expect(releasedWindows).toEqual([7, 7]);
});

// Value: protects=add-emoji-reactions-and-picker D2 (the Inbox and Sent readers' chat histories carry whether the user
// can react, from main's writer registry); fails_when=inboxChatHistory returns a message detail that main's live message
// overlay did not see; seam=createContentIpc's `messageDetail` dependency
it("passes each message detail of the Inbox chat history through main's live message overlay", async () => {
  const record = seedRecord(db, 'whatsapp', 'reactable');
  const canReact = { ok: false, reason: 'helper-unavailable' } as const;
  const messageDetail = vi.fn(<D extends object>(d: D): D => ({ ...d, canReact }));
  const handlers = createContentIpc({
    db: () => db,
    reader: () => inProcessReader(() => db),
    filesRoot: () => '/tmp/brief-test',
    reveal: () => {},
    summary: (s) => s,
    messageDetail,
    retry: {
      appleMail: () => {},
      gmail: () => {},
      imessage: () => {},
      whatsapp: () => {},
      slack: () => {},
      outlookMail: () => {},
    },
  });
  const result = await handlers.inboxChatHistory({} as never, {
    scope: { source: 'whatsapp', accountId: record.account_id },
    recordId: record.id,
    limit: 25,
  });
  expect(result.history.messages.find((m) => m.id === record.id)?.detail).toMatchObject({ id: record.id, canReact });
  expect(messageDetail).toHaveBeenCalled();
});
