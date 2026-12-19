// @vitest-environment jsdom
/** Inbox's person-first rows: who leads, by the anti-spoof rule, and the avatar's intro card. */
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InspectionItem, RowPerson } from '../../../../shared/web/sourceInspection';
import type { ContactDetail } from '../../../../shared/web/types';
import { TooltipProvider } from '../ui/tooltip';
import { InboxRow, SharedCardBody } from './InboxRow';
import { InboxSenderCard } from './InboxSenderCard';
import type { PersonCards } from './personCards';

/** An Inbox list item as the lists draw it: the `li` entry and, inside it, the row's own positioned box. */
const InboxItem = ({ children }: { children?: React.ReactNode }): JSX.Element =>
  React.createElement('li', null, React.createElement('div', { className: 'brief-inbox__item' }, children));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const person = (extra: Partial<RowPerson> = {}): RowPerson => ({
  kind: 'person',
  name: 'Ana Costa',
  to: false,
  more: 0,
  contact: { id: 'c-ana', name: 'Ana Costa', verified: true, avatarUri: null },
  identity: 'ana@x.com',
  ...extra,
});
const row = (extra: Partial<InspectionItem> = {}): InspectionItem => ({
  id: 'r1',
  source: 'gmail',
  accountId: 'a1',
  title: 'Q3 launch sync',
  preview: 'Can we move it?',
  timestamp: Date.now(),
  context: 'ambiguous',
  who: person(),
  ...extra,
});
const cards = (detail: ContactDetail | null = null): PersonCards => ({ read: vi.fn(async () => detail) });

function show(
  r: InspectionItem,
  c: PersonCards = cards(),
  prioritySummary?: { summary: string; compact?: string; version: string; loadOriginal: () => Promise<string | null> },
): void {
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(
            'ol',
            null,
            React.createElement(
              'li',
              { className: 'brief-inbox__item' },
              React.createElement(InboxRow, {
                row: r,
                selected: false,
                onSelect: () => undefined,
                cards: c,
                className: 'brief-inbox__row',
                prioritySummary,
              }),
            ),
          ),
        }),
      ),
    ),
  );
}
const text = (selector: string): string | null | undefined => container.querySelector(selector)?.textContent;

