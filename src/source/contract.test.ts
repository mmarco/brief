import { describe, it, expect } from 'vitest';
import {
  assertJson,
  validateScope,
  BODY_STATES,
  SOURCE_KINDS,
  validateEnvelope,
  validatePayload,
  type SourceEnvelope,
  type SourcePayload,
} from './contract';
import { fixturePayload } from '../index/testing/sourceFixture';
import { allDayKey } from '../shared/web/allDayDate';
import { sourceRepository } from '../db/source/sourceRepository';
import type { Connector } from '../connectors/types';
const envelope = (payload: SourcePayload): SourceEnvelope => ({
  contractVersion: 1,
  source: payload.source,
  accountId: 'a',
  streamId: 's',
  ingestionOperationId: 'op',
  generation: 1,
  batchId: 'b',
  sequence: 0,
  checkpoint: null,
  type: 'batch',
  terminal: false,
  mutations: [{ type: 'upsert', payload }],
});
describe('source boundary', () => {
  for (const source of SOURCE_KINDS)
    it(`validates and clones ${source}`, () => {
      const e = envelope(fixturePayload('a', source));
      expect(() => validateEnvelope(structuredClone(e), { id: 'a', source })).not.toThrow();
    });
  it('rejects version, account, role, native object, timestamp and clean-body bypass', () => {
    const e = envelope(fixturePayload());
    const account = { id: 'a', source: 'gmail' as const };
    for (const bad of [
      { ...e, contractVersion: 2 },
      { ...e, accountId: 'b' },
      { ...e, checkpoint: new Date() },
      { ...e, mutations: [{ type: 'upsert', payload: { ...fixturePayload(), timestamp: NaN } }] },
      {
        ...e,
        mutations: [
          {
            type: 'upsert',
            payload: { ...fixturePayload(), participants: [{ role: 'organizer', kind: 'email', value: 'x' }] },
          },
        ],
      },
      { ...e, mutations: [{ type: 'upsert', payload: { ...fixturePayload(), bodyMd: 'trusted' } }] },
    ])
      expect(() => validateEnvelope(bad, account)).toThrow();
  });
  it('supports all states and privacy contexts, rejects unregistered repositories', () => {
    for (const bodyStatus of BODY_STATES)
      for (const context of ['personal', 'work', 'ambiguous'])
        expect(() => validatePayload({ ...fixturePayload(), bodyStatus, context }, 'gmail')).not.toThrow();
    expect(() => sourceRepository({}, 'gmail')).toThrow('unregistered-source');
  });
  it('preserves typed narrowing and the legacy default', () => {
    const payload = fixturePayload();
    if (payload.source === 'gmail') {
      expect(payload.labels).toEqual(['INBOX']);
      // @ts-expect-error Gmail cannot acquire calendar-only fields through narrowing.
      void payload.occurrenceKey;
    }
    type SourceBatch =
      Awaited<ReturnType<Connector<SourceEnvelope>['backfill']>> extends AsyncIterable<infer T> ? T : never;
    const proof: SourceBatch extends SourceEnvelope ? true : false = true;
    expect(proof).toBe(true);
  });
});

