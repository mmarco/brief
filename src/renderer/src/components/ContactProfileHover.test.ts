// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../lib/brief';
import { ContactProfileHover } from './ContactProfileHover';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
const LocationProbe = () => h('output', { 'data-testid': 'location' }, useLocation().pathname);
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

// Value: protects=one native Contact link around the avatar and identity; fails_when=only a separate action is linked,
// the name is not the accessible link name, or navigation loses the encoded Contact ID; why_new=contact-profile-row-link.
it('opens a resolved Contact from one named identity-row link', async () => {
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
          'div',
          null,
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
  expect(link.getAttribute('aria-label')).toBe('Ada Chen');
  expect(link.getAttribute('href')).toBe('/contact/p%3A1');
  expect(link.querySelector('.avatar')).not.toBeNull();
  expect(link.querySelector('strong')?.textContent).toBe('Ada Chen');
  expect(link.textContent).toContain('ada@example.com');
  expect(dialog.textContent).not.toContain('View profile');
  expect(dialog.querySelector('button')).toBeNull();
  await act(async () => link.click());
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
  expect([...dialog.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Ana', 'Bea']);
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
