// @vitest-environment jsdom
/**
 * A Gmail record in the reader (docs/DESIGN.md "Inbox reader";
 * polish-manuscript-red-screens): embedded beside the Inbox list the pane owns
 * the title, the sender leads the parties, To and Cc stay comma lists, "Open in Gmail" is Secondary and each
 * attachment's actions sit on its own row. On the full Content page the header
 * keeps its source line and Display title.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppleMailDetail, GmailDetail, OutlookMailDetail } from '../../../../shared/web/sourceInspection';
import type {
  ComposeAccount,
  ComposeFields,
  ComposeSession,
  ComposeStatus,
  ComposeTarget,
  MailProvider,
} from '../../../../shared/web/emailCompose';
import { clearComposeSessionsForTests, openAnswer, openAnswers } from '../../lib/composeSessions';
import { AppleMailDetailView, GmailDetailView, OutlookMailDetailView } from './MailDetail';
import { ReaderPresentationContext } from './readerPresentation';
import { ReaderSourceLinkContext, ReaderSourceLinkOwnerContext } from '../inbox/readerMailHeader';
import { setBriefForTests } from '../../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement | undefined;
let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

const detail: GmailDetail = {
  id: 'gmail:1',
  source: 'gmail',
  accountId: 'G',
  // A custom label: the compose-grant dialog names the account by its address instead (R57c).
  accountLabel: 'Work mail',
  accountAddress: 'me@example.com',
  title: 'Q3 launch sync',
  preview: 'Can we move it?',
  timestamp: Date.UTC(2026, 9, 8, 14, 33),
  context: 'personal',
  bodyMd: 'Can we move the Q3 launch sync to Thursday?',
  bodyStatus: 'ok',
  enabled: true,
  fields: [],
  labels: ['INBOX'],
  deepLinkUri: 'https://mail.google.com/mail/u/0/#all/1',
  participants: [
    { role: 'sender', name: 'Anna Lopez', address: 'anna@example.com', contact: null },
    { role: 'to', name: '', address: 'me@example.com', contact: null },
    { role: 'cc', name: 'Priya', address: 'priya@example.com', contact: null },
    { role: 'cc', name: 'Bob', address: 'bob@example.com', contact: null },
  ],
  attachments: [
    {
      id: 'att1',
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      size: 30,
      bytes: 30,
      state: 'downloaded',
      error: null,
    },
  ],
} as unknown as GmailDetail;

function render(presentation: 'page' | 'embedded', onAttachment = vi.fn(), onOpenExternal = vi.fn()): void {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  setBriefForTests({ contentMedia: async () => null, releaseContentMedia: async () => undefined });
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          ReaderPresentationContext.Provider,
          { value: presentation },
          React.createElement(GmailDetailView, { detail, onAttachment, onOpenExternal }),
        ),
      ),
    ),
  );
}

it('embedded: pane-owned subject, sender first, recipient lists, source link and file actions', () => {
  const onAttachment = vi.fn(),
    onOpenExternal = vi.fn();
  render('embedded', onAttachment, onOpenExternal);
  expect(container!.querySelector('.content-detail__header')).toBeNull();
  expect(container!.querySelector('h1, h3.content-detail__subject')).toBeNull();
  const metadata = container!.querySelector<HTMLDetailsElement>('.content-inspector__metadata')!;
  expect(metadata.open).toBe(false);
  expect(metadata.textContent).toContain('LabelsINBOX');
  const parties = container!.querySelector('.content-inspector__participants')!;
  expect(parties.querySelector(':scope > div:first-child dt')?.textContent).toBe('From');
  expect(parties.textContent).toContain('Anna');
  expect(container!.querySelector('.mail-reader__receivers')?.textContent).toContain('Priya');
  expect(container!.textContent).toContain('Bob');
  expect(container!.querySelector('.mail-reader__sender .mail-reader__avatar')?.textContent).toBe('A');
  expect(container!.querySelector('.mail-reader__receivers')?.textContent).toContain('Bob');
  expect(container!.querySelector('.mail-reader__body')).not.toBeNull();
  const open = Array.from(container!.querySelectorAll('button')).find((b) =>
    b.textContent?.startsWith('Open in Gmail'),
  )!;
  expect(open.classList.contains('brief-ui-button--secondary')).toBe(true);
  act(() => open.click());
  expect(onOpenExternal).toHaveBeenCalledWith(detail.deepLinkUri);
  // One chip per file; its states and actions are in MailAttachmentChips.test.ts.
  const file = container!.querySelector('.mail-attachment-chips li[data-attachment-id="att1"]')!;
  expect(file.querySelector('.mail-attachment-chip__name')?.textContent).toBe('report.pdf');
  expect(file.querySelector('[aria-label="File actions"]')).not.toBeNull();
});

// Value: protects=in the shared frame the selected mail's "Open in Gmail" is the frame's link and not a body button,
// and another expanded message of the thread keeps its own button (unify-inbox-reader-headers D1; inbox-conversations
// "Expanded message of a thread"); fails_when=two messages fill the frame's link, or the selected message shows the
// link twice; why_new=the frame read the link from the heading, for Gmail and Apple Mail only.
it.each([
  [true, 1, 0],
  [false, 0, 1],
])('frame link slot: owner %s draws %i link in the slot and %i button in the body', (owner, inSlot, inBody) => {
  const slot = document.createElement('span');
  document.body.append(slot);
  const onOpenExternal = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const openExternal = vi.fn(async () => undefined);
  setBriefForTests({ contentMedia: async () => null, releaseContentMedia: async () => undefined, openExternal });
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          ReaderSourceLinkContext.Provider,
          { value: slot },
          React.createElement(
            ReaderSourceLinkOwnerContext.Provider,
            { value: owner },
            React.createElement(
              ReaderPresentationContext.Provider,
              { value: 'embedded' },
              React.createElement(GmailDetailView, { detail, onAttachment: vi.fn(), onOpenExternal }),
            ),
          ),
        ),
      ),
    ),
  );
  const links = slot.querySelectorAll<HTMLButtonElement>('button.reader-source-link');
  expect(links).toHaveLength(inSlot);
  expect(container.querySelectorAll('.content-detail__open')).toHaveLength(inBody);
  const control = links[0] ?? container.querySelector<HTMLButtonElement>('.content-detail__open')!;
  expect(control.textContent).toContain('Open in Gmail');
  act(() => control.click());
  // The header link opens through the allowlisted path itself; the body button keeps the detail's callback.
  expect(openExternal.mock.calls).toEqual(owner ? [[detail.deepLinkUri]] : []);
  expect(onOpenExternal.mock.calls).toEqual(owner ? [] : [[detail.deepLinkUri]]);
  slot.remove();
});

it('page: the source line and a Display title stay', () => {
  render('page');
  const header = container!.querySelector('.content-detail__header')!;
  expect(header.classList.contains('content-detail__header--embedded')).toBe(false);
  expect(header.querySelector('h1')?.textContent).toBe('Q3 launch sync');
  expect(header.querySelector('p.muted')?.textContent).toContain('Gmail · Work mail');
});

it('offers Download for a withheld mail attachment without marking it in progress', () => {
  const onAttachment = vi.fn();
  const original = detail.attachments[0]!;
  detail.attachments[0] = { ...original, size: 25_000_000, bytes: null, state: 'on-demand' };
  try {
    render('embedded', onAttachment);
    const button = container!.querySelector<HTMLButtonElement>('button[aria-label="Download"]');
    expect(button).toBeDefined();
    expect(container!.textContent).not.toContain('Downloading…');
    act(() => button!.click());
    expect(onAttachment).toHaveBeenCalledWith('att1', 'fetch');
  } finally {
    detail.attachments[0] = original;
  }
});

// ─── Reply, Reply all and Forward (add-gmail-compose task 6.2) ───────────────
const replyFields: ComposeFields = {
  to: 'anna@example.com',
  cc: '',
  bcc: '',
  subject: 'Re: Q3 launch sync',
  markdown: '',
};
let statusListeners: ((status: ComposeStatus) => void)[] = [];
afterEach(() => {
  clearComposeSessionsForTests();
  statusListeners = [];
});

/**
 * A bridge whose main keeps one session per (kind, record) as R49 does: a reopen answers with the same session and
 * the fields its last close saved; a close answering 'unsaved' leaves the session's saved fields as they were.
 */
