import { expect, it, vi } from 'vitest';
import { createTeamsNativeActionPort, matchesHeldNativeMessage, visibleNativeTeamsChats } from './teamsNativeActions';

vi.mock('../../../connectors/teams/memberPage', () => ({
  openTeamsMemberPage: async () => ({
    identity: async () => ({
      tenant: '72f988bf-86f1-41af-91ab-2d7cd011db47',
      address: 'ada@example.org',
      url: 'https://teams.cloud.microsoft/',
      guest: false,
    }),
    close: async () => undefined,
  }),
}));

const conversation = '19:abc@thread.v2';
const principal = {
  tenant: '72f988bf-86f1-41af-91ab-2d7cd011db47',
  address: 'ada@example.org',
  objectId: '00000000-0000-4000-8000-0000000000b1',
  accountKey: '72f988bf-86f1-41af-91ab-2d7cd011db47:ada@example.org',
};
const accountKey = principal.tenant + ':' + principal.address;

it('accepts only unique chat rows with an exact native ID', () => {
  expect(
    visibleNativeTeamsChats([
      { type: 'chat', value: `prefix:${conversation}` },
      { type: 'muted-chat', value: `prefix:${conversation}` },
      { type: 'channel', value: 'team:channel' },
      { type: 'chat', value: 'prefix:19:abc@thread.v2:suffix' },
    ]),
  ).toEqual([conversation]);
});

it('requires the held provider ID and unchanged body before a message action', () => {
  const edit = { kind: 'edit' as const, conversation, message: '1797189020986', revision: 1, body: 'revised' };
  expect(matchesHeldNativeMessage(edit, { body: 'old' }, { id: edit.message, body: 'old' })).toBe(true);
  expect(matchesHeldNativeMessage(edit, null, { id: edit.message, body: 'old' })).toBe(false);
  expect(matchesHeldNativeMessage(edit, { body: 'old' }, { id: 'other', body: 'old' })).toBe(false);
  expect(matchesHeldNativeMessage(edit, { body: 'old' }, { id: edit.message, body: 'changed' })).toBe(false);
});

it('refuses dispatch when the native composer is unproved', async () => {
  const page = {
    getByRole: () => ({
      evaluateAll: async () => [{ type: 'chat', value: `prefix:${conversation}` }],
    }),
  };
  const { port, rights, close } = await createTeamsNativeActionPort({
    page: page as never,
    principal,
    signal: new AbortController().signal,
    accountKey,
    current: () => true,
    now: () => 1,
    attempt: 'test-attempt',
    chatKind: () => 'direct',
    heldMessage: () => null,
  });
  const state = await rights(conversation);
  expect(state.visible).toBe(true);
  expect(state.send).toBe(false);
  expect(state.reason).toBe('native-controls-unverified');
  const action = { kind: 'send' as const, conversation, root: null, body: 'hello', mentions: [], files: [] };
  expect((await port.inspect(action)).allowed).toBe(false);
  expect(await port.dispatch(action)).toBe('refused');
  await close();
});

it('does not advertise visibility after the lease ends', async () => {
  const page = { getByRole: () => ({ evaluateAll: async () => [{ type: 'chat', value: `prefix:${conversation}` }] }) };
  let current = true;
  const { rights } = await createTeamsNativeActionPort({
    page: page as never,
    principal,
    signal: new AbortController().signal,
    accountKey,
    current: () => current,
    now: () => 1,
    attempt: 'test-attempt',
    chatKind: () => 'direct',
    heldMessage: () => null,
  });
  current = false;
  expect((await rights(conversation)).visible).toBe(false);
});