describe('InboxRow', () => {
  it('chooses complete wording when the available width crosses the measured detailed width', () => {
    let resize = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(onResize: () => void) {
          resize = onResize;
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const summary = 'Move the Q3 launch review to Thursday morning.';
      const compact = 'Move review to Thursday.';
      show(row(), cards(), { summary, compact, version: 'v1', loadOriginal: async () => null });
      const box = container.querySelector<HTMLElement>('.inbox-row__summary')!;
      const ruler = container.querySelector<HTMLElement>('.inbox-row__summary-ruler')!;
      const bounds = box.getBoundingClientRect();
      let width = 465.5;
      vi.spyOn(box, 'getBoundingClientRect').mockImplementation(() => ({ ...bounds, width }));
      vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue({ ...bounds, width: 500 });
      act(resize);
      expect(text('.inbox-row__summary-text')).toBe(compact);
      width = 500;
      act(resize);
      expect(text('.inbox-row__summary-text')).toBe(summary);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('loads original wording only during inspection and keeps the source preview while it loads', async () => {
    show(row());
    expect(text('.inbox-row__excerpt')).toBe('“Can we move it?”');
    expect(container.querySelector('[data-testid="inbox-row-summary"]')).toBeNull();
    let finish: (value: string | null) => void = () => {};
    const loadOriginal = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
    show(row(), cards(), { summary: 'Move the meeting to next week.', version: 'v1', loadOriginal });
    expect(text('[data-testid="inbox-row-summary"]')).toContain('Move the meeting to next week.');
    expect(loadOriginal).not.toHaveBeenCalled();
    const item = container.querySelector('.brief-inbox__item')!;
    await act(async () => item.dispatchEvent(new MouseEvent('mouseenter')));
    expect(loadOriginal).toHaveBeenCalledTimes(1);
    expect(text('.inbox-row__source-preview')).toBe('“Can we move it?”');
    await act(async () => finish('Can we move it next week?'));
    expect(text('[data-testid="inbox-row-original"]')).toBe('“Can we move it next week?”');
    expect(container.querySelector('[data-testid="inbox-row-summary"] .brief-icon')?.textContent).toBe('auto_awesome');
    expect(container.querySelector('[data-inbox-record="r1"]')).not.toBeNull();
  });
  it('ignores an original read from a replaced source version', async () => {
    let finishOld: (value: string | null) => void = () => {};
    const old = {
      summary: 'First summary',
      version: 'v1',
      loadOriginal: () =>
        new Promise<string | null>((resolve) => {
          finishOld = resolve;
        }),
    };
    show(row(), cards(), old);
    await act(async () => container.querySelector('.brief-inbox__item')!.dispatchEvent(new MouseEvent('mouseenter')));
    show(row(), cards(), { summary: 'New summary', version: 'v2', loadOriginal: async () => 'New source wording' });
    await act(async () => undefined);
    await act(async () => finishOld('Stale source wording'));
    expect(text('[data-testid="inbox-row-original"]')).toBe('“New source wording”');
    expect(text('[data-testid="inbox-row-summary"]')).toContain('New summary');
  });
  it('renders a supplied email name literally and keeps an unverified sender neutral', () => {
    show(
      row({
        who: person({
          name: '<img src=x onerror=alert(1)>',
          contact: { id: 'c-unknown', name: null, verified: false, avatarUri: 'untrusted-photo' },
        }),
      }),
    );
    expect(text('.inbox-row__name')).toBe('<img src=x onerror=alert(1)>');
    expect(container.querySelector('.inbox-row__name img, .inbox-row__avatar img')).toBeNull();
    expect(container.querySelector('.inbox-row__avatar .avatar--glyph')).not.toBeNull();
  });

  it('names a shared number by its label with a household mark, and its card lists every holder (add-contact-management)', () => {
    const shared = {
      label: "Parents' home",
      holders: [
        { id: 'c-helena', name: 'Helena Morgan' },
        { id: 'c-joao', name: 'João Morgan' },
      ],
    };
    show(
      row({
        source: 'imessage',
        title: null,
        preview: 'Did you book the flights?',
        who: person({ name: "Parents' home", identity: '+14155550100', contact: null, shared }),
      }),
    );
    expect(text('.inbox-row__who')).toBe("Parents' home");
    const mark = container.querySelector('[data-testid="inbox-row-shared"]')!;
    expect(mark.getAttribute('aria-label')).toBe("Parents' home, shared by Helena Morgan and João Morgan");
    expect(container.querySelector('a.inbox-row__avatar')).toBeNull();
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(SharedCardBody, {
            who: person({ name: "Parents' home", identity: '+14155550100', contact: null, shared }),
          }),
        ),
      ),
    );
    const card = container.querySelector('[data-testid="inbox-shared-card"]')!;
    expect(card.textContent).toContain('Helena Morgan');
    expect([...card.querySelectorAll('a')].every((link) => link.textContent?.startsWith('View profile'))).toBe(true);
    expect(card.querySelectorAll('a')).toHaveLength(2);
    expect([...card.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/contact/c-helena',
      '/contact/c-joao',
    ]);
  });

  it('leads with the person and the subject and quotes the excerpt, in two lines', () => {
    show(row());
    expect(text('.inbox-row__who')).toBe('Ana Costa');
    expect(text('.inbox-row__line1 .inbox-row__subject')).toBe('Q3 launch sync');
    expect(container.querySelector('.inbox-row__line1 .inbox-row__bar')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.inbox-row__line1 .inbox-row__date')).not.toBeNull();
    expect(text('.inbox-row__line2')).toBe('\u201CCan we move it?\u201D');
    const avatar = container.querySelector<HTMLAnchorElement>('[data-testid="inbox-person-row"], a.inbox-row__avatar')!;
    expect(avatar.getAttribute('href')).toBe('/contact/c-ana');
    expect(avatar.getAttribute('aria-label')).toBe('Ana Costa: open Contact');
    // The record button comes first, so focus restore lands on it, not on the avatar.
    expect(container.querySelector('li')!.firstElementChild?.getAttribute('data-testid')).toBe('inbox-row');
  });

  it('shows a stranger by address with a person glyph, never initials', () => {
    show(
      row({
        who: person({
          name: 'ceo@evil.example',
          identity: 'ceo@evil.example',
          contact: { id: 'c-x', name: 'Ana Costa', verified: false, avatarUri: null },
        }),
      }),
    );
    expect(text('.inbox-row__who')).toBe('ceo@evil.example');
    expect(container.querySelector('.inbox-row__avatar .avatar--glyph')).not.toBeNull();
    expect(container.querySelector('.inbox-row__avatar .avatar--sm')).not.toBeNull();
    expect(container.querySelector('a.inbox-row__avatar')!.getAttribute('aria-label')).toBe(
      'ceo@evil.example: open Contact',
    );
  });

  it('names who the user wrote to, a group with its writer, and the user as Me', () => {
    show(row({ who: person({ to: true, more: 2 }) }));
    expect(text('.inbox-row__who')).toBe('To Ana Costa +2');
    show(
      row({
        source: 'whatsapp',
        title: null,
        preview: 'See you at 7',
        who: {
          kind: 'group',
          name: 'Lisbon crew',
          to: false,
          more: 0,
          contact: null,
          identity: null,
          sender: 'Bob Chen',
        },
      }),
    );
    expect(text('.inbox-row__who')).toBe('Lisbon crew');
    expect(text('.inbox-row__line1 .inbox-row__subject')).toBe('Bob Chen');
    expect(text('.inbox-row__line2')).toBe('\u201CSee you at 7\u201D');
    expect(container.querySelector('a.inbox-row__avatar')).toBeNull();
    show(row({ who: { kind: 'me', name: 'Me', to: false, more: 0, contact: null, identity: null } }));
    expect(text('.inbox-row__me')).toBe('Me');
  });

  it('keeps a record that names no one title-first, with no avatar', () => {
    const { who: _none, ...note } = row({ source: 'apple-notes', title: 'Groceries', preview: 'Milk, bread' });
    show(note);
    expect(text('.inbox-row__line1 .inbox-row__name')).toBe('Groceries');
    expect(container.querySelector('.inbox-row__line1 .inbox-row__subject')).toBeNull();
    expect(text('.inbox-row__line2')).toBe('\u201CMilk, bread\u201D');
    expect(container.querySelector('.inbox-row__avatar')).toBeNull();
  });

  it('holds the avatar column for a person source the Contact pass has not reached, with its chat label', () => {
    show(row({ source: 'imessage', title: null, preview: 'dinner at 7?', label: 'Family', who: null }));
    expect(text('.inbox-row__line1 .inbox-row__name')).toBe('Family');
    expect(text('.inbox-row__line2')).toBe('\u201Cdinner at 7?\u201D');
    expect(container.querySelectorAll('.inbox-row__line')).toHaveLength(2);
    expect(container.querySelector('span.inbox-row__avatar .avatar--glyph')).not.toBeNull();
    expect(container.querySelector('a.inbox-row__avatar')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-row"]')!.classList.contains('inbox-row--person')).toBe(true);
  });

  it('opens the intro card on focus, reading the Contact once, and says when it is not on a card', async () => {
    const detail = {
      id: 'c-x',
      displayName: 'Ana Costa',
      avatarUri: null,
      lastInteractionAt: null,
      contentCount: 3,
      kind: 'person',
      identityCount: 1,
      identifiers: [],
      metadataJson: null,
    } as unknown as ContactDetail;
    const c = cards(detail);
    show(
      row({
        who: person({
          name: 'ceo@evil.example',
          identity: 'ceo@evil.example',
          contact: { id: 'c-x', name: 'Ana Costa', verified: false, avatarUri: null },
        }),
      }),
      c,
    );
    act(() => container.querySelector<HTMLAnchorElement>('a.inbox-row__avatar')!.focus());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const card = document.querySelector('[data-testid="inbox-person-card"]')!;
    expect(card.textContent).toContain('ceo@evil.example');
    expect(card.textContent).toContain('Not on your contact cards');
    expect(card.textContent).toContain('Person · 1 identity · 3 source items');
    // The sender-written name of an unverified Contact never appears on its card.
    expect(card.querySelector('.inbox-card__name')).toBeNull();
    expect(card.querySelector('a.contact-profile-card__view')!.getAttribute('href')).toBe('/contact/c-x');
    expect(c.read).toHaveBeenCalledTimes(1);
  });
});

describe('Inbox row More', () => {
  it('keeps the date and row selection independent from the menu and its read action', async () => {
    const onSelect = vi.fn();
    const onToggle = vi.fn();
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(InboxRow, {
              row: row(),
              selected: false,
              unread: true,
              onSelect,
              cards: cards(),
              className: 'brief-inbox__row',
              readAction: { onToggle },
            }),
          ),
        ),
      ),
    );
    const record = container.querySelector('[data-testid="inbox-row"]')!;
    const more = container.querySelector<HTMLButtonElement>('[data-testid="inbox-row-more"]')!;
    expect(record.contains(more)).toBe(false);
    expect(record.querySelector('.inbox-row__date')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-row-read"]')).toBeNull();
    await act(async () => {
      more.focus();
      more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(document.querySelector('[data-testid="inbox-row-read"]')?.textContent).toContain('Mark as read');
    expect(record.getAttribute('aria-pressed')).toBe('false');
    expect(record.querySelector('.inbox-row__date')).not.toBeNull();
    await act(async () => document.querySelector<HTMLElement>('[data-testid="inbox-row-read"]')!.click());
    expect(onToggle).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });
});

// Value: protects=inbox-attention "Each Prioritized row has quick actions" (scenarios "Pointer on a row" and "A row
// that does not wait"): a waiting row has a Done for now button on line 1 before the date, outside the record button,
// that names the row and never selects it; More holds no Done; a row without a Done action has no Done button;
// fails_when=Done stays in More, nests in the record button, sits after the date, selects the row, or shows on a row
// that does not wait; why_new=add-inbox-priorities 6.2; seam=none
describe('Done for now on the row', () => {
  function waiting(attentionActions: { done?: () => void; mute(): void } | undefined, onSelect = vi.fn()): void {
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(TooltipProvider, {
            delayDuration: 0,
            children: React.createElement(
              'ol',
              null,
              React.createElement(
                InboxItem,
                null,
                React.createElement(InboxRow, {
                  row: row(),
                  selected: false,
                  unread: true,
                  onSelect,
                  cards: cards(),
                  className: 'brief-inbox__row',
                  readAction: { onToggle: vi.fn() },
                  attentionActions,
                }),
              ),
            ),
          }),
        ),
      ),
    );
  }
  const done = () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-row-done"]');
  const record = () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-row"]')!;

  it('puts the Done button on line 1 before the date, beside the record button, and keeps it out of More', async () => {
    const onDone = vi.fn(),
      onSelect = vi.fn();
    waiting({ done: onDone, mute: vi.fn() }, onSelect);
    const button = done()!;
    expect(button).not.toBeNull();
    expect(record().contains(button)).toBe(false);
    expect(button.getAttribute('aria-label')).toBe('Done for now: Ana Costa, Q3 launch sync');
    // The slot the button is drawn over sits on line 1, directly before the date.
    const slot = record().querySelector('.inbox-row__line1 > .inbox-row__done-slot')!;
    expect(slot).not.toBeNull();
    expect(slot.getAttribute('aria-hidden')).toBe('true');
    expect(slot.nextElementSibling?.classList.contains('inbox-row__date')).toBe(true);
    // Tab order: the record button, then Done, then the end controls.
    const li = container.querySelector('li')!;
    const order = [
      ...li.querySelectorAll(
        '[data-testid="inbox-row"], [data-testid="inbox-row-done"], [data-testid="inbox-row-more"]',
      ),
    ];
    expect(order.map((el) => el.getAttribute('data-testid'))).toEqual([
      'inbox-row',
      'inbox-row-done',
      'inbox-row-more',
    ]);
    await act(async () => button.click());
    expect(onDone).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
    expect(record().getAttribute('aria-pressed')).toBe('false');
    expect(record().getAttribute('data-unread')).toBe('true');
    // More holds no Done for now.
    const more = container.querySelector<HTMLButtonElement>('[data-testid="inbox-row-more"]')!;
    await act(async () => {
      more.focus();
      more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const labels = [...document.querySelectorAll('.inbox-row-menu [role="menuitem"]')].map((el) => el.textContent);
    expect(labels.some((text) => text?.includes('Done for now'))).toBe(false);
    expect(labels.some((text) => text?.includes('Mute conversation'))).toBe(true);
  });

  it('draws no Done button on a row that does not wait', () => {
    waiting({ mute: vi.fn() });
    expect(done()).toBeNull();
    expect(record().querySelector('.inbox-row__done-slot')).toBeNull();
    waiting(undefined);
    expect(done()).toBeNull();
  });

  it('anchors the Done button over its slot in the style sheet and never hides it at rest', () => {
    const css = readFileSync('src/renderer/src/styles/inbox.css', 'utf8').replace(/\s+/g, ' ');
    const rule = (selector: string): string => {
      const at = css.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf('}', at));
    };
    expect(css).toContain('anchor-scope: --inbox-sender, --inbox-done;');
    const slot = rule('.brief-theme .inbox-row__done-slot');
    expect(slot).toContain('anchor-name: --inbox-done;');
    expect(slot).toContain('flex: none;');
    const button = rule('.brief-theme .inbox-row__done');
    expect(button).toContain('position: absolute;');
    expect(button).toContain('position-anchor: --inbox-done;');
    expect(button).toContain('left: anchor(left);');
    // Muted at rest, Ink under the pointer, the focus ring as More's.
    expect(rule('.brief-theme .inbox-row__done:focus-visible')).toContain('outline: 2px solid var(--brief-focus);');
    expect(css).not.toMatch(/inbox-row__done[^{]*\{[^}]*display: none/);
    // A coarse pointer: a 44px target that starts at the row's top edge, never above it.
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'));
    const coarseButton = coarse.slice(coarse.indexOf('.brief-theme .inbox-row__done {'));
    expect(coarseButton.slice(0, coarseButton.indexOf('}'))).toContain('top: 0;');
    expect(coarseButton.slice(0, coarseButton.indexOf('}'))).toContain('height: 44px;');
  });
});