function composeApi(closeAnswer: 'closed' | 'unsaved' = 'closed') {
  const saved = new Map<string, ComposeFields>();
  const opened = new Set<string>();
  const sessions = new Map<string, ComposeSession>();
  return {
    composeAccounts: vi.fn(async (): Promise<ComposeAccount[]> => []),
    composeOpen: vi.fn(async (target: ComposeTarget): Promise<ComposeSession> => {
      const composeId = `c-${target.kind}`;
      const reused = opened.has(composeId);
      opened.add(composeId);
      const previous = sessions.get(composeId);
      const recordId = target.kind === 'new' || target.kind === 'resume' ? '' : target.recordId;
      const provider: MailProvider = recordId.startsWith('apple-mail:')
        ? 'apple-mail'
        : recordId.startsWith('outlook-mail:')
          ? 'outlook-mail'
          : 'gmail';
      const revision = previous?.revision ?? 1;
      const session: ComposeSession = {
        composeId,
        accountId: 'G',
        provider,
        kind: target.kind === 'resume' ? 'draft' : target.kind,
        from: 'me@example.com',
        target,
        fields: saved.get(composeId) ?? replyFields,
        revision,
        localSavedRevision: revision,
        providerSavedRevision: revision,
        capabilities: {
          newMessage: true,
          reply: true,
          replyAll: true,
          forward: true,
          editDraft: true,
          unavailableReason: null,
        },
        attachments: [],
        status: {
          composeId,
          revision,
          localSavedRevision: revision,
          providerSavedRevision: revision,
          operationId: 'op',
          state: 'saved',
        },
        reused,
      };
      sessions.set(composeId, session);
      return session;
    }),
    composeClose: vi.fn(async (_composeId: string) => {
      const current = sessions.get(_composeId)!;
      return { kind: closeAnswer, localSavedRevision: current.revision, providerSavedRevision: current.revision };
    }),
    composeAbandon: vi.fn(async () => undefined),
    composeSave: vi.fn(async (composeId: string, _revision: number, fields: ComposeFields) => {
      if (closeAnswer === 'unsaved') throw new Error('helper-unavailable');
      const current = sessions.get(composeId)!;
      const revision = current.revision + 1;
      const next = {
        ...current,
        fields,
        revision,
        localSavedRevision: revision,
        providerSavedRevision: revision,
        status: {
          ...current.status,
          revision,
          localSavedRevision: revision,
          providerSavedRevision: revision,
          state: 'saved' as const,
        },
      };
      sessions.set(composeId, next);
      saved.set(composeId, fields);
      return next;
    }),
    composeFlush: vi.fn(async (composeId: string) => sessions.get(composeId)!),
  };
}

