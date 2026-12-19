/** Test-only source storage. Never registered by production. */
import type { Db } from '../../db';
import { type SourceRecord } from '../../db/source/sourceRecords';
import { canonical } from '../../source/fingerprint';
import {
  requireSource,
  teamsSourcePayload,
  type SourceKind,
  type SourcePayload,
  type SnapshotScope,
} from '../../source/contract';
import type { SourceRepository, StoredSource } from '../../db/source/sourceRepository';
import { createHash } from 'node:crypto';
import { allDayKey } from '../../shared/web/allDayDate';
/** A deterministic `note:<uuid>` for a fixture key. */
export function fixtureNoteKey(key: string): string {
  const h = createHash('sha256').update(key).digest('hex');
  return `note:${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
/** The Slack timestamp fixturePayload(key, 'slack') uses; its native key is `message:D1:<ts>`. */
export function fixtureSlackTs(key: string): string {
  const n = parseInt(createHash('sha256').update(key).digest('hex').slice(0, 8), 16) % 100_000_000;
  return `${1_700_000_000 + n}.000100`;
}
export const FIXTURE_OBSIDIAN_ACCOUNT_KEY = 'obsidian:/fixture/vault';
export function fixturePayload(nativeKey = 'a', source: SourceKind = 'gmail'): SourcePayload {
  const base = {
    nativeKey,
    context: 'work' as const,
    title: 'Subject',
    timestamp: 100,
    body: 'Hello world',
    bodyFormat: 'text' as const,
    bodyStatus: 'ok' as const,
  };
  const mail = {
    messageId: nativeKey,
    threadId: null,
    sentAt: 100,
    receivedAt: 100,
    participants: [{ role: 'to' as const, kind: 'email' as const, value: 'a@example.test' }],
  };
  switch (source) {
    case 'gmail':
      return { ...base, ...mail, source, labels: ['INBOX'], headers: [], attachments: [] };
    case 'outlook-mail':
      return {
        ...base,
        ...mail,
        source,
        internetMessageId: null,
        folder: { id: 'f-inbox', role: 'inbox', name: 'Inbox', held: true },
        isRead: true,
        flagged: false,
        isDraft: false,
        categories: [],
        headers: [],
        attachments: [],
        onBehalfOf: null,
        replyTo: [],
      };
    case 'apple-mail':
      return {
        ...base,
        ...mail,
        source,
        mailboxKey: 'inbox',
        storeKey: 'local',
        rfcMessageId: null,
        sourceMessageId: '1',
        flags: 0,
        read: false,
        flagged: false,
        headers: [],
        attachments: [],
        attachmentCoverage: 'complete',
      };
    case 'imessage':
      return {
        ...base,
        source,
        rowId: 1,
        chatKey: 'chat',
        chat: {
          rowId: 1,
          identifier: '+15555550100',
          name: '',
          isGroup: false,
          service: 'iMessage',
          members: [{ handle: '+15555550100', kind: 'phone', value: '+15555550100' }],
        },
        participants: [
          { role: 'sender', self: false, handle: { handle: '+15555550100', kind: 'phone', value: '+15555550100' } },
          { role: 'to', self: true, handle: null },
        ],
        direction: 'incoming',
        service: 'iMessage',
        receivingHandle: null,
        replyToGuid: null,
        threadOriginatorGuid: null,
        attachments: [],
        reactions: [],
      };
    case 'apple-notes':
      return {
        ...base,
        source,
        storeEpoch: 'fixture-store',
        accountKey: 'fixture-account',
        folderKey: null,
        folderName: null,
        folderParentKey: null,
        pinned: false,
        createdAt: 100,
        modifiedAt: 100,
      };
    case 'apple-calendar':
      return {
        ...base,
        source,
        accountKey: 'calendar-account:fixture',
        externalId: nativeKey,
        occurrenceKey: '100',
        eventIdentifier: null,
        calendarId: 'cal-1',
        calendar: { title: 'Calendar', kind: 'caldav', immutable: false, subscribed: false },
        status: 'confirmed',
        cancelledAt: null,
        availability: 'busy',
        detached: false,
        seriesId: null,
        originalStart: null,
        series: null,
        start: { instant: 100, date: null, timeZone: 'UTC' },
        end: { instant: 200, date: null, timeZone: 'UTC' },
        allDay: false,
        floating: false,
        location: null,
        structuredLocation: null,
        createdAt: 100,
        modifiedAt: 100,
        participants: [
          {
            role: 'organizer',
            address: 'mailto:a@example.test',
            value: 'a@example.test',
            name: null,
            self: false,
            resource: false,
            participantStatus: 'accepted',
            participantRole: 'chair',
            participantType: 'person',
          },
        ],
      };
    case 'apple-contacts':
      return {
        ...base,
        source,
        cardVersion: 1,
        displayName: 'Person',
        modifiedAt: null,
        identifiers: [],
        fields: {
          givenName: 'Person',
          middleName: '',
          familyName: '',
          namePrefix: '',
          nameSuffix: '',
          nickname: '',
          organization: '',
          jobTitle: '',
          department: '',
          birthday: null,
          urls: [],
          postalAddresses: [],
          socialProfiles: [],
          instantMessages: [],
          relations: [],
          dates: [],
        },
      };
    case 'google-calendar':
      return {
        ...base,
        source,
        calendarId: 'primary',
        eventId: nativeKey,
        calendar: { summary: 'Calendar', timeZone: 'UTC', accessRole: 'owner', primary: true },
        icalUid: null,
        status: 'confirmed',
        cancelledAt: null,
        eventType: 'default',
        seriesId: null,
        originalStart: null,
        series: null,
        start: { instant: 100, date: null, timeZone: 'UTC' },
        end: { instant: 200, date: null, timeZone: 'UTC' },
        allDay: false,
        location: null,
        conference: null,
        transparency: null,
        visibility: null,
        attendeesOmitted: false,
        createdAt: 100,
        updatedAt: 100,
        participants: [
          {
            role: 'organizer',
            email: 'a@example.test',
            value: 'a@example.test',
            name: null,
            self: false,
            resource: false,
            optional: false,
            responseStatus: null,
            comment: null,
            additionalGuests: null,
          },
        ],
        attachments: [],
      };
    case 'whatsapp': {
      const chatKey = '14155552671@s.whatsapp.net';
      const ana = { jid: chatKey, kind: 'phone' as const, value: '+14155552671', name: 'Ana' };
      const me = { jid: '14155552699@s.whatsapp.net', kind: 'phone' as const, value: '+14155552699', name: null };
      return {
        ...base,
        source,
        context: 'personal',
        nativeKey: JSON.stringify([chatKey, nativeKey]),
        chatKey,
        messageId: nativeKey,
        chat: { kind: 'direct', name: 'Ana', members: [ana] },
        participants: [
          { role: 'sender', self: false, party: ana },
          { role: 'to', self: true, party: me },
        ],
        direction: 'incoming',
        quotedMessageId: null,
        forwarded: false,
        editedAt: null,
        deleted: null,
        attachments: [],
        reactions: [],
      };
    }
    case 'obsidian': {
      const title = nativeKey.replace(/[/:]/g, '-');
      return {
        ...base,
        source,
        context: 'ambiguous',
        nativeKey: fixtureNoteKey(nativeKey),
        accountKey: FIXTURE_OBSIDIAN_ACCOUNT_KEY,
        path: `Notes/${title}.md`,
        folder: 'Notes',
        title,
        createdAt: 100,
        modifiedAt: 100,
        noteDate: '2026-09-01',
        dateSource: 'property',
        timestamp: allDayKey('2026-09-01'),
        properties: [{ name: 'date', type: 'date', value: '2026-09-01' }],
        propertiesState: 'ok',
        tags: [{ tag: 'project', origin: 'body' }],
        links: [],
        removedAt: null,
        removedReason: null,
        body: '---\ndate: 2026-09-01\n---\nHello world #project',
        bodyFormat: 'markdown',
      };
    }
    case 'slack': {
      // A Slack DM from Ana, at a timestamp derived from the fixture key.
      const team = 'T0FIXTURE';
      const ts = fixtureSlackTs(nativeKey);
      const ana = { userId: 'U1ANA', value: `slack:${team}:U1ANA`, name: 'Ana', bot: false };
      const me = { userId: 'U0ME', value: `slack:${team}:U0ME`, name: null, bot: false };
      return {
        ...base,
        source,
        type: 'message',
        nativeKey: `message:D1:${ts}`,
        teamId: team,
        conversationId: 'D1',
        conversation: { kind: 'im', name: 'Ana', members: [ana] },
        ts,
        threadTs: null,
        replyCount: 0,
        sender: ana,
        participants: [
          { role: 'sender', self: false, party: ana },
          { role: 'to', self: true, party: me },
        ],
        direction: 'incoming',
        system: false,
        subtype: null,
        mentionsSelf: false,
        editedAt: null,
        attachments: [],
        reactions: [],
      };
    }
    case 'teams':
      // A Teams direct message from Ana, keyed by the fixture key.
      return teamsSourcePayload(
        { id: '19:fixture-direct', kind: 'direct', teamId: null, name: 'Ana' },
        {
          id: nativeKey,
          conversation: '19:fixture-direct',
          author: 'member-ana',
          body: base.body,
          sentAt: base.timestamp,
          revision: 1,
          parent: null,
          deleted: false,
          mentions: [],
          files: [],
          reactions: [],
        },
      );
    case 'google-contacts':
      return {
        ...base,
        source,
        nativeKey: `people/${nativeKey}`,
        cardVersion: 1,
        displayName: 'Person',
        modifiedAt: null,
        etag: null,
        metadata: {},
        identifiers: [],
        fields: {},
      };
    case 'google-drive':
      return {
        ...base,
        source,
        body: '',
        bodyStatus: 'not-downloaded',
        nativeKey,
        fileId: nativeKey,
        mimeType: 'application/vnd.google-apps.document',
        description: 'Fixture description',
        ownerNames: ['Fixture Owner'],
        ownerEmails: ['owner@example.test'],
        parentIds: [],
        parentNames: [],
        createdAt: 100,
        modifiedAt: 100,
        size: null,
        webViewLink: `https://drive.google.com/file/d/${nativeKey}/view`,
      };
  }
}
export function fixtureRepository(
  db: Db,
  source: SourceKind = 'gmail',
  policy: 'per-page' | 'on-complete' = 'per-page',
): SourceRepository {
  db.exec(`CREATE TABLE IF NOT EXISTS fixture_source(record_id TEXT PRIMARY KEY REFERENCES source_records(id),account_id TEXT NOT NULL, timestamp INTEGER, value_json TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS fixture_source_scope ON fixture_source(account_id,timestamp,record_id);
 CREATE TABLE IF NOT EXISTS fixture_projection(record_id TEXT PRIMARY KEY,value_json TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS fixture_identity(account_id TEXT PRIMARY KEY,value_json TEXT NOT NULL);`);
  return {
    source,
    publicationPolicy: policy,
    write(db, record, value) {
      db.prepare(
        'INSERT INTO fixture_source VALUES(?,?,?,?) ON CONFLICT(record_id) DO UPDATE SET timestamp=excluded.timestamp,value_json=excluded.value_json',
      ).run(record.id, record.account_id, value.payload.timestamp, canonical(value));
    },
    readStored(db, record) {
      const row = db.prepare('SELECT value_json FROM fixture_source WHERE record_id=?').get(record.id) as
        | {
            value_json: string;
          }
        | undefined;
      return row ? (JSON.parse(row.value_json) as StoredSource) : undefined;
    },
    remove(db, record) {
      db.prepare('DELETE FROM fixture_source WHERE record_id=?').run(record.id);
    },
    validateScope(scope: SnapshotScope) {
      requireSource(scope.kind === 'account' || scope.version === 1, 'unsupported-scope');
    },
    enumerateScope(db, account, scope, after, limit) {
      return db
        .prepare(
          `SELECT r.* FROM source_records r JOIN fixture_source f ON f.record_id=r.id WHERE r.account_id=? AND r.id>? ${scope.kind === 'time' ? 'AND f.timestamp>=? AND f.timestamp<?' : ''} ORDER BY r.id LIMIT ?`,
        )
        .all(account, after, ...(scope.kind === 'time' ? [scope.start, scope.end] : []), limit) as SourceRecord[];
    },
    prepareSnapshot(values) {
      return values
        .flatMap((v) => (v.payload.source === 'apple-contacts' ? v.payload.identifiers.map((i) => i.value) : []))
        .sort();
    },
    publishSnapshot(db, account, _values, prepared) {
      db.prepare(
        'INSERT INTO fixture_identity VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET value_json=excluded.value_json',
      ).run(account, canonical(prepared));
    },
  };
}