describe('InboxRow two lines', () => {
  function two(r: InspectionItem, extra: Record<string, unknown> = {}): HTMLButtonElement {
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(TooltipProvider, {
            delayDuration: 0,
            children: React.createElement(
              'ol',
              null,
              React.createElement(
                InboxItem,
                null,
                React.createElement(InboxRow, {
                  row: r,
                  selected: false,
                  onSelect: () => undefined,
                  cards: cards(),
                  className: 'brief-inbox__row',
                  ...extra,
                }),
              ),
            ),
          }),
        ),
      ),
    );
    return container.querySelector<HTMLButtonElement>('[data-testid="inbox-row"]')!;
  }
  /** Line 1's parts in order, by role: the lead, the mark, the bar, the subject, the date. */
  const parts = (): string[] =>
    [...container.querySelector('.inbox-row__line1')!.querySelectorAll('*')]
      .map((el): string | null =>
        el.classList.contains('inbox-row__who') ||
        (el.classList.contains('inbox-row__name') && !el.closest('.inbox-row__who'))
          ? 'lead'
          : el.classList.contains('brief-source-logo')
            ? 'mark'
            : el.classList.contains('inbox-row__bar')
              ? 'bar'
              : el.classList.contains('inbox-row__subject')
                ? 'subject'
                : el.classList.contains('inbox-row__date')
                  ? 'date'
                  : null,
      )
      .filter((part): part is string => part !== null);

  it('renders a mail row in exactly two lines: the sender, the 14 px mark, the bar and subject, the date', () => {
    const button = two(row(), { messageCount: 3 });
    expect(container.querySelectorAll('.inbox-row__line')).toHaveLength(2);
    expect(parts()).toEqual(['lead', 'mark', 'bar', 'subject', 'date']);
    const mark = container.querySelector('.inbox-row__line1 .brief-source-logo')!;
    expect(mark.querySelector('[width="14"], [style*="14px"]')).not.toBeNull();
    expect(container.querySelector('.inbox-row__meta')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-row-why"]')).toBeNull();
    // The count leaves the row's lines but stays in its accessible name.
    expect(button.textContent).toContain('3 messages');
    expect(container.querySelector('.inbox-row__line1')!.textContent).not.toContain('messages');
    expect(container.querySelector('.inbox-row__line2')!.textContent).not.toContain('messages');
    expect(button.querySelector('button, a, [role="button"]')).toBeNull();
  });

  it('draws no separator when no subject follows the sender', () => {
    two(row({ title: null }));
    expect(parts()).toEqual(['lead', 'mark', 'date']);
  });

  it('reads a channel row as the channel, the mark, the bar and the writer', () => {
    two(
      row({
        source: 'slack',
        title: null,
        preview: 'Rehearsal moved to 6',
        who: {
          kind: 'group',
          name: '#tds-traveling-band',
          to: false,
          more: 0,
          contact: null,
          identity: null,
          sender: 'Patrick Scully',
        },
      }),
    );
    expect(parts()).toEqual(['lead', 'mark', 'bar', 'subject', 'date']);
    expect(text('.inbox-row__line1 .inbox-row__who')).toBe('#tds-traveling-band');
    expect(text('.inbox-row__line1 .inbox-row__subject')).toBe('Patrick Scully');
  });

  it('puts the mark after a note title and offers no sender trigger', () => {
    const { who: _none, ...note } = row({ source: 'apple-notes', title: 'Groceries', preview: 'Milk, bread' });
    two(note);
    expect(parts()).toEqual(['lead', 'mark', 'date']);
    expect(container.querySelector('[data-testid="inbox-row-sender"]')).toBeNull();
    expect(container.querySelectorAll('.inbox-row__line')).toHaveLength(2);
  });

  // Value: protects=Review Focus 4 (a long sender and subject at a 444 px pane keep the date and the mark whole) and the
  // handoff's row geometry, in the style sheet that jsdom does not lay out; fails_when=the date or the mark can shrink,
  // the subject stops truncating, or the row, avatar column or padding sizes drift; why_new=compact-inbox-density 4.2
  it('keeps the date and the mark whole and truncates the subject and the sender first', () => {
    const sender = 'A'.repeat(80),
      subject = 'S'.repeat(120);
    two(row({ title: subject, who: person({ name: sender }) }));
    expect(text('.inbox-row__line1 .inbox-row__name')).toBe(sender);
    expect(text('.inbox-row__line1 .inbox-row__subject')).toBe(subject);
    expect(container.querySelector('.inbox-row__line1 .inbox-row__mark')).not.toBeNull();
    expect(text('.inbox-row__line1 .inbox-row__date')!.length).toBeGreaterThan(0);
    const css = readFileSync('src/renderer/src/styles/inbox.css', 'utf8');
    const rule = (selector: string): string => {
      const at = css.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf('}', at));
    };
    expect(rule('.brief-theme .inbox-row__date')).toContain('flex: none;');
    expect(rule('.brief-theme .inbox-row__date')).toContain('font: var(--brief-type-mono);');
    expect(rule('.brief-theme .inbox-row__lead > .brief-source-logo')).toContain('flex: none;');
    const subjectRule = rule('.brief-theme .inbox-row__subject');
    expect(subjectRule).toContain('text-overflow: ellipsis;');
    expect(subjectRule).toContain('min-width: 0;');
    const box = rule('.brief-theme .brief-inbox__list > li > :where(.brief-inbox__item) > .brief-inbox__row');
    expect(box).toContain('min-height: 60px;');
    expect(box).toContain('padding: 8px 12px;');
    expect(box).toContain('gap: 2px;');
    expect(
      rule('.brief-theme .brief-inbox__list > li > :where(.brief-inbox__item) > .brief-inbox__row.inbox-row--person'),
    ).toContain('padding-left: 64px;');
    const avatar = rule('.brief-theme .inbox-row__avatar');
    expect(avatar).toContain('width: 42px;');
    expect(avatar).toContain('top: 8px;');
    expect(avatar).toContain('bottom: 8px;');
    expect(css).not.toContain('.inbox-row__meta');
    expect(css).not.toContain('inbox-row--why');
  });
});

