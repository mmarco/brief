// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { ContactInteraction, ConversationParty } from '../../../../shared/web/types.js';
import type { ChatMessage } from '../../../../shared/web/chat.js';
import type { AttachmentDescriptor } from '../../../../shared/web/sourceRetrieval.js';
import type { ConversationEntry } from '../../lib/conversationLayout.js';
import type { Thumbnail } from '../../lib/useConversationMedia.js';
import { ConversationEntryView, type RowContext } from './ConversationRow.js';
import { recipientSummary } from './format.js';
import { pairThumbnails } from './MediaPreview.js';
import { useExpandedMessages } from '../../lib/useExpandedMessages.js';
import { setBriefForTests } from '../../lib/brief.js';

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
});

type Context = Omit<RowContext, 'expansion'>;
const context = (thumbnails: Map<string, Thumbnail[]> = new Map()): Context => ({
  contactName: 'Ana Ribeiro',
  avatarUri: null,
  thumbnails,
  onOpen: () => undefined,
  locale: 'en-US',
});
/** Rows sharing one conversation's expansion store, as ContactPage gives them. */
function Rows({ entries, ctx }: { entries: ConversationEntry[]; ctx: Context }): JSX.Element {
  const expansion = useExpandedMessages('conversation');
  return React.createElement(
    React.Fragment,
    null,
    ...entries.map((e) =>
      React.createElement(ConversationEntryView, { key: e.key, entry: e, context: { ...ctx, expansion } }),
    ),
  );
}
const party = (role: string, value: string, o: Partial<ConversationParty> = {}): ConversationParty => ({
  role,
  kind: 'email',
  value,
  self: false,
  resource: false,
  matchCount: 1,
  matchedHere: false,
  name: null,
  ...o,
});
function row(o: Partial<ContactInteraction> = {}): ContactInteraction {
  return {
    recordId: 'r1',
    accountId: 'a',
    source: 'imessage',
    timestamp: Date.parse('2026-09-29T16:41:00Z'),
    allDay: false,
    title: null,
    preview: '',
    parties: [],
    sender: { kind: 'contact', name: 'Ana Ribeiro', identity: '+1' },
    excerpt: 'Landing at 6:40',
    excerptTruncated: false,
    bodyStatus: 'ok',
    bodyFormat: 'text',
    conversation: { key: 'd', name: '', kind: 'direct', memberCount: 2 },
    event: null,
    attachments: { coverage: 'complete', attachments: [] },
    ...o,
  };
}
const entry = (r: ContactInteraction, runStart = true, runEnd = true): ConversationEntry => ({
  type: 'record',
  key: r.recordId,
  row: r,
  runStart,
  runEnd,
  provenanceStart: true,
});
const showAll = async (entries: ConversationEntry[], ctx = context()) => {
  await act(async () =>
    root.render(React.createElement(MemoryRouter, null, React.createElement(Rows, { entries, ctx }))),
  );
};
const show = (e: ConversationEntry, ctx = context()) => showAll([e], ctx);
const attachment = (
  kind: AttachmentDescriptor['kind'],
  availability: AttachmentDescriptor['availability'] = 'available',
  filename: string | null = null,
): AttachmentDescriptor => ({
  kind,
  filename,
  mimeType: kind === 'document' ? 'application/pdf' : null,
  declaredSize: kind === 'document' ? 2_500_000 : null,
  availability,
});

it('shows a message run with one avatar and one footer, and a third person muted with their name', async () => {
  await show(entry(row(), true, false));
  expect(host.querySelector('.avatar')).not.toBeNull();
  expect(host.querySelector('.contact-conversation__footer')).toBeNull();
  await show(entry(row(), false, true));
  expect(host.querySelector('.avatar')).toBeNull();
  expect(host.querySelector('.contact-conversation__footer')?.textContent).toMatch(/^Messages · \d/);
  await show(entry(row({ source: 'whatsapp', sender: { kind: 'other', name: 'Luis Ferreira', identity: '+2' } })));
  expect(host.querySelector('article')?.className).toContain('--other');
  expect(host.querySelector('.contact-conversation__sender')?.textContent).toBe('Luis Ferreira');
  await show(entry(row({ sender: { kind: 'self', name: null, identity: null } })));
  expect(host.querySelector('article')?.className).toContain('--mine');
  expect(host.querySelector('.contact-conversation__footer')?.textContent).toMatch(/^You · Messages/);
});

