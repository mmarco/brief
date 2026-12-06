// @vitest-environment jsdom
/**
 * The Identities panel (canonical-contact-dedup): identities grouped by the
 * source they come from, the reason each carries, and the actions the user
 * has over a guessed merge (each identity's corrections menu).
 */
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ContactIdentities, reasonText, sourceSections } from './ContactIdentities';
import { changedSides } from './contacts/MergeContactDialog';
import { mergeChangedSentence } from '../lib/contactRefusals';
import type { ContactComposition, ContactIdentityView } from '../../../shared/web/contactComposition';
import type { ContactMergePreview, ContactSummary } from '../../../shared/web/types';
import { setBriefForTests } from '../lib/brief';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  setBriefForTests(null);
});

const composition: ContactComposition = {
  contactId: 'person',
  created: false,
  kind: 'person',
  identities: [
    {
      kind: 'card',
      value: 'apple-contacts:bob',
      label: 'Bob Smith',
      displayName: 'Bob Smith',
      entityKind: 'person',
      entityReason: 'card',
      attachedRule: 'root',
      attachedTo: null,
      sources: ['apple-contacts'],
      records: 0,
      placedByUser: false,
      origin: 'card',
      shared: null,
      seenIn: [
        {
          source: 'apple-contacts',
          accountId: 'book',
          account: 'Contacts',
          records: 0,
          cardRecordId: 'apple-contacts:bob',
        },
      ],
    },
    {
      kind: 'phone',
      value: '+15085551234',
      label: 'Bob Smith',
      displayName: 'Bob Smith',
      entityKind: 'person',
      entityReason: 'card',
      attachedRule: 'same-card',
      attachedTo: { kind: 'card', value: 'apple-contacts:bob' },
      sources: ['apple-contacts', 'imessage'],
      records: 12,
      placedByUser: false,
      origin: 'card',
      shared: null,
      seenIn: [
        { source: 'imessage', accountId: 'messages', account: 'Messages', records: 12, cardRecordId: null },
        {
          source: 'apple-contacts',
          accountId: 'book',
          account: 'Contacts',
          records: 0,
          cardRecordId: 'apple-contacts:bob',
        },
      ],
    },
    {
      kind: 'card',
      value: 'google-contacts:sam',
      label: 'Sam Smith',
      displayName: 'Sam Smith',
      entityKind: 'person',
      entityReason: 'card',
      attachedRule: 'shared-phone',
      attachedTo: { kind: 'phone', value: '+15085551234' },
      sources: ['google-contacts'],
      records: 0,
      placedByUser: false,
      origin: 'card',
      shared: null,
      seenIn: [
        {
          source: 'google-contacts',
          accountId: 'google',
          account: 'sam@example.test',
          records: 0,
          cardRecordId: 'google-contacts:sam',
        },
      ],
    },
  ],
  cards: [
    {
      recordId: 'apple-contacts:bob',
      source: 'apple-contacts',
      name: 'Bob Smith',
      account: 'contacts-store:local',
      accountId: 'book',
      nativeKey: 'BOB:ABPerson',
      fields: [
        { label: 'Phone (home)', value: '(508) 555-1234 · +15085551234' },
        { label: 'Nickname', value: 'Bobby' },
        { label: 'Address', value: 'Maple St\nFixtureton' },
      ],
      identifiers: [{ kind: 'phone', value: '+15085551234', label: 'home' }],
      details: [
        { label: 'Nickname', value: 'Bobby' },
        { label: 'Address', value: 'Maple St\nFixtureton' },
      ],
    },
  ],
  decisions: [],
};

function render(props: Partial<Parameters<typeof ContactIdentities>[0]> = {}) {
  const handlers = { onSplit: vi.fn(), onMerge: vi.fn(), onSetKind: vi.fn(), onUndo: vi.fn() };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      React.createElement(ContactIdentities, {
        composition,
        ...handlers,
        searchContacts: async () => [],
        ...props,
      }),
    );
  });
  return handlers;
}

