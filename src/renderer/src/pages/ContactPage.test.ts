// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ContactDetail, ContactInteraction, ContactInteractionPage } from '../../../shared/web/types.js';
import type { ContactComposition } from '../../../shared/web/contactComposition.js';
import type { ChatMessage } from '../../../shared/web/chat.js';
import type { ContactSlackThread } from '../../../shared/web/contactSlackThread.js';
import { ContactPage } from './ContactPage.js';
import { markContactDecisionPending, usePendingContactDecisions } from './ContactListPage.js';
import { allDayKey } from '../../../shared/web/allDayDate.js';
import { formatAllDayKey } from '../lib/calendarTime.js';
import { setBriefForTests } from '../lib/brief.js';
import { resetMessageReactionsForTests } from '../lib/useMessageReaction.js';
import { contactRefusalMessage } from '../lib/contactRefusals.js';
import { NavigationHistoryProvider, useNavigationHistory } from '../lib/navigationHistoryContext.js';

// jsdom measures nothing, so the list renders every entry; the page's own logic is what is under test.
vi.mock('react-virtuoso', async () => {
  const R = await import('react');
  type Props = {
    data: unknown[];
    firstItemIndex?: number;
    computeItemKey: (i: number, d: unknown) => React.Key;
    itemContent: (i: number, d: unknown) => React.ReactNode;
    rangeChanged?: (r: { startIndex: number; endIndex: number }) => void;
    components?: { Header?: () => React.ReactNode };
  };
  return {
    Virtuoso: R.forwardRef<unknown, Props>((props, ref) => {
      R.useImperativeHandle(ref, () => ({ scrollToIndex: () => undefined }));
      const first = props.firstItemIndex ?? 0;
      R.useEffect(() => {
        props.rangeChanged?.({ startIndex: first, endIndex: first + props.data.length - 1 });
      }, [props.data]);
      const Header = props.components?.Header;
      return R.createElement(
        'div',
        { 'data-testid': 'virtuoso' },
        Header ? R.createElement(Header) : null,
        props.data.map((d, i) =>
          R.createElement(R.Fragment, { key: props.computeItemKey(i, d) }, props.itemContent(i, d)),
        ),
      );
    }),
  };
});

