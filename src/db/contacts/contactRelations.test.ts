import { describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection } from '../source/sourceProjection';
import { stepContactProjection } from './contactProjection';
import { listContacts, listContactsPage, getContact, listPeopleFavoritesPage } from './contacts';
import { setContactHidden } from './contactProfiles';
import {
  contactInteractionText,
  contactSourceCounts,
  conversationsOfContact,
  conversationsOfFavorites,
  favoriteContactIds,
  getContactForSourceCard,
  listContactInteractions,
  recordsOfContacts,
} from './contactRelations';
import { seedRecord } from '../rag/testing';
import { visibleInboxAccounts } from '../inbox/inboxMembership';
import { inboxConversationOfRecord } from '../inbox/inboxConversations';
import { INBOX_FEED_SOURCES } from '../../shared/web/sourceInspection';
import { MalformedCursorError } from '../_cursor';
import { contactEmailThread, inspectContactEmail, readContactEmailHistory } from './contactEmailThread';
import { readContactSlackThread } from './contactSlackThread';
import { readContactTimeline } from './contactTimelineRead';
import { currentSourceContactStats } from './contacts';
import { mergeContacts } from './contactDecisions';
import type { SourcePayload } from '../../source/contract';
import { allDayKey } from '../../shared/web/allDayDate';
import { acceptReactionRequest, claimReactionRequest, settleReactionRequest } from '../reactions/reactionRequests';
import { setChatFavorite } from '../chat/chatLocalState';

function insert(db: Db, payload: SourcePayload, revision = 1): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, payload.source);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES[payload.source].write(db, record, { payload, normalized: normalizeContent(payload) });
    enqueueProjection(db, record, 0);
  })();
  return record;
}
async function settle(db: Db): Promise<void> {
  for (let n = 0; n < 30; n++) await stepContactProjection(db, 'US');
}

it('counts distinct live records, excludes future timestamps from last interaction and pages history', async () => {
  const db = open(':memory:');
  try {
    const card = fixturePayload('card', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.identifiers = [
      { kind: 'email', label: 'home', value: 'same@example.test', normalizedValue: 'same@example.test' },
    ];
    const cardRecord = insert(db, card);
    for (const [key, time] of [
      ['mail1', Date.now() - 20_000],
      ['mail2', Date.now() + 86_400_000],
    ] as const) {
      const mail = fixturePayload(key, 'gmail');
      if (mail.source !== 'gmail') throw Error('fixture');
      mail.timestamp = time;
      mail.participants = [
        { role: 'sender', kind: 'email', value: 'same@example.test' },
        { role: 'cc', kind: 'email', value: 'same@example.test' },
        { role: 'to', kind: 'email', value: 'unknown@example.test' },
      ];
      insert(db, mail);
    }
    await settle(db);
    const contactId = getContactForSourceCard(db, cardRecord.id);
    expect(contactId).toBeTruthy();
    const detail = getContact(db, contactId!);
    expect(detail).not.toBeNull();
    expect(detail?.contentCount).toBe(2);
    expect(detail?.lastInteractionAt).toBeLessThan(Date.now());
    const summary = listContacts(db).find((c) => c.id === contactId);
    expect(summary?.contentCount).toBe(2);
    const first = listContactInteractions(db, contactId!, { limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    // canonical-contact-dedup: a party no card holds is a Contact of its own, so
    // it matches one person — just not this one.
    expect(first.items[0]?.parties).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'unknown@example.test', matchCount: 1, matchedHere: false }),
      ]),
    );
    expect(first.items[0]?.parties).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'same@example.test', contactId }),
        expect.objectContaining({ value: 'unknown@example.test', contactId: expect.any(String) }),
      ]),
    );
    const second = listContactInteractions(db, contactId!, { limit: 1, cursor: first.nextCursor! });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(first.items[0]?.recordId).not.toBe(second.items[0]?.recordId);
    db.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(first.items[0]!.recordId);
    expect(getContact(db, contactId!)?.contentCount).toBe(1);
  } finally {
    db.close();
  }
});

