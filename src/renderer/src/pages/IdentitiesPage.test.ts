// @vitest-environment jsdom
/**
 * The Identities page's Change… (complete-uat-ws04-contacts-groups, contact-management "Holders
 * changed while choosing"): saving sends the holders the row showed, and a refusal because they
 * changed says so and shows the current holders for a new choice.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { IdentitiesPage } from './IdentitiesPage';
import { setBriefForTests } from '../lib/brief.js';
import { CHANGE_HOLDERS_CHANGED, contactRefusalMessage } from '../lib/contactRefusals';
import type { IdentityListRow, IdentityPreview } from '../../../shared/web/contactManagement';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => {});
};
const checkedNames = (): string[] =>
  [...document.querySelectorAll<HTMLLabelElement>('.brief-cm-check')]
    .filter((l) => l.querySelector('input')?.checked)
    .map((l) => l.textContent ?? '');

type Holder = IdentityPreview['holders'][number];
const HELENA: Holder = { id: 'h', name: 'Helena Morgan', nameKnown: true };
const PEDRO: Holder = { id: 'p', name: 'Pedro Morgan', nameKnown: true };
const PHONE = { kind: 'phone' as const, value: '+14155550100' };
const STALE = new Error("Error invoking remote method 'brief:setIdentityHolders': ContactShareError: holders-changed");

/** Opens Change… on a row showing `shown`, while main holds `current`; the first save is refused as stale. */
async function openStale(
  shown: Holder[],
  current: Holder[],
): Promise<{ setIdentityHolders: ReturnType<typeof vi.fn>; previewIdentity: ReturnType<typeof vi.fn> }> {
  const row: IdentityListRow = {
    ...PHONE,
    label: null,
    origin: 'matched',
    sources: ['imessage'],
    records: 140,
    holders: shown,
  };
  const preview: IdentityPreview = {
    identity: PHONE,
    error: null,
    holders: current,
    records: 140,
    sources: ['imessage'],
  };
  const setIdentityHolders = vi.fn().mockRejectedValueOnce(STALE).mockResolvedValueOnce(undefined);
  const previewIdentity = vi.fn(async () => preview);
  setBriefForTests({
    listIdentitiesPage: vi.fn(async () => ({
      items: [row],
      nextCursor: null,
      counts: { all: 1, shared: 0, attached: 0, unnamed: 0 },
      updating: false,
    })),
    setIdentityHolders,
    previewIdentity,
    onSourceDataChanged: () => () => {},
  });
  await act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(IdentitiesPage))));
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="identity-change-+14155550100"]')!.click());
  await settle();
  expect(checkedNames()).toEqual(shown.map((h) => h.name));
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="identity-save"]')!.click());
  await settle();
  return { setIdentityHolders, previewIdentity };
}

it('holders-changed shows the current holders for a new choice', async () => {
  // Pedro was attached from his Contact page while Change… showed Helena alone: saving is refused.
  const { setIdentityHolders, previewIdentity } = await openStale([HELENA], [HELENA, PEDRO]);
  expect(setIdentityHolders).toHaveBeenNthCalledWith(1, PHONE, ['h'], null, ['h']);
  expect(document.querySelector('[role="alert"]')!.textContent).toBe(CHANGE_HOLDERS_CHANGED);
  expect(previewIdentity).toHaveBeenCalledWith('phone', '+14155550100');
  // Change… stays open with the current holders, and the next save is checked against them.
  expect(checkedNames()).toEqual(['Helena Morgan', 'Pedro Morgan']);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="identity-save"]')!.click());
  await settle();
  expect(setIdentityHolders).toHaveBeenNthCalledWith(2, PHONE, ['h', 'p'], '', ['h', 'p']);
  expect(document.querySelector('[data-testid="identity-save"]')).toBeNull();
});

it('holders-changed after a holder was removed says the holders changed and shows who is left', async () => {
  // Change… showed Helena and Pedro; Pedro was detached meanwhile.
  const { setIdentityHolders } = await openStale([HELENA, PEDRO], [HELENA]);
  expect(setIdentityHolders).toHaveBeenNthCalledWith(1, PHONE, ['h', 'p'], '', ['h', 'p']);
  const alert = document.querySelector('[role="alert"]')!.textContent;
  expect(alert).toBe(CHANGE_HOLDERS_CHANGED);
  expect(alert).not.toBe(contactRefusalMessage('holders-changed'));
  expect(checkedNames()).toEqual(['Helena Morgan']);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="identity-save"]')!.click());
  await settle();
  expect(setIdentityHolders).toHaveBeenNthCalledWith(2, PHONE, ['h'], null, ['h']);
});