// The rail's Ask pane and the reply box have their own tests (ContactAskPane.test.ts, ContactReplyBox.test.ts); here
// they are stand-ins that count their mounts and keep a typed question in an uncontrolled field, so a remount shows.
const stand = vi.hoisted(() => ({ askMounts: 0, askContacts: [] as string[], askHeld: [] as boolean[] }));
vi.mock('../components/contact-ask/ContactAskPane.js', async () => {
  const R = await import('react');
  return {
    ContactAskPane: ({
      contact,
      held,
      onDraftStarted,
    }: {
      contact: ContactDetail;
      held: boolean;
      onDraftStarted?: () => void;
    }) => {
      R.useEffect(() => {
        stand.askMounts++;
      }, []);
      stand.askContacts.push(contact.id);
      stand.askHeld.push(held);
      return R.createElement(
        'section',
        { 'data-testid': 'contact-ask' },
        R.createElement('h2', null, `Ask about ${contact.displayName}`),
        R.createElement('textarea', {
          'data-testid': 'contact-ask-question',
          'aria-label': 'Question',
          onInput: (event: React.FormEvent<HTMLTextAreaElement>) => {
            if (event.currentTarget.value.trim()) onDraftStarted?.();
          },
        }),
      );
    },
  };
});
vi.mock('../components/contact-conversation/ContactEmailPane.js', async () => {
  const R = await import('react');
  return {
    ContactEmailPane: ({ recordId, onClose }: { recordId: string; onClose(): void }) =>
      R.createElement(
        'section',
        { 'data-testid': 'contact-email-pane-stub' },
        R.createElement('h2', null, `Email ${recordId}`),
        R.createElement('button', { onClick: onClose }, 'Close email'),
      ),
  };
});
// ContactSlackPane keeps its real scoped read and stale-result fence. The shared pane's provider belongs to App.
vi.mock('../components/chat/SlackThreadPane.js', async () => {
  const R = await import('react');
  return {
    SlackThreadPane: ({ conversationLabel, onClose }: { conversationLabel: string; onClose(): void }) =>
      R.createElement(
        'section',
        { 'aria-label': 'Thread' },
        R.createElement('h2', null, conversationLabel),
        R.createElement('button', { onClick: onClose }, 'Close thread'),
      ),
  };
});
vi.mock('../components/contact-reply/ContactReplyBox.js', async () => {
  const R = await import('react');
  return {
    ContactReplyBox: ({ contact }: { contact: ContactDetail }) =>
      R.createElement('section', { className: 'contact-reply', 'aria-label': `Reply to ${contact.displayName}` }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  stand.askMounts = 0;
  stand.askContacts = [];
  stand.askHeld = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const contact = (id: string, displayName: string, extra: Partial<ContactDetail> = {}): ContactDetail =>
  ({
    id,
    displayName,
    avatarUri: null,
    lastInteractionAt: null,
    contentCount: 0,
    identifiers: [],
    metadataJson: null,
    profile: null,
    ...extra,
  }) as ContactDetail;
const composition = (id: string): ContactComposition => ({
  contactId: id,
  kind: 'person',
  created: false,
  identities: [],
  cards: [],
  decisions: [],
});
function row(recordId: string, o: Partial<ContactInteraction> = {}): ContactInteraction {
  return {
    recordId,
    accountId: 'account',
    source: 'gmail',
    timestamp: null,
    allDay: false,
    title: recordId,
    preview: '',
    parties: [],
    sender: { kind: 'contact', name: 'Ana', identity: 'ana@x' },
    excerpt: '',
    excerptTruncated: false,
    bodyStatus: 'ok',
    bodyFormat: 'text',
    conversation: null,
    event: null,
    attachments: { coverage: 'complete', attachments: [] },
    ...o,
  };
}
const page = (items: ContactInteraction[], nextCursor: string | null = null): ContactInteractionPage => ({
  items,
  nextCursor,
});
const slackMessage = (id: string): ChatMessage => ({
  id,
  nativeId: '1700000000.000001',
  conversation: { source: 'slack', accountId: 'slack-account', nativeConversationId: 'C1' },
  timestamp: Date.UTC(2026, 9, 20, 12),
  order: '1700000000.000001',
  direction: 'incoming',
  context: 'work',
  preview: 'Roadmap update',
  bodyMd: 'Roadmap update',
  abbreviated: false,
  deleted: false,
  unread: false,
  who: { kind: 'person', name: 'Ana', to: false, more: 0, identity: 'ana@example.test', contact: null },
  parentId: null,
  replyCount: 1,
  detail: null,
});
const slackRow = (id: string): ContactInteraction =>
  row(id, {
    accountId: 'slack-account',
    source: 'slack',
    timestamp: Date.UTC(2026, 9, 20, 12),
    excerpt: 'Roadmap update',
    chatMessage: slackMessage(id),
    slackThread: { held: 1, people: ['Maya'], lastReplyAt: Date.UTC(2026, 9, 20, 12, 1) },
  });
const slackThread = (id: string): ContactSlackThread => ({
  discussion: {
    source: 'slack',
    accountId: 'slack-account',
    nativeConversationId: 'C1',
    parentId: '1700000000.000001',
  },
  generation: 1,
  focusedRecordId: id,
  original: slackMessage(id),
  history: {
    conversation: {
      source: 'slack',
      accountId: 'slack-account',
      nativeConversationId: 'C1',
      label: '#roadmap',
      kind: 'channel',
      newest: Date.UTC(2026, 9, 20, 12),
      count: 2,
      unread: 0,
      archived: false,
      selected: true,
      unavailable: false,
      enabled: true,
      coverage: null,
    },
    messages: [],
    olderCursor: null,
    newerCursor: null,
    total: 1,
    parentImported: true,
    incompleteContext: false,
  },
});
/** The Contact page's brief(): every read it makes, overridable. */
function api(o: Record<string, unknown>): void {
  setBriefForTests({
    getContact: async (id: string) => contact(id, `Contact ${id}`, { contentCount: 1 }),
    getContactComposition: async () => null,
    listContactInteractions: async () => page([]),
    listContactUpcomingEvents: async () => ({ items: [], nextCursor: null }),
    getContactSourceCounts: async () => ({}),
    contactMediaPreviews: async () => [],
    releaseContentMedia: async () => undefined,
    prepareContentMedia: async () => null,
    contactNameSuggestions: async () => [],
    ...o,
  });
}
function Path(): JSX.Element {
  const location = useLocation();
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('output', { 'data-testid': 'path' }, location.pathname),
    React.createElement('output', { 'data-testid': 'path-state' }, JSON.stringify(location.state ?? null)),
  );
}
/** The People filter a redirect kept in the visit's state, for the Destination row's Back and People's restore. */
const keptPeopleFilter = (): string | undefined =>
  (
    JSON.parse(document.querySelector('[data-testid="path-state"]')?.textContent ?? 'null') as {
      peopleReturn?: { filter: string };
    } | null
  )?.peopleReturn?.filter;
let nextRouterKey = 0;
const route = (path: string | { pathname: string; state: unknown }, ...extras: React.ReactNode[]) =>
  React.createElement(
    MemoryRouter,
    {
      initialEntries: [
        typeof path === 'string'
          ? { pathname: path, key: `contact-test-${++nextRouterKey}` }
          : { ...path, key: `contact-test-${++nextRouterKey}` },
      ],
    },
    ...extras,
    React.createElement(
      Routes,
      null,
      React.createElement(Route, { path: '/contact/:id', element: React.createElement(ContactPage) }),
    ),
  );
const button = (text: string) =>
  Array.from(host.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === text,
  );
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

it('an unnamed Contact says No name yet with its suggestion count, and offers no Review name', async () => {
  api({
    getContact: async () =>
      contact('U', 'sender@example.test', {
        status: 'unknown',
        nameKnown: false,
        identifiers: [{ kind: 'email', value: 'sender@example.test', source: 'gmail' }],
      }),
    contactNameSuggestions: async () => [{ id: 'a' }, { id: 'b' }],
    contactNameReviewRevision: async () => 'r1',
  });
  await act(async () => root.render(route('/contact/U')));
  await settle();
  expect(host.querySelector('[data-testid="contact-meta"]')?.textContent).toBe('No name yet · 2 name suggestions');
  expect(button('Review name')).toBeUndefined();
  expect(host.querySelector('[data-testid="contact-edit"]')?.getAttribute('aria-label')).toBe('Edit, name to review');
});

it('a named Contact’s Edit carries no name-to-review mark', async () => {
  api({
    getContact: async () =>
      contact('K', 'Ana Lopez', {
        nameKnown: true,
        identifiers: [{ kind: 'email', value: 'ana@example.test', source: 'gmail' }],
      }),
    contactNameSuggestions: async () => [{ id: 'a' }],
  });
  await act(async () => root.render(route('/contact/K')));
  await settle();
  expect(host.querySelector('[data-testid="contact-edit"]')?.hasAttribute('aria-label')).toBe(false);
  expect(host.querySelector('.contact-header__edit-mark')).toBeNull();
});

it('a late suggestion count for a Contact the user left is ignored', async () => {
  let resolveU!: (rows: unknown[]) => void;
  api({
    getContact: async (id: string) =>
      contact(id, `${id}@example.test`, {
        nameKnown: false,
        identifiers: [{ kind: 'email', value: `${id}@example.test`, source: 'gmail' }],
      }),
    contactNameSuggestions: (id: string) =>
      id === 'U' ? new Promise<unknown[]>((resolve) => (resolveU = resolve)) : Promise.resolve([]),
  });
  let go!: (to: string) => void;
  function Go(): null {
    const navigate = useNavigate();
    go = (to) => navigate(to);
    return null;
  }
  await act(async () => root.render(route('/contact/U', React.createElement(Go))));
  await settle();
  await act(async () => go('/contact/V'));
  await settle();
  await act(async () => resolveU([{ id: 'a' }, { id: 'b' }, { id: 'c' }]));
  await settle();
  expect(host.querySelector('[data-testid="people-detail-page"]')?.getAttribute('data-contact-id')).toBe('V');
  expect(host.querySelector('[data-testid="contact-meta"]')?.textContent).toBe('No name yet');
});
it('keeps the Contact readable when identity details are unavailable', async () => {
  api({
    getContactComposition: async () => {
      throw new Error('reader unavailable');
    },
  });
  await act(async () => root.render(route('/contact/A')));
  await settle();
  expect(host.textContent).toContain('Contact A');
  expect(host.querySelector('[data-testid="contact-composition-error"]')?.textContent).toContain(
    'Identity details unavailable',
  );
  expect(host.querySelector('[data-testid="contact-identities"]')).toBeNull();
});

it('names the Unknown contact source of an inherited level', async () => {
  api({
    getContact: async () => contact('stranger', 'Stranger', { level: 'quiet', levelSource: { kind: 'unknown' } }),
  });
  await act(async () => root.render(route('/contact/stranger')));
  await settle();
  expect(host.querySelector('[data-testid="contact-level"]')?.textContent).toBe('Level: never, from Unknown contact.');
});

it('refreshes a newly named Slack identity without changing its row or split target', async () => {
  const value = 'slack:t1:u1';
  let changed: (change: { accountId: string; sequence: number }) => void = () => undefined;
  let suppliedName: string | null = null;
  const currentComposition = (): ContactComposition => ({
    ...composition('A'),
    identities: [
      {
        kind: 'email',
        value: 'ana@example.test',
        label: 'Ana',
        displayName: 'Ana',
        entityKind: 'person',
        entityReason: 'person',
        attachedRule: 'root',
        attachedTo: null,
        sources: ['gmail'],
        records: 1,
        placedByUser: false,
        origin: 'matched',
        shared: null,
        seenIn: [{ source: 'gmail', accountId: 'mail', account: 'Mail', records: 1, cardRecordId: null }],
      },
      {
        kind: 'handle',
        value,
        label: suppliedName ?? value,
        displayName: suppliedName,
        entityKind: 'person',
        entityReason: 'person',
        attachedRule: 'user-merge',
        attachedTo: null,
        sources: ['slack'],
        records: 1,
        placedByUser: false,
        origin: 'matched',
        shared: null,
        seenIn: [{ source: 'slack', accountId: 'slack-account', account: 'Acme', records: 1, cardRecordId: null }],
      },
    ],
  });
  const getContactComposition = vi.fn(async () => currentComposition());
  const splitContactIdentity = vi.fn(async () => currentComposition());
  api({
    getContactComposition,
    splitContactIdentity,
    onSourceDataChanged: (callback: typeof changed) => {
      changed = callback;
      return () => undefined;
    },
  });
  await act(async () => root.render(route('/contact/A')));
  await settle();
  const identity = host.querySelector<HTMLElement>(`[data-testid="identity-handle-${value}"]`)!;
  expect(identity.querySelector('.contact-identities__slack-primary')?.textContent).toBe(`Slack ID: ${value}`);
  expect(identity.querySelector('.contact-identities__slack-secondary')?.textContent).toBe('Name not supplied');

  suppliedName = 'Ana Costa';
  await act(async () => changed({ accountId: 'slack-account', sequence: 1 }));
  await settle();
  expect(getContactComposition).toHaveBeenCalledTimes(2);
  expect(host.querySelector(`[data-testid="identity-handle-${value}"]`)).toBe(identity);
  expect(identity.querySelector('.contact-identities__slack-primary')?.textContent).toBe('Ana Costa');
  expect(identity.querySelector('.contact-identities__slack-secondary')?.textContent).toBe(`Slack ID: ${value}`);
  // Its corrections menu still splits the exact original identity.
  act(() => {
    host
      .querySelector(`[data-testid="identity-actions-handle-${value}"]`)!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLElement>(`[data-testid="split-handle-${value}"]`)!.click());
  expect(splitContactIdentity).toHaveBeenCalledWith('A', { kind: 'handle', value });
});

it('drops an old contact page after navigation to another contact', async () => {
  let releaseOld: ((page: ContactInteractionPage) => void) | undefined;
  api({
    listContactInteractions: (id: string, opts: { cursor?: string }) =>
      id === 'A' && opts.cursor
        ? new Promise<ContactInteractionPage>((resolve) => {
            releaseOld = resolve;
          })
        : Promise.resolve(page([row(`first-${id}`, { title: `First ${id}` })], id === 'A' ? 'next-a' : null)),
  });
  await act(async () =>
    root.render(route('/contact/A', React.createElement(Link, { to: '/contact/B' }, 'Switch contact'))),
  );
  await settle();
  expect(host.textContent).toContain('First A');
  act(() => button('Load older')!.click());
  expect(releaseOld).toBeDefined();
  await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/contact/B"]')!.click());
  await settle();
  expect(host.textContent).toContain('First B');
  await act(async () => releaseOld!(page([row('stale', { title: 'Stale A second' })])));
  expect(host.textContent).toContain('First B');
  expect(host.textContent).not.toContain('Stale A second');
});

it('refreshes the conversation in place after a source commit without navigating', async () => {
  let changed: (change: { accountId: string; sequence: number }) => void = () => undefined,
    version = 0;
  const list = vi.fn(async () => page([row('row', { title: version ? 'Edited' : 'Original' })]));
  const backgroundList = vi.fn(async () => page([row('row', { title: version ? 'Edited' : 'Original' })]));
  api({
    listContactInteractions: list,
    backgroundReads: {
      listContactInteractions: backgroundList,
      getContact: async (id: string) => contact(id, `Contact ${id}`, { contentCount: 1 }),
      getContactComposition: async () => null,
      getContactSourceCounts: async () => ({}),
    },
    onSourceDataChanged: (callback: typeof changed) => {
      changed = callback;
      return () => undefined;
    },
  });
  await act(async () => root.render(route('/contact/A')));
  await settle();
  expect(host.textContent).toContain('Original');
  expect(list).toHaveBeenCalledTimes(1);
  version = 1;
  await act(async () => changed({ accountId: 'acct', sequence: 1 }));
  await settle();
  expect(host.textContent).toContain('Edited');
  expect(backgroundList).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Contact A');
});

// add-emoji-reactions-and-picker group 7: a Contact row shows its reaction requests, so a change of a shown record's
// requests reads the history again in place; a change of a record the page does not show reads nothing.
it('reads the history again in place when a shown record changes its reaction requests', async () => {
  resetMessageReactionsForTests();
  let reacted: (change: { recordId: string }) => void = () => undefined;
  let state: 'pending' | null = null;
  const shown = () =>
    page([
      row('whatsapp:shown', {
        source: 'whatsapp',
        title: 'Shown',
        ...(state ? { reactionRequests: [{ requestId: 'q', state, emoji: '❤️', action: 'add' as const }] } : {}),
      }),
    ]);
  const list = vi.fn(async () => shown());
  const backgroundList = vi.fn(async () => shown());
  const getContact = vi.fn(async (id: string) => contact(id, `Contact ${id}`, { contentCount: 1 }));
  api({
    getContact,
    listContactInteractions: list,
    backgroundReads: { listContactInteractions: backgroundList, getContact, getContactComposition: async () => null },
    onMessageReactionsChanged: (callback: typeof reacted) => {
      reacted = callback;
      return () => undefined;
    },
  });
  await act(async () => root.render(route('/contact/A')));
  await settle();
  expect(host.textContent).toContain('Shown');
  const contactReads = getContact.mock.calls.length;
  await act(async () => reacted({ recordId: 'whatsapp:not-shown' }));
  await settle();
  expect(backgroundList).not.toHaveBeenCalled();
  state = 'pending';
  await act(async () => reacted({ recordId: 'whatsapp:shown' }));
  await settle();
  expect(backgroundList).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(1);
  expect(getContact).toHaveBeenCalledTimes(contactReads);
  expect(host.querySelector('.message-reaction-note')?.textContent).toContain('Waiting for WhatsApp to confirm.');
  resetMessageReactionsForTests();
});

it('keeps the loaded contact and shows an inline notice when a background refresh fails', async () => {
  let changed: (change: { accountId: string; sequence: number }) => void = () => undefined;
  const getContact = vi
    .fn<() => Promise<ContactDetail>>()
    .mockResolvedValueOnce(contact('A', 'Contact A', { contentCount: 1 }))
    .mockRejectedValueOnce(new Error('database busy'));
  api({
    getContact,
    listContactInteractions: async () => page([row('row', { title: 'Original' })]),
    onSourceDataChanged: (callback: typeof changed) => {
      changed = callback;
      return () => undefined;
    },
  });
  await act(async () => root.render(route('/contact/A')));
  await settle();
  await act(async () => changed({ accountId: 'acct', sequence: 1 }));
  await settle();
  expect(host.textContent).toContain('Contact A');
  expect(host.textContent).toContain('Original');
  expect(host.textContent).not.toContain('database busy');
  expect(host.querySelector('[data-testid="contact-refresh-failed"]')).not.toBeNull();
});

it('names relationship and organization on one meta line, with no kind, identifier or item count', async () => {
  api({
    getContact: async () =>
      contact('person', 'Ana Lopez', {
        contentCount: 3,
        relationship: 'Partner',
        organization: 'Morgan Studio',
        identifiers: [
          { kind: 'email', value: 'ana@example.com', source: null },
          { kind: 'phone', value: '+14155550100', source: null },
        ],
      }),
  });
  await act(async () => root.render(route('/contact/person')));
  await settle();
  expect(host.querySelector('[data-testid="contact-relationship"]')?.textContent).toBe('Partner');
  expect(host.querySelector('[data-testid="contact-meta"]')?.textContent).toBe('Partner · Morgan Studio');
  // Every identifier stays readable under the pane's Identities, not as a header list.
  expect(host.querySelector('.contact-header__idents')).toBeNull();
});

it('keeps the Contact details pane to Profile, Groups, Needs your attention and Identities, with no Your Brief or Message button', async () => {
  const send = vi.fn();
  const detail = contact('person', 'alex@example.com', {
    nameKnown: false,
    contentCount: 2,
    identifiers: [{ kind: 'email', value: 'alex@example.com', source: null }],
  });
  api({ getContact: async () => detail, getContactComposition: async () => composition('person'), askSend: send });
  await act(async () => root.render(route('/contact/person')));
  await settle();
  // An identifier is never a monogram (docs/DESIGN.md "Avatars and Monograms"): the glyph, not "A".
  expect(host.querySelector('.avatar--monogram')?.classList.contains('avatar--glyph')).toBe(true);
  // The meta line says No name yet; no second line repeats it (align-contact-page-with-mocks).
  expect(host.querySelector('[data-testid="contact-no-name"]')).toBeNull();
  expect(host.querySelector('[data-testid="contact-meta"]')?.textContent).toMatch(/^No name yet/);
  const rail = host.querySelector('[data-testid="contact-details"]')!;
  // add-contact-ask-and-reply D149: one Contact details pane, its sections in the spec's order.
  expect(rail.querySelector('h2')?.textContent).toBe('Contact details');
  expect(Array.from(rail.querySelectorAll('.brief-contact__pane-title')).map((h) => h.textContent)).toEqual([
    'Profile',
    'Groups',
    'Needs your attention',
    'Identities',
  ]);
  // Unbuilt features are absent (polish-manuscript-red-screens): no summary line and no old message-box placeholder
  // (the reply box is ContactReplyBox, add-contact-ask-and-reply D148).
  for (const gone of [
    'Not in Brief yet',
    'Your Brief',
    'Interactions',
    'On you vs on them',
    'Topics between you',
    'Contact controls',
    "Only what's open",
    'Topic · All',
  ])
    expect(host.textContent).not.toContain(gone);
  expect(host.querySelector('.contact-header__message')).toBeNull();
  expect(host.querySelector('.contact-header')?.textContent).not.toContain('Message');
  expect(host.textContent).not.toMatch(/Chief|New York|2 days to reply|Next meeting:/);
  expect(host.querySelector('.brief-draft')).toBeNull();
  expect(host.querySelector('form[aria-label^="Message "]')).toBeNull();
  expect(host.querySelector('[aria-label="Send"]')).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it('replaces a merged-away Contact route with the surviving id and loads only its history', async () => {
  const list = vi.fn(async (id: string) => page([row(`record:${id}`, { title: `History ${id}` })]));
  api({
    getContact: vi.fn(async (id: string) => (id === 'old' ? contact('survivor', 'Survivor') : contact(id, 'Survivor'))),
    listContactInteractions: list,
  });
  await act(async () =>
    root.render(
      route(
        { pathname: '/contact/old', state: { peopleReturn: { listKey: 'list', filter: 'services' } } },
        React.createElement(Path),
      ),
    ),
  );
  await settle();
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/survivor');
  // No header back link (align-contact-page-with-mocks): the redirect keeps the People filter in the visit's state.
  expect(keptPeopleFilter()).toBe('services');
  expect(host.textContent).toContain('History survivor');
  expect(list.mock.calls.map(([id]) => id)).toEqual(['survivor']);
});

it('a deleted created Contact shows not found and opens no other Contact', async () => {
  // WS-04 1.5: the user opens a created Contact from People, deletes it, and follows Back to its page.
  let deleted = false;
  const getContact = vi.fn(async (id: string) => (deleted ? null : contact(id, 'UAT Delete Me')));
  const list = vi.fn(async () => page([]));
  api({ getContact, listContactInteractions: list });
  let history: ReturnType<typeof useNavigationHistory> | null = null;
  function Controls(): null {
    history = useNavigationHistory();
    return null;
  }
  const paths: string[] = [];
  function Paths(): JSX.Element {
    const location = useLocation();
    paths.push(location.pathname);
    return React.createElement('output', { 'data-testid': 'path' }, location.pathname);
  }
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/contacts'] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(Controls),
          React.createElement(Paths),
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/contacts', element: React.createElement('h1', null, 'People') }),
            React.createElement(Route, { path: '/contact/:id', element: React.createElement(ContactPage) }),
          ),
        ),
      ),
    ),
  );
  await act(async () => history!.navigate('/contact/created', { intent: 'drilldown' }));
  await settle();
  expect(host.querySelector('.contact-header__name')?.textContent).toBe('UAT Delete Me');
  // Delete leaves for People; the Contact and its ID are gone.
  deleted = true;
  await act(async () => history!.navigate('/contacts', { intent: 'drilldown' }));
  await settle();
  await act(async () => history!.go(-1));
  await settle();

  const empty = host.querySelector('[data-testid="people-detail-empty"]');
  expect(empty?.textContent).toContain('This Contact no longer exists.');
  // People is offered even though Back has somewhere to go.
  expect(history!.back).not.toBeNull();
  const people = Array.from(empty?.querySelectorAll('a') ?? []).find((a) => a.textContent?.trim().endsWith('People'));
  expect(people?.getAttribute('href')).toBe('/contacts');
  // No other Contact opens: the route stays on the deleted ID and no history is read for anyone.
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/created');
  expect(paths.filter((p) => p.startsWith('/contact/') && p !== '/contact/created')).toEqual([]);
  expect(getContact.mock.calls.map(([id]) => id).every((id) => id === 'created')).toBe(true);
  expect(host.querySelector('.contact-header__name')).toBeNull();
});

it('keeps the originating People filter when a correction moves the Contact', async () => {
  const setContactKind = vi.fn(async () => ({ contactId: 'survivor', composition: composition('survivor') }));
  api({
    getContact: async (id: string) => contact(id, id),
    getContactComposition: async (id: string) => composition(id),
    setContactKind,
  });
  await act(async () =>
    root.render(
      route(
        { pathname: '/contact/old', state: { peopleReturn: { listKey: 'list', filter: 'all' } } },
        React.createElement(Path),
      ),
    ),
  );
  await settle();
  await act(async () => button('Service')!.click());
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/survivor');
  // No header back link (align-contact-page-with-mocks): the redirect keeps the People filter in the visit's state.
  expect(keptPeopleFilter()).toBe('all');
});

it('opens at the newest, loads older records above by cursor and places each record by its sender', async () => {
  const list = vi.fn(async (_id: string, opts: { cursor?: string }) =>
    opts.cursor
      ? page([row('gmail:old', { title: 'Older mail', timestamp: 1000 })])
      : page(
          [
            row('imessage:mine', {
              source: 'imessage',
              title: null,
              excerpt: 'On my way',
              timestamp: 3000,
              sender: { kind: 'self', name: null, identity: null },
            }),
            row('imessage:theirs', { source: 'imessage', title: null, excerpt: 'Dinner?', timestamp: 2000 }),
          ],
          'older',
        ),
  );
  api({
    getContact: async () => contact('person', 'Ana', { contentCount: 9 }),
    listContactInteractions: list,
    getContactSourceCounts: async () => ({ gmail: 1, imessage: 2 }),
  });
  await act(async () => root.render(route('/contact/person')));
  await settle();
  expect(list).toHaveBeenLastCalledWith('person', { limit: 50, scope: 'exchanges' });
  const order = () => Array.from(host.querySelectorAll('[data-row-id]')).map((el) => el.getAttribute('data-row-id'));
  expect(order()).toEqual(['imessage:theirs', 'imessage:mine']);
  expect(host.querySelector('[data-row-id="imessage:mine"]')?.className).toContain('--mine');
  expect(host.querySelector('[data-row-id="imessage:theirs"]')?.className).toContain('--theirs');
  expect(host.querySelector('[data-row-id="imessage:theirs"]')?.getAttribute('aria-label')).toMatch(
    /^Ana · Messages · /,
  );
  // A title-less message shows its text once.
  expect(host.querySelector('[data-row-id="imessage:theirs"]')?.textContent?.match(/Dinner\?/g)).toHaveLength(1);
  expect(host.textContent).toContain('Showing the newest 2 of 3');
  await act(async () => button('Load older')!.click());
  await settle();
  expect(list).toHaveBeenLastCalledWith('person', { limit: 50, scope: 'exchanges', cursor: 'older' });
  expect(order()).toEqual(['gmail:old', 'imessage:theirs', 'imessage:mine']);
  expect(host.textContent).toContain('Start of the history');
  expect(host.querySelector('a[href="/content/gmail%3Aold"]')).not.toBeNull();
});

it('narrows the conversation to one source from its scope tabs', async () => {
  const list = vi.fn(async () => page([row('gmail:1')]));
  api({
    getContact: async () => contact('person', 'Ana', { contentCount: 5 }),
    listContactInteractions: list,
    getContactSourceCounts: async () => ({ gmail: 3, imessage: 2 }),
  });
  await act(async () => root.render(route('/contact/person')));
  await settle();
  const chips = Array.from(host.querySelectorAll('[aria-label="Show sources"] [role="tab"]')).map((b) => b.textContent);
  expect(chips).toEqual(['All 5', 'Gmail 3', 'Messages 2']);
  await act(async () =>
    host.querySelectorAll<HTMLButtonElement>('[aria-label="Show sources"] [role="tab"]')[1]!.click(),
  );
  await settle();
  expect(list).toHaveBeenLastCalledWith('person', { limit: 50, scope: 'exchanges', sources: ['gmail'] });
  expect(host.querySelectorAll('[aria-label="Show sources"] [role="tab"]')[1]?.getAttribute('aria-selected')).toBe(
    'true',
  );
});

it('keeps the Contact and correction controls visible after a failed decision', async () => {
  const setContactKind = vi.fn(async () => {
    throw new Error('Decision unavailable');
  });
  api({
    getContact: async () => contact('person', 'Person'),
    getContactComposition: async () => composition('person'),
    setContactKind,
  });
  await act(async () => root.render(route('/contact/person')));
  await settle();
  await act(async () => button('Service')!.click());
  expect(setContactKind).toHaveBeenCalledWith('person', 'service');
  expect(host.querySelector('[data-testid="contact-decision-error"]')?.textContent).toContain('Decision unavailable');
  expect(host.querySelector('h1')?.textContent).toBe('Person');
  expect(button('Service')?.disabled).toBe(false);
});

it('reloads the conversation at the newest and its counts after a decision', async () => {
  const a = { kind: 'email' as const, value: 'one@example.com' },
    b = { kind: 'email' as const, value: 'two@example.com' };
  let current: ContactComposition = {
    ...composition('person'),
    decisions: [{ a: [a], b: [b], pairs: [{ a, b }], decision: 'merge', decidedAt: 1 }],
  };
  const undoContactDecision = vi.fn(async () => {
    current = { ...current, decisions: [] };
    return current;
  });
  const list = vi.fn(async () => page([row('gmail:1')])),
    counts = vi.fn(async () => ({ gmail: 1 }));
  api({
    getContact: async () => contact('person', 'Person', { contentCount: 1 }),
    getContactComposition: async () => current,
    undoContactDecision,
    listContactInteractions: list,
    getContactSourceCounts: counts,
  });
  await act(async () => root.render(route('/contact/person')));
  await settle();
  await act(async () => button('Undo')!.click());
  await settle();
  expect(undoContactDecision).toHaveBeenCalledWith('person', { decision: 'merge', decidedAt: 1, pairs: [{ a, b }] });
  expect(button('Undo')).toBeUndefined();
  expect(list).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenLastCalledWith('person', { limit: 50, scope: 'exchanges' });
  expect(counts).toHaveBeenCalledTimes(2);
});

// Value: protects=a stale Undo is refused in words, the page stays where it is and its corrections are read again, so the user sees the decision that now stands (contact-consolidation "Undo of a superseded decision"); fails_when=the page shows the raw code, or keeps offering the Undo that was refused; why_new=Undo became versioned (complete-uat-ws04-contacts-groups 3.4); seam=page with the bridge faked
it('a refused Undo says why in words and re-reads the corrections', async () => {
  const a = { kind: 'email' as const, value: 'one@example.com' },
    b = { kind: 'email' as const, value: 'two@example.com' };
  let current: ContactComposition = {
    ...composition('person'),
    decisions: [{ a: [a], b: [b], pairs: [{ a, b }], decision: 'merge', decidedAt: 1 }],
  };
  const undoContactDecision = vi.fn(async () => {
    // Meanwhile the user split the pair on another page: the merge no longer stands.
    current = { ...current, decisions: [{ a: [a], b: [b], pairs: [{ a, b }], decision: 'split', decidedAt: 2 }] };
    throw new Error("Error invoking remote method 'brief:undoContactDecision': Error: decision-changed");
  });
  const read = vi.fn(async () => current);
  api({
    getContact: async () => contact('person', 'Person', { contentCount: 1 }),
    getContactComposition: read,
    undoContactDecision,
    listContactInteractions: async () => page([row('gmail:1')]),
    getContactSourceCounts: async () => ({ gmail: 1 }),
  });
  await act(async () => root.render(route('/contact/person')));
  await settle();
  expect(host.textContent).toContain('are the same person');
  await act(async () => button('Undo')!.click());
  await settle();
  const error = host.querySelector('[data-testid="contact-decision-error"]')?.textContent ?? '';
  expect(error).toContain('This decision changed after the list was shown. Nothing was undone; review it again.');
  expect(error).not.toContain('decision-changed');
  expect(host.querySelector('h1')?.textContent).toBe('Person');
  expect(host.textContent).toContain('are not the same person');
  expect(host.textContent).not.toContain('are the same person');
  expect(button('Undo')?.disabled).toBe(false);
});

// Value: protects=a split of an identity that moved since the page was shown is refused in words, the page stays on this Contact and shows its current identities (contact-consolidation "Split of an identity that moved"); fails_when=the page shows the raw refusal code, leaves the moved identity listed, or leaves the Contact; why_new=complete-uat-ws04-contacts-groups 3.8; seam=page with the bridge faked
it('a refused split shows a sentence, not a code, and keeps the page', async () => {
  const identity = (value: string): ContactComposition['identities'][number] => ({
    kind: 'email',
    value,
    label: value,
    displayName: null,
    entityKind: 'person',
    entityReason: 'person',
    attachedRule: 'root',
    attachedTo: null,
    sources: ['gmail'],
    records: 1,
    placedByUser: false,
    origin: 'matched',
    shared: null,
    seenIn: [{ source: 'gmail', accountId: 'mail', account: 'Mail', records: 1, cardRecordId: null }],
  });
  let current: ContactComposition = {
    ...composition('person'),
    identities: [identity('one@example.com'), identity('two@example.com'), identity('three@example.com')],
  };
  const splitContactIdentity = vi.fn(async () => {
    // Meanwhile two@ moved to another Contact (Attach on another page).
    current = { ...current, identities: [identity('one@example.com'), identity('three@example.com')] };
    throw new Error(
      "Error invoking remote method 'brief:splitContactIdentity': ContactDecisionError: identity-not-in-contact",
    );
  });
  api({
    getContact: async () => contact('person', 'Person', { contentCount: 1 }),
    getContactComposition: async () => current,
    splitContactIdentity,
    listContactInteractions: async () => page([row('gmail:1')]),
    getContactSourceCounts: async () => ({ gmail: 1 }),
  });
  await act(async () => root.render(route('/contact/person')));
  await settle();
  act(() => {
    host
      .querySelector('[data-testid="identity-actions-email-two@example.com"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLElement>('[data-testid="split-email-two@example.com"]')!.click());
  await settle();
  expect(splitContactIdentity).toHaveBeenCalledWith('person', { kind: 'email', value: 'two@example.com' });
  const error = host.querySelector('[data-testid="contact-decision-error"]')?.textContent ?? '';
  expect(error).toContain('That identity is no longer part of this Contact.');
  expect(error).not.toContain('identity-not-in-contact');
  expect(error).not.toContain('ContactDecisionError');
  expect(host.querySelector('[data-testid="people-detail-page"]')).not.toBeNull();
  expect(host.querySelector('h1')?.textContent).toBe('Person');
  // The page shows the identities the Contact holds now, not the grouping the split was asked of.
  expect(host.querySelector('[data-testid="identity-email-two@example.com"]')).toBeNull();
  expect(host.querySelector('[data-testid="identity-email-one@example.com"]')).not.toBeNull();
});

it('ignores a correction response from a Contact selected before navigation', async () => {
  let finish!: (result: ContactComposition) => void;
  const setContactKind = vi.fn(
    () =>
      new Promise<ContactComposition>((resolve) => {
        finish = resolve;
      }),
  );
  api({
    getContact: async (id: string) => contact(id, id),
    getContactComposition: async (id: string) => composition(id),
    setContactKind,
  });
  await act(async () =>
    root.render(
      route('/contact/A', React.createElement(Link, { to: '/contact/B' }, 'Switch contact'), React.createElement(Path)),
    ),
  );
  await settle();
  act(() => button('Service')!.click());
  await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/contact/B"]')!.click());
  await act(async () => finish({ ...composition('A'), kind: 'service' }));
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/B');
  expect(host.querySelector('h1')?.textContent).toBe('B');
  expect(host.querySelector('[data-testid="contact-kind"] [aria-pressed="true"]')?.textContent).toBe('Person');
});

it('returns to the same loaded conversation after Back from a record', async () => {
  const list = vi.fn(async (_id: string, opts: { cursor?: string }) =>
    opts.cursor
      ? page([row('gmail:second', { title: 'Older one', timestamp: 1 })])
      : page([row('gmail:first', { title: 'Newest one', timestamp: 2 })], 'page-2'),
  );
  api({ getContact: async () => contact('person', 'Person', { contentCount: 2 }), listContactInteractions: list });
  function Record(): JSX.Element {
    const navigate = useNavigate();
    return React.createElement('button', { onClick: () => navigate(-1) }, 'Back from record');
  }
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/contact/person'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/contact/:id', element: React.createElement(ContactPage) }),
          React.createElement(Route, { path: '/content/:id', element: React.createElement(Record) }),
        ),
      ),
    ),
  );
  await settle();
  await act(async () => button('Load older')!.click());
  await settle();
  await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/content/gmail%3Asecond"]')!.click());
  await act(async () => button('Back from record')!.click());
  await settle();
  expect(host.textContent).toContain('Older one');
  expect(host.textContent).toContain('Newest one');
  expect(list.mock.calls.slice(-2).map(([, opts]) => opts)).toEqual([
    { limit: 50, scope: 'exchanges' },
    { limit: 50, scope: 'exchanges', cursor: 'page-2' },
  ]);
  expect(document.activeElement?.getAttribute('href')).toBe('/content/gmail%3Asecond');
});

