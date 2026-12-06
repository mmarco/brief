import { describe, expect, it } from 'vitest';
import type { ContactInteraction } from '../../../shared/web/types.js';
import { allDayKey } from '../../../shared/web/allDayDate.js';
import { dayLabel, layoutConversation, RUN_GAP_MS } from './conversationLayout.js';

const NY = 'America/New_York';
// Tue 29 Sep 2026, 15:00 in New York.
const clock = { now: Date.parse('2026-09-29T19:00:00Z'), timeZone: NY, locale: 'en-US' };
let n = 0;
function row(at: number | null, o: Partial<ContactInteraction> = {}): ContactInteraction {
  n++;
  return {
    recordId: `r${n}`,
    accountId: 'a',
    source: 'imessage',
    timestamp: at,
    allDay: false,
    title: null,
    preview: '',
    parties: [],
    sender: { kind: 'contact', name: 'Ana', identity: '+1' },
    excerpt: 'hi',
    excerptTruncated: false,
    bodyStatus: 'ok',
    bodyFormat: 'text',
    conversation: { key: 'd', name: '', kind: 'direct', memberCount: 2 },
    event: null,
    attachments: { coverage: 'complete', attachments: [] },
    ...o,
  };
}
const newestFirst = (...rows: ContactInteraction[]) => [...rows].reverse();

describe('dayLabel', () => {
  it('names today, yesterday with its date, other days, other years and undated records', () => {
    expect(dayLabel('2026-09-29', clock)).toBe('Today');
    expect(dayLabel('2026-09-28', clock)).toBe('Yesterday · Mon 28 Sep');
    expect(dayLabel('2026-09-21', clock)).toBe('Mon 21 Sep');
    expect(dayLabel('2025-12-31', clock)).toBe('Wed 31 Dec 2025');
    expect(dayLabel(null, clock)).toBe('Date not recorded');
  });
});

