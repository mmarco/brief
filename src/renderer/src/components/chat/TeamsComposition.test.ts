// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { TeamsDraftComposer, NewTeamsComposer } from './ChatComposer';
import { setBriefForTests } from '../../lib/brief';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement('div');
const app = createRoot(host);
afterEach(() => {
  act(() => app.render(null));
  setBriefForTests(null);
  host.replaceChildren();
});
// A button's name is its visible text. A decorative icon (aria-hidden) before the label is not part of the name.
const shownText = (b: HTMLButtonElement) => {
  const copy = b.cloneNode(true) as HTMLButtonElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((icon) => icon.remove());
  return copy.textContent?.trim();
};
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => shownText(b) === name);
const type = async (label: string, value: string) =>
  act(async () => {
    const field = host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });

it('sends selected mention and held file IDs only for a verified existing destination', async () => {
  const target = { account: 'a', conversation: 'c', root: null };
  const draft = { ...target, body: 'Hello', version: 2, generation: 3 };
  const teamsAction = vi.fn(async () => 'refused' as const);
  const pickTeamsFiles = vi.fn(async () => [{ id: 'grant-1', name: 'notes.pdf' }]);
  setBriefForTests({
    getTeamsDraft: async () => draft,
    saveTeamsDraft: async (next: typeof draft) => ({ ...next, version: next.version + 1 }),
    teamsAction,
    getTeamsRecipients: async () => [
      { id: 'person-1', name: 'Mina' },
      { id: 'person-2', name: 'Lee' },
    ],
    pickTeamsFiles,
  });
  await act(async () =>
    app.render(
      createElement(TeamsDraftComposer, {
        target,
        label: 'Message',
        destination: { id: 'c', name: 'Design', kind: 'group' },
        permissions: { send: true, mentions: true, files: true, owned: [] },
      }),
    ),
  );
  await act(async () => button('Mention')!.click());
  await act(async () => button('Mina')!.click());
  await act(async () => button('Mention')!.click());
  await act(async () => button('Lee')!.click());
  await act(async () => button('Attach file')!.click());
  expect(pickTeamsFiles).toHaveBeenCalledWith('a', 'c', null);
  await act(async () => button('Send')!.click());
  expect(teamsAction).toHaveBeenCalledWith(
    expect.objectContaining({
      action: expect.objectContaining({
        kind: 'send',
        conversation: 'c',
        mentions: ['person-1', 'person-2'],
        files: ['grant-1'],
      }),
    }),
  );
});

it('starts a new group with only selected verified native recipients', async () => {
  const teamsAction = vi.fn(async () => 'uncertain' as const);
  // The new chat's text and people are its saved draft (unify-teams-shared-surfaces 5.11).
  let revision = 0;
  setBriefForTests({
    getTeamsRecipients: async () => [
      { id: 'p1', name: 'Mina' },
      { id: 'p2', name: 'Lee' },
    ],
    getNewTeamsChatDraft: async () => null,
    saveNewTeamsChatDraft: async (draft: { revision: number }) => ({ ...draft, id: 'draft-1', revision: ++revision }),
    teamsAction,
  } as never);
  await act(async () => app.render(createElement(NewTeamsComposer, { account: 'a' })));
  await act(async () => button('Mina')!.click());
  await act(async () => button('Lee')!.click());
  await type('Message', 'Hello group');
  await act(async () => button('Mention Mina')!.click());
  await act(async () => button('Send')!.click());
  expect(teamsAction).toHaveBeenCalledWith(
    expect.objectContaining({
      accountKey: 'a',
      newChat: { id: 'draft-1', revision },
      action: { kind: 'start', recipients: ['p1', 'p2'], body: 'Hello group @Mina ', mentions: ['p1'], files: [] },
    }),
  );
  expect(button('Send')?.hasAttribute('disabled')).toBe(true);
});

it('hides send, mentions and files when destination permissions are unavailable', async () => {
  const target = { account: 'a', conversation: 'c', root: null };
  const teamsAction = vi.fn(async () => 'confirmed' as const);
  setBriefForTests({
    getTeamsDraft: async () => ({ ...target, body: 'Hello', version: 1, generation: 1 }),
    teamsAction,
  });
  await act(async () =>
    app.render(
      createElement(TeamsDraftComposer, {
        target,
        label: 'Message',
        destination: { id: 'c', name: 'Research', kind: 'group' },
        permissions: { send: false, owned: [] },
      }),
    ),
  );
  expect(button('Send')).toBeUndefined();
  expect(button('Mention')).toBeUndefined();
  expect(button('Attach file')).toBeUndefined();
  expect(teamsAction).not.toHaveBeenCalled();
});

