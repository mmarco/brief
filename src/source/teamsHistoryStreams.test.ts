import { describe, expect, it } from 'vitest';
import {
  historyComplete,
  historyCounted,
  historyCoverage,
  historyScope,
  parseHistoryPass,
  passAfter,
  passBlocks,
  RETRY_BASE_MS,
  RETRY_CAP_MS,
  retryDelay,
  serializeHistoryPass,
  stopBlocks,
  stoppedCursor,
  historyStream,
  parseHistoryCursor,
  serializeHistoryCursor,
  streamConversation,
  type HistoryCursor,
} from './teamsHistoryStreams';

const CHAT = '19:fixture-member-a_fixture-member-b@unq.gbl.spaces';
const LINK =
  'https://teams.cloud.microsoft/api/chatsvc/emea/v1/users/ME/conversations/19%3Afixture/messages?startTime=1765360800000&pageSize=200&syncState=fixture';
const DAY = 86_400_000;
const WINDOW_START = Date.parse('2026-09-16T00:00:00.000Z');

describe('Teams history streams', () => {
  it('names one stream per conversation and reads the conversation back', () => {
    expect(historyStream(CHAT)).toBe(`history:${CHAT}`);
    expect(streamConversation(historyStream(CHAT))).toBe(CHAT);
    expect(streamConversation('teams-cache')).toBeNull();
    expect(streamConversation('read-safety')).toBeNull();
    expect(streamConversation('history:')).toBeNull();
  });

  it('round-trips the cursor: the older-page link, the oldest saved message time and done', () => {
    const cursors: HistoryCursor[] = [
      { v: 1, link: LINK, oldest: WINDOW_START + 3 * DAY },
      { v: 1, link: LINK, oldest: WINDOW_START - DAY, done: 'window', start: WINDOW_START },
      { v: 1, oldest: WINDOW_START + DAY, done: 'origin' },
      { v: 1 },
    ];
    for (const cursor of cursors) {
      const text = serializeHistoryCursor(cursor);
      expect(parseHistoryCursor(text)).toEqual(cursor);
      // The same cursor gives the same text, whatever the key order of the object.
      expect(serializeHistoryCursor({ ...parseHistoryCursor(text)! })).toBe(text);
    }
    expect(parseHistoryCursor(null)).toBeNull();
  });

  it('refuses a cursor that is not the versioned history form', () => {
    for (const text of [
      'snapshot:abc:0',
      '{}',
      JSON.stringify({ v: 2 }),
      JSON.stringify({ v: 1, done: 'later' }),
      JSON.stringify({ v: 1, done: 'window' }),
      JSON.stringify({ v: 1, oldest: -1 }),
      JSON.stringify({ v: 1, link: 42 }),
      JSON.stringify({ v: 1, extra: true }),
    ])
      expect(() => parseHistoryCursor(text), text).toThrow('teams-history-cursor');
  });

  it('is complete for origin, and for window only at or before the current window start', () => {
    expect(historyComplete(null, WINDOW_START)).toBe(false);
    expect(historyComplete({ v: 1, link: LINK, oldest: WINDOW_START + DAY }, WINDOW_START)).toBe(false);
    expect(historyComplete({ v: 1, done: 'origin' }, WINDOW_START)).toBe(true);
    const reached: HistoryCursor = {
      v: 1,
      link: LINK,
      oldest: WINDOW_START - DAY,
      done: 'window',
      start: WINDOW_START,
    };
    expect(historyComplete(reached, WINDOW_START)).toBe(true);
    // Time passes: the window start moves later, and the conversation stays complete.
    expect(historyComplete(reached, WINDOW_START + DAY)).toBe(true);
  });

  it('is incomplete after the window grows, so the read continues from the saved link', () => {
    const reached: HistoryCursor = {
      v: 1,
      link: LINK,
      oldest: WINDOW_START - DAY,
      done: 'window',
      start: WINDOW_START,
    };
    expect(historyComplete(reached, WINDOW_START - 30 * DAY)).toBe(false);
    // The origin is complete for every window.
    expect(historyComplete({ v: 1, done: 'origin' }, WINDOW_START - 3650 * DAY)).toBe(true);
  });

  it('counts only the selected, saved conversations that Brief can read, for the worker and for Settings', () => {
    const done: HistoryCursor = { v: 1, done: 'origin' };
    const open: HistoryCursor = { v: 1, link: LINK, oldest: WINDOW_START + DAY };
    const rows = [
      { id: 'a', accessible: true, cursor: done },
      { id: 'b', accessible: true, cursor: open },
      { id: 'c', accessible: true, cursor: null },
      // Access is lost: no read can complete it, so it neither counts nor keeps the import partial.
      { id: 'd', accessible: false, cursor: open },
    ];
    expect(historyCounted(rows).map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(historyCoverage(rows, WINDOW_START)).toEqual({ selectedCount: 3, completeCount: 1, complete: false });
    expect(historyCoverage(rows.slice(0, 1).concat(rows.slice(3)), WINDOW_START)).toEqual({
      selectedCount: 1,
      completeCount: 1,
      complete: true,
    });
    // No conversation that Brief can read: nothing is open, and nothing is complete to show.
    expect(historyCoverage([], WINDOW_START)).toEqual({ selectedCount: 0, completeCount: 0, complete: true });
  });
});

describe('Teams history stops and passes (design decision 9)', () => {
  const HOUR = 3_600_000;
  const AT = Date.parse('2026-12-15T12:00:00.000Z');
  const scope = historyScope(90, [CHAT, '19:other@thread.v2']);

  it('waits 1 h after the first stop, then doubles the wait up to 24 h', () => {
    expect(RETRY_BASE_MS).toBe(HOUR);
    expect(RETRY_CAP_MS).toBe(24 * HOUR);
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(retryDelay)).toEqual([
      HOUR,
      2 * HOUR,
      4 * HOUR,
      8 * HOUR,
      16 * HOUR,
      24 * HOUR,
      24 * HOUR,
      24 * HOUR,
    ]);
  });

  it('records the reason, the time, the attempts and the retry time, and keeps the saved position', () => {
    const saved: HistoryCursor = { v: 1, link: LINK, oldest: WINDOW_START + DAY };
    const first = stoppedCursor(saved, 'shape', AT, scope);
    expect(first).toEqual({
      ...saved,
      stop: { reason: 'shape', at: AT, attempts: 1, retryAt: AT + HOUR, scope },
    });
    const second = stoppedCursor(first, 'throttled', AT + 2 * HOUR, scope);
    expect(second.stop).toEqual({ reason: 'throttled', at: AT + 2 * HOUR, attempts: 2, retryAt: AT + 4 * HOUR, scope });
    expect(parseHistoryCursor(serializeHistoryCursor(second))).toEqual(second);
    expect(stoppedCursor(null, 'access-denied', AT, scope)).toEqual({
      v: 1,
      stop: { reason: 'access-denied', at: AT, attempts: 1, retryAt: AT + HOUR, scope },
    });
  });

  it('drops the saved link after 2 status stops on it in a row, so the read restarts from the newest page', () => {
    const saved: HistoryCursor = { v: 1, link: LINK, oldest: WINDOW_START + DAY };
    const first = stoppedCursor(saved, 'status', AT, scope);
    expect(first.link).toBe(LINK);
    const second = stoppedCursor(first, 'status', AT + HOUR, scope);
    expect(second).toEqual({
      v: 1,
      oldest: WINDOW_START + DAY,
      stop: { reason: 'status', at: AT + HOUR, attempts: 2, retryAt: AT + 3 * HOUR, scope },
    });
    // Another reason in between, or a status stop of another scope, keeps the link.
    expect(stoppedCursor(stoppedCursor(saved, 'shape', AT, scope), 'status', AT + HOUR, scope).link).toBe(LINK);
    const otherScope = historyScope(180, [CHAT]);
    expect(stoppedCursor(stoppedCursor(saved, 'status', AT, otherScope), 'status', AT + HOUR, scope).link).toBe(LINK);
  });

  it('blocks only before the retry time and only with the same scope', () => {
    const stopped = stoppedCursor({ v: 1, link: LINK }, 'status', AT, scope);
    expect(stopBlocks(stopped, AT + HOUR - 1, scope)).toBe(true);
    expect(stopBlocks(stopped, AT + HOUR, scope)).toBe(false);
    expect(stopBlocks({ v: 1, link: LINK }, AT, scope)).toBe(false);
    expect(stopBlocks(null, AT, scope)).toBe(false);
    // A change of the selection or of the window days changes the scope: the stop does not block.
    for (const other of [historyScope(90, [CHAT]), historyScope(180, [CHAT, '19:other@thread.v2'])]) {
      expect(other).not.toBe(scope);
      expect(stopBlocks(stopped, AT + 1, other)).toBe(false);
      expect(stoppedCursor(stopped, 'status', AT + 1, other).stop?.attempts).toBe(1);
    }
    // The selection order does not matter.
    expect(historyScope(90, ['19:other@thread.v2', CHAT])).toBe(scope);
  });

  it('counts a stopped conversation as not complete', () => {
    const reached: HistoryCursor = {
      v: 1,
      link: LINK,
      oldest: WINDOW_START - DAY,
      done: 'window',
      start: WINDOW_START,
    };
    expect(historyComplete(stoppedCursor(reached, 'shape', AT, scope), WINDOW_START)).toBe(false);
  });

  it('delays a pass after a pass with no progress, and resets after progress', () => {
    expect(parseHistoryPass(null)).toBeNull();
    expect(parseHistoryPass('not json')).toBeNull();
    const first = passAfter(null, false, AT, scope);
    expect(first).toEqual({ v: 1, attempts: 1, at: AT, retryAt: AT + HOUR, scope });
    expect(parseHistoryPass(serializeHistoryPass(first))).toEqual(first);
    expect(passBlocks(first, AT + HOUR - 1, scope)).toBe(true);
    expect(passBlocks(first, AT + HOUR, scope)).toBe(false);
    expect(passBlocks(first, AT + 1, historyScope(30, [CHAT]))).toBe(false);
    const second = passAfter(first, false, AT + HOUR, scope);
    expect(second).toMatchObject({ attempts: 2, retryAt: AT + 3 * HOUR });
    const reset = passAfter(second, true, AT + 4 * HOUR, scope);
    expect(reset).toEqual({ v: 1, attempts: 0, at: AT + 4 * HOUR, retryAt: AT + 4 * HOUR, scope });
    expect(passBlocks(reset, AT + 4 * HOUR, scope)).toBe(false);
    expect(passAfter(second, false, AT + 4 * HOUR, historyScope(30, [CHAT])).attempts).toBe(1);
    expect(passBlocks(null, AT, scope)).toBe(false);
  });
});
