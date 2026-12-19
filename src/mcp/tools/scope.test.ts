import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import {
  dropPlaceholders,
  ignoredFields,
  recordScopeOf,
  resolveToolScope,
  UNKNOWN_CONTACT,
  UNKNOWN_REPLY_THREAD,
  withoutNulls,
} from './scope';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

describe('null and placeholder filters (broaden-ask-tools)', () => {
  it('reads a null member as not given', () => {
    expect(withoutNulls({ query: 'x', contactId: null, mediaKind: null, k: 3 })).toEqual({ query: 'x', k: 3 });
  });

  it.each(['', ' ', '-', 'none', 'NONE', 'null', 'undefined', 'any', 'all', '*', ' None '])(
    'drops the placeholder contactId %j',
    (contactId) => {
      expect(dropPlaceholders({ query: 'x', contactId })).toEqual({ args: { query: 'x' }, ignored: ['contactId'] });
    },
  );

  it('drops role "any" without a Contact, after dropping a placeholder Contact', () => {
    // The 2026-10-03 call shape.
    expect(dropPlaceholders({ contactId: 'none', role: 'any', mediaKind: 'other' })).toEqual({
      args: { mediaKind: 'other' },
      ignored: ['contactId', 'role'],
    });
  });

  it('keeps a real Contact ID, a narrowing role and every media kind', () => {
    expect(dropPlaceholders({ contactId: 'c-123', role: 'any' })).toEqual({
      args: { contactId: 'c-123', role: 'any' },
      ignored: [],
    });
    expect(dropPlaceholders({ role: 'sender' })).toEqual({ args: { role: 'sender' }, ignored: [] });
    expect(dropPlaceholders({ mediaKind: 'other', role: undefined })).toEqual({
      args: { mediaKind: 'other', role: undefined },
      ignored: [],
    });
  });

  it('echoes ignored arguments only when there are some', () => {
    expect(ignoredFields([])).toEqual({});
    expect(ignoredFields(['contactId'])).toEqual({
      ignored: ['contactId'],
      ignoredNote: expect.stringContaining('not filters'),
    });
  });

  it('names contactId and what to do instead for an unknown Contact, never "try again"', () => {
    const out = resolveToolScope(db, { contactId: 'c-unknown' }, 'UTC', 'list');
    expect(out).toEqual({ error: UNKNOWN_CONTACT('list') });
    expect(UNKNOWN_CONTACT('list')).toMatch(/Omit contactId to list every record.*find_people/);
    expect(UNKNOWN_CONTACT('search')).not.toMatch(/try again/i);
  });

  it('refuses a narrowing role without a Contact, saying to omit it', () => {
    expect(resolveToolScope(db, { role: 'sender' }, 'UTC')).toEqual({
      error: expect.stringMatching(/^role: needs a contactId, group or relationship; omit role/),
    });
  });

  // Value: protects=brief-mcp-tools "Optional filters accept absence" for the attention filters; fails_when=false narrows, a placeholder chain selects one, or unread does not imply inbox; why_new=add-ask-attention-filters; seam=none
  it('drops false attention filters and a placeholder replyThreadId, and keeps true ones and a real chain', () => {
    expect(dropPlaceholders({ inbox: false, unread: false, mentionsMe: false, replyThreadId: ' none ' })).toEqual({
      args: {},
      ignored: ['replyThreadId', 'inbox', 'unread', 'mentionsMe'],
    });
    expect(dropPlaceholders({ unread: true, mentionsMe: true, replyThreadId: 'rt:0123456789abcdef' })).toEqual({
      args: { unread: true, mentionsMe: true, replyThreadId: 'rt:0123456789abcdef' },
      ignored: [],
    });
    // unread without dates takes Ask's default window: local midnight 30 days before today.
    expect(
      resolveToolScope(db, { unread: true, mentionsMe: true }, 'UTC', 'list', Date.parse('2026-09-22T14:00:00Z')),
    ).toEqual({
      inbox: true,
      unread: true,
      mentionsMe: true,
      defaultWindow: true,
      unreadDay: 'UTC/2026-08-24',
      to: Date.parse('2026-09-23T00:00:00Z'),
      allDayTo: Date.parse('2026-09-23T00:00:00Z'),
      from: Date.parse('2026-08-24T00:00:00Z'),
      allDayFrom: Date.parse('2026-08-24T00:00:00Z'),
    });
    expect(resolveToolScope(db, { inbox: true, mentionsMe: true }, 'UTC', 'list')).toEqual({
      inbox: true,
      mentionsMe: true,
    });
    expect(resolveToolScope(db, { replyThreadId: 'rt:0123456789abcdef' }, 'UTC', 'list')).toEqual({
      error: UNKNOWN_REPLY_THREAD,
    });
    expect(UNKNOWN_REPLY_THREAD).toMatch(/^replyThreadId: .*Omit replyThreadId.*Slack record/);
    // No clock crosses with the scope, unread included.
    expect(recordScopeOf({ inbox: true, unread: true })).toEqual({ inbox: true, unread: true });
    expect(recordScopeOf({ inbox: true })).toEqual({ inbox: true });
  });
});
