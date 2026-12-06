// @vitest-environment jsdom
/** The conversation star on Inbox rows and in the reader (inbox-filters "A conversation star is one Brief choice"). */
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StarOrigin } from '../../../../shared/web/inboxConversations';
import { setBriefForTests } from '../../lib/brief.js';
import { InboxRowStar, InboxStar, STAR_ORIGIN_LABEL, STILL_STARRED_LABEL } from './InboxStar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const conversation = {
  source: 'whatsapp' as const,
  accountId: 'W',
  identity: { kind: 'native' as const, id: 'chat@s.whatsapp.net' },
};
let host: HTMLDivElement, root: Root;
let setInboxStar: ReturnType<typeof vi.fn>;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setInboxStar = vi.fn(async () => undefined);
  setBriefForTests({ setInboxStar });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});
// The control is set when the conversation has a star of any origin (unify-inbox-stars D1), as main reads it.
const render = (
  origins: readonly StarOrigin[] | undefined,
  variant: 'row' | 'reader' = 'reader',
  starred: boolean | undefined = (origins?.length ?? 0) > 0,
  hiddenOrigins?: readonly StarOrigin[],
) =>
  act(async () =>
    root.render(
      variant === 'reader'
        ? React.createElement(InboxStar, { conversation, origins, starred, hiddenOrigins })
        : React.createElement(InboxRowStar, {
            conversation,
            origins,
            starred,
            hiddenOrigins,
            children: (control) => control,
          }),
    ),
  );
const pressS = (target: EventTarget = document.body) =>
  act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true })));

it('names every origin as line 3 says it', () => {
  expect(STAR_ORIGIN_LABEL).toEqual({
    gmail: 'Starred in Gmail',
    'apple-mail': 'Flagged in Apple Mail',
    'outlook-mail': 'Flagged in Outlook',
    slack: 'Starred channel in Slack',
    whatsapp: 'Starred in WhatsApp',
    brief: 'Starred in Brief',
  });
});

it('says that a source still has a star the user removed in Brief', () => {
  expect(STILL_STARRED_LABEL).toEqual({
    gmail: 'Still starred in Gmail',
    'apple-mail': 'Still flagged in Apple Mail',
    'outlook-mail': 'Still flagged in Outlook',
    slack: 'Still starred in Slack',
    whatsapp: 'Still starred in WhatsApp',
  });
});

// Value: protects=a source star is the one conversation control, set and removable, with no read-only mark beside it
// (inbox-filters "A conversation star is one Brief choice"); fails_when=the row draws the old Muted source mark or the
// click asks for a star instead of Remove star; why_new=unify-inbox-stars 4.1; seam=none
it.each([[['gmail']], [['apple-mail', 'brief']], [['slack']]] as const)(
  'a source-starred row (%j) draws one pressed button, no mark, and a click removes the star',
  async (origins) => {
    await render(origins, 'row');
    expect(host.querySelector('[role="img"]')).toBeNull();
    expect(host.querySelectorAll('button')).toHaveLength(1);
    const button = host.querySelector<HTMLButtonElement>('button[data-testid="inbox-row-star"]')!;
    expect([button.getAttribute('aria-label'), button.getAttribute('aria-pressed'), button.title]).toEqual([
      'Remove star',
      'true',
      'Remove star',
    ]);
    // A row never answers S: only the reader does.
    await pressS();
    expect(setInboxStar).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(setInboxStar).toHaveBeenCalledWith({ conversation, starred: false });
    expect([button.getAttribute('aria-label'), button.getAttribute('aria-pressed')]).toEqual(['Star', 'false']);
  },
);

it('the row toggle saves at once and stays shown while set', async () => {
  await render([], 'row');
  const button = host.querySelector<HTMLButtonElement>('button[data-testid="inbox-row-star"]')!;
  expect([button.getAttribute('aria-label'), button.getAttribute('aria-pressed')]).toEqual(['Star', 'false']);
  expect(button.classList.contains('brief-star-button--set')).toBe(false);
  await act(async () => button.click());
  expect(setInboxStar).toHaveBeenCalledWith({ conversation, starred: true });
  expect([button.getAttribute('aria-label'), button.getAttribute('aria-pressed')]).toEqual(['Remove star', 'true']);
  expect(button.classList.contains('brief-star-button--set')).toBe(true);
});

