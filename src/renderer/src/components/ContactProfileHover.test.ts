import { ReaderMailEnvelope } from './inbox/ReaderMailEnvelope';
import { ContactOrigin } from './NavigationLink';
// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../lib/brief';
import { ContactProfileHover } from './ContactProfileHover';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
const LocationProbe = () =>
  h('output', { 'data-testid': 'location', 'data-state': JSON.stringify(useLocation().state) }, useLocation().pathname);
afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
  setBriefForTests(null);
});

it('reads a profile on demand, shows the stored identity, and dismisses on Escape', async () => {
  const getContact = vi.fn().mockResolvedValue({
    id: 'p:1',
    displayName: 'Ada Chen',
    avatarUri: null,
    organization: 'Example',
    identifiers: [{ kind: 'email', value: 'ada@example.com' }],
  });
  setBriefForTests({ getContact });
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(ContactProfileHover, { contacts: [{ id: 'p:1', displayName: 'Ada' }], children: '@Ada' }),
      ),
    ),
  );
  expect(getContact).not.toHaveBeenCalled();
  const trigger = host.querySelector<HTMLElement>('[data-contact-profile-trigger]')!;
  await act(async () => trigger.focus());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.getAttribute('aria-label')).toBe('Contact profile');
  expect(dialog.textContent).toContain('Ada Chen');
  expect(dialog.textContent).toContain('ada@example.com');
  expect(dialog.querySelector('a')?.getAttribute('href')).toBe('/contact/p%3A1');
  const dismissDropdown = vi.fn();
  document.addEventListener('pointerdown', dismissDropdown);
  try {
    dialog.querySelector('a')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(dismissDropdown).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener('pointerdown', dismissDropdown);
  }
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('opens a resolved Contact only from its named View profile link', async () => {
  setBriefForTests({
    getContact: vi.fn().mockResolvedValue({
      id: 'p:1',
      displayName: 'Ada Chen',
      avatarUri: null,
      identifiers: [{ kind: 'email', value: 'ada@example.com' }],
    }),
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(
          ContactOrigin.Provider,
          { value: { source: 'slack', accountId: 'workspace-1', accountLabel: 'Design workspace' } },
          h(ContactProfileHover, { contacts: [{ id: 'p:1', displayName: 'Ada' }], children: '@Ada' }),
          h(LocationProbe),
        ),
      ),
    ),
  );
  await act(async () => document.querySelector<HTMLElement>('[data-contact-profile-trigger]')!.focus());
  const dialog = document.querySelector('[role="dialog"]')!;
  const links = [...dialog.querySelectorAll('a')];
  expect(links).toHaveLength(1);
  const link = links[0]!;
  expect(link.getAttribute('aria-label')).toBe('View profile for Ada Chen');
  expect(link.getAttribute('href')).toBe('/contact/p%3A1');
  expect(link.querySelector('.avatar, strong, .brief-source-logo')).toBeNull();
  expect(link.textContent).toMatch(/^View profile/);
  expect(dialog.querySelector('strong')?.textContent).toBe('Ada Chen');
  expect(dialog.textContent).toContain('ada@example.com');
  expect(dialog.querySelector('[role="img"][aria-label="Slack"]')).not.toBeNull();
  expect(dialog.textContent).toContain('Design workspace');
  expect(dialog.querySelector('button')).toBeNull();
  await act(async () => link.click());
  expect(document.querySelector('[data-testid="location"]')?.getAttribute('data-state')).toBe(
    JSON.stringify({ replyOrigin: { source: 'slack', accountId: 'workspace-1' } }),
  );
  expect(document.querySelector('[data-testid="location"]')?.textContent).toBe('/contact/p%3A1');
});

it('offers all shared holders without choosing a person or loading each profile', async () => {
  const getContact = vi.fn();
  setBriefForTests({ getContact });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(ContactProfileHover, {
          contacts: [
            { id: 'a', displayName: 'Ana' },
            { id: 'b', displayName: 'Bea' },
          ],
          identity: 'team@example.com',
          children: 'Team',
        }),
      ),
    ),
  );
  await act(async () => document.querySelector<HTMLElement>('[data-contact-profile-trigger]')!.click());
  const dialog = document.querySelector('[aria-label="Contact profiles"]')!;
  expect([...dialog.querySelectorAll('a')].map((a) => a.getAttribute('aria-label'))).toEqual([
    'View profile for Ana',
    'View profile for Bea',
  ]);
  expect(getContact).not.toHaveBeenCalled();
});

