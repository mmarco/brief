// @vitest-environment jsdom
import { it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  DisconnectDialog,
  SAVED_CHAT_NOTICE,
  browserProviderOf,
  disconnectDialogCopy,
  type RetentionChoice,
  type RetentionSource,
} from './DisconnectDialog';
import { BRAND_SOURCES } from '../../../shared/web/sourceBrands.js';
import { BROWSER_DISCONNECT_NOTE, type BrowserProvider } from '../../../shared/web/browserSession.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, container: HTMLDivElement;
function mount(
  props: Partial<React.ComponentProps<typeof DisconnectDialog>> & {
    onConfirm?: (c: RetentionChoice) => void;
    onCancel?: () => void;
  },
) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const render = (over: typeof props = {}): void =>
    act(() =>
      root!.render(
        React.createElement(DisconnectDialog, {
          source: 'imessage',
          label: 'iMessage',
          mode: 'disconnect',
          pending: false,
          onConfirm: () => {},
          onCancel: () => {},
          ...props,
          ...over,
        }),
      ),
    );
  render();
  return render;
}
const button = (text: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === text)!;
const toggle = () => container.querySelector<HTMLInputElement>('[data-testid="delete-imported-data"]')!;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

it('opens with deletion off, keeps by default, and shows the saved-chat notice only once deletion is chosen', () => {
  const onConfirm = vi.fn();
  mount({ onConfirm });
  expect(toggle().checked).toBe(false);
  expect(container.textContent).not.toContain(SAVED_CHAT_NOTICE);
  expect(container.textContent).toContain('Messages on this Mac are not changed');
  act(() => button('Disconnect').click());
  expect(onConfirm).toHaveBeenLastCalledWith('keep');
  act(() => toggle().click());
  expect(container.textContent).toContain(SAVED_CHAT_NOTICE);
  act(() => button('Disconnect and delete').click());
  expect(onConfirm).toHaveBeenLastCalledWith('delete');
});

it('cancels by button or Escape, focuses Cancel, and a fresh dialog starts with deletion off again', () => {
  const onCancel = vi.fn();
  mount({ onCancel });
  expect(document.activeElement?.textContent).toBe('Cancel');
  act(() => toggle().click());
  act(() => button('Cancel').click());
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(onCancel).toHaveBeenCalledTimes(2);
  act(() => root!.unmount());
  container.remove();
  mount({});
  expect(toggle().checked).toBe(false);
});

it('blocks duplicate clicks and Escape while a request is pending', () => {
  const onConfirm = vi.fn(),
    onCancel = vi.fn();
  mount({ onConfirm, onCancel, pending: true });
  expect(button('Working…').disabled).toBe(true);
  expect(button('Cancel').disabled).toBe(true);
  expect(toggle().disabled).toBe(true);
  act(() => button('Working…').click());
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(onConfirm).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
});

it('deleting retained data always states the notice and never offers a keep choice', () => {
  const onConfirm = vi.fn();
  mount({ mode: 'delete', source: 'gmail', label: 'Gmail', onConfirm });
  expect(container.querySelector('[data-testid="delete-imported-data"]')).toBeNull();
  expect(container.textContent).toContain('Delete imported Gmail data?');
  expect(container.textContent).toContain(SAVED_CHAT_NOTICE);
  act(() => button('Delete imported data').click());
  expect(onConfirm).toHaveBeenCalledWith('delete');
});

it('names all four Google sources and the account from any row, with one deletion choice', () => {
  const onConfirm = vi.fn();
  for (const source of ['gmail', 'google-calendar', 'google-contacts'] as const) {
    mount({
      source,
      label: source === 'gmail' ? 'Gmail' : source === 'google-calendar' ? 'Google Calendar' : 'Google Contacts',
      account: 'me@example.com',
      onConfirm,
    });
    expect(container.querySelector('h2')!.textContent).toBe(
      'Disconnect Gmail, Google Calendar, Google Contacts and Google Drive for me@example.com?',
    );
    expect(container.textContent).toContain(
      "This Google account's Gmail, Google Calendar, Google Contacts and Google Drive stop.",
    );
    expect(container.textContent).toContain('Other Google accounts keep importing');
    expect(toggle().checked).toBe(false);
    act(() => toggle().click());
    expect(container.textContent).toContain('Google Calendar events');
    expect(container.textContent).toContain(SAVED_CHAT_NOTICE);
    act(() => root!.unmount());
    container.remove();
  }
});