it("shows an all-day event as its date, never a time in the viewer's zone", async () => {
  // Pin the clock a week later: on 2026-10-03 itself the row read "Today", not its weekday (CLAUDE.md: inject test clocks).
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-10T12:00:00Z'));
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const key = allDayKey('2026-10-03');
  api({
    getContact: async (id: string) => contact(id, 'Ana'),
    getContactComposition: async (id: string) => composition(id),
    listContactInteractions: async () =>
      page([
        row('holiday', {
          source: 'apple-calendar',
          timestamp: key,
          allDay: true,
          title: 'Founders day',
          sender: { kind: 'none', name: null, identity: null },
          event: {
            start: null,
            end: null,
            allDay: true,
            canceled: false,
            removed: false,
            organizer: { kind: 'none', name: null, identity: null },
            selfAttends: true,
            others: 0,
          },
        }),
      ]),
  });
  await act(async () => root.render(route('/contact/ana')));
  await settle();
  const shown = host.querySelector('[data-row-id="holiday"]')!;
  expect(shown.textContent).toContain('All day');
  expect(shown.getAttribute('aria-label')).toContain(formatAllDayKey(key).replace(/ \(all day\)$/, ''));
  expect(shown.textContent).not.toContain(new Date(key).toLocaleString());
  expect(host.textContent).toContain(formatAllDayKey(key).split(',')[0]!.slice(0, 3));
});