it('pages Contacts by case-insensitive name and stable ID without skipping equal names', () => {
  const db = open(':memory:');
  try {
    const now = Date.now();
    for (const [id, name] of [
      ['z', 'Zoe'],
      ['b', 'anna'],
      ['a', 'Anna'],
      ['c', 'Bob'],
    ])
      db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(id, name, now, now);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page = listContactsPage(db, cursor ? { limit: 1, cursor } : { limit: 1 });
      // A first page carries the total; a later one omits it (move-list-reads-off-main D6).
      expect(page.total).toBe(cursor ? undefined : 4);
      ids.push(...page.items.map((x) => x.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(ids).toEqual(['a', 'b', 'c', 'z']);
  } finally {
    db.close();
  }
});

it('lists the records of Contacts through their identities, card or not, newest first and eligible only', async () => {
  const db = open(':memory:');
  try {
    const card = fixturePayload('ana', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Ana Costa';
    card.identifiers = [{ kind: 'email', label: 'work', value: 'ana@work.test', normalizedValue: 'ana@work.test' }];
    insert(db, card);
    const mail = (key: string, from: string, time: number, accountKey = 'gmail'): SourceRecord => {
      const m = fixturePayload(key, 'gmail');
      if (m.source !== 'gmail') throw Error('fixture');
      m.timestamp = time;
      m.participants = [
        { role: 'sender', kind: 'email', value: from },
        { role: 'to', kind: 'email', value: 'someone@example.test' },
      ];
      const account = ensureSourceAccount(db, 'gmail', accountKey);
      const record: SourceRecord = {
        id: `gmail:${key}`,
        account_id: account.id,
        native_key: m.nativeKey,
        kind: 'gmail',
        revision: 1,
        input_hash: '',
        payload_hash: '',
        normalization_version: 1,
        state: 'live',
      };
      db.transaction(() => {
        putSourceRecord(db, record);
        RETRIEVAL_REPOSITORIES.gmail.write(db, record, { payload: m, normalized: normalizeContent(m) });
        enqueueProjection(db, record, 0);
      })();
      return record;
    };
    mail('old-work', 'ana@work.test', 1000);
    mail('new-home', 'ana.home@example.test', 3000);
    mail('mid-work', 'ana@work.test', 2000);
    const gone = mail('deleting', 'ana@work.test', 4000, 'other-mailbox');
    await settle(db);
    const ana = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='ana@work.test'")
      .pluck()
      .get() as string;
    const home = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='ana.home@example.test'")
      .pluck()
      .get() as string;
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(gone.account_id);

    expect(recordsOfContacts(db, [ana], 10).map((r) => r.recordId)).toEqual(['gmail:mid-work', 'gmail:old-work']);
    expect(recordsOfContacts(db, [home], 10)).toEqual([{ recordId: 'gmail:new-home', contactIds: [home] }]);
    expect(recordsOfContacts(db, [ana, home], 2).map((r) => r.recordId)).toEqual(['gmail:new-home', 'gmail:mid-work']);
    // The same rule as history: both list exactly the same records.
    expect(recordsOfContacts(db, [ana], 10).map((r) => r.recordId)).toEqual(
      listContactInteractions(db, ana, { limit: 10 }).items.map((i) => i.recordId),
    );

    const survivor = mergeContacts(db, ana, home, 5000);
    expect(recordsOfContacts(db, [survivor], 10).map((r) => r.recordId)).toEqual([
      'gmail:new-home',
      'gmail:mid-work',
      'gmail:old-work',
    ]);
    expect(recordsOfContacts(db, [], 10)).toEqual([]);
  } finally {
    db.close();
  }
});

it('marks all-day occurrences in a Contact history, with nothing indexed yet', async () => {
  const db = open(':memory:');
  try {
    const holiday = fixturePayload('holiday', 'apple-calendar');
    if (holiday.source !== 'apple-calendar') throw Error('fixture');
    Object.assign(holiday, {
      allDay: true,
      floating: false,
      start: { instant: null, date: '2026-10-03', timeZone: null },
      end: { instant: null, date: '2026-10-04', timeZone: null },
      timestamp: allDayKey('2026-10-03'),
    });
    insert(db, holiday);
    const mail = fixturePayload('mail', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'a@example.test' }];
    mail.timestamp = Date.parse('2026-10-01T12:00:00Z');
    insert(db, mail);
    await settle(db);
    expect(db.prepare('SELECT count(*) FROM rag_documents').pluck().get()).toBe(0);
    const contactId = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='a@example.test'")
      .pluck()
      .get() as string;
    const items = listContactInteractions(db, contactId, { limit: 10 }).items;
    expect(items.map((i) => [i.recordId, i.allDay, i.timestamp])).toEqual([
      ['apple-calendar:holiday', true, allDayKey('2026-10-03')],
      ['gmail:mail', false, Date.parse('2026-10-01T12:00:00Z')],
    ]);
  } finally {
    db.close();
  }
});

it("dates an all-day last interaction by its day in the Mac's zone, never as an instant", async () => {
  const db = open(':memory:');
  try {
    const allDayOn = (key: string, date: string, next: string) => {
      const p = fixturePayload(key, 'apple-calendar');
      if (p.source !== 'apple-calendar') throw Error('fixture');
      Object.assign(p, {
        allDay: true,
        floating: false,
        start: { instant: null, date, timeZone: null },
        end: { instant: null, date: next, timeZone: null },
        timestamp: allDayKey(date),
      });
      return p;
    };
    insert(db, allDayOn('oct3', '2026-10-03', '2026-10-04'));
    insert(db, allDayOn('oct4', '2026-10-04', '2026-10-05'));
    await settle(db);
    const contactId = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='a@example.test'")
      .pluck()
      .get() as string;
    const stat = (now: string, zone: string) =>
      currentSourceContactStats(db, Date.parse(now), [contactId], zone).get(contactId);
    // 9 pm on Oct 3 in New York is 01:00Z on Oct 4: the Oct 4 key is already past as an
    // instant, but its day has not come, so the last interaction is Oct 3's.
    expect(stat('2026-10-04T01:00:00Z', 'America/New_York')).toMatchObject({
      lastInteractionAt: allDayKey('2026-10-03'),
      lastInteractionAllDay: true,
    });
    // 8 am on Oct 4 in Tokyo is 23:00Z on Oct 3: the Oct 4 key is still ahead as an
    // instant, but its day is today there, so it counts.
    expect(stat('2026-10-03T23:00:00Z', 'Asia/Tokyo')).toMatchObject({
      lastInteractionAt: allDayKey('2026-10-04'),
      lastInteractionAllDay: true,
    });
    // Before either day, there is no interaction yet.
    expect(stat('2026-10-02T12:00:00Z', 'America/New_York')).toMatchObject({
      lastInteractionAt: null,
      lastInteractionAllDay: false,
    });
  } finally {
    db.close();
  }
});

it('compares an all-day last interaction with a timed one by date, never key against instant', async () => {
  const db = open(':memory:');
  try {
    const holiday = fixturePayload('oct4', 'apple-calendar');
    if (holiday.source !== 'apple-calendar') throw Error('fixture');
    Object.assign(holiday, {
      allDay: true,
      floating: false,
      start: { instant: null, date: '2026-10-04', timeZone: null },
      end: { instant: null, date: '2026-10-05', timeZone: null },
      timestamp: allDayKey('2026-10-04'),
    });
    insert(db, holiday);
    const mailAt = (key: string, at: string) => {
      const p = fixturePayload(key, 'gmail');
      if (p.source !== 'gmail') throw Error('fixture');
      p.participants = [{ role: 'sender', kind: 'email', value: 'a@example.test' }];
      p.timestamp = Date.parse(at);
      return p;
    };
    // 8 pm on Oct 3 in Los Angeles is 03:00Z on Oct 4, later than Oct 4's key.
    insert(db, mailAt('evening', '2026-10-04T03:00:00Z'));
    await settle(db);
    const contactId = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='a@example.test'")
      .pluck()
      .get() as string;
    const stat = () =>
      currentSourceContactStats(db, Date.parse('2026-10-06T12:00:00Z'), [contactId], 'America/Los_Angeles').get(
        contactId,
      );
    expect(stat()).toMatchObject({ lastInteractionAt: allDayKey('2026-10-04'), lastInteractionAllDay: true });
    // A timed interaction on the same date as the all-day one wins: it carries a time.
    insert(db, mailAt('morning', '2026-10-04T16:00:00Z'));
    await settle(db);
    expect(stat()).toMatchObject({
      lastInteractionAt: Date.parse('2026-10-04T16:00:00Z'),
      lastInteractionAllDay: false,
    });
  } finally {
    db.close();
  }
});

describe('the conversation a Contact history reads (redesign-contact-page)', () => {
  function insertAt(db: Db, payload: SourcePayload, accountKey: string, recordPrefix = ''): SourceRecord {
    const account = ensureSourceAccount(db, payload.source, accountKey);
    const record: SourceRecord = {
      id: `${recordPrefix}${payload.source}:${payload.nativeKey}`,
      account_id: account.id,
      native_key: payload.nativeKey,
      kind: payload.source,
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    };
    db.transaction(() => {
      putSourceRecord(db, record);
      RETRIEVAL_REPOSITORIES[payload.source].write(db, record, { payload, normalized: normalizeContent(payload) });
      enqueueProjection(db, record, 0);
    })();
    return record;
  }
  async function anaWithHistory(db: Db): Promise<string> {
    const card = fixturePayload('ana', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Ana Ribeiro';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'ana@studio.test', normalizedValue: 'ana@studio.test' },
      { kind: 'phone', label: 'mobile', value: '+14155552671', normalizedValue: '+14155552671' },
    ];
    const cardRecord = insertAt(db, card, 'apple-contacts');
    const mail = (
      key: string,
      at: number,
      participants: SourcePayload extends infer P
        ? P extends { source: 'gmail'; participants: infer Q }
          ? Q
          : never
        : never,
      body = 'Hello',
    ) => {
      const p = fixturePayload(key, 'gmail');
      if (p.source !== 'gmail') throw Error('fixture');
      Object.assign(p, { timestamp: at, participants, body });
      return p;
    };
    insertAt(
      db,
      mail(
        'in',
        1000,
        [
          { role: 'sender', kind: 'email', value: 'ana@studio.test' },
          { role: 'to', kind: 'email', value: 'me@example.test' },
          { role: 'cc', kind: 'email', value: 'luis@studio.test' },
        ],
        'x'.repeat(2500),
      ),
      'me@example.test',
    );
    insertAt(
      db,
      // An HTML mail, so a row's body format comes from its own stored payload.
      Object.assign(
        mail('out', 2000, [
          { role: 'sender', kind: 'email', value: 'me@example.test' },
          { role: 'to', kind: 'email', value: 'ana@studio.test' },
        ]),
        { bodyFormat: 'html' as const },
      ),
      'me@example.test',
    );
    for (const [key, at, direction] of [
      ['w-in', 3000, 'incoming'],
      ['w-out', 4000, 'outgoing'],
    ] as const) {
      const w = fixturePayload(key, 'whatsapp');
      if (w.source !== 'whatsapp') throw Error('fixture');
      w.timestamp = at;
      w.direction = direction;
      if (direction === 'outgoing')
        w.participants = [
          { role: 'sender', self: true, party: w.participants[1]!.party },
          { role: 'to', self: false, party: w.participants[0]!.party },
        ];
      insertAt(db, w, 'whatsapp:+14155552699');
    }
    await settle(db);
    return getContactForSourceCard(db, cardRecord.id)!;
  }

  it('says who sent each record, names parties by their Contact and carries an excerpt', async () => {
    const db = open(':memory:');
    try {
      const ana = await anaWithHistory(db);
      const rows = listContactInteractions(db, ana, { limit: 50 }).items;
      expect(rows.map((r) => [r.recordId, r.sender.kind])).toEqual([
        [expect.stringContaining('w-out'), 'self'],
        [expect.stringContaining('w-in'), 'contact'],
        ['gmail:out', 'self'],
        ['gmail:in', 'contact'],
      ]);
      const incoming = rows.find((r) => r.recordId === 'gmail:in')!;
      expect(incoming.sender).toEqual({ kind: 'contact', name: 'Ana Ribeiro', identity: 'ana@studio.test' });
      expect(incoming.parties.find((p) => p.value === 'me@example.test')).toMatchObject({ self: true, name: null });
      expect(incoming.parties.find((p) => p.value === 'luis@studio.test')).toMatchObject({
        matchedHere: false,
        matchCount: 1,
      });
      expect(incoming.excerpt).toHaveLength(2000);
      expect(incoming.excerptTruncated).toBe(true);
      expect(incoming.attachments).toEqual({ coverage: 'complete', attachments: [] });
      // preserve-source-formatting 4.3: each row carries its stored body format for the excerpt's dialect.
      expect(rows.map((r) => r.bodyFormat)).toEqual(['text', 'text', 'html', 'text']);
      expect(rows.find((r) => r.recordId.includes('w-in'))?.conversation).toEqual({
        key: expect.stringMatching(/^[0-9a-f]{16}$/),
        name: 'Ana',
        kind: 'direct',
        memberCount: 2,
      });
    } finally {
      db.close();
    }
  });

  it('filters Contact exchanges before paging, counts, and exact text reads', async () => {
    const db = open(':memory:');
    try {
      const ana = await anaWithHistory(db);
      const addMail = (key: string, from: string, to: string, role: 'to' | 'cc' | 'bcc' = 'to', draft = false) => {
        const message = fixturePayload(key, 'gmail');
        if (message.source !== 'gmail') throw Error('fixture');
        message.timestamp = 5000;
        message.threadId = 'shared-thread';
        if (draft) message.labels = ['DRAFT'];
        message.participants = [
          { role: 'sender', kind: 'email', value: from },
          { role, kind: 'email', value: to },
        ];
        insertAt(db, message, 'me@example.test');
      };
      addMail('third-party', 'luis@studio.test', 'ana@studio.test');
      addMail('unrelated-recipient', 'ana@studio.test', 'luis@studio.test');
      addMail('via-bcc', 'ana@studio.test', 'me@example.test', 'bcc');
      addMail('unfinished-draft', 'me@example.test', 'ana@studio.test', 'to', true);
      await settle(db);

      const request = { limit: 1, sources: ['gmail'], scope: 'exchanges' } as const;
      const first = listContactInteractions(db, ana, request);
      expect(first.items.map((item) => item.recordId)).toEqual(['gmail:via-bcc']);
      expect(listContactInteractions(db, ana, { ...request, cursor: first.nextCursor! }).items[0]?.recordId).toBe(
        'gmail:out',
      );
      expect(contactSourceCounts(db, ana, 'exchanges')).toEqual({ gmail: 3, whatsapp: 2 });
      expect(contactInteractionText(db, ana, 'gmail:third-party', 'exchanges')).toBeNull();
      expect(contactInteractionText(db, ana, 'gmail:unrelated-recipient', 'exchanges')).toBeNull();
      expect(contactSourceCounts(db, ana).gmail).toBe(6);
      const selection = { contactId: ana, recordId: 'gmail:via-bcc', scope: 'exchanges' } as const;
      expect(contactEmailThread(db, selection)).toMatchObject({
        messageCount: 1,
        previousId: null,
        nextId: null,
        latestId: 'gmail:via-bcc',
      });
      const thread = readContactEmailHistory(db, { ...selection, limit: 10 });
      expect(thread.rows.map((row) => row.id)).toEqual(['gmail:via-bcc']);
      expect(thread.total).toBe(1);
      expect(inspectContactEmail(db, { ...selection, messageId: 'gmail:third-party' })).toBeNull();
    } finally {
      db.close();
    }
  });

  it('requires a verified Slack roster and limits the history to the two senders', async () => {
    const db = open(':memory:');
    try {
      const addSlack = (
        key: number,
        conversation: string,
        sender: 'U0ME' | 'U1ANA' | 'U2DEV',
        threadTs?: string,
        secondAccount = false,
      ) => {
        const message = fixturePayload(String(key), 'slack');
        if (message.source !== 'slack' || message.type !== 'message') throw Error('fixture');
        message.timestamp = key;
        message.ts = `1794590000.${String(key).padStart(6, '0')}`;
        message.nativeKey = `message:${conversation}:${message.ts}`;
        message.conversationId = conversation;
        message.conversation = { kind: 'channel', name: conversation, members: [] };
        const outgoing = sender === 'U0ME';
        message.direction = outgoing ? 'outgoing' : 'incoming';
        message.sender = { userId: sender, value: `slack:${message.teamId}:${sender}`, name: sender, bot: false };
        message.participants = [{ role: 'sender', self: outgoing, party: message.sender }];
        if (threadTs) message.threadTs = threadTs;
        return insertAt(
          db,
          message,
          secondAccount ? 'test-second-slack' : 'test-slack',
          secondAccount ? 'second:' : '',
        );
      };
      const incoming = addSlack(1, 'C1', 'U1ANA');
      const outgoing = addSlack(2, 'C1', 'U0ME');
      addSlack(3, 'C1', 'U2DEV');
      addSlack(4, 'C2', 'U1ANA');
      for (const [id, roster] of [
        ['C1', '["U0ME","U1ANA","U2DEV"]'],
        ['C2', null],
      ]) {
        db.prepare(
          `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,is_member,updated_at,member_ids_json)
           VALUES(?,?,'channel',?,1,0,?)`,
        ).run(incoming.account_id, id, id, roster);
      }
      await settle(db);
      const ana = db
        .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_value LIKE '%:u1ana'")
        .pluck()
        .get() as string;
      expect(
        listContactInteractions(db, ana, { limit: 1, scope: 'exchanges' }).items.map((item) => item.recordId),
      ).toEqual([outgoing.id]);
      expect(contactSourceCounts(db, ana, 'exchanges')).toEqual({ slack: 2 });
      const focused = addSlack(5, 'C1', 'U1ANA', '1794590000.000003');
      addSlack(6, 'C1', 'U2DEV', '1794590000.000003');
      const secondOriginal = addSlack(3, 'C1', 'U1ANA', undefined, true);
      addSlack(5, 'C1', 'U1ANA', '1794590000.000003', true);
      db.prepare(
        `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,is_member,updated_at,member_ids_json)
         VALUES(?,'C1','channel','C1',1,0,'["U0ME","U1ANA"]')`,
      ).run(secondOriginal.account_id);
      await settle(db);
      const selection = { contactId: ana, recordId: focused.id, limit: 1 };
      const thread = readContactSlackThread(db, selection);
      expect(thread).toMatchObject({
        original: null,
        focusedRecordId: focused.id,
        discussion: { accountId: focused.account_id, nativeConversationId: 'C1', parentId: '1794590000.000003' },
        history: { messages: [{ id: focused.id }], total: 1, parentImported: false, incompleteContext: true },
      });
      expect(readContactSlackThread(db, { ...selection, generation: (thread?.generation ?? 0) + 1 })).toBeNull();
      const timeline = readContactTimeline(db, ana, { limit: 10, scope: 'exchanges' });
      expect(timeline.items.find((item) => item.recordId === focused.id)).toMatchObject({
        recordId: focused.id,
        chatMessage: { id: focused.id, replyCount: 1 },
        slackThread: { held: 1 },
      });
      const later = addSlack(7, 'C1', 'U0ME', '1794590000.000003');
      await settle(db);
      const first = readContactSlackThread(db, selection);
      expect(first?.history.newerCursor).toBeTruthy();
      expect(
        readContactSlackThread(db, {
          ...selection,
          direction: 'newer',
          cursor: first?.history.newerCursor ?? '',
        })?.history.messages.map((message) => message.id),
      ).toEqual([later.id]);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(focused.account_id);
      expect(readContactSlackThread(db, selection)).toBeNull();
      db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(focused.account_id);
      db.prepare(
        `INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('shared-slack','Shared',0,0)`,
      ).run();
      db.prepare(
        `INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared)
         SELECT identity_kind,identity_value,'shared-slack',1 FROM contact_identity_holders WHERE contact_id=?`,
      ).run(ana);
      expect(contactSourceCounts(db, ana, 'exchanges')).toEqual({});
      expect(readContactSlackThread(db, selection)).toBeNull();
    } finally {
      db.close();
    }
  });

  it("reads the whole text behind a cut-off excerpt, only for a record of that Contact's history", async () => {
    const db = open(':memory:');
    try {
      const ana = await anaWithHistory(db);
      const whole = contactInteractionText(db, ana, 'gmail:in');
      expect(whole?.text).toContain('x'.repeat(2500));
      expect(whole?.bodyStatus).toBe('ok');
      expect(contactInteractionText(db, ana, 'gmail:absent')).toBeNull();
      // Once the record is no longer live, it has no text to give.
      db.prepare("UPDATE source_records SET state='deleted' WHERE id='gmail:in'").run();
      expect(contactInteractionText(db, ana, 'gmail:in')).toBeNull();
    } finally {
      db.close();
    }
  });

  // native-email-rendering D11: the Contact email pane reads the opened email's held thread, under the Contact's
  // history.
  it('opens a Contact email as its held thread and refuses records outside the Contact', async () => {
    const db = open(':memory:');
    try {
      const ana = await anaWithHistory(db);
      const thread = contactEmailThread(db, { contactId: ana, recordId: 'gmail:in' });
      expect(thread).toMatchObject({ recordId: 'gmail:in', conversation: { source: 'gmail' } });
      expect(contactEmailThread(db, { contactId: ana, recordId: 'gmail:absent' })).toBeNull();
      const history = readContactEmailHistory(db, { contactId: ana, recordId: 'gmail:in', limit: 10 });
      expect(history.rows.map((r) => r.id)).toContain('gmail:in');
      expect(inspectContactEmail(db, { contactId: ana, recordId: 'gmail:in', messageId: 'gmail:in' })?.id).toBe(
        'gmail:in',
      );
      expect(inspectContactEmail(db, { contactId: ana, recordId: 'gmail:absent', messageId: 'gmail:in' })).toBeNull();
      db.prepare("UPDATE source_records SET state='deleted' WHERE id='gmail:in'").run();
      expect(contactEmailThread(db, { contactId: ana, recordId: 'gmail:in' })).toBeNull();
      expect(readContactEmailHistory(db, { contactId: ana, recordId: 'gmail:in', limit: 10 }).rows).toEqual([]);
    } finally {
      db.close();
    }
  });

  // Value: protects=a Contact's Outlook Mail tab (R2-I1): the counts offer it, so the narrowed read must list the
  // Contact's held Outlook mail and nothing else; fails_when=outlook-mail is not a contact interaction source, or a
  // message in a folder Brief does not hold (Deleted Items) leaks into the tab; why_new=final review 2;
  // seam=listContactInteractions with sources
  it('narrows to Outlook Mail like Gmail, listing only held Outlook messages', async () => {
    const db = open(':memory:');
    try {
      const ana = await anaWithHistory(db);
      const outlook = (key: string, at: number, held: boolean) => {
        const p = fixturePayload(key, 'outlook-mail');
        if (p.source !== 'outlook-mail') throw Error('fixture');
        p.timestamp = at;
        p.participants = [
          { role: 'sender', kind: 'email', value: 'ana@studio.test' },
          { role: 'to', kind: 'email', value: 'me@example.test' },
        ];
        if (!held) p.folder = { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false };
        insertAt(db, p, 'me@example.test');
      };
      outlook('o-held', 5000, true);
      outlook('o-deleted', 6000, false);
      await settle(db);
      const page = listContactInteractions(db, ana, { limit: 10, sources: ['outlook-mail'] });
      expect(page.items.map((r) => [r.recordId, r.source])).toEqual([['outlook-mail:o-held', 'outlook-mail']]);
      expect(contactSourceCounts(db, ana)).toMatchObject({ 'outlook-mail': 1 });
    } finally {
      db.close();
    }
  });

  // add-emoji-reactions-and-picker group 7: a Contact row has no chips, so it carries its record's own requests.
  it("carries a chat row's unresolved and failed reaction requests, and none on other rows", async () => {
    const db = open(':memory:');
    try {
      const ana = await anaWithHistory(db);
      const before = listContactInteractions(db, ana, { limit: 10 }).items;
      expect(before.every((row) => row.reactionRequests === undefined)).toBe(true);
      const [first, second] = before.filter((row) => row.source === 'whatsapp');
      const request = (id: string, recordId: string, emoji: string) =>
        acceptReactionRequest(db, {
          id,
          source: 'whatsapp',
          account_id: first!.accountId,
          generation: 0,
          record_id: recordId,
          emoji,
          action: 'add',
          authorization_id: `auth-${id}`,
          request_digest: 'digest',
          created_at: 10,
        });
      request('00000000-0000-4000-8000-000000000001', first!.recordId, '❤️');
      request('00000000-0000-4000-8000-000000000002', second!.recordId, '😂');
      claimReactionRequest(db, '00000000-0000-4000-8000-000000000002', 0);
      settleReactionRequest(db, '00000000-0000-4000-8000-000000000002', { failed: 'target-unavailable' });
      const rows = new Map(listContactInteractions(db, ana, { limit: 10 }).items.map((row) => [row.recordId, row]));
      expect(rows.get(first!.recordId)?.reactionRequests).toEqual([
        { requestId: '00000000-0000-4000-8000-000000000001', state: 'pending', emoji: '❤️', action: 'add' },
      ]);
      expect(rows.get(second!.recordId)?.reactionRequests).toEqual([
        {
          requestId: '00000000-0000-4000-8000-000000000002',
          state: 'failed',
          reason: 'target-unavailable',
          emoji: '😂',
          action: 'add',
        },
      ]);
      for (const row of rows.values()) if (row.source !== 'whatsapp') expect(row.reactionRequests).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('narrows to sources with a cursor bound to the Contact and filter, and counts per source', async () => {
    const db = open(':memory:');
    try {
      const ana = await anaWithHistory(db);
      const first = listContactInteractions(db, ana, { limit: 1, sources: ['whatsapp'] });
      expect(first.items.map((r) => r.source)).toEqual(['whatsapp']);
      const second = listContactInteractions(db, ana, { limit: 1, sources: ['whatsapp'], cursor: first.nextCursor! });
      expect(second.items.map((r) => r.source)).toEqual(['whatsapp']);
      expect(second.nextCursor).toBeNull();
      expect(second.items[0]?.recordId).not.toBe(first.items[0]?.recordId);
      expect(() => listContactInteractions(db, ana, { limit: 1, cursor: first.nextCursor! })).toThrow(
        MalformedCursorError,
      );
      expect(() => listContactInteractions(db, ana, { limit: 1, cursor: JSON.stringify([3000, 'x']) })).toThrow(
        MalformedCursorError,
      );
      const counts = contactSourceCounts(db, ana);
      expect(counts).toEqual({ gmail: 2, whatsapp: 2 });
      expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(getContact(db, ana)?.contentCount);
    } finally {
      db.close();
    }
  });
});

// Value: protects=the inbox-filters "People filter" requirement (harmonize-inbox-view-controls D5): a conversation
// qualifies when a held message has a party of the Contact by the one association rule, and its identity is the one
// the Inbox groups by; fails_when=a Contact's Slack user id or a merged identity is missed, a shared identity reaches
// only its primary holder, a record Brief no longer holds counts, or an account without the Contact is missing or not
// empty; why_new=the People filter is new; seam=conversationsOfContact
describe('the Inbox conversations of a Contact (harmonize-inbox-view-controls D5)', () => {
  type MailParties = SourcePayload extends infer P
    ? P extends { source: 'gmail'; participants: infer Q }
      ? Q
      : never
    : never;
  async function anaInGmailAndSlack(db: Db): Promise<{ ana: string; gmail: string; slack: string; whatsapp: string }> {
    const card = fixturePayload('ana', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Ana Ribeiro';
    card.identifiers = [{ kind: 'email', label: 'work', value: 'ana@studio.test', normalizedValue: 'ana@studio.test' }];
    const cardRecord = insert(db, card);
    const mail = (key: string, threadId: string, participants: MailParties) =>
      seedRecord(db, 'gmail', key, {
        edit: (p) => {
          if (p.source !== 'gmail') return;
          Object.assign(p, { threadId, participants });
        },
      });
    const gmail = mail('from-ana', 't-ana', [
      { role: 'sender', kind: 'email', value: 'ana@studio.test' },
      { role: 'to', kind: 'email', value: 'me@example.test' },
    ]);
    // Another person's later message in Ana's thread: the thread is one conversation.
    mail('reply', 't-ana', [
      { role: 'sender', kind: 'email', value: 'luis@studio.test' },
      { role: 'to', kind: 'email', value: 'me@example.test' },
    ]);
    mail('luis', 't-luis', [
      { role: 'sender', kind: 'email', value: 'luis@studio.test' },
      { role: 'to', kind: 'email', value: 'me@example.test' },
    ]);
    const gone = mail('gone', 't-gone', [
      { role: 'sender', kind: 'email', value: 'ana@studio.test' },
      { role: 'to', kind: 'email', value: 'me@example.test' },
    ]);
    // A Slack DM from Ana's Slack user (fixture U1ANA), and a WhatsApp chat with someone else's phone.
    const slack = seedRecord(db, 'slack', 'dm');
    const whatsapp = seedRecord(db, 'whatsapp', 'chat');
    await settle(db);
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(gone.id);
    const slackUser = db
      .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_value LIKE '%:U1ANA'")
      .pluck()
      .get() as string;
    const ana = mergeContacts(db, getContactForSourceCard(db, cardRecord.id)!, slackUser, 5000);
    return { ana, gmail: gmail.account_id, slack: slack.account_id, whatsapp: whatsapp.account_id };
  }
  /** The identity the Inbox groups the record's conversation by. */
  const identity = (db: Db, recordId: string): string => inboxConversationOfRecord(db, recordId)!.identity.id;
  const sorted = (sets: Map<string, Set<string>>): Record<string, string[]> =>
    Object.fromEntries([...sets].map(([account, ids]) => [account, [...ids].sort()]));

  it('returns the Gmail thread and Slack channel of a Contact with a Gmail address and a Slack user id', async () => {
    const db = open(':memory:');
    try {
      const { ana, gmail, slack, whatsapp } = await anaInGmailAndSlack(db);
      expect(sorted(conversationsOfContact(db, ana, visibleInboxAccounts(db)))).toEqual({
        [gmail]: ['t-ana'],
        [slack]: [identity(db, 'slack:dm')],
        // No party of Ana in this account: an empty set, not a missing entry.
        [whatsapp]: [],
      });
      expect(identity(db, 'gmail:from-ana')).toBe('t-ana');
      expect(identity(db, 'gmail:reply')).toBe('t-ana');
      // Only the accounts asked for.
      expect(
        sorted(
          conversationsOfContact(
            db,
            ana,
            visibleInboxAccounts(db).filter((a) => a.id === gmail),
          ),
        ),
      ).toEqual({ [gmail]: ['t-ana'] });
      expect(conversationsOfContact(db, ana, []).size).toBe(0);
    } finally {
      db.close();
    }
  });

  it('follows partyOfContactSql: an identity held by 2 Contacts reaches both, and an unknown Contact reaches none', async () => {
    const db = open(':memory:');
    try {
      const { ana, gmail, slack, whatsapp } = await anaInGmailAndSlack(db);
      const now = Date.now();
      db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('household','Household',?,?)").run(
        now,
        now,
      );
      db.prepare(
        `INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared)
        SELECT identity_kind,identity_value,'household',1 FROM contact_identity_holders WHERE identity_value='ana@studio.test'`,
      ).run();
      db.prepare("UPDATE contact_identity_holders SET shared=1 WHERE identity_value='ana@studio.test'").run();
      const accounts = visibleInboxAccounts(db);
      expect(sorted(conversationsOfContact(db, 'household', accounts))).toEqual({
        [gmail]: ['t-ana'],
        [slack]: [],
        [whatsapp]: [],
      });
      expect(sorted(conversationsOfContact(db, ana, accounts))[gmail]).toEqual(['t-ana']);
      expect(sorted(conversationsOfContact(db, 'no-such-contact', accounts))).toEqual({
        [gmail]: [],
        [slack]: [],
        [whatsapp]: [],
      });
    } finally {
      db.close();
    }
  });

  // Value: protects=the inbox-filters Favorites choice (compact-inbox-density-and-controls D5): the union of every
  // current Favorite's conversations by the one association rule, a Favorite saved on an ID that a merge redirected
  // included, nothing of a Contact that is not a Favorite, and empty sets with no Favorites; fails_when=a redirected
  // Favorite is missed, a non-Favorite's conversation lists, a shared conversation is lost, or no Favorites reads as
  // everyone; why_new=compact-inbox-density-and-controls 3.2; seam=conversationsOfFavorites
  it("returns the union of every Favorite's conversations, through a merge redirect, and nothing else", async () => {
    const db = open(':memory:');
    try {
      const { ana, gmail, slack, whatsapp } = await anaInGmailAndSlack(db);
      const accounts = visibleInboxAccounts(db);
      const now = Date.now();
      // B: Luis, a Contact that holds the address of the other Gmail sender (t-ana's reply and t-luis).
      // C: Carla, who holds the WhatsApp chat's party and is not a Favorite.
      const holder = (contact: string, name: string, kind: string, value: string) => {
        db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(
          contact,
          name,
          now,
          now,
        );
        db.prepare(
          'INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES(?,?,?,0)',
        ).run(kind, value, contact);
      };
      const mailKind = db
        .prepare("SELECT identity_kind FROM contact_identity_holders WHERE identity_value='ana@studio.test'")
        .pluck()
        .get() as string;
      holder('luis', 'Luis', mailKind, 'luis@studio.test');
      const chatParty = db
        .prepare(
          `SELECT identity_kind kind,identity_value value FROM source_participant_identifiers
          WHERE record_id='whatsapp:chat' AND identity_kind IS NOT NULL AND self=0 AND resource=0 LIMIT 1`,
        )
        .get() as { kind: string; value: string };
      holder('carla', 'Carla', chatParty.kind, chatParty.value);
      expect(sorted(conversationsOfContact(db, 'carla', accounts))[whatsapp]).toHaveLength(1);
      // No Favorites: every account has an empty set, never everyone's conversations.
      expect(sorted(conversationsOfFavorites(db, accounts))).toEqual({ [gmail]: [], [slack]: [], [whatsapp]: [] });
      // A: Ana, through the favorite saved on the ID that the merge redirected to her. B: Luis, directly.
      const merged = db
        .prepare('SELECT old_contact_id FROM contact_id_redirects WHERE contact_id=?')
        .pluck()
        .get(ana) as string;
      db.prepare(
        "INSERT INTO chat_favorites(id,target_key,kind,contact_id,created_at) VALUES('old',?,'contact',?,3)",
      ).run(`["contact","${merged}"]`, merged);
      setChatFavorite(db, { kind: 'contact', contactId: 'luis' }, true, now);
      expect(sorted(conversationsOfFavorites(db, accounts))).toEqual({
        // t-ana holds Ana and Luis and is listed once.
        [gmail]: ['t-ana', 't-luis'],
        [slack]: [identity(db, 'slack:dm')],
        [whatsapp]: [],
      });
      expect(
        sorted(
          conversationsOfFavorites(
            db,
            accounts.filter((a) => a.id === gmail),
          ),
        ),
      ).toEqual({
        [gmail]: ['t-ana', 't-luis'],
      });
      expect(conversationsOfFavorites(db, []).size).toBe(0);
      // A hidden Favorite leaves the membership, as it leaves People › Favorites and the popup's count.
      setContactHidden(db, 'luis', true, now);
      expect(favoriteContactIds(db)).toEqual([ana]);
      expect(listPeopleFavoritesPage(db, { limit: 1 }).total).toBe(1);
      expect(sorted(conversationsOfFavorites(db, accounts))).toEqual({
        [gmail]: ['t-ana'],
        [slack]: [identity(db, 'slack:dm')],
        [whatsapp]: [],
      });
    } finally {
      db.close();
    }
  });

  // The Favorites read is the membership, then one set statement from the Favorites' identities; like the one-Contact
  // read, it seeks each message by its key and never walks an account's records or messages.
  it('reads the Favorites in one set statement that never walks a message table', () => {
    const db = open(':memory:');
    try {
      const accounts = INBOX_FEED_SOURCES.map((source) => ({
        id: ensureSourceAccount(db, source, `${source}-1`).id,
        source,
      }));
      const now = Date.now();
      db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('f1','F',?,?)").run(now, now);
      setChatFavorite(db, { kind: 'contact', contactId: 'f1' }, true, now);
      const prepare = db.prepare.bind(db),
        sql: string[] = [];
      const spy = vi.spyOn(db, 'prepare').mockImplementation((text) => {
        sql.push(text);
        return prepare(text);
      });
      conversationsOfFavorites(db, accounts);
      spy.mockRestore();
      const sets = sql.filter((text) => text.includes('held AS MATERIALIZED'));
      expect(sets).toHaveLength(1);
      expect(sql.filter((text) => !sets.includes(text) && !text.startsWith('SELECT c.id FROM contacts c'))).toEqual([]);
      const binds = new Array<string>((sets[0]!.match(/\?/g) ?? []).length).fill('x');
      binds[0] = '["f1"]';
      const plan = (prepare(`EXPLAIN QUERY PLAN ${sets[0]}`).all(...binds) as Array<{ detail: string }>).map(
        (row) => row.detail,
      );
      expect(plan.filter((row) => /^SEARCH m USING INDEX \w+ \(record_id=\?\)$/.test(row))).toHaveLength(
        INBOX_FEED_SOURCES.length,
      );
      expect(plan.filter((row) => /^SCAN (m|r|p)\b/.test(row))).toEqual([]);
    } finally {
      db.close();
    }
  });

  // TODOS.md: an EXISTS per record for a Contact filter costs 180-280 ms over 44,230 records. The set is read from the
  // Contact's identities and seeks each message by its key; no statement walks an account's records or messages.
  it("reads from the Contact's identities and never walks a message table", () => {
    const db = open(':memory:');
    try {
      const accounts = INBOX_FEED_SOURCES.map((source) => ({
        id: ensureSourceAccount(db, source, `${source}-1`).id,
        source,
      }));
      const prepare = db.prepare.bind(db),
        sql: string[] = [];
      const spy = vi.spyOn(db, 'prepare').mockImplementation((text) => {
        sql.push(text);
        return prepare(text);
      });
      conversationsOfContact(db, 'c1', accounts);
      spy.mockRestore();
      expect(sql).toHaveLength(1);
      const binds = new Array<string>((sql[0]!.match(/\?/g) ?? []).length).fill('x');
      const plan = (prepare(`EXPLAIN QUERY PLAN ${sql[0]}`).all(...binds) as Array<{ detail: string }>).map(
        (row) => row.detail,
      );
      expect(plan).toContain('SEARCH i USING COVERING INDEX contact_identity_holders_contact (contact_id=?)');
      expect(plan.filter((row) => /^SEARCH m USING INDEX \w+ \(record_id=\?\)$/.test(row))).toHaveLength(
        INBOX_FEED_SOURCES.length,
      );
      expect(plan.filter((row) => /^SCAN (m|r|p)\b/.test(row))).toEqual([]);
    } finally {
      db.close();
    }
  });
});