it('bounds checkpoint bytes and JSON nesting before any ingestion', () => {
  const e = envelope(fixturePayload());
  const account = { id: 'a', source: 'gmail' as const };
  expect(() => validateEnvelope({ ...e, checkpoint: 'x'.repeat(65534) }, account)).not.toThrow();
  expect(() => validateEnvelope({ ...e, checkpoint: 'x'.repeat(65535) }, account)).toThrow('checkpoint-limit');
  expect(() => validateEnvelope({ ...e, checkpoint: 'é'.repeat(32768) }, account)).toThrow('checkpoint-limit');
  let nested: unknown = null;
  for (let n = 0; n < 32; n++) nested = [nested];
  expect(() => assertJson(nested)).not.toThrow();
  expect(() => assertJson([nested])).toThrow('json-depth');
  for (const value of [undefined, Infinity, new Map(), Object.create(null)]) expect(() => assertJson(value)).toThrow();
});
it('rejects unsupported scopes, invalid envelope tags, sequences and snapshot authority', () => {
  for (const scope of [
    { kind: 'time', version: 2, start: 0, end: 1 },
    { kind: 'time', version: 1, start: 1, end: 1 },
    { kind: 'time', version: 1, start: 2, end: 1 },
  ])
    expect(() => validateScope(scope)).toThrow();
  const e = envelope(fixturePayload());
  const account = { id: 'a', source: 'gmail' as const };
  for (const invalid of [
    { ...e, sequence: -1 },
    { ...e, generation: 0.5 },
    { ...e, type: 'unknown' },
    { ...e, terminal: null },
    {
      ...e,
      type: 'snapshot-complete',
      snapshotId: 's',
      scope: { kind: 'account' },
      pageDigests: [],
      authoritative: false,
    },
    { ...e, type: 'snapshot-page', snapshotId: 's', mutations: [{ type: 'delete', nativeKey: 'a' }] },
  ])
    expect(() => validateEnvelope(invalid, account)).toThrow();
});
it('rejects invalid source-specific fields across the six payload variants', () => {
  const cases = [
    ['gmail', { labels: [1] }],
    ['apple-mail', { storeKey: '' }],
    ['imessage', { direction: 'sideways' }],
    ['apple-notes', { modifiedAt: 8640000000000001 }],
    ['apple-calendar', { end: { instant: 50, date: null, timeZone: 'UTC' } }],
    ['apple-contacts', { identifiers: [{ label: 'home', kind: 'unknown', value: 'x' }] }],
  ] as const;
  for (const [source, fields] of cases)
    expect(() => validatePayload({ ...fixturePayload('a', source), ...fields }, source)).toThrow();
});

it('rejects array-coerced enums at every source boundary', () => {
  for (const context of [['work'], [['personal']], ['ambiguous']])
    expect(() => validatePayload({ ...fixturePayload(), context }, 'gmail')).toThrow('invalid-context');
  for (const source of ['gmail', 'apple-mail'] as const) {
    for (const participant of [
      { role: ['sender'], kind: 'email', value: 'x@example.test' },
      { role: 'sender', kind: [['email']], value: 'x@example.test' },
    ])
      expect(() => validatePayload({ ...fixturePayload('a', source), participants: [participant] }, source)).toThrow();
  }
  // Apple Calendar parties carry EventKit's named enums, not a kind.
  for (const participant of [
    {
      role: ['attendee'],
      address: 'mailto:x@example.test',
      value: 'x@example.test',
      name: null,
      self: false,
      resource: false,
      participantStatus: 'accepted',
      participantRole: 'required',
      participantType: 'person',
    },
    {
      role: 'attendee',
      address: 'mailto:x@example.test',
      value: 'x@example.test',
      name: null,
      self: false,
      resource: false,
      participantStatus: ['accepted'],
      participantRole: 'required',
      participantType: 'person',
    },
  ])
    expect(() =>
      validatePayload({ ...fixturePayload('a', 'apple-calendar'), participants: [participant] }, 'apple-calendar'),
    ).toThrow();
  expect(() =>
    validatePayload(
      {
        ...fixturePayload('a', 'apple-contacts'),
        identifiers: [{ label: 'home', kind: ['phone'], value: '+15555555555' }],
      },
      'apple-contacts',
    ),
  ).toThrow('invalid-identifier');
  for (const policy of [['per-page'], [['on-complete']]]) {
    expect(() =>
      validateEnvelope(
        {
          ...envelope(fixturePayload()),
          type: 'snapshot-begin',
          snapshotId: 'snapshot',
          scope: { kind: 'account' },
          policy,
        },
        { id: 'a', source: 'gmail' },
      ),
    ).toThrow('invalid-policy');
  }
});

it('validates Gmail headers and attachment identity without imposing a file-size cap', () => {
  const attachment = {
    partKey: '1',
    attachmentId: 'provider',
    filename: 'report.pdf',
    mimeType: 'application/pdf',
    disposition: 'attachment',
    contentId: null,
    size: 8 * 1024 ** 3,
    bodyFormat: null,
    charset: null,
    inlineData: null,
  };
  const p = {
    ...fixturePayload(),
    headers: [
      { name: 'X-Trace', value: 'one' },
      { name: 'X-Trace', value: 'two' },
    ],
    attachments: [attachment],
  };
  expect(() => validatePayload(p, 'gmail')).not.toThrow();
  for (const bad of [
    { ...p, headers: [{ name: [], value: 'bad' }] },
    { ...p, attachments: [attachment, attachment] },
    { ...p, attachments: [{ ...attachment, size: -1 }] },
    { ...p, attachments: [{ ...attachment, bodyFormat: ['text'] }] },
  ])
    expect(() => validatePayload(bad, 'gmail')).toThrow();
});

