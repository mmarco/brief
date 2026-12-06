// @vitest-environment jsdom
/** The editable review of one Group suggestion (refresh-people-and-suggest-groups D7, D8). */
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { setBriefForTests } from '../../lib/brief.js';
import { ContactGroupSuggestionReview } from './ContactGroupSuggestionReview';
import type {
  GroupSuggestionDetail,
  GroupSuggestionDraft,
  GroupSuggestionDraftPatch,
} from '../../../../shared/web/contactGroupSuggestions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

const member = (id: string, name: string, origin: 'suggested' | 'added' = 'suggested') => ({
  contactId: id,
  displayName: name,
  status: 'known' as const,
  origin,
  available: true,
});

function detail(overrides: Partial<GroupSuggestionDetail> = {}): GroupSuggestionDetail {
  return {
    id: 's1',
    name: 'Launch planning',
    memberCount: 5,
    state: 'pending',
    reason: 'They plan the launch together.',
    evidenceAvailable: true,
    previousInstructions: false,
    revision: 1,
    createdAt: 1,
    evidence: [
      {
        recordId: 'gmail:1',
        source: 'gmail',
        accountLabel: 'me@example.test',
        date: 1_700_000_000_000,
        title: 'Launch',
        available: true,
      },
    ],
    coverage: {
      windowDays: 90,
      windowFrom: 0,
      windowTo: 1,
      eligibleConversations: 80,
      selectedConversations: 50,
      selectedRecords: 200,
      omittedRecords: 30,
      truncatedRecords: 4,
      textCodePoints: 60_000,
      textLimited: false,
      candidateContacts: 50,
      omittedCandidates: 3,
      importingAccounts: 0,
      partial: true,
    },
    draft: {
      name: 'Launch planning',
      level: 'usual',
      revision: 1,
      members: [member('a', 'Ana'), member('b', 'Bo'), member('c', 'Cy'), member('d', 'Dee'), member('j', 'Jonas')],
    },
    contactsRevision: 'rev-1',
    acceptedGroupId: null,
    ...overrides,
  };
}

/** A fake main: the draft by compare-and-swap, member search excluding the draft, and acceptance. */
function fakeMain(initial = detail()) {
  let current = initial;
  const save = vi.fn(
    async (request: { suggestionId: string; expectedRevision: number; patch: GroupSuggestionDraftPatch }) => {
      if (request.expectedRevision !== current.draft.revision) throw new Error('draft-changed');
      const remove = new Set(request.patch.remove ?? []);
      const members = current.draft.members.filter((m) => !remove.has(m.contactId));
      for (const id of request.patch.add ?? [])
        if (!members.some((m) => m.contactId === id)) members.push(member(id, id === 'r' ? 'Ravi' : id, 'added'));
      const draft: GroupSuggestionDraft = {
        name: request.patch.name ?? current.draft.name,
        level: request.patch.level ?? current.draft.level,
        members,
        revision: current.draft.revision + 1,
      };
      current = { ...current, draft, memberCount: members.length };
      return draft;
    },
  );
  const search = vi.fn(async (request: { query: string }) => ({
    items: [
      { contactId: 'r', displayName: 'Ravi', status: 'known' as const, kind: 'person' as const },
      { contactId: 'j', displayName: 'Jonas', status: 'known' as const, kind: 'person' as const },
    ].filter(
      (c) =>
        c.displayName.toLowerCase().includes(request.query.toLowerCase()) &&
        !current.draft.members.some((m) => m.contactId === c.contactId),
    ),
    nextCursor: null,
  }));
  return {
    get: vi.fn(async () => current),
    save,
    search,
    set(next: GroupSuggestionDetail) {
      current = next;
    },
    current: () => current,
  };
}

