import { describe, expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import {
  MAX_LIMIT,
  MalformedCursorError,
  decodeCursor,
  encodeCursor,
  canonicalListScope,
  sameListScope,
  encodeScopedListCursor,
  decodeScopedListCursor,
} from './_cursor.js';

describe('cursor helpers (_cursor.ts)', () => {
  test('round-trip preserves timestamp and id', () => {
    const c = encodeCursor(1700000000000, 'gmail:abc:123');
    expect(decodeCursor(c)).toEqual({
      timestamp: 1700000000000,
      id: 'gmail:abc:123',
    });
  });

  test('id with embedded pipes round-trips correctly', () => {
    // We split on the FIRST pipe; ids may contain pipes.
    const c = encodeCursor(42, 'a|b|c');
    expect(decodeCursor(c)).toEqual({ timestamp: 42, id: 'a|b|c' });
  });

  test('decodeCursor rejects malformed input', () => {
    expect(() => decodeCursor('')).toThrow(MalformedCursorError);
    expect(() => decodeCursor('no-pipe')).toThrow(MalformedCursorError);
    expect(() => decodeCursor('|missing-ts')).toThrow(MalformedCursorError);
    expect(() => decodeCursor('1234|')).toThrow(MalformedCursorError);
    expect(() => decodeCursor('notanumber|id')).toThrow(MalformedCursorError);
  });

  test('MAX_LIMIT is the IPC trust-boundary cap', () => {
    expect(MAX_LIMIT).toBe(1000);
  });

  test('scoped list cursor retains filters and keyset position', () => {
    const scope = {
      sources: ['whatsapp' as const, 'gmail' as const, 'gmail' as const],
      from: 100,
      allDayFrom: 1,
      contactId: 'contact:1',
      role: 'sender' as const,
      mediaKind: 'image' as const,
    };
    const encoded = encodeScopedListCursor({ timestamp: 200, id: 'gmail:a|b', scope });
    expect(decodeScopedListCursor(encoded)).toEqual({
      timestamp: 200,
      id: 'gmail:a|b',
      scope: canonicalListScope(scope),
    });
    expect(
      sameListScope(scope, {
        sources: ['gmail', 'whatsapp'],
        from: 100,
        allDayFrom: 1,
        contactId: 'contact:1',
        role: 'sender',
        mediaKind: 'image',
      }),
    ).toBe(true);
    expect(sameListScope(scope, { ...scope, mediaKind: 'video' })).toBe(false);
  });

  // Value: protects=brief-mcp-tools "Listing continuations preserve scope" for the attention filters: a version 3 cursor binds the reply chain and the flags, unread implies inbox, and false or absent flags compare equal; fails_when=a flag is dropped from the cursor or a false flag reads as a change; why_new=add-ask-attention-filters; seam=none
  test('binds the reply chain, inbox, unread and mentionsMe (version 3)', () => {
    const scope = {
      sources: ['slack' as const],
      replyThreadKey: 'rt:0123456789abcdef',
      unread: true,
      mentionsMe: true,
    };
    const decoded = decodeScopedListCursor(encodeScopedListCursor({ timestamp: 5, id: 'x', scope }));
    expect(decoded.scope).toEqual({
      sources: ['slack'],
      replyThreadKey: 'rt:0123456789abcdef',
      inbox: true,
      unread: true,
      mentionsMe: true,
    });
    expect(sameListScope(decoded.scope, scope)).toBe(true);
    expect(sameListScope(decoded.scope, { ...scope, unread: false })).toBe(false);
    expect(sameListScope(decoded.scope, { ...scope, inbox: true })).toBe(true);
    expect(sameListScope(decoded.scope, { ...scope, replyThreadKey: 'rt:ffffffffffffffff' })).toBe(false);
    expect(
      sameListScope({ sources: ['gmail'] }, { sources: ['gmail'], inbox: false, unread: false, mentionsMe: false }),
    ).toBe(true);
    expect(sameListScope({ inbox: true }, {})).toBe(false);
  });

  test('refuses a pre-change (version 2) cursor and invalid attention values', () => {
    const sign = (o: unknown) => {
      const body = Buffer.from(JSON.stringify(o)).toString('base64url');
      return `br1.${body}.${createHash('sha256').update(body).digest('base64url').slice(0, 22)}`;
    };
    expect(() => decodeScopedListCursor(sign({ v: 2, t: 1, i: 'a', s: {} }))).toThrow(MalformedCursorError);
    // Version 3 (before add-contact-management's group and relationship) is refused too.
    expect(() => decodeScopedListCursor(sign({ v: 3, t: 1, i: 'a', s: { inbox: true } }))).toThrow(
      MalformedCursorError,
    );
    expect(decodeScopedListCursor(sign({ v: 4, t: 1, i: 'a', s: { inbox: true } })).scope).toEqual({ inbox: true });
    for (const s of [
      { inbox: false },
      { unread: 1 },
      { mentionsMe: 'yes' },
      { replyThreadKey: '' },
      { group: '' },
      { relationship: 7 },
      { role: 'sender' },
    ])
      expect(() => decodeScopedListCursor(sign({ v: 4, t: 1, i: 'a', s })), JSON.stringify(s)).toThrow(
        MalformedCursorError,
      );
    // A role binds to a group's or relationship's people when there is no Contact.
    expect(
      decodeScopedListCursor(sign({ v: 4, t: 1, i: 'a', s: { group: 'Close family', role: 'sender' } })).scope,
    ).toEqual({ group: 'Close family', role: 'sender' });
  });

  test('scoped cursor refuses alteration, invalid version and legacy cursor', () => {
    const good = encodeScopedListCursor({ timestamp: 1, id: 'a', scope: {} });
    expect(() => decodeScopedListCursor(good.replace('br1.', 'br2.'))).toThrow(MalformedCursorError);
    expect(() => decodeScopedListCursor(good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A'))).toThrow(
      MalformedCursorError,
    );
    expect(() => decodeScopedListCursor(encodeCursor(1, 'a'))).toThrow(MalformedCursorError);
  });
});