it.each([
  { existing: '', allowed: true, sameEditor: true, switched: true },
  { existing: '', allowed: true, sameEditor: true },
  { existing: '', allowed: true, sameEditor: false },
  { existing: 'someone else draft', allowed: false, sameEditor: true },
])(
  'prepares an exact self chat only if its composer is empty: %o',
  async ({ existing, allowed, sameEditor, switched }) => {
    const editor = {
      body: existing,
      click: async () => undefined,
      fill: vi.fn(async (body: string) => {
        editor.body = body;
      }),
      innerText: async () => editor.body,
      waitFor: async () => undefined,
      count: async () => 1,
      elementHandle: async () => ({ evaluate: async () => sameEditor, dispose: async () => undefined }),
    };
    let changed = false;
    const send = {
      waitFor: async () => undefined,
      count: async () => 1,
      isEnabled: async () => true,
      click: vi.fn(async () => undefined),
    };
    const option = { count: async () => 1, waitFor: async () => undefined, click: vi.fn(async () => undefined) };
    const combobox = { click: async () => undefined, fill: async () => undefined };
    const frame = {};
    const response = {
      ok: () => true,
      url: () => 'https://teams.cloud.microsoft/api/chatsvc/amer/v1/users/me/conversations/48%3Anotes/messages',
      request: () => ({ method: () => 'GET', frame: () => frame }),
    };
    const page = {
      url: () => 'https://teams.cloud.microsoft/',
      keyboard: { insertText: (value: string) => editor.fill(value) },
      waitForTimeout: async () => undefined,
      mainFrame: () => frame,
      waitForResponse: async (predicate: (value: typeof response) => boolean) => {
        expect(predicate(response)).toBe(true);
        return response;
      },
      getByRole: (role: string) => {
        if (role === 'treeitem') return { evaluateAll: async () => [] };
        if (role === 'combobox') return combobox;
        if (role === 'option') return option;
        if (role === 'listitem') return { waitFor: async () => undefined, count: async () => 1 };
        if (role === 'button') return send;
        throw Error('unexpected role');
      },
      locator: (selector: string) => {
        if (selector === '[data-tid="newMessageCommands-send"][data-track-thread-id="48:notes"]')
          return { ...send, waitFor: async () => undefined, count: async () => (changed ? 0 : 1) };
        expect(selector).toBe('[data-tid="ckeditor"][contenteditable="true"]');
        return editor;
      },
    };
    const { port } = await createTeamsNativeActionPort({
      page: page as never,
      principal,
      signal: new AbortController().signal,
      accountKey,
      current: () => true,
      now: () => 1,
      attempt: 'test-attempt',
      chatKind: () => 'direct',
      heldMessage: () => null,
    });
    const action = {
      kind: 'send' as const,
      conversation: '48:notes',
      root: null,
      body: 'Brief Teams check ABCD1234',
      mentions: [],
      files: [],
    };
    expect((await port.inspect(action)).allowed).toBe(allowed);
    expect(editor.fill).not.toHaveBeenCalled();
    changed = !!switched;
    expect(await port.dispatch(action)).toBe(allowed && !changed && sameEditor ? 'uncertain' : 'refused');
    expect(send.click).toHaveBeenCalledTimes(allowed && !changed && sameEditor ? 1 : 0);
    expect(editor.fill).toHaveBeenCalledTimes(allowed && !changed && sameEditor ? 1 : 0);
    expect(option.click).toHaveBeenCalledTimes(1);
  },
);

it.each(['edit', 'delete'] as const)(
  'scopes %s to the held native message after identity recheck',
  async (operation) => {
    const oldBody = 'Brief Teams check ABCD1234';
    const message = '1797189020986';

    const hidden = { count: async () => 1, evaluate: async () => undefined };
    const edit = {
      waitFor: async () => undefined,
      count: async () => 1,
      isEnabled: async () => true,
      click: vi.fn(async () => undefined),
    };
    const more = {
      waitFor: async () => undefined,
      isEnabled: async () => true,
      count: async () => 1,
      click: vi.fn(async () => undefined),
    };
    const remove = {
      waitFor: async () => undefined,
      count: async () => 1,
      isEnabled: async () => true,
      click: vi.fn(async () => undefined),
    };
    const done = {
      waitFor: async () => undefined,
      count: async () => 1,
      isEnabled: async () => true,
      click: vi.fn(async () => undefined),
    };
    const edited = {
      body: oldBody,
      innerText: async () => edited.body,
      fill: vi.fn(async (body: string) => {
        edited.body = body;
      }),
    };
    const row = {
      waitFor: async () => undefined,
      count: async () => 1,
      getAttribute: async () => message,
      getByText: () => ({ count: async () => 1 }),
      hover: async () => undefined,
      locator: () => hidden,
      elementHandle: async () => ({ evaluate: async () => true, dispose: async () => undefined }),
    };
    const editor = { all: async () => [edited, { innerText: async () => '' }] };
    const option = { count: async () => 1, waitFor: async () => undefined, click: async () => undefined };
    const page = {
      url: () => 'https://teams.cloud.microsoft/',
      getByRole: (role: string, opts?: { name?: string }) => {
        if (role === 'combobox') return { click: async () => undefined, fill: async () => undefined };
        if (role === 'option') return option;
        if (role === 'listitem') return { waitFor: async () => undefined, count: async () => 1 };
        if (role === 'button' && opts?.name === 'Done') return done;
        if (role === 'treeitem') return { evaluateAll: async () => [] };
        throw Error('unexpected role');
      },
      locator: (selector: string) => {
        if (selector === '[data-tid="newMessageCommands-send"][data-track-thread-id="48:notes"]')
          return { waitFor: async () => undefined, count: async () => 1 };
        if (selector === `[data-tid="chat-pane-message"][data-mid="${message}"]`) return row;
        if (selector === '[data-tid="message-actions-edit"]') return edit;
        if (selector === '[data-tid="message-actions-more"]') return more;
        if (selector === '[data-tid="message-actions-delete"]') return remove;
        if (selector === '[data-tid="ckeditor"][contenteditable="true"]') return editor;
        throw Error(`unexpected selector ${selector}`);
      },
    };
    const { port } = await createTeamsNativeActionPort({
      page: page as never,
      principal,
      signal: new AbortController().signal,
      accountKey,
      current: () => true,
      now: () => 1,
      attempt: 'test-attempt',
      chatKind: () => 'direct',
      heldMessage: (_conversation, id, revision) => (id === message && revision === 1 ? { body: oldBody } : null),
    });
    const action =
      operation === 'edit'
        ? { kind: 'edit' as const, conversation: '48:notes', message, revision: 1, body: 'revised' }
        : { kind: 'delete' as const, conversation: '48:notes', message, revision: 1, confirmed: true as const };
    expect(await port.inspect(action)).toMatchObject({ allowed: true, message, revision: 1, body: oldBody });
    expect(await port.dispatch(action)).toBe('uncertain');
    expect(edit.click).toHaveBeenCalledTimes(operation === 'edit' ? 1 : 0);
    expect(done.click).toHaveBeenCalledTimes(operation === 'edit' ? 1 : 0);
    expect(remove.click).toHaveBeenCalledTimes(operation === 'delete' ? 1 : 0);
    expect(more.click).toHaveBeenCalledTimes(operation === 'delete' ? 2 : 0);
  },
);