/** Mounts the message in a fresh root, as a recycled or refreshed row does. */
async function mountMail(
  view: 'gmail' | 'apple-mail' | 'outlook-mail',
  api: ReturnType<typeof composeApi>,
  strict = false,
) {
  if (root) act(() => root!.unmount());
  container?.remove();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  setBriefForTests({
    contentMedia: async () => null,
    releaseContentMedia: async () => undefined,
    onComposeQuit: () => () => undefined,
    onComposeStatus: (fn: (status: ComposeStatus) => void) => {
      statusListeners.push(fn);
      return () => undefined;
    },
    ...api,
  });
  const element =
    view === 'gmail'
      ? React.createElement(GmailDetailView, { detail, onAttachment: vi.fn(), onOpenExternal: vi.fn() })
      : view === 'apple-mail'
        ? React.createElement(AppleMailDetailView, {
            detail: appleMail,
            onAttachment: vi.fn(),
            onOpenExternal: vi.fn(),
          })
        : React.createElement(OutlookMailDetailView, {
            detail: outlook,
            onAttachment: vi.fn(),
            onOpenExternal: vi.fn(),
          });
  const tree = React.createElement(
    MemoryRouter,
    null,
    React.createElement(ReaderPresentationContext.Provider, { value: 'embedded' }, element),
  );
  // `strict`: as Brief's renderer runs (src/renderer/src/main.tsx), effects run twice on mount.
  await act(async () => root!.render(strict ? React.createElement(React.StrictMode, null, tree) : tree));
}
/** The row leaves: collapsed, scrolled out of the virtualized thread, or remounted by Refresh. */
async function unmountMail() {
  await act(async () => root!.unmount());
  root = undefined;
}
const appleMail = {
  ...detail,
  id: 'apple-mail:1',
  source: 'apple-mail',
  mailbox: 'INBOX',
  read: true,
  flagged: false,
} as unknown as AppleMailDetail;
const composeAction = (label: string) =>
  Array.from(container!.querySelectorAll<HTMLButtonElement>('article > [role="group"] button')).find(
    (b) => b.textContent === label,
  )!;