async function mount(main: ReturnType<typeof fakeMain>, extra: Record<string, unknown> = {}, onClose = vi.fn()) {
  setBriefForTests({
    getContactGroupSuggestion: main.get,
    saveContactGroupSuggestionDraft: main.save,
    searchGroupMemberCandidates: main.search,
    dismissContactGroupSuggestion: vi.fn(async () => undefined),
    onSourceDataChanged: () => () => {},
    ...extra,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ContactGroupSuggestionReview, { suggestionId: 's1', onClose }),
      ),
    );
  });
  for (let i = 0; i < 3; i++) await act(async () => {});
  return onClose;
}
const byTestId = <T extends Element = HTMLElement>(id: string) => container.querySelector<T>(`[data-testid="${id}"]`);
const buttons = (text: string) =>
  [...container.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text);
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  for (let i = 0; i < 3; i++) await act(async () => {});
}

it('shows the name, reason, evidence, coverage, members and the priority choice, with the autocomplete always visible', async () => {
  await mount(fakeMain());
  expect(byTestId<HTMLInputElement>('suggestion-name')!.value).toBe('Launch planning');
  expect(container.textContent).toContain('They plan the launch together.');
  expect(container.textContent).toContain('Not saved');
  expect(byTestId('suggestion-evidence')!.textContent).toContain('Launch');
  expect(byTestId('suggestion-coverage')!.textContent).toContain(
    '200 records from 50 conversations in the last 90 days',
  );
  expect(byTestId('suggestion-coverage')!.textContent).toContain('A sample');
  expect(byTestId('suggestion-members')!.querySelectorAll('li')).toHaveLength(5);
  expect(byTestId('suggestion-member-count')!.textContent).toBe('5 members');
  const priority = container.querySelector('[role="group"][aria-label="Priority for this group"]')!;
  expect(priority.querySelector('[aria-pressed="true"]')?.textContent).toBe('By priority');
  expect(byTestId('suggestion-priority-note')!.textContent).toContain('applies right away');
  expect(byTestId<HTMLInputElement>('suggestion-search')).not.toBeNull();
  expect(buttons('Add members')).toHaveLength(0);
  expect(buttons('Done')).toHaveLength(0);
});

it('adds and removes members with counts, labels, focus and search states', async () => {
  const main = fakeMain();
  await mount(main);
  const search = byTestId<HTMLInputElement>('suggestion-search')!;
  await type(search, 'ra');
  const add = byTestId('suggestion-results')!.querySelector('button')!;
  expect(add.textContent).toContain('Add');
  await act(async () => add.click());
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(byTestId('suggestion-member-count')!.textContent).toBe('6 members');
  expect(byTestId('suggestion-members')!.textContent).toContain('RaviAdded by you');
  // Remove Jonas: the count drops and focus moves to the next member's Remove.
  const jonas = [...byTestId('suggestion-members')!.querySelectorAll('li')].find((li) =>
    li.textContent?.includes('Jonas'),
  )!;
  await act(async () => jonas.querySelector('button')!.click());
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(byTestId('suggestion-member-count')!.textContent).toBe('5 members');
  expect(document.activeElement?.closest('li')?.textContent).toContain('Ravi');
  expect(main.current().draft.members.map((m) => m.displayName)).toEqual(['Ana', 'Bo', 'Cy', 'Dee', 'Ravi']);
  // Jonas can be found and added again, once.
  await type(search, 'jo');
  expect(byTestId('suggestion-results')!.textContent).toContain('Jonas');
  await type(search, 'zzz');
  expect(byTestId('suggestion-results')!.textContent).toContain('No matching contacts');
  main.search.mockRejectedValueOnce(new Error('reader-unavailable'));
  await type(search, 'zz');
  expect(byTestId('suggestion-results')!.textContent).toContain('Search is unavailable');
});

