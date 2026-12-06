// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MessageStarState } from '../../../../shared/web/messageStars';
import { setBriefForTests } from '../../lib/brief.js';
import { resetMessageStarsForTests } from '../../lib/useMessageStars';
import { MessageStar, starStatus } from './MessageStar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const states = new Map<string, MessageStarState>();
const read = vi.fn(async (ids: string[]) => ids.map((id) => states.get(id) ?? state(id)));
const set = vi.fn(),
  retry = vi.fn();
let emit: ((change: { sequence: number; kind: string; accountIds: string[] }) => void) | undefined;
let sourceChanged: ((change: { accountId: string; sequence: number }) => void) | undefined;
function state(recordId: string, change: Partial<MessageStarState> = {}): MessageStarState {
  return { recordId, starred: false, sync: 'provider', failure: null, providerOrigin: null, ...change };
}
beforeEach(() => {
  resetMessageStarsForTests();
  states.clear();
  read.mockClear();
  set.mockReset();
  retry.mockReset();
  emit = undefined;
  sourceChanged = undefined;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setBriefForTests({
    messageStarStates: read,
    setMessageStar: set,
    retryMessageStar: retry,
    onInboxLocalChanged: (cb: typeof emit) => ((emit = cb), () => (emit = undefined)),
    onSourceDataChanged: (cb: typeof sourceChanged) => ((sourceChanged = cb), () => (sourceChanged = undefined)),
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});
const frame = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
async function mount(...stars: Array<React.ComponentProps<typeof MessageStar>>): Promise<void> {
  await act(async () =>
    root.render(
      React.createElement(
        'div',
        null,
        stars.map((props) =>
          React.createElement('div', { key: props.recordId }, React.createElement(MessageStar, props)),
        ),
      ),
    ),
  );
  await frame();
}
const star = (scope: ParentNode = host) => scope.querySelector<HTMLButtonElement>('button[aria-label="Star"]')!;
/** The Star's described status (not a live region: a history of starred messages announces nothing). */
const status = () => {
  const id = star().getAttribute('aria-describedby');
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
};

it('renders each status with the exact copy and aria-pressed', async () => {
  const copy = (s: Partial<MessageStarState>, source: 'gmail' | 'outlook-mail' | 'slack' = 'gmail') =>
    starStatus(state('r', s), source);
  expect(copy({ sync: 'local', starred: true }, 'slack')).toBe('Only in Brief');
  expect(copy({ sync: 'provider' }, 'slack')).toBe('Only in Brief');
  // A record retained Deleted at source takes only a local star, whatever its source.
  expect(starStatus(state('r'), 'gmail', true)).toBe('Only in Brief');
  expect(copy({ sync: 'saving', starred: true })).toBe('Saving…');
  expect(copy({ sync: 'synced', starred: true })).toBe('Synced');
  expect(copy({ sync: 'not-synced', failure: 'consent' })).toBe('Review Google permissions');
  expect(copy({ sync: 'not-synced', failure: 'consent' }, 'outlook-mail')).toBe('Allow star sync in Outlook');
  expect(copy({ sync: 'not-synced', failure: 'gone' })).toBe('Message no longer in Gmail');
  expect(copy({ sync: 'not-synced', failure: 'gone' }, 'outlook-mail')).toBe('Message no longer in Outlook');
  expect(copy({ sync: 'not-synced', failure: 'network' })).toBe("Couldn't reach Gmail");
  expect(copy({ sync: 'not-synced', failure: 'network' }, 'outlook-mail')).toBe("Couldn't reach Outlook");
  for (const failure of ['refused', 'interrupted'] as const)
    expect(copy({ sync: 'not-synced', failure })).toBe('Not synced · Retry');
  expect(copy({ sync: 'not-synced', failure: 'removing' })).toBe('Not synced');

  states.set('a', state('a', { starred: true, sync: 'local' }));
  states.set('b', state('b', { starred: true, sync: 'not-synced', failure: 'interrupted' }));
  await mount({ recordId: 'a', source: 'slack' }, { recordId: 'b', source: 'gmail' });
  expect(read).toHaveBeenCalledTimes(1); // one coalesced read for both mounted rows
  expect(read).toHaveBeenCalledWith(['a', 'b']);
  const [a, b] = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="Star"]')];
  expect(a!.getAttribute('aria-pressed')).toBe('true');
  expect(a!.title).toBe('Starred · Only in Brief');
  expect(document.getElementById(a!.getAttribute('aria-describedby')!)?.textContent).toBe('Only in Brief');
  expect(b!.title).toBe('Starred · Not synced · Retry');
  expect(host.querySelector('button[aria-label="Not synced · Retry"]')).not.toBeNull();
  expect(set).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
});

it('click stars optimistically and reverts nothing on failure', async () => {
  await mount({ recordId: 'm', source: 'gmail' });
  expect(star().getAttribute('aria-pressed')).toBe('false');
  let resolve!: (value: MessageStarState) => void;
  set.mockReturnValue(new Promise<MessageStarState>((r) => (resolve = r)));
  await act(async () => star().click());
  expect(set).toHaveBeenCalledWith('m', true);
  expect(star().getAttribute('aria-pressed')).toBe('true'); // drawn before main commits
  // The provider write failed after the commit: the choice stays, Not synced with its reason.
  await act(async () => resolve(state('m', { starred: true, sync: 'not-synced', failure: 'network' })));
  expect(star().getAttribute('aria-pressed')).toBe('true');
  expect(status()).toBe("Couldn't reach Gmail");
  retry.mockResolvedValue(state('m', { starred: true, sync: 'saving' }));
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="Couldn't reach Gmail"]`)!.click());
  expect(retry).toHaveBeenCalledWith('m');
  expect(retry).toHaveBeenCalledTimes(1);
  expect(star().getAttribute('aria-pressed')).toBe('true');
  expect(status()).toBe('Saving…');
  // A later `stars` change reads the settled state again.
  states.set('m', state('m', { starred: true, sync: 'synced' }));
  await act(async () => emit?.({ sequence: 1, kind: 'stars', accountIds: ['acct'] }));
  await frame();
  expect(status()).toBe('Synced');
  expect(set).toHaveBeenCalledTimes(1);
});

it('a commit main refuses draws the stored state again and Retry saves the choice', async () => {
  await mount({ recordId: 'm', source: 'slack' });
  set.mockRejectedValueOnce(Error('inbox-unavailable'));
  await act(async () => star().click());
  expect(star().getAttribute('aria-pressed')).toBe('false');
  expect(host.querySelector('[role=alert]')?.textContent).toBe("Couldn't save this star.");
  expect(host.querySelector('[role=status]')).toBeNull();
  set.mockResolvedValueOnce(state('m', { starred: true, sync: 'local' }));
  await act(async () => host.querySelector<HTMLButtonElement>('.message-star__retry')!.click());
  expect(set).toHaveBeenLastCalledWith('m', true);
  expect(star().getAttribute('aria-pressed')).toBe('true');
  expect(status()).toBe('Only in Brief');
});

it('a missing grant offers the consent seam when the host passes one', async () => {
  states.set('m', state('m', { starred: true, sync: 'not-synced', failure: 'consent' }));
  const allow = vi.fn();
  await mount({ recordId: 'm', source: 'outlook-mail', onAllow: allow });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Allow star sync in Outlook"]')!.click(),
  );
  expect(allow).toHaveBeenCalledWith('m', 'outlook-mail', expect.any(Function));
  expect(retry).not.toHaveBeenCalled();
  // Once the host's consent grants star sync, it sends the choice through the star's own Retry, once.
  retry.mockResolvedValue(state('m', { starred: true, sync: 'saving' }));
  await act(async () => (allow.mock.calls[0]![2] as () => void)());
  expect(retry).toHaveBeenCalledWith('m');
  expect(retry).toHaveBeenCalledTimes(1);
  expect(status()).toBe('Saving…');
});

it("a committed source change reads the mounted stars again: a check adopted the provider's own star", async () => {
  states.set('g', state('g', { starred: true, sync: 'synced' }));
  await mount({ recordId: 'g', source: 'gmail' });
  expect(star().getAttribute('aria-pressed')).toBe('true');
  // Unstarred in Gmail; the next check committed it (the row went, the provider column decides).
  states.set('g', state('g', { starred: false, sync: 'provider' }));
  read.mockClear();
  await act(async () => sourceChanged?.({ accountId: 'acct', sequence: 1 }));
  await frame();
  expect(read).toHaveBeenCalledWith(['g']);
  expect(star().getAttribute('aria-pressed')).toBe('false');
  expect(set).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
});

// Value: protects=a retained Gmail/Outlook message whose star came from the provider (no Brief row) never claims Only
// in Brief, and is not marked twice; fails_when=the status of a retained record says Only in Brief whatever drew the
// star; why_new=WS-03 review finding 10; seam=starStatus and the mounted Star
it('a retained message starred by its provider names the provider, not Only in Brief', async () => {
  const fromGmail = state('r', { starred: true, sync: 'provider', providerOrigin: 'gmail' });
  expect(starStatus(fromGmail, 'gmail', true)).toBe('Starred in Gmail');
  expect(
    starStatus(state('r', { starred: true, sync: 'provider', providerOrigin: 'outlook-mail' }), 'outlook-mail', true),
  ).toBe('Flagged in Outlook');
  // A Brief choice on a retained record is still Only in Brief.
  expect(starStatus(state('r', { starred: true, sync: 'local', providerOrigin: 'gmail' }), 'gmail', true)).toBe(
    'Only in Brief',
  );
  states.set('kept', { ...fromGmail, recordId: 'kept' });
  await mount({ recordId: 'kept', source: 'gmail', retained: true });
  expect(star().getAttribute('aria-pressed')).toBe('true');
  expect(status()).toBe('Starred in Gmail');
  expect(host.querySelector('[role="img"]')).toBeNull();
});

// Value: protects=a star whose account is being removed offers no Retry (Retry would be refused); fails_when=the
// removing reason draws a Retry button; why_new=WS-03 review finding 11; seam=the mounted Star
it('an account being removed shows its status without a Retry', async () => {
  states.set('going', state('going', { starred: true, sync: 'not-synced', failure: 'removing' }));
  await mount({ recordId: 'going', source: 'gmail' });
  expect(status()).toBe('Not synced');
  expect(host.querySelector('.message-star__retry')).toBeNull();
});

// Value: protects=an Apple Mail flag or a WhatsApp star is the message's one Star, named as the provider's, and an
// unstar in Brief says the provider still has it (message-stars "Each source has a declared star sync capability");
// fails_when=a second read-only origin mark shows beside the Star, or the statuses lose the provider's name;
// why_new=unify-inbox-stars 4.2; seam=none
it.each([
  ['apple-mail', 'Flagged in Apple Mail', 'Still flagged in Apple Mail'],
  ['whatsapp', 'Starred in WhatsApp', 'Still starred in WhatsApp'],
] as const)('a %s provider star is the Star: "%s", Only in Brief, then "%s"', async (source, provider, still) => {
  const origin = { providerOrigin: source };
  states.set('m', state('m', { starred: true, sync: 'provider', ...origin }));
  await mount({ recordId: 'm', source });
  expect(host.querySelector('[role="img"]')).toBeNull();
  expect(host.querySelectorAll('button')).toHaveLength(1);
  expect([star().getAttribute('aria-pressed'), star().title, status()]).toEqual([
    'true',
    `Starred · ${provider}`,
    provider,
  ]);
  // Unstar in Brief: a Brief-local "not starred" choice; nothing goes to the provider.
  set.mockResolvedValueOnce(state('m', { starred: false, sync: 'local', ...origin }));
  await act(async () => star().click());
  expect(set).toHaveBeenLastCalledWith('m', false);
  expect([star().getAttribute('aria-pressed'), star().title, status()]).toEqual(['false', `Star · ${still}`, still]);
  // Star again in Brief: a Brief star, Only in Brief.
  set.mockResolvedValueOnce(state('m', { starred: true, sync: 'local', ...origin }));
  await act(async () => star().click());
  expect(set).toHaveBeenLastCalledWith('m', true);
  expect([star().getAttribute('aria-pressed'), star().title, status()]).toEqual([
    'true',
    'Starred · Only in Brief',
    'Only in Brief',
  ]);
  expect(host.querySelector('[role="img"]')).toBeNull();
});

it('names each status of a local source star with the exact copy', () => {
  const apple = (s: Partial<MessageStarState>) => starStatus(state('r', s), 'apple-mail');
  expect(apple({ starred: true, sync: 'provider', providerOrigin: 'apple-mail' })).toBe('Flagged in Apple Mail');
  expect(apple({ starred: true, sync: 'local', providerOrigin: 'apple-mail' })).toBe('Only in Brief');
  expect(apple({ starred: false, sync: 'local', providerOrigin: 'apple-mail' })).toBe('Still flagged in Apple Mail');
  expect(apple({ starred: true, sync: 'local' })).toBe('Only in Brief');
  expect(apple({})).toBe('Only in Brief');
  expect(starStatus(state('r', { starred: true, sync: 'provider', providerOrigin: 'whatsapp' }), 'whatsapp')).toBe(
    'Starred in WhatsApp',
  );
  expect(starStatus(state('r', { starred: false, sync: 'local', providerOrigin: 'whatsapp' }), 'whatsapp')).toBe(
    'Still starred in WhatsApp',
  );
  // Slack's and iMessage's stars are Only in Brief: no provider name.
  expect(starStatus(state('r', { starred: true, sync: 'local' }), 'slack')).toBe('Only in Brief');
});

// Value: protects=a Gmail or Outlook record retained Deleted at source takes only Brief-local stars, so an unstar of a
// message whose stored label is still on never claims that the provider still has it (unify-inbox-stars group 4
// review, gap 1; message-stars "Retained source-deleted record"); fails_when=the status says "Still starred in Gmail"
// or "Still flagged in Outlook"; why_new=group 4 fix round 1; seam=starStatus and the mounted Star
it.each([
  ['gmail', 'Starred in Gmail'],
  ['outlook-mail', 'Flagged in Outlook'],
] as const)('a retained %s record unstarred in Brief says Only in Brief, never "Still"', async (source, provider) => {
  const unstarred = state('r', { starred: false, sync: 'local', providerOrigin: source });
  expect(starStatus(unstarred, source, true)).toBe('Only in Brief');
  // Before the unstar: the provider-starred retained record names the provider.
  expect(starStatus(state('r', { starred: true, sync: 'provider', providerOrigin: source }), source, true)).toBe(
    provider,
  );
  states.set('kept', { ...unstarred, recordId: 'kept' });
  await mount({ recordId: 'kept', source, retained: true });
  expect([star().getAttribute('aria-pressed'), star().title, status()]).toEqual([
    'false',
    'Star · Only in Brief',
    'Only in Brief',
  ]);
  expect(host.textContent).not.toMatch(/Still/);
});

it('a Gmail unstar that is still saving shows no origin mark beside the Star', async () => {
  states.set('g', state('g', { starred: false, sync: 'saving', providerOrigin: 'gmail' }));
  await mount({ recordId: 'g', source: 'gmail' });
  expect(host.querySelector('[role="img"]')).toBeNull();
  expect([star().getAttribute('aria-pressed'), status()]).toEqual(['false', 'Saving…']);
});

it('keyboard toggles and focus stays', async () => {
  await mount({ recordId: 'k', source: 'imessage' });
  set.mockResolvedValue(state('k', { starred: true, sync: 'local' }));
  const button = star();
  expect(button.type).toBe('button');
  await act(async () => button.focus());
  // A native button: Enter and Space activate it as a click.
  await act(async () => button.click());
  expect(set).toHaveBeenCalledWith('k', true);
  expect(star()).toBe(button);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute('aria-pressed')).toBe('true');
  // The shared star states (unify-inbox-stars D7).
  expect([...button.classList]).toEqual(expect.arrayContaining(['brief-star-button', 'brief-star-button--set']));
});

it('reads at most 50 ids at a time and nothing for an unmounted row', async () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ recordId: `r${i}`, source: 'slack' as const }));
  await mount(...many);
  expect(read.mock.calls.map((c) => c[0].length)).toEqual([50, 10]);
  await act(async () => root.render(React.createElement('div')));
  await act(async () => emit?.({ sequence: 2, kind: 'stars', accountIds: [] }));
  await frame();
  expect(read).toHaveBeenCalledTimes(2);
});

// Value: protects=a Star that is loading keeps its state color (the shared star states paint only an unavailable
// control in Input), and a click before its state is known does nothing; fails_when=every mounted Star flashes the
// Input color until its state loads; why_new=group 4 fix round 1 (review minor 4); seam=none
it('a loading Star is not disabled and ignores a click; an unavailable Star is disabled', async () => {
  read.mockImplementationOnce(() => new Promise<MessageStarState[]>(() => undefined));
  await mount({ recordId: 'wait', source: 'slack' });
  expect(star().disabled).toBe(false);
  expect(star().getAttribute('aria-pressed')).toBe('false');
  await act(async () => star().click());
  expect(set).not.toHaveBeenCalled();
  await act(async () => root.render(React.createElement('div')));
  await mount({ recordId: 'gone', source: 'slack', unavailable: true });
  expect(star().disabled).toBe(true);
});