/** Opens an identity's corrections menu and chooses one; null when the identity has none. */
function correct(kind: string, value: string, item: 'split' | 'detach', scope: ParentNode = container): void {
  const trigger = scope.querySelector<HTMLButtonElement>(`[data-testid="identity-actions-${kind}-${value}"]`)!;
  act(() => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  const option = document.querySelector<HTMLElement>(`[data-testid="${item}-${kind}-${value}"]`)!;
  act(() => {
    option.click();
  });
}
const trigger = (kind: string, value: string): HTMLButtonElement | null =>
  container.querySelector<HTMLButtonElement>(`[data-testid="identity-actions-${kind}-${value}"]`);

it('says why each identity is here, naming what joined it', () => {
  render();
  const messages = container.querySelector('[data-testid="identity-source-imessage"]')!;
  expect(messages.textContent).toContain('On the contact card Bob Smith.');
  expect(messages.textContent).toContain('12 items');
  expect(container.querySelector('[data-testid="identity-source-google-contacts"]')!.textContent).toContain(
    'Shares the phone number +15085551234 with Bob Smith.',
  );
});

it('houses each identity in the source it comes from, cards holding the identities they list', () => {
  render();
  // Address books first, then the record sources.
  expect(
    [...container.querySelectorAll('[data-testid^="identity-source-"]')].map((s) => s.getAttribute('data-testid')),
  ).toEqual(['identity-source-apple-contacts', 'identity-source-google-contacts', 'identity-source-imessage']);
  const card = container.querySelector('[data-testid="card-apple-contacts:bob"]')!;
  const phone = card.querySelector('[data-testid="identity-phone-+15085551234"]')!;
  expect(phone.textContent).toContain('Phone (home)');
  expect(phone.textContent).toContain('Also in Messages');
  // Under its own card the card reason is not repeated.
  expect(phone.textContent).not.toContain('On the contact card');
  expect(
    container.querySelector('[data-testid="identity-source-imessage"] [data-testid="identity-phone-+15085551234"]')!
      .textContent,
  ).toContain('Also in Apple Contacts');
});

// align-contact-page-with-mocks: every source group is headed by its source and account, as in the mock.
it('names every source’s account, and ends with what no source shows yet', () => {
  const attached: ContactIdentityView = {
    kind: 'email',
    value: 'new@x.test',
    label: 'new@x.test',
    displayName: null,
    entityKind: 'person',
    entityReason: 'person',
    attachedRule: 'user-attach',
    attachedTo: null,
    sources: [],
    records: 0,
    placedByUser: true,
    origin: 'attached',
    shared: null,
    seenIn: [],
  };
  const work: ContactIdentityView = {
    ...composition.identities[1]!,
    kind: 'email',
    value: 'bob@work.test',
    seenIn: [{ source: 'imessage', accountId: 'messages-2', account: 'Work Mac', records: 3, cardRecordId: null }],
  };
  const sections = sourceSections({ ...composition, identities: [...composition.identities, work, attached] });
  expect(sections.filter((s) => s.source === 'imessage').map((s) => s.account)).toEqual(['Messages', 'Work Mac']);
  expect(sections.find((s) => s.source === 'apple-contacts')!.account).not.toBeNull();
  expect(sections.at(-1)).toMatchObject({ source: null, rows: [{ identity: { value: 'new@x.test' } }] });
});

it('pulls an identity back out from its menu, and offers no menu when only one is left', () => {
  const handlers = render();
  correct('card', 'google-contacts:sam', 'split');
  expect(handlers.onSplit).toHaveBeenCalledWith({ kind: 'card', value: 'google-contacts:sam' });

  act(() => root?.unmount());
  render({ composition: { ...composition, identities: [composition.identities[0]!], cards: [] } });
  expect(trigger('card', 'apple-contacts:bob')).toBeNull();
});

it('merges by hand and switches the kind', () => {
  const handlers = render({
    searchContacts: async () => [
      { id: 'other', displayName: 'Roberto Silva', avatarUri: null, lastInteractionAt: null, contentCount: 0 },
    ],
  });
  // Person or Service is a segmented choice (add-contact-ask-and-reply D149); the saved kind stays pressed.
  const kind = container.querySelector('[role="group"][aria-label="Person or Service"]')!;
  expect(kind.querySelector('[aria-pressed="true"]')?.textContent).toBe('Person');
  expect(container.textContent).toContain('How Brief treats this contact.');
  act(() => {
    [...kind.querySelectorAll('button')].find((b) => b.textContent === 'Service')!.click();
  });
  expect(handlers.onSetKind).toHaveBeenCalledWith('service');
  expect(kind.querySelector('[aria-pressed="true"]')?.textContent).toBe('Person');
});

it('shows only the latest merge search and reports a failed read', async () => {
  vi.useFakeTimers();
  const pending = new Map<string, { resolve: (items: ContactSummary[]) => void; reject: (error: Error) => void }>();
  render({
    searchContacts: (query) =>
      new Promise((resolve, reject) => {
        pending.set(query, { resolve, reject });
      }),
  });
  act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Merge with…')!.click());
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  const type = (value: string): void => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  act(() => type('An'));
  act(() => {
    vi.advanceTimersByTime(150);
  });
  act(() => type('Anna'));
  expect(pending.has('Anna')).toBe(false);
  act(() => {
    vi.advanceTimersByTime(150);
  });
  expect(pending.has('An')).toBe(true);
  expect(pending.has('Anna')).toBe(true);
  const match = (id: string, displayName: string): ContactSummary => ({
    id,
    displayName,
    avatarUri: null,
    lastInteractionAt: null,
    contentCount: 0,
  });
  await act(async () => pending.get('Anna')!.resolve([match('new', 'Anna New')]));
  await act(async () => pending.get('An')!.resolve([match('old', 'Anna Old')]));
  expect(container.textContent).toContain('Anna New');
  expect(container.textContent).not.toContain('Anna Old');
  act(() => type('Failure'));
  expect(container.textContent).not.toContain('Anna New');
  expect([...container.querySelectorAll('button')].some((button) => button.textContent === 'Anna New')).toBe(false);
  act(() => {
    vi.advanceTimersByTime(150);
  });
  await act(async () => pending.get('Failure')!.reject(new Error('offline')));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not search Contacts');
  vi.useRealTimers();
});

// Value: protects=BUG-010: Merge with… opens on an empty search, so a result read before a merge, split or Undo (whose
// Contact ID may since redirect) cannot be picked again; fails_when=reopening shows the previous query and its results;
// why_new=BUG-010 (uat-20261022-11); seam=searchContacts stubbed, the picker closed and reopened
it('reopens Merge with… on an empty search, without the previous results', async () => {
  vi.useFakeTimers();
  render({
    searchContacts: async () => [
      { id: 'old-id', displayName: 'Roberto Silva', avatarUri: null, lastInteractionAt: null, contentCount: 0 },
    ],
  });
  const open = (): void =>
    act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Merge with…')!.click());
  const input = (): HTMLInputElement => container.querySelector<HTMLInputElement>('input[type="search"]')!;
  const result = (): HTMLButtonElement | undefined =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === 'Roberto Silva');
  open();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), 'Rob');
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    vi.advanceTimersByTime(150);
  });
  expect(result()).toBeDefined();
  act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!.click());
  open();
  expect(input().value).toBe('');
  expect(result()).toBeUndefined();
  vi.useRealTimers();
});