// Value: protects=the sender trigger (inbox-attention "The user can change the sender's attention in the sender card",
// D4): one focusable control around the sender's name and mark, a sibling of the record button that never selects the
// row, on the writer of a channel row, and absent without a card; fails_when=the trigger nests in the record button,
// selects the row, wraps the channel name, or loses its popup state; why_new=compact-inbox-density 5.2
describe('InboxRow sender trigger', () => {
  const channel = (): InspectionItem =>
    row({
      source: 'slack',
      title: null,
      preview: 'Rehearsal moved to 6',
      who: {
        kind: 'group',
        name: '#tds-traveling-band',
        to: false,
        more: 0,
        contact: null,
        identity: null,
        sender: 'Patrick Scully',
      },
    });
  /** The row with a card whose open state the harness keeps, as the page does. */
  function withCard(
    r: InspectionItem,
    spies: { onSelect?: () => void; onOpenChange?: (open: boolean) => void; initial?: boolean } = {},
    card: React.ReactNode = React.createElement('button', { 'data-testid': 'card-action' }, 'Always'),
  ): void {
    function Harness(): JSX.Element {
      const [open, setOpen] = React.useState(spies.initial ?? false);
      return React.createElement(
        InboxItem,
        null,
        React.createElement(InboxRow, {
          row: r,
          selected: false,
          onSelect: spies.onSelect ?? (() => undefined),
          cards: cards(),
          className: 'brief-inbox__row',
          attentionActions: { done: vi.fn(), mute: vi.fn() },
          senderCard: {
            open,
            onOpenChange: (next: boolean) => {
              spies.onOpenChange?.(next);
              setOpen(next);
            },
            card,
          },
        }),
      );
    }
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(TooltipProvider, {
            delayDuration: 0,
            children: React.createElement('ol', null, React.createElement(Harness)),
          }),
        ),
      ),
    );
  }
  const trigger = () => container.querySelector<HTMLElement>('[data-testid="inbox-row-sender"]')!;
  const recordButton = () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-row"]')!;
  const key = (target: Element, name: string) =>
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    });

  it('keeps the attention target on the name when the heading has spare width and extra recipients', () => {
    withCard(row({ title: null, who: person({ to: true, more: 2 }) }), {});
    const lead = recordButton().querySelector('.inbox-row__lead--alone')!;
    expect(lead.classList.contains('inbox-row__sender-slot')).toBe(false);
    expect(lead.querySelector('.inbox-row__sender-slot')?.textContent).toBe('Ana Costa');
    expect(lead.textContent).toContain('To Ana Costa +2');
    expect(trigger().textContent).toBe('Ana Costa');
  });

  it('wraps just the sender name in a popup button beside the record button', () => {
    const onOpenChange = vi.fn(),
      onSelect = vi.fn();
    withCard(row(), { onOpenChange, onSelect });
    const t = trigger();
    expect(t.getAttribute('role')).toBe('button');
    expect(t.tabIndex).toBe(0);
    expect(t.getAttribute('aria-haspopup')).toBe('dialog');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(t.querySelector('.inbox-row__sender-name')?.textContent).toBe('Ana Costa');
    expect(t.querySelector('.brief-source-logo')).toBeNull();
    expect(recordButton().querySelector('.inbox-row__sender-slot')?.textContent).toBe('Ana Costa');
    expect(t.closest('[data-testid="inbox-row"]')).toBeNull();
    expect(recordButton().contains(t)).toBe(false);
    expect(container.querySelector('.brief-inbox__item')!.firstElementChild).toBe(recordButton());
    // The record button keeps the name for its accessible name.
    expect(recordButton().textContent).toContain('Ana Costa');
    key(t, 'Enter');
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(t.getAttribute('aria-expanded')).toBe('true');
    expect(t.querySelector('.inbox-row__sender-name')!.classList.contains('inbox-row__sender-name--open')).toBe(true);
    // The quick actions show while the card is open.
    expect(container.querySelector('[data-testid="inbox-row-more"]')).not.toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('opens on Space and on a click, and a click never selects the row', () => {
    const onOpenChange = vi.fn(),
      onSelect = vi.fn();
    withCard(row(), { onOpenChange, onSelect });
    key(trigger(), ' ');
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    withCard(row(), { onOpenChange, onSelect });
    onOpenChange.mockClear();
    act(() => trigger().click());
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="card-action"]')).not.toBeNull();
  });

  it('puts the trigger on the writer of a channel row and leaves the channel name plain', () => {
    withCard(channel());
    expect(trigger().querySelector('.inbox-row__sender-name')?.textContent).toBe('Patrick Scully');
    expect(trigger().textContent).not.toContain('#tds-traveling-band');
    expect(trigger().querySelector('.brief-source-logo')).toBeNull();
    expect(text('.inbox-row__line1 .inbox-row__who')).toBe('#tds-traveling-band');
    expect(container.querySelector('.inbox-row__line1 .inbox-row__who')!.closest('[role="button"]')).toBeNull();
  });

  it('leaves the name plain without a card', () => {
    show(row());
    expect(container.querySelector('[data-testid="inbox-row-sender"]')).toBeNull();
    expect(container.querySelector('[role="button"]')).toBeNull();
  });

  // Value: protects=Review Focus 5 and the keyboard scenario: a tap opens the card without selecting the row, Escape
  // closes it with focus on the trigger, and the card's controls follow Reset, the setting, then What do these do?;
  // fails_when=a coarse pointer cannot open the card, a tap selects the row, Escape leaves focus in the removed card, or
  // the Tab order changes; why_new=compact-inbox-density-and-controls 5.4
  it('opens on a tap without selecting the row', () => {
    const onOpenChange = vi.fn(),
      onSelect = vi.fn();
    withCard(row(), { onOpenChange, onSelect });
    act(() => {
      trigger().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
      trigger().dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch' }));
    });
    act(() => trigger().click());
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-testid="card-action"]')).not.toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('closes on Escape inside the card and returns focus to the trigger', async () => {
    const onOpenChange = vi.fn();
    withCard(row(), { onOpenChange });
    act(() => trigger().focus());
    key(trigger(), 'Enter');
    const action = document.querySelector<HTMLButtonElement>('[data-testid="card-action"]')!;
    act(() => action.focus());
    key(action, 'Escape');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(document.querySelector('[data-testid="card-action"]')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  // Value: protects=inbox-attention "the card SHALL stay open … while the user uses its controls": a card opened by
  // hover becomes a pressed card once the user presses or focuses inside it, so the pointer leaving it no longer closes
  // it and focus never drops to the page; fails_when=a hover card closes under a pressed or focused control;
  // why_new=review finding 3 (compact-inbox-density-and-controls)
  describe('a hover-opened card in use', () => {
    const pointer = (target: Element, type: string, relatedTarget: EventTarget | null = null) =>
      act(() => {
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', relatedTarget }));
      });
    const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
    const action = () => document.querySelector<HTMLButtonElement>('[data-testid="card-action"]');
    async function hoverOpen(): Promise<HTMLElement> {
      pointer(trigger(), 'pointerover');
      await pause(450);
      expect(action()).not.toBeNull();
      const surface = document.querySelector<HTMLElement>('.inbox-sender-card__surface')!;
      pointer(trigger(), 'pointerout', surface);
      pointer(surface, 'pointerover', trigger());
      return surface;
    }
    it('closes when the pointer leaves a card the user did not use', async () => {
      const onOpenChange = vi.fn();
      withCard(row(), { onOpenChange });
      const surface = await hoverOpen();
      pointer(surface, 'pointerout', document.body);
      await pause(200);
      expect(onOpenChange).toHaveBeenLastCalledWith(false);
      expect(action()).toBeNull();
    });
    it('stays open after a press inside it when the pointer leaves', async () => {
      const onOpenChange = vi.fn();
      withCard(row(), { onOpenChange });
      const surface = await hoverOpen();
      pointer(action()!, 'pointerdown');
      act(() => action()!.click());
      pointer(surface, 'pointerout', document.body);
      await pause(200);
      expect(onOpenChange).not.toHaveBeenCalledWith(false);
      expect(action()).not.toBeNull();
    });
    it('stays open while focus is inside it when the pointer leaves', async () => {
      const onOpenChange = vi.fn();
      withCard(row(), { onOpenChange });
      const surface = await hoverOpen();
      act(() => action()!.focus());
      pointer(surface, 'pointerout', document.body);
      await pause(200);
      expect(onOpenChange).not.toHaveBeenCalledWith(false);
      expect(document.activeElement).toBe(action());
      // Now a pressed card: Escape closes it and returns focus to the trigger.
      key(action()!, 'Escape');
      await pause(0);
      expect(action()).toBeNull();
      expect(document.activeElement).toBe(trigger());
    });
  });

  it('orders the card controls: Reset, the three choices, then What do these do?', () => {
    withCard(
      row(),
      { initial: true },
      React.createElement(InboxSenderCard, {
        source: 'gmail',
        place: 'Work',
        contact: {
          level: 'never',
          explicit: true,
          source: { kind: 'personal' },
          inherited: { level: 'always', source: { kind: 'favorites' } },
        },
        contactName: 'Ana Costa',
        onSave: async () => undefined,
        onReset: async () => undefined,
      }),
    );
    const card = document.querySelector('[data-testid="inbox-sender-card"]')!;
    const focusable = [...card.querySelectorAll<HTMLElement>('button, [tabindex]')].filter((el) => el.tabIndex >= 0);
    expect(
      focusable.map((el) =>
        [...el.childNodes]
          .filter((node) => !(node instanceof Element && node.classList.contains('brief-icon')))
          .map((node) => node.textContent)
          .join(''),
      ),
    ).toEqual(['Reset', 'Always', 'By priority', 'Never', 'What do these do?']);
  });
});

// Value: protects=the reference row states (compact-inbox-density-and-controls 8.2), in the style sheet that jsdom does
// not cascade: the open row's 2 px Rubric rule and Hover Wash and every row's hairline survive search.css's
// `button.search-row` reset, an unread row's sender trigger draws the name in 700, and the date ends at the row's 12 px
// end inset at rest; fails_when=a selector loses to the reset or the name falls back to 400; why_new=8.2 scoring
it('keeps the selected, unread and at-rest row states in the style sheet', () => {
  // One space for each run of white space: a long selector wraps over lines.
  const css = readFileSync('src/renderer/src/styles/inbox.css', 'utf8').replace(/\s+/g, ' ');
  const rule = (selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };
  const row = rule('.brief-theme .brief-inbox__list > li > :where(.brief-inbox__item) > button.brief-inbox__row');
  expect(row).toContain('border-bottom: 1px solid var(--brief-outline);');
  expect(row).toContain('border-left: 2px solid transparent;');
  const selected = rule(
    '.brief-theme .brief-inbox__list > li > :where(.brief-inbox__item) > button.brief-inbox__row.record-row--selected',
  );
  expect(selected).toContain('border-left-color: var(--brief-brand);');
  expect(selected).toContain('background: var(--brief-hover);');
  expect(
    rule(
      '.brief-theme .inbox-row--unread ~ .inbox-row__sender-trigger :is(.inbox-row__who, .inbox-row__name, .inbox-row__sender-name)',
    ),
  ).toContain('font-weight: 700;');
  expect(
    rule(
      '.brief-theme .brief-inbox__list > li > :where(.brief-inbox__item) > .brief-inbox__row.inbox-row--with-more > .inbox-row__line1',
    ),
  ).toContain('padding-inline-end: var(--inbox-row-action-space, 28px);');
});

// The at-rest rule of the row's end controls (unify-inbox-stars D7, layout A), as inbox.css writes it.
const REST_ACTIONS =
  '.brief-inbox__item:not(:hover, :focus-within) > .brief-inbox__row:not(.inbox-row--open) ~ .inbox-row__actions:not([data-menu-open])';
const REST_MORE = `${REST_ACTIONS} > .inbox-row__more-trigger`,
  REST_STAR = `${REST_ACTIONS} > .inbox-star:not(.brief-star-button--set)`;
const AT_REST = `${REST_MORE}, ${REST_STAR}`;

// Value: protects=the row layout of docs/DESIGN.md "Stars": at rest More and an unset star take no space, so the date
// sits at the end edge or before a set star; hover, focus in the row and an open menu show both and move the date
// toward the start; a coarse pointer always shows both; More has no box; fails_when=the controls keep their space at
// rest (opacity instead of display), stay hidden under focus or an open menu, or More gets its fill back;
// why_new=unify-inbox-stars 4.4; seam=none
it('takes the end controls out of the layout at rest and shows them on hover, focus or an open menu', () => {
  // One space for each run of white space, and none inside parentheses: Prettier wraps a long selector over lines.
  const css = readFileSync('src/renderer/src/styles/inbox.css', 'utf8')
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')');
  const fine = css.slice(css.indexOf('@media (pointer: fine) { /* Row end controls at rest'));
  // The rule whose whole selector list is `selector`: it starts after a brace or a comment.
  const rule = (from: string, selector: string): string => {
    const at = [`} ${selector} {`, `{ ${selector} {`, `*/ ${selector} {`]
      .map((head) => from.indexOf(head))
      .find((i) => i >= 0);
    expect(at, selector).toBeDefined();
    return from.slice(at!, from.indexOf('}', at! + 1));
  };
  expect(rule(fine, `.brief-theme ${REST_MORE}, .brief-theme ${REST_STAR}`)).toContain('display: none;');
  const rest =
    '.brief-theme .brief-inbox__item:not(:hover, :focus-within):not(:has(> .inbox-row__actions[data-menu-open], > .inbox-row--open))';
  expect(rule(fine, rest)).toContain('--inbox-row-action-space: 0px;');
  expect(rule(fine, `${rest}:has(> .inbox-row__actions > .brief-star-button--set)`)).toContain(
    '--inbox-row-action-space: 28px;',
  );
  expect(
    rule(css, '.brief-theme .brief-inbox__item:has(> .inbox-row__actions > .inbox-star + .inbox-row__more-trigger)'),
  ).toContain('--inbox-row-action-space: 60px;');
  // More: no fill and no border in any state; Muted at rest, Ink under the pointer and while its menu is open.
  const more = rule(
    css,
    ".brief-theme .inbox-row__more-trigger.inbox-row__more-trigger, .brief-theme .inbox-row__more-trigger:not(:disabled):hover, .brief-theme .inbox-row__more-trigger[data-state='open']",
  );
  expect(more).toContain('border-color: transparent;');
  expect(more).toContain('background: transparent;');
  expect(more).toContain('color: var(--brief-muted);');
  expect(
    rule(
      css,
      ".brief-theme .inbox-row__more-trigger:not(:disabled):hover, .brief-theme .inbox-row__more-trigger[data-state='open']",
    ),
  ).toContain('color: var(--brief-ink);');
  const focus = rule(css, '.brief-theme .inbox-row__more-trigger:focus-visible');
  expect(focus).toContain('outline: 2px solid var(--brief-focus);');
  expect(focus).toContain('outline-offset: 3px;');
  // The row block of the fine-pointer rules hides controls with `display`, never with `opacity`.
  expect(fine.slice(0, fine.indexOf('} }') + 3)).not.toContain('opacity');
});