it('uses the shared Slack renderer with provenance and opens the selected record in Thread', async () => {
  const opened: Array<[string, HTMLButtonElement]> = [];
  const chatMessage: ChatMessage = {
    id: 'r1',
    nativeId: 'native-r1',
    conversation: { source: 'slack', accountId: 'a', nativeConversationId: 'channel-1' },
    timestamp: Date.parse('2026-09-29T16:41:00Z'),
    order: '1',
    direction: 'incoming',
    context: 'work',
    preview: 'Held Slack body',
    bodyMd: 'Held Slack body',
    abbreviated: false,
    deleted: false,
    unread: false,
    who: { kind: 'person', name: 'Ana Ribeiro', to: false, more: 0, identity: 'ana@example.test', contact: null },
    parentId: null,
    replyCount: 1,
    detail: null,
  };
  await show(
    entry(
      row({
        source: 'slack',
        conversationKey: 'channel-1',
        conversationLabel: '#release-planning · Work',
        excerpt: 'Held Slack body',
        excerptTruncated: true,
        chatMessage,
        slackThread: { held: 1, people: ['Maya'], lastReplyAt: chatMessage.timestamp + 60_000 },
      }),
    ),
    { ...context(), selectedSlackRecordId: 'r1', onOpenSlack: (id, trigger) => opened.push([id, trigger]) },
  );
  expect(host.querySelector('.chat-message--slack')).not.toBeNull();
  expect(host.querySelector('.contact-conversation__bubble')).toBeNull();
  expect(host.textContent).toContain('Held Slack body');
  expect(host.textContent).toContain('Show more');
  expect(host.textContent).toContain('#release-planning · Work');
  expect(host.querySelector('.chat-message--current')).not.toBeNull();
  const summary = host.querySelector<HTMLButtonElement>('.chat-message__thread-summary')!;
  await act(async () => summary.click());
  expect(opened).toEqual([['r1', summary]]);
});

it('marks a source message from a shared number and names the other holders', async () => {
  const chatMessage: ChatMessage = {
    id: 'r1',
    nativeId: 'native-r1',
    conversation: { source: 'imessage', accountId: 'a', nativeConversationId: 'chat-1' },
    timestamp: Date.parse('2026-09-29T16:41:00Z'),
    order: '1',
    direction: 'incoming',
    context: 'work',
    preview: 'Dinner at seven',
    bodyMd: 'Dinner at seven',
    abbreviated: false,
    deleted: false,
    unread: false,
    who: { kind: 'person', name: 'Ana Ribeiro', to: false, more: 0, identity: '+16175550100', contact: null },
    parentId: null,
    replyCount: 0,
    detail: null,
  };
  const shared = party('sender', '+16175550100', {
    kind: 'phone',
    shared: {
      label: null,
      holders: [
        { id: 'ana', name: 'Ana Ribeiro' },
        { id: 'jo', name: 'Jo Park' },
      ],
    },
  });
  await show(entry(row({ excerpt: 'Dinner at seven', parties: [shared], chatMessage })));
  const message = host.querySelector('.contact-conversation__source-message')!;
  expect(message).not.toBeNull();
  expect(message.querySelector('[data-testid="conversation-shared"]')?.textContent).toBe(
    'From a shared number · also Jo Park',
  );
  expect(message.getAttribute('aria-label')).toMatch(/^Ana Ribeiro, from a shared number · also jo park · Messages · /);
  await show(
    entry(row({ excerpt: 'Dinner at seven', parties: [party('sender', '+1', { kind: 'phone' })], chatMessage })),
  );
  expect(host.querySelector('[data-testid="conversation-shared"]')).toBeNull();
});

