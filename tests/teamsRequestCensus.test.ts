// import-full-teams-history: the `request-census` step of the Teams history diagnosis. It sends nothing and keeps
// shapes only. These tests use fakes; nothing here starts a browser or reaches Microsoft.
import { describe, expect, it } from 'vitest';
import {
  censusEntry,
  censusHost,
  censusPath,
  groupCensus,
  runRequestCensus,
  startCensusTap,
  type CensusEntry,
  type CensusPage,
} from '../scripts/lib/browserSessionCheck/requestCensus';
import { redactionViolations } from '../scripts/lib/browserSessionCheck/teamsHistoryDiagnose';

const ORIGIN = 'https://teams.cloud.microsoft';
const BASE = `${ORIGIN}/api/chatsvc/emea/v1/users/ME/conversations/`;
const TENANT = '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const OBJECT = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const CHAT = '19:AbCdEf0123456789xyz@thread.v2';
const BEARER = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl';
const COOKIE = 'skypetoken_asm=cookieSecretValue0123456789';
const SECRETS = [
  'jane.doe@contoso.com',
  'jane.doe',
  'contoso',
  'eyJhbGciOiJIUzI1NiJ9',
  'cookieSecretValue',
  'AbCdEf0123456789xyz',
  TENANT,
  OBJECT,
  'Jane Doe',
  'secret body',
];
const messagesUrl = (conversation: string, query = '?view=msnp24Equivalent&pageSize=200') =>
  `${BASE}${encodeURIComponent(conversation)}/messages${query}`;

const expectNoSecret = (value: unknown): void => {
  const text = JSON.stringify(value);
  for (const secret of SECRETS) expect(text).not.toContain(secret);
};