it('shows relationship and groups in the header, a hidden Contact’s notice, Detach on an attached identity and Delete (add-contact-management)', async () => {
  const deleted = vi.fn(async () => ({ contactId: 'ana', exists: false }));
  const shown = vi.fn(async () => ({ contactId: 'ana' }));
  const detached = vi.fn(async () => ({ contactId: 'ana' }));
  // A Contact the user created: Delete contact… is its one removal (complete-uat-ws04 REV-25).
  const detail = contact('ana', 'Ana Morgan', {
    contentCount: 3,
    relationship: 'Partner',
    groups: [{ id: 'g1', name: 'Close family', rank: 0, level: 'forward' }],
    level: 'forward',
    profile: {
      name: 'Ana Morgan',
      relationship: 'Partner',
      relationshipKind: 'partner',
      created: true,
      hidden: true,
      cardName: null,
    },
    detailsRevision: 'rev-ana',
  });
  const composed = {
    ...composition('ana'),
    identities: [
      {
        kind: 'email' as const,
        value: 'ana@studio.test',
        label: 'ana@studio.test',
        displayName: null,
        entityKind: 'person' as const,
        entityReason: 'person' as const,
        attachedRule: 'user-attach' as const,
        attachedTo: null,
        sources: ['gmail'],
        records: 62,
        placedByUser: true,
        origin: 'attached' as const,
        shared: null,
        seenIn: [{ source: 'gmail', accountId: 'mail', account: 'Mail', records: 62, cardRecordId: null }],
      },
    ],
  };
  api({
    getContact: async () => detail,
    getContactComposition: async () => composed,
    deleteContact: deleted,
    setContactHidden: shown,
    detachIdentity: detached,
    listContactGroups: async () => ({
      groups: [],
      defaults: { everyone: 'usual', services: 'quiet' },
      ungrouped: { people: 0, services: 0 },
    }),
    onSourceDataChanged: () => () => {},
  });
  await act(async () => root.render(route('/contact/ana', React.createElement(Path))));
  await settle();
  expect(host.querySelector('[data-testid="contact-relationship"]')?.textContent).toBe('Partner');
  // One meta line: the relationship (align-contact-page-with-mocks); no kind, identifier or item count.
  expect(host.querySelector('[data-testid="contact-meta"]')?.textContent).toBe('Partner');
  // Groups stay in Contact details, not the header (align-contact-page-with-mocks).
  expect(host.querySelector('.contact-header [data-testid="group-pill"]')).toBeNull();
  expect(host.querySelector('[data-testid="contact-hidden"]')?.textContent).toContain('Hidden from People');
  // The header's Edit goes to the relationship field; Attach, Merge and Delete are in the pane, with no More menu.
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!.click());
  expect(host.querySelector('[data-testid="contact-rail-details"] [data-testid="group-pill"]')?.textContent).toMatch(
    /^Close family/,
  );
  expect(document.activeElement?.getAttribute('data-testid')).toBe('relationship-input');
  expect(host.querySelector('[data-testid="contact-more"]')?.getAttribute('aria-label')).toBe('More actions');
  await act(async () => button('Show in People')!.click());
  expect(shown).toHaveBeenCalledWith('ana', false);
  expect(host.textContent).toContain('Attached by you.');
  act(() => {
    host
      .querySelector('[data-testid="identity-actions-email-ana@studio.test"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLElement>('[data-testid="detach-email-ana@studio.test"]')!.click());
  await settle();
  expect(detached).toHaveBeenCalledWith('ana', { kind: 'email', value: 'ana@studio.test' });
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-delete"]')!.click());
  await settle();
  expect(document.body.textContent).toContain('You created Ana in Brief');
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="delete-contact-confirm"]')!.click());
  await settle();
  // The write carries the details the dialog previewed (complete-uat-ws04 D3).
  expect(deleted).toHaveBeenCalledWith('ana', 'rev-ana');
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contacts');
});

// complete-uat-ws04 REV-25: an imported Contact is reset or hidden, a created one deleted.
const tomDetail = (o: Partial<ContactDetail> = {}, profile: Partial<NonNullable<ContactDetail['profile']>> = {}) =>
  contact('tom', 'Tom Becker', {
    contentCount: 846,
    relationship: 'Colleague',
    groups: [{ id: 'g1', name: 'Work VIPs', rank: 0, level: 'forward' }],
    level: 'forward',
    profile: {
      name: 'Tom Becker',
      relationship: 'Colleague',
      relationshipKind: null,
      created: false,
      hidden: false,
      cardName: null,
      ...profile,
    },
    detailsRevision: 'rev-1',
    ...o,
  });
const contactsApi = (o: Record<string, unknown>) =>
  api({
    getContactComposition: async (id: string) => composition(id),
    listContactGroups: async () => ({
      groups: [],
      defaults: { everyone: 'usual', services: 'quiet' },
      ungrouped: { people: 0, services: 0 },
    }),
    onSourceDataChanged: () => () => {},
    ...o,
  });
const paneMerge = () =>
  Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="contact-rail-details"] button')).find(
    (b) => b.textContent?.trim() === 'Merge with…',
  );
const byTestId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

// Reset details… and Hide from People read as the pane's blue text actions, underlined on hover.
it('the details footer offers Reset details and Hide from People as text actions', async () => {
  contactsApi({ getContact: async () => tomDetail() });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  const footer = host.querySelector('[data-testid="contact-details-footer"]')!;
  const actions = Array.from(footer.querySelectorAll('button'));
  expect(actions.map((b) => b.textContent?.trim())).toEqual(['Reset details…', 'Hide from People']);
  expect(actions.every((b) => b.classList.contains('brief-contact__footer-action'))).toBe(true);
});

it('imported Contact offers Reset details and Hide, not Delete', async () => {
  contactsApi({ getContact: async () => tomDetail() });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  expect(byTestId('contact-reset')?.textContent?.trim()).toBe('Reset details…');
  expect(byTestId('contact-hide')?.textContent?.trim()).toBe('Hide from People');
  expect(byTestId('contact-delete')).toBeNull();
  expect(paneMerge()).toBeDefined();
});

it('created Contact offers Delete only', async () => {
  contactsApi({ getContact: async () => tomDetail({}, { created: true }) });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  expect(byTestId('contact-delete')?.textContent?.trim()).toBe('Delete contact…');
  expect(byTestId('contact-reset')).toBeNull();
  expect(byTestId('contact-hide')).toBeNull();
  expect(paneMerge()).toBeDefined();
});

const typeInto = (el: HTMLInputElement, value: string): void => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

// contact-conversation spec "Edit the relationship" (add-contact-ask-and-reply D149): the pane's fields save on Enter.
it('Edit puts the cursor in Relationship; Enter saves it and the meta line leads with it', async () => {
  let relationship = 'Colleague';
  const updateContactProfile = vi.fn(async (_id: string, patch: { relationship?: string | null }) => {
    relationship = patch.relationship ?? '';
    return { contactId: 'tom' };
  });
  contactsApi({ getContact: async () => tomDetail({ relationship }, { relationship }), updateContactProfile });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  await act(async () => byTestId('contact-edit')!.click());
  const field = document.activeElement as HTMLInputElement;
  expect(field.getAttribute('data-testid')).toBe('relationship-input');
  await act(async () => typeInto(field, 'Manager'));
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle();
  expect(updateContactProfile).toHaveBeenCalledWith('tom', { relationship: 'Manager' });
  expect(host.querySelector<HTMLInputElement>('[data-testid="relationship-input"]')!.value).toBe('Manager');
  expect(host.querySelector('[data-testid="contact-meta"]')?.textContent).toMatch(/^Manager( · |$)/);
  // Clear sits beside the Relationship label, as in the mock (align-contact-page-with-mocks #18).
  const clear = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Clear')!;
  expect(clear.closest('.brief-cm-field__label-row')?.querySelector('label')?.textContent).toBe('Relationship');
});

// contact-conversation spec "Failed save".
it('a failed relationship save keeps the typed value, says why and leaves the meta line as it was', async () => {
  const updateContactProfile = vi.fn(async () => {
    throw new Error('relationship-too-long');
  });
  contactsApi({ getContact: async () => tomDetail(), updateContactProfile });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  const field = host.querySelector<HTMLInputElement>('[data-testid="relationship-input"]')!;
  await act(async () => typeInto(field, 'Manager'));
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle();
  expect(host.querySelector('[data-testid="contact-details-error"]')?.textContent).toContain('relationship-too-long');
  expect(field.value).toBe('Manager');
  expect(host.querySelector('[data-testid="contact-meta"]')?.textContent).toMatch(/^Colleague( · |$)/);
});

it('Hide calls setContactHidden and shows the hidden notice', async () => {
  let hidden = false;
  const setContactHidden = vi.fn(async (_id: string, next: boolean) => {
    hidden = next;
    return { contactId: 'tom' };
  });
  contactsApi({ getContact: async () => tomDetail({}, { hidden }), setContactHidden });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  expect(host.querySelector('[data-testid="contact-hidden"]')).toBeNull();
  // Immediate, with no confirmation.
  await act(async () => byTestId('contact-hide')!.click());
  await settle();
  expect(setContactHidden).toHaveBeenCalledWith('tom', true);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(host.querySelector('[data-testid="contact-hidden"]')?.textContent).toContain('Hidden from People');
  expect(button('Show in People')).toBeDefined();
  expect(byTestId('contact-hide')).toBeNull();
  // Every detail stays.
  expect(host.querySelector('[data-testid="contact-relationship"]')?.textContent).toBe('Colleague');
});

it('Hide from People in the pane hides at once', async () => {
  let hidden = false;
  const setContactHidden = vi.fn(async (_id: string, next: boolean) => {
    hidden = next;
    return { contactId: 'tom' };
  });
  contactsApi({ getContact: async () => tomDetail({}, { hidden }), setContactHidden });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  await act(async () => byTestId('contact-hide')!.click());
  await settle();
  expect(setContactHidden).toHaveBeenCalledWith('tom', true);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(host.querySelector('[data-testid="contact-hidden"]')?.textContent).toContain('Hidden from People');
});