describe('layoutConversation', () => {
  it('orders oldest first under day separators in the Mac zone, across a DST change', () => {
    // 02:30 UTC on 1 Nov is still 31 Oct in New York (EDT ends on 1 Nov 2026).
    const late = row(Date.parse('2026-11-01T03:30:00Z')),
      next = row(Date.parse('2026-11-01T14:00:00Z'));
    const entries = layoutConversation(newestFirst(late, next), { ...clock, now: Date.parse('2026-11-03T12:00:00Z') });
    expect(entries.filter((e) => e.type === 'day').map((e) => e.type === 'day' && e.label)).toEqual([
      'Sat 31 Oct',
      'Sun 1 Nov',
    ]);
    expect(entries.filter((e) => e.type === 'record').map((e) => e.key)).toEqual([late.recordId, next.recordId]);
  });

  it('groups an all-day event by its own date, never shifted by the zone', () => {
    const event = row(allDayKey('2026-09-29'), {
      source: 'google-calendar',
      allDay: true,
      sender: { kind: 'none', name: null, identity: null },
      conversation: null,
    });
    expect(layoutConversation([event], { ...clock, timeZone: 'Pacific/Honolulu' })[0]).toMatchObject({
      type: 'day',
      label: 'Today',
    });
  });

  it('puts undated records at the oldest end', () => {
    const undated = row(null),
      dated = row(Date.parse('2026-09-29T13:00:00Z'));
    // History pages list undated records after every dated one (oldest).
    const entries = layoutConversation([dated, undated], clock);
    expect(entries.map((e) => (e.type === 'day' ? e.label : e.key))).toEqual([
      'Date not recorded',
      undated.recordId,
      'Today',
      dated.recordId,
    ]);
  });

  it('runs messages from one sender on one source within five minutes, and breaks on a gap, a sender or a source', () => {
    const t = Date.parse('2026-09-29T13:00:00Z');
    const a = row(t),
      b = row(t + 60_000),
      c = row(t + 60_000 + RUN_GAP_MS + 1);
    const mine = row(t + 20 * 60_000, { sender: { kind: 'self', name: null, identity: null } });
    const other = row(t + 21 * 60_000, { source: 'whatsapp', sender: { kind: 'self', name: null, identity: null } });
    const records = layoutConversation(newestFirst(a, b, c, mine, other), clock).filter((e) => e.type === 'record');
    expect(records.map((e) => e.type === 'record' && [e.runStart, e.runEnd])).toEqual([
      [true, false],
      [false, true],
      [true, true],
      [true, true],
      [true, true],
    ]);
  });

  it('names a group chat once before a stretch of its messages, whoever sends them', () => {
    const t = Date.parse('2026-09-29T13:00:00Z'),
      group = { key: 'g1', name: 'Studio move', kind: 'group' as const, memberCount: 5 };
    const luis = row(t, {
      source: 'whatsapp',
      conversation: group,
      sender: { kind: 'other', name: 'Luis', identity: '+2' },
    });
    const ana = row(t + 60_000, { source: 'whatsapp', conversation: group });
    const direct = row(t + 120_000, { source: 'whatsapp' });
    const again = row(t + 180_000, { source: 'whatsapp', conversation: group });
    const kinds = layoutConversation(newestFirst(luis, ana, direct, again), clock).map((e) => e.type);
    expect(kinds).toEqual(['day', 'group', 'record', 'record', 'record', 'group', 'record']);
  });

  it("lays out Slack messages like a chat: a channel named once, one sender's messages run, a profile card stands alone", () => {
    const t = Date.parse('2026-09-29T13:00:00Z'),
      channel = { key: 'c1', name: '#eng', kind: 'group' as const, memberCount: 12 };
    const one = row(t, { source: 'slack', conversation: channel });
    const two = row(t + 60_000, { source: 'slack', conversation: channel });
    const card = row(t + 120_000, {
      source: 'slack',
      conversation: null,
      sender: { kind: 'none', name: null, identity: null },
    });
    const entries = layoutConversation(newestFirst(one, two, card), clock);
    expect(entries.map((e) => e.type)).toEqual(['day', 'group', 'record', 'record', 'record']);
    const records = entries.flatMap((e) => (e.type === 'record' ? [e] : []));
    expect(records.map((r) => [r.runStart, r.runEnd])).toEqual([
      [true, false],
      [false, true],
      [true, true],
    ]);
  });

  it('tells two group chats with the same name apart', () => {
    const t = Date.parse('2026-09-29T13:00:00Z');
    const one = row(t, {
      source: 'whatsapp',
      conversation: { key: 'g1', name: 'Weekend', kind: 'group', memberCount: 4 },
    });
    const two = row(t + 60_000, {
      source: 'whatsapp',
      conversation: { key: 'g2', name: 'Weekend', kind: 'group', memberCount: 6 },
    });
    expect(layoutConversation(newestFirst(one, two), clock).map((e) => e.type)).toEqual([
      'day',
      'group',
      'record',
      'group',
      'record',
    ]);
  });

  it('starts a provenance block for each day, source account, conversation and restored window', () => {
    const at = Date.parse('2026-09-29T13:00:00Z');
    const first = row(at, {
      source: 'slack',
      conversation: { key: 'c1', name: 'Planning', kind: 'group', memberCount: 3 },
    });
    const same = row(at + 60_000, { source: 'slack', conversation: first.conversation });
    const account = row(at + 120_000, { source: 'slack', accountId: 'other', conversation: first.conversation });
    const conversation = row(at + 180_000, {
      source: 'slack',
      accountId: 'other',
      conversation: { key: 'c2', name: 'Planning', kind: 'group', memberCount: 3 },
    });
    const nextDay = row(at + 24 * 60 * 60_000, {
      source: 'slack',
      accountId: 'other',
      conversation: conversation.conversation,
    });
    const nextSource = row(at + 24 * 60 * 60_000 + 60_000, {
      source: 'whatsapp',
      accountId: 'other',
      conversation: conversation.conversation,
    });
    const blocks = layoutConversation(
      newestFirst(first, same, account, conversation, nextDay, nextSource),
      clock,
    ).filter((entry) => entry.type === 'record');
    expect(blocks.map((entry) => entry.type === 'record' && entry.provenanceStart)).toEqual([
      true,
      false,
      true,
      true,
      true,
      true,
    ]);
    expect(layoutConversation([same], clock).find((entry) => entry.type === 'record')).toMatchObject({
      provenanceStart: true,
    });
  });
});