// Value: protects=an active Brief-local opt-out stays truthful: the tooltip and description name the source that
// still has its star, only for sources Brief never writes to (Decision 6); fails_when=the "Still" text is missing, or
// a Gmail or Outlook write that is still saving claims "Still starred in Gmail"; why_new=unify-inbox-stars 4.1; seam=none
it.each([
  ['slack', 'Still starred in Slack'],
  ['apple-mail', 'Still flagged in Apple Mail'],
  ['whatsapp', 'Still starred in WhatsApp'],
] as const)('a %s star removed in Brief says "%s" until the user stars again', async (origin, still) => {
  await render([], 'row', false, [origin]);
  const row = host.querySelector<HTMLButtonElement>('button[data-testid="inbox-row-star"]')!;
  expect([row.getAttribute('aria-label'), row.title, row.getAttribute('aria-description')]).toEqual([
    'Star',
    `Star · ${still}`,
    still,
  ]);
  await render([], 'reader', false, [origin]);
  const reader = host.querySelector<HTMLButtonElement>('button[data-testid="inbox-reader-star"]')!;
  expect([reader.getAttribute('aria-label'), reader.title, reader.getAttribute('aria-description')]).toEqual([
    'Star',
    `Star (S) · ${still}`,
    still,
  ]);
  // Starring again in Brief ends the opt-out: the control no longer says the source still has it.
  await act(async () => reader.click());
  expect([reader.title, reader.getAttribute('aria-description')]).toEqual(['Remove star (S)', null]);
});

// Value: protects=a set control still names a source star that a Brief-local choice hides (an Apple Mail thread
// with one opted-out flagged message and another starred message), and no control shows stale "Still" text while
// its own save is pending; fails_when=the text is dropped whenever the control is set, or it shows between an
// optimistic click and the re-read that brings the new hidden origins; why_new=group 4 fix round 1; seam=none
it('a set control names a hidden source star, and hides the text only while its own save is pending', async () => {
  let finish!: () => void;
  setInboxStar.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
  await render(['brief'], 'row', true, ['apple-mail']);
  const button = host.querySelector<HTMLButtonElement>('button[data-testid="inbox-row-star"]')!;
  expect([button.getAttribute('aria-pressed'), button.title, button.getAttribute('aria-description')]).toEqual([
    'true',
    'Remove star · Still flagged in Apple Mail',
    'Still flagged in Apple Mail',
  ]);
  // Remove star: the hidden origins the row carries describe the old state until the list reads it again.
  await act(async () => button.click());
  expect([button.title, button.getAttribute('aria-description')]).toEqual(['Star', null]);
  await act(async () => finish());
  expect([button.title, button.getAttribute('aria-description')]).toEqual(['Star', null]);
  // The re-read: not starred, the flag still hidden.
  await render([], 'row', false, ['apple-mail']);
  expect([button.title, button.getAttribute('aria-description')]).toEqual([
    'Star · Still flagged in Apple Mail',
    'Still flagged in Apple Mail',
  ]);
});

it('a failed save shows the "Still" text of the stored state again', async () => {
  setInboxStar.mockRejectedValueOnce(new Error('database-busy'));
  await render([], 'row', false, ['slack']);
  const button = host.querySelector<HTMLButtonElement>('button[data-testid="inbox-row-star"]')!;
  await act(async () => button.click());
  expect([button.getAttribute('aria-pressed'), button.title]).toEqual(['false', 'Star · Still starred in Slack']);
});

it.each(['gmail', 'outlook-mail'] as const)(
  'a hidden %s origin is a write still in progress, so the control does not say "Still"',
  async (origin) => {
    await render([], 'row', false, [origin]);
    const button = host.querySelector<HTMLButtonElement>('button[data-testid="inbox-row-star"]')!;
    expect([button.title, button.getAttribute('aria-description')]).toEqual(['Star', null]);
  },
);