it('validates iMessage chat, participant, attachment and reaction fields and rejects the whole batch on one bad record', () => {
  const base = fixturePayload('a', 'imessage');
  if (base.source !== 'imessage') throw new Error('fixture');
  const attachment = {
    key: 'path:1',
    filename: '~/Library/Messages/Attachments/a/IMG.heic',
    transferName: 'IMG.heic',
    uti: 'public.heic',
    mimeType: 'image/heic',
    size: 12 * 1024 ** 3,
    sticker: false,
    originalPath: '/Users/me/Library/Messages/Attachments/a/IMG.heic',
    missing: false,
  };
  const reaction = { rowId: 9, type: 'love', emoji: '❤️', sender: null, direction: 'outgoing', createdAt: 100 };
  const good = { ...base, attachments: [attachment, { ...attachment, key: 'path:2' }], reactions: [reaction] };
  expect(() => validatePayload(good, 'imessage')).not.toThrow();
  const counterpart = base.participants.find((p) => !p.self)!.handle;
  expect(() =>
    validatePayload(
      {
        ...good,
        direction: 'outgoing',
        participants: [
          { role: 'sender', self: true, handle: null },
          { role: 'to', self: false, handle: counterpart },
        ],
      },
      'imessage',
    ),
  ).not.toThrow();
  const bad: Array<Record<string, unknown>> = [
    { rowId: -1 },
    { rowId: [1] },
    { chatKey: '' },
    { chat: { ...base.chat, isGroup: 'yes' } },
    { chat: { ...base.chat, members: [{ handle: '+1', kind: ['phone'], value: '+1' }] } },
    { direction: 'outgoing' },
    { participants: [] },
    { participants: [{ role: 'to', self: true, handle: { handle: '+1', kind: ['phone'], value: '+1' } }] },
    { attachments: [attachment, attachment] },
    { attachments: [{ ...attachment, size: -1 }] },
    { attachments: [{ ...attachment, missing: 'no' }] },
    { reactions: [{ ...reaction, direction: 'sideways' }] },
    { reactions: [{ ...reaction, createdAt: Number.NaN }] },
    { receivingHandle: ['me'] },
    { bodyMd: 'trusted' },
  ];
  for (const fields of bad)
    expect(() => validatePayload({ ...good, ...fields }, 'imessage'), JSON.stringify(fields)).toThrow();
  const e = envelope(good as SourcePayload);
  const mixed = {
    ...e,
    mutations: [
      ...(e.type === 'batch' ? e.mutations : []),
      { type: 'upsert', payload: { ...good, nativeKey: 'b', rowId: -1 } },
    ],
  };
  expect(() => validateEnvelope(mixed, { id: 'a', source: 'imessage' })).toThrow('invalid-row-id');
});