it('does not send a reply through a different conversation', async () => {
  const target = { account: 'a', conversation: 'c', root: 'post' };
  const teamsAction = vi.fn(async () => 'confirmed' as const);
  setBriefForTests({
    getTeamsDraft: async () => ({ ...target, body: 'Hello', version: 1, generation: 1 }),
    teamsAction,
  });
  await act(async () =>
    app.render(
      createElement(TeamsDraftComposer, {
        target,
        label: 'Reply',
        destination: { id: 'other', name: 'Research', kind: 'channel', teamId: 'team' },
        permissions: { send: true, owned: [] },
      }),
    ),
  );
  expect(button('Send')).toBeUndefined();
  expect(teamsAction).not.toHaveBeenCalled();
});

// Moved from TeamsPanel.test.ts when unify-teams-shared-surfaces 6.1 deleted the earlier Teams reader.
it('keeps the last saved version for a retry after a local write fails', async () => {
  const target = { account: 'one', conversation: 'chat', root: null };
  const initial = { ...target, generation: 1, body: 'draft', version: 4 };
  const saveTeamsDraft = vi
    .fn()
    .mockRejectedValueOnce(Error('busy'))
    .mockResolvedValueOnce({ ...initial, body: '', version: 5 });
  vi.stubGlobal('brief', { getTeamsDraft: async () => initial, saveTeamsDraft });
  const host = document.createElement('div');
  const app = createRoot(host);
  try {
    await act(async () => app.render(createElement(TeamsDraftComposer, { target, label: 'Message' })));
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('Couldn’t save');
    const retry = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Retry');
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(saveTeamsDraft).toHaveBeenCalledTimes(2);
    expect(saveTeamsDraft).toHaveBeenLastCalledWith({ ...initial, body: '' });
    expect(host.textContent).not.toContain('Couldn’t save');
  } finally {
    act(() => app.unmount());
    vi.unstubAllGlobals();
  }
});

// Moved from TeamsMessageActions.test.ts when unify-teams-shared-surfaces 6.1 deleted the earlier Teams reader.
it.each(['confirmed', 'uncertain', 'refused'] as const)(
  'keeps the reply destination and clears only a confirmed draft (%s)',
  async (result) => {
    const target = { account: 'a', conversation: 'c', root: 'p' };
    const draft = { ...target, generation: 12, version: 1, body: 'Notes' };
    const teamsAction = vi.fn(async () => result);
    const getTeamsDraft = vi
      .fn()
      .mockResolvedValueOnce(draft)
      .mockResolvedValue({ ...draft, body: '', version: 2 });
    setBriefForTests({ teamsAction, getTeamsDraft });
    const host = document.createElement('div');
    const app = createRoot(host);
    try {
      await act(async () =>
        app.render(
          createElement(TeamsDraftComposer, {
            label: 'Reply',
            target,
            destination: { id: 'c', name: 'Design', kind: 'channel', teamId: 't' },
          }),
        ),
      );
      const button = () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Send')!;
      await act(async () => button().click());
      expect(teamsAction).toHaveBeenCalledWith(
        expect.objectContaining({
          accountKey: 'a',
          action: { kind: 'send', conversation: 'c', teamId: 't', root: 'p', body: 'Notes', mentions: [], files: [] },
        }),
      );
      expect(getTeamsDraft).toHaveBeenCalledTimes(result === 'confirmed' ? 2 : 1);
      expect(host.querySelector('textarea')!.value).toBe(result === 'confirmed' ? '' : 'Notes');
      expect(button().disabled).toBe(result !== 'refused');
    } finally {
      act(() => app.unmount());
      setBriefForTests(null);
    }
  },
);

// Value: protects=a Teams send that the live test send guard refused reads as refused with its reason, and the text
// stays editable; fails_when=it reads as an uncertain delivery and locks the composer; why_new=add-personal-test-
// profiles 7.4; seam=TeamsDraftComposer sendText catch
it('names a live test guard refusal of a Teams send and keeps the text editable', async () => {
  const target = { account: 'a', conversation: 'c', root: null };
  const draft = { ...target, body: 'Hello', version: 2, generation: 3 };
  const teamsAction = vi.fn(async () => {
    throw new Error("Error invoking remote method 'teamsAction': Error: live-test-recipient-refused");
  });
  setBriefForTests({
    getTeamsDraft: async () => draft,
    saveTeamsDraft: async (next: typeof draft) => ({ ...next, version: next.version + 1 }),
    teamsAction,
  });
  await act(async () =>
    app.render(
      createElement(TeamsDraftComposer, {
        target,
        label: 'Message',
        destination: { id: 'c', name: 'Design', kind: 'group' },
        permissions: { send: true, mentions: false, files: false, owned: [] },
      }),
    ),
  );
  await act(async () => button('Send')!.click());
  expect(teamsAction).toHaveBeenCalledOnce();
  expect(host.textContent).toContain(
    'The live test guard refused this send: a recipient is not in the allowlist. Your text stays in Brief.',
  );
  expect(host.textContent).not.toContain('Couldn’t confirm delivery');
  const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
  expect(field.value).toBe('Hello');
  expect(field.disabled).toBe(false);
});
