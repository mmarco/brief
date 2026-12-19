// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import type { PeopleReviewItem } from '../../../../shared/web/peopleReview';
import { setBriefForTests } from '../../lib/brief.js';
import { NameMatchCard } from './NameMatchCard.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const item = {
  kind: 'name-match',
  contactId: 'maya',
  revision: 'r1',
  candidates: [
    {
      contactId: 'maya',
      displayName: 'Maya Chen',
      identifier: 'maya@studio.example',
      source: 'google-contacts',
      reason: 'Name on card',
      itemCount: 86,
    },
    {
      contactId: 'lin',
      displayName: 'Maya Lin Chen',
      identifier: 'maya@design.example',
      source: 'apple-contacts',
      reason: 'Middle name',
      itemCount: 18,
    },
    {
      contactId: 'chen',
      displayName: 'Chen, Maya',
      identifier: 'maya@harbor.example',
      source: 'google-contacts',
      reason: 'Reversed order',
      itemCount: 7,
    },
    {
      contactId: 'accent',
      displayName: 'Máya Chen',
      identifier: '+1 202 555 0148',
      source: 'apple-contacts',
      reason: 'Same normalized name',
      itemCount: 3,
    },
  ],
} as Extract<PeopleReviewItem, { kind: 'name-match' }>;
let root: Root;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

async function show(overrides: Record<string, unknown> = {}) {
  const decide = vi.fn(async () => ({ ok: true as const }));
  setBriefForTests({ decideContactNameMatch: decide, ...overrides });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const onDone = vi.fn();
  const onSkip = vi.fn();
  const onChanged = vi.fn();
  await act(async () => root.render(React.createElement(NameMatchCard, { item, onDone, onSkip, onChanged })));
  const click = async (selector: string) => {
    const button = host.querySelector<HTMLButtonElement>(selector);
    expect(button).not.toBeNull();
    await act(async () => button!.click());
  };
  return { decide, onDone, onSkip, onChanged, click };
}

it('merges only the chosen pair after a preview', async () => {
  const ui = await show();
  const rows = host.querySelectorAll<HTMLInputElement>('[data-testid="review-name-match-candidate"] input');
  expect(rows).toHaveLength(4);
  await ui.click('[data-contact-id="maya"] input');
  await ui.click('[data-contact-id="lin"] input');
  await ui.click('[data-testid="review-name-match-preview"]');
  expect(host.textContent).toContain('Merge these 2 contacts?');
  expect(host.textContent).toContain('Chen, Maya and Máya Chen stay separate');
  expect(ui.decide).not.toHaveBeenCalled();
  await ui.click('[data-testid="review-name-match-confirm"]');
  expect(ui.decide).toHaveBeenCalledWith({
    contactId: 'maya',
    revision: 'r1',
    action: 'merge',
    selected: ['maya', 'lin'],
  });
  expect(ui.onDone).toHaveBeenCalledOnce();
});

it('keeps the contacts separate only after an explicit decision and skips without a write', async () => {
  const ui = await show();
  await ui.click('[data-testid="review-name-match-skip"]');
  expect(ui.onSkip).toHaveBeenCalledOnce();
  expect(ui.decide).not.toHaveBeenCalled();
  await ui.click('[data-testid="review-name-match-dismiss"]');
  expect(ui.decide).toHaveBeenCalledWith({ contactId: 'maya', revision: 'r1', action: 'dismiss', selected: [] });
});

it('reloads a changed group without claiming a merge', async () => {
  const ui = await show({
    decideContactNameMatch: vi.fn(async () => ({ ok: false as const, reason: 'changed' as const })),
  });
  await ui.click('[data-contact-id="maya"] input');
  await ui.click('[data-contact-id="lin"] input');
  await ui.click('[data-testid="review-name-match-preview"]');
  await ui.click('[data-testid="review-name-match-confirm"]');
  expect(ui.onChanged).toHaveBeenCalledOnce();
  expect(ui.onDone).not.toHaveBeenCalled();
});

it('waits for a Contacts change before completing a pending merge', async () => {
  const changed: Array<(event: { accountId: string }) => void> = [];
  const ui = await show({
    decideContactNameMatch: vi.fn(async () => ({ ok: true as const, pending: true as const })),
    onSourceDataChanged: (callback: (event: { accountId: string }) => void) => {
      changed.push(callback);
      return () => {};
    },
  });
  await ui.click('[data-contact-id="maya"] input');
  await ui.click('[data-contact-id="lin"] input');
  await ui.click('[data-testid="review-name-match-preview"]');
  await ui.click('[data-testid="review-name-match-confirm"]');
  expect(ui.onDone).not.toHaveBeenCalled();
  expect(host.textContent).toContain('People will regroup');
  await act(async () => changed.forEach((callback) => callback({ accountId: 'contacts' })));
  expect(ui.onDone).toHaveBeenCalledOnce();
});