it("deletes one Google account's Google Calendar data alone, saying its Gmail and other accounts stay", () => {
  expect(disconnectDialogCopy('google-calendar', 'Google Calendar', 'delete', 'me@work.com')).toMatchObject({
    title: 'Delete imported Google Calendar data for me@work.com?',
    removes: expect.stringContaining("me@work.com's imported Google Calendar events"),
  });
  expect(disconnectDialogCopy('google-calendar', 'Google Calendar', 'delete').removes).toContain(
    "Gmail messages, Google Contacts cards, Google Drive file details and other Google accounts' data stay",
  );
  expect(disconnectDialogCopy('gmail', 'Gmail', 'delete').removes).toContain(
    "Google Calendar events, Google Contacts cards, Google Drive file details and other Google accounts' data stay",
  );
  expect(disconnectDialogCopy('google-contacts', 'Google Contacts', 'delete').removes).toContain(
    'Your contacts at Google are not changed',
  );
});

it('with two Google accounts, names only the chosen one, starts with deletion off and shows the notice before deleting', () => {
  const onConfirm = vi.fn();
  mount({ source: 'gmail', label: 'Gmail', account: 'me@work.com', onConfirm });
  expect(container.querySelector('h2')!.textContent).toBe(
    'Disconnect Gmail, Google Calendar, Google Contacts and Google Drive for me@work.com?',
  );
  expect(container.textContent).toContain('Brief does not sign you out of Google.');
  expect(container.textContent).not.toContain('me@gmail.com');
  expect(toggle().checked).toBe(false);
  expect(container.textContent).not.toContain(SAVED_CHAT_NOTICE);
  act(() => toggle().click());
  expect(container.textContent).toContain("me@work.com's imported Gmail messages");
  expect(container.textContent).toContain(SAVED_CHAT_NOTICE);
  act(() => button('Disconnect and delete').click());
  expect(onConfirm).toHaveBeenLastCalledWith('delete');
});

it('WhatsApp: Disconnect names the number, says the phone can still list Brief under Linked devices, and other accounts keep importing', () => {
  const copy = disconnectDialogCopy('whatsapp', 'WhatsApp', 'disconnect', '+14155552699');
  expect(copy.title).toBe('Disconnect WhatsApp for +14155552699?');
  expect(copy.stop).toMatch(/Brief does not unlink itself/);
  expect(copy.stop).toMatch(/Linked devices/);
  expect(copy.stop).toMatch(/Other accounts keep importing/);
  expect(copy.stop).not.toMatch(/helper store/);
  expect(disconnectDialogCopy('whatsapp', 'WhatsApp', 'delete', '+14155552699').removes).toMatch(/downloaded media/);
});

it('Slack: Disconnect names the workspace, and other workspaces keep importing', () => {
  const copy = disconnectDialogCopy('slack', 'Slack', 'disconnect', 'Acme');
  expect(copy.title).toBe('Disconnect Slack for Acme?');
  expect(copy.stop).toBe(
    `Brief stops importing Slack for Acme. Other accounts keep importing. ${BROWSER_DISCONNECT_NOTE.slack.text}`,
  );
  expect(disconnectDialogCopy('slack', 'Slack', 'delete', 'Acme').removes).toMatch(/downloaded files/);
});

it("disconnects a Google Drive account with its Google account's group title (one-owner-for-sync-lanes)", () => {
  const drive = disconnectDialogCopy('google-drive', 'Google Drive', 'disconnect', 'me@example.com');
  const gmail = disconnectDialogCopy('gmail', 'Gmail', 'disconnect', 'me@example.com');
  expect({ title: drive.title, removes: drive.removes }).toEqual({ title: gmail.title, removes: gmail.removes });
  expect(disconnectDialogCopy('google-drive', 'Google Drive', 'disconnect', 'me@example.com').title).toBe(
    'Disconnect Gmail, Google Calendar, Google Contacts and Google Drive for me@example.com?',
  );
});

