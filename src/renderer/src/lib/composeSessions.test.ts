// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { SourceDataChange } from '../../../shared/web/sourceDataChange';
import { setBriefForTests } from './brief.js';
import { COMPOSE_RESUME_WINDOW_MS, type ComposeFields } from '../../../shared/web/emailCompose';
import { claimComposer, type ComposerHandle } from './composeRegistry';
import {
  answerSession,
  clearComposeSessionsForTests,
  closedSession,
  forgetAccount,
  forgetUnsentText,
  keepUnsentText,
  unsentKinds,
  unsentText,
  forgetAnswer,
  focusRequested,
  forgetSession,
  holdAnswer,
  keepText,
  openAnswer,
  openAnswers,
  subscribeAnswers,
  takeText,
  useForgetRemovedAccounts,
} from './composeSessions';

const text: ComposeFields = { to: 'ana@example.com', cc: '', bcc: '', subject: 'Re: Plans', markdown: 'Thursday' };
const releases: (() => void)[] = [];
afterEach(() => {
  releases.splice(0).forEach((release) => release());
  clearComposeSessionsForTests();
});
const holding = (composeId: string | null): ComposerHandle => ({
  focus: () => undefined,
  composeId: () => composeId,
  close: async () => 'closed',
  abandon: () => undefined,
});

// Value: protects=R49's store, which reopens a reader's composers after their row unmounts; fails_when=open kinds lose
// their order, kept text is lost or served twice, or a composer that only yielded to another one forgets that one's
// entry; why_new=task 6.2 fix round 1; seam=none
it('keeps open kinds in order with their sessions and text, once', () => {
  openAnswer('m1', 'forward');
  openAnswer('m1', 'reply');
  openAnswer('m1', 'forward');
  expect(openAnswers('m1')).toEqual(['forward', 'reply']);
  expect(openAnswers('m2')).toEqual([]);
  answerSession('m1', 'reply', 'c1', 'G');
  keepText('c1', text);
  // A reopen that got a new session takes the text with it.
  answerSession('m1', 'reply', 'c2', 'G');
  expect(takeText('c1')).toBeNull();
  expect(takeText('c2')).toEqual(text);
  expect(takeText('c2')).toBeNull();
});

it('forgets a kind its composer ended, but not one another mounted composer holds', () => {
  openAnswer('m1', 'reply');
  answerSession('m1', 'reply', 'c1', 'G');
  const release = claimComposer('reply:m1', holding('c1'));
  if (release) releases.push(release);
  // A second composer that yielded (it never held a session) leaves the holder's entry.
  forgetAnswer('m1', 'reply', null);
  expect(openAnswers('m1')).toEqual(['reply']);
  // The holder's own end forgets it.
  forgetAnswer('m1', 'reply', 'c1');
  expect(openAnswers('m1')).toEqual([]);

  // A composer that failed to reopen its session (no mounted holder) forgets it too.
  openAnswer('m1', 'forward');
  answerSession('m1', 'forward', 'c3', 'G');
  forgetAnswer('m1', 'forward', null);
  expect(openAnswers('m1')).toEqual([]);
});

it('forgets the entry of a session whose send was under way', () => {
  openAnswer('m1', 'reply');
  openAnswer('m1', 'forward');
  answerSession('m1', 'reply', 'c1', 'G');
  forgetSession('c1');
  expect(openAnswers('m1')).toEqual(['forward']);
});