it('a failed Hide or Show in People shows why and keeps the page', async () => {
  const hideFails = vi.fn(async () => {
    throw new Error("Error invoking remote method 'brief:setContactHidden': ContactProfileError: contact-not-found");
  });
  contactsApi({ getContact: async () => tomDetail(), setContactHidden: hideFails });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  await act(async () => byTestId('contact-hide')!.click());
  await settle();
  expect(hideFails).toHaveBeenCalledWith('tom', true);
  // A known refusal reads as the map's sentence.
  expect(host.querySelector('[data-testid="contact-decision-error"]')?.textContent).toContain(
    contactRefusalMessage('contact-not-found')!,
  );
  expect(host.querySelector('[data-testid="contact-hidden"]')).toBeNull();

  const showFails = vi.fn(async () => {
    throw new Error("Error invoking remote method 'brief:setContactHidden': SqliteError: busy");
  });
  contactsApi({ getContact: async () => tomDetail({}, { hidden: true }), setContactHidden: showFails });
  act(() => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  await act(async () => button('Show in People')!.click());
  await settle();
  expect(showFails).toHaveBeenCalledWith('tom', false);
  // Any other failure keeps its message.
  expect(host.querySelector('[data-testid="contact-decision-error"]')?.textContent).toContain('SqliteError: busy');
  expect(host.querySelector('[data-testid="contact-hidden"]')).not.toBeNull();
});

it('a stale delete shows Review again and sends the revision it then shows', async () => {
  let revision = 'rev-1';
  const getContact = vi.fn(async () => tomDetail({ detailsRevision: revision }, { created: true }));
  const deleteContact = vi
    .fn()
    .mockRejectedValueOnce(
      new Error("Error invoking remote method 'brief:deleteContact': ContactProfileError: details-changed"),
    )
    .mockResolvedValue({ contactId: 'tom', exists: false });
  contactsApi({ getContact, deleteContact });
  await act(async () => root.render(route('/contact/tom', React.createElement(Path))));
  await settle();
  await act(async () => byTestId('contact-delete')!.click());
  await settle();
  revision = 'rev-2';
  await act(async () => byTestId('delete-contact-confirm')!.click());
  await settle();
  expect(deleteContact).toHaveBeenCalledWith('tom', 'rev-1');
  expect(byTestId('delete-contact-refusal')?.textContent).toBe(contactRefusalMessage('details-changed'));
  expect(byTestId('delete-contact-confirm')).toBeNull();
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/tom');
  const reads = getContact.mock.calls.length;
  await act(async () => byTestId('delete-contact-review')!.click());
  await settle();
  expect(getContact.mock.calls.length).toBeGreaterThan(reads);
  expect(byTestId('delete-contact-refusal')).toBeNull();
  await act(async () => byTestId('delete-contact-confirm')!.click());
  await settle();
  expect(deleteContact).toHaveBeenLastCalledWith('tom', 'rev-2');
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contacts');
});

it('a not-created refusal closes the Delete dialog once the Contact reads as one Brief built', async () => {
  let created = true;
  const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
  const getContact = vi.fn(async () => tomDetail({ detailsRevision: created ? 'rev-1' : 'rev-2' }, { created }));
  const deleteContact = vi.fn(async () => {
    created = false;
    throw new Error("Error invoking remote method 'brief:deleteContact': ContactProfileError: not-created");
  });
  contactsApi({
    getContact,
    deleteContact,
    onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
  });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  await act(async () => byTestId('contact-delete')!.click());
  await settle();
  await act(async () => byTestId('delete-contact-confirm')!.click());
  await settle();
  expect(byTestId('delete-contact-refusal')?.textContent).toBe(contactRefusalMessage('not-created'));
  await act(async () => byTestId('delete-contact-review')!.click());
  await settle();
  // The Contact now offers Reset and Hide; no dialog is left open, and Reset opens only when chosen.
  expect(byTestId('delete-contact-dialog')).toBeNull();
  expect(byTestId('reset-contact-dialog')).toBeNull();
  expect(byTestId('contact-delete')).toBeNull();
  expect(byTestId('contact-reset')).not.toBeNull();
  // A later re-read that finds a created Contact again does not reopen the abandoned Delete dialog.
  created = true;
  await act(async () => {
    for (const notify of [...subscribers]) notify({ accountId: 'contacts', sequence: 1 });
  });
  await settle();
  expect(byTestId('contact-delete')).not.toBeNull();
  expect(byTestId('delete-contact-dialog')).toBeNull();
});

it('a stale reset shows Review again and keeps the page', async () => {
  let revision = 'rev-1';
  const getContact = vi.fn(async () => tomDetail({ detailsRevision: revision }));
  const resetContactDetails = vi
    .fn()
    .mockRejectedValueOnce(
      new Error("Error invoking remote method 'brief:resetContactDetails': ContactProfileError: details-changed"),
    )
    .mockResolvedValue({ contactId: 'tom', exists: true });
  contactsApi({ getContact, resetContactDetails });
  await act(async () => root.render(route('/contact/tom', React.createElement(Path))));
  await settle();
  await act(async () => byTestId('contact-reset')!.click());
  await settle();
  const dialog = () => document.querySelector('[data-testid="reset-contact-dialog"]');
  expect(dialog()?.textContent).toContain('Tom Becker');
  expect(dialog()?.textContent).toContain('Groups: Work VIPs');
  // The Contact changed after the preview: main refuses, nothing changes.
  revision = 'rev-2';
  await act(async () => byTestId('reset-contact-confirm')!.click());
  await settle();
  expect(resetContactDetails).toHaveBeenCalledWith('tom', 'rev-1');
  expect(dialog()?.textContent).toContain(contactRefusalMessage('details-changed')!);
  const review = Array.from(dialog()!.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Review again');
  expect(review).toBeDefined();
  expect(byTestId('reset-contact-confirm')).toBeNull();
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/tom');
  expect(host.querySelector('.contact-header__name')?.textContent).toBe('Tom Becker');
  // Review again re-reads the Contact; the next Reset carries the new revision.
  const reads = getContact.mock.calls.length;
  await act(async () => review!.click());
  await settle();
  expect(getContact.mock.calls.length).toBeGreaterThan(reads);
  expect(dialog()?.textContent).not.toContain(contactRefusalMessage('details-changed')!);
  await act(async () => byTestId('reset-contact-confirm')!.click());
  await settle();
  expect(resetContactDetails).toHaveBeenLastCalledWith('tom', 'rev-2');
  expect(dialog()).toBeNull();
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/tom');
});

// Value: protects=Reset's preview names exactly what Reset gives back and keeps (BUG-008, uat-20261022-11); fails_when=a line
// Brief's rules share between two cards is counted as one the user attached, or a favorite is left out of Stays;
// why_new=run 11 saw "2 identities" removed where Reset removed one, and no Favorite under Stays; seam=the page with a fake brief()
it('the Reset preview counts only identities the user placed and keeps the favorite', async () => {
  const identity = (value: string, origin: 'shared' | 'attached', placedByUser: boolean) => ({
    kind: 'email' as const,
    value,
    label: value,
    displayName: null,
    entityKind: 'person' as const,
    entityReason: 'person' as const,
    attachedRule: origin === 'shared' ? ('shared' as const) : ('user-attach' as const),
    attachedTo: null,
    sources: ['gmail'],
    records: 1,
    origin,
    placedByUser,
    shared: origin === 'shared' ? { label: null, holders: [{ id: 'sam', name: 'Sam Park' }] } : null,
    seenIn: [],
  });
  contactsApi({
    getContact: async () => tomDetail({ favorite: true }),
    getContactComposition: async () => ({
      ...composition('tom'),
      identities: [identity('family@park.test', 'shared', false), identity('tom@extra.test', 'attached', true)],
    }),
  });
  await act(async () => root.render(route('/contact/tom', React.createElement(Path))));
  await settle();
  await act(async () => byTestId('contact-reset')!.click());
  await settle();
  const text = document.querySelector('[data-testid="reset-contact-dialog"]')?.textContent ?? '';
  expect(text).toContain('1 identity you attached or shared');
  expect(text).not.toContain('2 identities');
  expect(text).toContain('Favorite');
});

// Value: protects=a decision answers at once and the page shows it as saved and pending, with the corrections held, until the regrouping's Contacts change, then shows the regrouped Contact (contact-consolidation delta); fails_when=the page treats the pending answer as a composition, clears the mark before the change, or does not re-read after it; why_new=decisions became asynchronous (refactoring-roadmap-2026-10 D8); seam=the page with a fake brief()
it('shows a saved decision as pending until the Contacts change, then the regrouped Contact', async () => {
  const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
  let kind: 'person' | 'service' = 'person';
  const setContactKind = vi.fn(async () => ({ pending: true as const }));
  const getContactComposition = vi.fn(async (id: string) => ({ ...composition(id), kind }));
  const list = vi.fn(async () => page([row('gmail:1')]));
  api({
    getContact: async (id: string) => contact(id, 'Person'),
    getContactComposition,
    listContactInteractions: list,
    setContactKind,
    onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
  });
  await act(async () => root.render(route('/contact/person')));
  await settle();
  expect(host.querySelector('[data-testid="contact-decision-pending"]')).toBeNull();
  await act(async () => button('Service')!.click());
  await settle();
  expect(setContactKind).toHaveBeenCalledWith('person', 'service');
  expect(host.querySelector('[data-testid="contact-decision-pending"]')?.textContent).toContain('Saved. Regrouping');
  expect(host.querySelector('[data-testid="contact-decision-error"]')).toBeNull();
  // The corrections wait for the regrouping, so no second decision is made on the old grouping.
  expect(button('Service')?.disabled).toBe(true);
  expect(getContactComposition).toHaveBeenCalledTimes(1);

  kind = 'service';
  await act(async () => {
    for (const notify of [...subscribers]) notify({ accountId: 'contacts', sequence: 1 });
  });
  await settle();
  expect(host.querySelector('[data-testid="contact-decision-pending"]')).toBeNull();
  expect(getContactComposition).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-testid="contact-kind"] [aria-pressed="true"]')?.textContent).toBe('Service');
  expect(list).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenLastCalledWith('person', { limit: 50, scope: 'exchanges' });
});

// Value: protects=the other Contact of a pending merge (or this page after a remount) holds its corrections and every detail control until the regrouping, so no second decision acts on the old grouping and no edit is lost to the fold (the Red Team's split-while-merge-pending case); fails_when=the hold follows only this page's own request; why_new=the hold now reads the app-wide pending store (refactoring-roadmap-2026-10 D8); seam=none
it("holds a Contact's corrections while a decision elsewhere left it pending, until the Contacts change", async () => {
  const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
  api({
    getContact: async (id: string) => contact(id, 'Paulo'),
    getContactComposition: async (id: string) => composition(id),
    onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
  });
  await act(async () => root.render(route('/contact/paulo')));
  await settle();
  expect(button('Service')?.disabled).toBe(false);
  // A merge made on Pedro's page marked both Contacts pending.
  await act(async () => markContactDecisionPending(['pedro', 'paulo']));
  expect(host.querySelector('[data-testid="contact-decision-pending"]')).not.toBeNull();
  expect(button('Service')?.disabled).toBe(true);
  // Every control that writes this Contact's details waits too: an edit here would be lost to the merge's fold.
  const held = () => ({
    edit: host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!.disabled,
    reset: host.querySelector<HTMLButtonElement>('[data-testid="contact-reset"]')!.disabled,
    hide: host.querySelector<HTMLButtonElement>('[data-testid="contact-hide"]')!.disabled,
    details: host.querySelector<HTMLFieldSetElement>('[data-testid="contact-details-hold"]')!.disabled,
    attach: host.querySelector<HTMLButtonElement>('[data-testid="contact-attach"]')!.disabled,
    favorite: host.querySelector<HTMLFieldSetElement>('[data-testid="contact-favorite-hold"]')!.disabled,
    // Menus that open on pointerdown (the rail's Add to group) get no pointer events while held.
    pointer: host.querySelector<HTMLFieldSetElement>('[data-testid="contact-details-hold"]')!.style.pointerEvents,
  });
  expect(held()).toEqual({
    edit: true,
    reset: true,
    hide: true,
    details: true,
    attach: true,
    favorite: true,
    pointer: 'none',
  });
  await act(async () => {
    for (const notify of [...subscribers]) notify({ accountId: 'contacts', sequence: 1 });
  });
  await settle();
  expect(host.querySelector('[data-testid="contact-decision-pending"]')).toBeNull();
  expect(button('Service')?.disabled).toBe(false);
  expect(held()).toEqual({
    edit: false,
    reset: false,
    hide: false,
    details: false,
    attach: false,
    favorite: false,
    pointer: '',
  });
});

// Value: protects=Reset details… waits for a pending decision like the other corrections, even when the Reset dialog was already open when the hold began, so it does not act on the old grouping; fails_when=only the pane's buttons follow the hold, leaving the dialog's Reset details live; why_new=WS-04 final review M7 (controller ruling e), test first; seam=the page with a fake brief()
it('an open Reset dialog holds Reset details while a decision is pending', async () => {
  const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
  const resetContactDetails = vi.fn(async () => ({ contactId: 'tom', exists: true }));
  const setContactHidden = vi.fn(async () => ({ contactId: 'tom' }));
  contactsApi({
    getContact: async () => tomDetail(),
    resetContactDetails,
    setContactHidden,
    onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
  });
  await act(async () => root.render(route('/contact/tom')));
  await settle();
  const regrouped = async (): Promise<void> => {
    await act(async () => {
      for (const notify of [...subscribers]) notify({ accountId: 'contacts', sequence: 1 });
    });
    await settle();
  };

  // The Reset dialog is open when the hold begins: its Reset details waits too.
  await act(async () => byTestId('contact-reset')!.click());
  await settle();
  expect(byTestId('reset-contact-confirm')!.disabled).toBe(false);
  await act(async () => markContactDecisionPending(['tom']));
  await settle();
  expect(byTestId('reset-contact-confirm')!.disabled).toBe(true);
  await regrouped();
  expect(byTestId('reset-contact-confirm')!.disabled).toBe(false);
  expect(resetContactDetails).not.toHaveBeenCalled();
});

// Value: protects=a merge made on the Contact page marks BOTH Contacts pending (so the other one's page holds its corrections too) and, once the regrouping's Contacts change arrives, follows the Contact to the surviving id with the People filter kept; fails_when=onMerge stops passing the other Contact to the pending store, or the page no longer re-reads the Contact after the regrouping and stays on the merged-away id; why_new=the merge answer became { pending: true } (refactoring-roadmap-2026-10 D8) and the older merge-moves test still mocks the retired { contactId, composition } answer; seam=the page with a fake brief()
it('a merge marks both Contacts pending and, after the regrouping, follows the surviving Contact', async () => {
  const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
  let merged = false;
  const mergeContacts = vi.fn(async () => ({ pending: true as const }));
  const previewContactMerge = vi.fn(async () => ({
    left: { id: 'pedro', displayName: 'pedro', identityCount: 1, itemCount: 1 },
    right: { id: 'paulo', displayName: 'Paulo', identityCount: 1, itemCount: 1 },
    survivorId: 'paulo',
    digest: 'preview-digest',
  }));
  api({
    // After the regrouping, the merged-away id redirects to the survivor.
    getContact: async (id: string) => (merged && id === 'pedro' ? contact('paulo', 'Paulo') : contact(id, id)),
    getContactComposition: async (id: string) => composition(id),
    listContactsPage: async () => ({
      items: [{ id: 'paulo', displayName: 'Paulo', avatarUri: null, lastInteractionAt: null, contentCount: 0 }],
      nextCursor: null,
      total: 1,
      counts: { all: 1, people: 1, services: 0 },
    }),
    mergeContacts,
    previewContactMerge,
    onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
  });
  let pendingIds: string[] = [];
  function PendingProbe(): null {
    pendingIds = [...usePendingContactDecisions()].sort();
    return null;
  }
  await act(async () =>
    root.render(
      route(
        { pathname: '/contact/pedro', state: { peopleReturn: { listKey: 'list', filter: 'all' } } },
        React.createElement(Path),
        React.createElement(PendingProbe),
      ),
    ),
  );
  await settle();
  expect(pendingIds).toEqual([]);
  await act(async () => button('Merge with…')!.click());
  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Paulo');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
  await act(async () => button('Paulo')!.click());
  await settle();
  // Choosing Paulo opens the confirmation; nothing is recorded or pending until Confirm.
  expect(previewContactMerge).toHaveBeenCalledWith('pedro', 'paulo');
  expect(mergeContacts).not.toHaveBeenCalled();
  expect(pendingIds).toEqual([]);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="merge-contact-confirm"]')!.click());
  await settle();
  expect(mergeContacts).toHaveBeenCalledWith('pedro', 'paulo', 'preview-digest');
  expect(document.querySelector('[data-testid="merge-contact-dialog"]')).toBeNull();
  // Both Contacts of the merge wait for the regrouping; this page has not moved yet.
  expect(pendingIds).toEqual(['paulo', 'pedro']);
  expect(host.querySelector('[data-testid="contact-decision-pending"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/pedro');

  merged = true;
  await act(async () => {
    for (const notify of [...subscribers]) notify({ accountId: 'contacts', sequence: 1 });
  });
  await settle();
  expect(pendingIds).toEqual([]);
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/paulo');
  // No header back link (align-contact-page-with-mocks): the redirect keeps the People filter in the visit's state.
  expect(keptPeopleFilter()).toBe('all');
  expect(host.querySelector('[data-testid="contact-decision-pending"]')).toBeNull();
});

// Value: protects=BUG-005: after a name approval, the review result and the rail's attention panel show one effective
// level; a Reset in the rail updates both; fails_when=the result keeps its approval-time Never after the Reset;
// why_new=BUG-005 (UAT-A02-d); seam=brief() faked with one mutable Contact
it('a Reset in the rail after a name approval updates the approval result too', async () => {
  const email = 'alex@example.test';
  type Attention = NonNullable<ContactDetail['attention']>;
  let attention: Attention = {
    level: 'never',
    explicit: false,
    inherited: { level: 'never', source: { kind: 'unknown' } },
    source: { kind: 'unknown' },
  };
  let known = false;
  const setContactAttention = vi.fn(async (_id: string, level: Attention['level'] | null) => {
    attention =
      level === null
        ? {
            level: 'priorities',
            explicit: false,
            inherited: { level: 'priorities', source: { kind: 'everyone' } },
            source: { kind: 'everyone' },
          }
        : {
            level,
            explicit: true,
            inherited: { level: 'priorities', source: { kind: 'everyone' } },
            source: { kind: 'personal' },
          };
  });
  api({
    getContact: async () =>
      contact('U', known ? 'Alex Chen' : email, {
        status: known ? 'known' : 'unknown',
        nameKnown: known,
        identifiers: [{ kind: 'email', value: email, source: 'gmail' }],
        attention,
        inheritedAttention: { level: 'priorities', source: { kind: 'everyone' } },
      }),
    contactNameSuggestions: async () => [
      { id: 'suggestion', name: 'Alex Chen', identity: { kind: 'email', value: email }, evidence: [] },
    ],
    contactNameReviewRevision: async () => 'r1',
    approveContactName: vi.fn(async (input: { attention?: Attention['level'] }) => {
      known = true;
      if (input.attention)
        attention = {
          level: input.attention,
          explicit: true,
          inherited: { level: 'priorities', source: { kind: 'everyone' } },
          source: { kind: 'personal' },
        };
      return { contactId: 'U', receiptId: 'receipt' };
    }),
    setContactAttention,
  });
  await act(async () => root.render(route('/contact/U')));
  await settle();
  // Name review lives in Contact details (align-contact-page-with-mocks D1); attention is the pane's section (D2).
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!.click());
  await settle();
  const rail = (): Element => host.querySelector('[data-testid="contact-details"]')!;
  const review = (): Element => rail().querySelector('section[aria-label="Review contact name"]')!;
  const inReview = (label: string) =>
    Array.from(review().querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
  const attentionSection = (): Element => rail().querySelector('section[aria-labelledby$="-attention"]')!;
  await act(async () =>
    Array.from(attentionSection().querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Never')!
      .click(),
  );
  await settle();
  expect(setContactAttention).toHaveBeenCalledWith('U', 'never');
  await act(async () => inReview('Approve name').click());
  await settle();
  expect(review().textContent).toContain('Never · Set directly');
  const reset = Array.from(rail().querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Reset')!;
  expect(reset).toBeDefined();
  await act(async () => reset.click());
  await settle();
  expect(setContactAttention).toHaveBeenCalledWith('U', null);
  expect(review().textContent).toContain('By priority · From Everyone else');
  expect(review().textContent).not.toContain('stays muted');
  expect(rail().textContent).toContain('From Everyone else');
  expect(host.textContent).not.toContain('stays muted');
});

it('Edit on an unnamed Contact opens the name review in Profile, focused', async () => {
  api({
    getContact: async () =>
      contact('U', 'sender@example.test', {
        nameKnown: false,
        status: 'unknown',
        identifiers: [{ kind: 'email', value: 'sender@example.test', source: 'gmail' }],
      }),
    getContactComposition: async (id: string) => composition(id),
    contactNameSuggestions: async () => [
      { id: 's', name: 'Alex Chen', identity: { kind: 'email', value: 'sender@example.test' }, evidence: [] },
    ],
    contactNameReviewRevision: async () => 'r1',
  });
  await act(async () => root.render(route('/contact/U')));
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!.click());
  await settle();
  const profile = host.querySelector('[data-testid="contact-rail-details"] [data-testid="contact-profile"]')!;
  expect(profile.querySelector('section[aria-label="Review contact name"]')).not.toBeNull();
  expect(profile.textContent).toContain('Not approved yet');
  expect(profile.querySelector('[data-testid="contact-name-input"]')).toBeNull();
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Contact name');
});

it('Needs your attention says what approval does, with Priority rules on the provenance line', async () => {
  api({
    getContact: async () =>
      contact('U', 'sender@example.test', {
        nameKnown: false,
        status: 'unknown',
        identifiers: [{ kind: 'email', value: 'sender@example.test', source: 'gmail' }],
        attention: {
          level: 'never',
          explicit: false,
          inherited: { level: 'never', source: { kind: 'unknown' } },
          source: { kind: 'unknown' },
        },
        inheritedAttention: { level: 'priorities', source: { kind: 'everyone' } },
      }),
    getContactComposition: async (id: string) => composition(id),
    contactNameReviewRevision: async () => 'r1',
  });
  await act(async () => root.render(route('/contact/U')));
  await settle();
  const section = host.querySelector('[data-testid="contact-rail-details"] section[aria-labelledby$="-attention"]')!;
  expect(section.querySelector('[data-testid="contact-approval-attention"]')?.textContent).toBe(
    'Unknown contacts default to Never. Approving a name releases it: then By priority, from Everyone else.',
  );
  const meta = section.querySelector('.brief-attention-setting__meta')!;
  expect(meta.querySelector('a')?.textContent).toBe('Priority rules');
});

// Review finding: a known Contact without a name (a nameless card) is not under the Unknown default.
it('a known Contact without a name gets no Unknown-default line', async () => {
  api({
    getContact: async () =>
      contact('N', '+14155550100', {
        nameKnown: false,
        status: 'known',
        identifiers: [{ kind: 'phone', value: '+14155550100', source: 'apple-contacts' }],
        attention: {
          level: 'priorities',
          explicit: false,
          inherited: { level: 'priorities', source: { kind: 'everyone' } },
          source: { kind: 'everyone' },
        },
        inheritedAttention: { level: 'priorities', source: { kind: 'everyone' } },
      }),
    getContactComposition: async (id: string) => composition(id),
    contactNameReviewRevision: async () => 'r1',
  });
  await act(async () => root.render(route('/contact/N')));
  await settle();
  expect(host.querySelector('[data-testid="contact-approval-attention"]')).toBeNull();
});

/** An unnamed Contact whose approval makes it known, with one suggestion, for the review's later states. */
function approvableUnnamed(): { approve: ReturnType<typeof vi.fn> } {
  let known = false;
  const approve = vi.fn(async () => {
    known = true;
    return { contactId: 'U', receiptId: 'receipt' };
  });
  api({
    getContact: async () =>
      contact('U', known ? 'Alex Chen' : 'alex@example.test', {
        nameKnown: known,
        status: known ? 'known' : 'unknown',
        identifiers: [{ kind: 'email', value: 'alex@example.test', source: 'gmail' }],
        attention: {
          level: 'never',
          explicit: false,
          inherited: { level: 'never', source: { kind: 'unknown' } },
          source: { kind: 'unknown' },
        },
        inheritedAttention: { level: 'priorities', source: { kind: 'everyone' } },
      }),
    getContactComposition: async (id: string) => composition(id),
    contactNameSuggestions: async () => [
      { id: 's', name: 'Alex Chen', identity: { kind: 'email', value: 'alex@example.test' }, evidence: [] },
    ],
    contactNameReviewRevision: async () => 'r1',
    approveContactName: approve,
  });
  return { approve };
}
const inRail = (label: string): HTMLButtonElement | undefined =>
  Array.from(host.querySelectorAll<HTMLButtonElement>('[data-testid="contact-rail-details"] button')).find(
    (b) => b.textContent?.trim() === label,
  );

it('Cancel in the link review puts the cursor back in the name field', async () => {
  approvableUnnamed();
  await act(async () => root.render(route('/contact/U')));
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!.click());
  await settle();
  await act(async () => inRail('Link to an existing contact…')!.click());
  await settle();
  expect(host.querySelector('[data-testid="contact-profile"] h2')?.textContent).toBe('Link to an existing contact');
  await act(async () => inRail('Cancel')!.click());
  await settle();
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Contact name');
});

it('Edit name after approval no longer says Not approved yet', async () => {
  approvableUnnamed();
  await act(async () => root.render(route('/contact/U')));
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!.click());
  await settle();
  await act(async () => inRail('Approve name')!.click());
  await settle();
  await act(async () => inRail('Edit name')!.click());
  await settle();
  const profile = host.querySelector('[data-testid="contact-profile"]')!;
  expect(profile.querySelector('section[aria-label="Review contact name"]')).not.toBeNull();
  expect(profile.textContent).not.toContain('Not approved yet');
});