it('summarizes email recipients in one line, naming Contacts and the user', async () => {
  const parties = [
    party('sender', 'ana@studio.test', { matchedHere: true }),
    party('to', 'me@example.test', { self: true }),
    party('cc', 'luis@studio.test', { name: 'Luis Ferreira', contactId: 'luis' }),
    party('cc', 'legal@hartwell.test'),
  ];
  await show(
    entry(
      row({
        source: 'gmail',
        title: 'Re: Q4 studio lease',
        parties,
        excerpt: 'Hartwell came back.',
        conversation: null,
      }),
    ),
  );
  expect(host.querySelector('h3')?.textContent).toBe('Re: Q4 studio lease');
  expect(host.querySelector('.contact-conversation__recipients')?.textContent).toBe(
    'To you · Cc Luis Ferreira, legal@hartwell.test',
  );
  expect(host.querySelector('.contact-conversation__recipients [data-contact-profile-trigger="luis"]')).not.toBeNull();
  const many = [
    party('to', 'me@example.test', { self: true }),
    ...['b', 'c', 'd', 'e', 'f'].map((x) => party('to', `${x}@x.test`)),
  ];
  expect(recipientSummary(many, 'Ana')).toBe('To you, b@x.test and 4 others');
});

it('labels a scoped email conversation without replacing its subject or preview', async () => {
  await show(
    entry(
      row({
        source: 'gmail',
        conversationKey: 'mail-1',
        conversationLabel: 'Gmail · Work · Lease thread',
        title: 'Re: Lease',
        excerpt: 'The draft is ready.',
      }),
    ),
  );
  expect(host.querySelector('.contact-conversation__provenance')?.textContent).toContain('Lease thread');
  expect(host.querySelector('.contact-conversation__bubble--mail h3')?.textContent).toBe('Re: Lease');
  expect(host.textContent).toContain('The draft is ready.');
});

it('shows an event as a centered strip with organizer and other attendees, and marks a canceled one', async () => {
  const event = {
    start: Date.parse('2026-09-21T18:00:00Z'),
    end: Date.parse('2026-09-21T18:45:00Z'),
    allDay: false,
    canceled: false,
    removed: false,
    organizer: { kind: 'contact' as const, name: 'Ana Ribeiro', identity: 'ana@studio.test' },
    selfAttends: true,
    others: 4,
  };
  await show(
    entry(
      row({
        source: 'google-calendar',
        title: 'Design review',
        event,
        sender: { kind: 'none', name: null, identity: null },
        conversation: null,
      }),
    ),
  );
  expect(host.querySelector('.contact-conversation__event')?.textContent).toContain(
    'Ana Ribeiro organized · you and 4 others',
  );
  await show(
    entry(
      row({
        source: 'google-calendar',
        title: 'Broker call',
        event: { ...event, canceled: true },
        sender: { kind: 'none', name: null, identity: null },
        conversation: null,
      }),
    ),
  );
  expect(host.querySelector('article')?.className).toContain('is-canceled');
  expect(host.textContent).toContain('Canceled · ');
});

it('marks a record no longer stored in its place, and says when a body is not available yet', async () => {
  await show(entry({ ...row(), gone: true } as ContactInteraction));
  expect(host.textContent).toBe('This record is no longer stored.');
  await show(
    entry(
      row({
        source: 'gmail',
        title: 'Hi',
        excerpt: '',
        preview: 'Google snippet',
        bodyStatus: 'not-downloaded',
        conversation: null,
      }),
    ),
  );
  expect(host.textContent).toContain('Google snippet');
  expect(host.textContent).toContain('The body is not available yet.');
  expect(host.querySelector('.contact-conversation__more')).toBeNull();
});