// Value: protects=keyboard focus in a row and an open More menu show the row's star and More (the at-rest rule stops
// matching them), and a set star never hides; fails_when=focus in the row or an open menu leaves the controls hidden;
// why_new=unify-inbox-stars 4.4; seam=none
it('shows the star and More while focus is in the row or its menu is open', async () => {
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(
            'ol',
            null,
            React.createElement(
              InboxItem,
              null,
              React.createElement(InboxRow, {
                row: row(),
                selected: false,
                onSelect: () => undefined,
                cards: cards(),
                className: 'brief-inbox__row',
                attentionActions: { done: vi.fn(), mute: vi.fn() },
                star: {
                  conversation: { source: 'gmail', accountId: 'a1', identity: { kind: 'native', id: 't1' } },
                  origins: [],
                  starred: false,
                },
              }),
            ),
          ),
        }),
      ),
    ),
  );
  const more = container.querySelector<HTMLButtonElement>('[data-testid="inbox-row-more"]')!;
  const star = container.querySelector<HTMLButtonElement>('[data-testid="inbox-row-star"]')!;
  // jsdom's selector engine keeps a stale answer for a repeated selector string after focus moves, so each check
  // adds one more trailing space (an equal selector).
  let checks = 0;
  const hidden = (el: Element) => el.matches(`${AT_REST}${' '.repeat(++checks)}`);
  // Order: the star, then More, at the end edge.
  expect([...container.querySelector('.inbox-row__actions')!.children]).toEqual([star, more]);
  expect([hidden(star), hidden(more)]).toEqual([true, true]);
  act(() => container.querySelector<HTMLButtonElement>('[data-testid="inbox-row"]')!.focus());
  expect([hidden(star), hidden(more)]).toEqual([false, false]);
  act(() => (document.activeElement as HTMLElement).blur());
  expect(hidden(more)).toBe(true);
  // An open menu keeps them, also with focus in the menu (outside the row).
  await act(async () => {
    more.focus();
    more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(document.querySelector('.inbox-row-menu')?.contains(document.activeElement)).toBe(true);
  expect([hidden(star), hidden(more)]).toEqual([false, false]);
});
