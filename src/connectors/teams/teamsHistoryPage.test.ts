import { expect, it } from 'vitest';
import type { Page } from '../../shared/node/browser-session/attach';
import { createTeamsHistoryCapture } from './teamsHistoryPage';

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const principal = {
  accountKey: `${tenant}:ada@example.org`,
  address: 'ada@example.org',
  tenant,
  objectId: '11111111-2222-4333-8444-555555555555',
};
const origin = 'https://teams.cloud.microsoft';
const url = `${origin}/api/chatsvc/emea/v1/users/ME/conversations/48%3Anotes/messages?pageSize=50`;

function harness(selfBody?: unknown) {
  const listeners = new Set<(response: unknown) => void>();
  const responseWaiters = new Set<{
    predicate: (response: unknown) => boolean;
    resolve: (response: unknown) => void;
  }>();
  const navigations = new Set<(frame: unknown) => void>();
  let selfClicks = 0;
  let frameLocation = 'about:blank';
  const mainFrame = { url: () => frameLocation };
  let location = origin;
  const rows = [
    { type: 'chat', value: 'some-tree-key:48:notes', label: 'Ada (You)' },
    { type: 'chat', value: 'some-tree-key:19:group@thread.v2', label: 'Planning' },
  ];
  const page = {
    on: (event: string, callback: (value: unknown) => void) =>
      (event === 'response' ? listeners : navigations).add(callback),
    off: (event: string, callback: (value: unknown) => void) =>
      (event === 'response' ? listeners : navigations).delete(callback),
    url: () => location,
    isClosed: () => false,
    mainFrame: () => mainFrame,
    getByRole: (role: string) =>
      role === 'treeitem'
        ? {
            evaluateAll: async (callback: (elements: unknown[]) => unknown) =>
              callback(
                rows.map((row) => ({
                  getAttribute: (name: string) =>
                    name === 'data-item-type' ? row.type : name === 'data-fui-tree-item-value' ? row.value : null,
                  textContent: row.label,
                })),
              ),
          }
        : {
            click: async () => {
              if (role === 'option') {
                selfClicks++;
                if (selfBody) emit(selfBody);
              }
            },
            fill: async () => undefined,
            waitFor: async () => undefined,
            count: async () => 1,
          },
    waitForResponse: (predicate: (response: unknown) => boolean) =>
      new Promise((resolve) => responseWaiters.add({ predicate, resolve })),
  } as unknown as Page;
  function emit(body: unknown, responseUrl = url, method = 'GET', frame: unknown = mainFrame) {
    const response = {
      ok: () => true,
      url: () => responseUrl,
      request: () => ({ method: () => method, frame: () => frame }),
      json: async () => body,
    };
    for (const listener of listeners) listener(response);
    for (const waiter of responseWaiters) {
      if (waiter.predicate(response)) {
        waiter.resolve(response);
        responseWaiters.delete(waiter);
      }
    }
  }
  function navigate(value: string) {
    frameLocation = value;
    location = value;
    for (const listener of navigations) listener(mainFrame);
  }
  return { page, emit, navigate, selfClicks: () => selfClicks };
}

const member = {
  identity: async () => ({ url: origin, address: principal.address, tenant, guest: false }),
};

it('captures startup history before membership opens but never turns a partial sample into an import page', async () => {
  const { page, emit, navigate } = harness();
  const capture = createTeamsHistoryCapture(page, new AbortController().signal);
  navigate('about:blank');
  navigate(origin);
  emit({
    tenantId: tenant,
    messages: [
      {
        id: 'm',
        conversationid: '48:notes',
        from: `8:orgid:${principal.objectId}`,
        messagetype: 'Text',
        content: 'hello',
        version: '1',
        composetime: '2026-12-12T14:01:10Z',
        properties: { deletetime: 1797100283571 },
      },
    ],
  });
  const opened = await capture.open(principal, member, true);
  expect(await opened.catalog()).toEqual({
    complete: false,
    candidates: [
      { id: '48:notes', label: 'Ada (You)' },
      { id: '19:group@thread.v2', label: 'Planning' },
    ],
    unsupportedRows: 0,
    observedHistoryIds: ['48:notes'],
  });
  expect(await opened.reader.streams('backfill')).toEqual(['48:notes']);
  const first = await opened.reader.page('48:notes', null, 'backfill');
  expect(first).toMatchObject({
    more: true,
    unsupported: 0,
    batch: {
      accountKey: principal.accountKey,
      stream: '48:notes',
      previous: null,
      conversations: [{ id: '48:notes', kind: 'direct', name: 'You' }],
      messages: [{ id: 'm', deleted: true, body: '', own: true }],
    },
  });
  expect(first.batch.next).toMatch(/^partial:[a-f0-9]{64}$/);
  await expect(opened.reader.page('48:notes', first.batch.next, 'backfill')).rejects.toThrow('teams-incomplete-page');
  capture.close();
});