it('explains an empty draft and the 500-member limit without losing the search or the draft', async () => {
  const main = fakeMain(detail({ draft: { name: 'X', level: 'usual', revision: 1, members: [member('a', 'Ana')] } }));
  await mount(main);
  await act(async () => byTestId('suggestion-members')!.querySelector('button')!.click());
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(byTestId<HTMLButtonElement>('suggestion-create')!.disabled).toBe(true);
  expect(container.textContent).toContain('Add at least one member to create this group.');
  expect(document.activeElement).toBe(byTestId('suggestion-search'));
  const full = Array.from({ length: 500 }, (_v, i) => member(`m${i}`, `Member ${i}`));
  main.set(detail({ draft: { name: 'X', level: 'usual', revision: 9, members: full } }));
  act(() => root!.unmount());
  container.remove();
  await mount(main);
  await type(byTestId<HTMLInputElement>('suggestion-search')!, 'ra');
  const add = byTestId('suggestion-results')!.querySelector<HTMLButtonElement>('button')!;
  expect(add.disabled).toBe(true);
  expect(container.textContent).toContain('A group can have up to 500 members');
  expect(byTestId<HTMLInputElement>('suggestion-search')!.value).toBe('ra');
});

it('keeps the typed name when a save conflicts, and keeps edits when the suggestion refreshes', async () => {
  const main = fakeMain();
  await mount(main);
  const name = byTestId<HTMLInputElement>('suggestion-name')!;
  await type(name, 'Launch crew');
  // Another window saved first.
  main.set({ ...main.current(), draft: { ...main.current().draft, revision: 7 } });
  main.save.mockRejectedValueOnce(new Error('draft-changed'));
  await act(async () => name.dispatchEvent(new FocusEvent('blur', { bubbles: false })));
  await act(async () => name.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  for (let i = 0; i < 4; i++) await act(async () => {});
  expect(byTestId('suggestion-problem')!.textContent).toContain('changed in another window');
  expect(byTestId<HTMLInputElement>('suggestion-name')!.value).toBe('Launch crew');
});

it('creates once with a stable request ID, retries a lost acknowledgement, and shows success only from the receipt', async () => {
  const main = fakeMain();
  let resolveFirst!: () => void;
  const accept = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          resolveFirst = () => reject(new Error('ipc-disconnected'));
        }),
    )
    .mockResolvedValueOnce({
      requestId: 'x',
      suggestionId: 's1',
      groupId: 'g9',
      groupName: 'Launch planning',
      memberCount: 5,
      level: 'forward',
    });
  await mount(main, { acceptContactGroupSuggestion: accept });
  const always = [...container.querySelectorAll('[aria-label="Priority for this group"] button')].find(
    (b) => b.textContent === 'Always',
  )!;
  await act(async () => (always as HTMLButtonElement).click());
  for (let i = 0; i < 3; i++) await act(async () => {});
  const create = byTestId<HTMLButtonElement>('suggestion-create')!;
  await act(async () => {
    create.click();
    create.click();
  });
  expect(accept).toHaveBeenCalledTimes(1);
  expect(container.textContent).not.toContain('Created');
  await act(async () => resolveFirst());
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(byTestId('suggestion-problem')!.textContent).toContain('may not have been created');
  await act(async () => byTestId<HTMLButtonElement>('suggestion-create')!.click());
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(accept).toHaveBeenCalledTimes(2);
  const [first] = accept.mock.calls[0]!;
  const [second] = accept.mock.calls[1]!;
  expect(second.requestId).toBe(first.requestId);
  expect(second).toMatchObject({
    suggestionId: 's1',
    expectedSuggestionRevision: 1,
    expectedContactsRevision: 'rev-1',
  });
  expect(byTestId('suggestion-receipt')!.textContent).toBe('Created Launch planning with 5 members. Priority: Always.');
});

it('reports refusals and unavailable evidence while keeping the draft for review', async () => {
  const main = fakeMain(detail({ reason: null, evidenceAvailable: false, previousInstructions: true }));
  const accept = vi.fn(async () => {
    throw new Error('members-changed');
  });
  await mount(main, { acceptContactGroupSuggestion: accept });
  expect(container.textContent).toContain('Based on previous instructions');
  expect(container.textContent).toContain('supporting conversations are no longer available');
  expect(byTestId<HTMLButtonElement>('suggestion-create')!.disabled).toBe(true);
  main.set(detail());
  act(() => root!.unmount());
  container.remove();
  await mount(main, { acceptContactGroupSuggestion: accept });
  await act(async () => byTestId<HTMLButtonElement>('suggestion-create')!.click());
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(byTestId('suggestion-problem')!.textContent).toContain('Some members changed');
  expect(byTestId('suggestion-members')!.querySelectorAll('li')).toHaveLength(5);
});

