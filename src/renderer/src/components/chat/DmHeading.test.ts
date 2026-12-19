// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { DmHeading } from './DmHeading';
import { setBriefForTests } from '../../lib/brief';
import type { ContactDetail } from '../../../../shared/web/types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const hosts: HTMLDivElement[] = [];
afterEach(() => {
  hosts.splice(0).forEach((host) => host.remove());
  setBriefForTests(null);
});

it('does not show a previous participant card after the heading switches', async () => {
  const profile = (id: string, displayName: string): ContactDetail => ({
    id,
    displayName,
    avatarUri: null,
    identifiers: [],
    metadataJson: null,
    profile: null,
    detailsRevision: '1',
    lastInteractionAt: null,
    contentCount: 0,
  });
  let finishFirst!: (value: ContactDetail) => void;
  let finishSecond!: (value: ContactDetail) => void;
  const first = new Promise<ContactDetail>((resolve) => {
    finishFirst = resolve;
  });
  const second = new Promise<ContactDetail>((resolve) => {
    finishSecond = resolve;
  });
  setBriefForTests({ getContact: vi.fn((id: string) => (id === 'a' ? first : second)) });
  const host = document.createElement('div');
  hosts.push(host);
  document.body.append(host);
  const root = createRoot(host);
  const render = (id: string) =>
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        'h1',
        null,
        React.createElement(DmHeading, {
          title: 'Pat',
          participants: [{ identity: `source:${id}`, text: 'Pat', contact: { id, name: 'Pat', verified: true } }],
        }),
      ),
    );
  await act(async () => root.render(render('a')));
  await act(async () => host.querySelector<HTMLAnchorElement>('h1 a')!.focus());
  await act(async () => root.render(render('b')));
  await act(async () => host.querySelector<HTMLAnchorElement>('h1 a')!.focus());
  await act(async () => finishSecond(profile('b', 'New Pat')));
  await act(async () => finishFirst(profile('a', 'Old Pat')));
  expect(document.querySelector('.contact-profile-card')?.textContent).toContain('New Pat');
  expect(document.querySelector('.contact-profile-card')?.textContent).not.toContain('Old Pat');
  await act(async () => root.unmount());
});

it('keeps duplicate and comma-bearing identities separate', async () => {
  const host = document.createElement('div');
  hosts.push(host);
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          'h1',
          null,
          React.createElement(DmHeading, {
            title: 'Pat, Lee, Pat',
            participants: [
              { identity: 'one', text: 'Pat, Lee', contact: { id: 'a', name: 'Pat, Lee', verified: true } },
              { identity: 'two', text: 'Pat', contact: { id: 'b', name: 'Pat', verified: true } },
            ],
          }),
        ),
      ),
    );
  });
  expect([...host.querySelectorAll('h1 a')].map((link) => link.getAttribute('href'))).toEqual([
    '/contact/a',
    '/contact/b',
  ]);
  expect(host.querySelector('h1')?.textContent).toBe('Pat, Lee, Pat');
  await act(async () => root.unmount());
});

it('leaves unresolved names and custom titles as text', async () => {
  const host = document.createElement('div');
  hosts.push(host);
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement('h1', null, React.createElement(DmHeading, { title: 'Project, Pat' })),
      ),
    );
  });
  expect(host.querySelector('h1')?.textContent).toBe('Project, Pat');
  expect(host.querySelector('a')).toBeNull();
  await act(async () => root.unmount());
});

// messaging-polish D1 with main's DmHeading: the one participant of a direct conversation keeps a single target.
const renderHeading = async (props: Parameters<typeof DmHeading>[0]) => {
  const host = document.createElement('div');
  hosts.push(host);
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      React.createElement(MemoryRouter, null, React.createElement('h1', null, React.createElement(DmHeading, props))),
    );
  });
  return { host, root };
};
const lena = {
  identifier: '+15550142290',
  suggestedName: 'Lena',
  source: 'whatsapp' as const,
  conversationLabel: null,
};

it('gives a direct participant with no Contact the no-Contact card from the partner', async () => {
  const { host, root } = await renderHeading({
    title: 'Lena',
    participants: [{ identity: '+15550142290', text: 'Lena', contact: null }],
    partner: { contact: null, unresolved: lena },
  });
  const triggers = host.querySelectorAll<HTMLElement>('h1 [data-contact-profile-trigger]');
  expect(triggers).toHaveLength(1);
  expect(triggers[0]?.textContent).toBe('Lena');
  expect(host.querySelector('h1 a')).toBeNull();
  await act(async () => triggers[0]!.focus());
  expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Profile for +15550142290');
  await act(async () => root.unmount());
});

it('keeps the participant Contact link and adds no second card when the partner has a no-Contact identity', async () => {
  const { host, root } = await renderHeading({
    title: 'Lena Park',
    participants: [
      { identity: '+15550142290', text: 'Lena Park', contact: { id: 'c-lena', name: 'Lena Park', verified: true } },
    ],
    partner: { contact: null, unresolved: lena },
  });
  expect([...host.querySelectorAll('h1 a')].map((link) => link.getAttribute('href'))).toEqual(['/contact/c-lena']);
  expect(host.querySelectorAll('h1 [data-contact-profile-trigger]')).toHaveLength(1);
  await act(async () => root.unmount());
});

it('previews the whole title from the partner when the source names no participant', async () => {
  const { host, root } = await renderHeading({ title: 'Lena', partner: { contact: null, unresolved: lena } });
  expect(host.querySelector('h1')?.textContent).toBe('Lena');
  expect(host.querySelectorAll('h1 [data-contact-profile-trigger]')).toHaveLength(1);
  await act(async () => root.unmount());
});

it('gives no partner card to group participants', async () => {
  const { host, root } = await renderHeading({
    title: 'Lena, Pat',
    participants: [
      { identity: 'one', text: 'Lena', contact: null },
      { identity: 'two', text: 'Pat', contact: null },
    ],
    partner: { contact: null, unresolved: lena },
  });
  expect(host.querySelector('h1 [data-contact-profile-trigger], h1 a')).toBeNull();
  await act(async () => root.unmount());
});