it('verifies a cached chat by the exact native send destination without waiting for a history read', async () => {
  const row = { count: async () => 1, click: vi.fn(async () => undefined) };
  const send = {
    count: async () => 1,
    isEnabled: async () => true,
    waitFor: async () => undefined,
    click: vi.fn(async () => undefined),
  };
  const editor = {
    body: '',
    click: async () => undefined,
    fill: async (value: string) => {
      editor.body = value;
    },
    innerText: async () => editor.body,
    waitFor: async () => undefined,
    count: async () => 1,
    elementHandle: async () => ({ evaluate: async () => true, dispose: async () => undefined }),
  };
  const page = {
    url: () => 'https://teams.cloud.microsoft/',
    keyboard: { insertText: (value: string) => editor.fill(value) },
    waitForTimeout: async () => undefined,
    getByRole: (role: string) =>
      role === 'treeitem' ? { evaluateAll: async () => [{ type: 'chat', value: 'prefix:' + conversation }] } : send,
    locator: (selector: string) => {
      if (selector.includes('tree-item-value')) return row;
      if (selector.includes('ckeditor')) return editor;
      expect(selector).toBe('[data-tid="newMessageCommands-send"][data-track-thread-id="' + conversation + '"]');
      return send;
    },
  };
  const { port } = await createTeamsNativeActionPort({
    page: page as never,
    principal,
    signal: new AbortController().signal,
    accountKey,
    current: () => true,
    now: () => 1,
    attempt: 'test',
    chatKind: () => 'group',
    heldMessage: () => null,
  });
  const action = { kind: 'send' as const, conversation, root: null, body: 'message', mentions: [], files: [] };
  expect((await port.inspect(action)).allowed).toBe(true);
  expect(await port.dispatch(action)).toBe('uncertain');
  expect(send.click).toHaveBeenCalledOnce();
});

it.each([null, '1797189020986'])('sends only in the verified channel and exact reply scope %s', async (root) => {
  const id = '19:chan@thread.tacv2';
  const click = vi.fn(async () => undefined);
  let body = '';
  const control = {
    count: async () => 1,
    click: vi.fn(async () => undefined),
    waitFor: async () => undefined,
    isEnabled: async () => true,
    innerText: async () => body,
    fill: async (text: string) => {
      body = text;
    },
    elementHandle: async () => ({ evaluate: async () => true, dispose: async () => undefined }),
  };
  const page = {
    url: () => 'https://teams.cloud.microsoft/',
    getByRole: () => ({ ...control, fill: async () => undefined }),
    locator: (selector: string) => {
      if (selector.includes('newMessageCommands-send') || selector.includes('data-tid="post"')) {
        if (root) expect(selector).toContain('data-track-child-thread-id="' + root + '"');
        else expect(selector).toContain('post-compose-layout');
        return { ...control, click };
      }
      return control;
    },
  };
  const { port } = await createTeamsNativeActionPort({
    page: page as never,
    principal,
    signal: new AbortController().signal,
    accountKey,
    current: () => true,
    now: () => 1,
    attempt: 'test',
    chatKind: () => null,
    conversationName: () => 'Design',
    heldMessage: () => null,
  });
  const action = {
    kind: 'send' as const,
    teamId: 'team',
    conversation: id,
    root,
    body: 'test',
    mentions: [],
    files: [],
  };
  expect(await port.inspect(action)).toMatchObject({
    allowed: true,
    kind: 'channel',
    conversation: id,
    teamId: 'team',
    root,
  });
  expect(click).not.toHaveBeenCalled();
  expect(await port.dispatch(action)).toBe('uncertain');
  expect(await port.dispatch(action)).toBe('refused');
  expect(click).toHaveBeenCalledOnce();
});