it('gives focus to the list when removing a star removes its focused row', async () => {
  function List() {
    const [visible, setVisible] = React.useState(true);
    setInboxStar.mockImplementation(async () => setVisible(false));
    return React.createElement(
      'ol',
      { tabIndex: -1 },
      visible
        ? React.createElement(
            'li',
            null,
            React.createElement(InboxRowStar, {
              conversation,
              origins: ['brief'],
              starred: true,
              children: (control: React.ReactNode) => control,
            }),
          )
        : null,
    );
  }
  await act(async () => root.render(React.createElement(List)));
  const button = host.querySelector<HTMLButtonElement>('button[data-testid="inbox-row-star"]')!;
  await act(async () => {
    button.focus();
    button.click();
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(document.activeElement).toBe(host.querySelector('ol'));
});

it.each(['reader'] as const)(
  '%s star retains its native button type and focus through pending saves',
  async (variant) => {
    let finish!: () => void;
    setInboxStar.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await render([], variant);
    const button = host.querySelector<HTMLButtonElement>('button.inbox-star')!;
    expect(button.type).toBe('button');
    button.focus();
    await act(async () => button.click());
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(button);
    await act(async () => finish());
    expect(host.querySelector('button.inbox-star')).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(setInboxStar).toHaveBeenCalledTimes(1);
    expect(setInboxStar).toHaveBeenCalledWith({ conversation, starred: true });
  },
);

it('unknown stars draw an unset toggle and never say "not starred"', async () => {
  await render(undefined);
  expect(host.querySelector('button.inbox-star')?.getAttribute('aria-pressed')).toBe('false');
  expect(host.textContent).not.toMatch(/not starred/i);
});

it('the toggle is drawn optimistically before the save settles', async () => {
  let settle!: () => void;
  setInboxStar.mockImplementationOnce(() => new Promise<void>((resolve) => (settle = resolve)));
  await render([]);
  const button = host.querySelector<HTMLButtonElement>('button.inbox-star')!;
  await act(async () => button.click());
  expect(button.getAttribute('aria-pressed')).toBe('true');
  await act(async () => settle());
  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('a failed save reverts and offers Retry, which saves again', async () => {
  setInboxStar.mockRejectedValueOnce(new Error('database-busy'));
  await render(['brief']);
  await act(async () => host.querySelector<HTMLButtonElement>('button.inbox-star')!.click());
  expect(host.querySelector('button.inbox-star')?.getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not save the star.');
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!.click());
  expect(setInboxStar).toHaveBeenLastCalledWith({ conversation, starred: false });
  expect(host.querySelector('button.inbox-star')?.getAttribute('aria-pressed')).toBe('false');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('the reader draws a source star as its one set control and S removes it', async () => {
  await render(['slack'], 'reader');
  expect(host.querySelector('[role="img"]')).toBeNull();
  expect(host.querySelectorAll('button')).toHaveLength(1);
  const button = host.querySelector<HTMLButtonElement>('button.inbox-star')!;
  expect([button.getAttribute('aria-keyshortcuts'), button.getAttribute('aria-pressed'), button.title]).toEqual([
    'S',
    'true',
    'Remove star (S)',
  ]);
  await pressS();
  expect(setInboxStar).toHaveBeenCalledWith({ conversation, starred: false });
  expect(button.title).toBe('Star (S)');
  await pressS();
  expect(setInboxStar).toHaveBeenLastCalledWith({ conversation, starred: true });
  expect(button.title).toBe('Remove star (S)');
});

it('S is left to fields, menus, dialogs and modified keys', async () => {
  await render([], 'reader');
  const input = document.createElement('input');
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  const item = document.createElement('span');
  menu.append(item);
  document.body.append(input, menu);
  await pressS(input);
  await pressS(item);
  await act(async () =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true })),
  );
  expect(setInboxStar).not.toHaveBeenCalled();
  input.remove();
  menu.remove();
});

it('a set star is drawn filled, whatever its origin; an unset toggle is an outline', async () => {
  await render(['brief']);
  expect(host.querySelector('button.inbox-star svg.inbox-star__glyph')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('button.inbox-star')!.click());
  expect(host.querySelector('button.inbox-star svg')).toBeNull();
  expect(host.querySelector('button.inbox-star .brief-icon')?.textContent).toBe('star');
  await act(async () => root.render(null));
  await render(['whatsapp']);
  expect(host.querySelector('button.inbox-star svg.inbox-star__glyph')).not.toBeNull();
});

it('only the latest save may revert: an earlier failure never undoes a later choice', async () => {
  const saves: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  setInboxStar.mockImplementation(() => new Promise<void>((resolve, reject) => saves.push({ resolve, reject })));
  await render([]);
  const button = host.querySelector<HTMLButtonElement>('button.inbox-star')!;
  await act(async () => button.click()); // starred
  await act(async () => button.click()); // unstarred
  await act(async () => button.click()); // starred again
  expect(setInboxStar.mock.calls.map(([call]) => call.starred)).toEqual([true, false, true]);
  await act(async () => saves[2]!.resolve());
  await act(async () => saves[0]!.reject(new Error('database-busy')));
  await act(async () => saves[1]!.resolve());
  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('a held S key toggles once', async () => {
  await render([], 'reader');
  await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true })));
  await act(async () =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', repeat: true, bubbles: true })),
  );
  expect(setInboxStar).toHaveBeenCalledTimes(1);
});

// Value: protects=the control's state is the conversation's `starred` field, which main sets for a star of any origin
// (unify-inbox-stars D1), and an unknown state never draws a set star; fails_when=the control derives its state from
// the origins list again; why_new=unify-inbox-stars 4.1 replaces the BUG-007 rule (message stars now set the control);
// seam=none
it('the control reads its state from `starred`, on the row and in the reader', async () => {
  for (const variant of ['row', 'reader'] as const) {
    await render(undefined, variant, true);
    expect(host.querySelector('button.inbox-star')?.getAttribute('aria-pressed')).toBe('true');
    // An unknown state (no `starred`) is not a set star, whatever origins came with it.
    await act(async () =>
      root.render(
        variant === 'reader'
          ? React.createElement(InboxStar, { conversation, origins: ['brief'], starred: undefined })
          : React.createElement(InboxRowStar, {
              conversation,
              origins: ['brief'],
              starred: undefined,
              children: (control) => control,
            }),
      ),
    );
    expect(host.querySelector('button.inbox-star')?.getAttribute('aria-pressed')).toBe('false');
  }
});

it.each(['row', 'reader'] as const)('the %s control carries the shared star state class', async (variant) => {
  await render([], variant);
  const button = host.querySelector<HTMLButtonElement>('button.inbox-star')!;
  expect([button.classList.contains('brief-star-button'), button.classList.contains('brief-star-button--set')]).toEqual(
    [true, false],
  );
  await act(async () => button.click());
  expect(button.classList.contains('brief-star-button--set')).toBe(true);
});

// Value: protects=the 6 star states of docs/DESIGN.md "Stars" in the style sheet jsdom does not cascade: Muted at
// rest, Ink under the pointer, filled Ink when set and Muted under the pointer, the 2px Focus outline with a 3px
// offset, Input when unavailable, and no fill or border in any state; fails_when=a star gets the Ghost hover fill
// back, a state loses its color, or a star uses Rubric Red; why_new=unify-inbox-stars 4.3; seam=none
it('keeps the shared star states in ui.css, with no box and no Rubric Red', () => {
  const css = readFileSync('src/renderer/src/components/ui/ui.css', 'utf8').replace(/\s+/g, ' ');
  // The rule whose whole selector list is `selector`: it starts after a closing brace or a comment.
  const rule = (selector: string): string => {
    const at = [`} ${selector} {`, `*/ ${selector} {`].map((head) => css.indexOf(head)).find((i) => i >= 0) ?? -1;
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at + 1));
  };
  const hover = ":not(:disabled, [aria-disabled='true']):hover";
  const star = '.brief-star-button.brief-star-button';
  const box = rule(`${star}, ${star}${hover}`);
  expect(box).toContain('border-color: transparent;');
  expect(box).toContain('background: transparent;');
  expect(rule(star)).toContain('color: var(--brief-muted);');
  expect(rule(`${star}${hover}`)).toContain('color: var(--brief-ink);');
  expect(rule(`${star}.brief-star-button--set`)).toContain('color: var(--brief-ink);');
  expect(rule(`${star}.brief-star-button--set${hover}`)).toContain('color: var(--brief-muted);');
  const focus = rule(`${star}:focus-visible`);
  expect(focus).toContain('outline: 2px solid var(--brief-focus);');
  expect(focus).toContain('outline-offset: 3px;');
  const off = rule(`${star}:is(:disabled, [aria-disabled='true'])`);
  expect(off).toContain('color: var(--brief-input);');
  expect(off).toContain('background: transparent;');
  const stars = css.slice(css.indexOf('.brief-star-button'));
  expect(stars).not.toMatch(/--brief-brand|--brief-hover|--brief-action-hover/);
});