it('withholds the profile link when a saved Contact reference no longer resolves', async () => {
  setBriefForTests({ getContact: vi.fn().mockResolvedValue(null) });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(ContactProfileHover, { contacts: [{ id: 'old', displayName: 'Ada' }], children: '@Ada' }),
      ),
    ),
  );
  await act(async () => document.querySelector<HTMLElement>('[data-contact-profile-trigger]')!.focus());
  const card = document.querySelector('[role="dialog"]')!;
  expect(card.textContent).toContain('Contact unavailable');
  expect(card.querySelector('a')).toBeNull();
});

it('previews a touched interactive name while keeping its remove control independent', async () => {
  const select = vi.fn();
  const remove = vi.fn();
  setBriefForTests({ getContact: vi.fn().mockResolvedValue(null) });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(
          'div',
          { onClick: select },
          h(ContactProfileHover, {
            interactiveChild: true,
            contacts: [{ id: 'c', displayName: 'Ana' }],
            children: h('span', null, '@Ana', h('button', { onClick: remove }, 'Remove')),
          }),
        ),
      ),
    ),
  );
  const name = document.querySelector<HTMLElement>('[data-contact-profile-trigger] > span')!;
  const tap = async (element: HTMLElement) =>
    act(async () => {
      element.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType: 'touch' }));
      element.click();
    });
  await tap(name);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(select).not.toHaveBeenCalled();
  await tap(name.querySelector('button')!);
  expect(remove).toHaveBeenCalledOnce();
});

// Value: protects=keyboard users leave an open profile card forward; fails_when=Tab from the card's last link stays in
// the card (the popover's focus loop) or lands anywhere but the control after the name; why_new=search-foundations Tab.
it('moves forward Tab from the open card to the control after the name and closes the card', async () => {
  setBriefForTests({
    getContact: vi.fn().mockResolvedValue({
      id: 'p:1',
      displayName: 'Ada Chen',
      avatarUri: null,
      organization: null,
      identifiers: [],
    }),
  });
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h('button', { id: 'before' }, 'Before'),
        h(ContactProfileHover, { contacts: [{ id: 'p:1', displayName: 'Ada' }], children: '@Ada' }),
        h('button', { id: 'after' }, 'After'),
      ),
    ),
  );
  const trigger = host.querySelector<HTMLElement>('[data-contact-profile-trigger]')!;
  await act(async () => trigger.focus());
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })));
  const link = document.querySelector<HTMLElement>('[role="dialog"] a')!;
  expect(document.activeElement).toBe(link);
  await act(async () =>
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })),
  );
  expect(document.activeElement?.id).toBe('after');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

// Value: protects=a name with no Contact still previews who it is and where it came from; fails_when=the card is
// missing, shows View profile, loses the source's suggested name, or Find in People writes Contact state;
// why_new=messaging-polish D1.
it('no-Contact card shows identifier, suggestion, source and Find in People', async () => {
  const getContact = vi.fn();
  setBriefForTests({ getContact });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(ContactProfileHover, {
          contacts: [],
          unresolved: {
            identifier: '+1 (555) 014-2290',
            searchValue: '+15550142290',
            suggestedName: 'Lena',
            source: 'whatsapp',
            conversationLabel: 'Harbor Lofts Residents',
          },
          children: '+1 (555) 014-2290',
        }),
        h(LocationProbe),
      ),
    ),
  );
  await act(async () => document.querySelector<HTMLElement>('[data-contact-profile-trigger]')!.focus());
  const card = document.querySelector('[role="dialog"]')!;
  expect(card).not.toBeNull();
  expect(card.textContent).toContain('+1 (555) 014-2290');
  expect(card.textContent).toContain('~ Lena');
  expect(card.querySelector('.contact-profile-card__origin')?.textContent).toBe('WhatsApp · Harbor Lofts Residents');
  expect(card.textContent).not.toContain('View profile');
  const links = [...card.querySelectorAll('a')];
  expect(links).toHaveLength(1);
  expect(links[0]!.getAttribute('href')).toBe('/contacts?query=%2B15550142290&status=all');
  expect(links[0]!.textContent).toMatch(/^Find in People/);
  await act(async () => links[0]!.click());
  const location = document.querySelector('[data-testid="location"]')!;
  expect(location.textContent).toBe('/contacts');
  expect(location.getAttribute('data-state')).toBe('null');
  expect(getContact).not.toHaveBeenCalled();
});