it('lists every field a card carries, with the card it came from', () => {
  render();
  expect(container.textContent).toContain('Apple Contacts');
  expect(container.textContent).toContain('Card details · 2');
  expect(container.textContent).toContain('Nickname');
  expect(container.textContent).toContain('Maple St');
  expect(container.querySelector('[data-testid="card-apple-contacts:bob"]')).not.toBeNull();
});

it('offers Undo for a decision the Contact carries', () => {
  const pair = { a: { kind: 'email' as const, value: 'a@x.test' }, b: { kind: 'email' as const, value: 'b@x.test' } };
  const decision = { a: [pair.a], b: [pair.b], pairs: [pair], decision: 'split' as const, decidedAt: 1 };
  const handlers = render({ composition: { ...composition, decisions: [decision] } });
  expect(container.textContent).toContain('are not the same person');
  const undo = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!;
  act(() => {
    undo.click();
  });
  expect(handlers.onUndo).toHaveBeenCalledWith({ decision: decision.decision, decidedAt: 1, pairs: [pair] });
});

// Value: protects=Undo names the exact decision the list showed, its kind and when it was made, so main can refuse it once that decision no longer stands (contact-consolidation "Undo", design D3); fails_when=the Undo button sends only the identity pair, or the wrong row's version; why_new=Undo became versioned (complete-uat-ws04-contacts-groups 3.4); seam=component with its handlers injected
it('Undo sends the decision kind and time', () => {
  const pair = { a: { kind: 'email' as const, value: 'a@x.test' }, b: { kind: 'email' as const, value: 'b@x.test' } };
  const merge = { a: [pair.a], b: [pair.b], pairs: [pair], decision: 'merge' as const, decidedAt: 1_700_000_000_000 };
  // One split, two cuts: the home address from the card and from the work address.
  const card = { kind: 'card' as const, value: 'apple-contacts:ana' },
    work = { kind: 'email' as const, value: 'ana@work.test' },
    home = { kind: 'email' as const, value: 'ana@home.test' };
  const cuts = [
    { a: card, b: home },
    { a: home, b: work },
  ];
  const split = { a: [card, work], b: [home], pairs: cuts, decision: 'split' as const, decidedAt: 1_700_000_000_500 };
  const handlers = render({ composition: { ...composition, decisions: [split, merge] } });
  const undos = [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Undo');
  // One correction, and one Undo, per decision: the split's cuts are listed once.
  expect(undos).toHaveLength(2);
  expect(container.textContent).toContain(
    'You said apple-contacts:ana and ana@work.test are not the same person as ana@home.test.',
  );
  act(() => undos[1]!.click());
  expect(handlers.onUndo).toHaveBeenLastCalledWith({ decision: 'merge', decidedAt: 1_700_000_000_000, pairs: [pair] });
  act(() => undos[0]!.click());
  expect(handlers.onUndo).toHaveBeenLastCalledWith({ decision: 'split', decidedAt: 1_700_000_000_500, pairs: cuts });
});

it('writes the reason line for every rule', () => {
  const others = composition.identities;
  expect(
    reasonText(
      { ...others[1]!, attachedRule: 'same-name', attachedTo: { kind: 'card', value: 'apple-contacts:bob' } },
      others,
    ),
  ).toBe('Carries the same name as Bob Smith.');
  expect(reasonText({ ...others[1]!, attachedRule: 'user-merge' }, others)).toBe('You merged this in.');
  expect(
    reasonText(
      { ...others[1]!, attachedRule: 'shared-email', attachedTo: { kind: 'email', value: 'bob@x.test' } },
      others,
    ),
  ).toContain('Shares the email address bob@x.test');
});

function slackIdentity(value: string, name: string | null): ContactIdentityView {
  return {
    kind: 'handle',
    value,
    label: name ?? value,
    displayName: name,
    entityKind: 'person',
    entityReason: 'person',
    attachedRule: 'user-merge',
    attachedTo: null,
    sources: ['slack'],
    records: 12,
    placedByUser: false,
    origin: 'matched',
    shared: null,
    seenIn: [
      {
        source: 'slack',
        accountId: value.split(':')[1] ?? 'slack',
        account: `Workspace ${value.split(':')[1] ?? ''}`,
        records: 12,
        cardRecordId: null,
      },
    ],
  };
}
const identityRow = (value: string): HTMLElement =>
  container.querySelector<HTMLElement>(`[data-testid="identity-handle-${value}"]`)!;

it('leads Slack identities with their own names and preserves IDs, sources, counts and reasons', () => {
  const ana = slackIdentity('slack:t1:u1', 'Ana Costa');
  const sam = slackIdentity('slack:t1:u2', 'Sam Rivera');
  render({ composition: { ...composition, identities: [ana, sam] } });
  for (const identity of [ana, sam]) {
    const row = identityRow(identity.value);
    expect(row.querySelector('.contact-identities__slack-primary')?.textContent).toBe(identity.label);
    expect(row.querySelector('.contact-identities__slack-secondary')?.textContent).toBe(`Slack ID: ${identity.value}`);
    expect(row.closest('[data-testid="identity-source-slack"]')).not.toBeNull();
    expect(row.textContent).toContain('12 items');
    expect(row.textContent).toContain('You merged this in.');
  }
});

it('does not borrow a name for a nameless Slack identity or duplicate its ID presentation', () => {
  const unknown = slackIdentity('slack:t1:unknown', null);
  render({ composition: { ...composition, identities: [...composition.identities, unknown] } });
  const row = identityRow(unknown.value);
  const text = row.querySelector('.contact-identities__slack-text')!.textContent!;
  expect(text).toBe(`Slack ID: ${unknown.value}Name not supplied`);
  expect(text).not.toContain('Bob Smith');
  expect(text.split(unknown.value)).toHaveLength(2);
});

it('keeps same-name workspace identities distinct and describes and splits the chosen ID', () => {
  const first = slackIdentity('slack:t1:u1', 'Ana Costa');
  const second = slackIdentity('slack:t2:u1', 'Ana Costa');
  const handlers = render({ composition: { ...composition, identities: [first, second], cards: [] } });
  expect(container.querySelectorAll('.contact-identities__slack-primary')).toHaveLength(2);
  const buttons = [first, second].map((identity) => trigger('handle', identity.value)!);
  const descriptions = buttons.map(
    (button) => container.querySelector<HTMLElement>(`[id="${button.getAttribute('aria-describedby')}"]`)!.textContent,
  );
  expect(descriptions).toEqual([`Ana CostaSlack ID: ${first.value}`, `Ana CostaSlack ID: ${second.value}`]);
  expect(buttons[0]!.getAttribute('aria-describedby')).not.toBe(buttons[1]!.getAttribute('aria-describedby'));
  // Two workspaces: each is its own Slack section, told apart by its account.
  expect(container.querySelectorAll('[data-testid="identity-source-slack"]')).toHaveLength(2);
  correct('handle', second.value, 'split');
  expect(handlers.onSplit).toHaveBeenCalledWith({ kind: 'handle', value: second.value });
});

it('keeps Slack correction keys for Undo, disables busy corrections and hides a lone split', () => {
  const first = slackIdentity('slack:t1:u1', 'Ana Costa');
  const second = slackIdentity('slack:t2:u1', 'Ana Costa');
  const pair = { a: { kind: first.kind, value: first.value }, b: { kind: second.kind, value: second.value } };
  const decision = { a: [pair.a], b: [pair.b], pairs: [pair], decision: 'merge' as const, decidedAt: 1 };
  const data = { ...composition, identities: [first, second], cards: [], decisions: [decision] };
  const handlers = render({ composition: data });
  act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Undo')!.click());
  expect(handlers.onUndo).toHaveBeenCalledWith({ decision: decision.decision, decidedAt: 1, pairs: [pair] });
  act(() =>
    root!.render(
      React.createElement(ContactIdentities, {
        composition: data,
        ...handlers,
        busy: true,
        searchContacts: async () => [],
      }),
    ),
  );
  const split = trigger('handle', second.value)!;
  expect(split.disabled).toBe(true);
  act(() => {
    split.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(document.querySelector(`[data-testid="split-handle-${second.value}"]`)).toBeNull();
  expect(handlers.onSplit).not.toHaveBeenCalled();
  expect([...container.querySelectorAll('button')].find((button) => button.textContent === 'Undo')!.disabled).toBe(
    true,
  );
  act(() =>
    root!.render(
      React.createElement(ContactIdentities, {
        composition: { ...data, identities: [first] },
        ...handlers,
        searchContacts: async () => [],
      }),
    ),
  );
  expect(trigger('handle', first.value)).toBeNull();
});

it('retains value-first presentation for other kinds and non-Slack handles', () => {
  const other: ContactIdentityView = {
    ...slackIdentity('other-handle', 'Other Name'),
    sources: ['imessage'],
    seenIn: [{ source: 'imessage', accountId: 'messages', account: 'Messages', records: 2, cardRecordId: null }],
  };
  const email: ContactIdentityView = {
    ...composition.identities[1]!,
    kind: 'email',
    value: 'bob@example.test',
    seenIn: [{ source: 'gmail', accountId: 'mail', account: 'Mail', records: 4, cardRecordId: null }],
  };
  render({ composition: { ...composition, identities: [...composition.identities, email, other] } });
  expect(container.querySelector('.contact-identities__slack-text')).toBeNull();
  const values = [...container.querySelectorAll('.contact-identities__value')].map((row) => row.textContent);
  expect(values).toEqual(expect.arrayContaining(['+15085551234', 'bob@example.test', 'other-handle']));
  const facts = [...container.querySelectorAll('.contact-identities__facts')].map((row) => row.textContent);
  expect(facts).toEqual(
    expect.arrayContaining([expect.stringMatching(/^Email · 4 items/), expect.stringMatching(/^Handle · 2 items/)]),
  );
});

it('updates a newly named Slack row in place while keeping its original correction target', () => {
  const unknown = slackIdentity('slack:t1:u1', null);
  const data = { ...composition, identities: [...composition.identities, unknown] };
  const handlers = render({ composition: data });
  const before = identityRow(unknown.value);
  const descriptionId = trigger('handle', unknown.value)!.getAttribute('aria-describedby');
  act(() =>
    root!.render(
      React.createElement(ContactIdentities, {
        composition: { ...data, identities: [...composition.identities, slackIdentity(unknown.value, 'Ana Costa')] },
        ...handlers,
        searchContacts: async () => [],
      }),
    ),
  );
  expect(identityRow(unknown.value)).toBe(before);
  expect(before.querySelector('.contact-identities__slack-primary')?.textContent).toBe('Ana Costa');
  expect(trigger('handle', unknown.value)!.getAttribute('aria-describedby')).toBe(descriptionId);
  correct('handle', unknown.value, 'split');
  expect(handlers.onSplit).toHaveBeenCalledWith({ kind: 'handle', value: unknown.value });
});

/** Merge with…'s preview of Bob (this page) and Roberto, as the reader answers it. */
const mergePreview = (digest: string, robertoIdentities = 1): ContactMergePreview => ({
  left: { id: 'person', displayName: 'Bob Smith', identityCount: 3, itemCount: 12, revision: 'bob-3' },
  right: {
    id: 'other',
    displayName: 'Roberto Silva',
    identityCount: robertoIdentities,
    itemCount: 1,
    revision: `rob-${robertoIdentities}`,
  },
  survivorId: 'person',
  digest,
});
const roberto: ContactSummary = {
  id: 'other',
  displayName: 'Roberto Silva',
  avatarUri: null,
  lastInteractionAt: null,
  contentCount: 1,
};
const anyButton = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text);
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
/** Open Merge with…, search, and choose Roberto. */
async function chooseRoberto(): Promise<void> {
  act(() => anyButton('Merge with…')!.click());
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Roberto');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  await act(async () => anyButton('Roberto Silva')!.click());
  await flush();
}
const dialog = (): HTMLElement | null => document.querySelector('[data-testid="merge-contact-dialog"]');

// Value: protects=Merge with… shows a confirmation naming both Contacts, their identity and item counts and the survivor, and records nothing until Confirm (contact-consolidation "Merge confirmation"); fails_when=choosing a match merges at once, or the dialog omits a side, a count or the survivor sentence; why_new=the merge was one click (complete-uat-ws04 3.3, D5); seam=the panel with a fake brief()
it('choosing a match opens a confirmation and merges nothing until Confirm', async () => {
  const previewContactMerge = vi.fn(async () => mergePreview('d1'));
  const mergeContacts = vi.fn(async () => ({ pending: true as const }));
  setBriefForTests({ previewContactMerge, mergeContacts });
  const handlers = render({ searchContacts: async () => [roberto] });
  await chooseRoberto();
  expect(previewContactMerge).toHaveBeenCalledWith('person', 'other');
  const shown = dialog()!;
  expect(shown.textContent).toContain('Bob Smith');
  expect(shown.textContent).toContain('3 identities · 12 items');
  expect(shown.textContent).toContain('Roberto Silva');
  expect(shown.textContent).toContain('1 identity · 1 item');
  expect(shown.textContent).toContain("Brief keeps Bob Smith's ID and details; empty fields take the other's.");
  expect(mergeContacts).not.toHaveBeenCalled();
  expect(handlers.onMerge).not.toHaveBeenCalled();

  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="merge-contact-confirm"]')!.click());
  await flush();
  expect(mergeContacts).toHaveBeenCalledWith('person', 'other', 'd1');
  expect(handlers.onMerge).toHaveBeenCalledWith('other', { pending: true });
  expect(dialog()).toBeNull();
});

// Value: protects=Cancel on the merge confirmation leaves both Contacts as they were; fails_when=closing the dialog sends the merge or tells the page one was made; why_new=complete-uat-ws04 3.3; seam=the panel with a fake brief()
it('Cancel records nothing', async () => {
  const mergeContacts = vi.fn(async () => ({ pending: true as const }));
  setBriefForTests({ previewContactMerge: async () => mergePreview('d1'), mergeContacts });
  const handlers = render({ searchContacts: async () => [roberto] });
  await chooseRoberto();
  expect(dialog()).not.toBeNull();
  await act(async () => anyButton('Cancel')!.click());
  await flush();
  expect(dialog()).toBeNull();
  expect(mergeContacts).not.toHaveBeenCalled();
  expect(handlers.onMerge).not.toHaveBeenCalled();
});

// Value: protects=a stale merge confirmation is refused in the user's words with Review again, which shows the current preview and confirms against it (contact-consolidation "Stale merge confirmation"); fails_when=the refusal shows the raw code, keeps the old counts, or the next Confirm resends the stale digest; why_new=complete-uat-ws04 3.3, D4/D5; seam=the panel with a fake brief()
it('a merge-changed refusal offers Review again with the fresh preview', async () => {
  let reads = 0;
  const previewContactMerge = vi.fn(async () => (++reads === 1 ? mergePreview('d1') : mergePreview('d2', 2)));
  const mergeContacts = vi.fn(async (_left: string, _right: string, digest: string) => {
    if (digest === 'd1') throw new Error("Error invoking remote method 'brief:mergeContacts': Error: merge-changed");
    return { pending: true as const };
  });
  setBriefForTests({ previewContactMerge, mergeContacts });
  const handlers = render({ searchContacts: async () => [roberto] });
  await chooseRoberto();
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="merge-contact-confirm"]')!.click());
  await flush();
  // It names the Contact that changed, and the old preview is no longer shown as current.
  expect(document.querySelector('[data-testid="merge-contact-refusal"]')?.textContent).toBe(
    'Roberto Silva changed after you opened this. Nothing was merged; review it again.',
  );
  expect(document.querySelector('[data-testid="merge-contact-confirm"]')).toBeNull();
  expect(document.querySelector('[data-testid="merge-contact-sides"]')).toBeNull();
  expect(dialog()!.textContent).not.toContain('1 identity · 1 item');
  expect(handlers.onMerge).not.toHaveBeenCalled();

  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="merge-contact-review"]')!.click());
  await flush();
  expect(previewContactMerge).toHaveBeenCalledTimes(3);
  expect(document.querySelector('[data-testid="merge-contact-refusal"]')).toBeNull();
  expect(dialog()!.textContent).toContain('2 identities · 1 item');
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="merge-contact-confirm"]')!.click());
  await flush();
  expect(mergeContacts).toHaveBeenLastCalledWith('person', 'other', 'd2');
  expect(handlers.onMerge).toHaveBeenCalledWith('other', { pending: true });
});