describe('Teams request census masking', () => {
  it('masks a conversation id, an address, a GUID, a bearer-like value and an opaque id in a path', () => {
    expect(censusPath(new URL(messagesUrl(CHAT)).pathname)).toBe(
      '/api/chatsvc/emea/v1/users/ME/conversations/19:…@thread.v2/messages',
    );
    expect(censusPath('/v1/users/jane.doe@contoso.com/profile')).toBe('/v1/users/<address>/profile');
    expect(censusPath(`/v1/users/${encodeURIComponent('jane.doe@contoso.com')}/profile`)).toBe(
      '/v1/users/<address>/profile',
    );
    expect(censusPath(`/tenants/${TENANT}/settings`)).toBe('/tenants/<guid>/settings');
    expect(censusPath(`/v1/users/8:orgid:${OBJECT}/presence`)).toBe('/v1/users/8:orgid:…/presence');
    expect(censusPath('/auth/eyJhbGciOiJIUzI1NiJ9xyz/refresh')).toBe('/auth/<opaque:23>/refresh');
    expect(censusPath('/x/AbCdEf0123456789xyzQRSabc')).toBe('/x/<opaque:25>');
    expect(censusPath('/people/jane.doe/card')).toBe('/people/….…/card');
    expect(censusPath('/v1/messages/1712345678901')).toBe('/v1/messages/#13');
    expect(censusPath('/a/%E0%A4%A/b')).toBe('/a/<opaque:8>/b');
    const long = censusPath(`/${Array.from({ length: 40 }, (_, i) => `segment${i % 10}`).join('/')}`);
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long).toMatch(/\/<more>\*\d+$/);
    const all = [
      censusPath(new URL(messagesUrl(CHAT)).pathname),
      censusPath('/v1/users/jane.doe@contoso.com/profile'),
      censusPath(`/tenants/${TENANT}/settings`),
      censusPath('/auth/eyJhbGciOiJIUzI1NiJ9xyz/refresh'),
      long,
    ];
    expectNoSecret(all);
    expect(redactionViolations(all)).toEqual([]);
  });

  it('keeps provider service hosts and masks a tenant-named or unknown host', () => {
    expect(censusHost(`${ORIGIN}/api`)).toBe('teams.cloud.microsoft');
    expect(censusHost('https://emea.ng.msg.teams.microsoft.com/v1')).toBe('emea.ng.msg.teams.microsoft.com');
    expect(censusHost('https://login.microsoftonline.com/x')).toBe('login.microsoftonline.com');
    expect(censusHost('https://contoso-my.sharepoint.com/x')).toBe('<sub>.sharepoint.com');
    expect(censusHost('https://contoso.webhook.office.com/x')).toBe('<sub>.office.com');
    expect(censusHost('https://mail.contoso.com/x')).toBe('<host>');
    expect(censusHost('blob:https://teams.cloud.microsoft/abc')).toBe('blob');
    expect(censusHost('not a url')).toBe('<host>');
  });

  it('records query parameter names, and for a messages request the value forms of 4 parameters only', () => {
    const entry = censusEntry({
      kind: 'page',
      method: 'get',
      url: messagesUrl(
        CHAT,
        `?view=msnp24Equivalent&pageSize=200&syncState=${encodeURIComponent(BEARER)}&${encodeURIComponent('jane.doe@contoso.com')}=1&${TENANT}=x`,
      ),
      type: 'Fetch',
      status: 200,
    });
    expect(entry).toEqual({
      kind: 'page',
      method: 'GET',
      host: 'teams.cloud.microsoft',
      path: '/api/chatsvc/emea/v1/users/ME/conversations/19:…@thread.v2/messages',
      queryNames: ['<key>', 'pageSize', 'syncState', 'view'],
      valueForms: {
        view: { form: 'literal', value: 'msnp24Equivalent' },
        pageSize: { form: 'integer', digits: 3 },
        syncState: { form: 'text', length: BEARER.length, classes: 'letters,digits,symbols' },
      },
      type: 'fetch',
      status: 200,
    });
    expectNoSecret(entry);
    expect(redactionViolations(entry)).toEqual([]);
    // A token-like or address-like view is kept as its form only.
    for (const view of [BEARER, 'eyJhbGciOiJIUzI1NiJ9', 'jane.doe@contoso.com', 'AbCdEf0123456789xyzQRS']) {
      const unsafe = censusEntry({
        kind: 'dedicated-worker',
        method: 'GET',
        url: messagesUrl(CHAT, `?view=${encodeURIComponent(view)}&pageSize=${encodeURIComponent(view)}`),
        type: 'fetch',
        status: 200,
      });
      expect(unsafe.valueForms?.view).toMatchObject({ form: 'text', length: view.length });
      expect(unsafe.valueForms?.pageSize).toMatchObject({ form: 'text' });
      expectNoSecret(unsafe);
      expect(redactionViolations(unsafe)).toEqual([]);
    }
    // Any other request: names only.
    const other = censusEntry({
      kind: 'page',
      method: 'GET',
      url: `${ORIGIN}/api/x?view=a&pageSize=2`,
      type: 'fetch',
      status: 200,
    });
    expect(other.valueForms).toBeUndefined();
  });

  it('groups messages requests by their value forms and keeps the forms in the messages list', () => {
    const forms = (pageSize: string) =>
      censusEntry({
        kind: 'dedicated-worker',
        method: 'GET',
        url: messagesUrl(CHAT, `?view=msnp24Equivalent&pageSize=${pageSize}&startTime=1700000000000`),
        type: 'fetch',
        status: 200,
      });
    const result = groupCensus([forms('200'), forms('100'), forms('50')]);
    expect(result.messages).toEqual([
      expect.objectContaining({
        count: 2,
        valueForms: {
          view: { form: 'literal', value: 'msnp24Equivalent' },
          pageSize: { form: 'integer', digits: 3 },
          startTime: { form: 'integer', digits: 13 },
        },
      }),
      expect.objectContaining({
        count: 1,
        valueForms: expect.objectContaining({ pageSize: { form: 'integer', digits: 2 } }),
      }),
    ]);
    expect(redactionViolations(result)).toEqual([]);
  });
});