const composers = () => Array.from(container!.querySelectorAll('article .mail-composer--inline'));
const subjectOf = (composer: Element) => composer.querySelector<HTMLInputElement>('input[name="subject"]')!;
async function typeSubject(composer: Element, value: string) {
  const input = subjectOf(composer);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

// Value: protects=a Gmail message's Reply / Reply all / Forward open inline composers for that exact record; the same
// choice again focuses its composer, a different one opens its own (R50; specs/gmail-compose "Composing from the mail
// reader"); fails_when=the placeholders stay, the composer opens elsewhere or on another target, or a second composer
// of one kind opens; why_new=add-gmail-compose 6.2; seam=brief() bridge fake
it('Gmail: Reply opens an inline composer for that message; Reply again focuses it, Forward opens its own', async () => {
  const api = composeApi();
  await mountMail('gmail', api);
  expect(container!.textContent).not.toContain('Email composition is not available yet');
  for (const label of ['Reply', 'Reply all', 'Forward']) {
    const button = composeAction(label);
    expect(button, label).toBeDefined();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBeNull();
  }
  expect(container!.querySelector('.mail-composer')).toBeNull();
  await act(async () => composeAction('Reply').click());
  expect(api.composeOpen).toHaveBeenCalledWith({ kind: 'reply', recordId: 'gmail:1' });
  const [composer] = composers();
  expect(composer?.getAttribute('aria-label')).toBe('Reply');
  // Under the message: after its body and the actions that opened it.
  const article = container!.querySelector('article')!;
  const at = (node: Element) => Array.from(article.querySelectorAll('*')).indexOf(node);
  expect(at(composer!)).toBeGreaterThan(at(article.querySelector('.mail-reader__body')!));
  expect(at(composer!)).toBeGreaterThan(at(composeAction('Reply')));

  // The same choice again focuses its composer: one composer per kind and message.
  composeAction('Reply').focus();
  await act(async () => composeAction('Reply').click());
  expect(api.composeOpen).toHaveBeenCalledTimes(1);
  expect(composers()).toHaveLength(1);
  expect(composer!.contains(document.activeElement)).toBe(true);

  // A different choice opens its own composer below.
  await act(async () => composeAction('Forward').click());
  expect(api.composeOpen).toHaveBeenLastCalledWith({ kind: 'forward', recordId: 'gmail:1' });
  expect(composers().map((c) => c.getAttribute('aria-label'))).toEqual(['Reply', 'Forward']);
});

// Value: protects=the per-message toolbar Reply in a standalone detail opens and focuses the same inline Reply composer
// as Reply below the body, and focuses it when open (improve-inbox-reply-composers task 5: the toolbar Reply did
// nothing); Apple Mail's stays disabled with its reason while unavailable; fails_when=the toolbar Reply does nothing,
// opens a second composer or session, or Apple Mail's opens one; why_new=task 5.2; seam=brief() bridge fake
it('the toolbar Reply opens the inline Reply composer, then focuses it; Apple Mail keeps it disabled', async () => {
  const api = composeApi();
  await mountMail('gmail', api);
  const toolbarReply = () => container!.querySelector<HTMLButtonElement>('.mail-message-actions [aria-label="Reply"]')!;
  expect(toolbarReply().getAttribute('aria-disabled')).toBeNull();
  await act(async () => toolbarReply().click());
  expect(api.composeOpen).toHaveBeenCalledWith({ kind: 'reply', recordId: 'gmail:1' });
  expect(composers().map((c) => c.getAttribute('aria-label'))).toEqual(['Reply']);
  // Its autoFocus is pinned in MailComposeActions.test.ts; here the second choice moves focus back into it.
  const [composer] = composers();
  toolbarReply().focus();
  await act(async () => toolbarReply().click());
  expect(api.composeOpen).toHaveBeenCalledTimes(1);
  expect(composers()).toHaveLength(1);
  expect(composer!.contains(document.activeElement)).toBe(true);

  const apple = composeApi();
  await mountMail('apple-mail', apple);
  expect(toolbarReply().getAttribute('aria-disabled')).toBe('true');
  expect(toolbarReply().title).toBe(
    'Apple Mail composition is unavailable until formatting and attachment validation passes.',
  );
  await act(async () => toolbarReply().click());
  expect(apple.composeOpen).not.toHaveBeenCalled();
  expect(composers()).toHaveLength(0);
});

/** Two hosts of one message (Inbox and Ask's live pane), side by side in one window. */
async function mountTwoHosts(api: ReturnType<typeof composeApi>) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  setBriefForTests({
    contentMedia: async () => null,
    releaseContentMedia: async () => undefined,
    onComposeQuit: () => () => undefined,
    onComposeStatus: () => () => undefined,
    ...api,
  });
  const host = (id: string) =>
    React.createElement(
      'div',
      { 'data-host': id },
      React.createElement(GmailDetailView, { detail, onAttachment: vi.fn(), onOpenExternal: vi.fn() }),
    );
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ReaderPresentationContext.Provider, { value: 'embedded' }, host('A'), host('B')),
      ),
    ),
  );
  const inHost = (id: string) => container!.querySelector<HTMLElement>(`[data-host="${id}"]`)!;
  const reply = (id: string) =>
    Array.from(inHost(id).querySelectorAll<HTMLButtonElement>('article > [role="group"] button')).find(
      (b) => b.textContent === 'Reply',
    )!;
  return { inHost, reply };
}

// Value: protects=one composer per target across hosts, in the host the user used, with its store entry kept so a
// remount restores it (task 5 review fix round 1, IMPORTANT #1); fails_when=the other host also opens the kind and
// wins the claim, or the yielding composer's end deletes the entry before any session exists; why_new=fix round 1;
// seam=brief() bridge fake
it('a choice in one host opens its composer there only, and keeps the store entry', async () => {
  const api = composeApi();
  const { inHost, reply } = await mountTwoHosts(api);
  // Host B comes second in the tree: the composer must open there, not in host A.
  await act(async () => reply('B').click());
  expect(openAnswers('gmail:1')).toEqual(['reply']);
  expect(composers()).toHaveLength(1);
  expect(inHost('B').querySelector('.mail-composer--inline')).not.toBeNull();
  expect(api.composeOpen).toHaveBeenCalledTimes(1);
  // The toolbar Reply in host A: A opens its own composer, which yields to B's; the entry stays B's.
  const toolbar = inHost('A').querySelector<HTMLButtonElement>('.mail-message-actions [aria-label="Reply"]')!;
  await act(async () => toolbar.click());
  expect(openAnswers('gmail:1')).toEqual(['reply']);
  expect(composers()).toHaveLength(1);
  expect(inHost('B').querySelector('.mail-composer--inline')!.contains(document.activeElement)).toBe(true);
  clearComposeSessionsForTests();
});

it('a composer that yields before any session exists keeps the holder its store entry', async () => {
  const api = composeApi();
  const { inHost } = await mountTwoHosts(api);
  // A choice with no control (both hosts take it): both mount a composer, the second yields at once.
  await act(async () => openAnswer('gmail:1', 'reply'));
  expect(openAnswers('gmail:1')).toEqual(['reply']);
  expect(composers()).toHaveLength(1);
  expect(inHost('A').querySelector('.mail-composer--inline')).not.toBeNull();
  clearComposeSessionsForTests();
});