// Value: protects=a stale confirmation whose other Contact was merged away or deleted still names it, by the name the confirmation showed; fails_when=the refusal falls back to the generic sentence or names the Contact that did not change; why_new=fix round 1 of complete-uat-ws04 3.3 (spec "Brief says Beta changed"); seam=the panel with a fake brief()
it('a merge-changed refusal names a Contact that was merged away or deleted', async () => {
  let reads = 0;
  setBriefForTests({
    previewContactMerge: vi.fn(async () => {
      if (++reads > 1)
        throw new Error("Error invoking remote method 'brief:previewContactMerge': Error: contact-not-found");
      return mergePreview('d1');
    }),
    getContact: vi.fn(async (id: string) => (id === 'person' ? { id: 'person', displayName: 'Bob Smith' } : null)),
    mergeContacts: vi.fn(async () => {
      throw new Error("Error invoking remote method 'brief:mergeContacts': Error: merge-changed");
    }),
  });
  render({ searchContacts: async () => [roberto] });
  await chooseRoberto();
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="merge-contact-confirm"]')!.click());
  await flush();
  expect(document.querySelector('[data-testid="merge-contact-refusal"]')?.textContent).toBe(
    'Roberto Silva changed after you opened this. Nothing was merged; review it again.',
  );
  expect(document.querySelector('[data-testid="merge-contact-review"]')).not.toBeNull();
});