it('omits a suggested name that repeats the identifier, and stays bare without unresolved', async () => {
  setBriefForTests({ getContact: vi.fn() });
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(ContactProfileHover, {
          contacts: [],
          unresolved: { identifier: 'lena@example.test', suggestedName: 'lena@example.test', source: 'gmail' },
          children: 'lena@example.test',
        }),
        h('span', { id: 'bare' }, h(ContactProfileHover, { contacts: [], children: 'Plain' })),
      ),
    ),
  );
  expect(host.querySelector('#bare')?.innerHTML).toBe('Plain');
  await act(async () => host.querySelector<HTMLElement>('[data-contact-profile-trigger]')!.focus());
  const card = document.querySelector('[role="dialog"]')!;
  expect(card.textContent).not.toContain('~');
  expect(card.querySelector('a')?.getAttribute('href')).toBe('/contacts?query=lena%40example.test&status=all');
});

// Value: protects=the no-Contact card names its identity to assistive technology, hides a suggestion that repeats the
// searched form, and reserves the bold width of its longer link label (messaging-polish Task 1 review);
// fails_when=the dialog is named "No Contact", "~ +15550142290" shows under the display form, or the Find in People link
// shares the View profile reserve; seam=ContactProfileHover and contact.css.
it('names the no-Contact dialog by its identity and hides a suggestion that repeats the searched form', async () => {
  setBriefForTests({ getContact: vi.fn() });
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(ContactProfileHover, {
          contacts: [],
          unresolved: {
            identifier: '+1 (555) 014-2290',
            searchValue: '+15550142290',
            suggestedName: '+15550142290',
            source: 'whatsapp',
          },
          children: '+1 (555) 014-2290',
        }),
      ),
    ),
  );
  await act(async () => host.querySelector<HTMLElement>('[data-contact-profile-trigger]')!.focus());
  const card = document.querySelector('[role="dialog"]')!;
  expect(card.getAttribute('aria-label')).toBe('Profile for +1 (555) 014-2290');
  expect(card.textContent).not.toContain('~');
  expect(card.querySelector('a')?.classList.contains('contact-profile-card__view--find')).toBe(true);
  const css = readFileSync('src/renderer/src/styles/contact.css', 'utf8');
  const rule = /a\.contact-profile-card__view--find \{[^}]*min-inline-size: ([\d.]+)em;/.exec(css);
  expect(Number(rule?.[1])).toBeGreaterThan(6.75);
});

it('keeps the mail account separate from the sender and inside one source line', async () => {
  setBriefForTests({ getContact: vi.fn().mockResolvedValue({ id: 'sender', displayName: 'Anna', identifiers: [] }) });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(ReaderMailEnvelope, {
          timestamp: null,
          mail: {
            origin: { source: 'gmail', accountId: 'account-key' },
            accountAddress: 'reader@example.test',
            participants: [
              {
                role: 'sender',
                name: 'Anna',
                address: 'anna@example.test',
                contact: { id: 'sender', name: 'Anna', verified: true },
              },
            ],
          },
        }),
      ),
    ),
  );
  await act(async () => document.querySelector<HTMLElement>('[data-contact-profile-trigger] a')!.focus());
  const preview = document.querySelector('[role="dialog"]')!;
  expect(preview.querySelector('.contact-profile-card__origin')?.textContent).toContain('reader@example.test');
  expect(preview.textContent).not.toContain('account-key');
  expect(preview.querySelectorAll('.brief-source-logo')).toHaveLength(1);
});