it('offers Show more only when the clamp hides text, and expanding shows the whole message past the excerpt', async () => {
  await show(entry(row({ excerpt: 'Short' })));
  expect(host.querySelector('.contact-conversation__more')).toBeNull();
  const asked: string[] = [];
  const whole = 'x'.repeat(2000) + ' and the ending';
  await show(entry(row({ excerpt: 'x'.repeat(2000), excerptTruncated: true })), {
    ...context(),
    fullText: async (id) => {
      asked.push(id);
      return whole;
    },
  });
  const more = host.querySelector<HTMLButtonElement>('.contact-conversation__more')!;
  expect(more.textContent).toBe('Show more');
  // The Contact page exception: a strong link-tone InlineAction, not a ghost Button.
  for (const name of ['linklike', 'linklike--link', 'linklike--strong']) {
    expect(more.classList.contains(name)).toBe(true);
  }
  expect(more.classList.contains('brief-ui-button')).toBe(false);
  expect(more.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('.contact-conversation__clamp--6')).not.toBeNull();
  expect(asked).toEqual([]);
  await act(async () => more.click());
  expect(asked).toEqual(['r1']);
  expect(host.querySelector('.contact-conversation__clamp')).toBeNull();
  expect(host.querySelector('.contact-conversation__body')?.textContent).toContain('and the ending');
  expect(host.querySelector('.contact-conversation__continues')).toBeNull();
  // Show less and more again: the whole text is kept, not read again.
  await act(async () => more.click());
  await act(async () => more.click());
  expect(asked).toEqual(['r1']);
  // A record no longer there offers itself instead.
  await act(async () => root.render(null));
  await show(entry(row({ recordId: 'r2', excerpt: 'y'.repeat(2000), excerptTruncated: true })), {
    ...context(),
    fullText: async () => null,
  });
  await act(async () => host.querySelector<HTMLButtonElement>('.contact-conversation__more')!.click());
  expect(host.querySelector('.contact-conversation__continues')?.textContent).toContain(
    'Could not load the rest of this message.',
  );
  expect(host.querySelector<HTMLAnchorElement>('.contact-conversation__continues a')?.getAttribute('href')).toBe(
    '/content/r2',
  );
  // Raw HTML in a body renders as text.
  await show(entry(row({ excerpt: '<img src=x onerror=alert(1)>' })));
  expect(host.querySelector('img')).toBeNull();
});

it('previews media by kind and availability, every tile opening the record', async () => {
  const photos = [
    attachment('image'),
    attachment('image'),
    attachment('image'),
    attachment('image'),
    attachment('image'),
  ];
  const thumbs = new Map([
    [
      'r1',
      [
        {
          id: 'f1',
          filename: 'a.jpg',
          state: 'downloaded',
          url: 'brief-media://content/g/t1',
          preview: 'limited' as const,
        },
      ],
    ],
  ]);
  await show(
    entry(
      row({
        attachments: {
          coverage: 'complete',
          attachments: [
            ...photos,
            attachment('video'),
            attachment('audio'),
            attachment('document', 'available', 'Lease_v3.pdf'),
          ],
        },
      }),
    ),
    context(thumbs),
  );
  expect(host.querySelectorAll('.contact-conversation__tile--image')).toHaveLength(4);
  expect(host.querySelector('img')?.getAttribute('src')).toBe('brief-media://content/g/t1');
  expect(host.querySelector('.contact-conversation__more-count')?.textContent).toBe('+1');
  expect(host.querySelector('.contact-conversation__tile--video')).not.toBeNull();
  expect(host.querySelector('.contact-conversation__tile--audio')?.textContent).toContain('Voice note');
  expect(host.querySelector('.contact-conversation__file > span:last-child')?.textContent).toBe(
    'Lease_v3.pdfPDF · 2.4 MB',
  );
  expect(host.querySelector('.contact-conversation__footer')?.textContent).toContain(
    '5 photos, 1 video, 1 voice note, 1 file',
  );
  expect(
    Array.from(host.querySelectorAll('.contact-conversation__media a')).every(
      (a) => a.getAttribute('href') === '/content/r1',
    ),
  ).toBe(true);
  expect(host.querySelector('video, audio')).toBeNull();
  await show(
    entry(
      row({
        attachments: {
          coverage: 'complete',
          attachments: [attachment('image', 'not-downloaded'), attachment('image', 'not-downloaded')],
        },
      }),
    ),
  );
  expect(host.querySelector('.contact-conversation__tile--waiting > span:last-child')?.textContent).toBe(
    '2 photos not downloaded',
  );
  await show(
    entry(row({ attachments: { coverage: 'unknown', attachments: [attachment('image', 'unavailable', 'b.jpg')] } })),
  );
  expect(host.querySelector('.contact-conversation__tile--image')?.getAttribute('aria-label')).toBe(
    'b.jpg, unavailable',
  );
  expect(host.textContent).toContain('Attachments may not all be listed.');
});