// Value: protects=an account retention removed leaves no reader composer to reopen (task 6.2 fix round 2, N4);
// fails_when=a removal leaves the account's entries, an ordinary change drops them, another account's entries go, or
// the subscription is missing; why_new=task 6.2 fix round 2; seam=onSourceDataChanged bridge fake
it("an account's removal clears its entries; other changes and accounts keep theirs", async () => {
  openAnswer('m1', 'reply');
  answerSession('m1', 'reply', 'c1', 'G');
  openAnswer('m1', 'forward');
  answerSession('m1', 'forward', 'c2', 'H');
  openAnswer('m2', 'reply');
  answerSession('m2', 'reply', 'c3', 'G');
  let changed: ((change: SourceDataChange) => void) | undefined;
  setBriefForTests({
    onSourceDataChanged: (fn: (change: SourceDataChange) => void) => {
      changed = fn;
      return () => {
        changed = undefined;
      };
    },
  });
  const root = createRoot(document.createElement('div'));
  function Probe(): null {
    useForgetRemovedAccounts();
    return null;
  }
  await act(async () => root.render(React.createElement(Probe)));
  act(() => changed?.({ accountId: 'G', sequence: 1 }));
  expect(openAnswers('m1')).toEqual(['reply', 'forward']);
  act(() => changed?.({ accountId: 'G', sequence: 2, removal: true }));
  expect(openAnswers('m1')).toEqual(['forward']);
  expect(openAnswers('m2')).toEqual([]);
  forgetAccount('H');
  expect(openAnswers('m1')).toEqual([]);
  act(() => root.unmount());
  setBriefForTests(null);
});

// Value: protects=R53, an entry whose close saved its text to Gmail lives only as long as main keeps the session, so a
// row back after main forgot it never reopens a fresh session (a second draft); one whose close failed keeps its text;
// fails_when=an expired entry reopens, a failed close's text is dropped, or a held or reopened session expires;
// why_new=final fix wave C6; seam=none
it("C6: an entry whose close answered closed expires with main's resume window; a failed close keeps its text", () => {
  const at = 1_000_000;
  openAnswer('m1', 'reply');
  answerSession('m1', 'reply', 'c1', 'G');
  keepText('c1', text);
  closedSession('c1', at);
  openAnswer('m1', 'forward');
  answerSession('m1', 'forward', 'c2', 'G');
  keepText('c2', text);
  expect(openAnswers('m1', at + COMPOSE_RESUME_WINDOW_MS)).toEqual(['reply', 'forward']);
  expect(openAnswers('m1', at + COMPOSE_RESUME_WINDOW_MS + 1)).toEqual(['forward']);
  expect(takeText('c2')).toEqual(text);

  // A session a mounted composer holds, or one reopened since its close, does not expire.
  openAnswer('m2', 'reply');
  answerSession('m2', 'reply', 'c3', 'G');
  closedSession('c3', at);
  const release = claimComposer('reply:m2', holding('c3'));
  if (release) releases.push(release);
  openAnswer('m3', 'reply');
  answerSession('m3', 'reply', 'c4', 'G');
  closedSession('c4', at);
  answerSession('m3', 'reply', 'c4', 'G');
  const later = at + COMPOSE_RESUME_WINDOW_MS + 1;
  expect(openAnswers('m2', later)).toEqual(['reply']);
  expect(openAnswers('m3', later)).toEqual(['reply']);
});

// Value: protects=the toolbar Reply reaching a mounted row's actions (improve-inbox-reply-composers task 5);
// fails_when=a listener misses an open or a forget of its record, hears another record, keeps hearing after it
// unsubscribed, or cannot tell which kind was chosen; why_new=task 5.1; seam=none
it('composeSessions notifies subscribers of the record only', () => {
  const heard: [string[], string | null, Element | null][] = [];
  const other = vi.fn();
  const stop = subscribeAnswers('m1', (kinds, chosen, origin) => {
    heard.push([kinds, chosen, origin]);
  });
  const stopOther = subscribeAnswers('m2', other);
  const button = document.createElement('button');
  openAnswer('m1', 'reply', button);
  openAnswer('m1', 'forward');
  openAnswer('m1', 'reply');
  forgetAnswer('m1', 'forward', null);
  expect(heard).toEqual([
    [['reply'], 'reply', button],
    [['reply', 'forward'], 'forward', null],
    [['reply', 'forward'], 'reply', null],
    [['reply'], null, null],
  ]);
  expect(other).not.toHaveBeenCalled();
  stop();
  openAnswer('m1', 'reply-all');
  expect(heard).toHaveLength(4);
  stopOther();
});