// Value: protects=a reader message of an account without the compose grant names that account in the grant dialog,
// and a grant opens the reply; fails_when=the dialog cannot name the account before any session, or asks for another
// one; why_new=add-gmail-compose 6.3 (spec "Account connected before this change"); seam=brief() bridge fake
it('Gmail: Reply on an account that cannot send asks to enable sending for it, then opens the reply', async () => {
  const api = {
    ...composeApi(),
    enableMailSending: vi.fn(async () => ({ allowed: true })),
  };
  api.composeOpen.mockImplementationOnce(async () => {
    throw new Error('compose-not-allowed');
  });
  await mountMail('gmail', api);
  await act(async () => composeAction('Reply').click());
  const dialog = document.body.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain('Sending from Brief needs permission for me@example.com.');
  expect(composers()).toHaveLength(0);
  const enable = Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent === 'Enable sending')!;
  await act(async () => enable.click());
  expect(api.enableMailSending).toHaveBeenCalledWith('G');
  expect(api.composeOpen).toHaveBeenCalledTimes(2);
  expect(composers().map((c) => c.getAttribute('aria-label'))).toEqual(['Reply']);
});

// Value: protects=closing a reader composer frees the message for its next choice, which opens on that choice's
// target; fails_when=the closed composer stays mounted, or the next choice reopens the earlier kind;
// why_new=add-gmail-compose 6.2; seam=brief() bridge fake
it('Gmail: after Close, Forward opens its own composer on the same message', async () => {
  const api = composeApi();
  await mountMail('gmail', api);
  await act(async () => composeAction('Reply all').click());
  expect(api.composeOpen).toHaveBeenLastCalledWith({ kind: 'reply-all', recordId: 'gmail:1' });
  const close = Array.from(container!.querySelectorAll<HTMLButtonElement>('.mail-composer button')).find(
    (b) => b.textContent === 'Close',
  )!;
  await act(async () => close.click());
  expect(api.composeClose).toHaveBeenCalledWith('c-reply-all');
  expect(container!.querySelector('.mail-composer')).toBeNull();
  await act(async () => composeAction('Forward').click());
  expect(api.composeOpen).toHaveBeenLastCalledWith({ kind: 'forward', recordId: 'gmail:1' });
  expect(container!.querySelector('.mail-composer')?.getAttribute('aria-label')).toBe('Forward');
});

// Value: protects=R49, a composer survives its row being collapsed, recycled or refreshed: the row reopens it on the
// same session with its text, without taking focus, and Reply again focuses it rather than starting a second draft;
// a deliberate Close ends it for good; fails_when=a remounted row loses the composer or its text, opens a second
// session, steals focus, or brings back a closed composer; why_new=task 6.2 fix round 1 (R49); seam=brief() bridge fake
it('Gmail: a composer survives its row unmounting and reopens on the same session with its text', async () => {
  const api = composeApi();
  await mountMail('gmail', api);
  await act(async () => composeAction('Reply').click());
  await typeSubject(composers()[0]!, 'Thursday works');
  await unmountMail();
  expect(api.composeSave).toHaveBeenCalledWith('c-reply', 1, expect.objectContaining({ subject: 'Thursday works' }));

  await mountMail('gmail', api);
  const [restored] = composers();
  expect(restored?.getAttribute('aria-label')).toBe('Reply');
  expect(api.composeOpen).toHaveBeenCalledTimes(2);
  expect(api.composeOpen).toHaveBeenLastCalledWith({ kind: 'reply', recordId: 'gmail:1' });
  expect(subjectOf(restored!).value).toBe('Thursday works');
  expect(restored!.contains(document.activeElement)).toBe(false);

  // Reply again focuses the restored composer: no second open, so no second draft.
  await act(async () => composeAction('Reply').click());
  expect(api.composeOpen).toHaveBeenCalledTimes(2);
  expect(composers()).toHaveLength(1);

  // A deliberate Close ends it: the next mount shows no composer.
  const close = Array.from(restored!.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent === 'Close',
  )!;
  await act(async () => close.click());
  await unmountMail();
  await mountMail('gmail', api);
  expect(composers()).toHaveLength(0);
  expect(api.composeOpen).toHaveBeenCalledTimes(2);
});

// Value: protects=R49, the text an unmount could not save is not lost: the reopened composer starts from it and saves
// it; fails_when=the remounted composer shows only what Gmail last saved; why_new=task 6.2 fix round 1 (R49);
// seam=brief() bridge fake (close answers 'unsaved')
it('Gmail: text whose unmount save failed comes back in the reopened composer', async () => {
  const api = composeApi('unsaved');
  await mountMail('gmail', api);
  await act(async () => composeAction('Forward').click());
  await typeSubject(composers()[0]!, 'FYI, see below');
  await unmountMail();
  await mountMail('gmail', api);
  const [restored] = composers();
  expect(restored?.getAttribute('aria-label')).toBe('Forward');
  expect(subjectOf(restored!).value).toBe('FYI, see below');
});