it('after approving and Done, the remaining suggestions stay behind Suggested names', async () => {
  approvableUnnamed();
  await act(async () => root.render(route('/contact/U')));
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!.click());
  await settle();
  await act(async () => inRail('Approve name')!.click());
  await settle();
  // The review's own Done (the pane's header has another).
  const reviewDone = Array.from(
    host.querySelectorAll<HTMLButtonElement>('section[aria-label="Review contact name"] button'),
  ).find((b) => b.textContent?.trim() === 'Done')!;
  await act(async () => reviewDone.click());
  await settle();
  const disclosure = host.querySelector<HTMLDetailsElement>('[data-testid="contact-name-suggestions"]');
  expect(disclosure).not.toBeNull();
  expect(disclosure!.open).toBe(false);
  expect(host.querySelector('[data-testid="contact-name-input"]')).not.toBeNull();
});

it('a named Contact with suggestions offers them behind a closed Suggested names disclosure', async () => {
  api({
    getContact: async () =>
      contact('K', 'Ana Lopez', {
        nameKnown: true,
        identifiers: [{ kind: 'email', value: 'ana@example.test', source: 'gmail' }],
      }),
    getContactComposition: async (id: string) => composition(id),
    contactNameSuggestions: async () => [
      { id: 's', name: 'Ana L.', identity: { kind: 'email', value: 'ana@example.test' }, evidence: [] },
    ],
    contactNameReviewRevision: async () => 'r1',
  });
  await act(async () => root.render(route('/contact/K')));
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!.click());
  await settle();
  const disclosure = host.querySelector<HTMLDetailsElement>('[data-testid="contact-name-suggestions"]')!;
  expect(disclosure.open).toBe(false);
  expect(disclosure.querySelector('summary')?.textContent).toBe('Suggested names');
  expect(host.querySelector('[data-testid="contact-name-input"]')).not.toBeNull();
});