it('downloads only the chosen attachment from a Contact email', async () => {
  const activate = vi.fn().mockResolvedValue(undefined);
  setBriefForTests({ activateKnowledgeAttachment: activate });
  try {
    await show(
      entry(
        row({
          source: 'gmail',
          fileDownloads: [
            { id: 'file-A', filename: 'image.png' },
            { id: 'file-B', filename: 'image.png' },
          ],
          attachments: {
            coverage: 'complete',
            attachments: [
              attachment('image', 'not-downloaded', 'image.png'),
              attachment('image', 'not-downloaded', 'image.png'),
            ],
          },
        }),
      ),
    );
    expect(activate).not.toHaveBeenCalled();
    const choices = host.querySelectorAll<HTMLButtonElement>('[aria-label="Download image.png"]');
    await act(async () => choices[1]!.click());
    expect(activate.mock.calls).toEqual([[{ kind: 'attachment', recordId: 'r1', attachmentId: 'file-B' }]]);
  } finally {
    setBriefForTests(null);
  }
});
it('pairs each thumbnail with its own image tile, never by position, so a skipped SVG takes none', () => {
  const thumb = (filename: string): Thumbnail => ({
    id: filename,
    filename,
    state: 'downloaded',
    url: `brief-media://content/g/${filename}`,
    preview: 'limited',
  });
  const svg: AttachmentDescriptor = {
    kind: 'image',
    filename: 'logo.svg',
    mimeType: 'image/svg+xml',
    declaredSize: null,
    availability: 'available',
  };
  const png = (filename: string | null): AttachmentDescriptor => ({
    kind: 'image',
    filename,
    mimeType: 'image/png',
    declaredSize: null,
    availability: 'available',
  });
  expect(
    pairThumbnails([png('a.png'), svg, png('c.png')], [thumb('a.png'), thumb('c.png')]).map((t) => t?.filename),
  ).toEqual(['a.png', undefined, 'c.png']);
  // Unnamed images take the unclaimed thumbnails in order; a named tile without its own takes none.
  expect(
    pairThumbnails([png(null), png('gone.png'), png(null)], [thumb('IMG_1.jpg'), thumb('IMG_2.jpg')]).map(
      (t) => t?.filename,
    ),
  ).toEqual(['IMG_1.jpg', undefined, 'IMG_2.jpg']);
});

it('expands and collapses each message on its own', async () => {
  const long = (id: string) => entry(row({ recordId: id, excerpt: `${id} `.repeat(700), excerptTruncated: true }));
  const asked: string[] = [];
  await showAll([long('a1'), long('b2')], {
    ...context(),
    fullText: async (id) => {
      asked.push(id);
      return `${id} whole text`;
    },
  });
  const button = (id: string) =>
    host.querySelector<HTMLButtonElement>(`[data-row-id="${id}"] .contact-conversation__more`)!;
  const body = (id: string) => host.querySelector(`[data-row-id="${id}"] .contact-conversation__body`)!;
  await act(async () => button('a1').click());
  expect(button('a1').getAttribute('aria-expanded')).toBe('true');
  expect(button('b2').getAttribute('aria-expanded')).toBe('false');
  expect(body('a1').textContent).toContain('a1 whole text');
  expect(body('b2').className).toContain('contact-conversation__clamp');
  await act(async () => button('b2').click());
  await act(async () => button('a1').click());
  expect(button('a1').getAttribute('aria-expanded')).toBe('false');
  expect(button('b2').getAttribute('aria-expanded')).toBe('true');
  expect(body('b2').textContent).toContain('b2 whole text');
  expect(asked).toEqual(['a1', 'b2']);
});

it('finishes loading the whole text under StrictMode, which mounts every row twice', async () => {
  let release: (text: string) => void = () => undefined;
  const ctx = {
    ...context(),
    fullText: () =>
      new Promise<string>((resolve) => {
        release = resolve;
      }),
  };
  await act(async () =>
    root.render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(Rows, {
            entries: [entry(row({ excerpt: 'z'.repeat(2000), excerptTruncated: true }))],
            ctx,
          }),
        ),
      ),
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('.contact-conversation__more')!.click());
  expect(host.querySelector('[role=status]')?.textContent).toBe('Loading the rest…');
  await act(async () => release('the whole message'));
  expect(host.querySelector('[role=status]')).toBeNull();
  expect(host.querySelector('.contact-conversation__body')?.textContent).toContain('the whole message');
});