describe('Teams request census grouping', () => {
  const entry = (over: Partial<CensusEntry> = {}): CensusEntry => ({
    kind: 'page',
    method: 'GET',
    host: 'teams.cloud.microsoft',
    path: '/api/x',
    queryNames: [],
    type: 'fetch',
    status: 200,
    ...over,
  });

  it('groups by kind, method, host, path, query names and type, counts, and sorts by count', () => {
    const messages = '/api/chatsvc/emea/v1/users/ME/conversations/19:…@thread.v2/messages';
    const result = groupCensus([
      entry(),
      entry({ kind: 'dedicated-worker', path: messages, status: 200 }),
      entry({ kind: 'dedicated-worker', path: messages, status: 304 }),
      entry({ kind: 'dedicated-worker', path: messages, status: null }),
      entry({ path: messages, queryNames: ['pageSize'] }),
      entry({ status: 0 }),
      entry({ path: '/api/x', type: 'xhr' }),
    ]);
    expect(result.requests).toBe(7);
    expect(result.groups[0]).toEqual({
      kind: 'dedicated-worker',
      method: 'GET',
      host: 'teams.cloud.microsoft',
      path: messages,
      queryNames: [],
      type: 'fetch',
      count: 3,
      statuses: [200, 304, null],
    });
    expect(result.groups[1]).toMatchObject({
      kind: 'page',
      path: '/api/x',
      type: 'fetch',
      count: 2,
      statuses: [0, 200],
    });
    expect(result.groups).toHaveLength(4);
    expect(result.messages).toEqual([
      {
        kind: 'dedicated-worker',
        method: 'GET',
        host: 'teams.cloud.microsoft',
        path: messages,
        count: 3,
        callInPage: false,
      },
      { kind: 'page', method: 'GET', host: 'teams.cloud.microsoft', path: messages, count: 1, callInPage: true },
    ]);
  });

  it('keeps at most 200 groups, counts the rest, and drops a group that would break the redaction check', () => {
    const letter = (n: number) => String.fromCharCode(97 + n);
    const many = Array.from({ length: 250 }, (_, i) =>
      entry({ path: `/api/route-${letter(i % 26)}${letter(Math.floor(i / 26))}` }),
    );
    const unsafe = entry({ path: '/v1/jane.doe@contoso.com' });
    const result = groupCensus([...many, unsafe]);
    expect(result.groups).toHaveLength(200);
    expect(result.moreGroups).toBe(50);
    expect(result.unsafeGroups).toBe(1);
    expectNoSecret(result);
    expect(redactionViolations(result)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Fakes of the leased page, its context and the two CDP sessions. Each records what a census must never do.

type Listener = (arg: never) => void;

class Emitter {
  private readonly listeners = new Map<string, Set<Listener>>();
  on(event: string, listener: Listener): this {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
    return this;
  }
  off(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  emit(event: string, arg: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) (listener as (a: unknown) => void)(arg);
  }
  size(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }
}

const PAGE_CDP_METHODS = new Set(['Network.enable', 'Network.disable']);
const BROWSER_CDP_METHODS = new Set([
  'Target.setDiscoverTargets',
  'Target.attachToTarget',
  'Target.sendMessageToTarget',
  'Target.detachFromTarget',
]);

class FakeCdp extends Emitter {
  readonly sent: string[] = [];
  detached = false;
  constructor(
    private readonly allowed: ReadonlySet<string>,
    private readonly violations: string[],
    private readonly answer: (method: string, params: Record<string, unknown>) => unknown = () => ({}),
  ) {
    super();
  }
  async send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    this.sent.push(method);
    if (!this.allowed.has(method)) this.violations.push(`cdp ${method}`);
    if (method === 'Target.attachToTarget' && params.flatten !== false) this.violations.push('cdp flat attach');
    if (method === 'Target.sendMessageToTarget') {
      const inner = JSON.parse(String(params.message)) as { method?: string };
      if (inner.method !== 'Network.enable') this.violations.push(`cdp inner ${String(inner.method)}`);
    }
    return this.answer(method, params);
  }
  async detach(): Promise<void> {
    this.detached = true;
  }
}

/** A script source that would make the page send a request. */
const SENDS = /\bfetch\s*\(|XMLHttpRequest\s*\(|sendBeacon|\.send\s*\(|__briefInPageAborts|\.call\s*\(\s*\w+\s*,/;

function fakeBrowser(o: { cdp?: boolean } = {}) {
  const cdp = o.cdp ?? true;
  const violations: string[] = [];
  const touched: string[] = [];
  const order: string[] = [];
  const mainFrame = { name: 'main' };
  const subFrame = { name: 'sub' };
  const pageEvents = new Emitter();
  const contextEvents = new Emitter();
  const workers: unknown[] = [];
  let at = 'about:blank';
  let requestId = 0;
  const pageCdp = new FakeCdp(PAGE_CDP_METHODS, violations);
  const browserCdp = new FakeCdp(BROWSER_CDP_METHODS, violations, (method, params) => {
    if (method === 'Target.setDiscoverTargets' && params.discover === true) {
      for (const [targetId, type, url] of [
        ['p1', 'page', `${ORIGIN}/v2/`],
        ['sw1', 'service_worker', `${ORIGIN}/sw.js`],
        ['sh1', 'shared_worker', `${ORIGIN}/shared.js`],
        ['sh2', 'shared_worker', 'https://other.example/shared.js'],
      ])
        queueMicrotask(() => browserCdp.emit('Target.targetCreated', { targetInfo: { targetId, type, url } }));
    }
    if (method === 'Target.attachToTarget') return { sessionId: `session-${String(params.targetId)}` };
    return {};
  });

  const request = (r: {
    method: string;
    url: string;
    type: string;
    frame: unknown;
    serviceWorker?: { url(): string } | null;
  }) => ({
    method: () => r.method,
    url: () => r.url,
    resourceType: () => r.type,
    frame: () => {
      if (r.frame === null) throw new Error('Service Worker requests do not have an associated frame.');
      return r.frame;
    },
    serviceWorker: () => r.serviceWorker ?? null,
    headers: () => (touched.push('headers'), { authorization: BEARER, cookie: COOKIE }),
    allHeaders: async () => (touched.push('allHeaders'), { authorization: BEARER, cookie: COOKIE }),
    headersArray: async () => (touched.push('headersArray'), [{ name: 'authorization', value: BEARER }]),
    headerValue: async () => (touched.push('headerValue'), BEARER),
    postData: () => (touched.push('postData'), 'secret body'),
    postDataJSON: () => (touched.push('postDataJSON'), { name: 'Jane Doe' }),
  });
  const response = (req: ReturnType<typeof request>, status: number) => ({
    status: () => status,
    request: () => req,
    headers: () => (touched.push('response.headers'), { 'set-cookie': COOKIE }),
    allHeaders: async () => (touched.push('response.allHeaders'), { 'set-cookie': COOKIE }),
    body: async () => (touched.push('response.body'), Buffer.from('secret body')),
    json: async () => (touched.push('response.json'), { name: 'Jane Doe' }),
    text: async () => (touched.push('response.text'), 'secret body'),
  });

  /** A request of the main frame or a subframe: Playwright reports it; `pageTarget` says the page target sent it. */
  const fromPage = (
    url: string,
    o: { status?: number | 'failed'; pageTarget?: boolean; frame?: unknown; type?: string } = {},
  ) => {
    const req = request({ method: 'GET', url, type: o.type ?? 'fetch', frame: o.frame ?? mainFrame });
    pageEvents.emit('request', req);
    contextEvents.emit('request', req);
    if (o.pageTarget ?? true) {
      const [base, fragment] = url.split('#');
      pageCdp.emit('Network.requestWillBeSent', {
        requestId: String(++requestId),
        request: {
          method: 'GET',
          url: base,
          ...(fragment === undefined ? {} : { urlFragment: `#${fragment}` }),
          headers: { authorization: BEARER, cookie: COOKIE },
          postData: 'secret body',
        },
        type: 'Fetch',
      });
    }
    if (o.status === 'failed') {
      pageEvents.emit('requestfailed', req);
      contextEvents.emit('requestfailed', req);
    } else if (o.status !== undefined) {
      pageEvents.emit('response', response(req, o.status));
      contextEvents.emit('response', response(req, o.status));
    }
  };
  const fromServiceWorker = (url: string, status: number) => {
    const req = request({
      method: 'GET',
      url,
      type: 'fetch',
      frame: null,
      serviceWorker: { url: () => `${ORIGIN}/sw.js` },
    });
    contextEvents.emit('request', req);
    contextEvents.emit('response', response(req, status));
  };
  const fromSharedWorker = (url: string, status: number) => {
    const id = String(++requestId);
    const message = (body: unknown) =>
      browserCdp.emit('Target.receivedMessageFromTarget', { sessionId: 'session-sh1', message: JSON.stringify(body) });
    message({
      method: 'Network.requestWillBeSent',
      params: {
        requestId: id,
        request: { method: 'GET', url, headers: { authorization: BEARER, cookie: COOKIE }, postData: 'secret body' },
        type: 'Fetch',
      },
    });
    message({
      method: 'Network.responseReceived',
      params: { requestId: id, response: { status, headers: { 'set-cookie': COOKIE } } },
    });
  };
  const startWorker = () => {
    const worker = { url: () => `${ORIGIN}/worker.js` };
    workers.push(worker);
    pageEvents.emit('worker', worker);
  };

  const page = {
    on: (event: string, listener: Listener) => pageEvents.on(event, listener),
    off: (event: string, listener: Listener) => pageEvents.off(event, listener),
    mainFrame: () => mainFrame,
    url: () => at,
    workers: () => workers,
    async goto(url: string) {
      const origin = url === 'about:blank' ? 'about:blank' : new URL(url).origin;
      if (origin !== 'about:blank' && origin !== ORIGIN) violations.push(`goto ${origin}`);
      at = url;
      return null;
    },
    async evaluate(fn: unknown) {
      if (SENDS.test(String(fn))) violations.push('evaluate that sends');
      order.push('evaluate');
      return { observer: true, fetchPatched: true, xhrPatched: true, calls: 12 };
    },
    context: () => ({
      on: (event: string, listener: Listener) => contextEvents.on(event, listener),
      off: (event: string, listener: Listener) => contextEvents.off(event, listener),
      serviceWorkers: () => [{ url: () => `${ORIGIN}/sw.js` }],
      async newCDPSession() {
        if (!cdp) throw new Error('no cdp');
        return pageCdp;
      },
      browser: () => (cdp ? { newBrowserCDPSession: async () => browserCdp } : null),
    }),
  };
  return {
    page: page as unknown as CensusPage,
    goto: page.goto,
    violations,
    touched,
    order,
    pageEvents,
    contextEvents,
    pageCdp,
    browserCdp,
    subFrame,
    fromPage,
    fromServiceWorker,
    fromSharedWorker,
    startWorker,
  };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

describe('Teams request census tap', () => {
  it('never retains a header value, a cookie, a body or a full address', async () => {
    const f = fakeBrowser();
    const tap = await startCensusTap(f.page, ORIGIN);
    await settle();
    f.fromPage(messagesUrl(CHAT, `?syncState=${encodeURIComponent(BEARER)}`), { status: 200 });
    f.fromPage(`${ORIGIN}/api/people/${encodeURIComponent('jane.doe@contoso.com')}#frag`, { status: 200 });
    f.fromServiceWorker(`${ORIGIN}/api/${TENANT}/config`, 200);
    f.fromSharedWorker(messagesUrl(CHAT), 200);
    await settle();
    const retained = JSON.stringify(tap.retained());
    expect(retained).not.toContain('Bearer');
    expect(retained).not.toContain('cookieSecretValue');
    expect(retained).not.toContain('authorization');
    expect(retained).not.toContain('set-cookie');
    expectNoSecret(tap.retained());
    const result = await tap.stop();
    expectNoSecret(result);
    expect(f.touched).toEqual([]);
    expect(f.violations).toEqual([]);
  });

  it('reports the method, the address and the sending context of each request to a listener, and keeps nothing more', async () => {
    const f = fakeBrowser();
    const heard: Array<{ method: string; url: string; source: string }> = [];
    const tap = await startCensusTap(f.page, ORIGIN, { onRequest: (r) => heard.push({ ...r }) });
    await settle();
    f.fromPage(messagesUrl(CHAT), { status: 200 });
    f.fromPage(`${ORIGIN}/frame/page`, { frame: f.subFrame, status: 200 });
    f.fromServiceWorker(`${ORIGIN}/api/sw/config`, 200);
    f.fromSharedWorker(`${ORIGIN}/api/shared/poll`, 200);
    await settle();
    expect(heard.map((h) => h.source)).toEqual([
      'page-or-dedicated-worker',
      'subframe',
      'service-worker',
      'shared-worker',
    ]);
    expect(heard.every((h) => h.method === 'GET')).toBe(true);
    expect(heard[0]!.url).toBe(messagesUrl(CHAT));
    expect(JSON.stringify(tap.retained())).not.toContain(CHAT);
    await tap.stop();
    expect(f.touched).toEqual([]);
  });
});

describe('Teams request census run', () => {
  it('sends nothing of its own and names the context of each request', async () => {
    const f = fakeBrowser();
    let triggered = false;
    const census = await runRequestCensus({
      page: f.page,
      teamsOrigin: ORIGIN,
      settleMs: 0,
      pause: async () => undefined,
      signal: new AbortController().signal,
      arm: async () => void f.order.push('arm'),
      trigger: async (stage) => {
        f.order.push('trigger');
        stage.name = 'member-page';
        await f.goto('about:blank');
        await f.goto(`${ORIGIN}/v2/`);
        f.startWorker();
        f.fromPage(`${ORIGIN}/v2/`, { status: 200 });
        f.fromPage(messagesUrl('48:notes'), { status: 200 });
        f.fromPage(messagesUrl(CHAT), { status: 200, pageTarget: false });
        f.fromPage(messagesUrl(CHAT), { status: 'failed', pageTarget: false });
        f.fromPage(`${ORIGIN}/embed/frame`, { status: 200, frame: f.subFrame, pageTarget: false });
        f.fromServiceWorker(`${ORIGIN}/api/config`, 200);
        f.fromSharedWorker(messagesUrl(CHAT), 200);
        stage.name = 'done';
        triggered = true;
      },
    });
    expect(triggered).toBe(true);
    expect(f.violations).toEqual([]);
    expect(f.touched).toEqual([]);
    expect(f.order).toEqual(['arm', 'trigger', 'evaluate']);
    expect(f.pageEvents.size('request') + f.contextEvents.size('request')).toBe(0);
    expect(f.browserCdp.detached && f.pageCdp.detached).toBe(true);
    expect(census).toMatchObject({
      step: 'request-census',
      trigger: 'reload-and-open-self-chat',
      triggerStage: 'done',
      observation: { pageTarget: 'cdp', serviceWorkers: 'playwright', sharedWorkers: 'cdp' },
      requests: 7,
      workers: { dedicatedAtEnd: 1, dedicatedStarted: 1, shared: 1, service: 1 },
      pagePatch: {
        armedBeforeTrigger: true,
        observerInDocument: true,
        fetchPatched: true,
        xhrPatched: true,
        pageCalls: 12,
      },
    });
    const messages = '/api/chatsvc/emea/v1/users/ME/conversations/19:…@thread.v2/messages';
    const selfMessages = '/api/chatsvc/emea/v1/users/ME/conversations/48:notes/messages';
    // The value forms of the history query of each messages request; never a value of another parameter.
    const valueForms = {
      view: { form: 'literal', value: 'msnp24Equivalent' },
      pageSize: { form: 'integer', digits: 3 },
    };
    expect(census.messages).toEqual([
      {
        kind: 'dedicated-worker',
        method: 'GET',
        host: 'teams.cloud.microsoft',
        path: messages,
        valueForms,
        count: 2,
        callInPage: false,
      },
      {
        kind: 'page',
        method: 'GET',
        host: 'teams.cloud.microsoft',
        path: selfMessages,
        valueForms,
        count: 1,
        callInPage: true,
      },
      {
        kind: 'shared-worker',
        method: 'GET',
        host: 'teams.cloud.microsoft',
        path: messages,
        valueForms,
        count: 1,
        callInPage: false,
      },
    ]);
    expect(census.groups).toContainEqual(
      expect.objectContaining({
        kind: 'dedicated-worker',
        path: messages,
        statuses: [0, 200],
        queryNames: ['pageSize', 'view'],
      }),
    );
    expect(census.groups).toContainEqual(expect.objectContaining({ kind: 'subframe', path: '/embed/frame' }));
    expect(census.groups).toContainEqual(expect.objectContaining({ kind: 'service-worker', path: '/api/config' }));
    expect(census.groups).toContainEqual(expect.objectContaining({ kind: 'page', path: '/v2/', type: 'fetch' }));
    expectNoSecret(census);
    expect(redactionViolations(census)).toEqual([]);
  });

  it('records the trigger stage and error class and still counts the window', async () => {
    const f = fakeBrowser({ cdp: false });
    const census = await runRequestCensus({
      page: f.page,
      teamsOrigin: ORIGIN,
      settleMs: 0,
      pause: async () => undefined,
      signal: new AbortController().signal,
      arm: async () => {
        throw new Error('no page');
      },
      trigger: async (stage) => {
        stage.name = 'self-chat-open-wait';
        f.fromPage(messagesUrl('48:notes'), { status: 200 });
        const error = new Error('locator.waitFor: Timeout 10000ms exceeded waiting for Jane Doe');
        error.name = 'TimeoutError';
        throw error;
      },
    });
    expect(census).toMatchObject({
      triggerStage: 'self-chat-open-wait',
      triggerError: 'TimeoutError',
      observation: { pageTarget: 'unavailable', sharedWorkers: 'unavailable' },
      requests: 1,
      workers: { shared: null },
      pagePatch: { armedBeforeTrigger: false },
    });
    expect(census.messages).toEqual([
      expect.objectContaining({ kind: 'page-or-dedicated-worker', count: 1, callInPage: null }),
    ]);
    expectNoSecret(census);
    expect(redactionViolations(census)).toEqual([]);
  });
});

describe('Teams request census: the properties request of a load without the self-chat', () => {
  const PROPERTIES = `${ORIGIN}/api/chatsvc/emea/v1/users/ME/properties`;

  it('counts the properties requests of the page and of dedicated workers, and times the first page one after the load', async () => {
    const f = fakeBrowser();
    const clock = { now: 50_000 };
    const census = await runRequestCensus({
      page: f.page,
      teamsOrigin: ORIGIN,
      settleMs: 0,
      pause: async () => undefined,
      signal: new AbortController().signal,
      now: () => clock.now,
      triggerKind: 'reload-no-self-chat',
      arm: async () => undefined,
      trigger: async (stage) => {
        stage.name = 'member-page';
        clock.now = 51_000;
        f.fromPage(`${ORIGIN}/v2/`, { status: 200, type: 'document' });
        clock.now = 54_500;
        f.fromPage(PROPERTIES, { status: 200 });
        clock.now = 55_000;
        f.fromPage(PROPERTIES, { status: 200, pageTarget: false });
        clock.now = 56_000;
        f.fromPage(`${PROPERTIES}?view=supportsMessageProperties`, { status: 200 });
        stage.name = 'done';
      },
    });
    expect(census.trigger).toBe('reload-no-self-chat');
    expect(census.properties).toEqual({
      page: 2,
      dedicatedWorker: 1,
      other: 0,
      loadMark: 'document',
      firstPageSecondsAfterLoad: 3.5,
    });
    expectNoSecret(census);
    expect(redactionViolations(census)).toEqual([]);
    expect(f.violations).toEqual([]);
    expect(f.touched).toEqual([]);
  });

  it('reports no properties request and no time when the page sent none', async () => {
    const f = fakeBrowser();
    const census = await runRequestCensus({
      page: f.page,
      teamsOrigin: ORIGIN,
      settleMs: 0,
      pause: async () => undefined,
      signal: new AbortController().signal,
      triggerKind: 'reload-no-self-chat',
      arm: async () => undefined,
      trigger: async (stage) => {
        f.fromPage(`${ORIGIN}/v2/`, { status: 200, type: 'document' });
        f.fromPage(messagesUrl(CHAT), { status: 200, pageTarget: false });
        stage.name = 'done';
      },
    });
    expect(census.properties).toEqual({
      page: 0,
      dedicatedWorker: 0,
      other: 0,
      loadMark: 'document',
      firstPageSecondsAfterLoad: null,
    });
    // Without a Teams document request, there is no load mark.
    const g = fakeBrowser();
    const bare = await runRequestCensus({
      page: g.page,
      teamsOrigin: ORIGIN,
      settleMs: 0,
      pause: async () => undefined,
      signal: new AbortController().signal,
      arm: async () => undefined,
      trigger: async () => g.fromPage(PROPERTIES, { status: 200 }),
    });
    expect(bare.trigger).toBe('reload-and-open-self-chat');
    expect(bare.properties).toMatchObject({ page: 1, loadMark: 'none', firstPageSecondsAfterLoad: null });
  });
});