// Value: protects=when both Contacts changed the refusal names both; fails_when=only the first changed side is named; why_new=fix round 1 of complete-uat-ws04 3.3; seam=pure helpers
it('names both Contacts when both changed', () => {
  const shown = mergePreview('d1');
  expect(changedSides(shown, { left: { ...shown.left, revision: 'bob-2' }, right: null })).toEqual([
    'Bob Smith',
    'Roberto Silva',
  ]);
  expect(changedSides(shown, shown)).toEqual([]);
  expect(mergeChangedSentence(['Bob Smith', 'Roberto Silva'])).toBe(
    'Bob Smith and Roberto Silva changed after you opened this. Nothing was merged; review it again.',
  );
});

// Value: protects=a merge-same refusal, which reviewing cannot change, offers Close only, from the confirm and from the preview read; fails_when=Review again is offered and can only repeat the refusal; why_new=fix round 1 of complete-uat-ws04 3.3; seam=the panel with a fake brief()
it('a merge-same refusal offers Close only', async () => {
  setBriefForTests({
    previewContactMerge: async () => mergePreview('d1'),
    mergeContacts: async () => {
      throw new Error("Error invoking remote method 'brief:mergeContacts': Error: merge-same");
    },
  });
  render({ searchContacts: async () => [roberto] });
  await chooseRoberto();
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="merge-contact-confirm"]')!.click());
  await flush();
  expect(document.querySelector('[data-testid="merge-contact-refusal"]')?.textContent).toBe(
    'These are already one Contact.',
  );
  expect(document.querySelector('[data-testid="merge-contact-review"]')).toBeNull();
  expect(anyButton('Close')).toBeDefined();
  await act(async () => anyButton('Close')!.click());
  await flush();
  expect(dialog()).toBeNull();

  act(() => root?.unmount());
  container.remove();
  setBriefForTests({
    previewContactMerge: async () => {
      throw new Error("Error invoking remote method 'brief:previewContactMerge': Error: merge-same");
    },
  });
  render({ searchContacts: async () => [roberto] });
  await chooseRoberto();
  expect(document.querySelector('[data-testid="merge-contact-refusal"]')?.textContent).toBe(
    'These are already one Contact.',
  );
  expect(document.querySelector('[data-testid="merge-contact-review"]')).toBeNull();
  expect(anyButton('Close')).toBeDefined();
});