// Value: protects=a composer whose send is under way when its row unmounts is not reopened empty afterwards;
// fails_when=the row brings back a composer for a message already being sent; why_new=task 6.2 fix round 1 (R49);
// seam=brief() bridge fake and its status events
it.each([
  ['its Undo window', { state: 'undo', sendsAt: 1, attemptId: 'attempt' }],
  // Fix round 2 (N3): a send whose outcome is unknown may have gone; nothing reopens and no text is kept.
  ['an unknown send outcome', { state: 'unknown', operation: 'send' }],
] as const)('Gmail: a composer unmounted during %s is not reopened', async (_label, state) => {
  const api = composeApi();
  await mountMail('gmail', api);
  await act(async () => composeAction('Reply').click());
  await act(async () =>
    statusListeners.forEach((fn) =>
      fn({
        composeId: 'c-reply',
        revision: 1,
        localSavedRevision: 1,
        providerSavedRevision: 1,
        operationId: 'op',
        ...state,
      } as ComposeStatus),
    ),
  );
  await unmountMail();
  await mountMail('gmail', api);
  expect(composers()).toHaveLength(0);
});

// Value: protects=R54, Brief's renderer runs under React's StrictMode, whose effect re-run opens a composer twice: the
// first open's late answer must not abandon the session main continued for the second, so saves reach a live session
// (Brief-Dev's every inline Reply); fails_when=the composer holds a session its first open abandoned;
// why_new=task 6.2 fix round 2 (N1); seam=brief() bridge fake answering the same composeId, reused the second time
it('Gmail: under StrictMode an inline Reply keeps its one session; Close saves to it', async () => {
  const api = composeApi();
  await mountMail('gmail', api, true);
  await act(async () => composeAction('Reply').click());
  await act(async () => undefined);
  expect(api.composeOpen.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(api.composeAbandon).not.toHaveBeenCalled();
  expect(composers()).toHaveLength(1);
  await typeSubject(composers()[0]!, 'Thursday works');
  const close = Array.from(composers()[0]!.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent === 'Close',
  )!;
  await act(async () => close.click());
  expect(api.composeSave).toHaveBeenCalledWith('c-reply', 1, expect.objectContaining({ subject: 'Thursday works' }));
  expect(api.composeAbandon).not.toHaveBeenCalled();
});

// An explicitly enabled fixture account exercises the shared composer; production remains capability-gated.
it('Apple Mail: an explicitly enabled account opens the shared composer', async () => {
  const api = composeApi();
  api.composeAccounts.mockResolvedValue([{ accountId: 'G', address: 'me@example.com', provider: 'apple-mail' }]);
  await mountMail('apple-mail', api);
  for (const label of ['Reply', 'Reply all', 'Forward']) {
    const button = composeAction(label);
    expect(button.disabled, label).toBe(false);
  }
  await act(async () => composeAction('Reply').click());
  expect(api.composeOpen).toHaveBeenCalledWith({ kind: 'reply', recordId: 'apple-mail:1' });
  expect(composers()[0]?.textContent).toContain('Apple Mail');
});

// ─── Outlook Mail (add-microsoft-outlook-mail task 10.2) ─────────────────────
const outlook: OutlookMailDetail = {
  id: 'outlook-mail:1',
  source: 'outlook-mail',
  accountId: 'O',
  accountLabel: 'me@contoso.example',
  title: 'Quarterly plan',
  preview: 'The plan is attached.',
  timestamp: Date.UTC(2026, 9, 8, 14, 33),
  context: 'work',
  bodyMd: 'The **plan** is attached.',
  bodyStatus: 'ok',
  bodyFormat: 'html',
  enabled: true,
  retained: false,
  fields: [{ label: 'Conversation', value: 'conv-1' }],
  folder: 'Inbox',
  read: true,
  flagged: true,
  categories: ['Clients'],
  deepLinkUri: 'https://outlook.office.com/mail/1',
  participants: [
    { role: 'sender', name: 'Ana Ruiz', address: 'ana@contoso.example', contact: null },
    { role: 'to', name: 'Bo', address: 'bo@contoso.example', contact: null },
    { role: 'to', name: '', address: 'me@contoso.example', contact: null },
    { role: 'cc', name: 'Di', address: 'di@contoso.example', contact: null },
  ],
  attachments: [
    {
      id: 'o-pdf',
      kind: 'file',
      filename: 'plan.pdf',
      mimeType: 'application/pdf',
      size: 30,
      bytes: 30,
      state: 'downloaded',
      error: null,
      link: null,
    },
    {
      id: 'o-mail',
      kind: 'item',
      filename: 'Earlier thread',
      mimeType: 'message/rfc822',
      size: 90,
      bytes: null,
      state: 'pending',
      error: null,
      link: null,
    },
    {
      id: 'o-link',
      kind: 'reference',
      filename: 'Plan on SharePoint',
      mimeType: 'application/octet-stream',
      size: null,
      bytes: null,
      state: 'missing',
      error: 'outlook-cloud-link',
      link: 'https://contoso.sharepoint.com/plan',
    },
    {
      id: 'o-plain',
      kind: 'reference',
      filename: 'Plain link',
      mimeType: 'application/octet-stream',
      size: null,
      bytes: null,
      state: 'missing',
      error: 'outlook-cloud-link',
      link: 'http://intranet.example/plan',
    },
  ],
};

function renderOutlook(onAttachment = vi.fn(), onOpenExternal = vi.fn(), setRecordRead = vi.fn(async () => undefined)) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  setBriefForTests({ contentMedia: async () => null, releaseContentMedia: async () => undefined, setRecordRead });
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          ReaderPresentationContext.Provider,
          { value: 'page' },
          React.createElement(OutlookMailDetailView, { detail: outlook, onAttachment, onOpenExternal }),
        ),
      ),
    ),
  );
  return { onAttachment, onOpenExternal, setRecordRead };
}
const buttons = () => Array.from(container!.querySelectorAll('button'));