const PROVIDER_PAGE: Record<BrowserProvider, { link: string; url: string }> = {
  google: { link: 'Open Google’s device list', url: 'https://myaccount.google.com/device-activity' },
  microsoft: { link: 'Open Microsoft’s sign-in list', url: 'https://mysignins.microsoft.com/' },
  slack: { link: 'Open Slack’s account settings', url: 'https://slack.com/account/settings' },
  whatsapp: { link: 'Open WhatsApp Help', url: 'https://faq.whatsapp.com/' },
  apple: { link: 'Open your Apple Account', url: 'https://account.apple.com/' },
};
const BROWSER_SOURCES = BRAND_SOURCES.filter((source) => browserProviderOf(source) !== undefined);

// Value: protects=every browser-session source's Disconnect says Brief ends nothing at the provider and links the
// provider's own page through onRevoke, with no OAuth-era text (browser-session-sources "Disconnect removes the
// provider's site data", D11); fails_when=a browser source shows an earlier stop text, misses the provider page or
// opens another address; why_new=owner decision 2026-12-08 (removal review 17.13); seam=onRevoke
it.each(BROWSER_SOURCES.map((source) => [source, browserProviderOf(source)!] as const))(
  '%s: Disconnect says the %s browser copy and links its provider page',
  (source, provider) => {
    const onRevoke = vi.fn();
    mount({ source, label: source, account: 'me@example.com', onRevoke });
    const note = BROWSER_DISCONNECT_NOTE[provider];
    expect(container.textContent).toContain(note.text);
    expect(container.textContent).not.toMatch(/access token|Microsoft account page|My Apps|helper store|stays granted/);
    expect(container.querySelector('[data-testid="revoke-microsoft-access"]')).toBeNull();
    const link = container.querySelector<HTMLButtonElement>('[data-testid="browser-provider-page"]')!;
    expect(link.tagName).toBe('BUTTON');
    expect(link.textContent).toBe(PROVIDER_PAGE[provider].link);
    expect(container.querySelector('a[href]')).toBeNull();
    act(() => link.click());
    expect(onRevoke).toHaveBeenCalledWith(PROVIDER_PAGE[provider].url);
    expect(toggle().checked).toBe(false);
  },
);

it('every browser provider has a note, a link label and an https page', () => {
  expect(new Set(BROWSER_SOURCES.map((source) => browserProviderOf(source)))).toEqual(
    new Set(Object.keys(PROVIDER_PAGE)),
  );
  for (const [provider, page] of Object.entries(PROVIDER_PAGE))
    expect(BROWSER_DISCONNECT_NOTE[provider as BrowserProvider]).toEqual({ text: expect.any(String), ...page });
});

it.each(['imessage', 'obsidian'] as const satisfies readonly RetentionSource[])(
  '%s is not a browser source: it keeps its own stop text and has no provider page',
  (source) => {
    mount({ source, label: source, onRevoke: vi.fn() });
    expect(browserProviderOf(source)).toBeUndefined();
    expect(container.textContent).toContain(disconnectDialogCopy(source, source).stop);
    expect(container.querySelector('[data-testid="browser-provider-page"]')).toBeNull();
  },
);

it('offers no provider page in delete mode or without onRevoke', () => {
  mount({ source: 'outlook-mail', label: 'Outlook Mail', mode: 'delete', onRevoke: vi.fn() });
  expect(container.querySelector('[data-testid="browser-provider-page"]')).toBeNull();
  act(() => root?.unmount());
  container.remove();
  mount({ source: 'outlook-mail', label: 'Outlook Mail' });
  expect(container.querySelector('[data-testid="browser-provider-page"]')).toBeNull();
});

// Value: protects=the account Delete names the retained versions and Ask evidence it erases (source-disconnect-retention);
// fails_when=the notice still says saved chats keep copies; seam=the exported copy constant.
it('states the exact retained-evidence notice before an account Delete', () => {
  expect(SAVED_CHAT_NOTICE).toBe(
    'All retained source versions and Ask source evidence in this scope will be deleted. Saved questions and answers remain; citations will show Deleted from Brief.',
  );
});