// Value: protects=a preview read that fails for a reason with no refusal code says so plainly, never the raw IPC text; fails_when=the dialog shows "Error invoking remote method …"; why_new=fix round 1 of complete-uat-ws04 3.3; seam=the panel with a fake brief()
it('a failed preview read never shows the raw IPC text', async () => {
  setBriefForTests({
    previewContactMerge: async () => {
      throw new Error("Error invoking remote method 'brief:previewContactMerge': Error: reader exited");
    },
  });
  render({ searchContacts: async () => [roberto] });
  await chooseRoberto();
  const shown = document.querySelector('[data-testid="merge-contact-refusal"]')?.textContent ?? '';
  expect(shown).toBe('Brief could not read these Contacts. Try again.');
  expect(dialog()!.textContent).not.toContain('Error invoking');
  expect(document.querySelector('[data-testid="merge-contact-review"]')).not.toBeNull();
});

// Value: protects=while the page holds its corrections (a decision pending), the merge confirmation cannot be confirmed; fails_when=the dialog ignores the page's held state and records a second decision on the old grouping; why_new=fix round 1 of complete-uat-ws04 3.3; seam=the panel with a fake brief()
it('holds Merge while the page holds its corrections', async () => {
  const mergeContacts = vi.fn(async () => ({ pending: true as const }));
  setBriefForTests({ previewContactMerge: async () => mergePreview('d1'), mergeContacts });
  render({ searchContacts: async () => [roberto] });
  await chooseRoberto();
  act(() =>
    root!.render(
      React.createElement(ContactIdentities, {
        composition,
        onSplit: vi.fn(),
        onMerge: vi.fn(),
        onSetKind: vi.fn(),
        onUndo: vi.fn(),
        searchContacts: async () => [roberto],
        busy: true,
      }),
    ),
  );
  await flush();
  const confirm = document.querySelector<HTMLButtonElement>('[data-testid="merge-contact-confirm"]')!;
  expect(confirm.disabled).toBe(true);
  await act(async () => confirm.click());
  expect(mergeContacts).not.toHaveBeenCalled();
});