it('rejects foreign, wrong-frame and unverified history observations', async () => {
  const { page, emit, navigate } = harness();
  const capture = createTeamsHistoryCapture(page, new AbortController().signal);
  navigate('about:blank');
  navigate(origin);
  const body = { tenantId: tenant, messages: [] };
  emit(body, url.replace('teams.cloud.microsoft', 'other.example'));
  emit(body, url, 'POST');
  emit(body, url, 'GET', {});
  emit({ tenantId: '11111111-1111-4111-8111-111111111111', messages: [] });
  const opened = await capture.open(principal, member);
  expect((await opened.catalog()).observedHistoryIds).toEqual([]);
  capture.close();
});

it('keeps plain own text but excludes reaction-bearing text from a partial self sample', async () => {
  const { page, emit, navigate } = harness();
  const capture = createTeamsHistoryCapture(page, new AbortController().signal);
  navigate('about:blank');
  navigate(origin);
  const own = `8:orgid:${principal.objectId}`;
  emit({
    tenantId: tenant,
    messages: [
      {
        id: 'plain',
        conversationid: '48:notes',
        from: own,
        messagetype: 'Text',
        content: 'plain',
        version: '1',
        composetime: '2026-12-12T14:01:10Z',
      },
      {
        id: 'reacted',
        conversationid: '48:notes',
        from: own,
        messagetype: 'Text',
        content: 'reacted',
        version: '1',
        composetime: '2026-12-12T14:01:11Z',
        annotationsSummary: { emotions: { like: 1 } },
      },
    ],
  });
  const opened = await capture.open(principal, member, true);
  const result = await opened.reader.page('48:notes', null, 'backfill');
  expect(result.batch.messages).toMatchObject([{ id: 'plain', body: 'plain', deleted: false }]);
  expect(result.more).toBe(true);
  capture.close();
});

it('invalidates the reader when the page moves or the capture closes', async () => {
  const { page, navigate } = harness();
  const capture = createTeamsHistoryCapture(page, new AbortController().signal);
  navigate('about:blank');
  navigate(origin);
  const opened = await capture.open(principal, member);
  navigate('https://example.org');
  expect(opened.reader.current()).toBe(false);
  await expect(opened.catalog()).rejects.toThrow('teams-stale-account');
  capture.close();
});

it('rejects a held account key that does not match the verified identity', async () => {
  const { page, navigate } = harness();
  const capture = createTeamsHistoryCapture(page, new AbortController().signal);
  navigate('about:blank');
  navigate(origin);
  await expect(capture.open({ ...principal, accountKey: 'other-account' }, member, true)).rejects.toThrow(
    'teams-unverified-account',
  );
  capture.close();
});

it('opens only the explicitly selected self result to acquire a missing sample', async () => {
  const own = `8:orgid:${principal.objectId}`;
  const selfBody = {
    tenantId: tenant,
    messages: [
      {
        id: 'self',
        conversationid: '48:notes',
        from: own,
        messagetype: 'Text',
        content: 'my note',
        version: '1',
        composetime: '2026-12-12T14:01:10Z',
      },
    ],
  };
  const h = harness(selfBody);
  const capture = createTeamsHistoryCapture(h.page, new AbortController().signal);
  h.navigate('about:blank');
  h.navigate(origin);
  const withoutSelection = await capture.open(principal, member);
  await expect(withoutSelection.reader.page('48:notes', null, 'backfill')).rejects.toThrow('teams-incomplete-page');
  expect(h.selfClicks()).toBe(0);
  const selected = await capture.open(principal, member, true);
  const result = await selected.reader.page('48:notes', null, 'backfill');
  expect(result.batch.messages).toMatchObject([{ id: 'self', body: 'my note' }]);
  expect(h.selfClicks()).toBe(1);
  capture.close();
});
