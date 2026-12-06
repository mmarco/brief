// @vitest-environment jsdom
import { it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DisconnectDialog, SAVED_CHAT_NOTICE, disconnectDialogCopy, type RetentionChoice } from './DisconnectDialog';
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
  expect(disconnectDialogCopy('gmail', 'Gmail').stop).toMatch(/revoking its access token/);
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
    expect(container.textContent).toContain('share its sign-in, so all four stop');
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
  expect(container.textContent).toContain('Brief signs out of Google for me@work.com');
  expect(container.textContent).not.toContain('me@gmail.com');
  expect(toggle().checked).toBe(false);
  expect(container.textContent).not.toContain(SAVED_CHAT_NOTICE);
  act(() => toggle().click());
  expect(container.textContent).toContain("me@work.com's imported Gmail messages");
  expect(container.textContent).toContain(SAVED_CHAT_NOTICE);
  act(() => button('Disconnect and delete').click());
  expect(onConfirm).toHaveBeenLastCalledWith('delete');
});

it('WhatsApp: Disconnect names the number, says the device leaves Linked devices, and other numbers keep importing', () => {
  const copy = disconnectDialogCopy('whatsapp', 'WhatsApp', 'disconnect', '+14155552699');
  expect(copy.title).toBe('Disconnect WhatsApp for +14155552699?');
  expect(copy.stop).toMatch(/Linked devices/);
  expect(copy.stop).toMatch(/other numbers keep importing/);
  expect(disconnectDialogCopy('whatsapp', 'WhatsApp', 'delete', '+14155552699').removes).toMatch(/downloaded media/);
});

it("Slack: Disconnect names the workspace, signs Brief's session out, deletes the helper store, and other workspaces keep importing", () => {
  const copy = disconnectDialogCopy('slack', 'Slack', 'disconnect', 'Acme', { slackSignsOut: true });
  expect(copy.title).toBe('Disconnect Slack for Acme?');
  expect(copy.stop).toMatch(/sign its own session out of Acme/);
  expect(copy.stop).toMatch(/helper store/);
  expect(copy.stop).toMatch(/other workspaces keep importing/);
  expect(copy.stop).not.toMatch(/Google/);
  expect(disconnectDialogCopy('slack', 'Slack', 'delete', 'Acme').removes).toMatch(/downloaded files/);
});

// Value: protects=the Disconnect confirmation for a pasted Slack session says the browser stays signed in instead of promising a sign-out Brief never sends (D121); fails_when=the copy ignores the session's origin; why_new=the copy always claimed a sign-out; seam=none
it('Slack: a pasted session is forgotten, not signed out, and the copy says the browser stays signed in', () => {
  const pasted = disconnectDialogCopy('slack', 'Slack', 'disconnect', 'Acme', { slackSignsOut: false });
  expect(pasted.stop).toMatch(/session you pasted for Acme/);
  expect(pasted.stop).toMatch(/does not sign that session out, so your browser stays signed in/);
  expect(pasted.stop).not.toMatch(/asks Slack to sign/);
  expect(pasted.stop).toMatch(/helper store/);
  expect(pasted.stop).toMatch(/other workspaces keep importing/);
  // Not known yet: true for either origin.
  const unknown = disconnectDialogCopy('slack', 'Slack', 'disconnect', 'Acme', { slackSignsOut: null });
  expect(unknown.stop).toMatch(
    /opened in its own window is signed out; one you pasted from your browser stays signed in/,
  );
  expect(disconnectDialogCopy('slack', 'Slack', 'disconnect', 'Acme')).toEqual(unknown);
});

it("disconnects a Google Drive account with its Google account's group copy (one-owner-for-sync-lanes)", () => {
  expect(disconnectDialogCopy('google-drive', 'Google Drive', 'disconnect', 'me@example.com')).toEqual(
    disconnectDialogCopy('gmail', 'Gmail', 'disconnect', 'me@example.com'),
  );
  expect(disconnectDialogCopy('google-drive', 'Google Drive', 'disconnect', 'me@example.com').title).toBe(
    'Disconnect Gmail, Google Calendar, Google Contacts and Google Drive for me@example.com?',
  );
});

// Value: protects=a Microsoft Disconnect says where to remove Brief's access at Microsoft, per account type, through a
// button that hands the address to main (specs/microsoft-accounts "Disconnect"); fails_when=the link is missing, names
// the wrong page, navigates the window, or the deletion switch starts on; why_new=add-microsoft-outlook-mail 9.3; seam=onRevoke
it.each([
  [
    'personal',
    'https://account.live.com/consent/Manage',
    "Brief does not change anything at Microsoft; you can remove Brief's access on your Microsoft account page.",
  ],
  [
    'work',
    'https://myapps.microsoft.com',
    "Brief does not change anything at Microsoft; you can remove Brief's access on your organization's My Apps page.",
  ],
] as const)(
  "Outlook Mail (%s): says Brief changes nothing at Microsoft and links Remove Brief's access",
  (type, url, where) => {
    const onRevoke = vi.fn();
    mount({
      source: 'outlook-mail',
      label: 'Outlook Mail',
      account: 'me@contoso.com',
      microsoftAccountType: type,
      revokeUrl: url,
      onRevoke,
    });
    expect(container.textContent).toContain(where);
    expect(toggle().checked).toBe(false);
    const link = button("Remove Brief's access");
    expect(link.tagName).toBe('BUTTON');
    expect(container.querySelector('a[href]')).toBeNull();
    act(() => link.click());
    expect(onRevoke).toHaveBeenCalledWith(url);
  },
);

it('offers no access link without an address, or for a source other than Outlook Mail', () => {
  mount({ source: 'outlook-mail', label: 'Outlook Mail', onRevoke: vi.fn() });
  expect(button("Remove Brief's access")).toBeUndefined();
  act(() => root?.unmount());
  container.remove();
  mount({ source: 'gmail', label: 'Gmail', revokeUrl: 'https://myapps.microsoft.com', onRevoke: vi.fn() });
  expect(button("Remove Brief's access")).toBeUndefined();
});

it('Outlook Mail with no known account type says only that the access is removed at Microsoft', () => {
  expect(disconnectDialogCopy('outlook-mail', 'Outlook Mail').stop).toContain(
    "Brief does not change anything at Microsoft; you can remove Brief's access at Microsoft.",
  );
});

// Value: protects=the account Delete names the retained versions and Ask evidence it erases (source-disconnect-retention);
// fails_when=the notice still says saved chats keep copies; seam=the exported copy constant.
it('states the exact retained-evidence notice before an account Delete', () => {
  expect(SAVED_CHAT_NOTICE).toBe(
    'All retained source versions and Ask source evidence in this scope will be deleted. Saved questions and answers remain; citations will show Deleted from Brief.',
  );
});
