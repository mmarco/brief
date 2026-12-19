import { afterEach, expect, it, vi } from 'vitest';
import {
  claimComposer,
  registerLocalDraft,
  localDrafts,
  composerKey,
  focusComposer,
  focusSession,
  focusSessionHolder,
  holdsSession,
  sessionHolder,
  newComposerKey,
  openComposers,
  onFreshNewMessage,
  startFreshNewMessage,
  type ComposerHandle,
} from './composeRegistry';

it('releases only the local draft owned by that mount', () => {
  const a = { blocks: () => true, flush: async () => true };
  const b = { ...a };
  const release = registerLocalDraft(a);
  const cleanup = registerLocalDraft(b);
  try {
    release();
    release();
    expect(localDrafts()).toEqual([b]);
    expect(openComposers()).toEqual([]);
  } finally {
    cleanup();
  }
});
const releases: Array<() => void> = [];
afterEach(() => {
  while (releases.length) releases.pop()!();
});
function handle(composeId: string | null = null): ComposerHandle & { focus: ReturnType<typeof vi.fn> } {
  return {
    focus: vi.fn(),
    composeId: () => composeId,
    close: vi.fn(async () => 'closed' as const),
    abandon: vi.fn(),
  };
}
function claim(key: string, h: ComposerHandle, focusHolder?: boolean): (() => void) | false {
  const release = claimComposer(key, h, focusHolder);
  if (release) releases.push(release);
  return release;
}

// Value: protects=one composer per draft (spec "One composer per draft"); fails_when=a second claim on an open
// draft opens a second composer, or does not focus the first; why_new=add-gmail-compose 6.1; seam=claimComposer
it('refuses a second claim on the same key and focuses the first composer instead', () => {
  const first = handle(),
    second = handle();
  expect(typeof claim('r1', first)).toBe('function');
  expect(claim('r1', second)).toBe(false);
  expect(first.focus).toHaveBeenCalledTimes(1);
  expect(second.focus).not.toHaveBeenCalled();
  expect(typeof claim('r2', second)).toBe('function');
  expect(openComposers()).toEqual([first, second]);
});

it('frees the key on release, and a stale release leaves a later owner in place', () => {
  const first = handle(),
    second = handle(),
    third = handle();
  const release = claimComposer('r1', first);
  expect(release).not.toBe(false);
  (release as () => void)();
  expect(focusComposer('r1')).toBe(false);
  expect(typeof claim('r1', second)).toBe('function');
  (release as () => void)();
  expect(claim('r1', third)).toBe(false);
  expect(second.focus).toHaveBeenCalledTimes(1);
});

it('focusComposer focuses an open composer and reports whether one was open', () => {
  const h = handle();
  expect(focusComposer('r1')).toBe(false);
  claim('r1', h);
  expect(focusComposer('r1')).toBe(true);
  expect(h.focus).toHaveBeenCalledTimes(1);
});

// Value: protects=R41, one composer per session even under two keys (a reply's draft reopened from Drafts);
// fails_when=a second mount of a held session runs beside the first; why_new=task 6.1 fix round 1; seam=focusSessionHolder
it('knows which session each composer holds, and focuses the holder of a session another composer was given', () => {
  const reply = handle('c1'),
    draft = handle('c1');
  claim('reply:m1', reply);
  claim('d1', draft);
  expect(holdsSession('c1')).toBe(true);
  expect(holdsSession('c9')).toBe(false);
  expect(focusSessionHolder('c1', draft)).toBe(true);
  expect(reply.focus).toHaveBeenCalledTimes(1);
  expect(focusSessionHolder('c9', draft)).toBe(false);
});

it('keys a draft by its record id, a reply, reply all or forward by kind and record, and each New message apart', () => {
  expect(composerKey({ kind: 'draft', recordId: 'd1' })).toBe('d1');
  expect(composerKey({ kind: 'reply', recordId: 'm1' })).toBe('reply:m1');
  expect(composerKey({ kind: 'reply-all', recordId: 'm1' })).toBe('reply-all:m1');
  expect(composerKey({ kind: 'forward', recordId: 'm1' })).toBe('forward:m1');
  expect(composerKey({ kind: 'new', accountId: 'a1' })).toBeNull();
  expect(composerKey({ kind: 'resume', composeId: 'c1' })).toBe('resume:c1');
  expect(newComposerKey()).not.toBe(newComposerKey());
});

// Value: protects=opening a thread never moves focus to another host's composer (improve-inbox-reply-composers task 9
// fix 2); fails_when=a quiet claim or a session lookup focuses the holder; why_new=task 9 fix round 1; seam=none
it('a quiet claim and a session lookup refuse or find without focusing; focusSession focuses on request', () => {
  const holder = handle('c1'),
    box = handle();
  expect(typeof claim('reply:m1', holder)).toBe('function');
  expect(claim('reply:m1', box, false)).toBe(false);
  expect(holder.focus).not.toHaveBeenCalled();
  expect(sessionHolder('c1', box)).toBe(holder);
  expect(sessionHolder('c1', holder)).toBeNull();
  expect(sessionHolder('c2')).toBeNull();
  expect(holder.focus).not.toHaveBeenCalled();
  expect(focusSession('c1')).toBe(true);
  expect(holder.focus).toHaveBeenCalledTimes(1);
  expect(focusSession('c2')).toBe(false);
});

// Value: protects=New message starts a new message after the page's message was sent; fails_when=the link only
// focuses a composer that shows a sent message, so the user cannot write another; why_new=real sends of 2026-12-15;
// seam=startFreshNewMessage
it('starts a fresh New message only when the open new composer shows a sent message', () => {
  const fresh = vi.fn();
  releases.push(onFreshNewMessage(fresh));
  expect(startFreshNewMessage()).toBe(false);
  let sent = false;
  claim(newComposerKey(), { ...handle('c1'), sent: () => sent });
  expect(startFreshNewMessage()).toBe(false);
  expect(fresh).not.toHaveBeenCalled();
  sent = true;
  expect(startFreshNewMessage()).toBe(true);
  expect(fresh).toHaveBeenCalledTimes(1);
  // A reply's composer that shows a sent message is not the page's new message.
  releases.pop()!();
  claim('reply:m1', { ...handle('c2'), sent: () => true });
  expect(startFreshNewMessage()).toBe(false);
});