it('names a Slack channel as a Slack conversation and shows a Slack message as a chat bubble', async () => {
  await showAll([
    { type: 'group', key: 'g', name: '#eng', source: 'slack', memberCount: 12 },
    entry(
      row({
        source: 'slack',
        conversation: { key: 'c1', name: '#eng', kind: 'group', memberCount: 12 },
        excerpt: 'Shipping today',
      }),
    ),
  ]);
  expect(host.querySelector('.contact-conversation__group')!.textContent).toContain(
    'In #eng · Slack conversation · 12 people',
  );
  expect(host.querySelector('.contact-conversation__bubble')!.className).not.toContain('--mail');
  expect(host.textContent).toContain('Shipping today');
  expect(host.querySelector('article')!.getAttribute('aria-label')).toContain('Slack');
});

it('gives every chat record in a shared-avatar run its own actions, leaving non-chat records untouched', async () => {
  const mark = vi.fn().mockResolvedValue(undefined),
    target = vi.fn();
  setBriefForTests({ markChatRecords: mark, chatRecordTarget: target });
  await showAll([
    entry(row({ recordId: 'one' }), true, false),
    entry(row({ recordId: 'two' }), false, true),
    entry(row({ recordId: 'slack', source: 'slack' })),
    entry(row({ recordId: 'wa', source: 'whatsapp' })),
    entry(row({ recordId: 'mail', source: 'gmail', conversation: null })),
    entry(row({ recordId: 'note', source: 'apple-notes', conversation: null })),
  ]);
  expect(host.querySelectorAll('[aria-label="Message actions"]')).toHaveLength(4);
  expect(host.querySelector('[data-row-id="mail"] [aria-label="Message actions"]')).toBeNull();
  expect(host.querySelector('[data-row-id="note"] [aria-label="Message actions"]')).toBeNull();
  expect(target).not.toHaveBeenCalled();
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-row-id="two"] [aria-label="Mark unread"]')!.click(),
  );
  expect(mark).toHaveBeenCalledWith(['two'], false);
  expect(target).not.toHaveBeenCalled();
  expect(host.querySelectorAll('[data-row-id="one"] .avatar')).toHaveLength(1);
  expect(host.querySelector('[data-row-id="two"] .contact-conversation__footer')).not.toBeNull();
});

it('shows no recipients line when only you and this Contact are on the message', () => {
  const me = party('to', 'me@example.test', { self: true });
  const meWork = party('cc', 'me@work.test', { self: true });
  const anna = party('to', 'anna@example.com', { matchedHere: true });
  const annaHome = party('to', 'anna@home.test', { matchedHere: true });
  expect(recipientSummary([party('sender', 'anna@example.com', { matchedHere: true }), me], 'Anna Lopez')).toBe('');
  expect(recipientSummary([party('sender', 'me@example.test', { self: true }), anna], 'Anna Lopez')).toBe('');
  expect(recipientSummary([me, meWork, anna, annaHome], 'Anna Lopez')).toBe('');
  expect(recipientSummary([me, anna, party('cc', 'bob@icloud.com')], 'Anna Lopez')).toBe(
    'To you, Anna Lopez · Cc bob@icloud.com',
  );
});

// native-email-rendering D11: an email offers "Show email", which opens the rail's email pane; messages keep Show more.
it('offers Show email on every available email and keeps Show more for messages', async () => {
  const opened: string[] = [];
  const ctx = { ...context(), openEmail: (id: string) => opened.push(id), fullText: async () => 'whole' };
  const email = (o: Partial<ContactInteraction>) =>
    row({ source: 'gmail', title: 'Your statement', parties: [party('sender', 'ana@studio.test')], ...o });
  await show(entry(email({ recordId: 'long', excerpt: 'x'.repeat(3000), excerptTruncated: true })), ctx);
  const button = host.querySelector<HTMLButtonElement>('.contact-conversation__more')!;
  expect(button.textContent).toBe('Show email');
  expect(host.querySelector('.contact-conversation__clamp--4')).not.toBeNull();
  await act(async () => button.click());
  expect(opened).toEqual(['long']);
  expect(host.querySelector('.contact-conversation__clamp--4')).not.toBeNull();

  await show(entry(email({ recordId: 'short', excerpt: 'Short' })), ctx);
  expect(host.querySelector('.contact-conversation__more')?.textContent).toBe('Show email');

  await show(entry(row({ recordId: 'msg', excerpt: 'y'.repeat(3000), excerptTruncated: true })), ctx);
  expect(host.querySelector('.contact-conversation__more')?.textContent).toBe('Show more');

  await show(entry(email({ recordId: 'pending', excerpt: '', preview: 'Preview', bodyStatus: 'not-downloaded' })), ctx);
  expect(host.querySelector('.contact-conversation__more')).toBeNull();
  expect(host.textContent).toContain('The body is not available yet.');
});