describe('google-calendar payload', () => {
  const gc = () => fixturePayload('a', 'google-calendar') as Extract<SourcePayload, { source: 'google-calendar' }>;
  it('accepts timed, all-day, cancelled and series occurrences', () => {
    expect(() => validatePayload(gc(), 'google-calendar')).not.toThrow();
    expect(() =>
      validatePayload(
        {
          ...gc(),
          allDay: true,
          timestamp: allDayKey('2026-09-19'),
          start: { instant: null, date: '2026-09-19', timeZone: null },
          end: { instant: null, date: '2026-09-22', timeZone: null },
        },
        'google-calendar',
      ),
    ).not.toThrow();
    // An impossible date is refused as an invalid time, never a thrown RangeError.
    expect(() =>
      validatePayload(
        {
          ...gc(),
          allDay: true,
          timestamp: Date.UTC(2026, 2, 2),
          start: { instant: null, date: '2026-02-30', timeZone: null },
          end: { instant: null, date: '2026-03-02', timeZone: null },
        },
        'google-calendar',
      ),
    ).toThrow('invalid-event-time');
    // An all-day occurrence ordered by a zone's midnight instead of the date key is refused.
    expect(() =>
      validatePayload(
        {
          ...gc(),
          allDay: true,
          timestamp: Date.parse('2026-09-19T04:00:00Z'),
          start: { instant: null, date: '2026-09-19', timeZone: null },
          end: { instant: null, date: '2026-09-22', timeZone: null },
        },
        'google-calendar',
      ),
    ).toThrow('invalid-event-time');
    expect(() => validatePayload({ ...gc(), status: 'cancelled', cancelledAt: 500 }, 'google-calendar')).not.toThrow();
    expect(() =>
      validatePayload(
        {
          ...gc(),
          seriesId: 's',
          originalStart: '2026-09-19T10:00:00Z',
          series: { state: 'fetched', recurrence: ['RRULE:FREQ=WEEKLY'], updatedAt: 1 },
        },
        'google-calendar',
      ),
    ).not.toThrow();
    expect(() =>
      validatePayload(
        { ...gc(), seriesId: 's', originalStart: null, series: { state: 'unavailable' } },
        'google-calendar',
      ),
    ).not.toThrow();
  });
  it('rejects malformed occurrences', () => {
    const participant = gc().participants[0]!;
    const cases: Array<Record<string, unknown>> = [
      { status: 'moved' },
      { status: ['confirmed'] },
      { status: 'cancelled', cancelledAt: null },
      { cancelledAt: 5 },
      { start: { instant: 100, date: '2026-09-19', timeZone: null } },
      { start: { instant: null, date: null, timeZone: null } },
      { allDay: true },
      {
        allDay: true,
        start: { instant: null, date: '19/09/2026', timeZone: null },
        end: { instant: null, date: '2026-09-20', timeZone: null },
      },
      { start: { instant: 300, date: null, timeZone: 'UTC' } },
      { timestamp: null },
      { bodyMd: 'trusted' },
      { participants: [{ ...participant, role: 'sender' }] },
      { participants: [{ ...participant, value: 'Other@example.test' }] },
      { participants: [{ ...participant, self: 'yes' }] },
      { participants: [{ ...participant, additionalGuests: -1 }] },
      { attachments: [{ title: 'Doc', url: '', mimeType: null, fileId: null }] },
      { seriesId: 's', series: null },
      { series: { state: 'unavailable' } },
      { series: { state: 'fetched', recurrence: [1], updatedAt: null }, seriesId: 's' },
      { calendarId: '' },
      { calendar: { summary: 'x', timeZone: null, accessRole: 'owner', primary: 'yes' } },
      { conference: { name: null, uri: '' } },
    ];
    for (const fields of cases)
      expect(() => validatePayload({ ...gc(), ...fields }, 'google-calendar'), JSON.stringify(fields)).toThrow();
  });
  it('rejects the whole batch when one occurrence is malformed', () => {
    const e = envelope(gc()) as Extract<SourceEnvelope, { type: 'batch' }>;
    const bad = {
      ...e,
      mutations: [...e.mutations, { type: 'upsert' as const, payload: { ...gc(), nativeKey: 'b', status: 'moved' } }],
    };
    expect(() => validateEnvelope(bad, { id: 'a', source: 'google-calendar' })).toThrow('invalid-event-status');
  });
});