// Value: protects=a toolbar Reply on a collapsed reader row: the composer that mounts with the row takes focus,
// while one restored on remount does not; fails_when=a choice nobody heard is restored unfocused, or the request
// outlives the session the composer got; why_new=task 5.1; seam=none
it('a choice no mounted row heard asks the next composer for focus until it holds a session', () => {
  openAnswer('m1', 'reply');
  expect(focusRequested('m1', 'reply')).toBe(true);
  answerSession('m1', 'reply', 'c1', 'G');
  expect(focusRequested('m1', 'reply')).toBe(false);
  // Taken by a mounted row: that row opens or focuses it, so no request is left for a later mount.
  const stop = subscribeAnswers('m1', () => true);
  openAnswer('m1', 'forward');
  expect(focusRequested('m1', 'forward')).toBe(false);
  stop();
  // Heard only by another host of the message (not the one that chose): the request stays for the chooser's row.
  const stopOther = subscribeAnswers('m1', () => false);
  openAnswer('m1', 'reply-all');
  expect(focusRequested('m1', 'reply-all')).toBe(true);
  stopOther();
  // An open kind chosen again with no row mounted asks again.
  openAnswer('m1', 'reply');
  expect(focusRequested('m1', 'reply')).toBe(true);
});

// Value: protects=the reader box records its session as an open kind without being a choice, so another host never
// takes focus from the box while the user types (task 9 fix 7); fails_when=listeners hear a choice, or the entry asks
// for focus; why_new=task 9 fix round 1; seam=none
it('holdAnswer records a session as an open kind with no choice and no focus request', () => {
  const heard: [string[], string | null][] = [];
  const stop = subscribeAnswers('m1', (kinds, chosen) => {
    heard.push([kinds, chosen]);
    return chosen !== null;
  });
  holdAnswer('m1', 'reply', 'c1', 'G');
  expect(heard).toEqual([[['reply'], null]]);
  expect(openAnswers('m1')).toEqual(['reply']);
  expect(focusRequested('m1', 'reply')).toBe(false);
  keepText('c1', text);
  expect(takeText('c1')).toEqual(text);
  // Held again (each save reports the session): no second notice.
  holdAnswer('m1', 'reply', 'c1', 'G');
  expect(heard).toHaveLength(1);
  stop();
});

// Value: protects=reply box text no session took survives the reader's remount, by account, message and kind, until
// its target takes it (final review 2, item 1); fails_when=another target or account reads it, or a removed account
// keeps it; why_new=final review 2 item 1; seam=module store
it('keeps unsent box text by account, message and kind until it is taken', () => {
  keepUnsentText('a1', 'm3', 'reply', { markdown: 'Thanks!', changed: {} });
  keepUnsentText('a1', 'm3', 'forward', { markdown: '', changed: { to: 'ben@example.com' } });
  keepUnsentText('a2', 'm3', 'reply', { markdown: 'Other account', changed: {} });
  expect(unsentText('a1', 'm3', 'reply')).toEqual({ markdown: 'Thanks!', changed: {} });
  expect(unsentText('a1', 'm3', 'reply-all')).toBeNull();
  expect(unsentKinds('a1', 'm3')).toEqual(['reply', 'forward']);
  forgetUnsentText('a1', 'm3', 'reply');
  expect(unsentText('a1', 'm3', 'reply')).toBeNull();
  forgetAccount('a1');
  expect(unsentKinds('a1', 'm3')).toEqual([]);
  expect(unsentText('a2', 'm3', 'reply')?.markdown).toBe('Other account');
  clearComposeSessionsForTests();
  expect(unsentText('a2', 'm3', 'reply')).toBeNull();
});