// Value: protects=a history excerpt read by its record's source and stored format (preserve-source-formatting 4.3);
// fails_when=ConversationRow passes no dialect, or the wrong one, to TruncatedText; seam=ConversationEntryView.
it('reads each excerpt by its source and stored body format', async () => {
  await showAll([
    entry(row({ recordId: 'w', source: 'whatsapp', excerpt: '*hi*' })),
    entry(row({ recordId: 'i', source: 'imessage', excerpt: '*hi*' })),
    entry(
      row({
        recordId: 'g',
        source: 'gmail',
        title: 'Plan',
        bodyFormat: 'html',
        excerpt: '**Saturday**',
        sender: { kind: 'contact', name: 'Ana Ribeiro', identity: 'ana@example.com' },
      }),
    ),
  ]);
  const body = (id: string) => host.querySelector(`[data-row-id="${id}"] .markdown-viewer`)!;
  expect(body('w').querySelector('strong')?.textContent).toBe('hi');
  expect(body('i').querySelector('strong, em')).toBeNull();
  expect(body('i').textContent).toBe('*hi*');
  expect(body('g').querySelector('strong')?.textContent).toBe('Saturday');
});

// add-emoji-reactions-and-picker group 7: a Contact row offers React for a live Slack or WhatsApp record with no
// availability read, and shows its own requests as lines (it draws no reaction chips).
it('offers React on Slack and WhatsApp rows only, and shows pending, not-confirmed and failed requests as lines', async () => {
  const action = vi.fn(async () => ({ ok: true }));
  const reads = vi.fn();
  setBriefForTests({
    messageReactionAction: action,
    messageStarStates: vi.fn(async () => []),
    getRecentEmoji: reads,
    slackEmojiCatalog: reads,
    onMessageReactionsChanged: () => () => undefined,
  });
  const PENDING = '00000000-0000-4000-8000-000000000001',
    UNSURE = '00000000-0000-4000-8000-000000000002',
    FAILED = '00000000-0000-4000-8000-000000000003',
    REMOVING = '00000000-0000-4000-8000-000000000004';
  try {
    await showAll([
      entry(
        row({
          recordId: 'whatsapp:1',
          source: 'whatsapp',
          reactionRequests: [
            { requestId: PENDING, state: 'pending', emoji: '❤️', action: 'add' },
            { requestId: UNSURE, state: 'unconfirmed', emoji: '😂', action: 'remove' },
          ],
        }),
      ),
      entry(
        row({
          recordId: 'slack:1',
          source: 'slack',
          reactionRequests: [
            { requestId: FAILED, state: 'failed', reason: 'reaction-limit', emoji: 'tada', action: 'add' },
            { requestId: REMOVING, state: 'pending', emoji: '+1', action: 'remove' },
          ],
        }),
      ),
      entry(row({ recordId: 'imessage:1', source: 'imessage' })),
    ]);
    const record = (id: string) => host.querySelector(`[data-row-id="${id}"]`)!;
    const labels = (id: string) =>
      [...record(id).querySelectorAll('.chat-message-actions > button')].map((b) => b.getAttribute('aria-label'));
    expect(labels('whatsapp:1')).toContain('React');
    expect(labels('slack:1')).toContain('React');
    expect(labels('imessage:1')).not.toContain('React');
    // No availability read and no picker read on mount.
    expect(reads).not.toHaveBeenCalled();
    expect(host.querySelector('.message-reaction-chip')).toBeNull();
    const lines = (id: string) => [...record(id).querySelectorAll('.message-reaction-note')];
    const [pending, unsure] = lines('whatsapp:1');
    expect(pending!.textContent).toContain('❤️');
    expect(pending!.textContent).toContain('Waiting for WhatsApp to confirm.');
    expect(pending!.querySelector('button')).toBeNull();
    expect(unsure!.textContent).toContain('😂');
    expect(unsure!.textContent).toContain('Brief could not confirm the reaction.');
    const [failed, removing] = lines('slack:1');
    // A pending remove reads as a removal, not as a pending add.
    expect(removing!.textContent).toContain('Waiting for Slack to confirm the removal.');
    expect(removing!.querySelector('button')).toBeNull();
    expect(failed!.textContent).toContain('🎉');
    expect(failed!.textContent).toContain('This message cannot take more reactions.');
    await act(async () => failed!.querySelector('button')!.click());
    expect(action).toHaveBeenCalledWith({
      requestId: FAILED,
      recordId: 'slack:1',
      emoji: { slackName: 'tada' },
      action: 'dismiss',
    });
    await act(async () => unsure!.querySelector('button')!.click());
    expect(action).toHaveBeenLastCalledWith({
      requestId: UNSURE,
      recordId: 'whatsapp:1',
      emoji: { char: '😂' },
      action: 'dismiss',
    });
    expect(action).toHaveBeenCalledTimes(2);
  } finally {
    setBriefForTests(null);
  }
});