it('a Contacts change while Change… is open re-reads the list quietly and keeps Change… open as the user left it', async () => {
  // Helena and Pedro hold the number; the user unticks Pedro, and before Save, Gamma is attached elsewhere.
  const GAMMA: Holder = { id: 'g', name: 'Gamma Silva', nameKnown: true };
  const rowOf = (holders: Holder[]): IdentityListRow => ({
    ...PHONE,
    label: null,
    origin: 'shared',
    sources: ['imessage'],
    records: 140,
    holders,
  });
  let current = [HELENA, PEDRO];
  const listIdentitiesPage = vi.fn(async () => ({
    items: [rowOf(current)],
    nextCursor: null,
    counts: { all: 1, shared: 1, attached: 0, unnamed: 0 },
    updating: false,
  }));
  let announce: ((change: { accountId: string; sequence: number }) => void) | undefined;
  const setIdentityHolders = vi.fn().mockRejectedValueOnce(STALE);
  setBriefForTests({
    listIdentitiesPage,
    setIdentityHolders,
    previewIdentity: vi.fn(async () => ({
      identity: PHONE,
      error: null,
      holders: current,
      records: 140,
      sources: ['imessage'],
    })),
    onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
      announce = callback;
      return () => {};
    },
  });
  await act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(IdentitiesPage))));
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="identity-change-+14155550100"]')!.click());
  await settle();
  const pedro = [...document.querySelectorAll<HTMLLabelElement>('.brief-cm-check')].find(
    (l) => l.textContent === 'Pedro Morgan',
  )!;
  await act(async () => pedro.querySelector('input')!.click());
  expect(checkedNames()).toEqual(['Helena Morgan']);

  // The list hears of Gamma: it re-reads in place (never emptied), and Change… keeps what the user chose.
  current = [HELENA, PEDRO, GAMMA];
  const shownWhileReading: string[] = [];
  listIdentitiesPage.mockImplementationOnce(async () => {
    shownWhileReading.push(host.textContent ?? '');
    return {
      items: [rowOf(current)],
      nextCursor: null,
      counts: { all: 1, shared: 1, attached: 0, unnamed: 0 },
      updating: false,
    };
  });
  await act(async () => announce!({ accountId: 'contacts', sequence: 1 }));
  await settle();
  expect(listIdentitiesPage).toHaveBeenCalledTimes(2);
  expect(shownWhileReading.join('')).not.toContain('Loading identities');
  expect(host.querySelector('[data-testid="identity-row-+14155550100"]')!.textContent).toContain('Gamma Silva');
  expect(document.querySelector('[data-testid="identity-save"]')).not.toBeNull();
  expect(checkedNames()).toEqual(['Helena Morgan']);

  // Save still carries the holders Change… showed, so main refuses it and Change… shows who holds it now.
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="identity-save"]')!.click());
  await settle();
  expect(setIdentityHolders).toHaveBeenCalledWith(PHONE, ['h'], null, ['h', 'p']);
  expect(document.querySelector('[role="alert"]')!.textContent).toBe(CHANGE_HOLDERS_CHANGED);
  expect(checkedNames()).toEqual(['Helena Morgan', 'Pedro Morgan', 'Gamma Silva']);
});

// Value: protects=a Contacts change whose quiet re-read fails says so with Retry and shows no rows, so no stale row and its live Change… stay under the error (contact-management "When the list cannot be read, it SHALL say so with Retry and show no rows"); fails_when=the rows of the last good read stay mounted beneath "Identities are unavailable"; why_new=WS-04 final review I2, test first; seam=the preload bridge
it('a failed quiet re-read shows the error with Retry and no rows', async () => {
  const row: IdentityListRow = {
    ...PHONE,
    label: null,
    origin: 'matched',
    sources: ['imessage'],
    records: 140,
    holders: [HELENA],
  };
  const page = {
    items: [row],
    nextCursor: null,
    counts: { all: 1, shared: 0, attached: 0, unnamed: 0 },
    updating: false,
  };
  const listIdentitiesPage = vi.fn(async () => page);
  let announce: ((change: { accountId: string; sequence: number }) => void) | undefined;
  setBriefForTests({
    listIdentitiesPage,
    onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
      announce = callback;
      return () => {};
    },
  });
  await act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(IdentitiesPage))));
  await settle();
  const change = '[data-testid="identity-change-+14155550100"]';
  expect(host.querySelector(change)).not.toBeNull();

  listIdentitiesPage.mockRejectedValueOnce(new Error('reader stopped'));
  await act(async () => announce!({ accountId: 'contacts', sequence: 1 }));
  await settle();
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('Identities are unavailable');
  expect(host.querySelector(change)).toBeNull();
  expect(host.querySelector('table')).toBeNull();

  const retry = [...alert!.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!;
  await act(async () => retry.click());
  await settle();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector(change)).not.toBeNull();
});