// add-contact-ask-and-reply D144: the rail shows Ask about the Contact, or Contact details behind the header's Edit.
// The choice is the visit's (Back and Forward restore it), and both panes stay mounted.
describe('The rail and the reply box', () => {
  const askPane = (): HTMLElement => host.querySelector<HTMLElement>('[data-testid="contact-rail-ask"]')!;
  const detailsPane = (): HTMLElement => host.querySelector<HTMLElement>('[data-testid="contact-rail-details"]')!;
  const edit = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!;
  const question = (): HTMLTextAreaElement =>
    host.querySelector<HTMLTextAreaElement>('[data-testid="contact-ask-question"]')!;
  const shown = (pane: HTMLElement): boolean => !pane.hidden && !pane.hasAttribute('inert');
  const away = (pane: HTMLElement): boolean => pane.hidden && pane.hasAttribute('inert');

  /** The page inside the navigation history, as in the app. */
  async function renderInHistory(): Promise<() => ReturnType<typeof useNavigationHistory>> {
    let history: ReturnType<typeof useNavigationHistory> | null = null;
    function Controls(): null {
      history = useNavigationHistory();
      return null;
    }
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/contacts'] },
          React.createElement(
            NavigationHistoryProvider,
            null,
            React.createElement(Controls),
            React.createElement(Path),
            React.createElement(
              Routes,
              null,
              React.createElement(Route, { path: '/contacts', element: React.createElement('h1', null, 'People') }),
              React.createElement(Route, { path: '/chat', element: React.createElement('h1', null, 'Chat') }),
              React.createElement(Route, { path: '/contact/:id', element: React.createElement(ContactPage) }),
            ),
          ),
        ),
      ),
    );
    return () => history!;
  }

  it('opens on Ask', async () => {
    contactsApi({ getContact: async () => tomDetail() });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    expect(shown(askPane())).toBe(true);
    expect(askPane().querySelector('[data-testid="contact-ask"]')).not.toBeNull();
    expect(away(detailsPane())).toBe(true);
    expect(edit().getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('aside.brief-contact__rail')?.getAttribute('aria-label')).toBe('Ask about Tom');
    expect(stand.askHeld.at(-1)).toBe(false);
  });

  it('Edit shows details and is pressed', async () => {
    contactsApi({ getContact: async () => tomDetail() });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    await act(async () => edit().click());
    expect(shown(detailsPane())).toBe(true);
    expect(away(askPane())).toBe(true);
    expect(edit().getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('aside.brief-contact__rail')?.getAttribute('aria-label')).toBe('Contact details');
    // Opening the details still puts the cursor in Relationship.
    expect(document.activeElement?.getAttribute('data-testid')).toBe('relationship-input');
    // Edit again returns to Ask, as Done does.
    await act(async () => edit().click());
    await settle();
    expect(shown(askPane())).toBe(true);
    expect(away(detailsPane())).toBe(true);
    expect(edit().getAttribute('aria-pressed')).toBe('false');
    expect(stand.askMounts).toBe(1);
  });

  it('Done returns to Ask keeping the unsent question', async () => {
    contactsApi({ getContact: async () => tomDetail() });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    question().value = 'What did Tom ask for last week?';
    await act(async () => edit().click());
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-details-done"]')!.click());
    await settle();
    expect(shown(askPane())).toBe(true);
    expect(away(detailsPane())).toBe(true);
    expect(question().value).toBe('What did Tom ask for last week?');
    expect(stand.askMounts).toBe(1);
    // The focus leaves the hidden pane for the header's Edit.
    expect(document.activeElement).toBe(edit());
  });

  // contact-conversation "Activating Edit again SHALL return to Ask, as Done does": Done's save-then-close.
  it('Edit again saves the field being edited, and a failed save keeps the pane open', async () => {
    const updateContactProfile = vi.fn(async () => {
      throw new Error('database busy');
    });
    contactsApi({ getContact: async () => tomDetail(), updateContactProfile });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    await act(async () => edit().click());
    const field = document.activeElement as HTMLInputElement;
    expect(field.getAttribute('data-testid')).toBe('relationship-input');
    await act(async () => typeInto(field, 'Manager'));
    await act(async () => edit().click());
    await settle();
    expect(updateContactProfile).toHaveBeenCalledWith('tom', { relationship: 'Manager' });
    expect(updateContactProfile).toHaveBeenCalledTimes(1);
    expect(shown(detailsPane())).toBe(true);
    expect(edit().getAttribute('aria-pressed')).toBe('true');
    expect(detailsPane().textContent).toContain('database busy');
    expect(host.querySelector<HTMLInputElement>('[data-testid="relationship-input"]')!.value).toBe('Manager');
  });

  it('Done returns to Ask while a decision holds the details and nothing needs saving', async () => {
    const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
    contactsApi({
      getContact: async () => tomDetail(),
      onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
        subscribers.add(callback);
        return () => subscribers.delete(callback);
      },
    });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    await act(async () => edit().click());
    await act(async () => markContactDecisionPending(['tom']));
    await settle();
    // Edit waits with every other header control; Done is the way back to Ask.
    expect(edit().disabled).toBe(true);
    expect(more().disabled).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-details-done"]')!.click());
    await settle();
    expect(shown(askPane())).toBe(true);
    await act(async () => {
      for (const notify of [...subscribers]) notify({ accountId: 'contacts', sequence: 1 });
    });
    await settle();
  });

  const more = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-testid="contact-more"]')!;
  const menu = (): HTMLElement => document.querySelector<HTMLElement>('[role="menu"]')!;
  const openMore = async (): Promise<void> => {
    expect(more()?.getAttribute('aria-label')).toBe('More actions');
    await act(async () => {
      more().focus();
      more().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
  };

  it.each([false, true])('More shows the existing actions for a Contact with created=%s', async (created) => {
    const setContactHidden = vi.fn();
    const updateContactProfile = vi.fn();
    contactsApi({ getContact: async () => tomDetail({}, { created }), setContactHidden, updateContactProfile });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    await openMore();
    expect(Array.from(menu().querySelectorAll('[role="menuitem"]'), (item) => item.textContent)).toEqual([
      'Attach identity…',
      'Merge with…',
      ...(created ? ['Delete contact…'] : ['Reset details…', 'Hide from People']),
    ]);
    expect(shown(askPane())).toBe(true);
    expect(setContactHidden).not.toHaveBeenCalled();
    expect(updateContactProfile).not.toHaveBeenCalled();
    await act(async () => menu().querySelector<HTMLElement>('[role="menuitem"]')!.click());
    await settle();
    expect(shown(detailsPane())).toBe(true);
    expect(detailsPane().querySelector('[data-testid="attach-identity"]')).not.toBeNull();
  });

  it('opens the existing confirmation from More and leaves the Contact unchanged on Cancel', async () => {
    const resetContactDetails = vi.fn();
    contactsApi({ getContact: async () => tomDetail(), resetContactDetails });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    await openMore();
    const reset = Array.from(menu().querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent === 'Reset details…',
    );
    await act(async () => reset!.click());
    expect(byTestId('reset-contact-confirm')).not.toBeNull();
    const cancel = Array.from(byTestId('reset-contact-dialog')!.querySelectorAll('button')).find(
      (control) => control.textContent === 'Cancel',
    );
    await act(async () => cancel!.click());
    expect(byTestId('reset-contact-confirm')).toBeNull();
    expect(resetContactDetails).not.toHaveBeenCalled();
    expect(shown(askPane())).toBe(true);
  });

  it('Back restores the details pane', async () => {
    contactsApi({ getContact: async (id: string) => contact(id, id === 'A' ? 'Ana' : 'Bo', { contentCount: 1 }) });
    const history = await renderInHistory();
    await act(async () => history().navigate('/contact/A', { intent: 'drilldown' }));
    await settle();
    await act(async () => edit().click());
    expect(shown(detailsPane())).toBe(true);
    // Another visit opens on Ask.
    await act(async () => history().navigate('/contact/B', { intent: 'drilldown' }));
    await settle();
    expect(shown(askPane())).toBe(true);
    await act(async () => history().go(-1));
    await settle();
    expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/A');
    expect(shown(detailsPane())).toBe(true);
    expect(edit().getAttribute('aria-pressed')).toBe('true');
    await act(async () => history().go(1));
    await settle();
    expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/B');
    expect(shown(askPane())).toBe(true);
  });

  it('a Slack Thread keeps the Ask draft, restores on Back, and returns focus to its timeline row', async () => {
    const readContactSlackThread = vi.fn(async ({ recordId }: { recordId: string }) => slackThread(recordId));
    contactsApi({
      getContact: async (id: string) => contact(id, id === 'A' ? 'Ana' : 'Bo', { contentCount: 1 }),
      listContactInteractions: async (id: string) => page([slackRow(`slack:${id}`)]),
      readContactSlackThread,
      chatDiscussionState: async () => ({ followed: false }),
    });
    const history = await renderInHistory();
    await act(async () => history().navigate('/contact/A', { intent: 'drilldown' }));
    await settle();
    question().value = 'What did Ana decide?';
    const origin = host.querySelector<HTMLButtonElement>('.chat-message__thread-summary')!;
    await act(async () => origin.click());
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-slack"]')?.textContent).toContain('#roadmap');
    expect(away(askPane())).toBe(true);
    expect(question().value).toBe('What did Ana decide?');
    expect(host.querySelector('[data-row-id="slack:A"] .chat-message--current')).not.toBeNull();
    expect(readContactSlackThread).toHaveBeenCalledWith({ contactId: 'A', recordId: 'slack:A', limit: 25 });

    await act(async () => button('Close thread')!.click());
    await settle();
    expect(document.activeElement).toBe(origin);
    expect(question().value).toBe('What did Ana decide?');
    await act(async () => origin.click());
    await settle();

    await act(async () => history().navigate('/contact/B', { intent: 'drilldown' }));
    await settle();
    expect(shown(askPane())).toBe(true);
    await act(async () => history().go(-1));
    await settle();
    expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/A');
    expect(host.querySelector('[data-testid="contact-rail-slack"]')?.textContent).toContain('#roadmap');
    await act(async () => button('Close thread')!.click());
    await settle();
    expect(shown(askPane())).toBe(true);
    expect(document.activeElement?.closest('[data-row-id]')?.getAttribute('data-row-id')).toBe('slack:A');
    await act(async () => history().go(1));
    await settle();
    expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/B');
    expect(shown(askPane())).toBe(true);
  });

  it('Close restores a timeline control after Chat unmounted the Contact visit', async () => {
    contactsApi({
      getContact: async () => contact('A', 'Ana', { contentCount: 1 }),
      listContactInteractions: async () => page([slackRow('slack:A')]),
      readContactSlackThread: async () => slackThread('slack:A'),
      chatDiscussionState: async () => ({ followed: false }),
    });
    const history = await renderInHistory();
    await act(async () => history().navigate('/contact/A', { intent: 'drilldown' }));
    await settle();
    await act(async () => host.querySelector<HTMLButtonElement>('.chat-message__thread-summary')!.click());
    await settle();
    await act(async () => history().navigate('/chat', { intent: 'drilldown' }));
    await settle();
    expect(host.querySelector('[data-testid="people-detail-page"]')).toBeNull();
    await act(async () => history().go(-1));
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-slack"]')).not.toBeNull();
    await act(async () => button('Close thread')!.click());
    await settle();
    expect(document.activeElement?.closest('[data-row-id]')?.getAttribute('data-row-id')).toBe('slack:A');
  });

  it('Close waits for a delayed Contact timeline before restoring its focus', async () => {
    let reads = 0;
    let releaseHistory: (history: ContactInteractionPage) => void = () => undefined;
    contactsApi({
      getContact: async () => contact('A', 'Ana', { contentCount: 1 }),
      listContactInteractions: async () => {
        if (++reads === 1) return page([slackRow('slack:A')]);
        return new Promise<ContactInteractionPage>((resolve) => (releaseHistory = resolve));
      },
      readContactSlackThread: async () => slackThread('slack:A'),
      chatDiscussionState: async () => ({ followed: false }),
    });
    const navigation = await renderInHistory();
    await act(async () => navigation().navigate('/contact/A', { intent: 'drilldown' }));
    await settle();
    await act(async () => host.querySelector<HTMLButtonElement>('.chat-message__thread-summary')!.click());
    await settle();
    await act(async () => navigation().navigate('/chat', { intent: 'drilldown' }));
    await settle();
    await act(async () => navigation().go(-1));
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-slack"]')).not.toBeNull();
    expect(host.querySelector('[data-row-id="slack:A"]')).toBeNull();
    await act(async () => button('Close thread')!.click());
    await settle();
    expect(document.activeElement).not.toBe(edit());
    await act(async () => releaseHistory(page([slackRow('slack:A')])));
    await settle();
    expect(document.activeElement?.closest('[data-row-id]')?.getAttribute('data-row-id')).toBe('slack:A');
  });

  it('a late Slack Thread result from another Contact cannot replace the current thread', async () => {
    const releases = new Map<string, (thread: ContactSlackThread) => void>();
    contactsApi({
      getContact: async (id: string) => contact(id, id === 'A' ? 'Ana' : 'Bo', { contentCount: 1 }),
      listContactInteractions: async (id: string) => page([slackRow(`slack:${id}`)]),
      readContactSlackThread: ({ recordId }: { recordId: string }) =>
        new Promise<ContactSlackThread>((resolve) => releases.set(recordId, resolve)),
      chatDiscussionState: async () => ({ followed: false }),
    });
    const history = await renderInHistory();
    await act(async () => history().navigate('/contact/A', { intent: 'drilldown' }));
    await settle();
    await act(async () => host.querySelector<HTMLButtonElement>('.chat-message__thread-summary')!.click());
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-slack"]')?.textContent).toContain('Loading thread');
    await act(async () => history().navigate('/contact/B', { intent: 'drilldown' }));
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-slack"]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('.chat-message__thread-summary')!.click());
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-slack"]')?.textContent).toContain('Loading thread');
    await act(async () => releases.get('slack:A')!(slackThread('slack:A')));
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-slack"]')?.textContent).toContain('Loading thread');
    expect(host.querySelector('[data-testid="people-detail-page"]')?.getAttribute('data-contact-id')).toBe('B');
    await act(async () => releases.get('slack:B')!(slackThread('slack:B')));
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-slack"]')?.textContent).toContain('#roadmap');
  });

  it('an open email Thread returns with its Contact visit on Back and leaves the next visit on Ask', async () => {
    contactsApi({
      getContact: async (id: string) => contact(id, id === 'A' ? 'Ana' : 'Bo', { contentCount: 1 }),
      listContactInteractions: async (id: string) =>
        page([row(`gmail:${id}`, { excerpt: 'A message from this Contact' })]),
    });
    const history = await renderInHistory();
    await act(async () => history().navigate('/contact/A', { intent: 'drilldown' }));
    await settle();
    await act(async () => button('Show email')!.click());
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-email"]')?.textContent).toContain('Email gmail:A');
    await act(async () => history().navigate('/contact/B', { intent: 'drilldown' }));
    await settle();
    expect(shown(askPane())).toBe(true);
    await act(async () => history().go(-1));
    await settle();
    expect(host.querySelector('[data-testid="contact-rail-email"]')?.textContent).toContain('Email gmail:A');
    await act(async () => history().go(1));
    await settle();
    expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/B');
    expect(shown(askPane())).toBe(true);
  });

  it('a merge redirect keeps the visit, the Ask pane and the shown pane', async () => {
    let merged = false;
    let changed: (change: { accountId: string; sequence: number }) => void = () => undefined;
    contactsApi({
      getContact: async (id: string) =>
        merged && id === 'A'
          ? contact('S', 'Survivor', { contentCount: 1 })
          : contact(id, id === 'A' ? 'Ana' : 'Survivor'),
      onSourceDataChanged: (callback: typeof changed) => {
        changed = callback;
        return () => undefined;
      },
    });
    const history = await renderInHistory();
    await act(async () => history().navigate('/contact/A', { intent: 'drilldown' }));
    await settle();
    const visit = history().visitId;
    question().value = 'Where did we leave the contract?';
    await act(async () => edit().click());
    merged = true;
    await act(async () => changed({ accountId: 'contacts', sequence: 1 }));
    await settle();
    expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/S');
    expect(host.querySelector('.contact-header__name')?.textContent).toBe('Survivor');
    expect(history().visitId).toBe(visit);
    // The pane was neither remounted nor re-keyed: it holds the question and now names the survivor.
    expect(stand.askMounts).toBe(1);
    expect(question().value).toBe('Where did we leave the contract?');
    expect(stand.askContacts.at(-1)).toBe('S');
    expect(host.querySelector('[data-testid="people-detail-loading"]')).toBeNull();
    expect(shown(detailsPane())).toBe(true);
  });

  it('writes wait while the page follows a redirect, until the survivor’s details arrive', async () => {
    let merged = false;
    let release: (detail: ContactDetail) => void = () => undefined;
    let changed: (change: { accountId: string; sequence: number }) => void = () => undefined;
    contactsApi({
      getContact: async (id: string) => {
        if (id === 'S') return new Promise<ContactDetail>((resolve) => (release = resolve));
        return merged ? contact('S', 'Survivor', { contentCount: 1 }) : contact('A', 'Ana', { contentCount: 1 });
      },
      onSourceDataChanged: (callback: typeof changed) => {
        changed = callback;
        return () => undefined;
      },
    });
    const history = await renderInHistory();
    await act(async () => history().navigate('/contact/A', { intent: 'drilldown' }));
    await settle();
    merged = true;
    await act(async () => changed({ accountId: 'contacts', sequence: 1 }));
    await settle();
    expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/S');
    // Still Ana's page on screen, every write waiting: header, details, and Ask's send.
    expect(host.querySelector('.contact-header__name')?.textContent).toBe('Ana');
    expect(edit().disabled).toBe(true);
    expect(host.querySelector<HTMLFieldSetElement>('[data-testid="contact-favorite-hold"]')!.disabled).toBe(true);
    expect(host.querySelector<HTMLFieldSetElement>('[data-testid="contact-details-hold"]')!.disabled).toBe(true);
    expect(stand.askHeld.at(-1)).toBe(true);
    await act(async () => release(contact('S', 'Survivor', { contentCount: 1 })));
    await settle();
    expect(host.querySelector('.contact-header__name')?.textContent).toBe('Survivor');
    expect(edit().disabled).toBe(false);
    expect(host.querySelector<HTMLFieldSetElement>('[data-testid="contact-details-hold"]')!.disabled).toBe(false);
    expect(stand.askHeld.at(-1)).toBe(false);
    expect(stand.askMounts).toBe(1);
  });

  it('a survivor read that fails shows the error page, never the old Contact under the new id', async () => {
    let merged = false;
    let changed: (change: { accountId: string; sequence: number }) => void = () => undefined;
    contactsApi({
      getContact: async (id: string) => {
        if (id === 'S') throw new Error('reader unavailable');
        return merged ? contact('S', 'Survivor', { contentCount: 1 }) : contact('A', 'Ana', { contentCount: 1 });
      },
      onSourceDataChanged: (callback: typeof changed) => {
        changed = callback;
        return () => undefined;
      },
    });
    const history = await renderInHistory();
    await act(async () => history().navigate('/contact/A', { intent: 'drilldown' }));
    await settle();
    merged = true;
    await act(async () => changed({ accountId: 'contacts', sequence: 1 }));
    await settle();
    expect(host.querySelector('[data-testid="path"]')?.textContent).toBe('/contact/S');
    expect(host.querySelector('[data-testid="people-detail-error"]')?.textContent).toContain('reader unavailable');
    expect(host.querySelector('.contact-header__name')).toBeNull();
    expect(host.querySelector('[data-testid="contact-refresh-failed"]')).toBeNull();
  });

  it('reply box sits after the conversation', async () => {
    contactsApi({ getContact: async () => tomDetail() });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    const primary = host.querySelector('.brief-contact__primary')!;
    const conversation = primary.querySelector('.contact-conversation')!;
    const reply = primary.querySelector('.contact-reply')!;
    expect(reply.getAttribute('aria-label')).toBe('Reply to Tom Becker');
    expect(conversation.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(primary.lastElementChild).toBe(reply);
  });

  it('narrow layout puts the rail after the box', async () => {
    contactsApi({ getContact: async () => tomDetail() });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    // Below the rail breakpoint the pane layout stacks in document order: the main column, then the rail.
    const layout = host.querySelector('.brief-contact__layout')!;
    expect(Array.from(layout.children).map((child) => child.className)).toEqual([
      expect.stringContaining('brief-contact__primary'),
      expect.stringContaining('brief-contact__rail'),
    ]);
    const reply = host.querySelector('.contact-reply')!;
    const rail = host.querySelector('.brief-contact__rail')!;
    expect(reply.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the header puts the actions beside the name above the metadata', async () => {
    contactsApi({ getContact: async () => tomDetail() });
    await act(async () =>
      root.render(route({ pathname: '/contact/tom', state: { from: '/contacts', listKey: 'people' } })),
    );
    await settle();
    const header = host.querySelector('.contact-header')!;
    expect(header.querySelector('.contact-header__back')).toBeNull();
    expect(header.querySelector('[data-testid="group-pill"]')).toBeNull();
    const name = header.querySelector('h1')!;
    const meta = header.querySelector('[data-testid="contact-meta"]')!;
    const actions = header.querySelector('.brief-contact__detail-actions')!;
    expect(name.parentElement).toBe(actions.parentElement);
    expect(actions.compareDocumentPosition(meta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the header has a round avatar and Favorite, Edit, then More', async () => {
    contactsApi({ getContact: async () => tomDetail() });
    await act(async () => root.render(route('/contact/tom')));
    await settle();
    expect(host.querySelector('.contact-header .avatar')?.classList.contains('avatar--round')).toBe(true);
    const actions = host.querySelector('.brief-contact__detail-actions')!;
    const order = Array.from(actions.querySelectorAll('[data-testid]')).map((el) => el.getAttribute('data-testid'));
    expect(order.filter((id) => ['contact-favorite-hold', 'contact-edit', 'contact-more'].includes(id!))).toEqual([
      'contact-favorite-hold',
      'contact-edit',
      'contact-more',
    ]);
  });
});

// native-email-rendering D11: "Show email" opens the email in the rail; close and Done return to the pane before.
it('Show email opens the rail email pane; close returns to Ask with its unsent question; Edit then Done returns to the email', async () => {
  api({
    listContactInteractions: async () =>
      page([
        row('gmail:statement', { excerpt: 'Your summary is now online.', title: 'Your online summary is ready' }),
      ]),
    listContactUpcomingEvents: async () => ({
      items: [
        {
          recordId: 'calendar:meeting',
          source: 'google-calendar',
          accountId: 'calendar',
          accountLabel: 'Calendar',
          accountEnabled: true,
          accountPhase: 'idle',
          lastError: null,
          title: 'Project check-in',
          start: Date.UTC(2030, 3, 2, 12),
          end: Date.UTC(2030, 3, 2, 13),
          allDay: false,
          startDate: null,
          endDate: null,
          floating: false,
          location: null,
          attendeeParties: [],
          attendees: [],
        },
      ],
      nextCursor: null,
    }),
  });
  await act(async () => root.render(route('/contact/ana')));
  await settle();
  const question = host.querySelector<HTMLTextAreaElement>('[data-testid="contact-ask-question"]')!;
  const event = host.querySelector<HTMLButtonElement>('[data-testid="contact-rail-ask"] [aria-expanded]')!;
  expect(event.getAttribute('aria-expanded')).toBe('false');
  expect(event.textContent).toContain('Project check-in');
  await act(async () => question.focus());
  expect(event.getAttribute('aria-expanded')).toBe('false');
  question.value = 'What did Example News send?';
  await act(async () => question.dispatchEvent(new Event('input', { bubbles: true })));
  expect(event.getAttribute('aria-expanded')).toBe('false');
  await act(async () => event.click());
  expect(event.getAttribute('aria-expanded')).toBe('true');
  await act(async () => question.dispatchEvent(new Event('input', { bubbles: true })));
  expect(event.getAttribute('aria-expanded')).toBe('true');
  await act(async () => event.click());
  const showEmail = button('Show email')!;
  await act(async () => {
    showEmail.focus();
    showEmail.click();
  });
  await settle();
  expect(host.querySelector('[data-testid="contact-rail-email"]')?.textContent).toContain('Email gmail:statement');
  expect(host.querySelector<HTMLElement>('[data-testid="contact-rail-ask"]')!.hidden).toBe(true);
  expect(host.querySelector('aside')?.getAttribute('aria-label')).toBe('Email');

  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-edit"]')!.click());
  await settle();
  expect(host.querySelector<HTMLElement>('[data-testid="contact-rail-details"]')!.hidden).toBe(false);
  await act(async () => button('Done')!.click());
  await settle();
  expect(host.querySelector('[data-testid="contact-rail-email"]')?.textContent).toContain('Email gmail:statement');

  await act(async () => button('Close email')!.click());
  await settle();
  expect(host.querySelector('[data-testid="contact-rail-email"]')).toBeNull();
  const ask = host.querySelector<HTMLElement>('[data-testid="contact-rail-ask"]')!;
  expect(ask.hidden).toBe(false);
  expect(event.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(showEmail);
  expect(host.querySelector<HTMLTextAreaElement>('[data-testid="contact-ask-question"]')!.value).toBe(
    'What did Example News send?',
  );
  expect(stand.askMounts).toBe(1);
});