it.each(['incoming', 'outgoing'] as const)('renders compact actions before each %s chat body', async (direction) => {
  const source = 'whatsapp';
  const message: ChatMessage = {
    id: 'wa-1',
    nativeId: '1',
    conversation: { source, accountId: 'a', nativeConversationId: 'd' },
    timestamp: 1,
    order: '1',
    direction,
    context: 'work',
    preview: 'Hello',
    bodyMd: 'Hello',
    abbreviated: false,
    deleted: false,
    unread: false,
    who: null,
    parentId: null,
    replyCount: 0,
    detail: null,
  };
  const sender = direction === 'outgoing' ? { kind: 'self' as const, name: null, identity: null } : row().sender;
  const record = row({ source, sender });
  for (const variant of [record, { ...record, chatMessage: message }]) {
    await show(entry(variant, false, true));
    const bar = host.querySelector<HTMLElement>('[aria-label="Message actions"]')!;
    expect(bar.nextElementSibling?.className).toMatch(/(?:chat-message|contact-conversation)__bubble/);
    expect([...bar.querySelectorAll<HTMLElement>('button .brief-icon')].map((icon) => icon.style.fontSize)).toEqual(
      Array(5).fill('14px'),
    );
  }
});

// Value: protects=a third person and a mail recipient no Contact holds preview their recorded identity on a Contact's
// conversation (messaging-polish D1); fails_when=the name stays plain text or the card names a Contact;
// seam=ConversationEntryView with fixture-shaped rows.
it('opens the no-Contact card on a group sender and a mail recipient with no Contact', async () => {
  await show(
    entry(
      row({
        source: 'whatsapp',
        sender: { kind: 'other', name: 'Luis', identity: '+15550142290' },
        parties: [party('sender', '+15550142290', { kind: 'phone', name: 'Luis' })],
        conversation: { key: 'g', name: 'Harbor Lofts Residents', kind: 'group', memberCount: 5 },
      }),
    ),
  );
  const sender = host.querySelector<HTMLElement>('.contact-conversation__sender [data-contact-profile-trigger]');
  expect(sender?.textContent).toBe('Luis');
  await act(async () => sender!.focus());
  const card = document.querySelector('[role="dialog"]');
  expect(card?.getAttribute('aria-label')).toBe('Profile for +15550142290');
  expect(card?.querySelector('.contact-profile-card__origin')?.textContent).toBe('WhatsApp · Harbor Lofts Residents');
  await show(
    entry(
      row({
        source: 'gmail',
        title: 'Lease',
        parties: [party('sender', 'ana@studio.test', { matchedHere: true }), party('cc', 'legal@hartwell.test')],
        conversation: null,
      }),
    ),
  );
  const recipient = host.querySelector('.contact-conversation__recipients [data-contact-profile-trigger]');
  expect(recipient?.textContent).toBe('legal@hartwell.test');
});