it('shows accepted and dismissed suggestions without a Create group action, and dismisses by revision', async () => {
  const main = fakeMain(detail({ state: 'accepted', acceptedGroupId: 'g1' }));
  await mount(main);
  expect(container.textContent).toContain('already saved as a group');
  expect(byTestId('suggestion-create')).toBeNull();
  main.set(detail({ state: 'dismissed' }));
  act(() => root!.unmount());
  container.remove();
  await mount(main);
  expect(container.textContent).toContain('This suggestion was dismissed.');
  main.set(detail({ revision: 3 }));
  act(() => root!.unmount());
  container.remove();
  const dismiss = vi.fn(async () => undefined);
  const onClose = await mount(main, { dismissContactGroupSuggestion: dismiss });
  await act(async () => buttons('Dismiss')[0]!.click());
  for (let i = 0; i < 2; i++) await act(async () => {});
  expect(dismiss).toHaveBeenCalledWith({ suggestionId: 's1', expectedRevision: 3 });
  expect(onClose).toHaveBeenCalled();
});

it('creates after a rename even when the name field blurs as Create group is pressed', async () => {
  const main = fakeMain();
  const accept = vi.fn(async (request: { expectedDraftRevision: number }) => ({
    requestId: 'x',
    suggestionId: 's1',
    groupId: 'g9',
    groupName: main.current().draft.name,
    memberCount: 5,
    level: 'usual' as const,
    seen: request.expectedDraftRevision,
  }));
  await mount(main, { acceptContactGroupSuggestion: accept });
  const name = byTestId<HTMLInputElement>('suggestion-name')!;
  await type(name, 'Partner lunches');
  // Pressing Create group moves focus out of the name field: its blur save and Create's save must not conflict.
  await act(async () => {
    name.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    byTestId<HTMLButtonElement>('suggestion-create')!.click();
  });
  for (let i = 0; i < 6; i++) await act(async () => {});
  expect(byTestId('suggestion-problem')).toBeNull();
  expect(accept).toHaveBeenCalledTimes(1);
  expect(byTestId('suggestion-receipt')!.textContent).toContain('Created Partner lunches');
});

it('keeps a refusal in place while the name field saves on blur, so Create group does not move under the pointer', async () => {
  const main = fakeMain();
  const accept = vi.fn(async () => {
    throw new Error('name-taken');
  });
  await mount(main, { acceptContactGroupSuggestion: accept });
  await act(async () => byTestId<HTMLButtonElement>('suggestion-create')!.click());
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(byTestId('suggestion-problem')!.textContent).toContain('A group with that name exists');
  const name = byTestId<HTMLInputElement>('suggestion-name')!;
  await type(name, 'Another name');
  await act(async () => name.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(main.current().draft.name).toBe('Another name');
  expect(byTestId('suggestion-problem')?.textContent).toContain('A group with that name exists');
});

it('sends the Contact mapping the user reviewed and stops when members changed meanwhile (I3)', async () => {
  const main = fakeMain();
  const accept = vi.fn();
  await mount(main, { acceptContactGroupSuggestion: accept });
  // A merge changes a member's identities after the review was drawn.
  main.set({ ...main.current(), contactsRevision: 'rev-2' });
  await act(async () => byTestId<HTMLButtonElement>('suggestion-create')!.click());
  for (let i = 0; i < 4; i++) await act(async () => {});
  expect(accept).not.toHaveBeenCalled();
  expect(byTestId('suggestion-problem')!.textContent).toContain('Some members changed');
});