it('Outlook: subject first, sender row, grouped To and Cc, then the Markdown body', () => {
  renderOutlook();
  const article = container!.querySelector('article')!;
  expect(container!.querySelector('.content-detail__header h1')?.textContent).toBe('Quarterly plan');
  // The subject leads, then the parties, then the body.
  const order = ['.content-detail__header', '.mail-reader__envelope', '.mail-reader__body'].map((s) =>
    Array.from(article.querySelectorAll('*')).indexOf(article.querySelector(s)!),
  );
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(container!.querySelector('.mail-reader__sender')?.textContent).toContain('Ana Ruiz');
  const receivers = container!.querySelector('.mail-reader__receivers')!;
  expect(receivers.textContent).toContain('Bo');
  expect(receivers.textContent).toContain('me@contoso.example');
  expect(receivers.textContent).toContain('Di');
  expect(container!.querySelector('.mail-reader__body strong')?.textContent).toBe('plan');
});

it('Outlook: the PDF and the attached email are filename buttons with their states; a cloud link opens only when https', () => {
  const { onAttachment, onOpenExternal } = renderOutlook();
  const files = Array.from(container!.querySelectorAll('.mail-reader__files .mail-attachment-chips li'));
  expect(files.map((li) => li.querySelector('.mail-attachment-chip__name')?.textContent)).toEqual([
    expect.stringContaining('plan.pdf'),
    expect.stringContaining('Earlier thread'),
  ]);
  expect(files[0]!.querySelector('[aria-label="File actions"]')).not.toBeNull();
  act(() => files[1]!.querySelector<HTMLButtonElement>('[aria-label="Cancel download"]')!.click());
  expect(onAttachment).toHaveBeenCalledWith('o-mail', 'cancel');
  // Cloud links: a name and Open, never a download or Retry.
  const links = container!.querySelector('[aria-label="Links"]')!;
  expect(links.textContent).toContain('Plan on SharePoint');
  expect(links.textContent).toContain('Plain link');
  expect(links.textContent).not.toMatch(/Retry|download/i);
  const open = Array.from(links.querySelectorAll('button'));
  expect(open.map((b) => b.textContent)).toEqual(['Open']);
  act(() => open[0]!.click());
  expect(onOpenExternal).toHaveBeenCalledWith('https://contoso.sharepoint.com/plan');
  expect(onOpenExternal).not.toHaveBeenCalledWith('http://intranet.example/plan');
});

it('Outlook: Open in Outlook opens its web link; compose actions are available and no management menu shows', async () => {
  const { onOpenExternal, setRecordRead } = renderOutlook();
  const openInOutlook = buttons().find((b) => b.textContent?.startsWith('Open in Outlook'))!;
  act(() => openInOutlook.click());
  expect(onOpenExternal).toHaveBeenCalledWith('https://outlook.office.com/mail/1');
  // The message Star is the functional exact-message star, not a placeholder.
  const star = container!.querySelector('[aria-label="Star"]')!;
  expect(star.getAttribute('aria-disabled')).toBeNull();
  expect(star.getAttribute('aria-pressed')).toBe('false');
  for (const label of ['Reply', 'Reply all', 'Forward'])
    expect(
      buttons()
        .filter((b) => b.textContent === label || b.getAttribute('aria-label') === label)
        .some((b) => b.getAttribute('aria-disabled') !== 'true' && !b.disabled),
      label,
    ).toBe(true);
  expect(container!.querySelector('[aria-label="Show more"]')).toBeNull();
  await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Mark unread"]')!.click());
  expect(setRecordRead).toHaveBeenCalledWith('outlook-mail:1', false);
});

it('Outlook: a non-https web link offers no Open in Outlook', () => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  setBriefForTests({ contentMedia: async () => null, releaseContentMedia: async () => undefined });
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(OutlookMailDetailView, {
          detail: { ...outlook, deepLinkUri: 'http://outlook.example/1' },
          onAttachment: vi.fn(),
          onOpenExternal: vi.fn(),
        }),
      ),
    ),
  );
  expect(buttons().some((b) => b.textContent?.startsWith('Open in Outlook'))).toBe(false);
});