describe('obsidian payload', () => {
  const note = () => fixturePayload('a', 'obsidian') as Extract<SourcePayload, { source: 'obsidian' }>;
  it('accepts a note at the vault root, removed notes and every date source', () => {
    expect(() => validatePayload(note(), 'obsidian')).not.toThrow();
    expect(() => validatePayload({ ...note(), path: 'a.md', folder: '', title: 'a' }, 'obsidian')).not.toThrow();
    expect(() =>
      validatePayload({ ...note(), path: 'Ünïcode/Café Notes.MD', folder: 'Ünïcode', title: 'Café Notes' }, 'obsidian'),
    ).not.toThrow();
    for (const removedReason of ['missing', 'excluded'] as const)
      expect(() => validatePayload({ ...note(), removedAt: 500, removedReason }, 'obsidian')).not.toThrow();
    for (const dateSource of ['property', 'inline-field', 'file-name', 'modified'] as const)
      expect(() => validatePayload({ ...note(), dateSource }, 'obsidian')).not.toThrow();
    expect(() => validatePayload({ ...note(), properties: [], propertiesState: 'invalid' }, 'obsidian')).not.toThrow();
  });
  it('keeps the markdown body format to Obsidian', () => {
    expect(() => validatePayload({ ...note(), bodyFormat: 'text' }, 'obsidian')).toThrow('invalid-format');
    expect(() =>
      validatePayload({ ...fixturePayload('a', 'apple-notes'), bodyFormat: 'markdown' }, 'apple-notes'),
    ).toThrow('invalid-format');
  });
  it('rejects malformed notes', () => {
    const cases: Array<Record<string, unknown>> = [
      { nativeKey: 'Notes/a.md' },
      { accountKey: 'vault' },
      { path: '/abs/a.md', folder: '/abs' },
      { path: 'Notes/a.txt' },
      { path: '.obsidian/a.md', folder: '.obsidian' },
      { path: 'Notes/../a.md', folder: 'Notes/..' },
      { path: 'Notes/a.md'.normalize('NFD').replace('a.md', 'é.md').normalize('NFD'), title: 'é'.normalize('NFD') },
      { folder: 'Other' },
      { title: 'Other' },
      { noteDate: '2026-02-30', timestamp: Date.UTC(2026, 2, 2) },
      { noteDate: '2026-09' },
      { timestamp: Date.UTC(2026, 8, 1, 4) },
      { dateSource: 'guess' },
      { dateSource: ['property'] },
      { propertiesState: 'broken' },
      { propertiesState: 'none' },
      {
        properties: [
          { name: 'a', type: 'text', value: 'x' },
          { name: 'a', type: 'text', value: 'y' },
        ],
      },
      { properties: [{ name: 'a', type: 'uuid', value: 'x' }] },
      { tags: [{ tag: '', origin: 'body' }] },
      { tags: [{ tag: 'x', origin: 'yaml' }] },
      { links: [{ target: '', subpath: null, display: null, embed: false, origin: 'body' }] },
      { links: [{ target: 'x', subpath: null, display: null, embed: 'no', origin: 'body' }] },
      { removedAt: 500, removedReason: null },
      { removedAt: null, removedReason: 'missing' },
      { removedAt: 500, removedReason: 'deleted' },
      { participants: undefined, bodyMd: 'trusted' },
    ];
    for (const fields of cases)
      expect(() => validatePayload({ ...note(), ...fields }, 'obsidian'), JSON.stringify(fields)).toThrow();
  });
});

// Value: protects=set-aside items travel with their page and only in a known form; fails_when=an unknown kind, an empty
// key or a code of another scope passes, or an envelope without the fields stops passing;
// why_new=make-source-imports-resilient 1.6 (D4); seam=none
describe('the set-aside fields of a batch', () => {
  const account = { id: 'a', source: 'gmail' as const };
  const code = 'outlook-mail-conversation-unavailable';
  const base = envelope(fixturePayload());
  const failure = (value: unknown): string | undefined => {
    try {
      validateEnvelope(value, account);
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  };

  it('accepts a batch with setAside and restored', () => {
    const e = {
      ...base,
      setAside: [
        { kind: 'message', key: 'm-1', code },
        { kind: 'thread', key: 't-1', containerKey: 'inbox', code },
      ],
      restored: [{ kind: 'message', key: 'm-0' }],
    };
    expect(failure(structuredClone(e))).toBeUndefined();
  });

  it('accepts a batch without the fields, as before', () => {
    expect(failure(structuredClone(base))).toBeUndefined();
    expect(failure({ ...base, setAside: [], restored: [] })).toBeUndefined();
  });

  it('refuses an unknown kind, an empty key, an empty container or a code that is not of scope item', () => {
    for (const bad of [
      { ...base, setAside: [{ kind: 'page', key: 'm-1', code }] },
      { ...base, setAside: [{ kind: 'message', key: '', code }] },
      { ...base, setAside: [{ kind: 'message', key: 'm-1', containerKey: '', code }] },
      { ...base, setAside: [{ kind: 'message', key: 'm-1', code: 'outlook-mail-unavailable' }] },
      { ...base, setAside: [{ kind: 'message', key: 'm-1', code: 'sign-in-needed' }] },
      { ...base, setAside: [{ kind: 'message', key: 'm-1', code: 'no-such-code' }] },
      { ...base, setAside: [{ kind: 'message', key: 'm-1' }] },
      { ...base, setAside: 'm-1' },
      { ...base, restored: [{ kind: 'nope', key: 'm-1' }] },
      { ...base, restored: [{ kind: 'message', key: '' }] },
      { ...base, restored: [null] },
    ])
      expect(failure(bad)).toBe('invalid-mutation');
  });

  it('refuses the fields on an envelope that is not a batch', () => {
    const page = {
      ...base,
      type: 'snapshot-page',
      snapshotId: 'snap',
      setAside: [{ kind: 'message', key: 'm', code }],
    };
    expect(failure(page)).toBe('invalid-mutation');
  });
});