// Value: protects=a kept Outlook message reads as retained from a disconnected account and offers nothing that imports
// (specs/content-inspection "Retained after Disconnect"), while a paused (cancelled) account's message, also not
// enabled, does not; fails_when=the marker is missing, shows on a connected or paused account's message, or a
// Retry/Reimport stays enabled; why_new=add-microsoft-outlook-mail 12.1 review (rounds 1 and 2); seam=none
it('Outlook: only a message kept by a keep Disconnect is marked retained, with no import action', () => {
  const show = (enabled: boolean, retained: boolean) => {
    if (root) act(() => root!.unmount());
    container?.remove();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    setBriefForTests({ contentMedia: async () => null, releaseContentMedia: async () => undefined });
    act(() =>
      root!.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(OutlookMailDetailView, {
            detail: {
              ...outlook,
              enabled,
              retained,
              attachments: [{ ...outlook.attachments[0]!, id: 'o-failed', state: 'failed', error: 'x' }],
            },
            onAttachment: vi.fn(),
            onOpenExternal: vi.fn(),
          }),
        ),
      ),
    );
  };
  show(true, false);
  expect(container!.querySelector('[data-testid="outlook-retained"]')).toBeNull();
  // Paused by Cancel: not enabled, but still connected (Connect resumes it), so not retained.
  show(false, false);
  expect(container!.querySelector('[data-testid="outlook-retained"]')).toBeNull();
  show(false, true);
  expect(container!.querySelector('[data-testid="outlook-retained"]')?.textContent).toBe(
    'Retained from a disconnected account. Brief imports nothing more for it.',
  );
  // The one rule for "no import action", as e2e/outlook-mail.spec.ts applies it: no enabled button that would import.
  expect(buttons().filter((b) => /retry|reimport|import|connect/i.test(b.textContent ?? '') && !b.disabled)).toEqual(
    [],
  );
});

// native-email-rendering D11a, D12: the original view in a full reader; Markdown elsewhere and for a text body.
async function renderOriginal(
  bodyMode: 'original' | 'markdown' | undefined,
  original: { html: string; grant: string; frameName: string; inlineAttachmentIds: string[] } | null,
  overrides: Partial<GmailDetail> = {},
): Promise<ReturnType<typeof vi.fn>> {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const emailOriginal = vi.fn(async () => original);
  setBriefForTests({
    contentMedia: async () => null,
    releaseContentMedia: async () => undefined,
    emailOriginal,
    releaseEmailOriginal: async () => undefined,
  } as never);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(GmailDetailView, {
          detail: { ...detail, ...overrides },
          onAttachment: vi.fn(),
          onOpenExternal: vi.fn(),
          bodyMode,
        }),
      ),
    ),
  );
  await act(async () => new Promise((r) => setTimeout(r, 20)));
  return emailOriginal;
}
const ORIGINAL = {
  html: '<!doctype html><p>Designed</p>',
  grant: 'a'.repeat(64),
  frameName: 'brief-email-test',
  inlineAttachmentIds: [],
};

it('a full reader shows an HTML body in the original view', async () => {
  const called = await renderOriginal('original', ORIGINAL);
  expect(called).toHaveBeenCalledWith('gmail:1');
  expect(container!.querySelector('iframe[sandbox="allow-same-origin"]')).not.toBeNull();
  expect(container!.querySelector('[data-testid="content-body-md"]')).toBeNull();
});

it('the default and a text body keep the Markdown body', async () => {
  const notCalled = await renderOriginal(undefined, ORIGINAL);
  expect(notCalled).not.toHaveBeenCalled();
  expect(container!.querySelector('[data-testid="content-body-md"]')?.textContent).toContain('Q3 launch sync');
  act(() => root!.unmount());
  container!.remove();
  await renderOriginal('original', null);
  expect(container!.querySelector('iframe')).toBeNull();
  expect(container!.querySelector('[data-testid="content-body-md"]')).not.toBeNull();
});

it('not-downloaded shows its notice and asks for no original view', async () => {
  const called = await renderOriginal('original', ORIGINAL, { bodyStatus: 'not-downloaded', bodyMd: null });
  expect(called).not.toHaveBeenCalled();
  expect(container!.querySelector('[data-testid="content-body-notice-not-downloaded"]')).not.toBeNull();
});

it('partial shows the frame and keeps the partial notice', async () => {
  await renderOriginal('original', ORIGINAL, { bodyStatus: 'partial' });
  expect(container!.querySelector('[data-testid="content-body-notice-partial"]')).not.toBeNull();
  expect(container!.querySelector('iframe')).not.toBeNull();
});

// preserve-source-formatting 4.3: the Markdown body reads the stored body by its format.
it('the Markdown body shows a text body as typed and an HTML body as Markdown', async () => {
  await renderOriginal('markdown', null, { bodyFormat: 'text', bodyMd: 'Thanks,\nAna\n--' });
  const body = container!.querySelector('[data-testid="content-body-md"]')!;
  expect(body.querySelector('h2')).toBeNull();
  expect(body.textContent).toContain('--');
  act(() => root!.unmount());
  container!.remove();
  await renderOriginal('markdown', null, { bodyFormat: 'html', bodyMd: '**bold**' });
  expect(container!.querySelector('[data-testid="content-body-md"] strong')?.textContent).toBe('bold');
});
